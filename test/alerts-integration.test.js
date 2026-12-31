"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const bcrypt=require("bcryptjs");
const {once}=require("node:events");

test("Gerçek uygulamada bildirim yetkisi, yönetici olayları ve giriş sınırı",async t=>{
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),"redforums-alert-integration-"));
    process.env.NODE_ENV="development";process.env.DB_PATH=path.join(folder,"test.db");
    process.env.SECURITY_ALERTS_ENABLED="true";process.env.SECURITY_ALERT_USERNAME="chief";
    process.env.PUBLIC_ORIGIN="https://alerts.example.test";
    process.env.MAIL_PROVIDER="resend";process.env.MAIL_FROM="RedForums <alerts@example.test>";
    process.env.RESEND_API_KEY="TEST_ONLY_NOT_A_REAL_KEY";
    delete process.env.TRUST_PROXY;delete process.env.RATE_LIMIT_IP_SOURCE;delete process.env.OFFSITE_BACKUP_ENABLED;
    const {app,db,ready,alerts}=require("../server");await ready;
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const origin=`http://127.0.0.1:${server.address().port}`;
    t.after(async()=>{
        await new Promise(resolve=>server.close(resolve));await alerts.stop();await new Promise(resolve=>db.close(resolve));
        assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(folder,{recursive:true,force:true});
    });
    const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,e=>e?reject(e):resolve()));
    const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(e,row)=>e?reject(e):resolve(row)));
    const password="Alert integration password 2027",hash=await bcrypt.hash(password,4);
    const auths={};
    async function request(url,{method="GET",body,auth,csrf=true}={}){
        const headers={};if(auth){headers.Cookie=auth.cookie;if(csrf)headers["X-CSRF-Token"]=auth.csrfToken;}
        if(method!=="GET"){headers.Origin=process.env.PUBLIC_ORIGIN;headers["Content-Type"]="application/json";}
        const response=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
        return {status:response.status,data:await response.json(),cookie:response.headers.get("set-cookie")?.split(";")[0]};
    }
    for(const [name,role] of [["chief","admin"],["member","user"]]){
        await run("INSERT INTO users(username,email,password_hash,role,email_verified_at) VALUES(?,?,?,?,1)",[name,`${name}@example.test`,hash,role]);
        const response=await request("/api/login",{method:"POST",body:{identifier:name,password}});assert.equal(response.status,200);
        auths[name]={cookie:response.cookie,csrfToken:response.data.csrfToken};
    }
    await t.test("Anonim ve standart kullanıcı durum/test API'sine erişemez",async()=>{
        for(const [auth,expected] of [[undefined,401],[auths.member,403]])for(const [url,method] of [["/api/admin/security-alerts","GET"],["/api/admin/security-alerts/test","POST"]]){
            assert.equal((await request(url,{method,auth,body:method==="POST"?{}:undefined})).status,expected);
        }
        assert.equal((await alerts.status()).pending,0);
    });
    await t.test("Admin test API'si CSRF gerektirir ve sabit alıcıya kuyruk oluşturur",async()=>{
        assert.equal((await request("/api/admin/security-alerts/test",{method:"POST",body:{},auth:auths.chief,csrf:false})).status,403);
        assert.equal((await request("/api/admin/security-alerts/test",{method:"POST",body:{to:"attacker@example.test"},auth:auths.chief})).status,202);
        const state=await request("/api/admin/security-alerts",{auth:auths.chief});assert.equal(state.status,200);assert.equal(state.data.pending,1);
        const stored=await get("SELECT details FROM security_alert_outbox WHERE event_type='configuration_test'");assert.doesNotMatch(stored.details,/attacker/);
    });
    await t.test("Başarılı rol/ban değişiklikleri kaydedilir, reddedilenler kaydedilmez",async()=>{
        const member=await get("SELECT id FROM users WHERE username='member'");
        assert.equal((await request(`/api/admin/users/${member.id}/role`,{method:"PUT",body:{},auth:auths.member})).status,403);
        assert.equal(await get("SELECT event_type FROM security_alert_outbox WHERE event_type='admin_role_changed'"),undefined);
        assert.equal((await request(`/api/admin/users/${member.id}/role`,{method:"PUT",body:{},auth:auths.chief})).status,200);
        assert.deepEqual(JSON.parse((await get("SELECT details FROM security_alert_outbox WHERE event_type='admin_role_changed'")).details),{actorId:1,targetId:member.id,role:"admin"});
        assert.equal((await request(`/api/admin/users/${member.id}/ban`,{method:"PUT",body:{},auth:auths.chief})).status,200);
        assert.equal(JSON.parse((await get("SELECT details FROM security_alert_outbox WHERE event_type='admin_ban_changed'")).details).banned,true);
    });
    await t.test("Gerçek giriş sınırında tek uyarı oluşur; parola kaydedilmez",async()=>{
        let limited=0;
        for(let i=0;i<12;i++)if((await request("/api/login",{method:"POST",body:{identifier:"missing",password:"DO_NOT_STORE_THIS_PASSWORD"}})).status===429)limited++;
        assert.ok(limited>0);await new Promise(resolve=>setImmediate(resolve));await alerts.status();
        const event=await get("SELECT details,occurrences FROM security_alert_outbox WHERE event_type='auth_limit_reached'");
        assert.equal(event.occurrences,1);assert.deepEqual(JSON.parse(event.details),{source:"login_register"});
        assert.doesNotMatch(event.details,/DO_NOT_STORE/);
    });
    await t.test("Parola/MFA denemeleri ve hesap yönetimi sınırı da bildirim üretir",async()=>{
        for(let i=0;i<11;i++)await request("/api/password/forgot",{method:"POST",body:{}});
        await new Promise(resolve=>setImmediate(resolve));await alerts.status();
        let event=await get("SELECT details,occurrences FROM security_alert_outbox WHERE event_type='auth_limit_reached'");
        assert.equal(event.occurrences,2);assert.equal(JSON.parse(event.details).source,"account_auth");
        for(let i=0;i<21;i++)await request("/api/account/mfa/setup",{method:"POST",body:{}});
        await new Promise(resolve=>setImmediate(resolve));await alerts.status();
        event=await get("SELECT details,occurrences FROM security_alert_outbox WHERE event_type='auth_limit_reached'");
        assert.equal(event.occurrences,3);assert.equal(JSON.parse(event.details).source,"account_management");
    });
});
