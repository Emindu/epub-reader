# Read — web app

The browser version of Read. It has the same reader, library, typography,
focus mode, dictionary, vocabulary/SRS, reading stats, neural TTS and local AI
as the desktop app, and runs in any modern browser — including as an installed
(PWA) app.

## Open an article from the address bar

Put `https://read-web-82386277894.asia-south1.run.app/` before a public article URL.
The hosted importer requires a permitted Sync account. After sign-in, Read returns to the pending link.

| Path after the Read domain | Action |
| --- | --- |
| `/https://example.org/story` or `/example.org/story` | Preview the article, or resume its saved copy |
| `/save/https://example.org/story` | Preview and choose **Confirm save** |
| `/listen/https://example.org/story` | Choose **Start listening** to begin narration |
| `/summary/https://example.org/story` | Review the AI provider and generate a summary |
| `/map/https://example.org/story` | Generate an interactive mind map, then save locally or export SVG |

Opening a link alone never adds a new library item. Save to retain progress across visits and use the existing Sync account. Downloaded copies can reopen offline once the updated service worker is active.
Use public links only. The source URL and query are visible in browser history and may appear in server logs. The importer cannot use a publisher login from your browser.

After building the web app, run `node scripts/test-web-prefix.mjs` from the repository root.
Pass the hosted origin as an optional argument to exercise the deployed UI with fixture article responses and simulated speech.

### Article AI and Read Connect

Use **AI** on an article preview or in the reader tools. Opening a link does not call a model to generate a result. **Generate** uses the enabled Cloud AI configuration first, otherwise an available local model. Long articles use section notes and a final synthesis within the configured context budget. The panel reports the request count. Summaries save separately as library documents. Maps saved in the panel reopen from the same article on this browser under the same Sync account.

For Claude or ChatGPT, expand **Read Connect**, choose **Copy article + prompt**, and paste into a connected chat. This copies the extracted text and URL, including any source query string. The assistant can use `send_document` or `create_mind_map` to propose a draft. Enable incoming drafts and review the result in **Connect Inbox**. An assistant cannot be invoked directly by the reader through MCP.

Run `node scripts/test-web-article-ai.mjs` with an optional hosted origin to test both AI routes with simulated model responses.

### Bookmarklet and phone sharing

Open **Save article → Read from another website** and drag **Read this** to the bookmarks bar. Alternatively, copy the code into a bookmark's URL field. On a public article, the bookmarklet opens a new Read tab with the article address. Sites that block bookmarklets can use **Paste & preview**.

On Android, install the PWA from a supported browser and select **Share → Read** from an article. The manifest sends the URL or shared text to `/share`. Share a single public URL. Shared text can appear in request logs. For iPhone, **Save article → Share from your phone** includes instructions for making an Apple Shortcut and a button to copy its destination prefix. An encoded URL follows `/share#url=` for both the shortcut and bookmarklet.

The reader's **Share Read link** action shares the article title and a link or copies the link when the native sheet is unavailable. Recipients use their own account and reading position.

Run `node scripts/test-web-share.mjs` after a web build with Edge and Playwright WebKit installed. An optional origin selects a deployed build. The tests simulate share payloads and clipboard access. Native OS share registration requires a device check.

## Run it

```bash
cd web
npm install
npm run dev          # development server on http://localhost:5173
```

Production:

```bash
npm run build        # type-checks and writes dist/
npm start            # serves dist/ on http://localhost:8080 (PORT to change)
```

`npm start` needs only Node 18+ (no extra dependencies). The server also hosts
the **Save article** importer, which can't run from a plain static host.

The build stores compressible files only as Brotli (`dist/**/*.br`, made by
`compress.mjs`), and `server/static.mjs` sends them, so `dist/` cannot be served
by a plain file server. The service worker keeps the voice and OCR files on the
device across app updates and downloads one again only when its contents change.
The first build after a clean install takes a few minutes to compress; later
builds reuse `node_modules/.cache/read-br`.

## PDF reading

Build from this repository with the sibling `src/` and `public/voca/` folders available. The web build shares the PDF viewer and Tiny Voca model files with desktop. Deploy the complete `web/dist/` folder.

Open a PDF and choose **Read aloud**. Select **Tiny Voca** in the voice controls for local English or Sinhala narration. The first use loads model files from the web app. Click a word to move playback, including while paused. Select a passage and choose **Read from here** to start there. Reflow, page controls, search, bookmarks, drawing and notes work in the Read viewer. Switch back under **PDF settings → Open in original viewer**, or set a default under **Settings → Appearance**.

