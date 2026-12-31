"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const sqlite3 = require("sqlite3");
const { BackupService, verifyDatabase, scheduledBefore } = require("../backups");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const run = (db, sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, error => error ? reject(error) : resolve()));
const get = (db, sql) => new Promise((resolve, reject) => db.get(sql, [], (error, row) => error ? reject(error) : resolve(row)));
const close = db => new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
const silent = { info() {}, error() {} };

test("Tutarlı SQLite yedekleri, güvenli saklama ve günlük zamanlama", async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "redforums-backups-"));
    const source = path.join(folder, "source.db");
    const directory = path.join(folder, "backups");
    const database = new sqlite3.Database(source);
    let closed = false;
    t.after(async () => {
        if (!closed) await close(database);
        assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir()) + path.sep));
        await fs.rm(folder, { recursive: true, force: true });
    });
    await run(database, "PRAGMA journal_mode=WAL");
    await run(database, "PRAGMA wal_autocheckpoint=0");
    await run(database, "CREATE TABLE notes(id INTEGER PRIMARY KEY, content TEXT)");
    await run(database, "INSERT INTO notes(content) VALUES (?)", ["committed data"]);
    await run(database, "CREATE TABLE users(id INTEGER PRIMARY KEY, password_hash TEXT, must_change_password INTEGER,mfa_recovery_hashes TEXT)");
    await run(database, "INSERT INTO users VALUES (1, 'fixture-hash', 0, '[\"fixture-recovery-hash\"]')");
    await run(database, "CREATE TABLE sessions(id INTEGER PRIMARY KEY)");
    await run(database, "INSERT INTO sessions VALUES (1)");
    for (const name of ["account_tokens","login_challenges","mfa_enrollments","security_alert_outbox","security_alert_budget"]) {
        await run(database, `CREATE TABLE ${name}(id INTEGER)`);
        await run(database, `INSERT INTO ${name} VALUES(1)`);
    }
    let now = Date.now();
    const backups = new BackupService(database, { directory, logger: silent, clock: () => now });
    let initial;

    await t.test("Açık WAL dosyasındaki kayıtlar tutarlı yedeğe dahil edilir", async () => {
        assert.ok((await fs.stat(source+"-wal")).size > 0);
        initial = await backups.create();
        const snapshot = path.join(directory, initial);
        await verifyDatabase(snapshot);
        assert.equal((await get(database, "PRAGMA journal_mode")).journal_mode, "wal");
        const check = new sqlite3.Database(snapshot, sqlite3.OPEN_READONLY);
        try { assert.equal((await get(check, "SELECT COUNT(*) AS count FROM notes")).count, 1); }
        finally { await close(check); }
        if (process.platform !== "win32") assert.equal((await fs.stat(snapshot)).mode & 0o777, 0o600);
        assert.deepEqual((await fs.readdir(directory)).filter(name => name.startsWith(".partial") || name === ".backup.lock"), []);
    });
    await t.test("Yedekten ayrı dosyaya geri dönüş mevcut veriyi değiştirmez", async () => {
        await run(database, "INSERT INTO notes(content) VALUES ('later data')");
        const restored = path.join(folder, "restored-private.db");
        await fs.copyFile(path.join(directory, initial), restored);
        const check = new sqlite3.Database(restored, sqlite3.OPEN_READONLY);
        try { assert.equal((await get(check, "SELECT COUNT(*) AS count FROM notes")).count, 1); }
        finally { await close(check); }
        assert.equal((await get(database, "SELECT COUNT(*) AS count FROM notes")).count, 2);
    });
    await t.test("Yedekte oturumlar çıkarılır ve yenileme istenir; canlı hesaplara dokunulmaz", async () => {
        const check = new sqlite3.Database(path.join(directory, initial), sqlite3.OPEN_READONLY);
        try {
            assert.equal((await get(check, "SELECT COUNT(*) AS count FROM sessions")).count, 0);
            assert.equal((await get(check, "SELECT must_change_password FROM users")).must_change_password, 1);
            assert.equal((await get(check, "SELECT password_hash FROM users")).password_hash, "fixture-hash");
            assert.equal((await get(check, "SELECT mfa_recovery_hashes FROM users")).mfa_recovery_hashes,"[]");
            for (const name of ["account_tokens","login_challenges","mfa_enrollments","security_alert_outbox","security_alert_budget"]) assert.equal((await get(check, `SELECT COUNT(*) AS n FROM ${name}`)).n,0);
        } finally { await close(check); }
        assert.equal((await get(database, "SELECT COUNT(*) AS count FROM sessions")).count, 1);
        assert.equal((await get(database, "SELECT must_change_password FROM users")).must_change_password, 0);
        assert.equal((await get(database, "SELECT mfa_recovery_hashes FROM users")).mfa_recovery_hashes,'["fixture-recovery-hash"]');
    });
    await t.test("Son 7 başarılı kopya tutulur, başka dosyalar silinmez", async () => {
        const unknown = path.join(directory, "do-not-delete.txt");
        await fs.writeFile(unknown, "unrelated file");
        for (let day = 1; day < 10; day++) {
            now += 24 * 60 * 60 * 1000;
            await backups.create();
        }
        const copies = await backups.list();
        assert.equal(copies.length, 7);
        await assert.rejects(fs.stat(path.join(directory, initial)), { code: "ENOENT" });
        assert.equal(await fs.readFile(unknown, "utf8"), "unrelated file");
        for (const copy of copies) await verifyDatabase(path.join(directory, copy.filename));
    });
    await t.test("Aynı süreçte eşzamanlı iki istek yalnızca bir kopya oluşturur", async () => {
        now += 1000;
        const first = backups.create();
        const second = backups.create();
        assert.equal(first, second);
        assert.equal(await first, await second);
        assert.equal((await backups.list()).length, 7);
    });
    await t.test("Kilitli yedekleme eski kopyaları değiştirmez", async () => {
        const before = await backups.list();
        const lock = path.join(directory, ".backup.lock");
        await fs.writeFile(lock, "other invocation");
        await fs.utimes(lock, new Date(now), new Date(now));
        await assert.rejects(backups.create(), { code: "BACKUP_BUSY" });
        assert.deepEqual(await backups.list(), before);
        await fs.unlink(lock);
    });
    await t.test("Hata alan kopyalama eski yedekleri silmez ve kilidi bırakmaz", async () => {
        const before = await backups.list();
        const broken = new BackupService({ backup: () => { throw new Error("test failure"); } }, { directory, clock: () => now, logger: silent });
        await assert.rejects(broken.create(), /test failure/);
        assert.deepEqual(await backups.list(), before);
        assert.equal((await fs.readdir(directory)).filter(name => name === ".backup.lock" || name.startsWith(".partial")).length, 0);
    });
    await t.test("Yarım kalmış eski kilit bir saat sonra toparlanır", async () => {
        const lock = path.join(directory, ".backup.lock");
        await fs.writeFile(lock, "terminated deployment");
        await fs.utimes(lock, new Date(now-7200000), new Date(now-7200000));
        await backups.create();
        await assert.rejects(fs.stat(lock), { code: "ENOENT" });
    });
    await t.test("Günlük iş UTC 03:00'a kurulur ve yeniden başlatma gereksiz kopya almaz", async () => {
        const nextDay = scheduledBefore(now) + 86400000;
        now = nextDay + 60000;
        const callbacks = [];
        const delays = [];
        const cancelled = [];
        const service = new BackupService(database, { directory, clock: () => now, logger: silent,
            setTimer: (callback, delay) => { callbacks.push(callback); delays.push(delay); return 123; },
            clearTimer: id => cancelled.push(id) });
        await service.start();
        const firstCopies = await service.list();
        const status = await service.status();
        assert.equal(status.enabled, true);
        assert.equal(status.hourUTC, 3);
        assert.equal(delays[0], 86400000-60000);
        assert.equal(status.lastError, null);
        await service.stop();
        assert.deepEqual(cancelled, [123]);
        const second = new BackupService(database, { directory, clock: () => now, logger: silent,
            setTimer: () => 123, clearTimer: () => {} });
        await second.start();
        assert.deepEqual(await second.list(), firstCopies);
        await second.stop();
    });
    await t.test("Başarısız otomatik yedek 15 dakika sonra yeniden denenir", async () => {
        let retry;
        const broken = new BackupService({}, { directory: path.join(folder, "failed"), logger: silent,
            setTimer: (callback, delay) => { retry = delay; return 999; }, clearTimer: () => {} });
        await broken.start();
        assert.equal(retry, 15*60*1000);
        assert.notEqual((await broken.status()).lastError, null);
        await broken.stop();
    });
    await t.test("Bozuk ve bulunmayan dosyalar doğrulanmış yedek sayılmaz", async () => {
        const corrupt = path.join(folder, "corrupt.db");
        await fs.writeFile(corrupt, "not a database");
        await assert.rejects(verifyDatabase(corrupt));
        await assert.rejects(verifyDatabase(path.join(folder, "missing.db")));
    });
    await close(database);
    closed = true;
});

test("Gerçek sunucu başlangıcı otomatik ilk yedeği oluşturur", { timeout: 15000 }, async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "redforums-backup-start-"));
    const env = { ...process.env, NODE_ENV: "development", DB_PATH: path.join(folder, "app.db"), HOST: "127.0.0.1", PORT: "0" };
    delete env.PUBLIC_ORIGIN;
    delete env.TRUST_PROXY;
    const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const exited = once(child, "exit");
    t.after(async () => {
        if (child.exitCode === null) child.kill();
        await exited;
        assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir()) + path.sep));
        await fs.rm(folder, { recursive: true, force: true });
    });
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { errors += text; });
    await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", code => reject(new Error(`Sunucu erken kapandı: ${code}; ${errors}`)));
        child.stdout.on("data", text => {
            output += text;
            if (output.includes("SQLite yedeği doğrulandı") && output.includes("RedForums:")) resolve();
        });
    });
    const copies = (await fs.readdir(path.join(folder, "backups"))).filter(name => name.endsWith(".db"));
    assert.equal(copies.length, 1);
    await verifyDatabase(path.join(folder, "backups", copies[0]));
});
