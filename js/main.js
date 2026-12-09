import { api } from "../api-patch.js?v=20261209-3";
import { setup } from "./actions.js?v=20261209-3";
import { parseInput } from "./common.js?v=20261208-1";
const $ = selector => document.querySelector(selector);
const region=$("#appgalleryRegion");
try { const stored=localStorage.getItem("appgallery-region"); if([...region.options].some(o=>o.value===stored))region.value=stored; }catch{}
setup({ region, regionInfo: $("#appgalleryRegionInfo"), form: $("#searchForm"), input: $("#searchInput"), clear: $("#clearSearch"), results: $("#searchResults"), status: $("#searchStatus"), details: $("#appCard"), delivery: $("#delivery") });
api.health().then(data => { region.disabled = data.capabilities?.regionSelectionMode !== "server"; $("#apiStatus").textContent = data.configured ? "API доступен" : "API не настроен"; $("#apiStatus").dataset.kind = data.configured ? "ok" : "error"; }).catch(() => { region.disabled=false; $("#apiStatus").textContent = "API недоступен"; $("#apiStatus").dataset.kind = "error"; });

const params=new URLSearchParams(location.search);
const initialRegion=params.get("region");
if(initialRegion&&[...region.options].some(o=>o.value===initialRegion))region.value=initialRegion;
const initialQuery=params.get("q")||params.get("url")||params.get("id")||params.get("package");
if(initialQuery){
    try { parseInput(initialQuery); $("#searchInput").value=initialQuery; $("#searchInput").dispatchEvent(new Event("input",{bubbles:true})); $("#searchForm").requestSubmit(); }
    catch(error){ $("#searchStatus").textContent=error.message; }
}
