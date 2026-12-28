// Round 11 · Machines & Sandboxes. Copy: the locked Neon Copy Sheet r11/copy/machines.md, verbatim.
// Zero Gemini CLI (always Antigravity), zero Without/With strips, zero span:6 2-col screenshot grids,
// zero fake monospace placeholder boxes, zero leeroy PII.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { shot } from '../editorialRenderer';
import { computeTopologyHTML, mountComputeTopology, bindComputeTopologyLinks } from '../engines/compute-topology.js';
import { pickerOrbitHTML, pickerFigure, providerOrbitHTML } from '../engines/machine-picker.js';
import { PROVIDERS, PROVIDER_COUNT, providerNames, listNames } from '../engines/machine-providers.js';
import { RUNNER_HTML } from '../shared/happierRunner.js';
import { head, you, say, tools, composer, mark, icon, spin, seg, state, row as auiRow, group as auiGroup, toggle as auiToggle, choices as auiChoices, notice as auiNotice, event as auiEvent, digest as auiDigest } from '../engines/aui.js';
import { reserveHTML } from '../engines/reserve.js';

// Verified 2x lab assets already in r11/assets/lab/
const ISOLATION_PAGE = { lab: 'machines/isolation-page', size: [2880, 1892] };
// The real picker menu alone (source px, 2x frame): search field down to Connect a machine.
// The Project files popover with the composer it belongs to: the text field, chip row, send button and the outcome line
// above the open menu (source px, 2x frame). Phones keep the composer's left edge and text so the menu stays readable.
const FILESPLACE_OPEN = { lab: 'machines/filesplace-open', size: [2880, 1520], crop: [776, 548, 1424, 930], mcrop: [776, 548, 1000, 930] };
const FILEBACK_REVIEW = { lab: 'machines/fileback-review', size: [2880, 1920] };
// Focused crops (source px, 2x frames). `mcrop` is the tighter crop phones use, so the text stays readable at 390px.
const ISOLATION_FOCUS = { ...ISOLATION_PAGE, crop: [727, 274, 1707, 900], mcrop: [740, 560, 840, 500] };
const FILEBACK_SHEET = { ...FILEBACK_REVIEW, crop: [628, 176, 1720, 1632], mcrop: [640, 176, 820, 930] };
const BROWSE_DIALOG = { lab: 'remote-workspaces/browse-tree', size: [2880, 1880], crop: [800, 160, 1280, 1155], mcrop: [800, 160, 820, 900] };
// Real 0.3 capture (1x, laid out in 2880 space): the Machines page with its table and the Machine health card.
const MACHINES_HEALTH = { real: 'machines-settings.hero', crop: [612, 342, 1656, 1240], mcrop: [640, 990, 830, 560] };

