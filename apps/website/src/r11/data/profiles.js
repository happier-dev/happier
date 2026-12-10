// Round 15 · Public Profiles & Activity.
// Every profile image on this page is the real public page, card or badge, rendered by the server's own cold renderers
// (apps/server/sources/app/account/profile/render: renderPublicProfileHtml, renderPublicProfileSvg) from a fictional
// snapshot pushed through the real projector (packages/protocol/src/account/projectPublicProfile.ts). Producer:
// .happier/design-lab/website-lab/r4/tools/{render-public-profile,capture-public-profile,build-profile-assets}.mjs.
// Truth sources: the four starting layouts (packages/protocol/src/widgets/publicProfileWidgetPresetsV1.ts), the
// profile-eligible chart bodies (BuiltinUsagePublicPresentationV1Schema), each body's public items (usageDependencies in
// projectPublicProfile.ts), the default public items (DEFAULT_PUBLIC_PROFILE_POLICY_V1) and the embed snippets
// (buildPublicProfileEmbed). Money, efficiency and coach widgets are not profile-eligible, so none appear here.

import {
  row as auiRow,
  group as auiGroup,
  toggle as auiToggle,
  btn as auiBtn,
  icon as auiIcon,
} from '../engines/aui.js';
import { reserveHTML } from '../engines/reserve.js';

const M = '/r11/media/profiles/';
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

// Natural sizes of the 2x captures (dark and light editions share them).
const DIM = {
  'blk-crew-phone': [716, 440],
  'blk-crew-wide': [900, 440],
  'blk-days-phone': [716, 716],
  'blk-days-wide': [1824, 764],
  'blk-hours-phone': [716, 596],
  'blk-hours-wide': [1824, 814],
  'blk-orbit-m-wide': [900, 744],
  'blk-orbit-phone': [716, 624],
  'blk-orbit-wide': [1824, 744],
  'blk-parallel-phone': [716, 244],
  'blk-parallel-wide': [900, 218],
  'blk-planet-phone': [716, 808],
  'blk-planet-wide': [900, 492],
  'blk-shipped-phone': [716, 384],
  'blk-shipped-wide': [900, 384],
  'blk-tide-phone': [716, 568],
  'blk-tide-wide': [900, 570],
  'blk-totals-np-phone': [716, 632],
  'blk-totals-np-wide': [1824, 392],
  'blk-totals-phone': [716, 632],
  'blk-totals-wide': [1824, 392],
  'foot-phone': [780, 338],
  'foot-wide': [1888, 250],
  'head-phone': [780, 532],
  'head-wide': [1888, 560],
  hero: [2080, 1740],
  'hero-phone': [780, 1580],
  'g-atmosphere-phone': [716, 704],
  'g-atmosphere-wide': [900, 756],
  'g-constellation-phone': [716, 904],
  'g-constellation-wide': [900, 876],
  'g-galaxy-phone': [716, 592],
  'g-galaxy-wide': [900, 592],
  'g-hours-phone': [716, 596],
  'g-hours-wide': [1824, 814],
  'g-machines-phone': [716, 544],
  'g-machines-wide': [900, 624],
  'g-moons-phone': [716, 1044],
  'g-moons-wide': [900, 732],
  'g-ninety-phone': [716, 654],
  'g-ninety-wide': [900, 712],
  'g-orbit-phone': [716, 624],
  'g-orbit-wide': [900, 744],
  'g-planet-phone': [716, 808],
  'g-planet-wide': [900, 492],
  'g-records-phone': [716, 812],
  'g-records-wide': [900, 672],
  'g-rings-phone': [716, 600],
  'g-rings-wide': [900, 700],
  'g-river-phone': [716, 524],
  'g-river-wide': [900, 496],
  'g-runLength-phone': [716, 640],
  'g-runLength-wide': [900, 612],
  'g-skyline-phone': [716, 440],
  'g-skyline-wide': [900, 482],
  'g-surface-phone': [716, 500],
  'g-surface-wide': [900, 712],
  'g-tide-phone': [716, 568],
  'g-tide-wide': [900, 568],
  'g-totals-phone': [716, 632],
  'g-totals-wide': [900, 512],
};

/** A themed pair of real captures; the page CSS shows the edition that matches the site theme. */
const pic = (name, alt = '', eager = false) => {
  const [w, h] = DIM[name];
  const img = (t) =>
    `<img class="pp-t-${t}" src="${M}${name}-${t}.webp" alt="${t === 'dark' ? esc(alt) : ''}"${t === 'light' && alt ? ' aria-hidden="true"' : ''} width="${w}" height="${h}" decoding="async"${eager ? '' : ' loading="lazy"'}>`;
  return `<span class="pp-pic" style="--ar:${(w / h).toFixed(4)}">${img('dark')}${img('light')}</span>`;
};
const svgPair = (name, w, h, alt) =>
  `<img class="pp-t-dark" src="${M}${name}-dark.svg" alt="${esc(alt)}" width="${w}" height="${h}" decoding="async" loading="lazy"><img class="pp-t-light" src="${M}${name}-light.svg" alt="" aria-hidden="true" width="${w}" height="${h}" decoding="async" loading="lazy">`;

const browserBar = (url) =>
  `<div class="pp-bar" aria-hidden="true"><span class="pp-bar__dots"><i></i><i></i><i></i></span><span class="pp-bar__url">${esc(url)}</span></div>`;

