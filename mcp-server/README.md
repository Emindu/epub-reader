# Read Connect

Read Connect gives a local MCP client access to the open desktop reader. It requires the updated desktop build. The browser/PWA and phone apps do not host the bridge.

## Quick start

Use Node 22.18+ with built-in TypeScript stripping enabled (or current Node 24+). In a fresh checkout, run the following from the project root.

```powershell
npm ci
npm ci --prefix mcp-server
npm run tauri dev
```

Keep Read open. In **Read Connect → Connection**, enable the connection and choose what you want to share. All data permissions start off. You can return here from Settings → Appearance or the reader's More menu.

In a second terminal in the project root, run the setup command for your client. These commands register a local stdio server. They do not enable permissions in Read or start an AI conversation.

| Client | Command |
| --- | --- |
| Claude Desktop | `node mcp-server/setup.mjs --claude` |
| ChatGPT desktop on a local Codex host | `node mcp-server/setup.mjs --chatgpt` |
| Print JSON and TOML without changing anything | `node mcp-server/setup.mjs` |

- Fully quit Claude Desktop before editing its configuration. The Claude command merges the entry into the standard user configuration and backs up an existing file. If your installation uses a different folder, locate the configuration in Claude Desktop's developer settings and run `node mcp-server/setup.mjs --claude "FULL_PATH_TO/claude_desktop_config.json"`. Restart Claude Desktop.
- The ChatGPT command requires the Codex CLI on PATH. It registers the server in the current Codex home. Select the same local host and start a new conversation. Alternatively use the printed executable and single argument in the desktop MCP settings. A web chat cannot launch this local command.
- Both commands leave an existing read-connect entry alone. If you move this checkout, update the absolute path in each client. Keep the server folder and its node_modules installed.
- To disconnect, turn Read Connect off in Read. To unregister, remove only the read-connect entry from Claude's mcpServers or run `codex mcp remove read-connect` for the local Codex host.

