"use strict";
const path=require("node:path");
const {backupKey,decryptBackup,readBackupFile,writeNewFile,MAX_BACKUP_BYTES,ENVELOPE_BYTES}=require("../backup-crypto");

(async()=>{
    if(process.argv.length!==4)throw new Error("Kullanım: npm run backup:decrypt -- SIFRELI_DOSYA.rfbak YENI_DOSYA.db");
    const source=path.resolve(process.argv[2]),destination=path.resolve(process.argv[3]);
    const live=path.resolve(process.env.DB_PATH||path.join(__dirname,"..","redforums.db"));
    if(source===destination || destination===live)throw new Error("Çıktı farklı ve yeni bir dosya olmalı; canlı veritabanına yazılamaz.");
    const key=backupKey(process.env.BACKUP_ENCRYPTION_KEY);
    const encrypted=await readBackupFile(source,MAX_BACKUP_BYTES+ENVELOPE_BYTES);
    await writeNewFile(destination,decryptBackup(encrypted,key),{database:true});
    console.log("Şifre çözüldü; SQLite bütünlüğü doğrulandı. Yeni dosya oluşturuldu, canlı veritabanına yazılmadı.");
})().catch(error=>{console.error(error.code||error.message);process.exitCode=1;});
