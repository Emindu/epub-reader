import JSZip from 'jszip';
import {readFile,writeFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const zip=new JSZip();
for(const file of ['main.lua','_meta.lua','readsync_state.lua','readsync_highlights.lua','readsync_download.lua','google.pem']){
  const path='readsync.koplugin/'+file;
  zip.file(path,await readFile(new URL('koreader/'+path,root)),{createFolders:false,date:new Date('2026-01-01T00:00:00Z')});
}
await writeFile(new URL('web/public/readsync.zip',root),await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
