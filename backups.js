"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const sqlite3 = require("sqlite3");

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 7;
const BACKUP_HOUR_UTC = 3;
const FILE_PATTERN = /^redforums-(\d{8}T\d{9}Z)-[a-f0-9]{8}\.db$/;
const stamp = milliseconds => new Date(milliseconds).toISOString().replace(/[-:.]/g, "");

function timestamp(filename) {
    const match = FILE_PATTERN.exec(filename);
    if (!match) return null;
    const text = match[1];
    const milliseconds = Date.parse(`${text.slice(0,4)}-${text.slice(4,6)}-${text.slice(6,8)}T${text.slice(9,11)}:${text.slice(11,13)}:${text.slice(13,15)}.${text.slice(15,18)}Z`);
    return Number.isFinite(milliseconds) && stamp(milliseconds) === text ? milliseconds : null;
}

function scheduledBefore(milliseconds) {
    const date = new Date(milliseconds);
    date.setUTCHours(BACKUP_HOUR_UTC, 0, 0, 0);
    if (date.getTime() > milliseconds) date.setUTCDate(date.getUTCDate() - 1);
    return date.getTime();
}

async function verifyDatabase(filename, { selfContained = false } = {}) {
    const database = await new Promise((resolve, reject) => {
        const connection = new sqlite3.Database(filename, selfContained ? sqlite3.OPEN_READWRITE : sqlite3.OPEN_READONLY,
            error => error ? reject(error) : resolve(connection));
    });
    try {
        if (selfContained) {
            // The online backup can inherit WAL mode. Checkpoint only the new
            // snapshot and switch it to DELETE mode before publishing one file.
            const mode = await new Promise((resolve, reject) => database.get("PRAGMA journal_mode=DELETE", [],
                (error, result) => error ? reject(error) : resolve(result)));
            if (Object.values(mode)[0] !== "delete") throw new Error("Yedek tek dosyaya dönüştürülemedi.");
            const tables = await new Promise((resolve, reject) => database.all(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users','sessions','account_tokens','login_challenges','mfa_enrollments','security_alert_outbox','security_alert_budget')", [],
                (error, result) => error ? reject(error) : resolve(result)));
            for (const name of ["sessions", "account_tokens", "login_challenges", "mfa_enrollments", "security_alert_outbox", "security_alert_budget"]) {
                if (tables.some(table => table.name === name)) await new Promise((resolve, reject) => database.run(`DELETE FROM ${name}`, [],
                    error => error ? reject(error) : resolve()));
            }
            if (tables.some(table => table.name === "users")) {
                const columns = await new Promise((resolve, reject) => database.all("PRAGMA table_info(users)", [],
                    (error, result) => error ? reject(error) : resolve(result)));
                if (columns.some(column => column.name === "must_change_password")) {
                    await new Promise((resolve, reject) => database.run("UPDATE users SET must_change_password = 1", [],
                        error => error ? reject(error) : resolve()));
                }
                // A restore must not revive recovery codes spent after the snapshot.
                // Keep TOTP enabled; users must use their app and generate new codes.
                if (columns.some(column => column.name === "mfa_recovery_hashes")) {
                    await new Promise((resolve, reject) => database.run("UPDATE users SET mfa_recovery_hashes='[]'", [],
                        error => error ? reject(error) : resolve()));
                }
            }
        }
        const rows = await new Promise((resolve, reject) => database.all("PRAGMA integrity_check", [],
            (error, result) => error ? reject(error) : resolve(result)));
        if (rows.length !== 1 || Object.values(rows[0])[0] !== "ok") {
            const error = new Error("SQLite yedeği bütünlük kontrolünden geçmedi.");
            error.code = "BACKUP_INTEGRITY_FAILED";
            throw error;
        }
    } finally {
        await new Promise((resolve, reject) => database.close(error => error ? reject(error) : resolve()));
    }
}

function copyDatabase(database, filename) {
    return new Promise((resolve, reject) => {
        const handle = database.backup(filename, error => {
            if (error) return reject(error);
            handle.step(-1, (stepError, complete) => {
                handle.finish(finishError => {
                    if (stepError || finishError) reject(stepError || finishError);
                    else if (!complete) reject(new Error("SQLite yedeği tamamlanmadı."));
                    else resolve();
                });
            });
        });
    });
}

class BackupService {
    constructor(database, { directory, clock = Date.now, logger = console,
        setTimer = setTimeout, clearTimer = clearTimeout, offsite = null, onFailure = async () => {} } = {}) {
        if (!directory) throw new Error("Yedek klasörü gerekli.");
        this.database = database;
        this.directory = path.resolve(directory);
        this.clock = clock;
        this.logger = logger;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.enabled = false;
        this.running = null;
        this.timer = null;
        this.lastError = null;
        this.offsite = offsite;
        this.ticking = null;
        this.onFailure = onFailure;
    }

    async ensureDirectory() {
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        const info = await fs.lstat(this.directory);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Yedek klasörü gerçek bir klasör olmalı.");
    }

    async list() {
        let entries;
        try {
            const info = await fs.lstat(this.directory);
            if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Geçersiz yedek klasörü.");
            entries = await fs.readdir(this.directory, { withFileTypes: true });
        } catch (error) {
            if (error.code === "ENOENT") return [];
            throw error;
        }
        const copies = [];
        for (const entry of entries) {
            const created = timestamp(entry.name);
            if (created === null || !entry.isFile()) continue;
            try {
                const info = await fs.lstat(path.join(this.directory, entry.name));
                if (!info.isFile() || info.isSymbolicLink()) continue;
                copies.push({ filename: entry.name, createdAt: new Date(created).toISOString(), sizeBytes: info.size });
            } catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        return copies.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.filename.localeCompare(a.filename));
    }

