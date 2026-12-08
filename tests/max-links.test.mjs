import test from "node:test";
import assert from "node:assert/strict";
import {createWorker} from "../worker/site-worker.js";
import {ApiError,createClient} from "../worker/appgallery.js";
import {createAdapter} from "../scripts/batch-core.mjs";
import {parseInput} from "../js/common.js";
const id="C113469599",pkg="ru.oneme.app",link="https://appgallery.huawei.com/#/app/"+id;
const app={appId:id,packageName:pkg,name:"МАКС",versionName:"test",versionCode:1,size:42};
const detail={app,url:"https://appdl.dbankcdn.com/test.apk",storefront:"RU",serverRegion:"ru"};
const request=(worker,path)=>worker.fetch(new Request("https://test.invalid"+path));
test("MAX by name, package and AppGallery link uses live-verified identity rather than text search",async()=>{
 const worker=createWorker(null,region=>{
  assert.equal(region,"ru");return {details:async candidate=>{assert.equal(candidate,id);return detail},lookupPackage:async()=>null,search:async()=>{throw new Error("text search should not be needed")}};
 });
 for(const q of ["МАКС",pkg,id,link]){
  const r=await request(worker,"/api/v1/search?region=ru&q="+encodeURIComponent(q));
  assert.equal(r.status,200);assert.equal((await r.json()).apps[0].packageName,pkg);
 }
 const r=await request(worker,"/api/v1/resolve?region=ru&package="+pkg);assert.equal(r.status,200);
 assert.equal((await r.json()).app.appId,id);
});
test("known listing is not accepted if Huawei returns a different package",async()=>{
 const worker=createWorker(null,()=>({details:async()=>({...detail,app:{...app,packageName:"com.wrong.app"}}),lookupPackage:async()=>null,search:async()=>({apps:[],storefront:"RU"})}));
 const r=await request(worker,"/api/v1/resolve?region=ru&package="+pkg);
 assert.equal(r.status,409);
});
test("auto tries RU first for known Russian listing; explicit RU never falls back to EU",async()=>{
 let calls=[];
 const worker=createWorker(null,region=>({details:async()=>{calls.push(region);if(region==="ru")throw new ApiError("NOT_FOUND","not available",404);return {...detail,storefront:"DE",serverRegion:region}},lookupPackage:async()=>null,search:async()=>({apps:[],storefront:"RU"})}));
 let r=await request(worker,"/api/v1/resolve?region=auto&id="+id);assert.equal(r.status,200);assert.equal((await r.json()).storefront,"DE");assert.deepEqual(calls,["ru","eu"]);
 calls=[];r=await request(worker,"/api/v1/resolve?region=ru&id="+id);assert.equal(r.status,404);assert.deepEqual(calls,["ru"]);
});
test("CLI handles C-ID and hash link, and reports original API error",async()=>{
 const fetcher=async url=>{
  assert.equal(url.searchParams.get("id"),id);return Response.json({ok:true,app,delivery:{files:[{name:pkg+".apk",url:detail.url,size:42}]}});
 };
 const adapter=createAdapter("appgallery",{},[],fetcher);
 assert.equal((await adapter.resolve(link)).app.appId,id);
 assert.equal((await adapter.details(id)).packageName,pkg);
 await assert.rejects(adapter.resolve("https://appgallery.huawei.com.evil.test/app/"+id),/Untrusted/);
 const broken=createAdapter("appgallery",{},[],async()=>Response.json({ok:false,error:{code:"NOT_FOUND",message:"Exact package not found"}},{status:404}));
 await assert.rejects(broken.resolve(id),/NOT_FOUND: Exact package not found/);
 assert.deepEqual(parseInput(link),{kind:"id",value:id});
 assert.deepEqual(parseInput("https://appgallery.huawei.com/app/detail?id="+pkg),{kind:"package",value:pkg});
});

test("RU text-search stall does not prevent EU candidate discovery and RU verification",async()=>{
 const query="Example";
 const candidate={appId:"C42",packageName:"org.example.app",name:"Example"};
 const verified={...candidate,versionName:"1.0"};
 const worker=createWorker(null,(region,opts)=>({
   search:async()=>region==="eu"?{apps:[candidate],storefront:"DE",serverRegion:"eu"}:new Promise((resolve,reject)=>opts.signal.addEventListener("abort",()=>reject(new ApiError("SEARCH_TIMEOUT","stalled",504)),{once:true})),
   details:async()=>({app:verified,storefront:"RU",serverRegion:"ru",url:detail.url})
 }),{textSearchTimeoutMs:150});
 const r=await request(worker,"/api/v1/search?region=ru&q="+query);
 assert.equal(r.status,200);const d=await r.json();assert.equal(d.storefront,"RU");assert.equal(d.apps[0].appId,"C42");assert.equal(d.verifiedRegion,"ru");
});

test("exact search and resolve return 504 before a stalled upstream exceeds the request budget",async()=>{
 const worker=createWorker(null,(region,opts)=>({
   details:()=>new Promise(()=>{}),
   lookupPackage:()=>new Promise(()=>{}),
   search:()=>new Promise(()=>{})
 }),{exactTimeoutMs:40});
 for(const path of ["/api/v1/search?region=ru&q=C113469599","/api/v1/search?region=ru&q=ru.oneme.app","/api/v1/details?region=ru&id=C113469599","/api/v1/resolve?region=ru&id=C113469599"]){
  const before=Date.now(),r=await request(worker,path);
  assert.equal(r.status,504);assert.ok(Date.now()-before<1000);
  assert.equal(r.headers.get("X-AppGallery-Revision"),"ru-search-v3");
 }
});

test("Huawei body that stalls after HTTP 200 is aborted even if stream cancellation hangs",async()=>{
 const ctrl=new AbortController();
 const client=createClient(async()=>new Response(new ReadableStream({
   start(c){c.enqueue(new TextEncoder().encode('{"rtnCode":'));},
   cancel(){return new Promise(()=>{});}
 }),{status:200}),{region:"ru",signal:ctrl.signal});
 const timer=setTimeout(()=>ctrl.abort(new Error("deadline")),30);
 try{
  const start=Date.now();
  await assert.rejects(client.details("C113469599"),{code:"SEARCH_TIMEOUT"});
  assert.ok(Date.now()-start<1000);
 }finally{clearTimeout(timer);}
});
