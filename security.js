"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { createClientIdentity } = require("./client-ip");
const { isEmailAddress } = require("./email-address");

const SESSION_AGE = 12 * 60 * 60 * 1000;
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("hex");
const safeToken = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function installSecurity(app, db, { onSecurityEvent = async () => {} } = {}) {
    function reportEvent(type, details) {
        return Promise.resolve().then(() => onSecurityEvent(type, details)).catch(() => {
            console.error("Güvenlik olayı kaydedilemedi: ALERT_REPORT_FAILED");
        });
    }
    let requiresVerifiedEmail = () => false;
    const production = process.env.NODE_ENV === "production";
    let publicOrigin = null;
    if (process.env.PUBLIC_ORIGIN) {
        const configured = new URL(process.env.PUBLIC_ORIGIN);
        if (!["http:", "https:"].includes(configured.protocol) || configured.username || configured.password || configured.pathname !== "/" || configured.search || configured.hash) {
            throw new Error("PUBLIC_ORIGIN yalnızca site kökeni olmalı (ör. https://forum.example.com).");
        }
        publicOrigin = configured.origin;
    }
    if (production && (!publicOrigin || !publicOrigin.startsWith("https://"))) {
        throw new Error("Üretimde HTTPS PUBLIC_ORIGIN zorunludur.");
    }
    if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY);
    const clientIdentity = createClientIdentity();
    app.disable("x-powered-by");
    const secure = production || Boolean(publicOrigin && publicOrigin.startsWith("https://"));
    const cookieName = secure ? "__Host-redforums_session" : "redforums_session";
    const cookieOptions = { httpOnly: true, secure, sameSite: "strict", path: "/" };
    const publicDir = path.join(__dirname, "public");

    const run = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (error) {
            if (error) reject(error);
            else resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
    const get = (sql, params = []) => new Promise((resolve, reject) => {
        db.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
    function serverError(res, error) {
        // Never log request bodies, cookies, passwords or session identifiers.
        console.error("Sunucu işlemi başarısız: SERVER_REQUEST_FAILED");
        if (!res.headersSent) res.status(500).json({ error: "İşlem tamamlanamadı." });
    }

    app.use(helmet({
        contentSecurityPolicy: { directives: {
            defaultSrc: ["'self'"], scriptSrc: ["'self'"], scriptSrcAttr: ["'none'"],
            styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"],
            connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"],
            frameAncestors: ["'none'"], formAction: ["'self'"],
            upgradeInsecureRequests: secure ? [] : null
        } },
        strictTransportSecurity: secure ? { maxAge: 31536000, includeSubDomains: false } : false,
        referrerPolicy: { policy: "same-origin" }
    }));
    app.use((req, res, next) => {
        res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
        res.set("Cache-Control", "no-store");
        next();
    });
    app.use("/api", clientIdentity.middleware);
    app.use("/api", rateLimit({
        keyGenerator: clientIdentity.keyGenerator,
        windowMs: 15 * 60 * 1000, limit: 1000,
        standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla istek. Lütfen daha sonra deneyin." }
    }));
    const authLimiter = rateLimit({
        keyGenerator: clientIdentity.keyGenerator,
        windowMs: 15 * 60 * 1000, limit: 10,
        standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla giriş/kayıt denemesi. 15 dakika sonra tekrar deneyin." },
        handler(req, res, next, options) {
            if (req.rateLimit?.used === req.rateLimit?.limit + 1) void reportEvent("auth_limit_reached", { source: "login_register" });
            res.status(options.statusCode).json(options.message);
        }
    });
    app.use(["/api/login", "/api/register"], authLimiter);
    app.use("/api/account/password", rateLimit({
        keyGenerator: clientIdentity.keyGenerator,
        windowMs: 15 * 60 * 1000, limit: 10,
        standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla parola değiştirme denemesi. 15 dakika bekleyin." }
    }));
    const writeLimiter = rateLimit({
        keyGenerator: clientIdentity.keyGenerator,
        windowMs: 60 * 1000, limit: 60,
        skip: req => ["GET", "HEAD", "OPTIONS"].includes(req.method),
        standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla değişiklik isteği. Bir dakika bekleyin." }
    });
    app.use("/api", writeLimiter);

    // JSON-only writes plus exact Origin validation protect login/registration too.
    // No CORS policy is enabled: this application is strictly same-origin.
    app.use("/api", (req, res, next) => {
        if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
        const contentType = (req.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (contentType !== "application/json") return res.status(415).json({ error: "JSON gövdesi gerekli." });
        const expectedOrigin = publicOrigin || `${req.protocol}://${req.get("host")}`;
        if (req.get("origin") !== expectedOrigin || req.get("sec-fetch-site") === "cross-site") {
            return res.status(403).json({ error: "İstek kökeni doğrulanamadı." });
        }
        next();
    });
    app.use(express.json({ limit: "64kb", strict: true }));

    function readCookie(req) {
        const parts = (req.headers.cookie || "").split(";").map(value => value.trim());
        const matches = parts.filter(value => value.startsWith(cookieName + "="));
        if (matches.length !== 1) return null;
        const value = matches[0].slice(cookieName.length + 1);
        return safeToken(value) ? value : null;
    }

    async function loadSession(req, res, next) {
        try {
            const token = readCookie(req);
            if (!token) return next();
            const session = await get(`
                SELECT s.token_hash, s.csrf_token, u.id, u.username, u.email, u.role, u.is_banned, u.must_change_password,
                    u.email_verified_at, u.mfa_enabled
                FROM sessions s JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ?`, [hash(token), Date.now()]);
            if (!session || session.is_banned) {
                res.clearCookie(cookieName, cookieOptions);
                return next();
            }
            req.user = { id: session.id, username: session.username, email: session.email, role: session.role,
                must_change_password: session.must_change_password === 1,
                mfa_enabled: session.mfa_enabled === 1, email_verified: Boolean(session.email_verified_at),
                email_verification_required: requiresVerifiedEmail() && !session.email_verified_at };
            req.session = { tokenHash: session.token_hash, csrfToken: session.csrf_token };
            next();
        } catch (error) { next(error); }
    }
    app.use(loadSession);

    function requireSession(req, res, next) {
        if (!req.user) return res.status(401).json({ error: "Oturum geçersiz. Lütfen giriş yapın." });
        if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
            const supplied = req.get("X-CSRF-Token");
            if (!safeToken(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(req.session.csrfToken))) {
                return res.status(403).json({ error: "İstek doğrulaması başarısız. Sayfayı yenileyin." });
            }
        }
        if (req.user.must_change_password && !["/api/account/password", "/api/logout", "/api/account/security"].includes(req.path)) {
            return res.status(403).json({ code: "PASSWORD_CHANGE_REQUIRED", error: "Devam etmeden önce profilinizden parolanızı yenileyin." });
        }
        if (req.user.email_verification_required && !["/api/account/security", "/api/account/email/send", "/api/account/email/change", "/api/account/password", "/api/logout"].includes(req.path)) {
            return res.status(403).json({ code: "EMAIL_VERIFICATION_REQUIRED", error: "Devam etmeden önce e-posta adresini doğrula." });
        }
        next();
    }
    function requireAdmin(req, res, next) {
        if (req.user?.role !== "admin") return res.status(403).json({ error: "Yönetici yetkisi gerekli." });
        next();
    }

    async function startSession(req, res, user, status, message, expectedPasswordHash, { mfaValidated = false, expectedAuthVersion } = {}) {
        const account = await get("SELECT id, username, email, role, is_banned, must_change_password, mfa_enabled, email_verified_at, auth_version FROM users WHERE id = ? AND password_hash = ?", [user.id, expectedPasswordHash]);
        if (!account || account.is_banned) return res.status(401).json({ error: "Giriş bilgileri değişti. Tekrar giriş yapın." });
        if (expectedAuthVersion !== undefined && account.auth_version !== expectedAuthVersion) return res.status(401).json({ error: "Hesap güvenliği değişti. Yeniden giriş yapın." });
        if (account.mfa_enabled && !mfaValidated) return res.status(401).json({ error: "İkinci doğrulama gerekli." });
        const token = randomToken();
        const csrfToken = randomToken();
        const now = Date.now();
        // Rotate an existing session when login/register succeeds.
        if (req.session) await run("DELETE FROM sessions WHERE token_hash = ?", [req.session.tokenHash]);
        await run("DELETE FROM sessions WHERE expires_at <= ?", [now]);
        // The credential check and session insert share one SQL statement so a
        // concurrent password change cannot authenticate the previous password.
        const inserted = await run(`INSERT INTO sessions(token_hash, user_id, csrf_token, expires_at, created_at)
            SELECT ?, id, ?, ?, ? FROM users WHERE id = ? AND password_hash = ? AND is_banned = 0 AND mfa_enabled = ? AND auth_version = ?`,
            [hash(token), csrfToken, now + SESSION_AGE, now, user.id, expectedPasswordHash, account.mfa_enabled, account.auth_version]);
        if (inserted.changes !== 1) return res.status(401).json({ error: "Giriş bilgileri değişti. Tekrar giriş yapın." });
        await run(`DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
            (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10)`, [user.id, user.id]);
        res.cookie(cookieName, token, { ...cookieOptions, maxAge: SESSION_AGE });
        res.status(status).json({ message, user: { id: account.id, username: account.username, email: account.email,
            role: account.role, must_change_password: account.must_change_password === 1,
            mfa_enabled: account.mfa_enabled === 1, email_verified: Boolean(account.email_verified_at),
            email_verification_required: requiresVerifiedEmail() && !account.email_verified_at }, csrfToken });
    }

    app.get("/api/session", (req, res) => {
        res.json({ user: req.user || null, csrfToken: req.session?.csrfToken || null });
    });
    app.post("/api/logout", requireSession, async (req, res, next) => {
        try {
            await run("DELETE FROM sessions WHERE token_hash = ?", [req.session.tokenHash]);
            res.clearCookie(cookieName, cookieOptions);
            res.json({ message: "Oturum kapatıldı." });
        } catch (error) { next(error); }
    });
    app.get("/session.js", (req, res) => {
        // Escaping '<' also keeps legacy names from ending script contexts.
        const json = JSON.stringify({ user: req.user || null, csrfToken: req.session?.csrfToken || null })
            .replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
        res.type("application/javascript").send(`window.RED_FORUMS_SESSION = ${json};`);
    });

    app.get("/admin.html", requireSession, requireAdmin, (req, res) => {
        res.sendFile(path.join(publicDir, "admin.html"));
    });
    // Deliberate allowlist, not a directory mount. Adding a secret/DB file to
    // either project root or public/ must never silently expose it.
    const allowedFiles = new Set([
        "index.html", "baslik.html", "kategori.html", "profil.html", "giris.html", "kayit.html",
        "auth.js", "markdown.js", "auth.css", "style.css", "redforums-ui.css",
        "index-page.js", "baslik-page.js", "kategori-page.js", "profil-page.js", "admin-page.js", "password.js",
        "theme.css", "theme-init.js", "hesap.html", "sifremi-unuttum.html", "sifre-sifirla.html", "iki-adim.html", "account.js"
    ]);
    app.use((req, res, next) => {
        if (!["GET", "HEAD"].includes(req.method)) return next();
        const filename = req.path === "/" ? "index.html" : req.path.slice(1);
        if (!allowedFiles.has(filename)) return next();
        res.sendFile(path.join(publicDir, filename));
    });

    async function initialize() {
        // Queued after the application's schema initialization.
        const pragmas = await get("PRAGMA foreign_keys");
        if (!pragmas?.foreign_keys) throw new Error("SQLite foreign_keys etkinleştirilemedi.");
        await run(`CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
            csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )`);
        await run("CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)");
        await run("CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at)");
        const columns = await new Promise((resolve, reject) => db.all("PRAGMA table_info(users)", [],
            (error, rows) => error ? reject(error) : resolve(rows)));
        if (!columns.some(column => column.name === "must_change_password")) {
            await run("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
        }
        await run("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
        const rotationId = "2026-12-public-db-password-rotation-v1";
        if (!await get("SELECT id FROM schema_migrations WHERE id = ?", [rotationId])) {
            // Startup runs before listen(), so the migration transaction cannot
            // interleave with a request. This marker prevents repeating a reset.
            await run("BEGIN IMMEDIATE");
            try {
                await run("UPDATE users SET must_change_password = 1");
                await run("DELETE FROM sessions");
                await run("INSERT INTO schema_migrations(id, applied_at) VALUES (?, ?)", [rotationId, Date.now()]);
                await run("COMMIT");
            } catch (error) {
                await run("ROLLBACK");
                throw error;
            }
        }
        // Changing a password and invalidating all sessions are atomic, even
        // if a password is changed by another local maintenance tool later.
        await run(`CREATE TRIGGER IF NOT EXISTS revoke_sessions_on_password_change
            AFTER UPDATE OF password_hash ON users
            WHEN OLD.password_hash <> NEW.password_hash
            BEGIN DELETE FROM sessions WHERE user_id = NEW.id; END`);
        // Verify required schema instead of accepting a half-initialized DB.
        await get("SELECT id, username, email, password_hash, role, is_banned, bio FROM users LIMIT 1");
        for (const table of ["topics", "entries", "entry_likes", "entry_comments", "notifications"]) {
            await get(`SELECT * FROM ${table} LIMIT 1`);
        }
        for (const name of allowedFiles) if (!fs.existsSync(path.join(publicDir, name))) throw new Error(`Arayüz dosyası eksik: ${name}`);
        await run("DELETE FROM sessions WHERE expires_at <= ?", [Date.now()]);
    }
    function errorHandler(error, req, res, next) {
        if (res.headersSent) return next(error);
        if (error.type === "entity.too.large") return res.status(413).json({ error: "İstek boyutu sınırı aşıldı." });
        if (error instanceof SyntaxError || error instanceof URIError) return res.status(400).json({ error: "Geçersiz istek." });
        if (error.status === 404) return res.status(404).json({ error: "Kaynak bulunamadı." });
        serverError(res, error);
    }
    const revokeSessions = userId => run("DELETE FROM sessions WHERE user_id = ?", [userId]);
    const clearSessionCookie = res => res.clearCookie(cookieName, cookieOptions);
    return { requireSession, requireAdmin, startSession, serverError, initialize, errorHandler, revokeSessions, clearSessionCookie, reportEvent,
        rateLimitKey: clientIdentity.keyGenerator,
        setVerificationPolicy: policy => { requiresVerifiedEmail = policy; } };
}

function validateApiInput(req, res, next) {
    const fail = message => res.status(400).json({ error: message });
    const body = req.body || {};
    if (typeof body !== "object" || Array.isArray(body)) return fail("Geçersiz veri biçimi.");
    req.body = body;
    const id = req.path.match(/^\/(?:admin\/users|topics|entries|comments|notifications)\/([^/]+)/)?.[1];
    if (id && id !== "read-all" && (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id)))) {
        return fail("Geçersiz kayıt kimliği.");
    }
    for (const [key, value] of Object.entries(req.query)) {
        if (typeof value !== "string" || value.length > (key === "q" ? 200 : 64)) return fail("Geçersiz sorgu.");
    }
    if (["GET", "HEAD", "OPTIONS", "DELETE"].includes(req.method)) return next();
    const string = (name, max, min = 1) => typeof body[name] === "string" &&
        body[name].trim().length >= min && body[name].length <= max && !body[name].includes("\u0000");
    const password = name => typeof body[name] === "string" && body[name].length > 0 &&
        Buffer.byteLength(body[name], "utf8") <= 72 && !body[name].includes("\u0000");
    if (req.path === "/register") {
        if (!string("username", 32, 3) || !/^[a-zA-Z0-9_]{3,32}$/.test(body.username)) return fail("Kullanıcı adı 3–32 harf, rakam veya alt çizgi olmalı.");
        if (!string("email", 254) || !isEmailAddress(body.email)) return fail("Geçerli bir e-posta girin.");
        if (!password("password") || body.password.length < 12 || !body.password.trim()) return fail("Şifre en az 12 karakter, en fazla 72 UTF-8 bayt olmalı.");
        if (Object.keys(body).some(key => !["username", "email", "password"].includes(key))) return fail("Geçersiz kayıt alanı.");
    } else if (req.path === "/login") {
        if (!string("identifier", 254) || !password("password")) return fail("Geçersiz giriş bilgileri.");
    } else if (req.path === "/account/password") {
        if (req.method !== "PUT" || !password("currentPassword") || !password("newPassword") ||
            body.newPassword.length < 12 || !body.newPassword.trim() ||
            (body.code !== undefined && (typeof body.code !== "string" || body.code.length > 80)) ||
            Object.keys(body).some(key => !["currentPassword", "newPassword", "code"].includes(key))) {
            return fail("Mevcut parola gerekli; yeni parola en az 12 karakter, en fazla 72 UTF-8 bayt olmalı.");
        }
    } else if (req.method === "POST" && req.path === "/topics") {
        if (!string("title", 180) || !string("content", 20000) || !string("category", 16) ||
            !["tarih", "bilim", "siyaset", "yazilim", "oyun"].includes(body.category.trim().toLowerCase())) return fail("Kategori, başlık veya içerik geçersiz.");
    } else if (/^\/users\/[^/]+\/bio$/.test(req.path)) {
        if (!string("bio", 240, 0)) return fail("Biyografi metin olmalı ve 240 karakteri aşmamalı.");
    } else if ((req.method === "PUT" && /^\/(?:entries|comments)\/[0-9]+$/.test(req.path)) ||
        (req.method === "POST" && /^\/(?:topics\/[0-9]+\/entries|entries\/[0-9]+\/comments)$/.test(req.path))) {
        if (!string("content", 20000)) return fail("İçerik boş olamaz ve 20000 karakteri aşamaz.");
    }
    next();
}

module.exports = { installSecurity, validateApiInput };
