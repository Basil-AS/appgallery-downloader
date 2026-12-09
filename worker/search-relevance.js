// Huawei may return recommendations in place of keyword hits. Require a
// title or package match; do not treat description-only or category hits as apps
// matching the search. No fixed app IDs or synthetic catalog records.
const CYR=Object.freeze({а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"kh",ц:"ts",ч:"ch",ш:"sh",щ:"shch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya"});
const plain=value=>String(value??"").normalize("NFKC").toLowerCase().replace(/[\u0400-\u04ff]/g,c=>CYR[c]??c).normalize("NFKD").replace(/\p{M}/gu,"");
const words=value=>plain(value).match(/[\p{L}\p{N}]+/gu)||[];
// Search hints are not catalog entries: every result must come from Huawei
// and exact lookups confirm its package on the requested server.
const hints = Object.freeze({
    "ru.oneme.app":["МАКС","MAX"],
    "com.vkontakte.android":["ВКонтакте","VK"],
    "ru.yandex.yandexmaps":["Яндекс Карты","Yandex Maps"],
    "ru.yandex.weatherplugin":["Яндекс Погода","Yandex Weather"],
    "ru.yandex.searchplugin":["Яндекс Старт","Yandex Start","Яндекс"],
    "com.yandex.browser":["Яндекс Браузер","Yandex Browser"],
    "com.yandex.searchapp":["Яндекс с Алисой","Yandex with Alice"],
    "org.telegram.messenger":["Telegram","Телеграм"],
    "ru.dublgis.dgismobile":["2ГИС","2GIS"],
    "com.huawei.smarthome":["AI Life","智慧生活"],
    "com.huawei.health":["Huawei Health","运动健康"]
});
// A public publisher/store link is a discovery hint, not a catalog record.
// Verify the returned C-ID AND package against Huawei before using it.
const officialIds=Object.freeze({"ru.oneme.app":"C113469599"});
export const officialIdHint=pkg=>Object.hasOwn(officialIds,pkg)?officialIds[pkg]:null;
const observedIds=Object.freeze({"com.vkontakte.android":"C101104117","ru.yandex.yandexmaps":"C101236689","ru.yandex.weatherplugin":"C101219645","ru.yandex.searchplugin":"C100506321","org.telegram.messenger":"C101184875","ru.dublgis.dgismobile":"C100888583","com.huawei.health":"C10414141","com.huawei.smarthome":"C10406921"});
export const observedIdHint=pkg=>Object.hasOwn(observedIds,pkg)?observedIds[pkg]:null;
export const officialNameHint=query=>/^(?:макс|max)$/iu.test(String(query).normalize("NFKC").trim())?"ru.oneme.app":null;
export const packageHints = pkg => Object.hasOwn(hints,pkg)?hints[pkg]:[];
// A package is an identity, not necessarily an indexed catalog keyword.
// Generate bounded human-readable discovery queries; never accept an
// application unless the exact package and C-ID are subsequently verified.
export function packageQueries(pkg){
    const parts=pkg.split(".");
    const human=value=>value.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim();
    const token=human(parts.at(-1));
    const stem=token.replace(/(?:\s*)(?:plugin|application|client|mobile|service)$/i,"").trim();
    const ignored=new Set(["com","org","net","ru","io","dev","app","apps","android","mobile","client","plugin"]);
    const brand=parts.slice(0,-1).reverse().find(p=>p.length>=2&&!ignored.has(p.toLowerCase()));
    const usable=value=>value.length>=3&&!ignored.has(value.toLowerCase());
    const variants=[];
    if(brand&&usable(stem||token))variants.push(human(brand)+" "+(stem||token));
    if(stem!==token&&usable(stem))variants.push(stem);
    return [...new Set([pkg,...(token.length>=3?[token]:[]),...packageHints(pkg),...variants])].slice(0,6);
}
function primaryPackage(query){
    const key=words(query).join(" ");
    for(const [pkg,names] of Object.entries(hints)){
        if(names.some(name=>words(name).join(" ")===key)&&key!=="yandeks"&&key!=="yandex")return pkg;
    }
    return key==="vk"||key==="vkontakte"?"com.vkontakte.android":null;
}
const aliases=Object.freeze({vk:["vk","vkontakte"],vkontakte:["vk","vkontakte"],yandex:["yandex","yandeks"],yandeks:["yandex","yandeks"],"2gis":["2gis","dgis","dublgis"]});

