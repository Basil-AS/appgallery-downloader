import { createClient } from "../worker/appgallery.js";
const pkg="com.huawei.health",id="C10414141";
const worker="https://appgallery-downloader.basil-as.workers.dev";
const regions=["ru","eu","cn","asia","auto"];
async function inspect(region,label,fn){
 try{const d=await fn();const apps=d.apps||[d.app].filter(Boolean);console.log(JSON.stringify({region,label,ok:true,storefront:d.storefront,serverRegion:d.serverRegion,apps:apps.filter(a=>a.packageName===pkg).map(a=>({id:a.appId,pkg:a.packageName,version:a.versionName,size:a.size})),count:apps.length,delivery:!!(d.url||d.delivery)}));}
 catch(e){console.log(JSON.stringify({region,label,ok:false,code:e.code,message:String(e.message).replace(/https?:\/\/\S+/g,"[URL]")}))}
}
async function publicCall(path,params){
 const u=new URL(path,worker);for(const[k,v]of Object.entries(params))u.searchParams.set(k,v);
 const r=await fetch(u,{signal:AbortSignal.timeout(90000)}),d=await r.json();if(!r.ok||!d.ok)throw Object.assign(new Error(d.error?.message||"HTTP "+r.status),{code:d.error?.code});return d;
}
await Promise.all(regions.map(async region=>{
 await inspect(region,"production exact",()=>publicCall("/api/v1/search",{q:pkg,region}));
 await inspect(region,"production ID",()=>publicCall("/api/v1/details",{id,package:pkg,region}));
 const trace=async(u,init)=>{
   const method=init?.body?.get?.("method")||"package-link",r=await fetch(u,init);
   if(method==="package-link")return r;
   // Inspect only response classification and byte count, never log content, session IDs or URLs.
   const copy=r.clone(),reader=copy.body?.getReader();let total=0,parts=[];
   if(reader)try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total<=8*1024*1024)parts.push(Buffer.from(value));else{void reader.cancel();break}}}catch(e){console.log(JSON.stringify({region,method,readError:e.name}))}finally{reader.releaseLock()}
   let kind="oversize",keys=[],rtnCode=null;
   if(total<=8*1024*1024){const bytes=Buffer.concat(parts),s=bytes.toString("utf8").trim();try{const d=JSON.parse(s);kind="json";keys=Object.keys(d).slice(0,12);rtnCode=d.rtnCode??null}catch{kind=s.startsWith("<")?"html":s.startsWith("{")?"malformed-json":!s?"empty":bytes[0]===31&&bytes[1]===139?"gzip":"other"}}
   console.log(JSON.stringify({region,method,status:r.status,contentType:r.headers.get("content-type"),encoding:r.headers.get("content-encoding"),length:r.headers.get("content-length"),bytes:total,kind,keys,rtnCode}));
   return r;
 };
 const c=createClient(trace,{region});
 await inspect(region,"direct ID",()=>c.details(id));
 await inspect(region,"direct package search",()=>c.search(pkg));
 await inspect(region,"direct name search",()=>c.search("Huawei Health"));
 try{console.log(JSON.stringify({region,label:"official package link",id:await c.lookupPackage(pkg)}))}catch(e){console.log(JSON.stringify({region,label:"official package link",error:e.code||e.name}))}
}));
