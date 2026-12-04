import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInput } from "../js/common.js";
import { createClient, isTrustedApkUrl, parseSearch, parseDetails, ApiError } from "../worker/appgallery.js";
import { createWorker } from "../worker/site-worker.js";
import { rankRelevant, relevance } from "../worker/search-relevance.js";
import { zipPrefix } from "../scripts/client.mjs";
const id = "C10406921", pkg = "com.huawei.smarthome";
const cdn = "https://appdlc-dre.hispace.dbankcloud.cn/dl/appdl/application/apk/a/example.apk?trackId=0";
const info = { appid: id, package: pkg, name: "AI Life", versionName: "1.2.3", versionCode: "123", size: "1024", url: cdn };
const fixture = { rtnCode: 0, layoutData: [{ dataList: [{ appInfo: info }, { appInfo: info }, { appInfo: { appid: "C2", name: "Other", package: "org.example.other" } }] }] };
const details = parseDetails({ detailInfo: [info] }, id);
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
test("browser download redirects to freshly resolved official CDN, pinned package and version",async()=>{
    const worker=createWorker(mockClient);
    const query="/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3&versionCode=123";
    const r=await call(worker,query);
    assert.equal(r.status,302);assert.equal(r.headers.get("location"),cdn);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal((await call(worker,query.replace("1.2.3","1.2.4"))).status,409);
    assert.equal((await call(worker,query.replace(pkg,"com.other.app"))).status,409);
    assert.equal((await call(worker,query.replace("&version=1.2.3",""))).status,400);
});
test("browser redirect accepts Huawei RU CDN, rejects foreign destinations",async()=>{
    const regional="https://appdl-drcn.dbankcdn.ru/dl/example.apk";
    assert.equal(isTrustedApkUrl(regional),true);
    assert.equal(isTrustedApkUrl("https://dbankcdn.ru.evil.example/a.apk"),false);
    assert.equal(isTrustedApkUrl("http://appdl-drcn.dbankcdn.ru/a.apk"),false);
    const query="/api/v1/download?id="+id+"&package="+pkg+"&version=1.2.3";
    const good=createWorker({...mockClient,details:async()=>({...details,url:regional})});
    assert.equal((await call(good,query)).headers.get("location"),regional);
    const bad=createWorker({...mockClient,details:async()=>({...details,url:"https://evil.example/a.apk"})});
    assert.equal((await call(bad,query)).status,502);
});

test("transient Huawei connection failure retries on the same selected server",async()=>{
    let calls=0;
    const client=createClient(async(url,init)=>{
        calls++;assert.match(String(url),/store-drcn/);
        if(calls===1)throw new TypeError("transient connection");
        const body=Object.fromEntries(init.body);
        return Response.json(body.method==="client.front2"?{sign:"fixture",serviceZone:"CN"}:fixture);
    },{region:"cn"});
    const result=await client.search("AI Life");assert.equal(result.serverRegion,"cn");assert.equal(result.storefront,"CN");assert.equal(calls,3);
});

