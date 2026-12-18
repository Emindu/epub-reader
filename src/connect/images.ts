// Imported articles sometimes contain an image address as ordinary visible
// text. Match the path, not a query value on an otherwise useful link.
function imageAddress(path:string) {
  return /^https?:\/\/(?:[\w-]+\.)*(?:substackcdn\.com|substack\.com)\/image\/(?:fetch|upload)\//i.test(path)
    || /\.(?:avif|gif|jpe?g|png|svg|webp|bmp|tiff?)$/i.test(path.split(/[?#]/,1)[0]);
}

export function cleanImageLinks(text:string,keepOffsets=false) {
  // Resolve the whole Markdown wrapper before viewport filtering can split it.
  // Pad removed characters when the caller needs offsets into a live text node.
  const blank=(n:number)=>keepOffsets?' '.repeat(n):'';
  return text.replace(/!?\[([^\[\]]*)\]\s*\(\s*(https?:\/\/[^\s<>"'()\[\]]+)?\s*\)/gi,(raw,label:string,url?:string)=>{
    if (url ? !imageAddress(url) : label.trim()) return raw;
    const start=raw.indexOf('[')+1;
    return blank(start)+(label.trim()?label:blank(label.length))+blank(raw.length-start-label.length);
  }).replace(/https?:\/\/[^\s<>"'()\[\]]+/gi, raw=>{
    const address = raw.replace(/[.,;:!?]+$/, '');
    if (!imageAddress(address)) return raw;
    return blank(address.length)+raw.slice(address.length);
  });
}

export function imageDescription(image:Element) {
  const alt = cleanImageLinks(image.getAttribute('alt') || '').trim();
  return alt ? '[Image: '+alt+']' : '';
}

// Work on a detached fragment so extraction cannot change the reader or its selection.
export function fragmentText(copy:DocumentFragment) {
  copy.querySelectorAll('script,style,[hidden],[data-not-text]').forEach(n=>n.remove());
  copy.querySelectorAll('img').forEach(n=>n.replaceWith(imageDescription(n)));
  copy.querySelectorAll('p,div,li,br,h1,h2,h3,h4,h5,h6,tr,pre,blockquote,figure,figcaption').forEach(n=>n.after('\n'));
  return cleanImageLinks(copy.textContent || '').replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n\n').trim();
}

export function documentText(root:HTMLElement) {
  // Keep rendered whitespace and visibility rules for scrolling documents.
  // Include descriptions separately without mutating the live layout.
  const descriptions = [...root.querySelectorAll('img[alt]')]
    .filter(img=>img.getClientRects().length && getComputedStyle(img).visibility==='visible'
      && !img.closest('[hidden],[data-not-text]'))
    .map(imageDescription).filter(Boolean);
  return [cleanImageLinks(root.innerText),...descriptions].join('\n\n');
}
