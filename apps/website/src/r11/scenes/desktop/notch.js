// The app's real notch, drawn at its own size: a black body on the edge of a screen with concave shoulders, Bot faces on one side of
// the camera and the waiting time on the other, and the open panel with its rows, approval cards, Keep open and the conversation in
// place. It also floats, and docks to the left edge. The opening uses one; the desk uses three that share one model, so an answer on
// one screen is an answer on all of them.
import { STILL } from '../scene.js';
import { IC, esc, faceMark } from './faces.js';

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

/** One person's work: every notch that shares it shows the same Bots and the same questions. */
export const share = () => ({ m: freshModel(), answered: {}, draws: [], seconds: { deploy: 72, scout: 185 } });

/** A screen with the notch on it. `behind` is what the person has open, `bar` the bar along its top or its foot. */
export const screenHTML = (dock, behind, bar) => `<div class="dk-scr" data-dk-scr data-dock="${dock}">
  <div class="dk-scr__wall" aria-hidden="true"></div>
  ${bar}${behind}
  ${dock === 'top' ? '<div class="dk-hw" aria-hidden="true"><i></i></div>' : ''}
  <div class="dk-is" data-dk-is data-dock="${dock}" data-open="false" data-view="list" role="group" aria-label="Happier notch"><div class="dk-is__clip">${statusRowHTML(freshModel(), { dock, open: false })}</div></div>
  <div class="dk-swin" data-dk-swin hidden></div>
  <div class="dk-menu" data-dk-menu role="menu" hidden></div>
</div>`;

/** Makes one screen's notch work. `cap` is how tall its list may open, 'first' for just the first
 *  question (a small screen; the rest is a scroll away); `width` is how wide it opens; `onUse` runs the first time somebody touches it. */
