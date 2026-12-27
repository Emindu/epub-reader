# Read sync service

Stores each user's library (entries and book files), highlights, bookmarks,
vocabulary cards, reading progress and reading journal so every device sees the
same library and notes. Book files live in a private Cloud Storage bucket; the
service hands out 15-minute signed URLs to upload or download one file. Runs on Cloud Run, keeps data in Firestore, and signs users in with
Firebase Auth.

```
GET  /health                      liveness probe
GET  /v1/sync?since=<cursor>       changes after the cursor  -> { items, cursor, more }
POST /v1/sync   { items: [...] }   upload changes            -> { cursor, results }
GET  /v1/items?book=<contentKey>   every live item for one book -> { items }
POST /v1/feed                      new e-reader password       -> { token, user, path, expiresAt }
GET  /v1/feed                      is one active?              -> { active, expiresAt }
POST /v1/feed/revoke               stop the current one        -> { active: false }
POST /v1/kindle                    pair/revoke a plugin, queue an article or read its status (Bearer auth)
POST /v1/kindle/sync               dashboard, position and owned-highlight exchange (ReadDevice auth)
POST /v1/kindle/download           stream one account-owned book (ReadDevice auth)
GET  /opds/                        the library as an OPDS catalogue (KOReader), HTTP Basic auth
```

Every `/v1` request except `/v1/kindle/sync` and `/v1/kindle/download` needs
`Authorization: Bearer <Firebase ID token>`. Those two device routes require
`Authorization: ReadDevice <pair-credential>` instead. An OPDS password and a
plugin credential are not interchangeable.

## How sync works

- An item is `{ id, kind, book, key, updatedAt, deleted?, data }`. Kinds: `highlight`,
  `bookmark`, `vocab`, `progress`, `journal` (one per day per device), `reflection`, `readtext` (the exact text read, in chunks).
  `book` is the item's `contentKey` (same on every device), or `*` for journal
  items; `key` names the item within it (cfi, word, day…); and `id` is
  `sha256(kind|book|key)`, so two devices name the same note the same way.
- Each accepted write gets the user's next sequence number, inside a
  Firestore transaction. Pulling `since` the last cursor returns every change
  exactly once, in order, 500 at a time (`more: true` means pull again).
- Conflicts are last write wins on `updatedAt`. A write that isn't strictly
  newer than the stored copy comes back `stale` with the stored copy, which
  the app adopts.
- Deletes are kept as markers (`deleted: true`) so they reach other devices.

Data layout: `users/{uid}` holds `{ seq }`, and `users/{uid}/items/{id}` holds the items.
Book files: `gs://<project>-books/users/{uid}/books/{sha256(contentKey)}` (env `BOOKS_BUCKET`).
A `book` item (`book: '*'`, `key: contentKey`) is a library entry; pushing its delete
removes the book on every device and deletes the stored file.

## KOReader device API

`POST /v1/kindle` with Bearer auth creates or revokes the 90-day plugin credential
and manages the private Send to Kindle queue. Pair state is stored at
`users/{uid}/devices/koreader`; the credential itself is never stored, only its
hash, expiry, scope and private queue. `scope` is `core` unless the pairing
request explicitly sends `fullAccess: true`; missing/legacy scopes are core.
Creating a pair preserves the queue but replaces the old credential, and
revocation does not revoke OPDS.

Core credentials retain only original progress pull/push and content-derived
legacy highlight import. Dashboard rows, file downloads, `downloaded` queue
changes, `includeHighlights: true`, stable-ID edits/deletions and revision-checked
behavior require a full pair; denied operations return 403 with re-pair guidance.
Core pulls return only `progress` and `page`, and core pushes return `accepted`.

A full-pair dashboard returns account-scoped rows, continue/inbox and today totals.
Recurring reads are bounded to 100 library candidates, 100 file-existence checks,
100 position keys and 1000 recent highlight/journal rows. `libraryLimited` and
`todayLimited` report truncation; OPDS retains its original complete-library
behavior as the manual fallback. Position pulls include the current revision. Automatic pushes carry
`baseUpdatedAt` and `updatedAt`; a mismatched base returns 409 with the current
position instead of overwriting it. Legacy manual pushes without a base retain
the original last-write-wins behavior. An explicit current-revision backward
choice is accepted so the plugin can ask the user before navigating.

Highlights use stable `koreader:<64 hex>` identities. The device route can create
and update only records marked `source: "koreader"` or legacy records whose
chapter identifies KOReader. It cannot edit or delete ordinary Read highlights.
Revision mismatches return 409, deletes remain tombstones, and pulls include
those tombstones so owned local marks can be removed safely.

A full-pair position push may carry `finished: true` or `false` to set or clear
the finished mark. Without it, the stored mark is kept.

