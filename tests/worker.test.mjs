import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInput } from "../js/common.js";
import { createClient, isTrustedApkUrl, parseSearch, parseDetails, ApiError } from "../worker/appgallery.js";
import { createWorker } from "../worker/site-worker.js";
import { zipPrefix } from "../scripts/client.mjs";
const id = "C10406921", pkg = "com.huawei.smarthome";
const cdn = "https://appdlc-dre.hispace.dbankcloud.cn/dl/appdl/application/apk/a/example.apk?trackId=0";
const info = { appid: id, package: pkg, name: "AI Life", versionName: "1.2.3", versionCode: "123", size: "1024", url: cdn };
const fixture = { rtnCode: 0, layoutData: [{ dataList: [{ appInfo: info }, { appInfo: info }, { appInfo: { appid: "C2", name: "Other", package: "org.example.other" } }] }] };
const details = parseDetails({ detailInfo: [info] }, id);
const mockZip=()=>{const b=new Uint8Array(30);b.set([80,75,3,4,10,20,30,40]);b.set([80,75,5,6],8);return b};
const downloadClient=bytes=>({...mockClient,details:async()=>({...details,app:{...details.app,size:bytes.length}})});
const mockClient = { search: async () => ({ apps: parseSearch(fixture), storefront: "RU" }), details: async () => ({ ...details, storefront: "RU" }), lookupPackage: async () => id };
const call = (worker, path, init) => worker.fetch(new Request(`https://appgallery.example${path}`, init), {});
test("parse query, C-ID, links and strict prefix", () => {
    assert.deepEqual(parseInput(pkg), { kind: "package", value: pkg });
    assert.deepEqual(parseInput("com.huawei."), { kind: "prefix", value: "com.huawei." });
    assert.deepEqual(parseInput("https://appgallery.huawei.com/#/app/C10406921?pkgName=x"), { kind: "id", value: id });
    assert.equal(parseInput("https://appgallery.cloud.huawei.com/appDetail?pkgName=" + pkg).value, pkg);
    assert.equal(parseInput("AI Life").kind, "name");
    for (const q of ["", "foo|bar", "https://evil.example/app/C1", "https://appgallery.huawei.com.evil.example/app/C1"]) assert.throws(() => parseInput(q));
});
test("only Huawei HTTPS APK links, no deceptive host or HAP", () => {
    assert.equal(isTrustedApkUrl(cdn), true);
    for (const url of ["http://dbankcloud.com/a.apk", "https://dbankcloud.com.evil.test/a.apk", "https://u@dbankcloud.com/a.apk", "https://dbankcloud.com:8443/a.apk", "https://dbankcloud.com/a.hap", "https://example.com/a.apk"]) assert.equal(isTrustedApkUrl(url), false);
});
test("normalize and deduplicate search; reject malformed details", () => {
    assert.equal(parseSearch(fixture).length, 2);
    assert.throws(() => parseSearch({}));
    assert.equal(details.app.packageName, pkg);
    assert.equal(details.app.versionCode, 123);
    assert.equal(parseDetails({ detailInfo: [{ ...info, url: "https://evil.test/a.apk" }] }, id).url, null);
    assert.throws(() => parseDetails({ detailInfo: [{ ...info, appid: "C2" }] }, id));
    assert.throws(() => parseDetails({ detailInfo: [] }, id), { code: "NOT_FOUND" });
});
test("handshake coalescing, discovered region, session reuse and retry with regional sign", async () => {
    const calls = []; let searches = 0;
    const client = createClient(async (url, options) => {
        const body = Object.fromEntries(options.body); calls.push({ url: String(url), body });
        assert.equal(options.redirect, "manual");
        if (body.method === "client.front2") return Response.json({ sign: "fake-sign", serviceZone: "RU" });
        if (body.method === "client.getTabDetail") { searches++; return Response.json(searches === 3 ? { rtnCode: 1 } : fixture); }
        return Response.json({ rtnCode: 0, detailInfo: [info] });
    });
    const [a,b] = await Promise.all([client.search("AI Life"), client.search(pkg)]);
    assert.equal(a.storefront, "RU"); assert.equal(b.apps.length, 2);
    assert.equal(calls.filter(x => x.body.method === "client.front2").length, 1);
    assert.match(calls[1].url, /store-drru/);
    assert.equal(calls[0].body.deviceId.length, 64);
    assert.equal(calls[1].body.deviceId, calls[0].body.deviceId);
    await client.search(pkg);
    const fronts=calls.filter(x=>x.body.method==="client.front2");
    assert.equal(fronts.length,3);
    assert.match(fronts[2].url,/store-drru/);
    assert.equal(fronts[2].body.needServiceZone,"0");
    assert.notEqual(fronts[0].body.deviceId,fronts[2].body.deviceId);
    assert.equal((await client.details(id)).app.packageName,pkg);
});
test("package lookup accepts official redirect and hidden input", async () => {
    for (const reply of [new Response(null,{status:302, headers: { Location: `https://appgallery.huawei.com/app/${id}?pkgName=${pkg}` } }), new Response(`<input type="hidden" value="https://appgallery.huawei.com/app/${id}?pkgName=${pkg}" id="redirectUrl">`)]) {
        const client = createClient(async () => reply); assert.equal(await client.lookupPackage(pkg), id);
    }
});
test("API exact search, prefix filter, details and delivery", async () => {
    const worker = createWorker(mockClient);
    const health = await (await call(worker, "/api/health")).json();
    assert.equal(health.upstreamChecked, false);
    const search = await (await call(worker, "/api/v1/search?q=com.huawei.")).json();
    assert.equal(search.apps.length, 1); assert.equal(search.complete, false);
    const exact = await (await call(worker, `/api/v1/search?q=${pkg}`)).json(); assert.equal(exact.apps[0].packageName, pkg);
    const detail = await (await call(worker, `/api/v1/details?id=${id}`)).json(); assert.equal(detail.downloadAvailable, true);
    const result = await (await call(worker, `/api/v1/resolve?package=${pkg}`)).json(); assert.equal(result.delivery.files[0].url, cdn); assert.equal(result.delivery.abi, null); assert.equal(result.delivery.verified, false);
});
test("API rejects bad inputs, origins, methods, unknown routes, mismatch", async () => {
    const worker = createWorker(mockClient);
    for (const [path, status] of [["/api/v1/resolve",400],["/api/v1/details?id=bad",400],[`/api/v1/resolve?id=${id}&package=org.wrong.app`,409],["/api/download?url=https://evil.test",404],["/api/v1/search?q=foo%7Cbar",400]]) assert.equal((await call(worker,path)).status,status);
    assert.equal((await call(worker,"/api/health",{method:"POST"})).status,405);
    assert.equal((await call(worker,"/api/health",{headers:{Origin:"https://evil.test"}})).status,403);
    const preflight = await call(worker,"/api/v1/search",{method:"OPTIONS",headers:{Origin:"https://basil-as.github.io"}});
    assert.equal(preflight.status,204); assert.equal(preflight.headers.get("access-control-allow-origin"),"https://basil-as.github.io");
});
test("unavailable delivery does not fabricate a URL or version", async () => {
    const worker = createWorker({ ...mockClient, details: async () => ({ ...details, url: null, storefront: "RU" }) });
    const response = await call(worker, `/api/v1/resolve?id=${id}`);
    assert.equal(response.status,422); assert.equal((await response.json()).error.code,"DELIVERY_UNAVAILABLE");
});
test("rate limit and upstream errors remain distinguishable", async () => {
    const worker = createWorker({ ...mockClient, search: async () => { throw new ApiError("RATE_LIMITED", "limit", 429); } });
    assert.equal((await call(worker,"/api/v1/search?q=AI%20Life")).status,429);
    const limited = await createWorker(mockClient).fetch(new Request("https://example.test/api/v1/search?q=x"),{API_RATE_LIMITER:{limit: async()=>({success:false})}});
    assert.equal(limited.status,429);
});
test("APK smoke checks actual bytes and rejects HTML",async()=>{
    assert.equal(await zipPrefix(new Response(new Uint8Array([0x50,0x4b,3,4,0]))),true);
    assert.equal(await zipPrefix(new Response("<html>error</html>")),false);
    assert.equal(await zipPrefix(new Response(new Uint8Array([0x50,0x4b]))),false);
});

