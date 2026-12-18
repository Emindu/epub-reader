// Development/deployment setup only. Runtime inference never fetches weights.
import {mkdir,writeFile} from 'node:fs/promises';
import {checkEncoder} from './encoder.mjs';
const base='https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/';
const dir=new URL('./model/',import.meta.url);
await mkdir(dir,{recursive:true});
for(const path of ['onnx/model_quantized.onnx','tokenizer.json','tokenizer_config.json']){
  const response=await fetch(base+path);
  if(!response.ok)throw Error('Model download failed '+response.status);
  await writeFile(new URL(path.split('/').at(-1),dir),new Uint8Array(await response.arrayBuffer()));
}
await checkEncoder();
console.log('Verified MiniLM model and tokenizer');
