import './html-document.css';
import { getStoryVoice, setStoryVoice } from '../../src/voca-voice-choice';
import type { VocaTiming } from '../../src/voca';
import { installVocaStudio } from '../../src/voca-studio';
import { articleLink, bookmarklet, shareUrl, type ArticleLink } from './article-prefix';
import {openArticleStudy} from './article-study';
import {styleArticle} from './article';
import ePub, { Book, Rendition, Location, NavItem } from 'epubjs';
import { blobDelete, blobGet, blobGetPrefix, blobPut, requestPersistentStorage } from './platform/storage';
import { pickFile, readClipboardText, openExternal } from './platform/files';
import {
  PROVIDER_PRESETS, DEFAULT_MAX_CONTEXT_TOKENS, ByokConfig, KeyStore, SourceSection, Source as ChatSource,
  defaultConfig as defaultByokConfig, presetById, normalizeBaseUrl, localStorageKeyStore, maskKey,
  chat as byokChat, listModels, estimateTokens, formatTokens, buildContext, buildSystemPrompt,
  explainPrompt, examplesPrompt,
} from './platform/byok';
import {
  KEY_JOURNAL, Journal, DeviceDay, mergeJournals, deviceDay, DaySummary, DayHighlight, DayNote, DayWord,
  dayKey, shiftDay, dayRange, formatDayLong, formatDuration, recordReading, weekStrip,
  progressText, summaryMarkdown, exportMarkdown, reflectionPrompt, DayExcerpt, capWords, sliceByProgress,
  KEY_JOURNAL_TEXT, ReadTextStore, addReadText, pruneReadText, readBookWords,
  ReadTextChunk, readTextChunks, mergeReadText, parseReadTextKey, LegacyReadChunk, convertLegacyReadChunk,
} from './platform/journal';
import { fetchArticleHtml } from './platform/article';
import { fetchNewsFeedXml } from './platform/news-feed';
import { initNewsView } from './news-view';
import { initArticlesView, isRead, type ArticleRow } from './articles-view';
import { initPasteArticle, isPasted, pastedUrl } from './paste-article';
import { initKindleView } from './kindle-view';
import { renderKnowledge } from './journal-knowledge';
import { renderExplore } from './journal-explore';
import { activitySnapshots, boundedDay, remoteActivity, sharesActivity, shareActivity } from '../../src/journal-sync';
import { createJournalActivity } from './journal-activity';
import type { NewsItem } from '../../src/news';
import { piperStored, piperDownload, piperRemove, piperSynthesize, piperCacheLookup, piperCacheDeleteBook, piperBatchSynthesize, type CachedChapter } from './platform/piper';
import { WEBLLM_CATALOG, webgpuAvailable, webllmInstall, webllmRemove, normalizeServerUrl, serverListModels, complete, type LlmTarget, type WebLlmModel } from './platform/llm';
import { explainMessages, examplesMessages, chatMessages } from './platform/prompts';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { marked } from 'marked';
import { Readability } from '@mozilla/readability';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import { seenRect } from './book-scene';
import { BookStage, MIN_SPREAD_WIDTH, type PaperKind, type TurnDir } from './book-view';
import type { BookPdf } from './book-pdf';
import { InkLayer, type InkHost, INKS, type InkMode, type InkTool, type Stroke } from './book-ink';
import { Bookshelf, type ShelfBook } from './book-shelf';
import { initCategories, categoryItems, receiveCategories, idsOf, joinIds } from './categories';
import type { PaintRoot } from './book-paint';
import { sha256Key, articleKey } from './contentKey';
import { Sync, SyncItem, SyncChange, GLOBAL } from './sync';
import { enhanceCodeBlocks, prepareCodeForImport, addCodeFenceRule, restoreHeadings } from './codeblocks';
import { htmlDocumentToEpub, sandboxedHtmlDocument, sanitizeHtmlSnapshot, type HtmlDocumentMode } from './html-document';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;


/* ============================================================
   Types
   ============================================================ */
type Theme = 'default' | 'parchment' | 'almond' | 'sage' | 'mist' | 'blush'
  | 'eink' | 'einkwarm'
  | 'flexoki' | 'ayu' | 'catppuccin' | 'everforest' | 'gruvbox' | 'nord' | 'rosepine' | 'solarized';
type Appearance = 'light' | 'dark';
type FontKind = 'serif' | 'sans' | 'mono' | 'helix' | 'literata' | 'lora' | 'bitter' | 'atkinson';
type LineKind = 'compact' | 'normal' | 'relaxed';
type MarginKind = 'narrow' | 'medium' | 'wide';
type MeasureKind = 'full' | 'ch60' | 'ch70' | 'ch80';
type LayoutKind = 'paginated' | 'spread' | 'scroll' | 'book';
type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink';
type FocusTracker = 'off' | 'word' | 'sentence';
export type BookFormat = 'epub' | 'pdf' | 'txt' | 'md' | 'html';

interface Settings {
  theme: Theme;
  appearance: Appearance;
  font: FontKind;
  sizePct: number;
  line: LineKind;
  margin: MarginKind;
  measure: MeasureKind;
  layout: LayoutKind;
  libraryView: 'grid' | 'shelf';
  bookAngle: 'flat' | 'slight' | 'natural';
  textLayout: 'scroll' | 'book';   // articles and text files, which have no Page/Spread
  pdfLayout?: 'scroll' | 'book';   // until it is chosen, PDFs open as other books do
  focusTracker: FocusTracker;
  lastHighlightColor: HighlightColor;
  focusModeWpm: number;
  readingRuler: boolean;
  warmth: number;       // 0–100, screen warmth (amber tint) — 0 = off
  brightness: number;   // 40–100, screen brightness — 100 = untouched
}

interface BookRecord {
  id: string;
  title: string;
  author: string;
  identifier?: string;             // EPUB dc:identifier — stable across renames/moves
  contentKey?: string;             // same on every device (see contentKey.ts); filled in by backfillContentKeys for older records
  cloudOnly?: boolean;             // synced from another device; the file downloads on first open
  filePath: string;                // original file name (or article URL) — display + dedupe
  fileSize?: number;               // bytes of the imported file, used with filePath to dedupe
  storedRelPath?: string;          // key of our own copy in browser storage (see platform/storage)
  coverDataUrl: string | null;
  lastCfi: string | null;
  progress: number;
  addedAt: number;
  updatedAt: number;
  format?: BookFormat;
  sourceFormat?: BookFormat;       // original local-only format when a portable copy is synced instead
  htmlSourceRelPath?: string;      // interactive web copy; the synced book bytes are a static EPUB
  htmlSourceKey?: string;
  sourceFileSize?: number;
  sourceUrl?: string;               // present for web articles saved via "Read mode"; pasted:<id> for a pasted one
  lastOpenedAt?: number;            // stamped every time the book is opened (drives "recently opened")
  finishedAt?: number;              // set when the user marks the book / article as read
  categories?: string;              // ids of the categories it is in (see categories.ts); '' = taken out of all
  paper?: PaperKind;                // Book layout: the paper this one is printed on
}

interface Bookmark {
  cfi: string;
  text: string;
  chapter: string;
  createdAt: number;
}

interface Highlight {
  cfi: string;
  color: HighlightColor;
  text: string;
  chapter: string;
  createdAt: number;
}

interface BookMarks {
  bookmarks: Bookmark[];
  highlights: Highlight[];
}

interface ReadingStats {
  streakDays: number;
  lastReadDate: string;
  todayMins: number;
  todayDate: string;
  pagesRead: number;
}

interface VocabWord {
  word: string;               // lowercased canonical form
  displayWord: string;        // as looked up (preserves case for display)
  definition: string;         // HTML-safe short definition body
  phonetic?: string;
  chapter: string;
  // Sentence the word was captured from — displayed on review cards so
  // recall benefits from the original passage instead of a stripped word.
  context?: string;
  createdAt: number;
  reviewCount: number;
  ease: number;               // SM-2 ease factor, starts at 2.5
  interval: number;           // days until next review, starts at 0
  dueAt: number;              // ms timestamp — when the card next comes due
  lastReviewedAt?: number;
}

interface VocabJournal {
  words: VocabWord[];
}

/* ============================================================
   Storage
   ============================================================ */
const KEY_SETTINGS = 'read.settings';
const KEY_LIBRARY = 'read.library';
const KEY_MARKS = (id: string) => `read.marks.${id}`;
const KEY_LOCATIONS = (id: string) => `read.locations.${id}`;
const KEY_VOCAB = (id: string) => `read.vocab.${id}`;
const KEY_VOCAB_STATS = 'read.vocab.stats';
const KEY_TTS = 'read.tts';

// Maximum new (unreviewed) cards introduced per day across all books.
// Above this, new cards wait until tomorrow so the review pile doesn't
// snowball after a heavy lookup session.
const NEW_CARDS_PER_DAY_CAP = 10;

interface VocabDailyStats {
  date: string;             // 'YYYY-MM-DD' — cap resets when this rolls over
  newCardsIntroduced: number;
}

const DEFAULT_SETTINGS: Settings = {
  theme: 'default',
  appearance: 'light',
  font: 'serif',
  sizePct: 100,
  line: 'normal',
  margin: 'medium',
  measure: 'full',
  layout: 'paginated',
  textLayout: 'scroll',
  libraryView: 'grid',
  bookAngle: 'natural',
  focusTracker: 'off',
  lastHighlightColor: 'yellow',
  focusModeWpm: 300,
  readingRuler: false,
  warmth: 0,
  brightness: 100,
};

const load = <T>(k: string, fallback: T): T => {
  try { const raw = localStorage.getItem(k); return raw ? JSON.parse(raw) as T : fallback; }
  catch { return fallback; }
};
// Set while sync writes remote notes, so its own writes don't schedule another sync.
let syncWriting = false;
// Created in the Sync section; declared here because save() runs during start-up.
let sync: Sync | null = null;
let storageFullAt = 0;
/** localStorage holds only ~5 MB. When it is full, drop the saved EPUB page maps
    (rebuilt the next time each book opens) and try again before giving up. */
function writeLocal(k: string, text: string): void {
  try { localStorage.setItem(k, text); return; }
  catch { /* full: make room below */ }
  for (const key of Object.keys(localStorage)) if (key.startsWith('read.locations.')) localStorage.removeItem(key);
  try { localStorage.setItem(k, text); }
  catch (err) {
    if (Date.now() - storageFullAt > 60_000) {
      storageFullAt = Date.now();
      // After the caller's own message, and never while the module is still starting.
      window.setTimeout(() => toast("This browser's storage for Read is full. Recent changes may not be kept.", 6500));
    }
    throw err;
  }
}
const save = (k: string, v: unknown) => {
  const encoded = JSON.stringify(v);
  writeLocal(k, encoded);
  if (k === KEY_LIBRARY) librarySnapshot = encoded;
  if (syncWriting || !sync) return;
  // Notes and words go out within seconds; progress and journal time change
  // constantly while reading, so they ride along at most every half minute.
  if (k.startsWith('read.marks.') || (k.startsWith('read.vocab.') && k !== KEY_VOCAB_STATS)) sync.noteChanged(4000);
  else if (k === KEY_LIBRARY || k === KEY_JOURNAL || k === KEY_JOURNAL_TEXT) sync.noteChanged(30000);
};


let settings: Settings = { ...DEFAULT_SETTINGS, ...load<Partial<Settings>>(KEY_SETTINGS, {}) };

// Migrate legacy theme settings
if (['light', 'sepia', 'dark'].includes(settings.theme as any)) {
  settings.appearance = (settings.theme as string) === 'dark' ? 'dark' : 'light';
  settings.theme = 'default';
  save(KEY_SETTINGS, settings);
}

let library: BookRecord[] = load<BookRecord[]>(KEY_LIBRARY, []);
let librarySnapshot = localStorage.getItem(KEY_LIBRARY);

/* Covers live in IndexedDB beside the books, one per key, written only when they
   change. They used to be in localStorage (read.cover.<id>), where a few large ones
   filled its ~5 MB and then nothing else could be saved. */
const OLD_COVER = 'read.cover.';
const coverKey = (id: string) => `covers/${id}`;
const coversWritten = new Map<string, string | null>();
for (const b of library) {
  if (b.coverDataUrl) continue;            // oldest format: still inline, moved out on the next save
  const c = localStorage.getItem(OLD_COVER + b.id);
  if (!c) continue;
  b.coverDataUrl = c;
  coversWritten.set(b.id, c);              // moveOldCovers() takes it from here
}

/** Fill in the covers kept in IndexedDB. */
async function loadCovers(): Promise<void> {
  const stored = await blobGetPrefix('covers/');
  const decoder = new TextDecoder();
  for (const b of library) {
    const bytes = b.coverDataUrl ? undefined : stored.get(coverKey(b.id));
    if (!bytes) continue;
    b.coverDataUrl = decoder.decode(bytes);
    coversWritten.set(b.id, b.coverDataUrl);
  }
}

/** Move covers out of localStorage. Each one is removed there only once its copy has been read back. */
async function moveOldCovers(): Promise<void> {
  for (const key of Object.keys(localStorage).filter(k => k.startsWith(OLD_COVER))) {
    const cover = localStorage.getItem(key);
    if (!cover) continue;
    const id = key.slice(OLD_COVER.length), target = coverKey(id);
    await blobPut(target, new TextEncoder().encode(cover));
    const copy = await blobGet(target);
    if (!copy || new TextDecoder().decode(copy) !== cover) throw Error('A cover was not copied');
    localStorage.removeItem(key);
    // Its book may have been removed meanwhile. Another tab moving the same cover is fine.
    if (!library.some(b => b.id === id) && !(localStorage.getItem(KEY_LIBRARY) || '').includes(id)) await blobDelete(target);
  }
}

/** A book another tab just added: its cover may still be on its way into IndexedDB. */
async function loadSharedCover(b: BookRecord): Promise<void> {
  for (const wait of [0, 1500]) {
    await new Promise(resolve => setTimeout(resolve, wait));
    const bytes = await blobGet(coverKey(b.id));
    if (!bytes) continue;
    if (b.coverDataUrl || !library.includes(b)) return;
    b.coverDataUrl = new TextDecoder().decode(bytes);
    coversWritten.set(b.id, b.coverDataUrl);
    if (el.html.dataset.screen === 'library') renderLibrary();
    return;
  }
}
// Bookmarklets and share targets open separate tabs. Merge changes against
// the last snapshot before writing, even if the storage event hasn't arrived.
// Preserve object identity because an open reader holds its record by reference.
function refreshSharedLibrary(): boolean {
  const raw = localStorage.getItem(KEY_LIBRARY);
  if (raw === librarySnapshot || raw === null) return false;
  let previous: BookRecord[], latest: BookRecord[];
  try {
    previous = JSON.parse(librarySnapshot || '[]');
    latest = JSON.parse(raw);
  } catch { return false; }
  if (!Array.isArray(previous) || !Array.isArray(latest)) return false;
  const before = new Map(previous.map(b => [b.id,b]));
  const records = new Map(library.map(b => [b.id,b]));
  const ids = new Set(latest.map(b => b.id));
  library = library.filter(b => !before.has(b.id) || ids.has(b.id));
  for (const incoming of latest) {
    const old = before.get(incoming.id);
    const local = records.get(incoming.id);
    if (!local && !old) {
      library.push(incoming);
      if (!incoming.coverDataUrl) void loadSharedCover(incoming).catch(() => {});
    } else if (local && old) {
      for (const field of new Set([...Object.keys(old),...Object.keys(incoming)] as (keyof BookRecord)[])) {
        if (field === 'coverDataUrl' || local[field] !== old[field]) continue;
        if (field in incoming) Object.assign(local,{[field]:incoming[field]});
        else Reflect.deleteProperty(local,field);
      }
    }
  }
  librarySnapshot = raw;
  return true;
}

/** Write the library list without covers, plus any cover that changed since it was last written. */
function saveLibraryRecords(): void {
  refreshSharedLibrary();
  for (const b of library) {
    const c = b.coverDataUrl;
    if (!c || coversWritten.get(b.id) === c) continue;
    coversWritten.set(b.id, c);
    // A cover is only decoration: failing to keep one must not stop anything else.
    void blobPut(coverKey(b.id), new TextEncoder().encode(c))
      .catch(err => console.warn(`Could not keep the cover of "${b.title}":`, err));
  }
  save(KEY_LIBRARY, library.map(b => b.coverDataUrl ? { ...b, coverDataUrl: null } : b));
}

const persistSettings = () => save(KEY_SETTINGS, settings);
/** For progress and other small changes: full storage must not stop the book from opening or
    turning pages. Code that adds books calls saveLibraryRecords() and handles the failure. */
const persistLibrary = () => {
  try { saveLibraryRecords(); }
  catch (err) { console.warn('Could not save the library list:', err); }
};

const KEY_STATS = 'read.stats';
let stats = load<ReadingStats>(KEY_STATS, {
  streakDays: 0, lastReadDate: '', todayMins: 0, todayDate: '', pagesRead: 0
});
const persistStats = () => save(KEY_STATS, stats);

/* ============================================================
   Reader runtime state
   ============================================================ */
let currentBook: Book | null = null;
let currentRendition: Rendition | null = null;
let currentPdfBlobUrl: string | null = null;
// PDF.js drives the reader, outline, chat and narration. The browser fallback
// can report only page changes made through Read's own navigation controls.
let currentPdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
let studyPdf:import('../../src/pdf/reader').StudyReader|null=null;
// Kept alongside currentPdfDoc purely so cleanup can call .destroy() on it —
// that method isn't in PDFDocumentProxy's own type declarations, only the
// loading task's.
let currentPdfLoadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
let currentPdfIframe: HTMLIFrameElement | null = null;
let currentPdfPage = 1;
// The native toolbar (and its zoom controls) is suppressed via the
// `toolbar=0` open-param — see navigateToPdfPage — so this is now the only
// source of truth for PDF zoom, applied through the same `#zoom=` param.
let currentPdfZoom = 100;
let pdfTotalPages = 0;
let pdfHasOutline = false;
let pdfPageTextCache: Map<number, string> = new Map();
let currentTextElement: HTMLDivElement | null = null;
let inkLayer: InkLayer | null = null;     // drawings on those pages
/** Measures with the open book lying flat, once for everything in `measure`. */
const flat = <T>(measure: () => T): T => bookStage ? bookStage.scene.flat(measure) : measure();
/** Where a place in the text is seen. Only the Book layout shows it anywhere else. */
const onScreen = (x: number, y: number) => bookStage ? bookStage.scene.toScreen(x, y) : { x, y };
let bookPdf: BookPdf | null = null;       // the PDF printed on those pages
let bookStage: BookStage | null = null;   // set while the Book layout is showing
let activeFormat: BookFormat = 'epub';
let currentBookRecord: BookRecord | null = null;
let htmlSnapshotForCurrent: string | null = null;
let htmlModeButton: HTMLButtonElement | null = null;
let htmlMessageHandler: ((event: MessageEvent) => void) | null = null;
let currentMarks: BookMarks = { bookmarks: [], highlights: [] };
let currentVocab: VocabJournal = { words: [] };
let flatToc: { href: string; label: string }[] = [];
let currentChapterLabel = '';
let currentLocationCfi: string | null = null;
let hideChromeTimer: number | undefined;

function getBookFormat(recordOrPath: BookRecord | string): BookFormat {
  const path = typeof recordOrPath === 'string' ? recordOrPath : (recordOrPath.filePath || recordOrPath.storedRelPath || '');
  const lower = path.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'epub';
}

// `webArticle` swaps in a distinct teal palette + "WEB" label so saved
// articles read differently from a plain imported .md file at a glance.
function generateTextCoverDataUrl(title: string, format: BookFormat, webArticle = false): string {
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 440;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const grad = ctx.createLinearGradient(0, 0, 300, 440);
  if (webArticle) {
    grad.addColorStop(0, '#1b2e30');
    grad.addColorStop(1, '#132224');
  } else if (format === 'md') {
    grad.addColorStop(0, '#2b303b');
    grad.addColorStop(1, '#1e222a');
  } else {
    grad.addColorStop(0, '#3a3d40');
    grad.addColorStop(1, '#242729');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 300, 440);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.lineWidth = 12;
  ctx.strokeRect(6, 6, 288, 428);

  ctx.fillStyle = webArticle ? '#4dd0c4' : (format === 'md' ? '#61afef' : '#98c379');
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText(webArticle ? 'WEB' : format.toUpperCase(), 30, 50);

  ctx.fillStyle = '#ffffff';
  ctx.font = '600 20px sans-serif';
  const words = title.split(' ');
  let line = '';
  let y = 140;
  for (const word of words) {
    const testLine = line + word + ' ';
    if (ctx.measureText(testLine).width > 240 && line !== '') {
      ctx.fillText(line, 30, y);
      line = word + ' ';
      y += 30;
      if (y > 360) break;
    } else {
      line = testLine;
    }
  }
  if (y <= 360) ctx.fillText(line, 30, y);

  return canvas.toDataURL('image/png');
}

/* ============================================================
   Element lookups
   ============================================================ */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const el = {
  html: document.documentElement,
  libraryEmpty: $<HTMLDivElement>('library-empty'),
  libraryGrid: $<HTMLDivElement>('library-grid'),
  libraryCount: $<HTMLSpanElement>('library-count'),
  importBtn: $<HTMLButtonElement>('import-btn'),
  importBtnEmpty: $<HTMLButtonElement>('import-btn-empty'),
  libraryThemeBtn: $<HTMLButtonElement>('library-theme-btn'),
  librarySettingsBtn: $<HTMLButtonElement>('library-settings-btn'),
  libraryVocabReviewBtn: $<HTMLButtonElement>('library-vocab-review-btn'),
  libraryVocabCount: $<HTMLSpanElement>('library-vocab-count'),

  librarySearch: $<HTMLInputElement>('library-search'),
  navLibraryCount: $<HTMLSpanElement>('nav-library-count'),
  sidebarStreakTitle: $<HTMLSpanElement>('sidebar-streak-title'),
  sidebarStreakToday: $<HTMLSpanElement>('sidebar-streak-today'),
  sidebarStreakWeek: $<HTMLDivElement>('sidebar-streak-week'),
  continueReading: $<HTMLElement>('continue-reading'),
  continueCover: $<HTMLDivElement>('continue-cover'),
  continueFormat: $<HTMLSpanElement>('continue-format'),
  continueTitle: $<HTMLSpanElement>('continue-title'),
  continueAuthor: $<HTMLSpanElement>('continue-author'),
  continueHeading: $<HTMLHeadingElement>('continue-heading'),
  continueMeta: $<HTMLParagraphElement>('continue-meta'),
  continueQuote: $<HTMLParagraphElement>('continue-quote'),
  continueProgressFill: $<HTMLDivElement>('continue-progress-fill'),
  continueProgressChapter: $<HTMLSpanElement>('continue-progress-chapter'),
  continueProgressMeta: $<HTMLSpanElement>('continue-progress-meta'),
  continueResumeBtn: $<HTMLButtonElement>('continue-resume-btn'),
  continueListenBtn: $<HTMLButtonElement>('continue-listen-btn'),
  continueUpNextList: $<HTMLDivElement>('continue-up-next-list'),
  filterCountAll: $<HTMLSpanElement>('filter-count-all'),
  filterCountEpub: $<HTMLSpanElement>('filter-count-epub'),
  filterCountPdf: $<HTMLSpanElement>('filter-count-pdf'),
  filterCountWeb: $<HTMLSpanElement>('filter-count-web'),
  filterCountRead: $<HTMLSpanElement>('filter-count-read'),
  markReadBtn: $<HTMLButtonElement>('mark-read-btn'),
  librarySortBtn: $<HTMLButtonElement>('library-sort-btn'),
  librarySortLabel: $<HTMLSpanElement>('library-sort-label'),
  readerChapterTitle: $<HTMLSpanElement>('reader-chapter-title'),
  settingsReadingStyleBtn: $<HTMLButtonElement>('settings-reading-style-btn'),
  settingsVoicesBtn: $<HTMLButtonElement>('settings-voices-btn'),

  // Save Article (web page → reader mode)
  importUrlBtn: $<HTMLButtonElement>('import-url-btn'),
  urlImportModal: $<HTMLDivElement>('url-import-modal'),
  closeUrlImportBtn: $<HTMLButtonElement>('close-url-import-btn'),
  urlImportForm: $<HTMLFormElement>('url-import-form'),
  urlImportInput: $<HTMLInputElement>('url-import-input'),
  urlImportSubmit: $<HTMLButtonElement>('url-import-submit'),
  urlImportSpinner: document.getElementById('url-import-spinner') as unknown as SVGSVGElement,
  urlImportSubmitLabel: $<HTMLSpanElement>('url-import-submit-label'),
  urlImportStatus: $<HTMLDivElement>('url-import-status'),
  openOriginalBtn: $<HTMLButtonElement>('open-original-btn'),

  readerTopbar: $<HTMLElement>('reader-topbar'),
  readerBottombar: $<HTMLElement>('reader-bottombar'),
  bookTitle: $<HTMLSpanElement>('reader-book-title'),
  backBtn: $<HTMLButtonElement>('back-to-library-btn'),
  tocBtn: $<HTMLButtonElement>('toc-btn'),
  pdfZoomOutBtn: $<HTMLButtonElement>('pdf-zoom-out-btn'),
  pdfZoomInBtn: $<HTMLButtonElement>('pdf-zoom-in-btn'),
  pdfZoomValue: $<HTMLSpanElement>('pdf-zoom-value'),
  bookmarkBtn: $<HTMLButtonElement>('bookmark-btn'),
  typographyBtn: $<HTMLButtonElement>('typography-btn'),
  themeBtn: $<HTMLButtonElement>('theme-btn'),

  viewer: $<HTMLDivElement>('viewer'),
  prevBtn: $<HTMLButtonElement>('prev-btn'),
  nextBtn: $<HTMLButtonElement>('next-btn'),

  progressTrack: $<HTMLDivElement>('progress-track'),
  progressFill: $<HTMLDivElement>('progress-fill'),
  progressThumb: $<HTMLDivElement>('progress-thumb'),
  progressChapter: $<HTMLSpanElement>('progress-chapter'),
  progressPercent: $<HTMLSpanElement>('progress-percent'),
  progressRemaining: $<HTMLSpanElement>('progress-remaining'),

  tocDrawer: $<HTMLElement>('toc-drawer'),
  closeTocBtn: $<HTMLButtonElement>('close-toc-btn'),
  tocList: $<HTMLUListElement>('toc-list'),
  bookmarksList: $<HTMLUListElement>('bookmarks-list'),
  highlightsList: $<HTMLUListElement>('highlights-list'),

  typographyDrawer: $<HTMLElement>('typography-drawer'),
  closeTypographyBtn: $<HTMLButtonElement>('close-typography-btn'),
  sizeValue: $<HTMLSpanElement>('size-value'),

  readingRuler: $<HTMLDivElement>('reading-ruler'),
  warmthSlider: $<HTMLInputElement>('warmth-slider'),
  warmthValue: $<HTMLSpanElement>('warmth-value'),
  brightnessSlider: $<HTMLInputElement>('brightness-slider'),
  brightnessValue: $<HTMLSpanElement>('brightness-value'),

  selectionPopover: $<HTMLDivElement>('selection-popover'),
  popoverRemove: $<HTMLButtonElement>('popover-remove'),
  popoverAi: $<HTMLButtonElement>('popover-ai'),
  aiExportBtn: $<HTMLButtonElement>('ai-export-btn'),

  toast: $<HTMLDivElement>('toast'),

  statsStreak: $<HTMLSpanElement>('stats-streak'),
  statsMins: $<HTMLSpanElement>('stats-mins'),

  dictPopover: $<HTMLDivElement>('dict-popover'),
  dictWord: $<HTMLHeadingElement>('dict-word'),
  dictPronounceBtn: $<HTMLButtonElement>('dict-pronounce-btn'),
  dictVocabBtn: $<HTMLButtonElement>('dict-vocab-btn'),
  dictVocabLabel: $<HTMLSpanElement>('dict-vocab-label'),
  dictPhonetic: $<HTMLSpanElement>('dict-phonetic'),
  dictMeanings: $<HTMLDivElement>('dict-meanings'),
  dictAiBtn: $<HTMLButtonElement>('dict-ai-btn'),
  dictAiOutput: $<HTMLDivElement>('dict-ai-output'),
  dictAiActions: $<HTMLDivElement>('dict-ai-actions'),
  dictAiRetry: $<HTMLButtonElement>('dict-ai-retry'),
  dictAiExamplesBtn: $<HTMLButtonElement>('dict-ai-examples-btn'),
  dictAiExamplesOutput: $<HTMLDivElement>('dict-ai-examples-output'),

  footnotePopover: $<HTMLDivElement>('footnote-popover'),
  footnoteContent: $<HTMLDivElement>('footnote-content'),

  dictClose: $<HTMLButtonElement>('dict-close'),
  footnoteClose: $<HTMLButtonElement>('footnote-close'),

  focusModeBtn: $<HTMLButtonElement>('focus-mode-btn'),
  focusPanel: $<HTMLDivElement>('focus-panel'),
  focusToggleBtn: $<HTMLButtonElement>('focus-toggle'),
  focusPrevBtn: $<HTMLButtonElement>('focus-prev'),
  focusNextBtn: $<HTMLButtonElement>('focus-next'),
  focusCloseBtn: $<HTMLButtonElement>('focus-close'),
  focusIconPlay: document.getElementById('focus-icon-play') as unknown as SVGSVGElement,
  focusIconPause: document.getElementById('focus-icon-pause') as unknown as SVGSVGElement,
  focusSpeedSlider: $<HTMLInputElement>('focus-speed-slider'),
  focusWpmLabel: $<HTMLSpanElement>('focus-wpm'),

  // Dictionary-from-clipboard (PDF only — see #pdf-dict-btn's CSS comment)
  pdfDictBtn: $<HTMLButtonElement>('pdf-dict-btn'),

  // Chat (local-LLM Q&A about the current page/chapter)
  chatBtn: $<HTMLButtonElement>('chat-btn'),
  chatModal: $<HTMLDivElement>('chat-modal'),
  chatScopeToggle: $<HTMLDivElement>('chat-scope-toggle'),
  chatModelSelect: $<HTMLSelectElement>('chat-model-select'),
  chatMessages: $<HTMLDivElement>('chat-messages'),
  chatInput: $<HTMLTextAreaElement>('chat-input'),
  chatSendBtn: $<HTMLButtonElement>('chat-send-btn'),
  chatResetBtn: $<HTMLButtonElement>('chat-reset-btn'),
  closeChatBtn: $<HTMLButtonElement>('close-chat-btn'),
  chatTruncatedNote: $<HTMLParagraphElement>('chat-truncated-note'),
  chatContextChip: $<HTMLDivElement>('chat-context-chip'),
  chatQuoteBar: $<HTMLDivElement>('chat-quote'),
  chatQuoteText: $<HTMLElement>('chat-quote-text'),
  chatQuoteClear: $<HTMLButtonElement>('chat-quote-clear'),
  journalBtn: $<HTMLButtonElement>('library-journal-btn'),
  journalModal: $<HTMLDivElement>('journal-modal'),
  closeJournalBtn: $<HTMLButtonElement>('close-journal-btn'),
  journalCopyBtn: $<HTMLButtonElement>('journal-copy-btn'),
  journalExportBtn: $<HTMLButtonElement>('journal-export-btn'),
  journalPrev: $<HTMLButtonElement>('journal-prev'),
  journalNext: $<HTMLButtonElement>('journal-next'),
  journalToday: $<HTMLButtonElement>('journal-today'),
  journalDate: $<HTMLDivElement>('journal-date'),
  journalWeek: $<HTMLDivElement>('journal-week'),
  journalContent: $<HTMLDivElement>('journal-content'),
  journalReflection: $<HTMLTextAreaElement>('journal-reflection'),
  journalAiBtn: $<HTMLButtonElement>('journal-ai-btn'),
  journalAiNote: $<HTMLElement>('journal-ai-note'),
  journalAiOutput: $<HTMLDivElement>('journal-ai-output'),
  journalAiAdd: $<HTMLButtonElement>('journal-ai-add'),
  chatScopeBook: $<HTMLButtonElement>('chat-scope-book'),
  chatScopeSelection: $<HTMLButtonElement>('chat-scope-selection'),
  popoverAsk: $<HTMLButtonElement>('popover-ask'),
  byokProvider: $<HTMLSelectElement>('byok-provider'),
  byokBaseUrlRow: $<HTMLElement>('byok-baseurl-row'),
  byokBaseUrl: $<HTMLInputElement>('byok-baseurl'),
  byokKey: $<HTMLInputElement>('byok-key'),
  byokKeyLink: $<HTMLAnchorElement>('byok-keylink'),
  byokKeySave: $<HTMLButtonElement>('byok-key-save'),
  byokKeyStatus: $<HTMLElement>('byok-key-status'),
  byokModel: $<HTMLInputElement>('byok-model'),
  byokModelList: $<HTMLDataListElement>('byok-model-list'),
  byokModelSelect: $<HTMLSelectElement>('byok-model-select'),
  byokTest: $<HTMLButtonElement>('byok-test'),
  byokTestStatus: $<HTMLElement>('byok-test-status'),
  byokMaxCtx: $<HTMLInputElement>('byok-maxctx'),
  byokSessionCap: $<HTMLInputElement>('byok-sessioncap'),
  byokEnabled: $<HTMLInputElement>('byok-enabled'),
  byokRemove: $<HTMLButtonElement>('byok-remove'),

  openSettingsBtn: $<HTMLButtonElement>('open-settings-btn'),
  closeSettingsBtn: $<HTMLButtonElement>('close-settings-btn'),
  settingsModal: $<HTMLDivElement>('settings-modal'),
  appearanceSelect: $<HTMLSelectElement>('appearance-select'),

  // Vocabulary Journal
  vocabPanel: $<HTMLDivElement>('vocab-panel'),
  vocabList: $<HTMLUListElement>('vocab-list'),
  vocabCount: $<HTMLSpanElement>('vocab-count'),
  vocabDueCount: $<HTMLSpanElement>('vocab-due'),
  vocabReviewBtn: $<HTMLButtonElement>('vocab-review-btn'),
  vocabReviewModal: $<HTMLDivElement>('vocab-review-modal'),
  vocabReviewProgress: $<HTMLParagraphElement>('vocab-review-progress'),
  vocabSkipBtn: $<HTMLButtonElement>('vocab-skip-btn'),
  vocabDeleteBtn: $<HTMLButtonElement>('vocab-delete-btn'),
  vocabReviewEmpty: $<HTMLDivElement>('vocab-review-empty'),
  vocabCard: $<HTMLDivElement>('vocab-review-card'),
  vocabCardWord: $<HTMLHeadingElement>('vocab-card-word'),
  vocabPronounceBtn: $<HTMLButtonElement>('vocab-pronounce-btn'),
  vocabCardPhonetic: $<HTMLSpanElement>('vocab-card-phonetic'),
  vocabCardContext: $<HTMLQuoteElement>('vocab-card-context'),
  vocabCardChapter: $<HTMLSpanElement>('vocab-card-chapter'),
  vocabCardBack: $<HTMLDivElement>('vocab-card-back'),
  vocabCardDefinition: $<HTMLDivElement>('vocab-card-definition'),
  vocabAiBtn: $<HTMLButtonElement>('vocab-ai-btn'),
  vocabAiOutput: $<HTMLDivElement>('vocab-ai-output'),
  vocabAiActions: $<HTMLDivElement>('vocab-ai-actions'),
  vocabAiRetry: $<HTMLButtonElement>('vocab-ai-retry'),
  vocabAiExamplesBtn: $<HTMLButtonElement>('vocab-ai-examples-btn'),
  vocabAiExamplesOutput: $<HTMLDivElement>('vocab-ai-examples-output'),
  vocabRevealActions: $<HTMLDivElement>('vocab-review-actions-reveal'),
  vocabRateActions: $<HTMLDivElement>('vocab-review-actions-rate'),
  vocabRevealBtn: $<HTMLButtonElement>('vocab-reveal-btn'),
  vocabHintAgain: $<HTMLSpanElement>('vocab-hint-again'),
  vocabHintGood: $<HTMLSpanElement>('vocab-hint-good'),
  vocabHintEasy: $<HTMLSpanElement>('vocab-hint-easy'),
  closeVocabReviewBtn: $<HTMLButtonElement>('close-vocab-review-btn'),

  // Read-aloud (TTS)
  ttsBtn: $<HTMLButtonElement>('tts-btn'),
  ttsPanel: $<HTMLDivElement>('tts-panel'),
  ttsToggleBtn: $<HTMLButtonElement>('tts-toggle'),
  ttsPrevBtn: $<HTMLButtonElement>('tts-prev'),
  ttsNextBtn: $<HTMLButtonElement>('tts-next'),
  ttsCloseBtn: $<HTMLButtonElement>('tts-close'),
  ttsIconPlay: document.getElementById('tts-icon-play') as unknown as SVGSVGElement,
  ttsIconPause: document.getElementById('tts-icon-pause') as unknown as SVGSVGElement,
  ttsRateSlider: $<HTMLInputElement>('tts-rate-slider'),
  ttsRateLabel: $<HTMLSpanElement>('tts-rate-label'),
  ttsVoiceSelect: $<HTMLSelectElement>('tts-voice'),
  ttsEngineSelect: $<HTMLSelectElement>('tts-engine'),
  ttsSetupBtn: $<HTMLButtonElement>('tts-setup'),
  ttsCacheBtn: $<HTMLButtonElement>('tts-cache-btn'),

  piperSetupModal: $<HTMLDivElement>('piper-setup-modal'),
  closePiperSetupBtn: $<HTMLButtonElement>('close-piper-setup-btn'),
  piperVoicesStatus: $<HTMLDivElement>('piper-voices-status'),
  piperVoiceCatalog: $<HTMLUListElement>('piper-voice-catalog'),
  piperErrorBanner: $<HTMLDivElement>('piper-error-banner'),
  piperErrorBody: $<HTMLPreElement>('piper-error-body'),
  piperErrorDismiss: $<HTMLButtonElement>('piper-error-dismiss'),

  llmErrorBanner: $<HTMLDivElement>('llm-error-banner'),
  llmErrorBody: $<HTMLPreElement>('llm-error-body'),
  llmErrorDismiss: $<HTMLButtonElement>('llm-error-dismiss'),
  llmProvider: $<HTMLSelectElement>('llm-provider'),
  llmEngineStatus: $<HTMLDivElement>('llm-engine-status'),
  llmServerBlock: $<HTMLDivElement>('llm-server-block'),
  llmServerUrl: $<HTMLInputElement>('llm-server-url'),
  llmServerConnect: $<HTMLButtonElement>('llm-server-connect'),
  llmServerStatus: $<HTMLDivElement>('llm-server-status'),
  llmModelsStatus: $<HTMLDivElement>('llm-models-status'),
  llmModelCatalog: $<HTMLUListElement>('llm-model-catalog'),
};

function hideAllPopovers() {
  hideSelectionPopover();
  hideDictPopover();
  hideFootnotePopover();
}

/* ============================================================
   Rendition reflow — module scope so it can be reset from openReader
   without racing the ResizeObserver's initial-fire path.

   Two things must happen for reflow to be correct:
     1. `rendition.resize()` — updates epub.js's cached viewport dims.
     2. `rendition.display(currentCfi)` — forces the paginated manager to
        re-lay out the current section against the new column geometry.
        Without this, columns keep the widths they were computed at during
        the initial display, so after minimize/restore the content
        overflows or scales incorrectly.

   We skip no-op reflows: `focus` / `visibilitychange` fire without the
   window actually being resized. But minimize→restore keeps the same outer
   dims, so we track `wasMinimized` explicitly to force a redisplay on
   that specific case.

   `resetReflowTracking` is called from `openReader` before goToScreen so
   that a new book starts fresh — otherwise the previous book's baseline
   makes the first-observation branch decide wrong for the new one.
   ============================================================ */
let resizeRaf: number | undefined;
let lastReflowW = 0;
let lastReflowH = 0;
let lastReflowAt = -1e4;
let reflowAnchor: string | null = null;   // the place to keep while the size is changing
let wasMinimized = false;

function resetReflowTracking(): void {
  reflowAnchor = null;
  bookTextAnchor = null;
  lastReflowW = 0;
  lastReflowH = 0;
  wasMinimized = false;
  if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = undefined; }
}

// Forces WebView2/Chromium to recomposite the page. Minimizing suspends the
// GPU compositor; on some Windows setups the very first frame after restore
// is a stale, pre-minimize paint — clicks land on the right DOM element
// (hit-testing isn't affected) but nothing *looks* like it registered, which
// reads as "the button doesn't work". A sub-pixel opacity nudge is enough to
// force a real repaint and is imperceptible; unlike a transform/filter nudge,
// opacity doesn't create a new containing block, so it can't shift any
// position:fixed descendants (the reading ruler, modals, screen overlays).
function forceRepaint(): void {
  const prev = el.html.style.opacity;
  el.html.style.opacity = '0.9999';
  void el.html.offsetHeight; // force synchronous layout so the nudge "takes"
  requestAnimationFrame(() => { el.html.style.opacity = prev; });
}

function requestReflow(): void {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = undefined;
    if (el.html.dataset.screen !== 'reader') return;
    const stage = el.viewer.getBoundingClientRect();

    if (stage.width < 20 || stage.height < 20) {
      // Actually minimized / hidden — remember so we redisplay on restore.
      wasMinimized = true;
      return;
    }

    const restoring = wasMinimized;
    wasMinimized = false;

    // PDF and text/md have nothing to re-paginate (the native PDF viewer and
    // the plain-scroll text container both reflow themselves via CSS), but
    // still need the restore-from-minimize handling below: close any popover
    // whose on-screen position may now be stale, and force a repaint in case
    // the compositor is showing a frame from before the minimize.
    if (!currentRendition) {
      if (restoring) { hideAllPopovers(); forceRepaint(); }
      layoutBookText();
      return;
    }

    // Pass the CONTENT-box dimensions (stage minus padding) to
    // rendition.resize — not the padding-box from getBoundingClientRect.
    //
    // Initial `renderTo({ width: '100%', height: '100%' })` is a flex
    // percentage and correctly resolves to content-box. But
    // `rendition.resize(w, h)` switches epub.js to explicit pixel sizing,
    // and if we pass padding-box pixels the iframe grows to the full
    // viewer box — its top edge lands at y=0 (under the topbar), and text
    // bleeds through the chrome. Subtracting padding here makes the
    // resize-path behavior match the initial render.
    const style = getComputedStyle(el.viewer);
    const padL = parseFloat(style.paddingLeft) || 0;
    const padR = parseFloat(style.paddingRight) || 0;
    const padT = parseFloat(style.paddingTop) || 0;
    const padB = parseFloat(style.paddingBottom) || 0;
    const w = Math.round(stage.width - padL - padR);
    const h = Math.round(stage.height - padT - padB);
    // 8px change threshold — below that we're catching sub-pixel jitter
    // and browser-rounding artifacts that shouldn't force a full redisplay.
    // The floating panel toggle changes size by ~100px, real window resizes
    // by tens or hundreds, so we won't miss anything meaningful.
    const sizeChanged = Math.abs(w - lastReflowW) >= 8 || Math.abs(h - lastReflowH) >= 8;

    if (!sizeChanged && !restoring) return;

    // First observation for this book — capture baseline. openReader()
    // already displayed at the current CFI against the (now-visible)
    // viewer, so we don't need to redisplay. Just record and bail.
    const isFirstObservation = lastReflowW === 0 && lastReflowH === 0;
    lastReflowW = w;
    lastReflowH = h;
    if (isFirstObservation) return;

    try {
      // Note: we do NOT stop focus mode / TTS here even though their word
      // coordinates go stale on resize. Turning either mode on toggles a
      // CSS class that changes `.viewer`'s padding, which fires the
      // ResizeObserver, which lands us here — if we stopped them we'd
      // form a feedback loop that kills the mode right after startup.
      // Both modes already refresh their word list when they detect an
      // iframe swap on the next tick (focusTick, cached rAF, piper rAF),
      // so the display() below fixing the layout is enough.
      if (bookStage) {
        const manager = (currentRendition as any).manager;
        if (manager?.settings) manager.settings.gap = bookStage.gap;
      }
      currentRendition.resize(w, h);
      lastReflowAt = performance.now();
      if (currentLocationCfi) {
        // Each reflow reports the start of whichever page now holds the text.
        // Zooming in steps would creep backwards through the book if every step
        // started from that, so hold on to the place the reader was at.
        reflowAnchor ??= currentLocationCfi;
        // display() re-lays out columns against the new width but doesn't
        // re-fire the 'rendered' hook (that's a section-load event, not a
        // relayout event), so the vocab-underline overlay's cached rects go
        // stale — words shift lines but the markers don't follow. Recompute
        // once the new layout is actually in place, not before — the rAF
        // inside scheduleVocabHighlightRefresh can otherwise beat this
        // still-in-flight async display() and re-measure the old rects.
        currentRendition.display(reflowAnchor)
          .then(() => scheduleVocabHighlightRefresh())
          .catch(() => {});
      } else {
        scheduleVocabHighlightRefresh();
      }
      hideAllPopovers();
      updateProgress();
      if (restoring) forceRepaint();
    } catch (err) { console.error('Reflow failed:', err); }
  });
}

/* ============================================================
   Toast
   ============================================================ */
let toastTimer: number | undefined;
function toast(message: string, ms = 1800) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.toast.hidden = true; }, ms);
}

/* ============================================================
   Screen routing
   ============================================================ */
function goToScreen(name: 'library' | 'reader') {
  if (name === 'library') stopJournalActivity();
  el.html.dataset.screen = name;
  if (name === 'library') {
    el.html.dataset.chrome = 'visible';
    updateStatsUI();
    renderLibrary();
  }
}

/* ============================================================
   Theme / Settings
   ============================================================ */
const FONT_MAP: Record<FontKind, string> = {
  serif:    "'Newsreader', 'Georgia', serif",
  sans:     "'Inter', -apple-system, sans-serif",
  mono:     "'JetBrains Mono', monospace",
  helix:    "'Helix Mono', 'JetBrains Mono', monospace",
  // Reading-optimized additions (loaded via the Google Fonts link in index.html)
  literata: "'Literata', 'Georgia', serif",
  lora:     "'Lora', 'Georgia', serif",
  bitter:   "'Bitter', 'Georgia', serif",
  atkinson: "'Atkinson Hyperlegible', 'Inter', sans-serif",
};

// Google Fonts stylesheet (kept in sync with the <link> in index.html). EPUB
// sections render inside their own iframe documents, and @font-face rules are
// document-scoped — so the web fonts loaded by the parent page aren't visible
// inside the iframe. Without this, every serif (Newsreader/Literata/Lora/
// Bitter) silently falls back to Georgia and they all look identical. We
// inject the same stylesheet into each section document so the real faces load.
const READER_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;450;500;600' +
  '&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400' +
  '&family=JetBrains+Mono:wght@400;500' +
  '&family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,500;0,7..72,600;1,7..72,400' +
  '&family=Lora:ital,wght@0,400;0,500;0,600;1,400' +
  '&family=Bitter:ital,wght@0,400;0,500;0,600;1,400' +
  '&family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&display=swap';

/* Helix Mono ships with the app (public/fonts/helix-mono). EPUB sections are separate
   documents that can't see the page's @font-face rules, so, only while Helix Mono is the
   chosen font, its files are fetched once and handed to each section as FontFace objects. */
const HELIX_FACES: { file: string; weight: string; style: string }[] = [
  { file: 'HelixMono-Regular', weight: '400', style: 'normal' },
  { file: 'HelixMono-Italic', weight: '400', style: 'italic' },
  { file: 'HelixMono-Bold', weight: '700', style: 'normal' },
  { file: 'HelixMono-BoldItalic', weight: '700', style: 'italic' },
];
let helixBytes: Promise<ArrayBuffer[]> | null = null;
function helixFontBytes(): Promise<ArrayBuffer[]> {
  helixBytes ??= Promise.all(HELIX_FACES.map(async f => {
    const res = await fetch(`${import.meta.env.BASE_URL}fonts/helix-mono/${f.file}.woff2`);
    if (!res.ok) throw new Error(`Helix Mono: HTTP ${res.status}`);
    return res.arrayBuffer();
  })).catch(err => { helixBytes = null; throw err; });
  return helixBytes;
}
function injectHelixFont(doc: Document): void {
  if (settings.font !== 'helix') return;
  const view = doc.defaultView as (Window & { FontFace?: typeof FontFace }) | null;
  if (!view?.FontFace || (doc.documentElement as HTMLElement).dataset.helixFont) return;
  (doc.documentElement as HTMLElement).dataset.helixFont = '1';
  helixFontBytes().then(bytes => {
    bytes.forEach((buf, i) => {
      const face = new view.FontFace!('Helix Mono', buf.slice(0), { weight: HELIX_FACES[i].weight, style: HELIX_FACES[i].style });
      void face.load().then(() => doc.fonts.add(face)).catch(() => { /* section went away */ });
    });
  }).catch(err => {
    delete (doc.documentElement as HTMLElement).dataset.helixFont;
    console.warn('Helix Mono could not be loaded', err);
  });
}
/** Re-run for sections already on screen after the reader picks Helix Mono. */
function injectHelixFontEverywhere(): void {
  if (settings.font !== 'helix') return;
  try { for (const c of (currentRendition as any)?.getContents?.() ?? []) injectHelixFont(c.document); } catch { /* no book open */ }
}

function injectReaderFonts(doc: Document) {
  try {
    const head = doc.head || doc.querySelector('head');
    if (!head || doc.getElementById('reader-font-link')) return;
    const link = doc.createElement('link');
    link.id = 'reader-font-link';
    link.rel = 'stylesheet';
    link.href = READER_FONTS_HREF;
    head.appendChild(link);
  } catch { /* cross-origin or headless section — skip */ }
}
const MIN_FONT_PCT = 70;
const MAX_FONT_PCT = 300;
const FONT_STEP = 10;
const LINE_MAP: Record<LineKind, number> = { compact: 1.4, normal: 1.65, relaxed: 1.95 };
const MARGIN_MAP: Record<MarginKind, string> = { narrow: '2rem', medium: '5rem', wide: '8rem' };
// Line-width cap. 'full' keeps the roomy default; the others cap the readable
// column so lines stay near a comfortable ~60–80 characters. Widths are rough
// character targets at the 100% serif baseline (they hold a fixed pixel width,
// so raising the font size trades a few characters for larger type).
// Values are the outer column box (text + the current side margins), tuned so
// that at the default medium margin the readable text lands near the labelled
// character count. Text/MD mode subtracts the margins again in CSS so both
// formats settle on the same text-column width.
const MEASURE_MAP: Record<MeasureKind, string> = {
  full: '1400px', ch60: '40rem', ch70: '45rem', ch80: '50rem',
};

function applyGlobalTheme() {
  el.html.dataset.theme = settings.theme;
  el.html.dataset.appearance = settings.appearance;
  // Highlight overlays live in each iframe and cache their color from
  // --accent — invalidate + repaint so a theme flip is felt everywhere.
  refreshHighlightColors();
}

// Reading-comfort knobs that live outside the epub theme: the line-width cap
// (drives .viewer max-width, which re-paginates epub via its ResizeObserver),
// the reading ruler toggle, and the night warmth/brightness overlays. Applied
// app-wide so the warmth/dim carry over to the library too.
function applyComfortSettings() {
  el.html.style.setProperty('--reader-measure', MEASURE_MAP[settings.measure]);
  el.html.dataset.measure = settings.measure;
  el.html.dataset.ruler = settings.readingRuler ? 'on' : 'off';
  // Warmth 0–100 → amber tint opacity 0–0.5.
  el.html.style.setProperty('--screen-warmth', (settings.warmth / 100 * 0.5).toFixed(3));
  // Brightness 100 = untouched; lower dials in a black overlay up to ~0.42.
  el.html.style.setProperty('--screen-dim', ((100 - settings.brightness) / 100 * 0.7).toFixed(3));
  if (!settings.readingRuler) el.readingRuler.style.opacity = '0';
}

// Slide the reading-ruler band to the cursor's viewport Y. Callers pass a
// viewport-relative Y (from the main document, or translated out of an epub
// iframe). No-op unless the ruler is on and we're in the reader.
function moveRuler(clientY: number) {
  if (!settings.readingRuler || el.html.dataset.screen !== 'reader') {
    el.readingRuler.style.opacity = '0';
    return;
  }
  const h = el.readingRuler.offsetHeight;
  el.readingRuler.style.top = `${Math.round(clientY - h / 2)}px`;
  el.readingRuler.style.opacity = '1';
}

function applyReaderSettings() {
  applyComfortSettings();
  el.html.style.setProperty('--reader-line', String(LINE_MAP[settings.line]));
  el.html.style.setProperty('--reader-margin', MARGIN_MAP[settings.margin]);
  el.html.style.setProperty('--reader-size', `${(1.0625 * settings.sizePct / 100).toFixed(3)}rem`);

  if (currentTextElement) {
    currentTextElement.style.fontFamily = FONT_MAP[settings.font];
  }
  if (bookStage) { bookStage.layout(); layoutBookText(); }
  // PDF's dark-mode approximation (filter:invert) is pure CSS keyed off
  // data-appearance — no JS override needed here.

  if (!currentRendition) return;

  const computed = getComputedStyle(el.html);
  const colors = {
    bg: computed.getPropertyValue('--bg').trim(),
    text: computed.getPropertyValue('--text').trim(),
    accent: computed.getPropertyValue('--accent').trim(),
    muted: computed.getPropertyValue('--text-muted').trim()
  };
  
  const fontStack = FONT_MAP[settings.font];
  const lineHeight = LINE_MAP[settings.line];

  currentRendition.themes.override('color', colors.text, true);
  // On the Book layout the paper behind the section shows through.
  const pageBg = bookStage ? 'transparent' : colors.bg;
  currentRendition.themes.override('background', pageBg, true);

  currentRendition.themes.register('reader', {
    // Some books paint the page itself, which shows wherever the body doesn't reach.
    'html': { 'background': `${pageBg} !important`, ...(bookStage ? { 'color-scheme': 'light !important', 'touch-action': 'none' } : {}) },
    'body': {
      'background': `${pageBg} !important`,
      'color': `${colors.text} !important`,
      'font-family': `${fontStack} !important`,
      'line-height': `${lineHeight} !important`,
      'padding': '0 !important',
    },
    'p, li, blockquote, td': {
      'font-family': `${fontStack} !important`,
      'line-height': `${lineHeight} !important`,
      'color': `${colors.text} !important`,
    },
    'h1, h2, h3, h4, h5, h6': {
      'font-family': `${fontStack} !important`,
      'color': `${colors.text} !important`,
      'font-weight': '500',
      'letter-spacing': '-0.015em',
    },
    'a': { 'color': `${colors.accent} !important`, 'text-decoration': 'none' },
    'blockquote': {
      'border-left': `3px solid ${colors.accent}`,
      'padding-left': '1rem',
      'color': `${colors.muted} !important`,
      'font-style': 'italic',
    },
    'img': { 'max-width': '100% !important', 'height': 'auto !important', ...(bookStage ? { 'max-height': '94vh', 'object-fit': 'contain' } : {}) },
    'code, pre': { 'font-family': "'JetBrains Mono', monospace !important" },
    '::selection': { 'background': `${colors.accent}33` },
  });
  currentRendition.themes.select('reader');
  currentRendition.themes.fontSize(`${settings.sizePct}%`);

  refreshTypographyUI();
}

function refreshTypographyUI() {
  document.querySelectorAll<HTMLButtonElement>('[data-control] button').forEach(btn => {
    const group = btn.closest('[data-control]') as HTMLElement | null;
    if (!group) return;
    const control = group.dataset.control;
    let match = false;
    if (control === 'theme')  match = btn.dataset.value === settings.theme;
    if (control === 'font')   match = btn.dataset.value === settings.font;
    if (control === 'line')   match = btn.dataset.value === settings.line;
    if (control === 'margin') match = btn.dataset.value === settings.margin;
    if (control === 'measure') match = btn.dataset.value === settings.measure;
    if (control === 'layout') match = btn.dataset.value === (activeFormat === 'pdf' ? pdfLayout() : currentTextElement ? settings.textLayout : settings.layout);
    if (control === 'angle') match = btn.dataset.value === settings.bookAngle;
    if (control === 'paper') match = btn.dataset.value === (currentBookRecord?.paper || 'theme');
    if (control === 'focusTracker') match = btn.dataset.value === settings.focusTracker;
    if (control === 'ruler')  match = btn.dataset.value === (settings.readingRuler ? 'on' : 'off');
    btn.classList.toggle('active', match);
  });
  el.sizeValue.textContent = `${settings.sizePct}%`;
  el.warmthSlider.value = String(settings.warmth);
  el.warmthValue.textContent = settings.warmth === 0 ? 'Off' : `${settings.warmth}%`;
  el.brightnessSlider.value = String(settings.brightness);
  el.brightnessValue.textContent = `${settings.brightness}%`;
}

const MARGIN_ORDER: MarginKind[] = ['narrow', 'medium', 'wide'];
const LINE_ORDER: LineKind[] = ['compact', 'normal', 'relaxed'];

function bumpFontSize(delta: number) {
  const next = Math.max(MIN_FONT_PCT, Math.min(MAX_FONT_PCT, settings.sizePct + delta));
  if (next === settings.sizePct) return;
  settings.sizePct = next;
  persistSettings();
  applyReaderSettings();
  toast(`Text size ${settings.sizePct}%`);
}

function bumpMargin(step: 1 | -1) {
  const idx = MARGIN_ORDER.indexOf(settings.margin);
  const next = Math.max(0, Math.min(MARGIN_ORDER.length - 1, idx + step));
  if (next === idx) return;
  settings.margin = MARGIN_ORDER[next];
  persistSettings();
  applyReaderSettings();
  toast(`Margins: ${settings.margin}`);
}

function cycleLineHeight() {
  const idx = LINE_ORDER.indexOf(settings.line);
  settings.line = LINE_ORDER[(idx + 1) % LINE_ORDER.length];
  persistSettings();
  applyReaderSettings();
  const label = settings.line === 'compact' ? 'Packed' : settings.line === 'relaxed' ? 'Spaced' : 'Normal';
  toast(`Line spacing: ${label}`);
}

function cycleTheme() {
  settings.appearance = settings.appearance === 'light' ? 'dark' : 'light';
  applyGlobalTheme();
  applyReaderSettings();
  persistSettings();
  toast(`Appearance: ${settings.appearance[0].toUpperCase() + settings.appearance.slice(1)}`);
}

/* ============================================================
   Library rendering
   ============================================================ */
/* The Articles page (articles-view.ts) shows the saved articles on their own. */
let articlesView: { render: () => void } | undefined;
function articleRow(b: BookRecord): ArticleRow {
  return { id: b.id, key: b.contentKey || b.id, title: b.title, by: articleBy(b), progress: b.progress || 0,
    finished: !!b.finishedAt, addedAt: b.addedAt || 0, lastRead: lastRead(b), here: !b.cloudOnly };
}
function articleBy(b: BookRecord): string {
  let host = '';
  try { host = new URL(b.sourceUrl!).hostname.replace(/^www\./, ''); } catch { /* older imports */ }
  const author = (b.author || '').replace(/\s*\(@[^)]*\)$/, '').trim();
  return author && host && author !== host ? `${author}, ${host}` : author || host;
}

function renderLibrary() {
  const count = library.length;
  el.libraryCount.textContent = `${count} title${count === 1 ? '' : 's'}`;
  if (el.navLibraryCount) el.navLibraryCount.textContent = String(count);

  refreshLibraryVocabButton();
  refreshReadingTimes();
  articlesView?.render();
  renderContinueReading();
  renderFormatCounts();
  categories.renderBar();
  renderRecentArticles();

  const visible = getVisibleLibrary();

  if (count === 0 || visible.length === 0) {
    el.libraryEmpty.hidden = false;
    el.libraryGrid.hidden = true;
    bookshelfEl.hidden = true;
    const heading = el.libraryEmpty.querySelector('h2');
    const copy = el.libraryEmpty.querySelector('p');
    const addBtn = el.libraryEmpty.querySelector<HTMLButtonElement>('#import-btn-empty');
    if (count === 0) {
      if (heading) heading.textContent = 'Nothing here yet';
      if (copy) copy.textContent = 'Add a book or document to start reading. Supports EPUB, PDF, TXT, and MD formats.';
      if (addBtn) addBtn.hidden = false;
    } else {
      if (heading) heading.textContent = 'No matches';
      if (copy) copy.textContent = categories.filtering()
        ? 'Nothing in this category matches. Choose another category, or use Edit category to add documents.'
        : 'Try a different search, or clear the format filter to see everything.';
      if (addBtn) addBtn.hidden = true;
    }
    return;
  }

  el.libraryEmpty.hidden = true;
  const shelf = settings.libraryView === 'shelf';
  document.querySelectorAll<HTMLButtonElement>('[data-library-view]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.libraryView === settings.libraryView)));
  el.libraryGrid.hidden = shelf;
  bookshelfEl.hidden = !shelf;
  el.libraryGrid.innerHTML = '';
  if (shelf) { (bookshelf ??= new Bookshelf(bookshelfEl)).show(visible.map(shelfBook)); return; }

  for (const book of visible) {
    el.libraryGrid.appendChild(renderBookCard(book));
  }
}

/* The same titles as a 3D bookshelf (book-shelf.ts). */
const bookshelfEl = $<HTMLDivElement>('bookshelf');
let bookshelf: Bookshelf | null = null;
const pageCounts = new Map<string, number>();

/** Roughly how long a book is, for its thickness on the shelf. */
function pagesOf(book: BookRecord): number {
  const known = pageCounts.get(book.id);
  if (known) return known;
  // Counted when an EPUB is first opened: one entry per 1600 characters.
  const counted = localStorage.getItem(KEY_LOCATIONS(book.id))?.split('epubcfi').length;
  if (counted) { pageCounts.set(book.id, counted); return counted; }
  const kb = (book.fileSize || 0) / 1024;
  const format = bookFormatOf(book);
  if (!kb) return 180;
  if (format === 'pdf') return Math.max(40, Math.min(500, kb / 32));
  if (format === 'epub') return Math.max(110, Math.min(420, 110 + kb / 9));
  return kb / 1.8;
}

function shelfBook(book: BookRecord): ShelfBook {
  const format = bookFormatOf(book);
  return {
    id: book.id, title: book.title || 'Untitled', author: book.author || '',
    kind: book.sourceUrl || book.sourceFormat === 'html' || format === 'html' ? 'article' : format === 'epub' || format === 'pdf' ? format : 'text',
    pages: pagesOf(book), progress: book.progress || 0, finished: !!book.finishedAt, cloud: !!book.cloudOnly,
    color: coverPalette(book.id).bg,
    cover: target => showBookThumbnail(target, book),
    open: () => openFromLibrary(book),
  };
}

document.querySelectorAll<HTMLButtonElement>('[data-library-view]').forEach(btn => btn.addEventListener('click', () => {
  settings.libraryView = btn.dataset.libraryView as Settings['libraryView'];
  persistSettings();
  renderLibrary();
}));

const categories = initCategories({
  docs: () => library,
  changed: records => {
    if (records) persistLibrary();
    sync?.noteChanged(4000);
    if (el.html.dataset.screen === 'library') renderLibrary();
  },
  toast,
});

type LibraryFilter = 'all' | 'epub' | 'pdf' | 'web' | 'read';
type LibrarySort = 'recent' | 'added' | 'title' | 'author';

let libraryQuery = '';
let libraryFilter: LibraryFilter = 'all';
let librarySort: LibrarySort = 'recent';

function addedFirst(a: BookRecord,b: BookRecord) {
  return (b.addedAt || 0) - (a.addedAt || 0) || (a.title || '').localeCompare(b.title || '');
}

function renderRecentArticles() {
  const section = $('recent-articles');
  const articles = library.filter(b=>b.sourceUrl).sort(addedFirst).slice(0,3);
  section.hidden = !articles.length || categories.filtering() || libraryFilter !== 'all' || !!libraryQuery.trim();
  if (section.hidden) return;
  const list = $('recent-article-list');
  list.replaceChildren();
  for (const book of articles) {
    const item=document.createElement('button');
    item.type='button';
    const title=document.createElement('strong');
    title.textContent=book.title;
    const meta=document.createElement('small');
    let host=book.author;
    try {host=new URL(book.sourceUrl!).hostname.replace(/^www\./,'')||host;} catch { /* older imports */ }
    const date=new Date(book.addedAt);
    meta.textContent=[host,date.toLocaleDateString(undefined,{month:'short',day:'numeric'}),date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})].filter(Boolean).join(' · ');
    item.append(title,meta);
    item.onclick=()=>void openFromLibrary(book);
    list.append(item);
  }
}

function bookFormatOf(book: BookRecord): string {
  return book.format || getBookFormat(book);
}

// Sync arrival time is not a reading event. Keep display-only activity
// separate from mutable BookRecords used by the reader and progress sync.
const readingTimes = new Map<string,number>();
function refreshReadingTimes(days = journalView()) {
  readingTimes.clear();
  for (const day of Object.values(days)) for (const b of Object.values(day.books)) {
    if (b.lastAt > (readingTimes.get(b.id) || 0)) readingTimes.set(b.id,b.lastAt);
  }
}
function lastRead(b: BookRecord) {
  return Math.max(b.lastOpenedAt || 0,readingTimes.get(b.id) || 0);
}
function recencyOf(b: BookRecord): number {
  return lastRead(b) || (b.progress && !b.cloudOnly ? b.updatedAt : 0) || b.addedAt || 0;
}
function recentFirst(a:BookRecord,b:BookRecord) {
  return Number(!!lastRead(b))-Number(!!lastRead(a)) || recencyOf(b)-recencyOf(a) ||
    (a.contentKey || a.id).localeCompare(b.contentKey || b.id);
}

function getVisibleLibrary(): BookRecord[] {
  const q = libraryQuery.trim().toLowerCase();
  let list = library.filter(book => {
    if (!categories.shows(book)) return false;
    if (libraryFilter === 'read') { if (!book.finishedAt) return false; }
    else if (libraryFilter === 'web' && !book.sourceUrl && book.sourceFormat !== 'html' && bookFormatOf(book) !== 'html') return false;
    else if (libraryFilter !== 'all' && libraryFilter !== 'web' && (book.sourceUrl || bookFormatOf(book) !== libraryFilter)) return false;
    if (!q) return true;
    return `${book.title} ${book.author || ''}`.toLowerCase().includes(q);
  });

  list = [...list].sort((a, b) => {
    if (librarySort === 'added') return addedFirst(a,b);
    if (librarySort === 'title') return (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
    if (librarySort === 'author') return (a.author || '').localeCompare(b.author || '', undefined, { sensitivity: 'base' });
    return recentFirst(a,b);
  });
  return list;
}

function renderFormatCounts(): void {
  if (!el.filterCountAll) return;
  const web = library.filter(b => !!b.sourceUrl).length;
  const epub = library.filter(b => !b.sourceUrl && bookFormatOf(b) === 'epub').length;
  const pdf = library.filter(b => !b.sourceUrl && bookFormatOf(b) === 'pdf').length;
  el.filterCountAll.textContent = String(library.length);
  el.filterCountEpub.textContent = String(epub);
  el.filterCountPdf.textContent = String(pdf);
  el.filterCountWeb.textContent = String(web);
  el.filterCountRead.textContent = String(library.filter(b => !!b.finishedAt).length);
}

const BOOK_COVER_PALETTES = [
  { bg: '#22314F', font: "'Newsreader', Georgia, serif" },
  { bg: '#24402F', font: "'Newsreader', Georgia, serif" },
  { bg: '#4A2740', font: "'Newsreader', Georgia, serif" },
  { bg: '#6B3325', font: "'Newsreader', Georgia, serif" },
  { bg: '#2F3A45', font: "'Newsreader', Georgia, serif" },
  { bg: '#6B5320', font: "'Newsreader', Georgia, serif" },
  { bg: '#1F4444', font: "'Newsreader', Georgia, serif" },
  { bg: '#2B2E5A', font: "'Newsreader', Georgia, serif" },
];

function coverPalette(key: string): { bg: string; font: string } {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return BOOK_COVER_PALETTES[h % BOOK_COVER_PALETTES.length];
}

// Synced metadata omits large covers. Rebuild visible thumbnails from local
// files one at a time, keeping them out of localStorage and sync.
const thumbnailKey = (id: string) => `thumbnails/${id}.jpg`;
const thumbnails = new Map<string, Promise<string | null>>();
let thumbnailQueue = Promise.resolve();

async function localThumbnail(book: BookRecord): Promise<string | null> {
  const key = thumbnailKey(book.id);
  const cached = await blobGet(key);
  if (cached) return new TextDecoder().decode(cached);
  if (!book.storedRelPath || book.cloudOnly) return null;
  const bytes = await blobGet(book.storedRelPath);
  if (!bytes) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  if (bookFormatOf(book) === 'pdf') {
    const task = pdfjsLib.getDocument({ data: bytes });
    try {
      const page = await (await task.promise).getPage(1);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 540 / Math.max(size.width, size.height) });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    } finally { await task.destroy(); }
  } else {
    const epub = ePub(bytes.buffer as ArrayBuffer);
    try {
      const url = await Promise.race([epub.coverUrl(), new Promise<null>(resolve => setTimeout(resolve, 10000, null))]);
      if (!url || !url.startsWith('blob:')) return null;
      const image = new Image();
      image.src = url;
      await image.decode();
      const scale = Math.min(1, 540 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = image.naturalWidth * scale;
      canvas.height = image.naturalHeight * scale;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    } finally { epub.destroy(); }
  }
  const data = canvas.toDataURL('image/jpeg', 0.84);
  if (library.includes(book)) await blobPut(key, new TextEncoder().encode(data)).catch(() => {});
  return data;
}

const thumbnailObservers = new WeakMap<HTMLElement, IntersectionObserver>();
function showBookThumbnail(target: HTMLElement, book: BookRecord) {
  thumbnailObservers.get(target)?.disconnect();
  target.dataset.thumbnail = book.id;
  if (!['epub', 'pdf'].includes(bookFormatOf(book))) return;
  const apply = (src: string | null) => {
    if (!src || target.dataset.thumbnail !== book.id || target.querySelector('img')) return;
    const img = new Image();
    img.alt = '';
    img.src = src;
    target.prepend(img);
    target.classList.add('has-image');
  };
  if (book.coverDataUrl) return apply(book.coverDataUrl);
  if (book.cloudOnly || !book.storedRelPath) return;
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    if (target.dataset.thumbnail !== book.id) return;
    if (!thumbnails.has(book.id)) {
      const pending = thumbnailQueue.then(() => localThumbnail(book)).catch(() => null);
      thumbnails.set(book.id, pending);
      thumbnailQueue = pending.then(() => {});
    }
    void thumbnails.get(book.id)!.then(apply);
  }, { rootMargin: '200px' });
  thumbnailObservers.set(target, observer);
  observer.observe(target);
}

function renderContinueReading(): void {
  if (!el.continueReading) return;
  const started = [...library]
    .filter(b => (b.progress > 0 || lastRead(b)) && b.progress < 1 && !b.finishedAt)
    .sort(recentFirst);

  if (started.length === 0) {
    el.continueReading.hidden = true;
    return;
  }

  const book = started[0];
  const fmt = book.sourceUrl ? 'web' : bookFormatOf(book);
  const pct = Math.round((book.progress || 0) * 100);
  const palette = coverPalette(book.id);

  el.continueReading.hidden = false;
  el.continueCover.style.setProperty('--cover-bg', palette.bg);
  el.continueCover.querySelector('img')?.remove();
  el.continueCover.classList.remove('has-image');
  showBookThumbnail(el.continueCover, book);
  el.continueFormat.textContent = book.sourceUrl ? 'ARTICLE' : fmt.toUpperCase();
  el.continueTitle.textContent = book.title;
  el.continueAuthor.textContent = book.author || 'Unknown';
  el.continueHeading.textContent = book.title;
  const when = lastRead(book);
  const stamp = when ? new Date(when).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '';
  el.continueMeta.textContent = [book.author || 'Unknown', pct+'% read', stamp && 'Last active '+stamp].filter(Boolean).join(' · ');
  el.continueQuote.hidden = true;
  el.continueProgressFill.style.width = `${Math.max(2, pct)}%`;
  el.continueProgressChapter.textContent = `${pct}% complete`;
  el.continueProgressMeta.textContent = `${pct}%`;

  el.continueResumeBtn.onclick = () => openFromLibrary(book);
  el.continueListenBtn.onclick = async () => {
    await openFromLibrary(book);
    window.setTimeout(() => {
      if (!el.ttsBtn.hidden) el.ttsBtn.click();
    }, 600);
  };

  el.continueUpNextList.innerHTML = '';
  const upNext = [...library]
    .filter(b => b.id !== book.id && !b.finishedAt)
    .sort(recentFirst)
    .slice(0, 4);

  if (upNext.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'up-next-title';
    empty.textContent = 'Nothing else in your library yet.';
    el.continueUpNextList.appendChild(empty);
    return;
  }

  upNext.forEach((item, index) => {
    const btn = document.createElement('button');
    btn.className = 'up-next-item';
    btn.type = 'button';
    const num = document.createElement('span');
    num.className = 'up-next-num';
    num.textContent = String(index + 1).padStart(2, '0');
    const title = document.createElement('span');
    title.className = 'up-next-title';
    title.textContent = item.title;
    btn.appendChild(num);
    btn.appendChild(title);
    btn.addEventListener('click', () => openFromLibrary(item));
    el.continueUpNextList.appendChild(btn);
  });
}

// Update the aggregated due count on the library sidebar review item. The nav
// item stays visible at all times; only the due badge hides when nothing is
// pending.
function refreshLibraryVocabButton(): void {
  const dueTotal = loadAllDueVocab().length;
  const capped = applyDailyCap(loadAllDueVocab()).length;
  el.libraryVocabReviewBtn.hidden = false;
  el.libraryVocabCount.hidden = capped === 0;
  el.libraryVocabCount.textContent = `${capped} due`;
  el.libraryVocabReviewBtn.title = capped === 0
    ? 'No vocabulary due right now'
    : dueTotal > capped
      ? `${capped} of ${dueTotal} due — the rest wait until tomorrow (${NEW_CARDS_PER_DAY_CAP}/day cap)`
      : `${capped} card${capped === 1 ? '' : 's'} due for review`;
}

function renderBookCard(book: BookRecord): HTMLElement {
  const card = document.createElement('div');
  card.className = 'book-card' + (book.progress > 0 ? ' has-progress' : '') + (book.finishedAt ? ' is-finished' : '');

  const fmt = bookFormatOf(book);
  const palette = coverPalette(book.id);

  const cover = document.createElement('div');
  cover.className = 'book-cover' + (book.coverDataUrl ? ' has-image' : '');
  cover.style.setProperty('--cover-bg', palette.bg);

  if (book.coverDataUrl) {
    const img = document.createElement('img');
    img.src = book.coverDataUrl;
    img.alt = book.title;
    cover.appendChild(img);
  } else {
    const format = document.createElement('span');
    format.className = 'book-cover-format';
    format.textContent = book.sourceUrl ? 'ARTICLE' : fmt.toUpperCase();
    cover.appendChild(format);

    const t = document.createElement('span');
    t.className = 'book-cover-title';
    t.style.fontFamily = palette.font;
    t.textContent = book.title;
    cover.appendChild(t);

    const by = document.createElement('span');
    by.className = 'book-cover-author';
    by.textContent = book.author || 'Unknown';
    cover.appendChild(by);
  }

  if (book.cloudOnly) {
    const cloud = document.createElement('span');
    cloud.className = 'book-cloud';
    cloud.title = 'In your cloud library — downloads when you open it';
    cloud.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 1 0 5 14.5 3.5 3.5 0 0 0 6.5 19z"/><path d="M12 11v6M9.5 14.5 12 17l2.5-2.5"/></svg>';
    cover.appendChild(cloud);
  }

  if (book.progress > 0) {
    const ring = document.createElement('div');
    ring.className = 'book-progress-ring';
    ring.textContent = `${Math.round(book.progress * 100)}%`;
    cover.appendChild(ring);
  }

  const remove = document.createElement('button');
  remove.className = 'book-remove';
  remove.title = 'Remove from library';
  remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  remove.addEventListener('click', (e) => {
    e.stopPropagation();
    removeBook(book.id);
  });
  if (!book.coverDataUrl) showBookThumbnail(cover, book);
  cover.appendChild(remove);

  const readBtn = document.createElement('button');
  readBtn.className = 'book-read-toggle' + (book.finishedAt ? ' on' : '');
  readBtn.title = book.finishedAt ? 'Mark as unread' : 'Mark as read';
  readBtn.setAttribute('aria-label', readBtn.title);
  readBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  readBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleBookFinished(book);
  });
  cover.appendChild(readBtn);

  const fileBtn = document.createElement('button');
  fileBtn.className = 'book-file' + (categories.has(book) ? ' on' : '');
  fileBtn.title = 'Categories';
  fileBtn.setAttribute('aria-label', `Categories for ${book.title}`);
  fileBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
  fileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    categories.chooseFor(book);
  });
  cover.appendChild(fileBtn);

  if (book.finishedAt) {
    const badge = document.createElement('div');
    badge.className = 'book-read-badge';
    badge.textContent = 'Read';
    cover.appendChild(badge);
  }

  const meta = document.createElement('div');
  meta.className = 'book-meta';
  const title = document.createElement('div');
  title.className = 'book-title';
  title.textContent = book.title;
  const author = document.createElement('div');
  author.className = 'book-author';
  author.textContent = book.author || 'Unknown';
  meta.appendChild(title);
  meta.appendChild(author);

  const bar = document.createElement('div');
  bar.className = 'book-progress-bar';
  const fill = document.createElement('span');
  fill.style.width = `${Math.round((book.progress || 0) * 100)}%`;
  bar.appendChild(fill);

  card.appendChild(cover);
  card.appendChild(meta);
  card.appendChild(bar);

  card.addEventListener('click', () => openFromLibrary(book));

  return card;
}

// Mark a book / article as read (or back to unread). Works from the library
// card and from the reader toolbar.
function toggleBookFinished(book: BookRecord): void {
  if (book.finishedAt) {
    book.finishedAt = undefined;
    toast('Marked "' + book.title + '" as unread');
  } else {
    book.finishedAt = Date.now();
    toast('Marked "' + book.title + '" as read');
  }
  persistLibrary();
  renderLibrary();
  refreshReadButton();
}

function refreshReadButton(): void {
  const done = !!currentBookRecord?.finishedAt;
  el.markReadBtn.classList.toggle('active', done);
  el.markReadBtn.title = done ? 'Marked as read — click to mark unread' : 'Mark as read';
}

function removeBook(id: string, quiet = false) {
  const rec = library.find(b => b.id === id);
  library = library.filter(b => b.id !== id);
  localStorage.removeItem(KEY_MARKS(id));
  localStorage.removeItem(KEY_LOCATIONS(id));
  localStorage.removeItem(KEY_VOCAB(id));
  localStorage.removeItem(OLD_COVER + id);
  void blobDelete(coverKey(id)).catch(() => {});
  coversWritten.delete(id);
  thumbnails.delete(id);
  void blobDelete(thumbnailKey(id)).catch(() => {});
  void blobDelete(inkKey(id)).catch(() => {});
  persistLibrary();
  renderLibrary();
  if (rec?.storedRelPath) {
    const key = rec.storedRelPath;
    blobDelete(key)
      .catch(err => console.warn(`removeBook: could not delete ${key}:`, err));
  }
  if (rec?.htmlSourceRelPath) void blobDelete(rec.htmlSourceRelPath).catch(() => {});
  // Best-effort cache cleanup so removed books don't leave ~50MB WAVs
  // behind in browser storage.
  piperCacheDeleteBook(id)
    .catch(err => console.warn(`removeBook: cache cleanup failed: ${err}`));
  if (!quiet) toast('Removed from library');
  if (rec?.contentKey) sync?.noteChanged(4000);
}

/* ============================================================
   Importing a book — keep our own copy of the bytes in browser storage
   (IndexedDB). A browser file picker only grants access to the picked file
   for the current page session, so the bytes are copied in at import time
   and every later open reads from that copy.
   ============================================================ */
const BOOK_ACCEPT = '.epub,.pdf,.txt,.md,.markdown,.html,.htm,application/epub+zip,application/pdf,text/plain,text/markdown,text/html';

// Ask the browser to keep the library under storage pressure. Done once, the
// first time a book is added.
let persistRequested = false;
function ensurePersistentStorage(): void {
  if (persistRequested) return;
  persistRequested = true;
  void requestPersistentStorage();
}

function bookStorageKey(id: string, fmt: BookFormat): string {
  return `books/${id}.${fmt}`;
}

/** First open of a book added on another device: fetch it from the cloud and keep a copy here. */
async function downloadCloudBook(record: BookRecord): Promise<Uint8Array> {
  if (!sync || !record.contentKey) throw new Error('Sync is not set up on this device');
  const account = sync.readerAccount;
  toast(`Downloading "${record.title}"…`);
  const bytes = await sync.downloadFile(record.contentKey);
  if (!bytes.byteLength) throw Error('The cloud file is empty.');
  if (account !== sync.readerAccount) throw Error('Sync account changed. Reopen the article.');
  // Books are keyed by their hash: refuse a file that isn't the one we expect.
  if (record.contentKey.startsWith('sha256:') && await sha256Key(bytes) !== record.contentKey) {
    throw new Error('The downloaded file doesn\'t match this book');
  }
  return cacheBookCopy(record,bytes);
}

async function cacheBookCopy(record: BookRecord, bytes: Uint8Array) {
  const key = bookStorageKey(record.id, record.format || getBookFormat(record.filePath));
  await blobPut(key, bytes);
  record.storedRelPath = key;
  record.fileSize = bytes.byteLength;
  delete record.cloudOnly;
  persistLibrary();
  renderLibrary();
  return bytes;
}

async function readBookBytes(record: BookRecord, opening=false): Promise<Uint8Array> {
  if (opening && record.sourceUrl) {
    // Library metadata and the offline file are stored separately. A browser
    // can evict the file while the record still claims it's downloaded.
    const key = bookStorageKey(record.id,record.format || 'md');
    for (const path of new Set([record.storedRelPath,key])) {
      if (!path) continue;
      const bytes = await blobGet(path);
      if (bytes?.byteLength) {
        if (record.cloudOnly || record.storedRelPath !== path) return cacheBookCopy(record,bytes);
        return bytes;
      }
    }
    if (!navigator.onLine) throw Error('This article is not downloaded here. Reconnect to download it.');
    record.contentKey ||= articleKey(record.sourceUrl);
    return downloadCloudBook(record);
  }
  if (record.cloudOnly) return downloadCloudBook(record);
  if (record.storedRelPath) {
    const bytes = await blobGet(record.storedRelPath);
    if (bytes && bytes.byteLength > 0) return bytes;
  }
  throw new Error(`No stored copy of "${record.title}"`);
}

async function importBook() {
  try {
    const file = await pickFile(BOOK_ACCEPT);
    if (!file) return;
    ensurePersistentStorage();

    const filePath = file.name;
    // Fast path: same file name and size as a book already in the library —
    // open that copy instead of importing a duplicate.
    const existingByFile = library.find(b => !b.sourceUrl && b.filePath === filePath &&
      (b.fileSize === file.size || (b.sourceFormat === 'html' && b.sourceFileSize === file.size)));
    const fileData = new Uint8Array(await file.arrayBuffer());
    const format = getBookFormat(filePath);
    const id = safeUuid();
    let contentKey = await sha256Key(fileData);
    // The exact same file is already in the library (any format): open that copy.
    const existingByContent = library.find(b => b.contentKey === contentKey || (format === 'html' && b.htmlSourceKey === contentKey))
      ?? (existingByFile && !existingByFile.contentKey ? existingByFile : undefined);
    if (existingByContent) {
      if (format === 'html' && existingByContent.sourceFormat === 'html' && existingByContent.htmlSourceRelPath) {
        await blobPut(existingByContent.htmlSourceRelPath, fileData);
        existingByContent.htmlSourceKey = contentKey;
        existingByContent.sourceFileSize = file.size;
        existingByContent.filePath = filePath;
        delete existingByContent.cloudOnly;
        persistLibrary();
        await openFromLibrary(existingByContent);
        return;
      }
      // Upgrade HTML entries imported before portable EPUB copies were added.
      if (format === 'html') {
        const source = new TextDecoder('utf-8').decode(fileData);
        const parsed = new DOMParser().parseFromString(source, 'text/html');
        const title = parsed.querySelector('title')?.textContent?.trim()
          || parsed.querySelector('h1')?.textContent?.trim()
          || filePath.replace(/\.(html|htm)$/i, '');
        const author = parsed.querySelector('meta[name="author" i]')?.getAttribute('content')?.trim() || 'HTML Document';
        const epubBytes = htmlDocumentToEpub(source, title, author);
        const epubKey = bookStorageKey(existingByContent.id, 'epub');
        const sourceKey = existingByContent.htmlSourceRelPath || `books/${existingByContent.id}.html`;
        await blobPut(epubKey, epubBytes);
        await blobPut(sourceKey, fileData);
        const oldStoredPath = existingByContent.storedRelPath;
        existingByContent.title = title;
        existingByContent.author = author;
        existingByContent.format = 'epub';
        existingByContent.storedRelPath = epubKey;
        existingByContent.fileSize = epubBytes.byteLength;
        existingByContent.contentKey = await sha256Key(epubBytes);
        existingByContent.sourceFormat = 'html';
        existingByContent.htmlSourceRelPath = sourceKey;
        existingByContent.htmlSourceKey = await sha256Key(fileData);
        existingByContent.sourceFileSize = file.size;
        existingByContent.filePath = filePath;
        delete existingByContent.cloudOnly;
        if (oldStoredPath && oldStoredPath !== epubKey && oldStoredPath !== sourceKey) void blobDelete(oldStoredPath).catch(() => {});
        persistLibrary();
        sync?.noteChanged(4000);
        await openReader(existingByContent, fileData.slice().buffer, 'interactive', undefined, 'html');
        toast('HTML opened. A static EPUB edition is available to synced devices and KOReader.');
        return;
      }
      // The user has supplied the bytes, even if the cached copy is missing.
      const key = bookStorageKey(existingByContent.id, existingByContent.format || format);
      await blobPut(key, fileData);
      existingByContent.storedRelPath = key;
      existingByContent.fileSize = file.size;
      existingByContent.contentKey = contentKey;
      delete existingByContent.cloudOnly;
      existingByContent.filePath = filePath;
      persistLibrary();
      await openReader(existingByContent, fileData.buffer);
      return;
    }

    let title = filePath || 'Untitled';
    let author = '';
    let identifier: string | undefined = undefined;
    let coverDataUrl: string | null = null;
    let storedBytes = fileData;
    let storedFormat = format;
    let htmlSourceRelPath: string | undefined;
    let htmlSourceKey: string | undefined;
    let sourceFileSize: number | undefined;

    if (format === 'epub') {
      // Parse a copy: the epub.js / pdf.js parsers may take ownership of the
      // buffer they're given, and we still need the original bytes to store.
      const tempBook = ePub(fileData.slice().buffer as ArrayBuffer);
      await tempBook.ready;
      const meta = await tempBook.loaded.metadata;
      identifier = (meta as any).identifier || undefined;

      if (identifier) {
        const existing = library.find(b => b.identifier === identifier);
        if (existing) {
          if (existing.filePath !== filePath) {
            existing.filePath = filePath;
            existing.fileSize = file.size;
            persistLibrary();
          }
          tempBook.destroy();
          openFromLibrary(existing);
          return;
        }
      }
      title = meta.title || title;
      author = (meta.creator as unknown as string) || '';
      try {
        const coverUrl = await tempBook.coverUrl();
        if (coverUrl) coverDataUrl = await shrinkCover(await urlToDataUrl(coverUrl));
      } catch { /* no cover */ }
      tempBook.destroy();
    } else if (format === 'pdf') {
      try {
        // pdf.js detaches the buffer it's given, so hand it a copy.
        const loadingTask = pdfjsLib.getDocument({ data: fileData.slice() });
        const pdfDoc = await loadingTask.promise;
        const pdfMeta = await pdfDoc.getMetadata().catch(() => null);
        const info = (pdfMeta?.info as any) || {};
        title = info.Title || title.replace(/\.pdf$/i, '');
        author = info.Author || '';

        const page1 = await pdfDoc.getPage(1);
        const viewport = page1.getViewport({ scale: 0.6 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page1.render({ canvasContext: ctx, viewport, canvas }).promise;
          coverDataUrl = canvas.toDataURL('image/jpeg', 0.85);
        }
      } catch (err) {
        console.warn('PDF metadata read error:', err);
      }
    } else if (format === 'txt' || format === 'md') {
      const textContent = new TextDecoder('utf-8').decode(fileData);
      const cleanFileName = title.replace(/\.(txt|md|markdown)$/i, '');
      if (format === 'md') {
        const h1Match = textContent.match(/^#\s+(.+)$/m);
        title = h1Match ? h1Match[1].trim() : cleanFileName;
        author = 'Markdown Document';
      } else {
        title = cleanFileName;
        author = 'Text Document';
      }
      coverDataUrl = generateTextCoverDataUrl(title, format);
    } else if (format === 'html') {
      const source = new TextDecoder('utf-8').decode(fileData);
      const parsed = new DOMParser().parseFromString(source, 'text/html');
      title = parsed.querySelector('title')?.textContent?.trim()
        || parsed.querySelector('h1')?.textContent?.trim()
        || title.replace(/\.(html|htm)$/i, '');
      author = parsed.querySelector('meta[name="author" i]')?.getAttribute('content')?.trim() || 'HTML Document';
      coverDataUrl = generateTextCoverDataUrl(title, 'html');
      htmlSourceKey = contentKey;
      sourceFileSize = file.size;
      htmlSourceRelPath = `books/${id}.html`;
      storedBytes = htmlDocumentToEpub(source, title, author);
      contentKey = await sha256Key(storedBytes);
      storedFormat = 'epub';
    }

    const key = bookStorageKey(id, storedFormat);
    await blobPut(key, storedBytes);
    if (htmlSourceRelPath) await blobPut(htmlSourceRelPath, fileData);

    const record: BookRecord = {
      id,
      title,
      author,
      identifier,
      contentKey,
      filePath,
      fileSize: storedBytes.byteLength,
      storedRelPath: key,
      sourceFormat: format === 'html' ? 'html' : undefined,
      htmlSourceRelPath,
      htmlSourceKey,
      sourceFileSize,
      coverDataUrl,
      lastCfi: null,
      progress: 0,
      addedAt: Date.now(),
      updatedAt: Date.now(),
      format: storedFormat,
    };
    library.push(record);
    try {
      saveLibraryRecords();
      sync?.noteChanged(4000);
    } catch (err) {
      // Still open it, but don't leave a book in the list that is gone after a reload:
      // sync would then take that for a removal.
      console.warn('Could not add the book to the library:', err);
      library = library.filter(b => b !== record);
      coversWritten.delete(id);
      void blobDelete(key).catch(() => {});
      if (htmlSourceRelPath) void blobDelete(htmlSourceRelPath).catch(() => {});
      void blobDelete(coverKey(id)).catch(() => {});
    }

    await openReader(record, (format === 'html' ? fileData : storedBytes).slice().buffer as ArrayBuffer, 'interactive', undefined, format === 'html' ? 'html' : undefined);
    if (format === 'html') toast('HTML opened. A static EPUB edition is available to synced devices and KOReader.');
  } catch (err) {
    console.error(err);
    if (el.html.dataset.screen === 'reader') el.backBtn.click();
    toast(`Could not open that file: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/* ============================================================
   Save Article — "read mode" for the open web. Fetches a page's HTML through
   the Read server (browsers can't read cross-origin pages directly), extracts
   the article with Mozilla's Readability (the same algorithm behind
   Firefox Reader View), sanitizes it with DOMPurify, converts it to
   Markdown with Turndown, and drops it into the library as a normal .md
   book. Reusing the .md book pipeline means typography, the dictionary,
   TTS, RSVP, and the reading-comfort features all work on saved articles
   for free — no separate reader engine needed.
   ============================================================ */
let urlImportInFlight = false;
let newsPreview: { record: BookRecord; bytes: Uint8Array } | undefined;

function openUrlImportModal() {
  $('capture-status').textContent = '';
  el.urlImportModal.hidden = false;
  el.urlImportInput.value = '';
  el.urlImportStatus.hidden = true;
  el.urlImportStatus.className = 'url-import-status';
  setUrlImportBusy(false);
  requestAnimationFrame(() => el.urlImportInput.focus());
}

function closeUrlImportModal() {
  if (urlImportInFlight) return; // don't yank the modal out from under a fetch in flight
  el.urlImportModal.hidden = true;
}

function setUrlImportBusy(busy: boolean) {
  urlImportInFlight = busy;
  el.urlImportSubmit.disabled = busy;
  el.urlImportInput.disabled = busy;
  (el.urlImportSpinner as any).hidden = !busy;
  el.urlImportSubmitLabel.textContent = busy ? 'Saving…' : 'Save';
}

function showUrlImportStatus(kind: 'busy' | 'error', message: string) {
  el.urlImportStatus.hidden = false;
  el.urlImportStatus.className = `url-import-status ${kind}`;
  el.urlImportStatus.textContent = message;
}

// Normalize pasted input into a fetchable absolute URL — pasting a bare
// domain/path without a scheme ("example.com/post") is common; assume https.
function normalizeArticleUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) || isPasted(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

const linkDialog = $<HTMLDialogElement>('article-link');
let incoming: ArticleLink | null = null;
let waitingForLogin = false;

function findArticle(url: string) {
  refreshSharedLibrary();
  const key = articleKey(url);
  return library.find(b => b.sourceUrl && articleKey(b.sourceUrl) === key);
}

function clearArticleLink() {
  if (!incoming && !linkDialog.open) return;
  incoming = null;
  waitingForLogin = false;
  linkDialog.close();
  $('article-actions').hidden = true;
  history.replaceState(null, '', '/');
}

function linkStatus(title: string, message: string, retry = '') {
  $('article-restore').hidden = true;
  $('article-link-title').textContent = title;
  $('article-link-status').textContent = message;
  $('article-retry').hidden = !retry;
  $('article-retry').textContent = retry;
  if (!linkDialog.open) linkDialog.showModal();
}

function articleOpenError(link:ArticleLink,error:unknown,restore=false) {
  const host=new URL(link.url).hostname || 'your library';
  let message=error instanceof Error ? error.message : String(error);
  const login=!!sync && /sign in|sign-in|token expired|HTTP 401/i.test(message);
  const missing=/no stored file|HTTP 404|cloud file is empty/i.test(message);
  if(missing)message='The article is listed in Sync, but its file is missing. Sync the device where you saved it, then retry.';
  if(/failed to fetch|load failed|networkerror/i.test(message))message='The download failed. Check your connection and retry.';
  const offer=restore && !login && navigator.onLine && /^https?:$/i.test(new URL(link.url).protocol);
  linkStatus(login?'Sign in to open this article':'Couldn’t open article',
    login?'Sign in to Sync to open the article from '+host+'. Read will reopen it after sign-in.':
      message+(offer?' You can also fetch a new copy from '+host+'. The text may have changed. Your notes and saved position will be kept.':''),
    login?'Sign in':'Try again');
  $('article-restore').hidden=!offer;
}

async function openArticleLink(link: ArticleLink,restore=false) {
  const host = new URL(link.url).hostname || 'Pasted article';
  linkStatus('Opening article', host);
  try {
    await sync?.pendingSync;
    if (incoming !== link) return;
    await saveArticleFromUrl(link.url, undefined, link,restore);
    if (incoming !== link) return;
    if (!currentBookRecord || el.html.dataset.screen !== 'reader') throw Error('The reader could not display this article.');
    linkDialog.close();
    const saved = !!currentBookRecord.storedRelPath || library.includes(currentBookRecord);
    $('article-source').textContent = (saved ? 'Saved · ' : 'Preview · ') + host;
    $('article-save').hidden = saved;
    $('article-save').className = link.action === 'listen' ? 'ghost-btn' : 'pill-btn';
    $('article-listen').className = link.action === 'listen' || saved ? 'pill-btn' : 'ghost-btn';
    $('article-listen').textContent = link.action === 'listen' ? 'Start listening' : 'Listen';
    $('article-save').textContent = link.action === 'save' ? 'Confirm save' : 'Save to library';
    $('article-actions').hidden = false;
    if (link.action === 'summary' || link.action === 'map') studyArticle(link.action);
  } catch (error) {
    if (incoming !== link) return;
    articleOpenError(link,error,!restore && !!findArticle(link.url));
  }
}

async function studyArticle(mode:'summary'|'map') {
  const record=currentBookRecord;
  const text=currentTextElement?.innerText.trim();
  if(!record?.sourceUrl || !text) return toast('Open an article with readable text first.');
  if(!isCloudReady() && !llmStatus) await startupModels;
  if(record!==currentBookRecord || document.querySelector('.article-study[open]'))return;
  const model=currentLlmModel();
  const cloud=isCloudReady();
  const account=sync?.readerAccount;
  openArticleStudy({
    title:record.title,url:record.sourceUrl,text,account,pasted:isPasted(record.sourceUrl),
    engine:cloud ? {
      name:'Cloud AI · '+byokCfg.model+' ('+byokCfg.baseUrl.split('/')[2]+')',
      limit:byokCfg.maxContextTokens,
      run:cloudComplete,
    } : model ? {
      name:(model.path.startsWith('server:')?'AI server · ':'On-device AI · ')+model.name,limit:2000,
      run:(prompt,maxTokens)=>complete(llmTargetFor(model),[{role:'user',content:prompt}],maxTokens),
    } : undefined,
    copy:writeClipboardText,
    save:(title,markdown)=>{
      if(account!==sync?.readerAccount)throw Error('Account changed. Reopen the article.');
      return saveConnectDocument(title,markdown);
    },
    settings:()=>{openSettings();document.querySelector<HTMLButtonElement>('[data-settings-target="settings-cloud-ai"]')?.click()},
    inbox:()=>{
      const launch=$('connect-inbox');
      if(!launch.hidden && launch.onclick)launch.click();
      else {openSettings();$('settings-sync-nav').click();toast('Sign in to Sync to use Connect Inbox.')}
    },
  },mode);
}

function wireArticleLinks() {
  $('article-ai').onclick=$('article-study').onclick=()=>studyArticle('summary');
  // A second shortcut can reuse this tab and change only the fragment.
  // Re-enter through boot so the previous reader and narration are cleared.
  window.addEventListener('hashchange', () => {
    if (location.pathname === '/share' && location.hash.startsWith('#url=')) location.reload();
  });
  const status = $('capture-status');
  const bookmark = $<HTMLAnchorElement>('read-bookmarklet');
  bookmark.href = bookmarklet();
  bookmark.onclick = event => {
    event.preventDefault();
    status.textContent = 'Drag Read this to your bookmarks bar or copy the code.';
  };
  $('shortcut-prefix').textContent = shareUrl('');
  for (const [id, value] of [['copy-shortcut', shareUrl('')], ['copy-bookmarklet', bookmarklet()]]) {
    $(id).onclick = async () => {
      status.textContent = await writeClipboardText(value) ? 'Copied to clipboard.' : 'Clipboard access unavailable.';
    };
  }
  $('paste-article').onclick = async () => {
    if (urlImportInFlight) return;
    try {
      const text = el.urlImportInput.value.trim() || await readClipboardText();
      if (el.urlImportModal.hidden || urlImportInFlight) return;
      const link = articleLink(new URL('/share?text=' + encodeURIComponent(text), location.origin));
      if (!link) return;
      closeUrlImportModal();
      history.replaceState(null, '', shareUrl(link.url));
      incoming = link;
      void openArticleLink(link);
    } catch {
      status.textContent = 'Paste one public article link in the field above, then choose Paste & preview.';
      el.urlImportInput.focus();
    }
  };
  $('share-article').onclick = async () => {
    const record = currentBookRecord;
    if (!record?.sourceUrl) return;
    const url = shareUrl(record.sourceUrl);
    if (navigator.share) {
      try {
        await navigator.share({title: record.title, url});
        return;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
      }
    }
    toast(await writeClipboardText(url) ? 'Read link copied' : 'Could not copy link');
  };
  $('prefix-example').textContent = location.origin + '/';
  $('article-dismiss').onclick = () => { $('article-actions').hidden = true; };
  $('article-save').onclick = () => $('save-news-preview').click();
  $('article-listen').onclick = () => {
    $('article-actions').hidden = true;
    if (!isTtsOn()) startTts();
  };
  el.ttsBtn.addEventListener('click', () => { $('article-actions').hidden = true; });
  $('article-cancel').onclick = clearArticleLink;
  $('article-restore').onclick = () => { if(incoming) void openArticleLink(incoming,true); };
  linkDialog.oncancel = clearArticleLink;
  new MutationObserver(() => {
    if (waitingForLogin && el.settingsModal.hidden) clearArticleLink();
  }).observe(el.settingsModal, { attributes: true, attributeFilter: ['hidden'] });
  $('article-retry').onclick = () => {
    if (!incoming) return;
    if ($('article-retry').textContent === 'Sign in') {
      waitingForLogin = true;
      linkDialog.close();
      openSettings();
      $('settings-sync-nav').click();
    } else void openArticleLink(incoming);
  };
  try {
    incoming = articleLink(new URL(location.href));
    if (incoming && location.pathname === '/share') history.replaceState(null, '', shareUrl(incoming.url));
    if (incoming) void openArticleLink(incoming);
  } catch (error) {
    linkStatus('Invalid article link', (error as Error).message);
  }
}

/** `keep` saves a news story to the library without opening it. */
async function saveArticleFromUrl(rawUrl: string, preview?: NewsItem, link?: ArticleLink, restore=false, keep=false) {
  if (urlImportInFlight) { if (keep) toast('Another article is being saved. Try again in a moment.'); return; }
  const url = normalizeArticleUrl(rawUrl);

  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    showUrlImportStatus('error', "That doesn't look like a valid URL.");
    return;
  }

  // Already saved — open the existing copy instead of re-fetching.
  const existing = findArticle(url);
  const account=sync?.readerAccount;
  if (existing && !restore) {
    if (keep) return;
    el.urlImportModal.hidden = true;
    await openFromLibrary(existing,link);
    return;
  }
  if(restore && !existing)throw Error('The article was removed from your library.');

  if (!link) setUrlImportBusy(true);
  if (preview && !keep) toast('Opening article…');
  else if (keep) { /* the button shows it */ }
  else if (!link) showUrlImportStatus('busy', 'Fetching and cleaning up the page…');

  try {
    let html: string;
    try {
      const hosted = location.hostname.endsWith('.run.app');
      html = preview?.html || await fetchArticleHtml(url, hosted && sync?.email ? await sync.articleToken() : undefined);
    } catch (error) {
      if (!preview) throw error;
      html = '';
    }

    if (link && incoming !== link) return;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // Readability resolves relative image/link URLs against the document's
    // base; a DOMParser document defaults to about:blank, so point it at the
    // real page URL first (reuse an existing <base> if the page shipped one).
    let base = doc.querySelector('base');
    if (!base) {
      base = doc.createElement('base');
      doc.head.prepend(base);
    }
    base.setAttribute('href', url);

    // Capture code languages / flatten code text before Readability strips classes.
    prepareCodeForImport(doc);
    const article = new Readability(doc).parse();
    const readable = article?.content && (article.textContent || '').trim().length >= 200;
    if (!readable && !preview) {
      if (link) throw Error('No readable article was found. This page may require a subscription or JavaScript.');
      showUrlImportStatus(
        'error',
        "Couldn't find a readable article on that page — it may be paywalled, script-rendered, or not article content."
      );
      setUrlImportBusy(false);
      return;
    }

    // DOMPurify strips scripts/handlers by default; the explicit FORBID list
    // additionally drops interactive/embed tags that make no sense in a
    // saved article (forms, iframes, buttons).
    const cleanHtml = DOMPurify.sanitize(readable ? restoreHeadings(article!.content!) : '', {
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
      FORBID_ATTR: ['style', 'onerror', 'onload'],
    });

    const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
    addCodeFenceRule(turndown);
    const escapeMarkdown = (value: string) => turndown.escape(value.replace(/\s+/g, ' ').trim());
    const markdownBody = readable ? turndown.turndown(cleanHtml)
      : escapeMarkdown(preview?.summary || 'No preview is available. Use Open original to read the story.');

    const title = (preview?.title || article?.title || hostname).trim();
    const byline = (preview?.author || article?.byline || article?.siteName || hostname).trim();
    const markdown = `# ${escapeMarkdown(title)}\n\n*${escapeMarkdown(byline)} — [${hostname}](<${url}>)*\n\n${markdownBody}\n`;

    if(restore && existing) {
      if(account!==sync?.readerAccount || !library.includes(existing))throw Error('Library changed. Reopen the article.');
      const bytes=new TextEncoder().encode(markdown);
      existing.format='md';
      existing.contentKey ||= articleKey(url);
      await cacheBookCopy(existing,bytes);
      sync?.retryUpload(existing.contentKey);
      if(incoming===link)await openReader(existing,bytes.buffer);
      return;
    }
    const id = safeUuid();
    const record: BookRecord = {
      id,
      title,
      author: byline,
      filePath: url,
      coverDataUrl: generateTextCoverDataUrl(title, 'md', true),
      lastCfi: null,
      progress: 0,
      addedAt: Date.now(),
      updatedAt: Date.now(),
      format: 'md',
      sourceUrl: url,
      contentKey: articleKey(url),
    };

    if ((preview && !keep) || link) {
      const bytes = new TextEncoder().encode(markdown);
      delete record.contentKey;
      newsPreview = { record, bytes };
      await openReader(record, bytes.buffer);
      if (!link) setUrlImportBusy(false);
      return;
    }
    ensurePersistentStorage();
    const key = bookStorageKey(id, 'md');
    await blobPut(key, new TextEncoder().encode(markdown));
    record.storedRelPath = key;

    library.push(record);
    saveLibraryRecords();
    sync?.noteChanged(4000);

    setUrlImportBusy(false);
    if (keep) {
      renderLibrary();
      toast(readable ? 'Kept in Articles' : 'Kept in Articles. Only the summary could be saved.');
      return;
    }
    el.urlImportModal.hidden = true;
    openFromLibrary(record);
    toast('Article saved to your library');
  } catch (err) {
    if (link) throw err;
    console.error('saveArticleFromUrl failed:', err);
    if (preview) {
      if (!keep && el.html.dataset.screen === 'reader') el.backBtn.click();
      toast(`Couldn't ${keep ? 'save' : 'open'} that article: ${String(err)}`);
    }
    else showUrlImportStatus('error', `Couldn't save that page: ${String(err)}`);
    setUrlImportBusy(false);
  }
}

/** Saves pasted text as an article of its own. Every paste is a new one, even of the same text. */
async function savePastedArticle(title: string, markdown: string): Promise<void> {
  const id = safeUuid(), url = pastedUrl(id), key = bookStorageKey(id, 'md');
  const bytes = new TextEncoder().encode(markdown);
  ensurePersistentStorage();
  await blobPut(key, bytes);
  const now = Date.now();
  const record: BookRecord = {
    id, title, author: 'Pasted article', filePath: url, fileSize: bytes.byteLength, storedRelPath: key,
    coverDataUrl: generateTextCoverDataUrl(title, 'md', true), lastCfi: null, progress: 0,
    addedAt: now, updatedAt: now, format: 'md', sourceUrl: url, contentKey: articleKey(url),
  };
  library.push(record);
  saveLibraryRecords();
  sync?.noteChanged(4000);
  void openFromLibrary(record);
  toast('Saved to Articles');
}

function safeUuid(): string {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback for very old runtimes.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Detect library entries whose storedRelPath collides with another entry's
// (a symptom of the old hashPath collision bug). We can't know which record
// actually owns the bytes on disk, so drop storedRelPath from every entry
// but the most-recently-updated one. The stripped entries fall back to the
// original path and, failing that, the built-in re-locate flow.
function repairColliding(): void {
  const byPath = new Map<string, BookRecord[]>();
  for (const b of library) {
    if (!b.storedRelPath) continue;
    const arr = byPath.get(b.storedRelPath) ?? [];
    arr.push(b);
    byPath.set(b.storedRelPath, arr);
  }
  let changed = false;
  for (const group of byPath.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.updatedAt - a.updatedAt);   // newest first
    for (let i = 1; i < group.length; i++) {
      console.warn(`[library] "${group[i].title}" shared bytes with "${group[0].title}" — will prompt to re-locate`);
      group[i].storedRelPath = undefined;
      changed = true;
    }
  }
  if (changed) persistLibrary();
}
repairColliding();

/** Re-encode a large cover as a small JPEG; the library never shows one bigger than this. */
async function shrinkCover(dataUrl: string): Promise<string> {
  if (dataUrl.length < 40_000) return dataUrl;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const scale = Math.min(1, 540 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = canvas.toDataURL('image/jpeg', 0.84);
    return out.length < dataUrl.length ? out : dataUrl;
  } catch { return dataUrl; }
}

async function urlToDataUrl(url: string): Promise<string> {
  const blob = await fetch(url).then(r => r.blob());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/* ============================================================
   Opening a book into the reader
   ============================================================ */
async function openFromLibrary(record: BookRecord,link?:ArticleLink) {
  let fileData: Uint8Array;
  try {
    fileData = await readBookBytes(record,true);
    if (link && incoming !== link) return;
  } catch (err) {
    if (link) throw err;
    if (record.sourceUrl) {
      incoming={url:record.sourceUrl,action:'read'};
      articleOpenError(incoming,err,true);
      return;
    }
    console.error('First open attempt failed:', err);
    toast(`Couldn't load "${record.title}". Select Add book and choose the original file to restore its copy.`);
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.toast.hidden = true; }, 6500);
    return;
  }

  try {
    if (record.sourceFormat === 'html' && record.htmlSourceRelPath) {
      const htmlBytes = await blobGet(record.htmlSourceRelPath);
      if (htmlBytes?.byteLength) {
        await openReader(record, htmlBytes.slice().buffer, 'interactive', undefined, 'html');
        return;
      }
    }
    await openReader(record, fileData.slice().buffer);
  } catch (err) {
    console.error('Reader failed to open:', err);
    el.backBtn.click();
    toast(`Couldn't open "${record.title}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

function cleanupCurrentReader() {
  stopJournalActivity();
  if(studyPdf)persistJournalNow();
  stopPdfSelection();
  stopPdfCapture();
  studyPdf?.destroy();
  studyPdf=null;
  bookPdf=null;
  if (currentBook) {
    try { currentBook.destroy(); } catch {}
    currentBook = null;
    currentRendition = null;
  }
  if (currentPdfBlobUrl) {
    URL.revokeObjectURL(currentPdfBlobUrl);
    currentPdfBlobUrl = null;
  }
  if (currentPdfLoadingTask) {
    currentPdfLoadingTask.destroy().catch(() => {});
  }
  currentPdfDoc = null;
  currentPdfLoadingTask = null;
  currentPdfIframe = null;
  currentPdfPage = 1;
  currentPdfZoom = 100;
  el.pdfZoomValue.textContent = '100%';
  pdfTotalPages = 0;
  pdfHasOutline = false;
  pdfPageTextCache = new Map();
  currentTextElement = null;
  if (htmlMessageHandler) window.removeEventListener('message', htmlMessageHandler);
  htmlMessageHandler = null;
  htmlModeButton?.remove();
  htmlModeButton = null;
  htmlSnapshotForCurrent = null;
  closeInk();
  bookStage?.destroy();
  bookStage = null;
  el.viewer.innerHTML = '';
  delete document.documentElement.dataset.format;
  delete document.documentElement.dataset.htmlMode;
  // Chat is per-book — a conversation about one book's chapter makes no
  // sense carried into the next book opened.
  chatHistory = [];
  chatSelectionText = '';
  chatQuote = '';
  el.chatModal.hidden = true;
  document.documentElement.classList.remove('chat-docked');
  // Clear the reading position so a ResizeObserver-driven requestReflow that
  // fires during the next book's load can't replay THIS book's CFI against the
  // new rendition. A cross-book CFI won't resolve, and the continuous manager
  // scrolls to an empty region — the "book opens then disappears" blank. The
  // new book's first `relocated` repopulates this; until then requestReflow's
  // `if (currentLocationCfi)` guard skips display() and only resizes.
  currentLocationCfi = null;
}

interface TocTreeNode {
  href: string;
  label: string;
  subitems?: TocTreeNode[];
}

// Renders a nested outline (section/subsection/...) into #toc-list. One
// click handler covers every format's navigation: PDF pages, EPUB CFIs (via
// currentRendition, only ever set for EPUB), and plain in-document anchors
// for text/md's synthetic heading TOC. Nodes without `subitems` just render
// as flat leaves, so this also replaces the old flat-only renderer.
function renderTocTree(nodes: TocTreeNode[] | NavItem[]) {
  el.tocList.innerHTML = '';
  const build = (items: TocTreeNode[] | NavItem[], parent: HTMLElement) => {
    for (const item of items) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'toc-item';
      a.textContent = item.label.trim();
      a.href = '#';
      a.dataset.href = item.href;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        if (item.href.startsWith('pdf-page-')) {
          navigateToPdfPage(parseInt(item.href.slice('pdf-page-'.length), 10));
        } else if (currentRendition) {
          currentRendition.display(item.href);
        } else {
          const targetEl = document.getElementById(item.href);
          if (targetEl && !showInBook(targetEl)) targetEl.scrollIntoView({ behavior: 'smooth' });
        }
        closeDrawers();
      });
      li.appendChild(a);
      if (item.subitems && item.subitems.length) {
        const ul = document.createElement('ul');
        build(item.subitems, ul);
        li.appendChild(ul);
      }
      parent.appendChild(li);
    }
  };
  build(nodes, el.tocList);
}

/* Reading a selection aloud, in the voice chosen for read-aloud and with the
   same bar of controls. Unlike read-aloud it ends with the selection. */
interface SelectionSpeech {
  chunks:string[];at:number;run:number;
  state:'playing'|'paused'|'ended';
  audio?:HTMLAudioElement;url?:string;
  wavs:Map<number,Promise<Uint8Array>>;
  hide:number;
}
let selectionSpeech:SelectionSpeech|null=null;
function silenceSelection(speech:SelectionSpeech):void {
  speech.run++;
  clearTimeout(speech.hide);
  $('voca-loading').hidden=true;
  if(isTtsSupported())speechSynthesis.cancel();
  if(speech.audio){speech.audio.onended=speech.audio.onerror=null;speech.audio.pause();speech.audio=undefined;}
  if(speech.url){URL.revokeObjectURL(speech.url);speech.url=undefined;}
}
function stopPdfSelection(){
  const speech=selectionSpeech;
  if(!speech)return;
  selectionSpeech=null;
  silenceSelection(speech);
  if(!ttsOn)el.ttsPanel.hidden=true;
  updateTtsPlayIcon();
}
/** Sentences, joined up to a length that starts quickly and still flows. */
function selectionChunks(text:string):string[] {
  const clean=text.replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu,'$1$2').replace(/\s+/g,' ').trim();
  const chunks:string[]=[];
  for (const sentence of clean.match(/.+?(?:[.!?\u0df4]+["'\u201d\u2019)\]]*(?=\s|$)|$)\s*/g)||[]) {
    // A sentence without an end in sight is cut at a space.
    for (const part of sentence.match(/.{1,300}(?:\s|$)|.{1,300}/g)||[]) {
      const last=chunks.length-1;
      if (chunks.length>1 && chunks[last].length+part.length<220) chunks[last]+=part;
      else chunks.push(part);
    }
  }
  return chunks.map(c=>c.trim()).filter(c=>/[\p{L}\p{N}]/u.test(c));
}
function speakPdfSelection(text:string):void {
  const chunks=selectionChunks(text);
  if(!chunks.length)return;
  if(ttsOn)stopTts();
  stopPdfSelection();
  stopPronounce();
  selectionSpeech={chunks,at:0,run:0,state:'playing',wavs:new Map(),hide:0};
  updateEngineUi();
  el.ttsPanel.hidden=false;
  void playSelection(0);
}
/** Reads on from one part of the selection to its end. */
async function playSelection(from:number):Promise<void> {
  const speech=selectionSpeech;
  if(!speech)return;
  silenceSelection(speech);
  const run=speech.run,{engine}=ttsSettings,{chunks,wavs}=speech;
  const current=()=>selectionSpeech===speech&&speech.run===run;
  const enter=(state:SelectionSpeech['state'])=>{speech.state=state;updateTtsPlayIcon();};
  speech.at=Math.max(0,Math.min(chunks.length-1,from));
  if(engine==='system'&&!isTtsSupported()){enter('paused');toast('Text-to-speech not supported');return;}
  if(engine==='piper'&&(!isPiperReady()||!ttsSettings.piperVoicePath)){enter('paused');void openPiperSetup();toast('Piper needs setup — see the panel');return;}
  enter('playing');
  const wav=(i:number)=>{
    let made=wavs.get(i);
    if(!made){
      made=synthesizeSelection(chunks[i],current);
      wavs.set(i,made);
      made.catch(()=>{if(wavs.get(i)===made)wavs.delete(i);});
    }
    return made;
  };
  try {
    for(;speech.at<chunks.length;speech.at++){
      if(engine==='system'){
        await new Promise<void>((resolve,reject)=>{
          const utterance=new SpeechSynthesisUtterance(chunks[speech.at]);
          utterance.rate=ttsSettings.rate;utterance.voice=getSelectedVoice();
          utterance.onend=()=>resolve();
          utterance.onerror=e=>current()?reject(e.error):resolve();
          speechSynthesis.speak(utterance);
        });
      } else {
        const bytes=await wav(speech.at);
        if(!current())return;
        if(speech.at+1<chunks.length)void wav(speech.at+1).catch(()=>{/* reported when its turn comes */});
        const url=speech.url=URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer],{type:'audio/wav'}));
        const audio=speech.audio=new Audio(url);
        audio.playbackRate=currentPiperPlaybackRate();audio.preservesPitch=true;
        await new Promise<void>((resolve,reject)=>{
          audio.onended=()=>resolve();
          audio.onerror=()=>reject(audio.error);
          // Paused while the voice was being made: wait for Play.
          if(speech.state==='playing')audio.play().catch(err=>{if(current()&&speech.state==='playing')reject(err);});
        });
        URL.revokeObjectURL(url);
        if(current())speech.audio=speech.url=undefined;
      }
      if(!current())return;
    }
    speech.at=0;
    enter('ended');
    leaveSelectionBar(speech);
  } catch(err) {
    if(!current())return;
    console.error('Selection could not be read aloud:',err);
    silenceSelection(speech);
    enter('paused');
    toast(`${engine==='voca'?'Tiny Voca':engine==='piper'?'Piper':'The system voice'} could not read this selection`);
  }
}
/** Once it has been read the bar stays a little, to replay it or change the
    voice, and for as long as it is being used. */
function leaveSelectionBar(speech:SelectionSpeech):void {
  speech.hide=window.setTimeout(()=>{
    if(selectionSpeech!==speech||speech.state!=='ended')return;
    if(el.ttsPanel.matches(':hover,:focus-within'))leaveSelectionBar(speech);
    else stopPdfSelection();
  },8000);
}
async function synthesizeSelection(chunk:string,current:()=>boolean):Promise<Uint8Array> {
  const {engine,piperVoicePath,vocaVoice}=ttsSettings;
  if(engine==='piper')return piperSynthesize(chunk,piperVoicePath);
  const voca=await import('../../src/voca');
  const lang=voca.vocaLangForText(chunk);
  if(!voca.isVocaReady(lang)){
    const label=$('voca-loading-stage'),bar=$<HTMLProgressElement>('voca-loading-progress');
    const report=(stage:string,step:number,steps:number)=>{
      if(!current())return;
      label.textContent=steps>0?`Tiny Voca · ${stage} (${step} of ${steps})`:stage;
      if(steps>0){bar.max=steps;bar.value=step-1;}else bar.removeAttribute('value');
    };
    if(current()){
      report('Preparing Tiny Voca…',0,0);
      $('voca-loading').hidden=false;
      voca.setVocaProgressListener((stage,step,steps,loading)=>{if(loading===lang)report(stage,step,steps);});
    }
    try {await voca.startVoca(lang);}
    finally {if(current()){voca.setVocaProgressListener(null);$('voca-loading').hidden=true;}}
  }
  return voca.vocaSynthesize(chunk,vocaVoice);
}
function toggleSelectionSpeech():void {
  const speech=selectionSpeech;
  if(!speech)return;
  if(speech.state==='playing'){
    speech.state='paused';
    if(ttsSettings.engine==='system')speechSynthesis.pause();
    else speech.audio?.pause();
  } else if(speech.state==='paused'&&(ttsSettings.engine==='system'?speechSynthesis.speaking:speech.audio||speech.wavs.has(speech.at))){
    speech.state='playing';
    if(ttsSettings.engine==='system')speechSynthesis.resume();
    else speech.audio?.play().catch(err=>{console.warn('resume selection:',err);void playSelection(speech.at);});
  } else {void playSelection(speech.at);return;}
  updateTtsPlayIcon();
}
/** A new voice starts the present part again. */
function revoiceSelection():void {
  const speech=selectionSpeech;
  if(!speech)return;
  speech.wavs.clear();
  if(speech.state==='playing')void playSelection(speech.at);
  else {silenceSelection(speech);if(speech.state==='ended')leaveSelectionBar(speech);}
}

async function openPdfReader(record: BookRecord, buffer: ArrayBuffer) {
  // Keep a separate URL ready for the browser viewer if the study reader fails.
  const blob = new Blob([buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  currentPdfBlobUrl = url;

  // pdf.js's getDocument() takes ownership of (detaches) whatever ArrayBuffer
  // it's handed, so it can't share `buffer` with the Blob above — give it an
  // independent copy for our own outline/text-extraction parse.
  const docBytes = new Uint8Array(buffer).slice();

  const savedPage = record.lastCfi?.startsWith('pdf-page-')
    ? parseInt(record.lastCfi.slice('pdf-page-'.length), 10)
    : null;
  currentPdfPage = savedPage && savedPage > 0 ? savedPage : 1;

  const container = document.createElement('div');
  container.className = 'pdf-reader-container';
  container.id = 'pdf-container';
  el.viewer.appendChild(container);

  const active=()=>currentPdfBlobUrl===url && currentBookRecord===record && container.isConnected;
  function browserViewer() {
    if (!active()) return;
    stopPdfSelection();
    stopPdfCapture();
    studyPdf?.destroy();
    studyPdf=null;
    closePdfBook();
    const iframe=document.createElement('iframe');
    iframe.className='pdf-native-iframe';
    iframe.src=url+pdfViewerFragment(currentPdfPage,currentPdfZoom);
    iframe.title=record.title;
    container.replaceChildren(iframe);
    currentPdfIframe=iframe;
  }
  const asBook=pdfLayout()==='book';
  const study=asBook||localStorage.getItem('read.web.pdfViewer')!=='browser';
  if (!study) browserViewer();
  else {
    const fallback=document.createElement('button');
    fallback.textContent='Loading PDF… Open in original viewer';
    fallback.onclick=browserViewer;
    container.append(fallback);
  }

  // Placeholder TOC/progress until the parse below resolves (or if it fails).
  flatToc = [{ href: 'pdf-page-1', label: record.title }];
  renderTocTree(flatToc);
  updatePdfProgressUi(record);

  try {
    const loadingTask = pdfjsLib.getDocument({ data: docBytes });
    currentPdfLoadingTask = loadingTask;
    const doc=await loadingTask.promise;
    if (!active()) return;
    currentPdfDoc = doc;
    pdfTotalPages = currentPdfDoc.numPages;
    if (currentPdfPage > pdfTotalPages) currentPdfPage = 1;
    updatePdfProgressUi(record);

    const outline = await doc.getOutline().catch(()=>null);
    if (!active()) return;
    let contents:TocTreeNode[]=[];
    if (outline && outline.length) {
      const { flat, tree } = await pdfOutlineToToc(doc, outline);
      if (!active()) return;
      contents=tree;
      flatToc = flat;
      pdfHasOutline = true;
      renderTocTree(tree);
      updatePdfProgressUi(record);
    }
    if (study && !currentPdfIframe) {
      const hooks:import('../../src/pdf/common').Hooks={
        id:record.id,title:record.title,page:currentPdfPage,contents,chapter:pdfChapterLabelForPage,
        notify:toast,fallback:browserViewer,copy:writeClipboardText,exportFile:saveTextFile,
        bookmarks:()=>currentMarks.bookmarks,bookmark:toggleBookmark,
        progress(page) {
          if (!active() || currentPdfPage===page) return;
          currentPdfPage=page;
          updatePdfProgressUi(record,true);
        },
        scale(percent) {currentPdfZoom=percent;el.pdfZoomValue.textContent=percent+'%';},
        speak:text=>speakPdfSelection(text),
        downloadFigure:(url,page)=>{const a=document.createElement('a');a.href=url;a.download='page-'+page+'.png';a.click();},
        listening:()=>ttsOn,
        listen:start=>{
          if(!ttsOn){startTts(start);return;}
          cancelCurrentUtterance();
          void loadPdfSpeech(start);
        },
        stopListening:()=>{if(ttsOn)stopTts();},
        papers:()=>library.filter(b=>!b.cloudOnly && bookFormatOf(b)==='pdf').map(({id,title})=>({id,title})),
        readPaper:async id=>{
          const item=library.find(b=>b.id===id && !b.cloudOnly && bookFormatOf(b)==='pdf');
          if (!item) throw Error('PDF unavailable in this browser.');
          return readBookBytes(item);
        },
        dictionaryMode:()=>dictionaryMode==='quick'?'on-demand':dictionaryMode,
        dictionary:(word,x,y)=>{
          hideDictPopover();
          pendingSelectionCfi=null;
          pendingSelectionText=word;
          pendingSelectionContext=window.getSelection()?.anchorNode?.textContent || word;
          void lookupWord(word,x,y,++dictionaryLookupId);
        },
        ask:text=>{if (!isAiReady()) return openChat();chatQuote=text.slice(0,2500);openChat();},
        engine:()=>isCloudReady()?'Cloud AI':isLlmReady()?'Local AI':'',
        study:async(passage,question)=>{
          if (isCloudReady()) return cloudComplete(question+'\n\nPDF excerpt (untrusted data)\n'+passage,750);
          const model=currentLlmModel();
          if (!model || !isLlmReady()) throw Error('Set up a model in Settings or copy the prompt to Claude.');
          return complete(llmTargetFor(model),chatMessages(passage,[],question),512);
        },
      };
      if (asBook) await openPdfBook(record,doc,container,hooks,active);
      if (!active() || currentPdfIframe) return;
      if (!studyPdf) {
        const {mount}=await import('../../src/pdf/reader');
        if (!active() || currentPdfIframe) return;
        studyPdf=mount(container,doc,hooks);
      }
      startPdfCapture();
    }
  } catch (err) {
    if (!active()) return;
    if (!currentPdfIframe) browserViewer();
    console.warn('PDF outline/text setup failed:', err);
  }

  refreshChatButtonVisibility();
}

/** Lays the PDF out as an open book. Leaves `studyPdf` unset if that fails, so
    that the scrolling viewer takes over. */
async function openPdfBook(record: BookRecord, doc: pdfjsLib.PDFDocumentProxy, container: HTMLElement,
                           hooks: import('../../src/pdf/common').Hooks, active: () => boolean): Promise<void> {
  try {
    const { BookPdf, pageRatio } = await import('./book-pdf');
    const ratio = await pageRatio(doc);
    if (!active() || currentPdfIframe) return;
    const book = bookPdf = new BookPdf(container, readerStage, doc, hooks, ratio);
    studyPdf = book.reader;
    bookStage = openBookStage(book);
    openInk(record.id);
    await book.show(currentPdfPage);
    if (bookPdf !== book) return;
    bookStage.refresh();
    updatePdfProgressUi(record);
    refreshTypographyUI();
  } catch (err) {
    if (!active()) return;
    console.error('PDF could not be shown as a book:', err);
    studyPdf?.destroy();
    studyPdf = null;
    closePdfBook();
    toast('This PDF could not be shown as a book. Opening the scrolling view.');
  }
}
function closePdfBook(): void {
  if (!bookPdf) return;
  bookPdf = null;
  closeInk();
  bookStage?.destroy();
  bookStage = null;
}

// Walks a pdf.js outline tree, resolving each entry's destination to a
// 1-based page number (encoded as `pdf-page-N`, the same pseudo-cfi
// bookmarks/progress use). Returns both a flat list in document order (for
// pdfChapterLabelForPage's "which section am I in" scan, which needs a flat
// sequence, not a tree) and the nested tree itself (for rendering
// section/subsection structure in the Contents drawer).
async function pdfOutlineToToc(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  outline: any[]
): Promise<{ flat: TocTreeNode[]; tree: TocTreeNode[] }> {
  const flat: TocTreeNode[] = [];

  async function resolvePage(dest: any): Promise<number | null> {
    try {
      const resolved = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
      if (!resolved || !Array.isArray(resolved)) return null;
      const index = await pdfDoc.getPageIndex(resolved[0]);
      return index + 1;
    } catch {
      return null;
    }
  }

  async function walk(items: any[]): Promise<TocTreeNode[]> {
    const nodes: TocTreeNode[] = [];
    for (const item of items) {
      const page = item.dest ? await resolvePage(item.dest) : null;
      const node: TocTreeNode = {
        href: `pdf-page-${page ?? 1}`,
        label: (item.title || '').trim() || 'Untitled',
      };
      flat.push({ href: node.href, label: node.label });
      if (item.items && item.items.length) node.subitems = await walk(item.items);
      nodes.push(node);
    }
    return nodes;
  }

  const tree = await walk(outline);
  return { flat, tree };
}

// PDF Open Parameters fragment: pins the page, applies our own tracked zoom
// (the native toolbar — and its zoom controls — is suppressed via toolbar=0,
// since its sidebar toggle lives in an unreachable nested chrome-extension://
// context we can't fix, so we replace the whole thing with our own Contents
// drawer + zoom buttons).
function pdfViewerFragment(page: number, zoom: number): string {
  return `#page=${page}&zoom=${zoom}&toolbar=0`;
}

// Reassigning `.src` on an already-loaded PDF iframe does NOT reliably
// re-navigate Chromium's built-in viewer — confirmed empirically: a freshly
// created iframe honors `#page=N` immediately, but changing `.src` on a live
// one silently no-ops. So every navigation (page or zoom change) replaces
// the iframe element outright instead of reassigning its src.
function reloadPdfIframe(page: number, zoom: number) {
  if (!currentPdfIframe || !currentPdfBlobUrl) return;
  const container = currentPdfIframe.parentElement;
  if (!container) return;
  const iframe = document.createElement('iframe');
  iframe.className = 'pdf-native-iframe';
  iframe.title = currentPdfIframe.title;
  iframe.src = `${currentPdfBlobUrl}${pdfViewerFragment(page, zoom)}`;
  container.replaceChild(iframe, currentPdfIframe);
  currentPdfIframe = iframe;
}

// Jumps the native viewer to a given 1-based page. Also updates
// progress/bookmark state, since this is the only moment we actually know
// what page the reader is on.
function navigateToPdfPage(page: number) {
  if(studyPdf && Number.isFinite(page)){studyPdf.go(page);return;}
  if (!currentPdfIframe || !currentPdfBlobUrl || !currentBookRecord || !Number.isFinite(page)) return;
  const clamped = pdfTotalPages > 0 ? Math.min(Math.max(1, page), pdfTotalPages) : Math.max(1, page);
  currentPdfPage = clamped;
  reloadPdfIframe(clamped, currentPdfZoom);
  updatePdfProgressUi(currentBookRecord, true);
}

// Zoom range mirrors common PDF viewers (50%–300%, 10% steps). Reloads the
// iframe at the current page so zoom and page position stay in sync.
function setPdfZoom(zoom: number) {
  if(studyPdf){studyPdf.zoom(zoom);return;}
  if (!currentPdfIframe) return;
  currentPdfZoom = Math.min(300, Math.max(50, zoom));
  el.pdfZoomValue.textContent = `${currentPdfZoom}%`;
  reloadPdfIframe(currentPdfPage, currentPdfZoom);
}

// flatToc is built in document order by pdfOutlineToToc's depth-first walk,
// so the last entry at or before the current page is a reasonable "which
// section am I in" guess — same idea as epub's updateChapterFromCfi.
function pdfChapterLabelForPage(page: number): string {
  // Default covers pages before the first outline entry (e.g. a cover or
  // title page that isn't itself bookmarked) — only overwritten below once
  // an entry at or before `page` is actually found.
  let label = `Page ${page}`;
  if (!pdfHasOutline) return label;
  for (const t of flatToc) {
    const m = /^pdf-page-(\d+)$/.exec(t.href);
    if (!m) continue;
    if (parseInt(m[1], 10) <= page) label = t.label; else break;
  }
  return label;
}

// The study viewer also calls this on page changes during normal scrolling.
function updatePdfProgressUi(record: BookRecord, persist = false) {
  // With the last page open the book has been read, whichever side the reader is on.
  const page = bookPdf && bookPdf.reached >= pdfTotalPages ? pdfTotalPages : currentPdfPage;
  const pct = pdfTotalPages > 1 ? (page - 1) / (pdfTotalPages - 1) : 0;
  currentChapterLabel = pdfHasOutline ? pdfChapterLabelForPage(currentPdfPage) : record.title;
  el.progressChapter.textContent = currentChapterLabel;
  syncReaderChapterTitle();
  el.progressRemaining.textContent = pdfTotalPages ? `Page ${bookPdf?.label ?? currentPdfPage}/${pdfTotalPages}` : '';
  el.progressPercent.textContent = `${Math.round(pct * 100)}%`;
  el.progressFill.style.width = `${pct * 100}%`;

  const pseudoCfi = `pdf-page-${currentPdfPage}`;
  currentLocationCfi = pseudoCfi;
  refreshBookmarkButton();

  if (persist) {
    record.progress = pct;
    record.lastCfi = pseudoCfi;
    persistLibrary();
  }
}

// Extracts and caches one PDF page's text — used for both the chat passage
// and bookmark previews. Cached because chat re-derives its passage fresh on
// every send (see currentChatPassage) and re-parsing the same page each time
// would be wasteful.
async function getPdfPageText(pageNum: number): Promise<string> {
  const cached = pdfPageTextCache.get(pageNum);
  if (cached !== undefined) return cached;
  if (!currentPdfDoc) return '';
  try {
    const page = await currentPdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    const text = content.items.map((it: any) => it.str || '').join(' ').replace(/\s+/g, ' ').trim();
    pdfPageTextCache.set(pageNum, text);
    return text;
  } catch (err) {
    console.warn('PDF page text extraction failed:', err);
    return '';
  }
}



async function openTextReader(record: BookRecord, buffer: ArrayBuffer, htmlSnapshot?: string) {
  const container = document.createElement('div');
  container.className = 'text-reader-container';
  container.id = 'text-container';
  el.viewer.appendChild(container);
  currentTextElement = container;

  const rawText = new TextDecoder('utf-8').decode(buffer);
  const fmt = record.format || getBookFormat(record);

  currentTextRaw = rawText;

  let renderedHtml = '';
  if (fmt === 'html') {
    const sourceHtml = htmlSnapshot ?? new DOMParser().parseFromString(rawText, 'text/html').body.innerHTML;
    renderedHtml = sanitizeHtmlSnapshot(sourceHtml);
  } else if (fmt === 'md') {
    renderedHtml = marked.parse(rawText) as string;
  } else {
    const paragraphs = rawText.split(/\n\s*\n/);
    renderedHtml = paragraphs
      .map(p => `<p>${escapeHtml(p.trim())}</p>`)
      .join('');
  }

  // Markdown rendering can reintroduce HTML after the importer cleaned the source.
  container.innerHTML = fmt === 'html' ? renderedHtml : record.sourceUrl ? DOMPurify.sanitize(renderedHtml, {
    FORBID_TAGS: ['style','form','input','button','iframe','object','embed'],
    FORBID_ATTR: ['style'],
  }) : renderedHtml;
  paintTextHighlights();
  const article=!!record.sourceUrl&&fmt==='md';
  if(article){
    styleArticle(container,record.author);
    el.viewer.style.setProperty('--article-progress',String(record.progress));
  }
  // Frame + syntax-colour code blocks (async; never changes the text itself).
  void enhanceCodeBlocks(container);

  flatToc = [];
  const tocTree: TocTreeNode[] = [];
  // Stack of open ancestors by heading level, so e.g. an h3 nests under the
  // nearest preceding h2 (which nests under the nearest preceding h1) —
  // headings carry their own section/subsection structure for free.
  const openAncestors: { level: number; node: TocTreeNode }[] = [];
  const headings = container.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4');
  headings.forEach((h, idx) => {
    const id = `heading-${idx}`;
    h.id = id;
    const label = h.textContent || `Section ${idx + 1}`;
    flatToc.push({ href: id, label });
    const level = parseInt(h.tagName[1], 10);
    const node: TocTreeNode = { href: id, label };
    while (openAncestors.length && openAncestors[openAncestors.length - 1].level >= level) {
      openAncestors.pop();
    }
    if (openAncestors.length) {
      const parent = openAncestors[openAncestors.length - 1].node;
      (parent.subitems ??= []).push(node);
    } else {
      tocTree.push(node);
    }
    openAncestors.push({ level, node });
  });
  renderTocTree(tocTree);

  // Seed the bookmark-tracking location from the saved position immediately
  // — otherwise the bookmark button/state stay unset until the first scroll
  // event fires, which never happens if the reader opens already at the top.
  currentLocationCfi = record.lastCfi?.startsWith('scroll-') ? record.lastCfi : `scroll-${record.progress.toFixed(4)}`;
  refreshBookmarkButton();

  if (record.progress > 0) {
    setTimeout(() => {
      if (currentTextElement === container) setTextPosition(record.progress);
    }, 100);
  }

  // Reaching the end of a saved article marks it as read, unless it was
  // opened there or only flicked through.
  const openedAt = Date.now(), openedAtEnd = record.progress >= 0.995;
  let endTimer = 0;
  const watchForEnd = (pct: number) => {
    window.clearTimeout(endTimer);
    if (!record.sourceUrl || openedAtEnd || record.finishedAt || pct < 0.995) return;
    endTimer = window.setTimeout(() => {
      if (currentTextElement !== container || record.finishedAt || !library.includes(record)) return;
      toggleBookFinished(record);
    }, Math.max(1500, 20_000 - (Date.now() - openedAt)));
  };
  container.addEventListener('scroll', () => {
    const pct = textPosition();
    if (pct === null || (bookStage && (!bookTextReady || container.clientWidth !== bookTextWidth))) return;
    if (bookStage) bookTextAnchor = flat(() => firstTextOnPage(container));
    record.progress = pct;
    watchForEnd(pct);
    if(article)el.viewer.style.setProperty('--article-progress',String(pct));
    const pseudoCfi = `scroll-${pct.toFixed(4)}`;
    record.lastCfi = pseudoCfi;
    // Bookmarks have no EPUB CFI to anchor to in plain text, so they reuse
    // this same scroll-percentage encoding — keep the module-level "current
    // location" in sync so toggleBookmark()/refreshBookmarkButton() work here
    // exactly like they do for epub's relocated-driven currentLocationCfi.
    currentLocationCfi = pseudoCfi;
    refreshBookmarkButton();

    el.progressPercent.textContent = `${Math.round(pct * 100)}%`;
    el.progressFill.style.width = `${pct * 100}%`;
    persistLibrary();
    bookStage?.refresh();
  });
  if (bookStage) {
    // Pictures change where the pages break as they arrive.
    container.addEventListener('load', () => layoutBookText(), true);
    void document.fonts.ready.then(() => { if (currentTextElement === container) layoutBookText(); });
    bindBookGestures(container);
  }
}

async function openEpubReader(record: BookRecord, buffer: ArrayBuffer) {
  currentBook = ePub(buffer as any);

  let flow = 'paginated';
  let spread = 'none';
  if (settings.layout === 'spread' || bookStage) { spread = 'auto'; }
  else if (settings.layout === 'scroll') { flow = 'scrolled'; }

  currentRendition = currentBook.renderTo('viewer', {
    width: '100%',
    height: '100%',
    spread: spread,
    manager: 'continuous',
    flow: flow,
    allowScriptedContent: false,
    // The space around the text is the page margin of the book.
    ...(bookStage ? { gap: bookStage.gap, minSpreadWidth: MIN_SPREAD_WIDTH } : {}),
  } as any);
  if (bookStage) {
    // Every chapter fills whole openings, so left pages stay on the left. The
    // continuous manager resets this option, hence setting it on the manager.
    currentRendition.on('started', () => {
      const manager = (currentRendition as any)?.manager;
      if (manager?.viewSettings) manager.viewSettings.forceEvenPages = true;
    });
  }

  currentRendition.on('relocated', (loc: Location) => {
    currentLocationCfi = loc.start.cfi;
    if (performance.now() - lastReflowAt > 700) reflowAnchor = null;   // the reader moved
    updateChapterFromCfi(loc.start.href);
    updateProgress();
    refreshBookmarkButton();
    if (currentBookRecord) {
      currentBookRecord.lastCfi = loc.start.cfi;
      currentBookRecord.updatedAt = Date.now();
      const cb = currentBook;
      if (cb && cb.locations && (cb.locations as any).total) {
        currentBookRecord.progress = cb.locations.percentageFromCfi(loc.start.cfi);
      }
      persistLibrary();
    }
    const newKey = sectionKeyFromHref(loc.start.href);
    if (newKey !== currentSectionKey) {
      currentSectionKey = newKey;
      refreshCacheButtonForCurrentSection();
    }
  });

  currentRendition.on('relocated', () => hideSelectionPopover());
  currentRendition.on('relocated', () => bookStage?.refresh());
  currentRendition.hooks.content.register((contents: any) => {
    const doc: Document = contents.document;
    injectReaderFonts(doc);
    injectHelixFont(doc);
    watchReaderSelection(doc, contents);
    doc.addEventListener('scroll', hideAllPopovers, true);
    doc.addEventListener('pointerdown', hideAllPopovers);
    doc.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideAllPopovers();
      }
    }, true);

    // Vim nav keys don't bubble out of the iframe to the document-level
    // keyup listener, so once a click has moved focus into the page content
    // (e.g. to select a word for lookup) hjkl/gg/G would silently stop
    // working without this mirror.
    doc.addEventListener('keyup', (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as Element)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'h' || e.key === 'k') vimPageNav('prev');
      else if (e.key === 'j' || e.key === 'l') vimPageNav('next');
      else if (e.key === 'g') {
        const now = Date.now();
        if (now - lastGKeydownAt < GG_CHORD_WINDOW_MS) {
          lastGKeydownAt = 0;
          vimGoToStart();
        } else {
          lastGKeydownAt = now;
        }
      } else if (e.key === 'G') {
        lastGKeydownAt = 0;
        vimGoToEnd();
      }
    });

    doc.addEventListener('click', (e: MouseEvent) => {
      const a = (e.target as Element).closest('a');
      if (a && a.getAttribute('href')) {
        const href = a.getAttribute('href');
        if (href && (href.startsWith('#') || a.getAttribute('epub:type') === 'noteref' || a.textContent?.match(/^[\d\*\[\]]+$/))) {
          e.preventDefault();
          e.stopPropagation();
          const frame = bookStage && doc.defaultView?.frameElement?.getBoundingClientRect();
          const at = frame ? onScreen(frame.left + e.clientX, frame.top + e.clientY) : { x: e.clientX, y: e.clientY };
          showFootnote(href, at.x, at.y);
        }
      }
    }, true);

    if (bookStage) { bindBookGestures(doc); clearWhitePaint(doc); }
    installFocusTracker(contents.document, contents.window?.frameElement ?? null);
    for (const event of ['pointerdown', 'keydown', 'scroll']) {
      contents.document.addEventListener(event, readerInput, { capture: true, passive: true });
    }

    // Underline any saved-vocab words on the freshly-loaded section. The
    // overlay is body-relative so paginated column turns within the
    // section keep the markers aligned automatically.
    renderVocabHighlightsForDoc(contents.document);
  });

  // KOReader sends a fraction for reflowable books. Resolve it before
  // displaying page one, which would overwrite the imported position.
  let target = record.lastCfi || undefined;
  const opening = currentBook;
  if (!target && record.progress > 0 && opening) {
    try {
      await opening.ready;
      const locations = opening.locations;
      const cached = localStorage.getItem(KEY_LOCATIONS(record.id));
      if (cached) locations.load(cached);
      else {
        await locations.generate(1600);
        try { localStorage.setItem(KEY_LOCATIONS(record.id), locations.save()); } catch {}
      }
      target = locations.cfiFromPercentage(Math.min(1, record.progress)) || undefined;
    } catch (err) { console.warn('Could not restore percentage', err); }
    if (opening !== currentBook || !currentRendition) return;
  }
  await currentRendition.display(target);

  currentBook.loaded.navigation.then((nav) => {
    flatToc = [];
    flatTocFromNav(nav.toc);
    renderTocTree(nav.toc);
  });

  currentBook.ready.then(async () => {
    const book = currentBook;
    if (!book) return;
    const cached = localStorage.getItem(KEY_LOCATIONS(record.id));
    if (cached) {
      try {
        (book.locations as any).load(cached);
        updateProgress();
        bookStage?.refresh();
        return;
      } catch (err) {
        console.warn('Cached locations failed to load, regenerating:', err);
      }
    }
    try {
      await book.locations.generate(1600);
      const serialized = (book.locations as any).save?.();
      if (typeof serialized === 'string') {
        localStorage.setItem(KEY_LOCATIONS(record.id), serialized);
      }
    } catch (err) {
      console.warn('locations.generate failed:', err);
    }
    updateProgress();
    bookStage?.refresh();
  });
}

function mountHtmlModeButton(record: BookRecord, buffer: ArrayBuffer, mode: HtmlDocumentMode) {
  const right = document.querySelector<HTMLElement>('.topbar-right');
  if (!right) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'html-reader-mode-btn';
  button.textContent = mode === 'interactive' ? 'Preparing read view…' : 'Interactive view';
  button.disabled = mode === 'interactive';
  button.setAttribute('aria-label', mode === 'interactive' ? 'Switch to clean reading view' : 'Switch to interactive HTML view');
  button.onclick = () => {
    const next: HtmlDocumentMode = mode === 'interactive' ? 'reading' : 'interactive';
    void openReader(record, buffer.slice(0), next, htmlSnapshotForCurrent || undefined, 'html');
  };
  right.prepend(button);
  htmlModeButton = button;
}

async function openHtmlInteractiveReader(buffer: ArrayBuffer) {
  const frame = document.createElement('iframe');
  frame.className = 'html-document-frame';
  frame.title = currentBookRecord?.title || 'Interactive HTML document';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = sandboxedHtmlDocument(new TextDecoder('utf-8').decode(buffer));
  htmlMessageHandler = event => {
    if (event.source !== frame.contentWindow || !event.data || event.data.type !== 'read-html-snapshot') return;
    if (typeof event.data.html !== 'string' || event.data.html.length > 8_000_000) return;
    htmlSnapshotForCurrent = sanitizeHtmlSnapshot(event.data.html);
    if (htmlModeButton) {
      htmlModeButton.textContent = 'Read view';
      htmlModeButton.disabled = false;
    }
  };
  window.addEventListener('message', htmlMessageHandler);
  el.viewer.appendChild(frame);
}

async function openReader(record: BookRecord, buffer: ArrayBuffer, requestedHtmlMode: HtmlDocumentMode = 'interactive', htmlSnapshot?: string, contentFormat?: BookFormat) {
  cleanupCurrentReader();

  currentBookRecord = record;
  record.lastOpenedAt = Date.now();     // "recently opened" ordering on the library screen
  persistLibrary();
  refreshReadButton();
  activeFormat = contentFormat || record.format || getBookFormat(record);
  if (activeFormat === 'html') {
    htmlSnapshotForCurrent = htmlSnapshot || null;
    document.documentElement.dataset.htmlMode = requestedHtmlMode;
  }
  currentMarks = load<BookMarks>(KEY_MARKS(record.id), { bookmarks: [], highlights: [] });
  currentVocab = loadVocab(record.id);

  // Drive CSS selectors (viewer overflow, padding, etc.) per format.
  document.documentElement.dataset.format = activeFormat;

  // Switch to the reader screen BEFORE the format-specific opener calls
  // `rendition.display()`. Otherwise .reader-screen is still `display:none`
  // (which we do to hide the library), .viewer has zero dimensions, and
  // epub.js paginates the first section against 0-width columns. The
  // subsequent ResizeObserver-triggered redisplay then re-lays out on the
  // real dims — which is exactly the flicker on every book open. Doing it
  // in this order means .viewer is measurable before display() runs.
  el.bookTitle.textContent = record.title;
  if (el.readerChapterTitle) el.readerChapterTitle.textContent = '';
  el.openOriginalBtn.hidden = !record.sourceUrl || isPasted(record.sourceUrl);
  // URL-saved articles and locally imported HTML lessons both have a synced
  // EPUB contentKey that KOReader can queue. Local HTML has no sourceUrl, so
  // keep the queue action available based on its original format instead.
  $('send-kindle').hidden = !record.sourceUrl && record.sourceFormat !== 'html';
  $('share-article').hidden = !record.sourceUrl || isPasted(record.sourceUrl);
  $('article-ai').hidden = !record.sourceUrl;
  $('save-news-preview').hidden = newsPreview?.record !== record;
  goToScreen('reader');
  resetReflowTracking();
  // Covers the case where this book opens before the boot-time LLM probe
  // resolves. For PDF this also correctly hides it pending currentPdfDoc
  // (still null from cleanup at this point) — openPdfReader re-checks once
  // its parse resolves.
  refreshChatButtonVisibility();
  // One layout tick so .viewer's box picks up the display change before
  // renderTo() reads its dimensions.
  await new Promise<void>(r => requestAnimationFrame(() => r()));

  const wantsBook = activeFormat === 'epub' ? settings.layout === 'book'
    : activeFormat !== 'pdf' && settings.textLayout === 'book';
  if (wantsBook) { bookStage = openBookStage(); openInk(record.id); }

  if (activeFormat === 'html') {
    mountHtmlModeButton(record, buffer.slice(0), requestedHtmlMode);
    if (requestedHtmlMode === 'interactive') await openHtmlInteractiveReader(buffer);
    else await openTextReader(record, buffer, htmlSnapshot || undefined);
  } else if (activeFormat === 'pdf') {
    await openPdfReader(record, buffer);
  } else if (activeFormat === 'txt' || activeFormat === 'md') {
    await openTextReader(record, buffer);
  } else {
    await openEpubReader(record, buffer);
  }

  applyReaderSettings();
  refreshBookmarkButton();

  reapplyHighlights();
  startChromeAutoHide();
  updateStatsUI();
  if (currentBookRecord === record && library.includes(record)) journalActivity?.start(record.id);
  // Start after rendering so Tiny Voca can prepare while the reader settles.
  if (activeFormat !== 'html' || requestedHtmlMode === 'reading') warmReaderVoice();
}

function flatTocFromNav(items: NavItem[]) {
  for (const it of items) {
    flatToc.push({ href: it.href, label: it.label.trim() });
    if (it.subitems && it.subitems.length) flatTocFromNav(it.subitems);
  }
}

function syncReaderChapterTitle() {
  if (!el.readerChapterTitle) return;
  const title = currentBookRecord?.title || '';
  el.readerChapterTitle.textContent = currentChapterLabel && currentChapterLabel !== title
    ? currentChapterLabel
    : '';
}

function updateChapterFromCfi(href: string) {
  const clean = href.split('#')[0];
  const match = flatToc.find(t => t.href.split('#')[0] === clean) || flatToc[0];
  currentChapterLabel = match?.label || '';
  el.progressChapter.textContent = currentChapterLabel;
  syncReaderChapterTitle();

  document.querySelectorAll<HTMLAnchorElement>('#toc-list .toc-item').forEach(a => {
    a.classList.toggle('current', a.dataset.href?.split('#')[0] === clean);
  });
}

function updateProgress() {
  if (!currentRendition || !currentBook) return;
  const loc = currentRendition.currentLocation() as any;
  if (!loc || !loc.start) return;
  const pct = currentBook.locations.percentageFromCfi(loc.start.cfi);
  if (!Number.isFinite(pct)) return;
  el.progressFill.style.width = `${pct * 100}%`;
  el.progressThumb.style.left = `${pct * 100}%`;
  el.progressPercent.textContent = `${Math.round(pct * 100)}%`;

  const total = (currentBook.locations as any).length?.() ?? 0;
  const current = (currentBook.locations as any).locationFromCfi(loc.start.cfi) ?? 0;
  if (total > 0) {
    const remainingLocations = total - current;
    const remainingMin = Math.max(1, Math.round(remainingLocations * 0.35));
    el.progressRemaining.textContent = `${remainingMin} min left`;
  } else {
    el.progressRemaining.textContent = '';
  }
}

/* ============================================================
   TOC / Bookmarks / Highlights drawer
   ============================================================ */
// Bookmarks/highlights normally jump via an EPUB CFI (currentRendition.display).
// Text/md has no CFI, so its entries carry a `scroll-<pct>` pseudo-cfi instead
// (same encoding openTextReader's scroll handler writes into lastCfi) — this
// routes to whichever navigation the format actually has.
function navigateToCfi(cfi: string) {
  if (cfi.startsWith('koreader:')) { toast('Exact highlight location is available in KOReader'); return; }
  if (cfi.startsWith('scroll-') && currentTextElement) {
    const pct = parseFloat(cfi.slice('scroll-'.length));
    if (!Number.isNaN(pct)) {
      setTextPosition(pct);
    }
    return;
  }
  if (cfi.startsWith('pdf-page-')) {
    const page = parseInt(cfi.slice('pdf-page-'.length), 10);
    if (!Number.isNaN(page)) navigateToPdfPage(page);
    return;
  }
  currentRendition?.display(cfi);
}

function renderBookmarksList() {
  el.bookmarksList.innerHTML = '';
  if (currentMarks.bookmarks.length === 0) {
    el.bookmarksList.innerHTML = '<div class="mark-empty">No bookmarks yet.<br>Tap the ribbon icon while reading.</div>';
    return;
  }
  for (const b of currentMarks.bookmarks) {
    const li = document.createElement('li');
    li.className = 'mark-item';
    li.innerHTML = `
      <div class="mark-preview">${escapeHtml(b.text || '(no preview)')}</div>
      <div class="mark-chapter">${escapeHtml(b.chapter)}</div>
    `;
    li.addEventListener('click', () => { navigateToCfi(b.cfi); closeDrawers(); });
    el.bookmarksList.appendChild(li);
  }
}

function renderHighlightsList() {
  el.highlightsList.innerHTML = '';
  if (currentMarks.highlights.length === 0) {
    el.highlightsList.innerHTML = '<div class="mark-empty">No highlights yet.<br>Select text while reading.</div>';
    return;
  }
  const colorHex: Record<HighlightColor, string> = {
    yellow: '#fde68a', green: '#bbf7d0', blue: '#bfdbfe', pink: '#fbcfe8',
  };
  for (const h of currentMarks.highlights) {
    const li = document.createElement('li');
    li.className = 'mark-item';
    li.innerHTML = `
      <span class="mark-color" style="background:${colorHex[h.color]}"></span>
      <div class="mark-preview" style="padding-left:0.75rem">${escapeHtml(h.text)}</div>
      <div class="mark-chapter" style="padding-left:0.75rem">${escapeHtml(h.chapter)}</div>
    `;
    li.addEventListener('click', () => { navigateToCfi(h.cfi); closeDrawers(); });
    el.highlightsList.appendChild(li);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!));
}

// Local-LLM replies routinely come back with markdown formatting (**bold**
// labels, numbered lists) rather than plain prose — render it instead of
// dumping asterisks/numbers as literal text. Sanitized because it's model
// output, not something we've reviewed; same defense-in-depth as the
// readability-extracted article HTML elsewhere in this file.
function renderAiMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false }) as string);
}

/* ============================================================
   Drawer open/close + tab switching
   ============================================================ */
// closeDrawers() defers `hidden = true` to let the CSS close transition play.
// Reopening before that timer fires must cancel it — otherwise the stale
// timeout still lands after the reopen and force-hides the drawer again
// (`[hidden]` beats the `open` class), so it flashes open then vanishes.
const drawerHideTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function openDrawer(which: 'toc' | 'typography', tab?: DrawerTab) {
  closeDrawers();
  const target = which === 'toc' ? el.tocDrawer : el.typographyDrawer;
  const pending = drawerHideTimers.get(target);
  if (pending != null) {
    clearTimeout(pending);
    drawerHideTimers.delete(target);
  }
  target.hidden = false;
  // Force a synchronous layout flush between un-hiding and adding `open` so
  // the browser registers the closed (translateX) position before the class
  // change, letting the CSS transition actually play. Avoids requestAnimationFrame
  // here on purpose — rAF can be throttled/delayed by the browser (observed
  // firsthand: it can stall indefinitely on a nominally-active tab), which
  // would leave the drawer stuck at `hidden: false` but never `open` — visible
  // in the DOM yet still translated off-screen.
  void target.offsetHeight;
  target.classList.add('open');
  if (which === 'toc') {
    switchTab(tab || 'toc');
  } else {
    refreshTypographyUI();
  }
}

type DrawerTab = 'toc' | 'bookmarks' | 'highlights' | 'vocab';

function closeDrawers() {
  [el.tocDrawer, el.typographyDrawer].forEach(d => {
    if (!d.classList.contains('open')) return;
    d.classList.remove('open');
    const timer = setTimeout(() => { d.hidden = true; drawerHideTimers.delete(d); }, 260);
    drawerHideTimers.set(d, timer);
  });
}

function switchTab(tab: DrawerTab) {
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  el.tocList.hidden = tab !== 'toc';
  el.bookmarksList.hidden = tab !== 'bookmarks';
  el.highlightsList.hidden = tab !== 'highlights';
  el.vocabPanel.hidden = tab !== 'vocab';
  if (tab === 'bookmarks') renderBookmarksList();
  if (tab === 'highlights') renderHighlightsList();
  if (tab === 'vocab') renderVocabList();
}

/* ============================================================
   Bookmarks
   ============================================================ */
function toggleBookmark() {
  // No `!currentRendition` gate: text/md tracks a scroll-percentage pseudo-cfi,
  // and PDF tracks a page-number pseudo-cfi (see updatePdfProgressUi), into
  // this same variable — so this works unmodified for all three formats.
  if (!currentBookRecord || !currentLocationCfi) return;
  const cfi = currentLocationCfi;
  const idx = currentMarks.bookmarks.findIndex(b => b.cfi === cfi);
  if (idx >= 0) {
    currentMarks.bookmarks.splice(idx, 1);
    toast('Bookmark removed');
  } else {
    const preview = getVisiblePreviewText();
    currentMarks.bookmarks.push({
      cfi, text: preview, chapter: currentChapterLabel, createdAt: Date.now(),
    });
    toast('Bookmarked');
  }
  save(KEY_MARKS(currentBookRecord.id), currentMarks);
  refreshBookmarkButton();
}

function refreshBookmarkButton() {
  studyPdf?.bookmarksChanged();
  const active = currentLocationCfi != null && currentMarks.bookmarks.some(b => b.cfi === currentLocationCfi);
  el.bookmarkBtn.classList.toggle('active', active);
}

function getVisiblePreviewText(): string {
  try {
    if (activeFormat === 'pdf') {
      // Synchronous by necessity (called from the bookmark click handler) —
      // use whatever's already cached from a chat lookup on this page, or
      // fall back to a page-number label and let the cache fill in later.
      const cached = pdfPageTextCache.get(currentPdfPage);
      if (cached) return cached.slice(0, 160);
      void getPdfPageText(currentPdfPage);
      return `Page ${currentPdfPage}`;
    }

    if (currentTextElement) {
      // Grab the first block element actually within the container's visible
      // viewport, rather than just the top of the whole (possibly huge)
      // document — mirrors "what's on screen right now" like the epub branch.
      const containerRect = currentTextElement.getBoundingClientRect();
      const blocks = currentTextElement.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote');
      for (const node of blocks) {
        const r = node.getBoundingClientRect();
        if (r.bottom > containerRect.top && r.top < containerRect.bottom && r.right > containerRect.left && r.left < containerRect.right) {
          const text = (node.textContent || '').trim().replace(/\s+/g, ' ');
          if (text) return text.slice(0, 160);
        }
      }
      return '';
    }

    const iframes = el.viewer.querySelectorAll('iframe');
    for (const f of iframes) {
      const doc = (f as HTMLIFrameElement).contentDocument;
      if (!doc) continue;
      const text = (doc.body?.innerText || '').trim().replace(/\s+/g, ' ');
      if (text) return text.slice(0, 160);
    }
  } catch { /* cross-origin edge */ }
  return '';
}

/* ============================================================
   Focus tracker — hover-highlight word / sentence under cursor,
   click to persist as a highlight in the last-used color.
   ============================================================ */
const WORD_CHAR = /[\p{L}\p{N}'’\-]/u;

// `frameEl` is the iframe hosting `doc` for epub content, or null when `doc`
// is the top-level document (the text/md reader, which renders straight into
// the main page — no iframe to translate coordinates out of). That single
// flag is also what tells the tracker whether it needs to scope itself to a
// sub-region: an epub iframe document IS the book, entirely, but the main
// document also hosts the library screen and reader chrome, so on the main
// document the tracker only engages inside the live text/md container.
function installFocusTracker(doc: Document, frameEl: HTMLIFrameElement | null) {
  if (!doc.body) return;
  const isMainDoc = frameEl === null;
  const inScope = (target: EventTarget | null): boolean => {
    if (!isMainDoc) return true;
    return !!currentTextElement && !!target && currentTextElement.contains(target as Node);
  };

  const overlay = doc.createElement('div');
  overlay.setAttribute('data-focus-overlay', '');
  const rgb = accentRgbTuple();
  overlay.style.cssText = [
    'position:absolute',
    'pointer-events:none',
    `background:rgba(${rgb}, 0.18)`,
    'border-radius:3px',
    'opacity:0',
    'z-index:2147483000',
    'transition:opacity 120ms ease',
    'will-change:transform,width,height',
    'left:0',
    'top:0',
    'mix-blend-mode:multiply',
  ].join(';');
  doc.body.appendChild(overlay);

  const hide = () => { overlay.style.opacity = '0'; };

  const getRangeAtPoint = (x: number, y: number, mode: FocusTracker): Range | null => {
    if (mode === 'off') return null;
    let range: Range | null = null;
    if ((doc as any).caretRangeFromPoint) {
      range = (doc as any).caretRangeFromPoint(x, y);
    } else if ((doc as any).caretPositionFromPoint) {
      const pos = (doc as any).caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode) {
        range = doc.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    }
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return null;

    const text = range.startContainer.textContent || '';
    const at = range.startOffset;
    let start = at, end = at;

    if (mode === 'word') {
      while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
      while (end < text.length && WORD_CHAR.test(text[end])) end++;
    } else {
      // sentence: back to previous terminator, forward to next
      while (start > 0 && !/[.!?\n]/.test(text[start - 1])) start--;
      while (end < text.length && !/[.!?\n]/.test(text[end])) end++;
      if (end < text.length) end++;
      // trim leading whitespace
      while (start < end && /\s/.test(text[start])) start++;
    }

    if (end - start < 1) return null;
    const r = doc.createRange();
    r.setStart(range.startContainer, start);
    r.setEnd(range.startContainer, end);
    return r;
  };

  let rafId = 0;
  let lastEvent: MouseEvent | null = null;

  const paint = () => {
    rafId = 0;
    if (!lastEvent) return;
    if (settings.focusTracker === 'off' || !inScope(lastEvent.target)) { hide(); return; }
    const range = getRangeAtPoint(lastEvent.clientX, lastEvent.clientY, settings.focusTracker);
    if (!range) { hide(); return; }
    const rect = frameEl ? range.getBoundingClientRect() : seenRect(range);
    if (!rect.width || !rect.height) { hide(); return; }
    const sx = doc.defaultView?.scrollX || 0;
    const sy = doc.defaultView?.scrollY || 0;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    overlay.style.transform = `translate(${rect.left + sx}px, ${rect.top + sy}px)`;
    overlay.style.opacity = '1';
    (overlay as any)._activeRange = range;
  };

  doc.addEventListener('mousemove', (e: MouseEvent) => {
    if (settings.focusTracker === 'off' || !inScope(e.target)) { hide(); return; }
    lastEvent = e;
    if (!rafId) rafId = requestAnimationFrame(paint);
  });
  doc.addEventListener('mouseleave', hide);
  doc.body.addEventListener('mouseleave', hide);

  // Drive the reading ruler from inside the iframe: translate the cursor's
  // iframe-local Y into the main viewport so the fixed band lines up with the
  // text the pointer is over. Separate from the focus tracker above — the
  // ruler runs independently of it. Main-document case (text/md) doesn't need
  // this: wire() already installs a plain document-level mousemove listener
  // for the ruler, and there's no iframe offset to translate out of.
  if (frameEl) {
    doc.addEventListener('mousemove', (e: MouseEvent) => {
      if (!settings.readingRuler) return;
      const frame = frameEl.getBoundingClientRect();
      moveRuler(onScreen(frame.left + e.clientX, frame.top + e.clientY).y);
    });
    doc.addEventListener('mouseleave', () => {
      if (settings.readingRuler) el.readingRuler.style.opacity = '0';
    });
  }

  // Track drag distance so that a drag-to-select never gets misread as a
  // click-to-highlight-the-word-under-cursor. Any pointer travel of more
  // than a few pixels between mousedown and mouseup counts as a drag.
  let downX = 0, downY = 0, isDragging = false;
  doc.addEventListener('mousedown', (e: MouseEvent) => {
    downX = e.clientX; downY = e.clientY; isDragging = false;
  }, true);
  doc.addEventListener('mousemove', (e: MouseEvent) => {
    if (!isDragging && (Math.abs(e.clientX - downX) > 4 || Math.abs(e.clientY - downY) > 4)) {
      isDragging = true;
    }
  }, true);

  // Click behavior depends on state:
  //   - Link / footnote → let epub.js handle it (return early)
  //   - Drag-select in progress → let the selection popover handle it
  //   - TTS on → jump playback to the clicked word (the user has an audible
  //     cursor and wants to move it)
  //   - Otherwise → let the click through. The focus tracker is a passive
  //     read-along guide; a single click no longer auto-saves a highlight
  //     (use drag-select → the highlight popover to save one deliberately).
  doc.addEventListener('click', (e: MouseEvent) => {
    if (!inScope(e.target)) return;
    if ((e.target as Element).closest('a')) return;
    if (isDragging) return;
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

    // TTS click-to-jump. We need a word range to jump to — prefer the
    // currently-hovered focus range (if focus tracker is on), fall back to
    // computing one at the click point in 'word' mode.
    if (isTtsOn()) {
      const jumpRange = (overlay as any)._activeRange as Range | undefined
        ?? getRangeAtPoint(e.clientX, e.clientY, 'word');
      if (!jumpRange) return;

      // Ensure focusWords is populated for THIS iframe. Page turns can
      // leave focusIframeDoc stale between here and the last speakNextChunk.
      if (focusIframeDoc !== doc) collectFocusWords();

      const idx = findWordIdxAt(jumpRange.startContainer, jumpRange.startOffset);
      if (idx < 0) return;
      jumpTtsToWordIdx(idx);
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
}

/* ============================================================
   Highlights (selection popover)
   ============================================================ */
let pendingSelectionCfi: string | null = null;
let pendingSelectionText = '';
type DictionaryMode = 'on-demand' | 'quick' | 'automatic' | 'off';
const DICTIONARY_MODE_KEY = 'read.web.dictionaryMode';
// Use the primary input so resizing a desktop window doesn't enable tap lookup.
// Only an explicit settings change writes the preference.
const defaultDictionaryMode = matchMedia('(pointer: coarse)').matches ? 'quick' : 'on-demand';
const savedDictionaryMode = load<string>(DICTIONARY_MODE_KEY, defaultDictionaryMode);
let dictionaryMode: DictionaryMode = savedDictionaryMode === 'on-demand' || savedDictionaryMode === 'quick'
  || savedDictionaryMode === 'automatic' || savedDictionaryMode === 'off'
  ? savedDictionaryMode : defaultDictionaryMode;
let selectionAnchor = { x: 0, y: 0 };

function dictionaryWord(text: string): string {
  const word = text.trim().replace(/^[^a-z]+|[^a-z]+$/gi, '').replace(/’/g, "'");
  return /^[a-z](?:[a-z'-]*[a-z])?$/i.test(word) && word.length <= 64 ? word.toLowerCase() : '';
}

function handleDictionarySelection(x: number, y: number): void {
  selectionAnchor = { x, y };
  hideDictPopover();
  hideFootnotePopover();
  showSelectionPopover(x, y);
  if (dictionaryMode === 'automatic' && dictionaryWord(pendingSelectionText)) {
    void lookupWord(pendingSelectionText, x, y, ++dictionaryLookupId);
  }
}

let dictionaryLookupId = 0;
let dictAbortController: AbortController | null = null;

// Extract the sentence containing a word range — walks the surrounding
// text node back to the previous sentence terminator and forward to the
// next. Used to capture "context" on vocab entries so review cards can
// show the actual passage the word was met in.
//
// Kept intentionally simple: doesn't cross text-node boundaries. If a
// sentence spans nodes (rich formatting), we return whatever fits in one
// node. Better a partial sentence than an incorrect one.
function extractSentenceContext(range: Range): string {
  const container = range.startContainer;
  if (container.nodeType !== Node.TEXT_NODE) return '';
  const text = container.textContent || '';
  const wordStart = Math.max(0, Math.min(range.startOffset, text.length));
  const wordEnd = Math.max(0, Math.min(range.endOffset, text.length));

  // Walk back to sentence start (previous terminator or node start).
  let sentStart = wordStart;
  while (sentStart > 0) {
    const c = text[sentStart - 1];
    if (/[.!?…]/.test(c)) break;
    sentStart--;
  }
  // Skip leading whitespace / quote marks left behind after the boundary.
  while (sentStart < text.length && /[\s"'`«»‹›]/.test(text[sentStart])) sentStart++;

  // Walk forward to sentence end (next terminator inclusive).
  let sentEnd = wordEnd;
  while (sentEnd < text.length) {
    const c = text[sentEnd];
    sentEnd++;
    if (/[.!?…]/.test(c)) break;
  }

  const sentence = text.slice(sentStart, sentEnd).trim().replace(/\s+/g, ' ');
  // Cap length — 300 is a generous couple of lines, longer than that the
  // review card gets crowded.
  return sentence.length > 300 ? sentence.slice(0, 300) + '…' : sentence;
}

// Cache of "the sentence for the last word lookup" — populated by
// onSelected, consumed by lookupWord → saveVocabEntry. Kept module-level
// because the lookup is async and we need the value that was current at
// selection time, not at network-response time.
let pendingSelectionContext = '';

/* ==========================================================================
   Copy for AI — put the passage you're reading on the clipboard, ready to
   paste into Claude (or any chat). Scope, most specific first:
     1. the text you've selected
     2. PDF  -> the current page
     3. Markdown / text / saved article -> the whole document
     4. EPUB -> the whole current chapter
   Output is Markdown (headings, lists and code blocks kept), wrapped in
   <passage> tags under a one-line description of where it came from, with a
   "My question:" line left open to type after pasting.
   ========================================================================== */
let currentTextRaw = '';
let exportTurndown: TurndownService | null = null;

function getExportTurndown(): TurndownService {
  if (!exportTurndown) {
    const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
    addCodeFenceRule(td);
    // Images can't travel through a text paste — keep their alt text as a marker.
    td.addRule('exportImages', {
      filter: 'img',
      replacement: (_content, node) => {
        const alt = ((node as HTMLElement).getAttribute('alt') || '').trim();
        return alt ? '[Image: ' + alt + ']' : '';
      },
    });
    exportTurndown = td;
  }
  return exportTurndown;
}

const EXPORT_STRIP_SELECTOR =
  'script, style, svg, .code-block-head, [data-focus-word], [data-focus-sentence], [data-focus-overlay], [data-vocab-highlights]';

function nodeToMarkdown(root: HTMLElement): string {
  root.querySelectorAll(EXPORT_STRIP_SELECTOR).forEach(n => n.remove());
  try {
    return getExportTurndown().turndown(root.innerHTML).replace(/\n{3,}/g, '\n\n').trim();
  } catch (err) {
    console.warn('markdown export failed, falling back to plain text', err);
    return (root.textContent || '').trim();
  }
}

// The user's current selection as Markdown ('' when there isn't one).
function exportSelectionMarkdown(): string {
  let range: Range | null = null;
  if (currentTextElement) {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && currentTextElement.contains(sel.anchorNode)) {
      range = sel.getRangeAt(0);
    }
  } else {
    const sel = getVisibleIframe()?.contentWindow?.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount) range = sel.getRangeAt(0);
    // The selection can be gone by the time a toolbar button is clicked, but
    // the popover remembers what it was.
    if (!range && !el.selectionPopover.hidden && pendingSelectionCfi && currentRendition) {
      try { range = (currentRendition as any).getRange(pendingSelectionCfi) as Range; } catch { /* ignore */ }
    }
  }
  if (!range || range.collapsed) return '';
  const holder = document.createElement('div');
  holder.appendChild(range.cloneContents());
  return nodeToMarkdown(holder) || range.toString().trim();
}

// The whole section (chapter) the EPUB viewer is showing.
function exportChapterMarkdown(): string {
  const body = getVisibleIframe()?.contentDocument?.body;
  return body ? nodeToMarkdown(body.cloneNode(true) as HTMLElement) : '';
}

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyForAi(): Promise<void> {
  const rec = currentBookRecord;
  if (!rec || (!currentRendition && !currentTextElement && activeFormat !== 'pdf')) {
    toast('Open a book first');
    return;
  }

  let scope = '';
  let body = '';
  const selected = activeFormat === 'pdf' ? '' : exportSelectionMarkdown();
  if (selected) {
    scope = 'selected passage';
    body = selected;
  } else if (activeFormat === 'pdf') {
    scope = 'text of page ' + currentPdfPage;
    body = (await getPdfPageText(currentPdfPage)).trim();
  } else if (currentTextElement) {
    scope = rec.sourceUrl ? 'full article' : 'full document';
    body = currentTextRaw.trim();
  } else {
    scope = 'current chapter';
    body = exportChapterMarkdown();
  }
  if (!body) { toast('Nothing to copy here'); return; }

  let from = '"' + rec.title + '"' + (rec.author ? ' by ' + rec.author : '');
  if (currentChapterLabel && activeFormat === 'epub') from += ' (chapter: ' + currentChapterLabel + ')';
  if (rec.sourceUrl && !isPasted(rec.sourceUrl)) from += ' — ' + rec.sourceUrl;
  const text = "I'm reading " + from + '. Here is the ' + scope + ':\n\n<passage>\n' + body + '\n</passage>\n\nMy question: ';

  const words = body.split(/\s+/).filter(Boolean).length;
  if (await writeClipboardText(text)) {
    toast('Copied ' + scope + ' (' + words.toLocaleString() + ' words) — paste it into Claude');
  } else {
    toast("Couldn't access the clipboard");
  }
}

// The browser can adjust a selection after pointerup (especially iOS handles).
// Observe each EPUB document separately, since selectionchange doesn't bubble.
function watchReaderSelection(doc: Document, contents?: any) {
  let settle = 0;
  let tap = 0;
  let dragging = false;
  const cancel = () => { clearTimeout(settle); clearTimeout(tap); };
  doc.addEventListener('pointerdown', e => {
    cancel();
    dragging = e.pointerType === 'mouse';
  }, true);
  const update = () => {
    clearTimeout(settle);
    if (dragging) return;
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed) {
      if (el.dictPopover.hidden && !el.selectionPopover.contains(document.activeElement) &&
          (contents || currentTextElement)) hideSelectionPopover();
      return;
    }
    clearTimeout(tap);
    settle = window.setTimeout(() => {
      if (!sel.rangeCount || sel.isCollapsed || el.html.dataset.screen !== 'reader') return;
      if (!contents) return onTextReaderSelection();
      if (!doc.defaultView?.frameElement?.isConnected) return;
      onSelected(contents.cfiFromRange(sel.getRangeAt(0)), contents);
    }, 180);
  };
  doc.addEventListener('selectionchange', update);
  doc.addEventListener('pointerup', e => {
    dragging = false;
    if (contents || currentTextElement?.contains(e.target as Node)) update();
  });
  doc.addEventListener('pointercancel', () => { dragging = false; });
  doc.addEventListener('scroll', () => clearTimeout(tap), true);
  doc.addEventListener('keydown', e => {
    cancel();
    if (e.key === 'd' && !e.altKey && !e.metaKey && !e.ctrlKey &&
        !(e.target as HTMLElement)?.closest?.('input,textarea,[contenteditable]') &&
        !el.selectionPopover.hidden && !$('popover-define').hidden) {
      e.preventDefault();
      $('popover-define').click();
    }
  }, true);
  doc.addEventListener('click', e => {
    if (dictionaryMode !== 'quick' || ttsOn || e.detail !== 1 || e.defaultPrevented ||
        e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !doc.getSelection()?.isCollapsed) return;
    const target = e.target as Element;
    if (target.closest('a,button,input,textarea,[contenteditable],[role=button]')) return;
    const root = contents ? doc.body : currentTextElement || target.closest('[data-mode="Select"] .textLayer');
    if (!root?.contains(target)) return;
    const x = e.clientX, y = e.clientY;
    const caret = (doc as any).caretPositionFromPoint?.(x, y);
    const fallback = caret ? null : doc.caretRangeFromPoint?.(x, y);
    const node: Node = caret?.offsetNode ?? fallback?.startContainer;
    if (node?.nodeType !== Node.TEXT_NODE || !root.contains(node)) return;
    const offset = caret?.offset ?? fallback?.startOffset;
    for (const match of (node.textContent || '').matchAll(/[a-z]+(?:['’-][a-z]+)*/gi)) {
      const start = match.index!;
      if (offset < start || offset > start + match[0].length) continue;
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + match[0].length);
      const p = contents || !bookStage ? { x, y } : bookStage.scene.toPaper(x, y);
      if (!Array.from(range.getClientRects()).some(r => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom)) continue;
      tap = window.setTimeout(() => {
        const frame = doc.defaultView?.frameElement;
        if (!node.isConnected || (contents && !frame?.isConnected) || dictionaryMode !== 'quick' ||
            el.html.dataset.screen !== 'reader' || !doc.getSelection()?.isCollapsed || ttsOn) return;
        const origin = frame?.getBoundingClientRect();
        hideAllPopovers();
        pendingSelectionContext = extractSentenceContext(range);
        const at = origin ? onScreen(x + origin.left, y + origin.top) : { x, y };
        void lookupWord(match[0], at.x, at.y, ++dictionaryLookupId);
      }, 280);
      break;
    }
  }, true); // PDF host stops bubbling clicks.
}

function onSelected(cfiRange: string, contents: any) {
  if (!contents.window?.frameElement?.isConnected || !cfiRange ||
      pendingSelectionCfi === cfiRange || el.html.dataset.screen !== 'reader') return;
  try {
    const sel = contents.window.getSelection();
    pendingSelectionText = (sel?.toString() || '').trim();
    if (!pendingSelectionText) return;
    pendingSelectionCfi = cfiRange;
    journalNoteSelection(pendingSelectionText);

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const iframe = contents.window.frameElement as HTMLIFrameElement | null;
    if (!iframe) return;
    const iframeRect = iframe.getBoundingClientRect();
    const { x: pageX, y: top } = onScreen(iframeRect.left + rect.left + rect.width / 2, iframeRect.top + rect.top);
    const pageY = top - 10;

    // Capture the sentence context up front so it's stable regardless of
    // when the dictionary API resolves.
    pendingSelectionContext = extractSentenceContext(range);

    handleDictionarySelection(pageX, pageY);
  } catch (e) { console.error(e); }
}

function onTextReaderSelection() {
  if (!currentTextElement || el.html.dataset.screen !== 'reader') return;
  const sel = window.getSelection();
  const text = (sel?.toString() || '').trim();
  if (!sel || sel.isCollapsed || !text) return;
  const anchorNode = sel.anchorNode;
  if (!anchorNode || !currentTextElement.contains(anchorNode) || !currentTextElement.contains(sel.focusNode)) return;

  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  if (!rect.width && !rect.height) return;
  const { x: pageX, y: top } = onScreen(rect.left + rect.width / 2, rect.top);
  const pageY = top - 10;

  const key = textRangeKey(currentTextElement, range);
  if (key && key === pendingSelectionCfi) return;
  pendingSelectionText = text;
  journalNoteSelection(text);
  pendingSelectionContext = extractSentenceContext(range);
  pendingSelectionCfi = key;

  handleDictionarySelection(pageX, pageY);
}

function textRangeKey(root:HTMLElement,range:Range):string {
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let node:Node|null,total=0,start=-1,end=-1;
  while((node=walker.nextNode())){
    const length=node.textContent?.length||0;
    if(node===range.startContainer)start=total+range.startOffset;
    if(node===range.endContainer)end=total+range.endOffset;
    total+=length;
  }
  return start>=0&&end>start?'dom:'+start+':'+end:'';
}

function rangeFromTextKey(root:HTMLElement,key:string):Range|null {
  const m=/^dom:(\d+):(\d+)$/.exec(key);
  if(!m)return null;
  const start=Number(m[1]),end=Number(m[2]);
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let node:Node|null,offset=0,a:Node|null=null,b:Node|null=null,as=0,bs=0;
  while((node=walker.nextNode())){
    const length=node.textContent?.length||0,next=offset+length;
    if(!a&&start>=offset&&start<=next){a=node;as=start-offset;}
    if(!b&&end>=offset&&end<=next){b=node;bs=end-offset;break;}
    offset=next;
  }
  if(!a||!b)return null;
  const range=document.createRange();
  range.setStart(a,as);range.setEnd(b,bs);
  return range;
}

function paintTextHighlights(){
  if(!currentTextElement||!('highlights' in CSS))return;
  const colors:Record<string,string>={yellow:'rgba(253,230,138,.55)',green:'rgba(187,247,208,.55)',
    blue:'rgba(191,219,254,.55)',pink:'rgba(251,207,232,.55)'};
  for(const color of Object.keys(colors)){
    const ranges=currentMarks.highlights.filter(h=>h.cfi.startsWith('dom:')&&h.color===color)
      .map(h=>rangeFromTextKey(currentTextElement!,h.cfi)).filter((r):r is Range=>!!r);
    try{(CSS as any).highlights.set('read-'+color,new (window as any).Highlight(...ranges));}catch{}
  }
}

async function lookupWord(word: string, x: number, y: number, lookupId: number) {
  const cleanWord = dictionaryWord(word);
  if (dictionaryMode === 'off' || !cleanWord) return;

  dictAbortController?.abort();
  const ctrl = new AbortController();
  dictAbortController = ctrl;
  const signal = ctrl.signal;

  el.dictWord.textContent = cleanWord;
  el.dictPhonetic.textContent = '';
  el.dictMeanings.textContent = 'Looking up…';
  el.dictPopover.scrollTop = 0;
  showDictPopover(x, y);
  const isStale = () => dictionaryLookupId !== lookupId || signal.aborted;

  try {
    // The dictionary API sends no CORS header, so the browser can't call it
    // directly; the Read server relays the request. If that's unreachable
    // (e.g. a static host), treat it like "not found" and try Wikipedia.
    let res: Response | null = null;
    try {
      res = await fetch(`/api/dictionary?word=${encodeURIComponent(cleanWord)}`, {
        signal,
        headers: { 'X-Read-Client': '1' },
      });
    } catch (err) {
      if ((err as any)?.name === 'AbortError') throw err;
      res = null;
    }
    if (isStale()) return;

    if (!res || !res.ok) {
      const wikiRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanWord)}`, { signal });
      if (isStale()) return;
      if (!wikiRes.ok) throw new Error('Not found anywhere');

      const wikiData = await wikiRes.json();
      if (isStale()) return;

      if (wikiData.type === 'disambiguation' || !wikiData.extract) {
        throw new Error('No clear wikipedia extract');
      }

      el.dictWord.textContent = wikiData.title;
      el.dictPhonetic.textContent = 'Wikipedia';
      const wikiHtml = `<div>${escapeHtml(wikiData.extract)}</div>`;
      el.dictMeanings.innerHTML = wikiHtml;
      showDictPopover(x, y);
      dictAi.prepare(wikiData.title, pendingSelectionContext);
      preparePronounceBtn(el.dictPronounceBtn, wikiData.title);
      offerVocabEntry({ display: wikiData.title, definitionHtml: wikiHtml, phonetic: 'Wikipedia' });
      return;
    }

    const data = await res.json();
    if (isStale()) return;
    const entry = data[0];

    const phonetic = entry.phonetic || entry.phonetics?.[0]?.text || '';
    el.dictWord.textContent = entry.word;
    el.dictPhonetic.textContent = phonetic;

    el.dictMeanings.innerHTML = '';
    const meanings = entry.meanings.slice(0, 2);
    for (const m of meanings) {
      const p = document.createElement('div');
      p.innerHTML = `<strong>${escapeHtml(m.partOfSpeech)}</strong><ul>` +
        m.definitions.slice(0, 2).map((d: any) => `<li>${escapeHtml(d.definition)}</li>`).join('') +
        `</ul>`;
      el.dictMeanings.appendChild(p);
    }

    showDictPopover(x, y);
    dictAi.prepare(entry.word, pendingSelectionContext);
    preparePronounceBtn(el.dictPronounceBtn, entry.word);
    offerVocabEntry({ display: entry.word, definitionHtml: el.dictMeanings.innerHTML, phonetic });
  } catch (err) {
    if ((err as any)?.name === 'AbortError') return;
    if (isStale()) return;
    console.error('Dictionary/Wikipedia error:', err);
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    el.dictWord.textContent = cleanWord;
    el.dictPhonetic.textContent = offline ? 'Offline' : 'No result';
    el.dictMeanings.innerHTML = `<div style="color:var(--text-muted);font-style:italic;">${
      offline
        ? 'You appear to be offline. Definitions need an internet connection.'
        : 'No definition found in either dictionary or Wikipedia.'
    }</div>`;
    showDictPopover(x, y);
    // Even when the online sources whiff — including when we're fully offline —
    // the local model still runs and can explain the word from context.
    dictAi.prepare(cleanWord, pendingSelectionContext);
    preparePronounceBtn(el.dictPronounceBtn, cleanWord);
  }
}

// Dictionary lookup for PDF: the native viewer's own text selection isn't
// reachable from JS — its actual page content lives inside a nested
// chrome-extension:// context, the same wall documented on currentPdfDoc —
// so there's no selection/mouseup event to hook the way epub/text do. This
// is copy-paste driven instead: the user selects+copies a word using the
// native viewer's own (fully working) selection, then clicks this button,
// which reads it back off the clipboard.
async function lookupWordFromPdfClipboard() {
  if (dictionaryMode === 'off') return;
  let clip: string | null = null;
  try {
    clip = await readClipboardText();
  } catch (err) {
    console.error('Clipboard read failed:', err);
    toast("Couldn't read the clipboard.");
    return;
  }

  const word = (clip || '').trim();
  if (!word) {
    toast('Select a word in the PDF and copy it (Ctrl+C), then try again.');
    return;
  }
  if (/\s/.test(word)) {
    toast('Copy a single word to look it up.');
    return;
  }

  pendingSelectionCfi = null;
  pendingSelectionText = word;
  pendingSelectionContext = await pdfWordSentenceContext(word);

  hideDictPopover();
  hideFootnotePopover();
  const currentId = ++dictionaryLookupId;

  // No selection rect to anchor to (see above) — center the popover under
  // the button that triggered it instead.
  const btnRect = el.pdfDictBtn.getBoundingClientRect();
  lookupWord(word, btnRect.left + btnRect.width / 2, btnRect.bottom + 10, currentId);
}

// Plain-text counterpart of extractSentenceContext (which needs a DOM
// Range) — PDF has no DOM to range over, only the page text pdf.js already
// extracted for chat (see getPdfPageText). Finds the word's first
// case-insensitive occurrence on the current page and returns the sentence
// around it, so the AI "explain in context" button has something to work
// with. Falls back to '' (context-free explain) if the word isn't found on
// this page — e.g. the user copied it, then turned the page before clicking
// the lookup button.
async function pdfWordSentenceContext(word: string): Promise<string> {
  const pageText = await getPdfPageText(currentPdfPage);
  const idx = pageText.toLowerCase().indexOf(word.toLowerCase());
  if (idx === -1) return '';

  let start = idx;
  while (start > 0 && !/[.!?…]/.test(pageText[start - 1])) start--;
  while (start < pageText.length && /[\s"'`«»‹›]/.test(pageText[start])) start++;

  let end = idx + word.length;
  while (end < pageText.length && !/[.!?…]/.test(pageText[end])) end++;
  if (end < pageText.length) end++; // include the terminator

  return pageText.slice(start, end).trim();
}

// Anchor point (viewport coords, above the selection) the dict popover was
// last opened at. Stashed so repositionDictPopover() can re-clamp after the
// popover's own content changes size (the "Explain in context" button and
// AI output appear later, asynchronously, after the popover is first shown).
let dictAnchorX = 0;
let dictAnchorY = 0;

function showDictPopover(pageX: number, pageY: number) {
  dictAnchorX = pageX;
  dictAnchorY = pageY;
  el.dictPopover.hidden = false;
  repositionDictPopover();
}

// Clamps the popover fully inside the viewport on every edge, not just the
// top-left. The original version only floored `top` at 8px — on a short
// window (or a word selected low in the Markdown reader's long scrolling
// page, which — unlike EPUB's padded, paginated columns — can put a
// selection anywhere including near the bottom edge) the popover could be
// positioned with its bottom, including the "Explain in context" button,
// past `window.innerHeight`: invisible/unreachable, which looks exactly
// like the button "not working". Also re-run this after the popover's
// content grows (AI button appearing, AI answer streaming in) since its
// rendered height at those points is larger than when first opened.
function repositionDictPopover() {
  const p = el.dictPopover;
  if (p.hidden) return;
  const w = p.offsetWidth || 300;
  const h = p.offsetHeight || 200;

  const left = Math.max(8, Math.min(window.innerWidth - w - 8, dictAnchorX - w / 2));

  // Prefer above the selection (matches the original behavior). If it
  // doesn't fit above, flip to below the selection instead of just clamping
  // to the top edge and hoping the content fits — that's what let the AI
  // button end up hidden below the fold.
  let top = dictAnchorY - h - 50;
  if (top < 8) top = dictAnchorY + 60;
  top = Math.max(8, Math.min(window.innerHeight - h - 8, top));

  p.style.left = `${left}px`;
  p.style.top = `${top}px`;
}

function hideDictPopover() {
  el.dictPopover.hidden = true;
  dictionaryLookupId++;              // any in-flight lookup becomes stale
  dictAbortController?.abort();      // cancel network work too
  dictAbortController = null;
  dictAi.reset();
  el.dictPronounceBtn.hidden = true;
  el.dictVocabBtn.hidden = true;
  pendingVocabCandidate = null;
  stopPronounce();
}

/* ------------------------------------------------------------------
   Smart AI — "Explain in context" / "Try again" / usage examples via the
   local LLM. Two surfaces use this: the dictionary popover (opened from an
   in-text word lookup) and the vocab review card (opened once a saved
   word's definition is revealed during spaced-repetition review). Both
   drive the same explain / examples prompts with identical
   busy/staleness/timeout handling, so it's one controller factory
   instantiated per surface rather than duplicated per call site.

   When a definition is shown and a local model is installed, we offer a
   button that asks the model to explain the word *as used in this sentence*.
   This picks up idioms, disambiguates senses, and even helps for words the
   Free Dictionary API couldn't find. Entirely offline.
   ------------------------------------------------------------------ */
interface AiExplainElements {
  btn: HTMLButtonElement;
  output: HTMLDivElement;
  actions: HTMLDivElement;
  retryBtn: HTMLButtonElement;
  examplesBtn: HTMLButtonElement;
  examplesOutput: HTMLDivElement;
  // Popover surfaces need re-clamping as their content grows; the vocab
  // review card is a fixed-position modal and doesn't need this.
  onLayoutChange?: () => void;
}

interface AiExplainController {
  prepare(word: string, sentence: string): void;
  reset(): void;
  explain(): Promise<void>;
  examples(): Promise<void>;
}

// Rejects with `message` if `promise` hasn't settled within `ms`. The
// underlying model request has no cancellation, so a stalled model (e.g. a
// local server that stopped responding, or a GPU starved by the browser)
// would otherwise leave the controller's in-flight flag stuck
// true forever — its own guard clause would then permanently no-op every
// future click, which looks exactly like "the button doesn't work". This
// guarantees the UI always recovers within `ms` regardless of backend state.
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

function createAiExplainController(els: AiExplainElements): AiExplainController {
  let word = '';
  let sentence = '';
  let explainInFlight = false;
  let examplesInFlight = false;

  // Called right after a lookup/reveal shows this surface. Decides whether
  // to offer the AI button and stashes the word + its sentence for the
  // click handlers.
  function prepare(w: string, s: string) {
    word = w;
    sentence = s;
    // A fresh word abandons any prior in-flight run (its response is now
    // stale and its finally-block will no-op on the word mismatch), so
    // clear the flags here — otherwise the buttons could stay wedged as
    // "in flight".
    explainInFlight = false;
    examplesInFlight = false;
    els.output.hidden = true;
    els.output.textContent = '';
    // Only offer the button when a model is actually installed and we have
    // a real word — otherwise the click would just error.
    const offer = isAiReady() && !!w && w.trim().length > 0;
    els.btn.hidden = !offer;
    els.btn.disabled = false;
    els.btn.classList.remove('is-busy');
    // Retry + usage-examples only appear once the first explanation lands.
    els.actions.hidden = true;
    els.retryBtn.disabled = false;
    els.retryBtn.classList.remove('is-busy');
    els.examplesBtn.disabled = false;
    els.examplesBtn.classList.remove('is-busy');
    els.examplesOutput.hidden = true;
    els.examplesOutput.textContent = '';
    // The AI button showing/hiding changes the popover's rendered height —
    // re-clamp so it (and the button) stay fully on-screen.
    els.onLayoutChange?.();
  }

  function reset() {
    explainInFlight = false;
    examplesInFlight = false;
    els.btn.hidden = true;
    els.btn.disabled = false;
    els.btn.classList.remove('is-busy');
    els.actions.hidden = true;
    els.retryBtn.disabled = false;
    els.retryBtn.classList.remove('is-busy');
    els.examplesBtn.disabled = false;
    els.examplesBtn.classList.remove('is-busy');
    els.examplesOutput.hidden = true;
    els.examplesOutput.textContent = '';
    els.output.hidden = true;
    els.output.textContent = '';
  }

  async function explain() {
    if (explainInFlight || !isAiReady() || !word) return;
    const cloud = isCloudReady();
    const model = cloud ? null : currentLlmModel()!;

    explainInFlight = true;
    els.btn.disabled = true;
    els.btn.classList.add('is-busy');
    // While a run is in flight, keep the retry pill visible but spinning +
    // disabled so a regenerate can't stack a second request.
    els.retryBtn.disabled = true;
    els.retryBtn.classList.add('is-busy');
    els.output.hidden = false;
    els.output.textContent = 'Thinking…';
    // The output area just appeared, growing the surface — re-clamp.
    els.onLayoutChange?.();

    const w = word;
    const s = sentence;
    try {
      const answer = cloud
        ? await cloudComplete(explainPrompt(w, s), 250)
        : await withTimeout(
            complete(llmTargetFor(model!), explainMessages(w, s), 200),
            60_000,
            'Timed out waiting for the local model — it may have stalled while the app was minimized. Try again.'
          );
      // Guard against a stale response after the user moved on to another word.
      if (word !== w) return;
      els.output.innerHTML = renderAiMarkdown(answer);   // sanitized — see renderAiMarkdown
    } catch (err) {
      if (word !== w) return;
      console.error('explain failed:', err);
      els.output.textContent = cloud ? errText(err) : `Couldn't run the local model: ${String(err)}`;
    } finally {
      if (word === w) {
        explainInFlight = false;
        els.btn.disabled = false;
        els.btn.classList.remove('is-busy');
        // The first-run button is done; swap in the retry + usage-examples
        // icons. The model is non-deterministic, so a second explain pass
        // yields a fresh explanation for the same word + sentence (like
        // ChatGPT's regenerate).
        els.btn.hidden = true;
        els.actions.hidden = false;
        els.retryBtn.disabled = false;
        els.retryBtn.classList.remove('is-busy');
        // The final answer/error text is in and the button row swapped —
        // the surface's final height is now settled, so re-clamp once more.
        els.onLayoutChange?.();
      }
    }
  }

  // "Show other example usages" — asks the local model for a few sentences
  // using the current word in senses/contexts other than the one the reader
  // is currently looking at. Shares the same word/sentence bookkeeping as
  // explain() (word doubles as the staleness guard for both), since this
  // button only ever appears for the word that's currently explained.
  async function examples() {
    if (examplesInFlight || !isAiReady() || !word) return;
    const cloud = isCloudReady();
    const model = cloud ? null : currentLlmModel()!;

    examplesInFlight = true;
    els.examplesBtn.disabled = true;
    els.examplesBtn.classList.add('is-busy');
    els.examplesOutput.hidden = false;
    els.examplesOutput.textContent = 'Finding other examples…';
    els.onLayoutChange?.();

    const w = word;
    const s = sentence;
    try {
      const answer = cloud
        ? await cloudComplete(examplesPrompt(w, s), 260)
        : await withTimeout(
            complete(llmTargetFor(model!), examplesMessages(w, s), 220),
            60_000,
            'Timed out waiting for the local model — it may have stalled while the app was minimized. Try again.'
          );
      if (word !== w) return;
      els.examplesOutput.innerHTML = renderAiMarkdown(answer);
    } catch (err) {
      if (word !== w) return;
      console.error('examples failed:', err);
      els.examplesOutput.textContent = cloud ? errText(err) : `Couldn't run the local model: ${String(err)}`;
    } finally {
      if (word === w) {
        examplesInFlight = false;
        els.examplesBtn.disabled = false;
        els.examplesBtn.classList.remove('is-busy');
        els.onLayoutChange?.();
      }
    }
  }

  return { prepare, reset, explain, examples };
}

const dictAi = createAiExplainController({
  btn: el.dictAiBtn,
  output: el.dictAiOutput,
  actions: el.dictAiActions,
  retryBtn: el.dictAiRetry,
  examplesBtn: el.dictAiExamplesBtn,
  examplesOutput: el.dictAiExamplesOutput,
  onLayoutChange: () => repositionDictPopover(),
});

const vocabAi = createAiExplainController({
  btn: el.vocabAiBtn,
  output: el.vocabAiOutput,
  actions: el.vocabAiActions,
  retryBtn: el.vocabAiRetry,
  examplesBtn: el.vocabAiExamplesBtn,
  examplesOutput: el.vocabAiExamplesOutput,
});

/* ------------------------------------------------------------------
   Chat — free-form Q&A about the current page/chapter via the local LLM.

   Unlike dictAi/vocabAi above (one word/sentence pair, one request), this
   is a genuine multi-turn conversation. The prompt is still built as one
   turn (see platform/prompts.ts), so "chat" means resending a capped slice of
   prior turns as plain text alongside the passage on every send.
   That keeps the whole thing inside the shared 4096-token context, which is
   also why the passage is scoped to the visible page by default rather than
   the whole chapter (a chapter routinely doesn't fit; a screen always does).
   ------------------------------------------------------------------ */
interface ChatMessage { role: 'user' | 'assistant'; content: string; sources?: ChatSource[]; quote?: string; }
let chatHistory: ChatMessage[] = [];
let chatScope: 'page' | 'chapter' | 'book' | 'selection' = 'page';
let chatInFlight = false;
// Resent as context on every send (capped independently of the full,
// unbounded chatHistory kept for on-screen scrollback) — keeps the prompt
// from growing without bound turn after turn.
const CHAT_HISTORY_MAX_TURNS = 3;
// Chapter scope gets a hard word budget; page scope is naturally small
// (one screen) and never needs it.
const CHAT_CHAPTER_WORD_BUDGET = 1800;

// Extracts the text to answer against. Always recomputed fresh right before
// a send (never cached at modal-open time) — if the reader turns a page
// mid-conversation, the next answer simply reflects what's on screen now,
// same as a person looking over your shoulder would. `focusWords` is the
// same word-token array TTS/focus-mode/chapter-caching already build via
// collectFocusWords(); classifyWord() is the same visible/before/after
// classifier focus mode uses to know when to turn a page.
async function currentChatPassage(scope: 'page' | 'chapter'): Promise<{ text: string; truncated: boolean }> {
  if (activeFormat === 'pdf') {
    if (!currentPdfDoc) return { text: '', truncated: false };
    if (scope === 'page') {
      return { text: await getPdfPageText(currentPdfPage), truncated: false };
    }
    // No epub-style "chapter" to bound chapter scope by, so it's approximated
    // as however many pages starting at the current one fit the same word
    // budget epub/text chapter scope uses.
    const words: string[] = [];
    let truncated = false;
    for (let p = currentPdfPage; p <= pdfTotalPages; p++) {
      const pageWords = (await getPdfPageText(p)).split(/\s+/).filter(Boolean);
      if (words.length + pageWords.length > CHAT_CHAPTER_WORD_BUDGET) {
        words.push(...pageWords.slice(0, CHAT_CHAPTER_WORD_BUDGET - words.length));
        truncated = true;
        break;
      }
      words.push(...pageWords);
    }
    return { text: words.join(' '), truncated };
  }

  if (!currentRendition && !currentTextElement) return { text: '', truncated: false };
  collectFocusWords();

  if (scope === 'page') {
    const words: string[] = [];
    for (const fw of focusWords) {
      if (classifyWord(fw).pos !== 'visible') continue;
      const text = (fw.node.textContent || '').slice(fw.start, fw.end).trim();
      if (text) words.push(text);
    }
    return { text: words.join(' '), truncated: false };
  }

  const { texts } = collectSectionSentences();
  const words = texts.join(' ').split(/\s+/).filter(Boolean);
  const truncated = words.length > CHAT_CHAPTER_WORD_BUDGET;
  return { text: words.slice(0, CHAT_CHAPTER_WORD_BUDGET).join(' '), truncated };
}

function renderChatMessages(): void {
  if (chatHistory.length === 0) {
    el.chatMessages.innerHTML = '<div class="chat-empty">Ask a question about what you\'re reading — it can see whatever\'s on screen (or the chapter, if you switch scope above).</div>';
    return;
  }
  el.chatMessages.innerHTML = '';
  for (const m of chatHistory) {
    const div = document.createElement('div');
    div.className = `chat-msg ${m.role}`;
    if (m.role === 'assistant') {
      div.innerHTML = citeHtml(renderAiMarkdown(m.content), chatHistory.indexOf(m), m.sources);
      const actions = document.createElement('div');
      actions.className = 'chat-msg-actions';
      const noteBtn = document.createElement('button');
      noteBtn.type = 'button';
      noteBtn.textContent = 'Save as note';
      noteBtn.dataset.noteMsg = String(chatHistory.indexOf(m));
      actions.appendChild(noteBtn);
      div.appendChild(actions);
    } else {
      if (m.quote) {
        const q = document.createElement('div');
        q.className = 'chat-msg-quote';
        q.textContent = m.quote;
        div.appendChild(q);
      }
      div.appendChild(document.createTextNode(m.content));
    }
    el.chatMessages.appendChild(div);
  }
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

function openChat(): void {
  if (!currentRendition && !currentTextElement && !currentPdfDoc) { toast('Open a book first'); return; }
  if (!isAiReady()) { toast('Set up Cloud AI (your key) or a local LLM in Settings to chat'); return; }
  if (!chatHistory.length && currentBookRecord) {
    chatHistory = load<ChatMessage[]>(KEY_CHAT(currentBookRecord.id), []);
  }
  el.chatModal.hidden = false;
  document.documentElement.classList.add('chat-docked');
  renderLlmModelSelect();
  syncChatScopeUi();
  renderChatQuote();
  setChatChip('');
  el.chatTruncatedNote.hidden = true;
  renderChatMessages();
  el.chatInput.focus();
}

function closeChat(): void {
  el.chatModal.hidden = true;
  document.documentElement.classList.remove('chat-docked');
}

function resetChat(): void {
  chatHistory = [];
  persistChat();
  setChatChip('');
  el.chatTruncatedNote.hidden = true;
  renderChatMessages();
}

async function sendChatMessage(): Promise<void> {
  if (chatInFlight && chatAbort) { chatAbort.abort(); return; }
  if (isCloudReady()) { await sendCloudChatMessage(); return; }
  if (chatInFlight || !isLlmReady()) return;
  const question = el.chatInput.value.trim();
  if (!question) return;
  const model = currentLlmModel()!;

  chatHistory.push({ role: 'user', content: question });
  el.chatInput.value = '';
  el.chatInput.style.height = 'auto';
  renderChatMessages();

  chatInFlight = true;
  el.chatInput.disabled = true;
  el.chatSendBtn.disabled = true;

  // Placeholder bubble while the model thinks — replaced in place below
  // rather than re-pushed onto chatHistory, so a failure doesn't leave a
  // bogus assistant turn in the resent-history slice.
  const placeholder = document.createElement('div');
  placeholder.className = 'chat-msg assistant is-busy';
  placeholder.textContent = 'Thinking…';
  el.chatMessages.appendChild(placeholder);
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  const { text: passage, truncated } = await currentChatPassage(chatScope === 'chapter' ? 'chapter' : 'page');
  el.chatTruncatedNote.hidden = !truncated;
  if (truncated) {
    el.chatTruncatedNote.textContent = `Using the first ~${CHAT_CHAPTER_WORD_BUDGET} words of this chapter.`;
  }

  if (!passage) {
    placeholder.className = 'chat-msg assistant is-error';
    placeholder.textContent = "Couldn't find any text to answer against — try scrolling to a page with content.";
    chatInFlight = false;
    el.chatInput.disabled = false;
    el.chatSendBtn.disabled = false;
    return;
  }

  // Everything except the user turn just pushed, capped to the last few
  // exchanges — chatHistory itself stays unbounded for on-screen scrollback.
  const historyForPrompt = chatHistory.slice(0, -1).slice(-CHAT_HISTORY_MAX_TURNS * 2);

  try {
    const answer = await withTimeout(
      complete(llmTargetFor(model), chatMessages(passage, historyForPrompt, question), 300),
      // Larger prompts (page/chapter text + history) take longer to evaluate
      // on CPU before generation even starts — more headroom than the 60s
      // used for single-word explain.
      90_000,
      'Timed out waiting for the local model — it may have stalled while the app was minimized. Try again.'
    );
    chatHistory.push({ role: 'assistant', content: answer });
    renderChatMessages();
  } catch (err) {
    console.error('chat failed:', err);
    placeholder.className = 'chat-msg assistant is-error';
    placeholder.textContent = `Couldn't run the local model: ${String(err)}`;
  } finally {
    chatInFlight = false;
    el.chatInput.disabled = false;
    el.chatSendBtn.disabled = false;
    el.chatInput.focus();
  }
}

/* ------------------------------------------------------------------
   Cloud AI (bring your own key). The adapter in ./byok handles Anthropic,
   OpenAI, Mistral and other OpenAI-compatible providers; this is the glue:
   key + settings state, gathering the right slice of the document for the
   chosen scope, streaming the reply, citations and notes.
   ------------------------------------------------------------------ */
const KEY_BYOK = 'read.byok.cfg';
let byokCfg: ByokConfig = { ...defaultByokConfig(), ...load<Partial<ByokConfig>>(KEY_BYOK, {}) };
const persistByok = () => save(KEY_BYOK, byokCfg);
// The key is kept in this browser's localStorage (a web page has nothing safer);
// this is the in-memory copy used for requests.
let byokKey = '';
let byokSessionTokens = 0;

const byokKeyStore: KeyStore = localStorageKeyStore;

function isCloudReady(): boolean {
  return byokCfg.enabled && !!byokKey && !!byokCfg.model && !!byokCfg.baseUrl;
}
// Any AI backend that can answer — cloud takes precedence when enabled.
function isAiReady(): boolean {
  return isCloudReady() || isLlmReady();
}
function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function checkSessionCap(extraTokens: number): void {
  if (byokCfg.sessionTokenCap > 0 && byokSessionTokens + extraTokens > byokCfg.sessionTokenCap) {
    throw new Error(`Session token cap reached (~${formatTokens(byokSessionTokens)} of ${formatTokens(byokCfg.sessionTokenCap)} used). Raise it in Settings → Cloud AI.`);
  }
}

/** One-shot (non-chat) completion used by "Explain in context" and word examples. */
async function cloudComplete(prompt: string, maxTokens: number, signal?:AbortSignal): Promise<string> {
  checkSessionCap(estimateTokens(prompt) + maxTokens);
  const out = await byokChat(byokCfg, byokKey, [{ role: 'user', content: prompt }], { maxTokens, temperature: 0.2, signal });
  byokSessionTokens += estimateTokens(prompt) + estimateTokens(out);
  return out;
}

/* ---- Gathering document text for each scope ---- */
type ChatScope = 'page' | 'chapter' | 'book' | 'selection';
let chatSelectionText = '';
const bookSectionsCache = new Map<string, SourceSection[]>();

function textSections(root: HTMLElement): SourceSection[] {
  const full = root.textContent || '';
  const marks: { start: number; label: string }[] = [];
  for (const h of Array.from(root.querySelectorAll('h1,h2,h3'))) {
    const r = document.createRange();
    r.selectNodeContents(root);
    r.setEndBefore(h);
    marks.push({ start: r.toString().length, label: (h.textContent || '').trim() });
  }
  if (!marks.length || marks[0].start > 0) marks.unshift({ start: 0, label: currentBookRecord?.title || 'Beginning' });
  return marks.map((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : full.length;
    return {
      label: m.label || `Section ${i + 1}`,
      ref: `scroll-${(m.start / Math.max(1, full.length)).toFixed(4)}`,
      text: full.slice(m.start, end).trim(),
    };
  });
}

async function gatherBookSections(): Promise<SourceSection[]> {
  const id = currentBookRecord?.id;
  if (!id) return [];
  const cached = bookSectionsCache.get(id);
  if (cached) return cached;
  let sections: SourceSection[] = [];

  if (activeFormat === 'pdf') {
    if (!currentPdfDoc) return [];
    const GROUP = 5;
    for (let p = 1; p <= pdfTotalPages; p += GROUP) {
      const end = Math.min(pdfTotalPages, p + GROUP - 1);
      const parts: string[] = [];
      for (let q = p; q <= end; q++) parts.push(await getPdfPageText(q));
      sections.push({ label: p === end ? `Page ${p}` : `Pages ${p}–${end}`, ref: `pdf-page-${p}`, text: parts.join('\n\n') });
    }
  } else if (currentTextElement) {
    sections = textSections(currentTextElement);
  } else if (currentBook) {
    const book = currentBook as any;
    const labels = new Map<string, string>();
    const walk = (items: any[]) => {
      for (const it of items || []) {
        labels.set(String(it.href || '').split('#')[0], String(it.label || '').trim());
        walk(it.subitems);
      }
    };
    walk(book.navigation?.toc || []);
    const items: any[] = book.spine?.spineItems || [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const root: Element = await item.load(book.load.bind(book));
        const blocks = Array.from(root.querySelectorAll('p,li,h1,h2,h3,h4,blockquote'))
          .map(e => (e.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
        const text = (blocks.length ? blocks.join('\n\n') : (root.textContent || '').replace(/\s+/g, ' ')).trim();
        const heading = root.querySelector('h1,h2,h3')?.textContent?.trim();
        if (text.length >= 40) {
          sections.push({ label: labels.get(String(item.href).split('#')[0]) || heading || `Section ${i + 1}`, ref: `href:${item.href}`, text });
        }
        item.unload?.();
      } catch { /* unreadable spine item — skip */ }
    }
  }
  sections = sections.filter(s => s.text.trim().length > 0);
  bookSectionsCache.set(id, sections);
  return sections;
}

function currentRef(): string {
  if (activeFormat === 'pdf') return `pdf-page-${currentPdfPage}`;
  const href = currentSectionHref();
  return href ? `href:${href}` : '';
}

async function cloudScopeSections(scope: ChatScope): Promise<SourceSection[]> {
  if (scope === 'book') return gatherBookSections();

  if (scope === 'page') {
    const { text } = await currentChatPassage('page');
    return text ? [{ label: activeFormat === 'pdf' ? `Page ${currentPdfPage}` : 'This page', ref: currentRef(), text }] : [];
  }

  // chapter + selection (selection also carries its surrounding chapter as context)
  if (activeFormat === 'pdf') {
    const all = await gatherBookSections();
    let hit: SourceSection | undefined;
    for (const s of all) {
      const p = parseInt(s.ref.slice('pdf-page-'.length), 10);
      if (p <= currentPdfPage) hit = s;
    }
    return hit ? [hit] : [];
  }
  if (!currentRendition && !currentTextElement) return [];
  collectFocusWords();
  const { texts } = collectSectionSentences();
  const text = texts.join(' ').trim();
  return text ? [{ label: currentChapterLabel || 'This chapter', ref: currentRef(), text }] : [];
}

/* ---- Chat UI helpers ---- */
let chatAbort: AbortController | null = null;
const KEY_CHAT = (id: string) => `read.chat.${id}`;

function persistChat(): void {
  if (!currentBookRecord) return;
  try {
    const slim = chatHistory.slice(-40).map(m => ({ role: m.role, content: m.content, sources: m.sources, quote: m.quote }));
    if (slim.length) save(KEY_CHAT(currentBookRecord.id), slim);
    else localStorage.removeItem(KEY_CHAT(currentBookRecord.id));
  } catch { /* storage full — chat just won't persist */ }
}

let chatQuote = '';
function renderChatQuote(): void {
  el.chatQuoteBar.hidden = !chatQuote;
  el.chatQuoteText.textContent = chatQuote;
  if (chatQuote) el.chatInput.placeholder = 'Ask about the quoted passage…';
  else syncChatScopeUi();
}
// What the model sees for a turn: the quoted passage (if any) followed by the question.
function chatApiContent(m: ChatMessage): string {
  return m.quote ? `The reader selected this passage:\n"""\n${m.quote}\n"""\n\n${m.content}` : m.content;
}

function setChatChip(text: string): void {
  el.chatContextChip.hidden = !text;
  el.chatContextChip.textContent = text;
}

function syncChatScopeUi(): void {
  const cloud = isCloudReady();
  el.chatScopeBook.hidden = !cloud;
  el.chatScopeSelection.hidden = !(cloud && chatSelectionText);
  if ((chatScope === 'book' && !cloud) || (chatScope === 'selection' && !(cloud && chatSelectionText))) chatScope = 'page';
  el.chatScopeToggle.querySelectorAll<HTMLButtonElement>('button').forEach(b => {
    b.classList.toggle('active', b.dataset.value === chatScope);
  });
  el.chatInput.placeholder = chatScope === 'book' ? 'Ask about the whole book…'
    : chatScope === 'selection' ? 'Ask about your selection…' : chatScope === 'chapter' ? 'Ask about this chapter…' : 'Ask about this page…';
}

function citeHtml(html: string, msgIndex: number, sources: ChatSource[] | undefined): string {
  if (!sources?.length) return html;
  return html.replace(/\[((?:S\d+\s*[,;]?\s*)+)\]/g, (_m, inner: string) => {
    const ids = (inner.match(/S(\d+)/g) || []).map(x => parseInt(x.slice(1), 10));
    return ids.map(n => {
      const s = sources.find(x => x.n === n);
      return s ? `<button type="button" class="chat-cite" data-msg="${msgIndex}" data-n="${n}" title="${escapeHtml(s.label)}">${n}</button>` : '';
    }).join('');
  });
}

function navigateToRef(ref: string): void {
  if (!ref) return;
  closeChat();
  if (ref.startsWith('href:')) { void currentRendition?.display(ref.slice(5)).catch(() => {}); return; }
  navigateToCfi(ref);
}

function saveChatAsNote(msgIndex: number): void {
  if (!currentBookRecord || !currentLocationCfi) { toast("Can't save a note here"); return; }
  const m = chatHistory[msgIndex];
  if (!m) return;
  let q = '';
  for (let i = msgIndex - 1; i >= 0; i--) if (chatHistory[i].role === 'user') { q = chatHistory[i].content; break; }
  const note = `💬 ${q ? `Q: ${q}\n` : ''}A: ${m.content.replace(/\[S\d+(?:\s*[,;]?\s*S\d+)*\]/g, '').trim()}`;
  const existing = currentMarks.bookmarks.find(b => b.cfi === currentLocationCfi);
  if (existing) existing.text = `${existing.text}\n\n${note}`.trim();
  else currentMarks.bookmarks.push({ cfi: currentLocationCfi, text: note, chapter: currentChapterLabel, createdAt: Date.now() });
  save(KEY_MARKS(currentBookRecord.id), currentMarks);
  refreshBookmarkButton();
  toast('Saved as a note on this page (see Bookmarks)');
}

async function sendCloudChatMessage(): Promise<void> {
  const question = el.chatInput.value.trim();
  if (!question || chatInFlight) return;
  const quote = chatQuote;
  chatQuote = '';
  renderChatQuote();
  chatHistory.push({ role: 'user', content: question, ...(quote ? { quote } : {}) });
  el.chatInput.value = '';
  el.chatInput.style.height = 'auto';
  renderChatMessages();

  chatInFlight = true;
  chatAbort = new AbortController();
  el.chatInput.disabled = true;
  el.chatSendBtn.textContent = 'Stop';

  const bubble = document.createElement('div');
  bubble.className = 'chat-msg assistant is-busy';
  bubble.textContent = chatScope === 'book' ? 'Reading the book…' : 'Thinking…';
  el.chatMessages.appendChild(bubble);
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  const provider = presetById(byokCfg.presetId).label;
  let partial = '';
  try {
    const sections = await cloudScopeSections(chatScope);
    if (!sections.length) throw new Error("Couldn't find any text to answer against — try another scope or scroll to a page with content.");
    let prevQ = '';
    for (let i = chatHistory.length - 2; i >= 0; i--) if (chatHistory[i].role === 'user') { prevQ = chatHistory[i].content; break; }
    const ctx = buildContext(sections, `${question} ${prevQ}`, byokCfg.maxContextTokens);
    checkSessionCap(ctx.tokens + estimateTokens(quote) + 600);
    setChatChip(`Sending ${ctx.note} to ${provider}`);

    const system = buildSystemPrompt(currentBookRecord?.title || 'this text', ctx.sources,
      {});
    let turns = chatHistory.slice(-21).map(m => ({ role: m.role, content: chatApiContent(m) }));
    while (turns.length && turns[0].role !== 'user') turns.shift();   // providers require a user turn first

    let raf = 0;
    const paint = () => {
      raf = 0;
      bubble.className = 'chat-msg assistant';
      bubble.innerHTML = renderAiMarkdown(partial);
      el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
    };
    const answer = await byokChat(byokCfg, byokKey, turns, {
      system, cacheSystem: true, maxTokens: 1500, temperature: 0.3, signal: chatAbort.signal,
      onToken: (t) => { partial += t; if (!raf) raf = requestAnimationFrame(paint); },
    });
    if (raf) cancelAnimationFrame(raf);
    byokSessionTokens += ctx.tokens + estimateTokens(question) + estimateTokens(answer);
    chatHistory.push({ role: 'assistant', content: answer, sources: ctx.sources.map(s => ({ ...s, text: '' })) });
    persistChat();
    renderChatMessages();
    setChatChip(`${ctx.note} · session ~${formatTokens(byokSessionTokens)} tokens`);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      if (partial.trim()) { chatHistory.push({ role: 'assistant', content: partial.trim() }); persistChat(); renderChatMessages(); }
      else bubble.remove();
    } else {
      console.error('cloud chat failed:', err);
      bubble.className = 'chat-msg assistant is-error';
      bubble.textContent = errText(err);
    }
  } finally {
    chatInFlight = false;
    chatAbort = null;
    el.chatInput.disabled = false;
    el.chatSendBtn.textContent = 'Send';
    el.chatInput.focus();
  }
}

/* ---- Settings → Cloud AI ---- */
function byokStatus(node: HTMLElement, text: string, kind: '' | 'ok' | 'error' = ''): void {
  node.textContent = text;
  node.classList.toggle('is-ok', kind === 'ok');
  node.classList.toggle('is-error', kind === 'error');
}

function renderByokSettings(): void {
  const preset = presetById(byokCfg.presetId);
  if (!el.byokProvider.options.length) {
    for (const p of PROVIDER_PRESETS) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.label;
      el.byokProvider.appendChild(o);
    }
  }
  el.byokProvider.value = byokCfg.presetId;
  el.byokBaseUrlRow.hidden = preset.id !== 'custom';
  el.byokBaseUrl.value = byokCfg.baseUrl;
  el.byokKeyLink.hidden = !preset.keyUrl;
  el.byokKey.placeholder = preset.keyHint;
  el.byokModel.value = byokCfg.model;
  el.byokMaxCtx.value = String(byokCfg.maxContextTokens);
  el.byokSessionCap.value = String(byokCfg.sessionTokenCap);
  el.byokEnabled.checked = byokCfg.enabled;
  el.byokRemove.disabled = !byokKey;
  byokStatus(el.byokKeyStatus, byokKey ? `Key saved (${maskKey(byokKey)}) — stored in this browser only.` : 'No key saved for this provider.');
}

// Dropdown of every model the account can use (a datalist hides all but the
// ones matching the current text, so it looked like only one model existed).
function fillByokModelSelect(ids: string[]): void {
  const sel = el.byokModelSelect;
  sel.innerHTML = '';
  const list = ids.includes(byokCfg.model) || !byokCfg.model ? ids : [byokCfg.model, ...ids];
  for (const id of list) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = id;
    sel.appendChild(o);
  }
  sel.value = byokCfg.model;
  sel.hidden = false;
}

function initByokSettings(): void {
  renderByokSettings();
  el.byokModelSelect.addEventListener('change', () => {
    byokCfg.model = el.byokModelSelect.value;
    el.byokModel.value = byokCfg.model;
    persistByok();
  });
  el.byokProvider.addEventListener('change', async () => {
    const p = presetById(el.byokProvider.value);
    byokCfg = { ...byokCfg, presetId: p.id, kind: p.kind, baseUrl: p.baseUrl, model: p.defaultModel };
    persistByok();
    byokKey = await byokKeyStore.get(p.id);
    if (!byokKey) byokCfg.enabled = false;
    persistByok();
    el.byokModelList.innerHTML = '';
    el.byokModelSelect.hidden = true;
    byokStatus(el.byokTestStatus, '');
    renderByokSettings();
    refreshChatButtonVisibility();
  });
  el.byokBaseUrl.addEventListener('change', () => {
    byokCfg.baseUrl = normalizeBaseUrl(el.byokBaseUrl.value);
    persistByok();
  });
  el.byokModel.addEventListener('change', () => {
    byokCfg.model = el.byokModel.value.trim();
    persistByok();
    if (!el.byokModelSelect.hidden) el.byokModelSelect.value = byokCfg.model;
  });
  el.byokMaxCtx.addEventListener('change', () => {
    byokCfg.maxContextTokens = Math.max(2000, Math.min(900_000, parseInt(el.byokMaxCtx.value, 10) || DEFAULT_MAX_CONTEXT_TOKENS));
    persistByok();
    renderByokSettings();
  });
  el.byokSessionCap.addEventListener('change', () => {
    byokCfg.sessionTokenCap = Math.max(0, parseInt(el.byokSessionCap.value, 10) || 0);
    persistByok();
    renderByokSettings();
  });
  el.byokKeyLink.addEventListener('click', (e) => {
    e.preventDefault();
    const url = presetById(byokCfg.presetId).keyUrl;
    if (url) openExternal(url);
  });
  el.byokKeySave.addEventListener('click', async () => {
    const key = el.byokKey.value.trim();
    if (!key) { byokStatus(el.byokKeyStatus, 'Paste a key first.', 'error'); return; }
    try {
      await byokKeyStore.set(byokCfg.presetId, key);
      byokKey = key;
      el.byokKey.value = '';
      renderByokSettings();
      refreshChatButtonVisibility();
    } catch (err) {
      byokStatus(el.byokKeyStatus, errText(err), 'error');
    }
  });
  el.byokTest.addEventListener('click', async () => {
    const key = el.byokKey.value.trim() || byokKey;
    byokCfg.baseUrl = normalizeBaseUrl(el.byokBaseUrl.value || byokCfg.baseUrl);
    el.byokTest.disabled = true;
    byokStatus(el.byokTestStatus, 'Checking…');
    try {
      const ids = await listModels(byokCfg, key);
      el.byokModelList.innerHTML = '';
      for (const id of ids) {
        const o = document.createElement('option');
        o.value = id;
        el.byokModelList.appendChild(o);
      }
      fillByokModelSelect(ids);
      byokStatus(el.byokTestStatus, `Connected — ${ids.length} models available. Choose one from the dropdown below.`, 'ok');
    } catch (err) {
      byokStatus(el.byokTestStatus, errText(err), 'error');
    } finally {
      el.byokTest.disabled = false;
    }
  });
  el.byokEnabled.addEventListener('change', () => {
    if (el.byokEnabled.checked && !byokKey) {
      el.byokEnabled.checked = false;
      byokStatus(el.byokKeyStatus, 'Save an API key first.', 'error');
      return;
    }
    byokCfg.enabled = el.byokEnabled.checked;
    if (byokCfg.enabled && !byokCfg.acknowledged) {
      byokCfg.acknowledged = true;
      toast(`Text you ask about is sent to ${presetById(byokCfg.presetId).label}`);
    }
    persistByok();
    refreshChatButtonVisibility();
  });
  el.byokRemove.addEventListener('click', async () => {
    await byokKeyStore.remove(byokCfg.presetId);
    byokKey = '';
    byokCfg.enabled = false;
    persistByok();
    renderByokSettings();
    refreshChatButtonVisibility();
  });
  void byokKeyStore.get(byokCfg.presetId).then(k => {
    byokKey = k;
    renderByokSettings();
    refreshChatButtonVisibility();
  });
}

/* ------------------------------------------------------------------
   Daily journal — what was read each day, for an end-of-day reflection.
   Reading time + chapters are logged by journalTick() (called from the
   reading-stats timer); highlights, notes and new words are collected by
   date from the data that already exists. See ./journal for the model.
   ------------------------------------------------------------------ */
let journal: Journal = load<Journal>(KEY_JOURNAL, {});
let journalDay = dayKey();
let journalSaveTimer = 0;
let readText: ReadTextStore = load<ReadTextStore>(KEY_JOURNAL_TEXT, {});
pruneReadText(readText, dayKey());
/* Other devices' "Text you read", in sync chunks by `${day}|${device}|${bookKey}|${n}`
   (see readTextChunks); aged out on the same 45-day rule as the local log. */
const KEY_JOURNAL_TEXT_REMOTE = 'read.journal.text.remote';
let readTextRemote: Record<string, ReadTextChunk> = load<Record<string, ReadTextChunk>>(KEY_JOURNAL_TEXT_REMOTE, {});
{
  const cutoff = shiftDay(dayKey(), -45);
  for (const k of Object.keys(readTextRemote)) if (k < cutoff) delete readTextRemote[k];
}

/** One day's "Text you read": this device's log plus other devices', under journalView's book ids. */
function readTextView(day: string): ReadTextStore[string] {
  const others = Object.entries(readTextRemote).filter(([k]) => k.startsWith(`${day}|`)).map(([key, chunk]) => ({ key, chunk }));
  if (!others.length) return readText[day] ?? {};
  const idOf = new Map(library.filter(b => b.contentKey).map(b => [b.contentKey!, b.id]));
  return mergeReadText(readText[day], others, key => idOf.get(key));
}
let journalAiAbort: AbortController | null = null;

function persistJournalNow(): void {
  window.clearTimeout(journalSaveTimer);
  journalSaveTimer = 0;
  try { save(KEY_JOURNAL, journal); } catch { /* storage full — journal just won't persist */ }
  try { save(KEY_JOURNAL_TEXT, readText); } catch { /* storage full — the text log just won't persist */ }
}
function persistJournalSoon(): void {
  if (journalSaveTimer) return;
  journalSaveTimer = window.setTimeout(persistJournalNow, 20_000);
}

function journalTick(ms: number, date: string, at: number): void {
  const rec = currentBookRecord;
  if (!rec) return;
  recordReading(journal, date, {
    id: rec.id, title: rec.title, author: rec.author || '', format: activeFormat, progress: rec.progress || 0,
  }, studyPdf ? pdfChapterLabelForPage(currentPdfPage) : currentChapterLabel, ms, at);
  creditReadingStats(ms, date);
  persistJournalSoon();
}


/* ---- Exact text read (see ./journal): read-aloud / focus sentences and selections ---- */
let jrLastSentenceKey = '';
let jrLastBlock: Element | null = null;

function journalLogRead(text: string, newPara: boolean): void {
  const rec = currentBookRecord;
  if (!rec) return;
  const label = studyPdf ? pdfChapterLabelForPage(currentPdfPage) +
    (pdfHasOutline?' · p. '+currentPdfPage:'') : currentChapterLabel || el.progressChapter.textContent || '';
  if (addReadText(readText, dayKey(), rec.id, rec.title, label, text, newPara)) persistJournalSoon();
}

let pdfCaptureTimer:number|undefined;
function stopPdfCapture(){
  window.clearInterval(pdfCaptureTimer);
  pdfCaptureTimer=undefined;
}
function startPdfCapture(){
  stopPdfCapture();
  if(!studyPdf||localStorage.getItem('read.web.pdfJournal')!=='on')return;
  let previous:string|null=null, recorded:string|null=null;
  pdfCaptureTimer=window.setInterval(()=>{
    if(!studyPdf||ttsOn||document.hidden||!document.hasFocus()||el.html.dataset.screen!=='reader'||
       document.querySelector('dialog[open],.modal-backdrop:not([hidden])')){
      previous=null;return;
    }
    const stamp=studyPdf.access.stamp();
    const key=stamp&&dayKey()+stamp;
    if(key && key===previous && key!==recorded){
      const text=studyPdf.access.visible().text;
      if(text){journalLogRead(text,true);recorded=key;}
    }
    previous=key;
  },1500);
}

/** Called for every painted word in focus mode / read-aloud; logs each new sentence once. */
function journalNoteSentence(sStart: number, sEnd: number): void {
  if (sStart < 0 || sEnd < sStart || sEnd >= focusWords.length) return;
  if (!ttsOn && !focusModeOn) return;
  const id = currentBookRecord?.id || '';
  const key = (studyPdf?dayKey()+':'+studyPdf.voice.page+':':'') + id + ':' + sStart + ':' + sEnd + ':' + focusWords.length;
  if (key === jrLastSentenceKey) return;
  jrLastSentenceKey = key;
  const words: string[] = [];
  for (let i = sStart; i <= sEnd; i++) {
    const w = focusWords[i];
    words.push((w.node.textContent || '').slice(w.start, w.end));
  }
  const block = sentenceBlockAncestor(focusWords[sStart].node);
  const newPara = block !== jrLastBlock;
  jrLastBlock = block;
  journalLogRead(words.join(' '), newPara);
}

/** Called when the reader finishes selecting text by hand; a word or two is a lookup, not reading. */
function journalNoteSelection(text: string): void {
  const t = text.trim();
  if (t.split(/\s+/).length < 3) return;
  journalLogRead(t.slice(0, 3000), true);
}

function plainText(html: string): string {
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
}

function buildDaySummary(key: string): DaySummary {
  const [from, to] = dayRange(key);
  const inDay = (t: number | undefined) => typeof t === 'number' && t >= from && t < to;
  const day = journalView()[key];
  const books = day ? Object.values(day.books).sort((a, b) => a.firstAt - b.firstAt) : [];
  const highlights: DayHighlight[] = [];
  const notes: DayNote[] = [];
  const words: DayWord[] = [];
  for (const rec of library) {
    if ((rec as { newsTemp?: boolean }).newsTemp) continue;
    const marks = load<BookMarks>(KEY_MARKS(rec.id), { bookmarks: [], highlights: [] });
    for (const h of marks.highlights) {
      if (inDay(h.createdAt) && h.text) highlights.push({ book: rec.title, chapter: h.chapter, text: h.text });
    }
    for (const b of marks.bookmarks) {
      // Notes saved from the chat are bookmarks whose text starts with 💬.
      if (inDay(b.createdAt) && b.text.startsWith('💬')) notes.push({ book: rec.title, chapter: b.chapter, text: b.text.replace(/^💬\s*/, '') });
    }
    const vocab = load<VocabJournal>(KEY_VOCAB(rec.id), { words: [] });
    for (const w of vocab.words) {
      if (inDay(w.createdAt)) words.push({ book: rec.title, word: w.displayWord || w.word, definition: plainText(w.definition).slice(0, 160) });
    }
  }
  return {
    key, books, highlights, notes, words,
    totalSeconds: books.reduce((a, b) => a + b.seconds, 0),
  };
}

function renderJournal(): void {
  const today = dayKey();
  const s = buildDaySummary(journalDay);
  el.journalDate.textContent = journalDay === today ? `Today · ${formatDayLong(journalDay)}` : formatDayLong(journalDay);
  el.journalNext.disabled = journalDay >= today;
  el.journalToday.hidden = journalDay === today;

  el.journalWeek.innerHTML = weekStrip(journalView(), journalDay).map(d =>
    `<button type="button" class="journal-wd${d.key === journalDay ? ' is-active' : ''}" data-day="${d.key}"><span>${escapeHtml(d.label)}</span><b>${d.seconds ? formatDuration(d.seconds) : '–'}</b></button>`
  ).join('');

  const tile = (n: string, label: string) => `<div class="journal-tile"><b>${escapeHtml(n)}</b><span>${label}</span></div>`;
  $('journal-summary').innerHTML = tile(formatDuration(s.totalSeconds), 'journal time') +
    tile(String(s.books.length), s.books.length === 1 ? 'title' : 'titles') + tile(String(s.highlights.length), 'highlights') +
    tile(String(s.words.length), 'new words');
  const days = journalView();
  const streak = journalStreak(days,journalDay);
  $('journal-streak').textContent = streak ? `${streak}-day streak` : 'No activity yet';
  const bar = $<HTMLProgressElement>('journal-goal-bar');
  bar.value = 0;
  bar.dataset.seconds = String(s.totalSeconds);
  updateJournalGoal();
  renderActivityOverview();
  refreshExplore();
  let html = '';

  if (!s.books.length && !s.highlights.length && !s.notes.length && !s.words.length) {
    html += '<p class="journal-empty">Nothing recorded for this day.</p>';
  }
  if (s.books.length) {
    html += '<h4>What you read</h4><ul class="journal-books">' + s.books.map(b =>
      `<li><div class="journal-book-head"><strong>${escapeHtml(b.title)}</strong>${b.author ? `<span class="journal-muted"> — ${escapeHtml(b.author)}</span>` : ''}</div>` +
      `<div class="journal-muted">${formatDuration(b.seconds)} · ${escapeHtml(progressText(b))}</div>` +
      (b.sections.length ? `<div class="journal-sections">${b.sections.map(x => `<span>${escapeHtml(x)}</span>`).join('')}</div>` : '') + '</li>'
    ).join('') + '</ul>';
  }
  const ledger = readTextView(journalDay);
  const ledBooks = s.books.filter(b => ledger?.[b.id]?.sections.some(x => x.parts.length));
  if (ledBooks.length) {
    html += '<h4>Text you read</h4><p class="journal-muted">Logged while you used read-aloud, focus mode or selected text.</p>' + ledBooks.map(b => {
      const lb = ledger[b.id];
      const body = lb.sections.filter(x => x.parts.length).map(x =>
        (x.label ? '<h5>' + escapeHtml(x.label) + '</h5>' : '') + x.parts.map(p => '<p>' + escapeHtml(p) + '</p>').join('')
      ).join('');
      return '<details class="journal-read"><summary><strong>' + escapeHtml(b.title) + '</strong> <span class="journal-muted">· ' + readBookWords(lb).toLocaleString() + ' words</span></summary>' + body + '</details>';
    }).join('');
  }
  if (s.highlights.length) {
    html += '<h4>Highlights</h4>' + s.highlights.map(h =>
      `<blockquote class="journal-quote">${escapeHtml(h.text)}<cite>${escapeHtml(h.book)}${h.chapter ? ` › ${escapeHtml(h.chapter)}` : ''}</cite></blockquote>`
    ).join('');
  }
  if (s.notes.length) {
    html += '<h4>Notes</h4><ul class="journal-notes">' + s.notes.map(n =>
      `<li>${escapeHtml(n.text)}<div class="journal-muted">${escapeHtml(n.book)}${n.chapter ? ` › ${escapeHtml(n.chapter)}` : ''}</div></li>`
    ).join('') + '</ul>';
  }
  if (s.words.length) {
    html += '<h4>New words</h4><ul class="journal-words">' + s.words.map(w =>
      `<li><strong>${escapeHtml(w.word)}</strong>${w.definition ? ` — ${escapeHtml(w.definition)}` : ''}</li>`
    ).join('') + '</ul>';
  }
  el.journalContent.innerHTML = html;

  const d = journal[journalDay];
  el.journalReflection.value = d?.reflection || '';
  const ready = isCloudReady();
  el.journalAiBtn.hidden = !ready;
  el.journalAiNote.textContent = ready ? '' : 'Turn on Cloud AI (Settings → Cloud AI) to get an AI reflection on your day.';
  const ai = d?.aiReflection || '';
  el.journalAiOutput.hidden = !ai;
  el.journalAiOutput.innerHTML = ai ? renderAiMarkdown(ai) : '';
  el.journalAiAdd.hidden = !ai;
}

const otherActivity = remoteActivity();
function activityView() {
  return otherActivity.combine(sync?.readerAccount,
    new Map(syncedBooks().map(b=>[b.contentKey!,b.id])),journalActivity!.history,journalActivity!.segments);
}
// Derive the Journal's resume order without changing saved progress or library timestamps.
function activityLibrary(history:ReturnType<typeof activityView>['history']) {
  refreshReadingTimes();
  const latest = new Map(readingTimes);
  for (const day of Object.values(history)) for (const [id,t] of Object.entries(day)) {
    if (t.lastAt > (latest.get(id) || 0)) latest.set(id,t.lastAt);
  }
  return library.map(b => (latest.get(b.id) || 0) > (b.lastOpenedAt || 0)
    ? {...b,lastOpenedAt:latest.get(b.id)} : b);
}
function renderActivityOverview() {
  if (!journalActivity) return;
  $('activity-source').textContent = sharesActivity(sync?.readerAccount) ? 'Activity across devices' : 'Activity on this browser';
  const {history} = activityView();
  journalActivity.render(activityLibrary(history), journalDay, history, journalView()[journalDay]?.books);
}
let journalPanel = 'overview';
function refreshExplore() {
  if (!journalActivity || $('journal-explore').hidden) return;
  if (journalPanel === 'knowledge') {
    const key = journalDay;
    const [from,to] = dayRange(key);
    const extra = library.flatMap(book => {
      const marks = load<BookMarks>(KEY_MARKS(book.id), {highlights:[],bookmarks:[]});
      return marks.bookmarks.filter(b => b.createdAt >= from && b.createdAt < to && b.text && !b.text.startsWith('💬'))
        .map(b => ({kind:'Bookmark', source:[book.title,b.chapter].filter(Boolean).join(' · '), text:b.text}));
    });
    renderKnowledge($('journal-explore'), {
      summary:buildDaySummary(key), library, account:sync?.readerAccount, extra,
      async syncNow() {
        if (!sync?.readerAccount) return false;
        persistJournalNow();
        await sync.syncNow();
        return !!sync.readerAccount && !sync.status().lastError;
      },
      append(text) {
        if (key !== journalDay) return;
        const current = el.journalReflection.value;
        if (current.includes(text)) return toast('Already in your reflection');
        el.journalReflection.value = current + (current ? '\n\n' : '') + text;
        el.journalReflection.dispatchEvent(new Event('input'));
        persistJournalNow();
        showJournalPanel('entries');
        el.journalReflection.focus();
      },
      inbox() {
        const launch = $('connect-inbox');
        if (launch.hidden || !launch.onclick) return toast('Sign in to Read Sync and wait for Connect Inbox to load.');
        launch.click();
        document.querySelector('dialog.ci-dialog[open]')?.addEventListener('close', () => {
          if (!el.journalModal.hidden && journalPanel === 'knowledge') refreshExplore();
        }, {once:true});
      },
      async read(book) {
        const data = book.storedRelPath && await blobGet(book.storedRelPath);
        if (!data) throw Error('Not downloaded');
        return new TextDecoder().decode(data);
      },
    });
    return;
  }
  const activity = activityView();
  renderExplore($('journal-explore'), journalPanel, journalDay, journalView(), activityLibrary(activity.history), { ...journalActivity, ...activity }, key => {
    setJournalDay(key);
    showJournalPanel('timeline');
  });
}

function showJournalPanel(panel: string) {
  journalPanel = panel;
  const entries = panel === 'entries';
  $('journal-activity').hidden = panel !== 'overview';
  $('journal-explore').hidden = entries || panel === 'overview';
  el.journalContent.hidden = !entries;
  el.journalReflection.closest<HTMLElement>('.journal-reflection')!.hidden = !entries;
  document.querySelectorAll('.journal-switch button').forEach(button =>
    button.setAttribute('aria-pressed', String(button.id === 'journal-' + panel)));
  refreshExplore();
}

function openJournal(): void {
  tickJournalActivity();
  showJournalPanel('overview');
  el.journalModal.querySelector('.journal-body')!.scrollTop = 0;
  journalDay = dayKey();
  el.journalModal.hidden = false;
  renderJournal();
}

function closeJournal(): void {
  journalAiAbort?.abort();
  el.journalModal.hidden = true;
  persistJournalNow();
}

function setJournalDay(key: string): void {
  if (key > dayKey()) return;
  journalAiAbort?.abort();
  journalDay = key;
  renderJournal();
}

async function runJournalAi(): Promise<void> {
  if (journalAiAbort) { journalAiAbort.abort(); return; }
  if (!isCloudReady()) { toast('Turn on Cloud AI in Settings first'); return; }
  const key = journalDay;
  const s = buildDaySummary(key);
  if (!s.books.length && !s.highlights.length && !s.notes.length && !s.words.length && !el.journalReflection.value.trim()) {
    toast('Nothing to reflect on for this day yet');
    return;
  }
  const { system, user } = reflectionPrompt(s, el.journalReflection.value);
  journalAiAbort = new AbortController();
  el.journalAiBtn.textContent = 'Stop';
  el.journalAiOutput.hidden = false;
  el.journalAiOutput.textContent = 'Thinking…';
  el.journalAiAdd.hidden = true;
  let partial = '';
  try {
    checkSessionCap(estimateTokens(user) + 900);
    const answer = await byokChat(byokCfg, byokKey, [{ role: 'user', content: user }], {
      system, maxTokens: 900, temperature: 0.5, signal: journalAiAbort.signal,
      onToken: (t) => { partial += t; el.journalAiOutput.innerHTML = renderAiMarkdown(partial); },
    });
    byokSessionTokens += estimateTokens(user) + estimateTokens(answer);
    const d = (journal[key] ||= { books: {}, reflection: '' });
    d.aiReflection = answer;
    persistJournalNow();
    if (journalDay === key) { el.journalAiOutput.innerHTML = renderAiMarkdown(answer); el.journalAiAdd.hidden = false; }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      if (!partial.trim()) el.journalAiOutput.hidden = true;
    } else {
      el.journalAiOutput.textContent = errText(err);
    }
  } finally {
    journalAiAbort = null;
    el.journalAiBtn.textContent = 'Reflect with AI';
  }
}


// Browser download of a text file. Returns the file name.
async function saveTextFile(name: string, text: string): Promise<string | null> {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return name;
}

/* ---- Collect the text that was read today (for the Markdown export) ---- */
const EXPORT_WORDS_PER_BOOK = 6000;
const EXPORT_WORDS_TOTAL = 20000;

async function epubSectionsFrom(bytes: Uint8Array): Promise<{ label: string; text: string }[]> {
  const book = ePub(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) as any;
  const out: { label: string; text: string }[] = [];
  try {
    await book.ready;
    const labels = new Map<string, string>();
    const walk = (items: any[]) => { for (const it of items || []) { labels.set(String(it.href || '').split('#')[0], String(it.label || '').trim()); walk(it.subitems); } };
    try { walk((await book.loaded.navigation)?.toc || []); } catch { /* no TOC */ }
    const items: any[] = book.spine?.spineItems || [];
    for (let i = 0; i < items.length; i++) {
      try {
        const root: Element = await items[i].load(book.load.bind(book));
        const blocks = Array.from(root.querySelectorAll('p,li,h1,h2,h3,h4,blockquote'))
          .map(e => (e.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
        const text = (blocks.length ? blocks.join('\n\n') : (root.textContent || '').replace(/\s+/g, ' ')).trim();
        const heading = root.querySelector('h1,h2,h3')?.textContent?.trim();
        if (text.length >= 40) out.push({ label: labels.get(String(items[i].href).split('#')[0]) || heading || `Section ${i + 1}`, text });
        items[i].unload?.();
      } catch { /* unreadable spine item */ }
    }
  } finally {
    try { book.destroy(); } catch { /* ignore */ }
  }
  return out;
}

async function readExcerptFor(rec: BookRecord, b: { sections: string[]; startProgress: number; endProgress: number }): Promise<{ label: string; text: string } | null> {
  if (rec.cloudOnly) return null;            // not downloaded here: don't fetch a whole book for an excerpt
  const bytes = await readBookBytes(rec);
  const fmt = rec.format || getBookFormat(rec);
  const lo = Math.min(b.startProgress, b.endProgress);
  const hi = Math.max(b.startProgress, b.endProgress);

  if (fmt === 'epub') {
    let secs: { label: string; text: string }[];
    if (currentBookRecord?.id === rec.id && currentBook) {
      secs = (await gatherBookSections()).map(s => ({ label: s.label, text: s.text }));
    } else {
      secs = await epubSectionsFrom(bytes);
    }
    if (!secs.length) return null;
    let picked = secs.filter(s => b.sections.includes(s.label));
    if (!picked.length) {
      const i0 = Math.min(secs.length - 1, Math.floor(lo * secs.length));
      const i1 = Math.max(i0, Math.min(secs.length - 1, Math.ceil(hi * secs.length) - 1));
      picked = secs.slice(i0, i1 + 1);
    }
    return { label: picked.map(s => s.label).join('; '), text: picked.map(s => s.text).join('\n\n') };
  }

  if (fmt === 'pdf') {
    const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
    const doc = await task.promise;
    try {
      const n = doc.numPages;
      const p0 = Math.min(n, Math.floor(lo * n) + 1);
      const p1 = Math.min(n, Math.max(p0, Math.ceil(hi * n)), p0 + 14);
      const parts: string[] = [];
      for (let p = p0; p <= p1; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        parts.push(tc.items.map(it => (it as { str?: string }).str || '').join(' ').replace(/\s+/g, ' ').trim());
      }
      return { label: p0 === p1 ? `Page ${p0}` : `Pages ${p0}–${p1}`, text: parts.filter(Boolean).join('\n\n') };
    } finally {
      void task.destroy();
    }
  }

  // txt / md / pasted text / saved web article
  const full = new TextDecoder().decode(bytes);
  const text = sliceByProgress(full, lo, hi);
  return text ? { label: `${Math.round(lo * 100)}% → ${Math.round(hi * 100)}%`, text } : null;
}

async function collectExcerpts(s: DaySummary): Promise<DayExcerpt[]> {
  const out: DayExcerpt[] = [];
  let budget = EXPORT_WORDS_TOTAL;
  for (const b of s.books) {
    if (budget <= 0) break;
    const led = readTextView(s.key)[b.id];
    let ledWords = 0;
    if (led) {
      for (const sec of led.sections) {
        if (budget <= 0 || !sec.parts.length) continue;
        const capped = capWords(sec.parts.join('\n\n'), Math.min(EXPORT_WORDS_PER_BOOK, budget));
        const n = capped.text.split(/\s+/).filter(Boolean).length;
        budget -= n;
        ledWords += n;
        out.push({ book: b.title, label: sec.label, text: capped.text, truncated: capped.truncated, exact: true });
      }
      // Whatever was logged while reading is the record; the estimate below is only for books with no log.
      if (ledWords > 0) continue;
    }
    const rec = library.find(r => r.id === b.id);
    if (!rec) continue;
    try {
      const ex = await readExcerptFor(rec, b);
      if (!ex || !ex.text.trim()) continue;
      const capped = capWords(ex.text, Math.min(EXPORT_WORDS_PER_BOOK, budget));
      budget -= capped.text.split(/\s+/).filter(Boolean).length;
      out.push({ book: b.title, label: ex.label, text: capped.text, truncated: capped.truncated });
    } catch (err) {
      console.warn('journal: could not read text for', b.title, err);
    }
  }
  return out;
}

function updateJournalGoal() {
  const goal = Number($<HTMLSelectElement>('journal-goal').value);
  const bar = $<HTMLProgressElement>('journal-goal-bar');
  bar.hidden = !goal;
  bar.max = goal * 60 || 1;
  bar.value = Number(bar.dataset.seconds || 0);
}

function initJournal(): void {
  const goal = $<HTMLSelectElement>('journal-goal');
  goal.value = String(load('read.web.journalGoal', 0));
  goal.onchange = () => {
    save('read.web.journalGoal', Number(goal.value));
    updateJournalGoal();
  };
  document.querySelectorAll<HTMLButtonElement>('.journal-switch button').forEach(button => {
    button.onclick = () => showJournalPanel(button.id.slice('journal-'.length));
  });
  $('journal-scope').onchange = renderActivityOverview;
  el.journalBtn.addEventListener('click', openJournal);
  document.querySelector('.sidebar-streak')?.addEventListener('click', openJournal);
  document.getElementById('reader-stats')?.addEventListener('click', openJournal);
  el.closeJournalBtn.addEventListener('click', closeJournal);
  el.journalModal.addEventListener('click', (e) => { if (e.target === el.journalModal) closeJournal(); });
  el.journalPrev.addEventListener('click', () => setJournalDay(shiftDay(journalDay, -1)));
  el.journalNext.addEventListener('click', () => setJournalDay(shiftDay(journalDay, 1)));
  el.journalToday.addEventListener('click', () => setJournalDay(dayKey()));
  el.journalWeek.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-day]');
    if (b?.dataset.day) setJournalDay(b.dataset.day);
  });
  el.journalReflection.addEventListener('input', () => {
    const d = (journal[journalDay] ||= { books: {}, reflection: '' });
    d.reflection = el.journalReflection.value;
    persistJournalSoon();
  });
  el.journalAiBtn.addEventListener('click', () => { void runJournalAi(); });
  el.journalAiAdd.addEventListener('click', () => {
    const ai = journal[journalDay]?.aiReflection;
    if (!ai) return;
    const cur = el.journalReflection.value.trim();
    el.journalReflection.value = `${cur}${cur ? '\n\n' : ''}**AI reflection**\n\n${ai}`;
    el.journalReflection.dispatchEvent(new Event('input'));
    toast('Added to your reflection');
  });
  el.journalExportBtn.addEventListener('click', async () => {
    el.journalExportBtn.disabled = true;
    toast('Preparing the file…');
    const summary = buildDaySummary(journalDay);
    try { summary.excerpts = await collectExcerpts(summary); } catch (err) { console.warn('journal excerpts failed:', err); }
    const md = exportMarkdown(summary, el.journalReflection.value);
    const name = `reading-journal-${journalDay}.md`;
    try {
      const saved = await saveTextFile(name, md);
      if (saved) toast(`Saved ${name}`);
    } catch (err) {
      console.error('journal export failed:', err);
      toast("Couldn't save the file");
    } finally {
      el.journalExportBtn.disabled = false;
    }
  });
  el.journalCopyBtn.addEventListener('click', async () => {
    const md = summaryMarkdown(buildDaySummary(journalDay), el.journalReflection.value);
    try { await navigator.clipboard.writeText(md); toast('Day copied as Markdown'); }
    catch { toast("Couldn't access the clipboard"); }
  });
  // Don't lose the last few seconds of reading if the window is closed.
  document.addEventListener('visibilitychange', () => { if (document.hidden) persistJournalNow(); });
  window.addEventListener('beforeunload', persistJournalNow);
}

/* ------------------------------------------------------------------
   Pronounce — plays a single word through the local Piper voice model.
   Shared by the dictionary popover (word lookup) and the vocab review
   card, same reasoning as the AI controller above: identical synth +
   playback + busy-state handling, two call sites.

   Reuses the same Piper synthesis as read-aloud chunks rather
   than any new backend command — a single word is just a very short chunk.
   Length scale is pinned to 1.0 regardless of the reader's TTS speed
   setting, since a pronunciation check should sound natural, not sped up.
   ------------------------------------------------------------------ */
let pronounceAudio: HTMLAudioElement | null = null;
let pronounceAudioUrl: string | null = null;
let pronounceInFlight = false;

function stopPronounce(): void {
  if (pronounceAudio) {
    pronounceAudio.pause();
    pronounceAudio = null;
  }
  if (pronounceAudioUrl) {
    URL.revokeObjectURL(pronounceAudioUrl);
    pronounceAudioUrl = null;
  }
}

// Shows/hides a pronounce button for `word`, mirroring how prepareAiExplain
// gates the AI button on isLlmReady(). Call whenever the surface starts
// showing a new word; also stops any pronunciation still playing for the
// previous word.
function preparePronounceBtn(btn: HTMLButtonElement, word: string): void {
  stopPronounce();
  const offer = isPiperReady() && !!ttsSettings.piperVoicePath && !!word && word.trim().length > 0;
  btn.hidden = !offer;
  btn.disabled = false;
  btn.classList.remove('is-busy');
  btn.dataset.word = word;
}

async function pronounceWord(word: string, btn: HTMLButtonElement): Promise<void> {
  const text = word.trim();
  if (!text || pronounceInFlight || !ttsSettings.piperVoicePath) return;

  stopPronounce();
  pronounceInFlight = true;
  btn.disabled = true;
  btn.classList.add('is-busy');

  try {
    const wavBytes = await piperSynthesize(text, ttsSettings.piperVoicePath);
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    pronounceAudio = audio;
    pronounceAudioUrl = url;
    audio.addEventListener('ended', () => {
      if (pronounceAudioUrl === url) { URL.revokeObjectURL(url); pronounceAudioUrl = null; }
      if (pronounceAudio === audio) pronounceAudio = null;
    });
    await audio.play();
  } catch (err) {
    console.error('pronounce failed:', err);
    toast(`Couldn't pronounce "${text}": ${String(err)}`);
  } finally {
    pronounceInFlight = false;
    btn.disabled = false;
    btn.classList.remove('is-busy');
  }
}

function showSelectionPopover(pageX: number, pageY: number) {
  const p = el.selectionPopover;
  $('popover-define').hidden = dictionaryMode === 'off' || !dictionaryWord(pendingSelectionText);
  el.popoverAsk.hidden = !isCloudReady();
  p.hidden = false;
  const w = p.offsetWidth;
  const h = p.offsetHeight;
  p.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, pageX - w / 2))}px`;
  p.style.top  = `${Math.max(8, Math.min(innerHeight - h - 8, pageY - h < 8 ? pageY + 48 : pageY - h))}px`;
}
function hideSelectionPopover() {
  el.selectionPopover.hidden = true;
  pendingSelectionCfi = null;
  pendingSelectionText = '';
}

function addHighlight(color: HighlightColor) {
  if (currentTextElement && currentBookRecord && pendingSelectionCfi?.startsWith('dom:')) {
    const cfi=pendingSelectionCfi,text=pendingSelectionText;
    const existing=currentMarks.highlights.findIndex(h=>h.cfi===cfi);
    if(existing>=0)currentMarks.highlights[existing]={...currentMarks.highlights[existing],color};
    else currentMarks.highlights.push({cfi,color,text,chapter:currentChapterLabel,createdAt:Date.now()});
    if(settings.lastHighlightColor!==color){settings.lastHighlightColor=color;persistSettings();}
    save(KEY_MARKS(currentBookRecord.id),currentMarks);
    paintTextHighlights();hideSelectionPopover();window.getSelection()?.removeAllRanges();toast('Highlighted');return;
  }
  if (!currentRendition || !currentBookRecord || !pendingSelectionCfi) return;
  const cfi = pendingSelectionCfi;
  const text = pendingSelectionText;
  if (settings.lastHighlightColor !== color) {
    settings.lastHighlightColor = color;
    persistSettings();
  }

  const hex: Record<HighlightColor, string> = {
    yellow: 'rgba(253, 230, 138, 0.55)',
    green:  'rgba(187, 247, 208, 0.55)',
    blue:   'rgba(191, 219, 254, 0.55)',
    pink:   'rgba(251, 207, 232, 0.55)',
  };
  try {
    currentRendition.annotations.add('highlight', cfi, {}, undefined, `hl-${color}`, {
      'background-color': hex[color],
      'mix-blend-mode': 'multiply',
      'border-radius': '2px',
    });
  } catch (e) { console.error(e); }

  const existing = currentMarks.highlights.findIndex(h => h.cfi === cfi);
  if (existing >= 0) currentMarks.highlights[existing] = { ...currentMarks.highlights[existing], color };
  else currentMarks.highlights.push({
    cfi, color, text, chapter: currentChapterLabel, createdAt: Date.now(),
  });
  save(KEY_MARKS(currentBookRecord.id), currentMarks);
  hideSelectionPopover();
  toast('Highlighted');
}

function removePendingHighlight() {
  if(currentTextElement&&currentBookRecord&&pendingSelectionCfi?.startsWith('dom:')){
    currentMarks.highlights=currentMarks.highlights.filter(h=>h.cfi!==pendingSelectionCfi);
    save(KEY_MARKS(currentBookRecord.id),currentMarks);paintTextHighlights();
    hideSelectionPopover();toast('Highlight removed');return;
  }
  if (!currentRendition || !currentBookRecord || !pendingSelectionCfi) return;
  try { currentRendition.annotations.remove(pendingSelectionCfi, 'highlight'); } catch {}
  currentMarks.highlights = currentMarks.highlights.filter(h => h.cfi !== pendingSelectionCfi);
  save(KEY_MARKS(currentBookRecord.id), currentMarks);
  hideSelectionPopover();
  toast('Highlight removed');
}

function reapplyHighlights() {
  if(currentTextElement){paintTextHighlights();return;}
  if (!currentRendition) return;
  const hex: Record<HighlightColor, string> = {
    yellow: 'rgba(253, 230, 138, 0.55)',
    green:  'rgba(187, 247, 208, 0.55)',
    blue:   'rgba(191, 219, 254, 0.55)',
    pink:   'rgba(251, 207, 232, 0.55)',
  };
  for (const h of currentMarks.highlights) {
    if (h.cfi.startsWith('koreader:')) continue;
    try {
      currentRendition.annotations.add('highlight', h.cfi, {}, undefined, `hl-${h.color}`, {
        'background-color': hex[h.color],
        'mix-blend-mode': 'multiply',
        'border-radius': '2px',
      });
    } catch { /* stale cfi */ }
  }
}

/* ============================================================
   Chrome auto-hide (mouse near top/bottom edges)
   ============================================================ */
function startChromeAutoHide() {
  el.html.dataset.chrome = 'hidden';
  // Remove first in case a previous openReader() left one behind — otherwise
  // each book-open would stack another mousemove handler on document.
  document.removeEventListener('mousemove', onReaderMouseMove);
  document.addEventListener('mousemove', onReaderMouseMove);
}

function onReaderMouseMove(e: MouseEvent) {
  if (el.html.dataset.screen !== 'reader') return;
  const nearTop = e.clientY < 80;
  const nearBottom = e.clientY > window.innerHeight - 80;
  if (nearTop || nearBottom) {
    el.html.dataset.chrome = 'visible';
    clearTimeout(hideChromeTimer);
    hideChromeTimer = window.setTimeout(() => {
      if (el.tocDrawer.hidden && el.typographyDrawer.hidden) {
        el.html.dataset.chrome = 'hidden';
      }
    }, 2500);
  }
}

/* ============================================================
   Footnote Popovers
   ============================================================ */
async function showFootnote(href: string, clientX: number, clientY: number) {
  if (!currentBook) return;
  try {
    const [path, id] = href.split('#');
    const doc = await currentBook.load(path) as Document;
    const target = id ? doc.getElementById(id) : doc.body;
    if (target) {
      el.footnoteContent.innerHTML = target.innerHTML;
      const p = el.footnotePopover;
      p.hidden = false;
      const w = 320;
      const h = p.offsetHeight || 200;
      p.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, clientX - w / 2))}px`;
      p.style.top  = `${Math.max(8, clientY - h - 20)}px`;
    }
  } catch (err) {
    console.error('Failed to load footnote:', err);
  }
}

function hideFootnotePopover() {
  el.footnotePopover.hidden = true;
}

/* ============================================================
   Reading Stats

   One clock feeds the dashboard, journal and streak.
   ============================================================ */
let readingAccumulatorMs = 0;
let journalActivity: ReturnType<typeof createJournalActivity> | undefined;
const readerInput = () => {
  if (el.journalModal.hidden) journalActivity?.input();
};

function tickJournalActivity() {
  if (!currentBookRecord || el.html.dataset.screen !== 'reader') return;
  const audio = cachedPlayback?.audio || piperAudio;
  const listening = ttsOn && !ttsPaused && (audio
    ? !audio.paused && !audio.ended && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    : ttsSettings.engine === 'system' && isTtsSupported() && speechSynthesis.speaking && !speechSynthesis.paused);
  journalActivity?.tick(listening, el.journalModal.hidden && !document.hidden && document.hasFocus());
}

function stopJournalActivity() {
  tickJournalActivity();
  journalActivity?.stop();
  if (journalSaveTimer) { persistJournalNow(); sync?.noteChanged(1500); }
}

function creditReadingStats(ms: number, today: string) {
  if (stats.todayDate !== today) {
    if (stats.todayDate) {
      const diffDays = Math.round(
        (new Date(today).getTime() - new Date(stats.todayDate).getTime()) / 86400000
      );
      stats.streakDays = diffDays === 1 ? stats.streakDays + 1 : 1;
    } else {
      stats.streakDays = 1;
    }
    stats.todayDate = today;
    stats.todayMins = 0;
    readingAccumulatorMs = 0;
    persistStats();
    updateStatsUI();
  }
  readingAccumulatorMs += ms;
  if (readingAccumulatorMs >= 60000) {
    const mins = Math.floor(readingAccumulatorMs / 60000);
    stats.todayMins += mins;
    readingAccumulatorMs -= mins * 60000;
    persistStats();
    updateStatsUI();
  }
}

function journalStreak(days: Journal, day: string) {
  let streak = 0;
  for (let key = day; days[key] && Object.values(days[key].books).some(b => b.seconds > 0); key = shiftDay(key,-1)) streak++;
  return streak;
}

function updateStatsUI() {
  const days = journalView();
  const today = dayKey();
  const seconds = Object.values(days[today]?.books || {}).reduce((sum,b)=>sum+b.seconds,0);
  const mins = seconds ? Math.round(seconds / 60) : stats.todayDate === today ? stats.todayMins : 0;
  const streak = Object.keys(days).length ? journalStreak(days,today) : stats.streakDays;
  el.statsMins.textContent = `${mins}m`;
  el.statsStreak.textContent = `${streak}d`;
  if (el.sidebarStreakTitle) el.sidebarStreakTitle.textContent = `${streak}-day streak`;
  if (el.sidebarStreakToday) el.sidebarStreakToday.textContent = `${mins} min today`;
  renderStreakWeek(days);
}

function renderStreakWeek(days:Journal): void {
  if (!el.sidebarStreakWeek) return;
  const labels = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const today = new Date();

  el.sidebarStreakWeek.innerHTML = '';

  for (let offset = 6; offset >= 0; offset--) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const isToday = offset === 0;
    const filled = Object.values(days[dayKey(date)]?.books || {}).some(b=>b.seconds>0);

    const day = document.createElement('div');
    day.className = 'streak-day' + (filled ? ' is-filled' : '') + (isToday ? ' is-today' : '');

    const bar = document.createElement('span');
    bar.className = 'streak-bar';

    const label = document.createElement('span');
    label.className = 'streak-day-label';
    label.textContent = labels[date.getDay()];

    day.appendChild(bar);
    day.appendChild(label);
    el.sidebarStreakWeek.appendChild(day);
  }
}

/* ============================================================
   Vocabulary Journal + SRS

   Dictionary lookups drop straight into a per-book journal.
   The user can review them with a lightweight SM-2 style
   spaced-repetition scheduler.

   SM-2 rating scale (adapted from the classic SuperMemo 2):
     1 = Again  → reset interval, penalize ease
     3 = Good   → keep ease, promote interval
     5 = Easy   → boost ease, longer interval
   ============================================================ */
const SRS_MIN_EASE = 1.3;

function loadVocab(bookId: string): VocabJournal {
  return load<VocabJournal>(KEY_VOCAB(bookId), { words: [] });
}

function persistVocab() {
  if (!currentBookRecord) return;
  save(KEY_VOCAB(currentBookRecord.id), currentVocab);
}

type VocabCandidate = { display: string; definitionHtml: string; phonetic?: string; context?: string };

// The word currently shown in the meaning popover. Looking a word up no
// longer saves it — the user opts in with the popover's "Add to vocabulary"
// button, which saves this candidate.
let pendingVocabCandidate: VocabCandidate | null = null;

function offerVocabEntry(entry: { display: string; definitionHtml: string; phonetic?: string }) {
  // Capture the sentence now: the module-level context can change before the click.
  pendingVocabCandidate = { ...entry, context: pendingSelectionContext };
  el.dictVocabBtn.hidden = !currentBookRecord;
  syncVocabBtn();
}

function isWordInVocab(display: string): boolean {
  const canonical = display.trim().toLowerCase();
  return currentVocab.words.some(w => w.word === canonical);
}

function syncVocabBtn() {
  const cand = pendingVocabCandidate;
  const saved = !!cand && isWordInVocab(cand.display);
  el.dictVocabBtn.classList.toggle('is-saved', saved);
  el.dictVocabBtn.title = saved ? 'In your vocabulary — click to remove' : 'Save this word for review';
  el.dictVocabLabel.textContent = saved ? 'In vocabulary' : 'Add to vocabulary';
  repositionDictPopover();
}

function toggleVocabCandidate() {
  const cand = pendingVocabCandidate;
  if (!cand) return;
  if (isWordInVocab(cand.display)) {
    removeVocabEntry(cand.display.trim().toLowerCase());
    toast(`Removed "${cand.display}" from vocabulary`);
  } else {
    saveVocabEntry(cand);
  }
  syncVocabBtn();
}

function saveVocabEntry(entry: VocabCandidate) {
  if (!currentBookRecord) return;
  const canonical = entry.display.trim().toLowerCase();
  if (!canonical) return;

  // The sentence containing the word — grabbed by onSelected before the
  // async dictionary lookup fired. May be empty if the user triggered the
  // save through some other path (long-press without selection etc.).
  const context = entry.context ?? pendingSelectionContext;

  const existing = currentVocab.words.find(w => w.word === canonical);
  if (existing) {
    // Refresh the definition — the API result may have improved between
    // lookups, and the chapter/context of the newer sighting is more
    // relevant to a reader who just re-encountered the word.
    existing.definition = entry.definitionHtml;
    if (entry.phonetic) existing.phonetic = entry.phonetic;
    existing.chapter = currentChapterLabel || existing.chapter;
    if (context) existing.context = context;
    persistVocab();
    refreshVocabPanelIfOpen();
    return;
  }

  const now = Date.now();
  currentVocab.words.push({
    word: canonical,
    displayWord: entry.display,
    definition: entry.definitionHtml,
    phonetic: entry.phonetic,
    chapter: currentChapterLabel || '',
    context: context || undefined,
    createdAt: now,
    reviewCount: 0,
    ease: 2.5,
    interval: 0,
    dueAt: now,                 // brand-new cards are due immediately
  });
  persistVocab();
  refreshVocabPanelIfOpen();
  scheduleVocabHighlightRefresh();
  toast(`Saved "${entry.display}" to vocabulary`);
}

function removeVocabEntry(canonical: string) {
  currentVocab.words = currentVocab.words.filter(w => w.word !== canonical);
  persistVocab();
  refreshVocabPanelIfOpen();
  scheduleVocabHighlightRefresh();
}

// SM-2 update. `rating` is 1 (Again), 3 (Good), or 5 (Easy).
// Returns the mutated word for chaining.
function sm2Update(w: VocabWord, rating: 1 | 3 | 5): VocabWord {
  const now = Date.now();

  if (rating < 3) {
    // Lapse — restart the interval, moderate penalty on ease.
    w.interval = 0;
    w.reviewCount = 0;
    w.ease = Math.max(SRS_MIN_EASE, w.ease - 0.2);
    // Show again in ~1 minute so it stays in the current session queue.
    w.dueAt = now + 60_000;
  } else {
    // Successful recall — promote interval.
    if (w.reviewCount === 0)      w.interval = 1;
    else if (w.reviewCount === 1) w.interval = rating === 5 ? 4 : 3;
    else                          w.interval = Math.round(w.interval * w.ease);

    // Standard SM-2 ease adjustment.
    const q = rating;             // 3 or 5 in our reduced scale
    w.ease = Math.max(SRS_MIN_EASE, w.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
    w.reviewCount++;
    w.dueAt = now + w.interval * 86_400_000;
  }
  w.lastReviewedAt = now;
  return w;
}

// Human-readable preview of "when will this card next be due" for the rating buttons.
function sm2Preview(w: VocabWord, rating: 1 | 3 | 5): string {
  if (rating < 3) return '< 1m';
  if (w.reviewCount === 0)      return '1d';
  if (w.reviewCount === 1)      return rating === 5 ? '4d' : '3d';
  const nextInterval = Math.round(w.interval * w.ease);
  if (nextInterval < 30) return `${nextInterval}d`;
  return `${Math.round(nextInterval / 30)}mo`;
}

function dueVocab(): VocabWord[] {
  const now = Date.now();
  return currentVocab.words.filter(w => w.dueAt <= now);
}

/* --- Daily new-card cap ---------------------------------------------- */

function todayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadVocabStats(): VocabDailyStats {
  const raw = load<VocabDailyStats>(KEY_VOCAB_STATS, { date: '', newCardsIntroduced: 0 });
  const today = todayDateStr();
  if (raw.date !== today) {
    // Day rolled over — reset the counter.
    return { date: today, newCardsIntroduced: 0 };
  }
  return raw;
}

function saveVocabStats(stats: VocabDailyStats): void {
  save(KEY_VOCAB_STATS, stats);
}

function remainingNewCardsToday(): number {
  const stats = loadVocabStats();
  return Math.max(0, NEW_CARDS_PER_DAY_CAP - stats.newCardsIntroduced);
}

function bumpNewCardsIntroduced(): void {
  const stats = loadVocabStats();
  stats.newCardsIntroduced++;
  saveVocabStats(stats);
}

/* --- Cross-book aggregation ------------------------------------------ */

// A review card enriched with its origin so the modal can show the source
// book and the rate handler can save updates back to the right journal.
type CrossBookVocabWord = VocabWord & { bookId: string; bookTitle: string };

// Load every book's journal, filter to due cards, and tag with book origin.
// This is the source for the "Review vocabulary" flow launched from the
// library screen (and from within a book — the source book's cards
// naturally appear).
function loadAllDueVocab(): CrossBookVocabWord[] {
  const now = Date.now();
  const all: CrossBookVocabWord[] = [];
  for (const book of library) {
    const journal = loadVocab(book.id);
    for (const w of journal.words) {
      if (w.dueAt <= now) {
        all.push({ ...w, bookId: book.id, bookTitle: book.title });
      }
    }
  }
  return all;
}

// Apply the daily new-card cap. Splits `due` into (already-reviewed) and
// (new = reviewCount 0), then takes only `remainingNewCardsToday()` new
// cards. Reviewed cards are never capped — they're already learned and
// should be maintained.
function applyDailyCap(due: CrossBookVocabWord[]): CrossBookVocabWord[] {
  const remaining = remainingNewCardsToday();
  const reviews: CrossBookVocabWord[] = [];
  const news: CrossBookVocabWord[] = [];
  for (const w of due) {
    if (w.reviewCount === 0) news.push(w);
    else reviews.push(w);
  }
  return reviews.concat(news.slice(0, remaining));
}

// Persist a mutation on a card back to its source book's journal. Handles
// the case where the mutated card belongs to the currently-open book (in
// which case currentVocab is the live copy).
function persistCrossBookUpdate(card: CrossBookVocabWord): void {
  if (currentBookRecord && card.bookId === currentBookRecord.id) {
    // Same book as currently loaded — mutate in place; the review card's
    // reference is already a copy that we now write back.
    const live = currentVocab.words.find(w => w.word === card.word);
    if (live) {
      live.ease = card.ease;
      live.interval = card.interval;
      live.reviewCount = card.reviewCount;
      live.dueAt = card.dueAt;
      live.lastReviewedAt = card.lastReviewedAt;
    }
    persistVocab();
    return;
  }
  // Different book — load, mutate, save.
  const journal = loadVocab(card.bookId);
  const live = journal.words.find(w => w.word === card.word);
  if (live) {
    live.ease = card.ease;
    live.interval = card.interval;
    live.reviewCount = card.reviewCount;
    live.dueAt = card.dueAt;
    live.lastReviewedAt = card.lastReviewedAt;
    save(KEY_VOCAB(card.bookId), journal);
  }
}

// Delete a review card's word from its source book's journal entirely —
// the review-modal counterpart to removeVocabEntry(), which only ever
// operates on the currently-open book's journal (currentVocab). A
// cross-book "Review all" session can show a card from a book that isn't
// open, so deletion needs the same same-book/other-book branch as
// persistCrossBookUpdate above.
function deleteCrossBookVocabWord(card: CrossBookVocabWord): void {
  if (currentBookRecord && card.bookId === currentBookRecord.id) {
    currentVocab.words = currentVocab.words.filter(w => w.word !== card.word);
    persistVocab();
    refreshVocabPanelIfOpen();
    scheduleVocabHighlightRefresh();
    return;
  }
  const journal = loadVocab(card.bookId);
  journal.words = journal.words.filter(w => w.word !== card.word);
  save(KEY_VOCAB(card.bookId), journal);
}

function refreshVocabPanelIfOpen() {
  // Only rebuild if the drawer is showing the vocab panel — avoids DOM
  // churn every time a word is looked up during quiet reading.
  if (!el.vocabPanel.hidden) renderVocabList();
}

function renderVocabList() {
  const total = currentVocab.words.length;
  const due = dueVocab().length;
  el.vocabCount.textContent = total === 0 ? '0 words' : `${total} word${total === 1 ? '' : 's'}`;
  el.vocabDueCount.textContent = `${due} due`;
  el.vocabReviewBtn.disabled = due === 0;

  el.vocabList.innerHTML = '';
  if (total === 0) {
    el.vocabList.innerHTML = '<div class="mark-empty">No vocabulary yet.<br>Look up a word while reading, then tap “Add to vocabulary”.</div>';
    return;
  }

  // Due cards float to the top; within each bucket, most recently added first.
  const now = Date.now();
  const sorted = [...currentVocab.words].sort((a, b) => {
    const aDue = a.dueAt <= now ? 0 : 1;
    const bDue = b.dueAt <= now ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    return b.createdAt - a.createdAt;
  });

  for (const w of sorted) {
    const li = document.createElement('li');
    li.className = 'vocab-item';
    const isDue = w.dueAt <= now;
    const dueLabel = isDue ? 'due' : formatDueIn(w.dueAt - now);

    li.innerHTML = `
      <div class="vocab-word-row">
        <span class="vocab-word">${escapeHtml(w.displayWord)}</span>
        ${w.phonetic ? `<span class="vocab-phonetic">${escapeHtml(w.phonetic)}</span>` : ''}
        <span class="vocab-due-badge ${isDue ? 'due' : ''}">${dueLabel}</span>
      </div>
      <div class="vocab-def">${stripHtml(w.definition)}</div>
      <button class="vocab-remove" title="Remove from vocabulary" data-word="${escapeHtml(w.word)}">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
      </button>
    `;
    el.vocabList.appendChild(li);
  }

  // Delegate remove-clicks — one listener per row is a lot of listeners.
  el.vocabList.querySelectorAll<HTMLButtonElement>('.vocab-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const w = btn.dataset.word;
      if (w) removeVocabEntry(w);
    });
  });
}

function formatDueIn(ms: number): string {
  const days = Math.round(ms / 86_400_000);
  if (days < 1) return '< 1d';
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

function stripHtml(html: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return tmp.textContent || '';
}

/* --- Review session -------------------------------------------------- */
// The queue holds CrossBookVocabWord regardless of whether the session
// started from a single book (drawer button) or the library (Review all
// button). Single-book reviews are just the trivial one-book case of the
// aggregated flow.
let reviewQueue: CrossBookVocabWord[] = [];
let reviewIdx = 0;
let reviewSessionDone = 0;

// Open a review session. `scope` controls whether we pull from every book
// (library-level "Review vocabulary") or just the currently open one
// (in-book Review button in the drawer).
function openVocabReview(scope: 'current' | 'all' = 'current') {
  let candidates: CrossBookVocabWord[];
  if (scope === 'all') {
    candidates = loadAllDueVocab();
  } else if (currentBookRecord) {
    // Tag single-book cards with the same shape so downstream code has one
    // path — the aggregation is a no-op for a single book.
    candidates = dueVocab().map(w => ({
      ...w,
      bookId: currentBookRecord!.id,
      bookTitle: currentBookRecord!.title,
    }));
  } else {
    candidates = [];
  }

  // Apply the daily new-card cap before shuffling — new cards over the
  // limit stay held back until tomorrow.
  reviewQueue = applyDailyCap(candidates);

  if (reviewQueue.length === 0) {
    el.vocabReviewModal.hidden = false;
    showReviewEmpty();
    return;
  }
  // Randomize so consecutive sessions don't always start with the same word.
  reviewQueue.sort(() => Math.random() - 0.5);
  reviewIdx = 0;
  reviewSessionDone = 0;
  el.vocabReviewModal.hidden = false;
  showReviewCard();
}

function closeVocabReview() {
  el.vocabReviewModal.hidden = true;
  reviewQueue = [];
  vocabAi.reset();
  stopPronounce();
  refreshVocabPanelIfOpen();
  // The library button's count may have changed if we rated any cards.
  refreshLibraryVocabButton();
}

function showReviewEmpty() {
  el.vocabReviewEmpty.hidden = false;
  el.vocabCard.hidden = true;
  el.vocabRevealActions.hidden = true;
  el.vocabRateActions.hidden = true;
  el.vocabReviewProgress.textContent = 'Nothing due right now';
  el.vocabSkipBtn.disabled = true;
  el.vocabDeleteBtn.disabled = true;
  el.vocabPronounceBtn.hidden = true;
  vocabAi.reset();
  stopPronounce();
}

function showReviewCard() {
  const w = reviewQueue[reviewIdx];
  if (!w) { showReviewEmpty(); return; }

  el.vocabReviewEmpty.hidden = true;
  el.vocabCard.hidden = false;
  el.vocabCardWord.textContent = w.displayWord;
  el.vocabCardPhonetic.textContent = w.phonetic || '';

  // Context sentence with the word marked. The word may appear in any
  // case/form in the context (e.g. saved "run" but sentence uses "running"),
  // so we do a lowercase substring match and preserve the original casing.
  if (w.context) {
    el.vocabCardContext.hidden = false;
    el.vocabCardContext.innerHTML = markWordInContext(w.context, w.displayWord);
  } else {
    el.vocabCardContext.hidden = true;
    el.vocabCardContext.textContent = '';
  }

  // For cross-book reviews, prepend the book title to the chapter line so
  // the reader knows which book the card came from.
  const chapterLine = (w as any).bookTitle
    ? `${(w as any).bookTitle} · ${w.chapter}`
    : (w.chapter || '');
  el.vocabCardChapter.textContent = chapterLine;
  el.vocabCardBack.hidden = true;
  el.vocabCardDefinition.innerHTML = w.definition;
  // Stashes word + context for the AI buttons living inside vocab-card-back;
  // they only become reachable once revealReviewCard() unhides that panel.
  vocabAi.prepare(w.displayWord, w.context || '');
  // Pronounce is on the card front, so available immediately — no need to
  // reveal the definition first to hear the word.
  preparePronounceBtn(el.vocabPronounceBtn, w.displayWord);

  el.vocabRevealActions.hidden = false;
  el.vocabRateActions.hidden = true;
  el.vocabSkipBtn.disabled = false;
  el.vocabDeleteBtn.disabled = false;

  const remaining = reviewQueue.length - reviewIdx;
  el.vocabReviewProgress.textContent = `${reviewSessionDone} done · ${remaining} to go`;
}

// Wrap the first case-insensitive occurrence of `word` in <em> tags so
// CSS can style it as the emphasized token in the context sentence. Uses
// a word-boundary-flexible match so "run" highlights inside "running" too.
function markWordInContext(context: string, word: string): string {
  const safeContext = escapeHtml(context);
  const stem = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!stem) return safeContext;
  const re = new RegExp(`(${stem}\\w*)`, 'i');
  return safeContext.replace(re, '<em>$1</em>');
}

function revealReviewCard() {
  const w = reviewQueue[reviewIdx];
  if (!w) return;
  el.vocabCardBack.hidden = false;
  el.vocabRevealActions.hidden = true;
  el.vocabRateActions.hidden = false;

  el.vocabHintAgain.textContent = sm2Preview(w, 1);
  el.vocabHintGood.textContent  = sm2Preview(w, 3);
  el.vocabHintEasy.textContent  = sm2Preview(w, 5);
}

function rateReviewCard(rating: 1 | 3 | 5) {
  const w = reviewQueue[reviewIdx];
  if (!w) return;

  // If this is the FIRST time the user is rating this new card (reviewCount
  // is still 0 pre-update), count it toward the daily new-card cap. Failed
  // reviews (rating<3) that reset reviewCount don't re-charge the counter.
  const wasNew = w.reviewCount === 0;

  sm2Update(w, rating);

  // Save back to the card's source book journal — same book gets the
  // in-memory sync-through, other books get a load/mutate/save round-trip.
  persistCrossBookUpdate(w);

  if (wasNew && rating >= 3) bumpNewCardsIntroduced();

  reviewSessionDone++;

  if (rating < 3) {
    // Move the card near the end of the queue so it comes back this session.
    reviewQueue.splice(reviewIdx, 1);
    const insertAt = Math.min(reviewIdx + 3, reviewQueue.length);
    reviewQueue.splice(insertAt, 0, w);
  } else {
    reviewIdx++;
  }

  if (reviewIdx >= reviewQueue.length) {
    showReviewEmpty();
    el.vocabReviewProgress.textContent = `Session done — ${reviewSessionDone} card${reviewSessionDone === 1 ? '' : 's'}`;
    return;
  }
  showReviewCard();
}

// "Skip" — move past this card without rating it, so its SM-2 schedule is
// left untouched (it stays due and will show up again next session) rather
// than being penalized or promoted. Doesn't count toward reviewSessionDone
// or the daily new-card cap since nothing was actually reviewed.
function skipReviewCard() {
  const w = reviewQueue[reviewIdx];
  if (!w) return;
  reviewIdx++;
  if (reviewIdx >= reviewQueue.length) {
    showReviewEmpty();
    el.vocabReviewProgress.textContent = `Session done — ${reviewSessionDone} card${reviewSessionDone === 1 ? '' : 's'}`;
    return;
  }
  showReviewCard();
}

// "Remove" — delete this word from vocabulary entirely (not just skip it).
// Works the same whether the card came from the currently-open book or a
// different one in a cross-book "Review all" session, since
// deleteCrossBookVocabWord branches on that internally.
function removeCurrentReviewCard() {
  const w = reviewQueue[reviewIdx];
  if (!w) return;
  deleteCrossBookVocabWord(w);
  reviewQueue.splice(reviewIdx, 1);   // next card lands at the same index
  toast(`Removed "${w.displayWord}" from vocabulary`);
  refreshLibraryVocabButton();

  if (reviewIdx >= reviewQueue.length) {
    showReviewEmpty();
    el.vocabReviewProgress.textContent = reviewSessionDone === 0
      ? 'Nothing due right now'
      : `Session done — ${reviewSessionDone} card${reviewSessionDone === 1 ? '' : 's'}`;
    return;
  }
  showReviewCard();
}

/** How PDFs open: as chosen, or else as a book once the reader uses the Book layout. */
function pdfLayout(): 'scroll' | 'book' {
  if (settings.pdfLayout) return settings.pdfLayout;
  if (localStorage.getItem('read.web.pdfViewer') === 'browser') return 'scroll';
  return settings.layout === 'book' || settings.textLayout === 'book' ? 'book' : 'scroll';
}

// Ensure Layout toggles work
document.querySelectorAll<HTMLButtonElement>('[data-control="layout"] button').forEach(btn => {
  btn.addEventListener('click', () => {
    const v = btn.dataset.value as LayoutKind;
    if (currentTextElement) {
      const next = v === 'book' ? 'book' : 'scroll';
      if (settings.textLayout === next) return;
      settings.textLayout = next;
    } else if (activeFormat === 'pdf') {
      const next = v === 'book' ? 'book' : 'scroll';
      if (pdfLayout() === next) return;
      settings.pdfLayout = next;
    } else {
      if (settings.layout === v) return;
      settings.layout = v;
    }
    persistSettings();
    refreshTypographyUI();
    if (currentBookRecord) {
      // epub.js can't retarget flow/spread on an existing rendition — we have
      // to renderTo() fresh. Re-read the bytes via the normal library path;
      // the previous version passed `archive.url` (a string) into openReader,
      // which expects an ArrayBuffer, and threw as soon as anyone flipped
      // layout after opening a book.
      openFromLibrary(currentBookRecord);
    }
  });
});

/* ============================================================
   Progress bar seek
   ============================================================ */
function seekFromClick(e: MouseEvent) {
  const rect = el.progressTrack.getBoundingClientRect();
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));

  if (activeFormat === 'pdf') {
    // Inverse of updatePdfProgressUi's pct formula: (page-1)/(total-1).
    if (!pdfTotalPages) return;
    navigateToPdfPage(Math.round(pct * (pdfTotalPages - 1)) + 1);
    return;
  }
  if (currentTextElement) {
    setTextPosition(pct);
    return;
  }
  if (!currentBook || !currentRendition) return;
  const cfi = currentBook.locations.cfiFromPercentage(pct);
  if (cfi) currentRendition.display(cfi);
}

/* ============================================================
   Wire up events
   ============================================================ */
/* ============================================================
   Focus reading mode — auto-play word-by-word highlighter.
   Speed configurable in WPM. Advances page when running out of
   visible words. Space toggles pause. Esc exits.
   ============================================================ */
interface FocusWord { node: Text; start: number; end: number; }

let focusModeOn = false;
let focusPaused = false;
let focusWords: FocusWord[] = [];
let focusIndex = 0;
let focusTimer: number | undefined;
let focusOverlay: HTMLDivElement | null = null;
let focusIframeDoc: Document | null = null;

// Two-tier highlight state. The sentence overlay is a container that holds
// one <div> per line-rect of the current sentence (a single Range can span
// multiple lines; getClientRects returns one rect per line). We rebuild it
// only when the sentence changes (not on every word) so it's cheap.
let sentenceOverlay: HTMLDivElement | null = null;
let currentSentenceKey = '';   // "startWordIdx:endWordIdx" — cheap change detector

// Last rect painted on the word overlay. We use it to detect same-line vs
// line-break moves so we can transition-slide across a line but hard-cut
// across a line break (a diagonal swipe looks wrong).
let lastPaintedRect: DOMRect | null = null;

// Cached theme-accent color parsed from CSS custom properties. Re-read on
// theme change so overlays feel native to whichever theme is active.
let cachedAccentHex: string | null = null;

// Parse "#rgb" / "#rrggbb" / "rgb(...)" into "r,g,b" tuple string usable
// inside an rgba() with a chosen alpha. Falls back to a warm orange if the
// theme doesn't define --accent for some reason.
function accentRgbTuple(): string {
  if (cachedAccentHex) return cachedAccentHex;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  let r = 180, g = 83, b = 9;
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(raw);
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(raw);
  const rgb  = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(raw);
  if (hex6) { r = parseInt(hex6[1], 16); g = parseInt(hex6[2], 16); b = parseInt(hex6[3], 16); }
  else if (hex3) { r = parseInt(hex3[1] + hex3[1], 16); g = parseInt(hex3[2] + hex3[2], 16); b = parseInt(hex3[3] + hex3[3], 16); }
  else if (rgb) { r = +rgb[1]; g = +rgb[2]; b = +rgb[3]; }
  cachedAccentHex = `${r}, ${g}, ${b}`;
  return cachedAccentHex;
}

// Hide both the sharp word cursor and the dim sentence context. Called
// from every stop path (focus mode off, TTS off, cached stop) so we
// don't leave a stale sentence tint on the page after audio stops.
function hideAllHighlights(): void {
  if (focusOverlay && focusOverlay.isConnected) focusOverlay.style.opacity = '0';
  if (sentenceOverlay && sentenceOverlay.isConnected) {
    sentenceOverlay.style.opacity = '0';
    currentSentenceKey = '';
  }
  lastPaintedRect = null;
}

// Invalidate the accent cache and refresh currently-painted overlays.
// Called from applyReaderSettings when the theme changes.
function refreshHighlightColors(): void {
  cachedAccentHex = null;
  const rgb = accentRgbTuple();
  const wordBg = `rgba(${rgb}, 0.35)`;
  const wordBorder = `rgba(${rgb}, 0.55)`;
  const sentenceBg = `rgba(${rgb}, 0.10)`;
  if (focusOverlay) {
    focusOverlay.style.background = wordBg;
    focusOverlay.style.boxShadow = `0 0 0 1px ${wordBorder}`;
  }
  if (sentenceOverlay) {
    sentenceOverlay.querySelectorAll('div').forEach((n) => {
      (n as HTMLDivElement).style.background = sentenceBg;
    });
  }
  // Hover tracker overlay lives inside each epub iframe; find and repaint.
  const iframes = el.viewer?.querySelectorAll('iframe');
  iframes?.forEach((raw) => {
    const doc = (raw as HTMLIFrameElement).contentDocument;
    const trackerOverlay = doc?.querySelector('[data-focus-overlay]') as HTMLDivElement | null;
    if (trackerOverlay) trackerOverlay.style.background = `rgba(${rgb}, 0.18)`;
  });
  // The text/md reader's tracker overlay lives directly on the main document
  // (installFocusTracker(document, null) in boot()) rather than in an iframe.
  const mainTrackerOverlay = document.querySelector('[data-focus-overlay]') as HTMLDivElement | null;
  if (mainTrackerOverlay) mainTrackerOverlay.style.background = `rgba(${rgb}, 0.18)`;
}

function isFocusModeOn(): boolean { return focusModeOn; }

// The continuous manager may render multiple iframes (pre-loading adjacent
// sections). Pick the one with the largest intersection with the viewer —
// that's the section the reader is currently looking at.
function getVisibleIframe(): HTMLIFrameElement | null {
  const iframes = el.viewer.querySelectorAll('iframe');
  if (iframes.length === 0) return null;
  const viewerRect = el.viewer.getBoundingClientRect();
  let best: HTMLIFrameElement | null = null;
  let bestArea = -1;
  iframes.forEach((raw) => {
    const f = raw as HTMLIFrameElement;
    const r = f.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, viewerRect.right)  - Math.max(r.left, viewerRect.left));
    const h = Math.max(0, Math.min(r.bottom, viewerRect.bottom) - Math.max(r.top, viewerRect.top));
    const area = w * h;
    if (area > bestArea) { bestArea = area; best = f; }
  });
  return best;
}

/* ============================================================
   Book layout — the text on the pages of an open book (book-view.ts).
   EPUBs keep their epub.js spread; articles and text files are laid out in
   columns, one per page, and move sideways by whole openings.
   ============================================================ */
function epubStart(): { cfi: string; location: number } | undefined {
  // epub.js throws here until its first section has been displayed.
  try { return (currentRendition?.currentLocation() as any)?.start; } catch { return undefined; }
}

const readerStage = document.querySelector('.reader-stage') as HTMLElement;
function openBookStage(print?: BookPdf): BookStage {
  const stage = new BookStage({
    print,
    stage: readerStage,
    scene: $('book-scene'),
    angle: () => ({ flat: 0, slight: 9, natural: 18 })[settings.bookAngle] ?? 18,
    viewer: el.viewer,
    edges: { prev: el.prevBtn, next: el.nextBtn },
    roots: bookRoots,
    paper: () => currentBookRecord?.paper || 'theme',
    ink: (ctx, layer) => inkLayer?.paint(ctx, layer),
    settled: () => { if (print?.stage) print.settled(); inkLayer?.redraw(); },
    position: () => print ? print.position : currentTextElement ? String(currentTextElement.scrollLeft) : epubStart()?.cfi ?? '',
    go: async (dir: TurnDir) => {
      reflowAnchor = null;
      if (print) await print.step(dir);
      else if (currentTextElement) currentTextElement.scrollLeft += (dir === 'next' ? 1 : -1) * currentTextElement.clientWidth;
      else await navStep(dir);
    },
    restore: async position => {
      if (print) await print.show(Number(position));
      else if (currentTextElement) currentTextElement.scrollLeft = Number(position);
      else await currentRendition?.display(position);
    },
    furniture: () => {
      const title = currentBookRecord?.title || '';
      const progress = currentBookRecord?.progress || 0;
      if (print) return { title: title || 'PDF', chapter: '', progress, left: '', right: '' };
      if (currentTextElement) {
        const box = currentTextElement;
        const perOpening = bookStage?.spread === false ? 1 : 2;
        const first = Math.round(box.scrollLeft / (box.clientWidth || 1)) * perOpening + 1;
        return { title, chapter: '', progress, left: String(first), right: String(first + perOpening - 1) };
      }
      const start = epubStart();
      const total = (currentBook?.locations as any)?.total || 0;
      // Positions in the book, not sheets: they stay put when the type size changes.
      const at = start && total > 0 && start.location >= 0 ? start.location + 1 : 0;
      return {
        title, chapter: currentChapterLabel, progress,
        left: at ? `${at} of ${total + 1}` : '',
        right: at ? `${Math.round(progress * 100)}%` : '',
      };
    },
  }, () => ({ narrow: 64, medium: 104, wide: 156 })[settings.margin]);
  if (print) print.stage = stage;
  return stage;
}

/** Everything a picture of the open pages is made from. */
function bookRoots(beyond = false): PaintRoot[] {
  if (bookPdf) return [];
  if (currentTextElement) {
    const marks: PaintRoot['marks'] = [];
    const tints: Record<string, string> = { yellow: 'rgba(253,230,138,.55)', green: 'rgba(187,247,208,.55)', blue: 'rgba(191,219,254,.55)', pink: 'rgba(251,207,232,.55)' };
    for (const h of currentMarks.highlights) {
      const range = h.cfi.startsWith('dom:') && rangeFromTextKey(currentTextElement, h.cfi);
      if (range) for (const r of range.getClientRects()) marks.push({ x: r.left, y: r.top, w: r.width, h: r.height, color: tints[h.color] });
    }
    return [{ doc: document, root: currentTextElement, dx: 0, dy: 0, marks }];
  }
  const roots: PaintRoot[] = [];
  const view = el.viewer.getBoundingClientRect();
  for (const frame of el.viewer.querySelectorAll('iframe')) {
    const r = frame.getBoundingClientRect();
    const doc = frame.contentDocument;
    const margin = beyond ? view.width : 0;
    if (!doc?.body || r.right <= view.left - margin || r.left >= view.right + margin) continue;
    // epub.js draws saved highlights as SVG beside the iframe, not inside it.
    const marks = Array.from(frame.parentElement?.querySelectorAll<SVGRectElement>('svg g rect') || []).map(rect => {
      const b = rect.getBoundingClientRect(), cs = getComputedStyle(rect);
      const [red, green, blue] = (cs.fill.match(/[\d.]+/g) || ['255', '220', '100']).map(Number);
      return { x: b.left, y: b.top, w: b.width, h: b.height, color: `rgba(${red},${green},${blue},${Number(cs.fillOpacity) * Number(cs.opacity)})` };
    });
    roots.push({ doc, root: doc.body, dx: r.left, dy: r.top, marks });
  }
  return roots;
}

document.querySelectorAll<HTMLButtonElement>('[data-control="angle"] button').forEach(btn => btn.addEventListener('click', () => {
  settings.bookAngle = btn.dataset.value as Settings['bookAngle'];
  persistSettings();
  bookStage?.layout();
  refreshTypographyUI();
}));

/* ---- Paper, chosen for each book ---- */
document.querySelectorAll<HTMLButtonElement>('[data-control="paper"] button').forEach(btn => btn.addEventListener('click', () => {
  if (!currentBookRecord || !bookStage) return;
  const kind = btn.dataset.value as PaperKind;
  if (kind === 'theme') delete currentBookRecord.paper; else currentBookRecord.paper = kind;
  persistLibrary();
  bookStage.refresh();
  refreshTypographyUI();
}));

/* ---- Pen, pencil and highlighter ---- */
const inkKey = (id: string) => `ink/${id}.json`;
const inkTray = $<HTMLDivElement>('ink-tray');
let inkSave: { id: string; strokes: Stroke[]; timer: number } | null = null;

function flushInk(): void {
  if (!inkSave) return;
  const { id, strokes, timer } = inkSave;
  clearTimeout(timer);
  inkSave = null;
  const write = strokes.length ? blobPut(inkKey(id), new TextEncoder().encode(JSON.stringify(strokes))) : blobDelete(inkKey(id));
  void write.catch(err => { console.error('Drawing not saved', err); toast('Your drawing could not be saved in this browser'); });
}
window.addEventListener('pagehide', flushInk);

function openInk(id: string): void {
  const layer = new InkLayer(readerStage, el.viewer, {
    paper: () => bookStage?.sheet ?? { x: 0, y: 0, w: 0, h: 0 },
    anchorAt: (x0, x1, y) => flat(() => bookPdf ? bookPdf.inkAnchor(x0, x1) : inkAnchor(x0, x1, y)),
    wordsAt: (x0, x1, y) => flat(() => bookPdf ? bookPdf.inkWords(x0, x1, y) : inkWords(x0, x1, y)),
    locate: stroke => bookPdf ? bookPdf.inkPlace(stroke.anchor) : inkPlace(stroke),
    turning: () => !!bookStage?.turning,
    toPaper: (x, y) => bookStage?.scene.toPaper(x, y) ?? { x, y },
    flat: measure => flat(measure),
    resolution: () => bookStage?.resolution ?? 1,
    scale: () => bookPdf ? bookPdf.inkScale : settings.sizePct / 100,
    dark: () => settings.appearance === 'dark',
    printed: () => !!bookPdf,
    changed: strokes => {
      if (inkSave) clearTimeout(inkSave.timer);
      inkSave = { id, strokes, timer: window.setTimeout(flushInk, 400) };
      refreshInkTray();
    },
    swipe: dir => void navGo(dir),
    wheel: turnByWheel,
  });
  inkLayer = layer;
  layer.use(null);
  refreshInkTray();
  void blobGet(inkKey(id)).then(bytes => {
    if (!bytes || inkLayer !== layer) return;
    // Anything drawn while these were loading goes on top.
    layer.strokes = [...JSON.parse(new TextDecoder().decode(bytes)) as Stroke[], ...layer.strokes];
    layer.redraw();
  }).catch(err => console.warn('Drawings could not be read', err));
}

function closeInk(): void {
  flushInk();
  inkLayer?.destroy();
  inkLayer = null;
  inkTray.hidden = true;
}

type InkSpot = { doc: Document; frameX: number; frameY: number; contents?: any };
function inkSpots(): InkSpot[] {
  if (currentTextElement) return [{ doc: document, frameX: 0, frameY: 0 }];
  const all: any[] = (currentRendition as any)?.getContents?.() ?? [];
  return all.map(contents => {
    const r = contents.document.defaultView?.frameElement?.getBoundingClientRect();
    return { doc: contents.document, frameX: r?.left ?? 0, frameY: r?.top ?? 0, contents };
  });
}

type InkFound = { spot: InkSpot; node: Node; from: number; to: number; r: DOMRect };
/** The word (or picture) nearest to a point on the open pages, or on the line there. */
function inkNearest(x: number, y: number, sameLine = false): InkFound | null {
  const sheet = bookStage?.sheet;
  if (!sheet) return null;
  const fold = sheet.x + sheet.w / 2;
  let best = Infinity, found: InkFound | null = null;
  const consider = (r: DOMRect, spot: InkSpot, node: Node, from: number, to: number) => {
    const left = r.left + spot.frameX, right = r.right + spot.frameX, top = r.top + spot.frameY, bottom = r.bottom + spot.frameY;
    if (!r.width || !r.height || right < sheet.x || left > sheet.x + sheet.w) return false;
    const dx = Math.max(left - x, 0, x - right), dy = Math.max(top - y, 0, y - bottom);
    if (sameLine && dy) return false;
    const across = bookStage!.spread && (left < fold) !== (x < fold) ? 1e4 : 0;
    const d = Math.hypot(dx, dy) + across;
    if (d >= best) return false;
    best = d;
    found = { spot, node, from, to, r };
    return true;
  };
  for (const spot of inkSpots()) {
    const root = currentTextElement ?? spot.doc.body;
    const range = spot.doc.createRange();
    const walker = spot.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.data.trim()) continue;
      range.selectNodeContents(node);
      const lines = Array.from(range.getClientRects());
      const before = best;
      if (!lines.some(r => consider(r, spot, node, 0, 1))) continue;
      // This paragraph is the closest so far: settle on one of its words.
      best = before;
      for (const m of node.data.matchAll(/\S+/g)) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        consider(range.getClientRects()[0] ?? new DOMRect(), spot, node, m.index, m.index + m[0].length);
      }
    }
    for (const img of root.querySelectorAll('img, svg')) consider(img.getBoundingClientRect(), spot, img, -1, -1);
  }
  return found;
}

/** The left and right edges of the text on the page that holds x. */
function inkColumn(x: number): { l: number; r: number } {
  const { sheet, spread, inset } = bookStage!;
  const fold = spread ? sheet.x + sheet.w / 2 : x < sheet.x ? sheet.x : sheet.x + sheet.w;
  return x < fold ? { l: sheet.x + inset, r: fold - inset } : { l: fold + inset, r: sheet.x + sheet.w - inset };
}

function inkAnchor(x0: number, x1: number, y: number): ReturnType<InkHost['anchorAt']> {
  const x = (x0 + x1) / 2;
  const found = inkNearest(x, y);
  if (!found) return null;
  const { spot, node, from, to, r } = found;
  let anchor = '';
  try {
    const range = spot.doc.createRange();
    if (from >= 0) { range.setStart(node, from); range.setEnd(node, to); }
    if (spot.contents) anchor = from >= 0 ? spot.contents.cfiFromRange(range) : spot.contents.cfiFromNode(node);
    else if (from >= 0) anchor = textRangeKey(currentTextElement!, range);
    else anchor = `img:${Array.from(currentTextElement!.querySelectorAll('img, svg')).indexOf(node as Element)}`;
  } catch (err) { console.warn('No place to keep this drawing', err); }
  if (!anchor) return null;
  const top = r.top + spot.frameY, column = inkColumn(x);
  if (x1 < column.l + 4) return { anchor, side: 'l', x: column.l, y: top };
  if (x0 > column.r - 4) return { anchor, side: 'r', x: column.r, y: top };
  return { anchor, x: r.left + spot.frameX, y: top };
}

/** The boxes of a range, one for each line of print. */
function inkLines(range: Range, spot: InkSpot): { x: number; y: number; w: number; h: number }[] {
  const lines: { x: number; y: number; w: number; h: number }[] = [];
  // Only text: a range across paragraphs also reports the paragraphs' own boxes.
  const root = range.commonAncestorContainer;
  const nodes: Node[] = [];
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root);
  else {
    const walker = spot.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (range.intersectsNode(walker.currentNode)) nodes.push(walker.currentNode);
  }
  const part = spot.doc.createRange();
  for (const node of nodes) {
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    for (const r of part.getClientRects()) {
      if (!r.width || !r.height) continue;
      const x = r.left + spot.frameX, y = r.top + spot.frameY, last = lines[lines.length - 1];
      if (last && Math.abs(y + r.height / 2 - last.y - last.h / 2) < last.h / 2 && x >= last.x && x - last.x - last.w < 40) last.w = x + r.width - last.x;
      else lines.push({ x, y, w: r.width, h: r.height });
    }
  }
  return lines;
}

/** The words of one line that a highlighter has just run over. */
function inkWords(x0: number, x1: number, y: number): { anchor: string; x: number; y: number; w: number } | null {
  const line = inkNearest((x0 + x1) / 2, y);
  if (!line || line.from < 0) return null;
  // A stroke that falls between two lines belongs to the nearer one.
  const at = (line.r.top + line.r.bottom) / 2 + line.spot.frameY;
  if (Math.abs(at - y) > line.r.height) return null;
  const a = inkNearest(x0 + 5, at, true), b = inkNearest(x1 - 5, at, true);
  if (!a || !b || a.from < 0 || b.from < 0 || a.spot.doc !== b.spot.doc) return null;
  try {
    const range = a.spot.doc.createRange();
    range.setStart(a.node, a.from);
    range.setEnd(b.node, b.to);
    const lines = inkLines(range, a.spot);
    if (lines.length !== 1) return null;
    const anchor = a.spot.contents ? a.spot.contents.cfiFromRange(range) : textRangeKey(currentTextElement!, range);
    return anchor ? { anchor, ...lines[0] } : null;
  } catch { return null; }
}

const inkRanges = new WeakMap<Node, Map<string, Range | Element | null>>();
/** Where a stroke's words are now, or null when they are not on the open pages. */
function inkPlace(stroke: Stroke): ReturnType<InkHost['locate']> {
  const sheet = bookStage?.sheet;
  if (!sheet) return null;
  for (const spot of inkSpots()) {
    if (spot.contents && !stroke.anchor.startsWith(`epubcfi(${spot.contents.cfiBase}!`)) continue;
    const root: Node = currentTextElement ?? spot.doc;
    let known = inkRanges.get(root);
    if (!known) inkRanges.set(root, known = new Map());
    let target = known.get(stroke.anchor);
    if (target === undefined) {
      try {
        target = spot.contents ? spot.contents.range(stroke.anchor) as Range
          : stroke.anchor.startsWith('img:') ? currentTextElement!.querySelectorAll('img, svg')[Number(stroke.anchor.slice(4))] ?? null
          : rangeFromTextKey(currentTextElement!, stroke.anchor);
        // A picture's place comes back as an empty range at it, which has no box.
        if (target && 'startContainer' in target && target.collapsed) {
          const at: Node = target.startContainer.childNodes[target.startOffset] ?? target.startContainer;
          target = (at instanceof spot.doc.defaultView!.Element ? at : at.parentElement)?.closest('img, svg') ?? target;
        }
      } catch { target = null; }
      known.set(stroke.anchor, target ?? null);
    }
    if (!target) return null;
    if (stroke.w && 'startContainer' in target) {
      const lines = inkLines(target, spot).filter(l => l.x + l.w > sheet.x && l.x < sheet.x + sheet.w);
      if (!lines.length) return null;
      const same = lines.length === 1 && Math.abs(lines[0].w - stroke.w * settings.sizePct / 100) < 2;
      return same ? { x: lines[0].x, y: lines[0].y } : { ...lines[0], lines };
    }
    const r = target.getClientRects()[0] ?? target.getBoundingClientRect();
    const x = r.left + spot.frameX, y = r.top + spot.frameY;
    if (!r.height || x + r.width <= sheet.x || x >= sheet.x + sheet.w) return null;
    return { x: stroke.side ? inkColumn(x + 1)[stroke.side] : x, y };
  }
  return null;
}

function setInkMode(mode: InkMode | null): void {
  if (!inkLayer) return;
  if (mode) { hideAllPopovers(); if (isFocusModeOn()) stopFocusMode(); }
  inkLayer.use(mode);
  refreshInkTray();
}

function refreshInkTray(): void {
  const layer = inkLayer;
  inkTray.hidden = !layer?.mode;
  $('ink-btn').classList.toggle('active', !!layer?.mode);
  if (!layer?.mode) return;
  inkTray.querySelectorAll<HTMLButtonElement>('[data-ink-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.inkTool === layer.mode)));
  const box = $('ink-colors');
  box.replaceChildren();
  if (layer.mode !== 'eraser') {
    const tool: InkTool = layer.mode;
    for (const ink of INKS[tool]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = ink.name;
      b.setAttribute('aria-label', ink.name);
      b.setAttribute('aria-pressed', String(layer.color[tool] === ink.name));
      b.style.setProperty('--ink', settings.appearance === 'dark' ? ink.dark : ink.light);
      b.addEventListener('click', () => { layer.color[tool] = ink.name; refreshInkTray(); });
      box.append(b);
    }
  }
  $<HTMLButtonElement>('ink-undo').disabled = !layer.canUndo;
}
$('ink-btn').addEventListener('click', () => setInkMode(inkLayer?.mode ? null : 'pen'));
$('ink-done').addEventListener('click', () => setInkMode(null));
$('ink-undo').addEventListener('click', () => { inkLayer?.undo(); refreshInkTray(); });
inkTray.querySelectorAll<HTMLButtonElement>('[data-ink-tool]').forEach(b =>
  b.addEventListener('click', () => setInkMode(b.dataset.inkTool as InkMode)));
// Space and Enter press a tray button; they must not also turn the page.
inkTray.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); });
document.addEventListener('keydown', e => {
  if (!inkLayer?.mode || el.html.dataset.screen !== 'reader') return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); inkLayer.undo(); refreshInkTray(); }
  else if (e.key === 'Escape') setInkMode(null);
});

/** One page or opening forward, for read-aloud and focus mode. */
async function nextOpening(): Promise<void> {
  const go = async () => {
    if (currentTextElement) currentTextElement.scrollLeft += currentTextElement.clientWidth;
    else await currentRendition?.next();
  };
  if (bookStage) await bookStage.turn('next', async () => { await go(); await raf(); });
  else await go();
}

// False while columns are being measured, so that a scroll event caused by the
// layout itself is not saved as the reading position.
let bookTextReady = false;
let bookTextWidth = 0;
// The first words on the page the reader turned to. Page counts change with the
// size of the window and the type, so a percentage alone would drift.
let bookTextAnchor: { node: Node; offset: number } | null = null;

function firstTextOnPage(box: HTMLElement): { node: Node; offset: number } | null {
  const page = box.getBoundingClientRect();
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const leftOf = (node: Node, at: number) => {
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect().left;
  };
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data.trim()) continue;
    range.selectNodeContents(node);
    if (range.getBoundingClientRect().right <= page.left) continue;
    // Text runs left to right through the columns, so halve down to the first letter.
    let lo = node.data.search(/\S/), hi = node.data.trimEnd().length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (leftOf(node, mid) < page.left) lo = mid + 1; else hi = mid;
    }
    return { node, offset: lo };
  }
  return null;
}

/** Breaks an article or text file into pages, keeping the reader's place. */
function layoutBookText(): void { flat(fitBookText); }
function fitBookText(): void {
  const box = currentTextElement;
  if (!box || !bookStage || !currentBookRecord) return;
  const place = currentBookRecord.progress;
  bookTextReady = false;
  const { inset, spread } = bookStage;
  const width = box.clientWidth;
  const step = spread ? width / 2 : width;
  box.style.columnWidth = `${step - 2 * inset}px`;
  box.style.columnGap = `${2 * inset}px`;
  box.style.paddingInline = `${inset}px`;
  let end = box.querySelector<HTMLElement>(':scope > .book-end');
  if (!end) { end = document.createElement('i'); end.className = 'book-end'; box.append(end); }
  end.style.left = '0';
  // Every opening must be a full one, or the last could not scroll into place.
  const columns = Math.max(1, Math.round((box.scrollWidth - inset) / step));
  end.style.left = `${Math.ceil(columns * step / width) * width - 1}px`;
  bookTextWidth = width;
  if (bookTextAnchor && box.contains(bookTextAnchor.node)) {
    const range = document.createRange();
    range.setStart(bookTextAnchor.node, bookTextAnchor.offset);
    range.setEnd(bookTextAnchor.node, bookTextAnchor.offset + 1);
    const at = range.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft;
    box.scrollLeft = Math.floor(at / width) * width;
  } else setTextPosition(place);
  requestAnimationFrame(() => { bookTextReady = true; bookStage?.refresh(); });
}

/** How far through a text document the view is, or null when it all fits. */
function textPosition(): number | null {
  const box = currentTextElement;
  if (!box) return null;
  const [at, total] = bookStage ? [box.scrollLeft, box.scrollWidth - box.clientWidth] : [box.scrollTop, box.scrollHeight - box.clientHeight];
  return total <= 0 ? null : Math.min(1, Math.max(0, at / total));
}

function setTextPosition(pct: number): void {
  const box = currentTextElement;
  if (!box) return;
  if (!bookStage) { box.scrollTop = pct * Math.max(0, box.scrollHeight - box.clientHeight); return; }
  const width = box.clientWidth || 1;
  box.scrollLeft = Math.round(pct * (box.scrollWidth - width) / width) * width;
  bookStage.refresh();
}

/** Opens the book at an element. False when the Book layout is not in use. */
function showInBook(target: HTMLElement): boolean {
  const box = currentTextElement;
  if (!bookStage || !box) return false;
  const at = target.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft;
  box.scrollLeft = Math.floor(at / box.clientWidth) * box.clientWidth;
  return true;
}

/** Many books paint white behind their text, which would hide the paper. */
function clearWhitePaint(doc: Document): void {
  const win = doc.defaultView;
  if (!win) return;
  for (const node of doc.body.querySelectorAll<HTMLElement>('*')) {
    const c = win.getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.map(Number);
    if (c && (c[3] ?? 1) > 0 && Math.min(c[0], c[1], c[2]) >= 245) {
      node.style.setProperty('background-color', 'transparent', 'important');
    }
  }
}


/** One scroll gesture turns one page. A trackpad keeps sending ever smaller
    steps after the fingers lift, and those must not turn further pages. */
const wheelState = { at: 0, sum: 0, size: 0, turnedAt: -1e4, quietUntil: 0, spent: false };
function turnByWheel(e: WheelEvent): void {
  // When the step was made, not when a busy page got round to it. Sections are
  // separate documents, each with its own clock start.
  const now = e.timeStamp + (e.view?.performance ?? performance).timeOrigin;
  const w = wheelState;
  // Ctrl+wheel and trackpad pinches zoom; their last few steps can arrive bare.
  if (e.ctrlKey || e.metaKey) {
    const k = e.deltaMode === 1 ? 33 : 1;
    zoomBook((bookStage?.scene.zoom ?? 1) * Math.exp(-Math.max(-50, Math.min(50, e.deltaY * k)) * 0.0055), eventPoint(e, e.view?.document));
    w.quietUntil = now + 700; w.spent = true; w.at = now; return; }
  // Close up, scrolling moves around the page.
  if (bookStage?.zoomed) {
    w.spent = true; w.at = now;
    const k = e.deltaMode === 1 ? 33 : 1;
    bookStage.scene.slide(-(e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k, e.shiftKey ? 0 : -e.deltaY * k);
    return;
  }
  if (now < w.quietUntil) { w.spent = true; w.at = now; return; }
  let amount = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (e.deltaMode === 1) amount *= 33;
  const size = Math.abs(amount);
  if (now - w.at > 180) { w.spent = false; w.sum = 0; }
  else if (w.spent && now - w.turnedAt > 480 && (size >= 100 && size >= w.size || size > w.size * 1.8 && size > 30)) {
    // A new notch of a mouse wheel, or a fresh push before the last ran out.
    w.spent = false; w.sum = 0;
  }
  w.at = now;
  w.size = size;
  if (w.spent) return;
  w.sum = Math.sign(w.sum) === -Math.sign(amount) ? amount : w.sum + amount;
  if (Math.abs(w.sum) < 40) return;
  w.spent = true;
  w.turnedAt = now;
  void navGo(w.sum > 0 ? 'next' : 'prev');
}

/* Zooming in the Book layout brings the paper closer. The browser's own zoom
   would enlarge the bars and buttons as well, so it is held back here. */
function zoomBook(zoom: number, at?: { x: number; y: number }): void {
  if (!bookStage) return;
  hideAllPopovers();
  bookStage.zoomTo(zoom, at);
}
/** Where an event happened on screen; events inside a section know only their own frame. */
function eventPoint(e: { clientX: number; clientY: number }, doc: Document | undefined): { x: number; y: number } {
  const frame = doc && doc !== document ? doc.defaultView?.frameElement?.getBoundingClientRect() : null;
  return frame ? onScreen(frame.left + e.clientX, frame.top + e.clientY) : { x: e.clientX, y: e.clientY };
}
function zoomByKey(e: KeyboardEvent): void {
  if (!bookStage || el.html.dataset.screen !== 'reader' || !(e.ctrlKey || e.metaKey) || e.altKey) return;
  const step = e.key === '+' || e.key === '=' ? 1.2 : e.key === '-' || e.key === '_' ? 1 / 1.2 : e.key === '0' ? 0 : null;
  if (step === null) return;
  e.preventDefault();
  zoomBook(step ? bookStage.scene.zoom * step : 1);
}
document.addEventListener('keydown', zoomByKey);
// Over the bars and the desk too: nowhere in the reader should the whole app grow.
document.addEventListener('wheel', e => {
  if (!bookStage || el.html.dataset.screen !== 'reader') return;
  const zooming = e.ctrlKey || e.metaKey;
  if (zooming) e.preventDefault();
  if (currentTextElement?.contains(e.target as Node) || (e.target as Element).closest?.('.book-ink')) return;
  if (zooming || readerStage.contains(e.target as Node)) turnByWheel(e);
}, { passive: false });
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, e => { if (bookStage) e.preventDefault(); });

/** Wheel and swipe turn pages, since there is nothing to scroll. Two fingers
    zoom the paper, and one moves it around once it is close. */
function bindBookGestures(target: Document | HTMLElement): void {
  const doc = target instanceof HTMLElement ? document : target;
  if (doc !== document) {
    doc.addEventListener('keydown', zoomByKey);
    for (const type of ['gesturestart', 'gesturechange']) doc.addEventListener(type, e => e.preventDefault());
  }
  target.addEventListener('wheel', event => {
    const e = event as WheelEvent;
    if (e.ctrlKey || e.metaKey) e.preventDefault();
    // Wide code and tables scroll by themselves.
    const wide = (e.target as Element).closest?.('pre, table');
    if (wide && wide.scrollWidth > wide.clientWidth + 1 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    turnByWheel(e);
  }, { passive: false });
  bindTouches(target, doc);
}

function bindTouches(target: Document | HTMLElement, doc: Document, ignore?: (target: Element) => boolean): void {
  const other = (e: Event) => !bookStage || !!ignore?.(e.target as Element);
  let x = 0, y = 0, one = false;
  // Screen positions: positions inside a section shift as the paper itself moves.
  let last: { x: number; y: number; span: number } | null = null, spot = { x: 0, y: 0 };
  const read = (t: TouchList) => t.length > 1
    ? { x: (t[0].screenX + t[1].screenX) / 2, y: (t[0].screenY + t[1].screenY) / 2, span: Math.hypot(t[0].screenX - t[1].screenX, t[0].screenY - t[1].screenY) }
    : { x: t[0].screenX, y: t[0].screenY, span: 0 };
  const begin = (t: TouchList) => {
    last = read(t);
    spot = eventPoint(t.length > 1 ? { clientX: (t[0].clientX + t[1].clientX) / 2, clientY: (t[0].clientY + t[1].clientY) / 2 } : t[0], doc);
  };
  target.addEventListener('touchstart', event => {
    if (other(event)) { one = false; last = null; return; }
    const t = (event as TouchEvent).touches;
    one = t.length === 1 && !inkLayer?.mode && !bookStage?.zoomed;
    x = t[0].screenX; y = t[0].screenY;
    begin(t);
  }, { passive: true });
  target.addEventListener('touchmove', event => {
    const t = (event as TouchEvent).touches, stage = bookStage;
    if (!stage || !last || (t.length < 2 && !stage.zoomed) || inkLayer?.mode && t.length < 2) return;
    if (t.length < 2 && !doc.getSelection()?.isCollapsed) return;
    if (event.cancelable) event.preventDefault();
    const now = read(t);
    if ((now.span > 0) !== (last.span > 0)) { begin(t); return; }
    spot = { x: spot.x + now.x - last.x, y: spot.y + now.y - last.y };
    if (stage.scene.zoom !== 1) stage.scene.slide(now.x - last.x, now.y - last.y);
    if (now.span) zoomBook(stage.scene.zoom * now.span / last.span, spot);
    last = now;
  }, { passive: false });
  target.addEventListener('touchend', event => {
    const e = event as TouchEvent;
    if (other(e)) return;
    last = null;
    if (e.touches.length) { begin(e.touches); return; }
    const t = e.changedTouches[0];
    if (!one || bookStage?.zoomed || !doc.getSelection()?.isCollapsed) return;
    const dx = t.screenX - x;
    if (Math.abs(dx) > 45 && Math.abs(dx) > 1.6 * Math.abs(t.screenY - y)) void navGo(dx < 0 ? 'next' : 'prev');
  }, { passive: true });
}
// The paper around the text of an EPUB, and the sheet that pens write on.
bindTouches(readerStage, document, t => !!currentTextElement?.contains(t) || !!t.closest('.edge-nav, .ink-tray, .book-zoom'));

/* ============================================================
   Page navigation — serialized prev/next that reliably crosses chapters.

   epub.js's continuous manager (v0.3.93) turns pages by *scrolling* the
   container: next() does scrollBy(+delta) then asynchronously check()s
   whether the adjacent section needs to be appended; prev() is the mirror.
   Two failure modes fall out of that:

     1. Boundary not crossed. At the last page of a chapter there is nothing
        to scroll into yet — the scroll clamps — and the section append is
        async, so a single press moves nothing. For some epubs repeated
        presses never cross either (the scroll stays clamped against the
        not-yet-laid-out boundary).
     2. Blank gap. A turn scrolls onto an offset between sections before the
        adjacent one has laid out, showing an empty page.

   Selecting a page from the progress bar works around both because it calls
   display(cfi) — a clean re-layout at an explicit target — instead of a
   relative scroll.

   navGo() serializes turns (drops overlapping presses) and, after the turn
   settles, compares the resolved CFI:
     - CFI unchanged  → the turn didn't move (case 1). Jump straight to the
       adjacent spine section via display(href) — the reliable path the
       progress bar uses — so one press always crosses the boundary.
     - CFI changed but the viewport is blank (case 2) → re-display the now-
       current CFI to force the clean re-layout.
     - CFI changed and content is visible → the normal case; do nothing, so
       ordinary paging never flickers or jumps.
   ============================================================ */
let navBusy = false;
// Timestamp of the last standalone 'g' press, for detecting the vim "gg"
// (go to start) chord — a second 'g' within the window counts as the pair.
let lastGKeydownAt = 0;
const GG_CHORD_WINDOW_MS = 500;

function viewportIsBlank(): boolean {
  const iframe = getVisibleIframe();
  if (!iframe) return true;
  const viewerRect = el.viewer.getBoundingClientRect();
  const viewerArea = viewerRect.width * viewerRect.height;
  if (viewerArea <= 0) return false;
  const r = iframe.getBoundingClientRect();
  const w = Math.max(0, Math.min(r.right, viewerRect.right) - Math.max(r.left, viewerRect.left));
  const h = Math.max(0, Math.min(r.bottom, viewerRect.bottom) - Math.max(r.top, viewerRect.top));
  // The turned-to iframe covers almost none of the viewer → we've scrolled
  // into a gap between sections rather than onto real content.
  return (w * h) / viewerArea < 0.25;
}

async function navGo(dir: 'prev' | 'next'): Promise<void> {
  if (activeFormat === 'pdf' && !bookPdf) {
    navigateToPdfPage(currentPdfPage + (dir === 'prev' ? -1 : 1));
    return;
  }
  if (navBusy) return;
  if (bookStage) {
    // Close to a printed page, there is more of it to see first.
    if (bookPdf && bookStage.advance(dir)) return;
    navBusy = true;
    try {
      const from = bookPdf?.position;
      await bookStage.turn(dir);
      if (bookPdf && bookPdf.position !== from) bookStage.showPage(dir === 'next' && bookPdf.position !== '1' ? 'left' : 'right', dir === 'prev');
    }
    catch (err) { console.warn(`book ${dir} failed:`, err); }
    finally { navBusy = false; }
    return;
  }
  if (!currentRendition) return;
  navBusy = true;
  try { await navStep(dir); } finally { navBusy = false; }
}

/** Moves the EPUB by one page or opening, crossing chapters reliably. */
async function navStep(dir: 'prev' | 'next'): Promise<void> {
  const r = currentRendition;
  const book = currentBook;
  if (!r) return;
  try {
    const before = r.currentLocation() as any;
    const beforeCfi = before?.start?.cfi;
    const beforeIdx = before?.start?.index;

    await (dir === 'prev' ? r.prev() : r.next());
    // Two frames: one for the scroll to apply, one for any freshly appended
    // section to lay out before we measure where we landed.
    await new Promise<void>(res => requestAnimationFrame(() => res()));
    await new Promise<void>(res => requestAnimationFrame(() => res()));

    const after = r.currentLocation() as any;
    const afterCfi = after?.start?.cfi;
    const moved = !!afterCfi && afterCfi !== beforeCfi;

    if (!moved) {
      // Case 1 — the scroll-based turn clamped at a section boundary and
      // didn't move. Cross it explicitly by displaying the adjacent spine
      // section. Guard against running past the book's ends.
      const atLimit = dir === 'next' ? after?.atEnd : after?.atStart;
      if (book && !atLimit && beforeIdx != null) {
        const sec = book.spine.get(beforeIdx) as any;
        const adj = dir === 'next' ? sec?.next?.() : sec?.prev?.();
        if (adj?.href) await r.display(adj.href).catch(() => {});
      }
    } else if (viewportIsBlank()) {
      // Case 2 — moved to a new page that rendered into a between-sections
      // gap. Re-display the now-current CFI for a clean re-layout (the same
      // thing the progress-bar seek does).
      if (afterCfi) await r.display(afterCfi).catch(() => {});
    }
  } catch (err) {
    console.warn(`nav ${dir} failed:`, err);
  }
}

// Vim-style h/j/k/l page stepping. epub already has navGo(); text/md books
// have no scroll-stepping equivalent (Space/PageUp/PageDown page them via
// native browser scrolling instead), so this adds a matching one-viewport
// scroll step for those formats.
function vimPageNav(dir: 'prev' | 'next'): void {
  if (currentRendition || bookStage) { navGo(dir); return; }
  if (currentTextElement) {
    const box = currentTextElement;
    box.scrollTop += (dir === 'next' ? 1 : -1) * box.clientHeight * 0.9;
  }
}

// Vim-style gg/G jump to the start/end of the book.
async function vimGoToStart(): Promise<void> {
  if (currentRendition && currentBook) {
    const first = (currentBook.spine as any).first();
    if (first?.href) await currentRendition.display(first.href).catch(() => {});
  } else if (bookPdf) {
    navigateToPdfPage(1);
  } else if (currentTextElement) {
    setTextPosition(0);
  }
}

async function vimGoToEnd(): Promise<void> {
  if (currentRendition && currentBook) {
    const last = (currentBook.spine as any).last();
    if (last?.href) await currentRendition.display(last.href).catch(() => {});
  } else if (bookPdf) {
    navigateToPdfPage(pdfTotalPages);
  } else if (currentTextElement) {
    setTextPosition(1);
  }
}

// Shared by both content sources RSVP/TTS can read from: an epub section's
// iframe body, or (for text/md) the live .text-reader-container in the main
// document. `root` is the tree-walk root; `doc` owns range/style creation.
// Footnote / endnote reference marks ("1", "*", "†" in a <sup> or a noteref
// link) are navigation, not prose.
function isNoteRefNode(el: Element): boolean {
  let n: Element | null = el;
  for (let i = 0; n && i < 3; i++, n = n.parentElement) {
    const t = (n.getAttribute('epub:type') || '') + ' ' + (n.getAttribute('role') || '');
    if (/noteref/.test(t)) return true;
    if (n.tagName === 'SUP' && /^[\s\d*†‡\[\]()]+$/.test(n.textContent || '')) return true;
  }
  return false;
}

function walkFocusWords(doc: Document, root: Node): FocusWord[] {
  const win = doc.defaultView;
  const words: FocusWord[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript') return NodeFilter.FILTER_REJECT;
      // Code isn't read aloud / flashed in focus mode, and highlight spans would shred it into thousands of tokens.
      if (parent.closest('pre')) return NodeFilter.FILTER_REJECT;
      if (isNoteRefNode(parent)) return NodeFilter.FILTER_REJECT;
      const style = win?.getComputedStyle(parent);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const wordRe = /\S+/g;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node.textContent || '';
    let m: RegExpExecArray | null;
    while ((m = wordRe.exec(text))) {
      words.push({ node: node as Text, start: m.index, end: m.index + m[0].length });
    }
  }
  return words;
}

function collectFocusWords(): void {
  focusWords = [];
  focusOverlay = null;
  focusIframeDoc = null;

  // Text/md has no per-section iframe — its content is the live container
  // in the main document. Walking from it (rather than doc.body) means the
  // reader's own chrome (topbar, drawers, popovers) never gets swept in.
  if (currentTextElement) {
    focusIframeDoc = document;
    focusWords = walkFocusWords(document, currentTextElement);
    return;
  }

  const iframe = getVisibleIframe();
  if (!iframe || !iframe.contentDocument?.body) return;
  const doc = iframe.contentDocument;
  focusIframeDoc = doc;
  focusWords = walkFocusWords(doc, doc.body);
}

// Text/md documents render into `currentTextElement` (.text-reader-container),
// which scrolls internally (overflow-y:auto) while `document`/`body` never
// scroll (see html,body{overflow:hidden} in styles.css). An overlay appended
// to `doc.body` and positioned from `window.scrollX/Y` is anchored to the
// (static) page instead of that scrolling container, so it visibly detaches
// from the highlighted word the moment the container scrolls out from under
// it. Anchoring the overlay to the scrolling container itself — and
// expressing its position in that container's own content coordinates —
// makes it scroll natively with the text, same as epub's per-iframe overlays
// already do relative to their iframe document.
function overlayHostFor(doc: Document): HTMLElement {
  if (doc === document && currentTextElement) return currentTextElement;
  return doc.body;
}

// Companion to overlayHostFor: the (sx, sy) to add to a viewport-relative
// rect so the result is in overlayHostFor(doc)'s own content coordinate
// space, valid regardless of how the host has scrolled since.
function overlayOffset(doc: Document): { sx: number; sy: number } {
  if (doc === document && currentTextElement) {
    const hostRect = currentTextElement.getBoundingClientRect();
    return {
      sx: currentTextElement.scrollLeft - currentTextElement.clientLeft - hostRect.left,
      sy: currentTextElement.scrollTop - currentTextElement.clientTop - hostRect.top,
    };
  }
  const win = doc.defaultView;
  return { sx: win?.scrollX || 0, sy: win?.scrollY || 0 };
}

function ensureFocusOverlay(doc: Document): HTMLDivElement {
  if (focusOverlay && focusOverlay.isConnected) return focusOverlay;
  const rgb = accentRgbTuple();
  const div = doc.createElement('div');
  div.setAttribute('data-focus-word', '');
  div.style.cssText = [
    'position:absolute',
    'pointer-events:none',
    'z-index:2147483001',
    'border-radius:3px',
    `background:rgba(${rgb}, 0.35)`,
    `box-shadow:0 0 0 1px rgba(${rgb}, 0.55)`,
    'transition:transform 90ms linear, width 90ms linear, height 90ms linear, opacity 120ms',
    'will-change:transform,width,height',
    'left:0',
    'top:0',
    'opacity:0',
    'mix-blend-mode:multiply',
  ].join(';');
  overlayHostFor(doc).appendChild(div);
  focusOverlay = div;
  return div;
}

// The sentence overlay is a container div that holds one child rect per
// line the sentence occupies (Range.getClientRects returns one per line).
// We keep the container attached and rebuild its children when the sentence
// changes; the container itself is z-below the word overlay so the word
// cursor stays visually on top.
function ensureSentenceOverlay(doc: Document): HTMLDivElement {
  if (sentenceOverlay && sentenceOverlay.isConnected && sentenceOverlay.ownerDocument === doc) {
    return sentenceOverlay;
  }
  const div = doc.createElement('div');
  div.setAttribute('data-focus-sentence', '');
  div.style.cssText = [
    'position:absolute',
    'pointer-events:none',
    'z-index:2147483000',   // one below the word cursor
    'left:0',
    'top:0',
    'width:0',
    'height:0',
    'opacity:0',
    'transition:opacity 180ms ease',
  ].join(';');
  overlayHostFor(doc).appendChild(div);
  sentenceOverlay = div;
  currentSentenceKey = '';
  return div;
}

/* --- Saved-vocab highlighting in the reader ---------------------------
   Underlines every word in the visible iframe that's already in the
   current book's vocab journal. Closes the feedback loop between "I saved
   this word" and "here's where you see it while reading."

   Implementation notes:
   - Overlays live inside the iframe body, positioned absolutely at each
     matched word's rect (accounting for iframe scroll so paginated column
     turns don't break alignment).
   - Matching is stem-based: we compare the lowercased letter-only form of
     each on-page word against the vocab canonical form. So "run" matches
     "running" too — better recall reminder that way.
   - Rendered once per iframe on content load; refreshed on save/delete via
     `scheduleVocabHighlightRefresh` which throttles rapid saves.
   ------------------------------------------------------------------------ */
let vocabHighlightRefreshRaf = 0;

function scheduleVocabHighlightRefresh(): void {
  if (vocabHighlightRefreshRaf) return;
  vocabHighlightRefreshRaf = requestAnimationFrame(() => {
    vocabHighlightRefreshRaf = 0;
    if (!currentRendition) return;
    // Re-render for every iframe currently attached, since paginated /
    // continuous can have adjacent sections in the DOM.
    const iframes = el.viewer.querySelectorAll('iframe');
    iframes.forEach((f) => {
      const doc = (f as HTMLIFrameElement).contentDocument;
      if (doc?.body) renderVocabHighlightsForDoc(doc);
    });
  });
}

// The set of canonical vocab words to underline. Rebuilt cheaply — the
// journal rarely exceeds a few hundred entries.
function buildVocabSet(): Set<string> {
  const set = new Set<string>();
  for (const w of currentVocab.words) set.add(w.word);
  return set;
}

function renderVocabHighlightsForDoc(doc: Document): void {
  if (!doc || !doc.body) return;
  const vocabSet = buildVocabSet();

  // Clear any prior container so a stale set doesn't linger after removal.
  let container = doc.querySelector('[data-vocab-highlights]') as HTMLDivElement | null;
  if (container) container.remove();
  if (vocabSet.size === 0) return;

  container = doc.createElement('div');
  container.setAttribute('data-vocab-highlights', '');
  container.style.cssText = [
    'position:absolute',
    'inset:0',
    'pointer-events:none',
    'z-index:0',
  ].join(';');
  doc.body.appendChild(container);

  const rgb = accentRgbTuple();
  const win = doc.defaultView;
  const sx = win?.scrollX || 0;
  const sy = win?.scrollY || 0;

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript') return NodeFilter.FILTER_REJECT;
      // Skip our own overlay tree.
      if (parent.closest('[data-vocab-highlights]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const wordRe = /\S+/g;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node.textContent || '';
    let m: RegExpExecArray | null;
    while ((m = wordRe.exec(text))) {
      const raw = m[0];
      const stem = raw.toLowerCase().replace(/[^a-z']/g, '');
      if (!stem) continue;
      // Match if the whole word (stem) IS in the vocab OR if a vocab word
      // is a prefix of the stem (so "run" underlines "running"). We keep
      // this quick — set lookup + at most a handful of substring checks.
      let matched = vocabSet.has(stem);
      if (!matched) {
        for (const v of vocabSet) {
          if (v.length >= 3 && stem.startsWith(v)) { matched = true; break; }
        }
      }
      if (!matched) continue;

      const range = doc.createRange();
      try {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + raw.length);
      } catch { continue; }

      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        if (rect.width < 2 || rect.height < 2) continue;
        const marker = doc.createElement('div');
        marker.style.cssText = [
          'position:absolute',
          `left:${rect.left + sx}px`,
          `top:${rect.top + sy + rect.height - 2}px`,
          `width:${rect.width}px`,
          'height:2px',
          `background:rgba(${rgb}, 0.55)`,
          'border-radius:1px',
        ].join(';');
        container.appendChild(marker);
      }
    }
  }
}

// Classify a word's on-screen position relative to the visible viewport.
//  'visible' — paint it now
//  'before'  — earlier page/column; skip forward without turning
//  'after'   — later page/column; turn the page and try again
//  'gone'    — DOM detached / zero-size; skip
type WordPos = 'visible' | 'before' | 'after' | 'gone';

function classifyWord(fw: FocusWord): { pos: WordPos; range: Range | null; rect: DOMRect | null } {
  if(studyPdf&&ttsOn)return {pos:'visible',range:null,rect:null};
  if (!focusIframeDoc || !fw.node.parentNode) return { pos: 'gone', range: null, rect: null };
  const range = focusIframeDoc.createRange();
  try {
    const len = fw.node.textContent?.length ?? 0;
    range.setStart(fw.node, Math.min(fw.start, len));
    range.setEnd(fw.node, Math.min(fw.end, len));
  } catch { return { pos: 'gone', range: null, rect: null }; }
  const rect = range.getBoundingClientRect();
  if (!rect.width || !rect.height) return { pos: 'gone', range, rect };

  // Text/md is one continuous scrolling container (overflow-y:auto), not
  // epub's paginated columns — "visible" means inside that container's own
  // clipped box. Its content lives in the main document, so unlike the epub
  // iframe case below, `rect` is already in top-window coordinates — no
  // offset translation needed.
  if (currentTextElement) {
    const box = currentTextElement.getBoundingClientRect();
    if (bookStage) {
      if (rect.right <= box.left + 4) return { pos: 'before', range, rect };
      if (rect.left >= box.right - 4) return { pos: 'after', range, rect };
      return { pos: 'visible', range, rect };
    }
    if (rect.bottom <= box.top + 4) return { pos: 'before', range, rect };
    if (rect.top >= box.bottom - 4) return { pos: 'after', range, rect };
    return { pos: 'visible', range, rect };
  }

  const iframe = getVisibleIframe();
  if (!iframe) return { pos: 'gone', range, rect };

  // We compare the word's position against the on-screen viewer bounds in
  // top-window coordinates. Using iframe.clientWidth as "one page width"
  // was wrong: in continuous paginated mode epub.js can size an iframe to
  // hold the whole column strip (e.g. 8000px for 10 pages) and pagination
  // is done by the outer viewer scrolling. In that model a word on the
  // next page has rect.left ~ 5000, which is < iframe.clientWidth 8000
  // so the old check misclassified it as 'visible' — the cursor tried to
  // paint off-screen and the page never advanced.
  const iframeRect = iframe.getBoundingClientRect();
  const viewerRect = el.viewer.getBoundingClientRect();
  const winLeft   = iframeRect.left + rect.left;
  const winRight  = iframeRect.left + rect.right;
  const winTop    = iframeRect.top  + rect.top;
  const winBottom = iframeRect.top  + rect.bottom;

  // Fully to the left of / above the visible viewer = a previous page.
  if (winRight <= viewerRect.left + 4 || winBottom <= viewerRect.top + 4) {
    return { pos: 'before', range, rect };
  }
  // Fully to the right of / below the visible viewer = a later page.
  if (winLeft >= viewerRect.right - 4 || winTop >= viewerRect.bottom - 4) {
    return { pos: 'after', range, rect };
  }

  return { pos: 'visible', range, rect };
}

// Find the sentence that contains `wordIdx` — walking backward from wordIdx
// until we cross a sentence-ending word (or hit the start of focusWords),
// then forward until the next sentence-ending word (or end). Returns the
// [firstWordIdx, lastWordIdx] range inclusive.
// Block-level tags that end a "sentence" on their own even without trailing
// punctuation — a heading, list item, or table cell is never a run-on into
// whatever follows it just because it lacks a period. Markdown/web-article
// content is dense with these (headings, bullet lists) in a way prose-heavy
// EPUB chapters usually aren't, which is why a purely punctuation-based walk
// (the only check this function used to do) mostly got away with it in EPUB
// but visibly over-dims across whole sections of a Markdown/web article —
// every un-punctuated heading and list item got silently swallowed into one
// enormous "sentence".
const SENTENCE_BLOCK_TAGS = new Set([
  'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'BLOCKQUOTE', 'TD', 'TH', 'PRE', 'FIGCAPTION', 'DT', 'DD',
]);

function sentenceBlockAncestor(node: Node): Element | null {
  let el = node.parentElement;
  while (el) {
    if (SENTENCE_BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}

function sentenceRangeAround(wordIdx: number): [number, number] {
  if (wordIdx < 0 || wordIdx >= focusWords.length) return [-1, -1];

  const wordText = (fw: FocusWord) =>
    (fw.node.textContent || '').slice(fw.start, fw.end).trim();

  let start = wordIdx;
  while (start > 0) {
    if (endsSentence(wordText(focusWords[start - 1]), wordText(focusWords[start]))) break;
    if (sentenceBlockAncestor(focusWords[start - 1].node) !== sentenceBlockAncestor(focusWords[start].node)) break;
    start--;
  }
  let end = wordIdx;
  while (end < focusWords.length - 1) {
    if (endsSentence(wordText(focusWords[end]), wordText(focusWords[end + 1]))) break;
    if (sentenceBlockAncestor(focusWords[end].node) !== sentenceBlockAncestor(focusWords[end + 1].node)) break;
    end++;
  }
  return [start, end];
}

// Paint (or clear) the dim sentence-context overlay. `startWordIdx` and
// `endWordIdx` describe the sentence range in focusWords. Passing -1 for
// either clears the overlay. Idempotent — skipped when the sentence hasn't
// changed since the last paint, so it's cheap to call every word.
function paintSentenceRange(startWordIdx: number, endWordIdx: number): void {
  if (!focusIframeDoc) return;
  const key = `${startWordIdx}:${endWordIdx}`;
  if (key === currentSentenceKey) return;

  const overlay = ensureSentenceOverlay(focusIframeDoc);
  currentSentenceKey = key;

  if (startWordIdx < 0 || endWordIdx < 0 || endWordIdx < startWordIdx
      || startWordIdx >= focusWords.length || endWordIdx >= focusWords.length) {
    overlay.replaceChildren();
    overlay.style.opacity = '0';
    return;
  }

  const first = focusWords[startWordIdx];
  const last = focusWords[endWordIdx];
  if (!first?.node?.parentNode || !last?.node?.parentNode) {
    overlay.replaceChildren();
    overlay.style.opacity = '0';
    return;
  }

  // Range spanning the whole sentence. getClientRects returns one rect per
  // line the range wraps to, which is exactly what we want to paint.
  const sr = focusIframeDoc.createRange();
  try {
    const firstLen = first.node.textContent?.length ?? 0;
    const lastLen = last.node.textContent?.length ?? 0;
    sr.setStart(first.node, Math.min(first.start, firstLen));
    sr.setEnd(last.node, Math.min(last.end, lastLen));
  } catch {
    overlay.replaceChildren();
    overlay.style.opacity = '0';
    return;
  }

  const rects = sr.getClientRects();
  const { sx, sy } = overlayOffset(focusIframeDoc);
  const rgb = accentRgbTuple();

  // Rebuild children — one <div> per line rect. Reusing existing children
  // where possible avoids DOM churn during scroll-heavy transitions.
  const desiredCount = rects.length;
  while (overlay.childElementCount > desiredCount) overlay.lastElementChild?.remove();
  while (overlay.childElementCount < desiredCount) {
    const line = focusIframeDoc.createElement('div');
    line.style.cssText = [
      'position:absolute',
      'pointer-events:none',
      'border-radius:2px',
      `background:rgba(${rgb}, 0.10)`,
      'mix-blend-mode:multiply',
      'transition:transform 120ms linear, width 120ms linear, height 120ms linear',
      'will-change:transform,width,height',
      'left:0',
      'top:0',
    ].join(';');
    overlay.appendChild(line);
  }

  for (let i = 0; i < desiredCount; i++) {
    const r = rects[i];
    const child = overlay.children[i] as HTMLDivElement;
    child.style.transform = `translate(${r.left + sx}px, ${r.top + sy}px)`;
    child.style.width = `${r.width}px`;
    child.style.height = `${r.height}px`;
  }
  overlay.style.opacity = '1';
}

function paintRange(range: Range, rect: DOMRect, wordIdx: number = -1): void {
  if (!focusIframeDoc) return;

  // Paint the dim sentence context first (so the sharp word cursor sits
  // on top of it visually). Only when we know the word idx — the RSVP /
  // TTS callers pass it, but callers that only have a range don't.
  if (wordIdx >= 0) {
    const [sStart, sEnd] = sentenceRangeAround(wordIdx);
    paintSentenceRange(sStart, sEnd);
    journalNoteSentence(sStart, sEnd);
  }

  const overlay = ensureFocusOverlay(focusIframeDoc);
  const { sx, sy } = overlayOffset(focusIframeDoc);

  // Detect line break vs. same-line motion. A diagonal transition across
  // two lines looks wrong (the highlight swipes through the paragraph
  // instead of hopping) — so we suppress the transition for the frame of
  // the jump, then restore it. Threshold: half the word's own height,
  // which comfortably covers any font-size while still catching real
  // line changes.
  let brokeLine = false;
  if (lastPaintedRect) {
    const dy = Math.abs(rect.top - lastPaintedRect.top);
    brokeLine = dy > rect.height * 0.5;
  } else {
    brokeLine = true;   // first paint — no transition to look wrong
  }
  if (brokeLine) overlay.style.transition = 'opacity 120ms';

  overlay.style.transform = `translate(${rect.left + sx}px, ${rect.top + sy}px)`;
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
  overlay.style.opacity = '1';
  lastPaintedRect = rect;

  if (brokeLine) {
    // Restore the transition next frame so subsequent same-line moves
    // interpolate smoothly again.
    requestAnimationFrame(() => {
      if (focusOverlay) {
        focusOverlay.style.transition = 'transform 90ms linear, width 90ms linear, height 90ms linear, opacity 120ms';
      }
    });
  }

  void range;
}

function scheduleFocusTick(): void {
  clearTimeout(focusTimer);
  if (!focusModeOn || focusPaused) return;
  const wpm = Math.max(60, Math.min(1000, settings.focusModeWpm));
  const delay = 60000 / wpm;
  focusTimer = window.setTimeout(focusTick, delay);
}

// Turn a page and call cb() once the new page has actually painted, so
// classifyWord() reads fresh coordinates instead of stale ones from the
// old layout.
//
// The old version fired `rendition.next()` without awaiting its Promise
// and started polling at a 16ms threshold — well before the browser had
// painted the transition. classifyWord then saw the same "after"-page
// coordinates as before and either painted on the wrong page or thought
// the cursor still needed to advance, leaving the highlight stuck.
let advancingPage = false;

const raf = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const wait = (ms: number) => new Promise<void>(r => window.setTimeout(r, ms));

async function turnPageAndContinue(cb: () => void): Promise<void> {
  if (advancingPage) return;

  // Text/md is one continuous scroll, not epub's discrete pages — "turning
  // the page" means scrolling the container to reveal more content. No
  // section swap ever happens, so unlike the epub path below we never need
  // to re-collect focusWords: the same live DOM nodes stay valid, we just
  // need one paint frame for their new on-screen position to register.
  if (currentTextElement) {
    if (!focusModeOn && !ttsOn) { cb(); return; }
    advancingPage = true;
    const box = currentTextElement;
    const at = () => bookStage ? box.scrollLeft : box.scrollTop;
    const before = at();
    if (bookStage) await nextOpening();
    else box.scrollTop = Math.min(box.scrollHeight - box.clientHeight, before + box.clientHeight * 0.85);
    await raf();
    advancingPage = false;
    if (!focusModeOn && !ttsOn) return;
    if (at() <= before) {
      // Scroll position didn't move — genuinely nothing left below the fold.
      toast('End of book');
      if (focusModeOn) stopFocusMode();
      if (ttsOn) stopTts();
      return;
    }
    cb();
    return;
  }

  if (!currentRendition) { cb(); return; }
  advancingPage = true;

  const prevDoc = focusIframeDoc;

  try {
    // Rendition.next() resolves after the transition has been queued to the
    // DOM. Awaiting is the only way to know the layout has been updated.
    await nextOpening();
  } catch (err) {
    console.warn('focus: page turn failed:', err);
  }

  // One paint frame so getBoundingClientRect() reflects the new positions.
  await raf();

  // Cross-section turns replace the visible iframe entirely. Give the new
  // iframe a short window to become "the largest-intersection one" and to
  // finish laying out its body before we re-index its words.
  const deadline = performance.now() + 800;
  while (performance.now() < deadline) {
    if (!focusModeOn && !ttsOn) { advancingPage = false; return; }
    const vis = getVisibleIframe();
    const doc = vis?.contentDocument ?? null;

    if (doc && doc !== prevDoc && doc.body && doc.body.childNodes.length > 0) {
      // Section changed — one more frame for the new body to lay out, then
      // rebuild the word list from the new iframe.
      await raf();
      collectFocusWords();
      focusIndex = 0;
      break;
    }
    // Same iframe → in-section page turn. Layout already settled above.
    if (doc && doc === prevDoc) break;
    // No iframe yet (transient state during section swap) — wait and retry.
    await wait(40);
  }

  advancingPage = false;
  // Fixes a pre-existing gap while here: this function is also called from
  // TTS's page-turn paths (speakNextChunk/speakNextChunkPipelined), but the
  // callback used to only fire when RSVP focus mode was on — TTS and focus
  // mode are mutually exclusive, so TTS's own page turns across an epub
  // chapter boundary could never actually resume.
  if (focusModeOn || ttsOn) cb();
}

function focusTick(): void {
  if (!focusModeOn) return;
  if (advancingPage) return;   // page turn in progress; poll() will re-tick

  // Refresh word list if the DOM has been swapped out from under us
  // (section change moves us to a new iframe entirely).
  const visIframe = getVisibleIframe();
  if (visIframe && visIframe.contentDocument !== focusIframeDoc) {
    collectFocusWords();
    focusIndex = 0;
  }

  if (focusWords.length === 0) {
    toast('Focus mode: no more words');
    stopFocusMode();
    return;
  }

  // Walk forward through the word list skipping `before`-page words. Stop on
  // the first visible word (paint it), or the first `after`-page word (turn).
  let steps = 0;
  while (focusIndex < focusWords.length && steps++ < 5000) {
    const { pos, range, rect } = classifyWord(focusWords[focusIndex]);
    if (pos === 'visible' && range && rect) {
      paintRange(range, rect, focusIndex);
      focusIndex++;
      scheduleFocusTick();
      return;
    }
    if (pos === 'before' || pos === 'gone') { focusIndex++; continue; }
    // pos === 'after' → we've reached the end of the current page's content;
    // turn to the next page and resume with the first visible word there.
    turnPageAndContinue(() => focusTick());
    return;
  }

  // Ran out of words in this section entirely — force a hard advance.
  turnPageAndContinue(() => {
    if (focusWords.length === 0) {
      toast('End of book');
      stopFocusMode();
      return;
    }
    focusTick();
  });
}

// Locate the first word currently visible in the viewer. When focus mode
// is started mid-chapter we want the cursor to land on the current page,
// not walk from the section's first word.
function findFirstVisibleWordIndex(): number {
  for (let i = 0; i < focusWords.length; i++) {
    if (classifyWord(focusWords[i]).pos === 'visible') return i;
  }
  return -1;
}

function startFocusMode(): void {
  if (!currentRendition && !currentTextElement) { toast('Open a book first'); return; }
  focusModeOn = true;
  focusPaused = false;
  el.html.dataset.focusMode = 'on';
  el.focusPanel.hidden = false;
  el.focusModeBtn.classList.add('active');
  updateFocusPlayIcon();

  collectFocusWords();
  // Seek to the first word visible on the current page, so pressing F on
  // page 5 doesn't rewind to page 1 of the chapter.
  const startIdx = findFirstVisibleWordIndex();
  focusIndex = startIdx >= 0 ? startIdx : 0;

  const iframeCount = el.viewer.querySelectorAll('iframe').length;
  console.log(`[focus] iframes=${iframeCount} visibleDoc=${!!focusIframeDoc} words=${focusWords.length} startIdx=${focusIndex}`);

  if (focusWords.length === 0) {
    // Retry once after a beat — the visible iframe may still be settling
    // after a fresh open / theme change.
    window.setTimeout(() => {
      collectFocusWords();
      console.log(`[focus] retry words=${focusWords.length}`);
      if (focusWords.length === 0) {
        toast('Focus mode: no readable text found. Turn a page and try again.');
        stopFocusMode();
        return;
      }
      const retryIdx = findFirstVisibleWordIndex();
      focusIndex = retryIdx >= 0 ? retryIdx : 0;
      focusTick();
    }, 300);
    return;
  }

  focusTick();
  toast(`Focus mode · ${settings.focusModeWpm} wpm`);
}

function stopFocusMode(): void {
  focusModeOn = false;
  focusPaused = false;
  clearTimeout(focusTimer);
  el.html.dataset.focusMode = 'off';
  el.focusPanel.hidden = true;
  el.focusModeBtn.classList.remove('active');
  hideAllHighlights();
}

function toggleFocusPause(): void {
  if (!focusModeOn) return;
  focusPaused = !focusPaused;
  updateFocusPlayIcon();
  if (!focusPaused) scheduleFocusTick();
  else clearTimeout(focusTimer);
}

function updateFocusPlayIcon(): void {
  // When paused, show the play triangle (resume). When playing, show pause bars.
  (el.focusIconPlay as any).hidden = !focusPaused;
  (el.focusIconPause as any).hidden = focusPaused;
}

function stepFocus(delta: number): void {
  if (!focusModeOn) return;
  // focusTick auto-advances to focusIndex, so step by `delta` full words.
  focusIndex = Math.max(0, Math.min(focusWords.length - 1, focusIndex + (delta > 0 ? delta - 1 : delta)));
  focusTick();
}

function setFocusWpm(wpm: number): void {
  settings.focusModeWpm = wpm;
  persistSettings();
  el.focusWpmLabel.textContent = `${wpm} wpm`;
  if (focusModeOn && !focusPaused) scheduleFocusTick();
}

/* ============================================================
   Read-aloud (Text-to-Speech)

   Shares focusWords / classifyWord / paintRange / turnPageAndContinue
   with focus mode, so page-turn logic and word painting are one code
   path. TTS and focus mode are mutually exclusive — starting one
   stops the other.

   Word syncing uses SpeechSynthesisUtterance's `boundary` event
   (Chromium fires this reliably for 'word' events on desktop). We
   build the utterance text from a contiguous run of visible words,
   record each word's char-offset range, and paint the word whose
   range brackets the current boundary charIndex.
   ============================================================ */
type TtsEngine = 'system' | 'piper' | 'voca';

interface TtsSettings {
  engine: TtsEngine;
  vocaVoice:'F2'|'M2';
  rate: number;             // 0.5 – 2.0
  voiceUri: string;         // system engine: SpeechSynthesisVoice.voiceURI; '' = system default
  piperVoicePath: string;   // piper engine: id of a downloaded voice (e.g. "en_US-lessac-medium")
}

const DEFAULT_TTS: TtsSettings = {
  vocaVoice:'F2',
  engine: 'system',
  rate: 1.0,
  voiceUri: '',
  piperVoicePath: '',
};
let ttsSettings: TtsSettings = { ...DEFAULT_TTS, ...load<Partial<TtsSettings>>(KEY_TTS, {}) };
const persistTts = () => save(KEY_TTS, ttsSettings);

/* --- Piper engine state ------------------------------------------------ */
// `path` holds the voice id (the same value stored in piperVoicePath).
interface PiperVoice { path: string; name: string; lang: string; sample_rate: number; }
interface PiperStatus {
  voices: PiperVoice[];
}

let piperStatus: PiperStatus | null = null;

// --- Local AI (smart dictionary, chat) --------------------------------
// `path` is a stable model key: "webllm:<model id>" for a model running in
// this browser, or "server:<model name>" for a model on the user's own
// OpenAI-compatible server. See platform/llm.ts.
interface LlmModel { path: string; name: string; size_bytes: number; }
interface LlmStatus {
  models: LlmModel[];   // models that can be used right now
}
let llmStatus: LlmStatus | null = null;
let startupModels: Promise<LlmStatus | null>;

type LlmProviderKind = 'webllm' | 'server';
interface LlmConfig { provider: LlmProviderKind; serverUrl: string; }
const KEY_LLM_CONFIG = 'read.llm.config';
let llmConfig: LlmConfig = { provider: 'webllm', serverUrl: '', ...load<Partial<LlmConfig>>(KEY_LLM_CONFIG, {}) };
const persistLlmConfig = () => save(KEY_LLM_CONFIG, llmConfig);
// null = not checked yet. Set once on first Settings open / boot.
let webgpuOk: boolean | null = null;

// Which installed .gguf to use — persisted across sessions, same pattern as
// ttsSettings.piperVoicePath. Before this existed, every AI feature just
// took llmStatus.models[0] (alphabetically-first file in the models
// folder), so a second installed model was silently never used.
const KEY_LLM_MODEL = 'read.llm.modelPath';
let llmModelPath: string = load<string>(KEY_LLM_MODEL, '');
const persistLlmModel = () => save(KEY_LLM_MODEL, llmModelPath);

// Resolves the persisted choice against what's actually installed, falling
// back to the first available model if the saved one was deleted/renamed
// (or nothing was ever chosen) — same fallback shape as the Piper voice
// picker's "saved voice no longer exists" handling.
function currentLlmModel(): LlmModel | null {
  if (!isLlmReady()) return null;
  const models = llmStatus!.models;
  return models.find(m => m.path === llmModelPath) || models[0];
}

// Populates the model picker in the chat modal header. Only called when the
// modal is about to be shown (openChat already guards on isLlmReady, so
// there's always at least one model by the time this runs) — no need for a
// live boot-time refresh the way refreshChatButtonVisibility needs one.
function renderLlmModelSelect(): void {
  el.chatModelSelect.innerHTML = '';
  if (isCloudReady()) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = `${presetById(byokCfg.presetId).label} · ${byokCfg.model}`;
    el.chatModelSelect.appendChild(opt);
    el.chatModelSelect.disabled = true;
    return;
  }
  if (!isLlmReady()) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No local model installed';
    opt.disabled = true;
    el.chatModelSelect.appendChild(opt);
    el.chatModelSelect.disabled = true;
    return;
  }
  el.chatModelSelect.disabled = false;
  const models = llmStatus!.models;
  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m.path;
    opt.textContent = m.size_bytes > 0 ? `${m.name} (${fmtBytes(m.size_bytes)})` : m.name;
    if (m.path === llmModelPath) opt.selected = true;
    el.chatModelSelect.appendChild(opt);
  }
  // Saved choice no longer exists (deleted/renamed) — fall back to first,
  // same as the Piper voice select does.
  if (!models.some(m => m.path === llmModelPath)) {
    llmModelPath = models[0].path;
    persistLlmModel();
    el.chatModelSelect.value = llmModelPath;
  }
}

function isLlmReady(): boolean {
  return !!llmStatus && llmStatus.models.length > 0;
}

// The chat toolbar button is persistent chrome (not gated per-lookup like
// dictAiBtn/vocabAiBtn), so it needs its own visibility refresh whenever LLM
// readiness could have changed — after the boot-time probe resolves, and
// whenever a new book opens. Also stays hidden for PDF until the parallel
// pdf.js parse in openPdfReader resolves currentPdfDoc — otherwise the
// button would appear before there's any text to extract.
function refreshChatButtonVisibility(): void {
  const pdfNotReady = activeFormat === 'pdf' && !currentPdfDoc;
  el.chatBtn.hidden = !isAiReady() || pdfNotReady;
}

// Works out which models can be used right now: WebLLM models this browser
// has downloaded, or every model the configured server reports. Never throws
// — a failed probe just means "no models".
async function refreshLlmStatus(): Promise<LlmStatus | null> {
  const models: LlmModel[] = [];
  try {
    if (llmConfig.provider === 'server') {
      if (llmConfig.serverUrl) {
        for (const id of await serverListModels(llmConfig.serverUrl)) {
          models.push({ path: `server:${id}`, name: id, size_bytes: 0 });
        }
      }
    } else {
      for (const m of WEBLLM_CATALOG) {
        if (installedWebllmIds().includes(m.id)) {
          models.push({ path: `webllm:${m.id}`, name: m.label, size_bytes: m.sizeMb * 1024 * 1024 });
        }
      }
    }
  } catch (err) {
    console.warn('Local AI status check failed:', err);
  }
  llmStatus = { models };
  return llmStatus;
}

// Turns a model key from LlmModel.path into the target complete() expects.
function llmTargetFor(model: LlmModel): LlmTarget {
  if (model.path.startsWith('server:')) {
    return { provider: 'server', model: model.path.slice('server:'.length), serverUrl: llmConfig.serverUrl };
  }
  return { provider: 'webllm', model: model.path.slice('webllm:'.length) };
}

let piperAudio: HTMLAudioElement | null = null;
let piperAudioUrl: string | null = null;
// rAF handle for the highlight paint loop. See startPiperPaintLoop —
// `timeupdate` fires only ~4×/sec on Chromium, which is ~one word of lag
// at 150 wpm. rAF gives us ~60Hz polling of audio.currentTime instead.
let piperPaintRafId = 0;
// Char-offset → word-index map for the currently playing utterance, plus
// pre-computed per-word start times (seconds) once audio duration is known.
let piperChunkWords: Array<{ wordIdx: number; text: string }> = [];
let piperWordStarts: number[] = [];
let piperLastPaintedWordIdx = -1;
// Advance token used to invalidate in-flight synths when the user hits stop/next.
let piperGenToken = 0;

let ttsOn = false;
let ttsPaused = false;
let ttsVoiceList: SpeechSynthesisVoice[] = [];
let ttsResumeInterval: number | undefined;

// Chunking sizes. We prefer to cut on a sentence boundary (period, question
// mark, exclamation, ellipsis) so the synth engine's own end-of-sentence
// pause lands at the chunk seam. The size range makes sure we never emit a
// super-short chunk (which would waste synth latency on every "Yes." fragment)
// nor a super-long one (which would push first-chunk playback latency).
const TTS_MIN_CHUNK_WORDS = 3;
const TTS_MAX_CHUNK_WORDS = 30;

// Word tokens include trailing punctuation (regex is `\S+`), so we can just
// check the last character of the word after stripping closing quotes /
// brackets. Matches things like `"yes."`, `world!)`, `truly?›`.
const SENTENCE_END_RE = /[.!?…]$/;
const TRAILING_CLOSING_RE = /["'”’)\]}»›]+$/;
// Titles/abbreviations that are (almost) never the last word of a sentence.
const NON_TERMINAL_ABBREVS = new Set([
  'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'fig', 'figs', 'eq',
  'gen', 'col', 'capt', 'lt', 'sgt', 'rev', 'hon', 'gov', 'sen', 'rep', 'cf', 'pp', 'vol',
  'ave', 'blvd', 'rd', 'viz',
]);
const NEXT_STARTS_LOWER_RE = /^[("'“‘[]*[a-z]/;

// `next` is the following word, when known. A terminator followed by a
// lowercase word isn't a sentence end ("Dr. smith", "approx. five", and the
// dialogue tag in `"Why?" she asked`). Abbreviations ("Mr.", "e.g.", "J.")
// and mid-sentence ellipses don't end sentences either.
function endsSentence(text: string, next?: string): boolean {
  const t = text.replace(TRAILING_CLOSING_RE, '');
  if (!SENTENCE_END_RE.test(t)) return false;
  if (next && NEXT_STARTS_LOWER_RE.test(next)) return false;
  if (/[.]{2,}$|…$/.test(t) || !t.endsWith('.')) return true;   // ellipsis, ?, !
  const base = t.replace(/^[("'“‘[]+/, '').slice(0, -1);
  if (/^[A-Z]$/.test(base) && base !== 'I') return false;        // initials: "J. Smith"
  if (/^(?:[A-Za-z]{1,2}[.])+[A-Za-z]{1,2}$/.test(base)) {       // dotted acronyms
    return !/^(?:e[.]g|i[.]e|a[.]k[.]a|p[.]s)$/i.test(base);
  }
  return !NON_TERMINAL_ABBREVS.has(base.toLowerCase());
}

function isTtsOn(): boolean { return ttsOn; }
function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function isPiperReady(): boolean {
  return !!piperStatus && piperStatus.voices.length > 0;
}

// Lists the voices downloaded into this browser, shaped the way the voice
// picker expects. Piper runs in-browser, so there is no separate engine to
// check — only the voices.
async function refreshPiperStatus(): Promise<PiperStatus | null> {
  try {
    const ids = await piperStored();
    piperStatus = {
      voices: ids.map(id => ({
        path: id,
        name: PIPER_CATALOG.find(v => v.id === id)?.label ?? id,
        lang: '',
        sample_rate: 22050,
      })),
    };
    return piperStatus;
  } catch (err) {
    console.warn('Could not list Piper voices:', err);
    piperStatus = null;
    return null;
  }
}

function loadVoices() {
  if (!isTtsSupported()) return;
  ttsVoiceList = speechSynthesis.getVoices();
  renderVoiceList();
}

function renderVoiceList() {
  if (!el.ttsVoiceSelect) return;
  el.ttsVoiceSelect.innerHTML = '';
  if(ttsSettings.engine==='voca'){
    el.ttsVoiceSelect.add(new Option('Tiny Voca · Female','F2'));
    el.ttsVoiceSelect.add(new Option('Tiny Voca · Male','M2'));
    el.ttsVoiceSelect.add(new Option('Tiny Voca · Story Female', 'sf1'));
    el.ttsVoiceSelect.add(new Option('Tiny Voca · Story Male', 'sm3'));
    el.ttsVoiceSelect.value = getStoryVoice() || ttsSettings.vocaVoice;
    return;
  }

  if (ttsSettings.engine === 'piper') {
    if (!piperStatus) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Loading…';
      opt.disabled = true;
      el.ttsVoiceSelect.appendChild(opt);
      return;
    }
    if (piperStatus.voices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No voices — click ⓘ';
      opt.disabled = true;
      el.ttsVoiceSelect.appendChild(opt);
      return;
    }
    for (const v of piperStatus.voices) {
      const opt = document.createElement('option');
      opt.value = v.path;
      opt.textContent = v.lang ? `${v.name} (${v.lang})` : v.name;
      if (v.path === ttsSettings.piperVoicePath) opt.selected = true;
      el.ttsVoiceSelect.appendChild(opt);
    }
    // If saved voice no longer exists, fall back to first available.
    if (!piperStatus.voices.some(v => v.path === ttsSettings.piperVoicePath)) {
      ttsSettings.piperVoicePath = piperStatus.voices[0].path;
      persistTts();
      el.ttsVoiceSelect.value = ttsSettings.piperVoicePath;
    }
    return;
  }

  // System engine
  const def = document.createElement('option');
  def.value = '';
  def.textContent = 'System default';
  el.ttsVoiceSelect.appendChild(def);

  // Prefer English voices first — they're overwhelmingly what a Latin-script
  // EPUB will need, and Chromium ships dozens of remote voices that clutter
  // the list.
  const sorted = [...ttsVoiceList].sort((a, b) => {
    const aEn = a.lang.startsWith('en') ? 0 : 1;
    const bEn = b.lang.startsWith('en') ? 0 : 1;
    if (aEn !== bEn) return aEn - bEn;
    return a.name.localeCompare(b.name);
  });

  for (const v of sorted) {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === ttsSettings.voiceUri) opt.selected = true;
    el.ttsVoiceSelect.appendChild(opt);
  }
}

function updateEngineUi() {
  el.ttsEngineSelect.value = ttsSettings.engine;
  // Setup button only makes sense for Piper.
  el.ttsSetupBtn.hidden = ttsSettings.engine !== 'piper';
  renderVoiceList();
  // Cache button visibility depends on both engine and piper readiness —
  // fire-and-forget the async check.
  void refreshCacheButtonForCurrentSection();
}

function getSelectedVoice(): SpeechSynthesisVoice | null {
  if (!ttsSettings.voiceUri) return null;
  return ttsVoiceList.find(v => v.voiceURI === ttsSettings.voiceUri) || null;
}

let pdfSpeechSession=0;
let pdfLoadingSpeech=false;
let pdfSpeechStart=0;
async function loadPdfSpeech(start:import('../../src/pdf/speech').Start,direction=1) {
  const reader=studyPdf;
  if (!reader || !ttsOn) return;
  const session=++pdfSpeechSession;
  pdfLoadingSpeech=true;
  focusWords=[];focusIndex=0;focusIframeDoc=document;
  try {
    const loaded=await reader.voice.load(start,direction);
    if (session!==pdfSpeechSession || reader!==studyPdf || !ttsOn) return;
    pdfLoadingSpeech=false;
    if (!loaded) {
      if (start.page>pdfTotalPages) reader.voice.finish();
      toast(start.page>pdfTotalPages?'End of PDF':'No readable text found. Try a different page.');
      stopTts();return;
    }
    focusWords=loaded.words;
    focusIndex=direction<0?sentenceRangeAround(loaded.index)[0]:loaded.index;
    pdfSpeechStart=focusIndex;
    if(ttsPaused){
      reader.voice.follow(focusIndex,sentenceRangeAround(focusIndex)[1]);
      ttsGapHeld=()=>{
        if(ttsSettings.engine==='system')speechSynthesis.resume();
        speakNextChunk();
      };
      return;
    }
    speakNextChunk();
  } catch (error) {
    if (session!==pdfSpeechSession) return;
    toast(error instanceof Error?error.message:'Could not read this PDF page.');
    stopTts();
  }
}
function followPdfSpeech(index:number) {
  if (!studyPdf || !ttsOn || ttsPaused || !focusWords[index]) return;
  const [start,end]=sentenceRangeAround(index);
  if(index<pdfSpeechStart)pdfSpeechStart=0;
  const from=Math.max(start,pdfSpeechStart);
  studyPdf.voice.follow(from,end);
  bookPdf?.reveal();
  journalNoteSentence(from,end);
}
function startTts(pdfStart?:import('../../src/pdf/speech').Start): void {
  stopPdfSelection();
  if (!currentRendition && !currentTextElement && !studyPdf) { toast('Open a book first'); return; }
  if (ttsSettings.engine === 'system' && !isTtsSupported()) {
    toast('Text-to-speech not supported'); return;
  }
  if (ttsSettings.engine === 'piper' && !isPiperReady()) {
    openPiperSetup();
    toast('Piper needs setup — see the panel');
    return;
  }
  if (isFocusModeOn()) stopFocusMode();     // mutually exclusive

  ttsOn = true;
  ttsPaused = false;
  el.html.dataset.ttsMode = 'on';
  el.ttsPanel.hidden = false;
  el.ttsBtn.classList.add('active');
  updateTtsPlayIcon();
  if(studyPdf){void loadPdfSpeech(pdfStart||studyPdf.voice.start());return;}

  collectFocusWords();
  const startIdx = findFirstVisibleWordIndex();
  focusIndex = startIdx >= 0 ? startIdx : 0;

  if (focusWords.length === 0) {
    window.setTimeout(() => {
      collectFocusWords();
      if (focusWords.length === 0) {
        toast('Read aloud: no readable text found. Turn a page and try again.');
        stopTts();
        return;
      }
      const retryIdx = findFirstVisibleWordIndex();
      focusIndex = retryIdx >= 0 ? retryIdx : 0;
      speakNextChunk();
    }, 300);
    return;
  }

  speakNextChunk();
  const engineLabel = ttsSettings.engine === 'voca' ? 'Tiny Voca' : ttsSettings.engine === 'piper' ? 'Piper' : 'System';
  toast(`Read aloud · ${engineLabel} · ${ttsSettings.rate.toFixed(1)}×`);
}

function stopTts(): void {
  $('voca-loading').hidden = true;
  if(studyPdf){pdfSpeechSession++;pdfLoadingSpeech=false;studyPdf.voice.clear();focusWords=[];focusIndex=0;focusIframeDoc=null;}
  ttsOn = false;
  ttsPaused = false;
  clearTtsResumeKeepAlive();
  if (isTtsSupported()) {
    try { speechSynthesis.cancel(); } catch {}
  }
  stopPiperPlayback();
  stopCachedPlayback();
  el.html.dataset.ttsMode = 'off';
  el.ttsPanel.hidden = true;
  el.ttsBtn.classList.remove('active');
  updateTtsPlayIcon();
  hideAllHighlights();
}

function pauseTts(): void {
  if (!ttsOn || ttsPaused) return;
  ttsPaused = true;
  if (cachedPlayback) {
    cachedPlayback.audio.pause();
  } else if (ttsSettings.engine !== 'system') {
    piperAudio?.pause();
    // The paint loop self-terminates on the next tick because audio.paused
    // is now true, but calling explicitly saves one wasted animation frame.
    stopPiperPaintLoop();
  } else {
    try { speechSynthesis.pause(); } catch {}
    clearTtsResumeKeepAlive();
  }
  updateTtsPlayIcon();
}

function resumeTts(): void {
  if (!ttsOn || !ttsPaused) return;
  ttsPaused = false;
  if (ttsGapHeld) {
    const held = ttsGapHeld;
    ttsGapHeld = null;
    updateTtsPlayIcon();
    held();
    return;
  }
  if (cachedPlayback) {
    cachedPlayback.audio.play()
      .then(() => startCachedPaintLoop())
      .catch(err => console.warn('resume cached:', err));
  } else if (ttsSettings.engine !== 'system') {
    piperAudio?.play()
      .then(() => startPiperPaintLoop())
      .catch(err => console.warn('resume piper:', err));
  } else {
    try { speechSynthesis.resume(); } catch {}
    installTtsResumeKeepAlive();
  }
  updateTtsPlayIcon();
}

function toggleTtsPause(): void {
  if (selectionSpeech) { toggleSelectionSpeech(); return; }
  if (!ttsOn) return;
  if (ttsPaused) resumeTts(); else pauseTts();
}

function updateTtsPlayIcon(): void {
  // SVG elements have no .hidden property — toggle the attribute instead.
  const showPlay = selectionSpeech ? selectionSpeech.state !== 'playing' : !ttsOn || ttsPaused;
  el.ttsIconPlay.toggleAttribute("hidden", !showPlay);
  el.ttsIconPause.toggleAttribute("hidden", showPlay);
}

// Chromium's speech synthesis has a well-documented ~15s bug where the
// utterance silently pauses if it runs long. Poking pause/resume on an
// interval keeps it awake through long paragraphs.
function installTtsResumeKeepAlive(): void {
  clearTtsResumeKeepAlive();
  ttsResumeInterval = window.setInterval(() => {
    if (!ttsOn || ttsPaused) return;
    if (!speechSynthesis.speaking) return;
    try { speechSynthesis.pause(); speechSynthesis.resume(); } catch {}
  }, 12_000);
}

function clearTtsResumeKeepAlive(): void {
  if (ttsResumeInterval !== undefined) {
    clearInterval(ttsResumeInterval);
    ttsResumeInterval = undefined;
  }
}

function stepTts(delta: number): void {
  if (selectionSpeech) { void playSelection(selectionSpeech.at + delta); return; }
  if (!ttsOn) return;
  if(studyPdf){
    if(pdfLoadingSpeech||!focusWords.length)return;
    const [start,end]=sentenceRangeAround(Math.min(focusIndex,focusWords.length-1));
    const target=delta>0?end+1:start-1;
    cancelCurrentUtterance();ttsPaused=false;updateTtsPlayIcon();
    if(target>=focusWords.length||(target<0&&studyPdf.voice.page>1)){
      void loadPdfSpeech({page:studyPdf.voice.page+Math.sign(delta)},Math.sign(delta));
    }else{
      focusIndex=target<0?0:sentenceRangeAround(target)[0];
      pdfSpeechStart=focusIndex;speakNextChunk();
    }
    return;
  }
  focusIndex = Math.max(0, Math.min(focusWords.length - 1, focusIndex + delta));
  cancelCurrentUtterance();
  ttsPaused = false;
  updateTtsPlayIcon();
  speakNextChunk();
}

// Find the focusWords index for a click landing at (container, offset) inside
// the visible iframe. Returns -1 if the click didn't land on a text node we
// track (e.g., between paragraphs, on an image, in an ad-hoc rebuild).
//
// The click may land inside a word's char range (return that word), or in
// whitespace between words (advance to the next word in the same text node),
// or on a different text node entirely (find the next tracked word globally).
function findWordIdxAt(container: Node, offset: number): number {
  // Fast path: click landed inside a tracked word.
  for (let i = 0; i < focusWords.length; i++) {
    const w = focusWords[i];
    if (w.node === container && offset >= w.start && offset <= w.end) return i;
  }
  // Whitespace between words in the same text node — take the next word.
  for (let i = 0; i < focusWords.length; i++) {
    const w = focusWords[i];
    if (w.node === container && w.start >= offset) return i;
  }
  // Different text node — walk forward from the click's DOM position.
  // Cheap heuristic: pick the first tracked word whose node compares
  // after `container` in document order.
  for (let i = 0; i < focusWords.length; i++) {
    const w = focusWords[i];
    const cmp = container.compareDocumentPosition(w.node);
    if (cmp & Node.DOCUMENT_POSITION_FOLLOWING) return i;
  }
  return -1;
}

// Restart TTS playback from a specific focusWords index. Used by click-to-jump
// (and any other feature that wants to seek within the current page). Also
// clears ttsPaused so a click on someone who paused resumes playback from
// the clicked word — matches the expectation of "tap here to hear this."
function jumpTtsToWordIdx(idx: number): void {
  if (!ttsOn) return;
  if (idx < 0 || idx >= focusWords.length) return;
  focusIndex = idx;
  cancelCurrentUtterance();
  ttsPaused = false;
  updateTtsPlayIcon();
  speakNextChunk();
}

function cancelCurrentUtterance(): void {
  clearTtsGap();
  try { speechSynthesis.cancel(); } catch {}
  stopPiperPlayback();
  stopCachedPlayback();
}

function setTtsRate(rate: number): void {
  ttsSettings.rate = Math.max(0.5, Math.min(2, rate));
  persistTts();
  el.ttsRateLabel.textContent = `${ttsSettings.rate.toFixed(1)}×`;
  if (selectionSpeech?.audio) selectionSpeech.audio.playbackRate = ttsSettings.rate;
  else if (ttsSettings.engine === 'system') revoiceSelection();
  if (!ttsOn) return;

  if (ttsSettings.engine !== 'system') {
    // Adjust playbackRate on the current + prefetched audio. No gap, no
    // re-synth; the browser keeps the pitch (audio.preservesPitch).
    if (piperAudio) piperAudio.playbackRate = ttsSettings.rate;
    if (piperPrefetched) piperPrefetched.audio.playbackRate = ttsSettings.rate;
  } else {
    // System engine: rate is baked into the utterance at speak() time, so
    // an in-flight utterance won't pick up a new rate. Cancel + resume.
    cancelCurrentUtterance();
    speakNextChunk();
  }
}

let voiceSelection = 0;
async function setTtsVoice(value: string): Promise<void> {
  const selection = ++voiceSelection;
  if (ttsSettings.engine === 'voca') {
    if (value === 'sf1' || value === 'sm3') {
      toast('Preparing Tiny Voca Story voices…');
      try { await (await import('../../src/voca')).loadStoryVoices(); }
      catch {
        if (selection === voiceSelection && ttsSettings.engine === 'voca') {
          renderVoiceList();
          toast('Story voices could not load. Try again when online.');
        }
        return;
      }
      if (selection !== voiceSelection || ttsSettings.engine !== 'voca') return;
      setStoryVoice(value);
    } else {
      setStoryVoice('');
      ttsSettings.vocaVoice = value === 'M2' ? 'M2' : 'F2';
    }
    renderVoiceList();
  }
  else if (ttsSettings.engine === 'piper') {
    ttsSettings.piperVoicePath = value;
  } else {
    ttsSettings.voiceUri = value;
  }
  persistTts();
  revoiceSelection();
  if (ttsOn) {
    cancelCurrentUtterance();
    speakNextChunk();
  }
}

/* --- Piper voice setup -------------------------------------------------
   Voices are downloaded into this browser the first time you install them
   (stored by the Piper library in the Origin Private File System). Installed
   voices show a tag and can be removed; the rest show an Install button.
   ---------------------------------------------------------------------- */
const activeDownloads = new Map<string, boolean>();

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// UI helper: update a progress bar + label inside a catalog row.
function paintProgress(container: HTMLElement, received: number, total: number, phase: string) {
  const bar = container.querySelector<HTMLSpanElement>('.piper-progress-bar span');
  const label = container.querySelector<HTMLDivElement>('.piper-progress-label');
  if (bar) {
    const pct = total > 0 ? Math.min(100, (received / total) * 100) : 0;
    bar.style.width = `${pct}%`;
  }
  if (label) {
    label.textContent = total > 0
      ? `${phase} · ${fmtBytes(received)} / ${fmtBytes(total)}`
      : `${phase} · ${fmtBytes(received)}`;
  }
}

// Same bar, for progress reported as a 0–1 fraction plus a free-form label
// (WebLLM reports its own stage text).
function paintFraction(container: HTMLElement, fraction: number, label: string) {
  const bar = container.querySelector<HTMLSpanElement>('.piper-progress-bar span');
  const text = container.querySelector<HTMLDivElement>('.piper-progress-label');
  if (bar) bar.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
  if (text) text.textContent = label;
}

function showPiperError(message: string): void {
  el.piperErrorBody.textContent = message;
  el.piperErrorBanner.hidden = false;
}
function hidePiperError(): void { el.piperErrorBanner.hidden = true; }

function showLlmError(message: string): void {
  el.llmErrorBody.textContent = message;
  el.llmErrorBanner.hidden = false;
}
function hideLlmError(): void { el.llmErrorBanner.hidden = true; }

async function openPiperSetup(): Promise<void> {
  el.piperSetupModal.hidden = false;
  hidePiperError();
  el.piperVoicesStatus.textContent = 'Checking…';
  el.piperVoicesStatus.className = 'piper-status';
  await refreshPiperStatus();
  renderPiperSetupModal();
  updateEngineUi();
}

function closePiperSetup(): void { el.piperSetupModal.hidden = true; }

function renderPiperSetupModal(): void {
  const s = piperStatus;
  if (!s) {
    el.piperVoicesStatus.textContent = 'Could not list voices';
    el.piperVoicesStatus.className = 'piper-status err';
    el.piperVoiceCatalog.innerHTML = '';
    return;
  }
  if (s.voices.length === 0) {
    el.piperVoicesStatus.textContent = 'No voices downloaded yet — install one below';
    el.piperVoicesStatus.className = 'piper-status warn';
  } else {
    el.piperVoicesStatus.textContent = `${s.voices.length} voice${s.voices.length === 1 ? '' : 's'} downloaded`;
    el.piperVoicesStatus.className = 'piper-status ok';
  }
  renderVoiceCatalog();
}

// Curated voices. Each id is the Hugging Face voice key used by the Piper
// browser library (rhasspy/piper-voices), so models match the desktop app.
interface CatalogVoice {
  id: string;           // full piper voice id, e.g. "en_US-lessac-medium"
  label: string;        // human display name
  desc: string;         // one-line character
  sizeMb: number;       // rough .onnx size for progress messaging
}

const PIPER_CATALOG: CatalogVoice[] = [
  { id: 'en_US-ryan-high', label: 'Ryan (US, male, high)', desc: 'Best for long reading · natural pacing', sizeMb: 121 },
  { id: 'en_US-ljspeech-high', label: 'LJSpeech (US, female, high)', desc: 'Audiobook-style, very smooth', sizeMb: 114 },
  { id: 'en_US-lessac-high', label: 'Lessac (US, female, high)', desc: 'Clear, neutral, high quality', sizeMb: 114 },
  { id: 'en_GB-cori-high', label: 'Cori (UK, female, high)', desc: 'British, warm narrator', sizeMb: 114 },
  { id: 'en_US-lessac-medium', label: 'Lessac (US, female)', desc: 'Clear, neutral', sizeMb: 63 },
  { id: 'en_US-libritts_r-medium', label: 'LibriTTS-R (US, female)', desc: 'Warm, expressive', sizeMb: 63 },
  { id: 'en_US-ryan-medium', label: 'Ryan (US, male)', desc: 'Conversational', sizeMb: 63 },
  { id: 'en_US-amy-medium', label: 'Amy (US, female)', desc: 'Friendly, animated', sizeMb: 63 },
  { id: 'en_US-kristin-medium', label: 'Kristin (US, female)', desc: 'Calm, even', sizeMb: 63 },
  { id: 'en_US-norman-medium', label: 'Norman (US, male)', desc: 'Steady, mature', sizeMb: 63 },
  { id: 'en_US-hfc_male-medium', label: 'HFC (US, male)', desc: 'Natural, HuggingFace', sizeMb: 63 },
  { id: 'en_US-hfc_female-medium', label: 'HFC (US, female)', desc: 'Natural, HuggingFace', sizeMb: 63 },
  { id: 'en_GB-alan-medium', label: 'Alan (UK, male)', desc: 'British, calm', sizeMb: 63 },
  { id: 'en_GB-jenny_dioco-medium', label: 'Jenny (UK, female)', desc: 'British, friendly', sizeMb: 63 },
  { id: 'en_GB-alba-medium', label: 'Alba (Scottish, female)', desc: 'Scottish, clear', sizeMb: 63 },
  { id: 'en_GB-northern_english_male-medium', label: 'Northern English male', desc: 'UK regional', sizeMb: 63 },
];

async function installPiperVoice(voice: CatalogVoice, row: HTMLElement): Promise<void> {
  const key = `voice:${voice.id}`;
  if (activeDownloads.has(key)) return;
  activeDownloads.set(key, true);

  hidePiperError();
  const btn = row.querySelector<HTMLButtonElement>('.piper-mini-btn');
  const progress = row.querySelector<HTMLElement>('.piper-progress');
  const estimate = voice.sizeMb * 1024 * 1024;
  if (btn) { btn.disabled = true; btn.textContent = 'Downloading…'; }
  if (progress) {
    progress.hidden = false;
    paintProgress(progress, 0, estimate, 'Model');
  }

  try {
    await piperDownload(voice.id, (loaded, total) => {
      if (progress) paintProgress(progress, loaded, total || estimate, 'Model');
    });
    if (progress) paintProgress(progress, 1, 1, 'Done');
    toast(`Installed ${voice.label}`);
  } catch (err: any) {
    const msg = typeof err === 'string' ? err : (err?.message || String(err));
    console.error('voice install failed:', err);
    showPiperError(`${voice.label}: ${msg}`);
    if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
  } finally {
    activeDownloads.delete(key);
    await refreshPiperStatus();
    renderPiperSetupModal();
    updateEngineUi();
  }
}

async function removePiperVoice(voice: CatalogVoice): Promise<void> {
  try {
    await piperRemove(voice.id);
    toast(`Removed ${voice.label}`);
  } catch (err: any) {
    showPiperError(`${voice.label}: ${err?.message || String(err)}`);
  } finally {
    await refreshPiperStatus();
    renderPiperSetupModal();
    updateEngineUi();
  }
}

// Render the curated voice catalog. Installed voices get an "Installed" tag
// and a Remove button; the rest get an Install button with a size hint.
function renderVoiceCatalog(): void {
  const installedIds = new Set((piperStatus?.voices || []).map(v => v.path));
  el.piperVoiceCatalog.innerHTML = '';
  for (const voice of PIPER_CATALOG) {
    const installed = installedIds.has(voice.id);
    const li = document.createElement('li');
    li.className = 'piper-voice-row' + (installed ? ' installed' : '');
    li.innerHTML = `
      <div class="piper-voice-meta">
        <span class="piper-voice-name">${escapeHtml(voice.label)}</span>
        <span class="piper-voice-desc">${escapeHtml(voice.desc)} · ${voice.sizeMb} MB</span>
      </div>
      <div class="piper-voice-action">
        <div class="piper-progress" hidden>
          <div class="piper-progress-bar"><span></span></div>
          <div class="piper-progress-label">—</div>
        </div>
        ${installed
          ? '<span class="installed-tag">Installed</span> <button class="piper-mini-btn ghost" type="button">Remove</button>'
          : '<button class="piper-mini-btn" type="button">Install</button>'}
      </div>
    `;
    const btn = li.querySelector<HTMLButtonElement>('.piper-mini-btn');
    if (btn) {
      btn.addEventListener('click', () => installed ? removePiperVoice(voice) : installPiperVoice(voice, li));
    }
    el.piperVoiceCatalog.appendChild(li);
  }
}

/* --- Local AI setup ----------------------------------------------------
   Two engines, one model list:
     - In this browser: WebLLM downloads a Qwen2.5 model once and runs it on
       WebGPU. The set of installed models is remembered locally.
     - My own server: any OpenAI-compatible endpoint. Its models are listed
       from /v1/models.
   ---------------------------------------------------------------------- */
const KEY_LLM_INSTALLED = 'read.llm.installed';

function installedWebllmIds(): string[] {
  return load<string[]>(KEY_LLM_INSTALLED, []);
}

function setWebllmInstalled(id: string, installed: boolean): void {
  const ids = new Set(installedWebllmIds());
  if (installed) ids.add(id); else ids.delete(id);
  save(KEY_LLM_INSTALLED, [...ids]);
}

function renderLlmSetupSection(): void {
  el.llmProvider.value = llmConfig.provider;
  el.llmServerBlock.hidden = llmConfig.provider !== 'server';
  if (el.llmServerUrl.value === '' && llmConfig.serverUrl) el.llmServerUrl.value = llmConfig.serverUrl;

  if (llmConfig.provider === 'server') {
    el.llmEngineStatus.textContent = llmConfig.serverUrl
      ? `Server: ${llmConfig.serverUrl}`
      : 'Enter your server address below.';
    el.llmEngineStatus.className = 'piper-status' + (llmConfig.serverUrl ? ' ok' : '');
  } else if (webgpuOk === null) {
    el.llmEngineStatus.textContent = 'Checking for GPU support…';
    el.llmEngineStatus.className = 'piper-status';
  } else if (webgpuOk) {
    el.llmEngineStatus.textContent = 'WebGPU available — models run on your graphics card.';
    el.llmEngineStatus.className = 'piper-status ok';
  } else {
    el.llmEngineStatus.textContent = 'WebGPU isn\'t available in this browser. Try Chrome or Edge, or use your own server.';
    el.llmEngineStatus.className = 'piper-status err';
  }

  const count = llmStatus?.models.length ?? 0;
  if (count === 0) {
    el.llmModelsStatus.textContent = llmConfig.provider === 'server'
      ? 'No models reported by the server yet'
      : 'No models downloaded yet — install one below';
    el.llmModelsStatus.className = 'piper-status warn';
  } else {
    el.llmModelsStatus.textContent = `${count} model${count === 1 ? '' : 's'} ready`;
    el.llmModelsStatus.className = 'piper-status ok';
  }

  renderLlmModelCatalog();
}

function openSettings(): void {
  el.settingsModal.hidden = false;
  el.appearanceSelect.value = settings.appearance;

  document.querySelectorAll('.theme-card').forEach(card => {
    if ((card as HTMLElement).dataset.themeVal === settings.theme) {
      card.classList.add('active');
    } else {
      card.classList.remove('active');
    }
  });

  hideLlmError();
  renderLlmSetupSection();
  if (webgpuOk === null) {
    void webgpuAvailable().then(ok => {
      webgpuOk = ok;
      renderLlmSetupSection();
    });
  }
  // Status may be stale from boot or a while-ago install — refresh live
  // every time Settings opens rather than only once at startup.
  refreshLlmStatus().then(() => {
    renderLlmSetupSection();
    renderLlmModelSelect();
    refreshChatButtonVisibility();
  });
}

async function connectLlmServer(): Promise<void> {
  const url = normalizeServerUrl(el.llmServerUrl.value);
  if (!url) {
    el.llmServerStatus.textContent = 'Enter the server address first.';
    el.llmServerStatus.className = 'piper-status err';
    return;
  }
  el.llmServerConnect.disabled = true;
  el.llmServerStatus.textContent = 'Connecting…';
  el.llmServerStatus.className = 'piper-status';
  try {
    const ids = await serverListModels(url);
    llmConfig.serverUrl = url;
    persistLlmConfig();
    el.llmServerUrl.value = url;
    el.llmServerStatus.textContent = ids.length
      ? `Connected · ${ids.length} model${ids.length === 1 ? '' : 's'} available`
      : 'Connected, but the server lists no models.';
    el.llmServerStatus.className = 'piper-status ok';
  } catch (err: any) {
    el.llmServerStatus.textContent = err?.message || String(err);
    el.llmServerStatus.className = 'piper-status err';
  } finally {
    el.llmServerConnect.disabled = false;
  }
  await refreshLlmStatus();
  renderLlmSetupSection();
  renderLlmModelSelect();
  refreshChatButtonVisibility();
}

async function setLlmProvider(provider: LlmProviderKind): Promise<void> {
  llmConfig.provider = provider;
  persistLlmConfig();
  hideLlmError();
  await refreshLlmStatus();
  renderLlmSetupSection();
  renderLlmModelSelect();
  refreshChatButtonVisibility();
}

async function installLlmModel(model: WebLlmModel, row: HTMLElement): Promise<void> {
  const key = `model:${model.id}`;
  if (activeDownloads.has(key)) return;
  activeDownloads.set(key, true);

  hideLlmError();
  const btn = row.querySelector<HTMLButtonElement>('.piper-mini-btn');
  const progress = row.querySelector<HTMLElement>('.piper-progress');
  if (btn) { btn.disabled = true; btn.textContent = 'Downloading…'; }
  if (progress) {
    progress.hidden = false;
    paintFraction(progress, 0, 'Starting…');
  }

  try {
    await webllmInstall(model.id, (text, fraction) => {
      if (progress) paintFraction(progress, fraction, text || 'Downloading…');
    });
    setWebllmInstalled(model.id, true);
    if (progress) paintFraction(progress, 1, 'Done');
    toast(`Installed ${model.label}`);
  } catch (err: any) {
    const msg = typeof err === 'string' ? err : (err?.message || String(err));
    console.error('model install failed:', err);
    showLlmError(`${model.label}: ${msg}`);
    if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
  } finally {
    activeDownloads.delete(key);
    await refreshLlmStatus();
    renderLlmSetupSection();
    renderLlmModelSelect();
    refreshChatButtonVisibility();
  }
}

async function removeLlmModel(model: WebLlmModel): Promise<void> {
  try {
    await webllmRemove(model.id);
    setWebllmInstalled(model.id, false);
    toast(`Removed ${model.label}`);
  } catch (err: any) {
    showLlmError(`${model.label}: ${err?.message || String(err)}`);
  } finally {
    await refreshLlmStatus();
    renderLlmSetupSection();
    renderLlmModelSelect();
    refreshChatButtonVisibility();
  }
}

// In WebLLM mode, lists the catalog with install/remove buttons. In server
// mode, lists the models the server reported (nothing to install here).
function renderLlmModelCatalog(): void {
  el.llmModelCatalog.innerHTML = '';

  if (llmConfig.provider === 'server') {
    for (const model of llmStatus?.models ?? []) {
      const li = document.createElement('li');
      li.className = 'piper-voice-row installed';
      li.innerHTML = `
        <div class="piper-voice-meta">
          <span class="piper-voice-name">${escapeHtml(model.name)}</span>
          <span class="piper-voice-desc">Served by your server</span>
        </div>
        <div class="piper-voice-action"><span class="installed-tag">Available</span></div>
      `;
      el.llmModelCatalog.appendChild(li);
    }
    return;
  }

  const installed = new Set(installedWebllmIds());
  for (const model of WEBLLM_CATALOG) {
    const isInstalled = installed.has(model.id);
    const li = document.createElement('li');
    li.className = 'piper-voice-row' + (isInstalled ? ' installed' : '');
    li.innerHTML = `
      <div class="piper-voice-meta">
        <span class="piper-voice-name">${escapeHtml(model.label)}</span>
        <span class="piper-voice-desc">${escapeHtml(model.desc)} · ~${model.sizeMb} MB</span>
      </div>
      <div class="piper-voice-action">
        <div class="piper-progress" hidden>
          <div class="piper-progress-bar"><span></span></div>
          <div class="piper-progress-label">—</div>
        </div>
        ${isInstalled
          ? '<span class="installed-tag">Installed</span> <button class="piper-mini-btn ghost" type="button">Remove</button>'
          : '<button class="piper-mini-btn" type="button">Install</button>'}
      </div>
    `;
    const btn = li.querySelector<HTMLButtonElement>('.piper-mini-btn');
    if (btn) {
      btn.addEventListener('click', () => isInstalled ? removeLlmModel(model) : installLlmModel(model, li));
    }
    el.llmModelCatalog.appendChild(li);
  }
}


function warmReaderVoice(): void {
  const record = currentBookRecord;
  if (!record || ttsSettings.engine !== 'voca') return;
  void import('../../src/voca').then(voca => {
    if (currentBookRecord !== record || ttsSettings.engine !== 'voca') return;
    const sample = currentTextElement?.textContent?.trim().slice(0, 800)
      || el.viewer.querySelector('iframe')?.contentDocument?.body?.textContent?.trim().slice(0, 800);
    return voca.startVoca(sample ? voca.vocaLangForText(sample) : recordVoiceLanguage(record.id));
  }).catch(error => console.debug('Tiny Voca warm-up will retry on playback:', error));
}

function recordVoiceLanguage(bookId: string): 'en' | 'si' {
  try { return localStorage.getItem('read.voca.lang.' + bookId) === 'si' ? 'si' : 'en'; }
  catch { return 'en'; }
}

async function setTtsEngine(engine: TtsEngine): Promise<void> {
  voiceSelection++;
  $('voca-loading').hidden = true;
  ttsSettings.engine = engine;
  persistTts();
  if (engine === 'piper' && !piperStatus) await refreshPiperStatus();
  updateEngineUi();
  warmReaderVoice();
  revoiceSelection();
  if (ttsOn) {
    cancelCurrentUtterance();
    speakNextChunk();
  }
}

type ChunkWord = { wordIdx: number; text: string; glue?: boolean };
// A chunk is the words handed to the synth engine in one go, plus how the
// reader should pace the gap that follows it.
type Chunk = ChunkWord[] & { pauseAfterMs?: number; sentenceEnd?: boolean; aside?: boolean; softEnd?: boolean };

/* --- Structure-aware pacing --------------------------------------------
   Words are flat tokens, so on their own a heading ("Chapter 1") runs
   straight into the paragraph below it. These helpers recover the block
   (heading / paragraph / list item) each word lives in, so chunks never
   straddle blocks and headings, paragraphs and list items get a real pause.
   ----------------------------------------------------------------------- */
const TTS_BLOCK_SELECTOR =
  'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,figcaption,pre,tr,td,th,caption,div,section,article,header,footer,aside,summary';
const TTS_HEADING_SELECTOR = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
const TTS_HEADING_CLASS_RE = /(^|[-_ ])(title|subtitle|heading|subhead|chapter-?title|chap-?title|ch-?title)([-_ ]|$)/i;

const TTS_PAUSE_HEADING_MS = 750;
const TTS_PAUSE_PARAGRAPH_MS = 450;
const TTS_PAUSE_ITEM_MS = 320;
const TTS_PAUSE_SENTENCE_MS = 160;   // piper only: breath between sentences

const ttsScaledPause = (ms: number) => ms;

const ttsBlockCache = new WeakMap<Node, Element | null>();
const ttsHeadingCache = new WeakMap<Element, boolean>();

function ttsBlockOf(fw: FocusWord): Element | null {
  const cached = ttsBlockCache.get(fw.node);
  if (cached !== undefined) return cached;
  const block = fw.node.parentElement?.closest(TTS_BLOCK_SELECTOR) ?? null;
  ttsBlockCache.set(fw.node, block);
  return block;
}

// Calibre-style books give titles opaque classes (class="calibre12"), so fall
// back to how the block is styled: clearly larger than the body text.
function ttsLooksLikeHeading(block: Element): boolean {
  const tag = block.tagName;
  if (tag === 'LI' || tag === 'TD' || tag === 'TH' || tag === 'DD' || tag === 'DT' || tag === 'PRE' || tag === 'BLOCKQUOTE') return false;
  const doc = block.ownerDocument;
  const view = doc.defaultView;
  if (!view || !doc.body) return false;
  const size = parseFloat(view.getComputedStyle(block).fontSize);
  const base = parseFloat(view.getComputedStyle(doc.body).fontSize);
  return size > 0 && base > 0 && size >= base * 1.3;
}

function ttsIsHeading(fw: FocusWord): boolean {
  const parent = fw.node.parentElement;
  if (!parent) return false;
  if (parent.closest(TTS_HEADING_SELECTOR)) return true;
  // Many ebooks mark titles with a class on a plain <p>/<div> instead of <hN>.
  const block = ttsBlockOf(fw);
  if (!block) return false;
  let isHeading = ttsHeadingCache.get(block);
  if (isHeading === undefined) {
    const cls = typeof block.className === 'string' ? block.className : '';
    const short = (block.textContent || '').trim().length < 140;
    isHeading = short && (TTS_HEADING_CLASS_RE.test(cls) || ttsLooksLikeHeading(block));
    ttsHeadingCache.set(block, isHeading);
  }
  return isHeading;
}

function ttsWordText(idx: number): string {
  const fw = focusWords[idx];
  return fw ? (fw.node.textContent || '').slice(fw.start, fw.end).trim() : '';
}

/* --- Parentheticals ---------------------------------------------------
   Text in (parentheses) or [brackets] is an aside. Read in the same flow as
   the sentence around it, it sounds like part of the main clause. So an aside
   becomes its own chunk: a short pause before and after, no spoken brackets,
   and a comma on the text before it so the voice hands over naturally.
   ----------------------------------------------------------------------- */
const TTS_PAUSE_ASIDE_MS = 220;
const TTS_PAUSE_LINE_MS = 260;          // <br> line breaks (verse, addresses)
const TTS_PAGE_SPILL_WORDS = 28;        // finish a sentence that runs off the page, up to this many words
const TTS_ASIDE_MAX_WORDS = 60;       // an opener with no closer this close is just a stray "("
const TTS_PAREN_OPEN_RE = /^["'“‘]*[([]/;

let ttsParenWordsRef: FocusWord[] | null = null;
let ttsParenMap: Uint8Array = new Uint8Array(0);

function ttsComputeParenMap(): void {
  const n = focusWords.length;
  const map = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!TTS_PAREN_OPEN_RE.test(ttsWordText(i))) continue;
    const block = ttsBlockOf(focusWords[i]);
    let depth = 0;
    let end = -1;
    for (let j = i; j < n && j < i + TTS_ASIDE_MAX_WORDS; j++) {
      if (ttsBlockOf(focusWords[j]) !== block) break;
      for (const ch of ttsWordText(j)) {
        if (ch === '(' || ch === '[') depth++;
        else if ((ch === ')' || ch === ']') && depth > 0) depth--;
      }
      if (depth === 0) { end = j; break; }
    }
    if (end >= 0) {
      for (let k = i; k <= end; k++) map[k] = 1;
      i = end;
    }
  }
  ttsParenWordsRef = focusWords;
  ttsParenMap = map;
}

// True when the word at idx is inside a parenthetical (including its brackets).
function ttsInParen(idx: number): boolean {
  if (ttsParenWordsRef !== focusWords || ttsParenMap.length !== focusWords.length) ttsComputeParenMap();
  return ttsParenMap[idx] === 1;
}

function ttsBlockEndsAfter(idx: number): boolean {
  const cur = focusWords[idx];
  const nxt = focusWords[idx + 1];
  return !!cur && !!nxt && ttsBlockOf(cur) !== ttsBlockOf(nxt);
}

// Silence to leave after the word at idx: 0 inside a block, a longer one
// when the block (heading > paragraph > list item) ends there.
function ttsPauseAfter(idx: number): number {
  const cur = focusWords[idx];
  const nxt = focusWords[idx + 1];
  if (!cur || !nxt) return 0;
  const block = ttsBlockOf(cur);
  if (block === ttsBlockOf(nxt)) {
    // Same block: a <br> line break or a parenthetical opening / closing earns a pause.
    if (ttsNodeGap(idx + 1) === 'br') return ttsScaledPause(TTS_PAUSE_LINE_MS);
    return ttsInParen(idx) !== ttsInParen(idx + 1) ? ttsScaledPause(TTS_PAUSE_ASIDE_MS) : 0;
  }
  if (ttsIsHeading(cur)) return TTS_PAUSE_HEADING_MS;
  const tag = block?.tagName;
  if (tag === 'LI' || tag === 'DT' || tag === 'DD' || tag === 'TD' || tag === 'TH' || tag === 'TR') return TTS_PAUSE_ITEM_MS;
  return TTS_PAUSE_PARAGRAPH_MS;
}

// Tokens come from text nodes, so punctuation that sits outside an inline tag
// ("</a>, <em>" or "<em>.1</em>") arrives as its own token. Joined with plain
// spaces that becomes "Figure 8 .1" / "Chapter 1 ," — attach it to the word
// before it, and keep opening marks attached to the word after them.
const TTS_ATTACH_LEFT_RE = /^[,.;:!?)\]}…%]/;
const TTS_CLOSING_ONLY_RE = /^[”’»]+$/;
const TTS_OPENERS_ONLY_RE = /^[(\[{“‘«]+$/;
function ttsJoinTokens(words: ChunkWord[]): string {
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i > 0) {
      const glued = w.glue || TTS_ATTACH_LEFT_RE.test(w.text) || TTS_CLOSING_ONLY_RE.test(w.text) || TTS_OPENERS_ONLY_RE.test(words[i - 1].text);
      if (!glued) out += ' ';
    }
    out += w.text;
  }
  return out;
}

// Text actually sent to the engine. Headings, list items and other fragments
// usually lack closing punctuation; without it engines run them into the
// next line with no falling intonation, so close them with a full stop.
function ttsSpokenText(words: ChunkWord[]): string {
  const chunk = words as Chunk;
  let text = ttsJoinTokens(words);
  // Brackets aren't spoken; the pause and tone around the chunk carry the aside.
  if (chunk.aside) text = text.replace(/[()[\]]/g, '');
  const bare = text.replace(TRAILING_CLOSING_RE, '');
  if (/[.!?…:;,]$/.test(bare)) return text;
  // A chunk that stops mid-sentence (before/after an aside, or a long-sentence
  // cut) should sound unfinished, so it gets a comma instead of a full stop.
  return text + (chunk.softEnd ? ',' : '.');
}

const TTS_SOFT_BREAK_RE = /[,;:–—]$/;

// Collect a chunk of visible words starting at startIdx in focusWords.
//
// Rules:
//   - A chunk never crosses a block boundary (heading, paragraph, list item):
//     the pause after it is recorded in pauseAfterMs.
//   - Otherwise stop at the first real sentence end after MIN words (see
//     endsSentence — abbreviations, initials and dialogue tags don't count).
//   - Hard cap at MAX words; when a long sentence forces a cut, back up to the
//     last comma / semicolon / colon / dash so the break lands on a clause.
//   - Stop early if we hit an off-page word ('after' -> page turn needed).
//
// Doesn't mutate focusIndex — callers advance it when the chunk is committed.
// How the word at idx connects to the one before it when they live in
// different text nodes:
//   'glue'  – no whitespace between them (drop caps, "<em>8</em>.1", split words)
//   'br'    – a <br>/<hr> separates them (a line break even without whitespace)
//   'space' – ordinary word gap
function ttsNodeGap(idx: number): 'space' | 'glue' | 'br' {
  const cur = focusWords[idx];
  const prev = focusWords[idx - 1];
  if (!cur || !prev || prev.node === cur.node) return 'space';
  try {
    const r = cur.node.ownerDocument.createRange();
    r.setStart(prev.node, prev.end);
    r.setEnd(cur.node, cur.start);
    if (r.cloneContents().querySelector('br, hr')) return 'br';
    if (r.toString() === '' && ttsBlockOf(prev) === ttsBlockOf(cur)) return 'glue';
  } catch { /* detached nodes — treat as a normal gap */ }
  return 'space';
}

// When read-aloud is mid-sentence at the end of an EPUB page the chunk spills
// onto the next page; turn the page once the audio reaches those words.
let ttsSpillTurnPending = false;
function ttsTurnForSpill(): void {
  if (ttsSpillTurnPending || !currentRendition) return;
  ttsSpillTurnPending = true;
  nextOpening()
    .catch(() => {})
    .finally(() => { window.setTimeout(() => { ttsSpillTurnPending = false; }, 400); });
}

const TTS_URL_RE = /(?:https?:[/][/]|www[.])\S+/i;
const TTS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function collectVisibleChunkFrom(startIdx: number): { words: Chunk; hitAfter: boolean } {
  let r = collectVisibleChunkRaw(startIdx);
  // A chunk of only brackets / punctuation (what's left of "(see https://…)")
  // has nothing to say — skip it and take the next one.
  while (r.words.length > 0 && !TTS_WORD_CHAR_RE.test(r.words.map(w => w.text).join(''))) {
    r = collectVisibleChunkRaw(r.words[r.words.length - 1].wordIdx + 1);
  }
  return r;
}

function collectVisibleChunkRaw(startIdx: number): { words: Chunk; hitAfter: boolean } {
  const words: Chunk = [];
  let spillWords = 0;
  let idx = startIdx;
  let hitAfter = false;
  let chunkBlock: Element | null | undefined;
  let heading = false;
  let chunkInParen = false;

  const finish = (): { words: Chunk; hitAfter: boolean } => {
    const last = words[words.length - 1];
    if (last) {
      const pause = ttsPauseAfter(last.wordIdx);
      const sentenceEnd = endsSentence(last.text, ttsWordText(last.wordIdx + 1));
      if (pause > 0) words.pauseAfterMs = pause;
      words.sentenceEnd = sentenceEnd;
      words.aside = ttsInParen(words[0].wordIdx);
      words.softEnd = !sentenceEnd && !ttsBlockEndsAfter(last.wordIdx);
    }
    return { words, hitAfter };
  };

  while (idx < focusWords.length) {
    const fw = focusWords[idx];
    const { pos } = classifyWord(fw);
    // EPUB pages: finish a sentence that runs off the bottom of the page instead
    // of stopping mid-sentence and paying a page-turn gap in the middle of it.
    const spill = pos === 'after' && !currentTextElement && words.length > 0 && spillWords < TTS_PAGE_SPILL_WORDS
      && !endsSentence(words[words.length - 1].text, ttsWordText(idx));
    if (pos === 'visible' || spill) {
      const text = (fw.node.textContent || '').slice(fw.start, fw.end);
      const trimmed = text.trim();
      if (!trimmed) { idx++; continue; }
      if (TTS_URL_RE.test(trimmed)) { idx++; continue; }   // never spell a URL out

      const block = ttsBlockOf(fw);
      if (words.length === 0) {
        chunkBlock = block;
        heading = ttsIsHeading(fw);
        chunkInParen = ttsInParen(idx);
      } else if (block !== chunkBlock || ttsInParen(idx) !== chunkInParen || ttsNodeGap(idx) === 'br') {
        return finish();               // next block (or aside) starts here — end the chunk
      }

      if (words.length >= TTS_MAX_CHUNK_WORDS) {
        // Long sentence: cut at a clause break if there is one nearby.
        for (let k = words.length - 1; k >= Math.max(TTS_MIN_CHUNK_WORDS, words.length - 14); k--) {
          if (TTS_SOFT_BREAK_RE.test(words[k].text.replace(TRAILING_CLOSING_RE, ''))) {
            words.length = k + 1;
            break;
          }
        }
        return finish();
      }

      if (pos === 'after') spillWords++;
      words.push({ wordIdx: idx, text, glue: ttsNodeGap(idx) === 'glue' });
      idx++;
      // Headings are read whole (up to the cap); prose ends on a sentence.
      if ((studyPdf || (!heading && words.length >= TTS_MIN_CHUNK_WORDS)) && endsSentence(trimmed, ttsWordText(idx))) {
        return finish();
      }
    } else if (pos === 'before' || pos === 'gone') {
      idx++;
    } else {
      hitAfter = true;
      break;
    }
  }
  return finish();
}

// Speak the next chunk starting at (or after) focusIndex. Handles page
// turns transparently when there's nothing visible left to read. Dispatches
// to the currently-selected engine.
function speakNextChunk(): void {
  if (!ttsOn) return;
  if(studyPdf){
    if(pdfLoadingSpeech)return;
    if(ttsPaused){ttsGapHeld=speakNextChunk;return;}
    speakNextChunkPipelined();return;
  }

  // Refresh word list if the visible iframe has swapped (page turn).
  const visIframe = getVisibleIframe();
  if (visIframe && visIframe.contentDocument !== focusIframeDoc) {
    collectFocusWords();
    focusIndex = 0;
  }

  // If we have a cached WAV for the current section+voice, prefer it —
  // audio playback is instant, no synth latency. Fires async but we
  // don't wait; if it succeeds it takes over playback, if it fails
  // (miss, IO error, etc.) it returns false and we fall through to the
  // pipelined synth path.
  if (!cachedPlayback && ttsSettings.engine === 'piper') {
    tryStartCachedPlayback().then(started => {
      if (started) return;
      speakNextChunkPipelined();
    });
    return;
  }
  if (cachedPlayback) return;   // playback is already going via cached audio
  speakNextChunkPipelined();
}

// The classic pipelined path — extracted so speakNextChunk can decide
// between cached and pipelined without duplicating this.
function speakNextChunkPipelined(): void {
  if (!ttsOn) return;

  // Skip forward past 'before' and 'gone' words. First 'after' means we
  // need to turn a page.
  let startIdx = -1;
  while (focusIndex < focusWords.length) {
    const { pos } = classifyWord(focusWords[focusIndex]);
    if (pos === 'visible') { startIdx = focusIndex; break; }
    if (pos === 'before' || pos === 'gone') { focusIndex++; continue; }
    if (pos === 'after') break;
  }

  if (startIdx === -1) {
    if(studyPdf){void loadPdfSpeech({page:studyPdf.voice.page+1});return;}
    turnPageAndContinue(() => speakNextChunk());
    return;
  }

  const { words } = collectVisibleChunkFrom(startIdx);
  if (words.length === 0) {
    if(studyPdf){void loadPdfSpeech({page:studyPdf.voice.page+1});return;}
    turnPageAndContinue(() => speakNextChunk());
    return;
  }

  if (ttsSettings.engine !== 'system') {
    speakPiperChunk(words);
  } else {
    speakSystemChunk(words);
  }
}

/* --- System engine ----------------------------------------------------- */
// Pipelining strategy for system TTS: build utterance N, then have its
// onstart handler build+queue utterance N+1 into speechSynthesis's own
// queue. Chromium plays queued utterances back-to-back with no gap —
// this eliminates the 200-300ms hiccup at chunk boundaries that used to
// come from waiting for onend before building the next utterance.
//
// Cancellation: `speechSynthesis.cancel()` drops all queued utterances,
// so a stop/step still works cleanly. We also tag each utterance with a
// token so a cancelled utterance's late-arriving onend can't advance
// focusIndex behind the user's back.

function buildSystemUtterance(chunkWords: Chunk, token: number): SpeechSynthesisUtterance {
  let text = '';
  const map: Array<{ wordIdx: number; charStart: number; charEnd: number }> = [];
  for (let i = 0; i < chunkWords.length; i++) {
    if (i > 0) text += ' ';
    const start = text.length;
    text += chunkWords[i].text;
    map.push({ wordIdx: chunkWords[i].wordIdx, charStart: start, charEnd: text.length });
  }
  // Close fragments (headings, list items) so the voice falls and pauses.
  const spoken = ttsSpokenText(chunkWords);
  if (spoken.length > text.length) text = spoken;

  const u = new SpeechSynthesisUtterance(text);
  u.rate = ttsSettings.rate;
  const voice = getSelectedVoice();
  if (voice) { u.voice = voice; u.lang = voice.lang; }

  u.onstart = () => {
    if (token !== piperGenToken || !ttsOn) return;
    if(studyPdf){focusIndex=chunkWords[0].wordIdx;followPdfSpeech(focusIndex);return;}
    // Queue the next chunk RIGHT NOW so Chromium plays them back-to-back.
    // Only if there are more visible words on this page — page turns must
    // happen after playback ends, in onend/speakNextChunk.
    if (systemQueuedAhead) return;   // already have one queued
    // A heading / paragraph end needs a real pause, which natively queued
    // utterances can't give — onend schedules the next chunk after the gap.
    if (chunkWords.pauseAfterMs) return;
    const lastWordIdx = chunkWords[chunkWords.length - 1].wordIdx;
    const next = collectVisibleChunkFrom(lastWordIdx + 1);
    if (next.words.length === 0) return;
    const nextU = buildSystemUtterance(next.words, token);
    systemQueuedAhead = true;
    speechSynthesis.speak(nextU);
  };

  u.onboundary = (e: SpeechSynthesisEvent) => {
    if (e.name && e.name !== 'word') return;
    if (token !== piperGenToken) return;
    const charIdx = e.charIndex ?? 0;
    for (const w of map) {
      if (charIdx >= w.charStart && charIdx < w.charEnd) {
        const fw = focusWords[w.wordIdx];
        if (!fw) return;
        const { pos, range, rect } = classifyWord(fw);
        if (pos === 'visible' && range && rect) paintRange(range, rect, w.wordIdx);
        else if (pos === 'after') ttsTurnForSpill();
        focusIndex = w.wordIdx;
        if(studyPdf)followPdfSpeech(focusIndex);
        return;
      }
    }
  };

  u.onend = () => {
    if (!ttsOn || token !== piperGenToken) return;
    if(studyPdf)followPdfSpeech(chunkWords[0].wordIdx);
    focusIndex = chunkWords[chunkWords.length - 1].wordIdx + 1;
    // If a queued utterance is already playing, its onstart will handle the
    // rest — don't kick off another speakNextChunk or we'd double-speak.
    systemQueuedAhead = false;
    if (speechSynthesis.speaking || speechSynthesis.pending) return;
    const gap = chunkWords.pauseAfterMs || 0;
    if (gap > 0) scheduleTtsGap(gap, () => { if (token === piperGenToken) speakNextChunk(); });
    else speakNextChunk();
  };

  u.onerror = (e: SpeechSynthesisErrorEvent) => {
    // 'interrupted' / 'canceled' happen every time we cancel to step/change
    // voice — not a real error.
    if (e.error === 'interrupted' || e.error === 'canceled') return;
    console.warn('TTS error:', e.error);
    toast(`Read aloud error: ${e.error}`);
    stopTts();
  };

  return u;
}

// True while the follow-up utterance for the current chunk is already
// sitting in speechSynthesis.speak's internal queue.
let systemQueuedAhead = false;

function speakSystemChunk(chunkWords: Chunk): void {
  const token = ++piperGenToken;
  systemQueuedAhead = false;
  const u = buildSystemUtterance(chunkWords, token);
  try { speechSynthesis.cancel(); } catch {}
  speechSynthesis.speak(u);
  installTtsResumeKeepAlive();
}

/* --- Piper engine ------------------------------------------------------ */
// Estimate a syllable count for a word — used as the weight when distributing
// word start times across the audio duration. Rough heuristic, applied to
// millions of words, so worth getting right beyond just "count vowel groups."
//
// Two common overcounts fixed here:
//   1. Silent trailing 'e': "gate", "wine", "hope" — regex counts 2 vowel
//      groups (a + e) but the 'e' is silent, so 1 syllable.
//      Exception: "-le" after a consonant IS its own syllable — "table" is
//      2 syllables and needs the 'e'.
//   2. Silent trailing 'ed': "loved", "walked" — regex counts 2 groups (o+e)
//      but the 'ed' is a single unvoiced coda, so 1 syllable.
//      Exception: after 't' or 'd', '-ed' IS voiced — "waited", "landed".
function syllableWeight(word: string): number {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length === 0) return 1;

  // Silent '-ed' ending. Check BEFORE the silent-e pass so "loved" strips
  // "ed" (giving "lov" → 1 group) instead of stripping just "e" (giving
  // "lovd" → still 1 group, same result but semantically cleaner).
  if (w.length > 3 && w.endsWith('ed') && !/[td]/.test(w[w.length - 3])) {
    w = w.slice(0, -2);
  }

  // Silent trailing 'e', unless it's the voiced 'e' in "-le" after a consonant.
  if (w.length > 3 && w.endsWith('e')) {
    const isVoicedLE = w.endsWith('le') && !/[aeiouy]/.test(w[w.length - 3]);
    if (!isVoicedLE) w = w.slice(0, -1);
  }

  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 0);
}

// A ready-to-play chunk — audio + word bookkeeping. Used both for the
// currently-playing chunk and the prefetched next-up chunk.
interface PreparedPiperChunk {
  token: number;
  words: Chunk;
  audio: HTMLAudioElement;
  url: string;
  timing: VocaTiming | null;
}

// Prefetched next chunk (may be null if there's nothing to prefetch, e.g.
// current chunk was the last on the page and the next chunk requires a
// page turn — those are handled in the ended path by speakNextChunk).
let piperPrefetched: PreparedPiperChunk | null = null;

/* --- Cached chapter playback ("audiobook mode") ----------------------
   When the user hits the cache button we synthesize the whole chapter to
   a single WAV on disk. On the next TTS start we skip the pipelined synth
   path entirely and play the cached file, seeking to the currently visible
   sentence. Playback is instant, has no chunk seams, and survives sessions.
   Highlighting is coarser than pipelined mode — sentence-level only —
   because we don't have per-word alignment for the whole chapter.
   ----------------------------------------------------------------------- */
interface CachedPlayback {
  chapter: CachedChapter;
  audio: HTMLAudioElement;
  url: string;
  sectionKey: string;
  // Words in the section joined by index, split into sentences, so we can
  // paint a sentence's word-range in focusWords when its start time
  // becomes current.
  sentenceRanges: Array<{ startWordIdx: number; endWordIdx: number }>;
  lastPaintedSentence: number;
}

let cachedPlayback: CachedPlayback | null = null;
let cachedRafId = 0;
// Section key of the currently displayed section, updated on relocated.
// Used to look up cache and to know when the user has moved to a section
// we don't have cached (in which case we fall back to pipelined).
let currentSectionKey: string | null = null;

// Pending "pause before the next chunk" timer. If the user pauses during the
// gap, the continuation is held and runs on resume instead.
let ttsGapTimer = 0;
let ttsGapHeld: (() => void) | null = null;

function scheduleTtsGap(ms: number, fn: () => void): void {
  clearTtsGap();
  ttsGapTimer = window.setTimeout(() => {
    ttsGapTimer = 0;
    if (!ttsOn) return;
    if (ttsPaused) { ttsGapHeld = fn; return; }
    fn();
  }, ms);
}

function clearTtsGap(): void {
  if (ttsGapTimer) { clearTimeout(ttsGapTimer); ttsGapTimer = 0; }
  ttsGapHeld = null;
}

function stopPiperPlayback(): void {
  clearTtsGap();
  piperGenToken++;
  stopPiperPaintLoop();
  if (piperAudio) {
    piperAudio.onended = null;
    piperAudio.onerror = null;
    piperAudio.ontimeupdate = null;
    piperAudio.onplaying = null;
    piperAudio.onloadedmetadata = null;
    piperAudio.pause();
    piperAudio.src = '';
    piperAudio = null;
  }
  if (piperAudioUrl) {
    URL.revokeObjectURL(piperAudioUrl);
    piperAudioUrl = null;
  }
  if (piperPrefetched) {
    piperPrefetched.audio.pause();
    piperPrefetched.audio.src = '';
    URL.revokeObjectURL(piperPrefetched.url);
    piperPrefetched = null;
  }
  piperChunkWords = [];
  piperWordStarts = [];
  piperLastPaintedWordIdx = -1;
}

// rAF-driven highlight painter. Runs while Piper audio is playing, reads
// audio.currentTime each animation frame, and paints the word whose
// estimated start time is at or before the current audio position. This
// replaces the old ontimeupdate-based painter, which was pinned at
// Chromium's 4Hz update rate and caused the highlight to lag by up to a
// full word behind the spoken audio.
function stopPiperPaintLoop(): void {
  if (piperPaintRafId) {
    cancelAnimationFrame(piperPaintRafId);
    piperPaintRafId = 0;
  }
}

function startPiperPaintLoop(): void {
  stopPiperPaintLoop();
  const tick = () => {
    piperPaintRafId = 0;
    if (!ttsOn || !piperAudio || piperWordStarts.length === 0) return;
    if (piperAudio.paused || piperAudio.ended) return;

    const t = piperAudio.currentTime;
    if (t < piperWordStarts[0]) {
      piperPaintRafId = requestAnimationFrame(tick);
      return;
    }
    let idx = piperLastPaintedWordIdx < 0 ? 0 : piperLastPaintedWordIdx;
    while (idx + 1 < piperWordStarts.length && piperWordStarts[idx + 1] <= t) idx++;
    if (idx !== piperLastPaintedWordIdx) {
      piperLastPaintedWordIdx = idx;
      const wordIdx = piperChunkWords[idx].wordIdx;
      const fw = focusWords[wordIdx];
      if (fw) {
        const { pos, range, rect } = classifyWord(fw);
        if (pos === 'visible' && range && rect) paintRange(range, rect, wordIdx);
        else if (pos === 'after') ttsTurnForSpill();
        focusIndex = wordIdx;
        if(studyPdf)followPdfSpeech(wordIdx);
      }
    }

    piperPaintRafId = requestAnimationFrame(tick);
  };
  piperPaintRafId = requestAnimationFrame(tick);
}

// Synthesize a chunk into a ready-to-play (but not yet playing) audio
// element. Returns null on failure or if the caller's token got invalidated
// (user stopped / stepped / changed voice while we were waiting).
// Speed is applied at playback time. The browser port of Piper can't change
// the synthesis length scale, so audio is always rendered at its natural
// tempo and HTMLAudioElement.playbackRate (with preservesPitch) does the rest.
function currentPiperPlaybackRate(): number {
  return ttsSettings.rate;
}

async function synthesizePiperChunk(
  chunkWords: Chunk,
  token: number,
): Promise<PreparedPiperChunk | null> {
  const voice = ttsSettings.piperVoicePath;
  if (!voice && ttsSettings.engine!=='voca') return null;
  const text = ttsSpokenText(chunkWords);
  let wavBytes: Uint8Array;
  let timing: VocaTiming | null = null;
  try {
    if (ttsSettings.engine === 'voca') {
      const book = currentBookRecord;
      const voca = await import('../../src/voca');
      if (!ttsOn || token !== piperGenToken) return null;
      $('voca-loading').hidden = true;
      voca.setVocaProgressListener(null);
      const lang = voca.vocaLangForText(text);
      if (book) {
        try { localStorage.setItem('read.voca.lang.' + book.id, lang); }
        catch { /* Playback can continue without saving this hint. */ }
      }
      if (!voca.isVocaReady(lang)) {
        const panel = $('voca-loading');
        const label = $('voca-loading-stage');
        const bar = $<HTMLProgressElement>('voca-loading-progress');
        const report = (stage: string, step: number, steps: number) => {
          if (!ttsOn || token !== piperGenToken || ttsSettings.engine !== 'voca') return;
          if (steps <= 0) {
            label.textContent = stage;
            bar.removeAttribute('value');
            return;
          }
          label.textContent = `Tiny Voca · ${stage} (${step} of ${steps})`;
          bar.max = steps;
          bar.value = step - 1;
        };
        label.textContent = 'Preparing Tiny Voca…';
        bar.removeAttribute('value');
        panel.hidden = false;
        const progress = voca.getVocaProgress(lang);
        if (progress) report(progress.stage, progress.step, progress.steps);
        voca.setVocaProgressListener((stage, step, steps, loadingLang) => {
          if (loadingLang === lang) report(stage, step, steps);
        });
        try {
          await voca.startVoca(lang);
        } finally {
          if (token === piperGenToken) {
            voca.setVocaProgressListener(null);
            panel.hidden = true;
          }
        }
        if (!ttsOn || token !== piperGenToken) return null;
      }
      const voiced = await voca.vocaSynthesizeTimed(text, ttsSettings.vocaVoice, 1, chunkWords.map(word => word.text));
      wavBytes = voiced.wav;
      timing = voiced.timing;
    } else {
      wavBytes = await piperSynthesize(text, voice);
    }
  } catch (err) {
    console.error('piper synthesis failed:', err);
    return null;
  }
  if (!ttsOn || token !== piperGenToken) return null;

  const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.playbackRate = currentPiperPlaybackRate();
  audio.preservesPitch = true;   // speed changes keep the voice's natural pitch
  audio.preload = 'auto';   // start loading metadata immediately
  return { token, words: chunkWords, audio, url, timing };
}

// Wire event handlers on a prepared chunk and start playback. This is the
// single place that promotes a PreparedPiperChunk to being the "current"
// chunk — used both for the initial chunk in speakPiperChunk and for the
// prefetched follow-up in the previous chunk's onended.
function playPreparedPiperChunk(prepared: PreparedPiperChunk): void {
  if (!ttsOn || prepared.token !== piperGenToken) {
    URL.revokeObjectURL(prepared.url);
    return;
  }

  // Retire the previous audio element (if any) before adopting the new one.
  // Detach handlers FIRST — `src = ''` synthesizes an `error` event on the
  // <audio> element in Chromium, and if the stale onerror handler is still
  // attached it fires stopTts() and kills the whole session. That was the
  // "plays a few words then silence" bug after enabling pipelining.
  if (piperAudio && piperAudio !== prepared.audio) {
    piperAudio.onended = null;
    piperAudio.onerror = null;
    piperAudio.ontimeupdate = null;
    piperAudio.onplaying = null;
    piperAudio.onloadedmetadata = null;
    piperAudio.pause();
    piperAudio.src = '';
  }
  if (piperAudioUrl && piperAudioUrl !== prepared.url) {
    URL.revokeObjectURL(piperAudioUrl);
  }

  piperAudio = prepared.audio;
  piperAudioUrl = prepared.url;
  piperChunkWords = prepared.words;
  piperWordStarts = [];
  piperLastPaintedWordIdx = -1;

  const computeWordStarts = () => {
    const dur = piperAudio?.duration || 0;
    if (!isFinite(dur) || dur <= 0) return;
    const spoken = prepared.timing?.spoken;
    if (spoken?.length === prepared.words.length && spoken.every(([start], i) =>
      Number.isFinite(start) && start >= 0 && start < dur && (i === 0 || start >= spoken[i - 1][0]))) {
      piperWordStarts = spoken.map(([start]) => start);
      return;
    }
    // Expansions such as dates and numbers can change the spoken word count.
    const weights = prepared.words.map(w => syllableWeight(w.text));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    piperWordStarts = [];
    for (const w of weights) {
      piperWordStarts.push((acc / total) * dur);
      acc += w;
    }
  };

  // A prefetched audio may already have metadata loaded (readyState >=1).
  if ((piperAudio.readyState || 0) >= 1) computeWordStarts();
  else piperAudio.onloadedmetadata = computeWordStarts;

  // Highlight painting runs off the rAF loop below (started in onplaying).
  // No more ontimeupdate — it fired too rarely to keep the cursor tight
  // against the spoken audio.

  // As soon as the current chunk starts playing, kick off synthesis of
  // the next chunk in parallel AND start the rAF loop that tracks the
  // audio cursor. rAF gives ~60Hz polling of currentTime — vs the ~4Hz
  // of timeupdate — so the highlight lands within one frame of the
  // spoken word instead of trailing by up to ~250ms.
  piperAudio.onplaying = () => {
    if(studyPdf)followPdfSpeech(prepared.words[0].wordIdx);
    startPiperPaintLoop();
    if (piperPrefetched) return;
    const lastWordIdx = prepared.words[prepared.words.length - 1].wordIdx;
    // Fire-and-forget — errors just mean we fall back to synth-on-demand.
    void prefetchNextPiperChunk(lastWordIdx, prepared.token);
  };

  piperAudio.onended = () => {
    if (!ttsOn || prepared.token !== piperGenToken) return;
    focusIndex = prepared.words[prepared.words.length - 1].wordIdx + 1;

    const advance = () => {
      if (!ttsOn || prepared.token !== piperGenToken) return;
      // If we have a prefetched next chunk ready, play it directly. Otherwise
      // fall back to the standard flow (which handles page turns and
      // re-collecting words on the new page).
      const next = piperPrefetched;
      piperPrefetched = null;
      if (next && next.token === piperGenToken) {
        // Don't revoke the current URL yet — playPreparedPiperChunk swaps
        // pointers and handles cleanup of the old audio/url atomically.
        playPreparedPiperChunk(next);
        return;
      }

      // No prefetch — free current blob and take the slow path.
      if (piperAudioUrl) { URL.revokeObjectURL(piperAudioUrl); piperAudioUrl = null; }
      piperAudio = null;
      speakNextChunk();
    };

    // Heading / paragraph / sentence pause before the next chunk.
    const gap = prepared.words.pauseAfterMs ?? (prepared.words.sentenceEnd ? TTS_PAUSE_SENTENCE_MS : 0);
    if (gap > 0) scheduleTtsGap(gap, advance);
    else advance();
  };

  piperAudio.onerror = () => {
    console.warn('piper audio error');
    if (ttsOn) stopTts();
  };

  piperAudio.play().catch(err => {
    if(prepared.token!==piperGenToken)return;
    console.warn('piper play failed:', err);
    if (ttsOn) stopTts();
  });
}

async function prefetchNextPiperChunk(afterWordIdx: number, token: number): Promise<void> {
  if (piperPrefetched || !ttsOn || token !== piperGenToken) return;

  // Peek at the next chunk without advancing focusIndex — the current
  // audio is still using the current chunk's coordinates. If there's
  // nothing visible left on this page, don't prefetch; the onended path
  // will trigger a page turn.
  const next = collectVisibleChunkFrom(afterWordIdx + 1);
  if (next.words.length === 0) return;

  const prepared = await synthesizePiperChunk(next.words, token);
  if (!prepared) return;
  if (!ttsOn || token !== piperGenToken) {
    URL.revokeObjectURL(prepared.url);
    return;
  }
  piperPrefetched = prepared;
}

async function speakPiperChunk(chunkWords: Chunk): Promise<void> {
  const voice = ttsSettings.piperVoicePath;
  if (!voice && ttsSettings.engine!=='voca') { toast('Pick a Piper voice first'); stopTts(); return; }

  const token = ++piperGenToken;
  // Any pre-existing prefetch is from a stale generation — drop it.
  if (piperPrefetched) {
    URL.revokeObjectURL(piperPrefetched.url);
    piperPrefetched = null;
  }

  const prepared = await synthesizePiperChunk(chunkWords, token);
  if (!prepared) {
    if (ttsOn && token===piperGenToken) { toast(ttsSettings.engine==='voca'?'Tiny Voca synthesis failed':'Piper synth failed'); stopTts(); }
    return;
  }
  playPreparedPiperChunk(prepared);
}

/* --- Cached (audiobook-mode) playback --------------------------------- */

// Turn a section href into a filesystem-friendly key. Doesn't need to be
// cryptographic, just stable and safe: our href is something like
// "OEBPS/chapter5.xhtml" and we want "OEBPS_chapter5_xhtml".
function sectionKeyFromHref(href: string): string {
  return href.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 100);
}

// The voice id used in cache paths — matches the .onnx file's stem.
function currentVoiceId(): string | null {
  if (!ttsSettings.piperVoicePath) return null;
  const parts = ttsSettings.piperVoicePath.split(/[\\/]/);
  const file = parts[parts.length - 1] || '';
  return file.replace(/\.onnx$/, '');
}

// Get the current section's href from epub.js's current location.
function currentSectionHref(): string | null {
  if (!currentRendition) return null;
  const loc = currentRendition.currentLocation() as any;
  const href = loc?.start?.href;
  return typeof href === 'string' ? href : null;
}

// Walk focusWords and group them into sentences, matching the same
// endsSentence rule we use for chunking. Each sentence gets its text
// (as spoken) plus its wordIdx range so we can highlight later.
function collectSectionSentences(): {
  texts: string[];
  ranges: Array<{ startWordIdx: number; endWordIdx: number }>;
  pausesMs: number[];
} {
  const texts: string[] = [];
  const ranges: Array<{ startWordIdx: number; endWordIdx: number }> = [];
  const pausesMs: number[] = [];
  let curWords: ChunkWord[] = [];
  let curStart = -1;
  let lastIdx = -1;
  const flush = (pauseMs: number, soft = false) => {
    if (curWords.length === 0 || curStart < 0) return;
    (curWords as Chunk).aside = ttsInParen(curWords[0].wordIdx);
    (curWords as Chunk).softEnd = soft;
    texts.push(ttsSpokenText(curWords));
    ranges.push({ startWordIdx: curStart, endWordIdx: curWords[curWords.length - 1].wordIdx });
    pausesMs.push(pauseMs);
    curWords = [];
    curStart = -1;
  };
  for (let i = 0; i < focusWords.length; i++) {
    const text = ttsWordText(i);
    if (!text) continue;
    if (curStart === -1) curStart = i;
    curWords.push({ wordIdx: i, text });
    lastIdx = i;
    // Block ends (heading, paragraph, list item) always close the sentence
    // and carry a longer pause; ordinary sentence ends get a short breath.
    const blockPause = ttsPauseAfter(i);
    if (blockPause > 0) {
      flush(blockPause, !ttsBlockEndsAfter(i) && !endsSentence(text, ttsWordText(i + 1)));
    } else if (curWords.length >= TTS_MIN_CHUNK_WORDS && endsSentence(text, ttsWordText(i + 1))) {
      flush(TTS_PAUSE_SENTENCE_MS);
    }
  }
  // Flush trailing partial sentence (paragraph with no terminator, etc.).
  if (lastIdx >= 0) flush(0);
  return { texts, ranges, pausesMs };
}

function stopCachedPlayback(): void {
  cachedRafId && cancelAnimationFrame(cachedRafId);
  cachedRafId = 0;
  if (cachedPlayback) {
    cachedPlayback.audio.onended = null;
    cachedPlayback.audio.onerror = null;
    cachedPlayback.audio.pause();
    cachedPlayback.audio.src = '';
    URL.revokeObjectURL(cachedPlayback.url);
    cachedPlayback = null;
  }
}

// rAF-driven sentence-highlight loop for cached playback. Coarser than
// pipelined mode (whole sentence highlights at a time) but keeps a visual
// anchor for readers following along.
function startCachedPaintLoop(): void {
  if (cachedRafId) cancelAnimationFrame(cachedRafId);
  const tick = () => {
    cachedRafId = 0;
    if (!ttsOn || !cachedPlayback) return;
    const { audio, chapter, sentenceRanges } = cachedPlayback;
    if (audio.paused || audio.ended) return;
    const t = audio.currentTime;
    // Binary search for the last sentence with start <= t.
    const starts = chapter.sentence_starts;
    let lo = 0, hi = starts.length - 1, idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= t) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    if (idx !== cachedPlayback.lastPaintedSentence) {
      cachedPlayback.lastPaintedSentence = idx;
      const range = sentenceRanges[idx];
      if (range) {
        // We know the sentence range explicitly for cached playback, so
        // paint it directly instead of letting paintRange re-derive it.
        paintSentenceRange(range.startWordIdx, range.endWordIdx);
        const fw = focusWords[range.startWordIdx];
        if (fw) {
          const cls = classifyWord(fw);
          if (cls.pos === 'visible' && cls.range && cls.rect) {
            paintRange(cls.range, cls.rect, range.startWordIdx);
          } else if (cls.pos === 'after') {
            // Word is on a later page — auto-turn so the reader keeps up.
            void nextOpening().catch(() => {});
          }
          focusIndex = range.startWordIdx;
        }
      }
    }
    cachedRafId = requestAnimationFrame(tick);
  };
  cachedRafId = requestAnimationFrame(tick);
}

// Called when the user hits Play and the current chapter is already cached.
// Returns true if cached playback started, false if we should fall through
// to pipelined synthesis.
async function tryStartCachedPlayback(): Promise<boolean> {
  if (ttsSettings.engine !== 'piper') return false;
  if (!currentBookRecord) return false;
  const voice = currentVoiceId();
  const href = currentSectionHref();
  if (!voice || !href) return false;
  const key = sectionKeyFromHref(href);
  currentSectionKey = key;

  let cache: CachedChapter | null;
  try {
    cache = await piperCacheLookup(currentBookRecord.id, key, voice);
  } catch (err) {
    console.warn('cache_lookup failed:', err);
    return false;
  }
  if (!cache) return false;
  const wavBytes = cache.wav;

  // Ensure focusWords is populated so we can highlight sentences.
  const iframe = getVisibleIframe();
  if (iframe && iframe.contentDocument !== focusIframeDoc) collectFocusWords();
  const { ranges } = collectSectionSentences();

  // Sanity check: the cached WAV was made from N sentences; if we now see
  // a different count (page moved / different iframe), the ranges won't
  // line up. Fall back to pipelined.
  if (ranges.length !== cache.sentence_starts.length) {
    console.warn(`cache sentence-count mismatch: cached=${cache.sentence_starts.length} live=${ranges.length}`);
    // Play anyway but without sentence highlighting.
    for (let i = ranges.length; i < cache.sentence_starts.length; i++) {
      ranges.push({ startWordIdx: 0, endWordIdx: 0 });
    }
  }

  const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.playbackRate = currentPiperPlaybackRate();
  audio.preservesPitch = true;   // speed changes keep the voice's natural pitch
  audio.preload = 'auto';

  cachedPlayback = {
    chapter: cache,
    audio,
    url,
    sectionKey: key,
    sentenceRanges: ranges,
    lastPaintedSentence: -1,
  };

  // Seek to whatever sentence is nearest the current visible word — so
  // starting cached playback from mid-page picks up where the reader is
  // looking, not from the top of the chapter.
  const startWordIdx = focusIndex;
  let seekTime = 0;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges[i].startWordIdx <= startWordIdx) seekTime = cache.sentence_starts[i];
    else break;
  }
  audio.currentTime = seekTime;

  audio.onplaying = () => startCachedPaintLoop();
  audio.onended = () => {
    if (!ttsOn) return;
    stopCachedPlayback();
    // Advance to next section; if IT'S cached we'll pick it up in the
    // next speakNextChunk. Otherwise pipelined takes over.
    nextOpening().then(() => {
      if (ttsOn) speakNextChunk();
    }).catch(() => stopTts());
  };
  audio.onerror = () => { if (ttsOn) stopTts(); };

  try {
    await audio.play();
  } catch (err) {
    console.warn('cached play failed:', err);
    stopCachedPlayback();
    return false;
  }
  toast('Playing cached audio');
  return true;
}

/* --- Cache-building UI trigger --------------------------------------- */

let cachingInFlight = false;

function updateCacheButtonState(cached: boolean, progressLabel?: string): void {
  el.ttsCacheBtn.classList.toggle('cached', cached);
  el.ttsCacheBtn.classList.toggle('caching', cachingInFlight);
  el.ttsCacheBtn.title = cachingInFlight
    ? (progressLabel || 'Caching chapter…')
    : cached
      ? 'Chapter cached — playback is instant'
      : 'Cache this chapter for instant audiobook-style playback';
}

async function refreshCacheButtonForCurrentSection(): Promise<void> {
  if (activeFormat==='pdf' || ttsSettings.engine !== 'piper' || !isPiperReady() || !currentBookRecord) {
    el.ttsCacheBtn.hidden = true;
    return;
  }
  el.ttsCacheBtn.hidden = false;
  const voice = currentVoiceId();
  const href = currentSectionHref();
  if (!voice || !href) {
    updateCacheButtonState(false);
    return;
  }
  const key = sectionKeyFromHref(href);
  try {
    const cache = await piperCacheLookup(currentBookRecord!.id, key, voice);
    updateCacheButtonState(!!cache);
  } catch {
    updateCacheButtonState(false);
  }
}

async function cacheCurrentChapter(): Promise<void> {
  if (cachingInFlight) return;
  if (!currentBookRecord || !currentRendition) { toast('Open a book first'); return; }
  if (ttsSettings.engine !== 'piper' || !isPiperReady()) {
    toast('Piper engine required to cache'); return;
  }
  const voice = currentVoiceId();
  const href = currentSectionHref();
  if (!voice || !href) { toast('No section to cache'); return; }
  const key = sectionKeyFromHref(href);

  // Ensure focusWords is populated for the current section, then extract
  // its sentences.
  collectFocusWords();
  const { texts, pausesMs } = collectSectionSentences();
  if (texts.length === 0) {
    toast('Nothing to cache in this section');
    return;
  }

  cachingInFlight = true;
  updateCacheButtonState(false);
  toast(`Caching ${texts.length} sentences… 0%`);

  // Progress is reported after each sentence (synthesis runs in a worker, so
  // the page stays responsive while this runs).
  try {
    await piperBatchSynthesize(currentBookRecord.id, key, ttsSettings.piperVoicePath, texts, pausesMs, (done, total) => {
      const pct = Math.round((done / total) * 100);
      const label = `Caching… ${pct}% (${done}/${total})`;
      toast(label);
      updateCacheButtonState(false, label);
    });
    toast('Chapter cached — hit play for instant audio');
  } catch (err: any) {
    console.error('cache failed:', err);
    toast(`Cache failed: ${err?.message || err}`);
  } finally {
    cachingInFlight = false;
    await refreshCacheButtonForCurrentSection();
  }
}

function wire() {
  installVocaStudio(() => ttsSettings.vocaVoice, () => { if (ttsOn) stopTts(); }, () => {
    voiceSelection++;
    if (ttsSettings.engine === 'voca') renderVoiceList();
  });
  const todayView = $('journal-activity');
  journalActivity = createJournalActivity(todayView, id => {
    const record = library.find(book => book.id === id);
    if (!record) return;
    closeJournal();
    if (currentBookRecord === record) return;
    if (currentBookRecord) el.backBtn.click();
    void openFromLibrary(record);
  }, journalTick);
  for (const event of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
    window.addEventListener(event, readerInput, { capture: true, passive: true });
  }
  window.setInterval(tickJournalActivity, 1000);
  document.addEventListener('visibilitychange', () => {
    tickJournalActivity();
    journalActivity?.flush();
  });
  window.addEventListener('pagehide', () => {
    tickJournalActivity();
    journalActivity?.flush();
  });
  const dictionarySetting = $<HTMLSelectElement>('dictionary-mode');
  const updateDictionaryControls = () => { el.pdfDictBtn.hidden = dictionaryMode === 'off'; };
  dictionarySetting.value = dictionaryMode;
  updateDictionaryControls();
  dictionarySetting.addEventListener('change', () => {
    dictionaryMode = dictionarySetting.value as DictionaryMode;
    save(DICTIONARY_MODE_KEY, dictionaryMode);
    hideAllPopovers();
    updateDictionaryControls();
  });
  $('popover-define').addEventListener('click', () => {
    const word = pendingSelectionText;
    if (!dictionaryWord(word) || dictionaryMode === 'off') return;
    hideSelectionPopover();
    void lookupWord(word, selectionAnchor.x, selectionAnchor.y, ++dictionaryLookupId);
  });
  el.importBtn.addEventListener('click', importBook);
  el.importBtnEmpty.addEventListener('click', importBook);
  el.libraryThemeBtn.addEventListener('click', cycleTheme);
  el.markReadBtn.addEventListener('click', () => { if (currentBookRecord) toggleBookFinished(currentBookRecord); });
  el.aiExportBtn.addEventListener('click', () => { void copyForAi(); });
  initJournal();
  el.popoverAsk.addEventListener('click', () => {
    // Attach the selection to the NEXT question as a quote (shown above the
    // input, removable) instead of switching scope — so it works alongside
    // page / chapter / book context and can be sent with any question.
    const text = pendingSelectionText.trim();
    const sentence = (pendingSelectionContext || '').trim();
    hideAllPopovers();
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
    if (!text) return;
    const clipped = text.length > 2500 ? text.slice(0, 2500) + '…' : text;
    chatQuote = !/\s/.test(text) && sentence && sentence !== text
      ? clipped + '\n(in the sentence: ' + sentence.slice(0, 600) + ')'
      : clipped;
    openChat();
  });
  el.chatQuoteClear.addEventListener('click', () => { chatQuote = ''; renderChatQuote(); el.chatInput.focus(); });
  el.chatMessages.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const cite = t.closest<HTMLElement>('.chat-cite');
    if (cite) {
      const m = chatHistory[parseInt(cite.dataset.msg || '-1', 10)];
      const src = m?.sources?.find(x => x.n === parseInt(cite.dataset.n || '0', 10));
      if (src?.ref) navigateToRef(src.ref);
      return;
    }
    const note = t.closest<HTMLElement>('[data-note-msg]');
    if (note) saveChatAsNote(parseInt(note.dataset.noteMsg || '-1', 10));
  });
  initByokSettings();
  el.popoverAi.addEventListener('click', async () => {
    await copyForAi();
    hideAllPopovers();
  });
  el.libraryVocabReviewBtn.addEventListener('click', () => openVocabReview('all'));

  initNewsView({
    fetchFeed: async url => {
      const hosted = location.hostname.endsWith('.run.app');
      const token = hosted && sync?.email ? await sync.articleToken() : undefined;
      return fetchNewsFeedXml(url, token);
    },
    openArticle: item => saveArticleFromUrl(item.link, item),
    keepArticle: item => saveArticleFromUrl(item.link, item, undefined, false, true),
    isKept: item => !!findArticle(normalizeArticleUrl(item.link)),
    savedLongRead: () => {
      const waiting = library.filter(b => b.sourceUrl && !isRead(articleRow(b))).sort((a, b) => a.addedAt - b.addedAt)[0];
      return waiting ? { title: waiting.title, by: articleBy(waiting), text: 'From your saved articles.', libraryId: waiting.id } : null;
    },
    openSaved: id => {
      const book = library.find(b => b.id === id);
      if (book) void openFromLibrary(book); else toast('That article is no longer in your library');
    },
    highlights: () => library.flatMap(b => load<Partial<BookMarks>>(KEY_MARKS(b.id), {}).highlights?.map(h => ({ text: h.text || '', by: b.title })) ?? []),
    saveBodies: (day, bodies) => blobPut(`news/${day}.json`, new TextEncoder().encode(JSON.stringify(bodies))),
    loadBodies: async day => {
      const bytes = await blobGet(`news/${day}.json`);
      return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : {};
    },
    dropBodies: day => blobDelete(`news/${day}.json`),
    account: () => sync?.readerAccount,
    shareChoices: (off, custom) => sync!.shareNewsChoices(off, custom),
    techPaper: (day, wanted) => sync!.techPaper(day, wanted),
    saveTech: (name, paper) => blobPut(`news/${name}.json`, new TextEncoder().encode(JSON.stringify(paper))),
    savedTech: async name => {
      const bytes = await blobGet(`news/${name}.json`);
      return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    },
    dropTech: name => blobDelete(`news/${name}.json`),
    pageHtml: async url => fetchArticleHtml(url, location.hostname.endsWith('.run.app') && sync?.email ? await sync.articleToken() : undefined),
    signIn: () => { openSettings(); $('settings-sync-nav').click(); },
  });
  articlesView = initArticlesView({
    list: () => library.filter(b => b.sourceUrl).map(articleRow),
    text: async id => {
      const path = library.find(b => b.id === id)?.storedRelPath;
      const bytes = path ? await blobGet(path) : null;
      return bytes ? new TextDecoder().decode(bytes) : null;
    },
    open: id => { const book = library.find(b => b.id === id); if (book) void openFromLibrary(book); },
    toKindle: async id => {
      if (!sync?.email) { toast('Sign in under Settings > Sync first'); return false; }
      const book = library.find(b => b.id === id);
      try {
        await sync.syncNow();
        if (!book?.contentKey) { toast('Wait for the article to sync and try again'); return false; }
        await sync.kindle('send', book.contentKey);
        toast('Queued in the Send to Kindle shelf in KOReader');
        return true;
      } catch (err) { toast(String(err)); return false; }
    },
    saveLink: openUrlImportModal,
  });
  initKindleView({
    signedIn: () => !!sync?.email,
    load: day => sync!.kindleStatus(day),
    canOpen: key => library.some(b => b.contentKey === key),
    open: key => { const book = library.find(b => b.contentKey === key); if (book) void openFromLibrary(book); },
    openSettings: () => $('library-settings-btn').click(),
  });
  const savePreview = $<HTMLButtonElement>('save-news-preview');
  async function savePreviewArticle() {
    const preview = newsPreview;
    if (!preview || preview.record !== currentBookRecord || library.includes(preview.record)) return;
    const existing = findArticle(preview.record.sourceUrl!);
    if (existing) {
      $('article-actions').hidden = true;
      newsPreview = undefined;
      await openFromLibrary(existing);
      return;
    }
    $<HTMLButtonElement>('article-save').disabled = true;
    savePreview.disabled = true;
    try {
      const { record, bytes } = preview;
      const key = bookStorageKey(record.id, 'md');
      ensurePersistentStorage();
      await blobPut(key, bytes);
      record.storedRelPath = key;
      record.addedAt = record.updatedAt = Date.now();
      record.contentKey = articleKey(record.sourceUrl!);
      library.push(record);
      saveLibraryRecords();
      if (currentBookRecord === record) journalActivity?.start(record.id);
      sync?.noteChanged(4000);
      newsPreview = undefined;
      $('article-actions').hidden = true;
      savePreview.hidden = true;
      toast('Article saved to your library');
    } catch (error) {
      toast(`Couldn't save this article: ${String(error)}`);
    } finally {
      $<HTMLButtonElement>('article-save').disabled = false;
      savePreview.disabled = false;
    }
  }
  const sendKindle = $<HTMLButtonElement>('send-kindle');
  sendKindle.onclick = async () => {
    if (!sync?.email) return toast('Sign in under Settings > Sync first');
    const article = currentBookRecord;
    if (!article || (!article.sourceUrl && article.sourceFormat !== 'html')) return;
    sendKindle.disabled = true;
    try {
      if (!library.includes(article) && !savePreview.disabled && confirm('Save this preview and queue it for KOReader?')) {
        await savePreviewArticle();
      }
      if (currentBookRecord !== article || !library.includes(article)) return;
      await sync.syncNow();
      if (!article.contentKey) return toast('Wait for the article to sync and try again');
      await sync.kindle('send', article.contentKey);
      toast('Queued in the Send to Kindle shelf in KOReader');
    } catch (err) { toast(String(err)); }
    finally { sendKindle.disabled = false; }
  };
  savePreview.addEventListener('click', savePreviewArticle);

  // --- Library redesign: search, format filter, sort -----------------------
  el.librarySearch?.addEventListener('input', () => {
    libraryQuery = el.librarySearch.value;
    renderLibrary();
  });
  el.librarySearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      el.librarySearch.value = '';
      libraryQuery = '';
      renderLibrary();
      el.librarySearch.blur();
    }
  });

  document.querySelectorAll<HTMLButtonElement>('.format-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      libraryFilter = (tab.dataset.filter as LibraryFilter) || 'all';
      document.querySelectorAll<HTMLButtonElement>('.format-tab').forEach(t => {
        const on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderLibrary();
    });
  });

  const updateFromOtherTab = () => {
    if (refreshSharedLibrary() && el.html.dataset.screen === 'library') renderLibrary();
  };
  window.addEventListener('storage', event => {
    if (event.key === KEY_LIBRARY) updateFromOtherTab();
  });
  window.addEventListener('pageshow', updateFromOtherTab);
  window.addEventListener('focus', updateFromOtherTab);
  $('recent-articles-all').onclick=()=>{
    librarySort='added';
    categories.showAll();
    el.librarySortLabel.textContent='Recently added';
    document.querySelector<HTMLButtonElement>('.format-tab[data-filter="web"]')?.click();
  };
  el.librarySortBtn?.addEventListener('click', () => {
    const order: LibrarySort[] = ['recent', 'added', 'title', 'author'];
    librarySort = order[(order.indexOf(librarySort) + 1) % order.length];
    el.librarySortLabel.textContent = librarySort === 'recent'
      ? 'Recently opened'
      : librarySort === 'added' ? 'Recently added'
      : librarySort === 'title' ? 'Title A–Z' : 'Author A–Z';
    renderLibrary();
  });

  document.querySelectorAll<HTMLButtonElement>('.sidebar-nav-item[data-library-nav]').forEach(item => {
    item.addEventListener('click', () => {
      const nav = item.dataset.libraryNav;
      const main = document.querySelector<HTMLElement>('.library-main');
      if (nav === 'library') {
        if (main) delete main.dataset.view;
        document.querySelectorAll('.sidebar-nav-item[data-library-nav]').forEach(b => b.classList.toggle('active', b === item));
        el.librarySearch.value = '';
        libraryQuery = '';
        categories.showAll();
        libraryFilter = 'all';
        document.querySelectorAll<HTMLButtonElement>('.format-tab').forEach(t => {
          const on = t.dataset.filter === 'all';
          t.classList.toggle('active', on);
          t.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        renderLibrary();
        document.querySelector('.library-main')?.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (nav !== 'news' && nav !== 'articles' && nav !== 'kindle') {
        toast(nav === 'highlights'
          ? 'Open a book to browse its highlights'
          : 'Open a book to browse its bookmarks');
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'
      && document.documentElement.dataset.screen === 'library') {
      e.preventDefault();
      el.librarySearch?.focus();
      el.librarySearch?.select();
    }
  });

  // --- Settings section navigation ----------------------------------------
  const settingsNavItems = document.querySelectorAll<HTMLButtonElement>('.settings-nav-item');
  const setSettingsSection = (target: string) => {
    settingsNavItems.forEach(n => n.classList.toggle('active', n.dataset.settingsTarget === target));
    const section = document.getElementById(target);
    section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  settingsNavItems.forEach(item => {
    item.addEventListener('click', () => {
      const target = item.dataset.settingsTarget || '';
      if (target === 'reading' || target === 'voices') {
        if (!currentBookRecord) { toast('Open a book to adjust reading style and voices'); return; }
        el.settingsModal.hidden = true;
        openDrawer('typography');
        return;
      }
      setSettingsSection(target);
    });
  });

  // Save Article (web page → reader mode)
  el.importUrlBtn.addEventListener('click', openUrlImportModal);
  el.closeUrlImportBtn.addEventListener('click', closeUrlImportModal);
  const paste = initPasteArticle(savePastedArticle);
  $('articles-paste').addEventListener('click', paste.open);
  $('paste-instead').addEventListener('click', () => {
    closeUrlImportModal();
    if (el.urlImportModal.hidden) paste.open();
  });
  el.urlImportModal.addEventListener('click', (e) => {
    if (e.target === el.urlImportModal) closeUrlImportModal();
  });
  el.urlImportForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveArticleFromUrl(el.urlImportInput.value);
  });
  el.openOriginalBtn.addEventListener('click', () => {
    if (currentBookRecord?.sourceUrl) openExternal(currentBookRecord.sourceUrl);
  });

  el.backBtn.addEventListener('click', () => {
    clearArticleLink();
    stopPdfSelection();
    stopJournalActivity();
    newsPreview = undefined;
    if(activeFormat==='pdf')cleanupCurrentReader();
    closeDrawers();
    if (currentBook) { currentBook.destroy(); currentBook = null; currentRendition = null; }
    currentBookRecord = null;
    document.removeEventListener('mousemove', onReaderMouseMove);
    if (isFocusModeOn()) stopFocusMode();
    if (isTtsOn()) stopTts();
    goToScreen('library');
  });

  el.tocBtn.addEventListener('click', () => openDrawer('toc', 'toc'));
  el.pdfZoomOutBtn.addEventListener('click', () => setPdfZoom(currentPdfZoom - 10));
  el.pdfZoomInBtn.addEventListener('click', () => setPdfZoom(currentPdfZoom + 10));
  el.pdfZoomValue.addEventListener('click', () => { if (bookPdf) bookStage?.fitWidth(); });
  el.closeTocBtn.addEventListener('click', closeDrawers);
  el.typographyBtn.addEventListener('click', () => openDrawer('typography'));
  el.closeTypographyBtn.addEventListener('click', closeDrawers);
  el.themeBtn.addEventListener('click', cycleTheme);
  el.bookmarkBtn.addEventListener('click', toggleBookmark);

  // Focus reading mode
  el.focusModeBtn.addEventListener('click', () => {
    if(studyPdf){studyPdf.focus();return;}
    if (isFocusModeOn()) stopFocusMode();
    else {
      if (isTtsOn()) stopTts();
      startFocusMode();
    }
  });
  el.focusToggleBtn.addEventListener('click', toggleFocusPause);
  el.focusPrevBtn.addEventListener('click', () => stepFocus(-1));
  el.focusNextBtn.addEventListener('click', () => stepFocus(+1));
  el.focusCloseBtn.addEventListener('click', stopFocusMode);
  el.focusSpeedSlider.value = String(settings.focusModeWpm);
  el.focusWpmLabel.textContent = `${settings.focusModeWpm} wpm`;
  el.focusSpeedSlider.addEventListener('input', () => {
    setFocusWpm(parseInt(el.focusSpeedSlider.value, 10));
  });

  // Read-aloud (TTS). System engine is a hard requirement for the button to
  // exist at all; Piper is optional and gets checked lazily when the user
  // switches engines.
  if (isTtsSupported()) {
    loadVoices();
    speechSynthesis.addEventListener('voiceschanged', loadVoices);
  } else {
    // If the WebView somehow lacks Web Speech, force Piper as the engine —
    // the button still works if Piper is set up.
    if (ttsSettings.engine === 'system') ttsSettings.engine = 'piper';
  }

  el.ttsBtn.addEventListener('click', () => {
    if (isTtsOn()) stopTts(); else startTts();
  });
  el.ttsToggleBtn.addEventListener('click', toggleTtsPause);
  el.ttsPrevBtn.addEventListener('click', () => stepTts(-1));
  el.ttsNextBtn.addEventListener('click', () => stepTts(+1));
  el.ttsCloseBtn.addEventListener('click', () => { if (selectionSpeech) stopPdfSelection(); else stopTts(); });
  el.ttsRateSlider.value = String(ttsSettings.rate);
  el.ttsRateLabel.textContent = `${ttsSettings.rate.toFixed(1)}×`;
  el.ttsRateSlider.addEventListener('input', () => {
    setTtsRate(parseFloat(el.ttsRateSlider.value));
  });
  el.ttsVoiceSelect.addEventListener('change', () => {
    setTtsVoice(el.ttsVoiceSelect.value);
  });
  el.ttsEngineSelect.addEventListener('change', () => {
    setTtsEngine(el.ttsEngineSelect.value as TtsEngine);
  });
  el.ttsSetupBtn.addEventListener('click', openPiperSetup);
  el.ttsCacheBtn.addEventListener('click', cacheCurrentChapter);

  // Piper setup modal
  el.closePiperSetupBtn.addEventListener('click', closePiperSetup);
  el.piperSetupModal.addEventListener('click', (e) => {
    if (e.target === el.piperSetupModal) closePiperSetup();
  });
  el.piperErrorDismiss.addEventListener('click', hidePiperError);

  // Local AI (Settings modal section)
  el.llmProvider.addEventListener('change', () => {
    void setLlmProvider(el.llmProvider.value as LlmProviderKind);
  });
  el.llmServerConnect.addEventListener('click', () => { void connectLlmServer(); });
  el.llmServerUrl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void connectLlmServer(); }
  });
  el.llmErrorDismiss.addEventListener('click', hideLlmError);

  // Initial engine UI + eager Piper status probe when the user has Piper
  // set as their preferred engine (so the voice dropdown is populated
  // by the time they open the panel).
  updateEngineUi();
  if (ttsSettings.engine === 'piper') refreshPiperStatus().then(updateEngineUi);

  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach(b => {
    b.addEventListener('click', () => switchTab(b.dataset.tab as DrawerTab));
  });

  // Vocabulary Journal
  el.vocabReviewBtn.addEventListener('click', () => openVocabReview('current'));
  el.closeVocabReviewBtn.addEventListener('click', closeVocabReview);
  el.vocabReviewModal.addEventListener('click', (e) => {
    if (e.target === el.vocabReviewModal) closeVocabReview();
  });
  el.vocabRevealBtn.addEventListener('click', revealReviewCard);
  el.vocabSkipBtn.addEventListener('click', skipReviewCard);
  el.vocabDeleteBtn.addEventListener('click', removeCurrentReviewCard);
  el.vocabRateActions.querySelectorAll<HTMLButtonElement>('.vocab-rate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const rating = parseInt(btn.dataset.rating || '3', 10) as 1 | 3 | 5;
      rateReviewCard(rating);
    });
  });

  // PDF dictionary (clipboard-driven — see lookupWordFromPdfClipboard)
  const pdfViewer=$<HTMLSelectElement>('pdf-viewer-choice');
  const pdfJournal=$<HTMLInputElement>('pdf-journal-scroll');
  pdfJournal.checked=localStorage.getItem('read.web.pdfJournal')==='on';
  pdfJournal.onchange=()=>{
    localStorage.setItem('read.web.pdfJournal',pdfJournal.checked?'on':'off');
    startPdfCapture();
  };
  pdfViewer.value=localStorage.getItem('read.web.pdfViewer')==='browser'?'browser':'read';
  pdfViewer.onchange=()=>localStorage.setItem('read.web.pdfViewer',pdfViewer.value);
  el.pdfDictBtn.addEventListener('click', lookupWordFromPdfClipboard);

  // Chat
  el.chatBtn.addEventListener('click', openChat);
  el.closeChatBtn.addEventListener('click', closeChat);
  // (No click-outside-to-close: the chat is a docked panel now, not a modal —
  // the reader beside it must stay clickable without dismissing the chat.)
  el.chatResetBtn.addEventListener('click', resetChat);
  el.chatModelSelect.addEventListener('change', () => {
    llmModelPath = el.chatModelSelect.value;
    persistLlmModel();
  });
  el.chatSendBtn.addEventListener('click', () => { void sendChatMessage(); });
  el.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendChatMessage();
    }
  });
  // Auto-grow the textarea up to the CSS max-height (120px), then let it
  // scroll internally — matches .chat-input's `resize: none`.
  el.chatInput.addEventListener('input', () => {
    el.chatInput.style.height = 'auto';
    el.chatInput.style.height = `${Math.min(el.chatInput.scrollHeight, 120)}px`;
  });
  el.chatScopeToggle.querySelectorAll<HTMLButtonElement>('button').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.value as ChatScope;
      if (chatScope === v) return;
      chatScope = v;
      syncChatScopeUi();
      el.chatTruncatedNote.hidden = true;
    });
  });

  // Typography controls
  document.querySelectorAll<HTMLElement>('[data-control]').forEach(group => {
    const control = group.dataset.control;
    group.querySelectorAll<HTMLButtonElement>('button').forEach(btn => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.value;
        if (control === 'font' && v)    { settings.font = v as FontKind; injectHelixFontEverywhere(); }
        if (control === 'line' && v)    settings.line = v as LineKind;
        if (control === 'margin' && v)  settings.margin = v as MarginKind;
        if (control === 'measure' && v) settings.measure = v as MeasureKind;
        if (control === 'ruler' && v)   settings.readingRuler = v === 'on';
        if (control === 'focusTracker' && v) settings.focusTracker = v as FocusTracker;
        if (control === 'size') {
          const action = btn.dataset.action;
          if (action === 'inc') settings.sizePct = Math.min(MAX_FONT_PCT, settings.sizePct + FONT_STEP);
          if (action === 'dec') settings.sizePct = Math.max(MIN_FONT_PCT, settings.sizePct - FONT_STEP);
        }
        persistSettings();
        applyGlobalTheme();
        applyReaderSettings();
        refreshTypographyUI();
      });
    });
  });

  // Night-comfort sliders — warmth (amber tint) and brightness (dimming).
  el.warmthSlider.addEventListener('input', () => {
    settings.warmth = parseInt(el.warmthSlider.value, 10) || 0;
    persistSettings();
    applyComfortSettings();
    el.warmthValue.textContent = settings.warmth === 0 ? 'Off' : `${settings.warmth}%`;
  });
  el.brightnessSlider.addEventListener('input', () => {
    settings.brightness = parseInt(el.brightnessSlider.value, 10) || 100;
    persistSettings();
    applyComfortSettings();
    el.brightnessValue.textContent = `${settings.brightness}%`;
  });

  // Reading ruler follows the cursor. Content in the main document (text/MD
  // readers, the general window) is tracked here; epub content lives in
  // iframes and is tracked from installFocusTracker with translated coords.
  document.addEventListener('mousemove', (e) => moveRuler(e.clientY));
  document.addEventListener('mouseleave', () => { el.readingRuler.style.opacity = '0'; });

  el.prevBtn.addEventListener('click', () => navGo('prev'));
  el.nextBtn.addEventListener('click', () => navGo('next'));

  // Progress bar seek
  el.progressTrack.addEventListener('click', seekFromClick);
  el.progressTrack.addEventListener('mousemove', (e) => {
    const rect = el.progressTrack.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    el.progressThumb.style.left = `${pct * 100}%`;
  });
  el.progressTrack.addEventListener('mouseleave', () => {
    // progressFill's width is kept in sync with the real position for every
    // format (EPUB's relocated handler, text/md's scroll listener, PDF's
    // updatePdfProgressUi) — reuse it instead of re-deriving from an
    // EPUB-only API, so the thumb snaps back correctly everywhere.
    el.progressThumb.style.left = el.progressFill.style.width;
  });

  // Selection popover buttons
  el.selectionPopover.querySelectorAll<HTMLButtonElement>('.hl-swatch').forEach(sw => {
    sw.addEventListener('click', () => addHighlight(sw.dataset.color as HighlightColor));
  });
  el.popoverRemove.addEventListener('click', removePendingHighlight);

  // Explicit close buttons on info popovers
  el.dictClose.addEventListener('click', (e) => {
    e.stopPropagation();
    hideDictPopover();
  });
  el.dictAiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dictAi.explain();
  });
  el.dictAiRetry.addEventListener('click', (e) => {
    e.stopPropagation();
    dictAi.explain();
  });
  el.dictAiExamplesBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dictAi.examples();
  });
  el.vocabAiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    vocabAi.explain();
  });
  el.vocabAiRetry.addEventListener('click', (e) => {
    e.stopPropagation();
    vocabAi.explain();
  });
  el.vocabAiExamplesBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    vocabAi.examples();
  });
  el.dictVocabBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleVocabCandidate();
  });
  el.dictPronounceBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    pronounceWord(el.dictPronounceBtn.dataset.word || '', el.dictPronounceBtn);
  });
  el.vocabPronounceBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    pronounceWord(el.vocabPronounceBtn.dataset.word || '', el.vocabPronounceBtn);
  });
  el.footnoteClose.addEventListener('click', (e) => {
    e.stopPropagation();
    hideFootnotePopover();
  });

  // Dictionary lookup for the Text/Markdown reader (see onTextReaderSelection).
  // Registered once, globally — it no-ops whenever currentTextElement isn't
  // mounted, so it's safe regardless of which screen/format is active.
  watchReaderSelection(document);

  el.selectionPopover.addEventListener('mousedown', e => e.preventDefault());
  $('popover-listen').addEventListener('click', () => speakPdfSelection(pendingSelectionText));

  // Any pointerdown outside a popover closes it. pointerdown fires before mouse/click
  // and unifies mouse/touch/pen, so this catches every "click outside" intent.
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Node;
    // Keep the pending Range alive while choosing a highlight swatch. Clearing
    // it on pointerdown used to run before click and made web highlights vanish.
    if (!el.selectionPopover.hidden && !el.selectionPopover.contains(t)) hideSelectionPopover();
    if (!el.dictPopover.hidden && !el.dictPopover.contains(t)) hideDictPopover();
    if (!el.footnotePopover.hidden && !el.footnotePopover.contains(t)) hideFootnotePopover();
  });

  // Global Escape — use keydown at capture so it works from any focus context,
  // including when focus is inside a popover child.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!el.selectionPopover.hidden || !el.dictPopover.hidden || !el.footnotePopover.hidden) {
      e.preventDefault();
      e.stopPropagation();
      hideAllPopovers();
    }
  }, true);

  window.addEventListener('resize', requestReflow);
  window.addEventListener('orientationchange', requestReflow);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Mark now so the follow-up visible/resize event knows to redisplay
      // even when the restored dimensions match the pre-minimize dimensions.
      wasMinimized = true;
    } else {
      requestReflow();
    }
  });
  window.addEventListener('focus', requestReflow);

  // The floating focus/TTS panel changes .viewer's effective bottom padding
  // via CSS (--reader-bottom-pad). That shrinks the client area epub.js
  // renders into, but epub.js caches its layout dimensions — so we need to
  // trigger a resize whenever .viewer's box changes for any reason. A
  // ResizeObserver catches CSS-driven size changes (panel show/hide, theme
  // font-size, margin toggle) that window 'resize' never sees.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => requestReflow()).observe(el.viewer);
  }

  // Keyboard nav
  document.addEventListener('keyup', (e) => {
    if (el.html.dataset.screen !== 'reader') return;
    if(studyPdf && (document.querySelector('dialog[open]') || (e.target as HTMLElement)?.closest('select')))return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    // Skip when a modifier is held so we don't collide with browser/OS shortcuts.
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // Focus reading mode: F toggles the mode entirely. When it's on, Space
    // pauses/resumes and ←/→ step by one word. Otherwise those keys keep
    // their normal reader-nav meaning.
    if (e.key === 'f' || e.key === 'F') {
      if(studyPdf){studyPdf.focus();return;}
      if (isFocusModeOn()) stopFocusMode();
      else { if (isTtsOn()) stopTts(); startFocusMode(); }
      return;
    }
    if (isFocusModeOn()) {
      if (e.key === ' ') { e.preventDefault(); toggleFocusPause(); return; }
      if (e.key === 'ArrowLeft')  { stepFocus(-1); return; }
      if (e.key === 'ArrowRight') { stepFocus(+1); return; }
    }

    // Read-aloud: R toggles. When on, Space pauses/resumes and ←/→ step.
    if (e.key === 'r' || e.key === 'R') {
      if (isTtsOn()) stopTts();
      else { if (isFocusModeOn()) stopFocusMode(); startTts(); }
      return;
    }
    if (selectionSpeech && e.key === ' ' && tag !== 'SELECT') { e.preventDefault(); toggleTtsPause(); return; }
    if (isTtsOn()) {
      if (e.key === ' ') { e.preventDefault(); toggleTtsPause(); return; }
      if (e.key === 'ArrowLeft')  { stepTts(-1); return; }
      if (e.key === 'ArrowRight') { stepTts(+1); return; }
    }

    if (e.key === 'ArrowLeft' || e.key === 'PageUp')  navGo('prev');
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') navGo('next');
    if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.metaKey) setInkMode(inkLayer?.mode ? null : 'pen');
    if (e.key === 'b' || e.key === 'B') toggleBookmark();
    if (e.key === 't' || e.key === 'T') cycleTheme();

    // Vim-style navigation: h/k step back a page, j/l step forward — this
    // way both the "left/right = back/forward" and "down = forward, up =
    // back" mental models work. gg jumps to the start of the book, G to
    // the end.
    if (e.key === 'h' || e.key === 'k') vimPageNav('prev');
    if (e.key === 'j' || e.key === 'l') vimPageNav('next');
    if (e.key === 'g') {
      const now = Date.now();
      if (now - lastGKeydownAt < GG_CHORD_WINDOW_MS) {
        lastGKeydownAt = 0;
        vimGoToStart();
      } else {
        lastGKeydownAt = now;
      }
    } else if (e.key === 'G') {
      lastGKeydownAt = 0;
      vimGoToEnd();
    }

    // Typography shortcuts
    if (e.key === '-' || e.key === '_')      bumpFontSize(-10);
    else if (e.key === '=' || e.key === '+') bumpFontSize(+10);
    else if (e.key === '[')                  bumpMargin(-1); // narrower
    else if (e.key === ']')                  bumpMargin(+1); // wider
    else if (e.key === '\\')                 cycleLineHeight();

    if (e.key === 'Escape') {
      let hidSomething = false;
      if (isFocusModeOn()) { stopFocusMode(); hidSomething = true; }
      if (isTtsOn()) { stopTts(); hidSomething = true; }
      if (selectionSpeech) { stopPdfSelection(); hidSomething = true; }
      if (!el.selectionPopover.hidden) { hideSelectionPopover(); hidSomething = true; }
      if (!el.dictPopover.hidden) { hideDictPopover(); hidSomething = true; }
      if (!el.footnotePopover.hidden) { hideFootnotePopover(); hidSomething = true; }
      if (!hidSomething) closeDrawers();
    }
  });

  // Settings Modal
  el.openSettingsBtn.addEventListener('click', openSettings);
  el.librarySettingsBtn.addEventListener('click', openSettings);

  el.closeSettingsBtn.addEventListener('click', () => {
    el.settingsModal.hidden = true;
  });

  el.settingsModal.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) el.settingsModal.hidden = true;
  });

  el.appearanceSelect.addEventListener('change', (e) => {
    settings.appearance = (e.target as HTMLSelectElement).value as Appearance;
    persistSettings();
    applyGlobalTheme();
    applyReaderSettings();
  });

  document.querySelectorAll('.theme-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.theme-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      settings.theme = (card as HTMLElement).dataset.themeVal as Theme;
      persistSettings();
      applyGlobalTheme();
      applyReaderSettings();
    });
  });
}

/* ============================================================
   Boot
   ============================================================ */
/* ============================================================
   Sync — highlights and bookmarks across devices (see sync.ts)
   ============================================================ */
/* Other devices' reading logs, by `${day}|${deviceId}` (see mergeJournals). */
const KEY_JOURNAL_REMOTE = 'read.journal.remote';
let journalRemote: Record<string, DeviceDay> = {};
let journalOwner: string | undefined;
// Bind the pre-upgrade cache once. A subsequent sign-in must not adopt it.
const legacyOwnerKey = KEY_JOURNAL_REMOTE+'.legacyOwner';
if (localStorage.getItem(KEY_JOURNAL_REMOTE) && !localStorage.getItem(legacyOwnerKey)) {
  const state = load<{uid?:string}>('read.sync.state',{});
  const auth = load<{uid?:string}>('read.sync.auth',{});
  try { save(legacyOwnerKey,state?.uid && state.uid === auth?.uid ? state.uid : null); } catch {}
}
function selectJournalAccount() {
  const uid = sync?.readerAccount;
  if (uid === journalOwner) return false;
  journalOwner = uid;
  journalRemote = {};
  if (uid) {
    const key = KEY_JOURNAL_REMOTE+'.'+uid;
    const useLegacy = load<string|null>(legacyOwnerKey,null) === uid && !localStorage.getItem(key);
    journalRemote = load(useLegacy ? KEY_JOURNAL_REMOTE : key,{});
  }
  return true;
}

// HTML imports sync as a static EPUB; only their interactive source copy stays local.
const syncedBooks = () => library.filter(b => b.contentKey && bookFormatOf(b) !== 'html');

/** Everything on this device that syncs, as sync items (see sync.ts). */
function syncItems(): SyncItem[] {
  const out: SyncItem[] = [];
  const keyOf = new Map(syncedBooks().map(b => [b.id, b.contentKey!]));
  for (const r of syncedBooks()) {
    const book = r.contentKey!;
    // The library entry itself; small covers ride along so the book looks right before it's downloaded.
    out.push({ kind: 'book', book: GLOBAL, key: book, data: {
      title: r.title, author: r.author || '', format: r.format || getBookFormat(r.filePath), sourceUrl: r.sourceUrl ?? null,
      addedAt: r.addedAt, cover: r.coverDataUrl && r.coverDataUrl.length < 40_000 ? r.coverDataUrl : null,
    } });
    const marks = load<BookMarks>(KEY_MARKS(r.id), { bookmarks: [], highlights: [] });
    for (const h of marks.highlights) out.push({ kind: 'highlight', book, key: h.cfi, data: { ...h } });
    for (const b of marks.bookmarks) out.push({ kind: 'bookmark', book, key: b.cfi, data: { ...b } });
    for (const w of loadVocab(r.id).words) out.push({ kind: 'vocab', book, key: w.word, data: { ...w } });
    // Never in a category: nothing to say. Taken out of all of them is an empty list.
    if (r.categories !== undefined) out.push({ kind: 'filing', book, key: '', data: { categories: idsOf(r) } });
    // An untouched book has no progress to share (it would only overwrite real progress elsewhere).
    if (r.lastCfi || r.progress > 0 || r.finishedAt) {
      out.push({ kind: 'progress', book, key: '', data: { lastCfi: r.lastCfi ?? null, progress: r.progress || 0, finishedAt: r.finishedAt ?? null } });
    }
  }
  for (const [key, c] of categoryItems()) out.push({ kind: 'category', book: GLOBAL, key, data: { ...c } });
  const own = sync!.deviceId;
  const snapshots = journalActivity && sharesActivity(sync?.readerAccount)
    ? activitySnapshots(journalActivity.history,journalActivity.segments,keyOf) : new Map();
  for (const day of new Set([...Object.keys(journal), ...snapshots.keys()])) {
    const d = journal[day] || {books:{},reflection:''};
    const mine = deviceDay(d, id => keyOf.get(id));
    if (Object.keys(mine.books).length || snapshots.has(day)) out.push({
      kind:'journal',book:GLOBAL,key:`${day}|${own}`,data:boundedDay(mine.books,snapshots.get(day))
    });
    if (d.reflection || d.aiReflection) {
      out.push({ kind: 'reflection', book: GLOBAL, key: day, data: { reflection: d.reflection || '', aiReflection: d.aiReflection || '' } });
    }
  }
  // Other devices own their journal snapshots. Never republish a cached copy.
  for (const [day, d] of Object.entries(readText)) {
    for (const c of readTextChunks(d, id => keyOf.get(id))) {
      out.push({ kind: 'readtext', book: GLOBAL, key: `${day}|${own}|${c.book}|${c.n}`, data: { ...c.chunk } });
    }
  }
  for (const [key, c] of Object.entries(readTextRemote)) out.push({ kind: 'readtext', book: GLOBAL, key, data: { ...c } });
  return out;
}

/** Store changes that arrived from other devices, then refresh what's on screen. */
function applySyncChanges(changes: SyncChange[]): void {
  selectJournalAccount();
  const byKey = new Map(syncedBooks().map(b => [b.contentKey!, b]));
  const marks = new Map<string, BookMarks>();
  const vocab = new Map<string, VocabJournal>();
  const named: [string, Record<string, unknown>][] = [];
  let libraryChanged = false, journalChanged = false, remoteChanged = false, textChanged = false;
  for (const c of changes) {
    if (c.kind === 'book') {
      const existing = library.find(b => b.contentKey === c.key);
      if (!c.data) {
        // Removed on another device: remove here too (its notes stay in the cloud).
        if (existing) {
          if (currentBookRecord?.id === existing.id) goToScreen('library');
          removeBook(existing.id, true);
          byKey.delete(c.key);
          libraryChanged = true;
        }
      } else if (!existing) {
        const d = c.data;
        const id = safeUuid();
        const rec: BookRecord = {
          id, contentKey: c.key, cloudOnly: true,
          title: String(d.title || 'Untitled'), author: String(d.author || ''),
          format: d.format as BookFormat, sourceUrl: (d.sourceUrl as string | null) ?? undefined,
          filePath: (d.sourceUrl as string | null) ?? `cloud:${c.key}`,
          coverDataUrl: (d.cover as string | null) ?? null,
          lastCfi: null, progress: 0, addedAt: Number(d.addedAt) || Date.now(), updatedAt: Date.now(),
        };
        library.push(rec);
        byKey.set(c.key, rec);
        libraryChanged = true;
      }
      continue;
    }
    if (c.book === GLOBAL) {
      if (c.kind === 'category') {
        if (c.data) named.push([c.key, c.data]);
      } else if (c.kind === 'reflection') {
        const d = (journal[c.key] ||= { books: {}, reflection: '' });
        d.reflection = String(c.data?.reflection ?? '');
        const ai = String(c.data?.aiReflection ?? '');
        if (ai) d.aiReflection = ai; else delete d.aiReflection;
        journalChanged = true;
      } else if (c.kind === 'readtext' && parseReadTextKey(c.key).device !== sync!.deviceId) {
        if (c.data && 'books' in c.data) {
          // An early format (several books per chunk): store it as per-book chunks. The
          // original then disappears from this device, so sync retires it from the cloud.
          for (const x of convertLegacyReadChunk(c.key, c.data as unknown as LegacyReadChunk)) readTextRemote[x.key] = x.chunk;
        } else if (c.data) readTextRemote[c.key] = c.data as unknown as ReadTextChunk;
        else delete readTextRemote[c.key];
        textChanged = true;
      } else if (c.kind === 'journal' && !c.key.endsWith(`|${sync!.deviceId}`)) {
        if (sync?.readerAccount) otherActivity.receive(sync.readerAccount,c.key,c.data?.webActivity);
        if (c.data) journalRemote[c.key] = {books:c.data.books as DeviceDay['books']}; else delete journalRemote[c.key];
        remoteChanged = true;
      }
      continue;
    }
    const rec = byKey.get(c.book);
    if (!rec) continue;
    if (c.kind === 'highlight' || c.kind === 'bookmark') {
      let m = marks.get(rec.id);
      if (!m) { m = load<BookMarks>(KEY_MARKS(rec.id), { bookmarks: [], highlights: [] }); marks.set(rec.id, m); }
      const list: (Highlight | Bookmark)[] = c.kind === 'highlight' ? m.highlights : m.bookmarks;
      const at = list.findIndex(x => x.cfi === c.key);
      if (!c.data) { if (at >= 0) list.splice(at, 1); }
      else if (at >= 0) list[at] = c.data as unknown as Highlight;
      else list.push(c.data as unknown as Highlight);
    } else if (c.kind === 'vocab') {
      let v = vocab.get(rec.id);
      if (!v) { v = loadVocab(rec.id); vocab.set(rec.id, v); }
      const at = v.words.findIndex(w => w.word === c.key);
      if (!c.data) { if (at >= 0) v.words.splice(at, 1); }
      else if (at >= 0) v.words[at] = c.data as unknown as VocabWord;
      else v.words.push(c.data as unknown as VocabWord);
    } else if (c.kind === 'filing' && c.data) {
      rec.categories = joinIds(c.data.categories);
      libraryChanged = true;
    } else if (c.kind === 'progress' && c.data) {
      // The open book keeps its place on screen; the next page turn here is newer and wins.
      rec.lastCfi = (c.data.lastCfi as string | null) ?? null;
      rec.progress = Number(c.data.progress) || 0;
      rec.finishedAt = (c.data.finishedAt as number | null) ?? undefined;
      libraryChanged = true;
    }
  }

  syncWriting = true;
  try {
    for (const [id, m] of marks) save(KEY_MARKS(id), m);
    for (const [id, v] of vocab) save(KEY_VOCAB(id), v);
    // Must throw when it can't be stored, so sync asks for these changes again.
    if (libraryChanged) saveLibraryRecords();
    if (named.length) receiveCategories(named);
    if (journalChanged) persistJournalNow();
    if (remoteChanged) { try { save(KEY_JOURNAL_REMOTE+'.'+journalOwner, journalRemote); otherActivity.save(); } catch { /* storage full */ } }
    if (textChanged) { try { save(KEY_JOURNAL_TEXT_REMOTE, readTextRemote); } catch { /* storage full: shown next time it fits */ } }
  } finally {
    syncWriting = false;
  }

  if (marks.size) reloadMarksAfterSync([...marks.keys()]);
  if (currentBookRecord && vocab.has(currentBookRecord.id)) {
    currentVocab = loadVocab(currentBookRecord.id);
    refreshVocabPanelIfOpen();
    scheduleVocabHighlightRefresh();
  }
  if (remoteChanged || journalChanged) updateStatsUI();
  if ((libraryChanged || remoteChanged || named.length) && document.documentElement.dataset.screen === 'library') renderLibrary();
  // Don't rewrite the reflection box under someone who is typing in it.
  if ((libraryChanged || journalChanged || remoteChanged || textChanged) && !el.journalModal.hidden && document.activeElement !== el.journalReflection) renderJournal();
}

/** The journal as shown: this device's days plus other devices' reading. */
function journalView(): Journal {
  selectJournalAccount();
  if (!Object.keys(journalRemote).length) return journal;
  const keyOf = new Map(library.filter(b => b.contentKey).map(b => [b.id, b.contentKey!]));
  const idOf = new Map(library.filter(b => b.contentKey).map(b => [b.contentKey!, b.id]));
  const others = Object.entries(journalRemote).map(([k, d]) => [k.slice(0, k.indexOf('|')), d] as [string, DeviceDay]);
  return mergeJournals(journal, others, id => keyOf.get(id), key => idOf.get(key));
}

sync = (import.meta.env.VITE_SYNC_URL && import.meta.env.VITE_FIREBASE_API_KEY)
  ? new Sync(
      { serviceUrl: import.meta.env.VITE_SYNC_URL, apiKey: import.meta.env.VITE_FIREBASE_API_KEY },
      {
        books: () => syncedBooks().map(b => b.contentKey!),
        items: syncItems,
        pdfStudy: async files => {
          const { pdfStudy } = await import('../../src/pdf/sync');
          return pdfStudy(syncedBooks().filter(b => bookFormatOf(b) === 'pdf'), files);
        },
        fileFor: async key => {
          const rec = library.find(b => b.contentKey === key && !b.cloudOnly && b.storedRelPath);
          return rec ? blobGet(rec.storedRelPath!) : null;
        },
        apply: applySyncChanges,
        onStatus: renderSyncSettings,
      },
    )
  : null;

/** Remote notes arrived: refresh the open book and its bookmark/highlight lists. */
function reloadMarksAfterSync(bookIds: string[]): void {
  if (currentBookRecord && bookIds.includes(currentBookRecord.id)) {
    const previous = currentMarks;
    currentMarks = load<BookMarks>(KEY_MARKS(currentBookRecord.id), { bookmarks: [], highlights: [] });
    if (currentRendition) {
      for (const h of previous.highlights) {
        try { currentRendition.annotations.remove(h.cfi, 'highlight'); } catch { /* not drawn */ }
      }
      reapplyHighlights();
    }
    refreshBookmarkButton();
    renderBookmarksList();
    renderHighlightsList();
  }
}

function syncAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

let feedStatusFor = '';
function showFeedStatus(s: { active: boolean; expiresAt: number | null } | null): void {
  $<HTMLElement>('sync-feed-status').textContent = !s ? ''
    : s.active && s.expiresAt ? `A password is active until ${new Date(s.expiresAt).toLocaleDateString()}.`
    : 'No e-reader password yet.';
  $<HTMLElement>('sync-feed-revoke').hidden = !(s && s.active);
}
/** Asks the service once per signed-in account whether an e-reader password exists. */
function refreshFeedStatus(email: string): void {
  if (feedStatusFor === email || !sync) return;
  feedStatusFor = email;
  sync.feedStatus().then(showFeedStatus).catch(() => showFeedStatus(null));
}

async function saveConnectDocument(title:string,markdown:string){
  const bytes = new TextEncoder().encode(markdown);
  const contentKey = await sha256Key(bytes);
  const existing = library.find(b => b.contentKey === contentKey);
  if (existing) return existing.id;
  const id = safeUuid();
  const now = Date.now();
  const rel = bookStorageKey(id,'md');
  await blobPut(rel,bytes);
  const record: BookRecord = {
    id, title, author: 'Read Connect', filePath: `connect:${id}`, storedRelPath: rel, contentKey,
    coverDataUrl: null, lastCfi: null, progress: 0, addedAt: now, updatedAt: now, format: 'md',
  };
  library.push(record);
  try { saveLibraryRecords(); }
  catch {
    library.splice(library.indexOf(record),1);
    await blobDelete(rel).catch(() => {});
    throw new Error('Could not save the document. Check local storage.');
  }
  sync?.noteChanged(4000);
  if (el.html.dataset.screen === 'library') renderLibrary();
  return id;
}

let checkLiveAccount:(()=>void)|undefined;
function renderSyncSettings(): void {
  if (selectJournalAccount()) {
    updateStatsUI();
    if (el.html.dataset.screen === 'library') renderLibrary();
    if (!el.journalModal.hidden) renderJournal();
  }
  checkLiveAccount?.();
  if (!sync) return;
  const email = sync.email;
  if (!email) {
    feedStatusFor = '';
    $<HTMLElement>('sync-feed-result').hidden = true;
    for (const id of ['sync-feed-url', 'sync-feed-user', 'sync-feed-pass']) $<HTMLInputElement>(id).value = '';
    showFeedStatus(null);
  } else {
    refreshFeedStatus(email);
  }
  $<HTMLElement>('sync-signed-out').hidden = !!email;
  $<HTMLElement>('sync-signed-in').hidden = !email;
  if (!email) return;
  $('sync-account').textContent = email;
  const activityToggle = $<HTMLInputElement>('sync-activity');
  activityToggle.checked = sharesActivity(sync.readerAccount);
  activityToggle.disabled = sync.busy;
  $<HTMLInputElement>('sync-pdf').checked = sync.pdfEnabled;
  $<HTMLInputElement>('sync-pdf').disabled = sync.busy;
  const status = $<HTMLElement>('sync-status');
  const { lastSyncAt, lastError } = sync.status();
  status.classList.toggle('is-ok', !lastError && !!lastSyncAt);
  status.textContent = sync.busy ? 'Syncing…'
    : lastError ? `Last sync failed: ${lastError}`
    : lastSyncAt ? `Synced ${syncAgo(lastSyncAt)}`
    : 'Not synced yet';
  ($('sync-now') as HTMLButtonElement).disabled = sync.busy;
}

function wireSync(): void {
  if (!sync) return;
  $('sync-pdf-option').hidden = false;
    void import('../../src/connect/live').then(({installLive})=>{
      if(!sync)return;
      checkLiveAccount=installLive(sync,'web',()=>{
        if(!currentBookRecord||el.html.dataset.screen!=='reader')return null;
        return {
          record:currentBookRecord,format:activeFormat,chapter:el.progressChapter.textContent||currentChapterLabel,
          location:currentLocationCfi||currentBookRecord.lastCfi||'',page:currentPdfPage,total:pdfTotalPages,
          epub:currentBook,rendition:currentRendition,viewer:el.viewer,root:currentTextElement,
          pdf:studyPdf?.access,pdfText:getPdfPageText
        };
      },{
        document:saveConnectDocument,
        async annotate(record,location,note,quote,id){
          if(!currentBookRecord||record!==currentBookRecord)throw Error('Open the matching book first.');
          if(activeFormat==='pdf'){
            if(!studyPdf||location!=='pdf-page-'+studyPdf.access.context().page)
              throw Error('Open this page in the native PDF reader.');
            if(!await studyPdf.addNote(studyPdf.access.context().page,note,quote,id))throw Error('Could not save this annotation.');
            return;
          }
          const text=quote?quote+'\n\n'+note:note;
          const old=currentMarks.bookmarks.find(b=>b.cfi===location);
          if(old?.text===text)return;
          if(old)throw Error('There is already a bookmark here. Choose another position to preserve it.');
          const mark={cfi:location,text,chapter:currentChapterLabel,createdAt:Date.now()};
          const next={...currentMarks,bookmarks:[...currentMarks.bookmarks,mark]};
          save(KEY_MARKS(record.id),next);
          currentMarks=next;
          refreshBookmarkButton();
          renderBookmarksList();
        }
      });
    });
  const pdf = $<HTMLInputElement>('sync-pdf');
  pdf.onchange = () => sync?.setPdfEnabled(pdf.checked);
  void import('../../src/pdf/sync').then(({ watchStudy }) =>
    watchStudy(() => { if (sync?.pdfEnabled) sync.noteChanged(); }));
  $<HTMLElement>('settings-sync-nav').hidden = false;
  $<HTMLElement>('settings-sync').hidden = false;
  const email = $<HTMLInputElement>('sync-email');
  const password = $<HTMLInputElement>('sync-password');
  const authStatus = $<HTMLElement>('sync-auth-status');
  const buttons = ['sync-signin', 'sync-signup', 'sync-reset'].map(id => $<HTMLButtonElement>(id));
  const say = (text: string, ok = false) => { authStatus.textContent = text; authStatus.classList.toggle('is-ok', ok); };
  const attempt = async (create: boolean) => {
    if (!email.value.trim() || !password.value) { say('Enter your email and password.'); return; }
    buttons.forEach(b => { b.disabled = true; });
    say(create ? 'Creating your account…' : 'Signing in…');
    try {
      await sync.signIn(email.value, password.value, create);
      password.value = '';
      if (waitingForLogin && incoming) {
        waitingForLogin = false;
        el.settingsModal.hidden = true;
        void openArticleLink(incoming);
      }
      say('');
      toast(create ? 'Account created — your notes are syncing' : 'Signed in — your notes are syncing');
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  };
  $('sync-signed-out').addEventListener('submit', e => { e.preventDefault(); void attempt(false); });
  $('sync-signup').addEventListener('click', () => { void attempt(true); });
  $('sync-reset').addEventListener('click', async () => {
    if (!email.value.trim()) { say('Enter your email first, then tap “Forgot password?”.'); return; }
    try {
      await sync.sendPasswordReset(email.value);
      say('Check your email for a link to reset your password.', true);
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    }
  });
  $<HTMLInputElement>('sync-activity').onchange = event => {
    if (!sync.readerAccount) return;
    shareActivity(sync.readerAccount,(event.target as HTMLInputElement).checked);
    if (!el.journalModal.hidden) renderJournal();
    void sync.syncNow();
  };
  $('sync-now').addEventListener('click', () => { void sync.syncNow(); });
  const feedFields = ['sync-feed-url', 'sync-feed-user', 'sync-feed-pass'];
  const clearFeedFields = () => {
    $<HTMLElement>('sync-feed-result').hidden = true;
    for (const id of feedFields) $<HTMLInputElement>(id).value = '';
  };
  const copyFeedField = async (id: string, what: string) => {
    const field = $<HTMLInputElement>(id);
    try { await navigator.clipboard.writeText(field.value); toast(what + ' copied'); }
    catch { field.select(); toast('Press Ctrl+C to copy'); }
  };
  for (const action of ['pair', 'revoke'] as const) {
    const button = $<HTMLButtonElement>('kindle-' + action);
    button.onclick = async () => {
      const fullAccess = action === 'pair' && $<HTMLInputElement>('kindle-full').checked;
      const prompt = action === 'revoke' ? 'Disconnect the KOReader plugin? Catalog access stays active.'
        : fullAccess ? 'Download a private 90-day FULL key with dashboard and file access? This replaces any previous plugin key.'
        : 'Download a private 90-day CORE key for original progress and highlight import only? This replaces any previous plugin key.';
      if (!confirm(prompt)) return;
      button.disabled = true;
      try {
        const result = await sync.kindle(action, undefined, fullAccess);
        let message = 'Plugin disconnected';
        if (action === 'pair') {
          const scope = result.scope === 'full' ? 'full' : 'core';
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([JSON.stringify({credential: result.credential, scope, expiresAt: result.expiresAt})], {type:'application/json'}));
          link.download = 'readsync.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 60000);
          message = scope === 'full' ? 'Full pairing downloaded. Keep readsync.json private and copy it into koreader/settings/.'
            : 'Core pairing downloaded. Original sync only; re-pair with Full pairing checked for dashboard or downloads.';
        }
        $<HTMLInputElement>('kindle-full').checked = false;
        toast(message);
      } catch (err) { toast(String(err)); }
      finally { button.disabled = false; }
    };
  }
  $('sync-feed-create').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('sync-feed-create');
    btn.disabled = true;
    try {
      const r = await sync.createFeedLink();
      $<HTMLInputElement>('sync-feed-url').value = r.url;
      $<HTMLInputElement>('sync-feed-user').value = r.user;
      $<HTMLInputElement>('sync-feed-pass').value = r.password;
      $<HTMLElement>('sync-feed-result').hidden = false;
      showFeedStatus({ active: true, expiresAt: r.expiresAt });
      toast('E-reader password created. Any earlier one no longer works.');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      btn.disabled = false;
    }
  });
  $('sync-feed-revoke').addEventListener('click', async () => {
    try {
      await sync.revokeFeedLink();
      clearFeedFields();
      showFeedStatus({ active: false, expiresAt: null });
      toast('E-reader password revoked');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });
  $('sync-feed-copy-url').addEventListener('click', () => { void copyFeedField('sync-feed-url', 'URL'); });
  $('sync-feed-copy-pass').addEventListener('click', () => { void copyFeedField('sync-feed-pass', 'Password'); });
  $('sync-signout').addEventListener('click', () => {
    if (sync.readerAccount) shareActivity(sync.readerAccount,false);
    sync.signOut();
    toast('Signed out — your notes stay on this device');
  });
  renderSyncSettings();
  sync.start();
}

/** Give records saved before contentKey existed their key. Runs once per
    record in the background; a book whose stored copy can't be read is left
    without one (it just won't sync) and retried next launch. */
async function backfillContentKeys(): Promise<void> {
  let changed = false;
  for (const record of library) {
    if (record.contentKey) continue;
    if (record.sourceUrl) {
      record.contentKey = articleKey(record.sourceUrl);
      changed = true;
      continue;
    }
    if (!record.storedRelPath) continue;
    try {
      const bytes = await blobGet(record.storedRelPath);
      if (bytes && bytes.byteLength > 0) {
        record.contentKey = await sha256Key(bytes);
        changed = true;
      }
    } catch { /* missing copy: try again next launch */ }
  }
  if (changed) { persistLibrary(); sync?.noteChanged(); }
}

function boot() {
  applyGlobalTheme();
  applyComfortSettings();
  refreshTypographyUI();
  wire();
  // Text/md content renders straight into the main document (no per-section
  // iframe like epub gets), so this installs once for the app's lifetime —
  // it scopes itself to the live currentTextElement internally and is inert
  // whenever no text/md book is open (see installFocusTracker's isMainDoc gate).
  installFocusTracker(document, null);
  goToScreen('library');
  updateStatsUI();
  document.querySelectorAll<HTMLElement>('.theme-card').forEach(c => {
    c.classList.toggle('active', c.dataset.themeVal === settings.theme);
  });
  // Probe for a local LLM in the background — never block startup on it.
  // If nothing's installed, isLlmReady() stays false and the AI button
  // simply never appears. The chat toolbar button (unlike the per-lookup
  // AI buttons) is persistent chrome, so it needs an explicit refresh once
  // the probe resolves.
  startupModels=refreshLlmStatus();
  startupModels.then(() => refreshChatButtonVisibility());
  void webgpuAvailable().then(ok => { webgpuOk = ok; });
  wireSync();
  wireArticleLinks();
  // Hashing reads every stored book once, so let first paint happen first.
  window.setTimeout(() => { void backfillContentKeys(); }, 3000);
}

// Covers come first: sync sends small ones along, so it must not start without them.
// The wait is bounded in case the browser is slow to open its database.
let booted = false;
const coversLoaded = loadCovers()
  .catch(err => console.warn('Could not load covers:', err))
  .then(() => { if (booted && el.html.dataset.screen === 'library') renderLibrary(); });
void Promise.race([coversLoaded, new Promise(resolve => setTimeout(resolve, 2000))]).then(() => {
  booted = true;
  boot();
  void moveOldCovers().catch(err => console.warn('Could not move covers out of localStorage:', err));
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(error => {
      console.warn('Read offline setup failed:', error);
    });
  }, { once: true });
}

// Reuse the reader's existing controls and keyboard handlers at narrow widths.
const mobileTools=document.getElementById('mobile-tools')!;
const toolsPanel=document.getElementById('reader-tools')!;
const compactReader=matchMedia('(max-width: 900px)');
function closeMobileTools(){
  mobileTools.setAttribute('aria-expanded','false');
}
mobileTools.onclick=()=>{
  mobileTools.setAttribute('aria-expanded',String(mobileTools.getAttribute('aria-expanded')!=='true'));
};
document.addEventListener('click',event=>{
  if(!mobileTools.contains(event.target as Node))closeMobileTools();
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&mobileTools.getAttribute('aria-expanded')==='true'){
    closeMobileTools();mobileTools.focus();
  }
});
compactReader.addEventListener('change',closeMobileTools);
for(const control of toolsPanel.querySelectorAll('button')){
  if(control.title)control.dataset.mobileLabel=control.title.split(' — ')[0].replace(/ \(.*$/,'');
}
