"use strict";

const path = require("node:path");
const { S3Client,HeadObjectCommand,PutObjectCommand,GetObjectCommand,ListObjectsV2Command,DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { verifyDatabase,timestamp } = require("./backups");
const { backupKey,encryptBackup,decryptBackup,readBackupFile,writeNewFile,sha256,MAX_BACKUP_BYTES,ENVELOPE_BYTES } = require("./backup-crypto");

const RETENTION = 7;
const FORMAT = "redforums-aes256gcm-v1";
const failure = code => Object.assign(new Error("Disk dışı yedekleme işlemi tamamlanamadı."),{code});
const missing = error => error?.$metadata?.httpStatusCode === 404 || ["NotFound","NoSuchKey"].includes(error?.name);
const conflict = error => error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed";
const safeError = error => /^[A-Za-z0-9_]{1,60}$/.test(error?.code||error?.name||"") ? error.code||error.name : "OFFSITE_FAILED";

async function readBody(body, maximum) {
    if (!body || !body[Symbol.asyncIterator]) throw failure("OFFSITE_BODY_MISSING");
    let timer;
    const consume=async()=>{
        const chunks=[];let size=0;
        for await (const part of body) {
            const chunk=Buffer.from(part);size+=chunk.length;
            if(size>maximum){body.destroy?.();throw failure("OFFSITE_OBJECT_TOO_LARGE");}
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    };
    try {
        return await Promise.race([consume(),new Promise((_,reject)=>{
            timer=setTimeout(()=>{const error=failure("OFFSITE_DOWNLOAD_TIMEOUT");body.destroy?.(error);reject(error);},30000);
            timer.unref?.();
        })]);
    } finally {clearTimeout(timer);}
}

class OffsiteBackups {
    constructor({client,bucket,prefix,key,clock=Date.now}) {
        this.client=client;this.bucket=bucket;this.prefix=prefix;this.key=key;this.clock=clock;
        this.keyId=sha256(key).slice(0,16);
        this.lastError=null;this.lastVerifiedAt=null;this.lastObjectCreatedAt=null;this.lastFilename=null;
        this.running=null;
    }
    async send(command) {
        return this.client.send(command,{abortSignal:AbortSignal.timeout(30000)});
    }
    objectKey(filename) {
        if(path.basename(filename)!==filename || timestamp(filename)===null)throw failure("OFFSITE_FILENAME_INVALID");
        return this.prefix+filename+".rfbak";
    }
    managedFilename(key) {
        if(typeof key!=="string" || !key.startsWith(this.prefix) || !key.endsWith(".db.rfbak"))return null;
        const filename=key.slice(this.prefix.length,-6);
        return path.basename(filename)===filename && timestamp(filename)!==null ? filename : null;
    }
    async list() {
        const copies=new Map();let token;const seen=new Set();let pages=0;
        do {
            if(++pages>100)throw failure("OFFSITE_LIST_LIMIT");
            const page=await this.send(new ListObjectsV2Command({Bucket:this.bucket,Prefix:this.prefix,ContinuationToken:token}));
            for(const item of page.Contents||[]) {
                const filename=this.managedFilename(item.Key);
                if(filename)copies.set(item.Key,{key:item.Key,filename,createdAt:new Date(timestamp(filename)).toISOString(),sizeBytes:item.Size});
            }
            if(copies.size>10000)throw failure("OFFSITE_LIST_LIMIT");
            token=page.IsTruncated?page.NextContinuationToken:undefined;
            if(page.IsTruncated && (!token||seen.has(token)))throw failure("OFFSITE_PAGINATION_FAILED");
            if(token)seen.add(token);
        }while(token);
        return [...copies.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.key.localeCompare(a.key));
    }
    sync(filename) {
        if(this.running)return this.running;
        this.running=this.syncOnce(filename).catch(error=>{this.lastError=safeError(error);throw error;})
            .finally(()=>{this.running=null;});
        return this.running;
    }
    async syncOnce(filename) {
        const basename=path.basename(filename);
        const objectKey=this.objectKey(basename);
        if(this.lastFilename===basename && !this.lastError)return;
        const data=await readBackupFile(filename);
        await verifyDatabase(filename);
        const plaintextHash=sha256(data);
        let head;
        try {head=await this.send(new HeadObjectCommand({Bucket:this.bucket,Key:objectKey}));}
        catch(error){if(!missing(error))throw error;}
        if(!head) {
            const encrypted=encryptBackup(data,this.key);
            try {
                await this.send(new PutObjectCommand({Bucket:this.bucket,Key:objectKey,Body:encrypted,ContentLength:encrypted.length,
                    ContentType:"application/octet-stream",CacheControl:"no-store",IfNoneMatch:"*",
                    Metadata:{format:FORMAT,plainsha256:plaintextHash,keyid:this.keyId}}));
            }catch(error){if(!conflict(error))throw error;}
            head=await this.send(new HeadObjectCommand({Bucket:this.bucket,Key:objectKey}));
        }
        if(head.Metadata?.format!==FORMAT || head.Metadata?.plainsha256!==plaintextHash || head.Metadata?.keyid!==this.keyId ||
            head.ContentLength!==data.length+ENVELOPE_BYTES)throw failure("OFFSITE_OBJECT_CONFLICT");
        const encrypted=await this.readEncrypted(objectKey);
        const restored=decryptBackup(encrypted,this.key);
        if(sha256(restored)!==plaintextHash)throw failure("OFFSITE_VERIFICATION_FAILED");
        // Retention is applied only after download, authenticated decryption and
        // equality with the locally verified SQLite snapshot have succeeded.
        const copies=await this.list();
        if(!copies.some(copy=>copy.key===objectKey))throw failure("OFFSITE_LIST_INCONSISTENT");
        for(const old of copies.slice(RETENTION))await this.send(new DeleteObjectCommand({Bucket:this.bucket,Key:old.key}));
        this.lastFilename=basename;this.lastVerifiedAt=new Date(this.clock()).toISOString();
        this.lastObjectCreatedAt=new Date(timestamp(basename)).toISOString();this.lastError=null;
    }
    async readEncrypted(key) {
        if(!this.managedFilename(key))throw failure("OFFSITE_FILENAME_INVALID");
        const result=await this.send(new GetObjectCommand({Bucket:this.bucket,Key:key}));
        if(result.ContentLength!==undefined && (result.ContentLength<ENVELOPE_BYTES || result.ContentLength>MAX_BACKUP_BYTES+ENVELOPE_BYTES)) {
            result.Body?.destroy?.();throw failure("OFFSITE_OBJECT_TOO_LARGE");
        }
        return readBody(result.Body,MAX_BACKUP_BYTES+ENVELOPE_BYTES);
    }
    async download(filename,destination) {
        const encrypted=await this.readEncrypted(this.objectKey(filename));
        // Verify before publishing the downloaded encrypted object.
        decryptBackup(encrypted,this.key);
        return writeNewFile(destination,encrypted);
    }
    status() {
        return {enabled:true,encrypted:true,retentionCopies:RETENTION,lastError:this.lastError,
            lastVerifiedAt:this.lastVerifiedAt,lastObjectCreatedAt:this.lastObjectCreatedAt};
    }
    async stop() {await this.running?.catch(()=>{});this.client.destroy?.();}
}

function createOffsiteBackups(env=process.env,{client,clock}={}) {
    if(!env.OFFSITE_BACKUP_ENABLED || env.OFFSITE_BACKUP_ENABLED==="false")return null;
    if(env.OFFSITE_BACKUP_ENABLED!=="true")throw new Error("OFFSITE_BACKUP_ENABLED true veya false olmalı.");
    const required=["BACKUP_S3_ENDPOINT","BACKUP_S3_BUCKET","BACKUP_S3_ACCESS_KEY_ID","BACKUP_S3_SECRET_ACCESS_KEY","BACKUP_ENCRYPTION_KEY"];
    for(const name of required)if(!env[name])throw new Error(`Disk dışı yedek ayarı eksik: ${name}`);
    let endpoint;
    try {endpoint=new URL(env.BACKUP_S3_ENDPOINT);}catch{throw new Error("Geçersiz R2 S3 endpoint.");}
    // R2-only endpoint allowlist prevents accidental secret/data delivery to an
    // arbitrary endpoint. Buckets and credentials are supplied explicitly.
    if(endpoint.protocol!=="https:" || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname) ||
        endpoint.username || endpoint.password || endpoint.port || endpoint.pathname!=="/" || endpoint.search || endpoint.hash)throw new Error("Geçersiz R2 S3 endpoint.");
    if(!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.BACKUP_S3_BUCKET))throw new Error("Geçersiz R2 bucket adı.");
    const prefix=env.BACKUP_S3_PREFIX||"redforums/production/";
    if(!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/$/.test(prefix) || prefix.length>128)throw new Error("Geçersiz yedek prefix değeri.");
    const key=backupKey(env.BACKUP_ENCRYPTION_KEY);
    if(env.MFA_ENCRYPTION_KEY && env.MFA_ENCRYPTION_KEY===env.BACKUP_ENCRYPTION_KEY)throw new Error("Yedek ve MFA anahtarları ayrı olmalı.");
    const transport=client||new S3Client({endpoint:endpoint.origin,region:"auto",forcePathStyle:true,maxAttempts:2,
        credentials:{accessKeyId:env.BACKUP_S3_ACCESS_KEY_ID,secretAccessKey:env.BACKUP_S3_SECRET_ACCESS_KEY},
        requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED",
        requestHandler:{connectionTimeout:5000,requestTimeout:15000}});
    return new OffsiteBackups({client:transport,bucket:env.BACKUP_S3_BUCKET,prefix,key,clock});
}

module.exports={createOffsiteBackups,OffsiteBackups,safeError};