test("exact package is confirmed through official package link without depending on regional text search",async()=>{
    const healthId="C10414141",healthPkg="com.huawei.health",regions=["ru","cn","asia","eu","auto"];
    const trace=[];
    const worker=createWorker(null,region=>({
        lookupPackage:async q=>{assert.equal(q,healthPkg);trace.push([region,"link"]);return healthId},
        search:async()=>{throw new Error("Text search must not be used when official lookup works")},
        details:async id=>{assert.equal(id,healthId);trace.push([region,"details"]);return {app:{appId:id,packageName:healthPkg,versionName:"17.0.10.330",versionCode:123,size:289312394},url:cdn,storefront:region==="cn"?"CN":"US",serverRegion:region}}
    }));
    for(const region of regions){
        for(const [path,key]of [["/api/v1/search?q=","apps"],["/api/v1/details?package=","app"],["/api/v1/resolve?package=","app"]]){
            const r=await call(worker,path+healthPkg+"&region="+region);assert.equal(r.status,200);const d=await r.json();assert.equal((key==="apps"?d.apps[0]:d.app).packageName,healthPkg);assert.equal(d.requestedRegion,region);assert.equal(d.storefront,region==="cn"?"CN":"US");
        }
    }
    assert.equal(trace.length,30);
});
test("official package link is only a candidate, not permission to return a different app",async()=>{
    const client={...mockClient,lookupPackage:async()=>"C999",details:async candidate=>candidate==="C999"?{...details,app:{...details.app,packageName:"org.wrong.app"}}:details};
    const r=await call(createWorker(client),"/api/v1/resolve?package="+pkg);assert.equal(r.status,200);assert.equal((await r.json()).app.packageName,pkg);
    const wrong={...client,search:async()=>({apps:[]})};
    assert.equal((await call(createWorker(wrong),"/api/v1/search?q="+pkg)).status,409);
});
test("exact lookup falls back after invalid full-package search, but does not hide upstream errors or rate limits",async()=>{
    const broken={...mockClient,lookupPackage:async()=>null,search:async q=>{if(q===pkg)throw new ApiError("INVALID_RESPONSE","bad JSON");return {apps:[details.app]}}};
    assert.equal((await call(createWorker(broken),"/api/v1/search?q="+pkg)).status,200);
    const down={...broken,search:async()=>{throw new ApiError("INVALID_RESPONSE","bad JSON")}};
    const r=await call(createWorker(down),"/api/v1/search?q="+pkg);assert.equal(r.status,502);assert.equal((await r.json()).error.code,"INVALID_RESPONSE");
    const limited={...broken,search:async()=>{throw new ApiError("RATE_LIMITED","limit",429)}};
    assert.equal((await call(createWorker(limited),"/api/v1/search?q="+pkg)).status,429);
});
test("invalid JSON retries once on the selected regional host, without relaxing the byte limit",async()=>{
    for(const response of ["<html>temporary error</html>","", '{"rtnCode":', "[]"]){
        let requests=0;
        const c=createClient(async(url,init)=>{
            assert.match(String(url),/store-drru/);assert.equal(init.headers["Accept-Encoding"],"identity");
            const method=init.body.get("method");
            if(method==="client.front2")return Response.json({sign:"fixture",serviceZone:"US"});
            requests++;return requests===1?new Response(response):Response.json(fixture);
        },{region:"ru"});
        const result=await c.search(pkg);assert.equal(result.serverRegion,"ru");assert.equal(result.storefront,"US");assert.equal(requests,2);
    }
    let count=0;
    const oversized=createClient(async()=>{count++;return new Response(" ".repeat(2*1024*1024+1))},{region:"ru"});
    await assert.rejects(oversized.search(pkg),{code:"RESPONSE_TOO_LARGE"});assert.ok(count >= 1 && count <= 2, "oversize response must fail with bounded retries");
    const malformed=createClient(async()=>new Response("<html>error</html>"),{region:"ru"});
    await assert.rejects(malformed.search(pkg),{code:"INVALID_RESPONSE",message:/HTML instead of JSON.*client.front2.*ru/});
});

test("exact search returns confirmed delivery availability without another details request",async()=>{
    let calls=0;
    const client={...mockClient,details:async()=>{calls++;return details}};
    const r=await call(createWorker(client),"/api/v1/search?q="+pkg);
    assert.equal(r.status,200);const d=await r.json();assert.equal(d.apps[0].packageName,pkg);assert.equal(d.downloadAvailable,true);assert.equal(calls,1);
});

