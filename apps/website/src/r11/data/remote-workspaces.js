// Round 11 · Remote Workspaces v1. Copy: the locked Neon Copy Sheet r11/copy/remote-workspaces.md, verbatim.
// Zero Gemini CLI (always Antigravity), zero Without/With strips, zero span:6 2-column screenshot grids,
// zero personal data, zero fake monospace placeholder boxes, honest Linux SSH (glibc/musl) & Mutagen licence disclosures.
import { shot } from '../editorialRenderer.ts';
import { workerPoolHTML, mountWorkerPool } from '../engines/worker-pool.js';
import { pickerFigure } from '../engines/machine-picker.js';
import { PROVIDERS } from '../engines/machine-providers.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { btn as auiBtn, choices as auiChoices, notice as auiNotice } from '../engines/aui.js';

// Verified 2x WebP lab assets already in r11/assets/lab/
const PROJECT_OK = { lab: 'remote-workspaces/project-ok', size: [2880, 1880] };
const ADD_MENU = { lab: 'remote-workspaces/add-menu', size: [2880, 1880] };
const BROWSE_TREE = { lab: 'remote-workspaces/browse-tree', size: [2880, 1880] };
// Focused on the composer and its Where popover (source px, 2x frame).
const WHERE_COPY_OPEN = { lab: 'remote-workspaces/where-copyOpen', size: [2880, 1880], crop: [770, 725, 1440, 890] };
const BACK_REVIEW = { lab: 'remote-workspaces/back-review', size: [2880, 1880] };
const PROJECT_STOPPED_PHONE = { lab: 'remote-workspaces/project-stoppedp', size: [780, 1688] };
// Focused crops (source px, 2x frames); `mcrop` is the tighter crop phones use.
const BROWSE_DIALOG = { ...BROWSE_TREE, crop: [800, 160, 1280, 1155], mcrop: [800, 160, 820, 900] };
const PROJECT_PANE = { ...PROJECT_OK, crop: [720, 86, 1915, 1060], mcrop: [940, 230, 830, 900] };
// Phones keep the Where chip that opened the menu above the menu itself.
const WHERE_FOCUS = { ...WHERE_COPY_OPEN, mcrop: [1060, 845, 850, 760] };

