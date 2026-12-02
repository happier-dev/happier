// Round 19 · Happier Design (/features/design).
// Product truth: .project/plans/2026-12-01-happier-design/PLAN.md (flows F1–F7: Studio and the Details pane mount one
// editor, revisions and restore, Account/Project/Work breakpoints with linked viewports, design.panel variants with
// Mix selected and Implement, Team sharing with presence, pinned comments and agent edit proposals, frozen public
// preview links, the five-source design system extraction saved to the Project as DESIGN.md + tokens.css, and the
// Figma REST JSON / .fig import with fidelity diagnostics), packages/plugins/design (manifest "Design", Expand to
// Studio, Open in Details, Implement, sources/figmaImport.ts diagnostic codes) and the approved labs under
// .happier/design-lab/design-{canvas-studio,session-flow,systems-soul,teams-collab}-1130/. Copy: R19 copy deck § 1.
// Every demo draws one fictional project (Northwind, a coffee roaster's site) so the page reads as one piece of work.
import { icon, mark, you, say, tools } from '../engines/aui.js';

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
    <p class="dz-seg3"><span>Tokens</span><span class="is-on">Style</span><span>Code</span></p>
    <p class="dz-cap">Style</p>
    <ul class="dz-props"><li><span>Fill</span><b><i style="background:#fbe9e2"></i>accent.soft</b></li><li><span>Border</span><b><i style="background:#C8553D"></i>accent</b></li><li><span>Radius</span><b class="tnum">radius.card · 14</b></li><li><span>Padding</span><b class="tnum">space.4 · 28</b></li></ul>
    <p class="dz-cap">Project tokens</p>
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

/* ── 1.1 One canvas: the same editor beside a session and in Studio ───────────────────────────────────────────────── */

const ONE_HTML = `<div class="dz-one" data-dz-one data-view="session" style="--acc:${ACCENTS[0].hex}">
  <div class="dz-ctl">
    <div class="ed-seg" role="radiogroup" aria-label="Where the editor is open">
      <button type="button" role="radio" aria-checked="true" data-dz-view="session">Beside a session</button>
      <button type="button" role="radio" aria-checked="false" data-dz-view="studio">In Studio</button>
    </div>
    <div class="dz-swatches" role="radiogroup" aria-label="The accent token">
      <span class="dz-swatches__l"><code>accent</code></span>
      ${ACCENTS.map((a, i) => `<button type="button" role="radio" aria-checked="${i === 0}" aria-label="${esc(a.label)}" data-dz-acc="${a.hex}" style="--sw:${a.hex}"><i></i></button>`).join('')}
    </div>
  </div>
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-one__win" aria-label="The Northwind pricing design (illustration)" role="img">
      <div class="dz-one__session" aria-hidden="true">
        <p class="dz-one__sh">${mark('claude', 15)}<b>Pricing polish</b><small>northwind-web</small></p>
        <div class="dz-one__feed">
          ${you('Make the Regular plan the obvious pick. Stay on our tokens.')}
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
      <div class="dz-plan__row"><span>Space</span><p class="tnum"><b data-from="repo">4 · 8 · 12 · 16 · 28 · 56</b><b data-from="site">Cards round to 14</b></p></div>
      <div class="dz-plan__row"><span>Rules</span><p><b data-from="shots">One accent per screen. Generous room around prices.</b></p></div>
    </div>
    <div class="dz-sys__foot">
      <p class="dz-sys__ok"><span>${I.check}</span><span>Saved to northwind-web as <code>DESIGN.md</code> and <code>tokens.css</code>. Teammates and agents in the project use it.</span></p>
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
const VP_HTML = `<div class="dz-vp" data-dz-vp style="--sp:56">
  <div class="dz-ctl">
    <div class="dz-ctl__tok"><code>space.section</code>
      <div class="ed-seg" role="radiogroup" aria-label="Section spacing token">
        ${SPACES.map((s) => `<button type="button" role="radio" aria-checked="${s.v === 56}" data-dz-sp="${s.v}"><span class="tnum">${s.l}</span></button>`).join('')}
      </div>
    </div>
    <p class="dz-note dz-vp__note" aria-live="polite" data-dz-vp-say>Change it once. Desktop and phone update together.</p>
  </div>
  <div class="ed-plate dz-stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui dz-win dz-vp__win" role="img" aria-label="The Northwind pricing page open in two linked viewports, desktop 1440 and phone 390, with the list of breakpoints beside them.">
      <div class="dz-canvas dz-vp__canvas" aria-hidden="true">
        <div class="dz-board">
          ${frame({ vp: 'desk', label: 'Pricing · Desktop', size: '1440 × 900' })}
          <span class="dz-link" aria-hidden="true">${I.link}</span>
          ${frame({ vp: 'phone', label: 'Phone', size: '390 × 844' })}
        </div>
      </div>
      <aside class="dz-rail dz-vp__side" aria-hidden="true">
        <p class="dz-cap">Linked viewports</p>
        <ul class="dz-vps">
          <li class="is-on">${I.laptop}<span>Desktop</span><b class="tnum">1440 × 900</b></li>
          <li class="is-on">${I.phone}<span>Phone</span><b class="tnum">390 × 844</b></li>
          <li>${I.tablet}<span>Tablet</span><b class="tnum">834 × 1194</b></li>
        </ul>
        <p class="dz-vps__from">From the northwind-web project defaults</p>
        <p class="dz-cap">Agent checks</p>
        <ul class="dz-checks">
          <li>${mark('claude', 13)}<span>Captured <b>Desktop</b> and <b>Phone</b></span></li>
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
  const sayEl = root.querySelector('[data-dz-vp-say]');
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      root.style.setProperty('--sp', b.dataset.dzSp);
      if (sayEl)
        sayEl.textContent = `space.section is ${b.dataset.dzSp}. Desktop and phone both moved.`;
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
        ${you('The pricing page feels flat. Give me three directions that make Regular the obvious choice, on our tokens.')}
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
        <p class="dz-mix__h">${I.layers}<b>Designed 3 variants</b><span>Pricing · northwind-web tokens</span><em>Pick a header and plans from any variant</em></p>
        <ol class="dz-vars">${VARIANTS.map(thumb).join('')}</ol>
        <div class="dz-mix__out">
          <div class="dz-mix__res">
            <p class="dz-mix__rl">${I.mix}<b>Mixed</b><span data-dz-mix-say>${esc(mixSay(MIX0.hero, MIX0.plans))}</span></p>
            <div class="dz-frame dz-frame--desk dz-mix__frame"><div class="dz-frame__box" data-dz-mix-page>${nwPage({ hero: VARIANTS[MIX0.hero].hero, plans: VARIANTS[MIX0.plans].plans })}</div></div>
          </div>
          <div class="dz-mix__go">
            <div class="dz-mix__ready">
              <p>Send the exact tokens, structure and both viewports to your coding agent.</p>
              <button type="button" class="dz-btn dz-btn--solid" data-dz-impl>${I.hammer}Implement</button>
            </div>
            <div class="dz-mix__sent" aria-live="polite">
              <p class="dz-mix__sentl">${mark('claude', 14)}<b>Claude Code</b><span>Implementing</span></p>
              <ul>
                <li>${I.check}<span>Tokens from <code>tokens.css</code></span></li>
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
  <p class="dz-imp__h">${I.figma}<span><b>Imported checkout.fig</b><small>Into northwind-web · Checkout</small></span><em class="dz-imp__ok">${I.check}Done</em></p>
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

/* ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────── */

export default {
  hero: {
    layout: 'center',
    title: 'Design interfaces with your agents, using your real tokens',
    lede: 'Sketch, compare variants, preview every screen width, and hand the chosen layout straight to a coding agent without leaving your project.',
    stage: HERO_STAGE,
    cap: 'Studio with a pricing page open at desktop and phone widths, while Claude edits the plan card.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'custom',
      id: 'one-canvas',
      eyebrow: 'STUDIO AND SESSIONS',
      title: 'One canvas from first idea to finished screen',
      lede: 'Open a design in the full Studio when you want room to work, or open the exact same editor in the Details pane beside a live session. Layers, tokens, and styles stay in sync across both views, and every save creates a revision you can restore at any time. Your design files can stay end-to-end encrypted like the rest of your workspace.',
      html: ONE_HTML,
      mount: mountOne,
    },
    {
      type: 'custom',
      id: 'design-system',
      label: 'Your project’s real design system',
      html: `<div class="ed-spot dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">DESIGN SYSTEMS</p><h3 id="design-system-h">Your project’s real design system, shared automatically</h3><p>Drop in existing code, a URL, screenshots, or a design-system registry entry, and Happier extracts colors, typography, spacing, and visual rules into a clear blend plan you can adjust before saving. Once saved to the project, every teammate and every coding agent inherits the same <code>DESIGN.md</code> and <code>tokens.css</code> automatically. Agents design inside your system instead of guessing from scratch.</p><ul class="ed-spot__pts"><li>Sources: your repo, a live site, a window of an app on your machine, screenshots, or a registry</li><li>Agents in the project read the same files at the start of every session</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${SYS_HTML}</div></figure></div>`,
      mount: mountSys,
    },
    {
      type: 'custom',
      id: 'breakpoints',
      eyebrow: 'EVERY SCREEN WIDTH',
      title: 'Linked responsive previews at every breakpoint',
      lede: 'Set default screen widths once for your account or project, and every frame opens across those viewports together. Change a spacing token or heading size and watch the desktop and phone views update at the same time. Coding agents can also read computed styles and capture screenshots of any viewport to check their own work.',
      html: VP_HTML,
      mount: mountVp,
    },
    {
      type: 'custom',
      id: 'variants',
      eyebrow: 'TRY IT',
      title: 'Generate variants, mix the best parts, and hand off to code',
      lede: 'Run a design panel to explore multiple directions side by side in your session transcript. Click directly on the header from variant one and the card layout from variant two to blend them into a single frame. When the layout looks right, press Implement to hand the exact tokens, structure, and visual target to your coding agent.',
      html: MIX_HTML,
      mount: mountMix,
    },
    {
      type: 'custom',
      id: 'reviews',
      label: 'Team reviews and proposals',
      html: `<div class="ed-spot ed-spot--flip dz-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">REVIEWS</p><h3 id="reviews-h">Team reviews, pinned comments, and frozen share links</h3><p>Share a design with your team to see who is viewing the canvas and pin comments directly onto specific elements. Ask an agent to address a comment and it submits a visual before-and-after proposal that an editor can accept or reject. When you want feedback from outside your team, publish a frozen public link that shows only that snapshot without exposing unfinished drafts or private comments.</p><ul class="ed-spot__pts"><li>Share with Teams, groups and friends at their own level</li><li>On a shared design, agents propose and people decide</li><li>A public link is a snapshot: no drafts, no history, no comments</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage dz-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${REVIEW_HTML}</div></figure></div>`,
      mount: mountReview,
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
            'Supported <code>.fig</code> files and Figma REST JSON',
            'Frames, text, shapes, images and components become editable layers',
            'Anything approximated or left out is listed by name',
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
          'Public links publish a frozen snapshot of the design. Viewers see only that published snapshot, with no access to your private comments, revision history, or live team presence.',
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
    text: 'Join the Happier 0.3 Alpha to design on your real tokens, compare variants and hand the chosen layout to a coding agent.',
  },
};
