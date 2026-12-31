"use strict";
const {createOffsiteBackups,safeError}=require("../offsite-backups");

(async()=>{
    const remote=createOffsiteBackups();
    if(!remote)throw new Error("Disk dışı yedekleme yapılandırılmamış.");
    try{
        const [action,filename,destination]=process.argv.slice(2);
        if(action==="list" && !filename){
            const copies=await remote.list();
            for(const copy of copies)console.log(`${copy.filename}\t${copy.createdAt}\t${copy.sizeBytes} bayt`);
            if(!copies.length)console.log("Disk dışı yedek bulunamadı.");
        }else if(action==="download" && filename && destination && process.argv.length===5){
            await remote.download(filename,destination);
            console.log("Şifreli yedek indirildi ve doğrulandı; mevcut dosyaların üzerine yazılmadı.");
        }else throw new Error("Kullanım: npm run backup:remote -- list VEYA download YEDEK_ADI.db YENI_DOSYA.rfbak");
    }finally{await remote.stop();}
})().catch(error=>{console.error(safeError(error));process.exitCode=1;});
