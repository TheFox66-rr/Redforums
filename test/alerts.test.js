"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const sqlite3=require("sqlite3");
const {createSecurityAlerts}=require("../security-alerts");
const {BackupService}=require("../backups");

async function fixture(t){
    const db=new sqlite3.Database(":memory:");
    const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,e=>e?reject(e):resolve()));
    const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(e,row)=>e?reject(e):resolve(row)));
    await run("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,email TEXT,role TEXT,is_banned INTEGER,email_verified_at INTEGER)");
    await run("INSERT INTO users VALUES(1,'chief','chief@example.test','admin',0,1),(2,'other','other@example.test','admin',0,1)");
    const messages=[],logs=[];let now=Date.parse("2027-01-01T00:05:00Z"),failMail=false;
    const env={SECURITY_ALERTS_ENABLED:"true",SECURITY_ALERT_USERNAME:"chief"};
    const options={env,clock:()=>now,logger:{info:(...args)=>logs.push(args),error:(...args)=>logs.push(args)},
        mailer:{enabled:true,send:async message=>{if(failMail)throw new Error("raw-provider-token-SECRET");messages.push(message);}}};
    const services=[];
    const create=async()=>{const service=createSecurityAlerts(db,options);services.push(service);await service.initialize();return service;};
    const alerts=await create();
    t.after(async()=>{for(const service of services)await service.stop();await new Promise(resolve=>db.close(resolve));});
    return {db,run,get,alerts,create,options,env,messages,logs,advance:ms=>{now+=ms;},fail:value=>{failMail=value;}};
}
test("Bildirim yalnız seçilen doğrulanmış yöneticiye gider; sırlar beyaz liste dışında kalır",async t=>{
    const f=await fixture(t);await f.alerts.record("admin_role_changed",{actorId:2,targetId:3,role:"admin",password:"DO_NOT_LEAK",token:"DO_NOT_LEAK",email:"wrong@example.test",content:"DO_NOT_LEAK"});
    await f.alerts.tick();assert.equal(f.messages.length,1);assert.equal(f.messages[0].to,"chief@example.test");assert.match(f.messages[0].text,/kullanıcı ID: 2/);
    assert.doesNotMatch(JSON.stringify(f.messages)+JSON.stringify(f.logs),/DO_NOT_LEAK|wrong@example.test/);assert.equal((await f.alerts.status()).pending,0);
    assert.doesNotMatch(JSON.stringify(await f.alerts.status()),/chief@example/);
});
test("Doğrulanmamış, banlı veya rolü alınan alıcıya gönderilmez; başka admin seçilmez",async t=>{
    const f=await fixture(t);await f.alerts.record("backup_failed");
    for(const update of ["email_verified_at=NULL","email_verified_at=1,is_banned=1","is_banned=0,role='user'"]){await f.run(`UPDATE users SET ${update} WHERE id=1`);await f.alerts.tick();assert.equal(f.messages.length,0);assert.equal((await f.alerts.status()).recipientReady,false);}
    await f.run("UPDATE users SET role='admin' WHERE id=1");await f.alerts.tick();assert.equal(f.messages.length,1);
});
test("30 dakikalık tekrarlar ve yeniden başlatmalar aynı e-postayı çoğaltmaz",async t=>{
    const f=await fixture(t);await Promise.all(Array.from({length:20},()=>f.alerts.record("auth_limit_reached",{source:"login_register"})));
    await f.alerts.tick();assert.equal(f.messages.length,1);assert.match(f.messages[0].text,/olay: 20/);
    await f.alerts.stop();const replacement=await f.create();await replacement.record("auth_limit_reached",{source:"account_auth"});await replacement.tick();assert.equal(f.messages.length,1);
    f.advance(30*60000);await replacement.record("auth_limit_reached");await replacement.tick();assert.equal(f.messages.length,2);
});
test("E-posta hatası sırada kalır, yeniden başlatma sonrasında tekrar denenir",async t=>{
    const f=await fixture(t);f.fail(true);await f.alerts.record("backup_failed");await f.alerts.tick();assert.equal((await f.alerts.status()).lastError,"MAIL_DELIVERY_FAILED");assert.equal((await f.alerts.status()).pending,1);assert.doesNotMatch(JSON.stringify(f.logs),/raw-provider-token/);
    await f.alerts.stop();const replacement=await f.create();assert.equal((await replacement.status()).lastError,"MAIL_DELIVERY_FAILED");
    f.fail(false);await replacement.tick();assert.equal(f.messages.length,0);f.advance(60000);await replacement.tick();assert.equal(f.messages.length,1);assert.equal((await replacement.status()).pending,0);
});
test("Saatlik 6 deneme sınırı kalıcıdır ve sonraki saatte kuyruk devam eder",async t=>{
    const f=await fixture(t);const types=["backup_failed","auth_limit_reached","admin_role_changed","admin_ban_changed","configuration_test"];
    for(const type of types)await f.alerts.record(type);await f.alerts.tick();assert.equal(f.messages.length,5);
    f.advance(30*60000);for(const type of types)await f.alerts.record(type);const replacement=await f.create();await replacement.tick();assert.equal(f.messages.length,6);assert.equal((await replacement.status()).pending,4);
    f.advance(30*60000);await replacement.tick();assert.equal(f.messages.length,10);
});
test("Aynı kuyruğu kullanan iki gönderici aynı olayı eşzamanlı göndermez",async t=>{
    const f=await fixture(t);const second=await f.create();await f.alerts.record("backup_failed");await Promise.all([f.alerts.tick(),second.tick()]);assert.equal(f.messages.length,1);
});
test("Günlük 24 deneme sınırı e-posta kotasını korur",async t=>{
    const f=await fixture(t);const types=["backup_failed","auth_limit_reached","admin_role_changed","admin_ban_changed","configuration_test"];
    for(let hour=0;hour<5;hour++){
        for(const type of types)await f.alerts.record(type);
        await f.alerts.tick();f.advance(60*60000);
    }
    assert.equal(f.messages.length,24);assert.equal((await f.alerts.status()).pending,1);
    f.advance(20*60*60000);await f.alerts.tick();assert.equal(f.messages.length,25);
});
test("Kuyruk kapasitesi ve yedi günlük saklama sınırı uygulanır",async t=>{
    const f=await fixture(t);for(let i=0;i<200;i++)await f.run("INSERT INTO security_alert_outbox(event_key,event_type,details,created_at,last_at,due_at) VALUES(?,'backup_failed','{}',1,?,?)",["seed-"+i,Date.parse("2027-01-01T00:05:00Z"),Date.parse("2027-01-01T00:05:00Z")]);
    assert.equal(await f.alerts.record("configuration_test"),false);assert.equal((await f.alerts.status()).pending,200);
    f.advance(8*24*60*60000);assert.equal(await f.alerts.record("configuration_test"),true);assert.equal((await f.alerts.status()).pending,1);
});
test("Varsayılan kapalıdır; etkin ama eksik alıcı/mail yapılandırması reddedilir",async t=>{
    const f=await fixture(t);const disabled=createSecurityAlerts(f.db,{env:{},mailer:{enabled:false}});await disabled.initialize();assert.equal(await disabled.record("backup_failed"),false);assert.deepEqual(await disabled.status(),{enabled:false});
    assert.throws(()=>createSecurityAlerts(f.db,{env:{SECURITY_ALERTS_ENABLED:"true"},mailer:{enabled:true}}));assert.throws(()=>createSecurityAlerts(f.db,{env:f.env,mailer:{enabled:false}}));assert.equal(await f.alerts.record("untrusted-event",{body:"secret"}),false);
});
test("İlk etkinleştirme test e-postası üretir; tekrar başlatma yeniden üretmez",async t=>{
    const f=await fixture(t);await f.alerts.start();assert.equal(f.messages.length,1);assert.match(f.messages[0].subject,/test mesajı/);await f.alerts.stop();const replacement=await f.create();await replacement.start();assert.equal(f.messages.length,1);
});
test("Yedek hatası bildirilir; bildirim hatası yedek tekrarını bozmaz",async t=>{
    const f=await fixture(t);const backup=new BackupService(f.db,{directory:"unused-test-directory",logger:{info(){},error(){}},onFailure:()=>f.alerts.record("backup_failed")});backup.ensureDaily=async()=>{throw new Error("fixture-backup-failure");};
    await backup.tick();await f.alerts.tick();assert.equal(f.messages.length,1);assert.match(f.messages[0].subject,/yedekleme/);assert.doesNotMatch(f.messages[0].text,/fixture-backup-failure/);
    backup.onFailure=async()=>{throw new Error("report-failure");};await assert.doesNotReject(()=>backup.tick());
});
