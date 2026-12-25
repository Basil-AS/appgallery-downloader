# Downloader family v2.2.0

Three independent repositories and deployments; no runtime dependency on another store. Canonical shared files: rustore-downloader/main after parity PR merge. Keep the registry (`js/family.js`), resilient transport pool (`js/family-transport.js`), shared UI (`js/family-ui.js`, `js/family-components.js`), all common CSS, CLI core/build scripts and parity tests byte-identical as enumerated by `scripts/check-family.mjs`. The canonical CLI filenames are `download_rustore.mjs`, `download_googleplay.mjs` and `download_appgallery.mjs`; `download.mjs` is a generated identical compatibility alias. Branches: RuStore `main`, Google Play `master`, AppGallery `master`.

## Target interface

| Route | Request | Response |
|---|---|---|
| `/api/health` | GET | Adapter, capabilities, readiness, `resilienceVersion: "2.2.0"` (not proof of live upstream) |
| `/api/v1/search` | GET `q`, `region` | `ok`, `store`, `apiVersion`, `apps`, `storefront`, `complete` |
| `/api/v1/details` | GET `id` or `package` | `app`, `storefront`, `downloadAvailable` |
| `/api/v1/resolve` | GET `id` or `package` | `app`, `storefront`, `delivery` |
| `/api/v1/download` | GET `id`, `package`, `version` | `302` redirect to verified official CDN (no arbitrary proxy) |

Resilience contract (`v2.2.0`):
- Transport modes: `auto`, `worker`, `fallback`, `direct` with adaptive per-origin circuit breaker (`15s → 30s → 60s`).
- Multi-worker mirror failover via UI (`#familyTools` → «Транспорт и резерв»), URL query `?worker=`, CLI `--worker` / `--fallback-worker` / `APK_FAMILY_FALLBACK_WORKERS`, and `health` subcommand.
- Canonical final filenames: `<package>-<versionName>-<versionCode>-<store>[-<arch|region>].apk|.apks` via `canonicalDownloadName()` in `js/family.js`.

app: store, appId, packageName, name, developer, versionName, versionCode, size (bytes), minSdk, releaseDate, iconUrl, description, storeUrl. Optional/unknown values null. delivery: format apk/apks, abi (null if unknown), verified (false unless explicitly verified), files [{kind,name,url,size}]. Error: {ok:false,store,error:{code,message}}. API must distinguish invalid input, not found, ambiguity, rate limit, upstream unavailable, and delivery unavailable. Never fabricate version, ABI, region, or successful download. Exact package matches must be confirmed by detail response. Prefix results only filter observed candidates. Never expose a general proxy. Existing RuStore raw API and Play auth/FDFE remain compatible; v1 adapters for them are a subsequent change, not currently implemented by this contract.

## Delivery milestones

1. AppGallery implementation, unit tests, build, Worker deployment config, static frontend, CLI, smoke runner. Coordinated PRs for shared module and reciprocal links in both existing repos.
2. Run direct protocol smoke, deploy AppGallery Worker, run public Worker smoke, confirm real APK version/package and signature (apksigner verify --print-certs, aapt dump badging or equivalent). Probe localized search and package redirect; document observed variations and correct adapter. Pages may be published before Worker deployment but must clearly show offline backend.
3. Implement compatible v1 API adapters in RuStore and Play without removing existing routes. Google Play's authentication and device profiles remain store-specific; do not make a breaking migration. Add shared contract tests for all three and publish synchronized changes.
4. Unify base UI tokens, keyboard search/suggestions, retry and cancellation behavior, CLI manifests and integrity checks progressively, keeping store capabilities explicit. Add weekly parity CI once all repos are present.