export function mountNotch(root, { dock = 'top', shared = share(), cap = Infinity, width = OPEN_WIDTH, onUse = () => {}, onAnswer = () => {} } = {}) {
  const scr = root.querySelector('[data-dk-scr]');
  const is = root.querySelector('[data-dk-is]');
  const swin = root.querySelector('[data-dk-swin]');
  const menu = root.querySelector('[data-dk-menu]');

  const S = {
    dock,
    open: false,
    pinned: false,
    view: null,
    win: null,
    draft: '',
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

  const bot = (id) => shared.m.bots.find((b) => b.id === id);
  const subject = (id) => bot(id) || shared.m.sessions.find((s) => s.id === id);
  const statusRow = () => statusRowHTML(shared.m, S);

  /* ── open panel: Bot rows with their asks, then Sessions. An asking Bot's row is the whisper line (its name and
     where it runs) over the ask card, whose question is the title (Quiet forms). ── */
  const botRow = (b) => {
    const asking = b.ask && !shared.answered[b.id] ? 1 : 0;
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
      ${it.open ? `<div class="dk-item__act"><button type="button" class="dk-pill dk-pill--primary" data-act="step" data-id="${it.id}">${esc(it.open)}</button></div>` : ''}
    </div>`;

  const askCard = (b) => {
    const a = b.ask;
    const done = shared.answered[b.id];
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
    const asking = shared.m.bots.filter((b) => b.ask);
    const rest = shared.m.bots.filter((b) => !b.ask);
    // A held item closes the needs-you band after the asks; the rest keep their place among the rows.
    const items = shared.m.items || [];
    const held = items.filter((it) => it.needs);
    const quiet = items.filter((it) => !it.needs);
    return `${asking.map((b) => `<div class="dk-grp">${botRow(b)}${askCard(b)}</div>`).join('')}${held.map(itemRow).join('')}
      <div class="dk-grp dk-grp--rows">${rest.slice(0, 1).map(botRow).join('')}${quiet.slice(0, 1).map(itemRow).join('')}${rest.slice(1).map(botRow).join('')}${shared.m.sessions.map(sessionRow).join('')}${quiet.slice(1).map(itemRow).join('')}</div>`;
  };

  const turns = (id) =>
    (shared.m.convo[id] || [])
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
        <span class="dk-swin__faces">${shared.m.bots.map((b) => `<button type="button" class="dk-swin__face${b.id === id ? ' is-on' : ''}" data-act="window" data-id="${b.id}" aria-label="${esc(b.name)}" title="${esc(b.name)}">${faceMark(b, 20)}</button>`).join('')}</span>
      </div>
      <div class="dk-swin__head"><b>${esc(s.name)}</b><small>${esc(s.ctx)}</small></div>
      <div class="dk-swin__turns">${turns(id)}${isBot && s.ask && !shared.answered[id] ? askCard(s) : ''}</div>
      <div class="dk-swin__comp"><span>Message ${esc(s.name)}…</span><i>${IC.send}</i></div>`;
  };

  /* ── geometry: the body morphs between rest and open; the status row keeps its place on screen ── */
  const tallest = () => { const first = is.querySelector('.dk-panel__in > .dk-grp'); return cap !== 'first' ? cap : first?.querySelector('.dk-ask') ? first.offsetTop + first.offsetHeight + 12 : 220; };
  const layout = () => {
    const sw = scr.clientWidth;
    const sh = scr.clientHeight;
    const row = is.querySelector('[data-srow]');
    const panel = is.querySelector('[data-panel]');
    const panelIn = is.querySelector('[data-panel-in]');
    if (!row) return;
    const mbH = THICKNESS;
    const panelW = Math.min(width, sw - 24);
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
        H = Math.min(natural, sh - mbH - 24, tallest());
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
        const ph = Math.min(natural, sh - top - THICKNESS - 14, tallest());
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
    // It moves by transform, so growing out of its edge never counts as a layout shift. The first placing isn't a movement.
    const first = !is.dataset.laid;
    if (first) is.style.transition = 'none';
    is.style.left = is.style.top = '0px';
    is.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    if (first) { void is.offsetWidth; is.style.transition = ''; }
    // From here the script owns the geometry; until then the stylesheet draws the same resting notch.
    is.dataset.laid = '1';
    row.style.transform = `translateX(${Math.round(shift)}px)`;
    // The pin needs its own room at the band's end; without it, it moves over the panel's corner.
    is.dataset.pinCorner = String(S.open && S.dock !== 'left' && shift + rowW + 36 > W);
  };

  /* ── render ── */
  const all = () => shared.draws.forEach((draw) => draw());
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
    const scrolled = is.querySelector('[data-panel]')?.scrollTop || 0;
    is.innerHTML = `<div class="dk-is__clip">${statusRow()}${pin}${panel}</div>`;
    if (S.win) {
      swin.hidden = false;
      swin.innerHTML = windowHTML(S.win);
    } else {
      swin.hidden = true;
      swin.innerHTML = '';
    }
    layout();
    const list = is.querySelector('[data-panel]');
    if (list) { list.scrollTop = scrolled; more(list); list.onscroll = () => more(list); }
    if (focusKey) {
      const el = is.querySelector(focusKey);
      if (el) el.focus({ preventScroll: true });
    }
  };
  /** The list goes on below its edge: it fades there until you reach the end. */
  const more = (list) => list.toggleAttribute('data-more', list.scrollHeight - list.clientHeight - list.scrollTop > 6);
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
    if (!b || !b.ask || shared.answered[id]) return;
    onAnswer();
    shared.answered[id] = label;
    all();
    later(
      () => {
        const denied = label === 'Deny';
        if (b.ask.kind === 'permission') {
          shared.m.convo[id].push({
            who: 'bot',
            text: denied
              ? 'Stopped before the migration. Nothing changed on staging.'
              : 'Running the migration on staging now.',
          });
          b.line = denied
            ? 'Stopped before the migration'
            : 'Running the staging migration';
        } else {
          shared.m.convo[id].push(
            { who: 'you', text: label },
            { who: 'bot', text: 'Got it. Adding that index now.' },
          );
          b.line = 'Adding the index';
        }
        b.activity = denied ? 'quiet' : 'working';
        b.age = 'now';
        b.ask = null;
        delete shared.answered[id];
        all();
      },
      STILL ? 300 : 1100,
    );
  };

  const send = (id, text) => {
    const t = text.trim();
    if (!t) return;
    (shared.m.convo[id] = shared.m.convo[id] || []).push({ who: 'you', text: t });
    S.draft = '';
    const b = bot(id);
    if (b) {
      b.activity = b.ask ? b.activity : 'working';
      b.line = b.ask ? b.line : 'Working on your reply';
      b.age = 'now';
    }
    all();
    later(
      () => {
        shared.m.convo[id].push({
          who: 'bot',
          text: 'On it. I’ll post here when it’s done.',
        });
        all();
      },
      STILL ? 300 : 1200,
    );
  };

  /* ── the conversation menu: Open in a window · Open in the overlay ── */
  function openMenu(id, anchor) {
    S.menuFor = id;
    const sr = scr.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    menu.innerHTML = `<button type="button" role="menuitem" data-act="window" data-id="${id}">${IC.out}<span>Open in a window</span></button><button type="button" role="menuitem" data-act="conv-open" data-id="${id}">${IC.overlay}<span>Open in the overlay</span></button>`;
    menu.hidden = false;
    // A screen can be drawn smaller than its own pixels; the menu is placed in those.
    const k = sr.width / scr.offsetWidth || 1;
    const mw = menu.offsetWidth;
    menu.style.left = `${Math.round(Math.min(Math.max(8, (ar.left - sr.left) / k), sr.width / k - mw - 8))}px`;
    menu.style.top = `${Math.round((ar.bottom - sr.top) / k + 6)}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    S.menuFor = null;
  }

  /* ── events ── */
  root.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-act]');
    if (!t) {
      if (
        !e.target.closest?.('[data-dk-is], [data-dk-swin], [data-dk-menu]') &&
        S.open
      )
        setOpen(false);
      else closeMenu();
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
    else if (act === 'step') {
      // The real button opens that step in Happier; here the row says so.
      const it = shared.m.items.find((x) => x.id === id);
      Object.assign(it, { ask: '', needs: false, open: '', state: 'Opened in Happier' });
      all();
    } else if (act === 'window') {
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
    onUse();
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

  for (const kind of ['pointerdown', 'keydown', 'contextmenu']) root.addEventListener(kind, () => onUse(), { once: true });
  shared.draws.push(render);
  render();
  // Opened from outside, it doesn't close because the pointer has just left it.
  return { open: (open) => { window.clearTimeout(leaveTimer); S.leaveArmed = false; if (open !== S.open && !S.win) setOpen(open); } };
}

/** The waiting time counts on while somebody is asked, on every screen at once. */
export function countWaits(shared, roots) {
  if (STILL) return;
  setInterval(() => {
    if (document.hidden) return;
    let first = true;
    for (const b of shared.m.bots) {
      if (!b.ask) continue;
      const s = ++shared.seconds[b.id];
      b.ask.wait = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      for (const root of roots) {
        for (const node of root.querySelectorAll(`[data-ask="${b.id}"] .dk-ask__wait`)) node.textContent = b.ask.wait;
        if (first) for (const node of root.querySelectorAll('.dk-word.is-needs')) node.textContent = b.ask.wait;
      }
      first = false;
    }
  }, 1000);
}

/** The morning again: every question is open. */
export function reset(shared) {
  shared.m = freshModel(); shared.answered = {}; shared.seconds = { deploy: 72, scout: 185 };
  shared.draws.forEach((draw) => draw());
}
