// Two calm moments of the app beside their words: a template from the Store that becomes your own copy, and what came in from Figma.
const SVG = (d, s = 14, w = 1.9) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  hashf: SVG('<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>', 13), check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 13, 2.4), x: SVG('<path d="M7 7l10 10M17 7L7 17"/>', 13, 2.2), warn: SVG('<path d="M12 4 21 19H3z"/><path d="M12 10v4M12 16.8v.2"/>'),
  figma: SVG('<path d="M9 3h3v6H9a3 3 0 0 1 0-6zM12 3h3a3 3 0 0 1 0 6h-3zM9 9h3v6H9a3 3 0 0 1 0-6zM12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0zM9 15h3v3a3 3 0 1 1-3-3z"/>', 16, 1.7),
};
const frame = (label, size, page) => `<div class="dz-frame dz-frame--desk"><p class="dz-frame__l">${I.hashf}<b>${label}</b><span class="tnum">${size}</span></p><div class="dz-frame__box">${page}</div></div>`;

/* Somebody else's docs starter: the listing, and the copy it opens. */
const docs = (hl = '<h4>Ship your docs in an afternoon</h4>') => `<div class="dd"><div class="dd-nav"><b class="dd-logo"><i></i>Kestrel</b><span>Docs</span><span>Guides</span><span>API</span><em>Search</em></div>
    <div class="dd-body"><div class="dd-side"><small>Getting started</small><span class="is-on">Introduction</span><span>Install</span><span>Quickstart</span><small>Guides</small><span>Theming</span><span>Deploy</span></div>
      <div class="dd-main"><small>Getting started</small>${hl}<p>Write pages in Markdown, keep them next to your code, and publish on every merge.</p><code>kestrel init my-docs</code>
        <div class="dd-cards"><div><b>Quickstart</b><p>Your first page in five minutes.</p></div><div><b>Theming</b><p>Your colours, type and logo.</p></div></div></div></div></div>`;
const MINE = 'Your copy. Click the headline to rename it.';
export const shareHTML = `<div class="dzp" data-dzp data-state="preview">
  <div class="aui dzp__card"><div class="dzp__thumb" aria-hidden="true"><div class="dz-frame__box">${docs()}</div></div>
    <div class="dzp__meta"><p class="dzp__t"><b>Docs starter</b><small>Design template · by @mira</small></p><p class="dzp__tags"><span class="dzp__lic">CC BY 4.0</span><span>4 frames · Desktop and phone</span></p></div>
    <button type="button" class="dz-btn dz-btn--solid dzp__use" data-dzp-use>Use in Happier</button></div>
  <div class="aui dz-win dzp__copy">
    <div class="dz-bar"><span class="dz-bar__id ed-reserve">${I.hashf}<span data-dzp-id><b>Docs starter</b><small>Preview · read-only</small></span><span class="ed-ghost" aria-hidden="true"><b>Docs starter</b><small>In your Works · editable copy</small></span></span></div>
    <div class="dz-canvas dzp__canvas"><div class="dz-board">${frame('Introduction · Desktop', '1440', docs('<h4 class="dzp__hl" data-dzp-hl aria-label="Headline">Ship your docs in an afternoon</h4>'))}</div></div>
    <p class="dzp__note ed-reserve" aria-live="polite"><span data-dzp-note>Open a listing to inspect it before you copy it.</span><span class="ed-ghost" aria-hidden="true">${MINE}</span></p>
  </div></div>`;

export function mountShare(host) {
  const root = host.querySelector('[data-dzp]'), $ = (s) => root.querySelector(s), use = $('[data-dzp-use]'), hl = $('[data-dzp-hl]');
  use.addEventListener('click', () => {
    root.dataset.state = 'copy'; use.disabled = true; use.innerHTML = `${I.check}In your Works`;
    $('[data-dzp-id]').innerHTML = '<b>Docs starter</b><small>In your Works · editable copy</small>'; $('[data-dzp-note]').textContent = MINE;
    hl.contentEditable = 'true'; hl.setAttribute('role', 'textbox'); hl.setAttribute('spellcheck', 'false');
  });
  hl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hl.blur(); } });
  hl.addEventListener('focus', () => { if (root.dataset.state !== 'copy') return; const r = document.createRange(), s = getSelection(); r.selectNodeContents(hl); s?.removeAllRanges(); s?.addRange(r); });
}

/* The receipt of an import: what came in, and the two things that did not. */
const mini = (kind) => `<span class="dz-mini dz-mini--${kind}" aria-hidden="true"><i></i><i></i><i></i></span>`;
export const importHTML = `<div class="aui dz-win dz-imp">
  <p class="dz-imp__h">${I.figma}<span><b>Imported checkout.json</b><small>Into northwind-web · Checkout</small></span><em class="dz-imp__ok">${I.check}Done</em></p>
  <ul class="dz-imp__frames"><li>${mini('cart')}<b>Cart</b><small>Desktop</small></li><li>${mini('pay')}<b>Payment</b><small>Desktop</small></li><li>${mini('done')}<b>Confirmation</b><small>Desktop</small></li><li class="is-phone">${mini('pay')}<b>Payment</b><small>Phone</small></li></ul>
  <dl class="dz-imp__facts"><div><dt class="tnum">6</dt><dd>frames</dd></div><div><dt class="tnum">184</dt><dd>layers</dd></div><div><dt class="tnum">12</dt><dd>text styles</dd></div><div><dt class="tnum">9</dt><dd>images</dd></div></dl>
  <div class="dz-imp__diag"><p><span class="dz-imp__k">${I.warn}Approximated</span><span>Corner smoothing on 4 layers and one blend mode, drawn as plain CSS.</span></p><p><span class="dz-imp__k">${I.x}Left out</span><span>2 image fills that link outside the file. Add them to bring them in.</span></p></div>
</div>`;
