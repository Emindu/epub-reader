// Developer-only. Normal Vite builds use the bundled, dependency-free module.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const path=ext=>fileURLToPath(new URL('../src/pdf/ranking.'+ext,import.meta.url));
execFileSync('rustc',['--edition=2021','--target','wasm32-unknown-unknown','--crate-type','cdylib',
  '-O','-C','panic=abort','-C','strip=symbols','-C','link-arg=--export=__heap_base',
  path('rs'),'-o',path('wasm')],{stdio:'inherit'});
const bytes=readFileSync(path('wasm'));
const instance=new WebAssembly.Instance(new WebAssembly.Module(bytes));
for(const key of ['step','memory','__heap_base']){
  if(!instance.exports[key])throw Error('Missing export '+key);
}
console.log('Built ranking.wasm ('+bytes.length+' bytes)');