`action: "reading"` records the device's total seconds for one book on one local
day as a journal item keyed `<day>|koreader-<device>`, in the same shape the apps
write. The total only grows, so repeating a request is harmless.

Any full-pair `/v1/kindle/sync` request may carry a `status` object (battery, storage,
model, KOReader version, open book, page, downloads and blocked changes); `action:
"status"` sends it alone. Only the latest one is kept, on the pairing record, with the
server's time as the last connection. Saving it never fails the request it came with, and
revoking the plugin clears it. The web app's Kindle page reads it with
`POST /v1/kindle {action: "status", day}`, which also returns the pairing expiry, the
inbox and the Kindle's reading time for that day and the last seven.

With a full pair, `POST /v1/kindle/download` accepts a book-item ID, verifies that
the item and file belong to the authenticated account, and streams the original file or converts
Markdown/articles to EPUB through the service. `images: true` also packs an article's
pictures, using the guarded public-address fetch in `epub.mjs`. It never redirects the device
credential to Cloud Storage. `action: "downloaded"` removes an item from the
Send to Kindle queue only after the plugin has safely published its local file.

With `{edition: "paper" | "threads" | "tech", day: "YYYY-MM-DD", part?}` instead of an ID, the same route
returns a daily edition as an EPUB (`daily.mjs`). It is made on the first
request for it, stored beside the book files as `daily:<edition>:<day>[:<part>]` and listed on the
pairing record, which keeps the newest 14 days of each and stops stories from repeating. It is
never a library item. A paper's `part` is `morning`, `afternoon` or `evening`, chosen by the
Kindle's clock; without it the paper is one for the whole day. `paper` picks stories with the web app's rules (`paper.mjs` is
`web/src/paper.ts` without types; a test compares them) and takes the full text from the feed
or the page through the guarded fetch. `threads` uses the public Hacker News search and item
APIs. `tech` picks up to 4 pieces of 800 to 8,000 words published in the last 24 hours, from
`tech-feeds.mjs` and from popular articles on Hacker News, never shortened and with their
pictures. A date without a time counts as the end of that day. It takes at most one per source,
one from each area where possible, with more Hacker News votes and newer pieces first; sources
marked `extra` wait behind the others. An article from Hacker News must show its own publish date
and be technical, and there is only one unless the paper would have fewer than 3 pieces. A thin
day makes a shorter paper that says so; with nothing to read the route returns 503 and keeps
nothing. An article is in only one edition. When too few sources answer, the route returns 503 with a sentence for the reader and
keeps nothing. `POST /v1/kindle {action: "news", off, custom}` stores the sources chosen in
the web app; without it the paper uses the built-in list.

The web app gets the tech paper from `POST /v1/kindle {action: "tech", day}` as JSON, with `madeAt`, the
time it was made. With `have: <madeAt>` the answer is only `{same: true}` while that copy is still the
paper; the web app asks this when its Tech page opens, because another browser may have refreshed it.
With `refresh: true, read: [links]` the paper is made again. Pieces of the day's paper whose links are
in `read` (at most 20) stay as they are, even when they are older than 24 hours by then. Its other
pieces compete with new ones, which must be from the last 24 hours, and the paper keeps its limit of 4.
The new e-book and web copy get names of their own (`daily:tech:<day>:r<time>`) and replace the old
ones only once both are stored, so a refresh that fails leaves the old paper whole. One that finds
nothing new changes nothing. `message` holds a sentence for the reader in these cases: nothing newer,
everything read already, or refreshed less than 15 minutes ago, which is the limit for each account (a
refresh that failed does not count). A Kindle that already has the day's file keeps that file; one
that gets it later gets the refreshed paper. Refreshing the Daily paper happens in the browser only and
does not reach this service.

To try the editions with the real sites, run
`node scripts/try-daily-editions.mjs <folder>` from the repository root.

## E-reader (OPDS) feed

KOReader and other e-readers can browse the synced library over Wi-Fi. They cannot sign in to
Firebase, so they use HTTP Basic auth with an **e-reader password**: Settings → Sync → "Create
e-reader password" calls `POST /v1/feed`, which returns it once.

- 32 random bytes; only the SHA-256 is stored (`feedTokens/{hash}` in Firestore) with an expiry
  (`OPDS_LINK_DAYS`, default 90). Creating a new one replaces the old; `POST /v1/feed/revoke` removes it.
- It travels in the `Authorization` header, not the URL, so it stays out of request logs. The user
  name is ignored. (`OPDS_ALLOW_URL_TOKEN=1` also accepts `/opds/<token>/` for a reader that can't
  send Basic auth; off by default because the secret would then be in URLs and logs.)
