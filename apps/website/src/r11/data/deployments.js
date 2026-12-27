// Deployments: ship to platforms and to your own servers, and run it all from one place. A live scene opens each chapter
// (../scenes/deployments); the real screenshots, details and facts follow it. "Describe your app" is one chapter, for people without code.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { journeyHTML, mountJourney, SHIP_STOPS } from '../engines/ship-journey.js';
import { reserveHTML } from '../engines/reserve.js';
import * as agents from '../scenes/deployments/agents.js';
import * as cloud from '../scenes/deployments/cloud.js';
import * as data from '../scenes/deployments/data.js';
import * as previews from '../scenes/deployments/previews.js';
import * as road from '../scenes/deployments/road.js';
import * as watch from '../scenes/deployments/watch.js';
import { BACKUPS, CODE_HOSTS, DATABASES, DEPLOY_TARGETS, wallOf } from '../engines/works-with.js';

const AUTO_QUESTIONS = { r11: 'deployments/auto-questions', size: [1440, 900] };
const PLATFORM_ENV = { r11: 'deployments/platform-env', size: [2880, 1880] };
const DOMAINS_TLS = { r11: 'deployments/domains-tls', size: [2880, 1880] };
const SECRETS_BIND = { r11: 'deployments/secrets-bind', size: [2880, 1880] };
const DATA_BACKUPS = { r11: 'deployments/data-backups', size: [2882, 1880] };
const TELEMETRY_PANEL = { r11: 'deployments/telemetry-panel', size: [2880, 2000] };
const PREPARE_AGENT = { r11: 'deployments/prepare-agent', size: [2880, 1880] };

const D5D_PR = { lab: 'deployments/d5d-pr', size: [2880, 1880] };
const ADDAPP_CATALOG = { lab: 'deployments/addapp-catalog', size: [2880, 1880] };
const D2D_HISTORY = { lab: 'deployments/d2d-history', size: [2880, 1880] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
});

/* ── 7. Under the Hood (4 ledger rows with real CLI/config/UI proofs) ────────────────────────────────────────────────── */
const CLI_PROOF = {
  title: 'Terminal · CLI & GitHub Actions',
  copy: 'happier actions get deployments.deploy --github-actions --environment env_prod',
  html: `<span class="c-dim"># Typed deployments.* Actions from CLI, MCP, or agents</span>
<span class="c-sun">$</span> happier deployments deploy --environment env_staging
<span class="c-sun">$</span> happier deployments promote --from env_staging --to env_prod
<span class="c-sun">$</span> happier deployments rollback --environment env_prod --to #36

<span class="c-dim"># Generate a GitHub Actions step with a single-Environment token</span>
<span class="c-sun">$</span> happier actions get deployments.deploy \\
    --github-actions --environment env_prod`,
};

const SECRETS_PROOF = {
  title: 'Saved Secrets · zero-leak boundary',
  html: `<span class="c-dim"># Agents & Auto-mode suggestions receive names + boolean only</span>
{
  <span class="c-sun">"variables"</span>: [
    { <span class="c-sun">"name"</span>: "DATABASE_URL",       <span class="c-sun">"secret"</span>: true,  <span class="c-sun">"phase"</span>: "runtime" },
    { <span class="c-sun">"name"</span>: "STRIPE_SECRET_KEY",  <span class="c-sun">"secret"</span>: true,  <span class="c-sun">"phase"</span>: "runtime" },
    { <span class="c-sun">"name"</span>: "PUBLIC_API_ORIGIN",  <span class="c-sun">"secret"</span>: false, <span class="c-sun">"phase"</span>: "both" }
  ]
}
<span class="c-dim"># Raw values stay E2EE and seal per Machine at deploy time.</span>
<span class="c-dim"># Fork PR previews: off by default · per-SHA approval · 0 prod secrets.</span>`,
};

const PERMS_PROOF = {
  title: 'Environment · Deployers & Approvals',
  html: `<span class="c-sun">Environment</span>  Production (api.happier.dev)
<span class="c-sun">Deployers</span>    managers | members | chosen

<span class="c-dim"># Per-surface Action approval rules</span>
UI     <span class="c-sun">Ask first</span>   Confirm before Production deploy
Agent  <span class="c-sun">Ask first</span>   Agent builds &amp; verifies preview only
MCP    <span class="c-sun">Ask first</span>   Explicit tap required
CLI    <span class="c-sun">Scoped</span>      Single-Environment API token

<span class="c-dim"># Pricing facts: declared target manifests ("as of date · source")</span>`,
};

/* ── Zero-config builds, temporary addresses & Machine Security grade (#railpack-grade) ──
   Grounded in .project/plans/2026-11-28-build-address-grade/PLAN.md: Railpack hints are
   labelled "Found in repo"; temporary offers carry their audience; the grade uses the D1
   rubric (A = 0, B = 1, C = 2, D = 3, F ≥ 4 penalty) and every Fix goes through a review. */
const RG_MACHINE = 'hetzner-fsn1';

const RG_HINTS = [
  { k: 'Framework', v: 'Next.js' },
  { k: 'Start command', v: 'next start', code: true },
  { k: 'Port', v: '3000' },
];

const RG_STEPS = [
  { t: 'Read the repo', d: 'No Dockerfile, no compose file, just your code' },
  { t: 'Plan the build', d: 'Railpack writes the build plan for you' },
  { t: 'Build the image', d: 'The exact plan is kept in the deploy receipt' },
  { t: 'Start and check health', d: `Healthy on ${RG_MACHINE}` },
  { t: 'Open the address', d: 'HTTPS ready' },
];

