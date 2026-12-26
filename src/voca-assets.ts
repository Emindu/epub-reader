/* Where the voice workers load their files from.

   Tiny Voca (Python + ONNX + eSpeak) and Piper-on-iOS need ~120 MB of assets. They
   are not bundled into the app: each pack is downloaded once, on first use, into
   <AppData>/voca/ (Rust checks every file's SHA-256 from src/voca-manifest.json)
   and served to the workers over the app's `vocafs` protocol. Packs share files
   (onnxruntime), and a file already on disk is never fetched again.

   `npm run tauri dev` serves public/voca/ directly, so no download is needed while
   developing; set VITE_VOCA_DOWNLOAD=1 to exercise the download path. */

import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import manifest from './voca-manifest.json';
import storyModel from './voca-story-model.json';

export type VocaPack = 'en' | 'si' | 'piper' | 'story';

interface AssetFile { path: string; size: number; sha256: string; packs: string[]; url?: string; text?: string }
const FILES = [...(manifest as { files: AssetFile[] }).files, storyModel];

/** Progress while a pack downloads: bytes so far of the pack's missing files. */
export type DownloadProgress = (done: number, total: number) => void;

// The browser web app serves the voice files from its own `/voca/` path.
// Only a real Tauri runtime can use the device-side downloader and `vocafs`.
const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const useBundled = !isTauriRuntime || (import.meta.env.DEV && !import.meta.env.VITE_VOCA_DOWNLOAD);

/** Bytes a pack needs in all (for "download 58 MB?" style messages). */
export const vocaPackSize = (pack: VocaPack): number =>
  FILES.filter(f => f.packs.includes(pack)).reduce((n, f) => n + f.size, 0);

const fileJobs = new Map<string, Promise<void>>();

function fetchFile(f: AssetFile, onBytes: (n: number) => void): Promise<void> {
  let job = fileJobs.get(f.path);
  if (!job) {
    job = (async () => {
      if (f.text !== undefined) { await invoke('voca_write_text', { relPath: f.path, text: f.text }); return; }
      const poll = window.setInterval(() => {
        invoke<number>('voca_file_size', { relPath: f.path }).then(onBytes, () => {});
      }, 400);
      try { await invoke('voca_download', { url: f.url, relPath: f.path, sha256: f.sha256 }); }
      finally { window.clearInterval(poll); }
    })();
    job.catch(() => fileJobs.delete(f.path));   // a later call retries
    fileJobs.set(f.path, job);
  }
  return job;
}

const packJobs = new Map<VocaPack, Promise<string>>();

/** Makes sure every file of `pack` is on this device, then returns the base URL
    (ending in '/') the workers resolve their asset paths against. */
export function vocaAssetBase(pack: VocaPack, onProgress?: DownloadProgress): Promise<string> {
  if (useBundled) return Promise.resolve(new URL('/voca/', location.href).href);
  let job = packJobs.get(pack);
  if (!job) {
    job = (async () => {
      const files = FILES.filter(f => f.packs.includes(pack));
      const missing = new Set(await invoke<string[]>('voca_missing', { files: files.map(f => ({ path: f.path, size: f.size })) }));
      const todo = files.filter(f => missing.has(f.path));
      if (todo.length) {
        const total = todo.reduce((n, f) => n + f.size, 0);
        const got = new Map<string, number>();
        const report = () => onProgress?.([...got.values()].reduce((a, b) => a + b, 0), total);
        // A few at a time: the big files dominate, and phones dislike many parallel sockets.
        const queue = [...todo].sort((a, b) => b.size - a.size);
        const worker = async () => {
          for (let f = queue.shift(); f; f = queue.shift()) {
            const file = f;
            await fetchFile(file, n => { got.set(file.path, n); report(); });
            got.set(file.path, file.size); report();
          }
        };
        await Promise.all([worker(), worker(), worker()]);
      }
      return convertFileSrc('', 'vocafs');
    })();
    job.catch(() => packJobs.delete(pack));
    packJobs.set(pack, job);
  }
  return job;
}
