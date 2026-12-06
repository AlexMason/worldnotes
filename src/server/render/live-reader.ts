// ─── Reader live updates (inline script) ─────────────────────────────────────
// Emitted on reader article pages only. Follows the page's
// /api/page-events stream and, when another session saves it, swaps the
// article, breadcrumbs and title in place from a revalidating fetch of the
// same URL (scroll position kept). A move goes to the new address; a delete
// reloads (the 404 document). Without EventSource/fetch/DOMParser the page
// simply stays static, like before. Hand-written ES5 string (like
// SW_REGISTER_SCRIPT): bundler/tsx transforms must not be able to rewrite it.

const LIVE_READER_SOURCE = `function(slug,v){
if(!window.EventSource||!window.fetch||!window.DOMParser)return;
var es=new EventSource('/api/page-events?slug='+encodeURIComponent(slug));
var busy=false,again=false;
function pull(){
busy=true;
fetch(location.href.split('#')[0],{cache:'no-cache',credentials:'same-origin'})
.then(function(r){return r.ok?r.text():null})
.then(function(html){
if(!html)return;
var doc=new DOMParser().parseFromString(html,'text/html');
var a=document.querySelector('article.wn-article'),na=doc.querySelector('article.wn-article');
var c=document.querySelector('.wn-crumbs'),nc=doc.querySelector('.wn-crumbs');
if(!a||!na||!c||!nc)return;
a.replaceWith(na);c.replaceWith(nc);document.title=doc.title;
})
.catch(function(){})
.then(function(){busy=false;if(again){again=false;pull()}});
}
es.addEventListener('page',function(e){
var d;try{d=JSON.parse(e.data)}catch(_){return}
if(d.movedTo){es.close();location.replace('/'+d.movedTo.split('/').map(encodeURIComponent).join('/'));return}
if(d.version===null){es.close();location.reload();return}
if(d.version===v)return;
v=d.version;
if(busy){again=true;return}
pull();
});
}`

/** The inline script for a reader article page showing `slug` at `version`. */
export function liveReaderScript(slug: string, version: number): string {
  // `<` escaped: the JSON sits inside a <script> element.
  const arg = JSON.stringify(slug).replace(/</g, '\\u003c')
  return `(${LIVE_READER_SOURCE})(${arg},${version})`
}
