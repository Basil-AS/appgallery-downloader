const WORKER_ORIGIN = "https://appgallery-downloader.basil-as.workers.dev";
function base() {
    const host = location.hostname;
    if (host.endsWith(".workers.dev") || host === "localhost" || host === "127.0.0.1") return location.origin;
    return WORKER_ORIGIN;
}
async function request(path, params = {}, signal) {
    const url = new URL(path, base());
    for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, value);
    const timeout = AbortSignal.timeout(60000);
    let response;
    try {
        response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: "no-store", referrerPolicy: "no-referrer", headers: { Accept: "application/json" } });
    } catch (error) {
        if (signal?.aborted) throw error;
        throw new Error("Worker недоступен или превышено время ожидания. Проверьте deployment.");
    }
    let data;
    try { data = await response.json(); } catch { throw new Error(`Некорректный ответ API (HTTP ${response.status})`); }
    if (!response.ok || !data.ok) throw new Error(`${data.error?.code || response.status}: ${data.error?.message || "Ошибка API"}`);
    return data;
}
export function browserDownloadUrl(result) {
    const url=new URL("/api/v1/download",base());
    const params={id:result.app.appId,package:result.app.packageName,version:result.app.versionName,versionCode:result.app.versionCode,region:result.requestedRegion||"auto"};
    for(const [key,value] of Object.entries(params))if(value!=null)url.searchParams.set(key,String(value));
    return url.href;
}
export const api = Object.freeze({ health: signal => request("/api/health", {}, signal), search: (q, signal, region="auto") => request("/api/v1/search", { q, region }, signal), details: (id, signal, region="auto") => request("/api/v1/details", { id, region }, signal), resolve: (id, packageName, signal, region="auto") => request("/api/v1/resolve", { id, package: packageName, region }, signal) });