// Round 11's own 2x WebP exports in r11/media/remote-workspaces/
const WHERE_SEND_COPY = { r11: 'remote-workspaces/where-sendCopy', size: [2880, 1880] };
const BACK_CONFLICT = { r11: 'remote-workspaces/back-conflict', size: [2880, 1880], crop: [580, 97, 1720, 1690], mcrop: [600, 97, 1200, 940] };
const PROJECT_OFFLINE = { r11: 'remote-workspaces/project-offline', size: [2880, 1880], crop: [920, 230, 1715, 1040], mcrop: [940, 240, 900, 620] };
// Cropped below the address line, to the host's actions.
const HOSTS_HOST = { r11: 'remote-workspaces/hosts-host', size: [2880, 1880], crop: [950, 345, 1670, 520], mcrop: [955, 350, 1000, 300] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* ── 4. #copy-back: the agent works on a copy; every changed line is reviewed before it reaches the server ──────────
   A two-machine flow (the remote server and the copy on your machine) lights up step by step beside the real
   Bring changes back sheet, cropped to the sheet itself. */
// Phones: the changed lines of refresh_test.go (mcrop) and, under them, the sheet's own Cancel / Apply footer (`foot`)
// at the same scale, since one rectangle cannot hold both at a readable size.
const BACK_SHEET = { ...BACK_REVIEW, crop: [582, 98, 1718, 1688], mcrop: [598, 330, 1020, 660], foot: { ...BACK_REVIEW, crop: [1280, 1630, 1020, 150] }, alt: 'Bring changes back: 6 files changed since 10:43, a line-by-line diff of refresh_test.go, and Apply 6 files.' };
// "Right on the server": the same composer and menu with In api-dev chosen (the chip reads api-dev, nothing is copied).
const WHERE_MENU = { lab: 'remote-workspaces/where-open', size: [2880, 1880], crop: WHERE_COPY_OPEN.crop, mcrop: WHERE_FOCUS.mcrop, alt: 'The composer Where menu with In api-dev chosen: the agent works in the workspace’s own files, and the chip reads api-dev.' };
const COPY_BACK_MODES = [
  {
    id: 'controller-copy',
    label: 'In a copy on your machine',
    flow: { from: 'api-dev', fromSub: 'Remote server', to: 'studio-mac', toSub: 'Your machine · copy' },
    steps: [
      { k: 'copy', label: 'Copy it over', icon: 'folder', title: 'Copy the folder to your machine', text: 'The remote folder, uncommitted edits included, is copied once to your machine. Ignored files stay behind, and you watch the progress (<code>140 of 320 MB</code>).' },
      { k: 'work', label: 'Agent works', icon: 'agent', title: 'The agent works on the copy', text: 'Claude Code, Codex, OpenCode or Antigravity edits the copy inside your machine’s sandbox. The server’s files are not touched while it works.' },
      { k: 'review', label: 'Review', icon: 'review', title: 'Review every changed line', text: 'Bring changes back lists each changed file with its diff (<code>6 files changed since 10:43</code>). If someone changed a file on the server meanwhile, you see both and pick one.' },
      { k: 'apply', label: 'Send back', icon: 'check', title: 'Apply what you reviewed', text: 'Apply sends the changed files back to the server (<code>Apply 6 files</code>). A file someone also changed on the server stays out unless you pick the copy’s version. Commits, Git hooks and settings stay in the copy, and archiving removes it.' },
    ],
    pic: BACK_SHEET,
    cap: 'Bring changes back: every changed file and line, reviewed before anything reaches the server.',
  },
  {
    id: 'in-workspace',
    label: 'Right on the server',
    flow: { from: 'api-dev', fromSub: 'Remote server · agent runs here', to: 'Your phone or laptop', toSub: 'Watching live' },
    steps: [
      { k: 'copy', label: 'Run on the server', icon: 'folder', title: 'Run where the code lives', text: 'Pick the workspace itself in the Where menu. Nothing is copied: a small helper starts on the server while the session or a panel is open.' },
      { k: 'work', label: 'Server tools', icon: 'agent', title: 'Use the server’s own tools', text: 'The agent uses the server’s compilers, GPUs, databases and installed dependencies directly.' },
      { k: 'review', label: 'Watch live', icon: 'review', title: 'Watch it live from anywhere', text: 'File edits, Git diffs and terminal output stream to your desktop or phone over the same encrypted connection.' },
      { k: 'apply', label: 'Nothing left', icon: 'check', title: 'Nothing left running', text: 'Close the session and its panels and the helper exits. No background service stays on the server.' },
    ],
    pic: WHERE_MENU,
    cap: 'The Where menu: run in the workspace itself, or on your machine in a copy.',
  },
];

const cbFlowHTML = (f) => `<div class="rw-cbf" aria-hidden="true">
  <span class="rw-cbf__node" data-n="from"><b>${esc(f.from)}</b><small>${esc(f.fromSub)}</small></span>
  <span class="rw-cbf__lane"><i class="rw-cbf__out"></i><i class="rw-cbf__in"></i><em data-cbf-say></em></span>
  <span class="rw-cbf__node" data-n="to"><b>${esc(f.to)}</b><small>${esc(f.toSub)}</small></span>
</div>`;
const CBF_SAY = {
  'controller-copy': { copy: 'Copying the folder →', work: 'Agent editing the copy', review: 'Reviewing 6 changed files', apply: '← Sending back 6 reviewed files' },
  'in-workspace': { copy: 'Nothing copied', work: 'Agent running on the server', review: 'Live edits, diffs and terminal →', apply: 'Helper exits' },
};

function copyBackHTML() {
  const tabs = COPY_BACK_MODES.map((m, i) => `
    <li role="presentation">
      <button type="button" class="ed-tabs__tab rw-cb__tab" role="tab" id="copy-back-t-${m.id}" aria-controls="copy-back-p-${m.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-cb-tab="${i}">
        <span>${esc(m.label)}</span>
      </button>
    </li>`).join('');

  const panels = COPY_BACK_MODES.map((m, i) => `
    <div class="rw-cb__panel" role="tabpanel" id="copy-back-p-${m.id}" aria-labelledby="copy-back-t-${m.id}" ${i === 0 ? 'data-on' : 'inert'} data-cb-panel="${i}" data-mode="${m.id}" data-cb-at="copy">
      ${stepRailHTML({ id: `cb-${m.id}`, label: m.label, panel: `cb-${m.id}-say`, stops: m.steps.map((st) => ({ id: st.k, label: st.label, icon: st.icon })) })}
      <div class="rw-cb__says" id="cb-${m.id}-say" role="tabpanel">${m.steps.map((st, idx) => `<div class="rw-cb__say"${idx === 0 ? ' data-on' : ''} data-cb-say="${st.k}"><h3>${st.title}</h3><p>${st.text}</p></div>`).join('')}</div>
      <figure class="rw-cb__visual">
        <div class="ed-plate rw-cb__plate" data-palette="glacier" data-disc="0.5,0.2,1">
          <canvas class="art" aria-hidden="true"></canvas>
          ${cbFlowHTML(m.flow)}
          <div class="rw-cb__pic" style="--nat-w:${m.pic.crop[2] / 2}">${shot(m.pic).html}</div>${
            m.pic.foot ? `<div class="rw-cb__pic rw-cb__foot only-narrow" style="--nat-w:${m.pic.foot.crop[2] / 2}">${shot({ ...m.pic.foot, alt: 'Cancel and Apply 6 files' }).html}</div>` : ''
          }
        </div>
        <figcaption class="ed-cap"><span>${esc(m.cap)}</span></figcaption>
      </figure>
    </div>`).join('');

  return `<div class="rw-cb" data-copy-back>
    <ol class="ed-tabs__rail rw-cb__rail" role="tablist" aria-label="Where the agent runs">${tabs}</ol>
    <div class="rw-cb__stage">${panels}</div>
  </div>`;
}

function mountCopyBack(sec) {
  const root = sec.querySelector('[data-copy-back]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-cb-tab]')];
  const panels = [...root.querySelectorAll('[data-cb-panel]')];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KS = ['copy', 'work', 'review', 'apply'];
  let cur = 0;
  let timer = 0;
  let auto = !reduce;

  // Each panel's rail (engines/step-rail.js) and its step text follow one state, the panel's current step.
  const rails = panels.map((p) => armStepRail(p.querySelector('[data-step-rail]'), { onPick: (i) => { auto = false; clearTimeout(timer); stage(p, KS[i]); } }));
  const stage = (p, k) => {
    p.dataset.cbAt = k;
    const i = KS.indexOf(k), r = rails[panels.indexOf(p)];
    r.select(i);
    r.walk(i);
    p.querySelectorAll('[data-cb-say]').forEach((el) => el.toggleAttribute('data-on', el.dataset.cbSay === k));
    const say = p.querySelector('[data-cbf-say]');
    if (say) say.textContent = CBF_SAY[p.dataset.mode][k];
  };
  const tick = () => {
    clearTimeout(timer);
    if (!auto) return;
    timer = setTimeout(() => {
      const p = panels[cur];
      stage(p, KS[(KS.indexOf(p.dataset.cbAt) + 1) % KS.length]);
      tick();
    }, 2600);
  };
  const go = (i, focus = false) => {
    cur = (i + tabs.length) % tabs.length;
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === cur)); t.tabIndex = k === cur ? 0 : -1; });
    panels.forEach((p, k) => { p.toggleAttribute('data-on', k === cur); p.inert = k !== cur; });
    stage(panels[cur], 'copy');
    if (focus) tabs[cur].focus({ preventScroll: true });
    tick();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => go(i));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); go(to, true); }
    });
  });
  panels.forEach((p) => stage(p, 'copy'));
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) tick(); else clearTimeout(timer); }, { threshold: 0.3 }).observe(root);
  }
}

