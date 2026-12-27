// Round 19 · Happier Design (/features/design).
// Product truth: .project/plans/2026-12-01-happier-design/PLAN.md (flows F1–F7: Studio and the Details pane mount one
// editor, revisions and restore, Account/Project/Work breakpoints with linked viewports, design.panel variants with
// Mix selected and Implement, Team sharing with presence, pinned comments and agent edit proposals, frozen public
// preview links, the five-source design system extraction saved to the Project as DESIGN.md + tokens.css, and the
// Figma REST JSON import with fidelity diagnostics), packages/plugins/design (manifest "Design", Expand to
// Studio, Open in Details, Implement, sources/figmaImport.ts diagnostic codes) and the approved labs under
// .happier/design-lab/design-{canvas-studio,session-flow,systems-soul,teams-collab}-1130/. Copy: R19 copy deck § 1.
// Every demo draws one fictional project (Northwind, a coffee roaster's site) so the page reads as one piece of work.
import { icon, mark, you, say, tools, row as auiRow, group as auiGroup, btn as auiBtn, seg as auiSeg } from '../engines/aui.js';
import { storeKindHref } from '../storeKinds.ts';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  pointer: SVG('<path d="M5 3.5 19 11l-6.2 1.8L10 19z"/>', 15),
  hand: SVG(
    '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5M14 10.5V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-.6a5 5 0 0 1-4.1-2.2L4 14.5a1.4 1.4 0 0 1 2.2-1.7L8 14.5"/>',
    15,
  ),
  frame: SVG('<path d="M7 3v18M17 3v18M3 7h18M3 17h18"/>', 15),
  text: SVG('<path d="M5 6V4.5h14V6M12 4.5V20M9 20h6"/>', 15),
  comment: SVG('<path d="M5 5h14v10H10l-5 4z"/>', 15),
  pen: SVG('<path d="M4 20h4L19 9l-4-4L4 16z"/>', 15),
  layers: SVG(
    '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/>',
    14,
  ),
  hashf: SVG('<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>', 13),
  comp: SVG(
    '<path d="M12 3.5 15.5 7 12 10.5 8.5 7zM12 13.5l3.5 3.5-3.5 3.5L8.5 17zM7 8.5l3.5 3.5L7 15.5 3.5 12zM17 8.5l3.5 3.5-3.5 3.5-3.5-3.5z"/>',
    12,
  ),
  textL: SVG('<path d="M6 6V4.5h12V6M12 4.5V20"/>', 12),
  chevD: SVG('<path d="m6 9.5 6 6 6-6"/>', 12, 2),
  chevR: SVG('<path d="m9.5 6 6 6-6 6"/>', 12, 2),
  link: SVG(
    '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    13,
  ),
  laptop: SVG(
    '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2.5 19h19"/>',
    14,
  ),
  phone: SVG(
    '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/>',
    14,
  ),
  tablet: SVG(
    '<rect x="5" y="3" width="14" height="18" rx="2.2"/><path d="M11 18h2"/>',
    14,
  ),
  share: SVG(
    '<circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4"/>',
    14,
  ),
  hammer: SVG('<path d="m14 6 4 4M4 20l9-9M12 5l3-2 6 6-2 3z"/>', 14),
  mix: SVG(
    '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
    14,
  ),
  repo: SVG(
    '<path d="M6 3.5h11a1 1 0 0 1 1 1V18H7a2 2 0 0 0-2 2V5a1.5 1.5 0 0 1 1-1.5zM5 20a2 2 0 0 0 2 1h11v-3"/>',
    16,
  ),
  globe: SVG(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
    16,
  ),
  image: SVG(
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 9"/>',
    16,
  ),
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 13, 2.4),
  x: SVG('<path d="M7 7l10 10M17 7L7 17"/>', 13, 2.2),
  file: SVG('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', 14),
  history: SVG(
    '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6M12 8v4l3 2"/>',
    14,
  ),
  warn: SVG('<path d="M12 4 21 19H3z"/><path d="M12 10v4M12 16.8v.2"/>', 14),
  figma: SVG(
    '<path d="M9 3h3v6H9a3 3 0 0 1 0-6zM12 3h3a3 3 0 0 1 0 6h-3zM9 9h3v6H9a3 3 0 0 1 0-6zM12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0zM9 15h3v3a3 3 0 1 1-3-3z"/>',
    16,
    1.7,
  ),
  sun: SVG(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    13,
  ),
  moon: SVG('<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>', 13),
  code: SVG('<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5"/>', 14),
  copy: SVG(
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
    13,
  ),
  down: SVG('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', 13),
};

/* ── Northwind: the one fictional site every demo designs ─────────────────────────────────────────────────────────── */

/** Accent token values the demos switch between (1.1). */
const ACCENTS = [
  { id: 'terracotta', label: 'Terracotta', hex: '#C8553D' },
  { id: 'forest', label: 'Forest', hex: '#2F6B4F' },
  { id: 'harbor', label: 'Harbor', hex: '#2C5A8C' },
];
const PLANS = [
  {
    n: 'Taster',
    p: '$14',
    u: '/ bag',
    t: 'One bag, any roast.',
    b: 'Try a bag',
  },
  {
    n: 'Regular',
    p: '$26',
    u: '/ month',
    t: 'Two bags a month. Skip any week.',
    b: 'Choose Regular',
    pop: true,
  },
  {
    n: 'Office',
    p: '$79',
    u: '/ month',
    t: 'Six bags and a grinder on loan.',
    b: 'Talk to us',
  },
];
const HEROS = {
  center: 'Centered',
  split: 'Split',
  band: 'Bold band',
};

const nwNav = (vp) =>
  `<div class="nw-nav"><b class="nw-logo"><i></i>Northwind</b>${
    vp === 'phone'
      ? '<span class="nw-burger"><i></i><i></i></span>'
      : '<span>Coffee</span><span>Subscriptions</span><span>Journal</span><em>Sign in</em>'
  }</div>`;
const nwHero = (kind, vp) => {
  const words = `<h4>Fresh coffee, on your schedule</h4><p>Roasted on Monday, at your door by Thursday. Pause or skip any week.</p><span class="nw-btns"><em class="nw-btn">Start a subscription</em>${
    vp === 'phone' ? '' : '<em class="nw-btn nw-btn--ghost">See the beans</em>'
  }</span>`;
  if (kind === 'split')
    return `<div class="nw-hero nw-hero--split"><div class="nw-hero__w">${words}</div><div class="nw-bag" aria-hidden="true"><i></i></div></div>`;
  return `<div class="nw-hero nw-hero--${kind}">${words}</div>`;
};
const nwPlans = (kind) =>
  `<div class="nw-plans nw-plans--${kind}">${PLANS.map(
    (p) =>
      `<div class="nw-card${p.pop ? ' is-pop' : ''}"><small>${p.n}${p.pop ? '<i>Most popular</i>' : ''}</small><b>${p.p}<span>${p.u}</span></b><p>${p.t}</p><em class="nw-btn${p.pop ? '' : ' nw-btn--ghost'}">${p.b}</em></div>`,
  ).join('')}</div>`;
/** One rendering of the Northwind pricing page, as a frame on the canvas draws it. `vp` desk | phone. */
const nwPage = ({
  vp = 'desk',
  hero = 'center',
  plans = 'row',
  heroFirst = true,
} = {}) =>
  `<div class="nw nw--${vp}" data-hero="${hero}" data-plans="${plans}">${nwNav(vp)}${heroFirst ? nwHero(hero, vp) : ''}${nwPlans(plans)}</div>`;

/** A frame on the canvas: its label above, the page inside. */
const frame = ({
  vp = 'desk',
  label,
  size,
  page = nwPage({ vp }),
  cls = '',
  extra = '',
  attrs = '',
}) =>
  `<div class="dz-frame dz-frame--${vp}${cls ? ` ${cls}` : ''}"${attrs ? ` ${attrs}` : ''}>
    <p class="dz-frame__l">${vp === 'phone' ? I.phone : I.hashf}<b>${esc(label)}</b>${size ? `<span class="tnum">${esc(size)}</span>` : ''}</p>
    <div class="dz-frame__box">${page}${extra}</div>
  </div>`;

const faces = (list) =>
  `<span class="dz-faces">${list
    .map((f) =>
      f.agent
        ? `<i class="is-agent" title="${esc(f.title)}">${mark(f.agent, 12)}</i>`
        : `<i style="--c:${f.c}" title="${esc(f.title)}">${esc(f.i)}</i>`,
    )
    .join('')}</span>`;
const PEOPLE = {
  you: { i: 'Y', c: '#7a7cf0', title: 'You' },
  mika: { i: 'M', c: '#d9653b', title: 'Mika' },
  jules: { i: 'J', c: '#3f9c7a', title: 'Jules' },
  claude: { agent: 'claude', title: 'Claude' },
  codex: { agent: 'codex', title: 'Codex' },
};
const toolbar = `<div class="dz-tools" aria-hidden="true"><span class="is-on">${I.pointer}</span><span>${I.hand}</span><span>${I.frame}</span><span>${I.text}</span><span>${I.pen}</span><span>${I.comment}</span><b class="tnum">50%</b></div>`;
const cursor = (name, agent) =>
  `<span class="dz-cursor" aria-hidden="true">${I.pointer}<b>${agent ? mark(agent, 11) : ''}${esc(name)}</b></span>`;

/* ── Hero: Studio with the pricing page open at two linked widths ─────────────────────────────────────────────────── */

const layerRow = (depth, glyph, name, opts = {}) =>
  `<li class="dz-lr${opts.on ? ' is-on' : ''}" style="--d:${depth}">${opts.open === false ? I.chevR : opts.open ? I.chevD : '<i></i>'}${glyph}<span>${esc(name)}</span>${opts.dot ? '<em class="dz-lr__dot"></em>' : ''}</li>`;
const LAYERS = `<aside class="dz-rail dz-rail--layers" aria-hidden="true">
    <p class="dz-tabsm"><b>Layers</b><span>Comments 2</span></p>
    <p class="dz-cap">Pages</p>
    <ul class="dz-pages"><li class="is-on"><span>Pricing</span><small>2 frames</small></li><li><span>Checkout</span><small>3 frames</small></li><li><span>Components</span><small>14</small></li></ul>
    <p class="dz-cap">Layers</p>
    <ul class="dz-tree">
      ${layerRow(0, I.hashf, 'Pricing · Desktop', { open: true })}
      ${layerRow(1, I.comp, 'Nav', { open: false })}
      ${layerRow(1, I.layers, 'Hero', { open: false })}
      ${layerRow(1, I.layers, 'Plans', { open: true })}
      ${layerRow(2, I.comp, 'Taster card')}
      ${layerRow(2, I.comp, 'Regular card', { on: true, dot: true })}
      ${layerRow(2, I.comp, 'Office card')}
      ${layerRow(0, I.hashf, 'Pricing · Phone', { open: false })}
    </ul>
  </aside>`;
const tokRow = (name, value, sw) =>
  `<li><span>${sw ? `<i style="background:${sw}"></i>` : ''}<code>${esc(name)}</code></span><b class="tnum">${esc(value)}</b></li>`;
