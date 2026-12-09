import assert from "node:assert/strict";
import { apiRequest, DEFAULT_API, fetchApk, zipPrefix } from "./client.mjs";
import { relevance } from "../worker/search-relevance.js";
const api=process.argv.includes("--production")?DEFAULT_API:"direct";
const region=process.env.APPGALLERY_REGION||"ru";
const expected={ru:"RU",eu:"DE",asia:"SG",cn:"CN"}[region];
if(api!=="direct"){
 let deployed=false;
 for(let i=0;i<30;i++){
  try{if((await apiRequest(api,"/api/health")).lookupRevision==="ru-search-v4"){deployed=true;break}}catch{}
  await new Promise(resolve=>setTimeout(resolve,3000));
 }
 assert.ok(deployed,"New Worker must be published");
}
const tests=[
 ["ВКонтакте",a=>a.packageName==="com.vkontakte.android"],
 ["VK",a=>a.packageName==="com.vkontakte.android"],
 ["ВК",a=>a.packageName==="com.vkontakte.android"],
 ["Яндекс",a=>/(^|\.)yandex/.test(a.packageName||"")],
 ["Yandex",a=>/(^|\.)yandex/.test(a.packageName||"")],
 ["Telegram",a=>/^org\.telegram\.messenger(?:\.|$)/.test(a.packageName||"")],
 ["2ГИС",a=>/^ru\.dublgis\.dgismobile(?:\.|$)/.test(a.packageName||"")],
 ["AI Life",a=>a.packageName==="com.huawei.smarthome"]
];
if(region==="ru")tests.push(["Яндекс Погода",a=>a.packageName==="ru.yandex.weatherplugin"],["Yandex Weather",a=>a.packageName==="ru.yandex.weatherplugin"]);
let failed=0,results=[];
function record(row){console.log(JSON.stringify({api:api==="direct"?"direct":"production",region,...row}));results.push(row)}
for(const [q,match]of tests){
 try{
   const started=Date.now();
   const d=await apiRequest(api,"/api/v1/search",{q,region});
   assert.ok(Date.now()-started<21000,"Search exceeded 21s: "+q);
   assert.equal(d.storefront,expected);assert.equal(d.requestedStorefront,expected);assert.equal(d.storefrontMatches,true);
   assert.equal(d.serverRegion,region);
   assert.ok(d.apps.every(a=>relevance(a,q)>0),"Unrelated recommendation escaped filter");
   const hit=d.apps.find(match);
   record({kind:"search",q,zone:d.storefront,matched:!!hit,count:d.apps.length,filtered:d.filteredCount,packageName:hit?.packageName,appId:hit?.appId,top:d.apps.slice(0,4).map(a=>[a.name,a.packageName])});
   if(region==="ru"||q==="AI Life"){assert.ok(hit,"Expected real application missing")}
 }catch(e){failed++;record({kind:"search-error",q,error:e.message})}
}
for(const pkg of ["com.vkontakte.android","ru.yandex.yandexmaps","ru.yandex.searchplugin","org.telegram.messenger","ru.dublgis.dgismobile","com.huawei.health",...(region==="ru"?["ru.yandex.weatherplugin"]:[])]){
 let found=false;
 try{
  const d=await apiRequest(api,"/api/v1/search",{q:pkg,region});
  assert.equal(d.storefront,expected);assert.equal(d.storefrontMatches,true);assert.equal(d.apps.length,1);assert.equal(d.apps[0].packageName,pkg);found=true;
  if(pkg==="ru.yandex.weatherplugin"){
   const hits=results.filter(row=>row.kind==="search"&&["Яндекс Погода","Yandex Weather"].includes(row.q));
   assert.equal(hits.length,2);assert.ok(hits.every(row=>row.appId===d.apps[0].appId),"Name and package must resolve to the same listing");
   const detail=await apiRequest(api,"/api/v1/details",{package:pkg,region});assert.equal(detail.app.appId,d.apps[0].appId);assert.equal(detail.app.packageName,pkg);assert.equal(detail.storefront,expected);
  }
  const r=await apiRequest(api,"/api/v1/resolve",{package:pkg,region});
  assert.equal(r.storefront,expected);assert.equal(r.app.packageName,pkg);assert.equal(r.app.appId,d.apps[0].appId);
  assert.ok(await zipPrefix(await fetchApk(r.delivery.files[0].url,"bytes=0-3")));
  record({kind:"exact",packageName:pkg,zone:r.storefront,appId:r.app.appId,version:r.app.versionName,bytes:r.app.size,apkPrefix:true});
 }catch(e){
  record({kind:"exact-error",packageName:pkg,error:e.message});
  if(found||pkg==="com.huawei.health"||(region==="ru"&&["com.vkontakte.android","ru.yandex.yandexmaps","ru.yandex.weatherplugin"].includes(pkg))||!/^NOT_FOUND:|^DELIVERY_UNAVAILABLE:/.test(e.message))failed++;
 }
}
if(region==="ru"){
 const pkg="ru.oneme.app",id="C113469599",url="https://appgallery.huawei.com/#/app/"+id;
 for(const q of ["МАКС",pkg,id,url]){
  const d=await apiRequest(api,"/api/v1/search",{q,region});
  const app=d.apps.find(a=>a.packageName===pkg&&a.appId===id);
  assert.ok(app,"Missing verified MAX for "+q);assert.equal(d.storefront,"RU");assert.equal(d.serverRegion,"ru");
  record({kind:"max-search",q,zone:d.storefront,appId:app.appId,version:app.versionName});
 }
 for(const params of [{package:pkg},{id,package:pkg}]){
  const r=await apiRequest(api,"/api/v1/resolve",{...params,region});
  assert.equal(r.app.packageName,pkg);assert.equal(r.app.appId,id);assert.equal(r.storefront,"RU");
  assert.ok(await zipPrefix(await fetchApk(r.delivery.files[0].url,"bytes=0-3")));
  record({kind:"max-delivery",appId:id,packageName:pkg,zone:r.storefront,version:r.app.versionName,apkPrefix:true});
 }
 // Verify complete APK, manifest identity and publisher signature validity.
 // Only run on production, with the Android build tools supplied on the CI runner.
 if(api!=="direct"){
  const {readdir,access}=await import("node:fs/promises");
  const {join}=await import("node:path");
  const dir=join(process.env.ANDROID_HOME||"/usr/local/lib/android/sdk","build-tools");
  const versions=(await readdir(dir)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
  let tools;
  for(const v of versions){try{await access(join(dir,v,"apksigner"));await access(join(dir,v,"aapt"));tools=join(dir,v);break}catch{}}
  assert.ok(tools,"Android build tools are required for full APK validation");
  process.env.ANDROID_BUILD_TOOLS=tools;process.env.PACKAGE=pkg;process.env.APPGALLERY_API=DEFAULT_API;
  await import("./verify-live-apk.mjs");
 }
}
assert.equal(failed,0,"Catalog regression failures");
