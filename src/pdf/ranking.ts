import {related} from './related';

// One worker per open Research dialog. Only the latest search can update the UI.
export function ranking(signal:AbortSignal){
  let worker:Worker|undefined;
  let pending:((scores?:number[])=>void)|undefined;
  let id=0;
  let disabled=false;
  function stop(){
    worker?.terminate();
    worker=undefined;
  }
  function cancel(){
    if(pending){
      stop();
      pending([]);
    }
  }
  signal.addEventListener('abort',()=>{cancel();stop();},{once:true});
  return {
    cancel,
    async score(texts:string[],query:string):Promise<number[]>{
      cancel();
      if(signal.aborted)return [];
      if(disabled)return related(texts,query);
      const request=++id;
      const scores=await new Promise<number[]|undefined>(resolve=>{
        const timer=setTimeout(()=>finish(),15000);
        function finish(result?:number[]){
          if(pending!==finish)return;
          clearTimeout(timer);
          pending=undefined;
          resolve(result);
        }
        pending=finish;
        try{
          worker??=new Worker(new URL('./ranking.worker.ts',import.meta.url),{type:'module'});
          worker.onmessage=({data})=>{
            if(data.id===request)finish(data.scores);
          };
          worker.onmessageerror=()=>finish();
          worker.onerror=event=>{event.preventDefault();finish();};
          worker.postMessage({id:request,texts,query});
        }catch{finish();}
      });
      if(signal.aborted||request!==id)return [];
      if(scores)return scores;
      // Worker blocked, unavailable or failed to start. Keep the reader usable.
      stop();
      disabled=true;
      return related(texts,query);
    }
  };
}