/* ── #project-first: open a Project and work in it before any agent starts (docs organize/projects-and-worktrees "Work in
   the remote folder": Code (Files, Git, search) and Shell run before a session; New session then picks Where it runs).
   The Project header mirrors the app's (name · server via controller · branch, Overview / Code / Changes / Terminal, New). ── */
const PF_I = {
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h7l4 4v13h-11z"/><path d="M13.5 3.5v4h4"/></svg>',
  branch: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7" cy="6" r="2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="8" r="2"/><path d="M7 8v8M17 10c0 4-6 3-9.2 6.4"/></svg>',
};
const PF_STEPS = [
  ['Open the folder as a Project', 'A folder on your laptop, a Coder workspace or a Linux SSH server. No agent starts.'],
  ['Read and search the code', 'Files, previews, Git status and diffs, and ripgrep search across the checkout.'],
  ['Run commands in its Shell', 'A Terminal that opens in the Project folder, wherever that folder lives.'],
  ['Start a session when you need one', 'New session from the Project, with the agent in the folder itself or in a reviewed copy.'],
];
const pfRow = (ic, name, msg, when) => `<li class="aui-row"><span class="aui-row__g rw-pf__ic">${PF_I[ic]}</span><span class="aui-row__t"><b>${esc(name)}</b></span><span class="rw-pf__msg">${esc(msg)}</span><span class="aui-row__meta">${esc(when)}</span></li>`;
const projectFirstHTML = () => `<div class="rw-pf">
  <div class="rw-pf__flow ed-glass">
    <ol class="ed-steps">${PF_STEPS.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>
    <p class="rw-pf__more">More on <a href="/features/files">Files &amp; transfers</a>, <a href="/features/terminal">Terminal</a>, and <a href="/features/browser#local-services">Project Services</a>.</p>
  </div>
  <figure class="aui rw-pf__app" aria-label="The api Project on api-dev, reached through studio-mac, open on Code with no session running">
    <div class="rw-pf__bar">
      <span class="rw-pf__id"><b>api</b><small>api-dev · via studio-mac</small><small class="rw-pf__br">${PF_I.branch}main</small></span>
      <span class="ed-seg rw-pf__tabs" aria-hidden="true"><span>Overview</span><span data-on>Code</span><span>Changes</span><span>Terminal</span></span>
      <span class="aui-btn aui-btn--primary">New session</span>
    </div>
    <div class="aui-group">
      <ul class="aui-group__sheet">
        ${pfRow('folder', 'cmd', 'feat(api): add /v2/orders endpoint', '2 h')}
        ${pfRow('folder', 'internal', 'fix(auth): refresh tokens before they expire', '18 min')}
        ${pfRow('folder', 'migrations', 'feat(db): orders.v2 columns', '2 h')}
        ${pfRow('file', 'go.mod', 'chore: bump pgx to v5.7', '4 days')}
        ${pfRow('file', 'Makefile', 'chore: add make seed', 'last week')}
      </ul>
    </div>
    <div class="rw-pf__sh" aria-hidden="true"><span class="rw-pf__k">Terminal · api-dev:~/api</span><code>$ make test<br>ok   api/internal/auth   0.84s<br>ok   api/cmd/api         1.12s</code></div>
    <p class="rw-pf__foot"><i class="rw-pf__dot" aria-hidden="true"></i>No session running. Files, Git, search and the Terminal work anyway.</p>
  </figure>
</div>`;

