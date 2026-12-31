"use strict";
const path=require("node:path");
const sqlite3=require("sqlite3");
const {createSecurityAlerts}=require("../security-alerts");
const file=path.resolve(process.env.DB_PATH||path.join(__dirname,"..","redforums.db"));
const db=new sqlite3.Database(file,sqlite3.OPEN_READWRITE,async error=>{
    if(error){console.error("ALERT_TEST_DATABASE_OPEN_FAILED");process.exitCode=1;return;}
    let alerts;
    try {
        alerts=createSecurityAlerts(db);
        if(!alerts.enabled)throw new Error("disabled");
        await alerts.initialize();
        if(!(await alerts.status()).recipientReady)throw new Error("recipient");
        if(!await alerts.record("configuration_test"))throw new Error("queue");
        await alerts.tick();
        const status=await alerts.status();console.log(JSON.stringify(status));
        if(!status.lastSentAt||status.lastError)process.exitCode=1;
    } catch {console.error("ALERT_TEST_FAILED: etkinlik, doğrulanmış yönetici alıcısı ve e-posta ayarlarını kontrol et.");process.exitCode=1;}
    finally {await alerts?.stop();db.close();}
});