// Round 11's own WebP exports in /r11/media/machines/ are 1x (1440 px wide app windows), so `density: 1` lets them render
// at their real pixel size instead of half of it. Each crop is the part its tab talks about.
// The preset header, its Setup (what goes into the image) and the Prepare ahead group: image ready, cost, time saved.
const PRESET_READY = { r11: 'machines/preset-ready', size: [1440, 1080], density: 1, crop: [468, 52, 840, 500] };
const WORKFLOW_CARD = { r11: 'machines/workflow-card', size: [1440, 720], density: 1, crop: [330, 60, 830, 420] };
// The top of the Isolation page's own column: who may change where work runs, and where each kind of session runs.
const TEAMS_MEMBER = { r11: 'machines/teams-member', size: [1440, 1037], density: 1, crop: [362, 160, 846, 476] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── 1. Brand wall (#providers): every bundled machine provider as a dotted mark with its name, from the shared list.
   The two ready in 0.3 carry a quiet tag; the rest are preview plugins (said once in the label). ──────────────────── */
const PROVIDERS_LABEL = `${PROVIDER_COUNT} local runtimes, cloud sandboxes and server provisioners`;
const providersHTML = () => `<div class="ed-eco ed-eco--wall" data-quiet>
  <p class="ed-eco__label">${PROVIDERS_LABEL}</p>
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
  people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.5"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>',
  again: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>',
};
const ico = (n) => SVG[n] || SVG.server;

/* ── Hero: the real machine picker, cropped to the menu alone, over the plate with the providers around it.
   Shared with other pages through engines/machine-picker.js. ──── */
const heroStageHTML = () => pickerOrbitHTML({ label: 'Machine providers in the picker' });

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

/* ── #places: the five places a session can run; each tab shows that mode as a small live scene ────────────────── */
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

const placeSceneHTML = (p) => `<div class="ms-pl__scene">
  <div class="ms-pl__host ms-glass">
    <div class="ms-pl__hhead"><span class="ms-pl__hico">${p.host.mark ? dotMark(p.host.mark, 22) : `<span class="ms-svg">${ico(p.host.icon)}</span>`}</span><span><b>${esc(p.host.name)}</b><small>${esc(p.host.sub)}</small></span><i class="ms-dot" aria-hidden="true"></i></div>
    <div class="ms-pl__inner${p.box ? ' is-boxed' : ''}">${p.box ? `<p class="ms-pl__box"><span class="ms-svg">${ico(p.id === 'cloud' ? 'cloud' : 'sandbox')}</span>${esc(p.box)}</p>` : ''}
      ${p.sessions.map(([who, what, st]) => `<div class="ms-pl__sess" data-st="${/Running/.test(st) ? 'run' : 'wait'}"><span class="ms-pl__who">${esc(who)}</span><b>${esc(what)}</b><em>${esc(st)}</em></div>`).join('')}
    </div>
  </div>
  <p class="ms-pl__where"><i class="ms-dot" aria-hidden="true"></i>${esc(p.where)}</p>
</div>`;

const placesHTML = () => `<div class="ms-pl" data-places>
  <div class="ms-pl__rail" role="tablist" aria-label="Five places a session can run">${PLACES.map((p, i) => `
    <button type="button" class="ms-pl__tab" role="tab" id="pl-t-${p.id}" aria-controls="pl-p-${p.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-pl-tab="${i}">
      <span class="ms-svg">${ico(p.icon)}</span><b>${esc(p.title)}</b><small>${esc(p.short)}</small>
    </button>`).join('')}
  </div>
  <div class="ms-pl__stage ms-sheet">${PLACES.map((p, i) => `
    <div class="ms-pl__panel" role="tabpanel" id="pl-p-${p.id}" aria-labelledby="pl-t-${p.id}"${i === 0 ? ' data-on' : ' inert'} data-pl-panel="${i}">
      <div class="ms-pl__copy">
        <h3>${esc(p.title)}</h3><p>${esc(p.text)}</p>
        <ul>${p.facts.map((f) => `<li><span class="ms-svg">${SVG.check}</span>${esc(f)}</li>`).join('')}</ul>
        <a class="ms-pl__more" href="${esc(p.href)}"${p.pick ? ` data-ctp-pick="${p.pick}"` : ''}>${esc(p.more || 'See how it works')} <i aria-hidden="true">${p.href.startsWith('#') ? '↓' : '→'}</i></a>
      </div>
      ${placeSceneHTML(p)}
    </div>`).join('')}
  </div>
</div>`;

function mountPlaces(sec) {
  paintMarks(sec, theme());
  bindComputeTopologyLinks(sec);
  const tabs = [...sec.querySelectorAll('[data-pl-tab]')];
  const panels = [...sec.querySelectorAll('[data-pl-panel]')];
  const go = (i, focus = false) => {
    const cur = (i + tabs.length) % tabs.length;
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === cur)); t.tabIndex = k === cur ? 0 : -1; });
    panels.forEach((p, k) => { p.toggleAttribute('data-on', k === cur); p.inert = k !== cur; });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => go(i));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); go(to, true); }
    });
  });
}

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
    setLine('ready');
    announce(`${LZ_MACHINE} is ready. The session started and Claude is working. Archive or delete the session to remove the sandbox when it is unused and end billing for it.`);
  };

  const run = () => {
    clear();
    const m = LAZY_MODES[mode];
    root.dataset.mode = m.id;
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

/* ── #handoff: the live session is the hero, drawn as a real session (.aui header with the agent's mark, "Claude Code",
   the machine it runs on, the transcript, the composer). The two machines are compact labelled nodes on one track
   above it; during the move the session's own token travels the track and the header's machine changes from the
   laptop to the box. States follow the app's handoff (Preparing → Moving → Ready). ────────────────────────────── */
const HO_HOSTS = {
  mac: { name: 'MacBook Pro', sub: 'Your laptop', icon: 'laptop', path: '~/code/storefront' },
  vps: { name: 'Hetzner CX42', sub: 'Always-on server', icon: 'server', path: '/srv/code/storefront' },
};
const HO_BRANCH = 'fix/login-redirect';
const HO_MSGS = 142;
const HO_TITLE = 'Fix the login redirect loop';

// Every line a machine's folder shows during the handoff (paint() below), reserved so the node keeps one height
// (engines/reserve.js); the server HTML starts in paint()'s idle state, so nothing grows when the script arrives.
const HO_DISK_FIRST = { mac: '3 uncommitted changes', vps: 'Empty folder' };
const HO_PILL_FIRST = { mac: ['Running', 'live'], vps: ['Ready', ''] };
const HO_DISK_ALL = () => ['3 uncommitted changes', 'Left as it was', 'Empty folder', 'Checking the folder', 'Copying 3 changed files', 'Left exactly as it is', `${HO_BRANCH} · checked out`].map(esc);
const hoNodeHTML = (id) => {
  const h = HO_HOSTS[id];
  return `<div class="ms-ho__node" data-host="${id}">
    <span class="ms-ho__ni ms-svg" aria-hidden="true">${ico(h.icon)}</span>
    <span class="ms-ho__nt"><b>${esc(h.name)}</b><small>${esc(h.sub)}</small></span>
    <i class="ms-ho__pill" data-ho-pill="${id}" data-tone="${HO_PILL_FIRST[id][1]}">${HO_PILL_FIRST[id][0]}</i>
    <span class="ms-ho__disk"><code>${esc(h.path)}</code><span class="ed-reserve"><span data-ho-disk="${id}">${HO_DISK_FIRST[id]}</span>${reserveHTML(HO_DISK_ALL())}</span></span>
  </div>`;
};

const handoffHTML = () => `<div class="ms-ho" data-ho data-at="mac" data-files="copy" data-phase="idle">
  <div class="ms-ho__bar">
    <fieldset class="ms-ho__files">
      <legend>Your files</legend>
      <div class="ms-ho__seg">
      <label><input type="radio" name="ho-files" value="copy" checked><span><b>Copy my files over</b><small>Uncommitted changes included</small></span></label>
      <label><input type="radio" name="ho-files" value="leave"><span><b>Leave my files</b><small>The branch is already checked out there</small></span></label>
      </div>
    </fieldset>
    <div class="ms-ho__acts">
      <button type="button" class="ms-ho__go" data-ho-go>Hand off to ${esc(HO_HOSTS.vps.name)}</button>
      <button type="button" class="ed-bars__replay" data-ho-replay>${SVG.again}<span>Replay</span></button>
    </div>
  </div>
  <div class="ms-ho__stage" aria-hidden="true">
    <div class="ms-ho__hosts">
      ${hoNodeHTML('mac')}
      <div class="ms-ho__track"><span class="ms-ho__rail"></span><span class="ms-ho__tok">${mark('claude', 13)}<span>Live session</span></span></div>
      ${hoNodeHTML('vps')}
    </div>
    <div class="aui ms-ho__win">
      ${head({ mark: 'm:claude', title: HO_TITLE, sub: 'Claude Code · storefront', extra: `<span class="ms-ho__mchip"><span class="ms-svg" data-ho-micon>${ico('laptop')}</span><span data-ho-on>MacBook Pro</span></span>` })}
      <div class="aui-feed"><div class="aui-feed__in">
        ${you('After signing in with GitHub I land back on <code>/login</code>.')}
        ${say('Found it: the callback drops the return path. Patching <code>redirect.ts</code>, then I’ll run the end-to-end suite.')}
        ${tools([{ g: 'pencil', name: 'Edit', detail: 'src/auth/redirect.ts', attrs: 'data-state="done"', tail: state({ done: 'Done' }) }, { g: 'terminal', name: 'Run', detail: 'pnpm e2e --project=chromium', attrs: 'data-state="run"', tail: state({ done: 'Done' }) }], { status: spin })}
        <p class="ms-ho__event tnum"><span data-ho-event>Moved to Hetzner CX42 · all ${HO_MSGS} messages kept</span></p>
      </div></div>
      ${composer({ placeholder: 'Reply to Claude…', chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }], send: 'stop' })}
    </div>
    <ol class="ms-ho__steps">
      <li data-ho-step="prep">Preparing the cloud box</li><li data-ho-step="move">Moving the live session</li><li data-ho-step="ready">Running there · lid can close</li>
    </ol>
  </div>
  <p class="ms-ho__read" role="status" aria-live="polite" data-ho-read></p>
  <ul class="ms-ho__facts">
    <li><b>Nothing restarts</b><span>Same session and every message. Links, approvals and history still point at it.</span></li>
    <li><b>Your laptop can sleep</b><span>Once it runs on the server, close the lid. Check in from your phone.</span></li>
    <li><b>Hand it back later</b><span>Bring it home to your laptop the same way. Works with Claude, OpenCode, and supported Codex sessions.</span></li>
  </ul>
  <p class="ms-ho__note">Files go straight from one computer to the other when they can reach each other, and through the encrypted relay when they can’t. Want them to keep matching afterwards? Choose Keep updated in the handoff sheet.</p>
