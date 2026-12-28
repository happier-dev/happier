// Machines and sandboxes: every computer an agent can work on. A live scene opens each chapter (../scenes/machines); the real
// screenshots, demos and facts follow it. Creating, securing and updating servers belongs to ./servers.js.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { pickerFigure, providerOrbitHTML } from '../engines/machine-picker.js';
import { PROVIDERS, PROVIDER_COUNT, providerNames, listNames } from '../engines/machine-providers.js';
import { head, you, say, tools, composer, mark, icon, spin, seg, state, row as auiRow, group as auiGroup, choices as auiChoices, event as auiEvent, digest as auiDigest } from '../engines/aui.js';
import * as board from '../scenes/machines/board.js';
import * as bubble from '../scenes/machines/bubble.js';
import * as floor from '../scenes/machines/floor.js';
import * as grade from '../scenes/machines/grade.js';
import * as guard from '../scenes/machines/guard.js';
import * as guests from '../scenes/machines/guests.js';
import * as pool from '../scenes/machines/pool.js';
import * as rooms from '../scenes/machines/rooms.js';
import * as sand from '../scenes/machines/sand.js';
import * as tape from '../scenes/machines/tape.js';
import * as visit from '../scenes/machines/visit.js';

// Verified 2x lab assets already in r11/assets/lab/
const ISOLATION_PAGE = { lab: 'machines/isolation-page', size: [2880, 1892] };
// The Project files popover with the composer it belongs to: the text field, chip row, send button and the outcome line
// above the open menu (source px, 2x frame). Phones keep the composer's left edge and text so the menu stays readable.
const FILESPLACE_OPEN = { lab: 'machines/filesplace-open', size: [2880, 1520], crop: [748, 524, 1480, 990], mcrop: [748, 524, 1020, 990] };
const FILEBACK_REVIEW = { lab: 'machines/fileback-review', size: [2880, 1920] };
// Focused crops (source px, 2x frames). `mcrop` is the tighter crop phones use, so the text stays readable at 390px.
const ISOLATION_FOCUS = { ...ISOLATION_PAGE, crop: [727, 274, 1707, 900], mcrop: [740, 560, 840, 500] };
const FILEBACK_SHEET = { ...FILEBACK_REVIEW, crop: [628, 334, 1720, 1474], mcrop: [640, 176, 820, 930] };
const BROWSE_DIALOG = { lab: 'remote-workspaces/browse-tree', size: [2880, 1880], crop: [800, 160, 1280, 1155], mcrop: [800, 160, 820, 900] };
// Real 0.3 capture (1x, laid out in 2880 space): the Machines page with its table and the Machine health card.
const MACHINES_HEALTH = { real: 'machines-settings.hero', crop: [612, 318, 1656, 1244], mcrop: [640, 990, 830, 560] };

// Round 11's own WebP exports in /r11/media/machines/ are 1x (1440 px wide app windows), so `density: 1` lets them render
// at their real pixel size instead of half of it. Each crop is the part its tab talks about.
// The preset header, its Setup (what goes into the image) and the Prepare ahead group: image ready, cost, time saved.
const PRESET_READY = { r11: 'machines/preset-ready', size: [1440, 1080], density: 1, crop: [468, 52, 840, 500] };
const WORKFLOW_CARD = { r11: 'machines/workflow-card', size: [1440, 720], density: 1, crop: [330, 60, 830, 420] };
// The top of the Isolation page's own column: who may change where work runs, and where each kind of session runs.
const TEAMS_MEMBER = { r11: 'machines/teams-member', size: [1440, 1037], density: 1, crop: [362, 160, 846, 476] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── Brand wall (#providers): every bundled machine provider as a dotted mark with its name, from the shared list. ── */
const PROVIDERS_LABEL = `${PROVIDER_COUNT} local runtimes, cloud sandboxes and server provisioners`;
const providersHTML = () => `<div class="ed-eco ed-eco--wall" data-quiet>
  <ul class="ed-eco__wall ms-brands">${PROVIDERS.map((p) => `<li class="ed-eco__fig">${dotMark(p.mark, 48)}<span>${esc(p.name)}</span></li>`).join('')}</ul>
</div>`;

/* ── Shared line icons for the bespoke blocks (inherit currentColor; crisp in dark and pure-white light) ───────────── */
const SVG = {
  laptop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/></svg>',
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  sandbox: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.5 4.5 0 0 0 7 18z"/></svg>',
  key: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>',
  again: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>',
};
const ico = (n) => SVG[n] || SVG.server;
/** The map's panel keeps the height of its longest computer: the site's base styles hide the others completely. */
function keepTallest(box) {
  const measure = () => {
    const panels = [...box.children], shown = panels.map((p) => p.hidden);
    box.style.minHeight = '';
    const tallest = Math.max(...panels.map((p) => { panels.forEach((x) => { x.hidden = x !== p; }); return box.offsetHeight; }));
    panels.forEach((p, i) => { p.hidden = shown[i]; });
    box.style.minHeight = `${tallest}px`;
  };
  let width = innerWidth;
  document.fonts.ready.then(measure);
  addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; measure(); } });
}
/** Two to four facts under a scene or a demo. */
const factsHTML = (facts) => `<ul class="ms-facts">${facts.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ul>`;

/* ── #picker: the same menu, live. Pick a row and the line under the composer says where the session will run. ── */
const PICK_ROWS = [
  { id: 'mac', group: 'Yours', icon: 'laptop', name: 'maya-mbp', sub: 'Online · macOS · runs directly', on: true,
    out: 'Runs directly on maya-mbp, with your own tools and Git setup' },
  { id: 'devbox', group: 'Yours', icon: 'server', name: 'devbox', sub: 'Online · Ubuntu · new sessions run in a fresh Node 22 sandbox', on: true,
    out: 'Runs in a fresh <b>Node 22</b> sandbox on devbox' },
  { id: 'pool', group: 'This Home · Machine pools', icon: 'layers', name: 'ci-pool', sub: '3 enrolled machines + preset · Least busy',
    out: 'Runs on the least busy eligible machine in ci-pool, or starts preset capacity when needed' },
  { id: 'hetzner', group: 'Shared with you · Acme', icon: 'server', name: 'build-01', sub: 'Online · Mara’s · Linux', on: true,
    out: 'Runs on build-01, the server Mara shares with Acme' },
  { id: 'lima', group: 'New machine', icon: 'sandbox', text: 'Lima', name: 'Ubuntu VM', sub: 'Lima on maya-mbp · 8 CPU · 16 GB',
    out: 'Runs in an Ubuntu VM that Lima starts on your Mac, with a copy of your files' },
  { id: 'vercel', group: 'New machine', mark: 'vercel', name: 'Vercel Sandbox · Node 22', sub: 'Created when you send · removed when archived',
    out: 'Nothing starts until you send. A <b>Vercel Sandbox</b> is created for this session' },
  { id: 'hetzner-new', for: 'hetzner', group: 'New machine', mark: 'hetzner', name: 'Hetzner CX32', sub: 'Hetzner · CX32 · Falkenstein', meta: '€7.49/month',
    out: 'Creates a <b>Hetzner CX32</b> for you at €7.49 a month, shown before you confirm' },
];
const PICK_DEFAULT = 'devbox';
const pickRowGlyph = (r) => (r.mark ? dotMark(r.mark, 18) : r.text ? `<b class="ms-txtmark">${esc(r.text)}</b>` : `<span class="ms-svg">${ico(r.icon)}</span>`);

