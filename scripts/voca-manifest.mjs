// Writes src/voca-manifest.json: where the app downloads each Tiny Voca / Piper
// asset from on first use, with its size and SHA-256.
//   node scripts/voca-manifest.mjs            # after `node scripts/setup-voca.mjs`
//
// The files are not bundled into the app (they made every release build compress
// ~118 MB). Each comes from its original public home, pinned to an exact version
// or commit, and the app checks the hash after download. This script also
// downloads every remote copy once and fails if it differs from public/voca/.
//
// Files from this repo (dizione, the Sinhala model) are fetched from GitHub at
// the commit that last changed them, so push those changes before regenerating.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const voca = join(root, 'public', 'voca');
const nm = join(root, 'node_modules');
const ver = p => JSON.parse(readFileSync(join(nm, p, 'package.json'), 'utf8')).version;
const git = cmd => execSync(`git ${cmd}`, { cwd: root, encoding: 'utf8' }).trim();

const HF_REV = '5fe06641d0afecb3c04bc9faca2cf64d9b2b1600';   // n4ze3m/tiny-voca
const repoCommit = paths => {
  const c = git(`log -1 --format=%H -- ${paths.join(' ')}`);
  if (git(`status --porcelain -- ${paths.join(' ')}`)) throw new Error(`uncommitted changes in ${paths.join(', ')}`);
  if (!git(`branch -r --contains ${c}`)) throw new Error(`commit ${c} is not pushed`);
  return c;
};
const RAW = 'https://raw.githubusercontent.com/Emindu/epub-reader';
const dizioneAt = repoCommit(['public/voca/dizione']);
const sinhalaAt = repoCommit(['Sinhala/tiny-voca-si.onnx', 'Sinhala/tiny-voca-si.txt']);
// jsDelivr refuses files over 20 MB, so npm files come from unpkg.
const npm = (pkg, file) => `https://unpkg.com/${pkg}@${ver(pkg)}/${file}`;

/** public/voca path -> download URL. */
function urlFor(path) {
  const [dir, ...rest] = path.split('/');
  const file = rest.join('/');
  if (dir === 'pyodide' && file.endsWith('.whl')) return `https://cdn.jsdelivr.net/pyodide/v${ver('pyodide')}/full/${file}`;
  if (dir === 'pyodide') return npm('pyodide', file);
  if (dir === 'ort') return npm('onnxruntime-web', `dist/${file}`);
  if (dir === 'model') return `https://huggingface.co/n4ze3m/tiny-voca/resolve/${HF_REV}/${file}`;
  if (dir === 'espeak') return npm('@echogarden/espeak-ng-emscripten', file);
  if (dir === 'piper') return `https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/${file}`;
  if (dir === 'dizione') return `${RAW}/${dizioneAt}/public/voca/dizione/${file}`;
  if (path === 'model-si/model.onnx') return `${RAW}/${sinhalaAt}/Sinhala/tiny-voca-si.onnx`;
  if (path === 'model-si/meta.json') return `${RAW}/${sinhalaAt}/Sinhala/tiny-voca-si.txt`;
  throw new Error(`no source for ${path}`);
}

/** Which voice needs which folders. ort (onnxruntime) is shared. */
const PACKS = {
  en: ['ort', 'pyodide', 'model', 'dizione'],
  si: ['ort', 'espeak', 'model-si'],
  piper: ['ort', 'piper'],
};

const walk = dir => readdirSync(dir).flatMap(n => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const sha = buf => createHash('sha256').update(buf).digest('hex');
const SKIP = new Set(['dizione/LICENSE']);   // not loaded by the worker

const files = [];
for (const abs of walk(voca).sort()) {
  const path = relative(voca, abs).split('\\').join('/');
  if (SKIP.has(path) || path.endsWith('.DS_Store')) continue;
  const dir = path.split('/')[0];
  const packs = Object.keys(PACKS).filter(p => PACKS[p].includes(dir));
  if (!packs.length) continue;
  const buf = readFileSync(abs);
  const entry = { path, size: buf.length, sha256: sha(buf), packs };
  // numpy.json is written by setup-voca.mjs (it only names the wheel): ship it inline.
  if (path === 'pyodide/numpy.json') entry.text = buf.toString('utf8');
  else entry.url = urlFor(path);
  files.push(entry);
}

// Every remote copy must be byte-identical to what the app was tested with.
let bad = 0;
await Promise.all(files.filter(f => f.url).map(async f => {
  const res = await fetch(f.url);
  const got = res.ok ? sha(Buffer.from(await res.arrayBuffer())) : `HTTP ${res.status}`;
  if (got !== f.sha256) { bad++; console.error(`MISMATCH ${f.path}: ${f.url} -> ${got}`); }
}));
if (bad) process.exit(1);

const total = p => files.filter(f => f.packs.includes(p)).reduce((n, f) => n + f.size, 0);
writeFileSync(join(root, 'src', 'voca-manifest.json'), JSON.stringify({ files }, null, 1) + '\n');
for (const p of Object.keys(PACKS)) console.log(`${p}: ${(total(p) / 1e6).toFixed(1)} MB`);
console.log(`wrote src/voca-manifest.json (${files.length} files, all remote copies verified)`);