</div>`;

function mountHandoff(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-ho]');
  if (!root) return;
  const go = root.querySelector('[data-ho-go]');
  const replay = root.querySelector('[data-ho-replay]');
  const read = root.querySelector('[data-ho-read]');
  const on = root.querySelector('[data-ho-on]');
  const micon = root.querySelector('[data-ho-micon]');
  const event = root.querySelector('[data-ho-event]');
  const pills = { mac: root.querySelector('[data-ho-pill="mac"]'), vps: root.querySelector('[data-ho-pill="vps"]') };
  const disks = { mac: root.querySelector('[data-ho-disk="mac"]'), vps: root.querySelector('[data-ho-disk="vps"]') };
  const steps = [...root.querySelectorAll('[data-ho-step]')];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const T = reduce ? { prep: 60, move: 60 } : { prep: 1000, move: 1500 };
  const other = (h) => (h === 'mac' ? 'vps' : 'mac');
  const name = (h) => HO_HOSTS[h].name;
  const ORDER = ['prep', 'move', 'ready'];
  let from = 'mac';
  let phase = 'idle';
  let files = 'copy';
  let timers = [];

  const paint = () => {
    const to = other(from);
    const at = phase === 'ready' ? to : from;
    root.dataset.phase = phase;
    root.dataset.files = files;
    root.dataset.at = phase === 'move' ? 'moving' : at;
    root.style.setProperty('--ho-p', phase === 'move' || phase === 'ready' ? (to === 'vps' ? 1 : 0) : (from === 'vps' ? 1 : 0));

    // What each machine says about itself, per phase: the one it leaves goes from Running to "Lid can close" (or idle).
    const left = from === 'mac' ? ['Lid can close', 'rest'] : ['Idle', 'rest'];
    const p = {
      idle: [['Running', 'live'], ['Ready', '']],
      prep: [['Running', 'live'], ['Preparing', 'busy']],
      move: [['Handing off', 'busy'], ['Receiving', 'busy']],
      ready: [left, ['Running', 'live']],
    }[phase];
    pills[from].textContent = p[0][0];
    pills[from].dataset.tone = p[0][1];
    pills[to].textContent = p[1][0];
    pills[to].dataset.tone = p[1][1];

    // The session header names the machine it runs on, as the app does; it changes when the move lands.
    on.textContent = phase === 'move' ? `Moving to ${name(to)}` : name(at);
    micon.innerHTML = ico(phase === 'move' ? 'layers' : HO_HOSTS[at].icon);
    event.textContent = `Moved to ${name(to)} · all ${HO_MSGS} messages kept`;

    if (files === 'copy') {
      disks[from].textContent = phase === 'ready' ? 'Left as it was' : '3 uncommitted changes';
      disks[to].textContent = { idle: 'Empty folder', prep: 'Checking the folder', move: 'Copying 3 changed files', ready: '3 uncommitted changes' }[phase];
    } else {
      disks[from].textContent = 'Left exactly as it is';
      disks[to].textContent = `${HO_BRANCH} · checked out`;
    }

    const idx = ORDER.indexOf(phase);
    steps.forEach((s, k) => { s.dataset.state = idx < 0 ? '' : k < idx || phase === 'ready' ? 'done' : k === idx ? 'on' : ''; });

    const kept = `Same session ID, all ${HO_MSGS} messages`;
    read.textContent = {
      idle: `Claude Code is working on your ${name(from)}. Hand it off, then close the lid.`,
      prep: `Getting ${name(to)} ready…`,
      move: `Moving the live session to ${name(to)}…`,
      ready: to === 'vps'
        ? `Running on ${name(to)}. ${kept}${files === 'copy' ? ', and your 3 uncommitted changes' : ''}. Close the lid; the agent keeps going.`
        : `Back on your ${name(to)}. ${kept}.`,
    }[phase];

    const busy = phase === 'prep' || phase === 'move';
    const target = phase === 'ready' ? from : to;
    go.textContent = busy ? `Moving to ${name(to)}…` : target === 'mac' ? `Hand back to ${name('mac')}` : `Hand off to ${name('vps')}`;
    go.disabled = busy;
  };

  const clear = () => { timers.forEach(clearTimeout); timers = []; };

  const run = (src) => {
    clear();
    from = src;
    root.toggleAttribute('data-snap', true);
    phase = 'idle';
    paint();
    void root.offsetWidth;
    root.removeAttribute('data-snap');
    timers.push(setTimeout(() => { phase = 'prep'; paint(); }, reduce ? 0 : 700));
    timers.push(setTimeout(() => { phase = 'move'; paint(); }, (reduce ? 0 : 700) + T.prep));
    timers.push(setTimeout(() => { phase = 'ready'; paint(); }, (reduce ? 0 : 700) + T.prep + T.move));
  };

  go.addEventListener('click', () => run(phase === 'ready' ? other(from) : from));
  replay.addEventListener('click', () => run(from));
  root.querySelectorAll('input[name="ho-files"]').forEach((input) => {
    input.addEventListener('change', () => {
      files = input.value;
      if (phase === 'idle') paint();
      else run(from);
    });
  });

  paint();
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        if (phase === 'idle') run(from);
      }
    }, { threshold: 0.45 });
    io.observe(root);
  }
}

/* ── #share: add a computer three ways, then share it. The right card follows the real Sharing page
   (apps/ui machineSharing strings): who has access with Owner / Can use / Can manage, a Team row for all members,
   and the separate-users line. Avatars are the only filled marks, as in the app. ─────────────────────────── */
const SH_WAYS = [
  { icon: 'laptop', title: 'This computer', text: 'Install Happier and sign in. It appears in the picker on every device.' },
  { icon: 'server', title: 'A server over SSH', text: 'Pick a saved host and Happier sets it up, or connect it from its own terminal.' },
  { icon: 'cloud', title: 'A new cloud machine', text: 'Create one from a preset on Hetzner, DigitalOcean and more, price first.' },
];
const SH_PEOPLE = [
  { av: 'MP', hue: 'rose', name: 'Maya Park', role: 'Owner', fixed: true },
  { av: 'JC', hue: 'teal', name: 'Jules Chen', role: 'Can use' },
  { av: 'AR', hue: 'azure', name: 'Alex Rivera', role: 'Can manage' },
  { team: true, name: 'Acme', sub: 'Team · All current members, including people who join later', role: 'Can use' },
];
const shareHTML = () => `<div class="ms-sh">
  <div class="ms-sh__ways ed-glass">
    <p class="ms-sh__k">Connect a machine</p>
    <ol class="ed-rail">${SH_WAYS.map((w) => `<li><span class="ms-svg" aria-hidden="true">${ico(w.icon)}</span><span class="ms-sh__wt"><b>${esc(w.title)}</b><small>${esc(w.text)}</small></span></li>`).join('')}</ol>
  </div>
  <figure class="aui ms-sh__app" aria-label="The Sharing page for build-01: Maya Park is the owner, Jules Chen can use it, Alex Rivera can manage it, and the Acme team can use it.">
    <div class="ms-sh__head"><span class="ms-svg" aria-hidden="true">${ico('server')}</span><span><b>Sharing</b><small>build-01 · Ubuntu · always on</small></span></div>
    <p class="ms-sh__desc">People and Teams you add can start sessions in workspaces on build-01.</p>
    <div class="aui-group">
      <p class="aui-group__t">Who has access</p>
      <ul class="aui-group__sheet">${SH_PEOPLE.map((p) => `<li class="aui-row">${p.team ? `<span class="aui-row__g ms-svg">${ico('people')}</span>` : `<span class="ms-sh__av" data-hue="${p.hue}" aria-hidden="true">${p.av}</span>`}<span class="aui-row__t"><b>${esc(p.name)}</b>${p.sub ? `<small>${esc(p.sub)}</small>` : ''}</span><span class="aui-row__meta ms-sh__role${p.fixed ? '' : ' is-pick'}">${esc(p.role)}${p.fixed ? '' : '<i aria-hidden="true">⌄</i>'}</span></li>`).join('')}</ul>
    </div>
    <p class="ms-sh__iso"><span class="ms-svg" aria-hidden="true">${ico('lock')}</span><span><b>Separate users are on for each person on build-01.</b>Each person gets their own Linux user, home and checkout.</span></p>
  </figure>
  <ul class="ms-sh__facts">
    <li><b>Can use or Can manage</b><span>Can use starts sessions, scripts and terminals. Can manage also changes sharing and how agents run there.</span></li>
    <li><b>Their sessions stay theirs</b><span>Sessions someone starts on your machine stay in their history, even after their access ends.</span></li>
    <li><b>Stop sharing any time</b><span>They can’t start new work; anything already running finishes, and open terminals close.</span></li>
  </ul>
