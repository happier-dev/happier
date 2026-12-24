// Round 11 · Databases (locked Neon Copy Sheet r11/copy/databases.md, applied verbatim; asset inventory
// r11/briefs/databases-complete-inventory.md §3). Composition: centred hero → 12-mark dotted ecosystem wall + footnote →
// 16-row clickable capabilities index (#capabilities) → 5-step Private by Default living diagram (#topology) →
// 2 alternating Deploy & Private Networking spotlights (#deploy-connect) → 5-step Database Workbench walkthrough (#workbench) →
// 6-stop Query Insights & HypoPG loop with "You review every migration" gate (#insights-loop) →
// 3-environment Per-Database Access & Approval switcher (#agent-access-sim) →
// 2 alternating Backups & Restore Drills spotlights (#backups-drills) →
// 4-tab Deep Visibility showcase (#insights-ops) → Empty-Seat E2EE band (#e2ee) →
// 12 everyday utilities tiles (#everything-else) → 4-row Under the Hood ledger (#under-the-hood) →
// 9 FAQs (#faq) → Dusk close.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { icon as aIcon } from '../engines/aui.js';
import { reserveHTML } from '../engines/reserve.js';

const BROWSE_GRID = { r11: 'databases/browse-grid', size: [2880, 1880] };
const BROWSE_PHONE = { r11: 'databases/browse-phone', size: [780, 1688] };
const FIND_DEV = { r11: 'databases/find-devservers', size: [2880, 1880] };
const CONSOLE_EXPLAIN = { r11: 'databases/console-explain', size: [2880, 1880] };
const RAIL_TAB = { r11: 'databases/rail-tab', size: [2880, 1880] };
const INSIGHTS_ACTIVITY = { r11: 'databases/insights-activity', size: [2880, 1880] };
const CAPTURE_N1 = { r11: 'databases/capture-local-n1', size: [2880, 1880] };
const TELEMETRY_HEALTH = { r11: 'databases/telemetry-health', size: [2880, 2080] };
const DEPLOY_POOLER = { r11: 'databases/deploy-pooler', size: [2882, 1880] };
const CONNECT_APP = { r11: 'databases/connect-app', size: [2882, 1880] };
const BACKUPS_SCHEDULE = { r11: 'databases/backups-schedule', size: [2882, 1880] };
const BACKUPS_DEST = { r11: 'databases/backups-destination', size: [2882, 1880] };
const DB_MISSED = { r11: 'databases/database-missed', size: [2882, 1880] };

