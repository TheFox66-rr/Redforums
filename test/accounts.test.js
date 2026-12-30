"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const sqlite3 = require("sqlite3");
const bcrypt = require("bcryptjs");
const OTPAuth = require("otpauth");
const { once } = require("node:events");
const { installSecurity, validateApiInput } = require("../security");
const { createAccountSecurity } = require("../account-security");
const { createMailer } = require("../mailer");
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const password = "Sample secure password 2026";

async function fixture(t, { mail = true, key = true } = {}) {
    process.env.NODE_ENV = "development";
    delete process.env.PUBLIC_ORIGIN;
    delete process.env.TRUST_PROXY;
    const db = new sqlite3.Database(":memory:");
    const run = (sql, args = []) => new Promise((resolve,reject) => db.run(sql,args,function(e){e?reject(e):resolve(this);}));
    const get = (sql, args = []) => new Promise((resolve,reject) => db.get(sql,args,(e,r)=>e?reject(e):resolve(r)));
    await run("PRAGMA foreign_keys=ON");
    await run(`CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT UNIQUE NOT NULL,email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,role TEXT DEFAULT 'user',is_banned INTEGER DEFAULT 0,bio TEXT DEFAULT '')`);
    for (const name of ["topics","entries","entry_likes","entry_comments","notifications"]) await run(`CREATE TABLE ${name}(id INTEGER)`);
    const app = express();
    const security = installSecurity(app,db);
    app.use("/api",validateApiInput);
    let now = Date.now();
    const messages = [];
    const mailer = { enabled: mail, origin: "https://forum.example", send: async message => {messages.push(message);} };
    const accounts = createAccountSecurity(app,db,security,{mailer,clock:()=>now,encryptionKey:key?Buffer.alloc(32,7).toString("base64"):""});
    await security.initialize(); await accounts.initialize();
    app.post("/api/login",async(req,res,next)=>{
        try { const user=await get("SELECT * FROM users WHERE username=?",[req.body.identifier]);
            if(!user||user.is_banned||!await bcrypt.compare(req.body.password,user.password_hash)) return res.sendStatus(401);
            await accounts.login(req,res,user);
        } catch(e){next(e);}
    });
    app.post("/api/private",security.requireSession,(req,res)=>res.json({ok:true}));
    app.use(security.errorHandler);
    const server=app.listen(0,"127.0.0.1"); await once(server,"listening");
    const origin=`http://127.0.0.1:${server.address().port}`;
    t.after(async()=>{await new Promise(r=>server.close(r));await new Promise(r=>db.close(r));});
    async function request(url,{body,auth,method=body===undefined?"GET":"POST",csrf=true}={}){
        const headers={};
        if(body!==undefined){headers.Origin=origin;headers["Content-Type"]="application/json";}
        if(auth){headers.Cookie=auth.cookie;if(csrf)headers["X-CSRF-Token"]=auth.csrfToken||"";}
        const response=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
        const data=await response.json().catch(()=>({}));
        const cookies=response.headers.getSetCookie().map(s=>s.split(";")[0]);
        return {status:response.status,data,cookie:cookies.find(s=>s.startsWith("redforums_session="))||cookies[0],cookies,csrfToken:data.csrfToken};
    }
    async function seed(username="member",verified=true){
        const result=await run("INSERT INTO users(username,email,password_hash,must_change_password,email_verified_at) VALUES(?,?,?,0,?)",[username,username+"@example.test",await bcrypt.hash(password,4),verified?now:null]);
        return result.lastID;
    }
    const login=(username="member",pwd=password)=>request("/api/login",{body:{identifier:username,password:pwd}});
    const token=()=>new URLSearchParams(new URL(messages.at(-1).text.match(/https:\/\/\S+/)[0]).hash.slice(1)).get("token");
    const otp=secret=>new OTPAuth.TOTP({secret:OTPAuth.Secret.fromBase32(secret),digits:6,period:30,algorithm:"SHA1"}).generate({timestamp:now});
    return {run,get,request,seed,login,accounts,messages,token,otp,advance:ms=>{now+=ms;},security};
}

