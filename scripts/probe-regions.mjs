import { parseSearch } from "../worker/appgallery.js";
import { randomBytes } from "node:crypto";
const hosts={EU:"store-dre.hispace.dbankcloud.com",RU:"store-drru.hispace.dbankcloud.ru",CN:"store-drcn.hispace.dbankcloud.com",ASIA:"store-dra.hispace.dbankcloud.com"};
const cases=[
 ["auto",hosts.EU,{}],
 ["ru-serviceZone-eu",hosts.EU,{serviceZone:"RU",locale:"ru_RU"}],
 ["ru-serviceZone-ru",hosts.RU,{serviceZone:"RU",locale:"ru_RU"}],
 ["de-serviceZone",hosts.EU,{serviceZone:"DE",locale:"de_DE"}],
 ["ru-country",hosts.RU,{country:"RU",locale:"ru_RU"}],
 ["ru-zone",hosts.RU,{zone:"RU",locale:"ru_RU"}],
 ["ru-host-only",hosts.RU,{}],
 ["cn-serviceZone",hosts.CN,{serviceZone:"CN",locale:"zh_CN"}],
 ["in-serviceZone",hosts.ASIA,{serviceZone:"IN",locale:"en_IN"}]
];
for(const [label,host,fields] of cases){
 try{
   const deviceId=randomBytes(32).toString("hex");
   const common={ver:"1.1",locale:"en_US",serviceType:"0",ts:String(Date.now()),net:"1",brand:"google",manufacturer:"Google",subBrand:"0",deviceId,deviceIdType:"9"};
   async function call(method,params){
     const response=await fetch("https://"+host+"/hwmarket/api/clientApi",{method:"POST",headers:{"User-Agent":"HiSpace##16.5.1.301##google##Pixel 8 Pro",Accept:"application/json","Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(Object.entries({...common,method,...params,...fields}).sort(([a],[b])=>a.localeCompare(b))),redirect:"error",signal:AbortSignal.timeout(15000)});
     if(!response.ok)throw new Error("HTTP "+response.status);return response.json();
   }
   const front=await call("client.front2",{version:"16.5.1",versionCode:"160501301",packageName:"com.huawei.appmarket",zone:"1",phoneType:"Pixel 8 Pro",firmwareVersion:"16",isFirstLaunch:"1",oobe:"0",needServiceZone:"1"});
   const info={case:label,host,zone:front.serviceZone||null,code:front.rtnCode,signPresent:Boolean(front.sign)};
   if(front.sign){
      for(const q of ["SberBank","AI Life"]){
        const raw=await call("client.getTabDetail",{sign:front.sign,uri:"searchApp|"+q,maxResults:"25",reqPageNum:"1",isSupportPage:"1"});
        info[q]={code:raw.rtnCode,zone:raw.serviceZone||null,apps:String(raw.rtnCode)==="0"?parseSearch(raw).slice(0,8).map(a=>[a.packageName,a.appId]):[]};
      }
      const raw=await call("client.appDetailById",{id:"C10406921",sign:front.sign});const d=raw.detailInfo?.[0];info.detail={code:raw.rtnCode,zone:raw.serviceZone||null,package:d?.package||d?.packageName||null,version:d?.versionName||null,apk:Boolean(d?.url)};
   }
   console.log(JSON.stringify(info));
 }catch(e){console.log(JSON.stringify({case:label,host,error:e.message.slice(0,140)}))}
}
