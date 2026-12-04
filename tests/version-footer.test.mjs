import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const {version} = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("public AppGallery footer displays actual package version and links to release", () => {
    const footer = page.slice(page.indexOf("<footer"), page.indexOf("</footer>") + "</footer>".length);
    assert.ok(footer, "site footer must exist");
    assert.ok(footer.includes('· версия <a '), "footer version label is missing");
    assert.ok(footer.includes(`>v${version}</a>`), "footer must match package.json version");
    assert.ok(footer.includes(`/releases/tag/v${version}`), "version must point to its release");
});
