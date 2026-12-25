// Round 11 · Desktop: the notch, capture, recording, windows and the menu bar.
// The notch showcase reproduces the desktop app's real island: a black body on the screen edge with concave
// shoulders, a faces wing and one status word either side of the camera, and the open panel with its Bot rows,
// compact approval cards (Always allow · Deny · Allow once), the Keep open pin and the in-place conversation. Workflow
// Runs, Reviews and Triage items read in the same list (apps/ui/sources/activity/adapters/desktop/ui/
// DesktopActivityOverlayItemRow.tsx): their glyph leads, a held step carries the amber dot and one Review step button, and a
// running Workflow says its step with a thin bar.
// Bot faces are drawn from the app's own 8-wide pixel sprites and palettes.

import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, ok as auiOk, spin as auiSpin, icon as auiIcon } from '../engines/aui.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

/* ═══ Bot faces: the app's micro pixel sprites (8 wide, for faces drawn at 18–24 px) ═══ */

const HEAD8 = ['.XX..XX.', 'XXX..XXX', 'XXXXXXXX'];
const FACE8 = {
  quiet: ['X.XXXX.X', 'XX....XX'],
  working: ['XXXXXXXX', 'X.X.X.XX'],
  needsYou: ['XXX..XXX', 'XXX..XXX'],
  done: ['X.XXXX.X', 'X......X'],
};
const BODY8 = ['XXXXXXXX'];
const SPRITES8 = {
  bag: { W: 8, below: ['.XXXXXX.'] },
  ghost: { W: 8, below: ['XXXXXXXX', 'X.X..X.X'] },
  crab: {
    W: 12,
    ox: 2,
    over: { 0: 'X..........X', 1: 'X..........X', 2: 'XX........XX' },
    below: ['..XXXXXXXX..', '..X.X..X.X..'],
  },
  squid: { W: 8, below: ['X.XXXX.X', '.X.XX.X.'] },
  beetle: {
    W: 10,
    ox: 1,
    above: ['X........X', '.X......X.'],
    over: { 5: 'X........X' },
    below: ['XXXXXXXXXX', '..XXXXXX..'],
  },
  robot: {
    W: 10,
    ox: 1,
    over: { 2: 'X........X', 3: 'X........X' },
    below: ['.XXXXXXXX.', '..X....X..'],
  },
};

