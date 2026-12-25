#!/usr/bin/env node
// Downloader family: standalone batch client. Generated entry point; shared core is scripts/batch-core.mjs.
import { parseArgs } from "node:util";
import { readFile,writeFile,mkdir,rename,rm,rmdir,stat,lstat,open } from "node:fs/promises";
import { createReadStream,createWriteStream } from "node:fs";
import { createHash,webcrypto } from "node:crypto";
import { resolve,join,basename } from "node:path";
import * as zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable, Writable } from "node:stream";
import { createContext,runInContext } from "node:vm";
import { setTimeout as sleep } from "node:timers/promises";
export const ORIGINS=Object.freeze({rustore:"https://rustore-downloader.basil-as.workers.dev","google-play":"https://google-play-downloader.basil-as.workers.dev",appgallery:"https://appgallery-downloader.basil-as.workers.dev"});
export const PACKAGE=/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const PREFIX=/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*\.$/;
const ARCHES=["arm64","armv7","x86_64","x86","tv"];
const ABIS={arm64:"arm64-v8a",armv7:"armeabi-v7a",x86_64:"x86_64",x86:"x86",tv:"tv"};
const sha=s=>createHash("sha256").update(s).digest("hex");
export function parsePackages(s){return String(s).replace(/^\uFEFF/,"").split(/\r?\n/).flatMap(l=>l.split("#",1)[0].split(/[\s,;]+/).filter(Boolean))}
const AG_ID=/^C\d{1,20}$/;
function appGalleryIdentifier(input){
  const value=String(input).trim();
  if(PACKAGE.test(value))return {package:value};
  if(AG_ID.test(value.toUpperCase()))return {id:value.toUpperCase()};
  if(/^https:\/\//i.test(value)){
    const u=new URL(value);
    if(u.username||u.password||u.port||!["appgallery.huawei.com","appgallery.cloud.huawei.com","appgallery.huawei.ru"].includes(u.hostname))throw new Error("Untrusted AppGallery link");
    const path=u.hash.startsWith("#/")?u.hash.slice(1).split("?")[0]:u.pathname;
    const id=path.match(/^\/(?:app|appdl|outGoingApp|marketshare\/app)\/(C\d{1,20})\/?$/i)?.[1];
    if(id)return {id:id.toUpperCase()};
    const pkg=path==="/app/detail"?u.searchParams.get("id"):u.searchParams.get("pkgName");
    if(["/appDetail","/app/detail"].includes(path)&&PACKAGE.test(pkg||""))return {package:pkg};
  }
  throw new Error("Specify an exact Android package, AppGallery C-ID or HTTPS link");
}
function confirmIdentifier(store,app,input){
  if(store!=="appgallery")return confirmApp(app,input);
  const q=appGalleryIdentifier(input);
  if(!PACKAGE.test(app.packageName||"")||(q.id?app.appId!==q.id:app.packageName!==q.package))throw new TransferError("AppGallery identity mismatch",409);
  return app;
}
function storeInputs(store,source){
  if(store!=="appgallery")return parsePackages(source);
  const out=[];
  for(const line of String(source).replace(/^\uFEFF/,"").split(/\r?\n/)){
    for(const token of line.split(/[\s,;]+/).filter(Boolean)){
      if(token.startsWith("#"))break;
      const isLink=/^https:\/\//i.test(token);
      const value=isLink?token:token.split("#",1)[0];
      if(value){const q=appGalleryIdentifier(value);out.push(q.id||q.package);}
      if(!isLink&&token.includes("#"))break;
    }
  }
  return out;
}
function nonempty(v){return typeof v==="string"&&v.trim()?v.trim():null}
function safeInt(v){const n=Number(v);return Number.isSafeInteger(n)&&n>0?n:null}
function partName(s){const x=String(s??"").replace(/[^A-Za-z0-9._-]/g,"_").slice(0,120);if(!x||x==="."||x==="..")throw new Error("Invalid file or version name");return x}
function safeName(s,extension){const name=partName(s);if(name!==s||!name.toLowerCase().endsWith(extension)||basename(name)!==name)throw new Error("Invalid delivery file name");return name}
function trustedGoogleCdn(s,redirect=false){
  try{const u=new URL(s),h=u.hostname;
    return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&(
      h==="play.googleapis.com"||h==="android.clients.google.com"||h.endsWith(".googleusercontent.com")||
      (redirect&&(h.endsWith(".gvt1.com")||h==="dl.google.com"||h==="dl-ssl.google.com")));
  }catch{return false;}
}
function publicGoogleFile(f,opts){return opts.transport!=="worker"&&!f.cookies?.length&&trustedGoogleCdn(f.url)?f.url:null;}
export function secureUrl(s,store){
  const u=new URL(s);
  if(u.protocol!=="https:"||u.username||u.password||u.port)throw new Error("Unsafe download URL");
  if(store==="appgallery"&&!["dbankcloud.com","dbankcloud.ru","dbankcloud.cn","dbankcdn.com","dbankcdn.ru"].some(d=>u.hostname===d||u.hostname.endsWith("."+d)))throw new Error("Untrusted Huawei CDN");
  if(store==="google-play"&&u.origin!==ORIGINS["google-play"])throw new Error("Untrusted Google Play download transport");
  if(store==="rustore"&&(!u.hostname.includes(".")||/^[\d.]+$/.test(u.hostname)||u.hostname==="localhost"||/\.(local|internal|localhost)$/.test(u.hostname)))throw new Error("Invalid RuStore download host");
  return u.href
}
function digestValue(value){
  if(typeof value!=="string")return null;
  const v=value.trim();if(/^[a-f\d]{64}$/i.test(v))return {algorithm:"sha256",hex:v.toLowerCase()};
  if(/^[a-f\d]{40}$/i.test(v))return {algorithm:"sha1",hex:v.toLowerCase()};
  if(/^[A-Za-z0-9_+/-]+={0,2}$/.test(v)){
    const b=Buffer.from(v,"base64");if(b.length===32||b.length===20)return{algorithm:b.length===32?"sha256":"sha1",hex:b.toString("hex")}
  }
  return null
}
export function fileIdentity(store,app,file){return sha(JSON.stringify([store,app.packageName,app.versionName,app.versionCode,file.name,file.size,file.digest||sha(file.url)]))}
export class TransferError extends Error{constructor(message,status=0,retryAfter=0){super(message);this.status=status;this.retryAfter=retryAfter}}
function retryAfter(r){const value=r.headers.get("retry-after");if(!value)return 0;const n=Number(value);return Number.isFinite(n)?Math.min(120,Math.max(0,n)):Math.min(120,Math.max(0,(Date.parse(value)-Date.now())/1000||0))}
function cleanError(e){return String(e?.message||e).replace(/https?:\/\/[^\s"'<>]+/g,"[URL]").replace(/[\u0000-\u001f\u007f]/g," ").slice(0,400)}
function apiURL(store,path,params,origin=ORIGINS[store]){const url=new URL(path,origin);for(const[k,v]of Object.entries(params||{}))if(v!=null)url.searchParams.set(k,String(v));return url}
const TRANSPORTS=["auto","direct","worker","fallback"];
const transportError=e=>!e.status||[408,500,502,503,504,520,521,522,523,524,525,526].includes(e.status);
function normalizeWorkerOrigin(value){
  const raw=String(value||"").trim();if(!raw)return null;
  try{const u=new URL(raw);const local=u.hostname==="localhost"||u.hostname==="127.0.0.1";if((u.protocol!=="https:"&&!(u.protocol==="http:"&&local))||u.username||u.password)return null;return u.origin}catch{return null}
}
export function workerOriginsFor(store,opts={}){
  const primary=normalizeWorkerOrigin(opts.worker)||ORIGINS[store];
  const envList=String(process.env.APK_FAMILY_FALLBACK_WORKERS||"").split(/[\s,;]+/);
  const cliList=(Array.isArray(opts["fallback-worker"])?opts["fallback-worker"]:[opts["fallback-worker"]]).flatMap(v=>String(v||"").split(/[\s,;]+/));
  const fallbacks=[...new Set([...cliList,...envList].map(normalizeWorkerOrigin).filter(Boolean))].filter(o=>o!==primary);
  return opts.transport==="fallback"?[...fallbacks,primary]:[primary,...fallbacks];
}
async function request(store,path,params={},body,fetcher=fetch,{direct=false,local=null,origin=ORIGINS[store]}={}){
  const url=apiURL(store,path,params,origin);
  if(direct&&store==="rustore"){url.hostname="backapi.rustore.ru";url.pathname=url.pathname.slice(4);}
  let response;
  try{
    response=await (local?local(url):fetcher(url,{method:body===undefined?"GET":"POST",headers:{Accept:"application/json",...(body===undefined?{}:{"Content-Type":"application/json"}),...(store==="rustore"?{ruStoreVerCode:"110802"}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(direct?15000:60000)}));
  }catch{throw new TransferError("Store API connection failed",502);}
  let data;
  try{data=await response.json()}catch{throw new TransferError("Store API invalid JSON (HTTP "+response.status+")",response.ok?502:response.status,retryAfter(response))}
  if(!response.ok){
    if(store==="appgallery")throw new TransferError("AppGallery "+(data?.error?.code||"HTTP "+response.status)+": "+(data?.error?.message||"API request failed"),response.status,retryAfter(response));
    throw new TransferError("RuStore API HTTP "+response.status,response.status,retryAfter(response));
  }
  if(store==="rustore"){
    if(data?.code!=="OK"||data.body==null)throw new TransferError("RuStore API: "+String(data?.code||"invalid_response"),["NOT_FOUND","APP_NOT_FOUND"].includes(data?.code)?404:422);
    return data.body;
  }
  if(!data?.ok)throw new TransferError("AppGallery API: "+String(data?.error?.code||"invalid_response"),422);
  return data
}
const AG_MODULES=["js/family.js","js/common.js","worker/appgallery.js","worker/search-relevance.js","worker/site-worker.js"];
async function localAppGallery(sources,fetcher){
  const sourceMap=new Map(sources),urls=new Map();
  for(const name of AG_MODULES){
    const original=sourceMap.get(name);
    if(typeof original!=="string")throw new Error("Local AppGallery runtime is not bundled");
    let source=original;
    for(const [dep,url]of urls){
      const relative=dep.startsWith("js/")?(name.startsWith("js/")?"./"+dep.slice(3):"../"+dep):"./"+dep.split("/").at(-1);
      source=source.replaceAll('from "'+relative+'"','from "'+url+'"');
    }
    source=source.replaceAll("console.info(","console.warn(");
    urls.set(name,"data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  }
  const {createClient}=await import(urls.get("worker/appgallery.js"));
  const {createWorker}=await import(urls.get("worker/site-worker.js"));
  return createWorker(null,(region,opts)=>createClient(fetcher,{region,...opts}));
}
function makeStoreRequest(store,opts,sources,fetcher){
  const mode=opts.transport||"auto";
  if(!TRANSPORTS.includes(mode))throw new Error("Invalid transport");
  const directAvailable=store==="rustore"||store==="appgallery"&&AG_MODULES.every(p=>sources.some(x=>x[0]===p));
  const cooldown=new Map();
  const originCooldown=new Map();
  const origins=workerOriginsFor(store,opts);
  let localPromise;
  if(mode==="direct"&&!directAvailable)throw new Error("Direct metadata transport is unavailable for this store");
  return async(path,params,body)=>{
    const key=(body===undefined?"GET ":"POST ")+path.replace(/(\/overallInfo|\/allAppVersionWhatsNew)\/[^/]+$/,"$1/:id");
    if((mode==="auto"||mode==="direct")&&directAvailable&&(mode==="direct"||!(cooldown.get(key)>Date.now()))){
      try{
        const local=store==="appgallery"?async url=>(await (localPromise??=localAppGallery(sources,fetcher))).fetch(new Request(url)):null;
        const data=await request(store,path,params,body,fetcher,{direct:true,local});
        cooldown.delete(key);return data;
      }catch(e){
        if(mode==="direct"||!transportError(e))throw e;
        cooldown.set(key,Date.now()+30000);
        console.warn("  Direct API unavailable; using configured Worker");
      }
    }
    const ordered=[...origins.filter(o=>!(originCooldown.get(o)>Date.now())),...origins.filter(o=>originCooldown.get(o)>Date.now())];
    let lastError;
    for(let i=0;i<ordered.length;i++){
      const origin=ordered[i];
      try{
        const data=await request(store,path,params,body,fetcher,{origin});
        originCooldown.delete(origin);return data;
      }catch(e){
        lastError=e;
        if(!transportError(e)||i===ordered.length-1)throw e;
        originCooldown.set(origin,Date.now()+30000);
        console.warn(`  Worker ${origin} unavailable; failing over to next mirror`);
      }
    }
    throw lastError||new TransferError("All configured Workers unavailable",502);
  };
}
function ruApp(a){return{packageName:a.packageName,name:a.appName||a.name||a.packageName,appId:a.appId,versionName:nonempty(a.versionName),versionCode:safeInt(a.versionCode),size:safeInt(a.fileSize)}}
function gpApp(a){return{packageName:a.package,name:a.title||a.package,appId:a.package,versionName:nonempty(a.version),versionCode:safeInt(a.versionCode),size:null}}
function agApp(a){return{packageName:a.packageName,name:a.name,appId:a.appId,versionName:nonempty(a.versionName),versionCode:safeInt(a.versionCode),size:safeInt(a.size)}}
function confirmApp(app,pkg){if(app.packageName!==pkg)throw new TransferError("Package identity mismatch",409);return app}
function normalizedFile(store,name,url,size,digest,kind="apk"){return{name:safeName(name,kind==="apk"?".apk":".obb"),url:secureUrl(url,store),size:safeInt(size),digest:digestValue(digest),kind}}
function normalizedResult(store,app,files,storefront=null,arch=null){if(!app.versionName&&!app.versionCode)throw new TransferError("No confirmed version",422);if(!files.some(f=>f.kind==="apk"))throw new TransferError("No APK files",422);if(new Set(files.map(f=>f.name)).size!==files.length)throw new Error("Duplicate delivery file names");return{store,app,storefront,arch,files,format:files.filter(f=>f.kind==="apk").length>1?"apks":"apk"}}
function makePlay(sources,opts,fetcher){
  if(!Array.isArray(sources)||sources.length!==3)throw new Error("Google Play runtime is not bundled in this script");
  const origins=workerOriginsFor("google-play",opts);
  const storage=()=>{const m=new Map();return{getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
  class MutationObserver{observe(){}}
  const ctx=createContext({fetch:fetcher,URL,URLSearchParams,Headers,Request,Response,AbortController,AbortSignal,TextEncoder,TextDecoder,Uint8Array,DOMException,setTimeout,clearTimeout,btoa,atob,crypto:webcrypto,console,MutationObserver,sessionStorage:storage(),localStorage:storage(),location:new URL(origins[0]),document:{documentElement:{},querySelectorAll:()=>[]}});
  ctx.window=ctx;ctx.PLAY_FALLBACK_WORKERS=origins.slice(1);
  for(const [name,source]of sources)runInContext(source,ctx,{filename:name});
  ctx.PlayTransport.setProfileOptions({country:opts.country,locale:opts.locale,density:opts.density});
  if(ctx.PlayTransport.setFallbackOrigins&&origins.length>1)ctx.PlayTransport.setFallbackOrigins(origins.slice(1));
  return{client:ctx.GooglePlayClient,transport:ctx.PlayTransport}
}
export function createAdapter(store,opts={},sources=[],fetcher=fetch){
  const req=store==="google-play"?null:makeStoreRequest(store,opts,sources,fetcher);
  if(store==="rustore"){
    async function details(pkg){return confirmApp(ruApp(await req("/api/applicationData/overallInfo/"+encodeURIComponent(pkg))),pkg)}
    return {details,async search(q){
      if(PACKAGE.test(q))return[await details(q)];let a=[];const prefix=PREFIX.test(q);
      for(let page=0;page<(prefix?3:1);page++){const r=await req("/api/applicationData/apps",{query:q,pageNumber:page,pageSize:25});const rows=Array.isArray(r.content)?r.content:[];a.push(...rows.map(ruApp));if(!rows.length||page+1>=Number(r.totalPages||1))break}
      return [...new Map(a.filter(x=>PACKAGE.test(x.packageName||"")&&(!prefix||x.packageName.startsWith(q))).map(x=>[x.packageName,x])).values()]
    },async resolve(pkg){
      const app=await details(pkg);if(!app.appId)throw new TransferError("RuStore returned no appId",422);
      const profile={appId:app.appId,firstInstall:true,mobileServices:["GMS","HMS"],supportedAbis:["arm64-v8a","armeabi-v7a","x86_64","x86"],screenDensity:640,supportedLocales:["ru_RU","en_US"],sdkVersion:35,withoutSplits:false,signatureFingerprint:null};
      let d;try{d=await req("/api/applicationData/v2/download-link",{},profile)}catch(e){if([401,403,429].includes(e.status)||e.status>=500)throw e;d=null}
      let rows=d?.downloadUrls;
      if((!Array.isArray(rows)||!rows.length)&&d?.apkUrl)rows=[{url:d.apkUrl}];
      if(!Array.isArray(rows)||!rows.length){d=await req("/api/applicationData/download-link",{},{appId:app.appId,firstInstall:true});rows=d.downloadUrls}
      if((!Array.isArray(rows)||!rows.length)&&d.apkUrl)rows=[{url:d.apkUrl}];
      if(!Array.isArray(rows)||!rows.length)throw new TransferError("RuStore returned no APK links",422);
      if(app.versionCode&&safeInt(d.versionCode)&&app.versionCode!==safeInt(d.versionCode))throw new TransferError("RuStore version changed; resolve again",409);
      app.versionCode=safeInt(d.versionCode)||app.versionCode;
      const entries=[...new Map(rows.map(entry=>{const f=typeof entry==="string"?{url:entry}:entry;return [secureUrl(f.url,store),f]})).values()];
      return normalizedResult(store,app,entries.map((f,i)=>normalizedFile(store,`${pkg}${i?"-"+(i+1):""}.apk`,f.url,f.size,f.sha256||f.hash)))
    }}
  }
  if(store==="appgallery"){
    const region=(opts.region||"auto").toLowerCase();
    if(!["auto","eu","ru","cn","asia"].includes(region))throw new Error("Invalid AppGallery regional server");
    async function regional(path,params){
      const d=await req(path,{...params,...(region==="auto"?{}:{region})});
      if(region!=="auto"&&(d.requestedRegion!==region||d.serverRegion!==region))throw new TransferError("AppGallery regional server was not confirmed",409);
      return d;
    }
    const meta=d=>({requestedRegion:d.requestedRegion||region,serverRegion:d.serverRegion||null,storefront:d.storefront||null});
    return {
      async details(pkg){const d=await regional("/api/v1/details",appGalleryIdentifier(pkg));return {...confirmIdentifier(store,agApp(d.app),pkg),...meta(d)}},
      async search(q){const d=await regional("/api/v1/search",{q});return d.apps.map(a=>({...agApp(a),...meta(d)}))},
      async resolve(pkg){const d=await regional("/api/v1/resolve",appGalleryIdentifier(pkg)),app=confirmIdentifier(store,agApp(d.app),pkg);return {...normalizedResult(store,app,d.delivery.files.map(f=>normalizedFile(store,f.name,f.url,f.size,f.sha256)),d.storefront),...meta(d)}}
    };
  }
  if(store==="google-play"){
    if(opts.transport==="direct")throw new Error("Google Play metadata requires the configured authorization transport; use auto for direct CDN where available");
    const {client,transport}=makePlay(sources,opts,fetcher);
    const config=()=>({country:opts.country||"",locale:opts.locale||"ru-RU",density:opts.density||"",signal:AbortSignal.timeout(120000)});
    const arch=opts.arch||"arm64";
    return {async details(pkg){return confirmApp(gpApp((await client.details(pkg,arch,config())).app),pkg)},
      async search(q){if(PACKAGE.test(q))return [confirmApp(gpApp((await client.details(q,arch,config())).app),q)];const prefix=PREFIX.test(q),search=prefix?q.replace(/\.$/,"").split(".").at(-1):q;return (await client.search(search,arch,config())).map(gpApp).filter(a=>!prefix||a.packageName.startsWith(q))},
      async resolve(pkg){
        const {app:pre}=await client.details(pkg,arch,config());confirmApp(gpApp(pre),pkg);
        const price=String(pre.formattedAmount||"").trim();if(price&&!/^(?:free|бесплатно|gratuit|kostenlos|0(?:[.,]0+)?(?:\s*[A-Z]{3})?)$/i.test(price))throw new TransferError("Paid or unrecognized offer; automatic acquisition disabled",422);
        const r=await client.resolve(pkg,arch,config()),app=confirmApp(gpApp(r.app),pkg);
        if(app.versionCode&&safeInt(r.delivery.versionCode)&&app.versionCode!==safeInt(r.delivery.versionCode))throw new TransferError("Google Play version mismatch",409);
        app.versionCode=safeInt(r.delivery.versionCode)||app.versionCode;
        const files=[r.delivery.base,...(r.delivery.splits||[])].filter(f=>f?.url).map((f,i)=>{
          const name=partName(f.name||`${pkg}-${i}.apk`);const out=normalizedFile(store,name,transport.downloadUrl(f,name),f.size,f.sha256||f.sha1);
          const directUrl=publicGoogleFile(f,opts);return directUrl?{...out,directUrl}:out;
        });
        for(const [i,f]of (r.delivery.additional||[]).entries()){if(!f.url)continue;const kind=String(f.kind||"asset");const name=`${pkg}-${app.versionCode||"latest"}-${partName(kind)}-${i}.${kind.includes("obb")?"obb":"apk"}`;files.push(normalizedFile(store,name,transport.downloadUrl(f,name),f.size,f.sha256||f.sha1,kind.includes("obb")?"obb":"apk"))}
        return normalizedResult(store,app,files,opts.country||null,ABIS[arch])
      }}
  }
  throw new Error("Unknown store")
}
async function exists(p){try{return(await stat(p)).isFile()}catch(e){if(e.code==="ENOENT")return false;throw e}}
async function fileHash(p,algorithm){const h=createHash(algorithm);for await(const chunk of createReadStream(p))h.update(chunk);return h.digest("hex")}
// Portable ZIP/APK validation and stored APKS writer. No subprocesses or external packages.
// Read central directory (including ZIP64); APK signing blocks between data and directory are allowed.
const ZIP32=0xffffffff, ZIP16=0xffff, ZIP_LIMIT=64*1024**3, ZIP_ENTRIES=200000, ZIP_DIRECTORY_LIMIT=128*1024**2;
const crcTable=Uint32Array.from({length:256},(_,i)=>{let n=i;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);return n>>>0});
export function zipCrc32(chunk,previous=0){
  if(typeof zlib.crc32==="function")return zlib.crc32(chunk,previous);
  let c=(previous^ZIP32)>>>0;for(const b of chunk)c=(crcTable[(c^b)&255]^(c>>>8))>>>0;return(c^ZIP32)>>>0;
}
function zipCheck(ok,message){if(!ok)throw new Error("Invalid ZIP: "+message)}
function zip64Number(b,p){zipCheck(p+8<=b.length,"truncated ZIP64 value");const n=b.readBigUInt64LE(p);zipCheck(n<=BigInt(Number.MAX_SAFE_INTEGER),"ZIP64 value too large");return Number(n)}
async function zipRead(fd,offset,length,limit){
  zipCheck(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>=0&&offset+length<=limit,"record out of bounds");
  const b=Buffer.alloc(length);let n=0;while(n<length){const r=await fd.read(b,n,length-n,offset+n);zipCheck(r.bytesRead>0,"truncated file");n+=r.bytesRead}return b;
}
function zipExtra64(extra,fields){
  if(!fields.some(Boolean))return [];
  for(let i=0;i+4<=extra.length;){const id=extra.readUInt16LE(i),size=extra.readUInt16LE(i+2);i+=4;zipCheck(i+size<=extra.length,"truncated extra field");if(id===1){const x=extra.subarray(i,i+size);let p=0;return fields.map(needed=>{if(!needed)return null;const n=zip64Number(x,p);p+=8;return n})}i+=size}
  throw new Error("Invalid ZIP: missing ZIP64 extra field");
}
async function scanZip(path,requireManifest,hashEntries){
  const fd=await open(path,"r");
  try{
    const {size}=await fd.stat();zipCheck(size>=22&&size<=ZIP_LIMIT,"unsupported file size");
    const tailOffset=Math.max(0,size-65557),tail=await zipRead(fd,tailOffset,size-tailOffset,size);
    let at=-1;
    for(let i=tail.length-22;i>=0;i--){if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){at=i;break}}
    zipCheck(at>=0,"missing end of central directory");const e=tail.subarray(at),eoff=tailOffset+at;
    zipCheck(e.readUInt16LE(4)===0&&e.readUInt16LE(6)===0,"multi-disk archive");
    let count=e.readUInt16LE(10),centralSize=e.readUInt32LE(12),centralOffset=e.readUInt32LE(16),centralEnd=eoff;
    if(count===ZIP16||centralSize===ZIP32||centralOffset===ZIP32){
      const loc=await zipRead(fd,eoff-20,20,size);
      zipCheck(loc.readUInt32LE(0)===0x07064b50&&loc.readUInt32LE(4)===0&&loc.readUInt32LE(16)===1,"invalid ZIP64 locator");
      const p=zip64Number(loc,8),z=await zipRead(fd,p,56,size);
      zipCheck(z.readUInt32LE(0)===0x06064b50&&zip64Number(z,4)>=44&&p+12+zip64Number(z,4)===eoff-20,"invalid ZIP64 end record");
      zipCheck(z.readUInt32LE(16)===0&&z.readUInt32LE(20)===0,"multi-disk ZIP64");
      count=zip64Number(z,32);zipCheck(zip64Number(z,24)===count,"inconsistent ZIP64 entry count");
      centralSize=zip64Number(z,40);centralOffset=zip64Number(z,48);centralEnd=p;
    }else zipCheck(e.readUInt16LE(8)===count,"inconsistent entry count");
    zipCheck(count<=ZIP_ENTRIES&&centralSize<=ZIP_DIRECTORY_LIMIT&&centralOffset+centralSize===centralEnd,"central directory bounds or entry limit");
    let cursor=centralOffset,total=0,manifest=false;const entries=[],names=new Set();
    for(let i=0;i<count;i++){
      const c=await zipRead(fd,cursor,46,centralEnd);zipCheck(c.readUInt32LE(0)===0x02014b50,"bad central header");
      const flags=c.readUInt16LE(8),method=c.readUInt16LE(10),crc=c.readUInt32LE(16),nl=c.readUInt16LE(28),xl=c.readUInt16LE(30),cl=c.readUInt16LE(32);
      zipCheck(!(flags&0x2041)&&(method===0||method===8)&&c.readUInt16LE(34)===0,"encrypted, multi-disk or unsupported compression");
      let compressed=c.readUInt32LE(20),plain=c.readUInt32LE(24),local=c.readUInt32LE(42);
      const data=await zipRead(fd,cursor+46,nl+xl+cl,centralEnd);cursor+=46+data.length;
      const name=data.subarray(0,nl),key=name.toString("hex");
      zipCheck(nl>0&&!name.includes(0)&&!names.has(key),"empty or duplicate entry");names.add(key);
      const z=zipExtra64(data.subarray(nl,nl+xl),[plain===ZIP32,compressed===ZIP32,local===ZIP32]);
      plain=z[0]??plain;compressed=z[1]??compressed;local=z[2]??local;
      total+=plain;zipCheck(total<=ZIP_LIMIT&&(method!==0||plain===compressed),"uncompressed size limit or stored size mismatch");
      const l=await zipRead(fd,local,30,centralOffset);
      zipCheck(l.readUInt32LE(0)===0x04034b50&&l.readUInt16LE(6)===flags&&l.readUInt16LE(8)===method,"local header mismatch");
      const ln=l.readUInt16LE(26),lx=l.readUInt16LE(28),localData=await zipRead(fd,local+30,ln+lx,centralOffset);
      zipCheck(localData.subarray(0,ln).equals(name),"local filename mismatch");
      if(!(flags&8)){
        let lc=l.readUInt32LE(18),lp=l.readUInt32LE(22);
        const zz=zipExtra64(localData.subarray(ln),[lp===ZIP32,lc===ZIP32]);lp=zz[0]??lp;lc=zz[1]??lc;
        zipCheck(l.readUInt32LE(14)===crc&&lc===compressed&&lp===plain,"local CRC or size mismatch");
      }
      const start=local+30+ln+lx,end=start+compressed;
      zipCheck(end<=centralOffset,"entry data out of bounds");
      if(name.equals(Buffer.from("AndroidManifest.xml"))&&plain>0)manifest=true;
      entries.push({name:name.toString("utf8"),local,start,end,compressed,plain,method,crc});
    }
    zipCheck(cursor===centralEnd,"central directory size mismatch");
    entries.sort((a,b)=>a.local-b.local);
    for(let i=1;i<entries.length;i++)zipCheck(entries[i-1].end<=entries[i].local,"overlapping entries");
    if(requireManifest)zipCheck(manifest,"AndroidManifest.xml missing or empty");
    for(const entry of entries){
      let bytes=0,crc=0;const hashes=hashEntries?{sha1:createHash("sha1"),sha256:createHash("sha256")}:null;
      const sink=new Writable({write(chunk,enc,done){bytes+=chunk.length;if(bytes>entry.plain)return done(new Error("Invalid ZIP: uncompressed size exceeded"));crc=zipCrc32(chunk,crc);if(hashes)for(const h of Object.values(hashes))h.update(chunk);done()}});
      const source=entry.compressed?createReadStream(path,{start:entry.start,end:entry.end-1}):Readable.from([]);
      if(entry.method===8){const inflate=zlib.createInflateRaw();await pipeline(source,inflate,sink);zipCheck(inflate.bytesWritten===entry.compressed,"compressed size mismatch")}
      else await pipeline(source,sink);
      zipCheck(bytes===entry.plain&&crc===entry.crc,"CRC32 or uncompressed size mismatch");
      if(hashes)for(const [algorithm,h] of Object.entries(hashes))entry[algorithm]=h.digest("hex");
    }
    return entries.map(({name,plain,crc,sha1,sha256})=>({name,size:plain,crc,...(hashEntries?{sha1,sha256}:{})}));
  }finally{await fd.close()}
}
export async function verifyZip(path,{requireManifest=false,hashEntries=false}={}){return scanZip(path,requireManifest,hashEntries)}
function put64(b,p,n){b.writeBigUInt64LE(BigInt(n),p)}
function extra64(values){if(!values.length)return Buffer.alloc(0);const b=Buffer.alloc(4+8*values.length);b.writeUInt16LE(1);b.writeUInt16LE(8*values.length,2);values.forEach((v,i)=>put64(b,4+8*i,v));return b}
export async function writeStoredZip(path,files){
  zipCheck(files.length>0&&files.length<=ZIP_ENTRIES,"entry count limit");
  const fd=await open(path,"wx");let offset=0,success=false;const central=[],names=new Set();
  async function write(b){let p=0;while(p<b.length){const r=await fd.write(b,p,b.length-p,offset);zipCheck(r.bytesWritten>0,"write failed");p+=r.bytesWritten;offset+=r.bytesWritten;zipCheck(offset<=ZIP_LIMIT,"archive size limit")}}
  try{
    for(const file of files){
      const name=Buffer.from(file.name,"utf8");zipCheck(name.length>0&&name.length<=ZIP16&&!file.name.includes("/")&&!file.name.includes("\\")&&!file.name.includes("\0")&&file.name!=="."&&file.name!==".."&&!names.has(file.name),"unsafe or duplicate output entry");names.add(file.name);
      const memory=Buffer.isBuffer(file.data)?file.data:null,source=()=>memory?Readable.from([memory]):createReadStream(file.path);
      let size=0,crc=0;for await(const chunk of source()){size+=chunk.length;zipCheck(size<=ZIP_LIMIT,"entry size limit");crc=zipCrc32(chunk,crc)}
      const local=offset,large=size>=ZIP32,far=local>=ZIP32,lx=extra64(large?[size,size]:[]),cx=extra64([...(large?[size,size]:[]),...(far?[local]:[])]);
      const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(large?45:20,4);l.writeUInt16LE(0x800,6);l.writeUInt16LE(33,12);l.writeUInt32LE(crc,14);l.writeUInt32LE(large?ZIP32:size,18);l.writeUInt32LE(large?ZIP32:size,22);l.writeUInt16LE(name.length,26);l.writeUInt16LE(lx.length,28);
      await write(l);await write(name);await write(lx);
      let actual=0,actualCrc=0;for await(const chunk of source()){actual+=chunk.length;actualCrc=zipCrc32(chunk,actualCrc);await write(chunk)}zipCheck(actual===size&&actualCrc===crc,"input changed during packaging");
      const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(45,4);c.writeUInt16LE(large||far?45:20,6);c.writeUInt16LE(0x800,8);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(large?ZIP32:size,20);c.writeUInt32LE(large?ZIP32:size,24);c.writeUInt16LE(name.length,28);c.writeUInt16LE(cx.length,30);c.writeUInt32LE(far?ZIP32:local,42);central.push(c,name,cx);
    }
    const start=offset;for(const b of central)await write(b);zipCheck(offset-start<=ZIP_DIRECTORY_LIMIT,"central directory size limit");const length=offset-start,count=files.length,large=count>=ZIP16||start>=ZIP32||length>=ZIP32;
    if(large){
      const p=offset,z=Buffer.alloc(56);z.writeUInt32LE(0x06064b50);put64(z,4,44);z.writeUInt16LE(45,12);z.writeUInt16LE(45,14);put64(z,24,count);put64(z,32,count);put64(z,40,length);put64(z,48,start);await write(z);
      const loc=Buffer.alloc(20);loc.writeUInt32LE(0x07064b50);put64(loc,8,p);loc.writeUInt32LE(1,16);await write(loc);
    }
    const e=Buffer.alloc(22);e.writeUInt32LE(0x06054b50);e.writeUInt16LE(large?ZIP16:count,8);e.writeUInt16LE(large?ZIP16:count,10);e.writeUInt32LE(large?ZIP32:length,12);e.writeUInt32LE(large?ZIP32:start,16);await write(e);success=true;
  }finally{await fd.close();if(!success)await rm(path,{force:true})}
}
async function valid(p,f){
  try{const s=await stat(p);if(!s.isFile()||s.size<=0||(f.size&&s.size!==f.size))return false;
    if(f.digest&&await fileHash(p,f.digest.algorithm)!==f.digest.hex)return false;
    if(f.kind==="apk")await verifyZip(p,{requireManifest:true});
    else if(!f.size&&!f.digest)return false;
    return true
  }catch{return false}
}
async function atomic(p,value){const temp=p+"."+webcrypto.randomUUID()+".tmp";try{await writeFile(temp,value,{mode:0o600,flag:"wx"});await rename(temp,p)}finally{await rm(temp,{force:true})}}
export function validRange(value,offset){const m=String(value||"").match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);return Boolean(m&&Number(m[1])===offset&&Number(m[2])>=offset)}
async function openTransfer(store,url,offset,{googleDirect=false}={}){
  for(let i=0;i<6;i++){
    if(googleDirect){if(store!=="google-play"||!trustedGoogleCdn(url,i>0))throw new TransferError("Untrusted Google CDN redirect",409);}
    else url=secureUrl(url,store);
    let response;try{response=await fetch(url,{headers:offset?{Range:`bytes=${offset}-`}:{},redirect:"manual",signal:AbortSignal.timeout(1800000)})}catch{throw new TransferError("Download connection failed")}
    if([301,302,303,307,308].includes(response.status)){const loc=response.headers.get("location");await response.body?.cancel();if(!loc)throw new TransferError("Invalid redirect");url=new URL(loc,url).href;continue}
    if(!response.ok||!response.body){await response.body?.cancel();throw new TransferError(`Download HTTP ${response.status}`,response.status,retryAfter(response))}
    return response
  }
  throw new TransferError("Too many download redirects")
}
async function transfer(result,file,folder){
  const p=join(folder,file.name),part=p+".part",identity=part+".json",key=fileIdentity(result.store,result.app,file),verified=p+".verified.json";
  if(await exists(p)&&await readFile(verified,"utf8").catch(()=>"")===key&&await valid(p,file)){console.log("  SKIP",file.name);return p}
  if(await readFile(identity,"utf8").catch(()=>"")!==key)await rm(part,{force:true});await atomic(identity,key);
  let offset=await exists(part)?(await stat(part)).size:0;
  if(file.size&&offset>=file.size){if(await valid(part,file)){await rename(part,p);await atomic(verified,key);await rm(identity,{force:true});return p}await rm(part,{force:true});offset=0}
  console.log("  GET",file.name,offset?`(resume ${offset} bytes)`:"");
  let response;
  try{
    if(file.directUrl&&result.store==="google-play"){
      try{response=await openTransfer(result.store,file.directUrl,offset,{googleDirect:true});}
      catch(e){if(!transportError(e))throw e;console.warn("  Direct CDN unavailable; using configured delivery transport");}
    }
    if(!response)response=await openTransfer(result.store,file.url,offset);
  }catch(e){if(e.status===416){await rm(part,{force:true});}throw e}
  if(offset&&response.status===206){if(!validRange(response.headers.get("content-range"),offset)){await response.body.cancel();await rm(part,{force:true});throw new TransferError("Incorrect Content-Range")}}
  else if(response.status===200)offset=0;
  else if(response.status===206&&!validRange(response.headers.get("content-range"),0)){await response.body.cancel();throw new TransferError("Incorrect initial Content-Range")}
  await pipeline(Readable.fromWeb(response.body),createWriteStream(part,{flags:offset?"a":"w",mode:0o600}));
  if(!(await valid(part,file))){await rm(part,{force:true});throw new TransferError("APK/file integrity or size mismatch")}
  await rename(part,p);await atomic(verified,key);await rm(identity,{force:true});return p
}
function bundleMetadata(result){
  return Buffer.from(JSON.stringify({label:result.app.name,version_name:result.app.versionName||"",version_code:result.app.versionCode||0},null,2));
}
async function archive(result,folder,paths){
  if(result.format!=="apks")return null;
  const apk=paths.filter((p,i)=>result.files[i].kind==="apk"),out=join(folder,"bundle.apks"),temp=join(folder,"bundle."+webcrypto.randomUUID()+".tmp");
  try{
    await writeStoredZip(temp,[...apk.map(path=>({name:basename(path),path})),{name:"meta.sai_v1.json",data:bundleMetadata(result)}]);
    const entries=await verifyZip(temp);
    if(entries.length!==apk.length+1||!entries.some(e=>e.name==="meta.sai_v1.json"))throw new Error("Incomplete APKS");
    await rename(temp,out);return out;
  }finally{await rm(temp,{force:true})}
}
export function outputStem(result,opts={}){
  const app=result.app,version=(app.versionName||"version")+(app.versionCode?"-"+app.versionCode:"");
  const profile=result.store==="google-play"?[result.arch||"arm64-v8a",opts.country||result.storefront||"auto",opts.locale||"ru-RU",opts.density||"default"]:
    result.store==="appgallery"?[result.requestedRegion||"auto",result.storefront||"unknown"]:[];
  const raw=[app.packageName,version,result.store,...profile].join("-");
  const clean=raw.replace(/[^A-Za-z0-9._-]/g,"_").replace(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.)/i,"_$1");
  return clean===raw&&clean.length<=180?clean:clean.slice(0,160)+"-"+sha(raw).slice(0,16);
}
export function outputPaths(result,root,opts={}){
  const stem=outputStem(result,opts),workRoot=join(root,".apk-downloader-work");
  return {stem,workRoot,folder:opts["keep-files"]?join(root,stem+".parts"):join(workRoot,sha(stem)),final:join(root,stem+"."+result.format)};
}
async function checkedDirectory(path){
  await mkdir(path,{recursive:true});
  if(!(await lstat(path)).isDirectory())throw new TransferError("Work directory must not be a symbolic link",400);
}
async function removeEmpty(path){try{await rmdir(path)}catch(e){if(!["ENOENT","ENOTEMPTY","EEXIST"].includes(e.code))throw e}}
async function existingOutputMatches(path,result){
  // Without an upstream content hash, filename/version and CRC alone cannot establish identity.
  try{
    if(!await exists(path))return false;
    const files=result.files.filter(f=>f.kind==="apk");
    if(!files.every(f=>f.digest))return false;
    if(result.format==="apk")return valid(path,files[0]);
    const entries=await verifyZip(path,{hashEntries:true});
    if(entries.length!==files.length+1)return false;
    const meta=entries.find(e=>e.name==="meta.sai_v1.json");
    if(!meta||meta.sha256!==sha(bundleMetadata(result)))return false;
    return files.every(f=>{const entry=entries.find(e=>e.name===f.name);return entry&&(!f.size||entry.size===f.size)&&entry[f.digest.algorithm]===f.digest.hex});
  }catch{return false}
}
export async function download(adapter,pkg,root,store,opts={}){
  for(let attempt=0;attempt<4;attempt++){
    try{
      const r=await adapter.resolve(pkg);confirmIdentifier(store,r.app,pkg);
      const {stem,workRoot,folder,final}=outputPaths(r,root,opts),extra=r.files.filter(f=>f.kind!=="apk");
      if(!opts["keep-files"]&&extra.length===0&&await existingOutputMatches(final,r)){
        console.log("  SKIP",basename(final));return final;
      }
      if(!opts["keep-files"])await checkedDirectory(workRoot);
      await checkedDirectory(folder);
      const paths=[];for(const f of r.files)paths.push(await transfer(r,f,folder));
      const bundle=await archive(r,folder,paths),primary=bundle||paths[r.files.findIndex(f=>f.kind==="apk")];
      if(!primary)throw new Error("No final APK/APKS");
      if(opts["keep-files"]){
        const kept=bundle?join(folder,stem+".apks"):primary;
        if(bundle)await rename(bundle,kept);
        const manifest={...r,files:await Promise.all(r.files.map(async(f,i)=>({name:f.name,size:(await stat(paths[i])).size,sha256:await fileHash(paths[i],"sha256"),kind:f.kind}))),zipIntegrity:true,publisherSignatureVerified:false};
        await atomic(join(folder,"delivery.json"),JSON.stringify(manifest,null,2)+"\n");
        console.log("  SAVED",kept);return kept;
      }
      // Required non-APK assets must not be discarded. Keep them separately with the same profile.
      for(const f of extra){
        const i=r.files.indexOf(f),source=paths[i],target=join(root,stem+"-"+f.name),tmp=join(folder,"asset-"+webcrypto.randomUUID()+".tmp");
        try{await pipeline(createReadStream(source),createWriteStream(tmp,{flags:"wx"}));await rename(tmp,target)}finally{await rm(tmp,{force:true})}
      }
      // Publish only verified artifacts. Failed/interrupted transfers remain resumable.
      await rename(primary,final);
      await rm(folder,{recursive:true,force:true});await removeEmpty(workRoot);
      console.log("  SAVED",basename(final));return final;
    }catch(e){if(attempt===3||[400,401,403,404,409,422].includes(e.status))throw e;const delay=Math.max(e.retryAfter||0,Math.min(30,(e.status===429?10:2)*2**attempt));console.warn("  RETRY",cleanError(e),"in "+delay+"s");await sleep(delay*1000)}
  }
}
function help(store){const filename=store==="google-play"?"download_googleplay.mjs":`download_${store}.mjs`;return `APK Downloader / ${store}
Node.js 22+ only. Windows, macOS, Linux; no external ZIP tools or npm packages.

  node ${filename} [download] PACKAGE [PACKAGE ...] [--output DIR]
  node ${filename} --file packages.txt
  node ${filename} --failed
  node ${filename} search "app name"
  node ${filename} details PACKAGE
  node ${filename} resolve PACKAGE
  node ${filename} health [--fallback-worker URL]

--file, -f FILE        Read packages (repeatable); # comments, whitespace/comma/semicolon
--output, -o DIR       Output directory (default: current working directory)
--failed               Retry packages from failed-<store>.txt (only present for pending/failed work)
--keep-files           Keep individual APKs and metadata in a .parts folder (opt-in)
--transport MODE       auto (direct-first), direct (no Worker), worker (forced), fallback (mirrors first)
--worker URL           Override primary Worker origin (HTTPS or localhost)
--fallback-worker URL  Fallback Worker mirror(s) (repeatable or comma-separated; env APK_FAMILY_FALLBACK_WORKERS)
--arch PROFILE         Google Play: arm64 (default), armv7, x86_64, x86, tv
--country CC           Google Play: RU, DE, US, GB, IN (default automatic)
--region SERVER        AppGallery: auto, eu, ru, cn, asia (server, not account country)
AppGallery also accepts C-IDs and official HTTPS links for details, resolve and download.
--locale LOCALE        Google Play: default ru-RU
--density DPI          Google Play: optional screen density
--help, -h             Show help

Default: one final APK or APKS per package/version/store/profile directly in the current directory. Required OBB assets remain separate. Completed work files are removed; existing legacy directories are not modified.
Without packages, read a list from stdin (pipe or paste and EOF).
resolve returns JSON with temporary delivery URLs; do not share or persist them.
APK ZIP/size/hash verification is not independent publisher signature verification.`}
export function parseCli(argv){
  const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{help:{type:"boolean",short:"h"},file:{type:"string",short:"f",multiple:true},output:{type:"string",short:"o",default:"."},failed:{type:"boolean"},"keep-files":{type:"boolean"},transport:{type:"string",default:"auto"},worker:{type:"string",default:""},"fallback-worker":{type:"string",multiple:true},arch:{type:"string",default:"arm64"},country:{type:"string",default:""},region:{type:"string",default:"auto"},locale:{type:"string",default:"ru-RU"},density:{type:"string",default:""}}});
  let command="download",args=[...positionals];if(["download","search","details","resolve","health"].includes(args[0]))command=args.shift();
  if(!TRANSPORTS.includes(values.transport))throw new Error("Invalid transport: use auto, direct, worker or fallback");
  if(values.worker&&!normalizeWorkerOrigin(values.worker))throw new Error("Invalid --worker origin (must be HTTPS or localhost)");
  values.region=values.region.toLowerCase();if(!["auto","eu","ru","cn","asia"].includes(values.region))throw new Error("Invalid AppGallery regional server");
  values.country=values.country.toUpperCase();if(!ARCHES.includes(values.arch)||!["","RU","DE","US","GB","IN"].includes(values.country)||!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(values.locale)||!/^$|^\d{2,4}$/.test(values.density))throw new Error("Invalid device profile");
  return{command,args,values}
}
async function checkHealth(store,values,fetcher=fetch){
  const origins=workerOriginsFor(store,values);
  const probes=await Promise.all(origins.map(async origin=>{
    const started=Date.now();
    try{
      const r=await fetcher(`${origin}/api/health`,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(8000)});
      const latencyMs=Date.now()-started;
      let data=null;try{data=await r.json()}catch{}
      return {origin,ok:Boolean(r.ok&&data?.ok===true),status:r.status,latencyMs,data};
    }catch(e){
      return {origin,ok:false,status:0,latencyMs:Date.now()-started,error:cleanError(e)};
    }
  }));
  const healthy=probes.find(p=>p.ok);
  return {store,transport:values.transport,ok:Boolean(healthy),activeOrigin:healthy?.origin||null,probes};
}
export async function run(store,sources,argv=process.argv.slice(2),adapterOverride=null){
  try{
    const {command,args,values}=parseCli(argv);
    if(values.help){console.log(help(store));return}
    if(command==="health"){const report=await checkHealth(store,values);console.log(JSON.stringify(report,null,2));if(!report.ok)process.exitCode=1;return}
    if(store!=="appgallery"&&values.region!=="auto")throw new Error("--region is specific to AppGallery; Google Play uses --country");
    if(store==="appgallery"&&values.country)throw new Error("AppGallery uses --region (server), not --country");
    const adapter=adapterOverride||createAdapter(store,values,sources);
    if(command==="search"){const q=args.join(" ").trim();if(!q||q.length>300)throw new Error("Specify a valid search query");console.log(JSON.stringify(await adapter.search(q),null,2));return}
    if(command==="details"||command==="resolve"){if(args.length!==1)throw new Error("Specify one exact app identifier");if(store==="appgallery")appGalleryIdentifier(args[0]);else if(!PACKAGE.test(args[0]))throw new Error("Specify an exact Android package name");console.log(JSON.stringify(await adapter[command](args[0]),null,2));return}
    const root=resolve(values.output),report=join(root,"failed-"+store+".txt");
    let list=args.flatMap(arg=>storeInputs(store,arg));
    for(const f of values.file||[])list.push(...storeInputs(store,await readFile(f,"utf8")));
    const previous=await readFile(report,"utf8").catch(e=>{if(e.code==="ENOENT")return "";throw e});
    const prior=storeInputs(store,previous);
    if(prior.some(p=>!PACKAGE.test(p)&&!(store==="appgallery"&&AG_ID.test(p))))throw new Error("Existing failure report is not a package list; use another --output directory");
    if(values.failed){list.push(...prior);if(!list.length){console.log("No failed packages.");return}}
    if(!list.length&&!values.file&&!values.failed){if(process.stdin.isTTY)console.log("Paste package names, then "+(process.platform==="win32"?"Ctrl-Z, Enter":"Ctrl-D")+" (EOF):");let chunks=[];for await(const c of process.stdin)chunks.push(c);list.push(...storeInputs(store,Buffer.concat(chunks).toString("utf8")))}
    list=[...new Set(list)];if(!list.length)throw new Error("No package names");if(list.some(p=>!PACKAGE.test(p)&&!(store==="appgallery"&&AG_ID.test(p))))throw new Error("Invalid app identifier");
    await mkdir(root,{recursive:true});let failed=[...new Set(prior.filter(p=>!list.includes(p)))],success=0;
    async function savePending(pending){if(pending.length)await atomic(report,[...new Set(pending)].join("\n")+"\n");else await rm(report,{force:true})}
    for(const[i,pkg]of list.entries()){
      await savePending([...failed,...list.slice(i)]);console.log(`\n[${i+1}/${list.length}] ${pkg}`);
      try{await download(adapter,pkg,root,store,values);success++;console.log("  OK",pkg)}catch(e){failed.push(pkg);console.error("  FAILED",cleanError(e))}
      await savePending([...failed,...list.slice(i+1)]);
      if(i+1<list.length)await sleep(1000)
    }
    console.log(`Success: ${success}/${list.length}; failed: ${list.length-success}; output: ${root}`);if(success!==list.length)process.exitCode=1
  }catch(e){console.error(cleanError(e));process.exitCode=1}
}

// Embedded, exact browser protocol sources (Google Play only).
const PLAY_SOURCES = [["js/family.js","// Shared by RuStore, Google Play and AppGallery. Keep this file byte-identical.\nexport const FAMILY_VERSION = \"2.2.0\";\nexport const CLI_FILES = Object.freeze({rustore:\"download_rustore.mjs\",appgallery:\"download_appgallery.mjs\",\"google-play\":\"download_googleplay.mjs\"});\nexport const STORES = Object.freeze({\n    rustore: \"https://basil-as.github.io/rustore-downloader/\",\n    googlePlay: \"https://basil-as.github.io/google-play-downloader/\",\n    appgallery: \"https://basil-as.github.io/appgallery-downloader/\"\n});\nexport function escapeHtml(value = \"\") {\n    return String(value).replaceAll(\"&\", \"&amp;\").replaceAll(\"<\", \"&lt;\")\n        .replaceAll(\">\", \"&gt;\").replaceAll('\"', \"&quot;\").replaceAll(\"'\", \"&#039;\");\n}\nexport function formatBytes(bytes) {\n    const value = Number(bytes);\n    if (!Number.isFinite(value) || value <= 0) return \"—\";\n    const units = [\"Б\", \"КБ\", \"МБ\", \"ГБ\"];\n    const index = Math.max(0, Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1));\n    return `${(value / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;\n}\nexport function sanitizeFilePart(value = \"\") {\n    return String(value ?? \"\").trim().replace(/[\\\\/:*?\"<>|\\s]+/g, \"_\").replace(/[^A-Za-z0-9._-]/g, \"_\").replace(/_+/g, \"_\").replace(/^[._-]+|[._-]+$/g, \"\").slice(0, 80);\n}\nexport function canonicalDownloadName({ packageName, versionName, versionCode, store, arch = \"\", region = \"\", ext = \"apk\" } = {}) {\n    const parts = [sanitizeFilePart(packageName) || \"app\"];\n    const vName = sanitizeFilePart(versionName);\n    const vCode = sanitizeFilePart(versionCode);\n    if (vName) parts.push(vName);\n    if (vCode && vCode !== vName) parts.push(vCode);\n    if (!vName && !vCode) parts.push(\"latest\");\n    const storeSlug = sanitizeFilePart(store);\n    if (storeSlug) parts.push(storeSlug);\n    const archSlug = sanitizeFilePart(arch);\n    if (archSlug) parts.push(archSlug);\n    const regSlug = sanitizeFilePart(region);\n    if (regSlug && regSlug !== \"auto\") parts.push(regSlug.toLowerCase());\n    const cleanExt = String(ext || \"apk\").replace(/^\\.+/, \"\").toLowerCase() || \"apk\";\n    return `${parts.join(\"-\")}.${cleanExt}`;\n}\nconst LATIN_LOOKALIKES = Object.freeze({ a:\"а\", c:\"с\", e:\"е\", h:\"н\", k:\"к\", m:\"м\", o:\"о\", p:\"р\", t:\"т\", x:\"х\", y:\"у\" });\nexport function normalizeRuText(value = \"\") {\n    const base = String(value ?? \"\").normalize(\"NFKC\").toLocaleLowerCase(\"ru-RU\").replaceAll(\"ё\", \"е\");\n    const fixed = base.replace(/[\\p{L}\\p{N}]+/gu, word =>\n        /[а-я]/.test(word) ? word.replace(/[acehkmoptxy]/g, ch => LATIN_LOOKALIKES[ch] || ch) : word\n    );\n    return fixed.replace(/[«»\"'„“”]+/g, \" \").replace(/\\s+/g, \" \").trim();\n}\nfunction damerauAtMostOne(a, b) {\n    if (a === b) return true;\n    const la = a.length, lb = b.length;\n    if (Math.abs(la - lb) > 1) return false;\n    let i = 0;\n    while (i < la && i < lb && a[i] === b[i]) i++;\n    if (la === lb) {\n        if (i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i]) return a.slice(i + 2) === b.slice(i + 2);\n        return a.slice(i + 1) === b.slice(i + 1);\n    }\n    return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);\n}\nexport function fuzzyTokenMatch(haystackText, needle) {\n    if (!needle) return false;\n    if (haystackText.includes(needle)) return true;\n    if (needle.length < 4) return false;\n    const words = haystackText.split(/[^\\p{L}\\p{N}]+/u).filter(w => w.length >= 3);\n    return words.some(word => damerauAtMostOne(word, needle) || (word.length > needle.length && damerauAtMostOne(word.slice(0, needle.length), needle)));\n}\n"],["js/common.js","export { escapeHtml, formatBytes, FAMILY_VERSION, STORES } from \"./family.js\";\nexport const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+$/;\nexport const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)*\\.$/;\nexport const APP_ID_RE = /^C\\d{1,20}$/;\nconst LINK_HOSTS = new Set([\"appgallery.huawei.com\", \"appgallery.cloud.huawei.com\", \"appgallery.huawei.ru\"]);\nexport function parseInput(input) {\n    const value = String(input ?? \"\").normalize(\"NFKC\").trim();\n    if (!value || value.length > 300 || /[\\u0000-\\u001f\\u007f|]/u.test(value)) throw new Error(\"Введите корректный запрос (до 300 символов)\");\n    if (APP_ID_RE.test(value.toUpperCase())) return { kind: \"id\", value: value.toUpperCase() };\n    if (PACKAGE_RE.test(value)) return { kind: \"package\", value };\n    if (PREFIX_RE.test(value)) return { kind: \"prefix\", value };\n    if (/^https?:\\/\\//i.test(value)) {\n        const url = new URL(value);\n        if (url.protocol !== \"https:\" || !LINK_HOSTS.has(url.hostname) || url.port || url.username || url.password) throw new Error(\"Поддерживаются только ссылки AppGallery по HTTPS\");\n        const path = url.hash.startsWith(\"#/\") ? url.hash.slice(1).split(\"?\")[0] : url.pathname;\n        const id = path.match(/^\\/(?:app|appdl|outGoingApp|marketshare\\/app)\\/(C\\d{1,20})\\/?$/i)?.[1];\n        if (id) return { kind: \"id\", value: id.toUpperCase() };\n        const pkg = path===\"/app/detail\"?url.searchParams.get(\"id\"):url.searchParams.get(\"pkgName\");\n        if ([\"/appDetail\",\"/app/detail\"].includes(path) && PACKAGE_RE.test(pkg ?? \"\")) return { kind: \"package\", value: pkg };\n        throw new Error(\"В ссылке нет идентификатора приложения\");\n    }\n    return { kind: \"name\", value };\n}\nexport function storeUrl(id) { return `https://appgallery.huawei.com/app/${id}`; }\n"],["worker/appgallery.js","import { APP_ID_RE, PACKAGE_RE, storeUrl } from \"../js/common.js\";\n\n// Independent client implementation; public protocol reference in NOTICE.\nconst API_PATH = \"/hwmarket/api/clientApi\";\nconst HOSTS = Object.freeze({ EU: \"store-dre.hispace.dbankcloud.com\", RU: \"store-drru.hispace.dbankcloud.ru\", CN: \"store-drcn.hispace.dbankcloud.com\", ASIA: \"store-dra.hispace.dbankcloud.com\" });\n// Explicit anonymous device profiles. MCC/MNC are sent both in client.front2\n// and in every subsequent search/details request. The server's returned\n// serviceZone remains authoritative; never invent the effective country.\nconst profile=(host,country,fields)=>Object.freeze({host,country,fields:Object.freeze(fields)});\nexport const REGION_PROFILES = Object.freeze({\n    auto: null,\n    eu: profile(HOSTS.EU,\"DE\",{locale:\"en_US\",mcc:\"262\",mnc:\"01\"}),\n    ru: profile(HOSTS.RU,\"RU\",{locale:\"ru_RU\",mcc:\"250\",mnc:\"01\"}),\n    cn: profile(HOSTS.CN,\"CN\",{locale:\"zh_CN\",serviceZone:\"CN\"}),\n    asia: profile(HOSTS.ASIA,\"SG\",{locale:\"en_US\",mcc:\"525\",mnc:\"01\"})\n});\nconst serverRegion = host => Object.keys(HOSTS).find(key=>HOSTS[key]===host)?.toLowerCase() || null;\nconst ASIA_ZONES = new Set(\"AE AF AG AI AM AO AQ AR AS AW AZ BB BD BF BH BI BJ BL BM BN BO BR BS BT BV BW BY BZ CC CD CF CG CI CK CL CM CO CR CU CV CX DJ DM DO DZ EC EG EH ER ET FJ FK FM GA GD GE GF GH GI GL GM GN GP GQ GS GT GU GW GY HK HM HN HT ID IN IO IQ IR JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LK LR LS LY MA MG MH ML MM MN MO MP MQ MR MS MU MV MW MX MY MZ NA NC NF NG NI NP NR NU OM PA PE PF PG PH PK PN PR PS PW PY QA RE RW SA SB SC SD SG SH SL SN SO SR SS ST SV SZ TC TD TF TG TH TJ TK TL TM TN TO TT TV TW TZ UG UY UZ VE VG VI VN VU WF WS YE YT ZA ZM ZW\".split(\" \"));\nconst CLIENT = { version: \"16.5.1\", versionCode: \"160501301\", userAgent: \"HiSpace##16.5.1.301##google##Pixel 8 Pro\" };\nconst TTL = 60 * 60 * 1000;\nexport class ApiError extends Error {\n    constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }\n}\nconst text = value => typeof value === \"string\" || typeof value === \"number\" ? String(value).trim() : \"\";\nconst integer = value => /^(0|[1-9]\\d*)$/.test(text(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;\nconst zoneHost = zone => zone === \"RU\" ? HOSTS.RU : zone === \"CN\" ? HOSTS.CN : ASIA_ZONES.has(zone) ? HOSTS.ASIA : HOSTS.EU;\nexport function isTrustedApkUrl(value) {\n    try {\n        const u = new URL(value), host = u.hostname;\n        return u.protocol === \"https:\" && !u.username && !u.password && !u.port &&\n            [\"dbankcloud.com\", \"dbankcloud.ru\", \"dbankcloud.cn\", \"dbankcdn.com\", \"dbankcdn.ru\"].some(s => host === s || host.endsWith(`.${s}`)) && /\\.apk$/i.test(u.pathname);\n    } catch { return false; }\n}\nfunction imageUrl(value) {\n    try { const u = new URL(value); return u.protocol === \"https:\" && !u.username && !u.password && !u.port && [\"dbankcloud.com\", \"dbankcloud.cn\", \"dbankcloud.ru\", \"dbankcdn.com\", \"dbankcdn.ru\", \"huawei.com\", \"huawei.ru\"].some(s => u.hostname === s || u.hostname.endsWith(`.${s}`)) ? u.href : null; } catch { return null; }\n}\nfunction normalizeApp(raw, id = \"\") {\n    const appId = text(raw?.appid ?? raw?.appId ?? id).toUpperCase();\n    if (!APP_ID_RE.test(appId)) return null;\n    const pkg = text(raw?.package ?? raw?.packageName);\n    return {\n        store: \"appgallery\", appId, packageName: PACKAGE_RE.test(pkg) ? pkg : null,\n        name: text(raw?.name) || pkg || appId,\n        developer: text(raw?.developer) || null, versionName: text(raw?.versionName ?? raw?.appVersionName) || null,\n        versionCode: integer(raw?.versionCode), size: integer(raw?.size ?? raw?.fileSize),\n        minSdk: integer(raw?.minSdkVersion), releaseDate: text(raw?.releaseDate) || null,\n        iconUrl: imageUrl(raw?.icoUri ?? raw?.icon ?? raw?.iconUrl), description: text(raw?.description ?? raw?.briefDescription ?? raw?.intro) || null,\n        storeUrl: storeUrl(appId)\n    };\n}\nexport function parseSearch(raw) {\n    const result = new Map();\n    if (!Array.isArray(raw?.layoutData)) throw new ApiError(\"INVALID_RESPONSE\", \"AppGallery search response has no layoutData\");\n    for (const layout of raw.layoutData) {\n        if (!Array.isArray(layout?.dataList)) continue;\n        for (const item of layout.dataList) {\n            const app = normalizeApp(item?.appInfo ?? item);\n            if (app && !result.has(app.appId)) result.set(app.appId, app);\n        }\n    }\n    return [...result.values()];\n}\nexport function parseDetails(raw, id) {\n    if (!Array.isArray(raw?.detailInfo)) throw new ApiError(\"INVALID_RESPONSE\", \"AppGallery details response has no detailInfo\");\n    if (!raw.detailInfo.length) throw new ApiError(\"NOT_FOUND\", \"Application not found in current storefront\", 404);\n    const candidates = raw.detailInfo.filter(item => item && typeof item === \"object\" && text(item.appid ?? item.appId ?? id).toUpperCase() === id);\n    if (candidates.length !== 1) throw new ApiError(\"INVALID_RESPONSE\", \"AppGallery detail identity is ambiguous\");\n    const item = candidates[0], app = normalizeApp(item, id);\n    if (!app || app.appId !== id || !app.packageName) throw new ApiError(\"INVALID_RESPONSE\", \"AppGallery did not confirm app identity\");\n    const url = text(item.url);\n    return { app, url: isTrustedApkUrl(url) ? url : null };\n}\nfunction deviceId() { return Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, \"0\")).join(\"\"); }\nfunction common(id) { return { ver: \"1.1\", locale: \"en_US\", serviceType: \"0\", ts: String(Date.now()), net: \"1\", brand: \"google\", manufacturer: \"Google\", subBrand: \"0\", deviceId: id, deviceIdType: \"9\" }; }\n// Fetch may resolve at HTTP headers while the upstream body stalls.\n// Bound stream reads independently of fetch's abort propagation.\nfunction untilAbort(task, signal) {\n    if(!signal)return task;\n    if(signal.aborted){void Promise.resolve(task).catch(()=>{});return Promise.reject(signal.reason);}\n    let listener;\n    const stopped=new Promise((_,reject)=>{\n        listener=()=>reject(signal.reason);\n        signal.addEventListener(\"abort\",listener,{once:true});\n    });\n    return Promise.race([task,stopped]).finally(()=>signal.removeEventListener(\"abort\",listener));\n}\nfunction discard(body){if(body)void body.cancel().catch(()=>{});}\nasync function boundedText(response, limit, signal = null) {\n    if (!response.body) return \"\";\n    const reader = response.body.getReader(), decoder = new TextDecoder();\n    let size = 0, output = \"\";\n    try {\n        while (true) {\n            const { done, value } = await untilAbort(reader.read(),signal);\n            if (done) return output + decoder.decode();\n            size += value.byteLength;\n            if (size > limit) { throw new ApiError(\"RESPONSE_TOO_LARGE\", \"AppGallery response exceeds the configured byte limit\"); }\n            output += decoder.decode(value, { stream: true });\n        }\n    } catch(error) { void reader.cancel().catch(()=>{}); throw error; }\n    finally { reader.releaseLock(); }\n}\nexport function createClient(fetcher = fetch, { region = \"auto\", signal: requestSignal = null } = {}) {\n    if (!Object.hasOwn(REGION_PROFILES,region)) throw new ApiError(\"INVALID_REGION\",\"Unknown AppGallery region\",400);\n    const profile=REGION_PROFILES[region];\n    const fields={...(profile?.fields || {})};\n    let session = null, pending = null;\n    const knownPackages = new Map();\n    async function post(host, params) {\n        const method=params.method;\n        if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n        // The RU search endpoint may terminate larger streams prematurely.\n        // Keep RU requests short and do not multiply long upstream retries.\n        const fragileRuSearch = region===\"ru\" && method===\"client.getTabDetail\";\n        const maxAttempts = fragileRuSearch ? 1 : 2;\n        const body = new URLSearchParams(Object.entries(params).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0));\n        let failure;\n        for (let attempt=0;attempt<maxAttempts;attempt++) {\n            let response;\n            const attemptSignal=requestSignal?AbortSignal.any([requestSignal,AbortSignal.timeout(fragileRuSearch?6000:9000)]):AbortSignal.timeout(fragileRuSearch?6000:9000);\n            try {\n                response = await untilAbort(fetcher(`https://${host}${API_PATH}`, { method: \"POST\", headers: { \"User-Agent\": CLIENT.userAgent, Accept: \"application/json\", \"Accept-Encoding\": \"identity\", \"Content-Type\": \"application/x-www-form-urlencoded\" }, body, redirect: \"manual\", signal: attemptSignal }),attemptSignal);\n            } catch {\n                if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n                failure=new ApiError(\"UPSTREAM_UNAVAILABLE\",\"AppGallery connection failed (\"+method+\")\");\n            }\n            if(response){\n                if(response.status===429){discard(response.body);throw new ApiError(\"RATE_LIMITED\",\"AppGallery rate limit\",429);}\n                if(!response.ok){\n                    discard(response.body);\n                    failure=new ApiError(\"UPSTREAM_UNAVAILABLE\",\"AppGallery HTTP \"+response.status+\" (\"+method+\")\");\n                    if(![502,503,504].includes(response.status))throw failure;\n                }else{\n                    let data,kind;\n                    try{\n                        const raw=await boundedText(response,2*1024*1024,attemptSignal);\n                        const trimmed=raw.trim();\n                        if(!trimmed)kind=\"empty response\";\n                        else if(trimmed.startsWith(\"<\"))kind=\"HTML instead of JSON\";\n                        else{\n                            try{data=JSON.parse(trimmed);}catch{kind=\"malformed JSON\";}\n                            if(!kind&&(!data||typeof data!==\"object\"||Array.isArray(data)))kind=\"unexpected JSON structure\";\n                        }\n                    }catch(error){\n                        if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n                        if(error instanceof ApiError&&error.code===\"RESPONSE_TOO_LARGE\")throw error;\n                        kind=\"interrupted response\";\n                    }\n                    if(!kind)return data;\n                    failure=new ApiError(\"INVALID_RESPONSE\",\"AppGallery \"+kind+\" (\"+method+\", \"+serverRegion(host)+\")\");\n                    console.warn(JSON.stringify({event:\"appgallery_invalid_response\",method,serverRegion:serverRegion(host),kind,attempt:attempt+1}));\n                }\n            }\n            if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n            if(attempt + 1 < maxAttempts)await new Promise(resolve=>setTimeout(resolve,200));\n        }\n        throw failure;\n    }\n    const front = (host, id, needZone) => post(host, { ...common(id), method: \"client.front2\", version: CLIENT.version, versionCode: CLIENT.versionCode, packageName: \"com.huawei.appmarket\", zone: \"1\", phoneType: \"Pixel 8 Pro\", firmwareVersion: \"16\", isFirstLaunch: \"1\", oobe: \"0\", needServiceZone: String(needZone), ...fields });\n    async function establish(forceRegional = false) {\n        const id = deviceId(), probe = await front(profile?.host || HOSTS.EU, id, 1);\n        const zone = text(probe.serviceZone).toUpperCase() || null;\n        const host = profile?.host || zoneHost(zone);\n        // Initial discovery can issue a sign. After rejection obtain a fresh sign at the actual regional host.\n        const second = !forceRegional && text(probe.sign) ? null : await front(host,id,profile ? 1 : 0);\n        const sign = second ? text(second.sign) : text(probe.sign);\n        if (!sign) throw new ApiError(\"SESSION_UNAVAILABLE\", \"AppGallery did not issue a client session\");\n        knownPackages.clear();\n        return { id, host, zone: text(second?.serviceZone).toUpperCase() || zone, sign, expires: Date.now() + TTL };\n    }\n    async function ensure(forceRegional = false) {\n        if (session?.expires > Date.now()) return session;\n        if (!pending) pending = establish(forceRegional).then(s => (session = s)).finally(() => { pending = null; });\n        return pending;\n    }\n    async function call(method, params) {\n        let code = \"\";\n        for (let attempt = 0; attempt < 2; attempt++) {\n            const s = await ensure(attempt > 0);\n            const raw = await post(s.host, { ...common(s.id), method, sign: s.sign, ...params, ...fields });\n            if (String(raw.rtnCode) === \"0\") return { raw, storefront: text(raw.serviceZone).toUpperCase() || s.zone, serverRegion: serverRegion(s.host) };\n            code = /^-?\\d{1,12}$/.test(text(raw.rtnCode)) ? text(raw.rtnCode) : \"unknown\";\n            if (session === s) session = null;\n        }\n        throw new ApiError(\"UPSTREAM_REJECTED\", `AppGallery rejected ${method} (rtnCode=${code}) after session refresh`);\n    }\n    async function search(query) {\n        // Huawei's RU getTabDetail often interrupts the response for larger\n        // search pages. Retry with an even smaller server-side result window.\n        const limits = region===\"ru\" ? [\"8\",\"4\"] : [\"25\"];\n        let lastError;\n        for (const maxResults of limits) {\n            if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n            try {\n                const { raw, storefront, serverRegion } = await call(\"client.getTabDetail\",\n                    { uri: `searchApp|${query}`, maxResults, reqPageNum: \"1\", isSupportPage: \"1\" });\n                const apps=parseSearch(raw);\n                for (const app of apps) if (app.packageName) {\n                    const ids=knownPackages.get(app.packageName)||new Set();\n                    ids.add(app.appId); knownPackages.set(app.packageName,ids);\n                }\n                while (knownPackages.size>1000) knownPackages.delete(knownPackages.keys().next().value);\n                return { apps, storefront, serverRegion };\n            } catch (error) {\n                lastError=error;\n                if(requestSignal?.aborted)throw new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search deadline exceeded\",504);\n                if(region!==\"ru\" || ![\"INVALID_RESPONSE\",\"UPSTREAM_UNAVAILABLE\",\"RESPONSE_TOO_LARGE\"].includes(error?.code))\n                    throw error;\n            }\n        }\n        throw lastError;\n    }\n    async function details(id) {\n        const { raw, storefront, serverRegion } = await call(\"client.appDetailById\", { id });\n        return { ...parseDetails(raw, id), storefront, serverRegion };\n    }\n    async function lookupPackage(pkg) {\n        const known=knownPackages.get(pkg);\n        if(known?.size===1)return [...known][0];\n        if(known?.size>1)throw new ApiError(\"AMBIGUOUS\",\"Multiple observed AppGallery IDs match package\",409);\n        const hosts = new Set([\"appgallery.huawei.com\", \"appgallery.cloud.huawei.com\", \"appgallery.huawei.ru\"]);\n        const target = new URL(\"https://appgallery.cloud.huawei.com/appDetail\");\n        target.searchParams.set(\"pkgName\", pkg);\n        target.searchParams.set(\"detailType\", \"0\");\n        target.searchParams.set(\"callType\", \"AGDLINK\");\n        const safe = u => u.protocol === \"https:\" && !u.username && !u.password && !u.port && hosts.has(u.hostname);\n        function parseLink(source, base) {\n            try {\n                const u = new URL(source.replaceAll(\"&amp;\", \"&\"), base);\n                if (!safe(u)) return null;\n                const route = u.hash.startsWith(\"#/\") ? u.hash.slice(1).split(\"?\")[0] : u.pathname;\n                const id = route.match(/^\\/(?:app|appdl|outGoingApp|marketshare\\/app)\\/(C\\d{1,20})\\/?$/i)?.[1];\n                return id?.toUpperCase() ?? null;\n            } catch { return null; }\n        }\n        let current = target;\n        const seen = new Set(), cookies = new Map();\n        for (let hop=0; hop<5; hop++) {\n            if (requestSignal?.aborted || !safe(current)) return null;\n            // Anonymous cookies scoped to the exact HTTPS host and applicable paths.\n            const cookie=[...cookies.values()].filter(c=>c.host===current.hostname && (current.pathname===c.path || current.pathname.startsWith(c.path.endsWith(\"/\")?c.path:c.path+\"/\"))).map(c=>c.name+\"=\"+c.value).join(\"; \");\n            const key=current.href+\"\\n\"+cookie;\n            if(seen.has(key))return null;\n            seen.add(key);\n            let response;\n            const redirectSignal=requestSignal?AbortSignal.any([requestSignal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000);\n            try { response = await untilAbort(fetcher(current, { redirect: \"manual\", signal: redirectSignal, headers: { Accept: \"text/html,application/xhtml+xml\", \"User-Agent\": \"Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36\", \"Accept-Language\":\"en-US,en;q=0.9\", ...(cookie?{Cookie:cookie}:{}) } }),redirectSignal); }\n            catch { return null; }\n            for(const line of response.headers.getSetCookie?.() || []){\n                const [pair,...attrs]=line.split(\";\").map(x=>x.trim());\n                const m=pair.match(/^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=([^;\\r\\n]{0,2048})$/);\n                if(!m)continue;\n                const path=attrs.find(x=>/^path=/i.test(x))?.slice(5)||current.pathname.slice(0,current.pathname.lastIndexOf(\"/\")+1)||\"/\";\n                if(!path.startsWith(\"/\"))continue;\n                const k=current.hostname+\"\\n\"+path+\"\\n\"+m[1];\n                if(attrs.some(x=>/^max-age=0$/i.test(x))||!m[2])cookies.delete(k);\n                else if(cookies.size<12||cookies.has(k))cookies.set(k,{host:current.hostname,path,name:m[1],value:m[2]});\n            }\n            if ([301,302,303,307,308].includes(response.status)) {\n                const location = response.headers.get(\"location\");\n                discard(response.body);\n                if (!location) return null;\n                const id = parseLink(location, current);\n                if (id) return id;\n                try { current = new URL(location, current); } catch { return null; }\n                continue;\n            }\n            if (!response.ok) { discard(response.body); return null; }\n            try {\n                const html = await boundedText(response, 256 * 1024, redirectSignal);\n                const tag = html.match(/<input\\b[^>]*\\bid\\s*=\\s*[\"']redirectUrl[\"'][^>]*>/i)?.[0] || \"\";\n                const source = tag.match(/\\bvalue\\s*=\\s*[\"']([^\"']+)[\"']/i)?.[1] || \"\";\n                return source ? parseLink(source, current) : null;\n            } catch { return null; }\n        }\n        return null;\n    }\n    return { search, details, lookupPackage };\n}\n"],["worker/search-relevance.js","// Huawei may return recommendations in place of keyword hits. Require a\n// title or package match; do not treat description-only or category hits as apps\n// matching the search. No fixed app IDs or synthetic catalog records.\nconst CYR=Object.freeze({а:\"a\",б:\"b\",в:\"v\",г:\"g\",д:\"d\",е:\"e\",ё:\"e\",ж:\"zh\",з:\"z\",и:\"i\",й:\"y\",к:\"k\",л:\"l\",м:\"m\",н:\"n\",о:\"o\",п:\"p\",р:\"r\",с:\"s\",т:\"t\",у:\"u\",ф:\"f\",х:\"kh\",ц:\"ts\",ч:\"ch\",ш:\"sh\",щ:\"shch\",ъ:\"\",ы:\"y\",ь:\"\",э:\"e\",ю:\"yu\",я:\"ya\"});\nconst plain=value=>String(value??\"\").normalize(\"NFKC\").toLowerCase().replace(/[\\u0400-\\u04ff]/g,c=>CYR[c]??c).normalize(\"NFKD\").replace(/\\p{M}/gu,\"\");\nconst words=value=>plain(value).match(/[\\p{L}\\p{N}]+/gu)||[];\n// Search hints are not catalog entries: every result must come from Huawei\n// and exact lookups confirm its package on the requested server.\nconst hints = Object.freeze({\n    \"ru.oneme.app\":[\"МАКС\",\"MAX\"],\n    \"com.vkontakte.android\":[\"ВКонтакте\",\"VK\"],\n    \"ru.yandex.yandexmaps\":[\"Яндекс Карты\",\"Yandex Maps\"],\n    \"ru.yandex.weatherplugin\":[\"Яндекс Погода\",\"Yandex Weather\"],\n    \"ru.yandex.searchplugin\":[\"Яндекс Старт\",\"Yandex Start\",\"Яндекс\"],\n    \"com.yandex.browser\":[\"Яндекс Браузер\",\"Yandex Browser\"],\n    \"com.yandex.searchapp\":[\"Яндекс с Алисой\",\"Yandex with Alice\"],\n    \"org.telegram.messenger\":[\"Telegram\",\"Телеграм\"],\n    \"ru.dublgis.dgismobile\":[\"2ГИС\",\"2GIS\"],\n    \"com.huawei.smarthome\":[\"AI Life\",\"智慧生活\"],\n    \"com.huawei.health\":[\"Huawei Health\",\"运动健康\"]\n});\n// A public publisher/store link is a discovery hint, not a catalog record.\n// Verify the returned C-ID AND package against Huawei before using it.\nconst officialIds=Object.freeze({\"ru.oneme.app\":\"C113469599\"});\nexport const officialIdHint=pkg=>Object.hasOwn(officialIds,pkg)?officialIds[pkg]:null;\nconst observedIds=Object.freeze({\"com.vkontakte.android\":\"C101104117\",\"ru.yandex.yandexmaps\":\"C101236689\",\"ru.yandex.weatherplugin\":\"C101219645\",\"ru.yandex.searchplugin\":\"C100506321\",\"org.telegram.messenger\":\"C101184875\",\"ru.dublgis.dgismobile\":\"C100888583\",\"com.huawei.health\":\"C10414141\",\"com.huawei.smarthome\":\"C10406921\"});\nexport const observedIdHint=pkg=>Object.hasOwn(observedIds,pkg)?observedIds[pkg]:null;\nexport const officialNameHint=query=>/^(?:макс|max)$/iu.test(String(query).normalize(\"NFKC\").trim())?\"ru.oneme.app\":null;\nexport const packageHints = pkg => Object.hasOwn(hints,pkg)?hints[pkg]:[];\n// A package is an identity, not necessarily an indexed catalog keyword.\n// Generate bounded human-readable discovery queries; never accept an\n// application unless the exact package and C-ID are subsequently verified.\nexport function packageQueries(pkg){\n    const parts=pkg.split(\".\");\n    const human=value=>value.replace(/([a-z0-9])([A-Z])/g,\"$1 $2\").replace(/[_-]+/g,\" \").trim();\n    const token=human(parts.at(-1));\n    const stem=token.replace(/(?:\\s*)(?:plugin|application|client|mobile|service)$/i,\"\").trim();\n    const ignored=new Set([\"com\",\"org\",\"net\",\"ru\",\"io\",\"dev\",\"app\",\"apps\",\"android\",\"mobile\",\"client\",\"plugin\"]);\n    const brand=parts.slice(0,-1).reverse().find(p=>p.length>=2&&!ignored.has(p.toLowerCase()));\n    const usable=value=>value.length>=3&&!ignored.has(value.toLowerCase());\n    const variants=[];\n    if(brand&&usable(stem||token))variants.push(human(brand)+\" \"+(stem||token));\n    if(stem!==token&&usable(stem))variants.push(stem);\n    return [...new Set([pkg,...(token.length>=3?[token]:[]),...packageHints(pkg),...variants])].slice(0,6);\n}\nfunction primaryPackage(query){\n    const key=words(query).join(\" \");\n    for(const [pkg,names] of Object.entries(hints)){\n        if(names.some(name=>words(name).join(\" \")===key)&&key!==\"yandeks\"&&key!==\"yandex\")return pkg;\n    }\n    return key===\"vk\"||key===\"vkontakte\"?\"com.vkontakte.android\":null;\n}\nconst aliases=Object.freeze({vk:[\"vk\",\"vkontakte\"],vkontakte:[\"vk\",\"vkontakte\"],yandex:[\"yandex\",\"yandeks\"],yandeks:[\"yandex\",\"yandeks\"],\"2gis\":[\"2gis\",\"dgis\",\"dublgis\"]});\n\n// Russian Huawei short queries often return only sibling apps. Supplement the\n// *real* RU search with alternate spelling/official names; never manufacture\n// catalog entries or borrow an app from a foreign storefront.\nexport function ruSupplementalQueries(query, foundApps = []) {\n    const key=words(query).join(\" \");\n    const present=pkg=>foundApps.some(app=>app.packageName===pkg);\n    const original=String(query??\"\").normalize(\"NFKC\").trim().toLowerCase();\n    let alternatives=[];\n    if(key===\"vk\" || key===\"vkontakte\") {\n        if(present(\"com.vkontakte.android\"))return [];\n        alternatives=[\"ВКонтакте\",\"VK\"];\n    } else if(key===\"yandeks\" || key===\"yandex\") {\n        if(present(\"ru.yandex.searchplugin\") || present(\"com.yandex.searchapp\"))return [];\n        alternatives=[\"Яндекс Старт\",\"Yandex\"];\n    } else if(/[А-Яа-яЁё]/u.test(query)) {\n        // Other Russian queries may have catalog names only in Latin letters.\n        // Transliteration is used for discovery, not as a fabricated result.\n        const roman=(plain(query).match(/[a-z0-9]+/g)||[]).join(\" \");\n        if(roman && roman!==original)alternatives=[roman];\n    }\n    return alternatives.filter(variant=>variant.toLowerCase()!==original);\n}\n\nfunction wordMatch(hay,needle){\n    const choices=Object.hasOwn(aliases,needle)?aliases[needle]:[needle];\n    for(const word of choices){\n        if(hay===word)return 3;\n        if(word.length>=4&&hay.startsWith(word))return 2;\n        if(/\\p{Script=Han}/u.test(word)&&word.length>=2&&hay.includes(word))return 2;\n    }\n    return 0;\n}\nexport function relevance(app,query){\n    const q=words(query), name=words(app.name), pkg=words(app.packageName);\n    if(!q.length||!app.appId)return 0;\n    if(app.packageName===primaryPackage(query))return 2000;\n    // For a broad Yandex brand query, rank the real main app above\n    // narrower siblings such as Yandex Direct, if Huawei returned it.\n    if([\"yandeks\",\"yandex\"].includes(q.join(\" \")) &&\n        [\"ru.yandex.searchplugin\",\"com.yandex.searchapp\"].includes(app.packageName))return 1500;\n    let score=0;\n    for(const term of q){\n        const title=Math.max(0,...name.map(word=>wordMatch(word,term)));\n        const packageMatch=Math.max(0,...pkg.map(word=>wordMatch(word,term)));\n        if(!title&&!packageMatch)return 0;\n        score+=title*4+packageMatch*3;\n    }\n    if(q.join(\" \")===name.join(\" \"))score+=1000;\n    if(q.every((term,i)=>name[i]&&wordMatch(name[i],term)>0))score+=50;\n    return score;\n}\nexport function rankRelevant(apps,query){\n    return apps.map((app,index)=>({app,index,score:relevance(app,query)}))\n        .filter(row=>row.score>0).sort((a,b)=>b.score-a.score||a.index-b.index).map(row=>row.app);\n}\nexport function alternateQuery(query){\n    const key=words(query).join(\" \");\n    const variants={vk:\"ВКонтакте\",vkontakte:\"VK\",yandex:\"Яндекс\",yandeks:\"Yandex\",\"2gis\":/\\p{Script=Cyrillic}/u.test(query)?\"2GIS\":\"2ГИС\"};\n    return variants[key]&&plain(variants[key])!==plain(query)?variants[key]:\n        variants[key]&&variants[key].toLowerCase()!==query.toLowerCase()?variants[key]:null;\n}\nexport async function searchRelevant(client,query,resolveExact){\n    let initial, initialError=null;\n    try { initial=await client.search(query); }\n    catch(error) {\n        if(error.code===\"RATE_LIMITED\")throw error;\n        initialError=error;\n        initial={apps:[],storefront:null,serverRegion:null};\n    }\n    let all=[...initial.apps],rawCount=all.length;\n    const primary=primaryPackage(query),alt=alternateQuery(query);\n    const hasPrimary=()=>primary&&all.some(a=>a.packageName===primary);\n    const extra=alt||packageHints(primary).find(name=>name.toLowerCase()!==query.toLowerCase());\n    if(extra && (initialError || (primary ? !hasPrimary() : !rankRelevant(all,query).length))){\n        try {\n            const fallback=await client.search(extra);\n            if(!initial.storefront||fallback.storefront===initial.storefront){\n                if(!initial.storefront)initial=fallback;\n                rawCount+=fallback.apps.length;\n                all.push(...fallback.apps);\n            }\n        } catch(error) {\n            if(error.code===\"RATE_LIMITED\")throw error;\n            if(!initialError&&!rankRelevant(all,query).length)initialError=error;\n        }\n    }\n    if(primary&&!hasPrimary()&&resolveExact){\n        try {\n            const detail=await resolveExact(primary);\n            if(!initial.storefront||detail.storefront===initial.storefront){\n                if(!initial.storefront)initial={...initial,storefront:detail.storefront,serverRegion:detail.serverRegion};\n                all.push(detail.app);rawCount++;\n            }\n        }catch(error){\n            if(error.code===\"RATE_LIMITED\")throw error;\n            if(![\"NOT_FOUND\",\"PACKAGE_MISMATCH\",\"DELIVERY_UNAVAILABLE\"].includes(error.code)&&!rankRelevant(all,query).length)initialError??=error;\n        }\n    }\n    const unique=[...new Map(all.map(app=>[app.appId,app])).values()];\n    const apps=rankRelevant(unique,query);\n    if(initialError&&!apps.length)throw initialError;\n    return {...initial,apps,upstreamCount:rawCount,filteredCount:unique.length-apps.length,degraded:Boolean(initialError)};\n}\n"],["worker/site-worker.js","import { parseInput, APP_ID_RE, PACKAGE_RE, FAMILY_VERSION } from \"../js/common.js\";\nimport { ApiError, createClient, REGION_PROFILES, isTrustedApkUrl } from \"./appgallery.js\";\nimport { searchRelevant, packageQueries, rankRelevant, ruSupplementalQueries, officialIdHint, officialNameHint, observedIdHint } from \"./search-relevance.js\";\nconst DEFAULT_ORIGINS = [\"https://basil-as.github.io\", \"http://localhost:8000\", \"http://localhost:8080\", \"http://127.0.0.1:8000\", \"http://127.0.0.1:8080\"];\nconst API_VERSION = \"1\";\nconst DEFAULT_SEARCH_BUDGET_MS = 18000;\nconst DEFAULT_EXACT_BUDGET_MS = 23000;\nasync function boundedSearch(fn, timeoutMs, parentSignal = null) {\n    const controller=new AbortController();\n    let timer;\n    const timeout=new Promise((_, reject)=>{\n        timer=setTimeout(()=>{\n            controller.abort();\n            reject(new ApiError(\"SEARCH_TIMEOUT\",\"AppGallery search timed out; try a specific application name or package name\",504));\n        },timeoutMs);\n    });\n    try { return await Promise.race([fn(parentSignal?AbortSignal.any([controller.signal,parentSignal]):controller.signal),timeout]); }\n    finally { clearTimeout(timer); controller.abort(); }\n}\n\nconst capabilities = { search: true, exactPackage: true, prefixCandidates: true, appId: true, apk: true, splits: false, abiSelection: false, versionHistory: false, regionSelection: true, regionSelectionMode: \"server\" };\nfunction cors(request, env) {\n    const origin = request.headers.get(\"Origin\");\n    if (!origin) return {};\n    const allowed = [...DEFAULT_ORIGINS, ...String(env.ALLOWED_ORIGINS || \"\").split(\",\").map(x => x.trim())];\n    if (origin !== new URL(request.url).origin && !allowed.includes(origin)) return null;\n    return { \"Access-Control-Allow-Origin\": origin, \"Access-Control-Allow-Methods\": \"GET,OPTIONS\", \"Access-Control-Allow-Headers\": \"Accept,Content-Type\", \"Access-Control-Max-Age\": \"600\", Vary: \"Origin\" };\n}\nconst json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { \"Content-Type\": \"application/json; charset=utf-8\", \"Cache-Control\": \"no-store\", \"X-Content-Type-Options\": \"nosniff\", ...headers } });\nfunction failure(error, headers) { const known = error instanceof ApiError; return json({ ok: false, store: \"appgallery\", error: { code: known ? error.code : \"INTERNAL_ERROR\", message: known ? error.message : \"Internal error\" } }, known ? error.status : 500, headers); }\nfunction bad(message) { return new ApiError(\"INVALID_INPUT\", message, 400); }\nfunction parse(value) { try { return parseInput(value); } catch (error) { throw bad(error.message); } }\nasync function exact(client, pkg, useObserved=false) {\n    // Official package links identify a candidate independently of regional text-search ranking.\n    // Always verify package identity using the SAME selected regional client's details endpoint.\n    let mismatch=null,searchFailure=null;\n    async function confirm(id){\n        const detail=await client.details(id);\n        if(detail.app.appId!==id || detail.app.packageName!==pkg)throw new ApiError(\"PACKAGE_MISMATCH\",\"AppGallery returned a different package\",409);\n        return detail;\n    }\n    const known=officialIdHint(pkg);\n    if(known){\n        try{return await confirm(known)}catch(error){\n            if(![\"NOT_FOUND\",\"PACKAGE_MISMATCH\",\"INVALID_RESPONSE\",\"UPSTREAM_UNAVAILABLE\",\"UPSTREAM_REJECTED\",\"SESSION_UNAVAILABLE\",\"RESPONSE_TOO_LARGE\"].includes(error.code))throw error;\n            if([\"NOT_FOUND\",\"PACKAGE_MISMATCH\"].includes(error.code))mismatch=error;else searchFailure=error;\n        }\n    }\n    const linked=await client.lookupPackage(pkg);\n    if(linked&&linked!==known){\n        try{return await confirm(linked)}\n        catch(error){\n            if(![\"NOT_FOUND\",\"PACKAGE_MISMATCH\"].includes(error.code))throw error;\n            mismatch=error;\n        }\n    }\n    const observed=useObserved?observedIdHint(pkg):null;\n    if(observed&&observed!==known&&observed!==linked){\n        try{return await confirm(observed)}\n        catch(error){if(![\"NOT_FOUND\",\"PACKAGE_MISMATCH\"].includes(error.code))throw error;mismatch=error;}\n    }\n    const queries=packageQueries(pkg);\n    for(const query of queries){\n        let result;\n        try{result=await client.search(query);}\n        catch(error){\n            if(![\"INVALID_RESPONSE\",\"UPSTREAM_UNAVAILABLE\",\"UPSTREAM_REJECTED\",\"SESSION_UNAVAILABLE\",\"RESPONSE_TOO_LARGE\"].includes(error.code))throw error;\n            searchFailure??=error;continue;\n        }\n        const matches=[...new Set(result.apps.filter(a=>a.packageName===pkg).map(a=>a.appId))];\n        if(matches.length>1)throw new ApiError(\"AMBIGUOUS\",\"Multiple AppGallery IDs match package\",409);\n        if(matches.length===1)return confirm(matches[0]);\n    }\n    if(searchFailure)throw searchFailure;\n    if(mismatch?.code===\"PACKAGE_MISMATCH\")throw mismatch;\n    throw new ApiError(\"NOT_FOUND\",\"Exact package not found in current storefront\",404);\n}\n// EU is used for discovery ONLY after RU search fails or returns no matches.\n// Every returned candidate is independently resolved on the RU host; never\n// mislabel foreign storefront data as Russian catalog data.\nasync function verifiedRuCandidates(client, discoverClient, query) {\n    const foreign = await searchRelevant(discoverClient, query);\n    if(foreign.storefront!==\"DE\")throw new ApiError(\"INVALID_RESPONSE\",\"EU discovery did not confirm DE storefront\");\n    const candidates = rankRelevant(foreign.apps, query).slice(0, 3);\n    const verified = [];\n    // Bound the number of Huawei upstream calls and their concurrency.\n    for(let i=0;i<candidates.length;i+=3) {\n        const batch=await Promise.all(candidates.slice(i,i+3).map(async candidate=>{\n            try {\n                const detail=await client.details(candidate.appId);\n                if(detail.storefront===\"RU\"&&detail.app.packageName&&detail.app.packageName===candidate.packageName)\n                    return detail.app;\n            }catch(error) {\n                if(error.code===\"RATE_LIMITED\")throw error;\n            }\n            return null;\n        }));\n        verified.push(...batch.filter(Boolean));\n    }\n    if(!verified.length) {\n        // Never represent EU-only discoveries as Russian listings. Return the\n        // real EU storefront, and let the UI route card actions to EU.\n        return {apps:candidates,storefront:foreign.storefront,serverRegion:foreign.serverRegion,\n            upstreamCount:foreign.upstreamCount??foreign.apps.length,\n            filteredCount:foreign.filteredCount??0,discoveryRegion:\"eu\",verifiedRegion:null,\n            fallbackRegion:\"eu\",fallbackReason:\"ru-not-verified\",degraded:true};\n    }\n    return {apps:verified,storefront:\"RU\",serverRegion:\"ru\",\n        upstreamCount:foreign.apps.length,filteredCount:foreign.apps.length-verified.length,\n        discoveryRegion:\"eu\",verifiedRegion:\"ru\",degraded:true};\n}\n// Production requests own their I/O context and anonymous client handshake.\n// Large binaries are delivered by the official Huawei CDN, not through a Worker.\nfunction apkResponse(detail,headers){\n    if(!isTrustedApkUrl(detail.url))throw new ApiError(\"DELIVERY_UNAVAILABLE\",\"Untrusted Huawei APK endpoint\",502);\n    return new Response(null,{status:302,headers:{...headers,Location:detail.url,\"Cache-Control\":\"no-store\",\"Referrer-Policy\":\"no-referrer\",\"X-Content-Type-Options\":\"nosniff\"}});\n}\nconst runtimeFetch=(url,init)=>globalThis.fetch(url,init);\nexport function createWorker(defaultClient = null, makeClient = (region, opts = {}) => createClient(runtimeFetch,{region,...opts}), options = {}) {\n    const timeoutMs=Number.isFinite(options.textSearchTimeoutMs)\n        ? Math.min(20000,Math.max(20,options.textSearchTimeoutMs)) : DEFAULT_SEARCH_BUDGET_MS;\n    const exactTimeout=Number.isFinite(options.exactTimeoutMs)?Math.max(20,Math.min(23000,options.exactTimeoutMs)):DEFAULT_EXACT_BUDGET_MS;\n    function getClient(region, signal = null) {\n        if (!Object.hasOwn(REGION_PROFILES,region)) throw bad(\"region must be auto, eu, ru, cn or asia\");\n        return region===\"auto\"&&defaultClient?defaultClient:makeClient(region,signal?{signal}:{});\n    }\n    // Auto lookup of a known Russian listing must not depend solely on the\n    // Worker egress IP. Explicit region selections remain strict: no foreign\n    // APK is silently substituted. Preserve the actual Huawei storefront.\n    async function exactInput(q,region,{preferDelivery=false,signal=null}={}){\n        const known=q.kind===\"package\"?officialIdHint(q.value):q.value===\"C113469599\"?q.value:null;\n        const regions=region===\"auto\"&&known&&!defaultClient?[\"ru\",\"eu\",\"auto\"]:[region];\n        let first=null,last=null;\n        for(const candidate of regions){\n            try{\n                const client=getClient(candidate,signal);\n                let detail;\n                try { detail=q.kind===\"id\"?await client.details(q.value):await exact(client,q.value,candidate===\"ru\"&&!defaultClient); }\n                catch(error){\n                    // EU discovery may supply an ID, never a foreign APK. A missing\n                    // RU package search is not proof that the app is absent.\n                    if(candidate!==\"ru\"||q.kind!==\"package\"||![\"NOT_FOUND\",\"INVALID_RESPONSE\",\"UPSTREAM_UNAVAILABLE\",\"UPSTREAM_REJECTED\",\"SESSION_UNAVAILABLE\",\"RESPONSE_TOO_LARGE\"].includes(error.code))throw error;\n                    try{\n                        const found=await boundedSearch(async signal=>{\n                            const discovery=getClient(\"eu\",signal);\n                            for(const query of packageQueries(q.value)){\n                                if(signal.aborted)throw error;\n                                const r=await discovery.search(query);\n                                const matches=[...new Set(r.apps.filter(a=>a.packageName===q.value).map(a=>a.appId))];\n                                if(matches.length>1)throw new ApiError(\"AMBIGUOUS\",\"Multiple AppGallery IDs match package\",409);\n                                if(!matches.length)continue;\n                                const confirmed=await client.details(matches[0]);\n                                if(confirmed.app.appId!==matches[0]||confirmed.app.packageName!==q.value||confirmed.storefront!==\"RU\")throw error;\n                                return confirmed;\n                            }\n                            throw error;\n                        },10000,signal);\n                        detail=found;\n                    }catch(discoveryError){if(discoveryError.code===\"RATE_LIMITED\")throw discoveryError;throw error;}\n                }\n                if(q.kind===\"id\"&&detail.app.appId!==q.value)throw new ApiError(\"PACKAGE_MISMATCH\",\"AppGallery returned a different app ID\",409);\n                first??=detail;\n                if(!preferDelivery||detail.url&&detail.app.versionName)return detail;\n            }catch(error){\n                if(![\"NOT_FOUND\",\"PACKAGE_MISMATCH\",\"INVALID_RESPONSE\",\"UPSTREAM_UNAVAILABLE\",\"UPSTREAM_REJECTED\",\"SESSION_UNAVAILABLE\",\"RESPONSE_TOO_LARGE\",\"DELIVERY_UNAVAILABLE\"].includes(error.code))throw error;\n                last=error;\n            }\n        }\n        if(first)return first;\n        throw last||new ApiError(\"NOT_FOUND\",\"Application not found\",404);\n    }\n    const runExact=(q,region)=>boundedSearch(signal=>exactInput(q,region,{preferDelivery:true,signal}),exactTimeout);\n    return { async fetch(request, env = {}) {\n        const url = new URL(request.url);\n        if (url.pathname !== \"/api\" && !url.pathname.startsWith(\"/api/\")) return env.ASSETS ? env.ASSETS.fetch(request) : new Response(\"Not found\", { status: 404 });\n        const headers = cors(request, env);\n        if(headers){headers[\"X-AppGallery-Revision\"]=\"ru-search-v4\";headers[\"Access-Control-Expose-Headers\"]=\"CF-Ray, CF-Placement, X-AppGallery-Revision\";}\n        if (headers === null) return failure(new ApiError(\"ORIGIN_DENIED\", \"Origin not allowed\", 403), { Vary: \"Origin\" });\n        if (request.method === \"OPTIONS\") return new Response(null, { status: 204, headers });\n        if (request.method !== \"GET\") return failure(new ApiError(\"METHOD_NOT_ALLOWED\", \"Use GET\", 405), { ...headers, Allow: \"GET, OPTIONS\" });\n        const success = payload => {\n            const requestedStorefront=REGION_PROFILES[payload.requestedRegion]?.country||null;\n            return json({ ok:true,store:\"appgallery\",apiVersion:API_VERSION,...payload,...(payload.requestedRegion?{requestedStorefront,storefrontMatches:requestedStorefront?payload.storefront===requestedStorefront:null}:{}) },200,headers);\n        };\n        try {\n            if (url.pathname === \"/api/health\") return success({ familyVersion: FAMILY_VERSION, resilienceVersion: \"2.2.0\", adapter: \"hispace-client\", configured: true, upstreamChecked: false, capabilities, regions: Object.keys(REGION_PROFILES), regionTransport: \"request-scoped-v9\", lookupRevision: \"ru-search-v4\", requestedStorefronts: Object.fromEntries(Object.entries(REGION_PROFILES).map(([region,profile])=>[region,profile?.country||null])), browserDownload: true, browserDownloadMode: \"cdn-redirect\" });\n            if (![\"/api/v1/search\", \"/api/v1/details\", \"/api/v1/resolve\", \"/api/v1/download\"].includes(url.pathname)) throw new ApiError(\"NOT_FOUND\", \"Unknown endpoint\", 404);\n            if (env.API_RATE_LIMITER) {\n                const { success: allowed } = await env.API_RATE_LIMITER.limit({ key: request.headers.get(\"CF-Connecting-IP\") || \"unknown\" });\n                if (!allowed) throw new ApiError(\"RATE_LIMITED\", \"Too many requests\", 429);\n            }\n            const requestedRegion = (url.searchParams.get(\"region\") || \"auto\").toLowerCase();\n            if (url.pathname === \"/api/v1/search\") {\n                const q = parse(url.searchParams.get(\"q\"));\n                if (q.kind === \"id\" || q.kind === \"package\") {\n                    const detail = await runExact(q,requestedRegion);\n                    return success({ apps: [detail.app], downloadAvailable: Boolean(detail.url && detail.app.versionName), storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, complete: true });\n                }\n                // Short exact brand names can be absent from Huawei text search.\n                // Use a verified public listing first; if it fails, run real search.\n                const hintedPackage=q.kind===\"name\"?officialNameHint(q.value):null;\n                if(hintedPackage){\n                    try{\n                        const detail=await runExact({kind:\"package\",value:hintedPackage},requestedRegion);\n                        return success({apps:[detail.app],downloadAvailable:Boolean(detail.url&&detail.app.versionName),storefront:detail.storefront,requestedRegion,serverRegion:detail.serverRegion??null,complete:false,degraded:true});\n                    }catch(error){\n                        if(error.code===\"RATE_LIMITED\"||error.code===\"INVALID_INPUT\"||error.code===\"SEARCH_TIMEOUT\")throw error;\n                    }\n                }\n                return await boundedSearch(async signal=>{\n                    const start=Date.now();\n                    // The first RU search has its own budget. A stalled request\n                    // cannot consume the entire deadline before discovery.\n                    let client;\n                    if(requestedRegion!==\"ru\"||q.kind===\"prefix\")client=getClient(requestedRegion,signal);\n                    let result,searchError=null, variantsTried=0;\n                    try {\n                        if(q.kind===\"prefix\")result=await client.search(q.value);\n                        else if(requestedRegion===\"ru\") {\n                            result=await boundedSearch(async stageSignal=>{\n                                client=getClient(\"ru\",stageSignal);\n                            let direct=null;\n                            try { direct=await client.search(q.value); }\n                            catch(error) {\n                                if(error.code===\"RATE_LIMITED\"||signal.aborted)throw error;\n                                searchError=error;\n                            }\n                            let candidates=[...(direct?.apps||[])];\n                            const attempted=new Set();\n                            for(let i=0;i<2;i++){\n                                const alternative=ruSupplementalQueries(q.value,candidates)\n                                    .find(name=>!attempted.has(name.toLowerCase()));\n                                if(!alternative||signal.aborted)break;\n                                attempted.add(alternative.toLowerCase());\n                                variantsTried++;\n                                try {\n                                    const extra=await client.search(alternative);\n                                    if(!direct)direct=extra;\n                                    if(extra.storefront===direct.storefront && extra.serverRegion===direct.serverRegion)\n                                        candidates.push(...extra.apps);\n                                    candidates=[...new Map(candidates.map(app=>[app.appId,app])).values()];\n                                } catch(error) {\n                                    if(error.code===\"RATE_LIMITED\"||signal.aborted)throw error;\n                                    searchError??=error;\n                                }\n                            }\n                            if(!direct)throw searchError;\n                            candidates=[...new Map(candidates.map(app=>[app.appId,app])).values()];\n                            const apps=rankRelevant(candidates,q.value);\n                            return {...direct,apps,upstreamCount:candidates.length,\n                                filteredCount:candidates.length-apps.length,degraded:Boolean(searchError)};\n\n                            },Math.min(7000,Math.max(20,timeoutMs-20)),signal);\n                        } else result=await searchRelevant(client,q.value,pkg=>exact(client,pkg));\n                    }catch(error){\n                        if(error.code===\"RATE_LIMITED\"||signal.aborted)throw error;\n                        searchError=error;\n                    }\n                    if(requestedRegion===\"auto\" && !defaultClient && (!result || !result.apps.length) && searchError && !signal.aborted && (timeoutMs - (Date.now() - start)) > 2500) {\n                        for(const fallbackRegion of [\"eu\", \"asia\"]) {\n                            if(signal.aborted || (timeoutMs - (Date.now() - start)) <= 1500) break;\n                            try {\n                                const fbClient = getClient(fallbackRegion, signal);\n                                const fbResult = q.kind === \"prefix\" ? await fbClient.search(q.value) : await searchRelevant(fbClient, q.value, pkg => exact(fbClient, pkg));\n                                if(fbResult?.apps?.length) {\n                                    result = { ...fbResult, fallbackRegion, fallbackReason: searchError.code || \"auto-upstream-failed\", degraded: true };\n                                    break;\n                                }\n                            } catch(fbError) {\n                                if(fbError.code === \"RATE_LIMITED\" || fbError.code === \"SEARCH_TIMEOUT\") throw fbError;\n                            }\n                        }\n                    }\n                    if(requestedRegion===\"ru\" && q.kind===\"name\" && (!result || !result.apps.length) && !signal.aborted) {\n                        try {\n                            const rescued=await verifiedRuCandidates(getClient(\"ru\",signal),getClient(\"eu\",signal),q.value);\n                            if(rescued.apps.length)result=rescued;\n                        }catch(error){\n                            if(error.code===\"RATE_LIMITED\"||error.code===\"SEARCH_TIMEOUT\")throw error;\n                            searchError??=error;\n                        }\n                    }\n                    if(!result)throw searchError||new ApiError(\"NOT_FOUND\",\"No matching AppGallery applications found\",404);\n                    // Do not turn a failed search into a misleading empty catalog.\n                    if(!result.apps.length&&(searchError||result.degraded))throw searchError||new ApiError(\"UPSTREAM_UNAVAILABLE\",\"RU catalog search incomplete; use an AppGallery link or retry\",502);\n                    const apps = q.kind === \"prefix\" ? result.apps.filter(a => a.packageName?.startsWith(q.value)) : result.apps;\n                    console.info(JSON.stringify({event:\"appgallery_search_complete\",region:requestedRegion,\n                        script:/[А-Яа-яЁё]/u.test(q.value)?\"cyrillic\":\"other\",\n                        elapsedMs:Date.now()-start,variantsTried,results:apps.length,degraded:Boolean(result.degraded)}));\n                    return success({ apps, storefront: result.storefront, requestedRegion, serverRegion: result.serverRegion ?? null, complete: false, upstreamCount: result.upstreamCount??result.apps.length, filteredCount: result.filteredCount??result.apps.length-apps.length, ...(result.discoveryRegion?{discoveryRegion:result.discoveryRegion,verifiedRegion:result.verifiedRegion}:{}), ...(result.fallbackRegion?{fallbackRegion:result.fallbackRegion,fallbackReason:result.fallbackReason}:{}), degraded:Boolean(result.degraded) });\n                },timeoutMs);\n            }\n            const id = url.searchParams.get(\"id\"), pkg = url.searchParams.get(\"package\");\n            if ((!id && !pkg) || (id && !APP_ID_RE.test(id)) || (pkg && !PACKAGE_RE.test(pkg))) throw bad(\"Specify valid id (C...) or package\");\n            const detail = await runExact(id?{kind:\"id\",value:id}:{kind:\"package\",value:pkg},requestedRegion);\n            if (pkg && detail.app.packageName !== pkg) throw new ApiError(\"PACKAGE_MISMATCH\", \"AppGallery returned a different package\", 409);\n            if (url.pathname.endsWith(\"/details\")) return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, downloadAvailable: Boolean(detail.url && detail.app.versionName) });\n            if (!detail.url || !detail.app.versionName) throw new ApiError(\"DELIVERY_UNAVAILABLE\", \"No original APK with confirmed version in current storefront\", 422);\n            if (url.pathname.endsWith(\"/download\")) {\n                if (!id || !pkg || !url.searchParams.has(\"version\")) throw bad(\"Download requires id, package and version\");\n                if (url.searchParams.get(\"version\")!==detail.app.versionName || (url.searchParams.has(\"versionCode\") && url.searchParams.get(\"versionCode\")!==String(detail.app.versionCode))) throw new ApiError(\"VERSION_CHANGED\",\"AppGallery version changed; resolve again\",409);\n                return apkResponse(detail,headers);\n            }\n            return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, delivery: { format: \"apk\", abi: null, verified: false, files: [{ kind: \"base\", name: `${detail.app.packageName}.apk`, url: detail.url, size: detail.app.size }] } });\n        } catch (error) {\n            if(error instanceof ApiError)console.warn(JSON.stringify({event:\"appgallery_request_failed\",path:url.pathname,region:url.searchParams.get(\"region\")||\"auto\",code:error.code,colo:request.cf?.colo||null}));\n            if (!(error instanceof ApiError)) {\n                const message=String(error?.message||\"\");\n                const category=/different request|request context|I\\/O/i.test(message)?\"request_context\":/illegal invocation/i.test(message)?\"illegal_invocation\":/not defined|undefined|null/i.test(message)?\"reference\":\"unexpected\";\n                const frame=String(error?.stack||\"\").split(\"\\n\").slice(1,2).join(\"\").replace(/https?:\\/\\/[^\\s)]+/g,\"[URL]\").slice(0,180);\n                console.error(JSON.stringify({event:\"appgallery_internal_error\",region:Object.hasOwn(REGION_PROFILES,url.searchParams.get(\"region\")||\"auto\")?url.searchParams.get(\"region\")||\"auto\":\"invalid\",name:error?.name||\"Error\",category,frame}));\n            }\n            return failure(error, headers);\n        }\n    } };\n}\nexport default createWorker();\n"]];
await run("appgallery", PLAY_SOURCES);
