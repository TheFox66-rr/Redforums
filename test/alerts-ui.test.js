"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {JSDOM}=require("jsdom");

test("Yönetici bildirim durumu ve test düğmesi doğru uçları kullanır",async t=>{
    const root=path.join(__dirname,"../public");
    const dom=new JSDOM(fs.readFileSync(path.join(root,"admin.html"),"utf8"),{url:"https://forum.example.test/admin.html",runScripts:"outside-only"});
    t.after(()=>dom.window.close());const w=dom.window,requests=[];
    w.getCurrentUser=()=>({id:1,username:"chief",role:"admin"});w.API_URL="/api";w.escapeHtml=value=>value;
    w.alert=()=>assert.fail("Arayüzde beklenmeyen hata");
    w.authFetch=async(url,options={})=>{
        requests.push({url,options});
        const data=url.endsWith("/test")?{message:"queued"}:url.endsWith("/security-alerts")?{enabled:true,recipientReady:true,pending:2,lastSentAt:null,lastError:null}:{stats:{totalUsers:1,bannedUsers:0,totalTopics:0,totalEntries:0},users:[],topics:[],entries:[]};
        return {ok:true,json:async()=>data};
    };
    w.eval(fs.readFileSync(path.join(root,"admin-page.js"),"utf8"));
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(w.document.getElementById("securityAlertsStatus").textContent,/Bekleyen: 2/);
    assert.equal(w.document.getElementById("securityAlertsTest").disabled,false);
    await w.testSecurityAlerts();
    const request=requests.find(r=>r.url.endsWith("/security-alerts/test"));assert.equal(request.options.method,"POST");assert.deepEqual(JSON.parse(request.options.body),{});
    assert.match(w.document.getElementById("securityAlertsStatus").textContent,/sıraya alındı/);
    // Allowlisted action dispatch is checked against the real auth script too.
    const authSource=fs.readFileSync(path.join(root,"auth.js"),"utf8");
    assert.match(authSource,/name === "testSecurityAlerts"/);assert.match(authSource,/name === "loadSecurityAlerts"/);
});