const hexRgb = (h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
const stops = (...hs) => hs.map((h, i) => [i / (hs.length - 1), hexRgb(h)]);
// Dark-theme palettes (the notch is the hardware black in every theme, so its faces always draw dark).
const PALETTES = {
  daybreak: [
    [0, [255, 238, 150]],
    [0.12, [255, 204, 84]],
    [0.26, [254, 150, 52]],
    [0.38, [240, 99, 55]],
    [0.48, [204, 64, 88]],
    [0.57, [124, 42, 112]],
    [0.63, [60, 50, 150]],
    [0.71, [30, 86, 196]],
    [0.82, [40, 110, 214]],
    [0.92, [14, 60, 170]],
    [1, [8, 30, 110]],
  ],
  lagoon: stops('#C8FFF1', '#55D9CB', '#1FA6CF', '#2357C2', '#1A2F86'),
  orchid: stops('#FFD3EE', '#F17CC9', '#B451E0', '#6A3FD6', '#2E2A93'),
  moss: stops('#F3FFC7', '#B7E07A', '#62B072', '#2F8172', '#1D4F5A'),
  sand: stops('#FFF6D8', '#F6D88A', '#DDA75A', '#A8733E', '#6B4A2E'),
  quiet: stops('#C9C4BD', '#8F8A85', '#5E5A57'),
};

function ramp(st, t) {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < st.length; i++) {
    const [tb, b] = st[i];
    const [ta, a] = st[i - 1];
    if (x <= tb) {
      const u = (x - ta) / (tb - ta || 1);
      return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * u)).join(',')})`;
    }
  }
  return `rgb(${st[st.length - 1][1].join(',')})`;
}

function overlay(row, over) {
  return [...row.padEnd(over.length, '.')]
    .map((c, i) => (over[i] === 'X' ? 'X' : over[i] === 'o' ? '.' : c))
    .join('');
}

function spriteRows(body, mood) {
  const sp = SPRITES8[body] || SPRITES8.bag;
  const ox = sp.ox || 0;
  const pad = (r) =>
    '.'.repeat(ox) + r + '.'.repeat(Math.max(0, sp.W - ox - r.length));
  const rows = [...HEAD8, ...(FACE8[mood] || FACE8.quiet), ...BODY8].map(pad);
  if (sp.over)
    for (const k of Object.keys(sp.over))
      rows[Number(k)] = overlay(rows[Number(k)], sp.over[k]);
  return [...(sp.above || []), ...rows, ...(sp.below || [])].map((r) =>
    r.padEnd(sp.W, '.'),
  );
}

/** One Bot face as crisp SVG pixels, lit from above like the app's sprites; `mono` greys a Bot that is not live. */
function faceSVG(bot, size, mood) {
  const rows = spriteRows(bot.body, mood);
  const C = Math.max(...rows.map((r) => r.length));
  const R = rows.length;
  const unit = Math.max(C, R) / 0.94;
  const pal =
    bot.live === false
      ? PALETTES.quiet
      : PALETTES[bot.colour] || PALETTES.daybreak;
  const paths = rows
    .map((row, i) => {
      let d = '';
      for (let j = 0; j < row.length;) {
        if (row[j] !== 'X') {
          j++;
          continue;
        }
        let k = j;
        while (row[k] === 'X') k++;
        d += `M${j} ${i}h${k - j}v1h${j - k}z`;
        j = k;
      }
      return d
        ? `<path d="${d}" fill="${ramp(pal, 0.18 + (0.68 * i) / Math.max(1, R - 1))}"/>`
        : '';
    })
    .join('');
  return `<svg class="dk-face__px" viewBox="${(-(unit - C) / 2).toFixed(2)} ${(-(unit - R) / 2).toFixed(2)} ${unit.toFixed(2)} ${unit.toFixed(2)}" width="${size}" height="${size}" shape-rendering="crispEdges" aria-hidden="true">${paths}</svg>`;
}

const moodOf = (b) =>
  b.activity === 'needsYou'
    ? 'needsYou'
    : b.activity === 'working'
      ? 'working'
      : b.activity === 'done'
        ? 'done'
        : 'quiet';

/** The face marker: the face in its slot, plus the rail's needs-you dot on its bottom-right corner. */
function faceMark(bot, size) {
  return `<span class="dk-face" style="--fs:${size}px">${faceSVG(bot, size, moodOf(bot))}${bot.activity === 'needsYou' ? '<i class="dk-dot" aria-hidden="true"></i>' : ''}</span>`;
}

/* ═══ Glyphs ═══ */

const svg16 = (d, extra = '') =>
  `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const IC = {
  pin: svg16(
    '<path d="M9.9 1.9 14.1 6.1 12.6 6.7 10.3 9 10.6 11.8 9.6 12.8 3.2 6.4 4.2 5.4 7 5.7 9.3 3.4Z"/><path d="M6.4 9.6 2.4 13.6"/>',
  ),
  pinOn: svg16(
    '<path d="M9.9 1.9 14.1 6.1 12.6 6.7 10.3 9 10.6 11.8 9.6 12.8 3.2 6.4 4.2 5.4 7 5.7 9.3 3.4Z" fill="currentColor"/><path d="M6.4 9.6 2.4 13.6"/>',
  ),
  back: svg16('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
  out: svg16(
    '<path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 8 8"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>',
  ),
  send: svg16('<path d="M8 13V3.5"/><path d="M4 7.5 8 3.5l4 4"/>'),
  check: svg16('<path d="M3 8.6 6.2 11.8 13 4.6"/>'),
  overlay: svg16(
    '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M5.5 2.5v2.2c0 .7.5 1.3 1.2 1.3h2.6c.7 0 1.2-.6 1.2-1.3V2.5"/>',
  ),
  // Item glyphs, as the island draws them: Workflow (its tab's connected points), Review (an eye), Triage (a pull request).
  workflow: svg16('<circle cx="8" cy="3.2" r="1.6"/><circle cx="3.4" cy="12.4" r="1.6"/><circle cx="12.6" cy="12.4" r="1.6"/><path d="M7.2 4.7 4.2 10.9M8.8 4.7l3 6.2M5.2 12.4h5.6"/>'),
  review: svg16('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>'),
  triage: svg16('<circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><path d="M4 5v6M12 11V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>'),
  // Claude Code's mark, drawn in the island's secondary ink like the app's Agent marks.
  claude:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8"/></svg>',
};
// The tray glyph: the top of the Happier logo (the shape every Bot body keeps).
const HAPPIER_TOP =
  '<svg viewBox="0 -2 90 36" width="18" height="8" aria-hidden="true"><path fill="currentColor" d="M0,15 C0,6.716 6.716,0 15,0 L28.359,0 C30.703,0 32.109,1.406 32.109,3.75 L32.109,22.734 C32.109,29.766 32.578,30.469 37.734,30.469 L52.266,30.469 C57.891,30.469 57.891,29.063 57.891,22.031 L57.891,3.75 C57.891,1.406 59.297,0 61.641,0 L75,0 C83.284,0 90,6.716 90,15 L90,30 L0,30 Z"/></svg>';

/* ═══ The notch showcase ═══ */

const DOCKS = [
  {
    id: 'top',
    label: 'MacBook notch',
    note: 'Wraps the camera on a MacBook: your Bots on one side, and on the other how long the first request has waited. Click it to open, or right-click a Bot to open it in its own window.',
  },
  {
    id: 'floating',
    label: 'Floating',
    note: 'On Windows, Linux and external displays it floats as an island you can drag anywhere.',
  },
  {
    id: 'left',
    label: 'Side dock',
    note: 'Docked to the left or right edge it rests as a slim column of what needs you, and opens toward the middle of the screen.',
  },
];

const FACES_SHOWN = 4;
// A phone-width screen has room for two faces left of the camera; the stylesheet hides the rest and swaps the count.
const NARROW_FACES_SHOWN = 2;
const REST_MARKS_SHOWN = 3;
const THICKNESS = 32;
const OPEN_WIDTH = 464;

function freshModel() {
  return {
    bots: [
      {
        id: 'deploy',
        name: 'Deploy Bot',
        body: 'robot',
        colour: 'daybreak',
        activity: 'needsYou',
        line: 'Wants to run the staging migration',
        ctx: 'backend-server · studio-mac',
        age: '1m',
        ask: {
          kind: 'permission',
          title: 'Allow the staging migration to run?',
          wait: '1:12',
          subject: 'yarn prisma migrate deploy',
          body: 'Applies 2 migrations to staging.',
        },
      },
      {
        id: 'scout',
        name: 'Scout',
        body: 'squid',
        colour: 'lagoon',
        activity: 'needsYou',
        line: 'Has a question',
        ctx: 'analytics · studio-mac',
        age: '3m',
        ask: {
          kind: 'question',
          title: 'Which index should I add to events?',
          wait: '3:05',
          choices: ['org_id, created_at', 'created_at only', 'Other'],
        },
      },
      {
        id: 'pip',
        name: 'Pip',
        body: 'crab',
        colour: 'orchid',
        activity: 'working',
        line: 'Writing webhook retry tests',
        ctx: 'backend-server · build-box',
        age: '2m',
      },
      {
        id: 'juniper',
        name: 'Juniper',
        body: 'ghost',
        colour: 'moss',
        activity: 'quiet',
        live: false,
        line: 'Nightly dependency check done',
        ctx: 'deps · build-box',
        age: '1h',
      },
      {
        id: 'wren',
        name: 'Wren',
        body: 'beetle',
        colour: 'sand',
        activity: 'quiet',
        live: false,
        line: 'Changelog draft ready',
        ctx: 'docs · studio-mac',
        age: '3h',
      },
    ],
    // Work that is not a Session: a held Workflow step that needs you, a running Workflow on its step, a quiet Triage update.
    items: [
      { id: 'release', glyph: 'workflow', name: 'Nightly release', state: 'Waiting for review', ask: 'Approve the production deploy?', line: 'Step 4 of 5', needs: true, open: 'Review step' },
      { id: 'docs', glyph: 'workflow', name: 'Docs site rebuild', state: 'Running', line: 'Step 3 of 5', progress: 0.4 },
      { id: 'safari', glyph: 'triage', name: 'Checkout fails on Safari 18', state: 'Updates', line: 'New issue · web-app' },
    ],
    sessions: [
      {
        id: 'auth',
        name: 'Fix the auth redirect loop',
        status: 'Done',
        line: 'Ready for review',
        ctx: 'web-app · studio-mac',
        age: '8m',
      },
    ],
    convo: {
      deploy: [
        {
          who: 'bot',
          text: 'Smoke checks passed on staging, 18 of 18. The migration adds a nullable column and backfills in batches.',
        },
      ],
      scout: [
        {
          who: 'bot',
          text: 'Dashboard loads scan events by org and date on every visit. Which index do you want?',
        },
      ],
      pip: [
        { who: 'you', text: 'Add tests for the webhook retry path.' },
        {
          who: 'bot',
          text: '6 of 9 written. Backoff caps at 30 s, same as the client.',
        },
      ],
      juniper: [
        {
          who: 'bot',
          text: 'Nightly dependency check finished. Nothing to update.',
        },
      ],
      wren: [{ who: 'bot', text: 'The 0.3 changelog draft is ready to read.' }],
      auth: [
        {
          who: 'bot',
          text: 'Fixed the redirect loop in the session guard and added a test for it. Ready for review.',
        },
      ],
    },
  };
}

/* ── status row: faces wing · camera · word. Pure, so the server draws the same resting notch the demo hydrates into.
   Quiet forms (8a7c98bb86b): while something needs you, the resting notch shows how long the first request has waited
   instead of a status word (docs organize/attention-surfaces.mdx). ── */
function statusWord(M) {
  const first = M.bots.find((b) => b.activity === 'needsYou' && b.ask);
  const working = M.bots.filter((b) => b.activity === 'working').length;
  return first
    ? { text: first.ask.wait, label: `first request waiting ${first.ask.wait}`, needs: true }
    : working > 0
      ? { text: `${working} working`, needs: false }
      : null;
}

function facesWingHTML(M) {
  const shown = M.bots.slice(0, FACES_SHOWN);
  const more = M.bots.length - shown.length;
  return `${shown
    .map(
      (b) =>
        `<button type="button" class="dk-fbtn" data-act="conv" data-id="${b.id}" data-menu-id="${b.id}" aria-label="${esc(b.activity === 'needsYou' ? `${b.name}, needs you` : b.activity === 'working' ? `${b.name}, working` : b.name)}" title="${esc(b.name)}">${faceMark(b, 20)}</button>`,
    )
    .join(
      '',
    )}${more > 0 ? `<button type="button" class="dk-more tnum" data-act="toggle" aria-label="Show every Bot"><span class="dk-more__w">+${more}</span><span class="dk-more__n">+${M.bots.length - NARROW_FACES_SHOWN}</span></button>` : ''}`;
}

function restColumnHTML(M) {
  const all = [
    ...M.bots.filter((b) => b.activity === 'needsYou'),
    ...M.bots.filter((b) => b.activity !== 'needsYou'),
  ];
  const shown = all.slice(0, REST_MARKS_SHOWN);
  const more = all.length - shown.length;
  return `${shown.map((b) => `<button type="button" class="dk-fbtn dk-fbtn--col" data-act="conv" data-id="${b.id}" data-menu-id="${b.id}" aria-label="${esc(b.name)}" title="${esc(b.name)}">${faceMark(b, 20)}</button>`).join('')}${
    more > 0 ? `<span class="dk-rest-more tnum">+${more}</span>` : ''
  }<button type="button" class="dk-col-hit" data-act="toggle" aria-label="Open the notch"></button>`;
}

function statusRowHTML(M, S) {
  const w = statusWord(M);
  const wordBtn = `<button type="button" class="dk-wing dk-wing--word" data-act="toggle" aria-expanded="${S.open}" aria-label="${S.open ? 'Close the notch' : 'Open the notch'}${w ? `, ${w.label || w.text}` : ''}"><span class="dk-word${w?.needs ? ' is-needs' : ''}">${w ? esc(w.text) : ''}</span></button>`;
  if (S.dock === 'left')
    return `<div class="dk-scol" data-srow>${restColumnHTML(M)}</div>`;
  return `<div class="dk-srow" data-srow><div class="dk-wing dk-wing--faces" data-lead>${facesWingHTML(M)}</div>${S.dock === 'top' ? '<div class="dk-cam" data-cam aria-hidden="true"></div>' : ''}${wordBtn}</div>`;
}

function notchHTML() {
  const docks = DOCKS.map(
    (d, i) =>
      `<button type="button" role="radio" class="dk-seg__btn" aria-checked="${i === 0}" data-dk-dock="${d.id}">${esc(d.label)}</button>`,
  ).join('');
  return `<div class="dk-nt" data-dk-nt>
  <div class="dk-nt__ctl">
    <div class="dk-seg" role="radiogroup" aria-label="Where the notch sits">${docks}</div>
    <button type="button" class="dk-nt__reset" data-dk-reset>Reset demo</button>
  </div>
  <p class="dk-nt__note" aria-live="polite">${DOCKS.map((d, i) => `<span data-dk-note="${d.id}"${i === 0 ? '' : ' hidden'}>${esc(d.note)}</span>`).join('')}</p>
  <div class="dk-mac">
    <div class="dk-mac__lid">
      <div class="dk-scr" data-dk-scr data-dock="top">
        <div class="dk-scr__wall" aria-hidden="true"></div>
        <div class="dk-mb" aria-hidden="true">
          <div class="dk-mb__l"><b>Code</b><span>File</span><span>Edit</span><span class="dk-mb__x">Selection</span><span class="dk-mb__x">View</span></div>
          <div class="dk-mb__r"><span class="dk-mb__tray">${HAPPIER_TOP}</span><span class="dk-mb__x">Wi‑Fi</span><span class="tnum">Tue 14:28</span></div>
        </div>
        <div class="dk-ed" aria-hidden="true">
          <div class="dk-ed__bar"><span class="dk-tls"><i></i><i></i><i></i></span><span>sessionGuard.ts · web-app</span></div>
          <div class="dk-ed__body">
            <div class="dk-ed__tree"><b>WEB-APP</b><span>src</span><span class="is-in">auth</span><span class="is-in is-on">sessionGuard.ts</span><span class="is-in">tokens.ts</span><span>tests</span><span>package.json</span></div>
            <pre class="dk-ed__code"><span class="c-n">12</span> <span class="c-k">export async function</span> <span class="c-f">guard</span>(req) {
<span class="c-n">13</span>   <span class="c-k">const</span> session = <span class="c-k">await</span> restore(req);
<span class="c-n">14</span> <span class="c-del">-  if (!session.token) return redirect('/login');</span>
<span class="c-n">15</span> <span class="c-add">+  if (!session.restored) return waitForRestore(req);</span>
<span class="c-n">16</span> <span class="c-add">+  if (!verify(session.token)) return redirect('/login');</span>
<span class="c-n">17</span>   <span class="c-k">return</span> next(req);
<span class="c-n">18</span> }</pre>
          </div>
        </div>
        <div class="dk-hw" aria-hidden="true"><i></i></div>
        <div class="dk-is" data-dk-is data-dock="top" data-open="false" data-view="list" role="group" aria-label="Happier notch"><div class="dk-is__clip">${statusRowHTML(freshModel(), { dock: 'top', open: false })}</div></div>
        <div class="dk-swin" data-dk-swin hidden></div>
        <div class="dk-menu" data-dk-menu role="menu" hidden></div>
      </div>
    </div>
    <div class="dk-mac__base" aria-hidden="true"></div>
  </div>
</div>`;
}

function mountNotch(sec) {
  const root = sec.querySelector('[data-dk-nt]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const scr = root.querySelector('[data-dk-scr]');
  const is = root.querySelector('[data-dk-is]');
  const swin = root.querySelector('[data-dk-swin]');
  const menu = root.querySelector('[data-dk-menu]');
  const notes = [...root.querySelectorAll('[data-dk-note]')];
  const dockBtns = [...root.querySelectorAll('[data-dk-dock]')];
  const reduce = window.matchMedia?.(
    '(prefers-reduced-motion: reduce)',
  ).matches;

  let M = freshModel();
  const S = {
    dock: 'top',
    open: false,
    pinned: false,
    view: null,
    win: null,
    draft: '',
    answered: {},
    menuFor: null,
    leaveArmed: false,
  };
  let leaveTimer = 0;
  const timers = new Set();
  const later = (fn, ms) => {
    const t = window.setTimeout(() => {
      timers.delete(t);
      if (root.isConnected) fn();
    }, ms);
    timers.add(t);
  };

  const bot = (id) => M.bots.find((b) => b.id === id);
  const subject = (id) => bot(id) || M.sessions.find((s) => s.id === id);
  const statusRow = () => statusRowHTML(M, S);

  /* ── open panel: Bot rows with their asks, then Sessions. An asking Bot's row is the whisper line (its name and
     where it runs) over the ask card, whose question is the title (Quiet forms). ── */
  const botRow = (b) => {
    const asking = b.ask && !S.answered[b.id] ? 1 : 0;
    const text = asking
      ? `<span class="dk-r__ctx">${esc(b.name)} · ${esc(b.ctx)}</span>`
      : `<span class="dk-r__t1"><b>${esc(b.name)}</b><em class="tnum">${esc(b.age)}</em></span><span class="dk-r__line">${esc(b.line)}</span>`;
    return `<button type="button" class="dk-r${asking ? ' dk-r--whisper' : ''}" data-act="conv" data-id="${b.id}" data-menu-id="${b.id}">
      <span class="dk-r__lead">${faceMark(b, 24)}</span>
      <span class="dk-r__text">${text}</span>
    </button>`;
  };
  const sessionRow = (
    s,
  ) => `<button type="button" class="dk-r" data-act="conv" data-id="${s.id}" data-menu-id="${s.id}">
      <span class="dk-r__lead"><span class="dk-agent">${IC.claude}</span></span>
      <span class="dk-r__text"><span class="dk-r__t1"><b>${esc(s.name)}</b><em class="tnum">${esc(s.age)}</em></span><span class="dk-r__line"><i class="dk-r__state">${esc(s.status)}</i> · ${esc(s.line)}</span></span>
    </button>`;

  // A Workflow, Review or Triage item in the Session row's anatomy: its glyph leads, the amber dot when it needs you. An
  // item that waits on you leads with its question; its name and step sit on the small line above it.
  const itemRow = (it) => `<div class="dk-grp dk-grp--item">
      <div class="dk-r" role="group" aria-label="${esc(`${it.name}, ${it.ask || it.state}`)}">
        <span class="dk-r__lead"><span class="dk-face" style="--fs:24px"><span class="dk-agent">${IC[it.glyph]}</span>${it.needs ? '<i class="dk-dot" aria-hidden="true"></i>' : ''}</span></span>
        <span class="dk-r__text">${it.ask
          ? `<span class="dk-r__ctx">${esc(it.name)} · ${esc(it.line)}</span><span class="dk-r__t1"><b>${esc(it.ask)}</b></span>`
          : `<span class="dk-r__t1"><b>${esc(it.name)}</b></span><span class="dk-r__line"><i class="dk-r__state">${esc(it.state)}</i> · ${esc(it.line)}</span>`}</span>
      </div>
      ${it.progress ? `<i class="dk-item__bar" aria-hidden="true"><i style="width:${it.progress * 100}%"></i></i>` : ''}
      ${it.open ? `<div class="dk-item__act"><button type="button" class="dk-pill dk-pill--primary">${esc(it.open)}</button></div>` : ''}
    </div>`;

  const askCard = (b) => {
    const a = b.ask;
    const done = S.answered[b.id];
    const foot = done
      ? `<div class="dk-answered">${IC.check}<span>${esc(done)}</span></div>`
      : a.kind === 'permission'
        ? `<div class="dk-acts">
            <button type="button" class="dk-pill" data-act="answer" data-id="${b.id}" data-label="Always allow">Always allow</button>
            <button type="button" class="dk-pill" data-act="answer" data-id="${b.id}" data-label="Deny">Deny</button>
            <button type="button" class="dk-pill dk-pill--primary" data-act="answer" data-id="${b.id}" data-label="Allow once">Allow once</button>
          </div>`
        : `<div class="dk-chips">${a.choices.map((c) => `<button type="button" class="dk-chip" data-act="answer" data-id="${b.id}" data-label="${esc(c)}">${esc(c)}</button>`).join('')}</div>`;
    return `<div class="dk-ask" data-ask="${b.id}">
      <div class="dk-ask__head"><span>${esc(a.title)}</span>${a.wait ? `<em class="dk-ask__wait tnum">${esc(a.wait)}</em>` : ''}</div>
      ${a.subject ? `<code class="dk-ask__sub">${esc(a.subject)}</code>` : ''}
      ${a.body ? `<p class="dk-ask__body">${esc(a.body)}</p>` : ''}
      ${foot}
    </div>`;
  };

  const listView = () => {
    const asking = M.bots.filter((b) => b.ask);
    const rest = M.bots.filter((b) => !b.ask);
    // A held item closes the needs-you band after the asks; the rest keep their place among the rows.
    const items = M.items || [];
    const held = items.filter((it) => it.needs);
    const quiet = items.filter((it) => !it.needs);
    return `${asking.map((b) => `<div class="dk-grp">${botRow(b)}${askCard(b)}</div>`).join('')}${held.map(itemRow).join('')}
      <div class="dk-grp dk-grp--rows">${rest.slice(0, 1).map(botRow).join('')}${quiet.slice(0, 1).map(itemRow).join('')}${rest.slice(1).map(botRow).join('')}${M.sessions.map(sessionRow).join('')}${quiet.slice(1).map(itemRow).join('')}</div>`;
  };

  const turns = (id) =>
    (M.convo[id] || [])
      .map((t) =>
        t.who === 'you'
          ? `<p class="dk-turn dk-turn--you">${esc(t.text)}</p>`
          : `<p class="dk-turn">${esc(t.text)}</p>`,
      )
      .join('');

  const convView = (id) => {
    const s = subject(id);
    const isBot = !!bot(id);
    const state = isBot
      ? s.activity === 'needsYou'
        ? 'Needs you'
        : s.activity === 'working'
          ? 'Working'
          : 'Idle'
      : s.status;
    return `<div class="dk-conv">
      <div class="dk-conv__head">
        <button type="button" class="dk-ibtn" data-act="back" aria-label="Back" title="Back">${IC.back}</button>
        <span class="dk-conv__who">${isBot ? faceMark(s, 24) : `<span class="dk-agent">${IC.claude}</span>`}<span><b>${esc(s.name)}</b><small><i class="${isBot && s.activity === 'needsYou' ? 'is-needs' : ''}">${esc(state)}</i> · ${esc(s.ctx)}</small></span></span>
        <button type="button" class="dk-ibtn" data-act="window" data-id="${id}" aria-label="Open in a window" title="Open in a window">${IC.out}</button>
      </div>
      <div class="dk-conv__turns">${turns(id)}${isBot && s.ask ? askCard(s) : ''}</div>
      <form class="dk-reply" data-reply="${id}">
        <input type="text" class="dk-reply__in" data-draft value="${esc(S.draft)}" placeholder="Reply to ${esc(s.name)}…" aria-label="Reply to ${esc(s.name)}" autocomplete="off">
        <button type="submit" class="dk-reply__send" aria-label="Send">${IC.send}</button>
      </form>
    </div>`;
  };

  /* ── the torn-out Session window, with its Bot rail ── */
  const windowHTML = (id) => {
    const s = subject(id);
    const isBot = !!bot(id);
    return `<div class="dk-swin__rail">
        <span class="dk-tls"><button type="button" data-act="close-window" aria-label="Close window"></button><i></i><i></i></span>
        <span class="dk-swin__faces">${M.bots.map((b) => `<button type="button" class="dk-swin__face${b.id === id ? ' is-on' : ''}" data-act="window" data-id="${b.id}" aria-label="${esc(b.name)}" title="${esc(b.name)}">${faceMark(b, 20)}</button>`).join('')}</span>
      </div>
      <div class="dk-swin__head"><b>${esc(s.name)}</b><small>${esc(s.ctx)}</small></div>
      <div class="dk-swin__turns">${turns(id)}${isBot && s.ask && !S.answered[id] ? askCard(s) : ''}</div>
      <div class="dk-swin__comp"><span>Message ${esc(s.name)}…</span><i>${IC.send}</i></div>`;
  };

  /* ── geometry: the body morphs between rest and open; the status row keeps its place on screen ── */
  const layout = () => {
    const sw = scr.clientWidth;
    const sh = scr.clientHeight;
    const row = is.querySelector('[data-srow]');
    const panel = is.querySelector('[data-panel]');
    const panelIn = is.querySelector('[data-panel-in]');
    if (!row) return;
    const mbH = THICKNESS;
    const panelW = Math.min(OPEN_WIDTH, sw - 24);
    const rowW = row.offsetWidth;
    const rowH = row.offsetHeight;
    let W;
    let H;
    let left;
    let top;
    let shift = 0;
    // The panel lays out at its settled width before it is measured, so the island morphs once to its final size.
    if (panel) panel.style.width = `${Math.round(S.dock === 'left' ? panelW : Math.max(panelW, rowW))}px`;
    if (S.dock === 'left') {
      const restTop = Math.round(sh * 0.26);
      if (S.open) {
        W = panelW;
        const natural = panelIn ? panelIn.offsetHeight : 0;
        H = Math.min(natural, sh - mbH - 24);
        top = Math.max(mbH + 12, Math.min(restTop, sh - 12 - H));
      } else {
        W = THICKNESS;
        H = rowH;
        top = restTop;
      }
      left = 0;
      if (panel) {
        panel.style.top = '0px';
        panel.style.height = `${H}px`;
      }
    } else {
      const cx = sw / 2;
      const lead = row.querySelector('[data-lead]');
      const cam = row.querySelector('[data-cam]');
      const restLeft =
        S.dock === 'top' && cam
          ? cx - lead.offsetWidth - cam.offsetWidth / 2
          : cx - rowW / 2;
      top = S.dock === 'top' ? 0 : mbH + 10;
      if (S.open) {
        W = Math.max(panelW, rowW);
        const natural = panelIn ? panelIn.offsetHeight : 0;
        const ph = Math.min(natural, sh - top - THICKNESS - 14);
        H = THICKNESS + ph;
        left = cx - W / 2;
        shift = Math.min(Math.max(restLeft - left, 0), W - rowW);
        if (panel) {
          panel.style.top = `${THICKNESS}px`;
          panel.style.height = `${ph}px`;
        }
      } else {
        W = rowW;
        H = THICKNESS;
        left = restLeft;
      }
    }
    is.style.width = `${Math.round(W)}px`;
    is.style.height = `${Math.round(H)}px`;
    is.style.left = `${Math.round(left)}px`;
    is.style.top = `${Math.round(top)}px`;
    // From here the script owns the geometry; until then the stylesheet draws the same resting notch.
    is.dataset.laid = '1';
    row.style.transform = `translateX(${Math.round(shift)}px)`;
    // The pin needs its own room at the band's end; without it, it moves over the panel's corner.
    is.dataset.pinCorner = String(S.open && S.dock !== 'left' && shift + rowW + 36 > W);
  };

  /* ── render ── */
  const render = () => {
    const focusKey =
      document.activeElement && is.contains(document.activeElement)
        ? focusKeyOf(document.activeElement)
        : null;
    scr.dataset.dock = S.dock;
    is.dataset.dock = S.dock;
    is.dataset.open = String(S.open);
    is.dataset.view = S.view ? 'conv' : 'list';
    const pin =
      S.open && !S.view
        ? `<button type="button" class="dk-ibtn dk-pin${S.pinned ? ' is-on' : ''}" data-act="pin" aria-pressed="${S.pinned}" aria-label="${S.pinned ? 'Close when I move away' : 'Keep open'}" title="${S.pinned ? 'Close when I move away' : 'Keep open'}">${S.pinned ? IC.pinOn : IC.pin}</button>`
        : '';
    const panel = S.open
      ? `<div class="dk-panel${S.entering ? ' is-enter' : ''}" data-panel><div class="dk-panel__in" data-panel-in>${S.view ? convView(S.view) : listView()}</div></div>`
      : '';
    S.entering = false;
    is.innerHTML = `<div class="dk-is__clip">${statusRow()}${pin}${panel}</div>`;
    if (S.win) {
      swin.hidden = false;
      swin.innerHTML = windowHTML(S.win);
    } else {
      swin.hidden = true;
      swin.innerHTML = '';
    }
    layout();
    if (focusKey) {
      const el = is.querySelector(focusKey);
      if (el) el.focus({ preventScroll: true });
    }
  };
  const focusKeyOf = (el) => {
    if (el.matches('[data-draft]')) return '[data-draft]';
    const act = el.getAttribute('data-act');
    const id = el.getAttribute('data-id');
    if (act === 'toggle') return '.dk-wing--word, .dk-col-hit';
    if (act) return `[data-act="${act}"]${id ? `[data-id="${id}"]` : ''}`;
    return null;
  };

  const setOpen = (open, opts = {}) => {
    S.entering = open && !S.open;
    S.open = open;
    if (!open) {
      S.view = null;
      S.pinned = false;
      S.leaveArmed = false;
    }
    if (opts.view !== undefined) S.view = opts.view;
    closeMenu();
    render();
  };

  /* ── answers: the choices give way to what was answered, then the ask resolves ── */
  const answer = (id, label) => {
    const b = bot(id);
    if (!b || !b.ask || S.answered[id]) return;
    S.answered[id] = label;
    render();
    later(
      () => {
        const denied = label === 'Deny';
        if (b.ask.kind === 'permission') {
          M.convo[id].push({
            who: 'bot',
            text: denied
              ? 'Stopped before the migration. Nothing changed on staging.'
              : 'Running the migration on staging now.',
          });
          b.line = denied
            ? 'Stopped before the migration'
            : 'Running the staging migration';
        } else {
          M.convo[id].push(
            { who: 'you', text: label },
            { who: 'bot', text: 'Got it. Adding that index now.' },
          );
          b.line = 'Adding the index';
        }
        b.activity = denied ? 'quiet' : 'working';
        b.age = 'now';
        b.ask = null;
        delete S.answered[id];
        render();
      },
      reduce ? 300 : 1100,
    );
  };

  const send = (id, text) => {
    const t = text.trim();
    if (!t) return;
    (M.convo[id] = M.convo[id] || []).push({ who: 'you', text: t });
    S.draft = '';
    const b = bot(id);
    if (b) {
      b.activity = b.ask ? b.activity : 'working';
      b.line = b.ask ? b.line : 'Working on your reply';
      b.age = 'now';
    }
    render();
    later(
      () => {
        M.convo[id].push({
          who: 'bot',
          text: 'On it. I’ll post here when it’s done.',
        });
        render();
      },
      reduce ? 300 : 1200,
    );
  };

  /* ── the conversation menu: Open in a window · Open in the overlay ── */
  function openMenu(id, anchor) {
    S.menuFor = id;
    const sr = scr.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    menu.innerHTML = `<button type="button" role="menuitem" data-act="window" data-id="${id}">${IC.out}<span>Open in a window</span></button><button type="button" role="menuitem" data-act="conv-open" data-id="${id}">${IC.overlay}<span>Open in the overlay</span></button>`;
    menu.hidden = false;
    const mw = menu.offsetWidth;
    menu.style.left = `${Math.round(Math.min(Math.max(8, ar.left - sr.left), sr.width - mw - 8))}px`;
    menu.style.top = `${Math.round(ar.bottom - sr.top + 6)}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    S.menuFor = null;
  }

  /* ── events ── */
  root.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-act], [data-dk-dock], [data-dk-reset]');
    if (!t) {
      if (
        !e.target.closest?.('[data-dk-is], [data-dk-swin], [data-dk-menu]') &&
        S.open
      )
        setOpen(false);
      else closeMenu();
      return;
    }
    if (t.dataset.dkDock) {
      S.dock = t.dataset.dkDock;
      dockBtns.forEach((b) => b.setAttribute('aria-checked', String(b === t)));
      notes.forEach((n) => {
        n.hidden = n.dataset.dkNote !== S.dock;
      });
      setOpen(false);
      return;
    }
    if (t.hasAttribute('data-dk-reset')) {
      M = freshModel();
      Object.assign(S, {
        open: false,
        pinned: false,
        view: null,
        win: null,
        draft: '',
        answered: {},
      });
      render();
      return;
    }
    const act = t.dataset.act;
    const id = t.dataset.id;
    if (act === 'toggle') setOpen(!S.open);
    else if (act === 'pin') {
      S.pinned = !S.pinned;
      render();
    } else if (act === 'conv' || act === 'conv-open') {
      S.draft = '';
      setOpen(true, { view: id });
      if (act === 'conv-open')
        is.querySelector('[data-draft]')?.focus({ preventScroll: true });
    } else if (act === 'back') {
      S.view = null;
      render();
    } else if (act === 'answer') {
      // "Other" is a free answer: it opens the reply field instead of answering with its own label.
      if (t.dataset.label === 'Other') {
        S.draft = '';
        setOpen(true, { view: id });
        is.querySelector('[data-draft]')?.focus({ preventScroll: true });
      } else answer(id, t.dataset.label);
    }
    else if (act === 'window') {
      S.win = id;
      closeMenu();
      setOpen(false);
    } else if (act === 'close-window') {
      S.win = null;
      render();
    }
  });

  root.addEventListener('contextmenu', (e) => {
    const t = e.target.closest?.('[data-menu-id]');
    if (!t || !is.contains(t)) return;
    e.preventDefault();
    openMenu(t.dataset.menuId, t);
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!menu.hidden) {
        closeMenu();
        return;
      }
      if (S.open) {
        setOpen(false);
        is.querySelector('.dk-wing--word, .dk-col-hit')?.focus({
          preventScroll: true,
        });
      }
      return;
    }
    const t = e.target.closest?.('[data-menu-id]');
    if (t && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault();
      openMenu(t.dataset.menuId, t);
    }
  });

  root.addEventListener('input', (e) => {
    if (e.target.matches?.('[data-draft]')) S.draft = e.target.value;
  });
  root.addEventListener('submit', (e) => {
    const f = e.target.closest?.('[data-reply]');
    if (!f) return;
    e.preventDefault();
    const asker = bot(f.dataset.reply);
    // A typed reply to an open question is that question's free answer.
    if (asker?.ask?.kind === 'question' && S.draft.trim()) {
      const text = S.draft.trim();
      S.draft = '';
      answer(asker.id, text);
    } else send(f.dataset.reply, S.draft);
    is.querySelector('[data-draft]')?.focus({ preventScroll: true });
  });

  // Unpinned, the open island closes when the pointer moves away ("Close when I move away"); pinned, it stays.
  is.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    S.leaveArmed = true;
    window.clearTimeout(leaveTimer);
  });
  is.addEventListener('pointerleave', (e) => {
    if (
      e.pointerType === 'touch' ||
      !S.open ||
      S.pinned ||
      !S.leaveArmed ||
      !menu.hidden
    )
      return;
    if (
      is.contains(document.activeElement) &&
      document.activeElement.matches('[data-draft]')
    )
      return;
    leaveTimer = window.setTimeout(() => {
      if (root.isConnected && S.open && !S.pinned) setOpen(false);
    }, 700);
  });

  const ro = new ResizeObserver(() => {
    if (!root.isConnected) {
      ro.disconnect();
      return;
    }
    layout();
  });
  ro.observe(scr);

  // Open once when the demo first comes into view, so the real panel is the first thing people see.
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((x) => x.isIntersecting)) return;
      io.disconnect();
      later(
        () => {
          if (!S.open) setOpen(true);
        },
        reduce ? 0 : 650,
      );
    },
    { threshold: 0.55 },
  );
  io.observe(scr);

  render();
}

/* ═══ Capture · Recording · Windows ═══ */

const CX_TABS = [
  { id: 'capture', label: 'Capture & mark up' },
  { id: 'record', label: 'Record & pin frames' },
];

/* Capture and recording show the desktop app's real 2x captures (2880 x 1880), one per theme, framed the way the
   editorial renderer's shot() frames them, so the theme swap is pure CSS and the other theme's image never loads. */
const CX_SHOTS = {
  capture: {
    src: '/r11/assets/lab/computer-use/capture-window',
    label: 'Capture window',
    alt: 'The Capture window over a checkout page: the cut-off total boxed and marked 1 and 2, a note, the session Fix checkout total clipping, Add to draft and Send.',
    cap: 'The Capture window: mark it up, pick a session, send.',
  },
  annotate: {
    src: '/r11/media/computer-use/annotator-tools',
    label: 'Annotator & blur',
    alt: 'The annotator on a checkout capture: arrow, box, numbered steps and a highlight, the colour and stroke picker open, and the email and card number blurred.',
    cap: 'The annotator: arrows, boxes, steps, highlights, crop and blur.',
  },
  record: {
    src: '/r11/media/computer-use/recording-editor',
    alt: 'The recording editor: a 0:42 clip trimmed to 0:34, frames pinned at 0:11 and 0:18 with notes, an arrow drawn on the paused frame, and Send.',
    cap: 'The recording editor: trim, pin frames, mark up the paused frame.',
  },
};
const CAP_VIEWS = ['capture', 'annotate'];

const cxShotHTML = (s) =>
  `<div class="cap win ed-shot" data-cap="lab" data-armed role="img" aria-label="${esc(s.alt)}" style="--ar:1.5319;--cw:1;--ch:1;--cx:0;--cy:0"><img class="t-dark" src="${s.src}-dark.webp" alt="" decoding="async" loading="lazy" width="2880" height="1880"><img class="t-light" src="${s.src}-light.webp" alt="" decoding="async" loading="lazy" width="2880" height="1880"></div>`;

const cxPlateHTML = (shots) =>
  `<div class="ed-plate dk-cx__plate" data-palette="daybreak" data-disc="0.62,0.28,1.1"><canvas class="art" aria-hidden="true"></canvas><div class="dk-cx__shots">${shots}</div></div>`;

const cxLabTag = '<span class="ed-labtag">0.3 design preview</span>';

const moreLink = `<a class="ed-quiet dk-cx__more" href="/features/computer-use#screen-capture">More on screen capture <svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>`;

function captureTabHTML() {
  const views = CAP_VIEWS.map(
    (id, i) =>
      `<button type="button" role="radio" class="dk-seg__btn" aria-checked="${i === 0}" data-cx-view="${id}">${esc(CX_SHOTS[id].label)}</button>`,
  ).join('');
  const shots = CAP_VIEWS.map(
    (id, i) =>
      `<div class="dk-cx__shot"${i === 0 ? ' data-on' : ''} data-cx-shot="${id}">${cxShotHTML(CX_SHOTS[id])}</div>`,
  ).join('');
  return `<div class="dk-cx__grid">
    <figure class="dk-cx__fig">
      <div class="dk-seg dk-cx__views" role="radiogroup" aria-label="Which part of capture to show">${views}</div>
      ${cxPlateHTML(shots)}
      <figcaption class="ed-cap"><span data-cx-cap>${esc(CX_SHOTS.capture.cap)}</span>${cxLabTag}</figcaption>
    </figure>
    <div class="dk-cx__say">
      <h3>Capture any window. Blur what’s private.</h3>
      <p>Press the shortcut from any app, mark up what matters, and send it straight into a session. Blur is drawn into the image on your computer, so the secret never leaves it.</p>
      <ul class="dk-facts">
        <li><b>⇧⌘2</b> on macOS, <b>Ctrl+Shift+2</b> on Windows and Linux</li>
        <li>Arrows, boxes, text, numbered steps, highlights, crop and blur</li>
        <li>Send now, or add it to a draft for later</li>
      </ul>
      ${moreLink}
    </div>
  </div>`;
}

function recordTabHTML() {
  return `<div class="dk-cx__grid">
    <figure class="dk-cx__fig">
      ${cxPlateHTML(`<div class="dk-cx__shot" data-on>${cxShotHTML(CX_SHOTS.record)}</div>`)}
      <figcaption class="ed-cap"><span>${esc(CX_SHOTS.record.cap)}</span>${cxLabTag}</figcaption>
    </figure>
    <div class="dk-cx__say">
      <h3>Record the bug. Pin the frames that explain it.</h3>
      <p>Recording runs from a quiet timer in your menu bar, with nothing floating over what you film. Trim the clip, pin the moments that matter and add a note to each. The agent gets those frames with their timestamps, and people in the session get the video.</p>
      <ul class="dk-facts">
        <li>Pause, resume and stop from the menu bar</li>
        <li>Draw on any paused frame with the same tools</li>
        <li>Blur a frame and the raw video stays off</li>
      </ul>
      ${moreLink}
    </div>
  </div>`;
}

const WIN_BOTS = [
  {
    id: 'pip',
    name: 'Pip',
    body: 'crab',
    colour: 'orchid',
    activity: 'working',
  },
  {
    id: 'deploy',
    name: 'Deploy Bot',
    body: 'robot',
    colour: 'daybreak',
    activity: 'needsYou',
  },
  {
    id: 'scout',
    name: 'Scout',
    body: 'squid',
    colour: 'lagoon',
    activity: 'quiet',
  },
];

/* Session windows (owner rulings 2026-11-01; docs organize/attention-surfaces.mdx "Session windows"): a Bot's Session
   opens in its own window with a Bot rail in the title bar (that Home's rail Bots, in rail order, the current Bot
   named). A face switches the same window to that Bot, each keeping its own draft. "Open in Happier" (the arrow in the
   title bar) brings the Session back to the main window as a tab. Closing every window leaves Happier in the menu bar.
   The windows are drawn with the shared app-UI kit (engines/aui.js) so they read as the real session surfaces. */
const WIN_CONVO = {
  pip: {
    sub: 'backend-server · build-box',
    pill: { tone: 'work', text: 'Working' },
    body: () =>
      auiYou('Add tests for the webhook retry path.') +
      auiSay('Writing them now. Backoff caps at 30 s, the same as the client, so I test the cap and the jitter.') +
      auiTools(
        [
          { g: 'pencil', name: 'Edit', detail: 'retryWorker.test.ts' },
          { g: 'terminal', name: 'Run', detail: 'pnpm vitest webhooks', tail: `<span class="dk-wn__run">${auiSpin}</span>` },
        ],
        { status: auiSpin },
      ),
    draft: 'Also cover a 429 from Stripe',
  },
  deploy: {
    sub: 'backend-server · studio-mac',
    pill: { tone: 'needs', text: 'Needs you' },
    body: () =>
      auiSay('Staging is green. The production deploy applies 2 migrations first.') +
      `<div class="dk-wn__ask"><p><b>Run a command</b><small>Applies 2 migrations to production</small></p><code>yarn prisma migrate deploy</code><span class="dk-wn__acts"><span class="aui-btn aui-btn--quiet">Deny</span><span class="aui-btn aui-btn--primary">Allow once</span></span></div>`,
    draft: '',
  },
  scout: {
    sub: 'analytics · studio-mac',
    pill: { tone: 'ok', text: 'Done' },
    body: () =>
      auiYou('Which index should I add to events?') +
      auiSay(`Added <code>org_id, created_at</code>. Dashboard queries on events dropped from 840 ms to 12 ms. ${auiOk('Tests passed')}`),
    draft: 'Ship it to staging',
  },
};
const winBotBody = (bot) => {
  const c = WIN_CONVO[bot.id];
  return `<div class="aui-head"><span class="aui-head__mark dk-wn__face">${faceMark(bot, 20)}</span><span class="aui-head__t"><b>${esc(bot.name)}</b><small>${esc(c.sub)}</small></span><span class="aui-pill aui-pill--${c.pill.tone}">${c.pill.tone === 'work' ? auiSpin : '<i></i>'}${esc(c.pill.text)}</span><span class="aui-head__more">${auiIcon('more', 18)}</span></div>
    <div class="aui-body dk-wn__body">${c.body()}</div>
    ${auiComposer({ placeholder: `Message ${bot.name}…`, value: c.draft ? esc(c.draft) : '', chips: [{ g: 'm:claude', label: 'Claude' }] })}`;
};
const winMainBody = () =>
  `${auiHead({ mark: 'm:claude', title: 'Fix the auth redirect loop', sub: 'web-app · studio-mac', pill: { tone: 'ok', text: 'Ready' } })}
    <div class="aui-body dk-wn__body">${auiYou('The login page loops after a refresh. Can you fix it?')}${auiSay('The guard redirected before the session was restored. It now waits for the restore, then checks the token once.')}${auiTools(
      [
        { g: 'pencil', name: 'Edit', detail: 'sessionGuard.ts' },
        { g: 'terminal', name: 'Run', detail: 'pnpm test auth' },
      ],
      { status: auiIcon('circleCheck', 15) },
    )}${auiSay(`Both redirect tests pass. ${auiOk('18 of 18')}`)}</div>
    ${auiComposer({ chips: [{ g: 'm:claude', label: 'Claude' }] })}`;

/* Settings → Desktop app → Notch, as the app draws it (docs organize/attention-surfaces.mdx "Notch preferences" and
   "Session windows"): Show the notch, Dock (Top, Left, Right, Floating), Display, When idle (Tip, Full, Hidden), Keep on
   top of full-screen apps, Show Bots, where a pressed conversation opens, and the Bot rail in Session windows. Short
   option sets are segmented controls; long ones are a value with a chevron, as the app's control rules say. */
const nsSeg = (opts, on) => `<span class="ed-seg dk-ns__seg" aria-hidden="true">${opts.map((o) => `<span${o === on ? ' data-on' : ''}>${esc(o)}</span>`).join('')}</span>`;
const nsSwitch = (on) => `<span class="aui-switch"${on ? ' data-on' : ''} aria-hidden="true"><i></i></span>`;
const nsRow = (title, sub, right, wide = false) => `<li class="aui-row${wide ? ' dk-ns__row--wide' : ''}"><span class="aui-row__t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${right}</li>`;
const nsValue = (v) => `<span class="aui-row__meta">${esc(v)}</span><span class="aui-row__chev">${auiIcon('chevR', 14)}</span>`;
const NOTCH_SETTINGS_HTML = `<div class="aui dk-ns" aria-label="Settings, Desktop app, Notch"><div class="aui-body">
  <div class="aui-group"><p class="aui-group__t">Notch</p><p class="aui-group__d">How the notch looks on this computer.</p><ul class="aui-group__sheet">
    ${nsRow('Show the notch', '', nsSwitch(true))}
    ${nsRow('Dock', '', nsSeg(['Top', 'Left', 'Right', 'Floating'], 'Top'), true)}
    ${nsRow('Display', '', nsValue('Built-in display'))}
    ${nsRow('When idle', 'A small tip until something needs you', nsSeg(['Tip', 'Full', 'Hidden'], 'Tip'), true)}
    ${nsRow('Keep on top of full-screen apps', '', nsSwitch(true))}
  </ul></div>
  <div class="aui-group"><p class="aui-group__t">Bots</p><ul class="aui-group__sheet">
    ${nsRow('Show Bots', 'A Bot that needs you always appears', nsValue('When they need you'), true)}
    ${nsRow('When I press a conversation', '', nsValue('Show it in the notch'), true)}
    ${nsRow('Bot rail in Session windows', '', nsSwitch(true))}
  </ul></div>
</div></div>`;

function windowsHTML() {
  const faces = WIN_BOTS.map(
    (b, i) => `<button type="button" class="dk-dw__face${i === 0 ? ' is-on' : ''}" data-win-bot="${b.id}" aria-pressed="${i === 0}" aria-label="Switch this window to ${esc(b.name)}">${faceMark(b, 20)}</button>`,
  ).join('');
  return `<div class="dk-cx__grid dk-wn" data-dk-wn>
    <figure class="dk-cx__fig">
      <div class="dk-desk" data-desk data-closed="false" data-docked="false">
        <div class="dk-desk__wall" aria-hidden="true"></div>
        <div class="dk-desk__bar">
          <span class="dk-desk__app"><b data-desk-app>Happier</b><span>File</span><span>Window</span></span>
          <span class="dk-desk__r"><button type="button" class="dk-desk__tray" data-desk-tray aria-expanded="false" aria-label="Happier menu">${HAPPIER_TOP}</button><span class="tnum">14:28</span></span>
        </div>
        <div class="dk-dw dk-dw--main">
          <div class="dk-dw__bar dk-wn__tabs"><span class="dk-tls" aria-hidden="true"><i></i><i></i><i></i></span>
            <span class="dk-wn__tab is-on" data-win-tab="main">Fix the auth redirect loop</span>
            <span class="dk-wn__tab">Webhook retry tests</span>
            <span class="dk-wn__tab dk-wn__tab--bot" data-win-tab="bot"><span data-win-tab-face>${faceMark(WIN_BOTS[0], 14)}</span><span data-win-tab-name>${esc(WIN_BOTS[0].name)}</span></span>
          </div>
          <div class="aui dk-wn__pane" data-win-pane="main">${winMainBody()}</div>
          <div class="aui dk-wn__pane" data-win-pane="docked" hidden></div>
        </div>
        <div class="dk-dw dk-dw--bot">
          <div class="dk-dw__rail"><span class="dk-tls" aria-hidden="true"><i></i><i></i><i></i></span><span class="dk-dw__faces" role="group" aria-label="Bot rail">${faces}</span><b class="dk-wn__name" data-win-name>${esc(WIN_BOTS[0].name)}</b><button type="button" class="dk-wn__home" data-win-dock aria-label="Open in Happier" title="Open in Happier">${IC.out}</button></div>
          <div class="aui dk-wn__pane" data-win-pane="bot">${winBotBody(WIN_BOTS[0])}</div>
        </div>
        <div class="dk-tray" data-desk-menu role="menu" aria-label="Happier menu" hidden>
          <p class="dk-tray__title">Happier</p>
          <p class="dk-tray__status"><i aria-hidden="true"></i>Connected · Sessions: 3</p>
          <div class="dk-tray__svc"><span>Studio Mac</span><span><button type="button" role="menuitem">Restart</button><button type="button" role="menuitem">Stop…</button></span></div>
          <hr>
          <button type="button" role="menuitem">Capture screen<kbd>⇧⌘2</kbd></button>
          <button type="button" role="menuitem">Record screen</button>
          <button type="button" role="menuitem" data-desk-open>Open Happier</button>
          <hr>
          <button type="button" role="menuitemcheckbox" aria-checked="true" class="is-check">Start at login</button>
          <button type="button" role="menuitem">Settings…</button>
          <button type="button" role="menuitem">Quit Happier</button>
        </div>
      </div>
      <div class="dk-desk__ctl"><span class="ed-seg" role="group" aria-label="Try the windows"><button type="button" data-win-dock-ctl aria-pressed="false">Open in Happier</button><button type="button" data-desk-toggle aria-pressed="false">Close every window</button></span><span data-desk-say aria-live="polite">Pip’s conversation in its own window. Pick another Bot from the rail.</span></div>
    </figure>
    <div class="dk-cx__say">
      <h3>A window for each conversation you are keeping an eye on.</h3>
      <p>Open any session or Bot in its own window and keep it beside your editor. A Bot’s window carries the Bot rail in its title bar: click another face and the same window switches Bot, each with its own draft. Done with it? Send it back to the main window as a tab.</p>
      <ul class="dk-facts">
        <li>Right-click a Bot in the notch: Open in window, or Open in the overlay</li>
        <li>Moving a tab out takes its draft with it; closing the window gives the tab back</li>
        <li>Several full Happier windows, each on any Home or project</li>
        <li>Close them all and Happier keeps running in the menu bar</li>
      </ul>
    </div>
  </div>`;
}

function mountWindows(sec) {
  const root = sec.querySelector('[data-dk-wn]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const desk = root.querySelector('[data-desk]');
  const say = root.querySelector('[data-desk-say]');
  const botPane = root.querySelector('[data-win-pane="bot"]');
  const dockPane = root.querySelector('[data-win-pane="docked"]');
  const mainPane = root.querySelector('[data-win-pane="main"]');
  const tabs = [...root.querySelectorAll('[data-win-tab]')];
  const faces = [...root.querySelectorAll('[data-win-bot]')];
  const nameEl = root.querySelector('[data-win-name]');
  const tabFace = root.querySelector('[data-win-tab-face]');
  const tabName = root.querySelector('[data-win-tab-name]');
  const dockCtl = root.querySelector('[data-win-dock-ctl]');
  const toggle = root.querySelector('[data-desk-toggle]');
  const tray = root.querySelector('[data-desk-tray]');
  const menu = root.querySelector('[data-desk-menu]');
  const app = root.querySelector('[data-desk-app]');
  let bot = WIN_BOTS[0];
  let docked = false;
  const setSay = (t) => { if (say) say.textContent = t; };
  const setMenu = (open) => { menu.hidden = !open; tray.setAttribute('aria-expanded', String(open)); tray.classList.toggle('is-on', open); };
  const render = () => {
    desk.dataset.docked = String(docked);
    faces.forEach((f) => { const on = f.dataset.winBot === bot.id; f.classList.toggle('is-on', on); f.setAttribute('aria-pressed', String(on)); });
    nameEl.textContent = bot.name;
    tabFace.innerHTML = faceMark(bot, 14);
    tabName.textContent = bot.name;
    botPane.innerHTML = docked ? '' : winBotBody(bot);
    dockPane.innerHTML = docked ? winBotBody(bot) : '';
    dockPane.hidden = !docked;
    mainPane.hidden = docked;
    tabs.forEach((t) => t.classList.toggle('is-on', docked ? t.dataset.winTab === 'bot' : t.dataset.winTab === 'main'));
    dockCtl.setAttribute('aria-pressed', String(docked));
    dockCtl.textContent = docked ? 'Open in window' : 'Open in Happier';
  };
  faces.forEach((f) => f.addEventListener('click', () => {
    bot = WIN_BOTS.find((b) => b.id === f.dataset.winBot) || bot;
    render();
    setSay(`Same window, now ${bot.name}. ${WIN_CONVO[bot.id].draft ? 'Its draft was waiting for you.' : 'It has its own empty draft.'}`);
  }));
  const dock = () => {
    docked = !docked;
    render();
    setSay(docked ? `${bot.name} is back in the main window as a tab.` : `${bot.name} is in its own window again.`);
  };
  root.querySelector('[data-win-dock]')?.addEventListener('click', dock);
  dockCtl?.addEventListener('click', dock);
  const setClosed = (closed) => {
    desk.dataset.closed = String(closed);
    app.textContent = closed ? 'Finder' : 'Happier';
    toggle.setAttribute('aria-pressed', String(closed));
    toggle.textContent = closed ? 'Open Happier' : 'Close every window';
    setSay(closed ? 'Every window is closed. Happier is still running in the menu bar.' : 'Your windows are back where you left them.');
    setMenu(closed);
  };
  toggle?.addEventListener('click', () => setClosed(desk.dataset.closed !== 'true'));
  tray?.addEventListener('click', () => setMenu(menu.hidden));
  root.querySelector('[data-desk-open]')?.addEventListener('click', () => setClosed(false));
}

function showcaseHTML() {
  const tabs = CX_TABS.map(
    (t, i) =>
      `<li role="presentation"><button type="button" class="ed-tabs__tab" role="tab" id="dk-cx-t-${t.id}" aria-controls="dk-cx-p-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-cx-tab="${t.id}"><span>${esc(t.label)}</span></button></li>`,
  ).join('');
  const bodies = {
    capture: captureTabHTML(),
    record: recordTabHTML(),
  };
  const panels = CX_TABS.map(
    (t, i) =>
      `<div class="dk-cx__panel" role="tabpanel" id="dk-cx-p-${t.id}" aria-labelledby="dk-cx-t-${t.id}" data-cx-panel="${t.id}"${i === 0 ? '' : ' hidden'}>${bodies[t.id]}</div>`,
  ).join('');
  return `<div class="dk-cx" data-dk-cx><ol class="ed-tabs__rail dk-cx__rail" role="tablist" aria-label="Capture and recording">${tabs}</ol>${panels}</div>`;
}

function mountShowcase(sec) {
  const root = sec.querySelector('[data-dk-cx]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const tabs = [...root.querySelectorAll('[data-cx-tab]')];
  const panels = [...root.querySelectorAll('[data-cx-panel]')];
  let active = 'capture';
  const select = (id, focus) => {
    active = id;
    tabs.forEach((t) => {
      const on = t.dataset.cxTab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    panels.forEach((p) => {
      p.hidden = p.dataset.cxPanel !== id;
    });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t.dataset.cxTab));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const n =
        tabs[
          (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length
        ];
      select(n.dataset.cxTab, true);
    });
  });

  /* capture: switch between the Capture window and the annotator */
  const views = [...root.querySelectorAll('[data-cx-view]')];
  const shots = [...root.querySelectorAll('[data-cx-shot]')];
  const capNote = root.querySelector('[data-cx-cap]');
  const show = (id, focus) => {
    views.forEach((b) => {
      const on = b.dataset.cxView === id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    shots.forEach((s) => s.toggleAttribute('data-on', s.dataset.cxShot === id));
    if (capNote) capNote.textContent = CX_SHOTS[id].cap;
  };
  views.forEach((b, i) => {
    b.addEventListener('click', () => show(b.dataset.cxView));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const n = views[(i + (e.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
      show(n.dataset.cxView, true);
    });
  });
  show(CAP_VIEWS[0]);

}

/* ═══ Themes · Glass · editor theme import ═══ */

// Colours are the app's own built-in palettes (apps/ui/sources/theme/profiles); Harbor stands in for a person's
// VS Code theme file, imported into the library.
const TH_THEMES = [
  {
    id: 'sunset',
    name: 'Sunset Dark',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#131111', base: '#191717', elev: '#221C1C', sel: '#292121', user: '#292423', line: 'rgba(255,255,255,0.07)', fg: '#EFEFEF', fg2: '#9A918C', fg3: '#6C625D', acc: '#D06A49', ok: '#66DC7E', warn: '#E0B65A', bad: '#D06A49', kw: '#D06A49', str: '#66DC7E', fn: '#E9A06C' },
  },
  {
    id: 'tokyo',
    name: 'Tokyo Night',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#1A1B26', base: '#16161E', elev: '#202330', sel: '#24283B', user: '#282B3B', line: 'rgba(122,162,247,0.14)', fg: '#A9B1D6', fg2: '#787C99', fg3: '#545C7E', acc: '#7DCFFF', ok: '#73DACA', warn: '#E0AF68', bad: '#F7768E', kw: '#7AA2F7', str: '#73DACA', fn: '#BB9AF7' },
  },
  {
    id: 'monokai',
    name: 'Monokai Pro',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#221F22', base: '#2D2A2E', elev: '#403E41', sel: '#403E41', user: '#403E41', line: 'rgba(252,252,250,0.10)', fg: '#FCFCFA', fg2: '#ABAAAA', fg3: '#727072', acc: '#FFD866', ok: '#A9DC76', warn: '#FFD866', bad: '#FF6188', kw: '#FF6188', str: '#FFD866', fn: '#A9DC76' },
  },
  {
    id: 'crisp',
    name: 'Crisp Light',
    kind: 'Light',
    mode: 'light',
    t: { canvas: '#F6F6F4', base: '#FFFFFF', elev: '#FCFCFC', sel: 'rgba(10,132,255,0.08)', user: '#F2F2F0', line: 'rgba(0,0,0,0.08)', fg: '#111114', fg2: '#5A5A5F', fg3: '#6E6E73', acc: '#0A84FF', ok: '#248A3D', warn: '#B26A00', bad: '#D70015', kw: '#0A84FF', str: '#248A3D', fn: '#B26A00' },
  },
];
const TH_IMPORTED = {
  id: 'harbor',
  name: 'Harbor',
  kind: 'Imported',
  mode: 'dark',
  file: 'harbor-color-theme.json',
  t: { canvas: '#0F1E24', base: '#13252C', elev: '#1A2F37', sel: '#22404A', user: '#20363E', line: 'rgba(125,211,199,0.13)', fg: '#D5E4E1', fg2: '#86A3A0', fg3: '#5E7B78', acc: '#4FD1C5', ok: '#8BD48B', warn: '#E8C26A', bad: '#F08F7A', kw: '#4FD1C5', str: '#E8C26A', fn: '#F08F7A' },
};
const TH_TINTS = [
  { id: 'subtle', label: 'Subtle' },
  { id: 'medium', label: 'Medium' },
  { id: 'strong', label: 'Strong' },
];
const TH_SESSIONS = [
  { name: 'Fix the auth redirect loop', meta: 'web-app', state: 'done', on: true },
  { name: 'Webhook retry tests', meta: 'backend-server', state: 'run' },
  { name: 'Add the events index', meta: 'analytics', state: 'ask' },
  { name: 'Release notes', meta: 'docs', state: 'idle' },
];

const thVars = (th) =>
  Object.entries(th.t)
    .map(([k, v]) => `--t-${k}:${v}`)
    .join(';');

const thSwatch = (th) =>
  `<span class="dk-th__mini" style="${thVars(th)}" aria-hidden="true"><i class="dk-th__mini-side"></i><i class="dk-th__mini-l"></i><i class="dk-th__mini-l dk-th__mini-l--2"></i><i class="dk-th__mini-dot"></i></span>`;

const thTile = (th, on) =>
  `<button type="button" role="radio" class="dk-th__tile" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-th-pick="${th.id}">${thSwatch(th)}<span class="dk-th__tile-t"><b>${esc(th.name)}</b><small>${esc(th.kind)}</small></span></button>`;

const thImportTile = () =>
  `<button type="button" role="radio" class="dk-th__tile dk-th__tile--import" aria-checked="false" tabindex="-1" data-th-pick="import"><span class="dk-th__mini dk-th__mini--add" aria-hidden="true">${svg16('<path d="M8 3.5v9M3.5 8h9"/>')}</span><span class="dk-th__tile-t"><b>Import</b><small data-th-import-say>From VS Code or Cursor</small></span></button>`;

function themesHTML() {
  const tiles = TH_THEMES.map((th, i) => thTile(th, i === 0)).join('');
  const tints = TH_TINTS.map(
    (x, i) =>
      `<button type="button" role="radio" class="dk-seg__btn" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-th-tint="${x.id}">${esc(x.label)}</button>`,
  ).join('');
  const rows = TH_SESSIONS.map(
    (s) =>
      `<span class="dk-th__row${s.on ? ' is-on' : ''}"><i class="dk-th__st dk-th__st--${s.state}"></i><span><b>${esc(s.name)}</b><small>${esc(s.meta)}</small></span></span>`,
  ).join('');
  const first = TH_THEMES[0];
  return `<div class="dk-th" data-dk-th>
  <div class="dk-th__ctl">
    <div class="dk-th__lib" role="radiogroup" aria-label="Theme">${tiles}${thImportTile()}</div>
    <div class="dk-th__glass">
      <button type="button" role="switch" class="dk-th__switch" aria-checked="true" data-th-glass><span class="dk-th__track" aria-hidden="true"><i></i></span>Glass</button>
      <div class="dk-seg dk-th__tints" role="radiogroup" aria-label="Glass tint" data-th-tints>${tints}</div>
    </div>
  </div>
  <div class="dk-th__stage">
    <svg class="dk-th__wall" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id="dk-th-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22184f"/><stop offset="0.36" stop-color="#7d2f7c"/><stop offset="0.6" stop-color="#e2596a"/><stop offset="0.78" stop-color="#ffb26b"/></linearGradient></defs>
      <rect width="1600" height="1000" fill="url(#dk-th-sky)"/>
      <g fill="#fff"><circle cx="210" cy="120" r="3"/><circle cx="420" cy="70" r="2"/><circle cx="660" cy="150" r="2.5"/><circle cx="1380" cy="90" r="3"/><circle cx="1490" cy="210" r="2"/><circle cx="930" cy="60" r="2"/></g>
      <circle cx="1080" cy="610" r="170" fill="#ffe3a1"/>
      <path d="M0 640 220 470 380 590 560 420 780 600 960 500 1180 650 1380 470 1600 600V1000H0Z" fill="#a0407f"/>
      <path d="M0 720 180 610 360 700 600 560 820 720 1040 620 1260 740 1460 640 1600 700V1000H0Z" fill="#5d2470"/>
      <path d="M0 800 260 720 520 790 760 700 1020 800 1280 730 1600 810V1000H0Z" fill="#2c1546"/>
      <g fill="#ffb36b" opacity="0.75"><rect x="900" y="840" width="360" height="7" rx="3.5"/><rect x="960" y="880" width="240" height="6" rx="3"/><rect x="1010" y="914" width="140" height="5" rx="2.5"/></g>
    </svg>
    <div class="dk-th__win" data-th-win data-glass="true" data-tint="subtle" data-mode="${first.mode}" style="${thVars(first)}">
      <div class="dk-th__app" aria-hidden="true">
        <div class="dk-th__top"><span class="dk-tls"><i></i><i></i><i></i></span><span class="dk-th__crumb">web-app<i>/</i><b>Fix the auth redirect loop</b></span></div>
        <div class="dk-th__body">
          <div class="dk-th__side"><span class="dk-th__label">Sessions</span>${rows}</div>
          <div class="dk-th__main">
            <div class="dk-th__feed">
              <p class="dk-th__msg dk-th__msg--you">The login page loops after a refresh. Can you fix it?</p>
              <p class="dk-th__msg">The guard redirects before the session is restored. Here’s the fix:</p>
              <div class="dk-th__card"><div class="dk-th__card-h"><b>sessionGuard.ts</b><span><em class="dk-th__add">+2</em><em class="dk-th__del">−1</em></span></div><pre class="dk-th__code"><span class="dk-th__ln"><span class="k">const</span> session = <span class="k">await</span> <span class="f">restore</span>(req);</span><span class="dk-th__ln dk-th__ln--del">if (!session.token) <span class="k">return</span> <span class="f">redirect</span>(<span class="s">'/login'</span>);</span><span class="dk-th__ln dk-th__ln--add">if (!session.restored) <span class="k">return</span> <span class="f">waitForRestore</span>(req);</span><span class="dk-th__ln dk-th__ln--add">if (!<span class="f">verify</span>(session.token)) <span class="k">return</span> <span class="f">redirect</span>(<span class="s">'/login'</span>);</span></pre></div>
              <p class="dk-th__msg"><span class="dk-th__chip"><i></i>Tests passed · 18 of 18</span></p>
            </div>
            <div class="dk-th__comp"><span>Reply to Claude…</span><i>${IC.send}</i></div>
          </div>
        </div>
      </div>
      <div class="dk-th__try" data-th-try role="group" aria-label="Trying a theme" hidden><span data-th-try-say></span><button type="button" class="dk-th__try-b" data-th-revert>Revert</button><button type="button" class="dk-th__try-b dk-th__try-b--keep" data-th-keep>Keep</button></div>
    </div>
  </div>
  <p class="dk-th__note" data-th-note aria-live="polite"></p>
  <ul class="dk-th__facts">
    <li><b>18 built-in themes</b><span>Crisp, Sunset, Tokyo Night, One Dark Pro, GitHub, Catppuccin and more. Clone any of them to make it yours, and your themes follow you to every device.</span></li>
    <li><b>Your editor’s theme, imported</b><span>Bring a VS Code theme file, the same kind Cursor uses. A broken file is turned away with a reason, never half applied.</span></li>
    <li><b>Glass, layer by layer</b><span>Glass or solid for the window, title bar, sidebar, cards and menus, with one tint. Window glass needs the desktop app: a browser can’t see your desktop.</span></li>
  </ul>
</div>`;
}

function mountThemes(sec) {
  const root = sec.querySelector('[data-dk-th]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const win = root.querySelector('[data-th-win]');
  const lib = root.querySelector('.dk-th__lib');
  const glassBtn = root.querySelector('[data-th-glass]');
  const tintGroup = root.querySelector('[data-th-tints]');
  const tintBtns = [...root.querySelectorAll('[data-th-tint]')];
  const tryBar = root.querySelector('[data-th-try]');
  const trySay = root.querySelector('[data-th-try-say]');
  const note = root.querySelector('[data-th-note]');
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const S = { current: 'sunset', kept: 'sunset', glass: true, tint: 'subtle', imported: false, importing: false, justImported: false };
  const themeOf = (id) => (id === TH_IMPORTED.id ? TH_IMPORTED : TH_THEMES.find((x) => x.id === id));
  const tiles = () => [...lib.querySelectorAll('[data-th-pick]')];

  const paint = () => {
    const th = themeOf(S.current);
    for (const [k, v] of Object.entries(th.t)) win.style.setProperty(`--t-${k}`, v);
    win.dataset.mode = th.mode;
    win.dataset.glass = String(S.glass);
    win.dataset.tint = S.tint;
    tiles().forEach((b) => {
      const id = b.dataset.thPick === 'import' && S.imported ? TH_IMPORTED.id : b.dataset.thPick;
      const on = id === S.current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    glassBtn.setAttribute('aria-checked', String(S.glass));
    tintGroup.toggleAttribute('data-off', !S.glass);
    tintBtns.forEach((b) => {
      const on = b.dataset.thTint === S.tint;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.disabled = !S.glass;
    });
    const trying = S.current !== S.kept;
    tryBar.hidden = !trying;
    if (trying) trySay.innerHTML = `Trying <b>${esc(th.name)}</b>`;
    const lead = S.justImported
      ? `${TH_IMPORTED.file} checked and added to your library.`
      : trying
        ? `Trying ${th.name}. Keep it, or revert to ${themeOf(S.kept).name}.`
        : `${th.name} is in use.`;
    const tintWord = TH_TINTS.find((x) => x.id === S.tint).label.toLowerCase();
    note.textContent = `${lead} ${S.glass ? `Glass with ${tintWord} tint: your desktop shows through, frosted.` : 'Solid: the window paints its own background.'}`;
  };

  const pick = (id) => {
    S.justImported = false;
    S.current = id;
    paint();
  };

  const runImport = () => {
    if (S.importing) return;
    if (S.imported) {
      pick(TH_IMPORTED.id);
      return;
    }
    const tile = lib.querySelector('[data-th-pick="import"]');
    const say = tile.querySelector('[data-th-import-say]');
    S.importing = true;
    tile.setAttribute('aria-busy', 'true');
    tile.classList.add('is-busy');
    note.textContent = `Checking ${TH_IMPORTED.file}…`;
    window.setTimeout(
      () => {
        if (!root.isConnected) return;
        S.importing = false;
        S.imported = true;
        tile.removeAttribute('aria-busy');
        tile.classList.remove('is-busy', 'dk-th__tile--import');
        tile.querySelector('.dk-th__mini').outerHTML = thSwatch(TH_IMPORTED);
        tile.querySelector('b').textContent = TH_IMPORTED.name;
        say.textContent = 'Imported from VS Code';
        S.current = TH_IMPORTED.id;
        S.justImported = true;
        paint();
      },
      reduce ? 150 : 750,
    );
  };

  const roving = (btns, e, act) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const i = btns.indexOf(e.target.closest('button'));
    if (i < 0) return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : btns.length - 1;
    const n = btns[(i + step) % btns.length];
    n.focus();
    act(n);
  };

  const onTile = (b) => (b.dataset.thPick === 'import' ? runImport() : pick(b.dataset.thPick));
  lib.addEventListener('click', (e) => {
    const b = e.target.closest('[data-th-pick]');
    if (b) onTile(b);
  });
  lib.addEventListener('keydown', (e) => roving(tiles(), e, onTile));

  glassBtn.addEventListener('click', () => {
    S.glass = !S.glass;
    paint();
  });
  const onTint = (b) => {
    S.tint = b.dataset.thTint;
    paint();
  };
  tintGroup.addEventListener('click', (e) => {
    const b = e.target.closest('[data-th-tint]');
    if (b && !b.disabled) onTint(b);
  });
  tintGroup.addEventListener('keydown', (e) => roving(tintBtns, e, onTint));

  root.querySelector('[data-th-revert]').addEventListener('click', () => {
    S.justImported = false;
    S.current = S.kept;
    paint();
    lib.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  });
  root.querySelector('[data-th-keep]').addEventListener('click', () => {
    S.justImported = false;
    S.kept = S.current;
    paint();
    lib.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  });

  paint();
}

/* ═══ Page ═══ */

export default {
  hero: {
    layout: 'center',
    title: 'Your agents, one glance away.',
    lede: 'Dock Happier at the top, left or right edge of your screen. See which Bot needs you, approve a command, answer a question or reply, without leaving the app you’re working in.',
    // The live notch demo is the hero: the same island, docks and panel the desktop app draws.
    stage: notchHTML(),
    mount: mountNotch,
    disc: '0.5,0.42,1.1',
  },

  sections: [
    {
      type: 'ecosystem',
      label: 'Every agent you run, on macOS, Windows and Linux',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'linux', label: 'macOS, Windows & Linux' },
      ],
    },
    {
      type: 'custom',
      id: 'windows',
      eyebrow: 'Windows',
      title: 'Pull any conversation into its own window.',
      lede: 'Answer a Bot right in the notch, or open it in a window of its own beside your editor. Send it back to the main window when you are done.',
      html: windowsHTML(),
      mount: mountWindows,
    },
    {
      type: 'spotlights',
      id: 'notch-settings',
      label: 'Notch settings',
      items: [
        {
          id: 'notch-yours',
          eyebrow: 'Make it yours',
          title: 'Dock it where you look. Hide it when nothing needs you.',
          text: 'On a MacBook the notch wraps the camera. On any other screen, on Windows and Linux too, dock it at the top, on the left or right edge, or let it float. When nothing needs you it rests as a small tip, grows when you hover, and opens on a click.',
          points: [
            '<strong>Pick its screen.</strong> The built-in display, or the one you work on.',
            '<strong>Choose which Bots show.</strong> When they need you, while they work, or always.',
            '<strong>Glass that follows your theme.</strong> The desktop blurs behind it on macOS.',
          ],
          pic: { html: NOTCH_SETTINGS_HTML, ar: 0.92, w: 520 },
          cap: 'Settings, Desktop app, Notch.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'capture',
      eyebrow: 'Show, don’t describe',
      title: 'Show your agent the screen, not a paragraph about it.',
      lede: 'Capture a window with secrets blurred, or record the bug with the frames that explain it, and send it straight into a session. Rather talk? <a href="/features/voice-control">Hold a key and let Voice look at it with you</a>.',
      html: showcaseHTML(),
      mount: mountShowcase,
    },
    {
      type: 'custom',
      id: 'themes',
      eyebrow: 'Make it yours',
      title: 'Match your editor. Let your wallpaper through.',
      lede: 'Pick a built-in theme or import the one from your editor, and every surface follows: text, controls, diffs and code. Turn on glass and the window lets your desktop through, frosted just enough to read.',
      html: themesHTML(),
      mount: mountThemes,
    },
    {
      type: 'extras',
      id: 'native',
      eyebrow: 'Native touches',
      title: 'Make Happier fit the way you work',
      items: [
        {
          icon: 'sessions',
          title: 'New sessions where you want them',
          text: 'New session docks at the bottom of the window, so the page you were on stays in view. Prefer a modal or a screen of its own? Choose it in Settings.',
          href: '/features/sessions',
        },
        {
          icon: 'folder',
          title: 'Everything one step away',
          text: 'Choose how Home looks at first open, customize Home widgets and the session sidebar, reach sign-in and recovery, connect a Terminal or phone, and start a Session from your preferred composer. Hide the sidebar with ⌘B (Ctrl+B) when you need room.',
        },
        {
          icon: 'bell',
          title: 'Notifications you can act on',
          text: 'Allow a command or answer a question right from the system notification.',
          href: '/features/actions',
        },
        {
          icon: 'sound',
          title: 'Hear which one needs you',
          text: 'An urgent tone when a session asks for permission, a soft one when it finishes. Pick from a dozen Happier tones, or add your own.',
        },
        {
          icon: 'keyboard',
          title: 'Keyboard first',
          text: 'Hold ⌘, or Ctrl on Windows and Linux, to see every shortcut on screen. Rebind any of them, or give an Action a key of its own.',
          href: '/features/actions#shortcuts',
        },
        {
          icon: 'file',
          title: 'Quick Look',
          text: 'Preview a file from a session with macOS Quick Look, without opening another app.',
        },
        {
          icon: 'search',
          title: 'Search everything',
          text: 'Press ⌘K, or Ctrl+K, to find commands, sessions, projects, settings, messages, files and commits in one list.',
          href: '/features/search',
        },
        {
          icon: 'bot',
          title: 'A Bot on your desktop',
          text: 'Keep one of your Bots on screen as a small pet that shows what it’s up to.',
          href: '/features/bots',
        },
        {
          icon: 'lock',
          title: 'Direct, encrypted connection',
          text: 'The app reaches your machines over a direct encrypted tunnel, and uses a relay only when it has to.',
        },
        {
          icon: 'team',
          title: 'Set up by your IT team',
          text: 'Admins can install a machine policy file so every computer starts with your team’s defaults.',
          href: '/features/teams',
        },
        {
          icon: 'server',
          title: 'Set up your machines from the app',
          text: 'The setup wizard installs Happier on this computer, adds a server over SSH, and runs your own relay, step by step, with no terminal.',
          href: '/features/machines',
        },
        {
          icon: 'devices',
          title: 'Several windows, several Homes',
          text: 'Open more full Happier windows, each on any Home or project. Quit closes them all at once.',
          href: '#windows',
        },
        {
          icon: 'rocket',
          title: 'Starts with your computer',
          text: 'Turn on Start at login and install updates from the menu bar when they’re ready.',
        },
      ],
    },
    {
      type: 'faq',
      eyebrow: 'Questions',
      title: 'Desktop app FAQ.',
      items: [
        [
          'My computer has no notch. Does this still work?',
          'Yes. Dock the notch to the top, left or right edge of any screen, or let it float. On Windows, Linux and external displays it’s a floating island you can drag anywhere.',
        ],
        [
          'What can I do from the notch without opening Happier?',
          'Allow a command once or always, deny it, answer a Bot’s question, and reply to a Bot in place. Right-click any Bot to open its conversation in a window instead. Workflow Runs, Reviews and Triage items you follow sit in the same list: a running Workflow shows its step, and a step or Review waiting on you opens with one button.',
        ],
        [
          'Will it cover my full-screen apps?',
          'Only if you want it to. Turn on “Keep on top of full-screen apps” in the desktop settings, or leave it off and the notch stays out of the way.',
        ],
        [
          'Does blur really keep secrets off the server?',
          'Yes. Blur is drawn into the image on your computer before it’s attached, so the original pixels are never uploaded.',
        ],
        [
          'What happens when I close every window?',
          'Happier keeps running in the menu bar. From there you can capture or record your screen, manage background services, and open the app again.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep every agent at the top of your screen.',
    text: 'The Happier desktop app for macOS, Windows and Linux. Open source and end-to-end encrypted.',
  },
};
