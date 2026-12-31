"use strict";

const path = require("node:path");
const sqlite3 = require("sqlite3");
const { BackupService } = require("../backups");
const { createOffsiteBackups,safeError } = require("../offsite-backups");
const filename = path.resolve(process.env.DB_PATH || path.join(__dirname, "..", "redforums.db"));
const database = new sqlite3.Database(filename, sqlite3.OPEN_READONLY, async error => {
    if (error) {
        console.error("Kaynak veritabanı açılamadı:", error.code);
        process.exitCode = 1;
        return;
    }
    try {
        const backups = new BackupService(database, { directory: path.join(path.dirname(filename), "backups"), offsite: createOffsiteBackups() });
        try { await backups.create(); await backups.syncOffsiteLatest(); }
        finally { await backups.stop(); }
    } catch (backupError) {
        console.error("Yedekleme başarısız:", safeError(backupError));
        process.exitCode = 1;
    } finally { database.close(); }
});
