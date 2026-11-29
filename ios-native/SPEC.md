# Read for iPhone (native) — spec

A native SwiftUI iPhone app for the "Read" reader. It replaces the Tauri iOS build
over time; the desktop app (repo root, Tauri) stays as it is. Both talk to the same
sync service (`sync-server/`), so a book, highlight or reading position made on one
shows up on the other. **Interoperability with the existing app is the hard
requirement**: same item ids, same `data` shapes, same sync rules.

## Approach: hybrid

- Native (Swift/SwiftUI): app shell, library, settings, sign-in, sync, storage,
  downloads, highlights/bookmarks lists, later journal/vocab/audio.
- Book pages are drawn by a `WKWebView` running a small bundled web reader
  (`ios-native/reader-web/`, built with Vite from the repo's own `node_modules`:
  epubjs, pdfjs-dist, marked, dompurify). Swift and the page talk over a message
  bridge (`window.webkit.messageHandlers.read.postMessage` one way,
  `evaluateJavaScript` the other). Reasons: positions and highlight anchors must be
  byte-for-byte what the desktop app produces (EPUB CFIs from epub.js, `txt:` offsets
  over the same rendered Markdown DOM, `pdf-page-N`), and the read-aloud engines
  (Tiny Voca, Sinhala) are web code.

## Project layout

```
ios-native/
  project.yml            xcodegen spec (generate Read.xcodeproj; the .xcodeproj is not committed)
  Read/                  app sources (SwiftUI)
    App/  Sync/  Store/  Library/  Reader/  Settings/  Resources/
  ReadTests/             XCTest unit + integration tests
  reader-web/            the web reader (TypeScript, Vite) -> built into Read/Resources/ReaderWeb/
  scripts/test.sh        xcodegen + build + run tests on an iOS simulator
  scripts/sync-dev.sh    starts sync-server in memory mode on :8787 for integration tests
```

- Bundle id `com.emindu.read.native` while in development (the existing app,
  `com.emindu.read`, stays installed next to it). Display name "Read". iOS 17+.
  Team `HJ985CJ366` (signing is only needed for device builds; tests run on the simulator unsigned).
- Swift 6 language mode is fine but not required; prefer Swift 5.10 mode with strict
  concurrency warnings if Swift 6 gets in the way.
- Dependencies via Swift Package Manager in `project.yml` only when clearly worth it
  (GRDB for SQLite is approved). No CocoaPods.

## Sync service (existing, do not change it for the app's sake)

- Base URL `https://read-sync-82386277894.asia-south1.run.app`; Firebase Web API key
  is `VITE_FIREBASE_API_KEY` in the repo's `.env` (public value). Both go in an
  `xcconfig`/Info.plist entry, not hard-coded in Swift.
- Endpoints, auth and limits: `sync-server/server.mjs` header comment and `sync-server/README.md`.
- Local test server: `cd sync-server && SYNC_STORE=memory PORT=8787 node server.mjs`
  accepts `Authorization: Bearer dev:<uid>`. Integration tests use it (the simulator
  reaches the Mac's localhost).

## Sync client rules (port of `src/sync.ts`)

`src/sync.ts` is the reference implementation; read it fully. The Swift port must keep:

- Item id = lowercase hex `sha256("\(kind)|\(book)|\(key)")` (UTF-8). `GLOBAL = "*"`.
- Kinds: `book` (book `*`, key = contentKey), `highlight`, `bookmark`, `vocab`,
  `progress` (key `""`), `journal`, `reflection`, `readtext`. `DELETABLE` = book,
  highlight, bookmark, vocab, readtext.
- Shadow (last-agreed fingerprint per item id), "seen" timestamps (first time a local
  change was noticed = its `updatedAt`), per-account cursor, pull → apply (skip ones
  beaten by a newer local change) → push in batches (≤200 items, ≤900 KB) → adopt
  `stale` results → upload missing book files. Same rules for delete markers (only
  while the book is still in the library). New books fetch their items via
  `GET /v1/items?book=`.
- Firebase Auth over REST: `accounts:signInWithPassword`, `accounts:sendOobCode`,
  token refresh via `securetoken.googleapis.com/v1/token`. Store tokens in the
  Keychain, never UserDefaults.
- Device id: a random id persisted once per install (same role as `read.sync.device`).

## Data shapes (must match the desktop app exactly)

From the Sync section of `src/main.ts` (`syncItems()`, `applySyncChanges()`; grep
`function syncItems`) and its interfaces near the top of the file:

- `book` data: `{ title, author, format: "epub"|"pdf"|"txt"|"md", sourceUrl: string|null, addedAt: ms, cover: dataURL|null }`
- `highlight` data: `{ cfi, color: "yellow"|"green"|"blue"|"pink"|"orange"|"purple", text, chapter, createdAt }`, key = cfi
- `bookmark` data: `{ cfi, text, chapter, createdAt }`, key = cfi
- `progress` data: `{ lastCfi: string|null, progress: 0..1, finishedAt: ms|null }`
- Position/anchor strings: EPUB = epub.js CFI; PDF = `pdf-page-<n>`; Markdown/TXT
  position = `scroll-<0..1 with 4 decimals>`, highlight anchor = `txt:<start>-<end>`
  (character offsets into the rendered text; see `TEXT_ANCHOR`, `parseTextAnchor`
  and the text-selection code in `main.ts` — the web reader must render Markdown
  exactly like `main.ts` does so offsets agree).
- Content key: `src/contentKey.ts` (`sha256:<hex of file bytes>` or `url:<normalized>`).
- Book files: `POST /v1/files/upload`, `GET /v1/files/download` (signed URLs).
  A downloaded file must hash to its `sha256:` key before it is used.

## Milestone 1 (what gets installed on the phone first)

Sign in; see the synced library (covers, titles, progress); download and open EPUB,
PDF, Markdown/TXT and saved articles; reading position saved and synced; highlights
and bookmarks created, shown and synced; works offline after download. Later:
read-aloud, journal, vocab, import, AI features.

## Quality bar

- `ios-native/scripts/test.sh` must pass (build + all tests) before a task is done.
- No force-unwraps on data from the network or disk. Errors shown to the user in
  plain words.
- Keep files focused (one type or screen per file); comments explain why, not what.
