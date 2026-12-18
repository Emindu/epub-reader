/// <reference types="vite/client" />

declare module '*?url' {
  const src: string;
  export default src;
}

interface ImportMetaEnv {
  readonly VITE_SYNC_URL?: string;
  readonly VITE_FIREBASE_API_KEY?: string;
  /** "1": `tauri dev` downloads the voice files like a release build instead of using public/voca/. */
  readonly VITE_VOCA_DOWNLOAD?: string;
}

declare module '*.wasm?no-inline&url' {
  const src: string;
  export default src;
}
