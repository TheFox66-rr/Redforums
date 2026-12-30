"use strict";

const path = require("node:path");
const { verifyDatabase } = require("../backups");
if (!process.argv[2]) {
    console.error("Kullanım: npm run backup:check -- YEDEK_DOSYASI");
    process.exitCode = 1;
} else {
    verifyDatabase(path.resolve(process.argv[2])).then(() => {
        console.log("Yedek SQLite bütünlük kontrolünden geçti. Canlı veritabanına yazılmadı.");
    }).catch(error => {
        console.error("Yedek doğrulanamadı:", error.code || error.name);
        process.exitCode = 1;
    });
}
