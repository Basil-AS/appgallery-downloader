import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../worker/site-worker.js";
import { ApiError } from "../worker/appgallery.js";

const vk={appId:"C101104117",packageName:"com.vkontakte.android",name:"ВКонтакте"};
const request=path=>new Request("https://example.test"+path);
test("RU interrupted handshake falls back only to a labeled real EU catalog", async()=>{
    const seen=[];
    const worker=createWorker(null,region=>{
        seen.push(region);
        return {
            search:async()=>region==="ru"
                ? Promise.reject(new ApiError("INVALID_RESPONSE","AppGallery interrupted response (client.front2, ru)"))
                : {apps:[vk],storefront:"DE",serverRegion:"eu"},
            lookupPackage:async()=>null,
            details:async()=>({app:vk,url:null,storefront:"DE",serverRegion:"eu"})
        };
    });
    const res=await worker.fetch(request("/api/v1/search?q=%D0%92%D0%9A&region=ru"));
    assert.equal(res.status,200);
    const data=await res.json();
    assert.deepEqual(seen,["ru","eu"]);
    assert.equal(data.requestedRegion,"ru");
    assert.equal(data.requestedStorefront,"RU");
    assert.equal(data.storefront,"DE");
    assert.equal(data.storefrontMatches,false);
    assert.equal(data.lookupRegion,"eu");
    assert.equal(data.fallbackReason,"INVALID_RESPONSE");
    assert.equal(data.apps[0].packageName,"com.vkontakte.android");
});
test("RU successful empty result is not misrepresented as foreign catalog",async()=>{
    const worker=createWorker(null,region=>{
        if(region!=="ru")throw Error("unexpected fallback");
        return {search:async()=>({apps:[],storefront:"RU",serverRegion:"ru"})};
    });
    const res=await worker.fetch(request("/api/v1/search?q=%D0%92%D0%9A&region=ru"));
    assert.equal(res.status,200);
    const data=await res.json();
    assert.deepEqual(data.apps,[]);
    assert.equal(data.lookupRegion,"ru");
    assert.equal(data.fallbackReason,undefined);
});
test("RU rate limit is not bypassed by region fallback",async()=>{
    const worker=createWorker(null,region=>{
        if(region!=="ru")throw Error("unexpected fallback");
        return {search:async()=>{throw new ApiError("RATE_LIMITED","AppGallery rate limit",429)}};
    });
    const res=await worker.fetch(request("/api/v1/search?q=VK&region=ru"));
    assert.equal(res.status,429);
});
test("RU package and ID lookups do not silently change storefront",async()=>{
    const worker=createWorker(null,region=>{
        if(region!=="ru")throw Error("unexpected fallback");
        return {lookupPackage:async()=>null,search:async()=>{throw new ApiError("INVALID_RESPONSE","RU unavailable")},details:async()=>{throw new ApiError("INVALID_RESPONSE","RU unavailable")}};
    });
    const res=await worker.fetch(request("/api/v1/search?q=C101104117&region=ru"));
    assert.equal(res.status,502);
});