const INSPECTOR = `<aside class="dz-rail dz-rail--insp" aria-hidden="true">
    <p class="dz-sel">${I.comp}<span><b>Regular card</b><small>Plans · linked in 2 viewports</small></span></p>
    <p class="dz-seg3"><span>Styles</span><span class="is-on">Style</span><span>Code</span></p>
    <p class="dz-cap">Style</p>
    <ul class="dz-props"><li><span>Fill</span><b><i style="background:#fbe9e2"></i>accent.soft</b></li><li><span>Border</span><b><i style="background:#C8553D"></i>accent</b></li><li><span>Radius</span><b class="tnum">radius.card · 18</b></li><li><span>Padding</span><b class="tnum">space.4 · 28</b></li></ul>
    <p class="dz-cap">Project styles</p>
    <ul class="dz-toks">${tokRow('accent', '#C8553D', '#C8553D')}${tokRow('ink', '#221C18', '#221C18')}${tokRow('paper', '#FBF7F1', '#FBF7F1')}${tokRow('font.display', 'Newsreader')}</ul>
  </aside>`;
const HERO_STAGE = `<div class="dzh">
  <div class="aui dz-win dz-studio" role="img" aria-label="Happier Design Studio: the Northwind pricing page open at desktop and phone widths, with Layers on the left, the Regular card selected, and Claude editing it.">
    <div class="dz-bar" aria-hidden="true">
      <span class="dz-bar__id">${I.hashf}<b>Spring pricing</b><small>northwind-web · revision 12</small></span>
      ${faces([PEOPLE.you, PEOPLE.mika, PEOPLE.claude])}
      <span class="dz-btn">${I.share}Share</span>
      <span class="dz-btn dz-btn--solid">${I.hammer}Implement</span>
    </div>
    <div class="dz-body">
      ${LAYERS}
      <div class="dz-canvas" aria-hidden="true">
        <div class="dz-board">
          ${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440', cls: 'is-sel-pop', extra: cursor('Claude', 'claude') })}
          ${frame({ vp: 'phone', label: 'Phone', size: '390', cls: 'is-sel-pop' })}
        </div>
        ${toolbar}
      </div>
      ${INSPECTOR}
    </div>
  </div>
</div>`;

/* ── Try the canvas: select a layer, edit it through tokens, switch modes, pin a comment ──────────────────────────── */
// Product truth: DesignCanvasEditor (Select and Comment tools, the Layers rail, the Style inspector whose values are
// project tokens, light/dark token modes) and tokens/set (one token change re-renders every layer that uses it).
// The page sets one CSS custom property per token on the demo root; the Northwind rules read them with their defaults.

const PG_TOKENS = {
  font: { name: 'font.display', css: '--nw-h1-font', v: 'serif', opts: [{ v: 'serif', l: 'Newsreader', css: "'Newsreader', 'Iowan Old Style', Georgia, serif" }, { v: 'sans', l: 'Inter', css: 'var(--sans)' }] },
  h1: { name: 'type.display', css: '--nw-h1', v: 76, opts: [{ v: 60 }, { v: 76 }, { v: 92 }] },
  headc: { name: 'color.heading', css: '--nw-h1-c', v: 'ink', swatch: true, opts: [{ v: 'ink', l: 'ink', hex: 'var(--nw-ink)', css: 'var(--nw-ink)' }, { v: 'accent', l: 'accent', hex: 'var(--acc)', css: 'var(--acc)' }] },
  acc: { name: 'accent', css: '--acc', v: ACCENTS[0].hex, swatch: true, opts: ACCENTS.map((a) => ({ v: a.hex, l: a.label, hex: a.hex, css: a.hex })) },
  btnr: { name: 'radius.button', css: '--nw-btn-r', v: 999, opts: [{ v: 4 }, { v: 12 }, { v: 999, l: 'Full' }] },
  r: { name: 'radius.card', css: '--nw-r', v: 18, opts: [{ v: 6 }, { v: 18 }, { v: 32 }] },
  pad: { name: 'space.4', css: '--nw-pad', v: 28, opts: [{ v: 20 }, { v: 28 }, { v: 40 }] },
  gap: { name: 'space.grid', css: '--nw-gap', v: 24, opts: [{ v: 8 }, { v: 24 }, { v: 48 }] },
  page: { name: 'space.page', css: '--nw-page', v: 96, opts: [{ v: 48 }, { v: 96 }, { v: 160 }] },
};
/** The four layers the demo can select: where each sits, which tokens it uses, and how a press on the canvas finds it. */
const PG_LAYERS = [
  { id: 'headline', name: 'Headline', glyph: I.textL, path: 'Hero · Text', sel: '.nw-hero h4', props: [['Font', 'font'], ['Size', 'h1'], ['Color', 'headc']], used: { h1: 'the headline in both frames', font: 'every headline in both frames', headc: 'the headline in both frames' } },
  { id: 'button', name: 'Button', glyph: I.comp, path: 'Component · 4 instances per frame', sel: '.nw-btn:not(.nw-btn--ghost)', props: [['Fill', 'acc'], ['Radius', 'btnr']], used: { acc: 'buttons, badges and the card border in both frames', btnr: 'every button in both frames' } },
  { id: 'card', name: 'Regular card', glyph: I.comp, path: 'Plans · Card component', sel: '.nw-card.is-pop', props: [['Radius', 'r'], ['Padding', 'pad']], used: { r: 'all three cards in both frames', pad: 'all three cards in both frames' } },
  { id: 'plans', name: 'Plans', glyph: I.layers, path: 'Auto layout · 3 cards', sel: '.nw-plans', props: [['Gap', 'gap'], ['Edges', 'page']], used: { gap: 'the plans in both frames', page: 'the nav, hero and plans edges in both frames' } },
];
const PG_PICK = ['button', 'card', 'headline', 'plans'];
const PG_DRAFT = {
  headline: 'Can this fit on two lines on phones?',
  button: 'This should read as the main action.',
  card: 'Regular should stand out more than its badge does.',
  plans: 'Leave room for a fourth plan later.',
  frame: 'Check this against the brand guide.',
};
const optLabel = (t, o) => o.l ?? String(o.v);
/** Everything the note under the canvas can say. Each one is reserved under the live note, so the demo keeps its height. */
const PG_MSG = {
  select: 'Select a layer. Its values are your project’s shared styles.',
  comment: 'Comment tool: press any layer to pin a note to it.',
  dark: 'Dark mode: ink, paper and surface take their dark values. Every frame follows.',
  light: 'Light mode: the shared styles take their light values again.',
  layer: (l) => `${l.name}: ${l.props.map((p) => PG_TOKENS[p[1]].name).join(', ')}. Change a value to change the shared style.`,
  pinned: (name) => `Pinned to ${name}. Everyone on the design sees it on the canvas and in Comments.`,
  token: (key, o, rev) => {
    const t = PG_TOKENS[key];
    const layer = PG_LAYERS.find((l) => l.props.some((p) => p[1] === key));
    return `${t.name} is now ${optLabel(t, o)}. That changes ${layer.used[key]}. Saved as revision ${rev}.`;
  },
};
const PG_MSGS = [
  PG_MSG.select,
  PG_MSG.comment,
  PG_MSG.dark,
  PG_MSG.light,
  ...PG_LAYERS.map(PG_MSG.layer),
  ...[...PG_LAYERS.map((l) => l.name), 'Pricing'].map(PG_MSG.pinned),
  ...PG_LAYERS.flatMap((l) => l.props.flatMap(([, key]) => PG_TOKENS[key].opts.map((o) => PG_MSG.token(key, o, 99)))),
].map(esc);
/** The Project tokens list under the inspector: one row per token, its live value. */
const PG_TOKROWS = ['acc', 'h1', 'r', 'pad', 'gap'];
const pgOpts = (key) => {
  const t = PG_TOKENS[key];
  return `<div class="dz-opts${t.swatch ? ' dz-opts--sw' : ''}" role="radiogroup" aria-label="${esc(t.name)}">${t.opts
    .map(
      (o) =>
        `<button type="button" role="radio" aria-checked="${o.v === t.v}" data-dz-tok="${key}" data-v="${esc(o.v)}"${t.swatch ? ` aria-label="${esc(o.l)}"` : ''}>${t.swatch ? `<i style="background:${o.hex}"></i>` : `<span class="tnum">${esc(optLabel(t, o))}</span>`}</button>`,
    )
    .join('')}</div>`;
};
const pgProp = ([label, key]) => {
  const t = PG_TOKENS[key];
  const cur = t.opts.find((o) => o.v === t.v);
  return `<div class="dz-pr"><p class="dz-pr__h"><span>${esc(label)}</span><code>${esc(t.name)}</code><b class="tnum" data-dz-tok-v="${key}">${esc(optLabel(t, cur))}</b></p>${pgOpts(key)}</div>`;
};
const pgInsp = (l) =>
  `<div class="dz-pg__insp" data-dz-insp="${l.id}"${l.id === 'card' ? '' : ' hidden'}>
    <p class="dz-sel">${l.glyph}<span><b>${esc(l.name)}</b><small>${esc(l.path)}</small></span></p>
    ${l.props.map(pgProp).join('')}
  </div>`;
const pgTreeBtn = (depth, id, label, glyph) =>
  `<li style="--d:${depth}"><button type="button" role="radio" aria-checked="${id === 'card'}" data-dz-pick="${id}"><i></i>${glyph}<span>${esc(label)}</span></button></li>`;
const pgTreeRow = (depth, glyph, label, open) =>
  `<li style="--d:${depth}">${open === undefined ? '<i></i>' : open ? I.chevD : I.chevR}${glyph}<span>${esc(label)}</span></li>`;
