# Read sync for KOReader

Use the same Read account on the web, desktop and KOReader. No WebDAV or Amazon account is required.

## Rollout order

Update the Read sync server before installing the new plugin ZIP. The dashboard, automatic downloads, revision checks and highlight edit/delete protocol use the new device endpoints. Existing `readsync.json` files and pair records without a scope remain valid as **core** pairs: original manual progress sync and legacy highlight import only. New pair files include `scope`. Pair again with **Full pairing** checked for dashboard, downloads, remote highlights and owned-highlight edit/delete; re-pairing replaces the previous plugin key. OPDS credentials are separate and are not changed by plugin pairing or revocation.

## Keep the manual OPDS fallback

1. On the web, open **Settings → Sync → Read on a Kindle or other e-reader**. Create a catalog password and enter the displayed URL, username and password in KOReader's OPDS catalog. Keep an existing working catalog.
2. In KOReader enable **Use server filenames**. Download from Recently added articles, Unread articles, Continue reading, Send to Kindle or Library for KOReader sync. Choose EPUB for articles and keep the filename suffix intact.
3. With a legacy OPDS download open, use **Read sync → Load position from Read** or **Overwrite Read position and send highlights**. These explicit actions remain available. Automatic events do not claim an untagged legacy file.

OPDS remains read-only: its password can browse and download library files, but cannot use the device dashboard, change progress, edit highlights or call general sync.

## Install the native dashboard

1. Expand **KOReader dashboard, downloads, progress and highlights** in web Sync settings. Download the plugin ZIP and extract it into `koreader/plugins/`, so `koreader/plugins/readsync.koplugin/main.lua` and its helper modules exist.
2. Choose **Pair KOReader** and copy the private `readsync.json` into `koreader/settings/`. Leave **Full pairing** unchecked for core-only original sync, or check it explicitly for dashboard and file access. Delete the extra download copy. Restart KOReader. Keys expire after 90 days; changing scope requires re-pairing and invalidates the old key.
3. Open **Read sync → Read dashboard** from either the file manager menu or the reader menu with a full pair. The dashboard shows continue reading, the queued-article inbox, up to 100 library rows from a bounded server query, downloaded files, sync/queue status, and today's time/highlight totals when account journal data or KOReader statistics are available. `libraryLimited`/`todayLimited` indicate truncated totals; the read-only OPDS catalog remains the complete-library manual fallback.
4. Use **Settings** in that menu for manual sync, queued downloads, progress/highlight toggles and pairing help. Revoke the plugin and catalog separately if the device is lost.

## Opening an article

Tap an article to download it. Choose **Read now** to open the saved EPUB or **Later** to stay in the list. Tapping the same title again opens the local copy, including offline. To skip the prompt, enable **Read sync → Settings → Auto-open articles after manual download**. It defaults to off. Background, batch and offline queue downloads stay silent.

## Automatic article downloads

Automatic downloads are **off by default** and require a full pair. Enable **Automatic article downloads**, confirm the file-access prompt, and choose a folder. Consent is bound to that account's hash and must be confirmed again after an account switch. While the device is already online, queued articles from **Send to Kindle** then download as EPUB, including during plugin startup and reconnect. **Download queued articles now** and individual dashboard library items provide manual downloads without enabling automation. Core pairs keep the original manual sync actions but suppress these full-access operations and explain how to re-pair.

- Files are streamed through the authenticated Read sync service, not redirected to a storage URL. TLS uses the bundled public Google roots, a fixed production hostname, certificate-chain verification and strict SAN hostname matching. Redirects are disabled.
- A download is streamed to a temporary file, flushed and verified against its actual byte count and optional `Content-Length`. A same-directory hard link is the preferred atomic publication and never replaces a destination. If linking is missing or fails (typical Kindle FAT storage), the plugin saves account-scoped pending metadata, exclusively creates a per-book `.readsync` folder, and renames the verified temporary file to a nonexistent final path inside that folder. Unknown existing files/folders are never adopted or overwritten. Verified source, staged and final files recover after interruption; incomplete files become blocked operations. A completed file is kept while its server acknowledgement retries offline.
- Names are sanitized and include the book ID and a short account hash. Metadata and existing files prevent duplicates. Automatic sync runs only for these account-tagged dashboard downloads whose metadata matches the current pair. A different account cannot adopt the file or its queue.
- Send to Kindle queues up to 100 synced articles in a private shelf; it does not deliver through Amazon. Article conversion accepts saved Markdown/text up to 2 MiB and represents external images by alt text rather than fetching them.

