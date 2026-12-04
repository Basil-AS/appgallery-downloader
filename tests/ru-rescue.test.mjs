import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../worker/site-worker.js";
import { ApiError } from "../worker/appgallery.js";

const vk={appId:"C101104117",packageName:"com.vkontakte.android",name:"ВКонтакте: музыка, видео, чаты",versionName:"10.0"};
const unrelated={appId:"C109999999",packageName:"com.example.other",name:"ВКонтакте Подделка"};
const path="/api/v1/search?q="+encodeURIComponent("ВКонтакте")+"&region=ru";

test("RU text-search outage falls back to EU discovery but RU-verified cards only",async()=>{
  let euSearches=0,ruDetails=0;
  const worker=createWorker(null,region=>{
    if(region==="eu") return {search:async()=>{euSearches++;return {apps:[vk,unrelated],storefront:"DE",serverRegion:"eu"};}};
    assert.equal(region,"ru");
    return {
      search:async()=>{throw new ApiError("INVALID_RESPONSE","interrupted Russian upstream");},
      lookupPackage:async()=>null,
      details:async id=>{
        ruDetails++;
        if(id===vk.appId)return {app:vk,storefront:"RU",serverRegion:"ru"};
        return {app:unrelated,storefront:"DE",serverRegion:"ru"};
      }
    };
  });
  const result=await worker.fetch(new Request("https://example.test"+path));
  assert.equal(result.status,200);
  const data=await result.json();
  assert.equal(data.requestedRegion,"ru");
  assert.equal(data.storefront,"RU");
  assert.equal(data.discoveryRegion,"eu");
  assert.equal(data.verifiedRegion,"ru");
  assert.equal(data.degraded,true);
  assert.deepEqual(data.apps,[vk]);
  assert.equal(euSearches,1);
  assert.equal(ruDetails,2);
});
test("RU rescue must not mislabel EU-only apps as RU",async()=>{
  const worker=createWorker(null,region=>region==="eu"?
    {search:async()=>({apps:[vk],storefront:"DE",serverRegion:"eu"})}:
    {search:async()=>{throw new ApiError("INVALID_RESPONSE","unavailable");},
     lookupPackage:async()=>null,
     details:async()=>({app:vk,storefront:"DE",serverRegion:"ru"})});
  const response=await worker.fetch(new Request("https://example.test"+path));
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.requestedRegion,"ru");
  assert.equal(data.storefront,"DE");
  assert.equal(data.storefrontMatches,false);
  assert.equal(data.discoveryRegion,"eu");
  assert.equal(data.verifiedRegion,null);
  assert.equal(data.fallbackRegion,"eu");
  assert.equal(data.degraded,true);
  assert.deepEqual(data.apps,[vk]);
});
test("RU direct healthy text search does not call EU discovery",async()=>{
  let eu=0;
  const worker=createWorker(null,region=>region==="eu"?
    {search:async()=>{eu++;throw Error("unexpected EU search");}}:
    {search:async()=>({apps:[vk],storefront:"RU",serverRegion:"ru"}),
     lookupPackage:async()=>vk.appId,
     details:async()=>({app:vk,storefront:"RU",serverRegion:"ru"})});
  const response=await worker.fetch(new Request("https://example.test"+path));
  assert.equal(response.status,200);
  assert.equal((await response.json()).apps[0].packageName,vk.packageName);
  assert.equal(eu,0);
});

test("RU rescue retains error if EU discovery has no matching apps",async()=>{
  const worker=createWorker(null,region=>region==="eu"?
    {search:async()=>({apps:[],storefront:"DE",serverRegion:"eu"})}:
    {search:async()=>{throw new ApiError("INVALID_RESPONSE","RU interrupted");},
     lookupPackage:async()=>null,
     details:async()=>{throw new Error("No details should be requested");}});
  const response=await worker.fetch(new Request("https://example.test"+path));
  assert.equal(response.status,502);
  assert.equal((await response.json()).error.code,"INVALID_RESPONSE");
});

test("RU VK alias searches the primary app name after unrelated short-name matches",async()=>{
  const queries=[];
  const related={appId:"C112345678",packageName:"com.vk.vkvideo",name:"VK Видео"};
  const worker=createWorker(null,region=>{
    assert.equal(region,"ru");
    return {search:async q=>{
      queries.push(q);
      return {apps:q==="VK"?[related]:[vk],storefront:"RU",serverRegion:"ru"};
    }};
  });
  const result=await worker.fetch(new Request("https://example.test/api/v1/search?q=VK&region=ru"));
  assert.equal(result.status,200);
  const data=await result.json();
  assert.equal(data.storefront,"RU");
  assert.equal(data.apps[0].packageName,"com.vkontakte.android");
  assert.deepEqual(queries,["VK","ВКонтакте"]);
});
