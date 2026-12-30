"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { once } = require("node:events");
const { spawnSync } = require("node:child_process");
const { JSDOM, VirtualConsole, CookieJar } = require("jsdom");

test("RedForums güvenlik ve işlev regresyonları", async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "redforums-test-"));
    process.env.DB_PATH = path.join(directory, "test.db");
    process.env.NODE_ENV = "development";
    delete process.env.PUBLIC_ORIGIN;
    delete process.env.TRUST_PROXY;
    const { app, db, ready } = require("../server");
    await ready;
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
        assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(directory, { recursive: true, force: true });
    });
    const sql = (query, values = []) => new Promise((resolve, reject) => {
        db.run(query, values, function (error) { error ? reject(error) : resolve(this); });
    });
    const row = (query, values = []) => new Promise((resolve, reject) => {
        db.get(query, values, (error, result) => error ? reject(error) : resolve(result));
    });
    async function request(url, { method = "GET", body, session, headers = {} } = {}) {
        const h = { ...headers };
        if (session) {
            h.Cookie = session.cookie;
            h["X-CSRF-Token"] = session.csrfToken;
        }
        if (!["GET", "HEAD"].includes(method)) {
            if (!("Origin" in h)) h.Origin = origin;
            if (!("Content-Type" in h)) h["Content-Type"] = "application/json";
        }
        const response = await fetch(origin + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        return { status: response.status, data, headers: response.headers };
    }
    async function register(username) {
        const result = await request("/api/register", { method: "POST", body: { username, email: `${username}@example.test`, password: "A long test password 2026" } });
        assert.equal(result.status, 201, JSON.stringify(result.data));
        assert.equal(result.data.user.role, "user");
        assert.equal(result.data.token, undefined);
        const setCookie = result.headers.get("set-cookie");
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /SameSite=Strict/i);
        assert.match(setCookie, /Path=\//i);
        return { ...result.data, cookie: setCookie.split(";")[0] };
    }
    let alice, bob, founder, topicId, entryId, commentId;

    await t.test("RF-02: kaynak, DB, dotfile ve dizin erişimleri kapalı", async () => {
        for (const url of ["/server.js", "/security.js", "/redforums.db", "/redforums.db-wal", "/redforums.db-shm", "/.env", "/.git/config", "/package.json", "/package-lock.json", "/node_modules/express/package.json", "/public/admin.html", "/public/../server.js", "/%73erver.js", "/public%2fadmin.html", "/scripts/set-admin.js", "/test/security.test.js"]) {
            assert.equal((await request(url)).status, 404, url);
        }
        assert.equal((await request("/server.js", { method: "HEAD" })).status, 404);
        assert.equal((await request("/backups/redforums-20261230T030000000Z-deadbeef.db")).status, 404);
        assert.equal((await request("/backups.js")).status, 404);
        assert.equal((await request("/index.html")).status, 200);
        const response = await request("/");
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("x-powered-by"), null);
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.match(response.headers.get("content-security-policy"), /script-src 'self';/);
        assert.match(response.headers.get("content-security-policy"), /script-src-attr 'none'/);
    });
    await t.test("RF-01/RF-03: anonim admin erişimi ve eski Bearer oturumları reddedilir", async () => {
        assert.equal((await request("/admin.html")).status, 401);
        assert.equal((await request("/api/admin/dashboard")).status, 401);
        assert.equal((await request("/api/admin/backups")).status, 401);
        assert.equal((await request("/api/admin/dashboard", { headers: { Authorization: "Bearer obsolete-session" } })).status, 401);
        assert.equal((await request("/api/session")).data.user, null);
    });
    await t.test("HttpOnly kayıt oturumları ve kullanıcı adına göre admin olmaması", async () => {
        alice = await register("alice");
        bob = await register("bob");
        founder = await register("raymond");
        const session = await request("/api/session", { session: alice });
        assert.equal(session.data.user.username, "alice");
        assert.equal(session.headers.get("cache-control"), "no-store");
        const stored = await row("SELECT token_hash FROM sessions WHERE user_id = ?", [alice.user.id]);
        assert.notEqual(stored.token_hash, alice.cookie.split("=")[1]);
        const user = await row("SELECT password_hash FROM users WHERE id = ?", [alice.user.id]);
        assert.notEqual(user.password_hash, "A long test password 2026");
    });
    await t.test("Standart kullanıcı HTML ve bütün admin API işlemlerinden reddedilir", async () => {
        for (const session of [alice, founder]) {
            assert.equal((await request("/admin.html", { session })).status, 403);
            assert.equal((await request("/api/admin/dashboard", { session })).status, 403);
            assert.equal((await request("/api/admin/backups", { session })).status, 403);
            for (const action of ["role", "ban"]) {
                assert.equal((await request(`/api/admin/users/${bob.user.id}/${action}`, { method: "PUT", session })).status, 403);
            }
        }
    });
    await t.test("CSRF, köken ve JSON kontrolleri yazma işlemini engeller", async () => {
        const body = { category: "yazilim", title: "test", content: "içerik" };
        assert.equal((await request("/api/topics", { method: "POST", body, session: { ...alice, csrfToken: "" } })).status, 403);
        assert.equal((await request("/api/topics", { method: "POST", body, session: alice, headers: { Origin: "https://untrusted.example" } })).status, 403);
        assert.equal((await request("/api/login", { method: "POST", body: {}, headers: { Origin: "https://untrusted.example" } })).status, 403);
        assert.equal((await request("/api/topics", { method: "POST", body, session: alice, headers: { "Content-Type": "text/plain" } })).status, 415);
        assert.equal((await request("/api/topics", { method: "POST", body, session: alice, headers: { Origin: "" } })).status, 403);
        const preflight = await request("/api/topics", { method: "OPTIONS", headers: { Origin: "https://untrusted.example" } });
        assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    });
    await t.test("Konu, entry, beğeni ve yorum işlemleri çalışır", async () => {
        const created = await request("/api/topics", { method: "POST", session: alice, body: { category: "yazilim", title: "<img src=x onerror=alert(1)>", content: "**test** ve `kod`" } });
        assert.equal(created.status, 201);
        topicId = created.data.topic.id;
        let detail = await request(`/api/topics/${topicId}`);
        entryId = detail.data.entries[0].id;
        assert.equal((await request(`/api/entries/${entryId}/like`, { method: "POST", session: bob })).status, 200);
        const commented = await request(`/api/entries/${entryId}/comments`, { method: "POST", session: bob, body: { content: "yorum" } });
        assert.equal(commented.status, 201);
        commentId = commented.data.id;
        detail = await request(`/api/topics/${topicId}`, { session: bob });
        assert.equal(detail.data.entries[0].user_liked, true);
        assert.equal(detail.data.entries[0].comments.length, 1);
        assert.equal((await request(`/api/topics/${topicId}?username=bob`)).data.entries[0].user_liked, false);
        assert.equal((await request(`/api/topics/${topicId}/entries`, { method: "POST", session: bob, body: { content: "yanıt" } })).status, 201);
    });
    await t.test("İçerik ve profil sahipliği sunucuda kontrol edilir", async () => {
        for (const method of ["PUT", "DELETE"]) {
            assert.equal((await request(`/api/entries/${entryId}`, { method, session: bob, body: method === "PUT" ? { content: "değiştir" } : undefined })).status, 403);
            assert.equal((await request(`/api/comments/${commentId}`, { method, session: alice, body: method === "PUT" ? { content: "değiştir" } : undefined })).status, 403);
        }
        assert.equal((await request(`/api/topics/${topicId}`, { method: "DELETE", session: bob })).status, 403);
        assert.equal((await request("/api/users/alice/bio", { method: "PUT", session: bob, body: { bio: "başkasının profili" } })).status, 403);
        assert.equal((await request("/api/users/alice/bio", { method: "PUT", session: alice, body: { bio: "yeni biyografi" } })).status, 200);
        const spoof = await request("/api/users/bob?viewer=bob", { session: alice });
        assert.equal(spoof.data.isOwner, false);
        assert.deepEqual(spoof.data.likedEntries, []);
        assert.deepEqual(spoof.data.recommendations, []);
        assert.equal((await request("/api/users/bob?viewer=bob")).data.isOwner, false);
        assert.equal((await request("/api/users/bob", { session: bob })).data.likedEntries.length, 1);
    });
    await t.test("Bozuk ve aşırı büyük girdiler kontrollü reddedilir", async () => {
        for (const body of [{ title: [], category: "oyun", content: "abc" }, { title: "a", category: "oyun", content: " " }, { title: "a", category: "gecersiz", content: "abc" }]) {
            assert.equal((await request("/api/topics", { method: "POST", session: alice, body })).status, 400);
        }
        assert.equal((await request("/api/users/alice/bio", { method: "PUT", session: alice, body: { bio: {} } })).status, 400);
        assert.equal((await request("/api/topics?category=a&category=b")).status, 400);
        assert.equal((await request("/api/topics/1bad")).status, 400);
        assert.equal((await request("/api/topics", { method: "POST", session: alice, body: { content: "x".repeat(70000) } })).status, 413);
        const malformed = await fetch(origin + "/api/topics", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{" });
        assert.equal(malformed.status, 400);
        assert.doesNotMatch(await malformed.text(), /SyntaxError|server\.js|stack/);
        assert.equal((await request("/api/register", { method: "POST", body: { username: "test", email: "test@example.test", password: "short" } })).status, 400);
        assert.equal((await request("/api/register", { method: "POST", body: { username: "test", email: "test@example.test", password: "A long test password 2026", role: "admin" } })).status, 400);
    });
    await t.test("Admin rol değişikliği bir sonraki istekte etkili olur", async () => {
        await sql("UPDATE users SET role = 'admin' WHERE id = ?", [alice.user.id]);
        assert.equal((await request("/admin.html", { session: alice })).status, 200);
        const dashboard = await request("/api/admin/dashboard", { session: alice });
        assert.equal(dashboard.status, 200);
        const backups = await request("/api/admin/backups", { session: alice });
        assert.equal(backups.status, 200);
        assert.equal(backups.data.retentionCopies, 7);
        assert.equal(backups.data.sameVolume, true);
        assert.equal(dashboard.data.users[0].password_hash, undefined);
        assert.equal((await request(`/api/admin/users/${alice.user.id}/role`, { method: "PUT", session: alice })).status, 400);
        await sql("UPDATE users SET role = 'user' WHERE id = ?", [alice.user.id]);
        assert.equal((await request("/api/admin/dashboard", { session: alice })).status, 403);
        await sql("UPDATE users SET role = 'admin' WHERE id = ?", [alice.user.id]);
    });
    await t.test("Ban oturumları iptal eder; ban kalkınca eski oturum geri gelmez", async () => {
        assert.equal((await request(`/api/admin/users/${bob.user.id}/ban`, { method: "PUT", session: alice })).status, 200);
        assert.equal((await request("/api/notifications", { session: bob })).status, 401);
        assert.equal((await request(`/api/admin/users/${bob.user.id}/ban`, { method: "PUT", session: alice })).status, 200);
        assert.equal((await request("/api/notifications", { session: bob })).status, 401);
    });
    await t.test("Bildirimler sadece sahibine açıktır", async () => {
        const notifications = await request("/api/notifications", { session: alice });
        assert.equal(notifications.status, 200);
        assert.ok(notifications.data.notifications.length >= 1);
        assert.equal((await request("/api/notifications/read-all", { method: "PUT", session: alice })).status, 200);
    });
    await t.test("Tarayıcı: eski localStorage admin verisi güven kaynağı değildir", async () => {
        const virtualConsole = new VirtualConsole();
        const errors = [];
        virtualConsole.on("jsdomError", error => errors.push(error));
        const dom = await JSDOM.fromURL(origin + "/index.html", {
            resources: "usable", runScripts: "dangerously", virtualConsole,
            beforeParse(window) {
                window.localStorage.setItem("redforums_token", "obsolete-session");
                window.localStorage.setItem("redforums_current_user", JSON.stringify({ username: "raymond", role: "admin" }));
                window.fetch = (input, options) => fetch(new URL(input, origin), options);
                window.Headers = Headers;
            }
        });
        await new Promise(resolve => dom.window.addEventListener("load", resolve));
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(dom.window.getCurrentUser(), null);
        assert.equal(dom.window.localStorage.getItem("redforums_token"), null);
        assert.equal(dom.window.document.getElementById("adminNavLink"), null);
        assert.equal(dom.window.document.querySelector("#featuredTitle img"), null);
        assert.match(dom.window.document.getElementById("featuredTitle").textContent, /<img/);
        assert.deepEqual(errors.map(error => error.message), []);
        dom.window.close();
    });
    await t.test("Oturumlu bütün sayfalar CSP uyumlu scriptlerle açılır ve güvenli içerik gösterir", async () => {
        for (const page of ["index.html", "kategori.html?kat=yazilim", `baslik.html?id=${topicId}`, "profil.html?user=alice", "admin.html"]) {
            const virtualConsole = new VirtualConsole();
            const errors = [];
            virtualConsole.on("jsdomError", error => errors.push(error.message));
            const jar = new CookieJar();
            jar.setCookieSync(alice.cookie + "; Path=/; HttpOnly; SameSite=Strict", origin);
            const dom = await JSDOM.fromURL(origin + "/" + page, {
                resources: "usable", runScripts: "dangerously", virtualConsole, cookieJar: jar,
                beforeParse(window) {
                    window.Headers = Headers;
                    window.alert = message => errors.push("alert: " + message);
                    window.fetch = (input, options = {}) => {
                        const headers = new Headers(options.headers);
                        headers.set("Cookie", jar.getCookieStringSync(origin));
                        if (options.method && options.method !== "GET") headers.set("Origin", origin);
                        return fetch(new URL(input, origin), { ...options, headers });
                    };
                }
            });
            await new Promise(resolve => dom.window.addEventListener("load", resolve));
            await new Promise(resolve => setTimeout(resolve, 120));
            assert.equal(dom.window.getCurrentUser().username, "alice", page);
            assert.equal(dom.window.document.cookie, "", page);
            assert.deepEqual(errors, [], page);
            assert.equal(dom.window.document.querySelector("img, svg, iframe, script:not([src])"), null, page);
            if (page === "admin.html") {
                assert.equal(dom.window.document.getElementById("statUsers").textContent, "3");
                const topicTab = dom.window.document.getElementById("tabBtn-topics");
                topicTab.click();
                assert.ok(topicTab.classList.contains("active"));
                assert.match(dom.window.document.getElementById("adminTabContent").textContent, /<img/);
            }
            dom.window.close();
        }
    });
    await t.test("Süresi dolan oturum reddedilir", async () => {
        await sql("UPDATE sessions SET expires_at = 0 WHERE user_id = ?", [founder.user.id]);
        assert.equal((await request("/api/notifications", { session: founder })).status, 401);
    });
    await t.test("Giriş ve çıkış çalışır; çıkıştan sonra çerez tekrar kullanılamaz", async () => {
        const login = await request("/api/login", { method: "POST", body: { identifier: "alice", password: "A long test password 2026" } });
        assert.equal(login.status, 200);
        const session = { ...login.data, cookie: login.headers.get("set-cookie").split(";")[0] };
        assert.equal((await request("/api/logout", { method: "POST", session })).status, 200);
        assert.equal((await request("/api/admin/dashboard", { session })).status, 401);
        assert.equal((await request("/api/notifications", { session: alice })).status, 200);
    });
    await t.test("Giriş denemesi sınırı uygulanır", async () => {
        let status = 0;
        for (let i = 0; i < 12 && status !== 429; i++) {
            status = (await request("/api/login", { method: "POST", body: { identifier: "missing", password: "wrong password" } })).status;
        }
        assert.equal(status, 429);
    });
});

