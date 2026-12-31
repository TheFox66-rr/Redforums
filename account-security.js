"use strict";

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const OTPAuth = require("otpauth");
const QRCode = require("qrcode");
const { rateLimit } = require("express-rate-limit");
const { createMailer } = require("./mailer");

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("hex");
const validToken = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const { isEmailAddress: email } = require("./email-address");
const password = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= 72 && !value.includes("\0");
const codeInput = value => typeof value === "string" && value.length <= 80;
const fail = (res, status, message, code) => res.status(status).json({ error: message, ...(code ? { code } : {}) });
// Credential-state fingerprint, not a password verifier. Passwords use bcrypt
// (cost 12); mfa_secret contains AES-GCM ciphertext and mfa_enabled is a flag.
// Keep all credential fields here so outstanding challenges expire on changes.
const fingerprint = user => digest([user.password_hash, user.email, user.mfa_secret || "", user.mfa_enabled, user.auth_version].join("|"));

function createAccountSecurity(app, db, security, { mailer = createMailer(), clock = Date.now, encryptionKey = process.env.MFA_ENCRYPTION_KEY } = {}) {
    const run = (sql, values = []) => new Promise((resolve, reject) => db.run(sql, values, function (error) {
        error ? reject(error) : resolve({ changes: this.changes, lastID: this.lastID });
    }));
    const get = (sql, values = []) => new Promise((resolve, reject) => db.get(sql, values,
        (error, result) => error ? reject(error) : resolve(result)));
    const service = { mailer };
    let key = null;
    if (encryptionKey) {
        if (!/^[A-Za-z0-9+/]{43}=$/.test(encryptionKey) || Buffer.from(encryptionKey, "base64").length !== 32) {
            throw new Error("MFA_ENCRYPTION_KEY 32 baytlık base64 değer olmalı.");
        }
        key = Buffer.from(encryptionKey, "base64");
    }
    const secureCookie = process.env.NODE_ENV === "production" || (process.env.PUBLIC_ORIGIN || "").startsWith("https://");
    const challengeCookie = secureCookie ? "__Host-redforums_login" : "redforums_login";
    const cookieOptions = { httpOnly: true, sameSite: "strict", secure: secureCookie, path: "/" };
    security.setVerificationPolicy(() => service.mailer.enabled);

    function seal(secret, userId) {
        if (!key) throw new Error("İki aşamalı doğrulama henüz hazır değil.");
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(`RedForums:TOTP:v1:${userId}`));
        const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
        return JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: ciphertext.toString("base64") });
    }
    function unseal(text, userId) {
        if (!key) throw new Error("İki aşamalı doğrulama henüz hazır değil.");
        const encrypted = JSON.parse(text);
        if (encrypted.v !== 1) throw new Error("Geçersiz doğrulama verisi.");
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(encrypted.iv, "base64"));
        decipher.setAAD(Buffer.from(`RedForums:TOTP:v1:${userId}`));
        decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
        return Buffer.concat([decipher.update(Buffer.from(encrypted.data, "base64")), decipher.final()]).toString("utf8");
    }
    const totp = secret => new OTPAuth.TOTP({ issuer: "RedForums", label: "RedForums", algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) });
    const newRecoveryCodes = () => Array.from({ length: 10 }, () => crypto.randomBytes(10).toString("hex").match(/.{1,5}/g).join("-"));
    const recoveryHash = code => digest(code.toLowerCase().replace(/[-\s]/g, ""));
    async function factor(user, code) {
        if (!user.mfa_enabled) return true;
        if (!codeInput(code)) return false;
        const attempt = await run(`UPDATE users SET
            mfa_failures=CASE WHEN mfa_fail_window <= ? THEN 1 ELSE mfa_failures+1 END,
            mfa_fail_window=CASE WHEN mfa_fail_window <= ? THEN ? ELSE mfa_fail_window END,
            mfa_locked_until=CASE WHEN (CASE WHEN mfa_fail_window <= ? THEN 1 ELSE mfa_failures+1 END)>=10 THEN ? ELSE 0 END
            WHERE id=? AND mfa_enabled=1 AND mfa_locked_until <= ?`,
            [clock()-900000,clock()-900000,clock(),clock()-900000,clock()+900000,user.id,clock()]);
        if (!attempt.changes) return false;
        const succeed = async success => {
            if (success) await run("UPDATE users SET mfa_failures=0,mfa_fail_window=0,mfa_locked_until=0 WHERE id=?", [user.id]);
            return success;
        };
        const normalized = code.trim();
        if (/^[0-9]{6}$/.test(normalized)) {
            if (!key) return false;
            const delta = totp(unseal(user.mfa_secret, user.id)).validate({ token: normalized, timestamp: clock(), window: 1 });
            if (delta === null) return false;
            const counter = Math.floor(clock() / 30000) + delta;
            return succeed((await run(`UPDATE users SET mfa_last_counter = ? WHERE id = ? AND mfa_enabled = 1
                AND mfa_secret = ? AND (mfa_last_counter IS NULL OR mfa_last_counter < ?)`, [counter, user.id, user.mfa_secret, counter])).changes === 1);
        }
        const hash = recoveryHash(normalized);
        return succeed((await run(`UPDATE users SET mfa_recovery_hashes =
            (SELECT json_group_array(value) FROM json_each(mfa_recovery_hashes) WHERE value <> ?)
            WHERE id = ? AND mfa_enabled = 1 AND auth_version = ? AND EXISTS
            (SELECT 1 FROM json_each(mfa_recovery_hashes) WHERE value = ?)`, [hash, user.id, user.auth_version, hash])).changes === 1);
    }
    async function reauthenticate(userId, currentPassword, code) {
        const user = await get("SELECT * FROM users WHERE id = ? AND is_banned = 0", [userId]);
        if (!user || !password(currentPassword) || !await bcrypt.compare(currentPassword, user.password_hash)) return null;
        return await factor(user, code) ? user : null;
    }
    service.assertSecondFactor = async (userId, code, expectedAuthVersion) => {
        const user = await get("SELECT * FROM users WHERE id = ? AND is_banned = 0", [userId]);
        return Boolean(user && user.auth_version === expectedAuthVersion && await factor(user, code));
    };
    function backgroundMail(message) {
        void service.mailer.send(message).catch(error => {
            console.error("Hesap e-postası gönderilemedi:", error.code || error.name);
        });
    }
    async function issueEmailToken(user, purpose, target = user.email) {
        const token = randomToken();
        const now = clock();
        const inserted = await run(`INSERT INTO account_tokens(token_hash, user_id, purpose, target_email, credential_fingerprint, expires_at, created_at)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,purpose) DO UPDATE SET token_hash=excluded.token_hash,
            target_email=excluded.target_email, credential_fingerprint=excluded.credential_fingerprint,
            expires_at=excluded.expires_at, created_at=excluded.created_at, attempts=0 WHERE account_tokens.created_at <= ?`,
            [digest(token), user.id, purpose, target, fingerprint(user), now + (purpose === "verify" ? 86400000 : 1800000), now, now-60000]);
        if (inserted.changes !== 1) return false;
        const page = purpose === "reset" ? "sifre-sifirla.html" : "hesap.html";
        const link = new URL(page, service.mailer.origin + "/");
        link.hash = new URLSearchParams({ token, action: purpose }).toString();
        backgroundMail({ to: target,
            subject: purpose === "reset" ? "RedForums parola sıfırlama" : "RedForums e-posta doğrulama",
            text: `RedForums\n\n${purpose === "reset" ? "Parolanı sıfırlamak" : "E-posta adresini doğrulamak"} için aşağıdaki bağlantıyı aç:\n\n${link.href}\n\nBağlantı tek kullanımlıktır ve ${purpose === "verify" ? "24 saat" : "30 dakika"} geçerlidir. Bu işlemi sen istemediysen bu e-postayı yok say. Parolanı veya doğrulama kodlarını kimseyle paylaşma.` });
        await run("DELETE FROM account_tokens WHERE expires_at < ?", [now]);
        return true;
    }
    service.afterRegistration = async userId => {
        if (!service.mailer.enabled) return;
        const user = await get("SELECT * FROM users WHERE id = ?", [userId]);
        if (user && !user.email_verified_at) await issueEmailToken(user, "verify");
    };
    service.login = async (req, res, user) => {
        if (!user.mfa_enabled) return security.startSession(req, res, user, 200, "Giriş başarılı!", user.password_hash, { expectedAuthVersion: user.auth_version });
        const token = randomToken();
        await run("DELETE FROM login_challenges WHERE expires_at < ?", [clock()]);
        await run(`INSERT INTO login_challenges(token_hash,user_id,credential_fingerprint,expires_at,attempts)
            VALUES(?,?,?,?,0)`, [digest(token), user.id, fingerprint(user), clock()+300000]);
        res.cookie(challengeCookie, token, { ...cookieOptions, maxAge: 300000 });
        res.status(202).json({ mfaRequired: true, message: "Doğrulama uygulamasındaki kodu veya bir kurtarma kodunu gir." });
    };

    const publicLimiter = rateLimit({ keyGenerator: security.rateLimitKey, windowMs: 15*60*1000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla deneme. 15 dakika sonra tekrar deneyin." },
        handler(req,res,next,options) {
            if(req.rateLimit?.used===req.rateLimit?.limit+1) void security.reportEvent("auth_limit_reached",{source:"account_auth"});
            res.status(options.statusCode).json(options.message);
        } });
    const managementLimiter = rateLimit({ keyGenerator: security.rateLimitKey, windowMs: 15*60*1000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false,
        message: { error: "Çok fazla hesap güvenliği isteği. Daha sonra deneyin." },
        handler(req,res,next,options) {
            if(req.rateLimit?.used===req.rateLimit?.limit+1) void security.reportEvent("auth_limit_reached",{source:"account_management"});
            res.status(options.statusCode).json(options.message);
        } });
    app.use(["/api/password/forgot", "/api/password/reset", "/api/email/verify", "/api/login/mfa"], publicLimiter);
    app.use(["/api/account/email", "/api/account/mfa"], managementLimiter);
    app.get("/api/auth/config", (req, res) => res.json({ emailReady: service.mailer.enabled, totpReady: Boolean(key) }));
    app.get("/api/account/security", security.requireSession, async (req, res, next) => {
        try {
            const user = await get("SELECT * FROM users WHERE id = ?", [req.user.id]);
            res.json({ email: user.email, emailVerified: Boolean(user.email_verified_at), emailReady: service.mailer.enabled,
                mfaEnabled: Boolean(user.mfa_enabled), totpReady: Boolean(key), recoveryCodesRemaining: JSON.parse(user.mfa_recovery_hashes).length,
                mustChangePassword: Boolean(user.must_change_password) });
        } catch (error) { next(error); }
    });
    app.post("/api/account/email/send", security.requireSession, async (req, res, next) => {
        try {
            if (!service.mailer.enabled) return fail(res, 503, "E-posta gönderimi henüz kullanılamıyor.");
            const user = await get("SELECT * FROM users WHERE id = ?", [req.user.id]);
            if (!user.email_verified_at) await issueEmailToken(user, "verify");
            res.status(202).json({ message: "Adresin doğrulanmamışsa doğrulama yönergeleri gönderilecektir. Yeni istek için bir dakika bekle." });
        } catch (error) { next(error); }
    });
    app.post("/api/account/email/change", security.requireSession, async (req, res, next) => {
        try {
            if (!service.mailer.enabled) return fail(res, 503, "E-posta gönderimi henüz kullanılamıyor.");
            if (!email(req.body.email) || !password(req.body.currentPassword) || (req.body.code !== undefined && !codeInput(req.body.code))) return fail(res, 400, "E-posta veya doğrulama bilgileri geçersiz.");
            const user = await reauthenticate(req.user.id, req.body.currentPassword, req.body.code);
            if (!user) return fail(res, 400, "Parola veya ikinci doğrulama kodu geçersiz.");
            const target = req.body.email.toLowerCase();
            const taken = await get("SELECT id FROM users WHERE email = ? AND id <> ?", [target, user.id]);
            if (taken || target === user.email) return fail(res, 400, "Bu adres kullanılamıyor veya zaten hesabında kayıtlı.");
            await issueEmailToken(user, "change", target);
            res.status(202).json({ message: "Yeni adrese doğrulama yönergeleri gönderilecektir. Mevcut adresin doğrulama tamamlanana kadar korunur." });
        } catch (error) { next(error); }
    });
    app.post("/api/email/verify", async (req, res, next) => {
        try {
            if (!validToken(req.body.token)) return fail(res, 400, "Bağlantı geçersiz veya süresi dolmuş.");
            const challenge = await get("SELECT * FROM account_tokens WHERE token_hash = ? AND purpose IN ('verify','change') AND expires_at > ?", [digest(req.body.token), clock()]);
            const user = challenge && await get("SELECT * FROM users WHERE id = ? AND is_banned = 0", [challenge.user_id]);
            if (!user || fingerprint(user) !== challenge.credential_fingerprint) return fail(res, 400, "Bağlantı geçersiz veya süresi dolmuş.");
            const result = await run(`UPDATE users SET email = ?, email_verified_at = ?, auth_version = auth_version + 1
                WHERE id = ? AND password_hash = ? AND auth_version = ? AND EXISTS
                (SELECT 1 FROM account_tokens WHERE token_hash = ? AND expires_at > ?)`,
                [challenge.target_email, clock(), user.id, user.password_hash, user.auth_version, digest(req.body.token), clock()]);
            if (!result.changes) return fail(res, 400, "Bağlantı geçersiz veya süresi dolmuş.");
            security.clearSessionCookie(res);
            res.json({ message: "E-posta adresin doğrulandı. Hesabına yeniden giriş yapabilirsin." });
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT") return fail(res, 400, "Bu doğrulama bağlantısı artık kullanılamıyor.");
            next(error);
        }
    });
    app.post("/api/password/forgot", async (req, res, next) => {
        const started = clock();
        try {
            if (!service.mailer.enabled) return fail(res, 503, "Parola sıfırlama e-postaları henüz kullanılamıyor.");
            if (!email(req.body.email)) return fail(res, 400, "Geçerli bir e-posta adresi gir.");
            const user = await get("SELECT * FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND is_banned = 0", [req.body.email.toLowerCase()]);
            if (user) await issueEmailToken(user, "reset");
            await new Promise(resolve => setTimeout(resolve, Math.max(0, 200 - (clock()-started))));
            res.status(202).json({ message: "Adres doğrulanmış bir hesaba aitse parola sıfırlama yönergeleri gönderilecektir." });
        } catch (error) { next(error); }
    });
    app.post("/api/password/reset", async (req, res, next) => {
        try {
            if (!validToken(req.body.token) || !password(req.body.newPassword) || req.body.newPassword.length < 12 || !req.body.newPassword.trim()) return fail(res, 400, "Bağlantı veya yeni parola geçersiz.");
            const challenge = await get("SELECT * FROM account_tokens WHERE token_hash = ? AND purpose = 'reset' AND expires_at > ? AND attempts < 5", [digest(req.body.token), clock()]);
            const user = challenge && await get("SELECT * FROM users WHERE id = ? AND email_verified_at IS NOT NULL AND is_banned = 0", [challenge.user_id]);
            if (!user || fingerprint(user) !== challenge.credential_fingerprint) return fail(res, 400, "Bağlantı geçersiz veya süresi dolmuş.");
            if (await bcrypt.compare(req.body.newPassword, user.password_hash)) return fail(res, 400, "Önceki parolandan farklı bir parola belirle.");
            if (user.mfa_enabled) {
                if (!codeInput(req.body.code)) return fail(res, 400, "İkinci doğrulama kodu gerekli.", "MFA_REQUIRED");
                const attempt = await run("UPDATE account_tokens SET attempts=attempts+1 WHERE token_hash=? AND attempts<5 AND expires_at>?", [digest(req.body.token),clock()]);
                if (!attempt.changes || !await factor(user, req.body.code)) return fail(res, 400, "İkinci doğrulama kodu gerekli veya geçersiz.", "MFA_REQUIRED");
            }
            const hash = await bcrypt.hash(req.body.newPassword, 12);
            const result = await run(`UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?
                AND password_hash = ? AND auth_version = ? AND EXISTS
                (SELECT 1 FROM account_tokens WHERE token_hash = ? AND expires_at > ?)`,
                [hash, user.id, user.password_hash, user.auth_version, digest(req.body.token), clock()]);
            if (!result.changes) return fail(res, 400, "Bağlantı artık kullanılamıyor.");
            security.clearSessionCookie(res);
            res.json({ message: "Parolan yenilendi. Tüm oturumlar kapatıldı. Yeni parolanla giriş yap." });
        } catch (error) { next(error); }
    });
    app.post("/api/login/mfa", async (req, res, next) => {
        try {
            const values = (req.headers.cookie || "").split(";").map(value => value.trim()).filter(value => value.startsWith(challengeCookie+"="));
            const token = values.length === 1 ? values[0].slice(challengeCookie.length+1) : "";
            if (!validToken(token) || !codeInput(req.body.code)) return fail(res, 401, "Giriş doğrulaması geçersiz; yeniden giriş yap.");
            const challenge = await get("SELECT * FROM login_challenges WHERE token_hash = ? AND expires_at > ? AND attempts < 5", [digest(token), clock()]);
            const user = challenge && await get("SELECT * FROM users WHERE id = ? AND is_banned = 0 AND mfa_enabled = 1", [challenge.user_id]);
            if (!user || fingerprint(user) !== challenge.credential_fingerprint) return fail(res, 401, "Giriş doğrulaması geçersiz; yeniden giriş yap.");
            const attempt = await run("UPDATE login_challenges SET attempts=attempts+1 WHERE token_hash=? AND attempts < 5 AND expires_at > ?", [digest(token), clock()]);
            if (!attempt.changes || !await factor(user, req.body.code)) return fail(res, 400, "Kod geçersiz veya daha önce kullanıldı. Yeni bir kod dene.");
            const consumed = await run("DELETE FROM login_challenges WHERE token_hash = ? AND expires_at > ?", [digest(token), clock()]);
            if (!consumed.changes) return fail(res, 401, "Giriş doğrulaması artık kullanılamıyor.");
            res.clearCookie(challengeCookie, cookieOptions);
            await security.startSession(req, res, user, 200, "Giriş başarılı!", user.password_hash, { mfaValidated: true, expectedAuthVersion: user.auth_version });
        } catch (error) { next(error); }
    });
    app.post("/api/account/mfa/setup", security.requireSession, async (req, res, next) => {
        try {
            if (!key) return fail(res, 503, "İki aşamalı doğrulama şu anda kullanılamıyor.");
            const user = await reauthenticate(req.user.id, req.body.currentPassword, req.body.code);
            if (!user || user.mfa_enabled) return fail(res, 400, "Parola geçersiz veya doğrulama zaten etkin.");
            const secret = new OTPAuth.Secret({ size: 20 }).base32;
            const pending = await run(`INSERT INTO mfa_enrollments(user_id,secret,expires_at,credential_fingerprint)
                SELECT id,?,?,? FROM users WHERE id=? AND password_hash=? AND mfa_enabled=0
                ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret, expires_at=excluded.expires_at,
                credential_fingerprint=excluded.credential_fingerprint, attempts=0`,
                [seal(secret,user.id),clock()+600000,fingerprint(user),user.id,user.password_hash]);
            if (!pending.changes) return fail(res, 409, "Hesap bilgileri değişti; yeniden giriş yap.");
            const uri = new OTPAuth.TOTP({ issuer: "RedForums", label: user.username, algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) }).toString();
            res.json({ secret, qrDataUrl: await QRCode.toDataURL(uri, { width: 240, margin: 2 }), message: "Kodu uygulamana ekle, ardından uygulamadaki kodla kurulumu onayla." });
        } catch (error) { next(error); }
    });
    app.post("/api/account/mfa/confirm", security.requireSession, async (req, res, next) => {
        try {
            if (!key || !codeInput(req.body.code) || !/^\d{6}$/.test(req.body.code)) return fail(res, 400, "Geçerli bir doğrulama kodu gir.");
            const user = await get("SELECT * FROM users WHERE id = ? AND mfa_enabled = 0", [req.user.id]);
            const pending = user && await get("SELECT * FROM mfa_enrollments WHERE user_id = ? AND expires_at > ?", [user.id, clock()]);
            if (!pending || pending.attempts >= 5 || fingerprint(user) !== pending.credential_fingerprint) return fail(res, 400, "Kurulum süresi dolmuş; yeniden başlat.");
            const attempt = await run("UPDATE mfa_enrollments SET attempts=attempts+1 WHERE user_id=? AND secret=? AND attempts<5", [user.id,pending.secret]);
            if (!attempt.changes) return fail(res, 400, "Kurulumu yeniden başlat.");
            const delta = totp(unseal(pending.secret,user.id)).validate({ token: req.body.code, timestamp: clock(), window: 1 });
            if (delta === null) return fail(res, 400, "Kod geçersiz. Yeni bir kod dene.");
            const codes = newRecoveryCodes();
            const result = await run(`UPDATE users SET auth_version=auth_version+1, mfa_enabled=1, mfa_secret=?, mfa_last_counter=?, mfa_recovery_hashes=?
                WHERE id=? AND mfa_enabled=0 AND password_hash=? AND auth_version=?
                AND EXISTS (SELECT 1 FROM mfa_enrollments WHERE user_id=? AND expires_at>? AND secret=?)`,
                [pending.secret,Math.floor(clock()/30000)+delta,JSON.stringify(codes.map(recoveryHash)),user.id,user.password_hash,user.auth_version,user.id,clock(),pending.secret]);
            if (!result.changes) return fail(res, 409, "Kurulum artık geçerli değil.");
            security.clearSessionCookie(res);
            res.json({ recoveryCodes: codes, message: "İki aşamalı doğrulama etkin. Kurtarma kodlarını güvenli bir yerde sakla; yalnızca bir kez gösterilir. Yeniden giriş yap." });
        } catch (error) { next(error); }
    });
    for (const action of ["disable", "recovery"]) {
        app.post(`/api/account/mfa/${action}`, security.requireSession, async (req, res, next) => {
            try {
                const user = await reauthenticate(req.user.id, req.body.currentPassword, req.body.code);
                if (!user || !user.mfa_enabled) return fail(res, 400, "Parola veya ikinci doğrulama kodu geçersiz.");
                const codes = action === "recovery" ? newRecoveryCodes() : [];
                const update = action === "disable" ? "mfa_enabled=0,mfa_secret=NULL,mfa_last_counter=NULL,mfa_recovery_hashes='[]',auth_version=auth_version+1" : "mfa_recovery_hashes=?,auth_version=auth_version+1";
                const values = action === "disable" ? [] : [JSON.stringify(codes.map(recoveryHash))];
                const result = await run(`UPDATE users SET ${update} WHERE id=? AND mfa_enabled=1 AND password_hash=? AND auth_version=?`, [...values,user.id,user.password_hash,user.auth_version]);
                if (!result.changes) return fail(res, 409, "Hesap bilgileri değişti; yeniden giriş yap.");
                security.clearSessionCookie(res);
                res.json({ ...(action === "recovery" ? { recoveryCodes: codes } : {}), message: "Hesap güvenliği güncellendi. Tüm oturumlar kapatıldı; yeniden giriş yap." });
            } catch (error) { next(error); }
        });
    }
    service.initialize = async () => {
        const columns = await new Promise((resolve, reject) => db.all("PRAGMA table_info(users)", [], (error, rows) => error ? reject(error) : resolve(rows)));
        for (const [name, definition] of Object.entries({ email_verified_at: "INTEGER", mfa_enabled: "INTEGER NOT NULL DEFAULT 0",
            mfa_secret: "TEXT", mfa_last_counter: "INTEGER", mfa_recovery_hashes: "TEXT NOT NULL DEFAULT '[]'", auth_version: "INTEGER NOT NULL DEFAULT 0",
            mfa_failures: "INTEGER NOT NULL DEFAULT 0", mfa_fail_window: "INTEGER NOT NULL DEFAULT 0", mfa_locked_until: "INTEGER NOT NULL DEFAULT 0" })) {
            if (!columns.some(column => column.name === name)) await run(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
        }
        await run(`CREATE TABLE IF NOT EXISTS account_tokens(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,
            purpose TEXT NOT NULL,target_email TEXT NOT NULL,credential_fingerprint TEXT NOT NULL,expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,UNIQUE(user_id,purpose),FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)`);
        await run(`CREATE TABLE IF NOT EXISTS login_challenges(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,
            credential_fingerprint TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)`);
        await run(`CREATE TABLE IF NOT EXISTS mfa_enrollments(user_id INTEGER PRIMARY KEY,secret TEXT NOT NULL,
            expires_at INTEGER NOT NULL,credential_fingerprint TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)`);
        await run(`CREATE TRIGGER IF NOT EXISTS revoke_account_credentials AFTER UPDATE OF password_hash,email,email_verified_at,mfa_enabled,mfa_secret,auth_version ON users
            WHEN OLD.password_hash IS NOT NEW.password_hash OR OLD.email IS NOT NEW.email OR OLD.email_verified_at IS NOT NEW.email_verified_at
            OR OLD.mfa_enabled IS NOT NEW.mfa_enabled OR OLD.mfa_secret IS NOT NEW.mfa_secret OR OLD.auth_version IS NOT NEW.auth_version
            BEGIN DELETE FROM sessions WHERE user_id=NEW.id; DELETE FROM account_tokens WHERE user_id=NEW.id;
            DELETE FROM login_challenges WHERE user_id=NEW.id; DELETE FROM mfa_enrollments WHERE user_id=NEW.id; END`);
        await run("DELETE FROM account_tokens WHERE expires_at < ?", [clock()]);
        await run("DELETE FROM login_challenges WHERE expires_at < ?", [clock()]);
        await run("DELETE FROM mfa_enrollments WHERE expires_at < ?", [clock()]);
    };
    return service;
}
module.exports = { createAccountSecurity };
