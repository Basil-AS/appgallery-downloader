export { escapeHtml, formatBytes, FAMILY_VERSION, STORES } from "./family.js";
export const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
export const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*\.$/;
export const APP_ID_RE = /^C\d{1,20}$/;
const LINK_HOSTS = new Set(["appgallery.huawei.com", "appgallery.cloud.huawei.com", "appgallery.huawei.ru"]);
export function parseInput(input) {
    const value = String(input ?? "").normalize("NFKC").trim();
    if (!value || value.length > 300 || /[\u0000-\u001f\u007f|]/u.test(value)) throw new Error("Введите корректный запрос (до 300 символов)");
    if (APP_ID_RE.test(value.toUpperCase())) return { kind: "id", value: value.toUpperCase() };
    if (PACKAGE_RE.test(value)) return { kind: "package", value };
    if (PREFIX_RE.test(value)) return { kind: "prefix", value };
    if (/^https?:\/\//i.test(value)) {
        const url = new URL(value);
        if (url.protocol !== "https:" || !LINK_HOSTS.has(url.hostname) || url.port || url.username || url.password) throw new Error("Поддерживаются только ссылки AppGallery по HTTPS");
        const path = url.hash.startsWith("#/") ? url.hash.slice(1).split("?")[0] : url.pathname;
        const id = path.match(/^\/(?:app|appdl|outGoingApp|marketshare\/app)\/(C\d{1,20})\/?$/i)?.[1];
        if (id) return { kind: "id", value: id.toUpperCase() };
        const pkg = path==="/app/detail"?url.searchParams.get("id"):url.searchParams.get("pkgName");
        if (["/appDetail","/app/detail"].includes(path) && PACKAGE_RE.test(pkg ?? "")) return { kind: "package", value: pkg };
        throw new Error("В ссылке нет идентификатора приложения");
    }
    return { kind: "name", value };
}
export function storeUrl(id) { return `https://appgallery.huawei.com/app/${id}`; }