References: [Claude local MCP](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) and [OpenAI local MCP configuration](https://developers.openai.com/codex/mcp/).

## Try these prompts

1. “Call read_status. What can you access?”
2. “What am I reading? Explain the selected text in simple Sinhala.”
3. “Save a study guide titled Sound and hearing to Read as Markdown.”
4. “Create a mind map of the current page, attach its source token to the relevant nodes, and show it in Read.”
5. “What did I read today? Use reading history and summarize any available logged passages.”
6. “Use get_current_chapter and follow nextCursor until null. Create a study map for the whole chapter.”

## Daily digests with Claude Desktop

After updating Read, fully quit and reopen Claude Desktop to load the new tools. Open **Daily journal**, pick a date and click **Read Connect** on the Daily digest card. Enable the connection, history, journal passages and **Save daily digests in the desktop Journal**. Scrolling access is optional. Share only what you want your AI provider to process.

Choose **Copy Claude prompt** and paste it into Claude Desktop. Keep Read open while Claude reads the permitted passages and writes the digest. The MCP prompt `daily-journal-digest` also accepts an optional local date. The desktop app sends no chat message automatically. This flow uses Claude through MCP and needs no separate API key in Read.

Review the results in the selected day. Click a citation to open its source, with a fallback to the chapter or book for older entries. Generated summaries can contain errors. The app verifies citation IDs and coverage but cannot verify the model's interpretation. Empty days need logged text before a digest can be saved.

## Daily recall with Claude Desktop

1. Fully exit and reopen Claude Desktop after updating the server. Keep Read open.
2. Choose a day in **Daily Journal → Recall**. Under **Read Connect**, enable the connection, reading history, journal passages and **Save recall questions and flashcards in Daily Journal**. Scrolling access is optional. You can create a deck without creating a digest.
3. Use **Copy Claude prompt**, then paste and send it in Claude Desktop. The MCP prompt `daily-journal-recall` takes an optional local date. By default the prompt asks for five mixed cards when enough evidence is available. Claude uses permitted journal passages. Your provider may process them in the cloud.
4. Review the saved deck in Read. Choose an option to check a multiple-choice answer, compare a written response with the example, or flip a flashcard. Verify uncertain answers through their source links. Read checks source IDs and choice structure, but cannot establish that an AI answer is factually correct.

**Review due cards** collects new and overdue cards across all dates. Read saves each rating immediately. Good advances through intervals of 1, 3, 7 and 30 local calendar days. Hard steps back, Easy skips ahead, and Again resets the card for a retry in 10 minutes. Incorrect choices allow only Again. **Practice** is ungraded and leaves due dates untouched.

The four weekly retention figures count successful repeat attempts, including self-ratings. They exclude first attempts and practice. Written responses stay in the review screen and are discarded when you leave the card. No MCP tool exposes ratings or typed responses. Decks are independent of vocabulary reviews and remain in local storage and journal backup exports even when scrolling passages expire. Delete a deck in Recall to remove its cards and review history from Read.

## Daily knowledge with Claude Desktop

1. Fully quit and reopen Claude Desktop after updating the server. In Read Connect enable reading history, journal passages and **Save knowledge maps in Daily Journal**. Enable normal reading capture if you also want to share estimated scrolling passages.
2. Select a date in **Daily Journal → Knowledge**, choose **Copy Claude prompt** and paste it into Claude. You can also use the MCP prompt `daily-journal-knowledge`. Each request covers one day. Claude needs at least one shared passage.
3. Select any concept or follow a branch. Arrows show the direction of the relationship. Expand a title to check the evidence. Read validates references, while the interpretation is Claude’s. Previews require unchanged local passages. Reader links can fall back to the chapter or book.
4. Choose **Month** or **All time** to combine maps locally. Matching names merge after Unicode, case and whitespace normalization. Synonyms stay separate and identical labels may have different meanings. **Rediscover** offers readings or highlights from 7, 30 and 365 days earlier, filling gaps with recent entries.

Maps and observations are searchable in Reading memory and included in the local journal JSON backup. They persist after passage expiry. Deleting a map removes its observations. Read Connect does not send saved maps or personal observations to Claude. The separate library mind map permission is independent.

## PDF figures with Claude Desktop

After updating the server, quit and reopen Claude Desktop. Enable Read Connect, current title and passage sharing in Read. In the desktop PDF reader, use **Area** to capture a figure, then **Annotations → Study figure → Copy Claude prompt**. Keep the PDF open and paste the prompt into Claude. Only the selected crop is available through the token. Large crops may be compressed. Check small labels and equations against the original.

The prompt contains a single-use token valid for five minutes. Anyone with that token and local connector access can fetch the image once. Copying a fresh figure prompt replaces the last one. Closing the document or disabling passage sharing revokes it. Copying a text prompt puts the text directly on your clipboard and needs no connector.

## Tool reference

| Tool | Arguments | Result |
| --- | --- | --- |
| read_status | none | Availability and permission flags |
| get_pdf_figure | token | Returns only the explicitly shared PDF crop as an image. Requires current title and passage access and a fresh token. |
| get_pdf_region | token | Same one-use crop access as get_pdf_figure. |
| get_pdf_context | none | Current page, outline section and visible text. |
| get_pdf_selection | none | Selected text on the current PDF page. |
| get_pdf_pages | startPage, optional endPage and offset | Read a page range. Continue using nextPage and nextOffset. |
| get_pdf_chapter | optional startPage and offset | Current outline section. Use page ranges if the PDF lacks an outline. |
| search_pdf | query, optional startPage | Search up to 25 pages per call. |
| get_pdf_annotations | optional page and offset | Annotation text and notes, excluding image data. |
| navigate_pdf | page | Change the page in the open desktop PDF. |
| get_daily_digest_context | optional date, contextId and offset | One local day's shared passages with citation IDs. Follow nextOffset with the same contextId until null. Requires history and logs. |
| save_daily_digest | date, contextId, summary, takeaways, concepts, readingSummaries, optional connections, disagreements, questions and nextReading | Saves a local version from a fully retrieved context. Requires digest saving permission. Start with fresh context for a new version. |
| save_knowledge_map | date, contextId, title, concepts, links | Saves 1–30 cited concepts and up to 60 directed relationships from a fully retrieved day. Repeating the same request keeps existing observations. Retrieve a fresh context to create another map. |
| save_recall_deck | date, contextId, title, cards | Saves 1–30 source-linked cards from a fully retrieved daily context. Each card has kind (choice, open or flashcard), question, answer, sources and optional explanation. Only choice cards require choices. Repeating the same request preserves progress. Use fresh context for another deck. |
| get_reading_context | optional scope of metadata, selection, page or chapter | Open title, author, chapter, percentage, format and a temporary source token. Text requires separate permission. |
| get_current_chapter | optional cursor | Read the current EPUB chapter or scrolling text document. Pass nextCursor as cursor until null. Requires full chapter access. |
| get_reading_history | optional date, days and offset | Journal entries including closed books, time, chapters and start/end percentages. The range ends on date and spans 1–31 days. |
| get_reading_passages | optional date, title and offset | Logged read-aloud, focus and selected text, plus optional visible text from desktop reading. Filter by exact title. Requires history and journal passage access. |
| send_document | title and markdown | New library document. Identical content reuses its existing ID. No silent navigation. |
| create_mind_map | title, nodes, optional show | A persistent local map. Immediate display also requires Show permission. |

Example map arguments

```json
{
  "title": "Sound",
  "show": true,
  "nodes": [
    { "id": "sound", "label": "Sound" },
    { "id": "pitch", "label": "Pitch", "parent": "sound", "note": "How high or low a tone sounds" },
    { "id": "volume", "label": "Loudness", "parent": "sound" }
  ]
}
```

Include an optional `source` field on any node using the exact token from get_reading_context. The last 256 tokens are valid until disconnect or restart. A saved map retains its source locations after restart. Open **Read Connect → Mind maps** to revisit a map. Drag to pan, scroll to zoom, select a node to inspect notes, collapse a branch, or open its source passage. SVG export captures the expanded branches currently displayed.

## Scope and privacy

- A digest uses the permitted logged passages, optional estimated scrolling and title coverage counts. It excludes private reflections, notes and unrelated library text. Up to four contexts remain in memory for one hour or until disconnect or permission changes. Digests are searchable in Reading memory and included in the JSON backup. They remain on this desktop until deleted independently of scrolling retention. Saving a digest does not overwrite reflections or earlier digests.

- The Node server starts under the MCP client and uses stdio. The native bridge listens on an ephemeral IPv4 loopback port only while enabled. Discovery uses a random session key in the current user's app-local data folder under `com.read.app/connect/session.json`. Never share this file. There is no public HTTP endpoint.
- Permissions apply to all local processes that can read the session file under your OS account. Enable only the scopes you need. A cloud AI provider can receive the content its client requests.
- New documents use the regular library and its existing sync settings. Send Markdown without raw HTML, images, or embedded content. Only HTTP(S) links are supported. Documents are capped at 100,000 characters, maps at 100 nodes, and requests at 512 KiB. No MCP tool can delete or overwrite books.
- Maps are stored in this desktop webview's IndexedDB. They do not sync. A development profile may have different data from an installed build. Export maps before clearing app data.
- Journal tools default to today on the desktop's local calendar. Supply YYYY-MM-DD for another day. Pass nextOffset as offset until null. History reflects recorded active reading, including synced entries when available. Brief opens can be absent. Neither tool shares private reflections.
- For more detailed recaps, enable history, journal passages and **Capture and share visible text during normal reading** in Read Connect → Connection. This opt-in feature starts with new reading while Read Connect is on. It samples active, focused EPUB pages, desktop PDF pages, articles, Markdown and plain text about 1.5 seconds apart, keeping text visible across consecutive samples. Fast scrolling can skip passages and visibility cannot establish what you actually read.
- Scrolling passages stay in separate desktop storage for 30 local calendar days by default, with a daily limit of 400,000 characters. Daily journal → Storage & privacy offers 30 days, 90 days, one year or forever. The tool reports includesScrolling and scrollLimitReached. Disabling scrolling access stops sharing. A connected AI client can send retrieved passages to its provider.
- In **Daily journal**, enable **Save normal reading even when Read Connect is off** to record locally without an MCP connection. Either recording switch can keep capture active. Turn both off to stop recording. Enabling scrolling access in Read Connect shares previously saved passages too. Search the day by title, chapter or text and filter by source. The journal Markdown file export includes visible passages marked as estimates. Delete one day of scrolling passages in the journal or use **Clear scrolling history** in Read Connect to erase all days. Neither action deletes other journal entries.
- EPUB and text pages and selections are limited to 8,000 characters. Chapter scope with excerpt access alone returns up to 24,000 characters. Enable full chapters to receive consecutive 16,000-character parts from the beginning. Keep the book open. The last eight cursors are held in memory and cleared on disconnect or revocation. A spine basis means only the current EPUB section could be established. Check basis before claiming a complete chapter. Markdown and plain text use the entire document.
- EPUB progress and savedProgress are percentages. progressBasis indicates whether the live position or saved value was used. Progress measures position and can decrease on backward navigation.
- PDF tools use the desktop study reader. The original viewer cannot report manual scrolling. Current title and passage access allow current context and selection. Enable separate permissions for page ranges and search, private annotations, or page navigation. All three default to off. Navigation requires title access. For scans, try **Research → Recognize page** and review the English OCR in Reflow. Restart Claude Desktop after updating the server to refresh its tool list.
- The MCP client needs the same OS user and data directory as the app. For a custom data directory, set READ_CONNECT_SESSION to the absolute session.json path in the client's MCP server environment. Never put the key itself in configuration.

## Verification

From the project root run `npm run build`, `npm run test:desktop`, `npm --prefix mcp-server test` and `cargo test --manifest-path src-tauri/Cargo.toml --lib`. The browser tests default to Edge. Set READ_BROWSER to another installed Chromium channel if necessary.

The MCP test starts the real stdio server and SDK client with an isolated browser profile and simulated native services. Rust tests separately exercise the native listener, unauthorized access and shutdown.