test("package lookup follows same-host intermediate redirect, verifies trusted destination", async () => {
    const calls=[];
    const client=createClient(async(url,init)=>{
        calls.push(String(url)); assert.equal(init.redirect,"manual");
        if(calls.length===1)return new Response(null,{status:302,headers:{Location:"/appDetail/intermediate"}});
        return new Response(`<input type="hidden" value="https://appgallery.huawei.com/app/${id}?pkgName=${pkg}" id="redirectUrl">`);
    });
    assert.equal(await client.lookupPackage(pkg),id);
    assert.equal(calls.length,2);
    assert.equal(new URL(calls[0]).searchParams.get("callType"),"AGDLINK");
    let count=0;
    const unsafe=createClient(async()=>{count++;return new Response(null,{status:302,headers:{Location:"https://evil.example/app/C1"}})});
    assert.equal(await unsafe.lookupPackage(pkg),null);assert.equal(count,1);
});
test("search maps actual Huawei summary field names",()=>{
    const r=parseSearch({layoutData:[{dataList:[{appid:id,name:"AI Life",package:pkg,appVersionName:"17.0.4.316",intro:"Public description"}]}]});
    assert.equal(r[0].versionName,"17.0.4.316");assert.equal(r[0].description,"Public description");
});

test("Huawei dbankcdn delivery redirect hostname is trusted, deceptive suffix is not",()=>{
    assert.equal(isTrustedApkUrl("https://appdl-11-drcn.dbankcdn.com/dl/example.apk"),true);
    assert.equal(isTrustedApkUrl("https://appdl-11-drcn.dbankcdn.com.evil.test/dl/example.apk"),false);
});
test("official same-URL redirect can establish anonymous host-only cookies", async()=>{
    const calls=[];
    const client=createClient(async(url,init)=>{
        calls.push({url:String(url),headers:new Headers(init.headers)});
        if(calls.length===1)return new Response(null,{status:302,headers:{Location:String(url),"Set-Cookie":"session=public-redirect; Path=/; Secure"}});
        assert.equal(calls[1].headers.get("Cookie"),"session=public-redirect");
        return new Response(`<input id="redirectUrl" value="https://appgallery.huawei.com/app/${id}">`);
    });
    assert.equal(await client.lookupPackage(pkg),id);
    assert.equal(calls.length,2);
});
test("package token fallback must confirm an exact matching package",async()=>{
    const queries=[];
    const client={...mockClient,lookupPackage:async()=>null,search:async(q)=>{queries.push(q);return {apps:q==="smarthome"?[details.app]:[],storefront:"US"}}};
    const r=await call(createWorker(client),`/api/v1/resolve?package=${pkg}`);
    assert.equal(r.status,200);assert.deepEqual(queries,[pkg,"smarthome"]);
    assert.equal((await r.json()).app.packageName,pkg);
});

