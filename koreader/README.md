# Read sync for KOReader

Use the same Read account on the web, desktop and KOReader. No WebDAV or Amazon account is required.

## Rollout order

Update the Read sync server before installing the new plugin ZIP. The dashboard, automatic downloads, revision checks and highlight edit/delete protocol use the new device endpoints. The server must also come first for finished marks: an older server accepts the position but ignores the mark. Reading time sent to an older server appears under **Blocked operations** and can be retried after the update. Existing `readsync.json` files and pair records without a scope remain valid as **core** pairs: original manual progress sync and legacy highlight import only. New pair files include `scope`. Pair again with **Full pairing** checked for dashboard, downloads, remote highlights and owned-highlight edit/delete; re-pairing replaces the previous plugin key. OPDS credentials are separate and are not changed by plugin pairing or revocation.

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

## Three papers a day, top threads and a tech paper

**Read sync → This morning's paper** opens a short e-book with 6 stories from the news sources chosen in Read. From noon the same item opens the afternoon paper (5 stories), and from 6 PM the evening paper (5 stories and one long read), by the Kindle's own clock. No story appears twice. **Today's top threads** opens the 5 most voted Hacker News threads of the last 24 hours, each with the whole article or post and then its best comments. **Today's tech paper** opens up to 4 long technical pieces on AI, research, software engineering and systems, whole and with their pictures. An article is never in two of them. All have a last page that says it is the end. They need a full pair and a download folder.

The Read server makes an edition the first time it is asked for, which can take a minute; after that it opens from the Kindle, also offline. The day changes at 4 AM. Files go to `Read daily` in the download folder and the newest 42 papers and 14 each of threads and tech papers are kept. They are not library books, so their position, highlights and reading time do not sync to Read. The paper follows the same picking rules as the News page in the web app, but it is made separately, so the two can hold different stories. Reddit is not included: it ended its feeds in November 2026.

## Opening an article

Tap an article to download it. Choose **Read now** to open the saved EPUB or **Later** to stay in the list. Tapping the same title again opens the local copy, including offline. To skip the prompt, enable **Read sync → Settings → Auto-open articles after manual download**. It defaults to off. Background, batch and offline queue downloads stay silent.

## Finishing an article

Reaching the end of a dashboard download opens a Read dialog instead of KOReader's end-of-document pop-up: **Mark as finished**, **Finish and open next article**, or **More options** for the original KOReader choices. The next article is an unfinished one already on the device, or else the next one in the inbox when online. You can also use **Read sync → Mark as finished / Mark as unread** at any time. If you chose a different end-of-document action in KOReader, that action still runs.

The mark is kept in step with KOReader's own book status, both ways, while the book is open. Marks made offline wait in the queue. If Read has a newer position, the usual conflict dialog appears before the next article opens.

## Automatic article downloads

Automatic downloads are **off by default** and require a full pair. Enable **Automatic article downloads**, confirm the file-access prompt, and choose a folder. Consent is bound to that account's hash and must be confirmed again after an account switch. While the device is already online, queued articles from **Send to Kindle** then download as EPUB, including during plugin startup and reconnect. **Download queued articles now** and individual dashboard library items provide manual downloads without enabling automation. Core pairs keep the original manual sync actions but suppress these full-access operations and explain how to re-pair.

- Files are streamed through the authenticated Read sync service, not redirected to a storage URL. TLS uses the bundled public Google roots, a fixed production hostname, certificate-chain verification and strict SAN hostname matching. Redirects are disabled.
- A download is streamed to a temporary file, flushed and verified against its actual byte count and optional `Content-Length`. A same-directory hard link is the preferred atomic publication and never replaces a destination. If linking is missing or fails (typical Kindle FAT storage), the plugin saves account-scoped pending metadata, exclusively creates a per-book `.readsync` folder, and renames the verified temporary file to a nonexistent final path inside that folder. Unknown existing files/folders are never adopted or overwritten. Verified source, staged and final files recover after interruption; incomplete files become blocked operations. A completed file is kept while its server acknowledgement retries offline.
- Names are sanitized and include the book ID and a short account hash. Metadata and existing files prevent duplicates. Automatic sync runs only for these account-tagged dashboard downloads whose metadata matches the current pair. A different account cannot adopt the file or its queue.
- Send to Kindle queues up to 100 synced articles in a private shelf; it does not deliver through Amazon. Article conversion accepts saved Markdown/text up to 2 MiB.
- **Pictures in article downloads** is on by default. The Read server fetches the pictures and packs them into the EPUB, so the Kindle never contacts the publisher. It allows 60 pictures, 5 MiB each, 16 MiB in total and about 25 seconds; anything beyond that is replaced by its alt text. Turn the setting off for smaller, faster files. Articles already on the device keep the version they were downloaded with: delete the file and download it again to add pictures.

## Categories

