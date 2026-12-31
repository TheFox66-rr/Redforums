"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { verifyDatabase } = require("./backups");

const MAGIC = Buffer.from("RFBK0001");
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const ENVELOPE_BYTES = MAGIC.length + 12 + 16;
const sha256 = data => crypto.createHash("sha256").update(data).digest("hex");

function backupKey(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value,"base64").length !== 32) {
        throw new Error("BACKUP_ENCRYPTION_KEY 32 rastgele baytın base64 değeri olmalı.");
    }
    return Buffer.from(value,"base64");
}

function encryptBackup(plaintext, key) {
    if (!Buffer.isBuffer(plaintext) || plaintext.length > MAX_BACKUP_BYTES) throw new Error("Yedek boyutu sınırı aşıldı.");
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(MAGIC);
    const data = Buffer.concat([cipher.update(plaintext),cipher.final()]);
    return Buffer.concat([MAGIC,iv,cipher.getAuthTag(),data]);
}

function decryptBackup(encrypted, key) {
    if (!Buffer.isBuffer(encrypted) || encrypted.length < ENVELOPE_BYTES || encrypted.length > MAX_BACKUP_BYTES+ENVELOPE_BYTES ||
        !encrypted.subarray(0,MAGIC.length).equals(MAGIC)) throw new Error("Geçersiz şifreli yedek biçimi.");
    const decipher = crypto.createDecipheriv("aes-256-gcm",key,encrypted.subarray(8,20));
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(encrypted.subarray(20,36));
    try { return Buffer.concat([decipher.update(encrypted.subarray(36)),decipher.final()]); }
    catch { const error=new Error("Yedek anahtarı yanlış veya dosyanın bütünlüğü bozulmuş.");error.code="BACKUP_AUTHENTICATION_FAILED";throw error; }
}

async function readBackupFile(filename, maximum = MAX_BACKUP_BYTES) {
    const info = await fs.lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) throw new Error("Yedek dosyası geçersiz veya çok büyük.");
    const data = await fs.readFile(filename);
    if (data.length > maximum) throw new Error("Yedek boyutu sınırı aşıldı.");
    return data;
}

async function writeNewFile(filename, data, { database = false } = {}) {
    const destination = path.resolve(filename);
    const temporary = path.join(path.dirname(destination),`.restore-${crypto.randomUUID()}.tmp`);
    let owned = false;
    try {
        const handle = await fs.open(temporary,"wx",0o600);owned=true;
        try { await handle.writeFile(data);await handle.sync(); } finally { await handle.close(); }
        if (database) await verifyDatabase(temporary);
        // Exclusive creation works on Windows/OneDrive as well as Linux and
        // refuses existing files or symlinks. Restore targets are always new,
        // never the live database; a crash may leave a partial target to discard.
        const output=await fs.open(destination,"wx",0o600);
        let complete=false;
        try { await output.writeFile(data);await output.sync();complete=true; }
        finally {
            await output.close();
            if(!complete)await fs.unlink(destination).catch(error=>{if(error.code!=="ENOENT")throw error;});
        }
        return destination;
    } finally { if(owned) await fs.unlink(temporary).catch(error=>{if(error.code!=="ENOENT")throw error;}); }
}

module.exports = { backupKey,encryptBackup,decryptBackup,readBackupFile,writeNewFile,sha256,MAX_BACKUP_BYTES,ENVELOPE_BYTES };
