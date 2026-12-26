// src/contentKey.ts
var TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i;
var X_HOST = /^(x|twitter|mobile\.twitter)\.com$/;
function articleKey(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
    if (X_HOST.test(u.hostname)) {
      u.hostname = "x.com";
      u.search = "";
    }
    for (const name of [...u.searchParams.keys()]) {
      if (TRACKING_PARAM.test(name)) u.searchParams.delete(name);
    }
    u.searchParams.sort();
    let s = u.toString();
    if (u.pathname.length > 1 && s.endsWith("/") && !u.search) s = s.slice(0, -1);
    return `url:${s}`;
  } catch {
    return `url:${url.trim()}`;
  }
}

// src/background.js
var SYNC = "https://read-sync-82386277894.asia-south1.run.app";
var READ = "https://read-web-82386277894.asia-south1.run.app";
var KEY = "AIzaSyCEBLB_GWYS-qjsLW5GpM_vT5oRELznfbU";
var TOKENS = "https://securetoken.googleapis.com/v1/token";
var NotConnected = class extends Error {
};
var account = async () => (await chrome.storage.local.get("account")).account || null;
async function connect() {
  let [tab] = await chrome.tabs.query({ url: `${READ}/*` });
  const opened = !tab;
  if (opened) {
    tab = await chrome.tabs.create({ url: `${READ}/`, active: false });
    for (let i = 0; i < 100 && (await chrome.tabs.get(tab.id)).status !== "complete"; i++) await new Promise((r) => setTimeout(r, 200));
  }
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      try {
        return JSON.parse(localStorage.getItem("read.sync.auth"));
      } catch {
        return null;
      }
    }
  });
  if (!result?.refreshToken || !result.uid) {
    await chrome.tabs.update(tab.id, { active: true });
    throw new NotConnected("Sign in to Read in this tab, under Settings > Sync. Then go back to your story and click the button again.");
  }
  if (opened) await chrome.tabs.remove(tab.id);
  await chrome.storage.session.remove("token");
  await chrome.storage.local.set({ account: { uid: result.uid, email: result.email, refreshToken: result.refreshToken } });
}
async function disconnect() {
  await chrome.storage.local.remove("account");
  await chrome.storage.session.remove("token");
}
async function idToken() {
  const who = await account();
  if (!who) throw new NotConnected("Connect this button to your Read account first.");
  const { token } = await chrome.storage.session.get("token");
  if (token?.uid === who.uid && token.expiresAt - Date.now() > 6e4) return token.id;
  const res = await fetch(`${TOKENS}?key=${encodeURIComponent(KEY)}`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: who.refreshToken })
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 400) {
    await disconnect();
    throw new NotConnected("Your Read sign-in has expired. Connect again.");
  }
  if (!res.ok) throw Error(`Read sign-in did not answer (${res.status}). Try again in a minute.`);
  await chrome.storage.local.set({ account: { ...who, refreshToken: json.refresh_token || who.refreshToken } });
  await chrome.storage.session.set({ token: { uid: who.uid, id: json.id_token, expiresAt: Date.now() + Number(json.expires_in) * 1e3 } });
  return json.id_token;
}
async function api(path, body) {
  const res = await fetch(SYNC + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${await idToken()}`, ...body && { "Content-Type": "application/json" } },
    body: body && JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(Error(json.error || `Read's server answered with an error (${res.status}).`), { status: res.status });
  return json;
}
var itemId = async (name) => Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name))),
  (b) => b.toString(16).padStart(2, "0")
).join("");
async function storeFile(book, bytes) {
  const up = await api("/v1/files/upload", { book, contentType: "application/octet-stream" });
  if (up.exists) {
    const { url } = await api(`/v1/files/download?book=${encodeURIComponent(book)}`);
    const old = await fetch(url);
    if (!old.ok) throw Error("Read has this story, but its copy could not be checked. Try again in a minute.");
    return (await old.arrayBuffer()).byteLength >= bytes.byteLength * 0.8;
  }
  const res = await fetch(up.url, { method: "PUT", headers: { "Content-Type": up.contentType }, body: bytes });
  if (!res.ok) throw Error(`The story could not be uploaded (${res.status}).`);
  return true;
}
async function smaller(blob) {
  if (blob.size <= 25e4 && /^image\/(jpeg|png)$/.test(blob.type)) return blob;
  const picture = await createImageBitmap(blob), scale = Math.min(1, 1e3 / picture.width);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
}
async function storePicture(src) {
  const up = await api("/v1/files/upload", { book: `picture:${src}`, contentType: "image/jpeg" });
  if (up.exists) return;
  const got = await fetch(src, { credentials: "omit", signal: AbortSignal.timeout(2e4) });
  if (!got.ok) throw Error(`picture ${got.status}`);
  const res = await fetch(up.url, { method: "PUT", headers: { "Content-Type": up.contentType }, body: await smaller(await got.blob()) });
  if (!res.ok) throw Error(`upload ${res.status}`);
}
async function storePictures(sources) {
  const waiting = sources.filter((src) => src.startsWith("https://miro.medium.com/") && src.length <= 590).slice(0, 60);
  let missing = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let src = waiting.shift(); src; src = waiting.shift()) {
      await storePicture(src).catch((error) => {
        missing++;
        console.warn("picture not stored", error);
      });
    }
  }));
  return missing;
}
async function save(story) {
  const bytes = new TextEncoder().encode(story.markdown);
  if (bytes.byteLength > 2 * 1024 * 1024) throw Error("This article is too long for the Kindle (over 2 MB of text).");
  let url = story.url;
  if (!await storeFile(articleKey(url), bytes)) {
    const full = new URL(url);
    full.searchParams.set("copy", "full");
    url = full.href;
    if (!await storeFile(articleKey(url), bytes)) throw Error("Read already has a different copy of this story. Remove it in Read, then try again.");
  }
  const key = articleKey(url);
  const missing = await storePictures(story.pictures || []);
  const queue = () => api("/v1/kindle", { action: "send", book: key });
  try {
    await queue();
    return { title: story.title, again: true, missing };
  } catch (error) {
    if (error.status !== 400) throw error;
  }
  const now = Date.now();
  const { results } = await api("/v1/sync", { items: [{
    id: await itemId(`book|*|${key}`),
    kind: "book",
    book: "*",
    key,
    updatedAt: now,
    data: { title: story.title, author: story.author, format: "md", sourceUrl: url, addedAt: now, cover: null }
  }] });
  if (results?.[0]?.status !== "ok") throw Error("Read changed this story at the same moment. Try again.");
  await queue();
  return { title: story.title, words: story.words, missing };
}
var running = /* @__PURE__ */ new Map();
async function badge(tabId, text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
  }
}
async function send(tabId) {
  await idToken();
  let story;
  try {
    [{ result: story }] = await chrome.scripting.executeScript({ target: { tabId }, files: ["capture.js"] });
  } catch {
    throw Error("Chrome does not let buttons read this page. Open an article first.");
  }
  if (!story || story.error) throw Error(story?.error || "This page could not be read.");
  await badge(tabId, "\u2026", "#8a6a3b");
  return save(story);
}
function sendOnce(tabId) {
  if (!running.has(tabId)) {
    running.set(tabId, send(tabId).then(async (done) => {
      await badge(tabId, "\u2713", "#3f7d4e");
      return { done };
    }).catch(async (error) => {
      await badge(tabId, error instanceof NotConnected ? "" : "!", "#b3402e");
      return {
        error: /Failed to fetch/.test(error.message) ? "Read could not be reached. Check your connection and try again." : error.message,
        connect: error instanceof NotConnected
      };
    }).finally(() => running.delete(tabId)));
  }
  return running.get(tabId);
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split("?")[0] !== chrome.runtime.getURL("popup.html")) return;
  const work = {
    account: async () => ({ email: (await account())?.email || null }),
    send: () => sendOnce(message.tabId),
    connect: async () => {
      await connect();
      return { ok: true };
    },
    disconnect: async () => {
      await disconnect();
      return { ok: true };
    }
  }[message.do];
  if (!work) return;
  work().then(reply, (error) => reply({ error: error.message, connect: error instanceof NotConnected }));
  return true;
});