const PG_HTML = `<div class="dz-pg" data-dz-pg data-tool="select" data-mode="light">
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-pg__win">
      <div class="dz-bar">
        <span class="dz-bar__id">${I.hashf}<b>Spring pricing</b><small>northwind-web · revision <span class="tnum" data-dz-pg-rev>12</span></small></span>
        <div class="ed-seg dz-pg__mode" role="radiogroup" aria-label="Style mode">
          <button type="button" role="radio" aria-checked="true" data-dz-mode="light">${I.sun}<span>Light</span></button>
          <button type="button" role="radio" aria-checked="false" data-dz-mode="dark">${I.moon}<span>Dark</span></button>
        </div>
      </div>
      <div class="dz-pg__body">
        <aside class="dz-rail dz-rail--layers dz-pg__layers">
          <p class="dz-tabsm" aria-hidden="true"><b>Layers</b><span>Comments <span class="tnum" data-dz-pg-count>2</span></span></p>
          <ul class="dz-tree" role="radiogroup" aria-label="Layers">
            ${pgTreeRow(0, I.hashf, 'Pricing · Desktop', true)}
            ${pgTreeRow(1, I.comp, 'Nav', false)}
            ${pgTreeRow(1, I.layers, 'Hero', true)}
            ${pgTreeBtn(2, 'headline', 'Headline', I.textL)}
            ${pgTreeBtn(2, 'button', 'Start a subscription', I.comp)}
            ${pgTreeBtn(1, 'plans', 'Plans', I.layers)}
            ${pgTreeRow(2, I.comp, 'Taster card')}
            ${pgTreeBtn(2, 'card', 'Regular card', I.comp)}
            ${pgTreeRow(2, I.comp, 'Office card')}
            ${pgTreeRow(0, I.hashf, 'Pricing · Phone', false)}
          </ul>
        </aside>
        <div class="dz-canvas dz-pg__canvas" data-dz-pg-canvas>
          <div class="dz-board" aria-hidden="true">
            ${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440' })}
            ${frame({ vp: 'phone', label: 'Phone', size: '390' })}
          </div>
          <div class="dz-tools dz-pg__tools" role="radiogroup" aria-label="Canvas tools">
            <button type="button" role="radio" aria-checked="true" data-dz-tool="select" aria-label="Select" title="Select  V">${I.pointer}</button>
            <button type="button" role="radio" aria-checked="false" data-dz-tool="comment" aria-label="Comment" title="Comment  C">${I.comment}</button>
            <b class="tnum" aria-hidden="true">50%</b>
          </div>
        </div>
        <aside class="dz-rail dz-rail--insp dz-pg__side">
          <div class="ed-seg dz-pg__chips" role="radiogroup" aria-label="Layer">
            ${['headline', 'button', 'card', 'plans'].map((id) => `<button type="button" role="radio" aria-checked="${id === 'card'}" data-dz-pick="${id}">${esc(PG_LAYERS.find((l) => l.id === id).name)}</button>`).join('')}
          </div>
          <p class="dz-seg3" aria-hidden="true"><span>Styles</span><span class="is-on">Style</span><span>Code</span></p>
          ${PG_LAYERS.map(pgInsp).join('')}
          <div class="dz-pg__toks" aria-hidden="true">
            <p class="dz-cap">Project styles</p>
            <ul class="dz-toks">${PG_TOKROWS.map((k) => `<li data-dz-tokrow="${k}"><span>${k === 'acc' ? `<i data-dz-tokrow-sw style="background:${ACCENTS[0].hex}"></i>` : ''}<code>${esc(PG_TOKENS[k].name)}</code></span><b class="tnum" data-dz-tokrow-v>${esc(PG_TOKENS[k].v)}</b></li>`).join('')}</ul>
          </div>
        </aside>
      </div>
    </div>
  </div>
  <p class="dz-note ed-reserve"><span aria-live="polite" data-dz-pg-say>${esc(PG_MSG.select)}</span>${reserveHTML(PG_MSGS)}</p>
</div>`;

function mountPlayground(sec) {
  const root = sec.querySelector('[data-dz-pg]');
  if (!root) return;
  const canvas = root.querySelector('[data-dz-pg-canvas]');
  const sayEl = root.querySelector('[data-dz-pg-say]');
  const countEl = root.querySelector('[data-dz-pg-count]');
  const revEl = root.querySelector('[data-dz-pg-rev]');
  const say = (t) => {
    if (sayEl) sayEl.textContent = t;
  };
  const radio = (list, on) => list.forEach((b) => b.setAttribute('aria-checked', String(b === on)));
  const val = {};
  for (const k of Object.keys(PG_TOKENS)) val[k] = PG_TOKENS[k].v;
  let rev = 12;
  let comments = 2;
  let draft = null;
  const pins = [];

  const select = (id) => {
    root.querySelectorAll('[data-dz-pick]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.dzPick === id)));
    root.querySelectorAll('[data-dz-insp]').forEach((p) => {
      p.hidden = p.dataset.dzInsp !== id;
    });
    const layer = PG_LAYERS.find((l) => l.id === id);
    root.querySelectorAll('[data-dz-tokrow]').forEach((r) => r.classList.toggle('is-on', layer.props.some((p) => p[1] === r.dataset.dzTokrow)));
    root.querySelectorAll('.is-pk').forEach((e) => e.classList.remove('is-pk'));
    root.querySelectorAll(`.dz-frame__box ${layer.sel}`).forEach((e, i, all) => {
      // A component selects one instance per frame: the first in each.
      if (id !== 'button' || !all[i - 1] || all[i - 1].closest('.dz-frame') !== e.closest('.dz-frame')) e.classList.add('is-pk');
    });
  };
  const setTok = (key, v) => {
    const t = PG_TOKENS[key];
    const o = t.opts.find((x) => String(x.v) === String(v));
    if (!o || String(val[key]) === String(o.v)) return;
    val[key] = o.v;
    root.style.setProperty(t.css, o.css ?? String(o.v));
    root.querySelectorAll(`[data-dz-tok="${key}"]`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(o.v))));
    root.querySelectorAll(`[data-dz-tok-v="${key}"]`).forEach((b) => {
      b.textContent = optLabel(t, o);
    });
    const row = root.querySelector(`[data-dz-tokrow="${key}"]`);
    if (row) {
      row.querySelector('[data-dz-tokrow-v]').textContent = String(o.v);
      const sw = row.querySelector('[data-dz-tokrow-sw]');
      if (sw) sw.style.background = o.hex;
    }
    rev += 1;
    if (revEl) revEl.textContent = String(rev);
    say(PG_MSG.token(key, o, rev));
  };
  const closeDraft = (keep) => {
    if (!draft) return;
    if (keep) {
      draft.pin.classList.remove('is-draft');
      draft.pin.textContent = String(comments + 1);
      comments += 1;
      if (countEl) countEl.textContent = String(comments);
      pins.push(draft.pin);
      if (pins.length > 3) pins.shift().remove();
      say(PG_MSG.pinned(draft.name));
    } else draft.pin.remove();
    draft.box.remove();
    draft = null;
  };
  const setTool = (tool) => {
    closeDraft(false);
    root.dataset.tool = tool;
    root.querySelectorAll('[data-dz-tool]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.dzTool === tool)));
    say(tool === 'comment' ? PG_MSG.comment : PG_MSG.select);
  };
  const hit = (target) => {
    for (const id of PG_PICK) {
      const l = PG_LAYERS.find((x) => x.id === id);
      const el = target.closest(l.sel);
      if (el) return { layer: l, el };
    }
    return null;
  };
  const openDraft = (ev, box) => {
    closeDraft(false);
    const found = hit(ev.target);
    const name = found ? found.layer.name : 'Pricing';
    const fr = box.getBoundingClientRect();
    const cr = canvas.getBoundingClientRect();
    const x = ((ev.clientX - fr.left) / fr.width) * 100;
    const y = ((ev.clientY - fr.top) / fr.height) * 100;
    const pin = document.createElement('span');
    pin.className = 'dz-cpin is-draft';
    pin.style.left = `${x}%`;
    pin.style.top = `${y}%`;
    pin.textContent = 'Y';
    box.append(pin);
    const card = document.createElement('div');
    card.className = 'dz-cdraft';
    const px = ev.clientX - cr.left;
    const flip = px > cr.width - 260;
    card.style.left = `${Math.max(8, flip ? px - 252 : px + 16)}px`;
    card.style.top = `${Math.min(Math.max(8, ev.clientY - cr.top - 20), cr.height - 168)}px`;
    card.innerHTML = `<p class="dz-cdraft__h"><i>Y</i><b>${esc(name)}</b><small>Pricing · ${box.closest('.dz-frame--phone') ? 'Phone' : 'Desktop'}</small></p>
      <label class="dz-sr" for="dz-cdraft-t">Comment</label><textarea id="dz-cdraft-t" rows="2">${esc(PG_DRAFT[found ? found.layer.id : 'frame'])}</textarea>
      <p class="dz-cdraft__acts"><button type="button" class="dz-btn" data-dz-c="cancel">Cancel</button><button type="button" class="dz-btn dz-btn--solid" data-dz-c="post">Post</button></p>`;
    canvas.append(card);
    draft = { pin, box: card, name };
    card.querySelector('[data-dz-c="post"]').addEventListener('click', () => closeDraft(true));
    card.querySelector('[data-dz-c="cancel"]').addEventListener('click', () => closeDraft(false));
    card.querySelector('textarea').focus({ preventScroll: true });
  };

  root.querySelectorAll('[data-dz-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      select(b.dataset.dzPick);
      const l = PG_LAYERS.find((x) => x.id === b.dataset.dzPick);
      say(PG_MSG.layer(l));
    }),
  );
  root.querySelectorAll('[data-dz-tok]').forEach((b) => b.addEventListener('click', () => setTok(b.dataset.dzTok, b.dataset.v)));
  root.querySelectorAll('[data-dz-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.dzTool)));
  const modes = [...root.querySelectorAll('[data-dz-mode]')];
  modes.forEach((b) =>
    b.addEventListener('click', () => {
      if (root.dataset.mode === b.dataset.dzMode) return;
      radio(modes, b);
      root.dataset.mode = b.dataset.dzMode;
      say(b.dataset.dzMode === 'dark' ? PG_MSG.dark : PG_MSG.light);
    }),
  );
  canvas.querySelectorAll('.dz-frame__box').forEach((box) => {
    box.addEventListener('click', (ev) => {
      if (root.dataset.tool === 'comment') {
        if (ev.target.closest('.dz-cpin')) return;
        openDraft(ev, box);
        return;
      }
      const found = hit(ev.target);
      if (found) {
        select(found.layer.id);
        say(PG_MSG.layer(found.layer));
      }
    });
    box.addEventListener('pointermove', (ev) => {
      const found = root.dataset.tool === 'select' ? hit(ev.target) : null;
      const prev = box.querySelector('.is-hv');
      if (prev && prev !== found?.el) prev.classList.remove('is-hv');
      if (found && !found.el.classList.contains('is-pk')) found.el.classList.add('is-hv');
    });
    box.addEventListener('pointerleave', () => box.querySelector('.is-hv')?.classList.remove('is-hv'));
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && draft) closeDraft(false);
  });
  select('card');
}

/* ── 1.1 One canvas: the same editor beside a session and in Studio ───────────────────────────────────────────────── */

const ONE_HTML = `<div class="dz-one" data-dz-one data-view="session" style="--acc:${ACCENTS[0].hex}">
  <div class="dz-ctl">
    <div class="ed-seg" role="radiogroup" aria-label="Where the editor is open">
      <button type="button" role="radio" aria-checked="true" data-dz-view="session">Beside a session</button>
      <button type="button" role="radio" aria-checked="false" data-dz-view="studio">In Studio</button>
    </div>
    <div class="dz-swatches" role="radiogroup" aria-label="Accent color">
      <span class="dz-swatches__l"><code>accent</code></span>
      ${ACCENTS.map((a, i) => `<button type="button" role="radio" aria-checked="${i === 0}" aria-label="${esc(a.label)}" data-dz-acc="${a.hex}" style="--sw:${a.hex}"><i></i></button>`).join('')}
    </div>
  </div>
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-one__win" aria-label="The Northwind pricing design (illustration)" role="img">
      <div class="dz-one__session" aria-hidden="true">
        <p class="dz-one__sh">${mark('claude', 15)}<b>Pricing polish</b><small>northwind-web</small></p>
        <div class="dz-one__feed">
          ${you('Make the Regular plan the obvious pick. Follow our brand rules.')}
          ${say('I raised Regular with the <code>accent</code> border and a badge. The design is open beside us, so tweak anything you like.')}
        </div>
      </div>
      <div class="dz-one__ed">
        <div class="dz-bar dz-one__bar" aria-hidden="true">
          <span class="dz-one__tabs"><b>${I.hashf}Pricing</b><span>PlanCard.tsx</span><span>localhost:3000</span></span>
          <span class="dz-bar__id dz-one__studio-id">${I.hashf}<b>Spring pricing</b><small>northwind-web</small></span>
          <span class="dz-rev" data-dz-rev>${I.history}<span>Revision <b class="tnum">12</b></span></span>
          <span class="dz-btn dz-one__expand">Expand to Studio</span>
        </div>
        <div class="dz-one__body">
          <div class="dz-one__layers" aria-hidden="true">${LAYERS}</div>
          <div class="dz-canvas dz-one__canvas" aria-hidden="true">
            <div class="dz-board">${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440', cls: 'is-sel-pop' })}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <p class="dz-note" aria-live="polite" data-dz-one-say>The same editor, beside the session that asked for the change.</p>
</div>`;

