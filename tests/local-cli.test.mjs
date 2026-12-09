import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createAdapter} from "../scripts/batch-core.mjs";
const names=["js/family.js","js/common.js","worker/appgallery.js","worker/search-relevance.js","worker/site-worker.js"];
test("bundled local AppGallery engine starts and uses no Worker when direct is selected",async()=>{
 const sources=await Promise.all(names.map(async p=>[p,await readFile(new URL("../"+p,import.meta.url),"utf8")]));
 const a=createAdapter("appgallery",{transport:"direct",region:"ru"},sources,async url=>{
  assert.ok(!new URL(url).hostname.endsWith(".workers.dev"));
  return Response.json({}, {status:429});
 });
 await assert.rejects(a.details("C113469599"),e=>e.status===429);
});
