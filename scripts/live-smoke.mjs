import assert from "node:assert/strict";
import { apiRequest, DEFAULT_API, fetchApk, zipPrefix } from "./client.mjs";
const api=process.argv.includes("--direct") ? "direct" : process.env.APPGALLERY_API || DEFAULT_API;
const pkg=process.env.PACKAGE || "com.huawei.smarthome";
try {
    const health=await apiRequest(api,"/api/health"); assert.equal(health.store,"appgallery");
    console.log("Adapter available; querying exact package",pkg);
    const search=await apiRequest(api,"/api/v1/search",{q:pkg}); assert.equal(search.apps.length,1); assert.equal(search.apps[0].packageName,pkg);
    console.log("Search passed",search.apps[0].appId,search.storefront);
    const detail=await apiRequest(api,"/api/v1/details",{id:search.apps[0].appId,package:pkg}); assert.equal(detail.app.packageName,pkg);
    const resolved=await apiRequest(api,"/api/v1/resolve",{id:detail.app.appId,package:pkg}); assert.equal(resolved.app.packageName,pkg); assert.ok(resolved.app.versionName); assert.equal(resolved.delivery.format,"apk"); assert.ok(resolved.delivery.files.length);
    console.log("Details and resolve passed",resolved.app.versionName);
    for(const file of resolved.delivery.files) assert.ok(await zipPrefix(await fetchApk(file.url,"bytes=0-3")),"CDN must return ZIP/APK bytes");
    console.log(JSON.stringify({ok:true,storefront:resolved.storefront,packageName:pkg,version:resolved.app.versionName,files:resolved.delivery.files.length,zipPrefixVerified:true,signatureVerified:false}));
} catch(error) { console.error("Live smoke failed:",error.message); process.exitCode=1; }
