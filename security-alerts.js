"use strict";

const { createMailer } = require("./mailer");
const WINDOW = 30 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const RETENTION = 7 * 24 * HOUR;
const HOURLY_LIMIT = 6;
const DAILY_LIMIT = 24;
const MAX_PENDING = 200;
const TITLES = Object.freeze({
    backup_failed: "Otomatik yedekleme başarısız",
    auth_limit_reached: "Giriş veya hesap güvenliği deneme sınırına ulaşıldı",
    admin_role_changed: "Yönetici tarafından kullanıcı rolü değiştirildi",
    admin_ban_changed: "Yönetici tarafından ban durumu değiştirildi",
    configuration_test: "Güvenlik bildirimleri test mesajı"
});

// Only these server-generated primitives may enter the queue, logs or emails.
function safeDetails(details = {}) {
    if (!details || typeof details !== "object") details = {};
    const result = {};
    for (const name of ["actorId", "targetId"]) {
        if (Number.isSafeInteger(details[name]) && details[name] > 0) result[name] = details[name];
    }
    if (["user", "admin"].includes(details.role)) result.role = details.role;
    if (typeof details.banned === "boolean") result.banned = details.banned;
    if (["login_register", "account_auth", "account_management"].includes(details.source)) result.source = details.source;
    return result;
}