/* ── #needs: what the remote needs and what happens when it can't (plan 2026-11-16-remote-workspaces F1/F7/F8, docs
   apps/remote-hosts "Use SSH folders in a Project": a small helper in ~/.happier while used; Windows or no helper build →
   Set up as machine; controller offline → last-loaded content and "Reached through <machine>, which is offline"). ── */
const NEEDS_NODES = [
  ['Your phone, laptop or browser', 'Where you read, review and steer'],
  ['studio-mac, your controller', 'An online Happier machine. Runs the agent’s runner and keeps your Git keys'],
  ['api-dev, the remote folder', 'Your files, plus a small helper only while you use them'],
];
const NEEDS_CASES = [
  { chip: 'live', label: 'Temporary helper only', title: 'Linux servers and Coder workspaces', text: 'The first time, Happier copies a 1.4 MB helper into ~/.happier on the server. It runs only while a panel, Terminal or session uses the folder. No persistent Happier daemon or sign-in lives there.' },
  { chip: 'needs', label: 'Set up as machine', title: 'Windows and other servers', text: 'There is no helper for them yet, so the folder chooser offers Set up as machine instead. The server then joins as a full Happier machine with sessions, Files and Terminal.' },
  { chip: '', label: 'Reached through studio-mac, which is offline', title: 'When your controller goes offline', text: 'The Project keeps what was already loaded on screen and names the machine to bring back. Bring it online and the folder works again; nothing on the server is touched.' },
];
const needsHTML = () => `<div class="rw-nd">
  <ol class="rw-nd__path ed-glass" aria-label="How a remote folder is reached">${NEEDS_NODES.map(([t, d], i) => `<li><span class="rw-nd__n tnum" aria-hidden="true">${i + 1}</span><b>${esc(t)}</b><small>${esc(d)}</small></li>`).join('')}</ol>
  <ul class="rw-nd__cases">${NEEDS_CASES.map((c) => `<li class="ed-glass"><span class="ed-chip${c.chip ? ` ed-chip--${c.chip}` : ''}"><i></i>${esc(c.label)}</span><b>${esc(c.title)}</b><span>${esc(c.text)}</span></li>`).join('')}</ul>
</div>`;

/* ── Sync modes (#sync-modes): add a matching target to a folder and choose Replica, Exact replica or Editable copy,
   with conflict review and the running operation's Pause and Stop. Shared .aui sheet (choice rows, notice, meter). ── */