const pickerHTML = () => {
  const groups = [...new Set(PICK_ROWS.map((r) => r.group))];
  const def = PICK_ROWS.find((r) => r.id === PICK_DEFAULT);
  return `<div class="ms-pk" data-pk>
  <div class="ed-plate ms-pk__plate" data-palette="moss" data-disc="0.5,0.5,1.15">
    <canvas class="art" aria-hidden="true"></canvas>
    ${providerOrbitHTML('Providers that appear in the picker')}
    <div class="ms-pk__app">
      <div class="ms-pk__composer">
        <p class="ms-pk__prompt">Fix the flaky checkout test and open a PR</p>
        <div class="ms-pk__chips" aria-hidden="true">
          <span class="ms-pk__plus">+</span>
          <span class="ms-pk__chip">${dotMark('claude', 14)}Claude<i>⌄</i></span>
          <span class="ms-pk__chip is-open"><span class="ms-svg">${ico('server')}</span><span data-pk-chip>${esc(def.name)}</span><i class="ms-pk__live"></i><i>⌄</i></span>
          <span class="ms-pk__chip"><span class="ms-svg">${ico('folder')}</span>happier<i>⌄</i></span>
          <span class="ms-pk__send">${SVG.send}</span>
        </div>
      </div>
      <p class="ms-pk__hint" aria-live="polite">${dotMark('docker', 14)}<span data-pk-out>${def.out}</span></p>
      <div class="ms-pk__menu" role="radiogroup" aria-label="Where should this session run?">
        <p class="ms-pk__search"><span class="ms-svg">${ico('search')}</span>Search machines and presets</p>
        ${groups.map((g) => `<p class="ms-pk__grp">${esc(g)}${g === 'New machine' ? '<span>Presets</span>' : ''}</p>${PICK_ROWS.filter((r) => r.group === g).map((r) => `
        <button type="button" class="ms-pk__row" role="radio" data-pk-row="${r.id}" aria-checked="${r.id === PICK_DEFAULT}" tabindex="${r.id === PICK_DEFAULT ? 0 : -1}">
          <span class="ms-pk__ico">${pickRowGlyph(r)}</span>
          <span class="ms-pk__who"><b>${esc(r.name)}</b><small>${r.on ? '<i class="ms-pk__on" aria-hidden="true"></i>' : ''}${esc(r.sub)}</small></span>
          <span class="ms-pk__meta">${r.meta ? esc(r.meta) : ''}<span class="ms-pk__tick">${SVG.check}</span></span>
        </button>`).join('')}`).join('')}
      </div>
    </div>
  </div>
</div>`;
};

function mountPicker(sec) {
  paintMarks(sec, theme());
  const rows = [...sec.querySelectorAll('[data-pk-row]')];
  const logos = [...sec.querySelectorAll('.mp-orbit__logo[data-for]')];
  const out = sec.querySelector('[data-pk-out]');
  const chip = sec.querySelector('[data-pk-chip]');
  const pick = (id, focus = false) => {
    rows.forEach((r) => {
      const on = r.dataset.pkRow === id;
      r.setAttribute('aria-checked', String(on));
      r.tabIndex = on ? 0 : -1;
      if (on && focus) r.focus({ preventScroll: true });
    });
    const row = PICK_ROWS.find((r) => r.id === id);
    logos.forEach((l) => l.toggleAttribute('data-on', l.dataset.for === (row?.for || id)));
    if (out && row) out.innerHTML = row.out;
    if (chip && row) chip.textContent = row.name.split(' · ')[0];
  };
  rows.forEach((r, i) => {
    r.addEventListener('click', () => pick(r.dataset.pkRow));
    r.addEventListener('keydown', (e) => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(rows[(i + d + rows.length) % rows.length].dataset.pkRow, true);
    });
  });
  pick(PICK_DEFAULT);
}

/* ── #places: the five places a session can run, drawn as rooms by ../scenes/machines/rooms.js. ── */
const PLACES = [
  {
    id: 'direct', icon: 'laptop', title: 'Your machines', short: 'Laptop, desktop or your own server',
    text: 'Run straight on a computer you own, with your SDKs, simulators and Git setup. No container in between.',
    facts: ['Uses your own tools and Git config', 'macOS, Linux and Windows', 'Reach it from your phone through Happier'],
    host: { icon: 'laptop', name: 'MacBook Pro', sub: 'macOS · your laptop' },
    sessions: [['Claude', 'Fix the login redirect', 'Running'], ['Codex', 'Update the API docs', 'Waiting for you']],
    where: 'Runs directly on MacBook Pro', href: '#topology', pick: 'laptop', more: 'See your laptop on the map',
  },
  {
    id: 'local', icon: 'sandbox', title: 'Local sandboxes', short: 'Docker or Lima on your own computer',
    text: 'Isolate risky or unattended work in a Docker or Lima sandbox on a computer you own. Your files are copied in, never mounted.',
    facts: ['Files copied in, no host folders mounted', 'Every change reviewed before it comes back', 'Fresh per session, or kept warm'],
    host: { icon: 'laptop', name: 'MacBook Pro', sub: 'macOS · your laptop' }, box: 'Docker sandbox · fresh for this session',
    sessions: [['Claude', 'Refactor the billing module', 'Running']],
    where: 'Runs in a Docker sandbox on MacBook Pro', href: '#topology', pick: 'laptop', more: 'See a local sandbox on the map',
  },
  {
    id: 'compute', icon: 'server', title: 'Cloud machines', short: 'Cloud computers for you or your team',
    text: 'Connect cloud computers for you or your team. Teammates use shared machines without seeing your cloud keys.',
    facts: ['Hetzner, DigitalOcean or your own VPC', 'Machine Pools route by Least busy or Fill one first', 'Members create from approved presets'],
    host: { mark: 'hetzner', name: 'team-build', sub: 'Hetzner CX42 · always on' },
    sessions: [['Ana', 'Run the end-to-end suite', 'Running'], ['Ben', 'Upgrade to React 19', 'Running'], ['Workflow', 'Nightly dependency check', 'At 02:00']],
    where: 'Runs on team-build · Hetzner', href: '#topology', pick: 'team', more: 'See a shared server on the map',
  },
  {
    id: 'cloud', icon: 'cloud', title: 'Cloud sandboxes', short: 'Start on Send, clean up when done',
    text: 'A fresh cloud sandbox starts when you press Send. Choose whether to keep, stop or delete it when you archive or delete the session. Nothing runs while you draft.',
    facts: ['Costs nothing while you write your prompt', 'Ready a few moments after you press Send', 'Vercel, E2B, Daytona, Upstash Box and more'],
    host: { mark: 'vercel', name: 'Vercel Sandbox', sub: 'Created for this session' }, box: 'Cloud sandbox · delete when the session ends',
    sessions: [['Claude', 'Try the Postgres 17 migration', 'Running']],
    where: 'Runs in a new Vercel Sandbox', href: '#topology', pick: 'cloud', more: 'See a cloud sandbox on the map',
  },
  {
    id: 'temp', icon: 'key', title: 'Temporary computers', short: 'Someone else’s computer, for one session',
    text: 'Help on someone else’s computer for one session. They run a Happier Runner file and press Allow, and access ends when the session stops.',
    facts: ['They press Allow before anything runs', 'Nothing stays installed', 'Access ends with the session'],
    host: { icon: 'laptop', name: 'Sam’s PC', sub: 'Happier Runner · allowed for this session' },
    sessions: [['You', 'Fix the printer driver', 'Running']],
    where: 'Runs on Sam’s PC until the session stops', href: '/use-cases/it-support', more: 'See IT support',
  },
];