test("RU, EU and Asia supply mobile country and network to handshake and subsequent requests; actual serviceZone is not fabricated",async()=>{
    for(const [region,mcc,mnc,zone]of [["ru","250","01","RU"],["eu","262","01","DE"],["asia","525","01","SG"]]){
        const calls=[];
        const c=createClient(async(url,init)=>{
            const b=Object.fromEntries(init.body);calls.push(b);
            assert.equal(b.mcc,mcc);assert.equal(b.mnc,mnc);
            if(b.method==="client.front2")return Response.json({sign:"fixture",serviceZone:zone});
            if(b.method==="client.getTabDetail")return Response.json(fixture);
            return Response.json({rtnCode:0,detailInfo:[info]});
        },{region});
        assert.equal((await c.search("AI Life")).storefront,zone);
        assert.equal((await c.details(id)).storefront,zone);
        assert.equal(calls.length,3);
    }
    const worker=createWorker(null,()=>({...mockClient,search:async()=>({apps:[details.app],storefront:"US",serverRegion:"ru"})}));
    const data=await (await call(worker,"/api/v1/search?q=AI%20Life&region=ru")).json();
    assert.equal(data.requestedStorefront,"RU");assert.equal(data.storefront,"US");assert.equal(data.storefrontMatches,false);
});
test("reject unrelated search recommendations, rank actual Cyrillic and Latin names and package tokens",()=>{
    const apps=[
        {appId:"C1",name:"VKIDGO",packageName:"com.iplayabc.vkidgo",description:"VK"},
        {appId:"C2",name:"好看视频",packageName:"com.baidu.haokan",description:"ВКонтакте"},
        {appId:"C3",name:"ВКонтакте: музыка, видео, чаты",packageName:"com.vkontakte.android"},
        {appId:"C4",name:"VK Видео",packageName:"com.vk.vkvideo"},
        {appId:"C5",name:"Яндекс Карты",packageName:"ru.yandex.yandexmaps"},
        {appId:"C6",name:"2ГИС",packageName:"ru.dublgis.dgismobile"},
        {appId:"C7",name:"Telegram",packageName:"org.telegram.messenger"},
        {appId:"C8",name:"AI Life",packageName:"com.huawei.smarthome"},
        {appId:"C9",name:"Life",packageName:"com.other.life"}
    ];
    for(const q of ["VK","ВК","ВКонтакте"])assert.deepEqual(new Set(rankRelevant(apps,q).map(a=>a.appId)),new Set(["C3","C4"]));
    for(const q of ["Яндекс","Yandex"])assert.deepEqual(rankRelevant(apps,q).map(a=>a.appId),["C5"]);
    for(const q of ["2ГИС","2GIS"])assert.deepEqual(rankRelevant(apps,q).map(a=>a.appId),["C6"]);
    assert.deepEqual(rankRelevant(apps,"Telegram").map(a=>a.appId),["C7"]);
    assert.deepEqual(rankRelevant(apps,"AI Life").map(a=>a.appId),["C8"]);
    assert.equal(relevance(apps[1],"ВКонтакте"),0);
});
test("name lookup tries an alternate spelling only when upstream returns no relevant apps",async()=>{
    const calls=[],vk={appId:"C101104117",name:"ВКонтакте",packageName:"com.vkontakte.android"};
    const worker=createWorker({...mockClient,search:async q=>{calls.push(q);return {storefront:"RU",apps:q==="ВКонтакте"?[vk]:[{appId:"C1",name:"VKIDGO",packageName:"com.iplayabc.vkidgo"}]}}});
    const result=await (await call(worker,"/api/v1/search?q=VK")).json();
    assert.deepEqual(calls,["VK","ВКонтакте"]);
    assert.deepEqual(result.apps,[vk]);
});

test("VK primary app is recovered even when short query returns related apps; exact package uses title hints",async()=>{
    const vk={...details.app,appId:"C101104117",packageName:"com.vkontakte.android",name:"ВКонтакте: музыка, видео, чаты"};
    const other={appId:"C2",packageName:"com.vk.gid",name:"VK Гид"};
    const client={...mockClient,lookupPackage:async()=>null,search:async q=>({storefront:"RU",apps:q==="ВКонтакте"?[vk]:q==="VK"?[other]:[]}),details:async()=>({app:vk,url:cdn,storefront:"RU"})};
    const worker=createWorker(client);
    const name=await (await call(worker,"/api/v1/search?q=VK")).json();
    assert.equal(name.apps[0].packageName,vk.packageName);assert.equal(name.apps.length,2);
    const exact=await (await call(worker,"/api/v1/search?q="+vk.packageName)).json();
    assert.equal(exact.apps[0].packageName,vk.packageName);
});
test("localized title or exact official package identity survives relevance filtering",()=>{
    assert.equal(rankRelevant([{appId:"C123",name:"华为智慧生活",packageName:"com.huawei.smarthome"}],"AI Life").length,1);
});
test("Telegram name can fall back to verified exact package when text search returns only unrelated recommendations",async()=>{
    const app={...details.app,appId:"C101184875",name:"Telegram",packageName:"org.telegram.messenger"};
    const client={...mockClient,search:async()=>({apps:[{appId:"C2",name:"Other",packageName:"com.other.app"}],storefront:"RU"}),lookupPackage:async()=>app.appId,details:async()=>({app,url:cdn,storefront:"RU"})};
    const result=await (await call(createWorker(client),"/api/v1/search?q=Telegram")).json();
    assert.deepEqual(result.apps,[app]);
});
