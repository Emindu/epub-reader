import { cleanImageLinks, imageDescription } from './images';

// Inspect only the active page without moving the reader or audio cursor.
export function passage({root,x,y,bounds}:{root:HTMLElement;x:number;y:number;bounds:DOMRect}, scope:'page'|'selection') {
  const doc = root.ownerDocument;
  const limit = 8000;
  if (scope==='selection') {
    const sel = doc.getSelection();
    const value = sel && !sel.isCollapsed && root.contains(sel.anchorNode) && root.contains(sel.focusNode)
      ? cleanImageLinks(sel.toString()).trim() : '';
    return {text:value.slice(0,limit),truncated:value.length>limit};
  }
  const result:string[] = [];
  let length = 0;
  const visible = (r:DOMRect) => r.width > 0 && r.height > 0 &&
    x+r.right > bounds.left && x+r.left < bounds.right && y+r.bottom > bounds.top && y+r.top < bounds.bottom;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(root,NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n && length <= limit; n = walker.nextNode()) {
    if (n.nodeType===Node.ELEMENT_NODE) {
      const element = n as Element;
      if (element.localName==='img' && !element.closest('[hidden],[data-not-text]') &&
          visible(element.getBoundingClientRect()) && getComputedStyle(element).visibility==='visible') {
        const alt=imageDescription(element);
        if (alt) { result.push(alt); length+=alt.length+1; }
      }
      continue;
    }
    const value = n.textContent || '';
    if (!value.trim() || n.parentElement?.closest('script,style,[hidden],[data-not-text]')) continue;
    range.selectNodeContents(n);
    if (!visible(range.getBoundingClientRect()) || !n.parentElement ||
        getComputedStyle(n.parentElement).visibility!=='visible') continue;
    // Long plain-text paragraphs may span hundreds of screens. Skip entire
    // offscreen runs before asking the layout engine about individual words.
    let checkedTo=0, onScreen=true;
    // A paragraph may span several EPUB columns. Test its individual runs.
    const masked=cleanImageLinks(value,true);
    for (const match of masked.matchAll(/\S+/g)) {
      if (value.length>2000 && match.index!>=checkedTo) {
        checkedTo=Math.min(match.index!+800,value.length);
        while (checkedTo<value.length && !/\s/.test(value[checkedTo])) checkedTo++;
        range.setStart(n,match.index!);
        range.setEnd(n,checkedTo);
        onScreen=[...range.getClientRects()].some(visible);
      }
      if (!onScreen) continue;
      const word=match[0];
      range.setStart(n,match.index!);
      range.setEnd(n,match.index!+match[0].length);
      if (![...range.getClientRects()].some(visible)) continue;
      result.push(word);
      length += word.length + 1;
      if (length > limit) break;
    }
  }
  const content = cleanImageLinks(result.join(' ')).trim();
  return { text:content.slice(0,limit), truncated:content.length>limit };
}
