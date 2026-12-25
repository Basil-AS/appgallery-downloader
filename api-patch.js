import { createResilientPool, isRetryableStatus } from "./js/family-transport.js";

const WORKER_ORIGIN = "https://appgallery-downloader.basil-as.workers.dev";

function detectSameOrigin() {
    try {
        const host = location.hostname;
        if (host.endsWith(".workers.dev") || host === "localhost" || host === "127.0.0.1") return location.origin;
    } catch {}
    return null;
}

const pool = createResilientPool({
    store: "appgallery",
    primaryOrigin: WORKER_ORIGIN,
    sameOrigin: detectSameOrigin(),
    defaultFallbacks: globalThis.APPGALLERY_FALLBACK_WORKERS || []
});

if (typeof window !== "undefined") {
    window.ApkFamilyTransport = pool;
}

function base() {
    return pool.activeOrigin() || WORKER_ORIGIN;
}

async function request(path, params = {}, signal) {
    const origins = pool.orderedWorkerOrigins();
    let last;
    for (let index = 0; index < origins.length; index++) {
        const origin = origins[index];
        const url = new URL(path, origin);
        for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, value);
        const attempts = path === "/api/health" ? 1 : (origins.length > 1 ? 1 : 2);
        for (let attempt = 0; attempt < attempts; attempt++) {
            signal?.throwIfAborted();
            const timeout = AbortSignal.timeout(path === "/api/health" ? 8000 : 55000);
            const started = Date.now();
            try {
                const response = await fetch(url, {
                    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                    cache: "no-store",
                    referrerPolicy: "no-referrer",
                    headers: { Accept: "application/json" }
                });
                let data;
                try { data = await response.json(); }
                catch {
                    const e = new Error("Некорректный ответ API (HTTP " + response.status + ")");
                    e.status = 502;
                    throw e;
                }
                if (!response.ok || !data?.ok) {
                    const code = data?.error?.code || String(response.status);
                    const message = code === "SEARCH_TIMEOUT"
                        ? "Сервер AppGallery не ответил вовремя. Попробуйте другое название или точный package name."
                        : data?.error?.message || "Ошибка API";
                    const e = new Error(code + ": " + message);
                    e.status = response.status;
                    e.code = code;
                    throw e;
                }
                pool.markSuccess(origin, Date.now() - started);
                return data;
            } catch (error) {
                if (signal?.aborted) throw error;
                last = error;
                if (error.code === "RESPONSE_TOO_LARGE") throw error;
                if (error.status && !isRetryableStatus(error.status)) throw error;
                pool.markFailure(origin);
                if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 300));
            }
        }
    }
    if (last?.status) throw last;
    throw new Error("Worker недоступен или превышено время ожидания. Повторите запрос.");
}

export function browserDownloadUrl(result) {
    const url = new URL("/api/v1/download", base());
    const params = {
        id: result.app.appId,
        package: result.app.packageName,
        version: result.app.versionName,
        versionCode: result.app.versionCode,
        region: result.serverRegion && result.requestedRegion === "auto" ? result.serverRegion : result.requestedRegion || "auto"
    };
    for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
    return url.href;
}

export const transport = pool;
export const api = Object.freeze({
    health: signal => request("/api/health", {}, signal),
    search: (q, signal, region = "auto") => request("/api/v1/search", { q, region }, signal),
    details: (id, signal, region = "auto") => request("/api/v1/details", { id, region }, signal),
    resolve: (id, packageName, signal, region = "auto") => request("/api/v1/resolve", { id, package: packageName, region }, signal)
});
