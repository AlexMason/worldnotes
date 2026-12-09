// ─── Image lightbox (inline script) ──────────────────────────────────────────
// Emitted on every reader page AND in the editor shell: one implementation for
// both surfaces. A document-level click listener opens any engine-rendered
// image (`img.wn-image-img` — the reader's <img> and the editor's collapsed-line
// widget, whose clicks CM6 ignores) in a native modal <dialog>, scaled down to
// fit the viewport (never upscaled — see `.wn-lightbox-img` in core/styles.ts).
// Delegation survives live-reader article swaps and CM6 widget re-creation.
// The browser owns Escape (`cancel`), inertness and focus return; a click
// anywhere in the viewport-sized dialog closes it. The src is copied from an
// <img> the image plugin already gated with `isSafeImageUrl`. Without
// <dialog> support the image simply stays inline. Hand-written ES5 string
// (like SW_REGISTER_SCRIPT): bundler/tsx transforms must not be able to
// rewrite it.

export const LIGHTBOX_SCRIPT = `(function(){
if(!window.HTMLDialogElement)return;
var dlg=null,big=null;
document.addEventListener('click',function(e){
if(e.defaultPrevented||e.button!==0)return;
var t=e.target;
if(!t||!t.matches||!t.matches('img.wn-image-img')||t.closest('a'))return;
if(!dlg){
dlg=document.createElement('dialog');dlg.className='wn-lightbox';
dlg.setAttribute('aria-label','Image viewer');
big=document.createElement('img');big.className='wn-lightbox-img';
big.setAttribute('referrerpolicy','no-referrer');
dlg.appendChild(big);
dlg.addEventListener('click',function(){dlg.close()});
document.body.appendChild(dlg);
}
big.setAttribute('src',t.getAttribute('src')||'');big.setAttribute('alt',t.getAttribute('alt')||'');
if(!dlg.open)dlg.showModal();
});
})();`
