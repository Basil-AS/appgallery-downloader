import { formatBytes } from "./common.js";
const make = (tag, text, className) => { const el = document.createElement(tag); if (text != null) el.textContent = text; if (className) el.className = className; return el; };
export function renderResults(container, apps, select) {
    container.replaceChildren();
    if (!apps.length) { container.append(make("p", "Ничего не найдено в текущей выдаче.", "muted")); return; }
    for (const app of apps) {
        const button = make("button", null, "result"); button.type = "button";
        const name = make("strong", app.name); const pkg = make("span", app.packageName || app.appId, "muted");
        button.append(name, pkg); button.addEventListener("click", () => select(app)); container.append(button);
    }
}
export function renderDetails(container, app) {
    container.replaceChildren(make("h2", app.name), make("p", app.packageName || app.appId, "muted"));
    const dl = make("dl");
    for (const [label, value] of [["AppGallery ID", app.appId], ["Версия", app.versionName], ["Код версии", app.versionCode], ["Размер", formatBytes(app.size)], ["Разработчик", app.developer], ["Дата обновления", app.releaseDate]]) dl.append(make("dt", label), make("dd", value ?? "—"));
    container.append(dl);
    if (app.description) container.append(make("p", app.description));
    const a = make("a", "Открыть в AppGallery ↗", "secondary-action"); a.href = `https://appgallery.huawei.com/app/${app.appId}`; a.target = "_blank"; a.rel = "noopener noreferrer"; container.append(a);
}
export function renderDelivery(container, result) {
    container.replaceChildren(make("h3", "Оригинальный APK"));
    for (const file of result.delivery.files) {
        const link = make("a", `Скачать ${file.name}`, "primary-action"); link.href = file.url; link.rel = "noopener noreferrer"; link.referrerPolicy = "no-referrer"; container.append(link);
    }
    container.append(make("p", "Временная ссылка CDN Huawei. ABI и подпись не проверены; при истечении ссылки повторите получение.", "muted"));
}