test("E-posta sahipliği ve tek kullanımlık doğrulama",async t=>{
    const f=await fixture(t);const id=await f.seed("member",false);let auth=await f.login();
    assert.equal(auth.data.user.email_verification_required,true);
    assert.equal((await f.request("/api/private",{body:{},auth})).data.code,"EMAIL_VERIFICATION_REQUIRED");
    assert.equal((await f.request("/api/account/email/send",{body:{},auth,csrf:false})).status,403);
    assert.equal((await f.request("/api/account/email/send",{body:{},auth})).status,202);
    const token=f.token();assert.equal(token.length,64);
    const stored=await f.get("SELECT * FROM account_tokens");assert.equal(stored.token_hash,hash(token));assert.ok(!JSON.stringify(stored).includes(token));
    await f.request("/api/account/email/send",{body:{},auth});assert.equal(f.messages.length,1);
    assert.equal((await f.request("/api/password/reset",{body:{token,newPassword:"Different secure password"}})).status,400);
    assert.equal((await f.request("/api/email/verify",{body:{token}})).status,200);
    assert.equal((await f.request("/api/email/verify",{body:{token}})).status,400);
    assert.equal((await f.request("/api/session",{auth})).data.user,null);
    assert.ok((await f.get("SELECT email_verified_at FROM users WHERE id=?",[id])).email_verified_at);
    auth=await f.login();assert.equal((await f.request("/api/private",{body:{},auth})).status,200);
});

test("Parola sıfırlama hesap varlığını gizler, token süresini ve tüm oturumları denetler",async t=>{
    const f=await fixture(t);await f.seed();await f.seed("unverified",false);const auth=await f.login();
    const known=await f.request("/api/password/forgot",{body:{email:"member@example.test"}});const token=f.token();
    assert.deepEqual((await f.request("/api/password/forgot",{body:{email:"missing@example.test"}})).data,known.data);
    assert.deepEqual((await f.request("/api/password/forgot",{body:{email:"unverified@example.test"}})).data,known.data);
    assert.equal(f.messages.length,1);
    assert.equal((await f.request("/api/password/reset",{body:{token,newPassword:"short"}})).status,400);
    assert.equal((await f.request("/api/password/reset",{body:{token,newPassword:password}})).status,400);
    assert.equal((await f.request("/api/password/reset",{body:{token,newPassword:"Different long password 2027"}})).status,200);
    assert.equal((await f.request("/api/session",{auth})).data.user,null);
    assert.equal((await f.request("/api/password/reset",{body:{token,newPassword:"Yet another long password"}})).status,400);
    assert.equal((await f.login("member","Different long password 2027")).status,200);
    await f.request("/api/password/forgot",{body:{email:"member@example.test"}});const expired=f.token();f.advance(1800001);
    assert.equal((await f.request("/api/password/reset",{body:{token:expired,newPassword:"Yet another long password"}})).status,400);
});

test("E-posta değişikliği eski adresi kanıttan önce değiştirmez; hesap değişirse bağlantı iptal olur",async t=>{
    const f=await fixture(t);const id=await f.seed();let auth=await f.login();
    assert.equal((await f.request("/api/account/email/change",{auth,body:{email:"new@example.test",currentPassword:"wrong"}})).status,400);
    assert.equal((await f.request("/api/account/email/change",{auth,body:{email:"new@example.test",currentPassword:password}})).status,202);
    assert.equal((await f.get("SELECT email FROM users WHERE id=?",[id])).email,"member@example.test");
    assert.equal(f.messages.at(-1).to,"new@example.test");const token=f.token();
    assert.equal((await f.request("/api/email/verify",{body:{token}})).status,200);
    assert.equal((await f.get("SELECT email FROM users WHERE id=?",[id])).email,"new@example.test");
    auth=await f.login();await f.request("/api/account/email/change",{auth,body:{email:"other@example.test",currentPassword:password}});const stale=f.token();
    await f.run("UPDATE users SET auth_version=auth_version+1 WHERE id=?",[id]);
    assert.equal((await f.request("/api/email/verify",{body:{token:stale}})).status,400);
});

async function enroll(f){
    const id=await f.seed();const auth=await f.login();
    const setup=await f.request("/api/account/mfa/setup",{auth,body:{currentPassword:password}});assert.equal(setup.status,200);
    assert.match(setup.data.qrDataUrl,/^data:image\/png;base64,/);
    const secret=setup.data.secret;const pending=await f.get("SELECT secret FROM mfa_enrollments");assert.ok(!pending.secret.includes(secret));
    const confirmed=await f.request("/api/account/mfa/confirm",{auth,body:{code:f.otp(secret)}});assert.equal(confirmed.status,200);
    assert.equal(confirmed.data.recoveryCodes.length,10);
    assert.equal((await f.request("/api/session",{auth})).data.user,null);
    const user=await f.get("SELECT * FROM users WHERE id=?",[id]);assert.equal(user.mfa_enabled,1);assert.ok(!user.mfa_secret.includes(secret));
    assert.ok(!user.mfa_recovery_hashes.includes(confirmed.data.recoveryCodes[0]));
    return {id,secret,codes:confirmed.data.recoveryCodes};
}

