import {cardMarkup as sharedCard,emptyMarkup,safeHttps} from "./family-components.js?v=2.1.0";
import { browserDownloadUrl } from "../api-patch.js?v=20261209-3";
import { formatBytes, canonicalDownloadName } from "./family.js";
import { readStreamWithProgress, triggerBlobDownload, createProgressWidget } from "./family-apks.js";
const el=(tag,txt,cls)=>{const e=document.createElement(tag);if(txt!=null)e.textContent=txt;if(cls)e.className=cls;return e};
const safeUrl=safeHttps;
function icon(app){const url=safeUrl(app.iconUrl||app.icon);if(!url)return el("div","APK","app-icon app-icon-placeholder");const i=el("img",null,"app-icon");i.src=url;i.alt="";i.loading="lazy";i.referrerPolicy="no-referrer";i.addEventListener("error",()=>i.replaceWith(el("div","APK","app-icon app-icon-placeholder")));return i}
function copy(txt,title="Скопировать package name"){const b=el("button",txt,"package-copy");b.type="button";b.title=title;b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(txt);b.textContent="Скопировано";setTimeout(()=>b.textContent=txt,1000)}catch{window.prompt("Скопируйте значение",txt)}});return b}
function copyBtn(label,value){const b=el("button",label,"button ghost small");b.type="button";b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(value);b.textContent="Скопировано";setTimeout(()=>b.textContent=label,1000)}catch{window.prompt("Скопируйте значение",value)}});return b}
function href(txt,url,cls){const u=safeUrl(url);if(!u)return null;const a=el("a",txt,cls);a.href=u;a.target="_blank";a.rel="noopener noreferrer";return a}
export function renderResults(container,apps,select){
  if(!apps.length){container.innerHTML=emptyMarkup("Ничего не найдено","Попробуйте другое название или точный package name.");return}
  container.innerHTML=apps.map(app=>sharedCard({packageName:app.packageName||app.appId,name:app.name,iconUrl:app.iconUrl||app.icon,developer:app.developer,description:app.description,
    fields:[["Версия",app.versionName||"—","version"],["Размер",formatBytes(app.size),"size"],["Android",app.minSdk||"—","android"],["ID",app.appId]],
    actions:[{id:"select-app",label:"Выбрать",primary:true},{label:"AppGallery ↗",href:"https://appgallery.huawei.com/app/"+encodeURIComponent(app.appId)}]})).join("");
  Array.from(container.querySelectorAll(".app-card")).forEach((card,index)=>{
    card.querySelector('[data-action="select-app"]').addEventListener("click",()=>select(apps[index]));
    const pkg=apps[index].packageName||apps[index].appId;card.querySelector(".package-copy").replaceWith(copy(pkg));
  });
}
export function renderDetails(container,app){container.replaceChildren();const h=el("div",null,"family-app-header"),t=el("div");t.append(el("h2",app.name||app.packageName),copy(app.packageName||app.appId));h.append(icon(app),t);container.append(h);const dl=el("dl",null,"family-details-grid");for(const [k,v] of [["ID",app.appId],["Разработчик",app.developer],["Версия",app.versionName],["Version code",app.versionCode],["Размер",formatBytes(app.size)],["Android API",app.minSdk],["Обновлено",app.releaseDate]]){dl.append(el("dt",k),el("dd",v??"—"))}container.append(dl);if(app.description){const d=el("details",null,"delivery-contents");d.append(el("summary","Описание"),el("p",app.description,"family-app-description"));container.append(d)}const a=href("AppGallery ↗","https://appgallery.huawei.com/app/"+encodeURIComponent(app.appId),"button ghost");if(a)container.append(a)}
export function renderDelivery(container,result){
  container.replaceChildren(el("h2","Файлы"));
  const d=result.delivery;
  const regionTag=result.requestedRegion&&result.requestedRegion!=="auto"?result.requestedRegion:(result.serverRegion||"");
  const finalName=canonicalDownloadName({packageName:result.app.packageName,versionName:result.app.versionName,versionCode:result.app.versionCode,store:"appgallery",region:regionTag,ext:"apk"});
  container.append(el("p","Версия: "+(result.app?.versionName||"—")+" · Регион: "+(result.storefront||"—")+" · Файл: "+finalName,"muted"));
  const widget=createProgressWidget(container);
  for(const f of d.files){
    const row=el("div",null,"family-delivery-file"),left=el("span");
    left.append(el("strong",finalName),el("span"," · "+formatBytes(f.size),"muted"));
    row.append(left);
    const btn=el("button","Скачать APK","button primary");btn.type="button";
    btn.addEventListener("click",async()=>{
      btn.disabled=true;
      const directUrl=safeUrl(f.url);
      if(directUrl&&(!f.size||Number(f.size)<=512*1024*1024)){
        widget.start(`Загрузка APK напрямую с CDN Huawei…`);
        try{
          const resp=await fetch(directUrl,{credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(600000)});
          const blob=await readStreamWithProgress(resp,{expectedSize:Number(f.size||0),onProgress:(loaded,total)=>widget.update({label:`Загрузка APK: ${finalName}`,loaded,total,detail:"Прямой CDN"})});
          triggerBlobDownload(blob,finalName);
          widget.done("APK загружен напрямую в браузере",finalName);
          btn.disabled=false;
          return;
        }catch{widget.hide();}
      }
      btn.disabled=false;
      const a=href("Скачать APK",browserDownloadUrl(result),"button primary");
      if(a){a.removeAttribute("target");a.download=finalName;document.body.append(a);a.click();a.remove();}
    });
    row.append(btn);
    container.append(row);
  }
  const rawDetails=el("details",null,"family-disclosure family-raw-menu");
  rawDetails.append(el("summary","Сырые ссылки и данные магазина"));
  const body=el("div",null,"family-raw-body"),list=el("div",null,"family-raw-list");
  for(const f of d.files){
    const r=el("div",null,"family-raw-row"),info=el("div",null,"family-raw-info"),acts=el("div",null,"family-raw-actions");
    info.append(el("strong",f.name||finalName),el("small",`${formatBytes(f.size)} · CDN Huawei`));
    const direct=href("Прямая CDN ↗",f.url,"button ghost small");
    if(direct)acts.append(direct);
    if(f.url)acts.append(copyBtn("Копировать URL",f.url));
    r.append(info,acts);list.append(r);
  }
  const storeRow=el("div",null,"family-raw-row"),storeInfo=el("div",null,"family-raw-info"),storeActs=el("div",null,"family-raw-actions");
  const storeLink="https://appgallery.huawei.com/app/"+encodeURIComponent(result.app.appId);
  storeInfo.append(el("strong","Страница в AppGallery"),el("small",storeLink));
  const openStore=href("Открыть магазин ↗",storeLink,"button ghost small");
  if(openStore)storeActs.append(openStore);
  storeActs.append(copyBtn("CLI-команда",`node download_appgallery.mjs ${result.app.packageName}${regionTag?` --region ${regionTag}`:""}`));
  storeRow.append(storeInfo,storeActs);list.append(storeRow);
  const metaJson=JSON.stringify({store:"appgallery",finalFile:finalName,app:result.app,storefront:result.storefront,serverRegion:result.serverRegion,files:d.files.map(f=>({name:f.name,size:f.size,url:f.url}))},null,2);
  const jsonBlock=el("pre",metaJson,"family-raw-json");
  body.append(list,jsonBlock);
  rawDetails.append(body);
  container.append(rawDetails,el("p","Оригинальный APK загружается с CDN Huawei. Подпись издателя браузером не проверяется.","muted"));
}
