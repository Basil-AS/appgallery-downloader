import { api } from "../api-patch.js?v=20261203-7";
import { setup } from "./actions.js?v=20261203-7";
const $ = selector => document.querySelector(selector);
const region=$("#appgalleryRegion");
try { const stored=localStorage.getItem("appgallery-region"); if([...region.options].some(o=>o.value===stored))region.value=stored; }catch{}
setup({ region, regionInfo: $("#appgalleryRegionInfo"), form: $("#searchForm"), input: $("#searchInput"), clear: $("#clearSearch"), results: $("#searchResults"), status: $("#searchStatus"), details: $("#appCard"), delivery: $("#delivery") });
api.health().then(data => { region.disabled = data.capabilities?.regionSelectionMode !== "server"; $("#apiStatus").textContent = data.configured ? "API доступен" : "API не настроен"; $("#apiStatus").dataset.kind = data.configured ? "ok" : "error"; }).catch(() => { region.disabled=false; $("#apiStatus").textContent = "API недоступен"; $("#apiStatus").dataset.kind = "error"; });

const initialPackage=new URLSearchParams(location.search).get("package");
if(initialPackage&&/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(initialPackage)){$("#searchInput").value=initialPackage;$("#searchInput").dispatchEvent(new Event("input",{bubbles:true}));$("#searchForm").requestSubmit();}
