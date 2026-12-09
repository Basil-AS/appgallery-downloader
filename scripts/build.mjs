import { cp, mkdir, rm } from "node:fs/promises";
const root = new URL("../", import.meta.url), out = new URL("dist/", root);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const asset of ["index.html", "favicon.svg", "favicon.png", ".nojekyll", "api-patch.js", "css", "js", "LICENSE", "NOTICE", "download_appgallery.mjs", "download.mjs"]) await cp(new URL(asset, root), new URL(asset, out), { recursive: true });
console.log("Static assets prepared in dist/");
