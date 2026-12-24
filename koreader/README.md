# Read sync for KOReader

Use the same Read account on the web and desktop. No WebDAV account is required.

1. On the web, open Settings → Sync → Read on a Kindle or other e-reader. Create a catalog password and enter the displayed URL, username and password in KOReader's OPDS catalog. Keep an existing working catalog.
2. In KOReader enable **Use server filenames**. Download from Recently added articles, Unread articles, Continue reading, Send to Kindle or Library for KOReader sync. Choose EPUB for articles. The download suffix identifies the original Read item. Keep it intact. Older downloads without the suffix can still be read. Keep the originals if they have highlights.
3. For two-way position transfer, expand **KOReader progress and Journal highlights** in web Sync settings. Extract the plugin ZIP into koreader/plugins/ so that koreader/plugins/readsync.koplugin/main.lua exists. Pair KOReader and copy readsync.json into koreader/settings/. Keep this file private and delete the extra copy from Downloads. Restart KOReader. Pairing replaces the previous plugin key. Keys expire after 90 days. Revoke the plugin and catalog separately if a device is lost.
4. With a downloaded document open and Wi-Fi available, choose **Read sync** and choose a direction. Sync Read before loading its position. Uploading intentionally replaces the saved position, even if earlier. Sync Read again and reopen the document to see the updated position. Use the same time zone on both devices for Journal dates.

Send to Kindle queues up to 100 synced articles in a private OPDS shelf. It does not deliver through Amazon. Articles are converted on download from saved Markdown or text (up to 2 MiB). External images are represented by alt text. The original file remains available. PDF page numbers transfer directly. Reflowable pages and scrolling use approximate percentages.

Highlights are imported into Read on their original date. Unchanged imports are deduplicated. Exact highlight jumps, subsequent note edits and deletions are not mirrored. The plugin skips undated, empty and oversized marks. Kindle reading time is not inferred from position changes.

## Development

Run node scripts/package-koreader.mjs before building web after plugin changes. The included Google Trust Services public roots R1, R3 and R4 come from Ubuntu's ca-certificates bundle. The plugin checks the Cloud Run server certificate before sending credentials. It targets the production Read sync hostname.

Run lua test.lua from this folder with LuaSocket and lua-cjson. Add --live with LuaSec for a production HTTPS rejection check using an invalid token. Run npm --prefix sync-server test and, after building both apps, node scripts/test-web-journal-sync.mjs --desktop for the cross-device fixture.
