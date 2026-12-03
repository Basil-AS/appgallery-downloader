import { api } from "../api-patch.js?v=20261203-7";
import { parseInput } from "./common.js";
import { renderResults, renderDetails, renderDelivery } from "./render.js?v=20261203-7";
export function setup(dom) {
    let controller, sequence = 0;
    const region = () => dom.region?.value || "auto";
    function updateRegion(data) {
        if (dom.regionInfo) {
            const requested=(data.requestedRegion||region()).toUpperCase();
            const mismatch=["RU","CN"].includes(requested)&&data.storefront!==requested;
            dom.regionInfo.textContent = "Сервер: " + (data.serverRegion?.toUpperCase() || "—") + " · Страна каталога: " + (data.storefront || "не определена") + (mismatch ? " · Страна "+requested+" не подтверждена Huawei" : "");
        }
    }
    function begin() { controller?.abort(); controller = new AbortController(); return { signal: controller.signal, sequence: ++sequence }; }
    function current(task) { return task.sequence === sequence; }
    async function select(app, selectedRegion = region(), confirmed = null) {
        const task = begin(); dom.details.hidden = false; dom.details.textContent = "Загрузка карточки…"; dom.delivery.replaceChildren();
        try {
            const data = confirmed || await api.details(app.appId, task.signal, selectedRegion);
            if (!current(task)) return;
            if (app.packageName && data.app.packageName !== app.packageName) throw new Error("PACKAGE_MISMATCH: магазин вернул другой пакет");
            updateRegion(data);
            renderDetails(dom.details, data.app);
            const button = document.createElement("button"); button.type = "button"; button.className = "button primary"; button.textContent = "Получить APK"; button.disabled = !data.downloadAvailable;
            const controls = document.createElement("div"); controls.className = "family-app-buttons"; controls.append(button); dom.details.append(controls);
            if (!data.downloadAvailable) dom.delivery.textContent = "APK с подтверждённой версией недоступен в текущем storefront.";
            button.addEventListener("click", async () => {
                const resolve = begin(); button.disabled = true; dom.delivery.textContent = "Получение ссылки…";
                try { const result = await api.resolve(data.app.appId, data.app.packageName, resolve.signal, selectedRegion); if (current(resolve)) { updateRegion(result); renderDelivery(dom.delivery, result); } }
                catch (error) { if (current(resolve)) dom.delivery.textContent = error.message; }
                finally { if (current(resolve)) button.disabled = false; }
            });
        } catch (error) { if (current(task)) dom.details.textContent = error.message; }
    }
    async function search() {
        const task = begin(); dom.details.hidden = true; dom.delivery.replaceChildren(); dom.results.replaceChildren(); dom.status.textContent = "Поиск…";
        try {
            const selectedRegion = region();
            const query = parseInput(dom.input.value); const data = await api.search(query.value, task.signal, selectedRegion);
            if (!current(task)) return;
            dom.status.textContent = `Найдено: ${data.apps.length}. Storefront: ${data.storefront || "не указан"}.${data.complete ? "" : " Выдача ограничена кандидатами Huawei."}`;
            updateRegion(data);
            renderResults(dom.results, data.apps, app => select(app, selectedRegion));
            if (data.apps.length === 1 && ["id", "package"].includes(query.kind)) await select(data.apps[0], selectedRegion, typeof data.downloadAvailable==="boolean"?{...data,app:data.apps[0]}:null);
        } catch (error) { if (current(task)) { dom.status.textContent = error.message; if(dom.regionInfo) dom.regionInfo.textContent = "Не удалось получить каталог выбранного сервера."; } }
    }
    dom.region?.addEventListener("change", () => {
        begin();
        try { localStorage.setItem("appgallery-region",region()); } catch {}
        dom.details.hidden=true; dom.delivery.replaceChildren(); dom.results.replaceChildren(); dom.status.textContent="";
        if(dom.regionInfo) dom.regionInfo.textContent="Страна каталога определяется Huawei";
        if(dom.input.value.trim()) void search();
    });
    dom.input.addEventListener("input",()=>{begin();dom.details.hidden=true;dom.delivery.replaceChildren();dom.results.replaceChildren();dom.status.textContent=dom.input.value.trim()?"Нажмите «Найти» или Enter.":"";});
    dom.form.addEventListener("submit", event => { event.preventDefault(); void search(); });
    dom.clear.addEventListener("click", () => { begin(); dom.input.value = ""; dom.results.replaceChildren(); const empty = document.createElement("div"); empty.className = "empty-state"; empty.textContent = "Введите название, package name или ссылку AppGallery."; dom.results.append(empty); dom.details.hidden = true; dom.delivery.replaceChildren(); dom.status.textContent = ""; dom.input.focus(); });
    for (const chip of document.querySelectorAll("[data-example]")) chip.addEventListener("click", () => { dom.input.value = chip.dataset.example; void search(); });
}