</div>`;

/* ── #temporary: help on someone else's computer for one session (docs sessions/temporary-computer.mdx; Runner window
   from ../shared/happierRunner.js, the same one Computer use shows). Steps follow the docs: prepare in New Session, they
   run Happier Runner, review the exact request, Allow, the session appears; Stop Session ends it and revokes access. ── */
const TC_STEPS = [
  ['Prepare a package in New Session', 'Choose Temporary computer as the destination, then its platform (Windows, macOS or Linux), the starting folder and when the package expires. Choose a Team or individual readers if you want to share the session.'],
  ['They run Happier Runner', 'One verified file. Nothing to install on their computer and nobody signs in.'],
  ['They review the exact request', 'Agent, model, prompt, files and permissions in plain words. Secret values stay sealed.'],
  ['They press Allow, and the session is yours', 'It appears in your Happier with the same transcript, steering and approvals as any other session.'],
  ['Stop Session ends it', 'Either side can stop it, and access ends with the session.'],
];
const tempHTML = () => `<div class="ms-tc">
  <div class="ms-tc__flow ed-glass">
    <ol class="ed-steps">${TC_STEPS.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>
    <a class="ms-tc__link" href="/use-cases/it-support">See IT support <span aria-hidden="true">→</span></a>
  </div>
  <figure class="ms-tc__win">${RUNNER_HTML}<figcaption class="ed-cap"><span>Happier Runner on their computer: nothing starts until they press Allow.</span></figcaption></figure>
  <ul class="ms-sh__facts">
    <li><b>A person says yes every time</b><span>Each package needs someone at that computer to approve it, so automations can’t use one.</span></li>
    <li><b>Claimed once</b><span>A package connects one computer, one time. Declining or letting it expire creates nothing.</span></li>
    <li><b>Honest about access</b><span>The review says plainly that the agent runs as their user, in a folder that is not a sandbox.</span></li>
  </ul>
</div>`;

/* ── #security: the Machine Security summary (apps/ui MachineSecurityGradeSummary + machineDetailPage.security.grade
   strings): a letter tile (amber when not A, "?" when Incomplete), title and body, one evidence segment per applicable
   check (amber to fix, neutral passed, dashed not read), the counts line, then To fix / Not checked / Passed rows. A To fix
   row's action opens the existing review ("Review…"); Incomplete appears when unread checks could change the band. ── */
const SEC_ROWS = {
  graded: {
    letter: 'C', tone: 'warn', title: '2 things to fix', body: 'A private service is open to anyone',
    bar: ['fail', 'fail', 'pass', 'pass', 'pass', 'pass', 'pass'], counts: '5 passed · 2 to fix',
    groups: [
      ['To fix', [['fail', 'A private service is open to anyone', '', 'Review…'], ['fail', 'SSH accepts passwords', '', 'Review…']]],
      ['Passed', [['pass', 'Root can’t sign in over SSH'], ['pass', 'Agents run isolated'], ['pass', 'Up to date']]],
    ],
  },
  incomplete: {
    letter: '?', tone: '', title: 'Incomplete', body: 'Some checks weren’t read; the grade could be anywhere from B to D.',
    bar: ['fail', 'pass', 'pass', 'pass', 'pass', 'unread', 'unread'], counts: '4 passed · 1 to fix · 2 not checked',
    groups: [
      ['To fix', [['fail', 'SSH accepts passwords', '', 'Review…']]],
      ['Not checked', [['unread', 'Firewall', 'Happier hasn’t read the firewall’s rules yet.', 'Check again'], ['unread', 'Public routes', 'Happier hasn’t read which services answer from outside yet.', 'Check again']]],
    ],
  },
};
const secGlyph = (k) => (k === 'fail' ? '<i class="ms-se__dot" aria-hidden="true"></i>' : k === 'pass' ? `<span class="ms-svg" aria-hidden="true">${SVG.check}</span>` : '<i class="ms-se__q" aria-hidden="true">?</i>');
const secStateHTML = (id, s) => `<div class="ms-se__state" data-sec-panel="${id}"${id === 'graded' ? ' data-on' : ''}>
    <div class="ms-se__card">
      <span class="ms-se__tile${s.tone ? ` is-${s.tone}` : ''}" role="img" aria-label="${s.letter === '?' ? 'Grade not known: between B and D' : `Grade ${s.letter}`}">${s.letter}</span>
      <div class="ms-se__ct"><b>${esc(s.title)}</b><span>${esc(s.body)}</span>
        <span class="ms-se__bar" aria-hidden="true">${s.bar.map((b) => `<i data-k="${b}"></i>`).join('')}</span>
        <small class="tnum">${esc(s.counts)}</small></div>
    </div>
    ${s.groups.map(([t, rows]) => `<div class="aui-group"><p class="aui-group__t">${esc(t)}</p><ul class="aui-group__sheet">${rows.map(([k, title, sub, act]) => `<li class="aui-row"><span class="aui-row__g">${secGlyph(k)}</span><span class="aui-row__t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${act ? `<span class="aui-btn">${esc(act)}</span>` : ''}</li>`).join('')}</ul></div>`).join('')}
  </div>`;
const securityHTML = () => `<div class="ms-se" data-sec>
  <div class="ms-se__text">
    <ol class="ed-steps">
      <li><b>Open Security on any machine</b><span>One grade for how exposed it is: SSH sign-in, public routes, firewall, agent isolation and updates.</span></li>
      <li><b>See the evidence behind it</b><span>Every check says what Happier read on the machine. Checks it could not read count as not checked, never as passed.</span></li>
      <li><b>Fix a row after you review it</b><span>Review… opens the change that fixes it, such as turning off SSH passwords, and nothing happens until you confirm.</span></li>
      <li><b>Watch the grade move</b><span>When the machine reports the new state, the row moves to Passed and the grade updates in place.</span></li>
    </ol>
    <p class="ms-se__more">Serving apps from this machine? See <a href="/features/servers">Servers</a> and <a href="/features/deployments">Deployments</a>.</p>
  </div>
  <div class="ms-se__stage">
    <div class="ed-seg" role="radiogroup" aria-label="Security summary state"><button type="button" role="radio" aria-checked="true" tabindex="0" data-sec-pick="graded">Graded</button><button type="button" role="radio" aria-checked="false" tabindex="-1" data-sec-pick="incomplete">Some checks not read</button></div>
    <figure class="aui ms-se__app" aria-label="The Security summary for build-01">
      <div class="ms-sh__head"><span class="ms-svg" aria-hidden="true">${ico('server')}</span><span><b>Security</b><small>build-01 · Ubuntu 24.04 · always on</small></span></div>
      ${secStateHTML('graded', SEC_ROWS.graded)}${secStateHTML('incomplete', SEC_ROWS.incomplete)}
    </figure>
  </div>
</div>`;

function mountSecurity(sec) {
  const root = sec.querySelector('[data-sec]');
  if (!root) return;
  const picks = [...root.querySelectorAll('[data-sec-pick]')];
  const panels = [...root.querySelectorAll('[data-sec-panel]')];
  const go = (i, focus = false) => {
    const cur = (i + picks.length) % picks.length;
    picks.forEach((p, k) => { p.setAttribute('aria-checked', String(k === cur)); p.tabIndex = k === cur ? 0 : -1; });
    panels.forEach((p) => p.toggleAttribute('data-on', p.dataset.secPanel === picks[cur].dataset.secPick));
    if (focus) picks[cur].focus({ preventScroll: true });
  };
  picks.forEach((p, i) => {
    p.addEventListener('click', () => go(i));
    p.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); go(to, true); }
    });
  });
}

/* ── Machine Pools (#pools), Dev Container start (#dev-container) and re-pair (tab beside Vitals and Guard), drawn on the
   shared .aui sheet: rows grouped by the pool's priority tiers, live load as the shared meter, choice rows for the
   environment, and an event line for the ready result. Pool anatomy follows design-lab machine-pools-1206 (C1, C3). ── */
const poolHTML = `<div class="aui aui--sheet" role="img" aria-label="The team-builds pool: Least busy placement; build-01 and vps-1 are used first; then a Happier Cloud preset, and cloud-7f2 running three of four sessions.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>team-builds</b><small>Pool · 2 machines · 1 Happier Cloud preset</small></div>
    ${auiGroup({ rows: [auiRow({ title: 'Choose a machine', right: seg(['Least busy', 'Fill one first'], 0) })] })}
    ${auiGroup({ title: 'First', rows: [
      auiRow({ g: 'server', title: 'build-01', sub: 'Your machine', meta: '3 sessions' }),
      auiRow({ g: 'server', title: 'vps-1', sub: 'Your machine', meta: '1 session' }),
    ] })}
    ${auiGroup({ title: 'Then', rows: [
      auiRow({ g: 'box', title: 'Standard preset', sub: 'Happier Cloud', meta: '1 of 3' }),
      auiRow({ g: 'box', title: 'cloud-7f2', sub: 'Started by this pool', meta: '3 of 4 sessions' }),
    ] })}
  </div>
</div>`;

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

  hero: {
    layout: 'center',
    title: 'Run sessions on your machine, in local sandboxes or in the cloud',
    lede: 'Pick where each session runs from one menu: your laptop, a Docker or Lima sandbox on a computer you own, a server your team shares, or a cloud sandbox that starts when you press Send. Move a live session between them at any time.',
    stage: heroStageHTML(),
    mount(el) {
      paintMarks(el, theme());
    },
    cap: 'The machine picker in every new session: your computers, shared servers, pools and presets.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'custom',
      id: 'providers',
      label: PROVIDERS_LABEL,
      html: providersHTML(),
      mount(sec) {
        paintMarks(sec, theme());
      },
    },

    {
      type: 'custom',
      id: 'picker',
      eyebrow: 'ONE PICKER FOR EVERY COMPUTER',
      title: 'One menu for your machines, local sandboxes, cloud machines and cloud sandboxes',
      lede: 'Every new session opens the same picker. Pick a row to see where the agent will run. Presets show their price before anything is created. When a managed Machine reports launch policy, the composer shows the agents and permission modes that Machine allows.',
      html: pickerHTML(),
      mount: mountPicker,
    },

    {
      type: 'custom',
      id: 'places',
      eyebrow: 'CHOOSE PER SESSION',
      title: 'Five places a session can run',
      lede: 'Pick one to see what it is good for, then jump to it on the map below. You can use all five in the same workspace.',
      html: placesHTML(),
      mount: mountPlaces,
    },

    {
      type: 'custom',
      id: 'topology',
      eyebrow: 'WHERE YOUR SESSIONS RUN',
      title: 'Your laptop, your server, a cloud sandbox and a team server, all at once',
      lede: 'One workspace uses every kind of computer together. Pick one to see what runs there: quick fixes on your laptop, long test runs in sandboxes on your own server, experiments in a cloud sandbox, and each teammate in their own sandbox on the shared server.',
      html: computeTopologyHTML({ id: 'machines-ctp', initial: 'server' }),
      mount: mountComputeTopology,
    },

    {
      type: 'spotlights',
      id: 'isolation',
      eyebrow: 'ISOLATION & PLACEMENT',
      title: 'Decide once where work runs. Every surface follows it.',
      items: [
        {
          id: 'isolation-policy',
          flip: false,
          eyebrow: 'PER-WORK-KIND ISOLATION',
          title: 'Keep bots and automations in sandboxes while you code directly',
          text: 'Each machine has one Isolation page with three choices: sessions you start, sessions started by messages from bots and channels, and sessions started by workflows. Code directly on your laptop while every bot or overnight workflow runs in a fresh Docker sandbox or a kept Lima VM. The machine itself enforces the choice, so it holds whether work starts from your desktop, your phone, the terminal or voice.',
          points: [
            'New sandbox each time (removed once unused after you archive or delete its session) or one kept sandbox, so installs and caches carry over',
            'Docker, Lima or Lume missing? The page says so and installs it in one press',
            'The agent’s own sandbox inside yours stays off unless you turn it on',
            'Need it on the real machine once? People who manage it can pick Run directly this time when they start a session themselves',
          ],
          pic: {
            ...ISOLATION_FOCUS,
            alt: 'The Isolation page for devbox: sessions you start get a new Node 22 sandbox each time, sessions started by messages share one kept Python 3.12 sandbox, and workflows run directly.',
          },
          cap: 'One machine, three kinds of work, each with its own place to run.',
        },
        {
          id: 'project-files',
          flip: false,
          eyebrow: 'SAFE PROJECT FILES',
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
          eyebrow: 'DEV CONTAINERS',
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
      type: 'spotlights',
      id: 'pools',
      label: 'Machine Pools',
      items: [
        {
          id: 'machine-pools',
          flip: false,
          eyebrow: 'MACHINE POOLS',
          title: 'A pool picks the machine with&nbsp;room',
          text: 'A pool looks first at enrolled machines. It can start one from a preset within your limits or use the least busy running machine at the cap when it can take the work.',
          points: [
            '<b>Least busy or Fill one first.</b> Spread sessions out, or fill one machine before using the next.',
            '<b>Your limits.</b> Set how many machines the pool may start, and how many sessions each one takes.',
          ],
          fact: 'See where work lands and why. A job that can wake a stopped cloud machine can start while your laptop sleeps.',
          pic: { html: poolHTML, ar: 1.05, w: 480 },
          cap: 'One pool: two enrolled machines first, then a Happier Cloud preset.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'lazy-start',
      eyebrow: 'CLOUD SANDBOXES ON DEMAND',
      title: 'A cloud sandbox costs nothing until you press Send',
      lede: 'Picking a cloud sandbox reserves nothing while you write. Choose a repository and branch in Code, then press Send: Happier creates the sandbox, prepares a separate worktree and runs the preset’s setup. Choose Delete and the sandbox is removed once unused after you archive or delete its session.',
      html: lazyStartHTML(),
      mount: mountLazyStart,
    },

    {
      type: 'custom',
      id: 'handoff',
      eyebrow: 'LIVE SESSION HANDOFF',
      title: 'Close your laptop. The session keeps running on a server.',
      lede: 'The agent is halfway through a long task and you have to leave. Hand the live session from your laptop to a cloud machine or your own server: the conversation and your uncommitted changes move with it, the agent carries on from the same message, and your laptop can sleep.',
      html: handoffHTML(),
      mount: mountHandoff,
    },

    {
      type: 'custom',
      id: 'share',
      eyebrow: 'ADD AND SHARE MACHINES',
      title: 'Add a computer in a minute, then share it with a teammate or your whole team',
      lede: 'Connect this computer, a server over SSH or a new cloud machine. Then give people or a whole Team access: it appears in their machine picker under Shared with you, and each person can get their own user on it so nobody reads anyone else’s work.',
      html: shareHTML(),
    },

    {
      type: 'custom',
      id: 'temporary',
      eyebrow: 'TEMPORARY COMPUTERS',
      title: 'Help on someone else’s computer for one session, with nothing to install',
      lede: 'A colleague’s laptop, a customer’s workstation or a freshly imaged box. Send a Happier Runner file, they review exactly what will run and press Allow, and the session appears in your Happier. Access ends when the session stops.',
      html: tempHTML(),
    },

    {
      type: 'custom',
      id: 'security',
      eyebrow: 'SECURITY GRADE',
      title: 'See how exposed each machine is, with the evidence, and fix it in place',
      lede: 'Each machine gets one grade built from what Happier actually read on it. When a check could not be read, the grade says Incomplete and shows the range it could fall in, so a stale reading never looks safe.',
      html: securityHTML(),
      mount: mountSecurity,
    },

    {
      type: 'spotlights',
      id: 'remote-workspaces',
      eyebrow: 'REMOTE WORKSPACES',
      title: 'Open supported Linux SSH and Coder folders without a persistent daemon',
      items: [
        {
          id: 'remote-attach',
          flip: true,
          eyebrow: 'NO PERSISTENT DAEMON',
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
      eyebrow: 'FLEET, HANDOFF & MACHINE HEALTH',
      title: 'Keep every machine ready and healthy',
      railLabel: 'Fleet, handoff, and machine health',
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
          id: 'vitals-guard',
          label: 'Machine health',
          icon: 'pulse',
          title: 'Catch runaway processes and memory pressure before your box locks up',
          text: 'Every machine in one table with its work, CPU, memory and disk. Open one for live vitals and a week of history, clean up leftover processes, and free storage with a 7-day trash. Guard stops idle work when memory runs short and never touches working sessions or anything that isn’t Happier’s.',
          pic: {
            ...MACHINES_HEALTH,
            alt: 'The Machines page: Mac Studio and MacBook Pro with work, CPU, memory and disk, and the Machine health card with vitals and Guard.',
          },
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
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'AND EVERYTHING AROUND IT',
      title: 'Built for real daily work across every OS and team',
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
      eyebrow: 'UNDER THE HOOD',
      title: 'Providers, how isolation is enforced, and how to script it',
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
      eyebrow: 'QUESTIONS',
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
