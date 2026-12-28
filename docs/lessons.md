# Interactive lessons

A lesson is one `.html` file. Read on the web shows it interactively; the sync service turns the
same file into a static EPUB for the Kindle (KOReader plugin and OPDS). Sample: `sample-lesson.html`.

| In the file | On the web | On the Kindle |
| --- | --- | --- |
| `\( … \)`, `\[ … \]`, `$$ … $$` | typeset equations (KaTeX) | the same equations as MathML |
| `<details><summary>Show the answer</summary>…</details>` | opens on a tap | a link to an Answers section at the end, and back |
| `<ul class="choices">`, right one `<li data-correct>`, reasons in `data-note="…"` | tap to see if it is right, and why | lettered list, with the answer at the end |
| `<ol class="steps">` | one step at a time | all the steps |
| `<figure class="live">` with a picture and a `<script>` | the script runs | the picture |
| `<section class="note">` | a box | a box |

- `<title>` and `<meta name="author" content="…">` name it in the library. Pictures go inside the file as `data:` URLs or inline `<svg>` (use `currentColor` so it follows the theme).
- A single `$` is left alone, as it is usually money. Write `<` in an equation as `&lt;` or `\lt`.
- Shorthands: `<meta name="tex-macros" content='{"\\R":"\\mathbb{R}"}'>`.
- Styles, forms and other scripts are removed. The lesson takes the reader's font, size and theme.

## Live figures

The script gets an empty element called `root` to draw in, and the colours `var(--ink)`, `var(--paper)`
and `var(--accent)`; the frame grows to fit. It has no network, no storage and no access to Read.
If it fails, the picture is shown instead. `data-height` sets the height before it has loaded.

## From Markdown

    python3 scripts/lesson-figures.py <sources> <pictures>
    node scripts/make-lessons.mjs <sources> <lessons> --pictures <pictures> --live scripts/lesson-live --author "The Geometry Letter"

This reads front matter, `$…$` equations, `::: {.pause}` / `{.reveal}` / `{.check}` / `{.answers}` / `{.hook}` /
`{.example}` / `{.key}` blocks, and matplotlib code in `figure` blocks (it runs that code, so only use sources you trust).
A file `<figure id>.js` in the live folder makes that figure interactive.

## How it is built

- `web/src/lesson.ts` cleans and draws the lesson in the normal text reader, so highlights, read-aloud (equations are spoken in words), chat and the Book layout work.
- Each live figure runs in its own `<iframe sandbox="allow-scripts">` with a policy that blocks all requests, because the page around it holds the sign-in and saved keys.
- `sync-server/lesson-epub.mjs` makes the EPUB. `sync-server/lesson-math.mjs` holds what both must agree on. Keep the KaTeX version the same in `web/` and `sync-server/`.
- Release the sync service before the web app: the older service hands a lesson to the Kindle as a broken EPUB.
- Tests: `sync-server/lesson.test.mjs`, and `node scripts/test-web-lesson.mjs` after building `web/`.
- Not done: the desktop and iPhone apps can't open lessons, and library search by meaning (`cloud-mcp/extract.mjs`) skips them.