const EDIT_REVIEW = { lab: 'databases/dbEdit-review', size: [2880, 1880] };
const AGENT_HANDOFF = { lab: 'databases/dbAgent-handoff', size: [2880, 1880] };
const AUTO_FIRED = { lab: 'databases/dbAuto-fired', size: [2880, 1880] };
// Real 0.3 captures (public/r11/real): billing_dev Overview, Console, Insights, and the phone Database access sheet.
const WB_OVERVIEW = { real: 'database-workbench', crop: [470, 310, 2080, 1290], mcrop: [940, 320, 1600, 1000] };
const WB_CONSOLE = { real: 'database-console', crop: [940, 320, 1600, 760] };
const WB_INSIGHTS = { real: 'database-insights', crop: [940, 320, 1600, 500] };
const WB_ACCESS = { real: 'database-access', size: [786, 1704], crop: [0, 1290, 786, 414] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── Living Diagram: Private by Default (#topology) ────────────────────────────────────────────────────────────────────── */
const topology = {
  title: 'Private by default, from a local worktree to production servers',
  note: 'Five steps from deployment to nightly verified backups and Restore Drills.',
  disc: '0.32,0.92,1.28',
  narrow: { w: 360, h: 420 },
  actors: {
    you: { fig: 'person:you@happier', size: 54, sizeN: 34, at: [86, 150], atN: [52, 70], label: 'Workbench', labelN: 'You', sub: 'desktop · rail · phone', subN: 'Encrypted' },
    agent: { fig: 'mark:antigravity', size: 48, sizeN: 32, at: [86, 440], atN: [52, 183], label: 'Coding agents', labelN: 'Agents', sub: 'Claude · Codex · Antigravity', subN: 'Read / Ask' },
    priv: { fig: 'icon:lock', size: 48, sizeN: 32, at: [340, 295], atN: [180, 128], label: 'Private path', labelN: 'Private', sub: 'Tailscale · Iroh', subN: 'no public port' },
    app: { fig: 'icon:apps', size: 46, sizeN: 30, at: [610, 110], atN: [308, 70], label: 'Hosted services', labelN: 'Apps', sub: 'DATABASE_URL · DIRECT_URL', subN: 'Secret refs', from: 1 },
    db: { fig: 'icon:database', size: 50, sizeN: 32, at: [610, 315], atN: [180, 248], label: 'Postgres 17 + PgBouncer', labelN: 'Postgres 17', sub: 'internal-only · volume', subN: 'PgBouncer' },
    backup: { fig: 'icon:clock', size: 44, sizeN: 30, at: [870, 200], atN: [68, 336], label: 'restic', labelN: 'restic', sub: 'R2 · SFTP · Machine', subN: 'encrypted', from: 4 },
    drill: { fig: 'icon:check', size: 44, sizeN: 30, at: [870, 425], atN: [292, 336], label: 'Restore Drill', labelN: 'Drill Env', sub: 'isolated Environment', subN: 'verified', from: 4 },
  },
  links: {
    lyp: { a: 'you', b: 'priv', bend: 0.06, bendN: 0 },
    lap: { a: 'agent', b: 'priv', bend: -0.06, bendN: 0 },
    lpd: { a: 'priv', b: 'db', bend: 0.04 },
    lpa: { a: 'priv', b: 'app', bend: -0.04, from: 1 },
    lad: { a: 'app', b: 'db', bend: 0.18, from: 1 },
    ldb: { a: 'db', b: 'backup', bend: -0.08, from: 4 },
    lbd: { a: 'backup', b: 'drill', bend: 0.08, from: 4 },
  },
  steps: [
    {
      id: 'deploy-pg',
      label: 'Deploy',
      icon: 'database',
      title: 'Deploy Postgres + PgBouncer',
      say: 'Spin up PostgreSQL 17 with persistent volumes, auto-generated 32-byte Saved Secrets, and optional PgBouncer transaction pooling, internal-only by default.',
      focus: ['you', 'priv', 'db'],
      flows: [
        { link: 'lyp', dir: 1, kind: 'job', at: 0.2, label: 'reviewed template', shiftN: 0.3 },
        { link: 'lpd', dir: 1, kind: 'job', at: 1.2, label: '32-byte secret' },
        { link: 'lpd', dir: -1, kind: 'ok', at: 2.4, label: 'internal-only' },
      ],
      states: [
        { at: 0, actor: 'app', set: { chip: '' } },
        { at: 0, actor: 'agent', set: { chip: '' } },
        { at: 2.2, actor: 'db', set: { chip: 'Internal-only', tone: 'ok' } },
      ],
      shot: { ...DEPLOY_POOLER, mcrop: [905, 960, 800, 470], alt: 'Create a database modal for PostgreSQL 17 with persistent volume and PgBouncer transaction pooling.' },
      cap: 'Declarative PostgreSQL 17 + PgBouncer with Saved Secrets.',
    },
    {
      id: 'connect-services',
      label: 'Connect',
      icon: 'key',
      title: 'Connect to hosted services',
      say: 'Connect to an app injects pooled DATABASE_URL and migration-safe DIRECT_URL as Saved Secret references: no plaintext password in Compose.',
      focus: ['you', 'priv', 'app', 'db'],
      flows: [
        { link: 'lyp', dir: 1, kind: 'talk', at: 0.2, label: 'Connect to app' },
        { link: 'lpa', dir: 1, kind: 'job', at: 1.1, label: 'Secret refs' },
        { link: 'lad', dir: 1, kind: 'ok', at: 2.2, label: 'pooled + direct' },
      ],
      states: [
        { at: 1.8, actor: 'app', set: { chip: 'Secret refs bound', tone: 'ok' } },
        { at: 2.4, actor: 'db', set: { chip: 'Zero plaintext', tone: 'ok' } },
      ],
      shot: { ...CONNECT_APP, mcrop: [895, 740, 800, 470], alt: 'Connect database to hosted app injecting DATABASE_URL and DIRECT_URL via Saved Secret references.' },
      cap: 'Saved Secret interpolation keeps raw passwords out of Compose.',
    },
    {
      id: 'internal-net',
      label: 'Private',
      icon: 'lock',
      title: 'Internal networking between servers',
      say: 'Reach a database on another Linux server over a joined Tailscale network, locked to the private IP, or over Happier’s built-in Iroh forwarding. No public DB port.',
      focus: ['priv', 'app', 'db'],
      flows: [
        { link: 'lpa', dir: -1, kind: 'probe', at: 0.3, label: 'private only' },
        { link: 'lpd', dir: 1, kind: 'probe', at: 1.3, label: 'Tailscale / Iroh' },
        { link: 'lad', dir: 1, kind: 'ok', at: 2.4, label: 'no public port' },
      ],
      states: [
        { at: 1.4, actor: 'priv', set: { chip: 'Tailscale · Iroh', tone: 'ok' } },
        { at: 2.6, actor: 'db', set: { chip: 'Port closed publicly', tone: 'ok' } },
      ],
      shot: { ...CONNECT_APP, mcrop: [895, 520, 800, 470], alt: 'Cross-server database connection routed privately over Tailscale or Happier Iroh forwarding.' },
      cap: 'Private server-to-server routing with zero exposed database ports.',
    },
    {
      id: 'workbench-guardrails',
      label: 'Agents',
      icon: 'review',
      title: 'Workbench & agent guardrails',
      say: 'Open tables and run EXPLAIN ANALYZE. Agents set to Read inspect schemas and Stats and get a typed refusal for writes; with Read and write, SQL changes wait for your approval.',
      focus: ['you', 'agent', 'priv', 'db'],
      flows: [
        { link: 'lap', dir: 1, kind: 'talk', at: 0.2, label: 'EXPLAIN ANALYZE' },
        { link: 'lpd', dir: 1, kind: 'probe', at: 1.1, label: 'Read allowed' },
        { link: 'lpd', dir: -1, kind: 'alert', at: 2.2, label: 'Write refused at Read' },
        { link: 'lyp', dir: 1, kind: 'ok', at: 3.3, label: 'Editor policy' },
      ],
      states: [
        { at: 0.8, actor: 'agent', set: { chip: 'Read level', tone: 'ok' } },
        { at: 2.4, actor: 'db', set: { chip: 'Write refused', tone: 'need' } },
        { at: 3.5, actor: 'you', set: { chip: 'Encrypted', tone: 'ok' } },
      ],
      shot: { ...WB_ACCESS, mcrop: [0, 1242, 786, 462], alt: 'Database access on a phone: you can browse tables and run read-only SQL; Agents set to Read, with Save.' },
      cap: 'Agents set to Read inspect schemas, read rows and run read-only SQL; writes return a typed refusal.',
    },
    {
      id: 'nightly-backups',
      label: 'Backups',
      icon: 'clock',
      title: 'Nightly backups & Restore Drills',
      say: 'Stream encrypted restic backups to R2, SFTP, or another Machine, verify manifests, and run scheduled Restore Drills in an isolated Environment. Manual Supabase backups cover project schemas and list the managed schemas they exclude.',
      focus: ['db', 'backup', 'drill'],
      flows: [
        { link: 'ldb', dir: 1, kind: 'job', at: 0.3, label: 'restic' },
        { link: 'lbd', dir: 1, kind: 'probe', at: 1.5, label: 'manifest verify' },
        { link: 'lbd', dir: -1, kind: 'ok', at: 2.7, label: 'drill passed' },
      ],
      states: [
        { at: 0, actor: 'agent', set: { chip: '' } },
        { at: 0, actor: 'you', set: { chip: '' } },
        { at: 1.4, actor: 'backup', set: { chip: 'Verified', tone: 'ok' } },
        { at: 2.8, actor: 'drill', set: { chip: 'Restored cleanly', tone: 'ok' } },
      ],
      shot: { ...BACKUPS_SCHEDULE, mcrop: [1095, 1180, 800, 470], alt: 'Scheduled encrypted restic backups with manifest verification and restore drill status.' },
      cap: 'Encrypted snapshots verified and restore-drilled automatically.',
    },
  ],
};

/* ── Living demo: who can change each database (#agent-access-sim) ──────────────────────────────────────────────────────
   Mirrors the one access decision in packages/databases/src/access.ts: a person writes when the target owner says so
   (Environment "Who can edit database rows": Off · Project managers · Everyone in the project · Chosen people, where
   Chosen people are accounts, Teams or Team groups); an agent (any agent session, Bots included) gets the lesser of its
   person's access and the database's agent level (None · Read · Read and write, asks first · Read and write, no approval).
   On your own laptop the worktree's runner can edit. Labels follow the UI translations; names are seeded examples. */
const DB_ENVS = {
  prod: {
    tab: 'Production', db: 'billing-db', engine: 'PostgreSQL 16 · billing-api',
    editing: true, mode: 'chosen', agents: 'read', changes: null,
    editors: ['mara', 'ana'],
    chosen: [
      ['MK', 'Mara Kim', 'owner', 'Can always edit and change access'],
      ['PL', 'Platform', 'Team · 6 people', 'Everyone in the Team, as it changes'],
      ['BO', 'Billing on-call', 'group · 3 people', 'Ana Ruiz, Sam Lee, Mara Kim'],
    ],
  },
  staging: {
    tab: 'Staging', db: 'billing-db', engine: 'PostgreSQL 16 · billing-api',
    editing: true, mode: 'members', agents: 'write', changes: 'ask',
    editors: ['mara', 'ana', 'jon'],
  },
  laptop: {
    tab: 'Your laptop', db: 'billing_dev', engine: 'PostgreSQL 16 · worktree fix-checkout',
    editing: true, mode: 'runner', agents: 'write', changes: 'none',
    editors: ['ana'],
  },
};
const DB_MODES = [['off', 'Off'], ['managers', 'Project managers'], ['members', 'Everyone in the project'], ['chosen', 'Chosen people']];
const DB_ASKERS = [
  { id: 'ana', label: 'Ana', sub: 'Platform Team', kind: 'person' },
  { id: 'jon', label: 'Jon', sub: 'Project member', kind: 'person' },
  { id: 'claude', label: 'Claude Code', sub: 'working for Ana', kind: 'agent', for: 'ana', mark: 'claude' },
  { id: 'bot', label: 'Release captain', sub: 'Jon’s Bot', kind: 'agent', for: 'jon', mark: 'codex' },
];
const DB_OPS = [
  { id: 'browse', icon: 'search', title: 'Browse rows and structure', op: 'read' },
  { id: 'explain', icon: 'gauge', title: 'Explain a slow query', op: 'read' },
  { id: 'edit', icon: 'review', title: 'Edit rows', op: 'write' },
  { id: 'sql', icon: 'terminal', title: 'Run SQL that changes data', op: 'write' },
  { id: 'cancel', icon: 'lock', title: 'Cancel a running query', op: 'write' },
];

function decideDb(env, asker, op) {
  const person = asker.kind === 'agent' ? asker.for : asker.id;
  const mayWrite = env.editing && env.editors.includes(person);
  if (asker.kind === 'agent' && env.agents === 'none') return ['block', 'No access', 'Agents can’t open this database at all.'];
  if (op === 'read') return ['ok', 'Allowed', asker.kind === 'agent' ? 'Results follow the Account’s encryption mode.' : 'Anyone with read access to this database can inspect it.'];
  if (!mayWrite) return ['block', 'Read only', asker.kind === 'agent' ? `Never more than ${asker.for === 'jon' ? 'Jon' : 'Ana'} can do, and ${asker.for === 'jon' ? 'Jon' : 'Ana'} isn’t an editor here.` : 'Not one of the people who can edit this database.'];
  if (asker.kind === 'agent' && env.agents === 'read') return ['block', 'Read only', 'Agents can read this database and never change it.'];
  if (asker.kind === 'agent' && env.changes === 'ask') return ['ask', 'Asks first', 'Waits on an approval card that shows the exact SQL.'];
  return ['ok', 'Allowed', asker.kind === 'agent' ? 'You chose no approval for this database.' : 'Changes are reviewed before they apply.'];
}

const segBtns = (items, cur, attr) => items.map(([id, label]) => `<button type="button" ${attr}="${id}" aria-pressed="${id === cur}">${esc(label)}</button>`).join('');

/** Everything render() draws for one database and one asker: the sheet's settings, each operation's verdict and the
 *  summary. The server HTML draws the first (prod, Claude), so the figure has its final height before the script runs. */
const dbaView = (env, asker) => {
  const e = DB_ENVS[env];
  const a = DB_ASKERS.find((x) => x.id === asker);
  const counts = { ok: 0, ask: 0, block: 0 };
  const ops = DB_OPS.map((op) => {
    const [tone, label, why] = decideDb(e, a, op.op);
    counts[tone] += 1;
    return { id: op.id, chip: `ed-chip ed-chip--${tone === 'ok' ? 'live' : tone === 'ask' ? 'needs' : 'fail'}`, label, why };
  });
  const parts = [[counts.ok, 'allowed'], [counts.ask, 'asks first'], [counts.block, 'refused']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
  return {
    e,
    runner: e.mode === 'runner',
    modes: segBtns(DB_MODES, e.mode, 'data-mode'),
    people: (e.chosen || []).map(([ini, name, meta, sub]) => `<li><i class="dba__av dba__av--sq">${ini}</i><span><b>${esc(name)}</b> <em>${esc(meta)}</em><small>${esc(sub)}</small></span></li>`).join('') + (e.chosen ? '<li class="dba__add"><span>+ Add people, groups or Teams</span></li>' : ''),
    agents: segBtns([['none', 'None'], ['read', 'Read'], ['write', 'Read and write']], e.agents, 'data-ag'),
    changes: segBtns([['ask', 'Ask first'], ['none', 'No approval']], e.changes, 'data-ch'),
    ops,
    sum: `${a.label} on ${e.tab.toLowerCase() === 'your laptop' ? 'your laptop' : e.tab}: ${parts.join(' · ')}.`,
  };
};
const DBA_FIRST = dbaView('prod', 'claude');
const dbaOpFirst = (id) => DBA_FIRST.ops.find((o) => o.id === id);
/* Every database × asker the reader can pick. The summary, each operation's reason and its result chip keep the height and
   width of their longest state (engines/reserve.js), and the access sheet draws all three databases in one grid cell with
   only the chosen one visible, so choosing a database or an asker never moves the page. */
const DBA_ALL = Object.keys(DB_ENVS).flatMap((env) => DB_ASKERS.map((a) => dbaView(env, a.id)));
const DBA_LABELS = [...new Set(DBA_ALL.flatMap((v) => v.ops.map((o) => o.label)))];
const dbaInert = (html) => html.replaceAll('<button type="button"', '<button type="button" tabindex="-1" aria-disabled="true"');
const dbaSheetHTML = (env) => {
  const v = dbaView(env, 'claude');
  return `<div class="dba__state" data-env-state="${env}"${env === 'prod' ? ' data-on' : ''}>
      <div class="dba__h">${dotIcon('database', 28)}<span><b>Access to ${esc(v.e.db)}</b><small>${esc(v.e.engine)}</small></span></div>
      <section class="dba__sec">
        <h4>Who can edit database rows</h4>
        ${v.runner ? '<p class="dba__note">Whoever runs this worktree can edit its database. Nobody else can reach it.</p>' : `<div class="ed-seg dba__modes" aria-label="Who can edit">${dbaInert(v.modes)}</div>`}
        ${v.e.mode === 'chosen' ? `<ul class="ed-rail dba__people">${v.people}</ul>` : ''}
      </section>
      <section class="dba__sec">
        <h4>Agents</h4>
        <p class="dba__sub">For every agent working in a session you can see, on any machine. An agent never does more than the person it works for.</p>
        <div class="ed-seg dba__modes" aria-label="Agents">${dbaInert(v.agents)}</div>
        ${v.e.agents === 'write' ? `<div class="dba__row"><span>Agent changes</span><div class="ed-seg">${dbaInert(v.changes)}</div></div>` : ''}
      </section>
    </div>`;
};

const simHTML = `<div class="dba" data-dba>
  <div class="dba__bar">
    <div class="ed-seg" role="radiogroup" aria-label="Database">${Object.entries(DB_ENVS).map(([id, e], i) => `<button type="button" role="radio" data-env="${id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(e.tab)}</button>`).join('')}</div>
    <p class="dba__hint">Your Home checks these rules on every request, for people, agents and Bots alike.</p>
  </div>
  <div class="dba__grid ed-sheet">
    <div class="dba__sheet ed-glass">${Object.keys(DB_ENVS).map(dbaSheetHTML).join('')}
    </div>
    <div class="dba__out">
      <p class="dba__k">Who is asking</p>
      <div class="dba__askers" role="radiogroup" aria-label="Who is asking">${DB_ASKERS.map((a, i) => `<button type="button" role="radio" class="dba__asker" data-asker="${a.id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${a.mark ? `<canvas data-mark="${a.mark}" data-size="22" aria-hidden="true"></canvas>` : `<i class="dba__av">${a.label[0]}</i>`}<span><b>${esc(a.label)}</b><small>${esc(a.sub)}</small></span></button>`).join('')}</div>
      <p class="dba__sum ed-reserve"><span data-dba-sum aria-live="polite">${esc(DBA_FIRST.sum)}</span>${reserveHTML(DBA_ALL.map((v) => esc(v.sum)))}</p>
      <ul class="dba__list">${DB_OPS.map((o) => `
        <li class="dba__op" data-op="${o.id}">${dotIcon(o.icon, 24)}<div class="dba__txt"><b>${esc(o.title)}</b><p class="ed-reserve"><span data-why>${esc(dbaOpFirst(o.id).why)}</span>${reserveHTML(DBA_ALL.map((v) => esc(v.ops.find((x) => x.id === o.id).why)))}</p></div><span class="${dbaOpFirst(o.id).chip}" data-badge><i aria-hidden="true"></i><span class="ed-reserve"><span data-badge-label>${esc(dbaOpFirst(o.id).label)}</span>${reserveHTML(DBA_LABELS.map(esc))}</span></span></li>`).join('')}
      </ul>
    </div>
  </div>
</div>`;

function mountAccessSim(sec) {
  const el = sec.querySelector('[data-dba]');
  if (!el) return;
  const envBtns = [...el.querySelectorAll('[data-env]')];
  const askBtns = [...el.querySelectorAll('[data-asker]')];
  let env = 'prod';
  let asker = 'claude';

  const paintIcons = () => {
    el.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
      const size = +c.dataset.size;
      paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 32 ? 1.8 : 2.2, depth: 0.9, accent: 0.5 });
    });
    paintMarks(el, theme());
  };
  const radio = (btns, attr, cur) => btns.forEach((b) => { const on = b.dataset[attr] === cur; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });

  const render = (animate) => {
    const v = dbaView(env, asker);
    radio(envBtns, 'env', env);
    radio(askBtns, 'asker', asker);
    el.querySelectorAll('[data-env-state]').forEach((st) => st.toggleAttribute('data-on', st.dataset.envState === env));

    el.querySelectorAll('[data-op]').forEach((row) => {
      const o = v.ops.find((x) => x.id === row.dataset.op);
      const badge = row.querySelector('[data-badge]');
      badge.className = o.chip;
      badge.querySelector('[data-badge-label]').textContent = o.label;
      row.querySelector('[data-why]').textContent = o.why;
      if (animate) { row.classList.remove('is-flip'); void row.offsetWidth; row.classList.add('is-flip'); }
    });
    el.querySelector('[data-dba-sum]').textContent = v.sum;
    paintIcons();
  };

  const wire = (btns, attr, set) => btns.forEach((b, i) => {
    b.addEventListener('click', () => { set(b.dataset[attr]); render(true); });
    b.addEventListener('keydown', (ev) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
      if (!d) return;
      ev.preventDefault();
      const nb = btns[(i + d + btns.length) % btns.length];
      set(nb.dataset[attr]); render(true); nb.focus();
    });
  });
  wire(envBtns, 'env', (v) => { env = v; });
  wire(askBtns, 'asker', (v) => { asker = v; });
  render(false);
  new MutationObserver(() => paintIcons()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/* ── Engines and sources (#engines): what the Workbench does per engine, and where databases come from ───────────────
   Engines: PostgreSQL 14–18, MySQL 8.0/8.4 and MariaDB through the MySQL connection type, and SQLite.
   Plans: postgresql/mysql/sqlite operations.ts. Stats: pg_stat_statements, performance_schema digests,
   SQLite dbstat. Activity cancel: PostgreSQL; lock waits: PostgreSQL & MySQL (InnoDB + metadata locks). Index advice:
   PostgreSQL 16+ with hypopg. Capture proxy: PostgreSQL. Logical backups: PostgreSQL, MySQL, MariaDB (SQLite helper not
   yet published; volume backups cover other services). Targets: databaseTargetIdentityV1.ts. */
const DB_SOURCES = [
  ['terminal', 'Dev databases in your worktrees', 'Found from your running dev servers and Project Setup'],
  ['file', 'SQLite files in worktrees or on your machine', 'Open .sqlite, .db or .sqlite3 from Files read-only, or connect a local file'],
  ['server', 'Databases on your own servers', 'Every Environment you deploy with Happier'],
  ['cloud', 'Neon and Supabase', 'PostgreSQL, with preview branches per pull request'],
  ['rocket', 'Railway', 'PostgreSQL and MySQL'],
  ['key', 'Any connection string', 'Saved as a secret, or used once and never stored; tested before it connects'],
  ['apps', 'More engines from plugins', 'Optional ClickHouse, DuckDB and BigQuery plugins add read-only SQL. Estimate BigQuery cost in Console and set automatic work limits in Account settings.'],
];
const Y = '<span class="dbm__y">Yes</span>';
const N = '<span class="dbm__n">No</span>';
const DB_MATRIX = [
  ['Browse, filter, follow foreign keys', Y, Y, Y],
  ['SQL console with history (desktop, web, iOS, Android)', Y, Y, Y],
  ['Query plans', 'Explain and analyze', 'Explain and analyze', 'Plan'],
  ['Staged edits, reviewed first', Y, Y, Y],
  ['Export rows as CSV or JSON', Y, Y, Y],
  ['Slow statements', Y, 'With Performance Schema', N],
  ['Table and index health', 'Paged, size-ordered', Y, Y],
  ['Live activity & locks', 'See, locks & cancel', 'See & locks (InnoDB on MariaDB)', N],
  ['Index advice', '16+ with hypopg', N, N],
  ['N+1 capture while you build', Y, N, N],
  ['Encrypted backups', 'Logical + volume', 'Logical + volume', 'Volume'],
];

const enginesHTML = `<div class="dbm ed-sheet">
  <div class="dbm__src">
    <p class="dbm__k">Where your databases come from</p>
    <ul class="ed-rail">${DB_SOURCES.map(([ic, t, s]) => `<li>${dotIcon(ic, 24)}<span><b>${esc(t)}</b><small>${esc(s)}</small></span></li>`).join('')}</ul>
  </div>
  <div class="dbm__tbl ed-glass">
    <div class="dbm__tr dbm__tr--head" role="row"><span role="columnheader">What you can do</span><span role="columnheader"><canvas data-mark="postgres" data-size="18" aria-hidden="true"></canvas>PostgreSQL 14–18</span><span role="columnheader">MySQL 8.0 / 8.4 and MariaDB</span><span role="columnheader">SQLite</span></div>
    ${DB_MATRIX.map(([t, ...c]) => `<div class="dbm__tr" role="row"><span role="rowheader">${esc(t)}</span>${c.map((v) => `<span role="cell">${v}</span>`).join('')}</div>`).join('')}
  </div>
</div>`;

function mountEngines(sec) {
  const el = sec.querySelector('.dbm');
  if (!el) return;
  const paint = () => {
    el.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
      const size = +c.dataset.size;
      paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: 1.8, depth: 0.9, accent: 0.5 });
    });
    paintMarks(el, theme());
  };
  paint();
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/* ── Code / Spec Panels for Under the Hood (#under-the-hood) ───────────────────────────────────────────────────────────── */
const ACTIONS_CODE = {
  title: 'Databases from the command line',
  copy: 'happier deployments backups run --environment-id <id>',
  html: `<span class="c-dim"># Run, verify, or restore encrypted restic backups</span>
<span class="c-sun">$</span> happier deployments backups run --environment-id &lt;id&gt;
<span class="c-sun">$</span> happier deployments backups verify --environment-id &lt;id&gt; --snapshot-id &lt;id&gt;
<span class="c-sun">$</span> happier deployments backups restore --environment-id &lt;id&gt;

<span class="c-dim"># Browse, SQL, Explain, Insights Stats, Activity Cancel, findings &amp; open</span>
<span class="c-dim"># Agents use typed Actions under your database access policy</span>
<span class="c-dim"># No Workbench view open, no queries to your database</span>`,
};

const MATRIX_CODE = {
  title: 'What each database supports',
  html: `<span class="c-sun">Deploy templates</span>   PostgreSQL 17 (+ PgBouncer), MySQL 8.4,
                   MariaDB 11.8, MongoDB 8.0, Redis 7
<span class="c-sun">Managed targets</span>    Neon, Supabase, Railway
<span class="c-sun">Workbench</span>          PostgreSQL 14–18, MySQL 8.0 / 8.4, MariaDB, SQLite,
                   plus engines from plugins
<span class="c-sun">Logical backups</span>    PostgreSQL, MySQL, MariaDB (+ volume backups)
<span class="c-sun">Index advice</span>       PostgreSQL 16+ with hypopg, direct connection;
                   qualifying SELECT *, single-column, cost halved`,
};

const ROLES_CODE = {
  title: 'A limited database user',
  html: `<span class="c-dim"># Least-privilege role (exact SQL shown before it runs)</span>
Read &amp; write only · no superuser · cannot create roles

<span class="c-dim"># Private networking paths (zero public DB ports)</span>
Same-server   <span class="c-sun">→</span> Docker Compose internal network (default)
Cross-server  <span class="c-sun">→</span> Joined Tailscale (private IP only)
Cross-network <span class="c-sun">→</span> Happier Iroh forwarding (Linux Docker)`,
};

const PLUGINS_CODE = {
  title: 'Plugins',
  html: `<span class="c-sun">Workbench engines</span>    Add third-party databases to Browse,
                     SQL Console, and Structure
<span class="c-sun">Managed providers</span>    Add cloud database hosts alongside
                     Neon, Supabase, and Railway
<span class="c-sun">Backup destinations</span>  S3/R2/B2/Wasabi/Hetzner/MinIO,
                     SFTP, another Machine, or custom targets
<span class="c-sun">Query insights</span>       Add new sources of slow-query data`,
};

/* ── Verified queries and Data Views (#data-views). One idea: an edit never inherits Verified. "Weekly checkout orders"
   is at Rev 3 · Verified, published to a Board and readable by agents; Edit query makes Rev 4 · Draft in the reserved
   slot while Rev 3 keeps serving the Board and agents. Discard draft returns to the first state. Names are seeded. ── */
const DV_SQL = (agg) => `<span class="c-sun">SELECT</span> date_trunc('week', created_at),
       ${agg}
<span class="c-sun">FROM</span> orders <span class="c-sun">WHERE</span> created_at &gt; $1`;
// The slot's note keeps the height of the longer of its two lines (engines/reserve.js), so a narrow window never grows.
const DV_NOTES = ['Edited by you · not used by Boards or agents yet', 'An edit creates a new Draft revision'];
const dvNote = (i) => `<small class="ed-reserve"><span>${DV_NOTES[i]}</span>${reserveHTML(DV_NOTES)}</small>`;
const DV_DRAFT = `<span class="dbv__rev"><b>Rev 4</b><span class="ed-chip">Draft</span></span>${dvNote(0)}`;
const DV_NONE = `<span class="dbv__rev dbv__rev--none"><b>No draft</b></span>${dvNote(1)}`;
const dataViewsHTML = `<div class="dbv">
  <div class="dbv__text" data-quiet>
    <ul class="ed-spot__pts">
      <li>Save parameterized queries in Database Workbench and open them from the Databases rail. An editor with write access to the database can mark a reviewed revision <strong>Verified</strong>; any later edit creates a new <strong>Draft</strong> revision so unreviewed SQL never inherits the badge.</li>
      <li>Choose Create Data View from the saved query’s menu, keep the table or preview a chart, and add the View to a Work Board. Built-in Actions give agents scoped access to the View without a separate MCP server.</li>
      <li>Schedule a Board digest on your Machine to deliver a readable snapshot of supported widgets with values and sources, or publish a consented read-only Cloud view for supported PostgreSQL, MySQL, or hosted Analytics sources.</li>
    </ul>
    <p class="dbv__links"><a class="ed-quiet" href="/features/boards#widgets">See Work Boards <span class="arrow" aria-hidden="true">→</span></a></p>
  </div>
  <div class="aui dbv__card" data-dbv>
    <div class="dbv__head"><span class="dbv__t"><b>Weekly checkout orders</b><small>billing-db · PostgreSQL 16</small></span><button type="button" class="dbv__btn ed-reserve" data-dbv-edit aria-pressed="false"><span data-dbv-label>Edit query</span><span class="ed-ghost" aria-hidden="true">Discard draft</span><span class="ed-ghost" aria-hidden="true">Edit query</span></button></div>
    <pre class="dbv__sql"><code data-dbv-sql>${DV_SQL('count(*)')}</code></pre>
    <ul class="dbv__revs">
      <li class="dbv__slot" data-dbv-slot aria-live="polite">${DV_NONE}</li>
      <li><span class="dbv__rev"><b>Rev 3</b><span class="ed-chip ed-chip--live"><i></i>Verified</span></span><small>Verified by Mara Kim · Nov 28</small></li>
    </ul>
    <p class="dbv__k">Rev 3 serves</p>
    <ul class="dbv__uses">
      <li><span class="dbv__ico" aria-hidden="true">${aIcon('chart', 15)}</span><b>Checkout Board</b><small>Data View widget</small></li>
      <li><span class="dbv__ico" aria-hidden="true">${aIcon('sparkle', 15)}</span><b>Agents</b><small>Read through built-in Actions</small></li>
    </ul>
  </div>
</div>`;

/** Arms #data-views: Edit query adds Rev 4 · Draft in the reserved slot; Rev 3 · Verified stays what Boards and agents use. */
function mountDataViews(sec) {
  const el = sec.querySelector('[data-dbv]');
  if (!el) return;
  const btn = el.querySelector('[data-dbv-edit]'), label = el.querySelector('[data-dbv-label]');
  const slot = el.querySelector('[data-dbv-slot]'), sql = el.querySelector('[data-dbv-sql]');
  btn.addEventListener('click', () => {
    const draft = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(draft));
    label.textContent = draft ? 'Discard draft' : 'Edit query';
    slot.innerHTML = draft ? DV_DRAFT : DV_NONE;
    slot.classList.toggle('is-draft', draft);
    sql.innerHTML = DV_SQL(draft ? '<mark>sum(total)</mark>' : 'count(*)');
  });
}

export default {

  hero: {
    layout: 'center',
    title: 'One database client for dev, production and managed databases',
    lede: 'Open PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite databases from your laptop, your own servers, Neon, Supabase or Railway in one Workbench, on desktop, web, iOS and Android. Decide which Team editors, Guests and agents can read or change each one, catch and repair slow queries, and deploy and back up the databases behind your apps.',
    desk: { ...BROWSE_GRID, alt: 'Happier Database Workbench browsing PostgreSQL tables with type-aware filters, foreign-key jumps, and schema navigation.' },
    narrow: { ...BROWSE_PHONE, alt: 'Happier Database Workbench on a phone showing table rows and filters.' },
    cap: 'Browse tables, follow foreign keys, explain slow queries, and stage edits, with no SSH tunnel or open port.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Built-in engines, managed providers, private networks and backup storage',
      items: [
        { mark: 'postgres', label: 'PostgreSQL' },
        { mark: 'mysql', label: 'MySQL' },
        { mark: 'mariadb', label: 'MariaDB' },
        { icon: 'file', label: 'SQLite' },
        { icon: 'apps', label: 'Engine plugins' },
        { icon: 'cloud', label: 'Neon' },
        { mark: 'supabase', label: 'Supabase' },
        { mark: 'railway', label: 'Railway' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'cloudflare', label: 'Cloudflare R2' },
        { mark: 'hetzner', label: 'Hetzner' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything for Databases',
      title: 'Deploy, connect across servers, tune queries, and prove every backup restores',
      lede: 'Pick a capability to jump to how it works.',
      items: [
        { icon: 'server', href: '#deploy-connect', title: 'Deploy databases on your own servers', text: 'PostgreSQL 17 (+ PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0, and Redis 7 in one reviewed click.' },
        { icon: 'cloud', href: '#deploy-connect', title: 'Managed Neon, Supabase &amp; Railway', text: 'Link Neon or Supabase (PostgreSQL with PR preview branches and pooled + direct URLs), or Railway (PostgreSQL and MySQL).' },
        { icon: 'key', href: '#deploy-connect', title: 'Connect apps with zero plaintext secrets', text: 'Inject DATABASE_URL and DIRECT_URL via Saved Secret references, agents never see raw passwords.' },
        { icon: 'branch', href: '#topology', title: 'Private server-to-server networking', text: 'Reach databases on another server over Tailscale (private IP only) or Happier Iroh forwarding.' },
        { icon: 'database', href: '#workbench', title: 'One Database Workbench', text: 'Browse tables, follow foreign keys, filter by type, and inspect Structure for PostgreSQL 14–18, MySQL 8.0/8.4, MariaDB, and SQLite. Rows travel under your Account’s encryption mode.' },
        { icon: 'terminal', href: '#workbench', title: 'SQL Console on desktop, web, iOS &amp; Android', text: 'Autocomplete, separate typed parameters, read-only EXPLAIN / EXPLAIN ANALYZE, query Stop, and native iOS and Android Console support. On restricted Supabase reads, Stop ends the wait and the query may keep running.' },
        { icon: 'review', href: '#workbench', title: 'Transactional staged edits', text: 'Review old → new cell and row diffs before applying in one transaction with conflict protection. If Apply can’t confirm the result, reload the table to check the data.' },
        { icon: 'team', href: '#agent-access-sim', title: 'Team editors, Guest Link read &amp; Agent Read', text: 'Pick the people, Teams and groups who can edit rows, share a Deployment Link read-only with Guests and receipt history, and hold deployed agents at Read with typed write refusals.' },
        { icon: 'pulse', href: '#insights-ops', title: 'Insights: Tables, Statements, Activity &amp; locks', text: 'Paginated table and index health, slow statements, and live Activity showing PostgreSQL and MySQL lock waits with one-tap PostgreSQL Cancel.' },
        { icon: 'gauge', href: '#insights-loop', title: 'Index advice you can trust', text: 'On direct PostgreSQL 16+ connections with hypopg, test a single-column index on qualifying SELECT queries without building it and see the estimated cost drop first.' },
        { icon: 'capture', href: '#insights-loop', title: 'Capture, N+1 findings &amp; agent repair', text: 'Capture your worktree’s Postgres queries, spot N+1 loops per route, send them to an agent via Investigate, and verify the repair in Stats.' },
        { icon: 'clock', href: '#backups-drills', title: 'Encrypted restic backups', text: 'Stream PostgreSQL, MySQL and MariaDB dumps plus data volumes to S3-compatible storage, SFTP, or another Machine.' },
        { icon: 'check', href: '#backups-drills', title: 'Verified restores &amp; Restore Drills', text: 'Two-phase PostgreSQL restore with automatic safety backup, MySQL/MariaDB restore to a new private database, and scheduled Restore Drills.' },
        { icon: 'rocket', href: '#insights-ops', title: 'Data-safe Database Move', text: 'Graduate an inline Compose database into its own Environment via snapshot, integrity check, and cutover.' },
        { icon: 'lock', href: '#e2ee', title: 'Results follow your Account encryption mode', text: 'End-to-end encrypted Accounts keep query results unreadable to Home. Reviewed changes use private approval cards.' },
        { icon: 'cube', href: '#under-the-hood', title: 'Database Actions for agents and CLI', text: 'Agents can browse tables, run SQL, review changes and investigate findings under the access you grant.' },
      ],
    },

    {
      type: 'custom',
      id: 'engines',
      eyebrow: 'Every database you touch',
      title: 'One client for your dev, production and managed databases',
      lede: 'PostgreSQL (14–18), MySQL (8.0 and 8.4), MariaDB, and SQLite are built in, and plugins can add more engines. Here is where your databases come from, and what you can do with each engine.',
      html: enginesHTML,
      mount: mountEngines,
    },

    {
      type: 'diagram',
      id: 'topology',
      eyebrow: 'How it fits together',
      title: 'Private by default, from a local worktree to production servers',
      lede: 'Your databases stay off the public internet while apps, teammates, and agents reach them safely.',
      model: topology,
    },

    {
      type: 'spotlights',
      id: 'deploy-connect',
      label: 'Deploy, connect and private networking',
      items: [
        {
          id: 'deploy-selfhosted',
          eyebrow: 'Self-hosted & managed',
          title: 'Deploy on your own servers, or link Neon, Supabase, and Railway',
          text: 'Start from declarative templates for PostgreSQL 17 (with optional PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0, and Redis 7, plus private pgweb and Adminer consoles. Prefer managed hosting? Link Neon or Supabase (PostgreSQL with PR preview branches) or Railway (PostgreSQL and MySQL) beside your own servers and open them in the exact same Workbench.',
          points: [
            '<strong>Review every line upfront.</strong> Inert declarative templates show exact Compose files, persistent volumes, ports, and capacity warnings before a container starts.',
            '<strong>Pooled + direct URLs.</strong> Automatically pairs pooled DATABASE_URL for app traffic with DIRECT_URL for migrations across PgBouncer, Neon, and Supabase.',
            '<strong>Composable in Machine Presets.</strong> Bundle your standard database stack into reusable server presets or graduate a UI-created database into Git via PR.',
          ],
          pic: { ...DEPLOY_POOLER, crop: [980, 180, 1560, 1340], alt: 'Create a database for Production API: choose own server with PostgreSQL 17 and PgBouncer, or link Neon or Supabase.' },
          cap: 'Review exact Compose templates, volumes, and PgBouncer pooling before creation.',
          disc: '0.42,0.2,1.05',
        },
        {
          id: 'private-networking',
          flip: true,
          eyebrow: 'Service connections & internal networking',
          title: 'Connect apps and servers together without exposing a database port',
          text: 'Wire a database directly to hosted services on the same Machine over Docker’s internal network, or connect services on separate servers over your joined Tailscale private network, locked to the private IP or Happier’s built-in Iroh forwarding.',
          points: [
            '<strong>Zero plaintext passwords.</strong> Connect injects Saved Secret references via Compose interpolation; coding agents never see raw database credentials.',
            '<strong>Tailscale, private IP only.</strong> Databases on a joined Tailscale network accept traffic strictly on the private IP and port, staying unreachable from the public internet.',
            '<strong>Cross-network Iroh forwarding.</strong> Forward loopback database access across separate Linux Docker servers through Happier’s encrypted network without setting up a VPN.',
          ],
          marks: [{ mark: 'docker', label: 'Docker' }, { mark: 'tailscale', label: 'Tailscale' }],
          pic: { ...CONNECT_APP, crop: [1300, 200, 1480, 1300], alt: 'Connect database to hosted app services with Saved Secret references over internal networking.' },
          cap: 'Connect apps over internal networks with Saved Secret interpolation.',
          disc: '0.58,0.2,1.05',
        },
      ],
    },

    {
      type: 'walk',
      id: 'workbench',
      eyebrow: 'Database Workbench',
      title: 'Browse tables, explain queries, and stage safe edits on any device',
      lede: 'Built-in support for PostgreSQL 14–18, MySQL 8.0/8.4, MariaDB, and SQLite (plus third-party engine plugins), right beside your coding Session and on iOS and Android. Rows and results go straight from your machine to your device, end-to-end encrypted when your Account uses encryption.',
      beats: [
        {
          time: 'Step 1',
          station: 'Discover',
          title: 'Your databases, already listed',
          text: 'Find saved connections and linked Neon, Supabase or Railway databases by name in the command palette. Each linked result opens its exact Project Environment database. Dev servers shows databases from your worktrees, and Where Happier looked names the dotenv files it checked. Open a .sqlite, .db or .sqlite3 file from any Files list in the read-only SQLite viewer, connect others privately from Saved Secrets, and share them with a Team from the Databases rail.',
          pic: { ...FIND_DEV, crop: [880, 200, 1880, 1300], alt: 'Database Workbench listing local worktree dev databases and deployed Environments.' },
        },
        {
          time: 'Step 2',
          station: 'Browse & FK',
          title: 'Browse, filter &amp; follow foreign keys',
          text: 'Fast keyset-paginated grid with type-aware filters, one-click foreign-key jumps, and full schema Structure inspection.',
          pic: { ...BROWSE_GRID, crop: [780, 200, 2100, 1500], alt: 'Keyset-paginated table grid showing invoices with type-aware filters and foreign-key navigation.' },
        },
        {
          time: 'Step 3',
          station: 'Overview',
          title: 'Size, connections and the biggest tables at a glance',
          text: 'Each database opens on its Overview: how big it is, who is connected and what they are doing, whether statement statistics are on, and its tables biggest first with rows, data and index sizes.',
          pic: { ...WB_OVERVIEW, alt: 'billing_dev on MacBook Pro: 912 MB, 7 connections (2 working, 4 idle, 1 idle in a transaction), statement statistics on, and 10 tables biggest first, led by webhook_events at 612 MB.' },
        },
        {
          time: 'Step 4',
          station: 'SQL & EXPLAIN',
          title: 'SQL Console &amp; EXPLAIN ANALYZE',
          text: 'Schema-aware autocomplete, query history with Clear history for this target, and read-only EXPLAIN / EXPLAIN ANALYZE plans. Parameters go in their own fields and are sent separately. Saved queries preserve exact revisions and parameter defaults. Query owners and editors can verify a revision when they also have editor access to its database.',
          pic: { ...WB_CONSOLE, alt: 'Console for billing_dev: a query for open invoices with $1 as a separate text parameter, Read selected because editing is off for this database, then Run and Explain.' },
        },
        {
          time: 'Step 5',
          station: 'Staged edits',
          title: 'Staged edits with old → new review',
          text: 'Edit cells or rows, choose allowed values for enum columns, and review the exact before-and-after diff. Apply inside one atomic transaction with conflict detection.',
          pic: { ...EDIT_REVIEW, crop: [1100, 140, 1440, 1320], alt: 'Review 5 changes modal showing exact old to new cell and row diffs before applying in one transaction.' },
        },
        {
          time: 'Step 6',
          station: 'Rail & phone',
          title: 'Beside your session, and native on iOS and Android',
          text: 'Open tables, SQL and Insights in your coding session’s side rail, or use the native iOS and Android Workbench to browse tables and Structure, run SQL and Explain in Console, request Stop on a long query, and recover cleanly if the database restarts.',
          pic: { ...RAIL_TAB, crop: [700, 40, 2180, 1300], alt: 'Database Workbench pinned in the right rail beside an active coding Session.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'data-views',
      eyebrow: 'Saved queries and Data Views',
      title: 'Verified queries and governed Data Views for your team and agents',
      lede: 'Review a query once, mark that exact revision Verified, and let teammates, Boards, and agents reuse its bounded view without granting open SQL access.',
      html: dataViewsHTML,
      mount: mountDataViews,
    },

    {
      type: 'custom',
      id: 'agent-access-sim',
      eyebrow: 'Team access and approvals',
      title: 'Give each person, Team and agent the access they need, and nothing more',
      lede: 'Production can stay read-only for agents (writes return a typed refusal) and editable only by chosen Team editors, Guests with a shared Link can read with receipt history, staging can let agents write after you approve, and your laptop can let them run free. Switch the database and who is asking to see what each one can do.',
      html: simHTML,
      mount: mountAccessSim,
    },

    {
      type: 'loop',
      id: 'insights-loop',
      eyebrow: 'Query Insights',
      title: 'Find slow queries, prove the index safely, and verify the fix',
      lede: 'See which queries are slow, test an index without touching production, and let an agent write the fix for you to review.',
      gateLabel: 'You review every migration',
      stops: [
        {
          id: 'observe',
          label: 'Observe real slow queries',
          icon: 'pulse',
          title: 'Observe real slow queries',
          text: 'See your slowest queries, full table scans, unused indexes, and repeated queries caught while you test locally.',
          pic: { ...WB_INSIGHTS, alt: 'Insights for billing_dev, Statements: the invoices query runs 1,382 times at 1.1 s mean, 228 rows per call, 26 min 15 s in total, 98.8% of all time.' },
        },
        {
          id: 'hypopg',
          label: 'Test an index safely',
          icon: 'gauge',
          title: 'Test an index before you create it',
          text: 'On direct PostgreSQL 16+ connections with the hypopg extension, Happier asks the planner how a qualifying SELECT query would run with a single-column B-tree index, without building it. You see a suggestion when the planner would use it and estimated cost at least halves.',
          pic: { ...CONSOLE_EXPLAIN, crop: [1240, 200, 1640, 1480], alt: 'The SQL console showing a query plan with timing for each step.' },
        },
        {
          id: 'brief',
          label: 'Investigate with an agent',
          icon: 'agent',
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }],
          title: 'Investigate from the finding',
          text: 'Click Ask for investigation to open an editable coding Session brief. The brief includes the selected finding and its baseline counts and timing, so the agent can check the same evidence.',
          pic: { ...AGENT_HANDOFF, crop: [1220, 1130, 1540, 550], alt: 'Database Insights shows a statement with 12 calls and offers Ask for investigation and Create workflow from finding.' },
        },
        {
          id: 'review',
          label: 'Review the repair',
          icon: 'review',
          gateDefault: true,
          title: 'You review the repair or migration',
          text: 'Nothing changes your production schema or code without your approval. Review the agent’s diff or migration PR in your project’s own tool before applying it.',
          pic: { code: { title: 'Migration the agent wrote', html: `<span class="c-dim">-- migrations/0042_invoices_customer_index.sql</span>\n<span class="c-sun">CREATE INDEX CONCURRENTLY</span> invoices_customer_id_idx\n  <span class="c-sun">ON</span> invoices (customer_id);\n\n<span class="c-dim">-- Before: a full scan of invoices on every lookup</span>\n<span class="c-dim">-- Suggested because estimated planner cost drops by more than half</span>` } },
        },
        {
          id: 'verify',
          label: 'Verify in Stats',
          icon: 'check',
          title: 'The agent verifies the fix in Stats',
          text: 'After the approved repair runs, the agent reads Insights Stats and captured queries again through the same database Actions to confirm the query count and timing dropped.',
          pic: { ...WB_INSIGHTS, alt: 'Insights Statements for billing_dev, with calls, mean time, rows per call and total time for each statement.' },
        },
        {
          id: 'automate',
          label: 'Watch for findings',
          icon: 'workflow',
          title: 'Start a workflow from a finding',
          text: 'Set an Automation to run when a database finding is observed. In Runs you can see what started it and whether its steps finished.',
          pic: { ...AUTO_FIRED, crop: [1000, 120, 1620, 1160], alt: 'An interrupted Workflow run whose recorded cause is When a database finding is observed.' },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'backups-drills',
      label: 'Verified backups, restore drills and Database Move',
      items: [
        {
          id: 'restic-backups',
          eyebrow: 'Encrypted restic backups',
          title: 'Backups you can store anywhere and verify automatically',
          text: 'Encrypted restic streams logical dumps for PostgreSQL, MySQL and MariaDB, plus stop-during-copy volume backups, to S3-compatible storage (Cloudflare R2, Backblaze B2, Wasabi, Hetzner Object Storage, MinIO), SFTP, another of your Happier Machines, or local disk, with manifest read-back verification and explicit retention pruning.',
          points: [
            '<strong>Clear engine coverage.</strong> Logical backups for PostgreSQL (with two-phase restore) and MySQL or MariaDB (restored into a new private database), plus volume backups for anything else, such as SQLite, MongoDB or Redis data.',
            '<strong>Another Machine as backup target.</strong> Ship encrypted snapshots straight to a second server you already own, with no extra cloud bill.',
            '<strong>Missed-backup alerts.</strong> Detect failed or missed schedules immediately and route alerts to Inbox, Slack, Discord, Telegram, or ntfy.',
          ],
          marks: [{ mark: 'cloudflare', label: 'Cloudflare R2' }, { mark: 'hetzner', label: 'Hetzner' }],
          pic: { ...BACKUPS_SCHEDULE, crop: [1300, 60, 1580, 1360], alt: 'Encrypted restic backup schedule with manifest verification and retention pruning.' },
          cap: 'Encrypted restic backups with manifest read-back verification.',
          disc: '0.42,0.2,1.05',
        },
        {
          id: 'restore-drills',
          flip: true,
          eyebrow: 'Safe restores & Database Move',
          title: 'Prove your backups restore, and move databases to bigger hardware',
          text: 'Every restore runs in two phases: an automatic safety backup first, then writer stop, staged restore, integrity check, swap, and health verification. Schedule automated Restore Drills into an isolated Environment, or run Database Move to split an inline Compose database onto its own Environment without manual pg_dump gymnastics.',
          points: [
            '<strong>Never restores a guessed “latest”.</strong> Always pick the exact verified snapshot; an automatic safety backup protects current data before any swap.',
            '<strong>Automated Restore Drills.</strong> Run scheduled restore tests into a temporary Environment so you know your backups work before an outage hits.',
            '<strong>Data-safe Database Move.</strong> Seal destination credentials, stop writers, snapshot, verify, restore, run integrity checks, and cut over cleanly.',
          ],
          pic: { ...BACKUPS_DEST, crop: [1020, 180, 1400, 1000], alt: 'Backup destination and verified snapshot restore flow with safety backup and Restore Drills.' },
          cap: 'Two-phase verified restores and automated Restore Drills.',
          disc: '0.58,0.2,1.05',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'insights-ops',
      eyebrow: 'Deep visibility',
      title: 'See what your database is doing, locally and in production',
      lede: 'Everything you need to keep databases fast and healthy without bolting on a separate APM.',
      railLabel: 'Deep visibility views',
      items: [
        {
          id: 'activity',
          label: 'Live activity & locks',
          icon: 'pulse',
          title: 'See what is running, inspect lock waits, and stop what blocks',
          text: 'Watch running queries and lock waits on PostgreSQL (including which session is blocking the others, and a reviewed Cancel for people who can write, even while another read is blocked) and MySQL (InnoDB row locks and table metadata locks behind DDL). Activity refreshes only while open, at your chosen interval or manually, and pauses offline.',
          pic: { ...INSIGHTS_ACTIVITY, crop: [600, 230, 2200, 1000], alt: 'Database Workbench Insights Activity: a session idle in a transaction that blocks another, the waiting query, and its Cancel activity button.' },
          cap: 'Live activity, who blocks whom, and a reviewed PostgreSQL query Cancel.',
        },
        {
          id: 'local-n1',
          label: 'Local N+1 & trace capture',
          icon: 'capture',
          title: 'Local N+1 &amp; trace capture',
          text: 'Turn on capture for a worktree and every dev request comes with the PostgreSQL queries it ran. Repeated queries are flagged as suspected N+1, duplicate work or a repeated query, with the code that called them, ready to hand to an agent via Investigate and verify in Stats. <a href="/features/telemetry">More in Telemetry</a>.',
          pic: { ...CAPTURE_N1, crop: [1260, 40, 1620, 1400], alt: 'Local worktree Postgres wire-proxy capture surfacing N+1 query loops per HTTP route.' },
          cap: 'Twenty-four queries where one would do, and where they come from.',
        },
        {
          id: 'tables-indexes',
          label: 'Tables paging & Statements',
          icon: 'database',
          title: 'Page large schemas, find bloated tables, and inspect Statements',
          text: 'Tables pages across thousands of tables (size-ordered across pages on PostgreSQL) with row estimates, dead rows, vacuum recency, scan ratios and index scan counts, beside Statements from pg_stat_statements or MySQL performance_schema. Few scans is evidence to look at, not a reason to drop, and Happier says so.',
          pic: { ...TELEMETRY_HEALTH, crop: [1300, 280, 1520, 1560], alt: 'Insights, Tables and indexes: webhook_events with 31% dead rows, and an index with zero scans since statistics were reset.' },
          cap: 'Paginated table health, dead rows, vacuum history and index scans.',
        },
        {
          id: 'size-move',
          label: 'Database size & Database Move',
          icon: 'database',
          title: 'Database size &amp; Database Move',
          text: 'Track engine-reported database size directly on Environments even with Workbench turned off, and split inline Compose databases into standalone Environments.',
          pic: { ...DB_MISSED, crop: [1300, 60, 1580, 1500], alt: 'Database Environment view tracking database health, backup status, and standalone Environment management.' },
          cap: 'Engine-reported size tracking and missed-backup visibility on Environments.',
        },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee',
      eyebrow: 'Private by design',
      title: 'Database results follow your Account encryption mode',
      lede: 'Your Machine reads the database. Home relays results when needed. End-to-end encrypted Accounts keep the contents unreadable to Home. Plain Accounts use server-readable transport.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You', sub: 'Workbench' },
        { kind: 'person', id: 'maya@northstar', label: 'Teammate', sub: 'Editor · Policy checked' },
        { kind: 'bot', id: 'scout', label: 'Your Machine', sub: 'Database Daemon' },
        { kind: 'empty', id: 'home', label: 'Happier Home', sub: 'admission · relay' },
      ],
      vows: [
        {
          title: 'Live approval details',
          text: 'An approval card can show SQL, parameters and staged values while you review it. Sensitive inputs are cleared when the approval settles.',
        },
        {
          title: 'Clear access-policy boundary',
          text: 'Home can read the access rules, including who can edit and how much agents may do. Access changes take effect on the next request.',
        },
        {
          title: 'Quiet when you are not looking',
          text: 'No Workbench view open means no queries to your database, and live activity refreshes only while you have it open.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Databases',
      title: 'Everyday utilities for developers and operators',
      items: [
        { icon: 'file', title: 'CSV &amp; JSON row export', text: 'Export filtered table views or SQL query results cleanly to CSV or JSON.' },
        { icon: 'folder', title: 'SQLite workspace file viewer', text: 'Open .sqlite, .db or .sqlite3 files straight from a worktree’s Files list read-only in Workbench, or connect a local SQLite file directly.' },
        { icon: 'branch', href: '/features/deployments', title: 'PR preview databases', text: 'Spin up a fresh volume or Neon/Supabase branch per PR and tear it down on close.' },
        { icon: 'plan', href: '/features/deployments', title: 'Move Compose to Git', text: 'Graduate a Store-installed database definition into version-controlled Git via PR.' },
        { icon: 'clock', title: 'Pre-migration safety backups', text: 'Take an explicit safety snapshot before risky migrations so you always have a clean restore point.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Finding dismissal &amp; tracking', text: 'Dismiss noisy query findings or wire them straight into automated Workflows.' },
        { icon: 'pulse', href: '/features/telemetry', title: '“Add telemetry to this app” brief', text: 'Hand an editable Session brief to an agent to wire OpenTelemetry into your app.' },
        { icon: 'search', title: 'Read-only login setup &amp; recovery', text: 'Creates a reviewed read-only login for PostgreSQL or MySQL. If binding fails after role creation, Workbench keeps the role and Saved Secret so you can attach it with Use existing read-only login.' },
        { icon: 'team', title: 'Guest Link read with receipt history', text: 'Share a Deployment Link at View with a Team Guest group (alongside Project and Machine view access) so Guests can read that database and its receipt history while writes stay refused.' },
        { icon: 'clock', title: 'Console history on your device', text: 'Your SQL history stays on the device you typed it on, with Clear history for this target whenever you want.' },
        { icon: 'lock', title: 'Plain Railway connection notice', text: 'Workbench tells you up front that Railway’s TCP proxy encrypts the connection without verifying the server.' },
        { icon: 'key', title: 'Environment write login setup', text: 'An Environment manager sets up a least-privilege write login (exact SQL reviewed first) or binds a managed writer Saved Secret; non-editors get a typed refusal.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'What works with which database, and how to extend it',
      rows: [
        {
          title: 'Typed database Actions',
          claim: 'Agents use the same database operations under your access rules',
          body: 'Discovery, browsing, Structure, SQL, Explain, reviewed Apply, Insights, Activity Cancel, read-only login setup and backups use typed Actions. An agent can export rows through an Action. Saving directly to the chosen device uses that device’s file picker.',
          specs: [
            ['Agent access', 'The person’s permissions and the database’s agent level both apply'],
            ['Backups', '<code>happier deployments backups run | verify | restore</code>'],
            ['Move', 'Move a database to another server with an integrity check'],
            ['Idle', 'No Workbench view open, no queries to your database'],
          ],
          code: ACTIONS_CODE,
          cap: 'Run backups and database Actions from the app, CLI or an agent.',
        },
        {
          title: 'Engine & backup support matrix',
          claim: 'Clear boundaries for this release',
          body: 'Which databases you can deploy, browse, back up and test indexes on in this release.',
          specs: [
            ['Deploy templates', 'PostgreSQL 17 (+ PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0, Redis 7'],
            ['Workbench', 'PostgreSQL 14–18, MySQL 8.0 / 8.4, MariaDB, SQLite, plus engines from plugins'],
            ['Backups', 'Logical dumps for PostgreSQL, MySQL and MariaDB, plus any data volume'],
            ['Index testing', 'Direct PostgreSQL 16+ with hypopg (qualifying SELECT *)'],
          ],
          code: MATRIX_CODE,
          cap: 'What each database engine supports.',
        },
        {
          title: 'Limited roles and private networking',
          claim: 'Only the access needed, and no public database port',
          body: 'Apps and agents get database users with only the access they need, and databases are never exposed to the internet, on one server or many.',
          specs: [
            ['Users', 'Read and write only, no admin rights; you see the SQL before it runs'],
            ['Same-server', 'Docker Compose internal network (default)'],
            ['Across servers', 'Over Tailscale or Happier’s private connection'],
            ['Edits', 'All or nothing on PostgreSQL and SQLite; MySQL tells you when it cannot be'],
          ],
          code: ROLES_CODE,
          cap: 'Preview a database user before it is created.',
        },
        {
          title: 'Extend it with plugins',
          claim: 'Add databases, hosts and backup targets',
          body: 'Plugins can add new databases, hosting providers, backup destinations and sources of query insights.',
          specs: [
            ['Databases', 'Browse more engines in the Workbench'],
            ['Hosts', 'Like the built-in Neon, Supabase and Railway'],
            ['Backup targets', 'S3, R2, B2, Wasabi, Hetzner, MinIO, SFTP, another machine or local disk'],
            ['Insights', 'New sources of slow-query data'],
          ],
          code: PLUGINS_CODE,
          cap: 'Plugins fit in like built-in features.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Common questions about Databases',
      items: [
        [
          'Which databases can I open, deploy and back up?',
          'The Workbench opens PostgreSQL (14–18), MySQL (8.0 and 8.4), MariaDB and SQLite, and plugins can add more engines. Connect ClickHouse, BigQuery or DuckDB as optional data engines, see the applicable estimate before a paid query, and schedule refreshes where supported. It also lists dev databases in your worktrees and linked Neon, Supabase and Railway databases. Open a .sqlite, .db or .sqlite3 file read-only from a worktree’s Files list, or connect a supported database with its connection string. Deploy templates cover PostgreSQL 17 (with optional PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0 and Redis 7. Logical backups cover PostgreSQL (with two-phase restore) and MySQL or MariaDB (restored into a new private database), with volume backups for SQLite, MongoDB, Redis and any other data volume.',
        ],
        [
          'How does internal networking between servers work without exposing database ports?',
          'Apps on the same server talk over Docker’s internal network. Across separate servers, Happier supports a joined Tailscale private network, locked to the private IP or Happier’s built-in Iroh forwarding for Linux Docker hosts, keeping your database completely off the public internet.',
        ],
        [
          'Can coding agents or Bots change my production database?',
          'Only if you allow it, and never more than the person they work for. Each database has an agent setting: None, Read, Read and write (asks first) or Read and write (no approval). Keep production at Read so agents can inspect schemas and query plans while every change is refused, even for an agent working for someone who can edit.',
        ],
        [
          'Can I give a teammate or Guest access to production without giving it to everyone?',
          'Yes. “Who can edit database rows” is Off, Project managers, Everyone in the project, or Chosen people (individual accounts, Teams or Team groups such as an on-call rotation). Non-editors receive read-only access and a typed refusal on write attempts. Team members see deployment receipt history on the Team’s Links, and an Environment manager can share a Deployment Link at View with a Guest group (alongside Project and Machine view access) so Guests can read that database and its receipt history while sibling Environments stay isolated and writes stay refused.',
        ],
        [
          'How does index advice work without risking production?',
          'Inspect growth and interval stats, enable missing coverage, explain a query, send a finding with evidence to an Agent, or trigger a Workflow on a database finding. On direct PostgreSQL 16+ connections with the hypopg extension installed, Happier tests hypothetical single-column B-tree indexes in memory for qualifying SELECT * statements with an integer filter or sort column, without touching disk. When the planner would use an index and its estimated cost at least halves, Happier shows the before and after planner costs and can brief your agent to write a migration you review.',
        ],
        [
          'How does my Account encryption mode affect database results?',
          'Happier Home can relay results from your Machine. With end-to-end encryption, Home cannot read those results. Plain Accounts use server-readable transport. Pending approval cards follow your Account encryption mode too.',
        ],
        [
          'How do backups and Restore Drills work?',
          'Happier uses restic to stream encrypted snapshots to S3-compatible storage (R2, B2, Wasabi, Hetzner Object Storage, MinIO), SFTP, another Happier Machine, or local disk. Restores always take an automatic safety backup first, and Restore Drills test your snapshots on a schedule in an isolated Environment.',
        ],
        [
          'Does Happier include point-in-time recovery (PITR) or HA database replication?',
          'No, PITR/WAL archival, automatic major-version upgrades, and multi-node HA replication are not part of 0.3. Self-hosted databases run on one server with verified snapshot backups and Database Move.',
        ],
        [
          'Does Happier run schema migrations automatically?',
          'No. Instead of a built-in DDL migration runner, Workbench hands findings and index recommendations to your coding agent so it writes a reviewable migration using your repository’s own ORM or migration tool.',
        ],
        [
          'How do I get started with Databases &amp; Database Workbench?',
          'Connect a local worktree, deployed server, or managed database directly in Happier. Join the 0.3 Alpha for access and #0-3-alpha on Discord.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/extras/database-workbench',
    title: 'Own your data, tune your queries, and prove every restore',
    text: 'Join the 0.3 alpha for early access to Database Workbench, HypoPG index insights, restic backups, and #0-3-alpha on Discord.',
    gaTitle: 'Own your data, tune your queries, and prove every restore',
    gaText: 'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis on your own servers, open PostgreSQL, MySQL, MariaDB and SQLite in Database Workbench, tune queries with HypoPG index insights, and keep verified restic backups.',
  },
};