test("TOTP ve kurtarma kodları ikinci faktör olmadan oturum vermez ve tekrar kullanılamaz",async t=>{
    const f=await fixture(t);const {secret,codes}=await enroll(f);
    let pending=await f.login();assert.equal(pending.status,202);assert.equal(pending.data.user,undefined);
    assert.equal((await f.request("/api/session",{auth:pending})).data.user,null);
    assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:f.otp(secret)}})).status,400); // enrollment code replay
    f.advance(30000);const code=f.otp(secret);
    const result=await f.request("/api/login/mfa",{auth:pending,body:{code}});assert.equal(result.status,200);
    assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code}})).status,401);
    const state=await f.request("/api/account/security",{auth:result});assert.equal(state.data.mfaEnabled,true);
    assert.deepEqual(Object.keys(state.data).sort(),["email","emailReady","emailVerified","mfaEnabled","mustChangePassword","recoveryCodesRemaining","totpReady"].sort());
    pending=await f.login();assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}})).status,200);
    pending=await f.login();assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}})).status,400);
    assert.equal((await f.get("SELECT json_array_length(mfa_recovery_hashes) AS n FROM users")).n,9);
});

test("E-posta sıfırlaması etkin MFA'yı atlayamaz; kurtarma kodu tek kez tüketilir",async t=>{
    const f=await fixture(t);const {codes}=await enroll(f);
    await f.request("/api/password/forgot",{body:{email:"member@example.test"}});const token=f.token();
    const body={token,newPassword:"Completely different password 2027"};
    assert.equal((await f.request("/api/password/reset",{body})).data.code,"MFA_REQUIRED");
    assert.equal((await f.request("/api/password/reset",{body:{...body,code:"invalid"}})).status,400);
    assert.equal((await f.request("/api/password/reset",{body:{...body,code:codes[0]}})).status,200);
    const login=await f.login("member",body.newPassword);assert.equal(login.status,202);
    assert.equal((await f.request("/api/login/mfa",{auth:login,body:{code:codes[0]}})).status,400);
    assert.equal((await f.request("/api/login/mfa",{auth:login,body:{code:codes[1]}})).status,200);
});

test("MFA yönetimi parola ve faktör ister; yenileme eski kurtarma kodlarını iptal eder",async t=>{
    const f=await fixture(t);const {codes}=await enroll(f);
    let pending=await f.login();let auth=await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}});
    assert.equal((await f.request("/api/account/mfa/recovery",{auth,body:{currentPassword:"wrong",code:codes[1]}})).status,400);
    const renewed=await f.request("/api/account/mfa/recovery",{auth,body:{currentPassword:password,code:codes[1]}});assert.equal(renewed.status,200);
    assert.equal((await f.request("/api/session",{auth})).data.user,null);
    pending=await f.login();assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[2]}})).status,400);
    auth=await f.request("/api/login/mfa",{auth:pending,body:{code:renewed.data.recoveryCodes[0]}});assert.equal(auth.status,200);
    assert.equal((await f.request("/api/account/mfa/disable",{auth,body:{currentPassword:password,code:renewed.data.recoveryCodes[1]}})).status,200);
    assert.equal((await f.login()).status,200);
    assert.equal((await f.get("SELECT mfa_secret FROM users")).mfa_secret,null);
});

test("Giriş doğrulaması beş denemede kapanır",async t=>{
    const f=await fixture(t);const {id,codes}=await enroll(f);
    let pending=await f.login();
    for(let i=0;i<5;i++) assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:"invalid"}})).status,400);
    assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}})).status,401);
});

test("Giriş doğrulaması süre sonunda kapanır; hesap değişikliği bekleyen girişi iptal eder",async t=>{
    const f=await fixture(t);const {id,codes}=await enroll(f);
    let pending=await f.login();f.advance(300001);
    assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}})).status,401);
    pending=await f.login();await f.run("UPDATE users SET auth_version=auth_version+1 WHERE id=?",[id]);
    assert.equal((await f.request("/api/login/mfa",{auth:pending,body:{code:codes[0]}})).status,401);
});