function mountOne(sec) {
  const root = sec.querySelector('[data-dz-one]');
  if (!root) return;
  const views = [...root.querySelectorAll('[data-dz-view]')];
  const accs = [...root.querySelectorAll('[data-dz-acc]')];
  const rev = root.querySelector('[data-dz-rev] b');
  const sayEl = root.querySelector('[data-dz-one-say]');
  let n = 12;
  const NOTE = {
    session: 'The same editor, beside the session that asked for the change.',
    studio: 'The same design in Studio, with Layers and room to work.',
  };
  const radio = (list, on) =>
    list.forEach((b) => b.setAttribute('aria-checked', String(b === on)));
  views.forEach((b) =>
    b.addEventListener('click', () => {
      radio(views, b);
      root.dataset.view = b.dataset.dzView;
      if (sayEl) sayEl.textContent = NOTE[b.dataset.dzView];
    }),
  );
  accs.forEach((b) =>
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-checked') === 'true') return;
      radio(accs, b);
      root.style.setProperty('--acc', b.dataset.dzAcc);
      n += 1;
      if (rev) rev.textContent = String(n);
      if (sayEl)
        sayEl.textContent = `Changed accent. Saved as revision ${n}; revision ${n - 1} is one Restore away.`;
    }),
  );
}

/* ── 1.2 Design system: sources in, one blend plan out, saved to the Project ───────────────────────────────────────── */

const SOURCES = [
  {
    id: 'repo',
    g: I.repo,
    t: 'Repo',
    s: 'northwind-web · tokens.css, tailwind.config.ts',
  },
  {
    id: 'site',
    g: I.globe,
    t: 'Website',
    s: 'northwind.coffee · Home, /subscriptions',
  },
  {
    id: 'shots',
    g: I.image,
    t: 'Screenshots',
    s: '3 images · the old checkout',
  },
];
const SW = [
  { from: 'repo', hex: '#C8553D', name: 'accent' },
  { from: 'repo', hex: '#221C18', name: 'ink' },
  { from: 'repo', hex: '#FBF7F1', name: 'paper' },
  { from: 'site', hex: '#F4DED4', name: 'accent.soft' },
  { from: 'shots', hex: '#8A9A7B', name: 'sage' },
];
const SYS_HTML = `<div class="dz-sys" data-dz-sys data-repo data-saved="false">
  <div class="aui dz-win dz-sys__win">
    <div class="dz-sys__h"><b>New design system</b><small>For the northwind-web project. Add sources, then check the blend before saving.</small></div>
    <div class="dz-sys__src" role="group" aria-label="Sources">
      ${SOURCES.map(
        (s, i) =>
          `<button type="button" class="dz-src" aria-pressed="${i === 0}" data-dz-src="${s.id}"><span class="dz-src__g">${s.g}</span><span class="dz-src__t"><b>${s.t}</b><small>${esc(s.s)}</small></span><span class="dz-src__on" aria-hidden="true">${I.check}</span></button>`,
      ).join('')}
    </div>
    <div class="dz-plan" aria-live="polite">
      <p class="dz-plan__h">Blend plan</p>
      <div class="dz-plan__row"><span>Colors</span><ul class="dz-sw">${SW.map(
        (c) =>
          `<li data-from="${c.from}"><i style="background:${c.hex}"></i><code>${c.name}</code></li>`,
      ).join('')}</ul></div>
      <div class="dz-plan__row"><span>Type</span><p><b data-from="repo">Inter for text</b><b data-from="site">Newsreader for headlines</b></p></div>
      <div class="dz-plan__row"><span>Space</span><p class="tnum"><b data-from="repo">4 · 8 · 12 · 16 · 28 · 56</b><b data-from="site">Cards round to 18</b></p></div>
      <div class="dz-plan__row"><span>Rules</span><p><b data-from="shots">One accent per screen. Generous room around prices.</b></p></div>
    </div>
    <div class="dz-sys__foot">
      <p class="dz-sys__ok"><span>${I.check}</span><span>Saved to this Project as a versioned design-system Artifact. Associated coding sessions use it when access allows.</span></p>
      <button type="button" class="dz-btn dz-btn--solid dz-sys__save" data-dz-save>Save to project</button>
    </div>
  </div>
</div>`;

function mountSys(sec) {
  const root = sec.querySelector('[data-dz-sys]');
  if (!root) return;
  const srcs = [...root.querySelectorAll('[data-dz-src]')];
  const save = root.querySelector('[data-dz-save]');
  const sync = () =>
    srcs.forEach((b) =>
      root.toggleAttribute(
        `data-${b.dataset.dzSrc}`,
        b.getAttribute('aria-pressed') === 'true',
      ),
    );
  srcs.forEach((b) =>
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      // The repo is the base; at least one source stays on.
      if (
        !on &&
        srcs.filter((x) => x.getAttribute('aria-pressed') === 'true').length ===
          1
      )
        return;
      b.setAttribute('aria-pressed', String(on));
      root.dataset.saved = 'false';
      sync();
    }),
  );
  save?.addEventListener('click', () => {
    root.dataset.saved = 'true';
  });
  sync();
}

/* ── 1.3 Linked viewports: one token change lands at every width ──────────────────────────────────────────────────── */

const SPACES = [
  { v: 32, l: '32' },
  { v: 56, l: '56' },
  { v: 88, l: '88' },
];
const VPS = [
  { id: 'desk', name: 'Desktop', size: '1440 × 900', g: I.laptop, on: true },
  { id: 'tab', name: 'Tablet', size: '834 × 1194', g: I.tablet, on: false },
  { id: 'phone', name: 'Phone', size: '390 × 844', g: I.phone, on: true },
];
const vpList = (ids) => {
  const names = VPS.filter((v) => ids.includes(v.id)).map((v) => `<b>${v.name}</b>`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};
/** Everything the note above the viewports can say, each reserved under the live note so nothing moves when it changes. */
const VP_MSG = {
  start: 'Change it once. Every width updates together.',
  last: 'One viewport stays open.',
  space: (v) => `space.section is ${v}. Every open width moved with it.`,
  opened: (v) => `${v.name} ${v.size.split(' ')[0]} opened beside the others. Same frame, same styles.`,
  closed: (v, rest) => `${v.name} closed. ${rest.map((x) => x.name).join(' and ')} still update together.`,
};
const VP_MSGS = [
  VP_MSG.start,
  VP_MSG.last,
  ...SPACES.map((s) => VP_MSG.space(s.v)),
  ...VPS.map(VP_MSG.opened),
  ...VPS.flatMap((v) => {
    const others = VPS.filter((x) => x !== v);
    return [others, ...others.map((x) => [x])].map((rest) => VP_MSG.closed(v, rest));
  }),
].map(esc);
const VP_HTML = `<div class="dz-vp" data-dz-vp style="--sp:56">
  <div class="dz-ctl">
    <div class="dz-ctl__tok"><code>space.section</code>
      <div class="ed-seg" role="radiogroup" aria-label="Section spacing">
        ${SPACES.map((s) => `<button type="button" role="radio" aria-checked="${s.v === 56}" data-dz-sp="${s.v}"><span class="tnum">${s.l}</span></button>`).join('')}
      </div>
    </div>
    <p class="dz-note dz-vp__note ed-reserve"><span aria-live="polite" data-dz-vp-say>${esc(VP_MSG.start)}</span>${reserveHTML(VP_MSGS)}</p>
  </div>
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-vp__win" aria-label="The Northwind pricing page open in linked viewports, with the list of viewports beside them.">
      <div class="dz-canvas dz-vp__canvas" aria-hidden="true">
        <div class="dz-board">
          ${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440 × 900', attrs: 'data-dz-vpf="desk" style="--a:1.6"' })}
          <span class="dz-link" aria-hidden="true">${I.link}</span>
          ${frame({ vp: 'tab', label: 'Tablet', size: '834 × 1194', page: nwPage({ vp: 'tab' }), attrs: 'data-dz-vpf="tab" style="--a:0.6985" hidden' })}
          ${frame({ vp: 'phone', label: 'Phone', size: '390 × 844', attrs: 'data-dz-vpf="phone" style="--a:0.5132"' })}
        </div>
      </div>
      <aside class="dz-rail dz-vp__side">
        <p class="dz-cap">Linked viewports</p>
        <ul class="dz-vps" aria-label="Linked viewports">
          ${VPS.map((v) => `<li><button type="button" aria-pressed="${v.on}" data-dz-vpt="${v.id}">${v.g}<span>${v.name}</span><b class="tnum">${v.size}</b></button></li>`).join('')}
        </ul>
        <p class="dz-vps__from">From the northwind-web project defaults</p>
        <p class="dz-cap">Agent checks</p>
        <ul class="dz-checks" aria-hidden="true">
          <li>${mark('claude', 13)}<span data-dz-vp-cap>Captured ${vpList(['desk', 'phone'])}</span></li>
          <li>${mark('claude', 13)}<span>Read computed styles for <b>Plans</b></span></li>
        </ul>
      </aside>
    </div>
  </div>
</div>`;

function mountVp(sec) {
  const root = sec.querySelector('[data-dz-vp]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-dz-sp]')];
  const toggles = [...root.querySelectorAll('[data-dz-vpt]')];
  const sayEl = root.querySelector('[data-dz-vp-say]');
  const capEl = root.querySelector('[data-dz-vp-cap]');
  const on = new Set(VPS.filter((v) => v.on).map((v) => v.id));
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      root.style.setProperty('--sp', b.dataset.dzSp);
      if (sayEl) sayEl.textContent = VP_MSG.space(b.dataset.dzSp);
    }),
  );
  toggles.forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.dzVpt;
      const v = VPS.find((x) => x.id === id);
      if (on.has(id)) {
        if (on.size === 1) {
          if (sayEl) sayEl.textContent = VP_MSG.last;
          return;
        }
        on.delete(id);
      } else on.add(id);
      b.setAttribute('aria-pressed', String(on.has(id)));
      root.querySelector(`[data-dz-vpf="${id}"]`).hidden = !on.has(id);
      root.dataset.desk = String(on.has('desk'));
      const ids = VPS.filter((x) => on.has(x.id)).map((x) => x.id);
      if (capEl) capEl.innerHTML = `Captured ${vpList(ids)}`;
      if (sayEl)
        sayEl.textContent = on.has(id) ? VP_MSG.opened(v) : VP_MSG.closed(v, VPS.filter((x) => on.has(x.id)));
    }),
  );
}