/* ── #lazy-start: the real first-send moment in a cloud sandbox, drawn on the shared .aui session surfaces.
   Before Send, the new-session composer names the sandbox and the line under it says nothing exists yet. Send puts one
   status badge in the composer's own status row with its popover open above it, as the app draws a machine being
   created (managedComposerBadges.tsx: mark + "Creating vercel-1" + elapsed, the observed steps in the compact
   SetupSteps list, "Your message waits here until vercel-1 joins.", the archive choice and its bill consequence).
   Step words are the app's (machineDetailPage.isolation.progress + projectFiles.copying). When the sandbox is ready the
   badge leaves and the session opens with the agent's first turn. The line under the composer changes with the truth:
   nothing exists → billing starts once it exists → billed since it was created. ───────────────────────────────── */
const LZ_MACHINE = 'vercel-1';
const LZ_STEPS = ['Creating sandbox', 'Installing Happier', 'Copying project files', 'Running setup', 'Ready'];
const LAZY_MODES = [
  {
    id: 'cold', label: 'First start',
    // [demo ms, recorded duration shown at the step's end] per step; null ms = already in the image (never runs).
    steps: [[1100, '6 s'], [1100, '14 s'], [800, '3 s'], [1300, '41 s'], [500, '']],
    cap: 'First start: Happier creates the sandbox, installs itself, copies your project and runs the preset’s setup. If your connection drops, Retry reuses the same sandbox, so you never pay for a second one.',
  },
  {
    id: 'prepared', label: 'From a prepared image',
    steps: [[900, '5 s'], [null, 'In the image'], [800, '3 s'], [null, 'In the image'], [400, '']],
    cap: 'From a prepared image: Happier and the preset’s setup are already inside, so two steps never run and the agent starts sooner. The provider may charge to keep the image, and the preset says so first.',
  },
];
const LZ_PROMPT = 'Fix the flaky checkout test and open a PR';
const LZ_LINE = {
  draft: `${mark('vercel', 13)}<span>Vercel Sandbox · created when you send. <b>Nothing exists yet, so nothing is billed.</b></span>`,
  create: `${mark('vercel', 13)}<span>Creating ${LZ_MACHINE}. <b>Vercel starts billing once it exists.</b></span>`,
  exists: `${mark('vercel', 13)}<span><b>${LZ_MACHINE} exists · Vercel bills it from 10:42.</b> Archive or delete the session to end the sandbox when it is unused.</span>`,
  ready: `${mark('vercel', 13)}<span><b>${LZ_MACHINE} running · billed by Vercel since 10:42.</b> Archive or delete the session. Once the sandbox is unused, it and its disk are deleted and the bill stops.</span>`,
};

const lzStepHTML = (label, k) => `<li class="ms-lz__st" data-k="${k}"><span class="ms-lz__sti" aria-hidden="true">${spin}${icon('check', 13)}</span><span class="ms-lz__stt">${esc(label)}</span><small class="tnum" data-lz-meta="${k}"></small></li>`;

const lazyStartHTML = () => `<div class="ms-lz" data-lazy data-phase="draft" data-mode="cold">
  <div class="ms-lz__bar">
    <div class="ed-seg" role="radiogroup" aria-label="How the sandbox starts">${LAZY_MODES.map((m, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-lazy-mode="${i}">${esc(m.label)}</button>`).join('')}</div>
    <button type="button" class="ed-bars__replay" data-lazy-replay>${SVG.again}<span>Replay</span></button>
  </div>
  <figure class="aui ms-lz__app" aria-label="A new session in Happier with Vercel Sandbox picked. Before Send nothing exists; after Send the status above the composer lists the sandbox's steps, then the session starts on vercel-1.">
    <div class="ms-lz__top">
      <p class="ms-lz__hello">What should we build, Maya?</p>
      <div class="ms-lz__sess">
        ${head({ mark: 'm:claude', title: 'Fix flaky checkout test', sub: `Claude Code · storefront · ${LZ_MACHINE}`, pill: { tone: 'work', text: 'Working' } })}
        <div class="aui-feed"><div class="aui-feed__in">
          ${you(esc(LZ_PROMPT))}
          ${say('Looking at <code>checkout.spec.ts</code> first. The test waits on a fixed timer, so I’ll reproduce it before changing anything.')}
          ${tools([{ g: 'search', name: 'Read', detail: 'tests/checkout.spec.ts', attrs: 'data-state="done"', tail: state({ done: 'Done' }) }, { g: 'terminal', name: 'Run', detail: 'pnpm test checkout --repeat 20', attrs: 'data-state="run"', tail: state({ done: 'Done' }) }], { status: spin })}
        </div></div>
      </div>
    </div>
    <div class="ms-lz__dock">
      <div class="ms-lz__status">
        <div class="ms-lz__pop" role="group" aria-label="Sandbox progress">
          <p class="ms-lz__ph">${mark('vercel', 15)}<b>Creating ${LZ_MACHINE}</b><small class="tnum" data-lz-clock>0:00</small></p>
          <p class="ms-lz__pq">Vercel Sandbox · Node 22 preset</p>
          <ol class="ms-lz__steps">${LZ_STEPS.map(lzStepHTML).join('')}</ol>
          <p class="ms-lz__pb">Your message waits here until ${LZ_MACHINE} joins.</p>
          <div class="ms-lz__arch"><b>When you archive or delete this session</b>${seg(['Keep', 'Stop', 'Delete'], 2)}<small>Once the sandbox is unused, it and its disk are deleted and the bill stops.</small></div>
        </div>
        <span class="ms-lz__badge">${spin}<span data-lz-badge>${esc(LZ_STEPS[0])}</span>${icon('chevD', 13)}</span>
      </div>
      <div class="ms-lz__cdraft">${composer({ value: `<span class="ms-lz__typed">${esc(LZ_PROMPT)}</span><i class="ms-lz__caret" aria-hidden="true"></i>`, chips: [{ g: 'm:vercel', label: `<span data-lz-mchip>Vercel Sandbox</span>` }, { g: 'folder', label: 'storefront' }, { g: 'm:claude', label: 'Claude Code · Opus 5.5' }] })}</div>
      <div class="ms-lz__csess">${composer({ placeholder: 'Reply to Claude…', chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }], send: 'stop' })}</div>
      <p class="ms-lz__line" data-lz-line>${LZ_LINE.draft}</p>
    </div>
  </figure>
  <p class="ms-lz__read" data-lazy-read>${esc(LAZY_MODES[0].cap)}</p>
  <p class="ms-lz__live" role="status" aria-live="polite" data-lazy-live></p>
