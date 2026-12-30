// Databases: look into your databases, ask them, change them, and get them back, with agents inside the rules you set. A live scene
// opens each chapter (../scenes/databases, all of them reading one small bakery's orders); the real screenshots, details and facts
// follow it.
import * as wheel from '../scenes/databases/wheel.js';
import * as bags from '../scenes/databases/bags.js';
import * as board from '../scenes/databases/board.js';
import * as cork from '../scenes/databases/cork.js';
import * as counter from '../scenes/databases/counter.js';
import * as crowd from '../scenes/databases/crowd.js';
import * as engines from '../scenes/databases/engines.js';
import * as parrots from '../scenes/databases/parrots.js';
import * as present from '../scenes/databases/present.js';
import * as start from '../scenes/databases/start.js';
import * as toaster from '../scenes/databases/toaster.js';
import * as wipe from '../scenes/databases/wipe.js';
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';
import { FINDING } from '../scenes/databases/finding.js';
import { BACKUPS as STORAGE, DATABASES, DATA_SOURCES, wallOf } from '../engines/works-with.js';

const BROWSE_GRID = { r11: 'databases/browse-grid', size: [2880, 1880], density: 2.6 };
const BROWSE_PHONE = { r11: 'databases/browse-phone', size: [780, 1688] };
const INSIGHTS_ACTIVITY = { r11: 'databases/insights-activity', size: [2880, 1880] };
const REQUEST_QUERIES = { r11: 'databases/request-queries', size: [1384, 756] };
const TELEMETRY_HEALTH = { r11: 'databases/telemetry-health', size: [2880, 2080] };
const DEPLOY_POOLER = { r11: 'databases/deploy-pooler', size: [2882, 1880] };
const CONNECT_APP = { r11: 'servers/connect-app', size: [1118, 852] };
const DB_MISSED = { r11: 'databases/database-missed', size: [2882, 1880] };
const WB_OVERVIEW = { r11: 'databases/workbench-overview', size: [2880, 1800], crop: [0, 0, 2880, 1800] };
const WB_ACCESS = { real: 'database-access', size: [786, 1704], crop: [0, 1272, 786, 432] };
/** The whole "Connect to an app" window, and the Backups part of a database's own page. Pictures show the example shop's names, never a test's:
 *  workbench-overview, request-queries and servers/connect-app are copies of older captures with those names in their place. */
const CONNECT = [0, 0, 1118, 852], BACKUPS = [1372, 388, 1360, 1056];
const BACKUPS_ALT = 'Backups of a database: where they go, every day at 03:00, how many are kept, the last restore check, and a missed backup with Back up now.';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** One half of the backup details: words, points and, when it has them, the places a copy can go. */
const half = (id, title, text, points, marks = []) => `<article id="${id}"><h3>${title}</h3><p>${text}</p><ul class="ed-spot__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul>${marks.length ? `<ul class="ed-spot__marks">${marks.map((m) => `<li><canvas data-mark="${m.mark}" data-size="22" aria-hidden="true"></canvas><span>${esc(m.name)}</span></li>`).join('')}</ul>` : ''}</article>`;

/* ── Living Diagram: Private by Default (#topology) ────────────────────────────────────────────────────────────────────── */
const topology = {
  title: 'Private by default',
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
      shot: { ...DEPLOY_POOLER, crop: [882, 950, 1118, 750], mcrop: [882, 950, 1118, 750], alt: 'Adding a PostgreSQL database: Add PgBouncer is on, and the postgres-data volume keeps the data. Review comes next.' },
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
      shot: { ...CONNECT_APP, crop: CONNECT, mcrop: CONNECT, alt: 'Connect to an app: the app’s Environment gets this database’s address as a variable, here REPORTS_DATABASE_URL, on its next deploy.' },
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
      shot: { ...CONNECT_APP, crop: CONNECT, mcrop: CONNECT, alt: 'Choosing which app may reach this database, and the name of the variable that carries its private address.' },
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
      shot: { ...WB_ACCESS, mcrop: [0, 1272, 786, 432], alt: 'Database access on a phone: you can edit rows, every change is reviewed before it’s applied, and Agents are set to Read and write (asks first).' },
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
      shot: { ...DB_MISSED, crop: BACKUPS, mcrop: BACKUPS, alt: BACKUPS_ALT },
      cap: 'Encrypted snapshots verified and restore-drilled automatically.',
    },
  ],
};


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