    create() {
        if (this.running) return this.running;
        this.running = this.createOnce().finally(() => { this.running = null; });
        return this.running;
    }

    async createOnce() {
        await this.ensureDirectory();
        const lockPath = path.join(this.directory, ".backup.lock");
        let lock;
        try {
            lock = await fs.open(lockPath, "wx", 0o600);
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
            const info = await fs.lstat(lockPath);
            // Recover a lock left by a terminated deployment. A running backup
            // normally lasts seconds; only a regular lock older than 1h is stale.
            if (!info.isFile() || info.isSymbolicLink() || this.clock() - info.mtimeMs < 60 * 60 * 1000) {
                const busy = new Error("Başka bir yedekleme devam ediyor.");
                busy.code = "BACKUP_BUSY";
                throw busy;
            }
            await fs.unlink(lockPath);
            lock = await fs.open(lockPath, "wx", 0o600);
        }
        const suffix = crypto.randomBytes(4).toString("hex");
        const lockOwner = crypto.randomUUID();
        const filename = `redforums-${stamp(this.clock())}-${suffix}.db`;
        const finalPath = path.join(this.directory, filename);
        const temporary = path.join(this.directory, `.partial-${suffix}-${Date.now()}.db`);
        try {
            await lock.writeFile(lockOwner, "utf8");
            const reserved = await fs.open(temporary, "wx", 0o600);
            await reserved.close();
            await copyDatabase(this.database, temporary);
            await verifyDatabase(temporary, { selfContained: true });
            const completed = await fs.open(temporary, "r+");
            try { await completed.sync(); } finally { await completed.close(); }
            await fs.rename(temporary, finalPath);
            // Never prune older snapshots until a new snapshot is verified and
            // atomically published. Unknown filenames and symlinks are ignored.
            const copies = await this.list();
            for (const old of copies.slice(RETENTION)) {
                const oldPath = path.join(this.directory, old.filename);
                try {
                    const info = await fs.lstat(oldPath);
                    if (info.isFile() && !info.isSymbolicLink()) await fs.unlink(oldPath);
                } catch (error) { if (error.code !== "ENOENT") throw error; }
            }
            this.lastError = null;
            this.logger.info(`SQLite yedeği doğrulandı: ${filename}; saklama sınırı ${RETENTION} kopya.`);
            return filename;
        } finally {
            // Only remove this invocation's temporary file and lock.
            try {
                for (const suffix of ["", "-wal", "-shm", "-journal"]) {
                    await fs.unlink(temporary + suffix).catch(error => { if (error.code !== "ENOENT") throw error; });
                }
            } finally {
                await lock.close();
                try {
                    const info = await fs.lstat(lockPath);
                    if (info.isFile() && !info.isSymbolicLink() && await fs.readFile(lockPath, "utf8") === lockOwner) {
                        await fs.unlink(lockPath);
                    }
                } catch (error) { if (error.code !== "ENOENT") throw error; }
            }
        }
    }

    async ensureDaily() {
        const copies = await this.list();
        if (!copies.length || Date.parse(copies[0].createdAt) < scheduledBefore(this.clock())) {
            return this.create();
        }
        return null;
    }

    tick() {
        if (this.ticking) return this.ticking;
        this.ticking = this.tickOnce().finally(() => { this.ticking = null; });
        return this.ticking;
    }

    async tickOnce() {
        let delay;
        try {
            await this.ensureDaily();
            await this.syncOffsiteLatest();
            this.lastError = null;
            delay = scheduledBefore(this.clock()) + DAY - this.clock();
        } catch (error) {
            const code = error.code || error.name;
            this.lastError = /^[A-Za-z0-9_]{1,60}$/.test(code || "") ? code : "BACKUP_FAILED";
            this.logger.error("Otomatik yedekleme adımı tamamlanamadı:", this.lastError);
            try { await this.onFailure(); } catch { this.logger.error("Yedek hata bildirimi kaydedilemedi: ALERT_REPORT_FAILED"); }
            delay = 15 * 60 * 1000;
        }
        if (this.enabled) {
            this.timer = this.setTimer(() => { if (this.enabled) void this.tick(); }, Math.max(1000, delay));
            this.timer?.unref?.();
        }
    }

    async start() {
        if (this.enabled) return;
        this.enabled = true;
        await this.tick();
    }

    async stop() {
        this.enabled = false;
        if (this.timer) this.clearTimer(this.timer);
        await this.ticking?.catch(() => {});
        await this.running?.catch(() => {});
        await this.offsite?.stop();
    }

    async syncOffsiteLatest() {
        if (!this.offsite) return;
        const copies = await this.list();
        if (!copies.length) throw new Error("Gönderilebilecek yerel yedek yok.");
        await this.offsite.sync(path.join(this.directory, copies[0].filename));
        this.logger.info(`Disk dışı şifreli yedek geri indirilerek doğrulandı: ${copies[0].filename}`);
    }

    async status() {
        const copies = await this.list();
        return { enabled: this.enabled, interval: "daily", hourUTC: BACKUP_HOUR_UTC,
            retentionCopies: RETENTION, sameVolume: true, lastError: this.lastError,
            lastSuccessfulAt: copies[0]?.createdAt || null,
            nextScheduledAt: new Date(scheduledBefore(this.clock()) + DAY).toISOString(), backups: copies,
            offsite: this.offsite?.status() || { enabled: false } };
    }
}

module.exports = { BackupService, verifyDatabase, scheduledBefore, timestamp };