/* ── 1.4 Variants: pick parts from two directions, mix them, hand the result to a coding agent ────────────────────── */

const VARIANTS = [
  { id: 'center', n: 1, hero: 'center', plans: 'row' },
  { id: 'split', n: 2, hero: 'split', plans: 'list' },
  { id: 'band', n: 3, hero: 'band', plans: 'band' },
];
const PLAN_NAMES = { row: 'Cards', list: 'List', band: 'Filled cards' };
const MIX0 = { hero: 0, plans: 1 };
const mixSay = (h, p) =>
  h === p
    ? `Everything from #${VARIANTS[h].n} ${HEROS[VARIANTS[h].hero]}.`
    : `Header from #${VARIANTS[h].n} ${HEROS[VARIANTS[h].hero]}, plans from #${VARIANTS[p].n} ${HEROS[VARIANTS[p].hero]}.`;
const thumb = (v, i) => `<li class="dz-var" data-v="${i}">
    <div class="dz-var__frame nw nw--desk" data-hero="${v.hero}" data-plans="${v.plans}">
      <button type="button" class="dz-part dz-part--hero" aria-pressed="${MIX0.hero === i}" data-dz-part="hero" data-i="${i}" aria-label="Use the header from variant ${v.n}, ${HEROS[v.hero]}">${nwNav('desk')}${nwHero(v.hero, 'desk')}<span class="dz-part__tag" aria-hidden="true">Header</span></button>
      <button type="button" class="dz-part dz-part--plans" aria-pressed="${MIX0.plans === i}" data-dz-part="plans" data-i="${i}" aria-label="Use the plans from variant ${v.n}, ${PLAN_NAMES[v.plans]}">${nwPlans(v.plans)}<span class="dz-part__tag" aria-hidden="true">Plans</span></button>
    </div>
    <p class="dz-var__n"><span class="tnum">${v.n}</span>${HEROS[v.hero]}</p>
  </li>`;
const MIX_HTML = `<div class="dz-mix" data-dz-mix data-done="false">
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-mix__win">
      <div class="dz-mix__feed">
        ${you('The pricing page feels flat. Give me three directions that make Regular the obvious choice, using our brand rules.')}
        ${tools(
          [
            {
              g: 'search',
              name: 'Read',
              detail: 'PricingPage.tsx, PlanCard.tsx, tokens.css',
            },
            {
              g: 'sparkle',
              name: 'Design panel',
              detail: 'Claude, Codex and Gemini, one direction each',
            },
          ],
          { status: icon('circleCheck', 15) },
        )}
      </div>
      <div class="dz-mix__card">
        <p class="dz-mix__h">${I.layers}<b>Designed 3 variants</b><span>Pricing · Northwind design system</span><em>Pick a header and plans from any variant</em></p>
        <ol class="dz-vars">${VARIANTS.map(thumb).join('')}</ol>
        <div class="dz-mix__out">
          <div class="dz-mix__res">
            <p class="dz-mix__rl">${I.mix}<b>Mixed</b><span class="ed-reserve"><span data-dz-mix-say>${esc(mixSay(MIX0.hero, MIX0.plans))}</span>${reserveHTML(VARIANTS.flatMap((_, h) => VARIANTS.map((__, p) => esc(mixSay(h, p)))))}</span></p>
            <div class="dz-frame dz-frame--desk dz-mix__frame"><div class="dz-frame__box" data-dz-mix-page>${nwPage({ hero: VARIANTS[MIX0.hero].hero, plans: VARIANTS[MIX0.plans].plans })}</div></div>
          </div>
          <div class="dz-mix__go">
            <div class="dz-mix__ready">
              <p>Send the design system, structure and both viewports to your coding agent.</p>
              <button type="button" class="dz-btn dz-btn--solid" data-dz-impl>${I.hammer}Implement</button>
            </div>
            <div class="dz-mix__sent" aria-live="polite">
              <p class="dz-mix__sentl">${mark('claude', 14)}<b>Claude Code</b><span>Implementing</span></p>
              <ul>
                <li>${I.check}<span>CSS variables from <code>tokens.css</code></span></li>
                <li>${I.check}<span>Layout for Desktop 1440 and Phone 390</span></li>
                <li>${I.check}<span>Edits <code>PricingPage.tsx</code> and <code>PlanCard.tsx</code></span></li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>`;

function mountMix(sec) {
  const root = sec.querySelector('[data-dz-mix]');
  if (!root) return;
  const parts = [...root.querySelectorAll('[data-dz-part]')];
  const page = root.querySelector('[data-dz-mix-page]');
  const sayEl = root.querySelector('[data-dz-mix-say]');
  const impl = root.querySelector('[data-dz-impl]');
  const sel = { ...MIX0 };
  const render = () => {
    parts.forEach((b) =>
      b.setAttribute(
        'aria-pressed',
        String(sel[b.dataset.dzPart] === Number(b.dataset.i)),
      ),
    );
    if (page)
      page.innerHTML = nwPage({
        hero: VARIANTS[sel.hero].hero,
        plans: VARIANTS[sel.plans].plans,
      });
    if (sayEl) sayEl.textContent = mixSay(sel.hero, sel.plans);
    root.dataset.done = 'false';
  };
  parts.forEach((b) =>
    b.addEventListener('click', () => {
      sel[b.dataset.dzPart] = Number(b.dataset.i);
      render();
    }),
  );
  impl?.addEventListener('click', () => {
    root.dataset.done = 'true';
  });
}

/* ── Export: the selection or the frame as code that keeps its tokens ─────────────────────────────────────────────── */
// Product truth: artifacts/designExport.ts (code formats react-tailwind, react-inline, html-css, vue, svelte, svg; token
// formats css-tokens, tailwind-config, design-md, tokens-json) and the editor's Export / Code tab (format menu, Copy,
// Download; the selection or the whole frame, in the current mode and viewport).

const EXPORTS = [
  { id: 'react-tailwind', group: 'Code', name: 'React + Tailwind', file: 'RegularCard.tsx', code: `export function RegularCard() {
  return (
    <div className="grid gap-2.5 p-[var(--space-4)]
      rounded-[var(--radius-card)] bg-[var(--surface)]
      ring-2 ring-[var(--accent)]">
      <p className="font-semibold">Regular</p>
      <p className="text-5xl">$26</p>
      <a className="bg-[var(--accent)]
        rounded-[var(--radius-button)]">
        Choose Regular
      </a>
    </div>
  );
}` },
  { id: 'html-css', group: 'Code', name: 'HTML + CSS', file: 'regular-card.html', code: `<div class="regular-card">
  <p class="name">Regular</p>
  <p class="price">$26 <span>/ month</span></p>
  <a class="button">Choose Regular</a>
</div>
<style>
  .regular-card {
    padding: var(--space-4);
    border-radius: var(--radius-card);
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .button {
    background: var(--accent);
    border-radius: var(--radius-button);
  }
</style>` },
  { id: 'vue', group: 'Code', name: 'Vue', file: 'RegularCard.vue', code: `<template>
  <div class="regular-card">
    <p class="name">Regular</p>
    <p class="price">$26 <span>/ month</span></p>
    <a class="button">Choose Regular</a>
  </div>
</template>
<style scoped>
  .regular-card {
    padding: var(--space-4);
    border-radius: var(--radius-card);
  }
  .button { background: var(--accent); }
</style>` },
  { id: 'svelte', group: 'Code', name: 'Svelte', file: 'RegularCard.svelte', code: `<div class="regular-card">
  <p class="name">Regular</p>
  <p class="price">$26 <span>/ month</span></p>
  <a class="button">Choose Regular</a>
</div>
<style>
  .regular-card {
    padding: var(--space-4);
    border-radius: var(--radius-card);
  }
  .button { background: var(--accent); }
</style>` },
  { id: 'css-tokens', group: 'Design system', name: 'CSS variables', file: 'tokens.css', code: `:root {
  --accent: #C8553D;
  --ink: #221C18;
  --paper: #FBF7F1;
  --surface: #FFFFFF;
  --radius-card: 18px;
  --radius-button: 999px;
  --space-4: 28px;
  --font-display: "Newsreader", Georgia, serif;
}
[data-mode="dark"] {
  --ink: #F2EBE3;
  --paper: #1B1714;
  --surface: #27211D;
}` },
  { id: 'design-md', group: 'Design system', name: 'DESIGN.md', file: 'DESIGN.md', code: `# Northwind

## Color
- accent #C8553D: the one main action per screen
- ink on paper; surface for cards

## Type
- Newsreader for headlines, Inter for text

## Space and shape
- 4 · 8 · 12 · 16 · 28 · 56
- Cards round to 18, buttons are pills` },
];
const hiCode = (code) =>
  esc(code).replace(/var\(--[a-z0-9-]+\)|--[a-z][a-z0-9-]*(?=:)/g, (m) => `<em>${m}</em>`);
const EXPORT_HTML = `<div class="aui dz-win dz-ex" data-dz-ex>
  <div class="dz-bar">
    <span class="dz-bar__id">${I.code}<b>Export</b><small>Regular card · Light · Desktop</small></span>
  </div>
  <div class="dz-ex__body">
    <div class="dz-ex__fmts" role="radiogroup" aria-label="Export format">
      ${['Code', 'Design system']
        .map(
          (g) =>
            `<p class="dz-cap">${g}</p>${EXPORTS.filter((e) => e.group === g)
              .map((e, i) => `<button type="button" role="radio" aria-checked="${g === 'Code' && i === 0}" data-dz-fmt="${e.id}">${esc(e.name)}</button>`)
              .join('')}`,
        )
        .join('')}
    </div>
    <div class="dz-ex__out">
      <pre class="dz-ex__code" tabindex="0" aria-label="Exported code"><code data-dz-ex-code>${hiCode(EXPORTS[0].code)}</code></pre>
      <p class="dz-ex__foot"><span class="dz-ex__file" data-dz-ex-file>${EXPORTS[0].file}</span><button type="button" class="dz-btn" data-dz-ex-copy>${I.copy}<span>Copy</span></button><span class="dz-btn" aria-hidden="true">${I.down}Download</span></p>
    </div>
  </div>
</div>`;

function mountExport(sec) {
  const root = sec.querySelector('[data-dz-ex]');
  if (!root) return;
  const fmts = [...root.querySelectorAll('[data-dz-fmt]')];
  const codeEl = root.querySelector('[data-dz-ex-code]');
  const fileEl = root.querySelector('[data-dz-ex-file]');
  const copy = root.querySelector('[data-dz-ex-copy]');
  let cur = EXPORTS[0];
  fmts.forEach((b) =>
    b.addEventListener('click', () => {
      cur = EXPORTS.find((e) => e.id === b.dataset.dzFmt);
      fmts.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      codeEl.innerHTML = hiCode(cur.code);
      fileEl.textContent = cur.file;
      copy.querySelector('span').textContent = 'Copy';
    }),
  );
  copy?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(cur.code);
      copy.querySelector('span').textContent = 'Copied';
    } catch {
      copy.querySelector('span').textContent = 'Select and copy';
    }
  });
}

/* ── 1.5 Reviews: a pinned comment, an agent's proposal, a person decides ─────────────────────────────────────────── */

