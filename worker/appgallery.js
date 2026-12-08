import { APP_ID_RE, PACKAGE_RE, storeUrl } from "../js/common.js";

// Independent client implementation; public protocol reference in NOTICE.
const API_PATH = "/hwmarket/api/clientApi";
const HOSTS = Object.freeze({ EU: "store-dre.hispace.dbankcloud.com", RU: "store-drru.hispace.dbankcloud.ru", CN: "store-drcn.hispace.dbankcloud.com", ASIA: "store-dra.hispace.dbankcloud.com" });
// Explicit anonymous device profiles. MCC/MNC are sent both in client.front2
// and in every subsequent search/details request. The server's returned
// serviceZone remains authoritative; never invent the effective country.
const profile=(host,country,fields)=>Object.freeze({host,country,fields:Object.freeze(fields)});
export const REGION_PROFILES = Object.freeze({
    auto: null,
    eu: profile(HOSTS.EU,"DE",{locale:"en_US",mcc:"262",mnc:"01"}),
    ru: profile(HOSTS.RU,"RU",{locale:"ru_RU",mcc:"250",mnc:"01"}),
    cn: profile(HOSTS.CN,"CN",{locale:"zh_CN",serviceZone:"CN"}),
    asia: profile(HOSTS.ASIA,"SG",{locale:"en_US",mcc:"525",mnc:"01"})
});
const serverRegion = host => Object.keys(HOSTS).find(key=>HOSTS[key]===host)?.toLowerCase() || null;
const ASIA_ZONES = new Set("AE AF AG AI AM AO AQ AR AS AW AZ BB BD BF BH BI BJ BL BM BN BO BR BS BT BV BW BY BZ CC CD CF CG CI CK CL CM CO CR CU CV CX DJ DM DO DZ EC EG EH ER ET FJ FK FM GA GD GE GF GH GI GL GM GN GP GQ GS GT GU GW GY HK HM HN HT ID IN IO IQ IR JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LK LR LS LY MA MG MH ML MM MN MO MP MQ MR MS MU MV MW MX MY MZ NA NC NF NG NI NP NR NU OM PA PE PF PG PH PK PN PR PS PW PY QA RE RW SA SB SC SD SG SH SL SN SO SR SS ST SV SZ TC TD TF TG TH TJ TK TL TM TN TO TT TV TW TZ UG UY UZ VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" "));
const CLIENT = { version: "16.5.1", versionCode: "160501301", userAgent: "HiSpace##16.5.1.301##google##Pixel 8 Pro" };
const TTL = 60 * 60 * 1000;
export class ApiError extends Error {
    constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}
const text = value => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const integer = value => /^(0|[1-9]\d*)$/.test(text(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const zoneHost = zone => zone === "RU" ? HOSTS.RU : zone === "CN" ? HOSTS.CN : ASIA_ZONES.has(zone) ? HOSTS.ASIA : HOSTS.EU;
export function isTrustedApkUrl(value) {
    try {
        const u = new URL(value), host = u.hostname;
        return u.protocol === "https:" && !u.username && !u.password && !u.port &&
            ["dbankcloud.com", "dbankcloud.ru", "dbankcloud.cn", "dbankcdn.com", "dbankcdn.ru"].some(s => host === s || host.endsWith(`.${s}`)) && /\.apk$/i.test(u.pathname);
    } catch { return false; }
}
function imageUrl(value) {
    try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && !u.port && ["dbankcloud.com", "dbankcloud.cn", "dbankcloud.ru", "dbankcdn.com", "dbankcdn.ru", "huawei.com", "huawei.ru"].some(s => u.hostname === s || u.hostname.endsWith(`.${s}`)) ? u.href : null; } catch { return null; }
}
function normalizeApp(raw, id = "") {
    const appId = text(raw?.appid ?? raw?.appId ?? id).toUpperCase();
    if (!APP_ID_RE.test(appId)) return null;
    const pkg = text(raw?.package ?? raw?.packageName);
    return {
        store: "appgallery", appId, packageName: PACKAGE_RE.test(pkg) ? pkg : null,
        name: text(raw?.name) || pkg || appId,
        developer: text(raw?.developer) || null, versionName: text(raw?.versionName ?? raw?.appVersionName) || null,
        versionCode: integer(raw?.versionCode), size: integer(raw?.size ?? raw?.fileSize),
        minSdk: integer(raw?.minSdkVersion), releaseDate: text(raw?.releaseDate) || null,
        iconUrl: imageUrl(raw?.icoUri ?? raw?.icon ?? raw?.iconUrl), description: text(raw?.description ?? raw?.briefDescription ?? raw?.intro) || null,
        storeUrl: storeUrl(appId)
    };
}
export function parseSearch(raw) {
    const result = new Map();
    if (!Array.isArray(raw?.layoutData)) throw new ApiError("INVALID_RESPONSE", "AppGallery search response has no layoutData");
    for (const layout of raw.layoutData) {
        if (!Array.isArray(layout?.dataList)) continue;
        for (const item of layout.dataList) {
            const app = normalizeApp(item?.appInfo ?? item);
            if (app && !result.has(app.appId)) result.set(app.appId, app);
        }
    }
    return [...result.values()];
}
export function parseDetails(raw, id) {
    if (!Array.isArray(raw?.detailInfo)) throw new ApiError("INVALID_RESPONSE", "AppGallery details response has no detailInfo");
    if (!raw.detailInfo.length) throw new ApiError("NOT_FOUND", "Application not found in current storefront", 404);
    const candidates = raw.detailInfo.filter(item => item && typeof item === "object" && text(item.appid ?? item.appId ?? id).toUpperCase() === id);
    if (candidates.length !== 1) throw new ApiError("INVALID_RESPONSE", "AppGallery detail identity is ambiguous");
    const item = candidates[0], app = normalizeApp(item, id);
    if (!app || app.appId !== id || !app.packageName) throw new ApiError("INVALID_RESPONSE", "AppGallery did not confirm app identity");
    const url = text(item.url);
    return { app, url: isTrustedApkUrl(url) ? url : null };
}
function deviceId() { return Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, "0")).join(""); }
function common(id) { return { ver: "1.1", locale: "en_US", serviceType: "0", ts: String(Date.now()), net: "1", brand: "google", manufacturer: "Google", subBrand: "0", deviceId: id, deviceIdType: "9" }; }
// Fetch may resolve at HTTP headers while the upstream body stalls.
// Bound stream reads independently of fetch's abort propagation.
function untilAbort(task, signal) {
    if(!signal)return task;
    if(signal.aborted){void Promise.resolve(task).catch(()=>{});return Promise.reject(signal.reason);}
    let listener;
    const stopped=new Promise((_,reject)=>{
        listener=()=>reject(signal.reason);
        signal.addEventListener("abort",listener,{once:true});
    });
    return Promise.race([task,stopped]).finally(()=>signal.removeEventListener("abort",listener));
}
function discard(body){if(body)void body.cancel().catch(()=>{});}
async function boundedText(response, limit, signal = null) {
    if (!response.body) return "";
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let size = 0, output = "";
    try {
        while (true) {
            const { done, value } = await untilAbort(reader.read(),signal);
            if (done) return output + decoder.decode();
            size += value.byteLength;
            if (size > limit) { throw new ApiError("RESPONSE_TOO_LARGE", "AppGallery response exceeds the configured byte limit"); }
            output += decoder.decode(value, { stream: true });
        }
    } catch(error) { void reader.cancel().catch(()=>{}); throw error; }
    finally { reader.releaseLock(); }
}
export function createClient(fetcher = fetch, { region = "auto", signal: requestSignal = null } = {}) {
    if (!Object.hasOwn(REGION_PROFILES,region)) throw new ApiError("INVALID_REGION","Unknown AppGallery region",400);
    const profile=REGION_PROFILES[region];
    const fields={...(profile?.fields || {})};
    let session = null, pending = null;
    const knownPackages = new Map();
    async function post(host, params) {
        const method=params.method;
        if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
        // The RU search endpoint may terminate larger streams prematurely.
        // Keep RU requests short and do not multiply long upstream retries.
        const fragileRuSearch = region==="ru" && method==="client.getTabDetail";
        const maxAttempts = fragileRuSearch ? 1 : 2;
        const body = new URLSearchParams(Object.entries(params).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0));
        let failure;
        for (let attempt=0;attempt<maxAttempts;attempt++) {
            let response;
            const attemptSignal=requestSignal?AbortSignal.any([requestSignal,AbortSignal.timeout(fragileRuSearch?6000:9000)]):AbortSignal.timeout(fragileRuSearch?6000:9000);
            try {
                response = await untilAbort(fetcher(`https://${host}${API_PATH}`, { method: "POST", headers: { "User-Agent": CLIENT.userAgent, Accept: "application/json", "Accept-Encoding": "identity", "Content-Type": "application/x-www-form-urlencoded" }, body, redirect: "manual", signal: attemptSignal }),attemptSignal);
            } catch {
                if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
                failure=new ApiError("UPSTREAM_UNAVAILABLE","AppGallery connection failed ("+method+")");
            }
            if(response){
                if(response.status===429){discard(response.body);throw new ApiError("RATE_LIMITED","AppGallery rate limit",429);}
                if(!response.ok){
                    discard(response.body);
                    failure=new ApiError("UPSTREAM_UNAVAILABLE","AppGallery HTTP "+response.status+" ("+method+")");
                    if(![502,503,504].includes(response.status))throw failure;
                }else{
                    let data,kind;
                    try{
                        const raw=await boundedText(response,2*1024*1024,attemptSignal);
                        const trimmed=raw.trim();
                        if(!trimmed)kind="empty response";
                        else if(trimmed.startsWith("<"))kind="HTML instead of JSON";
                        else{
                            try{data=JSON.parse(trimmed);}catch{kind="malformed JSON";}
                            if(!kind&&(!data||typeof data!=="object"||Array.isArray(data)))kind="unexpected JSON structure";
                        }
                    }catch(error){
                        if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
                        if(error instanceof ApiError&&error.code==="RESPONSE_TOO_LARGE")throw error;
                        kind="interrupted response";
                    }
                    if(!kind)return data;
                    failure=new ApiError("INVALID_RESPONSE","AppGallery "+kind+" ("+method+", "+serverRegion(host)+")");
                    console.warn(JSON.stringify({event:"appgallery_invalid_response",method,serverRegion:serverRegion(host),kind,attempt:attempt+1}));
                }
            }
            if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
            if(attempt + 1 < maxAttempts)await new Promise(resolve=>setTimeout(resolve,200));
        }
        throw failure;
    }
    const front = (host, id, needZone) => post(host, { ...common(id), method: "client.front2", version: CLIENT.version, versionCode: CLIENT.versionCode, packageName: "com.huawei.appmarket", zone: "1", phoneType: "Pixel 8 Pro", firmwareVersion: "16", isFirstLaunch: "1", oobe: "0", needServiceZone: String(needZone), ...fields });
    async function establish(forceRegional = false) {
        const id = deviceId(), probe = await front(profile?.host || HOSTS.EU, id, 1);
        const zone = text(probe.serviceZone).toUpperCase() || null;
        const host = profile?.host || zoneHost(zone);
        // Initial discovery can issue a sign. After rejection obtain a fresh sign at the actual regional host.
        const second = !forceRegional && text(probe.sign) ? null : await front(host,id,profile ? 1 : 0);
        const sign = second ? text(second.sign) : text(probe.sign);
        if (!sign) throw new ApiError("SESSION_UNAVAILABLE", "AppGallery did not issue a client session");
        knownPackages.clear();
        return { id, host, zone: text(second?.serviceZone).toUpperCase() || zone, sign, expires: Date.now() + TTL };
    }
    async function ensure(forceRegional = false) {
        if (session?.expires > Date.now()) return session;
        if (!pending) pending = establish(forceRegional).then(s => (session = s)).finally(() => { pending = null; });
        return pending;
    }
    async function call(method, params) {
        let code = "";
        for (let attempt = 0; attempt < 2; attempt++) {
            const s = await ensure(attempt > 0);
            const raw = await post(s.host, { ...common(s.id), method, sign: s.sign, ...params, ...fields });
            if (String(raw.rtnCode) === "0") return { raw, storefront: text(raw.serviceZone).toUpperCase() || s.zone, serverRegion: serverRegion(s.host) };
            code = /^-?\d{1,12}$/.test(text(raw.rtnCode)) ? text(raw.rtnCode) : "unknown";
            if (session === s) session = null;
        }
        throw new ApiError("UPSTREAM_REJECTED", `AppGallery rejected ${method} (rtnCode=${code}) after session refresh`);
    }
    async function search(query) {
        // Huawei's RU getTabDetail often interrupts the response for larger
        // search pages. Retry with an even smaller server-side result window.
        const limits = region==="ru" ? ["8","4"] : ["25"];
        let lastError;
        for (const maxResults of limits) {
            if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
            try {
                const { raw, storefront, serverRegion } = await call("client.getTabDetail",
                    { uri: `searchApp|${query}`, maxResults, reqPageNum: "1", isSupportPage: "1" });
                const apps=parseSearch(raw);
                for (const app of apps) if (app.packageName) {
                    const ids=knownPackages.get(app.packageName)||new Set();
                    ids.add(app.appId); knownPackages.set(app.packageName,ids);
                }
                while (knownPackages.size>1000) knownPackages.delete(knownPackages.keys().next().value);
                return { apps, storefront, serverRegion };
            } catch (error) {
                lastError=error;
                if(requestSignal?.aborted)throw new ApiError("SEARCH_TIMEOUT","AppGallery search deadline exceeded",504);
                if(region!=="ru" || !["INVALID_RESPONSE","UPSTREAM_UNAVAILABLE","RESPONSE_TOO_LARGE"].includes(error?.code))
                    throw error;
            }
        }
        throw lastError;
    }
    async function details(id) {
        const { raw, storefront, serverRegion } = await call("client.appDetailById", { id });
        return { ...parseDetails(raw, id), storefront, serverRegion };
    }
    async function lookupPackage(pkg) {
        const known=knownPackages.get(pkg);
        if(known?.size===1)return [...known][0];
        if(known?.size>1)throw new ApiError("AMBIGUOUS","Multiple observed AppGallery IDs match package",409);
        const hosts = new Set(["appgallery.huawei.com", "appgallery.cloud.huawei.com", "appgallery.huawei.ru"]);
        const target = new URL("https://appgallery.cloud.huawei.com/appDetail");
        target.searchParams.set("pkgName", pkg);
        target.searchParams.set("detailType", "0");
        target.searchParams.set("callType", "AGDLINK");
        const safe = u => u.protocol === "https:" && !u.username && !u.password && !u.port && hosts.has(u.hostname);
        function parseLink(source, base) {
            try {
                const u = new URL(source.replaceAll("&amp;", "&"), base);
                if (!safe(u)) return null;
                const route = u.hash.startsWith("#/") ? u.hash.slice(1).split("?")[0] : u.pathname;
                const id = route.match(/^\/(?:app|appdl|outGoingApp|marketshare\/app)\/(C\d{1,20})\/?$/i)?.[1];
                return id?.toUpperCase() ?? null;
            } catch { return null; }
        }
        let current = target;
        const seen = new Set(), cookies = new Map();
        for (let hop=0; hop<5; hop++) {
            if (requestSignal?.aborted || !safe(current)) return null;
            // Anonymous cookies scoped to the exact HTTPS host and applicable paths.
            const cookie=[...cookies.values()].filter(c=>c.host===current.hostname && (current.pathname===c.path || current.pathname.startsWith(c.path.endsWith("/")?c.path:c.path+"/"))).map(c=>c.name+"="+c.value).join("; ");
            const key=current.href+"\n"+cookie;
            if(seen.has(key))return null;
            seen.add(key);
            let response;
            const redirectSignal=requestSignal?AbortSignal.any([requestSignal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000);
            try { response = await untilAbort(fetcher(current, { redirect: "manual", signal: redirectSignal, headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36", "Accept-Language":"en-US,en;q=0.9", ...(cookie?{Cookie:cookie}:{}) } }),redirectSignal); }
            catch { return null; }
            for(const line of response.headers.getSetCookie?.() || []){
                const [pair,...attrs]=line.split(";").map(x=>x.trim());
                const m=pair.match(/^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=([^;\r\n]{0,2048})$/);
                if(!m)continue;
                const path=attrs.find(x=>/^path=/i.test(x))?.slice(5)||current.pathname.slice(0,current.pathname.lastIndexOf("/")+1)||"/";
                if(!path.startsWith("/"))continue;
                const k=current.hostname+"\n"+path+"\n"+m[1];
                if(attrs.some(x=>/^max-age=0$/i.test(x))||!m[2])cookies.delete(k);
                else if(cookies.size<12||cookies.has(k))cookies.set(k,{host:current.hostname,path,name:m[1],value:m[2]});
            }
            if ([301,302,303,307,308].includes(response.status)) {
                const location = response.headers.get("location");
                discard(response.body);
                if (!location) return null;
                const id = parseLink(location, current);
                if (id) return id;
                try { current = new URL(location, current); } catch { return null; }
                continue;
            }
            if (!response.ok) { discard(response.body); return null; }
            try {
                const html = await boundedText(response, 256 * 1024, redirectSignal);
                const tag = html.match(/<input\b[^>]*\bid\s*=\s*["']redirectUrl["'][^>]*>/i)?.[0] || "";
                const source = tag.match(/\bvalue\s*=\s*["']([^"']+)["']/i)?.[1] || "";
                return source ? parseLink(source, current) : null;
            } catch { return null; }
        }
        return null;
    }
    return { search, details, lookupPackage };
}