/* ── Hero: the page as a visitor sees it ─────────────────────────────────────────────────────────────────────────────── */
const HERO_STAGE = `<div class="win pp-win pp-hero">
  ${browserBar('happier.dev/@mira')}
  <div class="only-wide">${pic('hero', 'Mira Okafor’s public profile: a planet band, her name and bio, then 90 days of activity as a Sky of days with a 23-day streak.', true)}</div>
  <div class="only-narrow">${pic('hero-phone', 'Mira Okafor’s public profile on a phone: the planet band, her name and bio, then the Sky of days.', true)}</div>
</div>`;

/* ── Try it: starting layouts and the public items that feed them ─────────────────────────────────────────────────────── */
// The four starting layouts in order, with each block's size (publicProfileWidgetPresetsV1.ts).
const PRESETS = [
  {
    id: 'minimal',
    label: 'Minimal',
    blocks: [
      ['totals', 'full'],
      ['days', 'full'],
      ['crew', 'm'],
      ['planet', 'm'],
    ],
  },
  {
    id: 'dataRich',
    label: 'Data-rich',
    blocks: [
      ['days', 'full'],
      ['crew', 'm'],
      ['shipped', 'm'],
      ['orbit', 'full'],
    ],
  },
  {
    id: 'story',
    label: 'Story',
    blocks: [
      ['planet', 'm'],
      ['shipped', 'm'],
      ['days', 'full'],
      ['orbit', 'm'],
      ['crew', 'm'],
    ],
  },
  {
    id: 'nightOwl',
    label: 'Night owl',
    blocks: [
      ['hours', 'full'],
      ['totals', 'full'],
      ['tide', 'm'],
      ['parallel', 'm'],
    ],
  },
];
const TITLES = {
  totals: 'Totals',
  days: 'Sky of days',
  crew: 'Crew',
  planet: 'Your planet',
  shipped: 'Shipped',
  orbit: 'Orbit',
  hours: 'When agents work',
  tide: 'Week tide',
  parallel: 'Peak parallel',
};
// Which public item each block needs (usageDependencies). Totals, Your planet and Peak parallel draw from figures that stay public here.
const NEEDS = {
  days: 'calendar',
  crew: 'agentMix',
  orbit: 'agentMix',
  shipped: 'mergedPrs',
  hours: 'punch',
  tide: 'punch',
};
// Public items with their app labels (PUBLIC_PROFILE_FIELD_COPY_EN) and their default (DEFAULT_PUBLIC_PROFILE_POLICY_V1).
const FIELDS = [
  { id: 'calendar', label: 'Activity levels', on: true },
  { id: 'agentMix', label: 'Agent mix', on: true },
  { id: 'mergedPrs', label: 'Linked merged pull requests', on: true },
  { id: 'punch', label: 'Hours of the week', on: false },
];

function blockHTML(id, size, vp, presetId) {
  const file =
    id === 'orbit' && size === 'm' && vp === 'wide'
      ? 'blk-orbit-m'
      : `blk-${id}`;
  const body =
    id === 'totals'
      ? `<span class="pp-totals" data-variant="all">${pic(`${file}-${vp}`)}</span><span class="pp-totals" data-variant="np">${pic(`blk-totals-np-${vp}`)}</span>`
      : pic(`${file}-${vp}`);
  return `<div class="pp-blk" data-blk="${id}" data-size="${size}" data-preset="${presetId}">${body}</div>`;
}

function pageHTML(vp) {
  const blocks = PRESETS.flatMap((p) =>
    p.blocks.map(([id, size]) => blockHTML(id, size, vp, p.id)),
  ).join('');
  return `<div class="pp-page pp-page--${vp}">${pic(`head-${vp}`)}<div class="pp-grid">${blocks}</div>${pic(`foot-${vp}`)}</div>`;
}

const fieldRow = (f) =>
  auiRow({
    title: esc(f.label),
    right: `<button type="button" class="pp-sw" role="switch" aria-checked="${f.on}" aria-label="${esc(f.label)}" data-pp-field="${f.id}">${auiToggle(f.on)}</button>`,
  });

const ppFirstState = () => ({
  preset: 'dataRich',
  fields: new Set(FIELDS.filter((f) => f.on).map((f) => f.id)),
});
const ppList = (xs) =>
  xs.length < 2
    ? xs.join('')
    : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
/** What visitors see under a preset and field choice: the line under the controls (render() below). The server HTML
 *  carries the first state's line, so the panel does not grow when the script arrives. */
const ppSays = (state) => {
  const preset = PRESETS.find((p) => p.id === state.preset);
  const labelOf = (id) => FIELDS.find((f) => f.id === id)?.label || id;
  const shown = preset.blocks
    .filter(([id]) => !NEEDS[id] || state.fields.has(NEEDS[id]))
    .map(([id]) => TITLES[id]);
  const hiddenBy = new Map();
  preset.blocks.forEach(([id]) => {
    const need = NEEDS[id];
    if (need && !state.fields.has(need))
      hiddenBy.set(need, [...(hiddenBy.get(need) || []), TITLES[id]]);
  });
  const hidden = [...hiddenBy].map(
    ([need, titles]) =>
      `${ppList(titles)} ${titles.length > 1 ? 'stay' : 'stays'} off the page while ${labelOf(need)} is private.`,
  );
  const prs =
    !state.fields.has('mergedPrs') &&
    preset.blocks.some(([id]) => id === 'totals')
      ? ' Totals drops its merged pull requests figure.'
      : '';
  return `Visitors see ${ppList(shown)}.${hidden.length ? ` ${hidden.join(' ')}` : ''}${prs}`;
};

