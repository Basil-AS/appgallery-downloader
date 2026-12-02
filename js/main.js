import { api } from "../api-patch.js";
import { setup } from "./actions.js";
const $ = selector => document.querySelector(selector);
setup({ form: $("#searchForm"), input: $("#searchInput"), clear: $("#clearSearch"), results: $("#searchResults"), status: $("#searchStatus"), details: $("#appCard"), delivery: $("#delivery") });
api.health().then(data => { $("#apiStatus").textContent = data.configured ? "Worker доступен · Huawei проверяется при поиске" : "Worker не настроен"; }).catch(() => { $("#apiStatus").textContent = "Worker недоступен. Проверьте конфигурацию и deployment."; });
