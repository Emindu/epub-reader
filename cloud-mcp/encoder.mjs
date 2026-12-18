import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const assets={
  'model_quantized.onnx':'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
  'tokenizer.json':'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'tokenizer_config.json':'9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3'
};
async function verified(name){
  const bytes=await readFile(new URL('./model/'+name,import.meta.url));
  if(createHash('sha256').update(bytes).digest('hex')!==assets[name])throw Error('Unexpected model checksum');
  return bytes;
}
async function load(){
  const [{Tokenizer},ort]=await Promise.all([import('@huggingface/tokenizers'),import('onnxruntime-node')]);
  const tokenizer=new Tokenizer(JSON.parse(await verified('tokenizer.json')),JSON.parse(await verified('tokenizer_config.json')));
  const session=await ort.InferenceSession.create(await verified('model_quantized.onnx'),{intraOpNumThreads:1,interOpNumThreads:1});
  return async texts=>{
    const ids=texts.map(t=>tokenizer.encode(t).ids.slice(0,256));
    const width=Math.max(...ids.map(row=>row.length));
    const dims=[ids.length,width],size=ids.length*width;
    const tokens=new BigInt64Array(size),mask=new BigInt64Array(size);
    ids.forEach((row,i)=>row.forEach((n,j)=>{
      tokens[i*width+j]=BigInt(n);mask[i*width+j]=1n;
    }));
    const tensor=data=>new ort.Tensor('int64',data,dims);
    const result=await session.run({input_ids:tensor(tokens),attention_mask:tensor(mask),token_type_ids:tensor(new BigInt64Array(size))});
    const hidden=result.last_hidden_state.data;
    // Masked mean pooling followed by symmetric int8 quantization.
    return ids.map((row,i)=>{
      const vector=new Float32Array(384);
      for(let j=0;j<row.length;j++)for(let k=0;k<384;k++)vector[k]+=hidden[(i*width+j)*384+k];
      return pack(vector);
    });
  };
}
export function pack(values){
  const peak=Math.max(...values.map(Math.abs))||1;
  return Buffer.from(Int8Array.from(values,x=>Math.round(127*x/peak))).toString('base64');
}
export function unit(encoded){
  const bytes=Buffer.from(encoded,'base64');
  const values=new Int8Array(bytes.buffer,bytes.byteOffset,bytes.length);
  const length=Math.hypot(...values)||1;
  return Float32Array.from(values,x=>x/length);
}
export function dot(a,b){
  let score=0;
  for(let i=0;i<a.length;i++)score+=a[i]*b[i];
  return score;
}
let encoder;
export async function embed(texts){
  encoder??=load().catch(e=>{encoder=undefined;throw e;});
  const run=await encoder,output=[];
  for(let i=0;i<texts.length;i+=8)output.push(...await run(texts.slice(i,i+8)));
  return output;
}
export async function checkEncoder(){
  const [a,b,c]=(await embed(['car','automobile','astronomy'])).map(unit);
  if(dot(a,b)<=dot(a,c))throw Error('Semantic check failed');
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  await checkEncoder();
  console.log('Verified MiniLM model and semantic ranking');
}
