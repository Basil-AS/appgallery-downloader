import { api } from "../api-patch.js";
import { setup } from "./actions.js";
const $ = selector => document.querySelector(selector);
setup({ form: $("#searchForm"), input: $("#searchInput"), clear: $("#clearSearch"), results: $("#searchResults"), status: $("#searchStatus"), details: $("#appCard"), delivery: $("#delivery") });
api.health().then(data => { $("#apiStatus").textContent = data.configured ? "API доступен" : "API не настроен"; $("#apiStatus").dataset.kind = data.configured ? "ok" : "error"; }).catch(() => { $("#apiStatus").textContent = "API недоступен"; $("#apiStatus").dataset.kind = "error"; });
