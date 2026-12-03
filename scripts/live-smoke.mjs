import assert from "node:assert/strict";
import { apiRequest, DEFAULT_API, fetchApk, zipPrefix } from "./client.mjs";
const api=process.argv.includes("--direct") ? "direct" : process.env.APPGALLERY_API || DEFAULT_API;
const pkg=process.env.PACKAGE || "com.huawei.smarthome";
const region=process.env.APPGALLERY_REGION || "auto";
const byName=process.argv.includes("--by-name");
const name=process.env.APP_NAME || "AI Life";
try {
    const health=await apiRequest(api,"/api/health"); assert.equal(health.store,"appgallery");
    console.log("Adapter available; querying",byName?name:pkg);
    const search=await apiRequest(api,"/api/v1/search",{q:byName?name:pkg,region});
    const matches=search.apps.filter(a=>a.packageName===pkg); assert.equal(matches.length,1,"Expected exact package in search response");
    console.log("Search passed",matches[0].appId,search.storefront);
    const detail=await apiRequest(api,"/api/v1/details",{id:matches[0].appId,package:pkg,region}); assert.equal(detail.app.packageName,pkg);
    const resolved=await apiRequest(api,"/api/v1/resolve",{id:detail.app.appId,package:pkg,region}); assert.equal(resolved.app.packageName,pkg); assert.ok(resolved.app.versionName); assert.equal(resolved.delivery.format,"apk"); assert.ok(resolved.delivery.files.length);
    if(region!=="auto"){assert.equal(resolved.serverRegion,region);assert.equal(resolved.requestedRegion,region);}
    console.log("Details and resolve passed",resolved.app.versionName);
    for(const file of resolved.delivery.files) assert.ok(await zipPrefix(await fetchApk(file.url,"bytes=0-3")),"CDN must return ZIP/APK bytes");
    if(api!=="direct"&&health.browserDownload){
        const url=new URL("/api/v1/download",api);
        for(const [k,v] of Object.entries({id:resolved.app.appId,package:pkg,version:resolved.app.versionName,versionCode:resolved.app.versionCode,region}))if(v!=null)url.searchParams.set(k,String(v));
        const response=await fetch(url,{headers:{Origin:"https://basil-as.github.io"},signal:AbortSignal.timeout(90000)});
        assert.equal(response.status,200,"Browser attachment endpoint");
        assert.match(response.headers.get("content-disposition")||"",/attachment; filename=/);
        assert.equal(response.headers.get("access-control-allow-origin"),"https://basil-as.github.io");
        assert.ok(await zipPrefix(response),"Browser attachment must contain APK bytes");
    }
    console.log(JSON.stringify({ok:true,requestedRegion:resolved.requestedRegion,serverRegion:resolved.serverRegion,storefront:resolved.storefront,packageName:pkg,version:resolved.app.versionName,files:resolved.delivery.files.length,zipPrefixVerified:true,signatureVerified:false}));
} catch(error) { console.error("Live smoke failed:",error.message); process.exitCode=1; }
