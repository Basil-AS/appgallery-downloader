import { parseArgs } from "node:util";
import { parseInput } from "../js/common.js";
import { apiRequest, DEFAULT_API, downloadApk } from "./client.mjs";
try {
    const { values, positionals } = parseArgs({options:{api:{type:"string",default:process.env.APPGALLERY_API || DEFAULT_API},direct:{type:"boolean"},region:{type:"string",default:"auto"},output:{type:"string",default:"apk"},help:{type:"boolean",short:"h"}},allowPositionals:true});
    const [command,...args]=positionals; const input=args.join(" "), api=values.direct?"direct":values.api;
    if(values.help || !command) console.log("Usage: node scripts/appgallery-download.mjs search|resolve|download QUERY [--direct | --api URL] [--output DIR] [--region auto|eu|ru|cn|asia]");
    else if(command==="search") console.log(JSON.stringify(await apiRequest(api,"/api/v1/search",{q:input,region:values.region}),null,2));
    else if(["resolve","download"].includes(command)) {
        const q=parseInput(input); if(!["id","package"].includes(q.kind)) throw new Error("Use exact package, C-ID or AppGallery link");
        const data=await apiRequest(api,"/api/v1/resolve",{...(q.kind==="id"?{id:q.value}:{package:q.value}),region:values.region});
        if(command==="resolve") console.log(JSON.stringify(data,null,2));
        else for(const file of data.delivery.files) console.log(await downloadApk(file,values.output));
    } else throw new Error("Unknown command");
} catch(error) { console.error(error.message); process.exitCode=1; }