const RG_ADDRS = [
  {
    id: 'public',
    label: 'Public link',
    tags: ['Temporary', 'Public'],
    url: 'bakery-menu.203-0-113-24.sslip.io',
    note: 'Anyone with the link can open it, and the name shows the server’s IP. Add your own domain whenever you’re ready.',
  },
  {
    id: 'tunnel',
    label: 'Quick tunnel',
    tags: ['Temporary', 'Public', 'Test only'],
    url: 'calm-otter-river.trycloudflare.com',
    note: 'Works behind a home router with no open ports and no Cloudflare account. The link ends when the tunnel stops.',
  },
  {
    id: 'tailnet',
    label: 'Tailnet only',
    tags: ['Temporary', 'Tailnet only'],
    url: `${RG_MACHINE}.tail4c2e.ts.net`,
    note: 'Only devices on your tailnet can open it. Nothing is exposed to the internet.',
  },
];

const RG_BANDS = ['A', 'B', 'C', 'D', 'F'];

const RG_FIXES = [
  {
    id: 'updates',
    weight: 1,
    title: 'Updates waiting',
    detail: '6 updates waiting, none for security',
    review: `Install 6 updates on ${RG_MACHINE}`,
    reviewBody: 'Nothing else changes. You can leave the page; it shows in Activity.',
    confirm: 'Install now',
    working: 'Installing 6 updates…',
    passed: 'Up to date',
  },
  {
    id: 'restart',
    weight: 1,
    title: 'Needs a restart to finish updating',
    detail: 'Installed updates take effect after a restart',
    review: `Restart ${RG_MACHINE}`,
    reviewBody: 'Happier checks nothing is running there first.',
    confirm: 'Restart',
    working: 'Restarting, waiting for it to come back…',
    passed: 'No restart waiting',
  },
];

const RG_PASSED = [
  'Root can’t sign in over SSH',
  'SSH doesn’t accept passwords',
  'No private service is open to anyone',
  'Firewall in place',
  'Agents run isolated',
];

const rgCheck = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.4l2.8 2.8 6.2-6.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const rgLock = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.4 7V5.2a2.6 2.6 0 015.2 0V7" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

function railpackGradeHTML() {
  const hints = RG_HINTS.map((h) => `<div class="dpl-rg__hint"><dt>${esc(h.k)}</dt><dd>${h.code ? `<code>${esc(h.v)}</code>` : esc(h.v)}<span class="dpl-rg__found">Found in repo</span></dd></div>`).join('');
  const steps = RG_STEPS.map((s, i) => `<li class="dpl-rg__step" data-rg-step="${i}" data-state="idle"><i aria-hidden="true">${rgCheck}</i><div><b>${esc(s.t)}</b><span>${esc(s.d)}</span></div></li>`).join('');
  const addrs = RG_ADDRS.map((a, i) => `<button type="button" class="dpl-rg__addr" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-rg-addr="${a.id}"><b>${esc(a.label)}</b><span>${a.tags.map(esc).join(' · ')}</span></button>`).join('');
  const fixes = RG_FIXES.map((f) => `<li class="dpl-rg__fix" data-rg-fix="${f.id}" data-state="open">
      <div class="dpl-rg__fixrow">
        <i class="dpl-rg__dot" aria-hidden="true"></i>
        <div class="dpl-rg__fixtxt"><b>${esc(f.title)}</b><span class="ed-reserve"><span data-rg-fixdetail>${esc(f.detail)}</span>${reserveHTML([esc(f.detail), esc(f.working)])}</span></div>
        <button type="button" class="dpl-rg__btn dpl-rg__btn--ghost" data-rg-review aria-expanded="false" aria-controls="rg-review-${f.id}">Review fix</button>
      </div>
    </li>`).join('');
  // A fix's review opens in place of the list, and "Nothing to fix" takes the list's place once both are fixed: all of
  // them share one grid cell (deployments.css .dpl-rg__fixstack), so reviewing and fixing never change the panel's height.
  const reviews = RG_FIXES.map((f) => `<div class="dpl-rg__review" id="rg-review-${f.id}" data-rg-reviewfor="${f.id}" data-away>
        <p><b>${esc(f.review)}</b>${esc(f.reviewBody)}</p>
        <div class="dpl-rg__reviewbtns">
          <button type="button" class="dpl-rg__btn" data-rg-confirm>${esc(f.confirm)}</button>
          <button type="button" class="dpl-rg__btn dpl-rg__btn--ghost" data-rg-cancel>Cancel</button>
        </div>
      </div>`).join('');
  const passed = RG_PASSED.map((p) => `<li><i aria-hidden="true">${rgCheck}</i>${esc(p)}</li>`).join('');
  const bands = RG_BANDS.map((b) => `<li data-band="${b}">${b}</li>`).join('');
  const first = RG_ADDRS[0];

  return `<div class="dpl-rg" data-rg>
    <article class="dpl-rg__panel" aria-labelledby="rg-build-h">
      <header class="dpl-rg__head">
        <h3 id="rg-build-h">Drop in a bare repo. Open a live link before you touch DNS.</h3>
      </header>
      <div class="dpl-rg__repo">
        <span class="dpl-rg__reponame">bakery-menu <small>main</small></span>
        <span class="dpl-rg__chips"><span>No Dockerfile</span><span>No compose file</span></span>
      </div>
      <dl class="dpl-rg__hints">${hints}</dl>
      <ol class="dpl-rg__steps" aria-label="Build progress">${steps}</ol>
      <div class="dpl-rg__addrs" role="radiogroup" aria-label="Temporary address">${addrs}</div>
      <div class="dpl-rg__url" data-rg-url data-state="idle" aria-live="polite">
        <span class="dpl-rg__lock">${rgLock}</span>
        <span class="dpl-rg__urltxt" data-rg-urltxt>https://${esc(first.url)}</span>
        <span class="dpl-rg__pill" data-rg-pill>Not built yet</span>
      </div>
      <p class="dpl-rg__note" data-rg-note>${esc(first.note)}</p>
      <div class="dpl-rg__actions">
        <button type="button" class="dpl-rg__btn dpl-rg__btn--primary" data-rg-run>Build and open</button>
        <span class="dpl-rg__hintline">Wrong guess? Override any hint before you deploy.</span>
      </div>
    </article>

    <article class="dpl-rg__panel" aria-labelledby="rg-grade-h">
      <header class="dpl-rg__head">
        <h3 id="rg-grade-h">See how safe ${RG_MACHINE} is, and fix it in place.</h3>
      </header>
      <div class="dpl-rg__gradebox">
        <div class="dpl-rg__grade" data-rg-grade data-band="C" aria-hidden="true"><span data-rg-letter>C</span></div>
        <div class="dpl-rg__gradetxt">
          <b data-rg-gradelabel aria-live="polite">Grade C</b>
          <span data-rg-gradecount>2 things to fix</span>
          <ol class="dpl-rg__bands" aria-hidden="true">${bands}</ol>
        </div>
      </div>
      <section class="dpl-rg__group" aria-labelledby="rg-fix-h">
        <h4 id="rg-fix-h">To fix</h4>
        <div class="dpl-rg__fixstack" data-rg-fixstack>
          <ul class="dpl-rg__fixes" data-rg-fixes>${fixes}</ul>
          ${reviews}
          <p class="dpl-rg__done" data-rg-done data-away>Nothing to fix. ${RG_MACHINE} passes every check.</p>
        </div>
      </section>
      <section class="dpl-rg__group" aria-labelledby="rg-pass-h">
        <h4 id="rg-pass-h">Passed <span class="tnum" data-rg-passcount>${RG_PASSED.length}</span></h4>
        <ul class="dpl-rg__passed" data-rg-passed>${passed}</ul>
      </section>
      <div class="dpl-rg__foot">
        <p>A check Happier couldn’t read says “Not checked”, it never counts as a pass.</p>
        <button type="button" class="dpl-rg__btn dpl-rg__btn--ghost" data-rg-reset data-away>Start over</button>
      </div>
    </article>
  </div>`;
}