function createSecurityAlerts(db, { env = process.env, mailer = createMailer(env), clock = Date.now,
    logger = console, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (env.SECURITY_ALERTS_ENABLED && !["true", "false"].includes(env.SECURITY_ALERTS_ENABLED)) throw new Error("SECURITY_ALERTS_ENABLED true veya false olmalı.");
    const enabled = env.SECURITY_ALERTS_ENABLED === "true";
    const username = env.SECURITY_ALERT_USERNAME || "";
    if (enabled && (!/^[a-zA-Z0-9_]{3,32}$/.test(username) || !mailer.enabled)) {
        throw new Error("Güvenlik bildirimi için yönetici kullanıcı adı ve çalışan e-posta yapılandırması gerekli.");
    }
    const run = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function (error) {
        error ? reject(error) : resolve({ changes: this.changes });
    }));
    const get = (sql, args = []) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row)));
    let queue = Promise.resolve(), ticking = null, timer = null, running = false, lastError = null;
    const recipient = () => get(`SELECT id,email FROM users WHERE username=? AND role='admin'
        AND is_banned=0 AND email_verified_at IS NOT NULL`, [username.toLowerCase()]);
    const validRecipient = user => user && typeof user.email === "string" && user.email.length <= 254 && /^[^\s<>"@]+@[^\s<>"@]+\.[^\s<>"@]+$/.test(user.email);
    const failure = code => { lastError = code; logger.error("Güvenlik bildirimi:", code); };
    async function initialize() {
        if (!enabled) return;
        await run(`CREATE TABLE IF NOT EXISTS security_alert_outbox (
            event_key TEXT PRIMARY KEY,event_type TEXT NOT NULL,details TEXT NOT NULL,
            occurrences INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,last_at INTEGER NOT NULL,
            due_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,sent_at INTEGER,
            lease_until INTEGER NOT NULL DEFAULT 0,last_error TEXT)`);
        await run(`CREATE TABLE IF NOT EXISTS security_alert_budget (hour INTEGER PRIMARY KEY,attempts INTEGER NOT NULL DEFAULT 0)`);
        await run("CREATE TABLE IF NOT EXISTS security_alert_state(name TEXT PRIMARY KEY,value INTEGER NOT NULL)");
        await run("CREATE INDEX IF NOT EXISTS security_alert_due ON security_alert_outbox(sent_at,due_at)");
    }
    function record(type, details = {}) {
        if (!enabled || !Object.hasOwn(TITLES, type)) return Promise.resolve(false);
        const safe = safeDetails(details);
        queue = queue.then(async () => {
            const now = clock();
            if (type.startsWith("admin_")) logger.info("Güvenlik olayı:", JSON.stringify({ event: type, ...safe }));
            await run("DELETE FROM security_alert_outbox WHERE last_at < ?", [now - RETENTION]);
            await run("DELETE FROM security_alert_budget WHERE hour < ?", [Math.floor((now - RETENTION) / HOUR)]);
            const eventKey = `${type}:${Math.floor(now / WINDOW)}`;
            const existing = await get("SELECT event_key FROM security_alert_outbox WHERE event_key=?", [eventKey]);
            if (!existing) {
                const count = await get("SELECT COUNT(*) AS n FROM security_alert_outbox WHERE sent_at IS NULL");
                if (count.n >= MAX_PENDING) { failure("ALERT_QUEUE_FULL"); return false; }
                if (!type.startsWith("admin_")) logger.info("Güvenlik olayı:", JSON.stringify({ event: type, ...safe }));
            }
            await run(`INSERT INTO security_alert_outbox(event_key,event_type,details,created_at,last_at,due_at)
                VALUES(?,?,?,?,?,?) ON CONFLICT(event_key) DO UPDATE SET
                occurrences=occurrences+1,last_at=excluded.last_at,details=excluded.details`,
            [eventKey,type,JSON.stringify(safe),now,now,now]);
            return true;
        }).catch(() => { failure("ALERT_QUEUE_WRITE_FAILED"); return false; });
        return queue;
    }
    async function flush() {
        await queue;
        if (!enabled) return;
        for (let i = 0; i < HOURLY_LIMIT; i++) {
            const now = clock(), hour = Math.floor(now / HOUR);
            const event = await get(`SELECT * FROM security_alert_outbox WHERE sent_at IS NULL
                AND due_at<=? AND lease_until<=? AND last_at>=? ORDER BY created_at,event_key LIMIT 1`, [now,now,now-RETENTION]);
            if (!event) return;
            const user = await recipient();
            if (!validRecipient(user)) { if(lastError!=="VERIFIED_ADMIN_RECIPIENT_REQUIRED")failure("VERIFIED_ADMIN_RECIPIENT_REQUIRED");return; }
            const claimed = await run(`UPDATE security_alert_outbox SET lease_until=? WHERE event_key=? AND sent_at IS NULL AND lease_until<=?`, [now+60000,event.event_key,now]);
            if (!claimed.changes) continue;
            await run("INSERT OR IGNORE INTO security_alert_budget(hour,attempts) VALUES(?,0)", [hour]);
            const dayHour=Math.floor(hour/24)*24;
            const budget = await run(`UPDATE security_alert_budget SET attempts=attempts+1 WHERE hour=? AND attempts<?
                AND (SELECT COALESCE(SUM(attempts),0) FROM security_alert_budget WHERE hour>=? AND hour<?)<?`,
            [hour,HOURLY_LIMIT,dayHour,dayHour+24,DAILY_LIMIT]);
            if (!budget.changes) {
                await run("UPDATE security_alert_outbox SET lease_until=0,due_at=? WHERE event_key=?", [(hour+1)*HOUR,event.event_key]);
                return;
            }
            // Recheck after claiming. A demoted/banned/unverified account cannot receive queued alerts.
            const current = await recipient();
            if (!validRecipient(current) || current.id !== user.id || current.email !== user.email) {
                await run("UPDATE security_alert_outbox SET lease_until=0,due_at=? WHERE event_key=?", [now+60000,event.event_key]);
                lastError = "VERIFIED_ADMIN_RECIPIENT_REQUIRED"; return;
            }
            try {
                const fields = safeDetails(JSON.parse(event.details));
                const labels={actorId:"İşlemi yapan kullanıcı ID",targetId:"Hedef kullanıcı ID",role:"Yeni rol",banned:"Banlı",source:"Deneme grubu"};
                const detailsText = Object.entries(fields).map(([key,value]) => `${labels[key]}: ${value}`).join("\n");
                await mailer.send({ to: current.email, subject: `[RedForums Güvenlik] ${TITLES[event.event_type]}`,
                    text: `${TITLES[event.event_type]}\n\nİlk olay (UTC): ${new Date(event.created_at).toISOString()}\nSon olay (UTC): ${new Date(event.last_at).toISOString()}\nBu pencerede kaydedilen olay: ${event.occurrences}\n${detailsText}\n\nBu mesaj parola, doğrulama kodu veya oturum bilgisi içermez. Siteye kendi kayıtlı adresinden girerek yönetici panelini ve Railway günlüklerini kontrol et. Aynı olay türü 30 dakikalık pencerede bir kez bildirilir.` });
                await run("UPDATE security_alert_outbox SET sent_at=?,attempts=attempts+1,lease_until=0,last_error=NULL WHERE event_key=?", [clock(),event.event_key]);
                lastError = null;
                logger.info("Güvenlik bildirimi sağlayıcı tarafından kabul edildi:", event.event_type);
            } catch {
                const attempts = event.attempts + 1;
                const delay = Math.min(HOUR,60000 * (2 ** Math.min(attempts-1,6)));
                await run("UPDATE security_alert_outbox SET attempts=attempts+1,lease_until=0,due_at=?,last_error='MAIL_DELIVERY_FAILED' WHERE event_key=?", [clock()+delay,event.event_key]);
                failure("MAIL_DELIVERY_FAILED");
                return;
            }
        }
    }
    function tick() {
        if (ticking) return ticking;
        ticking = flush().catch(() => failure("ALERT_DISPATCH_FAILED")).finally(() => {
            ticking = null;
            if (running) { timer=setTimer(()=>{ if(running) void tick(); },60000);timer?.unref?.(); }
        });
        return ticking;
    }
    async function status() {
        if (!enabled) return { enabled: false };
        await queue;
        const user=await recipient();
        const counts=await get("SELECT SUM(CASE WHEN sent_at IS NULL THEN 1 ELSE 0 END) AS pending,MAX(sent_at) AS lastSentAt FROM security_alert_outbox");
        const failed=await get("SELECT last_error FROM security_alert_outbox WHERE sent_at IS NULL AND last_error IS NOT NULL ORDER BY last_at DESC LIMIT 1");
        return { enabled:true,recipientReady:Boolean(validRecipient(user)),pending:counts.pending||0,lastSentAt:counts.lastSentAt||null,
            lastError:lastError||failed?.last_error||null,dedupeMinutes:30,hourlyAttemptLimit:HOURLY_LIMIT,dailyAttemptLimit:DAILY_LIMIT,retentionDays:7 };
    }
    return { enabled,initialize,record,tick,status,
        async start(){
            if(!enabled||running)return;
            running=true;
            try {
                const marker=`initial_test:${username.toLowerCase()}`;
                if(!await get("SELECT name FROM security_alert_state WHERE name=?",[marker]) && await record("configuration_test")) {
                    await run("INSERT OR IGNORE INTO security_alert_state(name,value) VALUES(?,1)",[marker]);
                }
            } catch { failure("ALERT_QUEUE_READ_FAILED"); }
            await tick();
        },
        async stop(){running=false;if(timer)clearTimer(timer);await queue;await ticking;}
    };
}
module.exports = { createSecurityAlerts, safeDetails };
