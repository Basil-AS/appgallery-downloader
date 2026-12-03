import {createClient} from "../worker/appgallery.js";
const worker="https://appgallery-downloader.basil-as.workers.dev";
const cases=[["Яндекс","com.yandex."],["Yandex","ru.yandex."],["ВКонтакте","com.vkontakte.android"],["VK","com.vkontakte.android"],["Telegram","org.telegram.messenger"],["2ГИС","ru.dublgis.dgismobile"],["com.vkontakte.android","com.vkontakte.android"],["ru.yandex.yandexmaps","ru.yandex.yandexmaps"],["ru.yandex.searchplugin","ru.yandex.searchplugin"]];
function summary(apps){return apps.slice(0,20).map(a=>[a.name,a.packageName,a.appId])}
async function inspect(region,q,pkg){
 try{
 const u=new URL("/api/v1/search",worker);u.searchParams.set("q",q);u.searchParams.set("region",region);
 const r=await fetch(u,{signal:AbortSignal.timeout(90000)}),d=await r.json();console.log(JSON.stringify({kind:"production",region,q,status:r.status,zone:d.storefront,host:d.serverRegion,match:d.apps?.some(a=>pkg.endsWith(".")?a.packageName?.startsWith(pkg):a.packageName===pkg),apps:summary(d.apps||[]),error:d.error}));
 }catch(e){console.log(JSON.stringify({kind:"production",region,q,error:e.message}))}
}
for(const region of ["ru","eu","cn"]){await Promise.all(cases.map(([q,pkg])=>inspect(region,q,pkg)))}
const hosts={ru:"store-drru.hispace.dbankcloud.ru",eu:"store-dre.hispace.dbankcloud.com"};
// Compare only public anonymous protocol parameters. Never record signs, IDs or URLs.
const profiles=[
 ["baseline",{}],["locale",{"locale":"ru_RU"}],["country",{"locale":"ru_RU","country":"RU"}],["countryCode",{"locale":"ru_RU","countryCode":"RU"}],["serviceZone",{"locale":"ru_RU","serviceZone":"RU"}],["zoneCode",{"locale":"ru_RU","zone":"RU"}],["mcc",{"locale":"ru_RU","mcc":"250","mnc":"01"}],["combined",{"locale":"ru_RU","country":"RU","countryCode":"RU","serviceZone":"RU","mcc":"250","mnc":"01"}]
];
for(const region of ["ru","eu"]){
 for(const [label,extra]of profiles){
 try{
 const trace=async(u,init)=>{
  const body=new URLSearchParams(init.body),method=body.get("method");for(const[k,v]of Object.entries(extra))body.set(k,v);
  // A true baseline has no explicit country overrides.
  if(!("serviceZone"in extra))body.delete("serviceZone");
  if(!("locale"in extra))body.set("locale","en_US");
  const res=await fetch(u,{...init,body});
  if(method==="client.front2"){const d=await res.clone().json().catch(()=>({}));console.log(JSON.stringify({kind:"front",region,label,status:res.status,zone:d.serviceZone,rtnCode:d.rtnCode,keys:Object.keys(d).slice(0,50)}))}
  return res;
 };
 const c=createClient(trace,{region});
 const r=await c.search("ВКонтакте");console.log(JSON.stringify({kind:"variant",region,label,zone:r.storefront,apps:summary(r.apps).slice(0,8),match:r.apps.some(a=>a.packageName==="com.vkontakte.android")}));
 }catch(e){console.log(JSON.stringify({kind:"variant",region,label,error:e.code||e.message}))}
 }
}