const cardHTML = (state) =>
  `<div class="dz-rc dz-rc--${state}"><small>Regular<i>Most popular</i></small><b>$26<span>/ month</span></b><p>Two bags a month. Skip any week.</p><em class="nw-btn">Choose Regular</em></div>`;
const REVIEW_HTML = `<div class="dz-rv" data-dz-rv data-state="open" style="--cut:50%">
  <div class="aui dz-win dz-rv__win">
    <div class="dz-bar" aria-hidden="true">
      <span class="dz-bar__id">${I.hashf}<b>Spring pricing</b><small>Shared with Northwind · revision <span class="tnum" data-dz-rv-rev>14</span></small></span>
      ${faces([PEOPLE.jules, PEOPLE.mika, PEOPLE.codex])}
    </div>
    <div class="dz-rv__body">
      <div class="dz-rv__canvas">
        <div class="dz-rv__cmp" role="img" aria-label="The Regular plan card on the dark band, before and after Codex's proposed change: the Choose Regular button goes from dark-on-dark to a light button.">
          <div class="dz-rv__layer dz-rv__layer--before">${cardHTML('before')}</div>
          <div class="dz-rv__layer dz-rv__layer--after">${cardHTML('after')}</div>
          <span class="dz-rv__bar" aria-hidden="true"><i></i></span>
          <span class="dz-rv__lb dz-rv__lb--b" aria-hidden="true">Before</span><span class="dz-rv__lb dz-rv__lb--a" aria-hidden="true">After</span>
          <span class="dz-pin" aria-hidden="true">J</span>
        </div>
        <label class="dz-rv__range"><span class="dz-sr">Compare before and after</span><input type="range" min="0" max="100" value="50" data-dz-rv-cut></label>
      </div>
      <div class="dz-rv__side">
        <div class="dz-cmt">
          <p class="dz-cmt__who"><i style="--c:#3f9c7a">J</i><b>Jules</b><small>2h</small></p>
          <p class="dz-cmt__t">On the dark card the button almost disappears. <span class="dz-at">@Codex</span> can you fix the contrast?</p>
        </div>
        <div class="dz-prop">
          <p class="dz-prop__who">${mark('codex', 13)}<b>Codex proposes a change</b></p>
          <p class="dz-prop__t">Choose Regular uses <code>paper</code> on the dark card, so it reads at a glance.</p>
          <p class="dz-prop__acts"><button type="button" class="dz-btn" data-dz-rv-act="rejected">Reject</button><button type="button" class="dz-btn dz-btn--solid" data-dz-rv-act="accepted">${I.check}Accept</button></p>
          <p class="dz-prop__done" aria-live="polite"><span data-dz-rv-say></span><button type="button" class="dz-link-btn" data-dz-rv-again>Show again</button></p>
        </div>
      </div>
    </div>
  </div>
</div>`;

function mountReview(sec) {
  const root = sec.querySelector('[data-dz-rv]');
  if (!root) return;
  const cut = root.querySelector('[data-dz-rv-cut]');
  const sayEl = root.querySelector('[data-dz-rv-say]');
  const rev = root.querySelector('[data-dz-rv-rev]');
  cut?.addEventListener('input', () =>
    root.style.setProperty('--cut', `${cut.value}%`),
  );
  root.querySelectorAll('[data-dz-rv-act]').forEach((b) =>
    b.addEventListener('click', () => {
      const st = b.dataset.dzRvAct;
      root.dataset.state = st;
      if (rev) rev.textContent = st === 'accepted' ? '15' : '14';
      if (sayEl)
        sayEl.textContent =
          st === 'accepted'
            ? 'Accepted by you. Saved as revision 15.'
            : 'Rejected. The shared design stays at revision 14.';
    }),
  );
  root.querySelector('[data-dz-rv-again]')?.addEventListener('click', () => {
    root.dataset.state = 'open';
    if (rev) rev.textContent = '14';
    if (cut) cut.value = '50';
    root.style.setProperty('--cut', '50%');
  });
}

/* ── 1.6 Figma import: the receipt ────────────────────────────────────────────────────────────────────────────────── */

const mini = (kind) =>
  `<span class="dz-mini dz-mini--${kind}" aria-hidden="true"><i></i><i></i><i></i></span>`;
const IMPORT_HTML = `<div class="aui dz-win dz-imp">
  <p class="dz-imp__h">${I.figma}<span><b>Imported checkout.json</b><small>Into northwind-web · Checkout</small></span><em class="dz-imp__ok">${I.check}Done</em></p>
  <ul class="dz-imp__frames">
    <li>${mini('cart')}<b>Cart</b><small>Desktop</small></li>
    <li>${mini('pay')}<b>Payment</b><small>Desktop</small></li>
    <li>${mini('done')}<b>Confirmation</b><small>Desktop</small></li>
    <li class="is-phone">${mini('pay')}<b>Payment</b><small>Phone</small></li>
  </ul>
  <dl class="dz-imp__facts"><div><dt class="tnum">6</dt><dd>frames</dd></div><div><dt class="tnum">184</dt><dd>layers</dd></div><div><dt class="tnum">12</dt><dd>text styles</dd></div><div><dt class="tnum">9</dt><dd>images</dd></div></dl>
  <div class="dz-imp__diag">
    <p><span class="dz-imp__k">${I.warn}Approximated</span><span>Corner smoothing on 4 layers and one blend mode, drawn as plain CSS.</span></p>
    <p><span class="dz-imp__k">${I.x}Left out</span><span>2 image fills that link outside the file. Add them to bring them in.</span></p>
  </div>
</div>`;

/* ── R21 · Side Chat in Studio: select a layer, ask, watch it change, Undo ─────────────────────────────────────────────
   Product truth: packages/plugins/design/src/ui/editor/DesignCanvasEditor.tsx#publishCurrentUiContext (active page,
   frame, viewport and selection as screen context; a writable selection on the current revision; an acknowledged edit
   can be undone). One idea: the agent beside the canvas edits the selected headline in place. Static until clicked. */
const HL_FROM = 'Fresh coffee, on your schedule';
const HL_TO = 'Coffee on your schedule';
const SC_SAY = {
  applied: `Changed the headline to “${HL_TO}”. It is still the same layer and style.`,
  undone: 'Undone. The headline is back as it was.',
};
// It opens on the finished edit (the headline selected, the change applied, Undo ready), so the idea reads before any
// click; Undo and Apply replay it.
const sideCanvasPage = () =>
  nwPage({ vp: 'desk' }).replace(
    `<h4>${HL_FROM}`,
    `<h4 class="dzs__hl" data-dzs-hl>${HL_TO}`,
  );
const SIDE_CANVAS_HTML = `<div class="dzs" data-dzs data-state="applied" data-sel>
  <div class="aui dz-win dzs__win">
    <div class="dz-bar" aria-hidden="true">
      <span class="dz-bar__id">${I.hashf}<b>Spring pricing</b><small>northwind-web</small></span>
      <span class="dz-rev">${I.history}<span>Revision <b class="tnum" data-dzs-rev>15</b></span></span>
    </div>
    <div class="dzs__body">
      <div class="dz-canvas dzs__canvas"><div class="dz-board">${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440', page: sideCanvasPage() })}</div></div>
      <aside class="dzs__chat" aria-label="Side Chat pinned to Spring pricing">
        <p class="dzs__sh">${mark('claude', 14)}<span><b>Side Chat</b><small>Pinned to Spring pricing</small></span></p>
        <p class="dzs__ctx">Selected · Headline</p>
        <div class="dzs__feed" aria-live="polite">
          <p class="dzs__you">Shorten to four words</p>
          <p class="dzs__say ed-reserve"><span data-dzs-say>${SC_SAY.applied}</span>${Object.values(SC_SAY)
            .map((t) => `<span class="ed-ghost" aria-hidden="true">${t}</span>`)
            .join('')}</p>
        </div>
        <div class="dzs__acts">
          <button type="button" class="dz-btn dz-btn--solid" data-dzs-send disabled>${I.check}Apply</button>
          <button type="button" class="dz-btn" data-dzs-undo>${I.history}Undo</button>
        </div>
      </aside>
    </div>
  </div>
</div>`;

function mountSideCanvas(sec) {
  const root = sec.querySelector('[data-dzs]');
  if (!root) return;
  const hl = root.querySelector('[data-dzs-hl]');
  const sayEl = root.querySelector('[data-dzs-say]');
  const rev = root.querySelector('[data-dzs-rev]');
  const send = root.querySelector('[data-dzs-send]');
  const undo = root.querySelector('[data-dzs-undo]');
  const set = (applied) => {
    root.dataset.state = applied ? 'applied' : 'undone';
    if (hl) hl.textContent = applied ? HL_TO : HL_FROM;
    if (rev) rev.textContent = applied ? '15' : '14';
    if (sayEl) sayEl.textContent = applied ? SC_SAY.applied : SC_SAY.undone;
    if (send) send.disabled = applied;
    if (undo) undo.disabled = !applied;
  };
  send?.addEventListener('click', () => set(true));
  undo?.addEventListener('click', () => set(false));
}

/* ── R21 · Images, icons and campaign fill: one field and one icon fill two social sizes ───────────────────────────────
   Product truth: packages/plugins/design/src/ui/editor/DesignFill.tsx (parameter fill) and
   src/actions/designMediaActions.ts (images, sanitized SVG, shapes). Icons stand for an Asset pack from the Store. */
