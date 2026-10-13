// Shared HTML whitelist used by the WYSIWYG editor and the Shopify sync path.
export const ALLOWED_TAGS=Object.freeze(['p','br','strong','em','u','ul','ol','li','h2','h3','a']);
const VOID_TAGS=new Set(['br']);
const RENAME=new Map([['b','strong'],['i','em'],['div','p'],['h1','h2'],['h4','h3'],['h5','h3'],['h6','h3'],['strike','em'],['s','em']]);
const UNWRAP=new Set(['span','font','section','article','header','footer','main','tbody','table','tr','td','th','blockquote','pre','code','small','big','center','label','figure','figcaption']);
const DROP_WITH_CONTENT=/<(script|style|iframe|object|embed|noscript|svg|math|template)\b[\s\S]*?<\/\1\s*>/gi;
const BLOCK_TAGS=new Set(['p','h2','h3','ul','ol','li']);
const SAFE_HREF=/^(https?:|mailto:|tel:|#|\/)/i;
const ENTITIES={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};

export function escapeHtml(value) {return String(value??'').replace(/[&<>"']/g,ch=>ENTITIES[ch]);}
export function escapeToHtml(text) {
 const blocks=String(text??'').split(/\n{2,}/).map(block=>block.trim()).filter(Boolean);
 if(!blocks.length)return '';
 return blocks.map(block=>`<p>${escapeHtml(block).replace(/\n/g,'<br>')}</p>`).join('');
}
export function htmlToPlainText(html) {
 return String(html??'').replace(DROP_WITH_CONTENT,'').replace(/<\/(p|h2|h3|li|ul|ol)\s*>/gi,'\n').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'')
  .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"').replace(/&#39;/gi,"'")
  .replace(/\n{3,}/g,'\n\n').trim();
}

function sanitizeAnchor(attrs) {
 const href=/href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
 const url=(href?.[2]??href?.[3]??href?.[4]??'').trim();
 if(!url||!SAFE_HREF.test(url))return '';
 const title=/title\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
 return `href="${escapeHtml(url)}"${title?` title="${escapeHtml(title[2]??title[3]??'')}"`:''} rel="noopener" target="_blank"`;
}

// Keeps only the whitelist, rewrites legacy tags and balances the remaining stack.
export function sanitizeRichHtml(input) {
 const source=String(input??'').replace(DROP_WITH_CONTENT,'').replace(/<!--[\s\S]*?-->/g,'');
 const open=[];const out=[];let index=0;
 const pattern=/<\/?\s*([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;let match;
 while((match=pattern.exec(source))) {
  out.push(escapeHtml(source.slice(index,match.index)).replace(/&amp;(#?\w+);/g,'&$1;'));
  index=pattern.lastIndex;
  const closing=match[0].startsWith('</');
  const name=RENAME.get(match[1].toLowerCase())??match[1].toLowerCase();
  if(UNWRAP.has(name)||!ALLOWED_TAGS.includes(name))continue;
  if(VOID_TAGS.has(name)) {if(!closing)out.push('<br>');continue;}
  if(closing) {
   const depth=open.lastIndexOf(name);
   if(depth<0)continue;
   while(open.length>depth)out.push(`</${open.pop()}>`);
   continue;
  }
  if(name==='a') {
   const anchor=sanitizeAnchor(match[2]);
   if(!anchor)continue;
   open.push(name);out.push(`<a ${anchor}>`);continue;
  }
  if(name==='li'&&open[open.length-1]==='li')out.push(`</${open.pop()}>`);
  if(BLOCK_TAGS.has(name))while(open.length&&(open[open.length-1]==='p'||(name!=='li'&&open[open.length-1]==='li')))out.push(`</${open.pop()}>`);
  open.push(name);
  out.push(`<${name}>`);
 }
 out.push(escapeHtml(source.slice(index)).replace(/&amp;(#?\w+);/g,'&$1;'));
 while(open.length)out.push(`</${open.pop()}>`);
 return out.join('').replace(/<p>\s*<\/p>/g,'').trim();
}