</div>`;

function mountLazyStart(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-lazy]');
  if (!root) return;
  const modeBtns = [...root.querySelectorAll('[data-lazy-mode]')];
  const steps = [...root.querySelectorAll('.ms-lz__st')];
  const metas = steps.map((_, k) => root.querySelector(`[data-lz-meta="${k}"]`));
  const badge = root.querySelector('[data-lz-badge]');
  const chip = root.querySelector('[data-lz-mchip]');
  const line = root.querySelector('[data-lz-line]');
  const clock = root.querySelector('[data-lz-clock]');
  const read = root.querySelector('[data-lazy-read]');
  const head = root.querySelector('.ms-lz__ph b');
  const live = root.querySelector('[data-lazy-live]');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let mode = 0;
  let timers = [];
  let tick = 0;
  const clear = () => { timers.forEach(clearTimeout); timers = []; clearInterval(tick); };
  const at = (fn, ms) => timers.push(setTimeout(fn, ms));
  const setLine = (k) => { line.innerHTML = LZ_LINE[k]; };
  const announce = (t) => { live.textContent = t; };
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  // One step state per row: done (check + its recorded duration), run (spinner, bold), or upcoming (quiet).
  const paint = (cur) => {
    const m = LAZY_MODES[mode];
    steps.forEach((s, k) => {
      const [ms, meta] = m.steps[k];
      const done = k < cur || (ms === null && cur >= 0);
      s.dataset.state = done ? 'done' : k === cur ? 'run' : '';
      metas[k].textContent = done ? meta : '';
    });
    const runK = steps.findIndex((s) => s.dataset.state === 'run');
    if (runK >= 0) badge.textContent = LZ_STEPS[runK];
  };

  const ready = () => {
    clearInterval(tick);
    root.dataset.phase = 'ready';
    head.textContent = `${LZ_MACHINE} is ready`;
    setLine('ready');
    announce(`${LZ_MACHINE} is ready. The session started and Claude is working. Archive or delete the session to remove the sandbox when it is unused and end billing for it.`);
  };

  const run = () => {
    clear();
    const m = LAZY_MODES[mode];
    root.dataset.mode = m.id;
    head.textContent = `Creating ${LZ_MACHINE}`;
    read.textContent = m.cap;
    chip.textContent = 'Vercel Sandbox';
    clock.textContent = '0:00';
    if (reduce) { paint(LZ_STEPS.length); ready(); return; }
    root.dataset.phase = 'draft';
    setLine('draft');
    paint(-1);
    announce('Writing the message. Nothing is created yet and nothing is billed.');
    at(() => { root.dataset.phase = 'send'; }, 1700);
    // Send: the badge appears, the chip names the machine being created, the popover lists the steps.
    let t = 2000;
    at(() => {
      root.dataset.phase = 'boot';
      chip.textContent = LZ_MACHINE;
      setLine('create');
      announce(`You pressed Send. Creating ${LZ_MACHINE}; billing starts once it exists.`);
      const t0 = performance.now();
      const secs = m.id === 'cold' ? 64 : 9;
      const total = m.steps.reduce((a, [ms]) => a + (ms || 0), 0);
      tick = setInterval(() => { clock.textContent = fmt(Math.min(1, (performance.now() - t0) / total) * secs); }, 90);
    }, t);
    m.steps.forEach(([ms], k) => {
      if (ms === null) return;
      at(() => {
        paint(k);
        if (k === 1 || (k === 2 && m.steps[1][0] === null)) setLine('exists');
      }, t);
      t += ms;
    });
    at(ready, t + 150);
  };

  modeBtns.forEach((b, i) => {
    b.addEventListener('click', () => {
      mode = i;
      modeBtns.forEach((x, k) => { x.setAttribute('aria-checked', String(k === i)); x.tabIndex = k === i ? 0 : -1; });
      run();
    });
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const nb = modeBtns[(i + d + modeBtns.length) % modeBtns.length];
      nb.click(); nb.focus();
    });
  });
  root.querySelector('[data-lazy-replay]').addEventListener('click', run);
  paint(-1);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); run(); } }, { threshold: 0.4 });
    io.observe(root);
  } else run();
}

/* ── #temporary: help on someone else's computer for one session (docs sessions/temporary-computer.mdx; drawn by
   from ../shared/happierRunner.js, the same one Computer use shows). Steps follow the docs: prepare in New Session, they
   run Happier Runner, review the exact request, Allow, the session appears; Stop Session ends it and revokes access. ── */
const TC_STEPS = [
  ['Prepare a package in New Session', 'Choose Temporary computer as the destination, then its platform (Windows, macOS or Linux), the starting folder and when the package expires. Choose a Team or individual readers if you want to share the session.'],
  ['They run Happier Runner', 'One verified file. Nothing to install on their computer and nobody signs in.'],
  ['They review the exact request', 'Agent, model, prompt, files and permissions in plain words. Secret values stay sealed.'],
  ['They press Allow, and the session is yours', 'It appears in your Happier with the same transcript, steering and approvals as any other session.'],
  ['Stop Session ends it', 'Either side can stop it, and access ends with the session.'],
];
/* ── Dev Container start (#dev-container) and re-pair (a tab), drawn on the shared .aui sheet. ── */
const devContainerHTML = `<div class="aui aui--sheet" role="img" aria-label="New session for storefront on build-01: the repository's Dev Container is found and chosen, Docker on build-01 runs it, and the session starts once the container is ready.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Where it runs</b><small>storefront · build-01</small></div>
    ${auiChoices([
      { label: 'Dev Container', sub: '.devcontainer · Node 22, Postgres 16', on: true },
      { label: 'Directly on build-01' },
    ])}
    ${auiGroup({ rows: [auiRow({ g: 'box', title: 'Docker 27 on build-01', sub: 'Compatible runtime', meta: 'Ready' })] })}
    ${auiEvent({ text: 'Container ready · session started', detail: 'Ports 3000 and 5432 forwarded · 48 s' })}
  </div>