export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes', 'shared-access'],

  hero: {
    layout: 'center',
    title: 'Ask your database.<br>Watch the rows answer.',
    lede: 'One database client for dev, production and managed databases, beside the agents that work with them. They look things up, you decide what may change.',
    scene: bags.html,
    mount: bags.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Every database you have.<br>One place to open it.',
      lede: 'From your laptop, your own servers, Neon, Supabase or Railway, in one Workbench on desktop, web, iOS and Android.',
      groups: [
        { label: 'Built-in engines and managed providers', items: wallOf([...DATABASES, ...DATA_SOURCES.slice(0, 2)]) },
        { label: 'More engines from plugins', items: [...wallOf(DATA_SOURCES.slice(2)), { icon: 'apps', label: 'Engine plugins' }] },
        { label: 'Private networks and backup storage', items: [{ mark: 'docker', label: 'Docker' }, { mark: 'tailscale', label: 'Tailscale' }, { mark: 'cloudflare', label: 'Cloudflare R2' }, { mark: 'hetzner', label: 'Hetzner' }] },
      ],
    },

    {
      type: 'custom',
      id: 'relations',
      title: 'Pull one row.<br>See everything it touches.',
      lede: 'Browse tables, filter by type, and follow foreign keys from one table to the next. Pull any card.',
      html: cork.html,
      mount: cork.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'workbench',
      label: 'Database Workbench',
      items: [
        {
          id: 'workbench-overview',
          wide: true,
          title: 'Size, connections and the biggest tables at a glance.',
          text: 'Each database opens on its Overview: how big it is, who is connected and what they are doing, whether statement statistics are on, and its tables biggest first with rows, data and index sizes. Built-in support for PostgreSQL 14–18, MySQL 8.0/8.4, MariaDB, and SQLite (plus third-party engine plugins), right beside your coding Session.',
          points: [
            '<strong>Your databases, already listed.</strong> Find saved connections and linked Neon, Supabase or Railway databases by name in the command palette. Each linked result opens its exact Project Environment database.',
            '<strong>Dev servers shows databases from your worktrees</strong>, and Where Happier looked names the dotenv files it checked.',
            '<strong>Files and private connections.</strong> Open a .sqlite, .db or .sqlite3 file from any Files list in the read-only SQLite viewer, connect others privately from Saved Secrets, and share them with a Team from the Databases rail.',
          ],
          pic: { ...WB_OVERVIEW, narrow: { ...BROWSE_PHONE, crop: [0, 0, 780, 1128], alt: 'Database Workbench on a phone: the invoices table with its rows, a filter, New row and Export.' }, alt: 'Database Workbench on the Overview of a PostgreSQL database: 55.8 MB, 1 connection, statement statistics on, and 11 tables biggest first, led by webhook_events at 5.69 MB.' },
        },
        {
          id: 'browse',
          flip: false,
          title: 'Browse, filter and jump.',
          text: 'Fast keyset-paginated grid with type-aware filters, one-click foreign-key jumps, and full schema Structure inspection. No SSH tunnel to keep open, and no open port.',
          points: [
            '<strong>From machine to device.</strong> Rows and results go straight from your machine to your device, end-to-end encrypted when your Account uses encryption.',
            '<strong>Take the rows with you.</strong> Export a filtered table or a result as CSV or JSON.',
          ],
          pic: { ...BROWSE_GRID, crop: [644, 296, 2110, 792], narrow: { ...BROWSE_PHONE, crop: [0, 0, 780, 708], alt: 'The invoices table on a phone.' }, alt: 'Rows of the invoices table under typed columns: id, customer_id, subscription_id, number, status and currency.' },
        },
        {
          id: 'workbench-phone',
          flip: true,
          title: 'In your pocket too.',
          text: 'Open tables, SQL and Insights in your coding session’s side rail, or use the native iOS and Android Workbench to browse tables and Structure, run SQL and Explain in Console, request Stop on a long query, and recover cleanly if the database restarts.',
          pic: { ...BROWSE_PHONE, crop: [0, 0, 780, 1197], alt: 'Happier Database Workbench on a phone showing table rows and filters.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'agent-access-sim',
      title: 'The access they need.<br>Nothing more.',
      lede: 'Everybody can look. Your Home checks who may change something on every request, for people, agents and Bots alike.',
      html: counter.html + facts([
        ['Who can edit database rows', 'Off, project managers, everyone in the project, or chosen people: a person like Maya, a Team as it changes, or a group such as On-call.'],
        ['What an agent may do', 'None, read, or read and write, with your yes first or without. Never more than the person it works for, in every session and on any machine.'],
        ['Production, Staging, your laptop', 'Production can stay read-only for agents (writes return a typed refusal) and editable only by chosen Team editors. Staging can let agents write after you approve, and your laptop can let them run free: whoever runs a worktree can edit its database, and nobody else can reach it.'],
        ['Looking and changing', 'Reading is browsing rows and structure and explaining a slow query. Changing is editing rows, running SQL that changes data and canceling a running query. With a shared Link, Guests can read a database and its receipt history. Their writes stay refused.'],
      ]),
      mount: counter.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'read-only-login',
      title: 'A wheel of their own.<br>It just doesn’t&nbsp;steer.',
      lede: 'Share a database connection with your Team, and the database makes a login for them that can only read. Your own stays in your&nbsp;hands.',
      html: `${wheel.html}${facts([
        ['Made by the database', 'It reads the tables you can read, also the ones you add later. Whatever somebody types, the database refuses to change a row.'],
        ['On their own computer', 'They open it where they work, so their computer has to reach the database. What travels there is the reading login, never yours.'],
        ['Stop sharing turns it off', 'The login ends in the database itself. If the database can’t be reached at that moment, Happier says that it still works.'],
        ['Your own login? Only if you say so', 'You can hand over yours instead. The sheet says before what that means: they hold it, and it can do everything you can. <a href="/features/shared-access">Shared access</a>'],
      ])}`,
      mount: wheel.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'changes',
      title: 'Nothing changes<br>until you’ve seen it.',
      lede: 'Every edit is staged first, old value beside new. Then all of them apply together, or none does.',
      html: board.html + facts([
        ['Staged edits, old → new', 'Edit cells or rows, choose allowed values for enum columns, and review the exact before-and-after diff.'],
        ['One atomic transaction', 'Apply runs with conflict detection. If a row changed in the meantime, reload it or take your edit back.'],
        ['When the connection drops', 'If Apply can’t confirm the result, Review keeps your edits and offers to reload the table, so you can check before you try again.'],
        ['Long texts and JSON, too', 'Edit them in the row view, also when the table showed only the beginning.'],
      ]),
      mount: board.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'safe',
      title: 'DELETE FROM orders;<br>Production says no.',
      lede: 'Every database has its own rule for agents: no access, read only, ask first, or no approval. Send the worst query there is to each of them.',
      html: wipe.html,
      mount: wipe.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'index',
      title: 'Stop reading every row<br>to find four.',
      lede: 'With an index you call out the number, and the right ones answer. Test one before you build it.',
      html: crowd.html + facts([
        ['SQL Console', 'Schema-aware autocomplete, query history with Clear history for this target, and parameters that go in their own fields and are sent separately.'],
        ['EXPLAIN and EXPLAIN ANALYZE', 'Read-only plans that show what each step costs, before you run a query on data that counts.'],
        ['Saved queries', 'They preserve exact revisions and parameter defaults. Query owners and editors can verify a revision when they also have editor access to its database.'],
        ['Tell me when it gets slow again', 'Press the bell on a slow statement, and you hear about it if it slows down once more. ' + bellLink('How Tell me when works')],
      ]),
      mount: crowd.mount,
      bleed: true,
    },

    {
      type: 'loop',
      id: 'insights-loop',
      title: 'Find the slow query.<br>Prove the fix.',
      lede: 'See which queries are slow, test an index without touching production, and let an agent write the fix for you to review.',
      gateLabel: 'You review every migration',
      stops: [
        {
          id: 'observe',
          label: 'Observe real slow queries',
          icon: 'pulse',
          title: 'Observe real slow queries',
          text: 'See your slowest queries, full table scans, unused indexes, and repeated queries caught while you test locally.',
          html: FINDING.observe,
        },
        {
          id: 'hypopg',
          label: 'Test an index safely',
          icon: 'gauge',
          title: 'Test an index before you create it',
          text: 'On direct PostgreSQL 16+ connections with the hypopg extension, Happier asks the planner how a qualifying SELECT query would run with a single-column B-tree index, without building it. You see a suggestion when the planner would use it and estimated cost at least halves.',
          html: FINDING.test,
        },
        {
          id: 'brief',
          label: 'Investigate with an agent',
          icon: 'agent',
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }],
          title: 'Investigate from the finding',
          text: 'Click Ask for investigation to open an editable coding Session brief. The brief includes the selected finding and its baseline counts and timing, so the agent can check the same evidence.',
          html: FINDING.brief,
        },
        {
          id: 'review',
          label: 'Review the repair',
          icon: 'review',
          gateDefault: true,
          title: 'You review the repair or migration',
          text: 'Nothing changes your production schema or code without your approval. Review the agent’s diff or migration PR in your project’s own tool before applying it.',
          html: FINDING.review,
        },
        {
          id: 'verify',
          label: 'Verify in Stats',
          icon: 'check',
          title: 'The agent verifies the fix in Stats',
          text: 'After the approved repair runs, the agent reads Insights Stats and captured queries again through the same database Actions to confirm the query count and timing dropped.',
          html: FINDING.verify,
        },
        {
          id: 'automate',
          label: 'Watch for findings',
          icon: 'workflow',
          title: 'Start a workflow from a finding',
          text: 'Let a Workflow start by itself when a database finding is observed. In Runs you can see what started it and whether its steps finished.',
          html: FINDING.automate,
        },
      ],
    },

    {
      type: 'tabs',
      id: 'insights-ops',
      title: 'See what it’s doing,<br>wherever it runs.',
      lede: 'Locally and in production: everything you need to keep databases fast and healthy without bolting on a separate APM.',
      railLabel: 'Deep visibility views',
      items: [
        {
          id: 'activity',
          label: 'Live activity & locks',
          icon: 'pulse',
          title: 'See what is running, inspect lock waits, and stop what blocks',
          text: 'Watch running queries and lock waits on PostgreSQL (including which session is blocking the others, and a reviewed Cancel for people who can write, even while another read is blocked) and MySQL (InnoDB row locks and table metadata locks behind DDL). Activity refreshes only while open, at your chosen interval or manually, and pauses offline.',
          pic: { ...INSIGHTS_ACTIVITY, density: 2.9, crop: [612, 606, 2230, 578], mcrop: [612, 606, 1150, 578], alt: 'Database Workbench Insights Activity: a session idle in a transaction that blocks another, the waiting query, and its Cancel activity button.' },
          cap: 'Live activity, who blocks whom, and a reviewed PostgreSQL query Cancel.',
        },
        {
          id: 'local-n1',
          label: 'Local N+1 & trace capture',
          icon: 'capture',
          title: 'Local N+1 &amp; trace capture',
          text: 'Turn on capture for a worktree and every dev request comes with the PostgreSQL queries it ran. Repeated queries are flagged as suspected N+1, duplicate work or a repeated query, with the code that called them, ready to hand to an agent via Investigate and verify in Stats. <a href="/features/telemetry">More in Telemetry</a>.',
          pic: { ...REQUEST_QUERIES, crop: [0, 0, 1384, 756], alt: 'One GET /checkout request with its 12 queries: the select on orders by customer_id takes 94% of the request.' },
          cap: 'Twelve queries where one would do, and where they come from.',
        },
        {
          id: 'tables-indexes',
          label: 'Tables paging & Statements',
          icon: 'database',
          title: 'Page large schemas, find bloated tables, and inspect Statements',
          text: 'Tables pages across thousands of tables (size-ordered across pages on PostgreSQL) with row estimates, dead rows, vacuum recency, scan ratios and index scan counts, beside Statements from pg_stat_statements or MySQL performance_schema. Few scans is evidence to look at, not a reason to drop, and Happier says so.',
          pic: { ...TELEMETRY_HEALTH, density: 2.3, crop: [524, 616, 1730, 864], alt: 'Insights, Tables and indexes: tables biggest first with rows and size, led by webhook_events at 5.69 MB.' },
          cap: 'Paginated table health, dead rows, vacuum history and index scans.',
        },
        {
          id: 'size-move',
          label: 'Database size & Database Move',
          icon: 'database',
          title: 'Database size &amp; Database Move',
          text: 'Track engine-reported database size directly on Environments even with Workbench turned off, and split inline Compose databases into standalone Environments.',
          pic: { ...DB_MISSED, crop: BACKUPS, alt: BACKUPS_ALT },
          cap: 'Engine-reported size tracking and missed-backup visibility on Environments.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'data-views',
      title: 'One number.<br>The same everywhere.',
      lede: 'Save a query, and share the number instead of the database.',
      html: `${parrots.html}<article id="saved-queries">${facts([
        ['Saved queries your team can share', 'Keep the queries you run often, with values like a start date left open.'],
        ['Mark one Verified', 'Your boards, reports and agents read that exact version. An edit is a draft until someone checks it. <a href="/use-cases/one-trusted-number">Why three people get three numbers</a>'],
        ['On every board', '<a href="/features/data-views">One number everyone can trust →</a>'],
      ])}</article>`,
      bleed: true,
      mount: parrots.mount,
    },

    {
      type: 'custom',
      id: 'backups',
      title: 'What you lose<br>comes back up.',
      lede: 'Every night a full copy, encrypted before it leaves. When something goes wrong, you pick the copy and Happier brings it back in six steps.',
      html: toaster.html,
      mount: toaster.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'backups-drills',
      title: 'Kept where you want.<br>Proven to come back.',
      lede: 'Verified backups, restore drills and Database Move.',
      html: `<div class="bd">${half('restic-backups', 'Backups you can store anywhere and verify automatically', 'Encrypted restic streams logical dumps for PostgreSQL, MySQL and MariaDB, plus stop-during-copy volume backups, to S3-compatible storage (Cloudflare R2, Backblaze B2, Wasabi, Hetzner Object Storage, MinIO), SFTP, another of your Happier Machines, or local disk, with manifest read-back verification and explicit retention pruning.', [
        '<strong>Clear engine coverage.</strong> Logical backups for PostgreSQL (with two-phase restore) and MySQL or MariaDB (restored into a new private database), plus volume backups for anything else, such as SQLite, MongoDB or Redis data.',
        '<strong>Another Machine as backup target.</strong> Ship encrypted snapshots straight to a second server you already own, with no extra cloud bill.',
        '<strong>Missed-backup alerts.</strong> Detect failed or missed schedules immediately and route alerts to Inbox, Slack, Discord, Telegram, or ntfy.',
      ], STORAGE)}${half('restore-drills', 'Prove your backups restore, and move databases to bigger hardware', 'Every restore runs in two phases: an automatic safety backup first, then writer stop, staged restore, integrity check, swap, and health verification. Schedule automated Restore Drills into an isolated Environment, or run Database Move to split an inline Compose database onto its own Environment without manual pg_dump gymnastics.', [
        '<strong>Never restores a guessed “latest”.</strong> Always pick the exact verified snapshot; an automatic safety backup protects current data before any swap.',
        '<strong>Automated Restore Drills.</strong> Run scheduled restore tests into a temporary Environment so you know your backups work before an outage hits.',
        '<strong>Data-safe Database Move.</strong> Seal destination credentials, stop writers, snapshot, verify, restore, run integrity checks, and cut over cleanly.',
      ])}</div>`,
    },

    {
      type: 'custom',
      id: 'backup-vault',
      title: 'We keep it for you.<br>We can’t look inside.',
      lede: 'Backup Vault holds your backups away from your server, packed so that only your recovery phrase opens them. When the server is lost, they move into a new&nbsp;one.',
      html: `${present.html}${facts([
        ['What comes back', 'The databases and volumes you chose for an Environment, as they were when the last backup was made.'],
        ['What doesn’t', 'Whatever was written after that. Your code comes from its repository, and a list tells you what isn’t backed up at all. <a href="/use-cases/prototype-to-product">From an afternoon’s idea to the first paying customer</a>'],
        ['On the new server', 'Sign in to the same Account there, enter your phrase once in its terminal, choose the backup and restore it.'],
        ['One thing to look after', 'Backups are encrypted on your own computer before they leave. If you lose the phrase and the computer that made them, nobody can restore them. <a href="/plans#addons">Backup Vault in Plans</a>'],
      ])}`,
      mount: present.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'deploy-connect',
      title: 'Start one here.<br>Only your apps can reach it.',
      lede: 'Deploy a database on your own server or link a managed one, then connect it to your app over a private path.',
      html: start.html,
      mount: start.mount,
    },

    {
      type: 'diagram',
      id: 'topology',
      title: 'Private by default.',
      lede: 'From a local worktree to production servers, your databases stay off the public internet while apps, teammates, and agents reach them safely.',
      model: topology,
    },

    {
      type: 'seat',
      id: 'e2ee',
      title: 'Your rows stay yours.',
      lede: 'Database results follow your Account encryption mode. Your Machine reads the database. Home relays results when needed. End-to-end encrypted Accounts keep the contents unreadable to Home. Plain Accounts use server-readable transport.',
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
      type: 'custom',
      id: 'engines',
      title: 'Every engine, and what you can do with it.',
      lede: 'One client for your dev, production and managed databases. PostgreSQL (14–18), MySQL (8.0 and 8.4), MariaDB, and SQLite are built in, and plugins can add more engines.',
      html: engines.html,
      mount: engines.mount,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Databases.',
      lede: 'Deploy, connect across servers, tune queries, and prove every backup restores. Pick one to jump to how it works.',
      items: [
        { icon: 'server', href: '#deploy-connect', title: 'Deploy databases on your own servers', text: 'PostgreSQL 17 (+ PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0, and Redis 7 in one reviewed click.' },
        { icon: 'cloud', href: '#deploy-connect', title: 'Managed Neon, Supabase &amp; Railway', text: 'Link Neon or Supabase (PostgreSQL with PR preview branches and pooled + direct URLs), or Railway (PostgreSQL and MySQL).' },
        { icon: 'key', href: '#deploy-connect', title: 'Connect apps with zero plaintext secrets', text: 'Inject DATABASE_URL and DIRECT_URL via Saved Secret references, agents never see raw passwords.' },
        { icon: 'branch', href: '#topology', title: 'Private server-to-server networking', text: 'Reach databases on another server over Tailscale (private IP only) or Happier Iroh forwarding.' },
        { icon: 'database', href: '#workbench', title: 'One Database Workbench', text: 'Browse tables, follow foreign keys, filter by type, and inspect Structure for PostgreSQL 14–18, MySQL 8.0/8.4, MariaDB, and SQLite. Rows travel under your Account’s encryption mode.' },
        { icon: 'terminal', href: '#index', title: 'SQL Console on desktop, web, iOS &amp; Android', text: 'Autocomplete, separate typed parameters, read-only EXPLAIN / EXPLAIN ANALYZE, query Stop, and native iOS and Android Console support. On restricted Supabase reads, Stop ends the wait and the query may keep running.' },
        { icon: 'review', href: '#changes', title: 'Transactional staged edits', text: 'Review old → new cell and row diffs before applying in one transaction with conflict protection. If Apply can’t confirm the result, reload the table to check the data.' },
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
      type: 'extras',
      id: 'everything-else',
      title: 'Small things for every day.',
      lede: 'Everyday utilities for developers and operators.',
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
      title: 'For the people who read the schema first.',
      lede: 'What works with which database, and how to extend it.',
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
      title: 'Questions about Databases',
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
          'Can Happier read what is in my Backup Vault?',
          'No. Your computer encrypts each backup before it uploads it, and only your recovery phrase, or the computer that made the backups, can open them. The app reminds you to save the phrase until you say you have. If you lose both, nobody can restore those backups, and neither can we.',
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
    title: 'Your data.<br>Open to you, closed to accidents.',
    text: 'Own your data, tune your queries, and prove every restore. Join the 0.3 alpha for early access to Database Workbench, HypoPG index insights, restic backups, and #0-3-alpha on Discord.',
    gaTitle: 'Your data.<br>Open to you, closed to accidents.',
    gaText: 'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis on your own servers, open PostgreSQL, MySQL, MariaDB and SQLite in Database Workbench, tune queries with HypoPG index insights, and keep verified restic backups.',
  },
};
