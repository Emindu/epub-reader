import {related,type Kernel} from './related';
import url from './ranking.wasm?no-inline&url';

async function load():Promise<Kernel|undefined>{
  if(typeof WebAssembly==='undefined')return;
  const response=await fetch(url);
  if(!response.ok)return;
  const {instance}=await WebAssembly.instantiate(await response.arrayBuffer());
  return instance.exports as unknown as Kernel;
}
const ready=load().catch(()=>undefined);
let failed=false;
self.onmessage=async({data:{id,texts,query}}:MessageEvent<{id:number;texts:string[];query:string}>)=>{
  const kernel=await ready;
  if(kernel&&!failed){
    try{
      self.postMessage({id,scores:related(texts,query,kernel),engine:'wasm'});
      return;
    }catch{failed=true;}
  }
  self.postMessage({id,scores:related(texts,query),engine:'js'});
};
