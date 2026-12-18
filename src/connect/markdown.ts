import {marked} from 'marked';

export function checkedMarkdown(input:string) {
  const content = marked.parse(input,{async:false});
  const template = document.createElement('template');
  template.innerHTML = content;
  for (const node of template.content.querySelectorAll('*')) {
    if (!/^(H[1-6]|P|STRONG|EM|DEL|BLOCKQUOTE|PRE|CODE|UL|OL|LI|A|HR|BR|TABLE|THEAD|TBODY|TR|TH|TD|INPUT)$/.test(node.tagName))
      throw new Error('Send Markdown without HTML, images or embedded media.');
    for (const attr of node.attributes) {
      const ok = (node.tagName==='A' && (attr.name==='title' || (attr.name==='href' && /^https?:\/\//i.test(attr.value)))) ||
        (node.tagName==='CODE' && attr.name==='class' && /^language-[\w+-]+$/.test(attr.value)) ||
        (node.tagName==='OL' && attr.name==='start') ||
        (['TD','TH'].includes(node.tagName) && attr.name==='align') ||
        (node.tagName==='INPUT' && ['type','disabled','checked'].includes(attr.name) && node.getAttribute('type')==='checkbox' && node.hasAttribute('disabled'));
      if (!ok) throw new Error('Unsupported Markdown attribute or link. Use HTTP or HTTPS links only.');
    }
  }
  return input;
}