/** The line keeps the height of its longest wording (engines/reserve.js): every preset with every mix of public items is
 *  64 lines, so the page ships the few longest, which are the ones that wrap furthest. */
const ppLongestSays = () => {
  const subsets = FIELDS.reduce((acc, f) => acc.flatMap((xs) => [xs, [...xs, f.id]]), [[]]);
  const all = PRESETS.flatMap((p) => subsets.map((xs) => ppSays({ preset: p.id, fields: new Set(xs) })));
  return [...new Set(all)].sort((a, b) => b.length - a.length).slice(0, 4);
};

const TRY_HTML = `<div class="pp-try" data-pp>
  <div class="pp-try__stage">
    <div class="win pp-win pp-try__win">
      ${browserBar('happier.dev/@mira')}
      <div class="pp-try__scroll" tabindex="0" aria-label="Public page preview">
        <div class="only-wide">${pageHTML('wide')}</div>
        <div class="only-narrow">${pageHTML('phone')}</div>
      </div>
    </div>
  </div>
  <div class="pp-try__side aui"><div class="aui-body">
    <div class="aui-group"><p class="aui-group__t" id="pp-layout-h">Start from</p>
    <div class="ed-seg pp-try__seg" role="radiogroup" aria-labelledby="pp-layout-h">${PRESETS.map(
      (p) =>
        `<button type="button" role="radio" aria-checked="${p.id === 'dataRich'}" tabindex="${p.id === 'dataRich' ? 0 : -1}" data-pp-preset="${p.id}">${esc(p.label)}</button>`,
    ).join('')}</div></div>
    ${auiGroup({ title: 'Public on your page', rows: FIELDS.map(fieldRow) })}
    ${auiGroup({
      rows: [
        auiRow({
          g: 'lock',
          title: 'Private repositories',
          sub: 'Always left out',
        }),
        auiRow({
          g: 'lock',
          title: 'Prompts, code and costs',
          sub: 'Never part of a profile',
        }),
      ],
    })}
    <p class="pp-say ed-reserve"><span data-pp-say aria-live="polite">${ppSays(ppFirstState())}</span>${reserveHTML(ppLongestSays())}</p>
  </div></div>
</div>`;

