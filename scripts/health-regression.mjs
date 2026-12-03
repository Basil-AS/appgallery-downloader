import assert from "node:assert/strict";
import { apiRequest,DEFAULT_API,fetchApk,zipPrefix } from "./client.mjs";
const api=process.argv.includes("--production")?DEFAULT_API:"direct";
const pkg="com.huawei.health",region=process.env.APPGALLERY_REGION||"ru";
if(api!=="direct"){
    let deployed=false;
    for(let i=0;i<30;i++){
        try{if((await apiRequest(api,"/api/health")).regionTransport==="request-scoped-v7"){deployed=true;break}}catch{}
        await new Promise(resolve=>setTimeout(resolve,4000));
    }
    assert.ok(deployed,"New Worker revision must be deployed");
}
const result=await apiRequest(api,"/api/v1/search",{q:pkg,region});
assert.equal(result.apps.length,1);const app=result.apps[0];assert.equal(app.packageName,pkg);
assert.equal(result.requestedRegion,region);if(region!=="auto")assert.equal(result.serverRegion,region);
const resolve=await apiRequest(api,"/api/v1/resolve",{package:pkg,region});
assert.equal(resolve.app.packageName,pkg);assert.equal(resolve.app.appId,app.appId);assert.ok(resolve.app.versionName);assert.equal(resolve.requestedRegion,region);if(region!=="auto")assert.equal(resolve.serverRegion,region);
assert.equal(resolve.delivery.format,"apk");assert.equal(resolve.delivery.files.length,1);assert.ok(await zipPrefix(await fetchApk(resolve.delivery.files[0].url,"bytes=0-3")));
console.log(JSON.stringify({ok:true,api:api==="direct"?"direct":"production",region,serverRegion:resolve.serverRegion,storefront:resolve.storefront,packageName:pkg,appId:resolve.app.appId,version:resolve.app.versionName,bytes:resolve.app.size,apkPrefix:true}));
