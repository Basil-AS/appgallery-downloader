import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "../worker/appgallery.js";

test("RU interrupted search retries with smaller maxResults instead of expanding response limit",async()=>{
  const seen=[];
  const client=createClient(async(url,init)=>{
    assert.match(String(url),/store-drru/);
    const body=Object.fromEntries(init.body);
    if(body.method==="client.front2")
      return Response.json({sign:"test-sign",serviceZone:"RU"});
    assert.equal(body.method,"client.getTabDetail");
    seen.push(body.maxResults);
    if(body.maxResults==="8")throw new TypeError("RU response stream interrupted");
    return Response.json({rtnCode:0,serviceZone:"RU",layoutData:[{dataList:[{
      appInfo:{appid:"C101104117",package:"com.vkontakte.android",name:"ВКонтакте"}
    }]}]});
  },{region:"ru"});
  const found=await client.search("ВКонтакте");
  assert.deepEqual(seen,["8","4"]);
  assert.equal(found.storefront,"RU");
  assert.equal(found.apps[0].packageName,"com.vkontakte.android");
});
test("AppGallery site uses supplied red icon, included in worker build",()=>{
  const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
  const build=readFileSync(new URL("../scripts/build.mjs",import.meta.url),"utf8");
  assert.ok(html.includes('rel="icon" href="favicon.png?v=20261204-2"'));
  assert.ok(!html.includes('rel="icon" href="favicon.svg'));
  assert.ok(build.includes('"favicon.png"'));
  const png=readFileSync(new URL("../favicon.png",import.meta.url));
  assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
});

test("RU client propagates the overall search cancellation to Huawei fetch",async()=>{
  const controller=new AbortController();
  let requests=0;
  const client=createClient(async(url,init)=>{
    const body=Object.fromEntries(init.body);
    if(body.method==="client.front2")return Response.json({sign:"sign",serviceZone:"RU"});
    requests++;
    return new Promise((_,reject)=>{
      init.signal.addEventListener("abort",()=>reject(new DOMException("aborted","AbortError")),{once:true});
    });
  },{region:"ru",signal:controller.signal});
  const pending=client.search("ВК");
  setTimeout(()=>controller.abort(),40);
  await assert.rejects(pending,{code:"SEARCH_TIMEOUT"});
  assert.equal(requests,1,"do not retry after cancellation");
});
