# Read — Minimalist EPUB & Document Reader

**Read** is a modern, high-performance desktop application for reading e-books and documents. Built with **Tauri v2**, **TypeScript**, and **Rust**, it offers an offline-first, distraction-free reading experience with neural text-to-speech, a local AI assistant, built-in dictionary lookups, spaced-repetition vocabulary learning, bionic focus reading, and deeply customizable typography.

## PDF reader · Desktop

Open a PDF to use Read’s PDF.js viewer. Choose **Continuous**, **Single page**, or **Two pages**, then fit the width or page or set a zoom percentage. Read remembers the position, layout, zoom, paper and crop per document on this desktop. Use **Ctrl+F** to find text, **F** for distraction-free reading and **Esc** to leave focus. The toolbar includes page previews, an expandable outline when provided, and bookmarks. The PDF settings button offers original, light, sepia and dark paper plus manual 5% or 10% edge cropping. Filters affect figures too.

Select text to highlight, underline, add a note, look up a word, speak, copy or quote it in Ask AI. Choose a color in the toolbar. Use **Drawing** for pen strokes, **Area** to capture a figure and **Margin note** to pin an observation. Return to **Select** or press Escape to stop drawing. Search and selection require a PDF text layer. Image-only scans still support area capture, pen strokes and margin notes.

**Annotations** lists your marks by chapter and page. You can revisit them, edit their notes, delete them or export Markdown with embedded PNGs. Annotations are saved outside the original PDF, separately from the shared highlights collection and journal backups. Export them before removing a book or clearing local data. Bookmarks use Read's existing library storage.

**Optional PDF sync** — Sign in with the same account in desktop and web, enable **Settings → Sync → Sync PDF annotations** on each device and select **Sync now**. Existing highlights, underlines, notes, drawings, captured images, research collections and linked notes are included. The same PDF bytes identify a document across devices. Page links to missing PDFs become available when those files arrive. Separate marks, memberships and links merge independently. Concurrent changes to one item follow the existing timestamp rules. Disabling this option leaves previous copies in place. Sign-out resets the option and retains local data. Large annotations use the existing private file service. Deleting them removes the synced record, but the service may retain the underlying attachment and count it toward storage.

Run `node scripts/test-pdf-sync.mjs` with Edge installed to exercise both clients against an isolated in-memory service.

For the current session choose **PDF settings → Open in original viewer**. To change the default, use **Settings → Appearance → PDF reader** and reopen the book. Read also tries the original viewer if PDF.js fails. The browser viewer cannot display Read's annotation overlays.

### Reflow and Study

Choose **Reflow** to read one PDF page at a time with adjustable typeface, size and spacing. The reader uses the PDF text layer and tries to reconstruct headings, paragraphs, columns and simple tables. Use **Row order**, **Two columns** or **Show all** if the page looks wrong. **Original page** restores the printed layout on the same page. Check formulas, detected tables and complex layouts against the original. Image-only scans need the original layout.

Open **Study** beside either layout, or choose **Study selection** for selected text. Request a summary, key concepts, an equation walkthrough, a worked example, practice questions or a custom answer. Read uses your existing AI setup when you click the named model button. Cloud AI sends the selected excerpt or page to the configured provider. You can also copy a text prompt to Claude. Source text is capped at 8,000 characters. Save responses into page notes, revisit section highlights and copy detected tables as tab-separated text.