test("MFA denemeleri farklı girişler arasında hesap düzeyinde sınırlandırılır",async t=>{
    const f=await fixture(t);const {id,codes}=await enroll(f);
    const {auth_version:version}=await f.get("SELECT auth_version FROM users WHERE id=?",[id]);
    for(let i=0;i<10;i++)assert.equal(await f.accounts.assertSecondFactor(id,"invalid",version),false);
    assert.equal(await f.accounts.assertSecondFactor(id,codes[0],version),false);
    f.advance(900001);
    assert.equal(await f.accounts.assertSecondFactor(id,codes[0],version),true);
});

test("Eksik e-posta yapılandırması yeni hesapları kilitlemez; MFA anahtarı olmadan kurulum kapalıdır",async t=>{
    const f=await fixture(t,{mail:false,key:false});await f.seed("member",false);const auth=await f.login();
    assert.equal(auth.data.user.email_verification_required,false);
    assert.equal((await f.request("/api/private",{auth,body:{}})).status,200);
    assert.equal((await f.request("/api/password/forgot",{body:{email:"member@example.test"}})).status,503);
    assert.equal((await f.request("/api/account/mfa/setup",{auth,body:{currentPassword:password}})).status,503);
    assert.deepEqual((await f.request("/api/auth/config")).data,{emailReady:false,totpReady:false});
});

test("Eşzamanlı sıfırlama ve kurtarma kodu taleplerinden yalnızca biri başarılı olur",async t=>{
    const f=await fixture(t);const {id,codes}=await enroll(f);
    const version=(await f.get("SELECT auth_version FROM users WHERE id=?",[id])).auth_version;
    const checks=await Promise.all([f.accounts.assertSecondFactor(id,codes[0],version),f.accounts.assertSecondFactor(id,codes[0],version)]);
    assert.equal(checks.filter(Boolean).length,1);
    await f.request("/api/password/forgot",{body:{email:"member@example.test"}});
    const token=f.token();const results=await Promise.all([
        f.request("/api/password/reset",{body:{token,newPassword:"Concurrent reset first password",code:codes[1]}}),
        f.request("/api/password/reset",{body:{token,newPassword:"Concurrent reset second password",code:codes[2]}})
    ]);
    assert.equal(results.filter(r=>r.status===200).length,1);
});

test("MFA kurulumu beş yanlış onaydan sonra yeni kurulum ister",async t=>{
    const f=await fixture(t);await f.seed();const auth=await f.login();
    const setup=await f.request("/api/account/mfa/setup",{auth,body:{currentPassword:password}});
    const real=f.otp(setup.data.secret);const bad=real==="000000"?"999999":"000000";
    for(let i=0;i<5;i++)assert.equal((await f.request("/api/account/mfa/confirm",{auth,body:{code:bad}})).status,400);
    assert.equal((await f.request("/api/account/mfa/confirm",{auth,body:{code:real}})).status,400);
    assert.equal((await f.get("SELECT mfa_enabled FROM users")).mfa_enabled,0);
});

test("SMTP ve Resend taşıyıcıları sırları kaydetmeden doğru iletileri gönderir",async()=>{
    const messages=[];const message={to:"user@example.test",subject:"Doğrulama",text:"Fixture link"};
    const env={PUBLIC_ORIGIN:"https://forum.example",MAIL_FROM:"RedForums <mail@example.test>"};
    const smtp=createMailer({...env,MAIL_PROVIDER:"smtp",SMTP_HOST:"smtp.example.test",SMTP_USER:"test",SMTP_PASS:"fixture"},{smtpTransport:{sendMail:async value=>messages.push(value)}});
    assert.equal(smtp.enabled,true);await smtp.send(message);assert.equal(messages[0].text,message.text);assert.equal(messages[0].disableFileAccess,true);
    const requests=[];const resend=createMailer({...env,MAIL_PROVIDER:"resend",RESEND_API_KEY:"fixture-only"},{fetchImpl:async(url,options)=>{requests.push({url,options});return {ok:true};}});
    await resend.send(message);assert.equal(requests[0].url,"https://api.resend.com/emails");assert.equal(requests[0].options.redirect,"error");
    assert.equal(requests[0].options.headers.Authorization,"Bearer fixture-only");assert.deepEqual(JSON.parse(requests[0].options.body),{from:env.MAIL_FROM,to:[message.to],subject:message.subject,text:message.text});
    await assert.rejects(resend.send({...message,subject:"bad\r\nheader"}));
    const failing=createMailer({...env,RESEND_API_KEY:"fixture-only"},{fetchImpl:async()=>({ok:false})});
    await assert.rejects(failing.send(message),{code:"MAIL_DELIVERY_FAILED"});
    assert.equal(createMailer({}).enabled,false);
});