// Russian Huawei short queries often return only sibling apps. Supplement the
// *real* RU search with alternate spelling/official names; never manufacture
// catalog entries or borrow an app from a foreign storefront.
export function ruSupplementalQueries(query, foundApps = []) {
    const key=words(query).join(" ");
    const present=pkg=>foundApps.some(app=>app.packageName===pkg);
    const original=String(query??"").normalize("NFKC").trim().toLowerCase();
    let alternatives=[];
    if(key==="vk" || key==="vkontakte") {
        if(present("com.vkontakte.android"))return [];
        alternatives=["ВКонтакте","VK"];
    } else if(key==="yandeks" || key==="yandex") {
        if(present("ru.yandex.searchplugin") || present("com.yandex.searchapp"))return [];
        alternatives=["Яндекс Старт","Yandex"];
    } else if(/[А-Яа-яЁё]/u.test(query)) {
        // Other Russian queries may have catalog names only in Latin letters.
        // Transliteration is used for discovery, not as a fabricated result.
        const roman=(plain(query).match(/[a-z0-9]+/g)||[]).join(" ");
        if(roman && roman!==original)alternatives=[roman];
    }
    return alternatives.filter(variant=>variant.toLowerCase()!==original);
}

function wordMatch(hay,needle){
    const choices=Object.hasOwn(aliases,needle)?aliases[needle]:[needle];
    for(const word of choices){
        if(hay===word)return 3;
        if(word.length>=4&&hay.startsWith(word))return 2;
        if(/\p{Script=Han}/u.test(word)&&word.length>=2&&hay.includes(word))return 2;
    }
    return 0;
}
export function relevance(app,query){
    const q=words(query), name=words(app.name), pkg=words(app.packageName);
    if(!q.length||!app.appId)return 0;
    if(app.packageName===primaryPackage(query))return 2000;
    // For a broad Yandex brand query, rank the real main app above
    // narrower siblings such as Yandex Direct, if Huawei returned it.
    if(["yandeks","yandex"].includes(q.join(" ")) &&
        ["ru.yandex.searchplugin","com.yandex.searchapp"].includes(app.packageName))return 1500;
    let score=0;
    for(const term of q){
        const title=Math.max(0,...name.map(word=>wordMatch(word,term)));
        const packageMatch=Math.max(0,...pkg.map(word=>wordMatch(word,term)));
        if(!title&&!packageMatch)return 0;
        score+=title*4+packageMatch*3;
    }
    if(q.join(" ")===name.join(" "))score+=1000;
    if(q.every((term,i)=>name[i]&&wordMatch(name[i],term)>0))score+=50;
    return score;
}
export function rankRelevant(apps,query){
    return apps.map((app,index)=>({app,index,score:relevance(app,query)}))
        .filter(row=>row.score>0).sort((a,b)=>b.score-a.score||a.index-b.index).map(row=>row.app);
}
export function alternateQuery(query){
    const key=words(query).join(" ");
    const variants={vk:"ВКонтакте",vkontakte:"VK",yandex:"Яндекс",yandeks:"Yandex","2gis":/\p{Script=Cyrillic}/u.test(query)?"2GIS":"2ГИС"};
    return variants[key]&&plain(variants[key])!==plain(query)?variants[key]:
        variants[key]&&variants[key].toLowerCase()!==query.toLowerCase()?variants[key]:null;
}
export async function searchRelevant(client,query,resolveExact){
    let initial, initialError=null;
    try { initial=await client.search(query); }
    catch(error) {
        if(error.code==="RATE_LIMITED")throw error;
        initialError=error;
        initial={apps:[],storefront:null,serverRegion:null};
    }
    let all=[...initial.apps],rawCount=all.length;
    const primary=primaryPackage(query),alt=alternateQuery(query);
    const hasPrimary=()=>primary&&all.some(a=>a.packageName===primary);
    const extra=alt||packageHints(primary).find(name=>name.toLowerCase()!==query.toLowerCase());
    if(extra && (initialError || (primary ? !hasPrimary() : !rankRelevant(all,query).length))){
        try {
            const fallback=await client.search(extra);
            if(!initial.storefront||fallback.storefront===initial.storefront){
                if(!initial.storefront)initial=fallback;
                rawCount+=fallback.apps.length;
                all.push(...fallback.apps);
            }
        } catch(error) {
            if(error.code==="RATE_LIMITED")throw error;
            if(!initialError&&!rankRelevant(all,query).length)initialError=error;
        }
    }
    if(primary&&!hasPrimary()&&resolveExact){
        try {
            const detail=await resolveExact(primary);
            if(!initial.storefront||detail.storefront===initial.storefront){
                if(!initial.storefront)initial={...initial,storefront:detail.storefront,serverRegion:detail.serverRegion};
                all.push(detail.app);rawCount++;
            }
        }catch(error){
            if(error.code==="RATE_LIMITED")throw error;
            if(!["NOT_FOUND","PACKAGE_MISMATCH","DELIVERY_UNAVAILABLE"].includes(error.code)&&!rankRelevant(all,query).length)initialError??=error;
        }
    }
    const unique=[...new Map(all.map(app=>[app.appId,app])).values()];
    const apps=rankRelevant(unique,query);
    if(initialError&&!apps.length)throw initialError;
    return {...initial,apps,upstreamCount:rawCount,filteredCount:unique.length-apps.length,degraded:Boolean(initialError)};
}