function mountTry(sec) {
  const root = sec.querySelector('[data-pp]');
  if (!root) return;
  const state = ppFirstState();
  const presetBtns = [...root.querySelectorAll('[data-pp-preset]')];
  const switches = [...root.querySelectorAll('[data-pp-field]')];
  const blocks = [...root.querySelectorAll('.pp-blk')];
  const say = root.querySelector('[data-pp-say]');
  const scroller = root.querySelector('.pp-try__scroll');

  const render = () => {
    presetBtns.forEach((b) => {
      const on = b.dataset.ppPreset === state.preset;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    switches.forEach((s) => {
      const on = state.fields.has(s.dataset.ppField);
      s.setAttribute('aria-checked', String(on));
      s.querySelector('.aui-switch')?.toggleAttribute('data-on', on);
    });
    blocks.forEach((b) => {
      const need = NEEDS[b.dataset.blk];
      b.hidden =
        b.dataset.preset !== state.preset ||
        (need ? !state.fields.has(need) : false);
      b.querySelectorAll('.pp-totals').forEach((v) => {
        v.hidden =
          (v.dataset.variant === 'np') === state.fields.has('mergedPrs');
      });
    });
    if (say) say.textContent = ppSays(state);
  };

  presetBtns.forEach((b, i) => {
    const pick = (id) => {
      state.preset = id;
      render();
      if (scroller) scroller.scrollTop = 0;
    };
    b.addEventListener('click', () => pick(b.dataset.ppPreset));
    b.addEventListener('keydown', (e) => {
      const next = {
        ArrowRight: i + 1,
        ArrowDown: i + 1,
        ArrowLeft: i - 1,
        ArrowUp: i - 1,
        Home: 0,
        End: presetBtns.length - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const target = presetBtns[(next + presetBtns.length) % presetBtns.length];
      pick(target.dataset.ppPreset);
      target.focus({ preventScroll: true });
    });
  });
  switches.forEach((s) =>
    s.addEventListener('click', () => {
      const id = s.dataset.ppField;
      if (state.fields.has(id)) state.fields.delete(id);
      else state.fields.add(id);
      render();
    }),
  );
  render();
}

/* ── Gallery: the profile-eligible chart bodies ──────────────────────────────────────────────────────────────────────── */
const DEFAULT_ON = new Set([
  'Activity levels',
  'Agent mix',
  'Tokens',
  'Active days',
  'Agent hours',
  'Linked merged pull requests',
  'Streaks',
  'Peak parallel',
]);
const G = (id, uses, wide = false) => ({ id, uses, wide });
const GALLERY = [
  {
    id: 'rhythm',
    label: 'Rhythm',
    items: [
      G('ninety', ['Activity levels']),
      G('tide', ['Hours of the week']),
      G('skyline', ['Activity levels']),
      G('rings', ['Activity levels']),
    ],
  },
  {
    id: 'agents',
    label: 'Agents',
    items: [
      G('river', ['Weekly agent mix']),
      G('constellation', ['Agent mix']),
      G('moons', ['Agent mix', 'Days per agent']),
      G('orbit', ['Agent mix']),
    ],
  },
  {
    id: 'work',
    label: 'Turns and totals',
    items: [
      G('galaxy', ['Turn lengths']),
      G('runLength', ['Turn lengths']),
      G('records', ['Active days', 'Streaks', 'Peak parallel', 'Turn lengths']),
      G('totals', [
        'Tokens',
        'Active days',
        'Agent hours',
        'Linked merged pull requests',
        'Streaks',
        'Peak parallel',
      ]),
    ],
  },
  {
    id: 'planets',
    label: 'Planets',
    items: [
      G('planet', ['Active days', 'Peak parallel', 'Streaks']),
      G('atmosphere', ['Weekly peaks']),
      G('machines', ['Kinds of machines']),
      G('surface', ['Activity levels']),
    ],
  },
];
const NAMES = {
  hours: 'When agents work',
  ninety: 'Ninety planets',
  tide: 'Week tide',
  skyline: 'Weeks skyline',
  rings: 'Ringed by streaks',
  river: 'Agent river',
  constellation: 'Constellation',
  moons: 'Moons',
  orbit: 'Orbit',
  galaxy: 'Galaxy',
  runLength: 'Run length',
  records: 'Personal records',
  totals: 'Totals',
  planet: 'Your planet',
  atmosphere: 'Atmosphere',
  machines: 'Machines',
  surface: 'Days on the surface',
};

const galleryItem = (g) => {
  const off = g.uses.filter((u) => !DEFAULT_ON.has(u));
  const note = off.length
    ? `${off.join(' and ')} ${off.length > 1 ? 'start' : 'starts'} private until you share ${off.length > 1 ? 'them' : 'it'}`
    : 'On by default';
  return `<figure class="pp-gal__item${g.wide ? ' pp-gal__item--wide' : ''}">
    <div class="pp-gal__shot"><div class="only-wide">${pic(`g-${g.id}-wide`, `${NAMES[g.id]} on a public profile.`)}</div><div class="only-narrow">${pic(`g-${g.id}-phone`, `${NAMES[g.id]} on a public profile.`)}</div></div>
    <figcaption><b>Draws from ${esc(g.uses.join(', '))}</b><span>${esc(note)}</span></figcaption>
  </figure>`;
};

const GALLERY_HTML = `<div class="pp-gal" data-pp-gal>
  <div class="ed-seg pp-gal__tabs" role="tablist" aria-label="Chart families">${GALLERY.map(
    (t, i) =>
      `<button type="button" role="tab" id="pp-tab-${t.id}" aria-controls="pp-panel-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-pp-tab="${t.id}">${esc(t.label)}</button>`,
  ).join('')}</div>
  <div class="pp-gal__stage">${GALLERY.map(
    (t, i) =>
      `<div class="pp-gal__panel" role="tabpanel" id="pp-panel-${t.id}" aria-labelledby="pp-tab-${t.id}"${i === 0 ? ' data-on' : ''}>${t.items.map(galleryItem).join('')}</div>`,
  ).join('')}</div>
</div>`;

function mountGallery(sec) {
  const root = sec.querySelector('[data-pp-gal]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-pp-tab]')];
  const panels = [...root.querySelectorAll('[role="tabpanel"]')];
  const pick = (id) => {
    tabs.forEach((t) => {
      const on = t.dataset.ppTab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p) => p.toggleAttribute('data-on', p.id === `pp-panel-${id}`));
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t.dataset.ppTab));
    t.addEventListener('keydown', (e) => {
      const next = {
        ArrowRight: i + 1,
        ArrowLeft: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const target = tabs[(next + tabs.length) % tabs.length];
      pick(target.dataset.ppTab);
      target.focus();
    });
  });
}

/* ── Card and badges in a README (real SVG output and buildPublicProfileEmbed snippets) ─────────────────────────────── */
const BADGE_LABEL = {
  tokens: 'Happier: 1.4B tokens',
  'agent-time': 'Happier: 512h agent time',
  'merged-prs': 'Happier: 63 merged PRs',
  streak: 'Happier: 23 day streak',
  'peak-parallel': 'Happier: 7 peak parallel',
};
// Every badge is 187 x 20 (publicProfileSvg.ts).
const badge = (m) => svgPair(`badge-${m}`, 187, 20, BADGE_LABEL[m]);
const SNIPPETS = {
  url: [
    'https://happier.dev/@mira/badge/tokens.svg?theme=auto',
    'https://happier.dev/@mira/badge/streak.svg?theme=auto',
    'https://happier.dev/@mira/card.svg?theme=auto',
  ],
  markdown: [
    '[![tokens · @mira · happier\\.dev](<https://happier.dev/@mira/badge/tokens.svg?theme=auto>)](<https://happier.dev/@mira>)',
    '[![streak · @mira · happier\\.dev](<https://happier.dev/@mira/badge/streak.svg?theme=auto>)](<https://happier.dev/@mira>)',
    '[![@mira · happier\\.dev](<https://happier.dev/@mira/card.svg?theme=auto>)](<https://happier.dev/@mira>)',
  ],
  html: [
    '<a href="https://happier.dev/@mira"><img src="https://happier.dev/@mira/badge/tokens.svg?theme=auto" alt="tokens · @mira · happier.dev"></a>',
    '<a href="https://happier.dev/@mira"><img src="https://happier.dev/@mira/badge/streak.svg?theme=auto" alt="streak · @mira · happier.dev"></a>',
    '<a href="https://happier.dev/@mira"><img src="https://happier.dev/@mira/card.svg?theme=auto" alt="@mira · happier.dev"></a>',
  ],
  picture: [
    '<a href="https://happier.dev/@mira"><picture><source media="(prefers-color-scheme: dark)" srcset="https://happier.dev/@mira/card.svg?theme=dark"><source media="(prefers-color-scheme: light)" srcset="https://happier.dev/@mira/card.svg?theme=light"><img src="https://happier.dev/@mira/card.svg?theme=auto" alt="@mira · happier.dev"></picture></a>',
  ],
};
const SYNTAXES = [
  ['markdown', 'Markdown'],
  ['html', 'HTML'],
  ['picture', 'Light and dark'],
  ['url', 'URL'],
];
const snippet = (k) => SNIPPETS[k].join('\n');

const EMBED_HTML = `<div class="pp-emb" data-pp-emb>
  <div class="pp-readme" role="img" aria-label="A repository README with tokens, streak and merged PRs badges under its title and a Happier activity card further down.">
    <p class="pp-readme__file" aria-hidden="true">${auiIcon('book', 14)}<span>README.md</span></p>
    <div class="pp-readme__body" aria-hidden="true">
      <p class="pp-readme__h1">tidepool</p>
      <p class="pp-readme__badges">${badge('tokens')}${badge('streak')}${badge('merged-prs')}</p>
      <p class="pp-readme__p">A sync engine for big repositories: conflict-free merges, offline first, and fast on a phone.</p>
      <p class="pp-readme__h2">How it’s built</p>
      <p class="pp-readme__p">Most of tidepool is written with coding agents, run from Happier. Here is the last 90 days.</p>
      <p class="pp-readme__card">${svgPair('card', 495, 195, 'Happier activity card for @mira')}</p>
    </div>
  </div>
  <div class="pp-emb__side">
    <p class="pp-try__h">Five badges</p>
    <ul class="pp-emb__badges">${['tokens', 'agent-time', 'merged-prs', 'streak', 'peak-parallel'].map((m) => `<li>${badge(m)}</li>`).join('')}</ul>
    <p class="pp-try__h" id="pp-syntax-h">Copy as</p>
    <div class="ed-seg pp-try__seg" role="radiogroup" aria-labelledby="pp-syntax-h">${SYNTAXES.map(
      ([k, l], i) =>
        `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-pp-syntax="${k}">${esc(l)}</button>`,
    ).join('')}</div>
    <div class="ed-code pp-emb__code"><div class="ed-code__bar"><span data-pp-snippet-title>Badges and card</span><button type="button" data-copy="${esc(snippet('markdown'))}" aria-label="Copy snippet"><span class="label">Copy</span></button></div><pre class="ed-reserve"><code data-pp-snippet>${esc(snippet('markdown'))}</code>${reserveHTML(SYNTAXES.map(([k]) => esc(snippet(k))), 'code')}</pre></div>
  </div>
</div>`;

function mountEmbeds(sec) {
  const root = sec.querySelector('[data-pp-emb]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-pp-syntax]')];
  const code = root.querySelector('[data-pp-snippet]');
  const title = root.querySelector('[data-pp-snippet-title]');
  const copy = root.querySelector('button[data-copy]');
  const pick = (k) => {
    btns.forEach((b) => {
      const on = b.dataset.ppSyntax === k;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    if (code) code.textContent = snippet(k);
    if (copy) copy.dataset.copy = snippet(k);
    if (title)
      title.textContent =
        k === 'picture'
          ? 'Card that follows light and dark'
          : 'Badges and card';
  };
  btns.forEach((b, i) => {
    b.addEventListener('click', () => pick(b.dataset.ppSyntax));
    b.addEventListener('keydown', (e) => {
      const next = {
        ArrowRight: i + 1,
        ArrowLeft: i - 1,
        Home: 0,
        End: btns.length - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const target = btns[(next + btns.length) % btns.length];
      pick(target.dataset.ppSyntax);
      target.focus();
    });
  });
}

/* ── Spotlight app recreations, built from the real settings screens and their English strings ───────────────────────── */
/* ── R21 · Published designs on the profile (#published-designs) ──────────────────────────────────────────────────────
   Owner ruling 2026-12-07: creators are found through the Store and through public profiles (Design Plan B §1; the
   profile's store_published presentation). One idea: a visitor opens one of @mira's published designs and gets its
   import sheet with Use in Happier. Every item is opt-in; nothing private appears. Static until a card is clicked. */
const PPD_ITEMS = [
  { id: 'pricing', t: 'Pricing table', k: 'Design template', lic: 'CC BY 4.0', n: '3 frames · Desktop and phone' },
  { id: 'docs', t: 'Docs starter system', k: 'Design system', lic: 'MIT', n: '42 style values · 18 components' },
];
const ppdThumb = (id) =>
  id === 'pricing'
    ? '<span class="ppd__th ppd__th--pricing" aria-hidden="true"><i></i><i class="is-pop"></i><i></i></span>'
    : '<span class="ppd__th ppd__th--docs" aria-hidden="true"><b>Aa</b><span><i></i><i></i><i></i><i></i></span></span>';
const PUBLISHED_HTML = `<div class="win pp-win ppd" data-ppd>
  ${browserBar('happier.dev/@mira')}
  <div class="ppd__body">
    <p class="ppd__who"><span class="ppd__av" aria-hidden="true">M</span><span><b>Mira Okafor</b><small>@mira · Published designs</small></span></p>
    <ul class="ppd__grid">${PPD_ITEMS.map(
      (it) =>
        `<li><button type="button" class="ppd__card" data-ppd-open="${it.id}" aria-haspopup="dialog">${ppdThumb(it.id)}<span class="ppd__ct"><b>${esc(it.t)}</b><small>${esc(it.k)} · ${esc(it.lic)}</small></span></button></li>`,
    ).join('')}</ul>
    ${PPD_ITEMS.map(
      (it) => `<div class="ppd__sheet" role="dialog" aria-label="${esc(it.t)}" data-ppd-sheet="${it.id}" hidden>
      ${ppdThumb(it.id)}
      <p class="ppd__st"><b>${esc(it.t)}</b><small>${esc(it.k)} · by @mira</small></p>
      <p class="ppd__tags"><span>${esc(it.lic)}</span>${esc(it.n)}</p>
      <p class="ppd__acts"><button type="button" class="ppd__btn" data-ppd-close>Close</button><button type="button" class="ppd__btn ppd__btn--solid" data-ppd-use>Use in Happier</button></p>
      <p class="ppd__done" data-ppd-done hidden>${auiIcon('check', 13)}<span>An editable copy is in your Works.</span></p>
    </div>`,
    ).join('')}
  </div>
</div>`;

function mountPublished(sec) {
  const root = sec.querySelector('[data-ppd]');
  if (!root) return;
  const sheets = [...root.querySelectorAll('[data-ppd-sheet]')];
  let opener = null;
  const close = () => {
    sheets.forEach((s) => (s.hidden = true));
    root.removeAttribute('data-open');
    opener?.focus();
  };
  root.querySelectorAll('[data-ppd-open]').forEach((b) =>
    b.addEventListener('click', () => {
      opener = b;
      root.setAttribute('data-open', '');
      sheets.forEach((s) => (s.hidden = s.dataset.ppdSheet !== b.dataset.ppdOpen));
      root.querySelector(`[data-ppd-sheet="${b.dataset.ppdOpen}"] [data-ppd-use]`)?.focus();
    }),
  );
  sheets.forEach((s) => {
    s.querySelector('[data-ppd-close]')?.addEventListener('click', close);
    s.querySelector('[data-ppd-use]')?.addEventListener('click', (e) => {
      e.currentTarget.disabled = true;
      s.querySelector('[data-ppd-done]').hidden = false;
      s.querySelector('.ppd__acts').hidden = true;
    });
    s.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
  });
}

const PUBLIC_DATA_SHEET = `<div class="aui pp-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'What’s public',
    desc: 'You choose each item on the page itself. Items you share also appear in badges and the public JSON.',
    rows: [
      auiRow({
        title: 'Period',
        sub: 'Last 90 days, for every number, badge and card',
      }),
      auiRow({
        title: 'Totals, streaks, activity levels, agent mix',
        sub: 'On when you first prepare the page',
        chev: true,
      }),
      auiRow({
        title: 'Bio, links and projects',
        sub: 'Off until you add them',
        meta: 'Off',
      }),
    ],
  })}
  ${auiGroup({
    title: 'Never part of your page',
    rows: [
      auiRow({
        g: 'lock',
        title: 'Prompts, code and file paths',
        meta: 'Excluded',
      }),
      auiRow({
        g: 'lock',
        title: 'Money and private repositories',
        meta: 'Excluded',
      }),
      auiRow({
        g: 'lock',
        title: 'Team usage',
        sub: 'Usage through a Team or a company subscription',
        meta: 'Excluded',
      }),
    ],
  })}
