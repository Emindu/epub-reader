// Keep imported Markdown, heading IDs and text offsets intact for highlights,
// speech, the table of contents and existing saved scroll positions.
export function styleArticle(root:HTMLElement,author:string){
  root.classList.add('web-article');
  const heading=root.firstElementChild;
  if(!(heading instanceof HTMLHeadingElement)||heading.tagName!=='H1')return;
  heading.classList.add('article-headline');
  const meta=heading.nextElementSibling;
  let first=meta;
  if(meta?.matches('p')&&meta.querySelector('em a[href]')){
    meta.classList.add('article-byline');
    first=meta.nextElementSibling;
    // Some publishers include the byline again at the start of the body.
    const normalize=(s:string)=>s.replace(/\s+/g,' ').trim();
    if(first?.matches('p')&&author.trim()&&normalize(first.textContent||'')===normalize(author)&&
        !first.querySelector('a,img,video,audio,code')){
      first.classList.add('article-repeated-author');
      first=first.nextElementSibling;
    }
  }
  if(first?.matches('p')&&first.querySelector('img')&&!first.textContent?.trim()){
    first.classList.add('article-hero');
    first=first.nextElementSibling;
  }
  const words=(root.innerText.match(/\S+/gu)||[]).length;
  heading.dataset.readTime=Math.max(1,Math.ceil(words/225))+' min read';
  if(first?.matches('p')&&first.textContent?.trim())first.classList.add('article-lead');
}