For a diagram or formula, use **Area** on the original page, then **Study figure** in Annotations. [Share the selected image once through Read Connect](mcp-server/README.md#pdf-figures-with-claude-desktop).

### Listen, review and compare PDFs

Use **Listen** for continuous narration, or select a passage and choose **Read from here**. The reader follows spoken text across pages and remembers your position. PDF settings includes resume and restart controls. Check the reading order in Reflow for multi-column pages.

With [Read Connect](mcp-server/README.md) enabled, opt into normal reading capture to include visible PDF passages in your Daily Journal. Page ranges, annotation sharing and remote page changes each have their own permission. The original viewer cannot report manual scrolling.

Choose **Research** in the desktop PDF toolbar. Select local PDFs for a collection, compare two independently navigable pages and click either page to zoom. **Link pages** saves your note and both page numbers locally. Research links are separate from PDF annotations and journal backups. Search results open on the right.

- **Exact** searches for a phrase. **Related concepts** estimates similarity from recurring words across the selected pages, using the first 6,000 characters per page. It runs locally and may miss synonyms.
- **References** looks for common bibliography headings, bracketed numbers and DOIs. Search for a citation such as `[1]` to find possible matches. Verify the source before citing it.
- **Recognize page** runs offline English OCR on the main reader's current page. Review the result in Reflow before using it for narration, search or AI. **Clear OCR** restores the PDF text. OCR expires when the document closes and leaves the PDF unchanged.

Run `npm run build` and then `npm run test:pdf` to exercise the desktop PDF reader with generated documents.

## Daily Journal · Desktop

Open **Daily journal** from the sidebar. Pick a calendar day to review its timeline, reading modes, daily goal, passages, notes and reflection. **Compact** switches to a smaller view. New sessions and source positions are local to this desktop. Older and synced daily totals can include unclassified time. The goal starts at 30 minutes and is editable.

Use **Reading memory** to search across dates by words, title, chapter and source type. Open a result's date to revisit the journal or use its position to return to the reader. Older entries without a position may open the chapter or book instead. Scrolling passages are estimates and can be copied or deleted individually.

Under **Storage & privacy**, choose 30 days (default), 90 days, one year or forever for scrolling history. Shorter retention can permanently remove older scrolling passages. **Export journal backup** saves a plain JSON snapshot containing private reflections, annotations, sessions and passages. Store it privately. It excludes original book files and is separate from the daily Markdown export.

### PDF search performance

Desktop and web share a local Research search worker. Related concepts ranks batches of up to 400 pages using the bundled Rust WebAssembly module. The worker falls back to typed-array JavaScript if WebAssembly fails. When workers are unavailable, the same JavaScript runs in the reader. Closing Research releases the worker and its in-memory text cache. Exact and reference searches reuse this cache too.

Normal builds need no Rust WebAssembly toolchain. After editing `src/pdf/ranking.rs`, run `rustup target add wasm32-unknown-unknown` and `node scripts/build-ranking.mjs`. Include the updated `src/pdf/ranking.wasm` with the source. Build both apps, then run `node scripts/test-pdf-ranking.mjs` with Edge to check both engines and a blocked worker.

## Read Connect Cloud

[Enable live reading](cloud-mcp/README.md#live-reading) for an open desktop or web reader under **Settings → Sync**. The cloud connection is optional and independent of desktop MCP.

## Read Connect · Desktop

Open **Daily Journal → Knowledge** to [connect ideas with Claude](mcp-server/README.md#daily-knowledge-with-claude-desktop). Explore related concepts across titles, months and earlier reading days. Inspect the cited passages and add private observations.

Open **Daily Journal → Recall** to [create recall decks with Claude](mcp-server/README.md#daily-recall-with-claude-desktop). Review due cards across dates, check multiple-choice answers, compare written responses, and flip flashcards. Practice leaves the schedule unchanged. Decks, ratings and review dates are stored on this desktop and included in the journal backup. Typed answers are discarded.

Use the **Daily digest** card in Daily Journal to [create a source-linked reading digest with Claude Desktop](mcp-server/README.md#daily-digests-with-claude-desktop). Search previous versions in Reading memory or review, copy and delete a version in its journal day. The local JSON backup includes digest versions.

[Set up Read Connect](mcp-server/README.md) to share the current reading context with Claude Desktop or a local ChatGPT/Codex host, receive Markdown documents, and explore interactive mind maps with links back to passages. The connection and all sharing permissions start off.

## 🖥️ Platform Support

Currently released for **Windows 11** (installers below) — **macOS support is coming soon**. Linux isn't packaged yet either, but the app builds and runs from source on all three via Tauri.

➡️ **[Download the latest Windows release](https://github.com/Emindu/epub-reader/releases/latest)**

---

## 📸 Screenshots

| | |
|---|---|
| **Library** — grid view with per-book progress | **Reader** — auto-hiding chrome, live progress bar |
| ![Library](docs/screenshots/01-library.png) | ![Reader](docs/screenshots/02-reader.png) |
| **Table of Contents** — chapters, bookmarks, highlights & vocab in one drawer | **Typography** — 7 fonts, layout, size, line height, margins |
| ![Table of Contents](docs/screenshots/03-toc.png) | ![Typography](docs/screenshots/04-typography.png) |
| **Neural TTS** — Piper voices with live sentence highlighting | **Focus Mode** — auto-advancing word/sentence tracker |
| ![Text-to-Speech](docs/screenshots/05-tts.png) | ![Focus Mode](docs/screenshots/06-focus.png) |
| **Dictionary** — instant lookup, phonetics, highlights | **AI "Explain in Context"** — local LLM disambiguates the word as used in the sentence |
| ![Dictionary popup](docs/screenshots/07-dictionary.png) | ![AI explain in context](docs/screenshots/11-ai-context.png) |
| **AI Example Sentences** — fresh, on-demand usage examples for the same word | |
| ![AI example sentences](docs/screenshots/12-ai-examples.png) | |
| **Vocabulary Review** — SM-2 spaced-repetition flashcards | **Themes** — 16 curated color palettes |
| ![Vocabulary review](docs/screenshots/08-vocab.png) | ![Settings themes](docs/screenshots/09-settings.png) |
| **Local AI** — on-device LLM engine & model manager | |
| ![Local AI settings](docs/screenshots/10-localai.png) | |

---

## ✨ Features

### 📖 Multi-Format Document Reader
- **Supported Formats**: Full support for **EPUB**, **PDF**, **Plain Text (.txt)**, and **Markdown (.md)** files.
- **Web Article Import**: Paste a URL to pull in any web article — extracted with Mozilla Readability, sanitized, and converted to Markdown — so it drops straight into your library and gets full typography, dictionary, TTS, and focus-mode support like any other book.
- **Reading Modes**: Switch between **Paginated**, **Two-Page Spread**, and **Continuous Scroll** layouts.
- **Table of Contents & Navigation**: A single drawer combines the chapter tree, bookmarks, highlights, and saved vocabulary for the current book, with page estimation, progress percentages, and time-remaining per chapter.
- **Reflow & Window Management**: Automatic responsive reflow on window resize or minimization without breaking reading location.

### 🎧 Neural Text-To-Speech (TTS) & Audiobook Mode
- **Piper Neural TTS Integration**: Embedded Rust engine to download and execute offline high-quality neural voice models (ONNX models via Piper), with live sentence highlighting as it reads.
- **System Speech Engine**: Built-in fallback to native OS Web Speech API voices.
- **Audiobook Pre-Caching ("Batch Synthesis")**: Cache entire chapters into high-fidelity WAV files with sentence timestamp tracking for instant, seamless playback.
- **Playback Controls**: Adjustable speech rate (0.5x – 2.0x), natural pitch preservation option, sentence/word skipping, and automatic chapter progression.

### 🧠 Local AI Assistant & Vocabulary Journal (SRS)
- **On-Device LLM (llama.cpp)**: A built-in settings panel manages a bundled `llama.cpp` engine and a catalog of GGUF models (Qwen2.5 0.5B / 1.5B / 3B Instruct, or any custom `.gguf` URL) — fully offline once installed, no API keys required.
- **Chat About This Page**: Ask the local model questions about the current page or chapter directly from the reader toolbar.
- **Instant Dictionary Lookup**: Select any word to instantly view definitions, phonetics, and pronunciation (via Free Dictionary API).
- **AI "Explain in Context"**: The local model explains what a word means *as used in the sentence* — disambiguating senses, idioms, and technical terms — plus AI-generated example sentences. See [AI Smart Dictionary Architecture](docs/ai-smart-dictionary-architecture.md).
- **Contextual Flashcards**: Automatically saves the surrounding sentence context when adding words to your vocabulary list.
- **SM-2 Flashcard Review System**: Built-in spaced repetition algorithm to review saved words with "Again", "Good", and "Easy" ratings, with a daily new-card cap to prevent review pile overwhelm.

### ⚡ Bionic Focus & Speed Reading
- **Focus Reading Mode**: Auto-advancing word/sentence highlight tracker with adjustable speed (WPM), play/pause, and next/previous controls.
- **Focus Tracker (in Typography)**: Toggle word- or sentence-level highlight follow-along while reading normally, independent of the dedicated focus mode.

### 🎨 Design & Typography Engine
- **16 Curated Themes**: Default, Parchment, Almond, Sage, Mist, Blush, E-Ink, E-Ink Warm, Flexoki, Ayu, Catppuccin, Everforest, Gruvbox, Nord, Rosé Pine, and Solarized — including two dedicated grayscale "E-Ink" looks for e-paper-style reading.
- **Appearance Modes**: Dark Mode and Light Mode support with smooth transition effects.
- **7 Font Families**: Serif (*Newsreader*), Literata, Lora, Bitter, Sans (*Inter*), Atkinson (Hyperlegible), and Monospace (*JetBrains Mono*), with custom line heights (Compact/Normal/Relaxed), text scaling, and margin widths (Narrow/Medium/Wide).

### 📌 Bookmarks, Highlights & Analytics
- **Multi-Color Highlights**: Yellow, Green, Blue, and Pink highlight annotations attached to book locations (EPUB CFI), editable from an inline color-picker popover.
- **Bookmarks**: Quickly pin locations within any book or chapter.
- **Reading Statistics**: Streak tracking (consecutive days read) and total reading time log.
- **Local Library Storage**: Imported books are safely adopted into `AppData` for persistent offline reading.

---

## 🏗️ Architecture

Read uses a decoupled architecture separating the lightweight native OS shell (Rust/Tauri) from the web presentation and reader engines (TypeScript/HTML/CSS).

```
┌─────────────────────────────────────────────────────────────────┐
│                      Frontend UI (Webview)                      │
│                                                                 │
│  ┌───────────────────────┐ ┌─────────────────────────────────┐  │
│  │     Library View      │ │          Reader Screen          │  │
│  │ (Book Grid, Storage)  │ │ (Epub.js, PDF.js, Marked.js)    │  │
│  └───────────────────────┘ └─────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────┐ ┌─────────────────────────────────┐  │
│  │   Vocabulary & SRS    │ │    Speed Reading & Focus      │  │
│  │     (SM-2 Engine)     │ │        (RSVP Engine)            │  │
│  └───────────────────────┘ └─────────────────────────────────┘  │
└────────────────────────────────┬────────────────────────────────┘
                                 │ Tauri IPC Commands / Events
┌────────────────────────────────┴────────────────────────────────┐
│                      Tauri Backend (Rust)                       │
│                                                                 │
│  ┌───────────────────────┐ ┌─────────────────────────────────┐  │
│  │ Native Filesystem     │ │  Piper Neural TTS Manager       │  │
│  │ (App Data Storage)    │ │  (Status, Download, Synthesize) │  │
│  └───────────────────────┘ └─────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────┐ ┌─────────────────────────────────┐  │
│  │ Chapter Audio Cache   │ │  Binary / Voice Archiver        │  │
│  │ (WAV Concatenation)   │ │  (Curl + Tar Subprocesses)      │  │
│  └───────────────────────┘ └─────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────┐                                     │
│  │ Local LLM Manager     │                                     │
│  │ (llama.cpp + GGUF)    │                                     │
│  └───────────────────────┘                                     │
└─────────────────────────────────────────────────────────────────┘
```

### Component Breakdown

1. **Backend Shell (Rust / Tauri v2)**:
   - Location: [`src-tauri/`](file:///d:/One%20Drive/OneDrive%20-%20D%20F%20N%20TECHNOLOGY%20%28PVT%29%20LTD/Documents/personal/epub-reader/src-tauri/)
   - **`lib.rs`**: Core Tauri commands for Piper TTS engine control (`piper_synthesize`, `piper_batch_synthesize`), model download manager (`piper_download_file`), voice catalogue indexing, and file unarchiving via system `curl` / `tar`. Also hosts the local LLM smart-dictionary and chat commands (`llm_status`, `llm_explain`) that drive a bundled `llama-cli` subprocess — see the [AI Smart Dictionary Architecture](docs/ai-smart-dictionary-architecture.md) doc for diagrams and the output-parsing pipeline.
   - **Tauri Plugins**: Uses `tauri-plugin-fs` for persistent app storage, `tauri-plugin-dialog` for native open dialogs, `tauri-plugin-clipboard-manager` for copy actions, and `tauri-plugin-opener` for native folder navigation.

2. **Frontend Layer (TypeScript / Vite)**:
   - Location: [`src/`](file:///d:/One%20Drive/OneDrive%20-%20D%20F%20N%20TECHNOLOGY%20%28PVT%29%20LTD/Documents/personal/epub-reader/src/)
   - **`main.ts`**: Single-page application logic driving library management, reader engine lifecycle, theme management, dictionary popups, vocabulary flashcards, reading statistics, local LLM chat, and speech controls.
   - **`styles.css`**: Design system tokens, glassmorphic dark/light UI themes, typography styling, custom scrollbars, and drawer transitions.
   - **`index.html`**: Semantic structure for Library and Reader screens, drawer panels, popovers, and dialogs.

3. **Core Rendering Engines**:
   - **EPUB**: Rendered via `epubjs` into an iframe sandbox with custom CSS overrides for theme synchronization.
   - **PDF**: Rendered via `pdfjs-dist` using web worker threads (`pdf.worker.min.mjs`).
   - **Markdown / Text**: Rendered natively via HTML DOM and compiled through `marked`.
   - **Web Articles**: Extracted with `@mozilla/readability`, sanitized with `dompurify`, and converted to Markdown with `turndown` before joining the Markdown reading pipeline.

---

## 🛠️ Development & Building

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://www.rust-lang.org/) (v1.75+)
- Windows, macOS, or Linux — packaged installers currently ship for Windows 11 only; macOS builds are in progress, and other platforms run from source in the meantime.

### Setup
```bash
# Clone the repository
git clone https://github.com/Emindu/epub-reader.git
cd epub-reader

# Install dependencies
npm install

# Run application in development mode
npm run tauri dev
```

### Production Build
```bash
# Build the native application binary
npm run tauri build
```

---

## 📄 License

MIT

## Read Connect Inbox

Use **Settings → Sync → Read Connect Inbox** to enable receiving drafts. [Review AI documents, notes, maps and reading plans](cloud-mcp/README.md#read-connect-inbox) before saving.
