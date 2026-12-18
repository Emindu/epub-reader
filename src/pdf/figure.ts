// A figure is never selectable by page number or annotation id over MCP.
// Only a reader-generated, single-use capability can retrieve its pixels.
let allowed:(book:string)=>boolean=()=>false;
let pending:{book:string;token:string;data:string;mimeType:string;expires:number}|undefined;
export function configureFigures(check:typeof allowed) {allowed=check;}
export function revokeFigure() {pending=undefined;}

export async function offerFigure(book:string,url:string,signal:AbortSignal) {
  if (!allowed(book)) throw Error('Enable Read Connect, current title and passage sharing first.');
  const {data,mimeType}=await prepareFigure(url);
  if (signal.aborted || !allowed(book)) throw Error('PDF or sharing permission changed.');
  const token=crypto.randomUUID();
  pending={token,book,data,mimeType,expires:Date.now()+300000};
  const clear=()=>{if(pending?.token===token)revokeFigure();};
  signal.addEventListener('abort',clear,{once:true});
  window.setTimeout(clear,300000);
  return token;
}

export async function prepareFigure(url:string){
  const img=new Image();
  img.src=url;
  await img.decode();
  let data=url.split(',')[1],mimeType='image/png';
  // Leave headroom for the local bridge's 512 KiB JSON envelope.
  for (let scale=1;data.length>460000 && scale>.15;scale*=.75) {
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale));
    canvas.height=Math.max(1,Math.round(img.height*scale));
    canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height);
    mimeType='image/jpeg';
    data=canvas.toDataURL(mimeType,.9).split(',')[1];
  }
  if (!data || data.length>460000) throw Error('Select a smaller area and try again.');
  return {data,mimeType};
}
export function takeFigure(token:string) {
  if (!pending || token!==pending.token || pending.expires<=Date.now() || !allowed(pending.book))
    throw Error('Figure unavailable. Copy a fresh Claude prompt for this area in Read.');
  const {data,mimeType}=pending;
  revokeFigure();
  return {data,mimeType};
}

export type CloudOffer=(book:string,url:string,signal:AbortSignal)=>Promise<string>;
export let cloudOffer:CloudOffer|undefined;
export function configureCloudOffer(offer:CloudOffer|undefined){cloudOffer=offer;}