Name categories in the web library or on the Kindle; both show the same ones, and a document can be in several. **Read dashboard → Categories** lists them with their documents. Press and hold a document in any Read list to tick its categories. Renaming and deleting a category, and adding many documents at once, are done on the web. Changes made offline wait in the queue. Only the ticks that changed are sent, so they do not undo other changes made on the web meanwhile.

The dashboard holds 100 documents; a larger category is fetched when opened on Wi-Fi. Categories need full pairing and a Read sync server that knows them: with an older server the menu does not appear. Release the sync server before the web app, because an older server rejects a sync that contains categories.

## Progress and conflicts

For full-pair account-bound downloads with **Automatic progress sync** enabled, the plugin checks the Read position when the book opens, uploads after throttled page/position activity, and uploads again on close. PDF page numbers and reflowable xpointers are preserved where available; other positions are approximate percentages.

If the position in Read really moved on another device, a dialog shows both percentages with **Use Read**, **Keep Kindle** and **Not now**. A position the apps only saved back unchanged, or one within the same page, is merged without asking. **Not now** keeps the Kindle position on the device and does not ask again until Read moves again or you resolve it under **Blocked operations**. Backward navigation happens only after an explicit **Use Read** choice. Queued writes carry the server revision they were based on, so stale offline work cannot silently overwrite a newer position. Resolving with **Keep Kindle** is the explicit backward/forward overwrite choice.

## Highlights

With full pairing, new and edited KOReader highlights receive a stable ID on their first sync. Subsequent note/text/style edits and deletions retain that ID. The server accepts device edits/deletions only for KOReader-owned `koreader:` records; ordinary Read highlights are rejected. Deleted records remain tombstones and cannot be revived by re-import. Core pairs retain only the original content-derived legacy highlight import: they cannot read remote highlights, use stable-ID edits, or delete marks.

Remote additions are reconstructed for reflowable xpointers. Renderer-specific paged/PDF boxes cannot be recreated safely, so new remote paged/PDF marks are skipped; edits to an existing local mark can still sync its text, note, color and style. Exact highlight jumps and paged box geometry are not guaranteed. Undated, empty and oversized marks are skipped.

## Offline queue, battery and privacy

Progress, highlight and download operations persist in per-account state under `koreader/settings/`. They coalesce by book/mark, survive restart, and retry with backoff after reconnect. Automatic work checks `NetworkMgr:isOnline()` and never calls the Wi-Fi-turn-on workflow. There is no forced Wi-Fi and no background dashboard polling; reader periodic upload is throttled to five minutes by default.

A conflict or other permanent per-operation rejection marks only that operation as blocked and moves it behind other work, so later documents still sync. Authentication, account mismatch, network failure and 5xx responses still stop the pass and retain the queue. Open **Blocked operations** from the dashboard or settings to Retry, open a completed book, use the position-conflict choice, or confirm **Remove local operation**. Explicit removal can clean verified plugin-owned incomplete pending files, but never deletes a completed download.

The credential is read only from `readsync.json`. Queue/state files contain an account hash, not the credential, but they can contain book titles and highlight text, so protect the whole settings directory. Changing accounts cannot drain another account's queue. Re-pairing the same account retains its local state; revoking prevents further server access.

**Kindle reading time in Read journal** is on by default for full-pair dashboard downloads. Time between page turns counts, up to two minutes per page, and stops while the device sleeps. Each device sends its running total per book and day, so a repeated send is not counted twice. Read adds it to the journal and daily goal. Today totals use Read journal data and KOReader statistics where available; use the same time zone on all devices for day boundaries.

## Kindle page in Read

With full pairing, the plugin tells Read the battery level, free storage, KOReader version, open book and page, number of downloads and blocked changes. This goes along with a normal sync, or alone at most every five minutes when nothing else is waiting. Only the latest report is kept. The **Kindle** page in the web app shows it with the time the Kindle last connected; it cannot tell whether the Kindle is on right now. Turn it off with **Read sync → Settings → Kindle status on Read's Kindle page**. Revoking the plugin clears it.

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

The Lua suite mocks KOReader events and all network responses. It covers file-manager/reader loading, real LuaSocket response shapes, TLS hostname rules, core/full scope gates, open/close/reconnect/annotation events, backward-conflict confirmation, persistent account-isolated queues, conflict isolation and menu retry, highlight ownership/edit/delete behavior, online startup downloads, settings persistence, offline acknowledgement, crash recovery, download duplicate/no-overwrite behavior, finished marks, reading-time totals and picture requests. Missing and failed `lfs.link` mocks exercise the FAT folder fallback with byte-length verification. Actual firmware rename semantics, hard-link publication and KOReader rendering still require an on-device check. No test uses a live credential or makes a production request.

The plugin targets the production Read sync hostname. The included Google Trust Services public roots R1, R3 and R4 come from Ubuntu's CA bundle. KOReader APIs were checked against current File Manager, reader, annotation, statistics, network and KOSync source; actual firmware/LuaSec versions still need a device compatibility pass before rollout.
