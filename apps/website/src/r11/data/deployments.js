// Round 11 · Deployments v1. Copy: the locked Neon Copy Sheet r11/copy/deployments.md, verbatim.
// Accuracy: r11/briefs/deployments-complete-inventory.md. Every capability is framed as Happier 0.3 preview.
// Supported runtime targets: Your own Linux servers (Docker Compose / image / Machine folder), Vercel,
// Cloudflare (Workers & Pages), and Railway. Zero retired "Publish" wording; Antigravity everywhere.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { journeyHTML, mountJourney, SHIP_STOPS } from '../engines/ship-journey.js';
import { reserveHTML } from '../engines/reserve.js';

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
const BUILDING = { lab: 'deployments/newapp-building', size: [2880, 1880] };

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
  const reviews = RG_FIXES.map((f) => `<div class="dpl-rg__review" id="rg-review-${f.id}" data-rg-reviewfor="${f.id}" hidden>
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
        <span class="dpl-rg__kicker">Builds without a Dockerfile</span>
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
        <span class="dpl-rg__kicker">Machine Security grade</span>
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
          <p class="dpl-rg__done" data-rg-done hidden>Nothing to fix. ${RG_MACHINE} passes every check.</p>
        </div>
      </section>
      <section class="dpl-rg__group" aria-labelledby="rg-pass-h">
        <h4 id="rg-pass-h">Passed <span class="tnum" data-rg-passcount>${RG_PASSED.length}</span></h4>
        <ul class="dpl-rg__passed" data-rg-passed>${passed}</ul>
      </section>
      <div class="dpl-rg__foot">
        <p>A check Happier couldn’t read says “Not checked”, it never counts as a pass.</p>
        <button type="button" class="dpl-rg__btn dpl-rg__btn--ghost" data-rg-reset hidden>Start over</button>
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
    done.hidden = left !== 0;
    resetBtn.hidden = fixed.size === 0;
    passCount.textContent = String(RG_PASSED.length + fixed.size);
  };

  fixRows.forEach((row) => {
    const fix = RG_FIXES.find((f) => f.id === row.dataset.rgFix);
    const reviewBtn = row.querySelector('[data-rg-review]');
    const review = root.querySelector(`[data-rg-reviewfor="${fix.id}"]`);
    const detail = row.querySelector('[data-rg-fixdetail]');
    const close = () => { review.hidden = true; fixStack.dataset.view = ''; reviewBtn.setAttribute('aria-expanded', 'false'); };
    reviewBtn.addEventListener('click', () => {
      review.hidden = false;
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
      row.hidden = true;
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
      row.hidden = false;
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

  hero: {
    layout: 'center',
    title: 'Describe your app, preview it live, and ship anywhere you run',
    lede: 'Ship from one workflow to your own Linux servers, Vercel, Cloudflare Workers &amp; Pages, or Railway. Agents build the app, check previews and prepare Dockerfiles, while saved secrets stay out of transcripts and Production waits for your approval.',
    desk: {
      ...BUILDING,
      crop: [720, 86, 2052, 1555],
      alt: 'Session Build the Rye & Co. order page: you describe a bakery order page, Claude builds it on the Online store starter and runs it, and the browser panel beside the conversation shows the working page at localhost:3000.',
    },
    // Phones show the live preview itself at reading size (the 1x phone sheet was soft when scaled up).
    narrow: {
      ...BUILDING,
      crop: [1995, 95, 800, 780],
      alt: 'The browser panel beside the session at localhost:3000: the Rye & Co. order page the agent just built, with pickup times and Pay and order.',
    },
    cap: 'Describe the app, and an agent builds it with the working page live in the browser panel beside the conversation.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Deploy to your own servers or hosted platforms, using the forges, databases, and agents you already run',
      groups: [
        {
          label: 'Deploy to',
          items: [
            { mark: 'docker', label: 'Docker' },
            { mark: 'vercel', label: 'Vercel' },
            { mark: 'cloudflare', label: 'Cloudflare' },
            { mark: 'railway', label: 'Railway' },
            { mark: 'caddy', label: 'Caddy' },
          ],
        },
        {
          label: 'Databases',
          items: [
            { mark: 'postgres', label: 'PostgreSQL' },
            { mark: 'mysql', label: 'MySQL' },
            { mark: 'mariadb', label: 'MariaDB' },
            { mark: 'mongodb', label: 'MongoDB' },
            { mark: 'redis', label: 'Redis' },
            { icon: 'database', label: 'Neon' },
            { mark: 'supabase', label: 'Supabase' },
          ],
        },
        {
          label: 'Backups',
          items: [
            { mark: 's3', label: 'S3 storage' },
            { mark: 'cloudflare', label: 'Cloudflare R2' },
            { mark: 'backblaze', label: 'Backblaze B2' },
            { mark: 'wasabi', label: 'Wasabi' },
            { mark: 'hetzner', label: 'Hetzner Object Storage' },
            { mark: 'ssh', label: 'SFTP' },
          ],
        },
        {
          label: 'Forges and agents',
          items: [
            { mark: 'github', label: 'GitHub' },
            { mark: 'gitlab', label: 'GitLab' },
            { mark: 'bitbucket', label: 'Bitbucket' },
            { mark: 'azure', label: 'Azure DevOps' },
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
          ],
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Deployments',
      title: 'From plain-English app setup to Production Telemetry and one-step rollback',
      lede: 'Pick a capability to jump to how it works.',
      items: [
        { icon: 'rocket', href: '#journey', title: 'Describe your app (Auto mode)', text: 'Describe what you want in plain English; get 1–3 validated setup cards with dated hosting plan facts.' },
        { icon: 'agent', href: '#describe-app', title: 'Built-in deploy skill', text: 'Ask any coding agent in any Session to build, deploy, or diagnose a failed staging release.' },
        { icon: 'cloud', href: '#multi-target', title: 'Your own servers, Vercel, Cloudflare & Railway', text: 'One Environment model across Docker Compose, single images, Vercel, Cloudflare, and Railway.' },
        { icon: 'apps', href: '#multi-target', title: 'Six-tab Environment workspace', text: 'Overview, History, Variables, Domains, Permissions, and Settings with immutable deployment receipts.' },
        { icon: 'server', href: '#multi-target', title: 'One app on several servers', text: 'Run one Environment on the servers you pick, with health and rollback tracked for each of them.' },
        { icon: 'branch', href: '#previews-rollback', title: 'Pull request previews', text: 'Get automatic cleanup for previews you run yourself, and open matched Vercel or Cloudflare Pages previews from their pull requests.' },
        { icon: 'check', href: '#previews-rollback', title: 'Promote & one-step Rollback', text: 'Promote a verified staging build to Production, or roll back to any kept release from History.' },
        { icon: 'cube', href: '#app-catalog', title: 'Self-hosted App Catalog', text: 'Install PostgreSQL, Redis, MongoDB, Coder, or Coolify/Dokploy community templates on any VPS in minutes.' },
        { icon: 'browser', href: '#ops-tabs', title: 'Custom Domains & automatic Caddy TLS', text: 'Attach hostnames, redirects, path routing, basic auth, or wildcards with automatic HTTPS.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Zero-port Cloudflare Tunnels', text: 'Expose apps on private servers over HTTPS without opening ports 80 or 443.' },
        { icon: 'key', href: '#ops-tabs', title: 'Saved Secrets agents never see', text: 'Bind E2EE secrets to build, runtime, or migration phases; agents see references only, never raw values.' },
        { icon: 'database', href: '#ops-tabs', title: 'Self-hosted & managed databases', text: 'Run Postgres/Redis on your server, link Neon or Supabase (pooled + direct URLs), or link Railway (PostgreSQL and MySQL).' },
        { icon: 'server', href: '#ops-tabs', title: 'Verified backups for self-hosted PostgreSQL', text: 'Encrypt and verify backups to R2, B2, Wasabi, Hetzner Object Storage, SFTP, or another Machine.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Happier Backup Vault', text: 'Back up to a dedicated Backblaze B2 Account prefix with a short-lived access key and a restic password kept on your Machine. Confirm the recovery phrase before the first backup. A lapsed subscription keeps backups read-only for 30 days.' },
        { icon: 'pulse', href: '#ops-tabs', title: 'Built-in Production Telemetry', text: 'Capture traces, logs, metrics, exceptions, and App LLM cost on Linux Docker, routed to PRs & Issues.' },
        { icon: 'file', href: '#ops-tabs', title: 'Prepare with an Agent', text: 'Let Claude Code, Codex, or Antigravity open a PR with your Dockerfile, compose.yaml, and healthcheck.' },
        { icon: 'terminal', href: '#under-the-hood', title: 'Scoped CI & Git triggers', text: 'Generate a GitHub Actions step with a single-Environment API token, or trigger deploys on push.' },
        { icon: 'team', href: '#under-the-hood', title: 'Team deployers & Action approvals', text: 'Decide who can deploy each Environment (managers, members, or chosen) with per-Action approvals.' },
      ],
    },

    {
      type: 'custom',
      id: 'journey',
      eyebrow: 'From idea to live app',
      title: 'Describe your app, watch an agent build it, and ship it when you say so',
      lede: 'One flow from a few sentences to a live address: checked setups, an agent session you can steer, a preview for every pull request, and a Production step that waits for you, whether you start from the app, a session or GitHub Actions.',
      html: journeyHTML('journey', SHIP_STOPS, 'From idea to live app'),
      mount: (sec) => mountJourney(sec, SHIP_STOPS, {
        gate: 'Paused at Production: it waits for your approval.',
        end: 'Live. Previews ship on every push; Production waited for you.',
      }),
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Core Deployments workflows',
      items: [
        {
          id: 'describe-app',
          flip: false,
          eyebrow: 'Describe it',
          title: 'Describe what you want to build, and get setups that are checked, not guessed',
          text: 'Tell Happier what you want in plain words. A read-only background task inspects your live starters, App Catalog, connected platforms, online Machines, and forges, asks clarifying questions inline, and returns 1–3 validated setup cards with real dated plan facts.',
          points: [
            '<strong>Code-creating handoff</strong>: Click Use this setup to create the repo and open a steerable Session that builds, tests, and verifies a preview, leaving Production for your final click.',
            '<strong>Pure-deploy fast path</strong>: Catalog apps, existing repos, Docker images, and Compose files skip the build Session and go straight to Where it runs → Review → Deploy.',
            '<strong>Built-in deploy skill</strong>: Ask any agent in any Session to build and deploy an app or diagnose a failed staging release using the exact same validated cards.',
          ],
          pic: {
            ...AUTO_QUESTIONS,
            crop: [400, 54, 640, 552],
            density: 1,
            alt: 'Describe your app asking an inline clarifying question with selectable options before suggesting validated setup cards.',
          },
        },
        {
          id: 'multi-target',
          flip: true,
          eyebrow: 'Every target',
          title: 'Ship to your own Linux servers, Vercel, Cloudflare, and Railway from one screen',
          text: 'No proprietary deploy format and no vendor lock-in. Manage Docker Compose stacks, single images, Vercel apps, Cloudflare Workers &amp; Pages and Railway services on one six-tab Environment screen: Overview, History, Variables, Domains, Permissions and Settings. Supported Git targets—including Vercel, Cloudflare, and Railway—can deploy from your Home even while your laptop sleeps, while own-server Compose deploys run on your chosen Machine. Preview URLs, promotion, backups, and rollback follow what each target supports, and every release keeps its own receipt.',
          points: [
            '<strong>Immutable deployment receipts</strong>: Every release records commit SHA, image digests, actor, and full build/runtime logs in one auditable History.',
            '<strong>Your plan on Review</strong>: Connected Vercel and Cloudflare accounts show your matching account tier on Review alongside dated manifest plan facts.',
            '<strong>All Deployments overview</strong>: See every running Environment across all Projects and Machines from one cross-project screen.',
            '<strong>One app on several servers</strong>: Run the same own-server Environment on the servers you pick; health and rollback are tracked for each one.',
          ],
          pic: {
            ...PLATFORM_ENV,
            crop: [727, 266, 1300, 1034],
            alt: 'Six-tab Environment screen showing Vercel Production, own-server Docker Compose Production API and Staging, Cloudflare Docs, and PR Previews in one workspace.',
          },
        },
        {
          id: 'previews-rollback',
          flip: false,
          eyebrow: 'Previews and rollback',
          title: 'Preview every pull request, promote to Production, roll back in one step',
          text: 'On your own server, a preview template gives every eligible pull request its own URL, health check, and optional isolated database. Happier cleans up on close. Linked Vercel and Cloudflare Pages projects can show their provider preview URLs in the same pull request.',
          points: [
            '<strong>Safe fork defaults</strong>: Fork PR previews stay off by default, need your approval for each new commit, and never get production secrets.',
            '<strong>Promote verified builds</strong>: Move a tested release from Staging straight to Production without rebuilding from scratch.',
            '<strong>One-step Rollback</strong>: Open History and return any Environment to an earlier kept release whenever a deploy looks off.',
          ],
          pic: {
            ...D5D_PR,
            crop: [1166, 230, 1440, 965],
            alt: 'Pull request #142 with a live preview URL (pr-142.preview.happier.dev), passing health check, and automatic cleanup on close, alongside a fork PR awaiting approval.',
          },
        },
        {
          id: 'app-catalog',
          flip: true,
          eyebrow: 'App Catalog',
          title: 'Turn any VPS into a personal cloud in two minutes',
          text: 'Install ready-to-run services from built-in templates, PostgreSQL, MySQL, MariaDB, MongoDB, Redis, pgweb, Adminer, Coder, and the Telemetry collector, or pull from Coolify and Dokploy community template registries, paste any Compose file, or run any Docker image.',
          points: [
            '<strong>Upfront secret &amp; domain review</strong>: Inspect every generated password, volume, and hostname before a single container starts.',
            '<strong>Version checks &amp; first-run safety</strong>: See when a newer version is available and get clear "Create your admin now" prompts for freshly installed apps.',
            '<strong>Adopt running Compose stacks</strong>: Bring an existing Docker Compose app already running on your server into Happier without rebuilding it.',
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
      eyebrow: 'Build, share, and harden',
      title: 'From a bare repo to a live link, on a server you can trust',
      lede: 'Happier reads your repo and builds it without a Dockerfile, then gives you a temporary HTTPS address to try it right away. Next to it, the server gets a plain grade from A to F with each fix one review away.',
      html: railpackGradeHTML(),
      mount: mountRailpackGrade,
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      eyebrow: 'Everything around the deploy',
      title: 'Domains, secrets, backups and telemetry around every deploy',
      lede: 'Everything you need once the first preview is up: your own address with HTTPS, secrets agents never read, backups you can restore, and an agent that writes the deploy setup for you.',
      railLabel: 'Deployment operations',
      items: [
        {
          id: 'domains',
          icon: 'browser',
          label: 'Domains and HTTPS',
          title: 'Your own address, with HTTPS set up for you',
          text: 'Add your own domain and Happier sets up HTTPS: Caddy on your server when ports 80 and 443 are open, or a Cloudflare Tunnel with no open ports at all. It checks your DNS records and says exactly what to change. When a platform like Vercel asks for DNS records, Happier can add them for you in Cloudflare or Amazon Route 53. Redirects, path routing, password protection and wildcards are built in. Custom domains do not work on Docker Desktop yet.',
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
          title: 'See how Production behaves after a deploy',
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
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Deployments',
      title: 'Practical controls for solo builders and teams',
      items: [
        { icon: 'database', href: '/features/databases', title: 'Database Move', text: 'Split an inline Compose database into its own standalone Environment without rebuilding.' },
        { icon: 'apps', title: 'Duplicate Environment', text: 'Copy an Environment\'s configuration and bind fresh secrets, or choose a verified PostgreSQL backup to restore into the copy within the same Project.' },
        { icon: 'cube', title: 'Built-in starters & import', text: 'Pick a starter (Static website, Expo blank, Coder workspaces) or import an existing setup, see why a target is recommended and what is missing, and resume an interrupted publish.' },
        { icon: 'branch', title: 'Automatic forge matching', text: 'Automatically filters forges (GitHub, GitLab, Bitbucket, Azure DevOps) that pair with your target.' },
        { icon: 'agent', title: 'Clear runner diagnostics', text: 'If no Machine has a ready agent or hits a usage limit, switch Agent in place and Try again.' },
        { icon: 'workflow', href: '/features/workflows', title: 'After-Deploy Workflow triggers', text: 'Chain smoke tests, notifications, or cache clears automatically after any deploy.' },
        { icon: 'bell', href: '/features/channels', title: 'Deployment alert destinations', text: 'Send deploy failures and recoveries to Slack, Discord, Telegram, email, or ntfy.' },
        { icon: 'team', href: '/features/teams', title: 'Per-Environment deployers', text: 'Restrict Production deploys to managers, members, or chosen teammates.' },
        { icon: 'terminal', href: '/features/workflows', title: 'GitHub Actions step generator', text: 'Generate a ready-to-paste workflow step with a single-Environment scoped API token.' },
        { icon: 'check', title: 'Cancel & clean Teardown', text: 'Cancel an in-flight deploy or tear down an entire Environment and its domains cleanly.' },
        { icon: 'server', href: '/features/servers', title: 'Server provisioning & Guard', text: 'Need a fresh VPS first? Provision, harden, and manage Linux servers directly in Servers.' },
        { icon: 'pulse', href: '/features/monitoring', title: 'Fleet uptime & monitoring', text: 'Track uptime bars, TLS certs, and heartbeats across every host in Monitoring.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'CLI and agent control, encrypted secrets, scoped CI tokens, and a permanent deploy history',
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
      eyebrow: 'Questions',
      title: 'Common questions about Deployments',
      items: [
        [
          'Which deployment targets are supported in Happier 0.3?',
          'You can deploy to your own Linux servers (Docker Compose, single Docker image + port, Machine folder, or adopted running Compose), Vercel, Cloudflare Workers &amp; Pages, and Railway, all through one Environment workflow.',
        ],
        [
          'Can an agent deploy straight to Production without asking?',
          'No. In Describe your app auto mode, coding agents build the app, create a preview Environment, and check preview health, Production always stays your step. You also control per-Environment deployers and Ask first / Allowed rules per Action.',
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
    title: 'Describe the app. Verify the preview. Ship on your terms.',
    text: 'Join the 0.3 alpha for early access to Describe your app, multi-target Environments, PR previews, and #0-3-alpha on Discord.',
    gaTitle: 'Describe the app. Verify the preview. Ship on your terms.',
    gaText: 'Install Happier to describe apps, preview pull requests, and ship to your own Linux servers, Vercel, Cloudflare, or Railway.',
  },
};