const DZM_ICONS = [
  { id: 'bean', label: 'Coffee bean', d: '<ellipse cx="12" cy="12" rx="6.5" ry="8.5" transform="rotate(35 12 12)"/><path d="M8.6 17.4c2.6-2.2 3.4-4.4 3-6.6s.4-4.2 3-6"/>' },
  { id: 'leaf', label: 'Leaf', d: '<path d="M5 19c0-8 5-13 14-14-.5 9-5.5 14-14 14z"/><path d="M5 19 13 11"/>' },
  { id: 'cup', label: 'Cup', d: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5c-.6 1 .6 1.7 0 3M11.5 3.5c-.6 1 .6 1.7 0 3"/>' },
];
const dzmIcon = (ic, s = 18) => SVG(ic.d, s, 1.7);
const MEDIA_HTML = `<div class="aui dz-win dzm" data-dzm>
  <div class="dz-bar" aria-hidden="true"><span class="dz-bar__id">${I.hashf}<b>Spring launch</b><small>Campaign template</small></span></div>
  <div class="dzm__fill">
    <label class="dzm__field"><span>Headline</span><input type="text" value="Spring roast is here" maxlength="36" spellcheck="false" data-dzm-in></label>
    <div class="dzm__icons"><span>Icon</span><div class="ed-seg" role="radiogroup" aria-label="Icon from an asset pack">${DZM_ICONS.map(
      (ic) => `<button type="button" role="radio" aria-checked="false" aria-label="${esc(ic.label)}" data-dzm-ic="${ic.id}">${dzmIcon(ic, 16)}</button>`,
    ).join('')}</div></div>
  </div>
  <div class="dzm__outs" aria-hidden="true">
    ${[
      ['sq', '1:1 Post', '1080 × 1080'],
      ['story', '9:16 Story', '1080 × 1920'],
    ]
      .map(
        ([k, l, s]) =>
          `<figure class="dzm__out dzm__out--${k}"><div class="dzm__art"><b class="nw-logo dzm__logo"><i></i>Northwind</b><span class="dzm__ic" data-dzm-slot></span><b class="dzm__hl" data-dzm-hl>Spring roast is here</b><em class="dzm__cta">Order this week</em></div><figcaption><b>${l}</b><span class="tnum">${s}</span></figcaption></figure>`,
      )
      .join('')}
  </div>
</div>`;

function mountMedia(sec) {
  const root = sec.querySelector('[data-dzm]');
  if (!root) return;
  const input = root.querySelector('[data-dzm-in]');
  const hls = [...root.querySelectorAll('[data-dzm-hl]')];
  const slots = [...root.querySelectorAll('[data-dzm-slot]')];
  const ics = [...root.querySelectorAll('[data-dzm-ic]')];
  input?.addEventListener('input', () => {
    const v = input.value.trim() || 'Your headline';
    hls.forEach((h) => (h.textContent = v));
  });
  ics.forEach((b) =>
    b.addEventListener('click', () => {
      ics.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      const ic = DZM_ICONS.find((x) => x.id === b.dataset.dzmIc);
      slots.forEach((s) => (s.innerHTML = dzmIcon(ic, 24)));
      root.toggleAttribute('data-ic', true);
    }),
  );
}

/* ── R21 · Reviews: a Client link view beside the team proposal ────────────────────────────────────────────────────────
   Owner ruling 2026-12-07: client comments without sign-up are presented for designs (Design Plan A UA4: a guest
   composer on the frozen preview, private owner follow-up). One idea: a signed-out client pins one note on the phone
   view and it lands in the owner's Inbox. */
const CLIENT_HTML = `<div class="aui dz-win dzc" data-dzc data-posted="false">
  <div class="dzc__url"><span class="dzc__lock">${I.globe}</span><code>happier.dev/p/spring-pricing</code><span class="dzc__frz">Frozen · revision 14</span></div>
  <div class="dzc__body">
    <div class="dzc__view">
      <div class="dzc__vp" aria-hidden="true"><span>${I.laptop}</span><span class="is-on">${I.phone}</span></div>
      <div class="dzc__phone">${cardHTML('after')}<span class="dz-pin dzc__pin" aria-hidden="true">D</span></div>
    </div>
    <div class="dzc__side">
      <p class="dzc__guest"><b>Comment on this design</b><small>No account needed</small></p>
      <label class="dzc__name"><span class="dz-sr">Your name</span><input type="text" value="Dana · Northwind" spellcheck="false"></label>
      <p class="dzc__note">Can the price be a little bigger on phones?</p>
      <button type="button" class="dz-btn dz-btn--solid" data-dzc-post>Post comment</button>
    </div>
  </div>
  <p class="dzc__inbox ed-reserve"><span data-dzc-inbox>Comments go to the designer’s Inbox in Happier.</span><span class="ed-ghost" aria-hidden="true">Inbox · Dana commented on Spring pricing · just now</span></p>
</div>`;

const REVIEWS_FIG = `<div class="dzr" data-dzr data-view="team">
  <div class="ed-seg dzr__seg" role="radiogroup" aria-label="Who is reviewing">
    <button type="button" role="radio" aria-checked="true" data-dzr-go="team">Team proposal</button>
    <button type="button" role="radio" aria-checked="false" data-dzr-go="client">Client link</button>
  </div>
  <div class="dzr__stack">
    <div class="dzr__panel" data-dzr-p="team">${REVIEW_HTML}</div>
    <div class="dzr__panel" data-dzr-p="client" inert>${CLIENT_HTML}</div>
  </div>
</div>`;

function mountReviews(sec) {
  mountReview(sec);
  const root = sec.querySelector('[data-dzr]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-dzr-go]')];
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      root.dataset.view = b.dataset.dzrGo;
      root.querySelectorAll('[data-dzr-p]').forEach((p) => (p.inert = p.dataset.dzrP !== b.dataset.dzrGo));
    }),
  );
  const client = root.querySelector('[data-dzc]');
  const inbox = root.querySelector('[data-dzc-inbox]');
  root.querySelector('[data-dzc-post]')?.addEventListener('click', (e) => {
    client.dataset.posted = 'true';
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = 'Posted';
    if (inbox) inbox.innerHTML = `${I.check}<span>Inbox · Dana commented on Spring pricing · just now</span>`;
  });
}

/* ── R21 · Share and import: a creator's Store listing and the editable copy it opens ─────────────────────────────────
   Product truth: packages/plugins/design/src/actions/designActions.ts#storeAdopt (an exact version, lineage kept) and
   apps/ui/sources/components/sharing/documents/SignedInDesignStudio.tsx#duplicate. One idea: Use in Happier turns a
   published template into your own editable copy. The listing is someone else's work (a docs starter by @mira), not
   Northwind, so importing another person's design is what the reader sees. */
const docsPage = (hl = 'Ship your docs in an afternoon') =>
  `<div class="dd"><div class="dd-nav"><b class="dd-logo"><i></i>Kestrel</b><span>Docs</span><span>Guides</span><span>API</span><em>Search</em></div>
    <div class="dd-body">
      <div class="dd-side"><small>Getting started</small><span class="is-on">Introduction</span><span>Install</span><span>Quickstart</span><small>Guides</small><span>Theming</span><span>Deploy</span></div>
      <div class="dd-main"><small>Getting started</small><h4>${hl}</h4><p>Write pages in Markdown, keep them next to your code, and publish on every merge.</p><code>kestrel init my-docs</code>
        <div class="dd-cards"><div><b>Quickstart</b><p>Your first page in five minutes.</p></div><div><b>Theming</b><p>Your colours, type and logo.</p></div></div>
      </div>
    </div></div>`;
const SHARE_HTML = `<div class="dzp" data-dzp data-state="preview">
  <div class="aui dzp__card">
    <div class="dzp__thumb" aria-hidden="true"><div class="dz-frame__box">${docsPage()}</div></div>
    <div class="dzp__meta">
      <p class="dzp__t"><b>Docs starter</b><small>Design template · by @mira</small></p>
      <p class="dzp__tags"><span class="dzp__lic">CC BY 4.0</span><span>4 frames · Desktop and phone</span></p>
    </div>
    <button type="button" class="dz-btn dz-btn--solid dzp__use" data-dzp-use>Use in Happier</button>
  </div>
  <div class="aui dz-win dzp__copy">
    <div class="dz-bar">
      <span class="dz-bar__id ed-reserve">${I.hashf}<span data-dzp-id><b>Docs starter</b><small>Preview · read-only</small></span><span class="ed-ghost" aria-hidden="true"><b>Docs starter</b><small>In your Works · editable copy</small></span></span>
    </div>
    <div class="dz-canvas dzp__canvas"><div class="dz-board">${frame({
      vp: 'desk',
      label: 'Introduction · Desktop',
      size: '1440',
      page: docsPage().replace('<h4>', '<h4 class="dzp__hl" data-dzp-hl aria-label="Headline">'),
    })}</div></div>
    <p class="dzp__note ed-reserve" aria-live="polite"><span data-dzp-note>Open a listing to inspect it before you copy it.</span><span class="ed-ghost" aria-hidden="true">Your copy. Click the headline to rename it.</span></p>
  </div>
</div>`;

function mountShare(sec) {
  const root = sec.querySelector('[data-dzp]');
  if (!root) return;
  const use = root.querySelector('[data-dzp-use]');
  const id = root.querySelector('[data-dzp-id]');
  const note = root.querySelector('[data-dzp-note]');
  const hl = root.querySelector('[data-dzp-hl]');
  use?.addEventListener('click', () => {
    root.dataset.state = 'copy';
    use.disabled = true;
    use.innerHTML = `${I.check}In your Works`;
    if (id) id.innerHTML = '<b>Docs starter</b><small>In your Works · editable copy</small>';
    if (note) note.textContent = 'Your copy. Click the headline to rename it.';
    if (hl) {
      hl.contentEditable = 'true';
      hl.setAttribute('role', 'textbox');
      hl.setAttribute('spellcheck', 'false');
      hl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          hl.blur();
        }
      });
    }
  });
  hl?.addEventListener('focus', () => {
    if (root.dataset.state !== 'copy') return;
    const r = document.createRange();
    r.selectNodeContents(hl);
    const s = getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  });
}

const CTA = (href, label) =>
  `<a class="ed-quiet" href="${href}">${label} <span class="arrow" aria-hidden="true">→</span></a>`;

/* ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────── */

/* ── Insert from an asset pack (#insert-assets): Design's Insert panel on the Asset packs tab, one installed Store pack
   with an item chosen and its source and licence, the other import paths one press away, and Insert on canvas.
   Shared .aui sheet (segmented tabs, ItemGroup rows, actions); pack glyphs reuse the campaign demo's DZM_ICONS. ── */
const packIcon = (id) => dzmIcon(DZM_ICONS.find((x) => x.id === id), 18);
const INSERT_HTML = `<div class="aui aui--sheet" role="img" aria-label="Design's Insert panel on Asset packs: the installed Roastery icons pack from the Store, the Coffee bean icon chosen with its CC BY 4.0 licence, and Insert on canvas.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Insert</b><small>Spring launch · frame 1080 × 1080</small></div>
    ${auiSeg(['Asset packs', 'Device', 'Repository'], 0)}
    ${auiGroup({ title: 'Roastery icons', desc: 'Installed from the Store · CC BY 4.0', rows: [
      auiRow({ title: 'Coffee bean', sub: 'Icon · SVG', right: packIcon('bean'), attrs: 'data-on' }),
      auiRow({ title: 'Leaf', sub: 'Icon · SVG', right: packIcon('leaf') }),
    ] })}
    <div class="aui-acts">${auiBtn('Cancel')}${auiBtn('Insert on canvas', 'primary')}</div>
  </div>
</div>`;

