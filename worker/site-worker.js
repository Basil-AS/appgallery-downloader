import { parseInput, APP_ID_RE, PACKAGE_RE, FAMILY_VERSION } from "../js/common.js";
import { ApiError, createClient, REGION_PROFILES, isTrustedApkUrl } from "./appgallery.js";
import { searchRelevant, packageQueries, rankRelevant, ruSupplementalQueries, officialIdHint, officialNameHint, observedIdHint } from "./search-relevance.js";
const DEFAULT_ORIGINS = ["https://basil-as.github.io", "http://localhost:8000", "http://localhost:8080", "http://127.0.0.1:8000", "http://127.0.0.1:8080"];
const API_VERSION = "1";
const DEFAULT_SEARCH_BUDGET_MS = 18000;
const DEFAULT_EXACT_BUDGET_MS = 23000;
async function boundedSearch(fn, timeoutMs, parentSignal = null) {
    const controller=new AbortController();
    let timer;
    const timeout=new Promise((_, reject)=>{
        timer=setTimeout(()=>{
            controller.abort();
            reject(new ApiError("SEARCH_TIMEOUT","AppGallery search timed out; try a specific application name or package name",504));
        },timeoutMs);
    });
    try { return await Promise.race([fn(parentSignal?AbortSignal.any([controller.signal,parentSignal]):controller.signal),timeout]); }
    finally { clearTimeout(timer); controller.abort(); }
}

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
async function exact(client, pkg, useObserved=false) {
    // Official package links identify a candidate independently of regional text-search ranking.
    // Always verify package identity using the SAME selected regional client's details endpoint.
    let mismatch=null,searchFailure=null;
    async function confirm(id){
        const detail=await client.details(id);
        if(detail.app.appId!==id || detail.app.packageName!==pkg)throw new ApiError("PACKAGE_MISMATCH","AppGallery returned a different package",409);
        return detail;
    }
    const known=officialIdHint(pkg);
    if(known){
        try{return await confirm(known)}catch(error){
            if(!["NOT_FOUND","PACKAGE_MISMATCH","INVALID_RESPONSE","UPSTREAM_UNAVAILABLE","UPSTREAM_REJECTED","SESSION_UNAVAILABLE","RESPONSE_TOO_LARGE"].includes(error.code))throw error;
            if(["NOT_FOUND","PACKAGE_MISMATCH"].includes(error.code))mismatch=error;else searchFailure=error;
        }
    }
    const linked=await client.lookupPackage(pkg);
    if(linked&&linked!==known){
        try{return await confirm(linked)}
        catch(error){
            if(!["NOT_FOUND","PACKAGE_MISMATCH"].includes(error.code))throw error;
            mismatch=error;
        }
    }
    const observed=useObserved?observedIdHint(pkg):null;
    if(observed&&observed!==known&&observed!==linked){
        try{return await confirm(observed)}
        catch(error){if(!["NOT_FOUND","PACKAGE_MISMATCH"].includes(error.code))throw error;mismatch=error;}
    }
    const queries=packageQueries(pkg);
    for(const query of queries){
        let result;
        try{result=await client.search(query);}
        catch(error){
            if(!["INVALID_RESPONSE","UPSTREAM_UNAVAILABLE","UPSTREAM_REJECTED","SESSION_UNAVAILABLE","RESPONSE_TOO_LARGE"].includes(error.code))throw error;
            searchFailure??=error;continue;
        }
        const matches=[...new Set(result.apps.filter(a=>a.packageName===pkg).map(a=>a.appId))];
        if(matches.length>1)throw new ApiError("AMBIGUOUS","Multiple AppGallery IDs match package",409);
        if(matches.length===1)return confirm(matches[0]);
    }
    if(searchFailure)throw searchFailure;
    if(mismatch?.code==="PACKAGE_MISMATCH")throw mismatch;
    throw new ApiError("NOT_FOUND","Exact package not found in current storefront",404);
}
// EU is used for discovery ONLY after RU search fails or returns no matches.
// Every returned candidate is independently resolved on the RU host; never
// mislabel foreign storefront data as Russian catalog data.
async function verifiedRuCandidates(client, discoverClient, query) {
    const foreign = await searchRelevant(discoverClient, query);
    if(foreign.storefront!=="DE")throw new ApiError("INVALID_RESPONSE","EU discovery did not confirm DE storefront");
    const candidates = rankRelevant(foreign.apps, query).slice(0, 3);
    const verified = [];
    // Bound the number of Huawei upstream calls and their concurrency.
    for(let i=0;i<candidates.length;i+=3) {
        const batch=await Promise.all(candidates.slice(i,i+3).map(async candidate=>{
            try {
                const detail=await client.details(candidate.appId);
                if(detail.storefront==="RU"&&detail.app.packageName&&detail.app.packageName===candidate.packageName)
                    return detail.app;
            }catch(error) {
                if(error.code==="RATE_LIMITED")throw error;
            }
            return null;
        }));
        verified.push(...batch.filter(Boolean));
    }
    if(!verified.length) {
        // Never represent EU-only discoveries as Russian listings. Return the
        // real EU storefront, and let the UI route card actions to EU.
        return {apps:candidates,storefront:foreign.storefront,serverRegion:foreign.serverRegion,
            upstreamCount:foreign.upstreamCount??foreign.apps.length,
            filteredCount:foreign.filteredCount??0,discoveryRegion:"eu",verifiedRegion:null,
            fallbackRegion:"eu",fallbackReason:"ru-not-verified",degraded:true};
    }
    return {apps:verified,storefront:"RU",serverRegion:"ru",
        upstreamCount:foreign.apps.length,filteredCount:foreign.apps.length-verified.length,
        discoveryRegion:"eu",verifiedRegion:"ru",degraded:true};
}
// Production requests own their I/O context and anonymous client handshake.
// Large binaries are delivered by the official Huawei CDN, not through a Worker.
function apkResponse(detail,headers){
    if(!isTrustedApkUrl(detail.url))throw new ApiError("DELIVERY_UNAVAILABLE","Untrusted Huawei APK endpoint",502);
    return new Response(null,{status:302,headers:{...headers,Location:detail.url,"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
}
const runtimeFetch=(url,init)=>globalThis.fetch(url,init);
export function createWorker(defaultClient = null, makeClient = (region, opts = {}) => createClient(runtimeFetch,{region,...opts}), options = {}) {
    const timeoutMs=Number.isFinite(options.textSearchTimeoutMs)
        ? Math.min(20000,Math.max(20,options.textSearchTimeoutMs)) : DEFAULT_SEARCH_BUDGET_MS;
    const exactTimeout=Number.isFinite(options.exactTimeoutMs)?Math.max(20,Math.min(23000,options.exactTimeoutMs)):DEFAULT_EXACT_BUDGET_MS;
    function getClient(region, signal = null) {
        if (!Object.hasOwn(REGION_PROFILES,region)) throw bad("region must be auto, eu, ru, cn or asia");
        return region==="auto"&&defaultClient?defaultClient:makeClient(region,signal?{signal}:{});
    }
    // Auto lookup of a known Russian listing must not depend solely on the
    // Worker egress IP. Explicit region selections remain strict: no foreign
    // APK is silently substituted. Preserve the actual Huawei storefront.
    async function exactInput(q,region,{preferDelivery=false,signal=null}={}){
        const known=q.kind==="package"?officialIdHint(q.value):q.value==="C113469599"?q.value:null;
        const regions=region==="auto"&&known&&!defaultClient?["ru","eu","auto"]:[region];
        let first=null,last=null;
        for(const candidate of regions){
            try{
                const client=getClient(candidate,signal);
                let detail;
                try { detail=q.kind==="id"?await client.details(q.value):await exact(client,q.value,candidate==="ru"&&!defaultClient); }
                catch(error){
                    // EU discovery may supply an ID, never a foreign APK. A missing
                    // RU package search is not proof that the app is absent.
                    if(candidate!=="ru"||q.kind!=="package"||!["NOT_FOUND","INVALID_RESPONSE","UPSTREAM_UNAVAILABLE","UPSTREAM_REJECTED","SESSION_UNAVAILABLE","RESPONSE_TOO_LARGE"].includes(error.code))throw error;
                    try{
                        const found=await boundedSearch(async signal=>{
                            const discovery=getClient("eu",signal);
                            for(const query of packageQueries(q.value)){
                                if(signal.aborted)throw error;
                                const r=await discovery.search(query);
                                const matches=[...new Set(r.apps.filter(a=>a.packageName===q.value).map(a=>a.appId))];
                                if(matches.length>1)throw new ApiError("AMBIGUOUS","Multiple AppGallery IDs match package",409);
                                if(!matches.length)continue;
                                const confirmed=await client.details(matches[0]);
                                if(confirmed.app.appId!==matches[0]||confirmed.app.packageName!==q.value||confirmed.storefront!=="RU")throw error;
                                return confirmed;
                            }
                            throw error;
                        },10000,signal);
                        detail=found;
                    }catch(discoveryError){if(discoveryError.code==="RATE_LIMITED")throw discoveryError;throw error;}
                }
                if(q.kind==="id"&&detail.app.appId!==q.value)throw new ApiError("PACKAGE_MISMATCH","AppGallery returned a different app ID",409);
                first??=detail;
                if(!preferDelivery||detail.url&&detail.app.versionName)return detail;
            }catch(error){
                if(!["NOT_FOUND","PACKAGE_MISMATCH","INVALID_RESPONSE","UPSTREAM_UNAVAILABLE","UPSTREAM_REJECTED","SESSION_UNAVAILABLE","RESPONSE_TOO_LARGE","DELIVERY_UNAVAILABLE"].includes(error.code))throw error;
                last=error;
            }
        }
        if(first)return first;
        throw last||new ApiError("NOT_FOUND","Application not found",404);
    }
    const runExact=(q,region)=>boundedSearch(signal=>exactInput(q,region,{preferDelivery:true,signal}),exactTimeout);
    return { async fetch(request, env = {}) {
        const url = new URL(request.url);
        if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
        const headers = cors(request, env);
        if(headers){headers["X-AppGallery-Revision"]="ru-search-v4";headers["Access-Control-Expose-Headers"]="CF-Ray, CF-Placement, X-AppGallery-Revision";}
        if (headers === null) return failure(new ApiError("ORIGIN_DENIED", "Origin not allowed", 403), { Vary: "Origin" });
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
        if (request.method !== "GET") return failure(new ApiError("METHOD_NOT_ALLOWED", "Use GET", 405), { ...headers, Allow: "GET, OPTIONS" });
        const success = payload => {
            const requestedStorefront=REGION_PROFILES[payload.requestedRegion]?.country||null;
            return json({ ok:true,store:"appgallery",apiVersion:API_VERSION,...payload,...(payload.requestedRegion?{requestedStorefront,storefrontMatches:requestedStorefront?payload.storefront===requestedStorefront:null}:{}) },200,headers);
        };
        try {
            if (url.pathname === "/api/health") return success({ familyVersion: FAMILY_VERSION, resilienceVersion: "2.3.1", adapter: "hispace-client", configured: true, upstreamChecked: false, capabilities, regions: Object.keys(REGION_PROFILES), regionTransport: "request-scoped-v9", lookupRevision: "ru-search-v4", requestedStorefronts: Object.fromEntries(Object.entries(REGION_PROFILES).map(([region,profile])=>[region,profile?.country||null])), browserDownload: true, browserDownloadMode: "cdn-redirect" });
            if (!["/api/v1/search", "/api/v1/details", "/api/v1/resolve", "/api/v1/download"].includes(url.pathname)) throw new ApiError("NOT_FOUND", "Unknown endpoint", 404);
            if (env.API_RATE_LIMITER) {
                const { success: allowed } = await env.API_RATE_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
                if (!allowed) throw new ApiError("RATE_LIMITED", "Too many requests", 429);
            }
            const requestedRegion = (url.searchParams.get("region") || "auto").toLowerCase();
            if (url.pathname === "/api/v1/search") {
                const q = parse(url.searchParams.get("q"));
                if (q.kind === "id" || q.kind === "package") {
                    const detail = await runExact(q,requestedRegion);
                    return success({ apps: [detail.app], downloadAvailable: Boolean(detail.url && detail.app.versionName), storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, complete: true });
                }
                // Short exact brand names can be absent from Huawei text search.
                // Use a verified public listing first; if it fails, run real search.
                const hintedPackage=q.kind==="name"?officialNameHint(q.value):null;
                if(hintedPackage){
                    try{
                        const detail=await runExact({kind:"package",value:hintedPackage},requestedRegion);
                        return success({apps:[detail.app],downloadAvailable:Boolean(detail.url&&detail.app.versionName),storefront:detail.storefront,requestedRegion,serverRegion:detail.serverRegion??null,complete:false,degraded:true});
                    }catch(error){
                        if(error.code==="RATE_LIMITED"||error.code==="INVALID_INPUT"||error.code==="SEARCH_TIMEOUT")throw error;
                    }
                }
                return await boundedSearch(async signal=>{
                    const start=Date.now();
                    // The first RU search has its own budget. A stalled request
                    // cannot consume the entire deadline before discovery.
                    let client;
                    if(requestedRegion!=="ru"||q.kind==="prefix")client=getClient(requestedRegion,signal);
                    let result,searchError=null, variantsTried=0;
                    try {
                        if(q.kind==="prefix")result=await client.search(q.value);
                        else if(requestedRegion==="ru") {
                            result=await boundedSearch(async stageSignal=>{
                                client=getClient("ru",stageSignal);
                            let direct=null;
                            try { direct=await client.search(q.value); }
                            catch(error) {
                                if(error.code==="RATE_LIMITED"||signal.aborted)throw error;
                                searchError=error;
                            }
                            let candidates=[...(direct?.apps||[])];
                            const attempted=new Set();
                            for(let i=0;i<2;i++){
                                const alternative=ruSupplementalQueries(q.value,candidates)
                                    .find(name=>!attempted.has(name.toLowerCase()));
                                if(!alternative||signal.aborted)break;
                                attempted.add(alternative.toLowerCase());
                                variantsTried++;
                                try {
                                    const extra=await client.search(alternative);
                                    if(!direct)direct=extra;
                                    if(extra.storefront===direct.storefront && extra.serverRegion===direct.serverRegion)
                                        candidates.push(...extra.apps);
                                    candidates=[...new Map(candidates.map(app=>[app.appId,app])).values()];
                                } catch(error) {
                                    if(error.code==="RATE_LIMITED"||signal.aborted)throw error;
                                    searchError??=error;
                                }
                            }
                            if(!direct)throw searchError;
                            candidates=[...new Map(candidates.map(app=>[app.appId,app])).values()];
                            const apps=rankRelevant(candidates,q.value);
                            return {...direct,apps,upstreamCount:candidates.length,
                                filteredCount:candidates.length-apps.length,degraded:Boolean(searchError)};

                            },Math.min(7000,Math.max(20,timeoutMs-20)),signal);
                        } else result=await searchRelevant(client,q.value,pkg=>exact(client,pkg));
                    }catch(error){
                        if(error.code==="RATE_LIMITED"||signal.aborted)throw error;
                        searchError=error;
                    }
                    if(requestedRegion==="auto" && !defaultClient && (!result || !result.apps.length) && searchError && !signal.aborted && (timeoutMs - (Date.now() - start)) > 2500) {
                        for(const fallbackRegion of ["eu", "asia"]) {
                            if(signal.aborted || (timeoutMs - (Date.now() - start)) <= 1500) break;
                            try {
                                const fbClient = getClient(fallbackRegion, signal);
                                const fbResult = q.kind === "prefix" ? await fbClient.search(q.value) : await searchRelevant(fbClient, q.value, pkg => exact(fbClient, pkg));
                                if(fbResult?.apps?.length) {
                                    result = { ...fbResult, fallbackRegion, fallbackReason: searchError.code || "auto-upstream-failed", degraded: true };
                                    break;
                                }
                            } catch(fbError) {
                                if(fbError.code === "RATE_LIMITED" || fbError.code === "SEARCH_TIMEOUT") throw fbError;
                            }
                        }
                    }
                    if(requestedRegion==="ru" && q.kind==="name" && (!result || !result.apps.length) && !signal.aborted) {
                        try {
                            const rescued=await verifiedRuCandidates(getClient("ru",signal),getClient("eu",signal),q.value);
                            if(rescued.apps.length)result=rescued;
                        }catch(error){
                            if(error.code==="RATE_LIMITED"||error.code==="SEARCH_TIMEOUT")throw error;
                            searchError??=error;
                        }
                    }
                    if(!result)throw searchError||new ApiError("NOT_FOUND","No matching AppGallery applications found",404);
                    // Do not turn a failed search into a misleading empty catalog.
                    if(!result.apps.length&&(searchError||result.degraded))throw searchError||new ApiError("UPSTREAM_UNAVAILABLE","RU catalog search incomplete; use an AppGallery link or retry",502);
                    const apps = q.kind === "prefix" ? result.apps.filter(a => a.packageName?.startsWith(q.value)) : result.apps;
                    console.info(JSON.stringify({event:"appgallery_search_complete",region:requestedRegion,
                        script:/[А-Яа-яЁё]/u.test(q.value)?"cyrillic":"other",
                        elapsedMs:Date.now()-start,variantsTried,results:apps.length,degraded:Boolean(result.degraded)}));
                    return success({ apps, storefront: result.storefront, requestedRegion, serverRegion: result.serverRegion ?? null, complete: false, upstreamCount: result.upstreamCount??result.apps.length, filteredCount: result.filteredCount??result.apps.length-apps.length, ...(result.discoveryRegion?{discoveryRegion:result.discoveryRegion,verifiedRegion:result.verifiedRegion}:{}), ...(result.fallbackRegion?{fallbackRegion:result.fallbackRegion,fallbackReason:result.fallbackReason}:{}), degraded:Boolean(result.degraded) });
                },timeoutMs);
            }
            const id = url.searchParams.get("id"), pkg = url.searchParams.get("package");
            if ((!id && !pkg) || (id && !APP_ID_RE.test(id)) || (pkg && !PACKAGE_RE.test(pkg))) throw bad("Specify valid id (C...) or package");
            const detail = await runExact(id?{kind:"id",value:id}:{kind:"package",value:pkg},requestedRegion);
            if (pkg && detail.app.packageName !== pkg) throw new ApiError("PACKAGE_MISMATCH", "AppGallery returned a different package", 409);
            if (url.pathname.endsWith("/details")) return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, downloadAvailable: Boolean(detail.url && detail.app.versionName) });
            if (!detail.url || !detail.app.versionName) throw new ApiError("DELIVERY_UNAVAILABLE", "No original APK with confirmed version in current storefront", 422);
            if (url.pathname.endsWith("/download")) {
                if (!id || !pkg || !url.searchParams.has("version")) throw bad("Download requires id, package and version");
                if (url.searchParams.get("version")!==detail.app.versionName || (url.searchParams.has("versionCode") && url.searchParams.get("versionCode")!==String(detail.app.versionCode))) throw new ApiError("VERSION_CHANGED","AppGallery version changed; resolve again",409);
                return apkResponse(detail,headers);
            }
            return success({ app: detail.app, storefront: detail.storefront, requestedRegion, serverRegion: detail.serverRegion ?? null, delivery: { format: "apk", abi: null, verified: false, files: [{ kind: "base", name: `${detail.app.packageName}.apk`, url: detail.url, size: detail.app.size }] } });
        } catch (error) {
            if(error instanceof ApiError)console.warn(JSON.stringify({event:"appgallery_request_failed",path:url.pathname,region:url.searchParams.get("region")||"auto",code:error.code,colo:request.cf?.colo||null}));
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
