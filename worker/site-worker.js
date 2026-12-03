import { parseInput, APP_ID_RE, PACKAGE_RE, FAMILY_VERSION } from "../js/common.js";
import { ApiError, createClient, REGION_PROFILES, isTrustedApkUrl } from "./appgallery.js";
const DEFAULT_ORIGINS = ["https://basil-as.github.io", "http://localhost:8000", "http://localhost:8080", "http://127.0.0.1:8000", "http://127.0.0.1:8080"];
const API_VERSION = "1";
const capabilities = { search: true, exactPackage: true, prefixCandidates: true, appId: true, apk: true, splits: false, abiSelection: false, versionHistory: false, regionSelection: true, regionSelectionMode: "server" };
function cors(request, env) {
    const origin = request.headers.get("Origin");
    if (!origin) return {};
    const allowed = [...DEFAULT_ORIGINS, ...String(env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim())];
    if (origin !== new URL(request.url).origin && !allowed.includes(origin)) return null;
    return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET,OPTIONS", "Access-Control-Allow-Headers": "Accept,Content-Type", "Access-Control-Max-Age": "600", Vary: "Origin" };
}
const json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
function failure(error, headers) { const known = error instanceof ApiError; return json({ ok: false, store: "appgallery", error: { code: known ? error.code : "INTERNAL_ERROR", message: known ? error.message : "Internal error" } }, known ? error.status : 500, headers); }
function bad(message) { return new ApiError("INVALID_INPUT", message, 400); }
function parse(value) { try { return parseInput(value); } catch (error) { throw bad(error.message); } }
async function exact(client, pkg) {
    const result = await client.search(pkg);
    const matches = result.apps.filter(a => a.packageName === pkg);
    if (matches.length > 1) throw new ApiError("AMBIGUOUS", "Multiple AppGallery IDs match package", 409);
    let id = matches[0]?.appId ?? await client.lookupPackage(pkg);
    // AppGallery text search is not an exact package lookup. Try bounded package-token candidates
    // only after the documented package link fails; never resolve a non-matching package.
    if (!id) {
        const last=pkg.split(".").at(-1);
        const words=last.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim();
        if(words.length>=3&&words!==pkg){
            const candidate=await client.search(words);
            const found=candidate.apps.filter(a=>a.packageName===pkg);
            if(found.length>1)throw new ApiError("AMBIGUOUS","Multiple AppGallery IDs match package",409);
            id=found[0]?.appId;
        }
    }
    if (!id) throw new ApiError("NOT_FOUND", "Exact package not found in current storefront", 404);
    const detail = await client.details(id);
    if (detail.app.packageName !== pkg) throw new ApiError("PACKAGE_MISMATCH", "AppGallery returned a different package", 409);
    return detail;
}
// Production requests own their I/O context and anonymous client handshake.
async function apkResponse(detail, headers, fetcher) {
    let url = detail.url, response;
    for (let hop=0; hop<5; hop++) {
        if (!isTrustedApkUrl(url)) throw new ApiError("DELIVERY_UNAVAILABLE","Untrusted Huawei APK endpoint",502);
        try {
            response = await fetcher(url,{method:"GET",redirect:"manual",headers:{Accept:"application/vnd.android.package-archive, application/octet-stream, */*","Accept-Encoding":"identity"},signal:AbortSignal.timeout(900000)});
        } catch { throw new ApiError("DOWNLOAD_UNAVAILABLE","Huawei CDN connection failed",502); }
        if ([301,302,303,307,308].includes(response.status)) {
            const location=response.headers.get("location");
            await response.body?.cancel();
            if (!location) throw new ApiError("DOWNLOAD_UNAVAILABLE","Huawei CDN redirect missing",502);
            try { url=new URL(location,url).href; } catch { throw new ApiError("DOWNLOAD_UNAVAILABLE","Invalid Huawei CDN redirect",502); }
            response=null; continue;
        }
        break;
    }
    if (!response || response.status!==200 || !response.body) {
        const status=response?.status; await response?.body?.cancel();
        throw new ApiError("DOWNLOAD_UNAVAILABLE","Huawei CDN returned HTTP "+(status||"redirect limit"),502);
    }
    const metadataLength=Number(detail.app.size);
    const lengthHeader=response.headers.get("content-length");
    const headerLength=lengthHeader&&/^\d+$/.test(lengthHeader)&&!response.headers.get("content-encoding")?Number(lengthHeader):null;
    const validLength=n=>Number.isSafeInteger(n)&&n>0;
    const expected=validLength(metadataLength)?metadataLength:validLength(headerLength)?headerLength:null;
    if(validLength(metadataLength)&&validLength(headerLength)&&metadataLength!==headerLength){
        await response.body.cancel();throw new ApiError("INVALID_APK","Huawei CDN size differs from app metadata",502);
    }
    const reader=response.body.getReader(), chunks=[];
    let size=0;
    try {
        while(size<4){const {done,value}=await reader.read();if(done)break;chunks.push(value);size+=value.byteLength}
        const magic=new Uint8Array(4);let p=0;
        for(const chunk of chunks){const n=Math.min(4-p,chunk.byteLength);magic.set(chunk.subarray(0,n),p);p+=n;if(p===4)break}
        if(p!==4||magic[0]!==80||magic[1]!==75||magic[2]!==3||magic[3]!==4)throw new ApiError("INVALID_APK","Huawei CDN did not return APK bytes",502);
    }catch(error){try{await reader.cancel()}catch{}reader.releaseLock();if(error instanceof ApiError)throw error;throw new ApiError("DOWNLOAD_UNAVAILABLE","Huawei CDN response interrupted",502)}
    // Native fixed-length transport advertises the exact byte count to browsers.
    // Keep only the final ZIP tail in memory until length and EOCD are confirmed.
    const {readable,writable}=expected&&typeof globalThis.FixedLengthStream==="function"
        ?new globalThis.FixedLengthStream(expected):new TransformStream();
    const writer=writable.getWriter();
    const tailLimit=65557;
    void (async()=>{
        let total=0,tail=new Uint8Array(0);
        async function feed(chunk){
            total+=chunk.byteLength;
            if(expected&&total>expected)throw new Error("APK exceeds expected size");
            const combined=new Uint8Array(tail.length+chunk.byteLength);
            combined.set(tail);combined.set(chunk,tail.length);
            const split=Math.max(0,combined.length-tailLimit);
            if(split)await writer.write(combined.subarray(0,split));
            tail=combined.slice(split);
        }
        try{
            for(const chunk of chunks)await feed(chunk);
            chunks.length=0;
            while(true){const {done,value}=await reader.read();if(done)break;await feed(value)}
            if(expected&&total!==expected)throw new Error("APK stream truncated");
            const data=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
            let eocd=false;
            for(let at=tail.length-22;at>=0;at--){
                if(data.getUint32(at,true)===0x06054b50&&at+22+data.getUint16(at+20,true)===tail.length){eocd=true;break}
            }
            if(!eocd)throw new Error("APK ZIP end record missing");
            await writer.write(tail);
            await writer.close();
        }catch(error){
            console.warn(JSON.stringify({event:"appgallery_download_interrupted",expectedBytes:expected,receivedBytes:total,reason:/size|truncated|end record/.test(String(error?.message))?String(error.message):"transport"}));
            try{await writer.abort(new Error("APK transfer incomplete"))}catch{}
            try{await reader.cancel()}catch{}
        }finally{reader.releaseLock();writer.releaseLock()}
    })();
    const version=String(detail.app.versionName).replace(/[^A-Za-z0-9._-]/g,"_").slice(0,80);
    const name=detail.app.packageName+"-"+version+(detail.app.versionCode?"-"+detail.app.versionCode:"")+".apk";
    return new Response(readable,{status:200,headers:{...headers,...(expected?{"Content-Length":String(expected)}:{}),"Content-Type":"application/vnd.android.package-archive","Content-Disposition":'attachment; filename="'+name+'"',"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
}
const runtimeFetch=(url,init)=>globalThis.fetch(url,init);
export function createWorker(defaultClient = null, makeClient = region => createClient(runtimeFetch,{region}), downloadFetch = runtimeFetch) {
    function getClient(region) {
        if (!Object.hasOwn(REGION_PROFILES,region)) throw bad("region must be auto, eu, ru, cn or asia");
        return region==="auto"&&defaultClient?defaultClient:makeClient(region);
    }
    return { async fetch(request, env = {}) {
        const url = new URL(request.url);
        if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
        const headers = cors(request, env);
        if (headers === null) return failure(new ApiError("ORIGIN_DENIED", "Origin not allowed", 403), { Vary: "Origin" });
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
        if (request.method !== "GET") return failure(new ApiError("METHOD_NOT_ALLOWED", "Use GET", 405), { ...headers, Allow: "GET, OPTIONS" });
        const success = payload => json({ ok: true, store: "appgallery", apiVersion: API_VERSION, ...payload }, 200, headers);
        try {
            if (url.pathname === "/api/health") return success({ familyVersion: FAMILY_VERSION, adapter: "hispace-client", configured: true, upstreamChecked: false, capabilities, regions: Object.keys(REGION_PROFILES), regionTransport: "request-scoped-v4", browserDownload: true });
            if (!["/api/v1/search", "/api/v1/details", "/api/v1/resolve", "/api/v1/download"].includes(url.pathname)) throw new ApiError("NOT_FOUND", "Unknown endpoint", 404);
            if (env.API_RATE_LIMITER) {
                const { success: allowed } = await env.API_RATE_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
                if (!allowed) throw new ApiError("RATE_LIMITED", "Too many requests", 429);
            }
            const requestedRegion = (url.searchParams.get("region") || "auto").toLowerCase();
            const client = getClient(requestedRegion);
            if (url.pathname === "/api/v1/search") {
                const q = parse(url.searchParams.get("q"));
                if (q.kind === "id" || q.kind === "package") {
                    const detail = q.kind === "id" ? await client.details(q.value) : await exact(client, q.value);
                    return success({ apps: [detail.app], storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, complete: true });
                }
                const result = await client.search(q.value);
                const apps = q.kind === "prefix" ? result.apps.filter(a => a.packageName?.startsWith(q.value)) : result.apps;
                return success({ apps, storefront: result.storefront, requestedRegion, serverRegion: result.serverRegion ?? null, complete: false });
            }
            const id = url.searchParams.get("id"), pkg = url.searchParams.get("package");
            if ((!id && !pkg) || (id && !APP_ID_RE.test(id)) || (pkg && !PACKAGE_RE.test(pkg))) throw bad("Specify valid id (C...) or package");
            const detail = id ? await client.details(id) : await exact(client, pkg);
            if (pkg && detail.app.packageName !== pkg) throw new ApiError("PACKAGE_MISMATCH", "AppGallery returned a different package", 409);
            if (url.pathname.endsWith("/details")) return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, downloadAvailable: Boolean(detail.url && detail.app.versionName) });
            if (!detail.url || !detail.app.versionName) throw new ApiError("DELIVERY_UNAVAILABLE", "No original APK with confirmed version in current storefront", 422);
            if (url.pathname.endsWith("/download")) {
                if (!id || !pkg || !url.searchParams.has("version")) throw bad("Download requires id, package and version");
                if (url.searchParams.get("version")!==detail.app.versionName || (url.searchParams.has("versionCode") && url.searchParams.get("versionCode")!==String(detail.app.versionCode))) throw new ApiError("VERSION_CHANGED","AppGallery version changed; resolve again",409);
                return await apkResponse(detail,headers,downloadFetch);
            }
            return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, delivery: { format: "apk", abi: null, verified: false, files: [{ kind: "base", name: `${detail.app.packageName}.apk`, url: detail.url, size: detail.app.size }] } });
        } catch (error) {
            if (!(error instanceof ApiError)) {
                const message=String(error?.message||"");
                const category=/different request|request context|I\/O/i.test(message)?"request_context":/illegal invocation/i.test(message)?"illegal_invocation":/not defined|undefined|null/i.test(message)?"reference":"unexpected";
                const frame=String(error?.stack||"").split("\n").slice(1,2).join("").replace(/https?:\/\/[^\s)]+/g,"[URL]").slice(0,180);
                console.error(JSON.stringify({event:"appgallery_internal_error",region:Object.hasOwn(REGION_PROFILES,url.searchParams.get("region")||"auto")?url.searchParams.get("region")||"auto":"invalid",name:error?.name||"Error",category,frame}));
            }
            return failure(error, headers);
        }
    } };
}
export default createWorker();
