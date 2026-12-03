import { api } from "../api-patch.js?v=20261203-6";
import { setup } from "./actions.js?v=20261203-6";
const $ = selector => document.querySelector(selector);
const region=$("#appgalleryRegion");
try { const stored=localStorage.getItem("appgallery-region"); if([...region.options].some(o=>o.value===stored))region.value=stored; }catch{}
setup({ region, regionInfo: $("#appgalleryRegionInfo"), form: $("#searchForm"), input: $("#searchInput"), clear: $("#clearSearch"), results: $("#searchResults"), status: $("#searchStatus"), details: $("#appCard"), delivery: $("#delivery") });
api.health().then(data => { region.disabled = data.capabilities?.regionSelectionMode !== "server"; if(region.disabled)region.value="auto"; $("#apiStatus").textContent = data.configured ? "API доступен" : "API не настроен"; $("#apiStatus").dataset.kind = data.configured ? "ok" : "error"; }).catch(() => { region.disabled=true; region.value="auto"; $("#apiStatus").textContent = "API недоступен"; $("#apiStatus").dataset.kind = "error"; });
