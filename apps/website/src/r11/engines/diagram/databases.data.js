// Databases (Database Workbench), as a living diagram (R10-ROLLOUT-3). Research: lanes/features-c-ship-operate.md § 4.
// Truth notes: Workbench finds worktree databases and opens Environment databases; Insights reads statement statistics and,
// with request capture on a dev server, likely N+1 findings; a finding goes to an Agent with its evidence or triggers an
// Automation; Agent access per database is none, read, or read and write, and agent changes ask first unless allowed; people
// stage edits, inserts and deletes and apply them together after review. Lab frames: database-workbench (★ variants; the Ask an
// agent and Automations scenes were drawn pending owner decision B), logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/databases/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });

// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'journey',
  title: 'Look inside the database, then hand the evidence to your&nbsp;agent.',
  lede: 'Database Workbench opens the database behind your app, from a worktree or a live Environment. A slow query or a likely N+1 reaches an agent with the proof attached, and every change goes through the review you chose.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'From a slow request to a reviewed change',
    note: 'Five steps, about thirty seconds. Pick a step, or choose what an agent may change on its own.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'When an agent changes billing_dev',
    actors: {
      app: { fig: 'icon:server', size: 54, sizeN: 32, at: [110, 135], atN: [45, 215], label: 'GET /invoices/:id', labelN: 'billing-api', sub: 'billing-api, dev server', subN: 'dev server' },
      db: { fig: 'icon:database', size: 60, sizeN: 36, at: [110, 470], atN: [45, 420], label: 'billing_dev', sub: 'PostgreSQL 16.4', subN: 'PostgreSQL' },
      insights: { fig: 'icon:gauge', size: 70, sizeN: 40, at: [380, 300], atN: [170, 215], label: 'Insights', sub: 'from request capture', subN: 'capture' },
      auto: { fig: 'icon:workflow', size: 52, sizeN: 30, at: [630, 92], atN: [170, 55], label: 'Fix new N+1 findings', labelN: 'Automation', sub: 'Automation', subN: 'N+1' },
      agent: { fig: 'mark:claude', size: 64, sizeN: 38, at: [660, 335], atN: [300, 330], label: 'Claude Code', sub: 'a session in billing-api', subN: 'billing-api' },
      you: { fig: 'person:you@happier', size: 60, sizeN: 34, at: [905, 130], atN: [300, 55], label: 'You', sub: 'Inbox' },
      review: { fig: 'icon:review', size: 52, sizeN: 30, at: [905, 500], atN: [190, 475], label: 'Review', sub: 'staged changes', subN: 'staged', from: 4 },
    },
    links: {
      la: { a: 'app', b: 'insights', bend: -0.05 },
      ld: { a: 'db', b: 'insights', bend: 0.05 },
      lia: { a: 'insights', b: 'auto', bend: -0.06 },
      lag: { a: 'auto', b: 'agent', bend: 0.05 },
      lay: { a: 'auto', b: 'you' },
      lya: { a: 'you', b: 'agent', bend: 0.1 },
      lfix: { a: 'agent', b: 'app', bend: 0.25, bendN: -0.18 },
      lchg: { a: 'agent', b: 'db', bend: -0.25, bendN: -0.05 },
      lyr: { a: 'you', b: 'review', bend: -0.08, bendN: -0.04 },
      lrev: { a: 'review', b: 'db', bend: -0.06 },
    },
    steps: [
      { id: 'spot', label: 'Spot', icon: 'search', title: 'Insights spots the slow request',
        say: 'Request capture on the dev server shows GET /invoices/:id running the invoice-lines query 24 times a request. Insights marks it a likely N+1, with the code that calls it.',
        focus: ['app', 'db', 'insights'],
        flows: [{ link: 'la', dir: 1, kind: 'evidence', at: 0.2, label: 'GET /invoices/:id', labelN: '' }, { link: 'ld', dir: 1, kind: 'evidence', at: 0.9, label: '24 queries a request', labelN: '24 queries' }],
        states: [{ at: 2.0, actor: 'insights', set: { chip: '1 likely N+1', chipN: 'N+1' } }],
        shot: { lab: 'databases/dbAgent-handoff', size: [2880, 1880], crop: '2110,190,760,620', alt: 'Likely N+1 in GET /invoices/:id: each request loads invoice lines one at a time, 24 queries where 1 would do, 74 ms of 214, called from app/invoices/[id]/page.tsx line 41.' },
        cap: 'The finding: the statement, the count, and where it is called.' },
      { id: 'handover', label: 'Hand over', icon: 'workflow', title: 'A finding starts the work',
        say: 'The Automation you set for new N+1 findings starts a session with the evidence attached, and your Inbox says so. Prefer to start it yourself? Click Ask for investigation on the finding and the coding Session opens automatically.',
        focus: ['insights', 'auto', 'agent', 'you'],
        flows: [
          { link: 'lia', dir: 1, kind: 'alert', at: 0.2, label: 'new finding' },
          { link: 'lag', dir: 1, kind: 'job', at: 1.4, label: 'starts a session', side: -1 },
          { link: 'lay', dir: 1, kind: 'talk', at: 2.2 },
        ],
        states: [
          { at: 0.9, actor: 'auto', set: { chip: 'Fired' } },
          { at: 2.3, actor: 'agent', set: { chip: 'Working' } },
          { at: 3.0, actor: 'you', set: { chip: 'Notified' } },
        ],
        shot: { lab: 'databases/dbAuto-fired', size: [2880, 1880], crop: '1030,300,1600,540', alt: 'Inbox: new likely N+1 in GET /reports/:id, “Fix new N+1 findings” started a session; Claude wants to apply one change to billing_dev; a slow statement on billing-db.' },
        cap: 'Your Inbox: what started, and what is waiting.' },
      { id: 'fix', label: 'Fix', icon: 'agent', title: 'It fixes the code and verifies in Stats',
        say: 'Claude loads the invoice lines in one query, then reads captured queries and Insights Stats again through the same database Actions: one query per request, 92 ms instead of 214.',
        focus: ['agent', 'app', 'db', 'insights'],
        flows: [
          { link: 'lfix', dir: 1, kind: 'fix', at: 0.3 },
          { link: 'lchg', dir: 1, kind: 'probe', at: 1.5, label: 'read only', shift: 0.25 },
          { link: 'la', dir: 1, kind: 'ok', at: 2.6 },
        ],
        states: [
          { at: 0, actor: 'you', set: { chip: '' } },
          { at: 1.4, actor: 'app', set: { chip: '92 ms', tone: 'ok' } },
          { at: 3.2, actor: 'insights', set: { chip: 'Clear', tone: '' } },
        ],
        shot: { lab: 'databases/dbAgent-transcript', size: [2880, 1880], crop: '1090,230,1460,960', alt: 'The agent edits two files, reads the captured statements (1 per request, was 24) and runs a read statement, then reports 92 ms instead of 214.' },
        cap: 'The fix, checked against the same evidence.' },
      { id: 'change', label: 'Change', icon: 'database', title: 'It adds the index, as you allowed',
        say: 'It also wants an index on invoices. Agents may read and write billing_dev and their changes are allowed there, so it applies it and records what it did.',
        focus: ['agent', 'db', 'you'],
        flows: [{ link: 'lchg', dir: 1, kind: 'fix', at: 0.3, label: 'add an index', shift: 0.2 }, { link: 'lya', dir: -1, kind: 'talk', at: 2.0, label: 'what it did' }],
        states: [{ at: 1.8, actor: 'db', set: { chip: 'Index added', chipN: 'Indexed', tone: 'ok' } }, { at: 3.0, actor: 'you', set: { chip: 'Read later' } }, { at: 3.0, actor: 'agent', set: { chip: 'Done' } }],
        shot: { lab: 'databases/dbAccess-sheet', size: [2880, 1880], crop: '1260,620,1130,820', alt: 'Access to billing-db: who can edit (Mara Kim, the Platform Team, Billing on-call), and agents set to none, read, or read and write.' },
        cap: 'Who can edit, and what agents may do, per database.',
        ask: {
          title: 'It asks before it changes the database',
          say: 'Agent changes ask first, as you set. Your Inbox shows “Claude wants to apply 1 change to billing_dev”, and the index is added after your Review.',
          flows: [
            { link: 'lya', dir: -1, kind: 'alert', at: 0.3, label: 'apply 1 change?', side: -1, shift: 0.05 },
            { link: 'lya', dir: 1, kind: 'ok', at: 1.9 },
            { link: 'lchg', dir: 1, kind: 'fix', at: 2.8, dur: 1.3 },
          ],
          states: [
            { at: 1.2, actor: 'you', set: { chip: 'Review', tone: 'need' } }, { at: 2.3, actor: 'you', set: { chip: 'Allowed', tone: '' } },
            { at: 4.1, actor: 'db', set: { chip: 'Index added', chipN: 'Indexed', tone: 'ok' } }, { at: 4.1, actor: 'agent', set: { chip: 'Done' } },
          ],
          shot: { lab: 'databases/dbAccess-sheet', size: [2880, 1880], crop: '1260,1190,1130,380', alt: 'Agents can browse tables, read rows and run statements that change nothing; agent changes ask first when agents can write.' },
          cap: '“Agent changes: Ask first” is your setting.',
        } },
      { id: 'rows', label: 'Rows', icon: 'review', title: 'A wrong row, fixed with a review',
        say: 'When invoices are wrong, someone on Billing on-call stages the corrections in the grid. The five changes are read old against new and applied together, or not at all.',
        focus: ['you', 'review', 'db'],
        flows: [{ link: 'lyr', dir: 1, kind: 'job', at: 0.2, label: 'five edits' }, { link: 'lrev', dir: 1, kind: 'fix', at: 1.8, label: 'applied together', shift: -0.2 }],
        states: [{ at: 0, actor: 'you', set: { chip: '' } }, { at: 1.0, actor: 'review', set: { chip: '5 changes' } }, { at: 3.0, actor: 'db', set: { chip: 'Applied', tone: 'ok' } }],
        shot: { lab: 'databases/dbEdit-review', size: [2880, 1880], crop: '1150,200,1320,1100', alt: 'Review 5 changes to invoices on billing_dev: a status from open to paid, a memo, an amount, a new row and a deleted one, applied together or not at all.' },
        cap: 'Old against new, applied together.' },
    ],
  },
  recap: 'In one breath: Workbench opens the database behind your app and Insights finds what is slow. <span>A finding reaches an agent with its proof, the fix is checked against the same evidence, and every change goes through the review you chose.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One slow page, start to finish',
    title: '/invoices, from 214 ms to 92',
    note: 'The invoices and the people are made up. Every screen is the app’s own design.',
    beats: [
      { time: '14:02', station: 'Spot', title: 'The invoice page feels slow.',
        line: 'Request capture on the dev server counts 24 queries for every request to GET /invoices/:id. Insights calls it a likely N+1 and points at the line.',
        desk: wide('dbAgent-handoff', [1030, 40, 410, 520], [1070, 240, 345, 90], '24 queries a request'), phone: null },
      { time: '15:20', station: 'Hand over', title: 'An Automation hands it over.',
        line: 'The Automation for new N+1 findings opens a session with the evidence attached. Your Inbox shows it started.',
        desk: wide('dbAuto-fired', [510, 60, 800, 300], [520, 160, 785, 95], 'Started on its own'), phone: null },
      { time: '15:24', station: 'Fix', title: 'The fix, checked the same way.',
        line: 'Claude loads the lines in one query, reads the captured statements again and runs a read-only check. 92 ms instead of 214.',
        desk: wide('dbAgent-transcript', [545, 115, 730, 480], [550, 545, 625, 40], '92 ms instead of 214'), phone: null },
      { time: '16:05', station: 'Rows', title: 'And when a row is wrong.',
        line: 'Billing on-call stages five corrections to invoices and applies them together, after reading each one old against new.',
        desk: wide('dbEdit-review', [575, 100, 660, 670], [605, 220, 615, 70], 'Old against new'), phone: null },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Which database, and what agents may do with it.',
    lead: 'where',
    questions: [
      { key: 'where', q: 'Which database?', fact: 'Database', options: [
        { id: 'wt', label: 'My worktree’s', value: 'From Dev servers', icon: 'folder', name: 'billing_dev', state: 'Found on its own', line: 'PostgreSQL 14–18 on MacBook Pro, from Dev servers' },
        { id: 'own', label: 'Production, on my server', value: 'From the Environment', icon: 'server', name: 'billing-db', state: 'Production', line: 'PostgreSQL or MySQL beside billing-api, with backups and restore' },
        { id: 'managed', label: 'Neon or Supabase', value: 'Linked to the Environment', icon: 'cloud', name: 'Neon', state: 'Linked', line: 'opened through the Environment’s database' },
        { id: 'railway', label: 'Railway', value: 'Railway data', icon: 'cloud', name: 'Railway data', state: 'Configured', line: 'PostgreSQL or MySQL with guided read-only login and recovery' },
        { id: 'sqlite', label: 'A SQLite file', value: 'From worktree Files', icon: 'file', name: 'analytics.db', state: 'Read only', line: 'open .sqlite, .db or .sqlite3 read-only in Workbench, or connect locally' },
      ] },
      { key: 'access', q: 'What may agents do?', fact: 'Agents', options: [
        { id: 'read', label: 'Read', value: 'Read', icon: 'search', say: 'Agents browse tables, read rows, run read-only SQL and check Stats; writes return a typed refusal.' },
        { id: 'rw', label: 'Read and write', value: 'Read and write', icon: 'database', say: 'Agents may also change data, under the rule below.' },
        { id: 'none', label: 'None', value: 'No access', icon: 'lock', say: 'Agents do not open this database at all.' },
      ] },
      { key: 'changes', q: 'When an agent changes it', fact: 'Changes', options: [
        { id: 'auto', label: 'On its own', value: 'Allowed', icon: 'agent', mode: 'auto', say: 'It applies the change and records what it did.' },
        { id: 'ask', label: 'Ask me first', value: 'Ask first', icon: 'bell', mode: 'ask', say: 'The change waits in your Inbox until you review it.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your database', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in Database Workbench',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Open it', items: [
        { t: 'Found for you', d: 'Worktree databases appear on their own, open .sqlite/.db/.sqlite3 files read-only from Files, or connect by hand.', icon: 'folder', lights: ['db'] },
        { t: 'Behind every Environment', d: 'Open PostgreSQL 14–18 or MySQL 8.0/8.4 behind a preview, staging or production Environment.', icon: 'server', lights: ['db'] },
        { t: 'Managed databases', d: 'Neon and Supabase through the Environment, and Railway data services with read-only login recovery.', icon: 'cloud', lights: ['db'] },
        { t: 'A database per preview', d: 'An eligible PR preview gets its own, including a PostgreSQL copy.', icon: 'branch', lights: ['db'] },
      ] },
      { title: 'Look inside', proof: { pic: { lab: 'databases/dbInsights-statements', size: [2880, 1880], crop: '1330,110,1500,1250', alt: 'Insights for billing-db: 1.4M calls, 1.8 ms mean, one statement marked slow at 41.2 ms, was 6.0 ms.' } }, items: [
        { t: 'Browse and follow', d: 'Schemas, tables, rows and structure, with foreign keys one press away on desktop, web, iOS and Android.', icon: 'search', lights: ['db'] },
        { t: 'Console', d: 'Run SQL, Explain and Stop, with per-device history on desktop, web, iOS and Android.', icon: 'terminal', lights: ['db'] },
        { t: 'Insights', d: 'Paginated Tables, Statements, Activity lock waits (PostgreSQL and MySQL) and PostgreSQL Cancel.', icon: 'gauge', lights: ['insights', 'db'] },
        { t: 'Likely N+1', d: 'Spotted in request capture on your dev server, with where it is called.', icon: 'pulse', lights: ['app', 'insights'] },
      ] },
      { title: 'Hand it over', items: [
        { t: 'Investigate and verify', d: 'A finding opens a coding Session with its proof, and the agent verifies the repair in Stats.', icon: 'agent', lights: ['insights', 'agent'] },
        { t: 'Trigger an Automation', d: 'Let a finding start the work you already set up.', icon: 'workflow', lights: ['insights', 'auto', 'agent'] },
        { t: 'Agent access & parity', d: 'Every UI database action is an Action; set None, Read (typed write refusal), or Read and write per database.', icon: 'lock', lights: ['agent', 'db'] },
      ] },
      { title: 'Change it safely', items: [
        { t: 'Staged changes', d: 'Edits, inserts and deletes reviewed together, with write conflicts shown.', icon: 'review', lights: ['review', 'db'] },
        { t: 'Team editors & Guest Link read', d: 'Pick who can edit; share a Link read-only with Guests and receipt history while writes stay refused.', icon: 'team', lights: ['you', 'review'] },
        { t: 'Backup and restore', d: 'Logical restic backups for PostgreSQL, MySQL and MariaDB plus volume backups, from the Environment.', icon: 'clock', lights: ['db'] },
      ] },
    ],
  },
  works: {
    title: 'Opens',
    lede: 'The database in your worktree and the ones behind your Environments.',
    center: 'db',
    items: [{ icon: 'database', label: 'PostgreSQL 14–18' }, { icon: 'database', label: 'MySQL 8.0 / 8.4' }, { icon: 'file', label: 'SQLite' }, { icon: 'cloud', label: 'Neon & Supabase' }, { icon: 'cloud', label: 'Railway' }, { mark: 'claude', label: 'Your agents' }],
  },
  cta: {
    title: 'Open the database you have been guessing&nbsp;about.',
    text: 'Install Happier, open a Project’s Dev servers and choose Databases. The worktree database is already waiting.',
    gather: ['db', 'insights', 'agent', 'app', 'you'],
  },
};
export default D;
