"use strict";

// Local operator action only. No HTTP endpoint can bootstrap an administrator.
const path = require("node:path");
const sqlite3 = require("sqlite3");
const id = process.argv[2];
if (!/^[1-9][0-9]*$/.test(id || "") || !Number.isSafeInteger(Number(id))) {
    console.error("Kullanım: npm run admin -- KULLANICI_ID");
    process.exitCode = 1;
} else {
    const filename = process.env.DB_PATH || path.join(__dirname, "..", "redforums.db");
    // OPEN_READWRITE refuses to accidentally create an empty database.
    const db = new sqlite3.Database(filename, sqlite3.OPEN_READWRITE, error => {
        if (error) {
            console.error("Veritabanı açılamadı.");
            process.exitCode = 1;
            return;
        }
        db.run("UPDATE users SET role = 'admin' WHERE id = ? AND is_banned = 0", [Number(id)], function (error) {
            if (error || this.changes !== 1) {
                console.error("Yetki verilemedi. Kimliği ve hesabın ban durumunu kontrol edin.");
                process.exitCode = 1;
            } else console.log(`Kullanıcı #${id} yönetici olarak güncellendi.`);
            db.close();
        });
    });
}