test("Markdown ve sayfa kaynakları XSS regresyonları", async t => {
    const publicDir = path.join(__dirname, "..", "public");
    const window = new JSDOM("<!doctype html><body></body>", { url: "https://forum.example/", runScripts: "outside-only" }).window;
    window.eval(fs.readFileSync(path.join(publicDir, "auth.js"), "utf8"));
    window.eval(fs.readFileSync(path.join(publicDir, "markdown.js"), "utf8"));
    t.after(() => window.close());
    for (const input of [
        '<img src=x onerror="alert(1)">', '<svg onload=alert(1)>',
        'https://example.test/" onclick="alert(1)',
        '`https://example.test/` **bold**',
        '```html\n</code><script>alert(1)</script>\n```',
        '@@MD_CODE_BLOCK_0@@ ```js\n<img src=x onerror=alert(1)>\n```',
        '[link](javascript:alert(1))', '&quot; onmouseover=alert(1)',
        '> <iframe srcdoc="<script>alert(1)</script>"></iframe>'
    ]) {
        const container = window.document.createElement("div");
        container.innerHTML = window.renderMarkdown(input);
        assert.equal(container.querySelector("img,svg,script,iframe,object,embed"), null, input);
        for (const element of container.querySelectorAll("*")) {
            for (const attribute of element.attributes) assert.ok(!attribute.name.startsWith("on"), input);
        }
        for (const anchor of container.querySelectorAll("a")) assert.ok(["http:", "https:"].includes(new URL(anchor.href).protocol));
    }
    assert.match(window.renderMarkdown("**kalın** ve `kod`"), /<strong>kalın<\/strong>/);
    for (const filename of fs.readdirSync(publicDir)) {
        const source = fs.readFileSync(path.join(publicDir, filename), "utf8");
        if (filename.endsWith(".html")) {
            assert.doesNotMatch(source, /<script\s*>|\sonclick\s*=/i, filename);
        }
        if (filename.endsWith(".js")) new vm.Script(source, { filename });
        assert.doesNotMatch(source, /localStorage\.setItem\(["']redforums_(?:token|current_user)/, filename);
    }
});

test("Üretim ayarları HTTPS gerektirir ve Secure çerez üretir", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "redforums-production-"));
    const cwd = path.join(__dirname, "..");
    try {
        const env = { ...process.env, NODE_ENV: "production", DB_PATH: path.join(directory, "production.db"), PUBLIC_ORIGIN: "", TRUST_PROXY: "" };
        const missing = spawnSync(process.execPath, ["-e", "require('./server')"], { cwd, env, encoding: "utf8", timeout: 15000 });
        assert.notEqual(missing.status, 0);
        assert.match(missing.stderr, /HTTPS PUBLIC_ORIGIN/);
        env.PUBLIC_ORIGIN = "https://forum.example.test";
        const code = `
            const assert = require('node:assert/strict');
            const { app, db, ready } = require('./server');
            ready.then(() => {
                const server = app.listen(0, '127.0.0.1', async () => {
                    try {
                        const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/register', {
                            method: 'POST', headers: { Origin: 'https://forum.example.test', 'Content-Type': 'application/json' },
                            body: JSON.stringify({ username: 'secure_user', email: 'secure@example.test', password: 'A long test password 2026' })
                        });
                        assert.equal(response.status, 201);
                        const cookie = response.headers.get('set-cookie');
                        assert.match(cookie, /^__Host-redforums_session=/);
                        assert.match(cookie, /; Secure/);
                        assert.match(cookie, /; HttpOnly/);
                        assert.match(cookie, /SameSite=Strict/);
                        assert.doesNotMatch(cookie, /Domain=/i);
                        assert.match(response.headers.get('strict-transport-security'), /max-age=/);
                        console.log('Secure cookie OK');
                    } catch(error) { console.error(error); process.exitCode = 1; }
                    finally { server.close(() => db.close()); }
                });
            }).catch(error => { console.error(error); db.close(); process.exitCode = 1; });
        `;
        const secure = spawnSync(process.execPath, ["-e", code], { cwd, env, encoding: "utf8", timeout: 15000 });
        assert.equal(secure.status, 0, secure.stderr);
        assert.match(secure.stdout, /Secure cookie OK/);
    } finally {
        assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