export default {
  hero: {
    layout: 'center',
    title: 'Design interfaces with your agents using your brand rules',
    lede: 'Sketch, compare variants, preview every screen width, and hand the chosen layout and design system straight to a coding agent without leaving your project.',
    stage: HERO_STAGE,
    cap: 'Studio with a pricing page open at desktop and phone widths, while Claude edits the plan card.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'custom',
      id: 'canvas',
      eyebrow: 'TRY THE CANVAS',
      title: 'Edit a layer using shared styles',
      lede: 'Select a layer on the canvas or in Layers, and the inspector shows what it is made of: each color, size and spacing value comes from your project’s design system. Change a shared style value and every layer that uses it follows, in every frame and at every width. Switch the design between its light and dark modes, or pick the comment tool and pin a note to a layer.',
      html: PG_HTML,
      mount: mountPlayground,
    },
    {
      type: 'custom',
      id: 'one-canvas',
      eyebrow: 'STUDIO AND SESSIONS',
      title: 'One canvas from first idea to finished screen',
      lede: 'Open a design in the full Studio when you want room to work, or use the same editor in the Details pane beside a live session. Account Works have restorable revisions and can use end-to-end encryption. Start a blank Work with one responsive frame, shown at desktop and phone width, or a format such as Instagram portrait, and organize Works and Systems with personal folders in Design Home. You can also keep independent copies in a connected Project checkout, link the checkout’s design system, and review changes in Git.',
      html: ONE_HTML,
      mount: mountOne,
    },
    {
      type: 'custom',
      id: 'side-chat-canvas',
      label: 'Edit a Design in a side chat',
      html: `<div class="ed-spot ed-spot--flip dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">SIDE CHAT IN STUDIO</p><h3 id="side-chat-canvas-h">Select a layer and ask the agent beside the canvas</h3><p>The agent reads your active frame and selection, applies the change on the canvas while you watch, and gives you one-click Undo.</p><ul class="ed-spot__pts"><li><b>Edit with an agent</b> opens a Side Chat pinned to the design</li><li>It knows the frame and layer you selected, so you never describe which one</li><li>Each change is a new revision you can undo</li></ul>${CTA('/features/sessions#side-chat', 'See how Side Chat works across Happier')}</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${SIDE_CANVAS_HTML}</div></figure></div>`,
      mount: mountSideCanvas,
    },
    {
      type: 'custom',
      id: 'design-system',
      label: 'Your project’s real design system',
      html: `<div class="ed-spot dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">DESIGN SYSTEMS</p><h3 id="design-system-h">Your project’s design system, shared through Project Context</h3><p>Drop in existing code, a URL, screenshots, or a design-system registry entry, and Happier extracts colors, typography, spacing, and brand rules into a blend plan you can adjust before saving. Saved to this Project as a versioned design-system Artifact. Associated coding sessions use the design system when the Project and document access allow it. Export <code>DESIGN.md</code> or CSS variables when you need files, or save a reusable block to a design-system library. On an empty Home, your first block creates a Personal library.</p><ul class="ed-spot__pts"><li>Sources: your repo, a live site, a window of an app on your machine, screenshots, or a registry</li><li>Associated coding sessions start with the design system when <a href="/features/sessions">Project Context</a> and document access allow it</li><li>Build custom app themes from the <a href="/features/desktop">Desktop</a> theme editor</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${SYS_HTML}</div></figure></div>`,
      mount: mountSys,
    },
    {
      type: 'custom',
      id: 'breakpoints',
      eyebrow: 'EVERY SCREEN WIDTH',
      title: 'Linked responsive previews at every breakpoint',
      lede: 'Set default screen widths once for your account or project, and every frame opens across those viewports together. Change a spacing value or heading size and watch the desktop and phone views update at the same time. Coding agents can also read computed styles and capture screenshots of any viewport to check their own work.',
      html: VP_HTML,
      mount: mountVp,
    },
    {
      type: 'custom',
      id: 'variants',
      eyebrow: 'VARIANTS',
      title: 'Generate variants, mix the best parts, and hand off to code',
      lede: 'Explore Approaches or Styles, refine a design in Side Chat, and Mix the parts you want. Choose Keep improving to set the number of rounds and have a separate Judge compare the rendered designs. Review its evidence and choose which version to hand off to code.',
      html: MIX_HTML,
      mount: mountMix,
    },
    {
      type: 'custom',
      id: 'export',
      label: 'Export code and images',
      html: `<div class="ed-spot dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">EXPORT</p><h3 id="export-h">Export code with your design system</h3><p>Export the selected layer or the whole frame at the mode and width you see. Keep your CSS variables in the code, or download a frame from a social preset sized for a link preview, portrait, square slide, story or thumbnail.</p><ul class="ed-spot__pts"><li>Preview PNG or JPEG with the actual dimensions and size. Download at 1×, 2× or 3×, or download a ZIP with every frame and viewport.</li><li>Check contrast, clipping, resolution and missing image alt text, then jump to the affected layer. Print one frame or the whole Work to PDF with a connected Machine running managed Chromium.</li><li>Send selected frames to one Social draft in Work order. Review the saved images, Design warnings and editable alt text in Composer.</li><li>Copy React, HTML and CSS, Vue, Svelte or SVG code, or export the design system values.</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${EXPORT_HTML}</div></figure></div>`,
      mount: mountExport,
    },
    {
      type: 'spotlights',
      id: 'insert-assets',
      label: 'Insert images and icons',
      items: [
        {
          flip: false,
          eyebrow: 'INSERT',
          title: 'Insert from your Store asset&nbsp;packs',
          text: 'Search the Store for stickers and illustrations right in Insert. Place one with its licence attached, without installing the pack. You can also use your installed packs, device photos, repository images and SVG files.',
          points: [
            '<b>Choose how an SVG arrives.</b> Editable layers shows what will be dropped. Keep original preserves the file as an image. <a href="https://docs.happier.dev/apps/design-assets">Import and reuse Design assets</a>.',
            '<b>Unsplash photos keep their credit.</b> With Unsplash configured on your Home, choose a photo under Insert, Photos. Offline exports and frozen previews embed the photo with its credit. When you create a link, you can let guests load linked photos from Unsplash. On an existing link with linked photos, switch off visual network access before updating to embed them.',
            '<b>Finished frame, straight to Social.</b> Send it to Social and a draft opens with the image attached, ready for review.',
          ],
          link: { href: '/features/growth#social-approval', label: 'Review the draft in Social →' },
          pic: { html: INSERT_HTML, ar: 1.05, w: 460 },
          cap: 'An installed Store pack in Insert, with the licence beside each item.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'media-and-assets',
      label: 'Images, icons, illustrations, and campaign fill',
      html: `<div class="ed-spot ed-spot--flip dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">IMAGES, ICONS &amp; CAMPAIGNS</p><h3 id="media-and-assets-h">An open-source visual studio with images, icons, and illustrations</h3><p>Build product screens and social graphics in the same workspace—without paying for a separate design tool or locking your assets away.</p><ul class="ed-spot__pts"><li>Drop local photos, repo images, and sanitized SVGs straight onto a frame, draw shapes, or pull icons, illustrations, stickers, and photos from Asset packs in the Store.</li><li>Turn one layout into a reusable campaign template. Use Fill to preview the same headline across formats. Use Bulk to turn CSV or JSON rows into slides in one format. <a href="https://docs.happier.dev/apps/design-templates">Learn to use Fill and Bulk</a>.</li><li>Choose which parameters stay editable when you save a component. Each copy can have its own values, and library updates keep matching local values; Layers marks copies with updates, selecting a child focuses its field, and Components → Images places library images.</li><li>Design is MIT-licensed and bundled with Happier. Keep it on, or turn the built-in Design plugin off in Settings if you only want coding sessions.</li></ul><p class="ed-spot__fact">Choose <b>Remove background</b> in the image inspector to make a cutout on your connected machine. Undo restores the original.</p>${CTA(storeKindHref('asset'), 'Browse asset packs in the Store')}</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${MEDIA_HTML}</div></figure></div>`,
      mount: mountMedia,
    },
    {
      type: 'custom',
      id: 'reviews',
      label: 'Team reviews and proposals',
      html: `<div class="ed-spot dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">REVIEWS</p><h3 id="reviews-h">Reviews with your team and your clients</h3><p>Teammates pin comments and decide on the change an agent proposes, and everyone who can open a shared Design can read its comments. When link comments are enabled, clients pin comments and react on a frozen public link without an account.</p><ul class="ed-spot__pts"><li>Share with Teams, groups and friends at their own level</li><li>On a shared design, agents propose and people decide</li><li>Share a signed-in, read-only view people can duplicate into their own Works</li><li>Reply on the same link, or ask an agent to draft the fix</li><li>Find resolved Work discussions in Studio and reopen them when work resumes. Type a shortcode in a Studio comment to choose an expression from an installed pack.</li><li>Update the published snapshot in place while keeping the review thread, and check the frozen revision from What guests see before sending the link.</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${REVIEWS_FIG}</div></figure></div>`,
      mount: mountReviews,
    },
    {
      type: 'custom',
      id: 'community-sharing',
      label: 'Publish and import designs',
      html: `<div class="ed-spot ed-spot--flip dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">SHARE &amp; IMPORT DESIGNS</p><h3 id="community-sharing-h">Publish reusable designs and import others into your workspace</h3><p>Share a design by direct link, publish it to the Store, or feature it on your public profile so anyone can import an editable copy.</p><ul class="ed-spot__pts"><li><b>Direct links:</b> anyone with a read-only link can inspect it in Studio and choose <b>Duplicate to my Works</b></li><li><b>Store and public profiles:</b> publish a licensed template or design system, pin it on your <code>@handle</code> profile, and visitors import an editable copy in one step</li><li>Run the Store and public links on your own Home, or publish through Happier Cloud</li></ul>${CTA(storeKindHref('designTemplate'), 'Explore design templates in the Store')}</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${SHARE_HTML}</div></figure></div>`,
      mount: mountShare,
    },
    {
      type: 'spotlights',
      id: 'figma',
      label: 'Figma import',
      items: [
        {
          id: 'figma-import',
          eyebrow: 'FIGMA',
          title: 'Bring in existing Figma work honestly',
          text: 'Bring existing screens into Happier Design without rebuilding every frame by hand. During import, Happier converts supported layers, text, and assets into editable canvas nodes and lists any unsupported elements explicitly so nothing silently disappears. From there, your team and agents can iterate in real HTML and CSS.',
          points: [
            'Figma JSON exports, as editable layers',
            'Frames, text, shapes, images and components become editable layers',
            'Anything approximated or left out is listed by name',
            'Draft a redesign request from a URL, image, or desktop window capture, or send a marked canvas area with its image and note to a Session composer.',
          ],
          pic: { html: IMPORT_HTML, ar: 1.18, w: 560 },
          cap: 'An import receipt: what came in, and the two things that did not translate exactly.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Happier Design',
      items: [
        [
          'Does Happier Design replace Figma for vector illustration?',
          'No. Happier Design is built for responsive interface layouts in real HTML, CSS, and SVG that hand straight off to coding agents. It is not a vector pen illustration tool and does not offer live two-way sync with Figma.',
        ],
        [
          'Can two people edit the same design at the same time?',
          'Teammates can view a canvas together, see live presence, pin comments, and work on different frames cleanly. If two people save edits to the exact same frame at the exact same moment, Happier shows both versions so you can choose without losing work, rather than silently merging characters.',
        ],
        [
          'Can an agent overwrite our team’s shared design?',
          'No. On shared team designs, agents create visual edit proposals with a before-and-after diff. A person with edit access decides whether to accept or reject each proposal.',
        ],
        [
          'How do public preview links protect unfinished drafts?',
          'Viewers see the snapshot you choose to publish. When the latest draft is ready to share, update the existing preview at the same link. On Homes where Cloud link hosting is enabled, you can publish the encrypted snapshot through a connected Happier Cloud Account. An expired Cloud preview can be renewed at the same address with its existing comments. Drafts, private comments, revision history, and live team presence stay in Studio.',
        ],
        [
          'Does Happier Design cost extra?',
          'No. Happier Design is bundled with Happier under the MIT license and works on your own machines and on Happier Cloud alike.',
        ],
      ],
    },
  ],
  close: {
    title: 'Design the screen, then build it with the same agents.',
    text: 'Join the Happier 0.3 Alpha to design with your brand rules, compare variants and hand the chosen layout to a coding agent.',
  },
};