</div></div>`;

const CONTROL_SHEET = `<div class="aui pp-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Your page',
    rows: [
      auiRow({
        title: 'Link',
        sub: 'happier.dev/@mira',
        right: auiBtn('Open page'),
      }),
      auiRow({
        title: 'Status',
        sub: 'Published · synced 2 h ago',
        right: auiBtn('Sync now'),
      }),
      auiRow({
        title: 'Handle',
        sub: '@mira · also your username for Friends',
        right: auiBtn('Change'),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Search engines',
    rows: [
      auiRow({
        title: 'Let search engines index your page',
        sub: 'Off: people reach it only through its link',
        right: auiToggle(false),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Pause or remove',
    rows: [
      auiRow({
        title: 'Pause profile',
        sub: 'Keeps your link; visitors see a paused page',
        right: auiBtn('Pause'),
      }),
      auiRow({
        title: 'Unpublish',
        sub: 'Deletes the public record and its badges',
        right: auiBtn('Unpublish…', 'danger'),
      }),
    ],
  })}
</div></div>`;

const MODERATION_SHEET = `<div class="aui pp-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Public profile',
    desc: 'Their page on this Home’s public address. Restricting takes it down for everyone and shows them your reason.',
    rows: [
      auiRow({ g: 'user', title: 'Mira Okafor', sub: '@mira · Published' }),
      auiRow({
        g: 'lock',
        title: 'Restrict page',
        sub: 'Visitors see an unavailable page',
        right: auiBtn('Restrict', 'danger'),
      }),
      auiRow({
        g: 'tag',
        title: 'Reclaim username',
        sub: 'Frees @mira and unpublishes the page',
        right: auiBtn('Reclaim…'),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Activity',
    rows: [
      auiRow({
        g: 'clock',
        title: 'Public profile restored',
        sub: 'By Sam · “Report reviewed, no issue”',
        meta: 'Yesterday',
      }),
    ],
  })}
</div></div>`;

/* ── Main Page Data Export ───────────────────────────────────────────────────────────────────────────────────────────── */
export default {
  docs: 'https://docs.happier.dev/accounts/public-profiles',

  hero: {
    layout: 'center',
    title:
      'Show what you build with agents. Keep how you build it to yourself.',
    lede: 'A public page drawn with the same charts as your Usage page: your rhythm, your agents, your streaks. You pick every chart and every figure. Prompts, code, file paths and private repositories are never part of it.',
    stage: HERO_STAGE,
    cap: 'A real public page at happier.dev/@mira, for a fictional developer: 90 days in the Sky of days layout.',
    disc: '0.5,0.12,1.1',
  },

  sections: [
    /* 1. Four ways to share */
    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'Four ways to share',
      title: 'Share the shape of your work, not the work itself',
      items: [
        {
          icon: 'homes',
          href: '#try',
          title: 'A public page at your username',
          text: 'Pick a starting layout, then the charts you like. Off until you review the page and choose Publish.',
        },
        {
          icon: 'image',
          href: '#cards',
          title: 'A card and badges',
          text: 'Drop a badge in a README or the card in a post. They read the page you published, never your private Usage.',
        },
        {
          icon: 'bookmark',
          href: '/features/boards',
          title: 'Snapshots for your team',
          text: 'Want your team to see it rather than the internet? Post a fixed snapshot to a shared board instead.',
        },
        {
          icon: 'lock',
          href: '#privacy',
          title: 'Private by default',
          text: 'Hide any item everywhere at once, pause the page, or unpublish it. Nothing goes public on its own.',
        },
      ],
    },

    /* 2. Try it: layouts plus the public items behind them */
    {
      type: 'custom',
      id: 'try',
      eyebrow: 'Try it',
      title: 'Pick a layout. Choose what stays private.',
      lede: 'Four starting layouts, drawn from one fictional profile. A chart only appears when every item it needs is public, and turning an item off takes it off the page, the JSON, the badges and the card.',
      html: TRY_HTML,
      mount: mountTry,
    },

    /* 3. The chart gallery */
    {
      type: 'custom',
      id: 'charts',
      eyebrow: 'The charts',
      title: 'The charts from your Usage page, on your public page',
      lede: 'Every chart a profile can show, drawn by the same components as your private Usage page. Each one reads only the items you made public.',
      html: GALLERY_HTML,
      mount: mountGallery,
    },

    /* 4. Card and badges in context */
    {
      type: 'custom',
      id: 'cards',
      eyebrow: 'Card & badges',
      title: 'Put your numbers in a README',
      lede: 'Badges for tokens, agent time, merged PRs, streak and peak parallel, plus a card with your name and three figures. Each renders from the page you published, so a hidden figure stops rendering instead of showing an old number.',
      html: EMBED_HTML,
      mount: mountEmbeds,
    },

    /* 4b. Published designs (R21) */
    {
      type: 'custom',
      id: 'published-designs',
      label: 'Showcase the designs you publish to the Store',
      html: `<div class="ed-spot ed-spot--flip ppd-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">DESIGN PROFILES</p><h3 id="published-designs-h">Showcase the designs you publish to the Store</h3><p>Pin chosen designs and design systems to your @handle page so visitors can inspect them and import an editable copy into Happier.</p><ul class="ed-spot__pts"><li>Alongside your coding activity, your public profile can display designs and design systems you have published to the Store. Every item is opt-in: private Works, drafts, and team projects never appear on your profile.</li><li>Visitors click any card on your <code>@handle</code> page to open its Store listing, check the licence, and import an editable copy into their own Happier workspace.</li></ul><a class="ed-quiet" href="/features/design#community-sharing">See how Design sharing works <span class="arrow" aria-hidden="true">→</span></a></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage ppd-stage" data-palette="sand" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${PUBLISHED_HTML}</div></figure></div>`,
      mount: mountPublished,
    },

    /* 5. How it works */
    {
      type: 'spotlights',
      id: 'how',
      label: 'How public profiles work',
      items: [
        {
          id: 'what-is-public',
          eyebrow: 'What visitors see',
          title: 'Activity, not content',
          text: 'Profile facts are prepared from your usage counters and shown to you before Publish. Money, prompts, file paths, private repository names and known Team usage are left out before a visitor could ever ask for them.',
          points: [
            'Your name, totals, streaks, activity levels and agent mix start selected; bio, links, hours of the week and projects start off',
            'The calendar shows activity levels, not daily amounts',
            'Missing data shows as unavailable, never as a measured zero',
          ],
          pic: {
            html: PUBLIC_DATA_SHEET,
            ar: 1.05,
            w: 520,
            alt: 'What’s public: the period, the items on by default, and prompts, code, money, private repositories and Team usage always excluded.',
          },
        },
        {
          id: 'privacy',
          eyebrow: 'Private by default',
          title: 'Off until you publish. Gone when you unpublish.',
          text: 'Before anything goes live you see the prepared page: the facts, the exact preview image and the public address. After that, layout and look changes stay private drafts until you Apply them, and Undo can put the previous edition back.',
          points: [
            'Turning an item off hides it on the page, in JSON, on badges and on the card',
            'The daily refresh only updates figures you already allowed. It never adds items or resumes a paused page',
            'Copies someone already saved or pasted elsewhere cannot be recalled, so review before you publish',
          ],
          pic: {
            html: CONTROL_SHEET,
            ar: 0.98,
            w: 520,
            alt: 'Public profile settings: link, status, handle, search engine indexing off, and Pause or Unpublish.',
          },
        },
        {
          id: 'moderation',
          eyebrow: 'For Home admins',
          title: 'Moderation that stays on your Home',
          text: 'On a self-hosted Home, admins can restrict or restore an Account’s profile with a reason, from that person’s page in Home administration. The change is recorded in Activity, and ordinary Account changes cannot undo it. Reclaiming a username is a separate, deliberate step.',
          points: [
            'Report on a public page opens your Home’s operator contact',
            'Restricting a profile leaves the Account and username intact',
            'Operators can switch public profiles off for the whole Home',
          ],
          pic: {
            html: MODERATION_SHEET,
            ar: 1.15,
            w: 520,
            alt: 'Home administration: Restrict page and Reclaim username for one account, with the change recorded in Activity.',
          },
        },
      ],
    },

    /* 6. Details */
    {
      type: 'extras',
      id: 'details',
      eyebrow: 'Details',
      title: 'Small things that keep it accurate',
      items: [
        {
          icon: 'palette',
          title: 'Your layout, your look',
          text: 'Arrange blocks and pick a background. Changes stay private until you Apply them.',
        },
        {
          icon: 'image',
          title: 'Pictures you check first',
          text: 'Picking and previewing an image happens on your device. Publish shows the exact image that will be public.',
        },
        {
          icon: 'team',
          title: 'One username with Friends',
          text: 'Profiles and Friends share your username. Rename it and the page moves with you.',
        },
        {
          icon: 'lock',
          title: 'Your encryption is untouched',
          text: 'The public page is a separate copy. Publishing never changes your Account encryption or uploads keys.',
        },
        {
          icon: 'gauge',
          title: 'Lower bounds are labelled',
          text: 'A total built only from measured parts is marked as a lower bound, not rounded into a claim.',
        },
        {
          icon: 'search',
          title: 'Not indexed by default',
          text: 'Pages ask search engines to skip them. Anyone with the link can still read them.',
        },
        {
          icon: 'heart',
          title: 'Supporter ring',
          text: 'Supporters can show a ring and label on their profile. It is its own item, so it can stay off.',
        },
        {
          icon: 'markdown',
          title: 'Paste-ready snippets',
          text: 'Copy a badge or card as a URL, Markdown, HTML or a picture tag that follows light and dark.',
        },
        {
          icon: 'bookmark',
          href: '/features/boards',
          title: 'Team snapshots on Boards',
          text: 'A snapshot keeps its as-of time and never reads again. Good for a weekly review.',
        },
      ],
    },

    /* 7. FAQ */
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'What people ask before they publish',
      items: [
        [
          'Does choosing a username make my profile public?',
          'No. A username on its own publishes nothing. Your page goes live only after you review the prepared edition and choose Publish.',
        ],
        [
          'Can visitors see my code, prompts or repositories?',
          'Prompts, replies, code, file paths and money are never part of a profile. Projects start off; when you add some, Happier checks each repository and leaves out the ones it knows are private, telling you how many it skipped.',
        ],
        [
          'Does work for my company show up?',
          'Usage through a Happier Team or a confirmed company subscription is left out. Other usage, including API-key usage and imported history with unknown ownership, counts the same way it does on your private Usage page.',
        ],
        [
          'Could someone work out my exact numbers?',
          'The charts show activity levels, not amounts, but they do reveal which days and hours you were active. A weekly agent mix next to public token totals can let someone estimate amounts, so switch off whichever you would rather keep vague.',
        ],
        [
          'What happens when I unpublish?',
          'The public edition is erased, and the page, JSON, badges and card stop serving it. Your username and private drafts stay. Copies someone already saved, pasted into a README or unfurled in a chat cannot be pulled back.',
        ],
        [
          'Does it work on a self-hosted Home?',
          'Yes, once the operator sets a public address and a report contact. Operators can also switch public profiles off for the whole Home and moderate individual profiles from Home administration.',
        ],
      ],
    },
  ],

  /* 8. Close */
  close: {
    title: 'Share your streak. Keep your source.',
    text: 'A public page, a card and badges built from your real usage, with a switch for every item and nothing published until you say so.',
    gaTitle: 'Share your streak. Keep your source.',
    gaText:
      'A public page, a card and badges built from your real usage, with a switch for every item and nothing published until you say so.',
  },
};
