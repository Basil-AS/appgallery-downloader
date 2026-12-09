import test from "node:test";
import assert from "node:assert/strict";
import {createWorker} from "../worker/site-worker.js";
import {ApiError} from "../worker/appgallery.js";
import {packageQueries} from "../worker/search-relevance.js";
const pkg="ru.yandex.weatherplugin",id="C101219645";
const app={appId:id,packageName:pkg,name:"Яндекс.Погода",versionName:"fixture",size:42};
const detail={app,storefront:"RU",serverRegion:"ru",url:"https://appdl.dbankcdn.com/fixture.apk"};
const call=(w,path)=>w.fetch(new Request("https://example.test"+path));
test("Weather search by package, title, ID, details and resolve agree in RU",async()=>{
 const w=createWorker(null,region=>{
  assert.equal(region,"ru");
  return {lookupPackage:async()=>null,search:async q=>({apps:["Яндекс Погода","Yandex Weather"].includes(q)?[app]:[],storefront:"RU",serverRegion:"ru"}),details:async candidate=>{assert.equal(candidate,id);return detail}};
 });
 for(const q of [pkg,id,"Яндекс Погода","Yandex Weather","https://appgallery.huawei.com/#/app/"+id]){
  const r=await call(w,"/api/v1/search?region=ru&q="+encodeURIComponent(q));
  assert.equal(r.status,200);const d=await r.json();assert.equal(d.storefront,"RU");assert.equal(d.apps[0].appId,id);assert.equal(d.apps[0].packageName,pkg);
 }
 for(const endpoint of ["details","resolve"]){
  const r=await call(w,"/api/v1/"+endpoint+"?region=ru&package="+pkg);assert.equal(r.status,200);const d=await r.json();assert.equal(d.app.appId,id);assert.equal(d.app.packageName,pkg);
 }
});
test("Stale observed ID is not a trusted record; exact title discovery recovers it",async()=>{
 const newApp={...app,appId:"C987"};
 const w=createWorker(null,region=>({
  lookupPackage:async()=>null,
  details:async candidate=>candidate===id?{...detail,app:{...app,packageName:"com.wrong.app"}}:{...detail,app:newApp},
  search:async q=>({apps:q==="Яндекс Погода"?[newApp]:[],storefront:"RU",serverRegion:region})
 }));
 const r=await call(w,"/api/v1/search?region=ru&q="+pkg);assert.equal(r.status,200);assert.equal((await r.json()).apps[0].appId,"C987");
});
test("Generic package discovery strips technical suffixes and rejects unrelated candidates",async()=>{
 const generic="com.example.weatherplugin",real={...app,appId:"C1234",packageName:generic};
 const other={...app,appId:"C999",packageName:"com.other.weather"};
 const queries=[];
 const w=createWorker(null,region=>({
  lookupPackage:async()=>null,
  search:async q=>{queries.push(q);return {apps:q==="example weather"?[other,real]:[other],storefront:"RU",serverRegion:region}},
  details:async candidate=>{assert.equal(candidate,real.appId);return {...detail,app:real}}
 }));
 assert.deepEqual(packageQueries(generic),[generic,"weatherplugin","example weather","weather"]);
 const r=await call(w,"/api/v1/search?region=ru&q="+generic);assert.equal(r.status,200);assert.equal((await r.json()).apps[0].packageName,generic);
 assert.deepEqual(queries,[generic,"weatherplugin","example weather"]);
});
test("Generic discovery never accepts a wrong package and honors explicit rate limits",async()=>{
 const generic="com.example.weatherplugin",other={...app,packageName:"com.other.weather"};
 const w=createWorker({lookupPackage:async()=>null,search:async()=>({apps:[other]}),details:async()=>{throw Error("Unrelated results must not be resolved")}});
 assert.equal((await call(w,"/api/v1/search?q="+generic)).status,404);
 let count=0;
 const limited=createWorker({lookupPackage:async()=>null,search:async()=>{count++;throw new ApiError("RATE_LIMITED","limit",429)}});
 assert.equal((await call(limited,"/api/v1/search?q="+generic)).status,429);assert.equal(count,1);
});
