"use strict";

const { test }=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {Readable}=require("node:stream");
const {spawnSync}=require("node:child_process");
const sqlite3=require("sqlite3");
const {S3Client}=require("@aws-sdk/client-s3");
const {BackupService,verifyDatabase}=require("../backups");
const {createOffsiteBackups}=require("../offsite-backups");
const {backupKey,encryptBackup,decryptBackup,writeNewFile,MAX_BACKUP_BYTES}=require("../backup-crypto");

const key=Buffer.alloc(32,7),secret=key.toString("base64");
const env={OFFSITE_BACKUP_ENABLED:"true",BACKUP_S3_ENDPOINT:`https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
    BACKUP_S3_BUCKET:"redforums-backups",BACKUP_S3_ACCESS_KEY_ID:"fixture-access",BACKUP_S3_SECRET_ACCESS_KEY:"fixture-secret",
    BACKUP_ENCRYPTION_KEY:secret};
const prefix="redforums/production/";
const silent={info(){},error(){}};
const run=(db,sql)=>new Promise((resolve,reject)=>db.run(sql,error=>error?reject(error):resolve()));
const get=(db,sql)=>new Promise((resolve,reject)=>db.get(sql,[],(error,row)=>error?reject(error):resolve(row)));
const close=db=>new Promise(resolve=>db.close(resolve));
const error=(name,status)=>Object.assign(new Error("fixture provider failure"),{name,$metadata:{httpStatusCode:status}});

class FakeS3 {
    constructor(){this.objects=new Map();this.commands=[];this.failPut=false;this.corrupt=false;this.timeoutAfterPut=false;this.pageSize=1000;}
    async send(command,options){
        const name=command.constructor.name,input=command.input;
        assert.ok(options.abortSignal);
        this.commands.push({name,input});
        const object=this.objects.get(input.Key);
        switch(name){
            case "HeadObjectCommand":
                if(!object)throw error("NotFound",404);
                return {ContentLength:object.body.length,Metadata:object.metadata};
            case "PutObjectCommand":
                assert.equal(input.IfNoneMatch,"*");assert.equal(input.ACL,undefined);
                if(this.failPut)throw error("AccessDenied",403);
                if(object)throw error("PreconditionFailed",412);
                this.objects.set(input.Key,{body:Buffer.from(input.Body),metadata:{...input.Metadata}});
                if(this.timeoutAfterPut){this.timeoutAfterPut=false;throw error("TimeoutError",504);}
                return {};
            case "GetObjectCommand":{
                if(!object)throw error("NoSuchKey",404);
                const bytes=Buffer.from(object.body);
                if(this.corrupt)bytes[bytes.length-1]^=1;
                return {ContentLength:bytes.length,Body:Readable.from([bytes])};
            }
            case "ListObjectsV2Command":{
                const entries=[...this.objects].filter(([k])=>k.startsWith(input.Prefix)).sort(([a],[b])=>a.localeCompare(b));
                const start=Number(input.ContinuationToken||0),part=entries.slice(start,start+this.pageSize);
                return {Contents:part.map(([Key,obj])=>({Key,Size:obj.body.length})),IsTruncated:start+part.length<entries.length,
                    NextContinuationToken:start+part.length<entries.length?String(start+part.length):undefined};
            }
            case "DeleteObjectCommand":this.objects.delete(input.Key);return {};
            default:throw new Error("Unexpected command "+name);
        }
    }
    destroy(){}
}

async function fixture(t){
    const folder=await fs.mkdtemp(path.join(os.tmpdir(),"redforums-offsite-"));
    const database=new sqlite3.Database(path.join(folder,"live.db"));
    await run(database,"CREATE TABLE notes(id INTEGER PRIMARY KEY,content TEXT)");
    await run(database,"INSERT INTO notes(content) VALUES('private fixture note')");
    let now=Date.parse("2027-01-10T03:01:00Z");
    const local=new BackupService(database,{directory:path.join(folder,"backups"),clock:()=>now,logger:silent});
    const filename=await local.create();const file=path.join(folder,"backups",filename);
    const client=new FakeS3();const remote=createOffsiteBackups(env,{client,clock:()=>now});
    t.after(async()=>{await local.stop();await remote.stop();await close(database);
        assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(folder,{recursive:true,force:true});});
    return {folder,database,local,filename,file,client,remote,clock:()=>now,advance:ms=>{now+=ms;}};
}

function seedOld(client,count){
    for(let i=1;i<=count;i++){
        const stamp=new Date(Date.parse("2027-01-10T00:00:00Z")-i*86400000).toISOString().replace(/[-:.]/g,"");
        client.objects.set(`${prefix}redforums-${stamp}-${i.toString(16).padStart(8,"0")}.db.rfbak`,{body:Buffer.from("old fixture"),metadata:{}});
    }
}

test("Şifreli zarf doğru anahtarla açılır; yanlış anahtar ve değiştirilmiş dosya reddedilir",()=>{
    const plaintext=Buffer.from("private sample");
    const encrypted=encryptBackup(plaintext,key);
    assert.ok(!encrypted.includes(plaintext));assert.ok(!encrypted.equals(encryptBackup(plaintext,key)));
    assert.deepEqual(decryptBackup(encrypted,key),plaintext);
    assert.throws(()=>decryptBackup(encrypted,Buffer.alloc(32,8)),{code:"BACKUP_AUTHENTICATION_FAILED"});
    const tampered=Buffer.from(encrypted);tampered[tampered.length-1]^=1;
    assert.throws(()=>decryptBackup(tampered,key),{code:"BACKUP_AUTHENTICATION_FAILED"});
    assert.throws(()=>decryptBackup(Buffer.from("plain text"),key));
    assert.throws(()=>backupKey("invalid"));assert.throws(()=>backupKey(secret+"\n"));
});

test("R2 kapalıyken istemci oluşturulmaz; açıkken eksik/güvensiz ayarlar reddedilir",()=>{
    assert.equal(createOffsiteBackups({}),null);assert.equal(createOffsiteBackups({OFFSITE_BACKUP_ENABLED:"false"}),null);
    assert.throws(()=>createOffsiteBackups({...env,OFFSITE_BACKUP_ENABLED:"yes"}));
    assert.throws(()=>createOffsiteBackups({...env,BACKUP_S3_SECRET_ACCESS_KEY:""}),/BACKUP_S3_SECRET_ACCESS_KEY/);
    for(const endpoint of ["http://example.test","https://example.test","https://a.r2.cloudflarestorage.com","https://"+"a".repeat(32)+".r2.cloudflarestorage.com/?leak=1"]){
        assert.throws(()=>createOffsiteBackups({...env,BACKUP_S3_ENDPOINT:endpoint}));
    }
    assert.throws(()=>createOffsiteBackups({...env,BACKUP_S3_PREFIX:"../"}));
    assert.throws(()=>createOffsiteBackups({...env,MFA_ENCRYPTION_KEY:secret}),/ayrı/);
});

test("Gerçek SQLite kopyası şifrelenir, R2'den geri okunur ve ayrı dosyada geri yüklenir",async t=>{
    const f=await fixture(t);await f.remote.sync(f.file);
    assert.equal(f.client.objects.size,1);
    const object=[...f.client.objects.values()][0];
    assert.ok(!object.body.includes(Buffer.from("SQLite format 3")));
    assert.ok(!object.body.includes(Buffer.from("private fixture note")));
    assert.ok(f.remote.status().lastVerifiedAt);
    assert.equal(f.remote.status().lastError,null);
    const encryptedFile=path.join(f.folder,"download.rfbak");await f.remote.download(f.filename,encryptedFile);
    const restoredFile=path.join(f.folder,"restored.db");
    const child=spawnSync(process.execPath,[path.join(__dirname,"../scripts/backup-decrypt.js"),encryptedFile,restoredFile],{
        env:{...process.env,BACKUP_ENCRYPTION_KEY:secret,DB_PATH:path.join(f.folder,"live.db")},encoding:"utf8",timeout:15000,windowsHide:true});
    assert.equal(child.status,0,child.stderr);
    await verifyDatabase(restoredFile);
    const restored=new sqlite3.Database(restoredFile,sqlite3.OPEN_READONLY);
    try{assert.equal((await get(restored,"SELECT content FROM notes")).content,"private fixture note");}finally{await close(restored);}
    await run(f.database,"INSERT INTO notes(content) VALUES('later live change')");
    assert.equal((await get(f.database,"SELECT COUNT(*) AS n FROM notes")).n,2);
    await assert.rejects(f.remote.download(f.filename,encryptedFile),{code:"EEXIST"});
    assert.equal((await f.remote.list()).length,1);
    const counts=f.client.commands.filter(cmd=>cmd.name==="PutObjectCommand").length;
    await f.remote.sync(f.file);assert.equal(f.client.commands.filter(cmd=>cmd.name==="PutObjectCommand").length,counts);
});

test("Yalnızca doğrulanmış yeni kopyadan sonra son 7 uzak yedek tutulur; diğer nesneler korunur",async t=>{
    const f=await fixture(t);seedOld(f.client,9);f.client.pageSize=3;
    f.client.objects.set(prefix+"do-not-delete.txt",{body:Buffer.from("keep"),metadata:{}});
    f.client.objects.set("other-project/keep.db.rfbak",{body:Buffer.from("keep"),metadata:{}});
    await f.remote.sync(f.file);
    assert.equal((await f.remote.list()).length,7);
    assert.ok(f.client.objects.has(f.remote.objectKey(f.filename)));
    assert.ok(f.client.objects.has(prefix+"do-not-delete.txt"));assert.ok(f.client.objects.has("other-project/keep.db.rfbak"));
    const firstDelete=f.client.commands.findIndex(cmd=>cmd.name==="DeleteObjectCommand");
    assert.ok(firstDelete>f.client.commands.findIndex(cmd=>cmd.name==="GetObjectCommand"));
    assert.equal(f.client.commands.filter(cmd=>cmd.name==="DeleteObjectCommand").length,3);
});

test("Yükleme veya indirme doğrulaması başarısız olursa eski uzak yedekler silinmez",async t=>{
    const f=await fixture(t);seedOld(f.client,9);f.client.failPut=true;
    await assert.rejects(f.remote.sync(f.file));assert.equal(f.client.objects.size,9);
    assert.equal(f.remote.status().lastError,"AccessDenied");
    f.client.failPut=false;f.client.corrupt=true;
    await assert.rejects(f.remote.sync(f.file),{code:"BACKUP_AUTHENTICATION_FAILED"});
    assert.equal(f.client.objects.size,10);
    assert.equal(f.client.commands.filter(cmd=>cmd.name==="DeleteObjectCommand").length,0);
    await verifyDatabase(f.file);
});

test("Yanıtı kaybolan başarılı yükleme yeniden denemede üzerine yazılmaz",async t=>{
    const f=await fixture(t);f.client.timeoutAfterPut=true;
    await assert.rejects(f.remote.sync(f.file));
    const before=Buffer.from(f.client.objects.get(f.remote.objectKey(f.filename)).body);
    await f.remote.sync(f.file);
    assert.equal(f.client.commands.filter(cmd=>cmd.name==="PutObjectCommand").length,1);
    assert.deepEqual(f.client.objects.get(f.remote.objectKey(f.filename)).body,before);
    assert.equal(f.remote.status().lastError,null);
});

test("Aynı anahtardaki farklı nesne ve farklı şifreleme anahtarı sessizce değiştirilmez",async t=>{
    const f=await fixture(t);
    const k=f.remote.objectKey(f.filename);f.client.objects.set(k,{body:Buffer.from("foreign object"),metadata:{}});
    await assert.rejects(f.remote.sync(f.file),{code:"OFFSITE_OBJECT_CONFLICT"});
    assert.equal(f.client.commands.filter(cmd=>cmd.name==="PutObjectCommand").length,0);
    assert.equal(f.client.objects.get(k).body.toString(),"foreign object");
});

test("R2 hatası yerel yedeği korur; 15 dakika sonra aynı kopya yeniden gönderilir",async t=>{
    const f=await fixture(t);f.client.failPut=true;const delays=[];
    const service=new BackupService(f.database,{directory:path.join(f.folder,"backups"),clock:f.clock,offsite:f.remote,logger:silent,
        setTimer:(_,delay)=>{delays.push(delay);return 1;},clearTimer:()=>{}});
    await service.start();
    assert.equal(delays[0],900000);assert.equal((await service.list()).length,1);
    assert.equal((await service.status()).offsite.lastError,"AccessDenied");
    f.client.failPut=false;f.advance(900001);await service.tick();
    assert.equal((await service.list()).length,1);assert.equal((await service.status()).lastError,null);
    assert.ok((await service.status()).offsite.lastVerifiedAt);
    await service.stop();
});

test("Bozuk SQLite ve güvenilmeyen dosya adları yüklenmez; geri yükleme mevcut dosyayı korur",async t=>{
    const f=await fixture(t);const bad=path.join(f.folder,"redforums-20270110T040000000Z-12345678.db");
    await fs.writeFile(bad,"not SQLite");await assert.rejects(f.remote.sync(bad));
    assert.equal(f.client.commands.filter(cmd=>cmd.name==="PutObjectCommand").length,0);
    assert.throws(()=>f.remote.objectKey("../"+f.filename));
    assert.equal(f.remote.managedFilename(prefix+"subdir/"+f.filename+".rfbak"),null);
    const existing=path.join(f.folder,"existing.db");await fs.writeFile(existing,"keep");
    await assert.rejects(writeNewFile(existing,Buffer.from("replace")),{code:"EEXIST"});
    assert.equal(await fs.readFile(existing,"utf8"),"keep");
    assert.equal((await fs.readdir(f.folder)).some(name=>name.startsWith(".restore-")),false);
});

test("Yanlış anahtarla CLI geri yüklemesi çıktı oluşturmaz ve canlı dosyayı değiştirmez",async t=>{
    const f=await fixture(t);const encrypted=encryptBackup(await fs.readFile(f.file),key);
    const source=path.join(f.folder,"fixture.rfbak"),target=path.join(f.folder,"must-not-exist.db");await fs.writeFile(source,encrypted);
    const child=spawnSync(process.execPath,[path.join(__dirname,"../scripts/backup-decrypt.js"),source,target],{
        env:{...process.env,BACKUP_ENCRYPTION_KEY:Buffer.alloc(32,8).toString("base64")},encoding:"utf8",timeout:15000,windowsHide:true});
    assert.notEqual(child.status,0);assert.match(child.stderr,/BACKUP_AUTHENTICATION_FAILED/);
    await assert.rejects(fs.stat(target),{code:"ENOENT"});assert.equal((await get(f.database,"SELECT COUNT(*) AS n FROM notes")).n,1);
});

test("Uzak nesne boyutu sınırı ve sayfalama döngüsü güvenli şekilde durdurulur",async t=>{
    const f=await fixture(t);let destroyed=false;
    const remote=createOffsiteBackups(env,{client:{send:async command=>{
        if(command.constructor.name==="GetObjectCommand")return {ContentLength:MAX_BACKUP_BYTES+100,Body:{destroy(){destroyed=true;}}};
        return {IsTruncated:true,NextContinuationToken:"same",Contents:[]};
    }}});
    await assert.rejects(remote.readEncrypted(remote.objectKey(f.filename)),{code:"OFFSITE_OBJECT_TOO_LARGE"});assert.equal(destroyed,true);
    await assert.rejects(remote.list(),{code:"OFFSITE_PAGINATION_FAILED"});
});

test("Gerçek AWS SDK R2 isteklerini koşullu yükleme, metadata ve özel erişimle oluşturur",async t=>{
    const f=await fixture(t);const objects=new Map();const methods=[];
    const transport={handle:async request=>{
        methods.push(request.method);
        assert.match(request.headers.authorization,/^AWS4-HMAC-SHA256 /);
        const objectKey=decodeURIComponent(request.path).slice(("/"+env.BACKUP_S3_BUCKET+"/").length);
        const response=(status,headers={},body="")=>({response:{statusCode:status,headers,body:Readable.from([Buffer.from(body)])}});
        const stored=objects.get(objectKey);
        if(request.method==="HEAD")return stored?response(200,{...stored.headers,"content-length":String(stored.body.length)}):response(404);
        if(request.method==="PUT"){
            assert.equal(request.headers["if-none-match"],"*");assert.equal(request.headers["x-amz-acl"],undefined);
            assert.equal(request.headers["x-amz-meta-format"],"redforums-aes256gcm-v1");
            const body=Buffer.from(request.body);assert.ok(!body.includes(Buffer.from("private fixture note")));
            objects.set(objectKey,{body,headers:Object.fromEntries(Object.entries(request.headers).filter(([name])=>name.startsWith("x-amz-meta-")))});
            return response(200,{etag:'"fixture"'});
        }
        if(request.query["list-type"]==="2")return response(200,{"content-type":"application/xml"},
            `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated>${[...objects].map(([k,obj])=>`<Contents><Key>${k}</Key><Size>${obj.body.length}</Size></Contents>`).join("")}</ListBucketResult>`);
        return stored?response(200,{"content-length":String(stored.body.length)},stored.body):response(404);
    }};
    const sdk=new S3Client({region:"auto",endpoint:env.BACKUP_S3_ENDPOINT,forcePathStyle:true,maxAttempts:1,
        credentials:{accessKeyId:"fixture-access",secretAccessKey:"fixture-secret"},requestHandler:transport,
        requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
    const remote=createOffsiteBackups(env,{client:sdk});
    try{await remote.sync(f.file);assert.equal(objects.size,1);assert.ok(remote.status().lastVerifiedAt);
        assert.deepEqual(methods,["HEAD","PUT","HEAD","GET","GET"]);
    }finally{await remote.stop();}
});

test("Kapanış devam eden uzak doğrulamayı bekler; sonrasında yeni zamanlayıcı açılmaz",async t=>{
    const f=await fixture(t);let release;let syncing=false;let stopped=false;let timerCount=0;
    const remote={sync:()=>{syncing=true;return new Promise(resolve=>{release=resolve;});},status:()=>({enabled:true}),stop:async()=>{stopped=true;}};
    const service=new BackupService(f.database,{directory:path.join(f.folder,"backups"),clock:f.clock,offsite:remote,logger:silent,
        setTimer:()=>{timerCount++;return 1;},clearTimer:()=>{}});
    const start=service.start();while(!syncing)await new Promise(resolve=>setImmediate(resolve));
    let completed=false;const stop=service.stop().then(()=>{completed=true;});
    await new Promise(resolve=>setImmediate(resolve));assert.equal(completed,false);release();
    await Promise.all([start,stop]);assert.equal(stopped,true);assert.equal(timerCount,0);
});
