// Optional full end-to-end verification. Downloads only to a temporary directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiRequest, downloadApk } from "./client.mjs";

const pkg=process.env.PACKAGE || "com.huawei.smarthome";
const api=process.env.APPGALLERY_API || "direct";
const buildTools=process.env.ANDROID_BUILD_TOOLS;
if(!buildTools) throw new Error("Set ANDROID_BUILD_TOOLS to the Android SDK build-tools directory (aapt and apksigner).");
const tmp=await mkdtemp(join(tmpdir(),"appgallery-apk-"));
try {
    const data=await apiRequest(api,"/api/v1/resolve",{package:pkg,region:process.env.APPGALLERY_REGION||"auto"});
    if(process.env.APPGALLERY_REGION==="ru")assert.equal(data.storefront,"RU","Russian storefront must be confirmed");
    assert.equal(data.app.packageName,pkg);
    assert.equal(data.delivery.format,"apk");
    assert.equal(data.delivery.files.length,1);
    const file=await downloadApk(data.delivery.files[0],tmp);
    const size=(await stat(file)).size;
    if(data.delivery.files[0].size!=null) assert.equal(size,data.delivery.files[0].size,"APK file size mismatch");
    execFileSync("unzip",["-tq",file],{stdio:["ignore","pipe","pipe"],timeout:120000});
    const badging=execFileSync(join(buildTools,"aapt"),["dump","badging",file],{encoding:"utf8",timeout:120000,maxBuffer:4*1024*1024});
    const line=badging.split("\n").find(x=>x.startsWith("package: "))||"";
    const manifest={packageName:line.match(/\bname='([^']+)'/)?.[1],versionCode:line.match(/\bversionCode='([^']+)'/)?.[1],versionName:line.match(/\bversionName='([^']+)'/)?.[1]};
    assert.equal(manifest.packageName,pkg,"Manifest package mismatch");
    assert.equal(manifest.versionName,data.app.versionName,"Manifest versionName mismatch");
    if(data.app.versionCode!=null)assert.equal(manifest.versionCode,String(data.app.versionCode),"Manifest versionCode mismatch");
    const signature=execFileSync(join(buildTools,"apksigner"),["verify","--print-certs",file],{encoding:"utf8",timeout:180000,maxBuffer:1024*1024});
    const certs=[...signature.matchAll(/certificate SHA-256 digest:\s*([a-f0-9]{64})/gi)].map(m=>m[1].toLowerCase());
    assert.ok(certs.length,"No signer certificate digest");
    const hash=createHash("sha256"); for await(const chunk of createReadStream(file))hash.update(chunk);
    console.log(JSON.stringify({ok:true,storefront:data.storefront,...manifest,bytes:size,sha256:hash.digest("hex"),zipIntegrity:true,signatureVerified:true,signerCertificateSha256:certs}));
} finally { await rm(tmp,{recursive:true,force:true}); }