test("regional server choice is isolated from effective storefront and other sessions",async()=>{
    const calls=[];
    const fetcher=async(url,init)=>{
        const body=Object.fromEntries(init.body);calls.push({host:new URL(url).hostname,body});
        if(body.method==="client.front2")return Response.json({sign:"fixture-"+body.deviceId,serviceZone:new URL(url).hostname.includes("drcn")?"CN":"US"});
        if(body.method==="client.getTabDetail")return Response.json(fixture);
        return Response.json({rtnCode:0,detailInfo:[info]});
    };
    const worker=createWorker(createClient(fetcher),region=>createClient(fetcher,{region}));
    const ru=await (await call(worker,`/api/v1/resolve?id=${id}&region=ru`)).json();
    const cn=await (await call(worker,`/api/v1/resolve?id=${id}&region=cn`)).json();
    assert.equal(ru.requestedRegion,"ru");assert.equal(ru.serverRegion,"ru");assert.equal(ru.storefront,"US");
    assert.equal(cn.requestedRegion,"cn");assert.equal(cn.serverRegion,"cn");assert.equal(cn.storefront,"CN");
    const fronts=calls.filter(c=>c.body.method==="client.front2");assert.equal(fronts.length,2);
    assert.match(fronts[0].host,/drru/);assert.match(fronts[1].host,/drcn/);
    assert.notEqual(fronts[0].body.deviceId,fronts[1].body.deviceId);
    assert.equal(fronts[1].body.locale,"zh_CN");
    await call(worker,`/api/v1/details?id=${id}&region=ru`);
    assert.equal(calls.filter(c=>c.body.method==="client.front2").length,3);
    assert.equal(calls.at(-1).host,fronts[0].host);
    assert.equal((await call(worker,"/api/v1/search?q=AI%20Life&region=https://evil.example")).status,400);
    assert.equal((await call(worker,"/api/v1/search?q=AI%20Life&region=__proto__")).status,400);
});