**Research** compares local PDFs, links notes between pages, searches collections and recognizes English text on the current page. OCR lasts until you close the PDF. PDF study data stays in this profile by default. To share existing and new marks, drawings, captured images, collections and linked notes, enable **Settings → Sync → Sync PDF annotations** on both devices using the same account. Files match by exact content. Disabling sync retains previous copies. Deleted large attachments may still count toward cloud storage. Export annotations before clearing site data. Study can use your configured AI provider or copy a prompt. For Claude or ChatGPT, enable [Read Connect Cloud live sharing](../cloud-mcp/README.md#live-reading) under **Settings → Sync**. Native PDF figures can be shared individually. The local MCP connection remains desktop-only.

Daily Journal records narrated passages. Under **Settings → Appearance**, you can also opt in to saving PDF text that remains visible during normal scrolling. Fast scrolling can skip text. This follows existing journal sync settings.

After building, run `node scripts/test-pdf-voice.mjs --web` from the repository root with the root test dependencies installed.

## What's different from the desktop app

| Feature | Desktop (Tauri) | Web |
|---|---|---|
| Book storage | App data folder | IndexedDB in the browser (persistent-storage requested) |
| Import | Native file dialog | Browser file picker |
| Save article | Rust `curl` fetch | `/api/article` on the Read server (SSRF-guarded) |
| Neural TTS (Piper) | Piper binary + voices | Piper in a Web Worker (ONNX Runtime WASM, served locally) |
| Chapter audio cache | WAV files on disk | WAV + timing metadata in IndexedDB |
| Speed change with Piper | Natural (re-synthesised) or fast | Fast only — the browser port can't change synthesis length; `preservesPitch` keeps the voice natural |
| Local AI | llama.cpp subprocess + GGUF | **In this browser** (WebLLM on WebGPU, Qwen2.5 1.5B/0.5B/3B) **or** your own OpenAI-compatible server (llama-server, Ollama, LM Studio) |
| Open data folder | Yes | Not applicable |

### Local AI notes

- **In this browser** needs a WebGPU-capable browser (current Chrome or Edge).
  Models download once (roughly 350 MB – 1.8 GB) and are cached by the browser.
- **My own server** needs the server to allow cross-origin requests from this
  page. llama.cpp's `llama-server` does this by default; Ollama needs
  `OLLAMA_ORIGINS` set to include this page's origin.

## Layout

```
web/
  index.html            app shell + modals
  src/
    main.ts             reader UI and logic (ported from the desktop app)
    platform/           browser implementations of the native-only pieces
      storage.ts        IndexedDB key/value store for book bytes and audio
      files.ts          file picker, clipboard, external links
      article.ts        client for the article importer endpoint
      piper.ts          Piper client, WAV helpers, chapter cache
      piper.worker.ts   Piper synthesis off the main thread
      llm.ts            WebLLM + OpenAI-compatible completions
      prompts.ts        explain / examples / chat prompts (same as desktop)
  server/
    article-proxy.mjs   article fetcher with SSRF guards (shared by dev + prod)
    server.mjs          production static server + article endpoint
  public/
    ort/                ONNX Runtime WASM (served locally)
    piper/              Piper phonemizer WASM + data (served locally)
```

## Security notes

- The article endpoint refuses private, loopback and link-local addresses on
  every redirect hop, accepts only http/https on ports 80/443, caps responses
  at 20 MB, and requires a custom request header that cross-origin pages can't
  send without a CORS preflight that this server never grants.
- The DNS check and the fetch are separate lookups, so a hostile DNS server
  could in principle rebind between them. For a publicly exposed deployment,
  run the server behind an egress firewall that blocks private ranges.

## Hosted reader

The [hosted app](https://read-web-82386277894.asia-south1.run.app) uses its own browser storage. Sign in with your existing account to download synced books. The hosted article importer requires a signed-in, allowed Read account. Local usage is unchanged.

Run `npm run build` from web/ with the shared voice assets available. Deploy from web/ with the included Dockerfile and .gcloudignore. The container needs FIREBASE_API_KEY and ALLOWED_UIDS to authorize article imports. Allow the exact hosted origin in the sync API, book bucket CORS and Read Connect Cloud.

## Read Connect Inbox

Use **Settings → Sync → Read Connect Inbox** to enable receiving drafts. [Review AI documents, notes, maps and reading plans](../cloud-mcp/README.md#read-connect-inbox) before saving.

## Daily Journal and Read Connect

In Journal → Knowledge, choose a day and sync recent activity. Search highlights, bookmarks, vocabulary, PDF annotations and saved map labels. Related PDF links are matched by papers read that day because links have no creation timestamp.

Enable incoming drafts in Connect Inbox. Copy the request into a connected Claude or ChatGPT chat. Only checked captures are copied with the prompt. The chat can also read synced records through its existing permissions. The web app does not run an AI model through MCP.

Review the returned document in Connect Inbox and save it. Close the inbox and review the saved reflection under Knowledge before adding it to your personal writing. Matching uses a Read Connect Markdown document titled `Daily reflection YYYY-MM-DD` for the selected local date. Documents saved elsewhere need a local download. The original document remains in the library.

Run `node scripts/test-inbox.mjs --journal` after building web. The test uses a local MCP relay and synthetic data. Add `--hosted` to exercise the public web bundle with the same isolated relay.

## Detailed Journal sync

Enable Settings → Sync → Sync detailed Journal activity on each web browser signed in to the same account. This opts that browser into sending up to 90 calendar days of local reading, listening and idle measurements for titles with sync keys. Only enable it on a profile whose local history belongs to that account. Signing out resets the preference. The existing library, local history and personal notes remain on the browser.

The web reader adds optional webActivity rows to its existing per-device journal snapshots. Remote rows are account-scoped, matched by content key, and excluded from uploads. Concurrent device time adds together. Local history retains 2,000 intervals. Large snapshots omit intervals before omitting daily breakdowns to stay under the sync item limit. Existing journal summaries remain independent.

Run node scripts/test-web-journal-sync.mjs after building web to exercise two isolated browsers with a test transport. Pass the web origin to test a deployed build.

## Shared reading status

The web Library uses signed-in Journal summaries to rank recently read titles, Continue Reading and Up Next. The sidebar derives minutes and streak activity from the same summaries. Journal → Read today includes titles from other devices even without detailed activity enabled. Progress and file downloads still use normal sync. Brief opens without a recorded reading event can remain local. Updates appear after sync, and an open reader retains its current position.
