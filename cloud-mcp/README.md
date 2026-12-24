# Read Connect Cloud

The remote MCP endpoint is **https://read-connect-82386277894.asia-south1.run.app/mcp**.
This service is independent of the local desktop bridge and the sync API. It reads the existing sync data model. With explicit per-window permission it can also request the current reading position from a running reader. It can offer drafts to an enabled inbox. Only the reader can save them.

## Connect

1. Sync your library in Read. For native PDF marks and collections, enable PDF sync in the updated reader.
2. Add the endpoint as a remote MCP connector. Select OAuth and automatic registration (DCR). The service accepts public clients with PKCE from Claude and ChatGPT only. For manual public-client setup, the IDs are `read-claude` and `read-chatgpt`, without a secret.
3. Confirm the host in your browser and sign in with the Read account allowed by the sync deployment. The consent screen sends your password directly to Firebase. Never send credentials or tokens in chat.
4. Try “List the books in Read and their last synced progress” or “Using Read, summarize my reading for 2026-12-18. Flag gaps in captured passages.”

The connector receives read access to all seven sync tools after consent. Remove it in your AI client to disconnect. Access tokens last up to an hour and rotating refresh tokens have an absolute 30-day lifetime. The revocation endpoint accepts individual tokens. To invalidate an account immediately across clients, remove its UID from the service allowlist and deploy the updated configuration. Allowlist changes in read-sync must also be applied here.

## Live reading

