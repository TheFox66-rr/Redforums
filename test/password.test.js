"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { once } = require("node:events");
const sqlite3 = require("sqlite3");
const bcrypt = require("bcryptjs");
const { JSDOM, VirtualConsole, CookieJar } = require("jsdom");

test("Eski hesapların güvenli parola yenilemesi", async t => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "redforums-password-"));
    const file = path.join(folder, "legacy.db");
    const oldPassword = "Legacy sample password 2026";
    const nextPassword = "Completely different sample 2027";
    const previousCookie = crypto.randomBytes(32).toString("hex");
    const setup = new sqlite3.Database(file);
    const exec = (database, query) => new Promise((resolve, reject) => database.exec(query, error => error ? reject(error) : resolve()));
    const run = (database, query, args = []) => new Promise((resolve, reject) => database.run(query, args, error => error ? reject(error) : resolve()));
    const get = (database, query, args = []) => new Promise((resolve, reject) => database.get(query, args, (error, result) => error ? reject(error) : resolve(result)));
    await exec(setup, `CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, bio TEXT DEFAULT '', role TEXT DEFAULT 'user',
        is_banned INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf_token TEXT NOT NULL,
            expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`);
    const originalHash = await bcrypt.hash(oldPassword, 4);
    await run(setup, "INSERT INTO users(username,email,password_hash,role) VALUES (?,?,?,?)", ["legacy", "legacy@example.test", originalHash, "admin"]);
    await run(setup, "INSERT INTO users(username,email,password_hash) VALUES (?,?,?)", ["member", "member@example.test", originalHash]);
    await run(setup, "INSERT INTO sessions VALUES (?,?,?,?,?)", [crypto.createHash("sha256").update(previousCookie).digest("hex"), 1, crypto.randomBytes(32).toString("hex"), Date.now()+60000, Date.now()]);
    await new Promise(resolve => setup.close(resolve));

    process.env.DB_PATH = file;
    process.env.NODE_ENV = "development";
    delete process.env.PUBLIC_ORIGIN;
    delete process.env.TRUST_PROXY;
    let application = require("../server");
    await application.ready;
    let server = application.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    let origin = `http://127.0.0.1:${server.address().port}`;
    let session;
    let otherSession;
    let renewedSession;
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => application.db.close(resolve));
        assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(folder, { recursive: true, force: true });
    });
    async function request(url, { method = "GET", body, auth, csrf = true } = {}) {
        const headers = {};
        if (auth) {
            headers.Cookie = auth.cookie;
            if (csrf) headers["X-CSRF-Token"] = auth.csrfToken;
        }
        if (method !== "GET") { headers.Origin = origin; headers["Content-Type"] = "application/json"; }
        const response = await fetch(origin + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const data = await response.json();
        return { status: response.status, data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
    }
    async function login(password) {
        const response = await request("/api/login", { method: "POST", body: { identifier: "legacy", password } });
        return { ...response.data, cookie: response.cookie, status: response.status };
    }
    await t.test("Tek seferlik geçiş eski oturumları siler ve hesapları işaretler", async () => {
        assert.equal((await get(application.db, "SELECT COUNT(*) AS n FROM sessions")).n, 0);
        assert.equal((await get(application.db, "SELECT COUNT(*) AS n FROM users WHERE must_change_password = 1")).n, 2);
        assert.equal((await get(application.db, "SELECT password_hash FROM users WHERE id = 1")).password_hash, originalHash);
        assert.equal((await request("/api/admin/dashboard", { auth: { cookie: "redforums_session="+previousCookie, csrfToken: "" } })).status, 401);
    });
    await t.test("Eski parola yalnızca sınırlı yenileme oturumu açar", async () => {
        session = await login(oldPassword);
        assert.equal(session.status, 200);
        assert.equal(session.user.must_change_password, true);
        assert.equal((await request("/api/admin/dashboard", { auth: session })).data.code, "PASSWORD_CHANGE_REQUIRED");
        assert.equal((await request("/api/users/legacy/bio", { method: "PUT", auth: session, body: { bio: "engellenmeli" } })).status, 403);
        assert.equal((await request("/api/session", { auth: session })).data.user.must_change_password, true);
    });
    await t.test("Yenileme formu hesap sahibine açılır ve parolaları saklamaz", async () => {
        const jar = new CookieJar();
        jar.setCookieSync(session.cookie + "; Path=/; HttpOnly", origin);
        const errors = [];
        const log = new VirtualConsole();
        log.on("jsdomError", error => errors.push(error.message));
        const dom = await JSDOM.fromURL(origin+"/profil.html?user=legacy", {
            cookieJar: jar, resources: "usable", runScripts: "dangerously", virtualConsole: log,
            beforeParse(window) {
                window.TextEncoder = TextEncoder;
                window.Headers = Headers;
                window.fetch = (url, options = {}) => {
                    const headers = new Headers(options.headers);
                    headers.set("Cookie", jar.getCookieStringSync(origin));
                    if (options.method) headers.set("Origin", origin);
                    return fetch(new URL(url, origin), { ...options, headers });
                };
            }
        });
        await new Promise(resolve => dom.window.addEventListener("load", resolve));
        await new Promise(resolve => setTimeout(resolve, 80));
        assert.equal(dom.window.document.getElementById("password-settings").hidden, false);
        assert.match(dom.window.document.getElementById("passwordNotice").textContent, /Güvenlik güncellemesi/);
        assert.match(dom.window.postLoginUrl(session.user), /profil\.html/);
        let sent = null;
        dom.window.authFetch = async (url, options) => { sent = {url, body: JSON.parse(options.body)}; return { ok: false, json: async () => ({error: "test yanıtı"}) }; };
        const document = dom.window.document;
        document.getElementById("currentPassword").value = oldPassword;
        document.getElementById("newPassword").value = nextPassword;
        document.getElementById("confirmNewPassword").value = "does not match";
        document.getElementById("passwordChangeForm").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
        assert.equal(sent, null);
        document.getElementById("confirmNewPassword").value = nextPassword;
        document.getElementById("passwordChangeForm").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(sent.url, "/api/account/password");
        assert.equal(sent.body.newPassword, nextPassword);
        assert.equal(dom.window.localStorage.length, 1); // theme only
        assert.deepEqual(errors, []);
        dom.window.close();
    });
    await t.test("Parola değişikliği CSRF ve mevcut parola doğrulaması gerektirir", async () => {
        const body = { currentPassword: oldPassword, newPassword: nextPassword };
        assert.equal((await request("/api/account/password", { method: "PUT", auth: session, body, csrf: false })).status, 403);
        assert.equal((await request("/api/account/password", { method: "PUT", auth: session, body: { ...body, currentPassword: "incorrect" } })).status, 400);
        assert.equal((await request("/api/account/password", { method: "PUT", auth: session, body: { ...body, newPassword: oldPassword } })).status, 400);
        assert.equal((await request("/api/account/password", { method: "PUT", auth: session, body: { ...body, newPassword: "short" } })).status, 400);
        assert.equal((await request("/api/account/password", { method: "PUT", auth: session, body: { ...body, userId: 2 } })).status, 400);
    });
    await t.test("Başarılı değişiklik tüm cihazları kapatır, diğer hesabı değiştirmez", async () => {
        otherSession = await login(oldPassword);
        const response = await request("/api/account/password", { method: "PUT", auth: session, body: { currentPassword: oldPassword, newPassword: nextPassword } });
        assert.equal(response.status, 200);
        assert.equal(response.cookie, "redforums_session=");
        assert.equal((await get(application.db, "SELECT COUNT(*) AS n FROM sessions WHERE user_id = 1")).n, 0);
        assert.equal((await request("/api/account/password", { method: "PUT", auth: otherSession, body: { currentPassword: oldPassword, newPassword: nextPassword } })).status, 401);
        assert.equal((await get(application.db, "SELECT password_hash FROM users WHERE id = 2")).password_hash, originalHash);
        const account = await get(application.db, "SELECT password_hash, must_change_password FROM users WHERE id = 1");
        assert.equal(account.must_change_password, 0);
        assert.ok(await bcrypt.compare(nextPassword, account.password_hash));
    });
    await t.test("Eski parola reddedilir, yeni parola normal yetkili oturum açar", async () => {
        assert.equal((await login(oldPassword)).status, 401);
        renewedSession = await login(nextPassword);
        assert.equal(renewedSession.status, 200);
        assert.equal(renewedSession.user.must_change_password, false);
        assert.equal((await request("/api/admin/dashboard", { auth: renewedSession })).status, 200);
    });
    await t.test("Yeni hesaplar işaretlenmez; yeniden başlatmak yenilemeyi tekrarlamaz", async () => {
        const added = await request("/api/register", { method: "POST", body: { username: "fresh", email: "fresh@example.test", password: nextPassword } });
        assert.equal(added.status, 201);
        assert.equal(added.data.user.must_change_password, false);
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => application.db.close(resolve));
        delete require.cache[require.resolve("../server")];
        application = require("../server");
        await application.ready;
        server = application.app.listen(0, "127.0.0.1");
        await once(server, "listening");
        origin = `http://127.0.0.1:${server.address().port}`;
        assert.equal((await get(application.db, "SELECT must_change_password FROM users WHERE username='legacy'")).must_change_password, 0);
        assert.equal((await get(application.db, "SELECT must_change_password FROM users WHERE username='fresh'")).must_change_password, 0);
        assert.equal((await request("/api/admin/dashboard", { auth: renewedSession })).status, 200);
    });
});
