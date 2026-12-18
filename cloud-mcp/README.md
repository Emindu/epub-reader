# Read Connect Cloud

The remote MCP endpoint is **https://read-connect-82386277894.asia-south1.run.app/mcp**.
This service is independent of the local desktop bridge and the sync API. It reads the existing sync data model. With explicit per-window permission it can also request the current reading position from a running reader. It cannot add books or edit notes.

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