function mountRailpackGrade(sec) {
  const root = sec.querySelector('[data-rg]');
  if (!root) return;
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));

  /* Build + address */
  const steps = [...root.querySelectorAll('[data-rg-step]')];
  const addrBtns = [...root.querySelectorAll('[data-rg-addr]')];
  const urlBox = root.querySelector('[data-rg-url]');
  const urlTxt = root.querySelector('[data-rg-urltxt]');
  const pill = root.querySelector('[data-rg-pill]');
  const note = root.querySelector('[data-rg-note]');
  const runBtn = root.querySelector('[data-rg-run]');
  let addr = RG_ADDRS[0];
  let built = false;
  let running = false;
  let swapToken = 0;

  const setUrl = (state, text) => {
    urlBox.dataset.state = state;
    pill.textContent = text;
  };

  const pickAddr = async (id, focus = false) => {
    addr = RG_ADDRS.find((a) => a.id === id) || RG_ADDRS[0];
    addrBtns.forEach((b) => {
      const on = b.dataset.rgAddr === addr.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus({ preventScroll: true });
    });
    urlTxt.textContent = `https://${addr.url}`;
    note.textContent = addr.note;
    if (!built || running) return;
    const token = ++swapToken;
    setUrl('working', 'Setting up…');
    await wait(700);
    if (token === swapToken) setUrl('live', 'Live');
  };

  addrBtns.forEach((b, i) => {
    b.addEventListener('click', () => pickAddr(b.dataset.rgAddr));
    b.addEventListener('keydown', (e) => {
      const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      pickAddr(addrBtns[(next + addrBtns.length) % addrBtns.length].dataset.rgAddr, true);
    });
  });

  runBtn.addEventListener('click', async () => {
    if (running) return;
    running = true;
    built = false;
    swapToken++;
    runBtn.disabled = true;
    runBtn.textContent = 'Building…';
    steps.forEach((s) => { s.dataset.state = 'idle'; });
    setUrl('working', 'Building…');
    for (const s of steps) {
      s.dataset.state = 'run';
      await wait(620);
      s.dataset.state = 'done';
    }
    built = true;
    running = false;
    setUrl('live', 'Live');
    runBtn.disabled = false;
    runBtn.textContent = 'Build again';
  });

  /* Security grade */
  const fixRows = [...root.querySelectorAll('[data-rg-fix]')];
  const gradeEl = root.querySelector('[data-rg-grade]');
  const letter = root.querySelector('[data-rg-letter]');
  const gradeLabel = root.querySelector('[data-rg-gradelabel]');
  const gradeCount = root.querySelector('[data-rg-gradecount]');
  const done = root.querySelector('[data-rg-done]');
  const fixStack = root.querySelector('[data-rg-fixstack]');
  const passedList = root.querySelector('[data-rg-passed]');
  const passCount = root.querySelector('[data-rg-passcount]');
  const resetBtn = root.querySelector('[data-rg-reset]');
  const fixed = new Set();
  /** Out of sight, with its place kept (deployments.css). */
  const away = (el, on) => el.toggleAttribute('data-away', on);

  const paintGrade = () => {
    const penalty = RG_FIXES.filter((f) => !fixed.has(f.id)).reduce((n, f) => n + f.weight, 0);
    const band = RG_BANDS[Math.min(penalty, RG_BANDS.length - 1)];
    const left = RG_FIXES.length - fixed.size;
    if (gradeEl.dataset.band !== band) {
      gradeEl.dataset.band = band;
      letter.textContent = band;
      gradeEl.classList.remove('is-bump');
      void gradeEl.offsetWidth;
      gradeEl.classList.add('is-bump');
    }
    gradeLabel.textContent = `Grade ${band}`;
    gradeCount.textContent = left === 0 ? 'Nothing to fix' : left === 1 ? '1 thing to fix' : `${left} things to fix`;
    away(done, left !== 0);
    away(resetBtn, fixed.size === 0);
    passCount.textContent = String(RG_PASSED.length + fixed.size);
  };

  fixRows.forEach((row) => {
    const fix = RG_FIXES.find((f) => f.id === row.dataset.rgFix);
    const reviewBtn = row.querySelector('[data-rg-review]');
    const review = root.querySelector(`[data-rg-reviewfor="${fix.id}"]`);
    const detail = row.querySelector('[data-rg-fixdetail]');
    const close = () => { away(review, true); fixStack.dataset.view = ''; reviewBtn.setAttribute('aria-expanded', 'false'); };
    reviewBtn.addEventListener('click', () => {
      away(review, false);
      fixStack.dataset.view = 'review';
      reviewBtn.setAttribute('aria-expanded', 'true');
      review.querySelector('[data-rg-confirm]').focus({ preventScroll: true });
    });
    review.querySelector('[data-rg-cancel]').addEventListener('click', () => { close(); reviewBtn.focus({ preventScroll: true }); });
    review.querySelector('[data-rg-confirm]').addEventListener('click', async () => {
      close();
      row.dataset.state = 'working';
      reviewBtn.disabled = true;
      detail.textContent = fix.working;
      await wait(1300);
      if (row.dataset.state !== 'working') return;
      row.dataset.state = 'gone';
      await wait(260);
      away(row, true);
      const li = document.createElement('li');
      li.className = 'is-new';
      li.dataset.rgFixed = fix.id;
      li.innerHTML = `<i aria-hidden="true">${rgCheck}</i>${esc(fix.passed)}`;
      passedList.prepend(li);
      fixed.add(fix.id);
      paintGrade();
    });
  });

  resetBtn.addEventListener('click', () => {
    fixed.clear();
    passedList.querySelectorAll('[data-rg-fixed]').forEach((li) => li.remove());
    fixRows.forEach((row) => {
      const fix = RG_FIXES.find((f) => f.id === row.dataset.rgFix);
      away(row, false);
      row.dataset.state = 'open';
      row.querySelector('[data-rg-review]').disabled = false;
      row.querySelector('[data-rg-fixdetail]').textContent = fix.detail;
    });
    paintGrade();
    fixRows[0]?.querySelector('[data-rg-review]').focus({ preventScroll: true });
  });
}