const SYNC_MODES_HTML = `<div class="aui aui--sheet" role="img" aria-label="Sync api-server from dev-box-2 to this Mac: Editable copy is chosen over Replica and Exact replica, the sync is 62% done, two files changed on both sides wait for review, and the sync can be paused or stopped.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>api-server on this Mac</b><small>From dev-box-2 · syncing, 62%</small></div>
    ${auiChoices([
      { label: 'Replica', sub: 'Follows dev-box-2' },
      { label: 'Exact replica', sub: 'Replaces this folder to match' },
      { label: 'Editable copy', sub: 'Edits on both sides sync', on: true },
    ])}
    ${auiNotice({ tone: 'needs', title: '2 files changed on both sides', acts: auiBtn('Review') })}
    <div class="aui-acts">${auiBtn('Pause')}${auiBtn('Stop', 'danger')}</div>
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/machines/remote-workspaces',

  hero: {
    layout: 'center',
    title: 'Open the folder right where it already lives.',
    lede: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts. No persistent Happier daemon is required. Browse files, search with ripgrep, diff Git, open a Terminal, and run agents in place or on a reviewed copy.',
    desk: {
      ...PROJECT_OK,
      alt: 'Remote Project api-dev on branch main with Files, Git, and Terminal open in Happier.',
    },
    // Phones get the real phone capture of the same Project instead of a shrunken desktop window.
    narrow: {
      ...PROJECT_STOPPED_PHONE,
      crop: [0, 90, 780, 1000],
      alt: 'The api Project on a phone: api-dev on main with Overview, Code, Changes and Terminal, and its folder list.',
    },
    cap: 'Remote Project api-dev on main: Files, Git and Terminal, running on the server.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Works with your remote workspaces, servers, sandboxes and agents',
      groups: [
        {
          label: 'Folders on servers you already have',
          items: [
            { mark: 'linux', label: 'Linux over SSH', note: 'glibc and musl' },
            { mark: 'windows', label: 'Windows over SSH', note: 'Set up as Machine' },
            { mark: 'coder', label: 'Coder' },
          ],
        },
        {
          label: 'Fresh sandboxes',
          // Ready local sandboxes plus every provider that starts one in the cloud (from the shared machine provider list).
          items: PROVIDERS.filter((p) => p.ready || p.where === 'cloud' || (p.where === 'server' && p.id !== 'ssh' && p.id !== 'coder')).map((p) => ({ mark: p.mark, label: p.name })),
        },
        {
          label: 'Agents',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'opencode', label: 'OpenCode' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
        },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'WHAT YOU CAN DO',
      title: 'Work on remote code as naturally as a local folder',
      items: [
        {
          icon: 'cloud',
          href: '#attach',
          title: 'No persistent daemon required',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts; nothing keeps running after.',
        },
        {
          icon: 'folder',
          href: '#panels',
          title: 'Files, Git, search and Terminal',
          text: 'Browse trees, run ripgrep, commit and push without copying tokens to the server, and pop a shell before any agent starts.',
        },
        {
          icon: 'agent',
          href: '#where-chip',
          title: 'On the server, or in a reviewed copy',
          text: 'Run agents right in the remote folder, or on your own machine in a copy, and review every changed line before it goes back.',
        },
        {
          icon: 'devices',
          href: '#worker-pool',
          title: 'Sync your repo, offload heavy work',
          text: 'Keep a repo in sync across laptop, workstation and VPS, and send tests, builds and searches to a pool of workers.',
        },
        {
          icon: 'sessions',
          href: '/features/machines#handoff',
          title: 'Hand a live session to another machine',
          text: 'Move a running Claude or OpenCode session to another machine or preset, keeping the same session and every message.',
        },
        {
          icon: 'lock',
          href: '#under-hood',
          title: 'Remote stays remote, keys stay encrypted',
          text: 'Remote folders never fall back to your local disk, SSH keys stay encrypted, and Forget never deletes remote files.',
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'how-it-works',
      eyebrow: 'ZERO-INSTALL ATTACHMENT',
      title: 'Bring any existing workspace to desktop and phone in seconds',
      items: [
        {
          id: 'attach',
          flip: false,
          eyebrow: 'CODER & LINUX SSH',
          title: 'Attach existing workspaces without recreating them or installing a daemon',
          text: 'In Projects, choose Add project, then A folder on a server. Pick an existing Coder workspace from your account or any saved Linux SSH host, then browse to the folder. The first time you connect over SSH, Happier shows the host’s fingerprint so you decide to trust it, and a repo you already have locally joins the same Project.',
          points: [
            'Your Coder workspace is used as it is; nothing new is created',
            'A small helper runs only while you use it; close the Project and nothing is left running',
            'Cancel halfway and start again: it picks up where you were instead of making a duplicate',
          ],
          pic: {
            ...BROWSE_DIALOG,
            alt: 'Remote folder browser picking an existing Coder workspace or Linux SSH directory with automatic same-repo deduplication.',
          },
          cap: 'Browse existing Coder workspaces or Linux SSH folders without installing a daemon.',
        },
        {
          id: 'panels',
          flip: true,
          eyebrow: 'FULL PROJECT PANELS',
          title: 'Browse files, diff Git, search with ripgrep, and open a Terminal',
          text: 'Before you spend a single agent token, a remote folder works like any other Happier Project: files that update live, Git status and history, search across the folder, and a real Terminal. They share one connection that is open only while you look.',
          points: [
            'Links, pipes and sockets that point outside the folder are refused',
            'Git push uses credentials kept on your own machine, so tokens never reach the server',
            'The header always shows the server, the machine it is reached through, and the branch',
          ],
          pic: {
            ...PROJECT_PANE,
            alt: 'The api Project on api-dev, branch main: the latest commit by Ana Ruiz and the folder list with each file’s last commit.',
          },
          cap: 'Files, Git, Search and Terminal for a folder on a server, opened only while you use them.',
        },
        {
          id: 'where-chip',
          flip: false,
          eyebrow: 'CHOOSE WHERE THE AGENT RUNS',
          title: 'Run on the server itself, or on your own machine in a reviewed copy',
          text: 'One Where chip in the composer decides whether the agent edits the remote folder in place, with nothing copied, or works on your own machine in a copy, inside the sandbox your Isolation settings choose. In a copy, Copy once is the default, with Git clone, one-way sync and two-way sync when you need them.',
          points: [
            'Ending a session never closes your Files or Terminal panels',
            'Code intelligence starts on the server, so errors and go-to-definition match the real folder',
            'Open any remote branch on another machine in two clicks from the branch picker',
          ],
          pic: {
            ...WHERE_FOCUS,
            alt: 'Composer Where chip open showing In workspace and On controller copy options including Copy once, Git clone, One-way sync, and Two-way sync.',
          },
          cap: 'The composer’s Where menu: run in the workspace, or in a copy with Copy once, Git clone or sync.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'project-first',
      eyebrow: 'PROJECT FIRST, AGENT WHEN READY',
      title: 'Open the project and work in it before any agent starts',
      lede: 'A remote folder opens like any other Project. Read the code, check Git, search and run commands in its Terminal, and start a session only when there is something for an agent to do.',
      html: projectFirstHTML(),
    },

    {
      type: 'custom',
      id: 'copy-back',
      eyebrow: 'REVIEWED CHANGES',
      title: 'Let the agent work on a copy, then approve every line before it reaches the server',
      lede: 'Run the agent on your own machine against a copy of the server folder, then review each changed file line by line before you apply it to the server. Or run it right on the server when you want its tools; pick a step to see what moves where.',
      html: copyBackHTML(),
      mount: mountCopyBack,
    },

    {
      type: 'custom',
      id: 'worker-pool',
      eyebrow: 'SYNC & COMPUTE POOL',
      title: 'Edit on your laptop. Run the heavy work on a pool.',
      lede: 'Your repo stays in sync with your other machines while you and your agent edit locally. Tests, typechecks, builds and searches fan out to synced workers, and every result comes straight back to your laptop, which stays cool and quiet.',
      html: workerPoolHTML(),
      mount: mountWorkerPool,
    },

    {
      type: 'spotlights',
      id: 'sync-modes',
      label: 'Replica, Exact replica and Editable copy',
      items: [
        {
          flip: true,
          eyebrow: 'SYNC A FOLDER',
          title: 'Choose how a folder follows&nbsp;you',
          text: 'Add a machine with the same repository, then pick how it syncs: a Replica follows the source, an Exact replica replaces the destination to match, an Editable copy keeps both sides’ edits.',
          points: [
            '<b>Conflicts wait for you.</b> When a file changed on both sides, you see both versions and choose.',
            '<b>Pause or Stop any time.</b> A paused sync resumes where it left off; Stop leaves both folders as they are.',
          ],
          pic: { html: SYNC_MODES_HTML, ar: 1, w: 460 },
          cap: 'An Editable copy on this Mac, two conflicts to review, sync running.',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'workspace-tabs',
      eyebrow: 'SYNC, RECOVERY & SAVED HOSTS',
      title: 'Sleeping workspaces, synced folders and dropped connections, all handled',
      railLabel: 'Sync, recovery and saved hosts',
      items: [
        {
          id: 'stopped-forget',
          label: 'Sleeping workspaces & Forget',
          icon: 'clock',
          title: 'Wake a sleeping workspace from your phone, and remove it from Happier without deleting a file',
          text: 'When a Coder workspace sleeps, your files stay on screen with a Start button to wake it, and Happier doesn’t check on it in the background. When you are done, Forget removes the workspace from Happier without touching a single file on the server.',
          pic: {
            ...PROJECT_STOPPED_PHONE,
            // Phones read the top of the screen at a larger size: the stopped line with Start and the first folders.
            mcrop: [0, 90, 780, 850],
            alt: 'Phone view of a sleeping Coder workspace keeping the last-good file list visible with a one-tap Start button.',
          },
          cap: 'A sleeping workspace keeps its files on screen, with Start to wake it.',
        },
        {
          id: 'linked-workspaces',
          label: 'Linked workspaces',
          icon: 'devices',
          title: 'Keep one repo synced across your laptop, desktop, and VPS',
          text: "Add a matching machine from a folder's Available on list and <a class=\"ed-inline-link\" href=\"#sync-modes\">choose how it syncs</a>. Your .gitignore and patterns decide what moves over Happier's encrypted connection, and when a file changed on both sides you see both versions and choose.",
          pic: {
            ...BACK_CONFLICT,
            alt: 'Conflict review diff comparing local and remote versions side by side with one-press resolution.',
          },
          cap: 'A file changed on both sides: you see both versions and decide which one wins.',
        },
        {
          id: 'offline',
          label: 'Offline and back',
          icon: 'sessions',
          title: 'Lose the connection, keep the folder on screen, pick up when it returns',
          text: 'When the machine that reaches the server goes offline, the Project says so plainly and keeps the last files, Git state and history on screen. When it reconnects, files, Git and live updates come back on their own. Need the session itself somewhere else? <a class="rw-inline-link" href="/features/machines#handoff">Hand it to another machine →</a>',
          pic: {
            ...PROJECT_OFFLINE,
            alt: 'The api Project while the machine that reaches api-dev is offline: an offline notice above the last-known folder list.',
          },
          cap: 'Offline: the last-known folder stays on screen until the connection is back.',
        },
        {
          id: 'remote-hosts',
          label: 'Saved SSH hosts',
          icon: 'server',
          title: 'Save a server once, then choose what Happier does with it',
          text: 'Save a host once in Settings, under Remote hosts, and choose what to do with it: use its folders with a temporary helper, set it up as a full machine, connect to it, or run a relay there. Test the connection, install or update Happier and its background service from the same page. Supported Linux servers need no persistent daemon; Windows servers are offered Set up as machine instead.',
          pic: {
            ...HOSTS_HOST,
            alt: 'A saved SSH host, gpu-box: Use this host with Set up as machine, Use folders here without installing Happier, Connect, and relay actions, then Happier on this host with install and service actions.',
          },
          cap: 'One page per server: use its folders, set it up as a machine, or manage Happier on it.',
        },
        {
          id: 'sandboxes-cloud',
          label: 'Fresh sandboxes',
          icon: 'machines',
          title: 'Need a fresh isolated box instead of an existing folder?',
          text: 'Start a Docker or Lima sandbox on your own computer, or a cloud one on Vercel, E2B, Daytona and more, from the same picker. Your folders are never mounted into it, and prepared images never hold your keys. <a class="rw-inline-link" href="/features/machines">Explore Machines and sandboxes →</a>',
          pic: pickerFigure({
            label: 'Sandbox and machine providers in the picker',
            alt: 'The machine picker with its new-machine presets, and the sandbox and cloud providers it can start around it.',
          }),
          cap: 'Machines, servers and sandboxes in one picker.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'needs',
      eyebrow: 'WHAT THE SERVER NEEDS',
      title: 'A temporary helper on Linux servers, and a clear path for everything else',
      lede: 'Happier and the agent’s runner stay on one of your own online machines. The server only holds your files and, while you use them, a tiny helper. Here is what that means for each kind of server, and when your machine goes offline.',
      html: needsHTML(),
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'PROJECTS, WORKTREES & TEAM SCALE',
      title: 'Everything that ties local and remote codebases together',
      items: [
        {
          icon: 'branch',
          title: 'Git worktrees &amp; service ports',
          text: 'Switch between the main checkout and Git worktrees in one Project, with separate review comments and service ports. Happier copies selected Git-ignored config into new worktrees and recognizes squash- and rebase-merged branches. When New Session creates a worktree, a noninterrupting note shows copied, skipped, and refused paths.',
        },
        {
          icon: 'team',
          href: '/features/teams',
          title: 'Share where a repo lives',
          text: 'Tell teammates where a repo lives without sharing your credentials, and approve its shared setup once, until someone changes it.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Workflows on remote Projects',
          text: 'A saved Workflow keeps running on the remote checkout you chose and never quietly switches to your own disk.',
        },
        {
          icon: 'terminal',
          title: 'Workers, placement and command queue',
          text: 'Choose shared or isolated worktrees on allowed local or remote Machines, inspect where a command will run, send builds and tests to synced worker copies, and sync or return the result cleanly.',
        },
        {
          icon: 'folder',
          title: 'Same-repo automatic grouping',
          text: 'Attaching a remote folder for a repo you already have locally groups both checkouts under one Project.',
        },
        {
          icon: 'terminal',
          href: '/features/terminal',
          title: 'A Terminal in the remote folder',
          text: 'Open a shell at the root of the remote folder from desktop or phone, before or while an agent works there.',
        },
        {
          icon: 'database',
          href: '/features/databases',
          title: 'Worktree databases &amp; traces',
          text: 'Inspect per-worktree database queries and OpenTelemetry traces alongside your code.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'UNDER THE HOOD',
      title: 'Safety, encryption, sync engine, and CLI',
      rows: [
        {
          title: 'Remote folders stay remote',
          claim: "A remote Project can never be mistaken for a folder on your own computer, so nothing silently reads or writes the wrong disk.",
          body: "Every remote Project remembers exactly which server it lives on. Files, Git, Search, file transfer, and language servers all go through the same path to that server, there is no fallback to a same-named folder on your controller.",
          specs: [
            ['Location', 'Each Project is pinned to its server'],
            ['On the server', 'A small, sandboxed helper reads and writes files'],
            ['Guards', 'Refuses pipes, sockets, and links that point outside the folder'],
            ['Targets', 'Verified on Linux x64/arm64 (glibc &amp; Alpine musl)'],
          ],
          pic: {
            ...PROJECT_PANE,
            alt: 'Remote Project api on api-dev whose files and Git history come from the server it is pinned to.',
          },
          cap: 'Remote Projects stay pinned to their server, verified on Linux x64/arm64 (glibc & Alpine musl).',
        },
        {
          title: 'Encrypted Projects & SSH credentials',
          claim: 'Your list of Projects and your saved remote hosts are end-to-end encrypted on encrypted Accounts.',
          body: 'Your list of Projects and your saved remote hosts are end-to-end encrypted on encrypted Accounts, so the server never sees them. SSH keys and passwords stay in your saved secrets, are used only for the moment they are needed, and never appear in command lines, logs, or transcripts.',
          specs: [
            ['Projects', 'End-to-end encrypted'],
            ['Saved hosts', 'End-to-end encrypted'],
            ['Git auth', 'Host-only Git credential forwarding'],
            ['SSH trust', 'First-time SSH host-key fingerprint pinning'],
          ],
          pic: {
            ...HOSTS_HOST,
            alt: 'Encrypted list of saved remote hosts with stored SSH keys and pinned host-key fingerprints.',
          },
          cap: 'Encrypted Projects and hosts; SSH and Git credentials stay on your own machine.',
        },
        {
          title: 'Mutagen fork licence & encrypted transport',
          claim: "Linked Workspaces reconcile through a separately installed, pinned, checksum-verified Happier fork of Mutagen under mixed MIT + SSPL (while Happier itself remains MIT).",
          body: "Linked Workspaces reconcile through a separately installed, pinned, checksum-verified Happier fork of Mutagen under mixed MIT + SSPL (while Happier itself remains MIT), traveling over Happier's authenticated encrypted machine connection.",
          specs: [
            ['Licence', 'Mixed MIT + SSPL Mutagen fork'],
            ['Integrity', 'Pinned &amp; checksum-verified'],
            ['Scale', 'Zero arbitrary link cap'],
            ['Transport', 'Pauses on failure (never falls back to unprivate transport)'],
          ],
          pic: {
            ...BACK_CONFLICT,
            alt: 'Linked Workspace conflict inspection backed by the checksum-verified Mutagen fork over Happier encrypted transport.',
          },
          cap: 'Separately installed, checksum-verified Mutagen fork (mixed MIT + SSPL) over encrypted transport.',
        },
        {
          title: 'CLI, Actions & current limits',
          claim: 'Every workspace, sync, conflict, and remote-host flow is available from the app, the CLI, and to agents.',
          body: 'Every workspace, sync, conflict, and remote-host flow is available from the app, the CLI, and to agents through MCP. Where a remote Project does not support Project Scripts or background helpers, the app says so plainly.',
          specs: [
            ['Projects CLI', '<code>happier projects open|workspace</code>'],
            ['Sync CLI', '<code>happier workspace sync …</code>'],
            ['Enroll CLI', '<code>happier machine enroll --ssh</code>'],
            ['Platforms', 'Linux and macOS SSH hosts'],
          ],
          pic: {
            ...ADD_MENU,
            alt: 'Add project menu with Coder and SSH remote workspace options.',
          },
          cap: 'The same flows from the app, the CLI and agents, with current limits stated plainly.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'QUESTIONS',
      title: 'Questions about Remote Workspaces',
      items: [
        [
          'Does Happier install a daemon or background service on my remote server?',
          'No. Happier copies a small static helper into your home directory that runs only while a Project panel, Terminal, or Session is open and exits immediately when you close it, leaving zero idle remote processes.',
        ],
        [
          'Which remote workspaces work without a persistent daemon?',
          'Supported Linux SSH servers (x64 and arm64, including Alpine) and existing Coder workspaces use a temporary helper with no persistent Happier daemon. Windows servers are offered Set up as machine instead, and cloud sandboxes like Daytona or E2B run as machines Happier creates for you.',
        ],
        [
          'What happens if I click Forget on an attached workspace?',
          'Forget removes the attachment inside Happier without touching your workspace or files on the server. Because Forget never writes to the remote host, the small helper binary stays on disk with nothing running.',
        ],
        [
          'How is Copy once different from Linked Workspaces?',
          'Copy once copies the files when a session starts, costs nothing on the server while idle, and lets you review every change with Bring changes back. Linked workspaces keep folders in sync continuously across your machines, and show you both versions when a file changed on both sides.',
        ],
        [
          'Do my SSH keys or Git tokens get copied onto the remote server?',
          'No. SSH passwords and private keys stay in your end-to-end encrypted Saved secrets on your own machine, used only at the moment they are needed and never shown in commands, logs or transcripts. Git clone and push credentials stay on your machine too.',
        ],
        [
          'What happens if my Coder workspace sleeps or my controller goes offline?',
          'Happier never checks on a sleeping workspace in the background. A stopped Coder workspace keeps your last files on screen with a Start button, and if your machine goes offline the last files and Git state stay visible and come back to life on their own when it reconnects.',
        ],
        [
          'What licence does the Linked Workspaces sync engine use?',
          "Happier’s apps, CLI and daemon are MIT-licensed. Workspace sync reconciliation uses a separately installed, pinned, checksum-verified Happier fork of Mutagen under a mixed MIT + SSPL licence, never bundled into Happier's source archives.",
        ],
        [
          'Can I move a live agent session from my laptop to a remote box?',
          "Yes. Session Handoff moves a running Claude, OpenCode, or supported Codex session while keeping the exact Session ID and transcript, and lets you pick Keep updated, Copy once, Mirror exactly, Keep both in sync, or Don't move files in the same sheet.",
        ],
      ],
    },
  ],

  close: {
    title: 'Bring any server folder to your desktop and phone.',
    text: 'Attach existing Coder and Linux SSH workspaces with zero daemon install, review every agent diff before it lands, and keep your machines in sync.',
    gaTitle: 'Bring any server folder to your desktop and phone.',
    gaText: 'Attach existing Coder and Linux SSH workspaces with zero daemon install, review every agent diff before it lands, and keep your machines in sync.',
  },
};