- Every bad credential gets the same 401. After 10 failures in 10 minutes an address gets 429, and
  300 failures a minute across all addresses pauses the feed for a minute (the address is the last
  `X-Forwarded-For` entry, which Cloud Run sets).
- The catalogue (`opds.mjs`) lists `book` items whose file is in the bucket. A download is streamed
  through the service with a real file name (`Content-Disposition`), never redirected, so the
  e-reader's credentials are not forwarded to another host.
- A password gives read access to book files and covers only: no notes, journal or progress, no writes.
- In KOReader: search icon → OPDS catalog → + → name, URL, user name, password.

## Run locally

```bash
npm install
npm test        # end-to-end tests against an in-memory store
npm run dev     # :8080, in-memory store; use "Bearer dev:<any-uid>" as the token
```

`SYNC_STORE=memory` accepts fake tokens and loses data on restart. Never set it on Cloud Run.

## Deploy to Cloud Run (one-time setup)

1. Install the gcloud CLI and sign in: `gcloud auth login`.
2. Create a project and turn on billing, or pick an existing one:
   ```bash
   gcloud config set project YOUR_PROJECT_ID
   gcloud services enable run.googleapis.com firestore.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
   ```
3. Create the Firestore database (Native mode; pick a region near you):
   ```bash
   gcloud firestore databases create --location=asia-south1
   ```
4. In the Firebase console (console.firebase.google.com), **Add project** → choose the same
   GCP project. Then **Authentication → Sign-in method → Email/Password → Enable**.
   Under **Project settings → General**, note the **Web API key**: the apps need it.
5. Lock Firestore to the service: in **Firestore → Rules**, paste `firestore.rules` and publish.
6. Deploy from this folder (Cloud Build builds it, no Dockerfile needed):
   ```bash
   gcloud run deploy read-sync --source . --region=asia-south1 \
     --allow-unauthenticated --min-instances=0 --max-instances=3 --memory=256Mi
   ```
   `--allow-unauthenticated` only means Cloud Run lets requests reach the
   service; the service itself rejects anything without a valid Firebase token.
   The default compute service account already has Firestore access in the same project.
7. Check it: `curl https://<service-url>/health` should print `{"ok":true}`.
8. Book files (library sync):
   ```bash
   gcloud services enable storage.googleapis.com iamcredentials.googleapis.com
   gcloud storage buckets create gs://YOUR_PROJECT_ID-books --location=asia-south1 \
     --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update gs://YOUR_PROJECT_ID-books --cors-file=cors.json   # app origins, GET/PUT/HEAD
   SA=PROJECT_NUMBER-compute@developer.gserviceaccount.com
   gcloud storage buckets add-iam-policy-binding gs://YOUR_PROJECT_ID-books --member=serviceAccount:$SA --role=roles/storage.objectAdmin
   # lets the service sign URLs with its own identity (no key file)
   gcloud iam service-accounts add-iam-policy-binding $SA --member=serviceAccount:$SA --role=roles/iam.serviceAccountTokenCreator
   gcloud run services update read-sync --region=asia-south1 --update-env-vars=BOOKS_BUCKET=YOUR_PROJECT_ID-books
   ```

To allow another web origin (e.g. a hosted copy of the web app), add
`--set-env-vars=ALLOWED_ORIGINS=https://read.example.com`.

## Access control

- New sign-ups are turned off in Firebase (`client.permissions.disabledUserSignup`), so only
  existing accounts can sign in. To add a person, create their account in the Firebase
  console (Authentication → Users → Add user) or turn sign-up back on.
- `ALLOWED_UIDS` (Cloud Run env) lists the accounts allowed to sync; anyone else gets 403
  even with a valid token. Empty means any signed-in account.
- Per-account caps: `MAX_USER_BYTES` (book storage, default 5 GiB) and `MAX_USER_ITEMS`
  (live items, default 200,000); over a cap the service answers 413.
- The Firebase Web API key is restricted to `identitytoolkit` and `securetoken` (sign-in
  and token refresh), the only Google APIs the apps call with it.
- A billing budget ("Read sync monthly", US$5) emails at 50/90/100 %.

## Cost

With `--min-instances=0`, Cloud Run scales to zero between syncs. A single
user's notes stay well inside the free tiers of Cloud Run and Firestore.
Recurring device dashboards use the bounded `listBooksDevice`, `recentKindPage`
and `positionsForBooks` methods rather than the OPDS whole-library `listBooks`,
`positions`, `recentKind` or `files.names` scans. Firestore library/recent queries
use single-field filters with limits; position keys are chunked 30 at a time for
`IN` queries, with at most 100 keys per dashboard. Existing OPDS methods remain
unchanged for backward compatibility and manual complete-library use.
