# Read project handoff

Updated: 2026-12-19

## Current state

- The web app is deployed at <https://read-web-82386277894.asia-south1.run.app>.
- Cloud Run service `read-web`, project `read-sync-9b2c40`, region `asia-south1`, is serving revision `read-web-00021-xoq` at 100% traffic.
- The latest web fix aligns the TTS sentence and active-word overlays with the text container's scroll origin. `overlayOffset()` now subtracts `clientLeft` and `clientTop` in both `src/main.ts` (desktop) and `web/src/main.ts` (web).
- The fix was tested locally and on the staged Cloud Run revision, then checked again at the public web URL using `node scripts/test-article.mjs <URL>`.
- Highlight alignment fix commit: `b8a37f4` in the Windows workspace and `5cbadd4` in the Mac checkout.
- Web News feed implementation is committed locally as `ed9b78d` and in the Mac deployment checkout as `48576ee`; the current deployed app including its RSS fix is `read-web-00021-xoq`.
- RSS fix: `web/server/article-proxy.mjs` must send the fetched `body` from the shared article/feed middleware. Sending the old `html` variable caused `ReferenceError: html is not defined` and HTTP 422 for every successful feed fetch. Fixed in local commit `0da727a`, Mac commit `208458d`, deployed as `read-web-00021-xoq`. A local endpoint request returned HTTP 200 and 153,644 bytes from the My Reading RSS feed.

## Feature parity note

The web app now has a News screen with the desktop default feeds, unread tracking, category/source filters, refresh, mark-all-read, feed enable/disable, custom feed add/remove, and article import into the existing web reader. Its UI and state are in `web/src/news-view.ts`; it reuses RSS parsing/default feed definitions from `src/news.ts`. The browser calls `/api/feed`, implemented in `web/server/article-proxy.mjs` with the same public-host, redirect, timeout and response-size checks as article fetching. Cloud Run requires the same allowed Read account sign-in used by the article importer. News feed preferences/read state are stored in this browser's local storage and are not synced across devices. Opening a News story imports it into the library using the existing web article flow. Some individual feed providers may independently return HTTP 403 or non-feed HTML; those sources remain unavailable until their feed URL/provider access is adjusted.

## Useful checks

- `npm --prefix web run build` — build the web app.
- `node scripts/test-article.mjs` — local web article layout, saved highlight, progress restoration, and focus-mode overlay alignment regression check.
- `node scripts/test-article.mjs https://read-web-82386277894.asia-south1.run.app` — run the same browser checks against production. Website downloads are the largest hosting cost, and in December 2026 more than half came from test browsers. Run browser checks against the local build, and use the hosted site only for a short check after a release.
- `node scripts/test-web-kept.mjs` — voice files are downloaded once and survive app updates.
- `npm run build` — build the desktop app.
- The web build completes with the existing Vite warning about large reader/OCR/ML chunks.

## Deploy notes

The web service uses the `web/Dockerfile`, which copies `server/` and `dist/`. Deploy from the `web/` context after building `web/dist`, or ensure an isolated deploy context contains `Dockerfile`, `server/`, `dist/`, and the matching `.gcloudignore`. A dist-only context fails because the Dockerfile requires `server/server.mjs`.

For a safe release, deploy a no-traffic tagged revision, run the browser regression test against its tagged URL, and only then move traffic to the tested revision. Verify traffic with `gcloud run services describe read-web --project=read-sync-9b2c40 --region=asia-south1`.

## Workspace notes

- Current Windows branch: `codex/read-cloud-costs`.
- At handoff, `src-tauri/Cargo.toml` is modified and `new idea/` is untracked. These were pre-existing unrelated workspace changes; leave them untouched unless their owner asks otherwise.
- Do not push the Mac checkout's `main` branch wholesale: it contains unrelated commits ahead of its remote. The highlight fix was committed in both working copies and deployed from the Mac checkout.
