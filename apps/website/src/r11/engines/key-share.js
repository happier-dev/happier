// How a key is shared, drawn as flows: where the raw value lives, what it passes through, and what the other person ends
// up holding. One owner for this picture: Teams (#keys) and Credentials & secrets (#boundaries) pass their own modes.
// Each mode: { id ('brokered' | 'direct' | 'vault' sets the accent), label, tag, title, sub, flow, facts }.
// A flow item is either { link: 'words on the wire' } or a node { fig (icon/avatar HTML), title, sub, val, valKind, hub }.
// Styles: public/r11/styles/editorial.css (.tsh).
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const node = (n) => {
  const val = n.val
    ? n.valKind
      ? `<code class="tsh__val tsh__val--${n.valKind}">${esc(n.val)}</code>`
      : `<span class="tsh__val">${n.valHTML || ''}${esc(n.val)}</span>`
    : '';
  return `<li class="tsh__node${n.hub ? ' tsh__node--hub' : ''}">${n.fig}<span class="tsh__ntxt"><b>${esc(n.title)}</b><small>${esc(n.sub)}</small></span>${val}</li>`;
};
const link = (label) =>
  `<li class="tsh__link" aria-hidden="true"><i></i><span>${esc(label)}</span></li>`;

export function keyShareHTML({ modes, rule = '' }) {
  return `<div class="tsh" data-tsh data-count="${modes.length}">
    <div class="tsh__modes">
      ${modes
        .map(
          (
            m,
          ) => `<section class="tsh__mode ed-glass" data-mode="${esc(m.id)}" aria-label="${esc(m.label || m.title)}">
        <header class="tsh__mhead"><span class="tsh__tag">${esc(m.tag)}</span><b>${esc(m.title)}</b><small>${esc(m.sub)}</small></header>
        <ol class="tsh__flow">${m.flow.map((f) => (f.link ? link(f.link) : node(f))).join('')}</ol>
        <ul class="tsh__facts">${m.facts.map((t) => `<li>${CHECK}<span>${t}</span></li>`).join('')}</ul>
      </section>`,
        )
        .join('')}
    </div>
    ${rule ? `<p class="tsh__rule">${rule}</p>` : ''}
  </div>`;
}