test("each production request owns its regional client, including concurrent invocations",async()=>{
    const seen=[],worker=createWorker(null,region=>{
        const state={region,requests:0};seen.push(state);
        return {...mockClient,search:async()=>{state.requests++;await Promise.resolve();return {...(await mockClient.search()),serverRegion:region,storefront:region==="cn"?"CN":"US"}}};
    });
    const regions=["auto","eu","ru","cn","asia","ru","cn"];
    const responses=await Promise.all(regions.map(region=>call(worker,"/api/v1/search?q=AI%20Life&region="+region)));
    for(let i=0;i<regions.length;i++){assert.equal(responses[i].status,200);const data=await responses[i].json();assert.equal(data.requestedRegion,regions[i]);assert.equal(data.serverRegion,regions[i]);}
    assert.deepEqual(seen.map(s=>s.region),regions);assert.ok(seen.every(s=>s.requests===1));
});
test("browser download streams exact APK bytes with attachment and validates identity/version",async()=>{
    const bytes=mockZip();
    let calls=0;
    const worker=createWorker(downloadClient(bytes),undefined,async(url)=>{calls++;assert.equal(url,cdn);return new Response(bytes)});
    const query="/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3&versionCode=123";
    const r=await call(worker,query);
    assert.equal(r.status,200);assert.match(r.headers.get("content-disposition"),/attachment; filename="com\.huawei\.smarthome-1\.2\.3-123\.apk"/);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes);
    assert.equal((await call(worker,query.replace("1.2.3","1.2.4"))).status,409);
    assert.equal((await call(worker,query.replace(pkg,"com.other.app"))).status,409);
    assert.equal(calls,1);
});
test("download rejects HTML and off-domain redirects before publishing bytes",async()=>{
    const query="/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3";
    const html=createWorker(mockClient,undefined,async()=>new Response("<html>error</html>"));
    assert.equal((await call(html,query)).status,502);
    let count=0;const unsafe=createWorker(mockClient,undefined,async()=>{count++;return new Response(null,{status:302,headers:{Location:"https://evil.example/a.apk"}})});
    assert.equal((await call(unsafe,query)).status,502);assert.equal(count,1);
});

test("Huawei Russian CDN redirect is allowed; deceptive suffix and HTTP are not",async()=>{
    const regional="https://appdl-drcn.dbankcdn.ru/dl/example.apk";
    assert.equal(isTrustedApkUrl(regional),true);
    assert.equal(isTrustedApkUrl("https://dbankcdn.ru.evil.example/a.apk"),false);
    assert.equal(isTrustedApkUrl("http://appdl-drcn.dbankcdn.ru/a.apk"),false);
    const bytes=mockZip();
    const calls=[];
    const worker=createWorker(downloadClient(bytes),undefined,async(url)=>{calls.push(url);return calls.length===1?new Response(null,{status:302,headers:{Location:regional}}):new Response(bytes)});
    const result=await call(worker,"/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3");
    assert.equal(result.status,200);assert.deepEqual(new Uint8Array(await result.arrayBuffer()),bytes);assert.deepEqual(calls,[cdn,regional]);
});

test("truncated APK stream errors instead of completing a corrupt attachment",async()=>{
    const bytes=mockZip(),worker=createWorker(downloadClient(bytes),undefined,async()=>new Response(bytes.subarray(0,10)));
    const r=await call(worker,"/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3");
    assert.equal(r.status,200);
    await assert.rejects(r.arrayBuffer());
});
