// Huawei may return recommendations in place of keyword hits. Require a
// title or package match; do not treat description-only or category hits as apps
// matching the search. No fixed app IDs or synthetic catalog records.
const CYR=Object.freeze({а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"kh",ц:"ts",ч:"ch",ш:"sh",щ:"shch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya"});
const plain=value=>String(value??"").normalize("NFKC").toLowerCase().replace(/[\u0400-\u04ff]/g,c=>CYR[c]??c).normalize("NFKD").replace(/\p{M}/gu,"");
const words=value=>plain(value).match(/[\p{L}\p{N}]+/gu)||[];
const aliases=Object.freeze({vk:["vk","vkontakte"],vkontakte:["vk","vkontakte"],yandex:["yandex","yandeks"],yandeks:["yandex","yandeks"],"2gis":["2gis","dgis","dublgis"]});
function wordMatch(hay,needle){
    const choices=aliases[needle]||[needle];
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
export async function searchRelevant(client,query){
    const initial=await client.search(query);
    let apps=rankRelevant(initial.apps,query);
    const alt=alternateQuery(query);
    if(apps.length||!alt)return {...initial,apps,upstreamCount:initial.apps.length,filteredCount:initial.apps.length-apps.length};
    const fallback=await client.search(alt);
    apps=rankRelevant(fallback.apps,query);
    return {...fallback,apps,upstreamCount:fallback.apps.length,filteredCount:fallback.apps.length-apps.length};
}
