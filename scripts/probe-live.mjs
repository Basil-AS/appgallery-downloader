// Diagnostic for the public store response. Never print signs, device IDs or CDN URLs.
import { createClient } from "../worker/appgallery.js";
import { fetchApk, zipPrefix } from "./client.mjs";
const pkg=process.env.PACKAGE || "com.huawei.smarthome";
const publicFields = ["appid","appId","id","name","package","packageName","versionName","appVersionName","versionCode","size","fileSize"];
function summary(item) {
    if (!item || typeof item!=="object") return {type:typeof item};
    return {...Object.fromEntries(publicFields.filter(k=>typeof item[k]==="string"||typeof item[k]==="number").map(k=>[k,String(item[k]).slice(0,160)])), urlPresent:typeof item.url==="string"&&item.url.length>0, urlHost:(()=>{try{return new URL(item.url).hostname}catch{return null}})(), apkExtension:(()=>{try{return /\.apk$/i.test(new URL(item.url).pathname)}catch{return false}})()};
}
const client=createClient(async(url,init)=>{
    const response=await fetch(url,init);
    if(init?.method==="POST"){
        const body=Object.fromEntries(init.body);
        const info={method:body.method,host:new URL(url).hostname,status:response.status};
        try {
            const j=await response.clone().json();
            Object.assign(info,{rtnCode:j.rtnCode,serviceZone:j.serviceZone,keys:Object.keys(j).sort()});
            if(body.method==="client.getTabDetail") info.layouts=(Array.isArray(j.layoutData)?j.layoutData:[]).slice(0,8).map(l=>({keys:Object.keys(l),count:Array.isArray(l.dataList)?l.dataList.length:null,items:(Array.isArray(l.dataList)?l.dataList:[]).slice(0,5).map(x=>({app:summary(x.appInfo??x)}))}));
            if(body.method==="client.appDetailById") info.details=(Array.isArray(j.detailInfo)?j.detailInfo:[]).slice(0,3).map(summary);
        } catch { info.json=false; }
        console.log("UPSTREAM",JSON.stringify(info));
    } else {
        const info={host:new URL(url).hostname,status:response.status,contentType:response.headers.get("content-type"),setCookieCount:response.headers.getSetCookie?.().length||0,cookieSent:Boolean(new Headers(init?.headers).get("cookie"))};
        try { const l=new URL(response.headers.get("location")||"",url); info.redirectHost=l.hostname; info.redirectPath=l.pathname.slice(0,120); info.redirectQueryKeys=[...l.searchParams.keys()]; info.appId=l.href.match(/(?:\/|=)(C\d{1,20})(?:[/?&#]|$)/i)?.[1]||null; } catch {}
        if(response.ok) {
            try {const html=(await response.clone().text()).slice(0,262144);info.redirectInput=/\bid=["']redirectUrl["']/i.test(html);info.cIds=[...new Set(html.match(/\bC\d{5,20}\b/g)||[])].slice(0,8);}catch{}
        }
        console.log("PACKAGE_LINK",JSON.stringify(info));
    }
    return response;
});
async function probe(label,fn){try{const result=await fn();console.log(label,JSON.stringify(result));return result;}catch(e){console.log(label,JSON.stringify({error:e.code||"ERROR",message:e.message}));return null;}}
for(const query of [pkg,"AI Life"]){
    await probe("SEARCH "+query,async()=>{const r=await client.search(query);return {storefront:r.storefront,count:r.apps.length,apps:r.apps.slice(0,8).map(a=>({appId:a.appId,name:a.name,packageName:a.packageName}))};});
}
await probe("PACKAGE LOOKUP "+pkg,()=>client.lookupPackage(pkg));
await probe("DETAIL C10406921",async()=>{const r=await client.details("C10406921");return {storefront:r.storefront,appId:r.app.appId,packageName:r.app.packageName,version:r.app.versionName,downloadAvailable:Boolean(r.url),zipPrefix:r.url?await zipPrefix(await fetchApk(r.url,"bytes=0-3")):false};});
