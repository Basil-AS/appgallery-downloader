# AppGallery APK Downloader

[![Release](https://img.shields.io/github/v/release/Basil-AS/appgallery-downloader?style=flat-square)](https://github.com/Basil-AS/appgallery-downloader/releases/latest)
[![Verify web app](https://github.com/Basil-AS/appgallery-downloader/actions/workflows/verify.yml/badge.svg)](https://github.com/Basil-AS/appgallery-downloader/actions/workflows/verify.yml)
[![Browser & CLI](https://github.com/Basil-AS/appgallery-downloader/actions/workflows/ui-smoke.yml/badge.svg)](https://github.com/Basil-AS/appgallery-downloader/actions/workflows/ui-smoke.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)](./LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=node.js&logoColor=white)](./download_appgallery.mjs)

Неофициальный открытый инструмент для поиска Android-приложений **Huawei AppGallery** с выбором региона каталога (`auto`, `ru`, `eu`, `cn`, `asia`) и получения оригинальных APK в браузере и через консольный скрипт. Не зеркало APK и не AppGallery Connect API.

[Веб-интерфейс](https://basil-as.github.io/appgallery-downloader/) · [RuStore Downloader](https://basil-as.github.io/rustore-downloader/) · [Google Play Downloader](https://basil-as.github.io/google-play-downloader/) · [Общий контракт](docs/store-family.md)

## Возможности

- Поиск по названию, точному Android package name, префиксу, C-ID и официальной ссылке.
- Точное совпадение пакета подтверждается через карточку. Префикс ограничен кандидатами поиска, не перечисляет каталог.
- Метаданные и исходная CDN-ссылка при наличии APK и подтверждённого имени версии; прямое скачивание без хранения файла в Worker.
- Клиентская сессия Huawei, автоматический storefront от сервера, обновление сессии после отказа, строгий список API/доменов, CORS и ограничение ответа.
- CLI работает напрямую через Huawei или через Worker. Не поддерживаются HAP, RPK, split/APKS, старые версии и выбор ABI. Можно выбрать региональный сервер; страна каталога определяется Huawei. APK подпись проверяется отдельно.

## GitHub Pages

Откройте [Settings → Pages](https://github.com/Basil-AS/appgallery-downloader/settings/pages), выберите **Deploy from a branch**, ветка **master**, каталог **/(root)**, нажмите **Save**. Встроенный статический frontend не требует отдельной сборки GitHub Pages. Публикация: https://basil-as.github.io/appgallery-downloader/. Публичный Worker развёрнут и связан с GitHub через Cloudflare Builds; при недоступности backend сайт показывает реальную ошибку.

## Архитектура

```
GitHub Pages / Worker static assets
  -> api-patch.js -> Worker /api/v1/*
  -> AppGallery client.front2 -> regional client API
  -> client.getTabDetail / client.appDetailById
  -> original Huawei CDN APK link -> browser or CLI
```

Структура соответствует другим загрузчикам: index.html, css/, js/{common,render,actions,main}.js, api-patch.js, worker/site-worker.js, scripts/build.mjs, тесты и GitHub Actions. Общие файлы перечислены в [документе семейства](docs/store-family.md).

## Cloudflare Worker

Node.js 22+ (CI Node 24). В каталоге проекта:

```sh
npm test
npm run build
npm install
npx wrangler login
npm run deploy
```

Cloudflare Dashboard → Workers & Pages → Create → Import a repository, Basil-AS/appgallery-downloader, branch master, Build command npm run build, Deploy command npx wrangler deploy. Конфигурация wrangler.jsonc включена. Аккаунт, OAuth-токены Huawei и secrets для реализованного клиентского протокола не нужны по публичному описанию, но это необходимо подтвердить live smoke. При необходимости дополнительных credentials хранить их исключительно как Worker secrets. Для публичного инстанса настройте Cloudflare Rate Limiting/WAF; код также поддерживает опциональный binding API_RATE_LIMITER.

Публичный адрес: https://appgallery-downloader.basil-as.workers.dev. Cloudflare Builds запускает npm test && npm run build, затем npx wrangler deploy при push в master. Если он иной, измените константы WORKER_ORIGIN в api-patch.js и DEFAULT_API в scripts/client.mjs. Локальный Worker: npm run dev.

## API для интеграций

```sh
API=https://appgallery-downloader.basil-as.workers.dev
curl -fsS "$API/api/health"
curl -fsSG "$API/api/v1/search" --data-urlencode 'q=AI Life'
curl -fsSG "$API/api/v1/search" --data-urlencode 'q=com.huawei.'
curl -fsSG "$API/api/v1/details" --data-urlencode 'package=com.huawei.smarthome'
curl -fsSG "$API/api/v1/resolve" --data-urlencode 'package=com.huawei.smarthome'
```

resolve возвращает delivery.files[].url с оригинальным Huawei CDN. Ссылки временные, их не следует кэшировать длительно. /api/health проверяет конфигурацию Worker, не живой upstream. storefront — значение serviceZone, полученное от Huawei, а не произвольное значение страны. complete:false означает ограниченную поисковую выдачу. Ошибки имеют error.code/error.message и HTTP status. Полный контракт — в [docs/store-family.md](docs/store-family.md).

## CLI и smoke

Прямой режим не требует Worker, Wrangler или npm-зависимостей:

```sh
node scripts/appgallery-download_appgallery.mjs search 'AI Life' --direct
node scripts/appgallery-download_appgallery.mjs resolve com.huawei.smarthome --direct
node scripts/appgallery-download_appgallery.mjs download com.huawei.smarthome --direct --output ./apk
PACKAGE=com.huawei.smarthome npm run smoke:direct
```

Для работы с Worker уберите --direct; альтернативный backend задаётся --api URL или APPGALLERY_API. После деплоя:

```sh
PACKAGE=com.huawei.smarthome npm run smoke
```

CLI скачивает потоково, пишет временный файл, проверяет ZIP magic, затем переименовывает. ZIP magic не является полной проверкой ZIP/подписи APK. Live smoke проверяет точный package из ответа, имя версии и первые четыре байта CDN-файла. Физическая установка и проверка манифеста/подписи — отдельный этап перед стабильным релизом. В случае региональной недоступности smoke должен завершиться ошибкой, а не успехом. GitHub Actions: Verify web app (синтаксис, тесты, сборка), Live Huawei protocol (no Worker) (реальные запросы из runner), Live AppGallery Worker smoke (ручной запуск после деплоя).

## Правила синхронизации

Откройте три sibling checkout, выполните npm run check:family; после слияния всех PR npm run check:family -- --remote. Для CI доступен ручной workflow Family parity. Протоколы магазинов независимы, общие функции изменяются вместе. Не переносите в публичный GitHub credentials, личные данные, подписанные временные URL и необезличенные диагностические логи.

MIT. Не связан с Huawei. Протокол внутреннего клиентского API может измениться без предупреждения. См. [NOTICE](NOTICE).

## Проверенные результаты

- [Live protocol smoke](https://github.com/Basil-AS/appgallery-downloader/actions/runs/46978338946): AI Life / com.huawei.smarthome, C10406921, 17.0.4.316, storefront US, APK ZIP prefix confirmed for name search and cold exact package lookup.
- [Verify web app](https://github.com/Basil-AS/appgallery-downloader/actions/runs/46978338818): 16/16 tests and build passed.
- Full APK integrity smoke is available in Actions (one full APK download to a temporary directory; package/version, size, ZIP integrity and signing structure checked, no APK uploaded). A cryptographically valid signature is not by itself proof of a known publisher certificate.
- [Full APK integrity](https://github.com/Basil-AS/appgallery-downloader/actions/runs/46978512573): full 214436444-byte original APK, matching Android manifest package/version/code, ZIP CRC and cryptographically valid signing structure.
- [Production AppGallery smoke](https://github.com/Basil-AS/appgallery-downloader/actions/runs/46982818203): public GitHub Pages, allowed CORS and real Worker delivery verified.
- Cloudflare Builds is linked to master; the first repository build deployed all static assets and backend successfully.
- Regional availability and package search depend on Huawei; this does not establish support for all storefronts or all apps.


## Downloader Family 2.2 — API, отказоустойчивость и пакетная загрузка

В веб-интерфейсе нажмите **API и скрипты**:
- **API** — актуальные маршруты магазина (`/api/health`, `/api/v1/search`, `/api/v1/details`, `/api/v1/resolve`, `/api/v1/download`), примеры `curl` и ограничения протокола.
- **Пакетная загрузка** — автономный скрипт [download_appgallery.mjs](https://basil-as.github.io/appgallery-downloader/download_appgallery.mjs) (`download.mjs` сохранён как совместимый алиас).
- **Транспорт и резерв** — выбор режима отказоустойчивости (`auto`, `worker`, `fallback`, `direct`), добавление резервных Cloudflare Worker-зеркал (также через `?worker=https://mirror.example.workers.dev`), живая диагностика узлов и сброс адаптивного Circuit Breaker (`15s → 30s → 60s`).

В карточке выдачи главная кнопка сразу сохраняет финальный файл с каноническим именем `<package>-<versionName>-<versionCode>-appgallery[-<region>].apk`, а в раскрываемом меню **«Сырые ссылки и данные магазина»** доступны прямая CDN-ссылка, страница AppGallery, CLI-команда и JSON-метаданные.

Требуется только Node.js 22+ (Windows, macOS, Linux). `zip`, `unzip`, Git Bash, WSL и npm-пакеты не нужны. APK проверяются потоково (ZIP/ZIP64, CRC32 и AndroidManifest.xml); APKS собирается средствами Node.js без изменения исходных байтов.

```bash
node download_appgallery.mjs com.huawei.smarthome
node download_appgallery.mjs --file packages.txt
node download_appgallery.mjs --failed
node download_appgallery.mjs search "AI Life" --region cn
node download_appgallery.mjs details com.huawei.smarthome
node download_appgallery.mjs resolve com.huawei.smarthome
node download_appgallery.mjs health
node download_appgallery.mjs com.huawei.smarthome --transport auto --fallback-worker https://mirror.example.workers.dev
node download_appgallery.mjs --help
```

| Параметр CLI | Назначение |
| --- | --- |
| `--transport MODE` | `auto` (direct-first + failover), `direct` (без Worker), `worker` (только Worker + зеркала), `fallback` (зеркала первыми) |
| `--worker URL` | Переопределить основной Worker origin (HTTPS или `localhost`) |
| `--fallback-worker URL` | Резервные Worker-зеркала (повторяемый или через запятую; также переменная `APK_FAMILY_FALLBACK_WORKERS`) |
| `--region SERVER` | Региональный сервер Huawei: `auto`, `eu`, `ru`, `cn`, `asia` |
| `--output, -o DIR` | Каталог сохранения (по умолчанию текущий) |
| `--keep-files` | Сохранить отдельные APK и `delivery.json` в каталоге `.parts` |
| `health` | Диагностика доступности и задержки основного и резервных узлов в JSON |

Сборка standalone CLI: `node scripts/build-cli.mjs`, контроль актуальности: `node scripts/build-cli.mjs --check`. Общие модули (`js/family.js`, `js/family-transport.js`, `js/family-ui.js`, `css/family.css`, `scripts/batch-core.mjs` и тесты) синхронизируются побайтово через `npm run check:family -- --remote`.

## Региональные серверы Huawei

API `search`, `details`, `resolve` принимает `region=auto|eu|ru|cn|asia`. Это выбор регионального сервера HiSpace, а не гарантированная смена страны HUAWEI ID. Ответ содержит `requestedRegion`, `serverRegion` и фактический `storefront`, возвращённый Huawei. Сессии и кэши сопоставления пакетов разделены по выбранным серверам. Реальный тест из US: CN вернул `CN`, RU и EU вернули `US`, несмотря на явные параметры страны. [Лог исследования](https://github.com/Basil-AS/appgallery-downloader/actions/runs/46987416339).

```bash
node scripts/appgallery-download_appgallery.mjs search 'AI Life' --region cn --direct
node scripts/appgallery-download_appgallery.mjs resolve com.huawei.smarthome --region ru
```

Для общего standalone CLI: `node download_appgallery.mjs com.huawei.smarthome --region cn`. Допустимы `auto`, `eu`, `ru`, `cn`, `asia`. В `delivery.json` сохраняются запрошенный сервер, фактический сервер и storefront. При повторном запуске с `--failed` указывайте тот же `--region`.

Browser download: `/api/v1/download?id=C...&package=...&version=...&versionCode=...&region=...` resolves the same original APK, validates the initial Huawei HTTPS APK URL and redirects the browser directly to the CDN (no binary proxy or Worker bandwidth bottleneck). No arbitrary URL proxy. Regional requests use independent anonymous sessions; `storefront` is still the actual Huawei response.

Exact package lookup first resolves the official Huawei package link, verifies the returned package on the requested server, and uses bounded text search only as fallback. Malformed/empty/interrupted JSON is retried once on the same host; oversize responses remain rejected. The UI explicitly reports when Huawei does not confirm RU/CN as the actual storefront. [Huawei Health regional diagnosis](https://github.com/Basil-AS/appgallery-downloader/actions/runs/47107372737).

## Regional catalog correction (2026-12-03)
The earlier regional host selection did not determine the catalog country. [Live diagnosis](https://github.com/Basil-AS/appgallery-downloader/actions/runs/47137779671) reproduced unrelated results and confirmed that the anonymous RU device profile with MCC 250/MNC 01 returns the Russian service zone and the original VK package. Explicit profiles now request RU, DE and SG using MCC/MNC in both handshake and operations; CN keeps its existing China profile. `requestedStorefront`, `storefrontMatches` and the upstream `storefront` distinguish the requested and actual countries. Text search retains only relevant title/package candidates, with an alternate spelling fallback when no relevant match is found. It never substitutes another country or adds hard-coded app IDs. Availability remains controlled by Huawei.

Exact search may use a bounded list of localized name hints if package lookup fails. Results are still live Huawei cards with verified package identity, not stored APKs or hard-coded app IDs. Short brand queries can add the confirmed primary app when related search hits alone omit it.


Старый `download.mjs` сохранён как идентичный совместимый алиас.