## Progress and conflicts

For full-pair account-bound downloads with **Automatic progress sync** enabled, the plugin checks the Read position when the book opens, uploads after throttled page/position activity, and uploads again on close. PDF page numbers and reflowable xpointers are preserved where available; other positions are approximate percentages.

A differing position opens a conflict choice: **Use Read**, **Keep Kindle**, or **Cancel**. Backward navigation happens only after an explicit **Use Read** choice. Queued writes carry the server revision they were based on, so stale offline work cannot silently overwrite a newer position. Resolving with **Keep Kindle** is the explicit backward/forward overwrite choice.

## Highlights

With full pairing, new and edited KOReader highlights receive a stable ID on their first sync. Subsequent note/text/style edits and deletions retain that ID. The server accepts device edits/deletions only for KOReader-owned `koreader:` records; ordinary Read highlights are rejected. Deleted records remain tombstones and cannot be revived by re-import. Core pairs retain only the original content-derived legacy highlight import: they cannot read remote highlights, use stable-ID edits, or delete marks.

Remote additions are reconstructed for reflowable xpointers. Renderer-specific paged/PDF boxes cannot be recreated safely, so new remote paged/PDF marks are skipped; edits to an existing local mark can still sync its text, note, color and style. Exact highlight jumps and paged box geometry are not guaranteed. Undated, empty and oversized marks are skipped.

## Offline queue, battery and privacy

Progress, highlight and download operations persist in per-account state under `koreader/settings/`. They coalesce by book/mark, survive restart, and retry with backoff after reconnect. Automatic work checks `NetworkMgr:isOnline()` and never calls the Wi-Fi-turn-on workflow. There is no forced Wi-Fi and no background dashboard polling; reader periodic upload is throttled to five minutes by default.

A conflict or other permanent per-operation rejection marks only that operation as blocked and moves it behind other work, so later documents still sync. Authentication, account mismatch, network failure and 5xx responses still stop the pass and retain the queue. Open **Blocked operations** from the dashboard or settings to Retry, open a completed book, use the position-conflict choice, or confirm **Remove local operation**. Explicit removal can clean verified plugin-owned incomplete pending files, but never deletes a completed download.

The credential is read only from `readsync.json`. Queue/state files contain an account hash, not the credential, but they can contain book titles and highlight text, so protect the whole settings directory. Changing accounts cannot drain another account's queue. Re-pairing the same account retains its local state; revoking prevents further server access.

Kindle reading time is not inferred from position changes. Today totals use Read journal data and KOReader statistics where available; use the same time zone on all devices for day boundaries.

## Development and verification

From the repository root:

```sh
node scripts/package-koreader.mjs
npm --prefix sync-server test
npm --prefix web run build
node scripts/test-kindle-web.mjs
```

From this `koreader/` directory:

```sh
texlua test.lua
```

The Lua suite mocks KOReader events and all network responses. It covers file-manager/reader loading, real LuaSocket response shapes, TLS hostname rules, core/full scope gates, open/close/reconnect/annotation events, backward-conflict confirmation, persistent account-isolated queues, conflict isolation and menu retry, highlight ownership/edit/delete behavior, online startup downloads, settings persistence, offline acknowledgement, crash recovery, and download duplicate/no-overwrite behavior. Missing and failed `lfs.link` mocks exercise the FAT folder fallback with byte-length verification. Actual firmware rename semantics, hard-link publication and KOReader rendering still require an on-device check. No test uses a live credential or makes a production request.

The plugin targets the production Read sync hostname. The included Google Trust Services public roots R1, R3 and R4 come from Ubuntu's CA bundle. KOReader APIs were checked against current File Manager, reader, annotation, statistics, network and KOSync source; actual firmware/LuaSec versions still need a device compatibility pass before rollout.