export default {
  docs: 'https://docs.happier.dev/extras/deploy-an-app',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Deploy anywhere.<br>Run it all from here.',
    lede: 'Ship to Vercel, Cloudflare, Railway or your own servers. Connect your database, add your domain and watch it run, with your agents at every step.',
    scene: road.html,
    mount: road.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Deploy it where you want.',
      lede: 'On the platforms you already use or a server of your own, with your databases, your backups and your code hosts.',
      groups: [
        {
          label: 'Deploy to',
          items: wallOf(DEPLOY_TARGETS),
        },
        {
          label: 'Databases',
          items: wallOf(DATABASES),
        },
        {
          label: 'Backups',
          items: wallOf(BACKUPS),
        },
        {
          label: 'Code and agents',
          items: [
            ...wallOf(CODE_HOSTS),
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
          ],
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'multi-target-more',
      label: 'One screen for all of it',
      items: [
        {
          id: 'multi-target',
          wide: true,
          title: 'One screen for all of it.',
          text: 'Your Docker servers, Vercel, Cloudflare Workers and Pages, and Railway sit side by side. Every place your app runs has the same six tabs: overview, history, variables, domains, permissions and settings. There is no Happier format to learn, so nothing locks you in. Previews, promotion, backups and rollback follow what each place supports.',
          points: [
            '<strong>Every release leaves a receipt</strong>: the commit, the image, who pressed deploy and the full logs, in one history.',
            '<strong>It ships while your laptop sleeps</strong>: Vercel, Cloudflare and Railway deploy from your Home. Compose apps deploy on the server you chose.',
            '<strong>One app on several servers</strong>: pick the servers, and follow health and rollback for each one.',
            '<strong>Every project in one overview</strong>: see all your running apps, on every machine and platform.',
            '<strong>Your plan, next to the price</strong>: connected Vercel and Cloudflare accounts show your own plan, with dated plan facts.',
          ],
          pic: {
            ...PLATFORM_ENV,
            crop: [712, 78, 2168, 1480],
            mcrop: [727, 266, 1300, 1034],
            alt: 'Six-tab Environment screen showing Vercel Production, own-server Docker Compose Production API and Staging, Cloudflare Docs, and PR Previews in one workspace.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'cloud',
      title: 'Turn any server into your own cloud.',
      lede: 'Rent a small one or use the computer under your desk. Your apps, databases and tools move in, each with its own address and HTTPS.',
      html: `${cloud.html}<p class="ed-more"><a href="/features/servers">More on Servers <span aria-hidden="true">→</span></a></p>`,
      mount: cloud.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'app-catalog-more',
      label: 'Run it yourself, without the evening of setup',
      items: [
        {
          id: 'app-catalog',
          flip: true,
          title: 'Run it yourself, without the evening of setup.',
          text: 'Pick PostgreSQL, MySQL, MariaDB, MongoDB, Redis, pgweb, Adminer, Coder or the telemetry collector from the catalog. Take a template from the Coolify and Dokploy communities, paste any Compose file, or run any Docker image.',
          points: [
            '<strong>Nothing hidden</strong>: read every password, disk and address before a single container starts.',
            '<strong>Kept fresh</strong>: see when a newer version is out, and get a clear “create your admin now” for apps that need one.',
            '<strong>Already running something?</strong> Take over a Compose app on your server without rebuilding it.',
          ],
          pic: {
            ...ADDAPP_CATALOG,
            crop: [809, 161, 1959, 1290],
            alt: 'Self-hosted App Catalog showing built-in picks, community catalog templates, Paste a Compose file, and Run a Docker image.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'railpack-grade',
      title: 'No Dockerfile? No problem.',
      lede: 'Happier reads your code, builds it with Railpack and opens a temporary HTTPS address, so you can try it right away. Your server gets a grade from A to F, and every fix is one review away.',
      html: railpackGradeHTML(),
      mount: mountRailpackGrade,
    },

    {
      type: 'custom',
      id: 'data',
      title: 'Your database comes along.<br>So does every night.',
      lede: 'Run one on your server or connect Neon, Supabase or Railway. Back it up on your schedule, encrypted, and go back to any night you kept.',
      html: `${data.html}<p class="ed-more"><a href="/features/databases">More on Databases <span aria-hidden="true">→</span></a></p>`,
      mount: data.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'previews',
      title: 'Every pull request, already running.',
      lede: 'Open a change on your phone before you merge it. Each one has its own address, and it’s gone when you’re done.',
      html: previews.html,
      mount: previews.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'previews-rollback-more',
      label: 'Try it before it’s real',
      items: [
        {
          id: 'previews-rollback',
          flip: false,
          title: 'Try it before it’s real.',
          text: 'On your own server, every pull request can get its own address, health check and, if you want, its own empty database. Close the pull request and all of it is cleaned up. Vercel and Cloudflare Pages previews show up in the same pull request.',
          points: [
            '<strong>Promote what you tested</strong>: move a release from staging to production without building it again.',
            '<strong>Go back in one step</strong>: open the history and return to any release you kept.',
            '<strong>Safe with strangers</strong>: changes from outside your team stay off until you approve each commit, and never get production secrets.',
          ],
          pic: {
            ...D5D_PR,
            crop: [1166, 230, 1440, 965],
            alt: 'Pull request #142 with a live preview URL (pr-142.preview.happier.dev), passing health check, and automatic cleanup on close, alongside a fork PR awaiting approval.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'agents',
      title: 'An agent at every step.<br>You at the one that counts.',
      lede: 'They write the setup, try the preview, read the logs and keep watch. Production waits for you.',
      html: agents.html,
      mount: agents.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'watch',
      title: 'When it breaks,<br>the fix is already there.',
      lede: 'Happier checks your app around the clock. An agent finds out what changed, and you choose: go back, or ship the fix.',
      html: `${watch.html}<p class="ed-more"><a href="/features/monitoring">More on Monitoring <span aria-hidden="true">→</span></a><a href="/features/telemetry">More on Telemetry <span aria-hidden="true">→</span></a></p>`,
      mount: watch.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      title: 'And the parts nobody likes setting up.',
      lede: 'Your own address with HTTPS, secrets agents never read, backups you can restore, and an agent that writes the deploy setup for you.',
      railLabel: 'Deployment operations',
      items: [
        {
          id: 'domains',
          icon: 'browser',
          label: 'Domains and HTTPS',
          title: 'Your own address, with HTTPS set up for you',
          text: 'Add your own domain and Happier sets up HTTPS: Caddy on your server when ports 80 and 443 are open, or a Cloudflare Tunnel with no open ports at all. It checks your DNS records and says exactly what to change. When a platform like Vercel asks for DNS records, Happier can add them for you in Cloudflare or Amazon Route 53. Redirects, path routing, password protection and wildcards are built in. Custom domains need a Linux server.',
          pic: {
            ...DOMAINS_TLS,
            crop: [1330, 250, 1410, 1630],
            alt: 'Domains tab showing Caddy automatic TLS routes, a Cloudflare Tunnel hostname, and DNS record checks.',
          },
        },
        {
          id: 'secrets',
          icon: 'key',
          label: 'Secrets',
          title: 'Secrets your agents never read',
          text: 'Choose which saved secrets an app gets at build time, at runtime, or both. Agents see each secret’s name, never its value. Only people can reveal or copy a value in the app, and every reveal is recorded on the device.',
          pic: {
            ...SECRETS_BIND,
            crop: [1330, 250, 1410, 1090],
            alt: 'Variables and Saved Secrets tab binding E2EE secrets to Build, Runtime, or Both phases without exposing raw values.',
          },
        },
        {
          id: 'databases',
          icon: 'database',
          label: 'Databases and backups',
          title: 'Databases with backups you can restore',
          text: 'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis on your server, or link Neon, Supabase (pooled + direct URLs) or Railway. For databases running on your Machine, schedule encrypted, verified restic backups to R2, B2, Wasabi, Hetzner Object Storage, MinIO, SFTP or another Machine, or to Happier Backup Vault with a Machine-local password and recovery phrase. When an Environment manager schedules a nightly backup, people with access can see its schedule on the Environment. PostgreSQL restores in two phases, MySQL and MariaDB into a new private database, and volume backups cover the rest.',
          pic: {
            ...DATA_BACKUPS,
            crop: [1330, 250, 1410, 1630],
            alt: 'PostgreSQL Backups view with restic schedule, retention policy, restore verification drill, and recent backup history.',
          },
        },
        {
          id: 'telemetry',
          icon: 'pulse',
          label: 'Telemetry',
          title: 'See how it behaves after a deploy',
          text: 'Opt-in OpenTelemetry collector on Linux Docker captures traces, application logs, HTTP/heap/GC metrics, backend and browser exceptions (routed into PRs &amp; Issues with Regressed tracking), Canary Key Flow checks, and App LLM spend, with one-click Automate into a scheduled regression Workflow. See <a href="/features/telemetry">Telemetry</a> and <a href="/features/monitoring#otlp-collector">Monitoring</a>. For search, <a href="/features/growth">Growth</a> crawls the site after each deploy and flags new <code>noindex</code> tags, 404s and broken canonicals. Every deployment receipt also feeds <a href="/features/insights#deploy-impact">Insights deploy comparisons</a> and <a href="/features/growth#deploy-crawls">Growth post-deploy SEO crawls</a>.',
          pic: {
            ...TELEMETRY_PANEL,
            crop: [930, 100, 1790, 1470],
            alt: 'Production Telemetry panel showing Endpoints, Traces, Logs, Queries, LLM calls, and Metrics with HTTP request duration, requests in flight, and heap usage.',
          },
        },
        {
          id: 'prepare',
          icon: 'file',
          label: 'Prepare with an agent',
          title: 'No Dockerfile yet? An agent writes it',
          text: 'Point Claude Code, Codex or Antigravity at a repository with no deploy setup. It writes the Dockerfile, a compose file, a health check and the list of variables the app reads, then opens a pull request. Nothing deploys until you merge it.',
          pic: {
            ...PREPARE_AGENT,
            crop: [1104, 209, 1280, 1191],
            alt: 'Prepare with an Agent modal listing the Dockerfile, compose.yaml, health check, and happier.json the agent will open in a pull request.',
          },
        },
        {
          id: 'logs',
          icon: 'terminal',
          label: 'Logs and history',
          title: 'Every release, its logs, and Investigate',
          text: 'Every deploy is kept with its commit, who started it, how long it took and its logs. Roll back to any kept release in one step, follow live logs, and press Investigate on a failed deploy to open an agent session with the failure already attached.',
          pic: {
            ...D2D_HISTORY,
            crop: [1330, 274, 1392, 1310],
            alt: 'Deployment History tab with immutable release receipts, health-check failure rollback record, and actor trail.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'journey',
      title: 'No code yet?<br>Start with a sentence.',
      lede: 'Say what you want to build. Happier suggests setups it has checked, an agent builds the app in front of you, and nothing goes live until you say so.',
      html: journeyHTML('journey', SHIP_STOPS, 'From idea to live app'),
      mount: (sec) => mountJourney(sec, SHIP_STOPS, {
        gate: 'Paused at Production: it waits for your approval.',
        end: 'Live. Previews ship on every push; Production waited for you.',
      }),
    },

    {
      type: 'spotlights',
      id: 'describe-app-more',
      label: 'It asks before it guesses',
      items: [
        {
          id: 'describe-app',
          flip: false,
          title: 'It asks before it guesses.',
          text: 'Tell Happier what you want in plain words. It looks at your starters, the app catalog, the platforms you connected and the computers that are online, asks what it needs to know, and gives you up to three setups it has checked, with real plan facts and their dates.',
          points: [
            '<strong>From words to code</strong>: choose a setup, and an agent creates the repository, builds the app, tests it and shows you a preview.',
            '<strong>Already have the code?</strong> A repository, a Docker image, a Compose file or a catalog app goes straight to deploy.',
            '<strong>Works in any session</strong>: ask the agent you’re talking to. It knows how to deploy, and how to find out why a release failed.',
          ],
          pic: {
            ...AUTO_QUESTIONS,
            crop: [400, 54, 640, 552],
            density: 1,
            alt: 'Describe your app asking an inline clarifying question with selectable options before suggesting validated setup cards.',
          },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Deployments.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'cloud', href: '#multi-target', title: 'Your servers, Vercel, Cloudflare and Railway', text: 'Docker Compose, single images and hosted platforms, all managed the same way.' },
        { icon: 'apps', href: '#multi-target', title: 'Six tabs for every environment', text: 'Overview, history, variables, domains, permissions and settings, with a receipt for every deploy.' },
        { icon: 'server', href: '#multi-target', title: 'One app on several servers', text: 'Pick the servers. Health and rollback are tracked for each of them.' },
        { icon: 'branch', href: '#previews-rollback', title: 'Pull request previews', text: 'Previews on your own server clean up after themselves. Vercel and Cloudflare Pages previews open from their pull request.' },
        { icon: 'check', href: '#previews-rollback', title: 'Promote and roll back', text: 'Move a tested staging build to production, or return to any release you kept.' },
        { icon: 'cube', href: '#app-catalog', title: 'Self-hosted app catalog', text: 'PostgreSQL, Redis, MongoDB, Coder, and community templates from Coolify and Dokploy, on any VPS.' },
        { icon: 'browser', href: '#ops-tabs', title: 'Custom domains with automatic HTTPS', text: 'Addresses, redirects, path routing, password protection and wildcards, with certificates from Caddy.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Cloudflare Tunnel, no open ports', text: 'Put a private server online over HTTPS without opening ports 80 or 443.' },
        { icon: 'key', href: '#ops-tabs', title: 'Secrets agents never see', text: 'Use encrypted secrets for builds, running apps and migrations. Agents see the name, never the value.' },
        { icon: 'database', href: '#data', title: 'Databases, self-hosted or managed', text: 'Run PostgreSQL or Redis on your server, or link Neon, Supabase (pooled and direct URLs) or Railway (PostgreSQL and MySQL).' },
        { icon: 'server', href: '#data', title: 'Verified backups for your own PostgreSQL', text: 'Encrypted and checked, to R2, B2, Wasabi, Hetzner Object Storage, SFTP or another machine.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Happier Backup Vault', text: 'Back up to your own space on Backblaze B2 with a short-lived access key. The backup password stays on your machine, and after the first backup the app reminds you to save the recovery phrase. If a subscription lapses, your backups stay readable for 30 days.' },
        { icon: 'pulse', href: '#ops-tabs', title: 'Production telemetry', text: 'Traces, logs, metrics, errors and the cost of your app’s AI calls on Linux with Docker. Errors arrive in PRs & Issues.' },
        { icon: 'file', href: '#ops-tabs', title: 'An agent prepares the repository', text: 'Claude Code, Codex or Antigravity opens a pull request with your Dockerfile, compose.yaml and health check.' },
        { icon: 'terminal', href: '#under-the-hood', title: 'GitHub Actions and Git triggers', text: 'Generate a GitHub Actions step with a token for one environment, or deploy on every push.' },
        { icon: 'team', href: '#under-the-hood', title: 'Who may deploy', text: 'Managers, members or the people you choose, for each environment, with approvals for each action.' },
        { icon: 'rocket', href: '#journey', title: 'Describe your app', text: 'Say what you want in plain words and get up to three checked setups, with dated plan facts.' },
        { icon: 'agent', href: '#describe-app', title: 'Deploy from any session', text: 'Ask any coding agent to build, to deploy, or to find out why a release failed.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things that save an evening.',
      items: [
        { icon: 'database', href: '/features/databases', title: 'Move a database out', text: 'Take a database out of a Compose app and give it its own environment, without rebuilding.' },
        { icon: 'apps', title: 'Duplicate an environment', text: 'Copy one with fresh secrets, or restore a verified PostgreSQL backup into the copy, within the same project.' },
        { icon: 'cube', title: 'Starters and import', text: 'Begin with a static website, an Expo app or a Coder workspace, or bring a setup you have. You see why a place is recommended, what is missing, and can pick up where you stopped.' },
        { icon: 'branch', title: 'The code host that fits', text: 'You only see GitHub, GitLab, Bitbucket and Azure DevOps options that work with the place you picked.' },
        { icon: 'agent', title: 'When no agent is ready', text: 'See why, also after a usage limit. Switch to another agent on the spot and try again.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows after a deploy', text: 'Run smoke tests, send a message or clear a cache after any deploy.' },
        { icon: 'bell', href: '/features/channels', title: 'Alerts where you are', text: 'Failures and recoveries arrive in Slack, Discord, Telegram, email or ntfy.' },
        { icon: 'team', href: '/features/teams', title: 'Deployers per environment', text: 'Keep production for managers, members or the teammates you choose.' },
        { icon: 'terminal', href: '/features/workflows', title: 'A ready-made GitHub Actions step', text: 'Paste it into your workflow. Its token opens one environment and nothing else.' },
        { icon: 'check', title: 'Cancel and clean up', text: 'Stop a deploy that is running, or remove an environment together with its domains.' },
        { icon: 'server', href: '/features/servers', title: 'Create and protect servers', text: 'Need a server first? Create, secure and manage Linux servers in Servers.' },
        { icon: 'pulse', href: '/features/monitoring', title: 'Uptime for everything', text: 'Uptime bars, certificates and heartbeats for every host, in Monitoring.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'For the people who read the docs first.',
      rows: [
        {
          title: 'CLI, Agent & GitHub Actions parity',
          claim: 'Every deploy button is also a CLI and agent command',
          body: 'Every UI deploy button is a typed deploy Action callable from CLI, MCP, and coding agents under your exact approval policy.',
          specs: [
            ['CLI', '<code>happier deployments deploy | promote | rollback | restart | cancel | teardown</code>'],
            ['CI generator', '<code>happier actions get deployments.deploy --github-actions --environment &lt;id&gt;</code>'],
            ['Scoped token', 'API token restricted to one Environment'],
            ['Skill', 'The built-in <code>happier:deploy</code> skill works in any agent Session'],
          ],
          code: CLI_PROOF,
          cap: 'Typed CLI Actions and single-Environment GitHub Actions generation.',
        },
        {
          title: 'E2EE Saved Secrets & zero-leak suggestions',
          claim: 'Secret values stay end-to-end encrypted and sealed per Machine',
          body: 'Secret values stay end-to-end encrypted and sealed per Machine. Auto-mode suggestion runs receive variable names and a secret flag only, never values.',
          specs: [
            ['Phases', 'Bind per build, runtime, or migration phase'],
            ['Reveal', 'People-only in app, recorded in device activity'],
            ['Suggestion input', 'Variable names and whether each is secret, never values'],
            ['Fork previews', 'Off by default; approve each commit; no production secrets'],
          ],
          code: SECRETS_PROOF,
          cap: 'Saved Secrets seal per Machine; agents only ever see variable names and references.',
        },
        {
          title: 'Immutable receipts & no double deploys',
          claim: 'Every deploy writes an immutable receipt with commit, digests, actor, and logs',
          body: 'Every deploy writes an immutable receipt with commit, digests, actor, and logs. If Happier can’t tell whether a deploy finished, it says so and waits for you instead of deploying twice.',
          specs: [
            ['Targets', 'Own Linux servers (Compose/image/folder), Vercel, Cloudflare, Railway'],
            ['Ingress', 'Caddy automatic TLS (80/443) or zero-port Cloudflare Tunnel'],
            ['Backups', 'Encrypted restic (PostgreSQL verified on S3-compatible &amp; SFTP)'],
            ['Telemetry', 'Opt-in OpenTelemetry collector (Linux Docker)'],
          ],
          pic: {
            ...D2D_HISTORY,
            alt: 'Immutable deployment History receipts recording commit SHA, actor, duration, and health-check rollback.',
          },
          cap: 'Every release writes an immutable receipt with logs and one-step Rollback.',
        },
        {
          title: 'Team permissions & clear scope',
          claim: 'Deployer rules and approvals keep Production safe',
          body: 'Per-Environment deployer rules and per-surface Action approvals keep Production safe across solo and Team projects.',
          specs: [
            ['Deployers', 'Managers, members, or chosen teammates per Environment'],
            ['Surfaces', 'Independent "Ask first" / "Allowed" across UI, Agent, MCP, CLI'],
            ['Pricing facts', 'Published prices with their date and source, never guessed'],
            ['Availability', 'Part of the Happier 0.3 alpha'],
          ],
          code: PERMS_PROOF,
          cap: 'Per-Environment deployer roles and independent per-surface Action approvals.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Deployments',
      items: [
        [
          'Can I use my own code, or do I have to describe an app?',
          'Bring your own code. Connect a repository, choose a branch and where it runs, and deploy. Docker images, Compose files and folders on a machine work too. Describing an app in words is one more way to start, for when there is no code.',
        ],
        [
          'Do I have to leave Vercel, Cloudflare or Railway?',
          'No. Link the projects you already have and keep your accounts, plans and addresses. Happier shows them next to your own servers, with one history, one place for variables and domains, and your agents within reach.',
        ],
        [
          'Can I turn my own server into a cloud?',
          'Yes. Any Linux server with Docker can run your apps, databases and tools, whether you rent it or it stands at home. Happier sets up HTTPS, private networking, backups and updates, and grades how safe the server is. You can also create a server in your own Hetzner or DigitalOcean account.',
        ],
        [
          'What do agents do in a deployment?',
          'As much as you allow. An agent can write the Dockerfile, open the pull request, try the preview, read the logs and investigate a failure. Production asks you first by default, and you decide who may deploy each environment.',
        ],
        [
          'Which deployment targets are supported in Happier 0.3?',
          'You can deploy to your own Linux servers (Docker Compose, single Docker image + port, Machine folder, or adopted running Compose), Vercel, Cloudflare Workers &amp; Pages, and Railway, all through one Environment workflow.',
        ],
        [
          'Can an agent deploy straight to Production without asking?',
          'No. In Describe your app auto mode, coding agents build the app, create a preview Environment, and check preview health, and Production stays your step. Elsewhere, Production asks by default, and you can approve one specific trigger or CI access in advance. You also control per-Environment deployers and Ask first / Allowed rules per Action.',
        ],
        [
          'Can coding agents read our production API keys or database passwords?',
          'No. Saved Secrets are end-to-end encrypted and sealed per Machine. Agents work only with secret names and references; only people can reveal or copy values inside the app, and every reveal is recorded in device activity.',
        ],
        [
          'How do PR Previews work for external fork pull requests?',
          'Manage per-PR environments under Environment Settings › Previews, including naming a database and role for managed preview data. External fork PR previews are off by default; when enabled, each new commit needs your approval and never receives production secrets.',
        ],
        [
          'Which databases support automated backups and restore?',
          'Encrypted restic logical backup, verification, and two-phase restore (with an automatic safety backup) support self-hosted PostgreSQL with S3-compatible storage (Cloudflare R2, Backblaze B2, Wasabi, Hetzner Object Storage, MinIO), SFTP, another Machine, or local disk. Self-hosted MySQL and MariaDB support logical backup and verified restore into a new private database, and volume backups cover other services on your Machine. Linked managed PostgreSQL also supports on-demand backups and in-place import; check for objects created after the backup before resuming writes, and check your provider for backup options on other managed databases.',
        ],
        [
          'Can I expose an app on a home server or private VPS without opening firewall ports?',
          'Yes. Attach a remotely managed Cloudflare Tunnel to serve your app over HTTPS with zero inbound ports open, or use Happier\'s automatic Caddy TLS when ports 80 and 443 are available.',
        ],
        [
          'Does Production Telemetry auto-instrument my application?',
          'No. Production Telemetry runs an opt-in OpenTelemetry collector on Linux Docker hosts and receives standard OTLP traces, logs, metrics, and exceptions exported by your app (you can use the editable "Add telemetry to this app" Session brief to wire it up fast).',
        ],
        [
          'Does Duplicating an Environment copy my database rows?',
          'No. Duplicate clones the Environment configuration so you can spin up a clean Staging or test copy and bind fresh secrets and data.',
        ],
        [
          'Can I switch a Cloudflare Pages project between direct upload and Git integration later?',
          'No, Cloudflare Pages source choice is permanent at creation. Happier surfaces this upfront during setup so you pick the right mode once.',
        ],
        [
          'When are Deployments available?',
          'Deployments are part of the Happier 0.3 alpha. Join the 0.3 alpha waitlist for early access and join #0-3-alpha on Discord.',
        ],
      ],
    },
  ],

  close: {
    title: 'Your app. Your servers. Your agents.<br>One place.',
    text: 'Join the 0.3 alpha to ship to your own servers, Vercel, Cloudflare and Railway from one screen, and meet us in #0-3-alpha on Discord.',
    gaTitle: 'Your app. Your servers. Your agents.<br>One place.',
    gaText: 'Install Happier to ship to your own Linux servers, Vercel, Cloudflare and Railway, preview pull requests and watch what you run.',
  },
};