</div>`;

const rePairHTML = `<div class="aui aui--sheet" role="img" aria-label="Mac Studio re-paired to the same account with its machine identity kept: its sessions, vitals history and Guard settings are still there.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Mac Studio</b><small>macOS · re-paired 2 min ago</small></div>
    ${auiDigest('On the machine', ['happier auth login --force --keep-machine-id'])}
    ${auiGroup({ rows: [
      auiRow({ g: 'terminal', title: 'Sessions', meta: '4 kept' }),
      auiRow({ g: 'activity', title: 'Vitals history', meta: '7 days kept' }),
      auiRow({ g: 'shield', title: 'Guard', meta: 'On' }),
    ] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/machines/sandboxes',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Run on any computer.<br>Reach it from anywhere.',
    lede: 'Your laptop, a server at home or one you rent, a sandbox that lives for one job, a cloud computer. Choose where each session runs, move it while it works, and follow it from your phone.',
    scene: floor.html,
    mount: floor.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'places',
      title: 'Five places a session can run.',
      lede: 'Open one to see what it is good for. You can use all five in the same workspace.',
      bleed: true,
      html: rooms.html(PLACES, ico),
      mount: rooms.mount,
    },

    {
      type: 'custom',
      id: 'picker',
      title: 'Choose it in one menu.',
      lede: 'Your machines, local sandboxes, cloud machines and cloud sandboxes are all in the same picker of every new session. Pick a row to see where the agent will run.',
      html: `${pickerHTML()}<p class="ms-note">Presets show their price before anything is created. When a managed Machine reports launch policy, the composer shows the agents and permission modes that Machine allows.</p>`,
      mount: mountPicker,
    },

    {
      type: 'custom',
      id: 'topology',
      title: 'All of them, at the same time.',
      lede: 'Quick fixes on your laptop, long test runs in sandboxes on your own server, experiments in a cloud sandbox, and each teammate in their own sandbox on the team server. Pick one to see what runs there.',
      html: `${computeTopologyHTML({ id: 'machines-ctp', initial: 'server' })}<p class="ed-more"><a href="/features/servers">Create, secure and update servers →</a><a href="/features/remote-workspaces">Open a folder on a remote computer →</a></p>`,
      mount(sec) {
        mountComputeTopology(sec);
        keepTallest(sec.querySelector('.ctp-detail'));
      },
    },

    {
      type: 'custom',
      id: 'handoff',
      title: 'Move it while it works.',
      lede: 'Halfway through a long task, and you have to leave? Hand the live session from your laptop to a cloud machine or your own server. The conversation and your uncommitted changes move with it, and the agent carries on from the same message.',
      bleed: true,
      html: `${tape.html}${factsHTML([['Nothing restarts', 'Same session and every message. Links, approvals and history still point at it.'], ['Your laptop can sleep', 'Once it runs on the server, close the lid. Check in from your phone.'], ['Hand it back later', 'Bring it home to your laptop the same way. Works with Claude, OpenCode, and supported Codex sessions.']])}<p class="ms-note">Files go straight from one computer to the other when they can reach each other, and through the encrypted relay when they can’t. Want them to keep matching afterwards? Choose Keep updated in the handoff sheet.</p>`,
      mount: tape.mount,
    },

    {
      type: 'custom',
      id: 'isolation',
      title: 'Let it break things.<br>Not your things.',
      lede: 'In a sandbox an agent works on a copy of your files. What goes wrong in there stays in there, and nothing comes back until you have read it.',
      bleed: true,
      html: sand.html,
      mount: sand.mount,
    },

    {
      type: 'custom',
      id: 'isolation-policy',
      title: 'Your laptop for you.<br>Sandboxes for the rest.',
      lede: 'Decide once where each kind of work runs, and every surface follows it. Code directly on your laptop, while every Bot or overnight Workflow runs in a fresh Docker sandbox or a kept Lima VM.',
      html: `${board.html}${factsHTML([
        ['The machine enforces it', 'Each machine has one Isolation page with these three choices. The machine itself keeps to them, whether work starts from your desktop, your phone, the terminal or voice.'],
        ['New each time, or kept', 'A new sandbox is removed once unused, after you archive or delete its session. One kept sandbox carries installs and caches over.'],
        ['Installed in one press', 'Docker, Lima or Lume missing? The page says so and installs it. The agent’s own sandbox inside yours stays off unless you turn it on.'],
        ['Directly, just this once', 'Need it on the real machine once? People who manage it can pick Run directly this time when they start a session themselves.'],
      ])}`,
      mount: board.mount,
    },

    {
      type: 'spotlights',
      id: 'isolation-details',
      label: 'Project files and Dev Containers',
      items: [
        {
          id: 'project-files',
          flip: false,
          title: 'Copy files in, review every line before it comes back',
          text: 'Happier never mounts your folder into a sandbox, so an agent can’t plant a Git hook or config file that later runs on your real computer. Copy once brings your files in, uncommitted edits included. Bring changes back shows every changed file line by line, and only what you apply reaches your folder. Private repos clone and push without your tokens ever entering the sandbox.',
          points: [
            'Only file contents come back: commits, Git hooks, settings and ignored files stay in the sandbox',
            'Edited the same file on your side meanwhile? You see both and keep the one you want',
            'Git tokens never appear inside the sandbox, its logs or the transcript',
          ],
          pic: {
            ...FILEBACK_SHEET,
            alt: 'Bring changes back: 6 files changed since 10:43 in the Node 22 sandbox, a line-by-line diff of checkout.spec.ts, and Apply 6 files.',
          },
          cap: 'Bring changes back: review each file before it reaches your folder.',
        },
        {
          id: 'dev-container',
          flip: true,
          title: 'Start from your repository’s Dev&nbsp;Container',
          text: 'When a repository has a <code>.devcontainer</code>, New Session offers it as the place to run. Happier checks the machine has a compatible runtime, builds the container and starts the session once it is ready.',
          points: [
            '<b>Your configuration, as written.</b> Image, features and forwarded ports come from the repository.',
            '<b>Any machine with Docker.</b> Your laptop, a server or a pool member; the picker says which can run it.',
          ],
          link: { href: '/features/cli-sdk', label: 'Dev Containers from the CLI →' },
          pic: { html: devContainerHTML, ar: 1.12, w: 460 },
          cap: 'The repository’s Dev Container, picked as the place to run.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'one-job',
      title: 'It lives for one job.<br>Then it’s gone.',
      lede: 'Press Send and a fresh cloud sandbox appears for this session. When you’re done, keep it, stop it or let it go.',
      bleed: true,
      html: bubble.html,
      mount: bubble.mount,
    },

    {
      type: 'custom',
      id: 'lazy-start',
      title: 'From Send to the first word.',
      lede: 'A cloud sandbox costs nothing until you press Send. Choose a repository and branch in Code, and Happier creates the sandbox, prepares a separate worktree and runs the preset’s setup. Choose Delete, and it is removed once unused after you archive or delete its session.',
      html: `${lazyStartHTML()}${factsHTML([
        ['Start one from your phone', `${listNames(providerNames((p) => p.browser))} start with no laptop on. Picking one reserves nothing while you write.`],
        ['No provider account needed', 'A Home can provide cloud computers itself. The picker shows the hours you have left: your own, and those of each Team that includes you. How many hours are included is a preview and may change.'],
        ['Stopped is not lost', 'A cloud computer your Home provides uses no hours while it is stopped. Its files stay for 30 days, and you are reminded before they are deleted.'],
      ])}`,
      mount: mountLazyStart,
    },

    {
      type: 'custom',
      id: 'pools',
      items: [{ id: 'machine-pools' }], // the facts under the scene: saved links and Home point at them
      title: 'A pool finds the one<br>with room.',
      lede: 'Put your machines in a Machine Pool and stop choosing. It looks first at the ones you enrolled, and starts another from a preset, within your limits, when they are full.',
      bleed: true,
      html: `${pool.html}<article id="machine-pools">${factsHTML([['Least busy or Fill one first', 'Spread sessions out, or fill one machine before using the next.'], ['Your limits', 'Set how many machines the pool may start, and how many sessions each one takes. At the cap, it uses the least busy running machine that can take the work.'], ['See where work lands and why', 'A job that can wake a stopped cloud machine can start while your laptop sleeps.'], ['Ready when you are', 'Set Keep ready on a preset your Home runs, and that many machines stay on, so you don’t wait for one to start.']])}</article>`,
      mount: pool.mount,
    },

    {
      type: 'custom',
      id: 'share',
      title: 'Lend the computer.<br>Keep the keys.',
      lede: 'Add a computer in a minute: this one, a server over SSH or a new cloud machine. Then share it with a teammate or your whole Team. It appears in their machine picker under Shared with you, and each person can get their own user on it so nobody reads anyone else’s work.',
      html: `${guests.html}${factsHTML([
        ['Their sessions stay theirs', 'Sessions somebody starts on your machine stay in their history, even after their access ends.'],
        ['Separate users', 'Turn it on, and each person on build-01 gets their own Linux user, home and checkout.'],
        ['Stop sharing any time', 'They can’t start new work; anything already running finishes, and open terminals close.'],
      ])}<h3 class="ms-h3">Three ways to connect a machine</h3>${factsHTML([
        ['This computer', 'Install Happier and sign in. It appears in the picker on every device.'],
        ['A server over SSH', 'Pick a saved host and Happier sets it up, or connect it from its own terminal.'],
        ['A new cloud machine', 'Create one from a preset on Hetzner, DigitalOcean and more, price first.'],
      ])}`,
      mount: guests.mount,
    },

    {
      type: 'custom',
      id: 'temporary',
      title: 'Help on somebody else’s computer.',
      lede: 'For one session, with nothing to install: a colleague’s laptop, a customer’s workstation or a freshly imaged box. Send a Happier Runner file, they review exactly what will run and press Allow, and the session appears in your Happier. Access ends when the session stops.',
      html: `${visit.html(TC_STEPS)}${factsHTML([
        ['A person says yes every time', 'Each package needs someone at that computer to approve it, so automations can’t use one.'],
        ['Claimed once', 'A package connects one computer, one time. Declining or letting it expire creates nothing.'],
        ['Honest about access', 'The review says plainly that the agent runs as their user, in a folder that is not a sandbox.'],
      ])}<p class="ed-more"><a href="/use-cases/it-support">See IT support →</a></p>`,
      mount: visit.mount,
    },

    {
      type: 'spotlights',
      id: 'vitals',
      label: 'Machine health',
      items: [
        {
          id: 'vitals-guard',
          wide: true,
          title: 'Every machine at a glance.',
          text: 'One table with the work, CPU, memory and disk of each machine. Open one for live vitals and a week of history, and catch runaway processes and memory pressure before your box locks up.',
          points: [
            '<b>Clean up.</b> End leftover processes that no session needs any more.',
            '<b>Free storage.</b> What you clear stays in a trash for 7 days first.',
            '<b>Pin it.</b> Vitals, Storage and Guard also fit on your Home dashboard.',
          ],
          pic: {
            ...MACHINES_HEALTH,
            alt: 'The Machines page: Mac Studio and MacBook Pro with work, CPU, memory and disk, and the Machine health card with vitals and Guard.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'guard',
      title: 'Short of memory?<br>Idle work goes first.',
      lede: 'Turn on Guard, and it stops idle work when memory runs short. It never touches working sessions, or anything that isn’t Happier’s.',
      html: guard.html,
      mount: guard.mount,
    },

    {
      type: 'custom',
      id: 'security',
      title: 'See how exposed it is.<br>Fix it there.',
      lede: 'Each machine gets one security grade, with the evidence, built from what Happier actually read on it. When a check could not be read, the grade says Incomplete and shows the range it could fall in, so a stale reading never looks safe.',
      html: `${grade.html}${factsHTML([
        ['See the evidence', 'SSH sign-in, public routes, firewall, agent isolation and updates: every check says what Happier read on the machine.'],
        ['Not read is not passed', 'Checks it could not read count as not checked, never as passed.'],
        ['You confirm every fix', 'Review… opens the change that fixes a row, such as turning off SSH passwords, and nothing happens until you confirm.'],
        ['Watch the grade move', 'When the machine reports the new state, the row passes and the grade updates in place.'],
      ])}<p class="ms-note">Serving apps from this machine? See <a href="/features/servers">Servers</a> and <a href="/features/deployments">Deployments</a>.</p>`,
      mount: grade.mount,
    },

    {
      type: 'spotlights',
      id: 'remote-workspaces',
      title: 'Work in a folder far away.',
      lede: 'Open supported Linux SSH and Coder folders without a persistent daemon.',
      items: [
        {
          id: 'remote-attach',
          flip: true,
          title: 'Turn a Coder workspace or Linux SSH folder into a full Project',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts. No persistent Happier daemon is required. Browse files, search, see Git changes and open a Terminal right away; close the Project and the helper exits.',
          points: [
            'Run the agent right in the folder, or on your own machine in a copy you review before it goes back',
            'A sleeping Coder workspace keeps its files on screen, with a Start button to wake it',
            'Forget removes it from Happier without deleting a file; Windows servers can be set up as a machine instead',
          ],
          fact: '<a class="ed-quiet" href="/features/remote-workspaces">Explore Remote workspaces →</a>',
          pic: {
            ...BROWSE_DIALOG,
            alt: 'A folder on a server: the folder tree of api-dev with /home/coder/api selected and a Use button.',
          },
          cap: 'Pick a folder on a server. Nothing is installed as a service.',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'fleet-tabs',
      title: 'Keep every machine ready.',
      railLabel: 'Files, presets, workflows and team access',
      items: [
        {
          id: 'project-files-modes',
          label: 'Project files & modes',
          icon: 'folder',
          title: 'Choose how your files reach the sandbox: copy once, Git clone or sync',
          text: 'Pick a saved Project, repository and branch when you start a session on a cloud Machine. Git clone uses your connected GitHub account; Copy once carries a local folder with its uncommitted edits.',
          pic: {
            ...FILESPLACE_OPEN,
            alt: 'Preset Project files mode picker with Copy once, Git clone, and opt-in sync options.',
          },
        },
        {
          id: 'prepared-presets',
          label: 'Prepared presets',
          icon: 'rocket',
          title: 'Keep a warm image ready, so new machines skip install and setup',
          text: 'Save any working machine as an encrypted preset and, where the provider supports it, keep an image ready with Happier and the preset’s setup inside. New sandboxes start from it once it is ready. The preset shows the storage cost and startup savings, and after a Happier update you choose Update at start or Rebuild automatically.',
          pic: {
            ...PRESET_READY,
            alt: 'The Boat · Node 22 preset: its setup, then Prepare ahead with Keep an image ready on, Image ready built 10:45 from revision 7 with Rebuild, a cost of about $0.11 a month, and new machines starting in about 20 s instead of 2 min.',
          },
        },
        {
          id: 'workflows-sandboxes',
          label: 'Workflows on sandboxes',
          icon: 'workflow',
          title: 'Pin recurring automations to isolated sandboxes',
          text: 'Point any scheduled workflow at a local sandbox or a cloud preset, so overnight refactors, dependency checks and triage run in a clean environment, and every machine they create links back to the run.',
          pic: {
            ...WORKFLOW_CARD,
            alt: 'Scheduled Workflow card pinned to an isolated sandbox preset with Created attribution.',
          },
        },
        {
          id: 'team-pools',
          label: 'Team access & pools',
          icon: 'team',
          title: 'Share machines and accounts without handing out keys',
          text: 'On a shared machine, teammates see where their work will run, and only the owner and people who can manage it change that. Accounts the sandboxes use, like a private Docker Hub login, stay the owner’s: they pull images on that machine and can’t be seen or used anywhere else. Group shared machines and presets into <a class="ed-inline-link" href="#pools">Machine Pools</a>.',
          pic: {
            ...TEAMS_MEMBER,
            alt: 'A teammate’s view of devbox Isolation: only Mara (owner) and people who can manage devbox can change where work runs; sessions you start get a fresh Node 22 sandbox, sessions started by messages share a kept Python 3.12 sandbox, and workflows run directly on devbox.',
          },
          cap: 'What a teammate sees on Mara’s devbox: where each kind of session runs, and who can change it.',
        },
        {
          id: 're-pair',
          label: 'Re-pair',
          icon: 'key',
          title: 'Re-pair a machine and keep its identity',
          text: 'Signed out or reinstalled? Run one command on the machine and approve the pairing. It comes back as itself, with its sessions, vitals history and Guard settings.',
          pic: { html: rePairHTML, ar: 1.3, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'providers',
      title: `${PROVIDER_COUNT} providers. One picker.`,
      lede: `${PROVIDERS_LABEL}, or one from your own plugin.`,
      html: providersHTML(),
      mount(sec) {
        paintMarks(sec, theme());
      },
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And everything around it.',
      items: [
        {
          icon: 'machines',
          href: '/features/remote-workspaces#worker-pool',
          title: 'Sync and a compute pool',
          text: 'Keep a repo in sync across your machines and send heavy tests, typechecks, builds and searches to whichever worker is free.',
        },
        {
          icon: 'devices',
          title: 'Native macOS VMs with Lume',
          text: 'Run Apple Silicon macOS and Linux VMs, with Lume installed for you and fresh SSH host keys for every clone.',
        },
        {
          icon: 'pointer',
          title: 'Local GUI sandboxes with Cua',
          text: 'Run Cua desktop sandboxes on your own computer, or on your own cloud account, and suspend and wake them when you need them.',
        },
        {
          icon: 'server',
          href: '/features/servers',
          title: 'Choose what each machine does',
          text: 'Turn sessions, deploys and remote workspaces on or off per machine, and let Happier repair a machine whose connection settings drifted.',
        },
        {
          icon: 'gauge',
          title: 'Machine health widgets',
          text: 'Pin Vitals, Using the most, Left behind, Storage, Worktrees, Guard and Activity to your Home dashboard.',
        },
        {
          icon: 'agent',
          title: 'Machine controls your agents can use',
          text: 'Ask an agent to check runtimes, acquire a sandbox, resize a cloud box, or clean left-behind processes behind your approval.',
        },
        {
          icon: 'terminal',
          href: '/features/terminal',
          title: 'Machine Terminal &amp; local previews',
          text: 'Open a shell or preview a dev server running on any of your machines, right from your phone.',
        },
        {
          icon: 'cloud',
          href: '/features/servers',
          title: 'Set up and secure production servers',
          text: 'Create Hetzner or DigitalOcean servers, lock down SSH and the web server, deploy apps and databases, and keep every server updated.',
        },
        {
          icon: 'pulse',
          title: 'Activity and update holds',
          text: 'See what people, agents, and workflows ran on every machine, filtered by machine, who, and when. Review security updates before they install, and hold a package so updates skip it.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'For the people who<br>read the docs first.',
      rows: [
        {
          title: 'Every provider in one menu',
          claim: `${PROVIDER_COUNT} machine providers, all picked from the same menu`,
          body: 'Lima VMs, Docker and Dev container sandboxes, Lume macOS VMs, Docker Sandboxes and cloud sandboxes are all picked from the same menu, and with your own provider account you see the price, the stopped-billing rule and how long data is kept before you confirm. A Home can also provide cloud computers itself: its owners connect the providers and put them in order, and you start one without a provider account.',
          specs: [
            ['Local & cloud', 'Lima VMs, Docker &amp; Dev containers, Lume, Copy once, and cloud sandboxes'],
            ['From a phone or browser', listNames(providerNames((p) => p.browser))],
            ['Before you confirm', 'Price, stopped billing and data retention, on your own provider account'],
            ['Provided by a Home', `${listNames(providerNames((p) => p.home))}, in the order its owners choose`],
            ['Cua', 'Local Cua and Cua on your own cloud account'],
          ],
          pic: pickerFigure({ label: 'Machine providers in the picker' }),
          cap: 'The machine picker: your machines, pools, shared servers and new-machine presets.',
        },
        {
          title: 'Isolation the machine enforces',
          claim: 'The machine that runs the work enforces where it runs',
          body: 'The Isolation choice is checked on the machine itself, so it holds wherever the work was started. Your folders are never mounted into a sandbox, and prepared images never contain your account keys or tokens.',
          specs: [
            ['Your folders', 'Never mounted into a sandbox'],
            ['Git access', 'Tokens stay outside the sandbox and out of its logs'],
            ['Agent’s own sandbox', 'Off unless you turn it on'],
            ['Prepared images', 'Built without keys or tokens'],
          ],
          pic: { ...FILEBACK_SHEET, alt: 'Bring changes back listing six changed files with a line-by-line diff and Apply 6 files.' },
          cap: 'Changes come back through review, never through a shared folder.',
        },
        {
          title: 'Machine health, Guard and pools',
          claim: 'Health data stays on the machine it describes',
          body: 'Vitals keep a week of history on the machine itself. When memory runs short, review processes and enable Memory Guard from Vitals.',
          specs: [
            ['Stop and kill', 'Checks it is still the same process first'],
            ['System limits', 'Open More from to see reported limits, including file watches on Linux'],
            ['Storage', '7-day trash per disk, with Undo'],
            ['Linux sessions', 'A memory ceiling per session'],
            ['Keep awake', 'Keep your machine awake while working'],
            ['Phone push', 'Choose phone push for machine vitals, Memory Guard and service health in Settings → Notifications'],
            ['Simulator picker', 'Local and pooled devices from installed providers'],
            ['Machine pools', 'Enrolled machines & presets · Least busy or Fill one first · ready, full, draining & incompatible states'],
            ['Access profiles', 'Run-only, Session workspace or full Machine access for people, Teams or Groups'],
          ],
          pic: { ...MACHINES_HEALTH, alt: 'The Machines table and the Machine health card with CPU, memory, disk and Guard.' },
          cap: 'Every machine at a glance, with health for the one you pick.',
        },
        {
          title: 'Command line, agents and plugins',
          claim: 'Every Machines screen is also a command and an agent action',
          body: 'Isolation, presets, pools, vitals, processes, storage and Guard each have a matching <code>happier machines</code> command with JSON output, the same actions agents can call behind your approval, and a public plugin interface for adding a provider.',
          specs: [
            ['Command line', '<code>happier machines isolation · presets · pools · vitals</code>'],
            ['Agents', 'The same machine actions, behind your approval'],
            ['Add a server', '<code>happier machine enroll --ssh</code>'],
            ['New providers', 'A public provider plugin interface'],
          ],
          pic: { ...ISOLATION_FOCUS, alt: 'The Isolation page: where sessions you start, sessions started by messages and workflows run.' },
          cap: 'The Isolation page, also available as a command and an agent action.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about machines and sandboxes',
      items: [
        [
          'Which sandboxes and machine providers are supported?',
          'Lima Linux VMs, Docker and Dev container sandboxes, Lume macOS VMs, Docker Sandboxes, Copy once, prepared Hetzner images, and cloud sandbox providers.',
        ],
        [
          'How do I see what ran on my machines, and keep a package from updating?',
          'Machines → Activity lists the deploys, rollbacks, and machine actions that people, agents, and workflows ran, filtered by machine, who, what, and when; anything that needs you stays in Inbox. Under a machine’s Security tab, updates show exactly what would install before anything changes, and Hold package keeps a package out of future updates until you release the hold. Happier restarts a machine by itself only if you allow restarts in its maintenance window.',
        ],
        [
          "Why doesn't Happier bind-mount my host folder into a sandbox?",
          'A mounted folder would let a sandboxed agent plant a Git hook or config file that later runs on your real computer. Happier copies your files in instead (Copy once) or clones the repo without your tokens, and Bring changes back shows every change before it reaches your folder.',
        ],
        [
          'Do stopped cloud machines still cost money?',
          "A cloud computer your Home provides uses no hours while it is stopped. Its files stay for 30 days after the stop, and you are reminded before they are deleted. On your own provider account it depends on the provider: Hetzner and DigitalOcean continue billing compute while stopped, Fly resets the root filesystem while keeping volumes, Modal lifetimes are finite, and Boat schedules stopped-disk deletion dates. Happier displays each provider's exact native price, stopped-billing rule, and retention TTL before you confirm.",
        ],
        [
          'Can I use a cloud computer without an account at a provider?',
          'Yes, if your Home provides them. The machine picker then has an entry for your own hours and one for each Team whose plan includes hours for you, with what is left. You need no provider account and see no key. Hours count only while the computer runs. When they run out it stops, and it can start again when they renew. If you leave the Team or the plan no longer includes hours, its files stay for 30 days after the stop. The operator of the Home can technically read what is on them. An encrypted Account uses them for Workflows that run with all your devices off. If your Home offers encrypted Session starts on Boat or E2B, start from a device signed in with your current recovery key and keep it open until the Session starts.',
        ],
        [
          'Can my own Home provide cloud computers to its people?',
          `Yes. The Home’s owners connect ${listNames(providerNames((p) => p.home))} once and set the order. A new computer starts on the first provider that is active, within its limits and has the size; if that start fails, Happier tries the next one. Owners say whether everyone may start one and how many hours each person gets; on a Home with plans, the plans decide. Nobody else sees the key.`,
        ],
        [
          'Can a Team bring its own provider account?',
          'Yes. The Team’s owners and admins connect it on the Team’s page, and members start cloud computers there without seeing the key. The provider bills the Team. The machine picker says so before you start, and the computer’s page names who pays.',
        ],
        [
          'Where do I see which cloud machines are running, and stop them?',
          'In Machines, under Cloud. Each row says who pays and, while the machine runs, when it stops by itself. The page of a cloud computer your Home provides also shows the hours left. Stop and wake controls live in the row’s menu, from your phone too. People you only let use a machine see neither the payer nor Stop.',
        ],
        [
          'Can I share a Machine with someone on an encrypted Account?',
          'Yes. Lend compute to another person with an encrypted Account after a clear one-time disclosure so they can open their own Sessions later, with run-only, Session workspace, or full Machine access. An active Session stays on its chosen target until handed off, and you can revoke access whenever you want.',
        ],
        [
          'Can a cloud machine stay on, so I don’t wait for it to start?',
          'Yes. In a Machine Pool, set Keep ready on a preset your Home runs. That many machines stay on day and night, so you see about how many hours a day that uses before you save. You can stop one at any time, and setting the number back to 0 lets them sleep again.',
        ],
        [
          'Can I spin up a cloud sandbox from my phone or browser without a laptop online?',
          `Yes for ${listNames(providerNames((p) => p.browser))}. A saved preset that your Home runs can also make a Hetzner or DigitalOcean server, unless your Account is end-to-end encrypted. Other providers that are set up over SSH, like Fly, need the desktop or mobile app, or one of your machines online, to finish the setup.`,
        ],
        [
          'What does Remote Workspaces install on my Coder box or SSH server?',
          'No background daemon or permanent service. Happier copies a small static helper into your home directory that runs only while a Project panel, Terminal, or Session is open and exits with zero idle processes; Forget removes the Happier link without deleting your workspace.',
        ],
        [
          "Will Memory Guard ever kill an agent I'm actively working with?",
          'No. Guard is off by default and acts only when the operating system reports memory pressure that lasts. It stops idle browsers first, then unused dev servers, then idle sessions you can resume, and never touches working sessions, waiting approvals or plain terminals.',
        ],
        [
          'Can my team create cloud sandboxes without sharing cloud API keys?',
          'Yes. Share a team preset and turn on Members may create (off by default). Teammates create approved sandboxes within the limits and retention the team sets, and never receive the cloud keys.',
        ],
        [
          'How does Session Handoff handle my files when moving between machines?',
          "Moving the session and moving files are separate choices in the same handoff sheet. The session keeps its ID and every message (Claude, OpenCode, and supported Codex sessions), and for files you choose Keep updated, Copy once, Mirror exactly, Keep both in sync, or Don't move files.",
        ],
      ],
    },
  ],

  close: {
    title: 'Run every session where it fits best.',
    text: 'Code directly on your laptop, keep risky runs in sandboxes on your own machines, send heavy suites to a team server, and start a cloud sandbox when you press Send, all from one encrypted workspace.',
    gaTitle: 'Run every session where it fits best.',
    gaText: 'Code directly on your laptop, keep risky runs in sandboxes on your own machines, send heavy suites to a team server, and start a cloud sandbox when you press Send, all from one encrypted workspace.',
  },
};