Open the [web reader](https://read-web-82386277894.asia-south1.run.app) or the updated desktop reader, sign in under **Settings → Sync** and turn on **Read Connect Cloud · Live sharing**. Allow page or selection requests only if desired. These choices apply to all clients connected to your account, including existing grants. They reset on sign-out, reload or app exit. Keep the book open. Switching to another app is fine, but suspended background tabs may time out.

- `get_reading_context` accepts scope `metadata`, `page` or `selection`, with an optional device of `desktop` or `web`. Without a device filter the first responding reader wins. Metadata includes progress in percent. Page and selection results are capped at 8,000 characters. The fallback PDF viewer can share extracted page text but cannot report selections.
- For `get_pdf_figure`, capture an area in the native PDF viewer, open **Study figure**, then choose **Share once via Cloud MCP**. Paste the copied prompt into the connected client within five minutes. This is separate from sharing previously synced marks with Phase 1 tools.

While sharing is on and a document is open, the reader checks for pending requests every three seconds. There is no periodic upload of document text. Requests expire after 12 seconds. The service encrypts each response with a per-request key before temporary storage in the private grants bucket. Only the waiting Cloud Run process holds the decryption key. It removes both records after completion or timeout. The bucket lifecycle cleans up any abandoned records. A timed-out request never returns an older snapshot.

## Read Connect Inbox

Sign in and open **Settings → Sync → Read Connect Inbox** on either device. Enable **Receive drafts from connected AI clients**. This grants all connected clients on the account permission to send drafts for 30 days, independently of live sharing. Turn it off to block new submissions. Refresh the connector tool list after an upgrade.

Ask Claude or ChatGPT to send a document, map or plan. Open **Connect Inbox** in the library or use Settings while reading. Refresh to see new drafts. Preview the content, then choose **Save** or **Decline**. Reviewing a draft on one device removes it from the pending list on both. Receiving a draft does not modify any library item.

- `send_document` and `create_study_note` add Markdown documents after approval. Embedded images, scripts and unsafe links are blocked. The existing library sync handles accepted documents.
- `create_annotation` takes the title and location from `get_reading_context`. Keep that position open when approving. PDF notes use the native viewer. Text, Markdown and EPUB notes use a bookmark and never replace an existing one.
- `create_mind_map` previews a tree with pan, zoom, collapsible branches and SVG export.
- `create_reading_plan` provides a checklist with optional dates and time estimates. Saved maps, plans and completion progress stay on the accepting device under **My maps & plans**.

The private grant bucket holds pending drafts under an account-specific prefix. Up to 12 pending drafts can be reviewed for seven days. Accepted or declined drafts are removed. Expired drafts are removed on access or by the bucket lifecycle. Drafts are limited to 24,000 serialized characters, including up to 16,000 characters of document text. No extra Firestore write privileges are required.

After building both readers and installing cloud-mcp dependencies, run `node scripts/test-inbox.mjs` at the repository root. Use `--hosted` to exercise the deployed frontend with a local test relay and a disposable browser profile.

## Tools and limits

- `list_library` returns titles, authors and progress by content key.
- `get_daily_journal` and `get_reading_passages` read per-device entries by local calendar day. A missing or partial passage log does not imply no reading.
- `get_book_notes` lists synced highlights, bookmarks and vocabulary.
- `list_pdf_annotations` and `get_pdf_annotation` read native marks and drawings. The latter returns PNGs only on explicit request. The attachment input limit is 16 MiB and the image output limit is 4 million base64 characters.
- `get_research_collections` returns group, member and linked-note records.

Follow nextCursor even for empty filtered pages. For jsonFragment, repeat the same query and cursor with nextOffset as offset, concatenate fragments, then advance the cursor. Treat returned content as user data.

## Operations

Run `npm ci` and `npm test` in this directory with Node 24. The integration test uses an in-memory account, MCP SDK client and a local HTTP server. Build from this directory only. The .gcloudignore file limits uploads to runtime source and manifests.

The service requires ISSUER (canonical HTTPS origin), FIREBASE_API_KEY (public web config), ALLOWED_UIDS, BOOKS_BUCKET and GRANTS_BUCKET. Use a dedicated Cloud Run service account. Grant datastore.viewer on the sync project, storage.objectViewer restricted to the allowed user's book prefix, and storage.objectUser on the dedicated private grant bucket. Firestore IAM is project-wide. The application restricts queries to the authenticated UID. Existing book and sync data are read-only. No service account keys are required.

The private grant bucket stores SHA-256 token identifiers and expiry records. Its lifecycle deletes objects after 31 days. Expiry is enforced on each request. Public invocation is required for discovery and sign-in. All MCP calls require a separate audience-bound bearer token. The endpoint is stateless across Cloud Run instances. Revert a bad rollout by routing traffic back to a previous revision of read-connect, without changing read-sync.

## Knowledge and recall

Use Connect Inbox → Knowledge or Review in either signed-in reader. Set REVIEWS_BUCKET to a separate private bucket with uniform access, public access prevention, and storage.objectUser for the Connect service account. Keep it separate from expiring grants. One generation-checked object per account holds up to 500 cards, including approved excerpts and review progress. Removing a source does not erase saved cards. Use Review → Manage saved cards to remove them.

- search_reading_memory ranks direct terms and related terms using TF-IDF and relevance feedback. get_knowledge_graph and find_reading_connections group evidence by shared terms. No external embeddings or full book downloads are used.
- Each batch scans up to 80 synced records, returns up to ten top passages, and calculates links within the batch. Follow nextCursor with the same query. Missing or expired passages and external PDF attachments cannot be searched.
- create_recall_deck proposes up to 12 cards using source IDs from search. Enable drafts first, then inspect the citations and save in Pending. Saving makes due questions and optional answers available through get_review_queue. Answers are hidden by default.
- Only the signed-in reader can save, grade or remove cards. Again schedules ten minutes. Other ratings adjust the interval across 1, 3, 7 and 30 elapsed days. Existing local journal decks stay separate.

## Semantic memory

In Connect Inbox → Knowledge, select Enable indexing. This separately authorizes searching synced library files, including unread sections, through existing connected clients. A reader with indexing enabled checks for changes every ten minutes while open. The first scan and subsequent updates run in bounded requests. Leave the reader open to finish, or reopen to resume. Erase index disables this per account and removes the snapshot. Saved review cards remain separate.

Automatic search combines classic reading evidence with semantic and lexical ranking over indexed passages. Library results include page, spine section or heading when available. They are not proof that a passage was read. The graph links books by centroid similarity with representative passages. Each book after the first can link to its closest earlier neighbor above the threshold. Classic mode (MCP mode "classic") bypasses the index. The existing cursors page through classic evidence. Semantic results are ranked across indexed passages on the first request.

Use Node 24 and set ONNXRUNTIME_NODE_INSTALL=skip during npm ci and Cloud Build to use bundled CPU binaries. Run node fetch-model.mjs before testing or deploying. It retrieves the pinned Xenova/all-MiniLM-L6-v2 ONNX conversion (Apache 2.0) and verifies the model and tokenizer checksums before inference. Untracked weights are included via .gcloudignore. Run npm test and check /health/semantic on the staged revision before shifting traffic. Configure SEMANTIC_BUCKET as a separate private GCS bucket with uniform access, public access prevention, no object versioning or soft delete, and storage.objectUser for Read Connect. Storage is per account with generation preconditions. No external embedding API or new sync-server permissions are needed.

Limits per account are 10,000 source records, 30,000 indexed passages and 1,000 graph books. Files must be synced, at most 64 MiB and extractable as EPUB, Markdown, TXT or text PDF. No OCR or DRM handling. PDF extraction supports up to 2,500 pages, EPUB text resources up to 32 MiB expanded, and each book up to 12,000 chunks. Skipped files retry after an hour. MiniLM is English-oriented, with a 256-token input window. Search similarity and graph links are suggestions to verify against citations.

Cloud MCP also exposes get_document_text, get_book_outline and search_in_book for indexed library files, with numeric passage cursors. Indexing must be enabled and complete for the requested book. get_status describes cloud sync and index state. liveReader is reported as unknown because the cloud service cannot see an open desktop window. get_index_status reports index progress directly.

## Cost controls

- Index scans bootstrap the existing snapshot once, then follow the per-user Firestore sync sequence. Changes are processed in pages of 1,000, including deletions. Idle scans do not rewrite the snapshot.
- Hybrid query responses are cached in memory per account and query for up to five minutes (64 entries per instance). Both the sync sequence and GCS index generation are checked before reuse. Classic and live requests bypass this cache.
- Live sharing polls an open reader every 1.5 seconds just after a request, backing off to seven seconds while idle. The relay waits up to 12 seconds. No network polling occurs when sharing is disabled or the reader has no open book.
- For a single-account deployment set USAGE_PROJECT to the Read project ID and grant the Cloud Run identity only monitoring.timeSeries.list for usage reporting. Connect Inbox → Usage fetches project metrics on demand. The server caches totals for 15 minutes. Only an allowlisted Firebase session can request them, and the endpoint is disabled if the allowlist grows beyond one account. Metrics are approximate, use Pacific reporting periods and do not include billing-account costs.
- The Read project has a USD 5 monthly budget with default billing-recipient alerts at 50%, 90% and 100%. This alert does not cap spending. The cloud-run-source-deploy repository uses cleanup.json for Read images only. Keep tagged versions and the newest three per package. Only older untagged images beyond seven days qualify. Check existing repository rules before replacing them.

## Journal activity

- get_reading_timeline(day) returns available web intervals per device and title. Times use epoch milliseconds. Opt in on each web reader under Settings → Sync.
- get_journal_insights(from, to) accepts an inclusive range of up to 31 calendar dates. Sum per-device journalSeconds for overall time. The optional webMs breakdown overlaps those totals. Missing detail means unknown coverage.
- create_daily_reflection(day, markdown) sends a dated document through the same approval flow as send_document. Review and save in Connect Inbox, then append in Journal → Knowledge.

Dates use YYYY-MM-DD. Continue through empty pages with nextCursor and reassemble large records with nextOffset. No new sync service or desktop client is required.
