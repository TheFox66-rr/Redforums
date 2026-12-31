"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const express = require("express");
const { createClientIdentity, normalizeIp } = require("../client-ip");
const { installSecurity } = require("../security");
const { createAccountSecurity } = require("../account-security");

async function fixture(t, source = "railway") {
    const names = ["RATE_LIMIT_IP_SOURCE", "RAILWAY_SERVICE_ID", "RAILWAY_ENVIRONMENT_ID", "NODE_ENV", "PUBLIC_ORIGIN", "TRUST_PROXY"];
    const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
    process.env.RATE_LIMIT_IP_SOURCE = source;
    process.env.RAILWAY_SERVICE_ID = "fixture-service";
    process.env.RAILWAY_ENVIRONMENT_ID = "fixture-environment";
    process.env.NODE_ENV = "development";
    delete process.env.PUBLIC_ORIGIN;
    delete process.env.TRUST_PROXY;
    const app = express();
    const security = installSecurity(app, null);
    createAccountSecurity(app, null, security, { mailer: { enabled: false }, encryptionKey: "" });
    app.post("/api/login", (req, res) => res.status(401).json({ error: "fixture: rejected credentials" }));
    app.put("/api/account/password", (req,res) => res.status(401).json({ error: "fixture: no session" }));
    app.get("/api/health", (req,res) => res.json({ ok: true }));
    app.use(security.errorHandler);
    const server = app.listen(0,"127.0.0.1"); await once(server,"listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    });
    const request = async (ip, { route = "/api/login", method = "POST", extra = {} } = {}) => {
        const response = await fetch(origin+route, { method,
            headers: { Origin: origin, "Content-Type":"application/json", ...(ip === undefined ? {} : {"X-Real-IP":ip}), ...extra },
            ...(["GET","HEAD"].includes(method) ? {} : { body: "{}" }) });
        return { status: response.status, headers: response.headers, data: await response.json() };
    };
    return { request, origin };
}

test("Railway modu açıkça seçilmeli ve çalışma ortamı doğrulanmalı", () => {
    assert.equal(createClientIdentity({}).source,"request");
    assert.throws(()=>createClientIdentity({RATE_LIMIT_IP_SOURCE:"true"}),/RATE_LIMIT_IP_SOURCE/);
    assert.throws(()=>createClientIdentity({RATE_LIMIT_IP_SOURCE:"railway"}),/Railway/);
    assert.equal(createClientIdentity({RATE_LIMIT_IP_SOURCE:"railway",RAILWAY_SERVICE_ID:"test",RAILWAY_ENVIRONMENT_ID:"test"}).source,"railway");
});

test("Yalnızca tek bir IP kabul edilir; IPv4 eşlemeleri ve IPv6 yazımları normalize edilir", () => {
    for (const value of [undefined,null,[],"","unknown","203.0.113.1, 198.51.100.1","203.0.113.1:1234","[2001:db8::1]","fe80::1%eth0"]) assert.equal(normalizeIp(value),null);
    assert.equal(normalizeIp("::ffff:192.0.2.8"),"192.0.2.8");
    assert.equal(normalizeIp("0:0:0:0:0:ffff:c000:208"),"192.0.2.8");
    assert.equal(normalizeIp("2001:0DB8:0000:0000:0000:0000:0000:0001"),"2001:db8::1");
});

test("Aynı vekilin arkasındaki iki kullanıcı ayrı giriş bütçeleri alır; 11. istek 429 döner", async t => {
    const f = await fixture(t);
    for(let i=0;i<10;i++) assert.equal((await f.request("203.0.113.10")).status,401);
    const blocked = await f.request("203.0.113.10");
    assert.equal(blocked.status,429);
    assert.ok(Number(blocked.headers.get("retry-after"))>0);
    assert.equal((await f.request("203.0.113.11")).status,401);
    assert.equal((await f.request("203.0.113.10",{extra:{"X-Forwarded-For":"192.0.2.90","CF-Connecting-IP":"192.0.2.91","Forwarded":"for=192.0.2.92"}})).status,429);
});

test("Railway modu bozuk, eksik ve yinelenmiş X-Real-IP için başka adrese düşmez", async t => {
    const f=await fixture(t);
    for(const value of [undefined,"invalid","203.0.113.1, 203.0.113.2","203.0.113.1:8888"]) assert.equal((await f.request(value)).status,503);
    const duplicate = await new Promise((resolve,reject) => {
        const req=http.request(f.origin+"/api/health", { headers: ["Host",new URL(f.origin).host,"X-Real-IP","203.0.113.1","x-real-ip","203.0.113.2"] },res=>{res.resume();res.on("end",()=>resolve(res.statusCode));});
        req.on("error",reject);req.end();
    });
    assert.equal(duplicate,503);
    assert.equal((await f.request("203.0.113.1",{route:"/api/health",method:"GET"})).status,200);
});

test("IPv6 /56 içindeki adres döndürme ve IPv4 eşlemeleri yeni bütçe açmaz", async t => {
    const f=await fixture(t);
    for(let i=0;i<10;i++) assert.equal((await f.request(`2001:db8:1234:5600::${i+1}`)).status,401);
    assert.equal((await f.request("2001:db8:1234:56ff::abcd")).status,429);
    assert.equal((await f.request("2001:db8:1234:5700::1")).status,401);
    for(let i=0;i<10;i++) assert.equal((await f.request("198.51.100.10")).status,401);
    assert.equal((await f.request("::ffff:198.51.100.10")).status,429);
});

test("Doğrudan mod istemcinin yolladığı proxy başlıklarını kimlik kabul etmez",async t=>{
    const f=await fixture(t,"request");
    for(let i=0;i<10;i++) assert.equal((await f.request(`203.0.113.${i+1}`,{extra:{"X-Forwarded-For":`198.51.100.${i+1}`}})).status,401);
    assert.equal((await f.request("203.0.113.250")).status,429);
});

test("Parola değiştirme, e-posta ve MFA sınırları da aynı doğrulanmış IP kaynağını kullanır",async t=>{
    const f=await fixture(t);
    for(let i=0;i<10;i++) assert.equal((await f.request("203.0.113.20",{route:"/api/account/password",method:"PUT"})).status,401);
    assert.equal((await f.request("203.0.113.20",{route:"/api/account/password",method:"PUT"})).status,429);
    assert.equal((await f.request("203.0.113.21",{route:"/api/account/password",method:"PUT"})).status,401);
    for(let i=0;i<10;i++) assert.equal((await f.request("203.0.113.30",{route:"/api/password/forgot"})).status,503);
    assert.equal((await f.request("203.0.113.30",{route:"/api/password/forgot"})).status,429);
    assert.equal((await f.request("203.0.113.31",{route:"/api/password/forgot"})).status,503);
    for(let i=0;i<20;i++) assert.equal((await f.request("203.0.113.40",{route:"/api/account/mfa/setup"})).status,401);
    assert.equal((await f.request("203.0.113.40",{route:"/api/account/mfa/setup"})).status,429);
    assert.equal((await f.request("203.0.113.41",{route:"/api/account/mfa/setup"})).status,401);
});

test("Genel API sayacı kullanıcı bazında ayrılır ve IP değeri yanıtta yayınlanmaz",async t=>{
    const f=await fixture(t);
    const a=await f.request("203.0.113.60",{route:"/api/health",method:"GET"});
    const a2=await f.request("203.0.113.60",{route:"/api/health",method:"GET"});
    const b=await f.request("203.0.113.61",{route:"/api/health",method:"GET"});
    assert.match(a.headers.get("ratelimit"),/r=999/);
    assert.match(a2.headers.get("ratelimit"),/r=998/);
    assert.match(b.headers.get("ratelimit"),/r=999/);
    assert.ok(!JSON.stringify([...a.headers]).includes("203.0.113.60"));
});
