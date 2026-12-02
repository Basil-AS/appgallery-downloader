import { isTrustedApkUrl } from "../worker/appgallery.js";
import { createWorker } from "../worker/site-worker.js";
import { createWriteStream } from "node:fs";
import { rename, rm, mkdir, open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { resolve } from "node:path";
export const DEFAULT_API = "https://appgallery-downloader.basil-as.workers.dev";
const directWorker = createWorker();
export async function apiRequest(base, path, params = {}) {
    const direct = base === "direct";
    const root = new URL(direct ? "https://local.invalid" : base);
    if (root.username || root.password || (root.protocol !== "https:" && !(root.protocol === "http:" && ["localhost","127.0.0.1"].includes(root.hostname)))) throw new Error("API requires HTTPS (or local HTTP)");
    const url = new URL(path, root); for (const [key,value] of Object.entries(params)) if (value != null) url.searchParams.set(key,value);
    const response = direct ? await directWorker.fetch(new Request(url)) : await fetch(url,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(60000),redirect:"error"});
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(`${data.error?.code || response.status}: ${data.error?.message || "API error"}`);
    return data;
}
export async function fetchApk(url, range) {
    for (let i=0;i<5;i++) {
        if (!isTrustedApkUrl(url)) {
            let info = "invalid URL";
            try { const u=new URL(url); info=`${u.protocol}//${u.hostname} (port=${u.port || "default"}, apkPath=${/\.apk$/i.test(u.pathname)})`; } catch {}
            throw new Error("Untrusted APK URL or redirect: "+info);
        }
        const response = await fetch(url,{headers:range?{Range:range}:{},redirect:"manual",signal:AbortSignal.timeout(range?30000:900000)});
        if ([301,302,303,307,308].includes(response.status)) {
            const loc=response.headers.get("location"); await response.body?.cancel(); if(!loc) throw new Error("Redirect without location"); url=new URL(loc,url).href; continue;
        }
        if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`APK CDN HTTP ${response.status}`); }
        return response;
    }
    throw new Error("Too many APK redirects");
}
export async function zipPrefix(response) {
    const reader=response.body.getReader(), out=new Uint8Array(4); let offset=0;
    try { while(offset<4) { const {done,value}=await reader.read(); if(done) break; const take=Math.min(4-offset,value.length); out.set(value.subarray(0,take),offset); offset+=take; } }
    finally { await reader.cancel(); reader.releaseLock(); }
    return offset===4 && out[0]===0x50 && out[1]===0x4b && out[2]===3 && out[3]===4;
}
export async function downloadApk(file, dir) {
    if (!/^[A-Za-z0-9._-]+\.apk$/.test(file.name) || !isTrustedApkUrl(file.url)) throw new Error("Unsafe download metadata");
    await mkdir(dir,{recursive:true}); const path=resolve(dir,file.name), part=path+`.${crypto.randomUUID()}.part`;
    try {
        const response=await fetchApk(file.url); await pipeline(Readable.fromWeb(response.body),createWriteStream(part,{flags:"wx"}));
        const handle=await open(part,"r"); try { const buffer=Buffer.alloc(4); const {bytesRead}=await handle.read(buffer,0,4,0); if(bytesRead!==4 || !buffer.equals(Buffer.from([0x50,0x4b,3,4]))) throw new Error("Not a ZIP/APK file"); } finally { await handle.close(); }
        await rename(part,path); return path;
    } catch (error) { await rm(part,{force:true}); throw error; }
}
