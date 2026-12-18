import {createWorker,OEM} from 'tesseract.js';
import worker from 'tesseract.js/dist/worker.min.js?url';
import core from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import language from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import type {Sheet} from './flow';

export async function recognize(doc:PDFDocumentProxy,page:number,progress:(s:string)=>void,signal:AbortSignal):Promise<Sheet> {
  const pdf=await doc.getPage(page);
  const base=pdf.getViewport({scale:1});
  const view=pdf.getViewport({scale:Math.min(3,2400/Math.max(base.width,base.height))});
  const canvas=document.createElement('canvas');
  canvas.width=view.width;canvas.height=view.height;
  await pdf.render({canvas,viewport:view}).promise;
  progress('Loading offline English OCR…');
  const langPath=new URL('.',new URL(language,location.href)).href;
  signal.throwIfAborted();
  const path=new URL(core,location.href);
  path.search='';
  const engine=await createWorker('eng',OEM.LSTM_ONLY,{langPath,
    workerPath:new URL(worker,location.href).href,corePath:path.href,cacheMethod:'none',workerBlobURL:false,
    logger:e=>{if(e.status==='recognizing text')progress('Recognizing · '+Math.round(e.progress*100)+'%');},
    errorHandler:()=>progress('Unable to initialize OCR.'),
  });
  const cancel=()=>void engine.terminate();
  signal.addEventListener('abort',cancel,{once:true});
  try {
    signal.throwIfAborted();
    const {data}=await engine.recognize(canvas,{}, {blocks:true,text:true});
    const rows:Sheet['rows']=[];
    for(const block of data.blocks||[]) for(const paragraph of block.paragraphs) for(const line of paragraph.lines) {
      const {x0,y0,x1,y1}=line.bbox;
      if (line.text.trim()) rows.push({y:y1,cells:[{text:line.text.trim(),x:x0,end:x1,size:y1-y0,y:y1}]});
    }
    if (!rows.length) throw Error('No English text detected. Try a clearer scan.');
    return {rows,width:canvas.width,height:canvas.height};
  } finally {
    signal.removeEventListener('abort',cancel);
    await engine.terminate();
  }
}
