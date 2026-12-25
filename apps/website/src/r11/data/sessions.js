// Round 11 · Sessions: Queue, Steer, Fork, Organize & Navigate.
// Copy grounded in apps/docs/content/docs: sessions/pending-queue, sessions/steering, sessions/session-forking,
// organize/transcript-navigation, organize/session-organization, organize/tool-timeline, sessions/new-session-shortcuts.
// Real screenshots only (public/r11/real/*-dark.webp + *-light.webp), so no design-preview tags.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { icon as auiIcon, ok as auiOk, mark as auiMark, spin as auiSpin, head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, row as auiRow, group as auiGroup, btn as auiBtn, choices as auiChoices, toggle as auiToggle, sheet as auiSheet, meter as auiMeter } from '../engines/aui.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) =>
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
      size,
      theme: theme(),
      pitch: size < 40 ? 1.8 : 2.4,
      depth: 0.9,
      accent: 0.5,
    });
  });
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const later = (fn, ms) => setTimeout(fn, reduced() ? 0 : ms);

/* ── Small inline glyphs (stroke = currentColor) ─────────────────────────────────────────────────────────────────────── */
const svg = (d, size = 14, w = 1.8) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"/>', 15, 2),
  up: svg('<path d="M12 19V5M6 11l6-6 6 6"/>', 13),
  down: svg('<path d="M12 5v14M6 13l6 6 6-6"/>', 13),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', 13),
  grip: '<svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>',
  pin: svg('<path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7"/>', 14),
  fork: svg(
    '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5"/>',
    14,
  ),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 14),
  more: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  back: svg('<path d="M15 6l-6 6 6 6"/>', 14, 2),
  file: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', 13),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>', 13),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/>', 13),
  term: svg('<path d="M5 7l5 5-5 5M12 17h7"/>', 13, 2),
  diff: svg('<path d="M12 4v8M8 8h8M8 19h8"/>', 13, 2),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 12, 2.6),
  spaces: svg('<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>', 13),
  review: svg('<circle cx="12" cy="12" r="8"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>', 13),
};
const LAYERS = svg('<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>', 15);
const CHEVR = svg('<path d="m9.5 6 6 6-6 6"/>', 14);
const mark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
// A session header as the app draws it: the Agent's mark on a small top-lit tile, the title, and a quiet meta line.
const sxHead = (id, title, meta) =>
  `<span class="sx-eng">${mark(id, 16)}</span><span class="sx-ttl"><b>${esc(title)}</b><small>${esc(meta)}</small></span>`;
const AGENT_MARK = { 'Claude Code': 'claude', Codex: 'codex', OpenCode: 'opencode' };

/* ── Tab 1 · Queue, Steer & Interrupt ────────────────────────────────────────────────────────────────────────────────── */
const MODES = [
  {
    id: 'steer',
    label: 'Steer',
    say: 'The agent reads it right away and keeps working.',
  },
  {
    id: 'queue',
    label: 'Queue',
    say: 'It waits in Pending, where you can reorder or remove it, and goes when the turn ends.',
  },
  {
    id: 'interrupt',
    label: 'Interrupt',
    say: 'Happier stops the current turn, then sends your message.',
  },
];
const QUEUED = [
  'Keep the old retry flag until the migration lands.',
  'Run the checkout e2e suite when you are done.',
];
const SUGGEST = [
  'Also cover the 409 response.',
  'Write a short note for the reviewer.',
  'Skip the snapshot tests for now.',
  'Use the existing logger, not console.',
];

const qRow = (text) => `<li class="sx-qrow">
  <span class="sx-grip" title="Drag to reorder">${I.grip}</span>
  <span class="sx-qrow__txt">${esc(text)}</span>
  <span class="sx-qrow__acts">
    <button type="button" class="sx-ib" data-q-act="up" aria-label="Move up">${I.up}</button>
    <button type="button" class="sx-ib" data-q-act="down" aria-label="Move down">${I.down}</button>
    <button type="button" class="sx-tb" data-q-act="now">Steer now</button>
    <button type="button" class="sx-ib" data-q-act="remove" aria-label="Remove">${I.x}</button>
  </span>
</li>`;

const queueHTML = () => `<div class="ssx__info" data-quiet>
    <h3>Keep talking while the agent works</h3>
    <p>Send a correction mid-turn, line up the next three steps, or stop the turn outright. Every message is saved to Pending first, so nothing is lost if the agent goes offline.</p>
    <div class="sx-modes" role="radiogroup" aria-label="While the agent is working">
      ${MODES.map((m, i) => `<button type="button" role="radio" class="sx-mode" data-mode="${m.id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><b>${m.label}</b><span>${esc(m.say)}</span></button>`).join('')}
    </div>
    <p class="sx-note" data-q-note>Pick a default in Settings → Session → Composer and sending. Long-press or right-click Send to change it for one message.</p>
  </div>
  <div class="ssx__demo">
    <div class="sx-win" data-q>
      <div class="sx-bar">${sxHead('claude', 'Checkout retry', 'Claude Code · shop · studio')}<span class="sx-state" data-q-state><i aria-hidden="true"></i>Working…</span></div>
      <div class="sx-feed" data-q-feed aria-live="polite">
        <div class="sx-m sx-m--user"><p>Make the checkout retry idempotent.</p></div>
        <div class="sx-m sx-m--agent"><p class="sx-by">${mark('claude', 12)}Claude Code</p><p>The retry fires before the first charge settles. Adding an idempotency key to the retry path.</p></div>
        <p class="sx-tools-h">${LAYERS}<b>Tool calls</b><span>· 3</span><span class="sx-tools-h__end"><em class="sx-tool__spin" role="img" aria-label="Running"></em>${CHEVR}</span></p>
        <div class="sx-tool"><span class="sx-tool__ic">${I.file}</span><b>Read</b><span>src/checkout/retry.ts</span><em class="sx-tool__ok">${I.check}</em></div>
        <div class="sx-tool"><span class="sx-tool__ic">${I.edit}</span><b>Edit</b><span>src/checkout/retry.ts</span><em><ins>+9</ins> <del>−2</del></em></div>
        <div class="sx-tool is-run"><span class="sx-tool__ic">${I.term}</span><b>Bash</b><span>pnpm test checkout</span><em class="sx-tool__spin" role="img" aria-label="Running"></em></div>
      </div>
      <div class="sx-pending">
        <div class="sx-pending__head"><b>Pending</b><span class="sx-count" data-q-count>${QUEUED.length}</span><small>Queued · drag to reorder</small></div>
        <ol class="sx-pending__list" data-q-list>${QUEUED.map(qRow).join('')}</ol>
      </div>
      <form class="sx-composer" data-q-form>
        <div class="sx-composer__box">
          <input class="sx-input" data-q-input type="text" value="${esc(SUGGEST[0])}" aria-label="Message to the session" autocomplete="off">
          <div class="sx-composer__row">
            <button type="button" class="sx-chip sx-chip--btn" data-q-to aria-label="Recipient: Lead session. Switch recipient">To <b>Lead session</b></button>
            <span class="sx-chip sx-chip--mode" data-q-modechip>Steer</span>
            <span class="sx-chip sx-chip--model">${mark('claude', 12)}Opus 5.5</span>
            <button class="sx-send" type="submit" aria-label="Send">${I.send}</button>
          </div>
        </div>
      </form>
    </div>
  </div>`;

function mountQueue(root) {
  const win = root.querySelector('[data-q]');
  const feed = win.querySelector('[data-q-feed]');
  const list = win.querySelector('[data-q-list]');
  const count = win.querySelector('[data-q-count]');
  const state = win.querySelector('[data-q-state]');
  const input = win.querySelector('[data-q-input]');
  const toBtn = win.querySelector('[data-q-to]');
  const modeChip = win.querySelector('[data-q-modechip]');
  const note = root.querySelector('[data-q-note]');
  const modes = [...root.querySelectorAll('.sx-mode')];
  let mode = 'steer';
  let toRun = false;
  let next = 1;

  const sync = () => {
    count.textContent = String(list.children.length);
  };
  const push = (html) => {
    feed.insertAdjacentHTML('beforeend', html);
    while (feed.children.length > 12) feed.firstElementChild.remove();
    feed.scrollTo({
      top: feed.scrollHeight,
      behavior: reduced() ? 'auto' : 'smooth',
    });
  };
  const user = (text, tag) =>
    push(
      `<div class="sx-m sx-m--user is-new"><p>${esc(text)}</p>${tag ? `<small>${esc(tag)}</small>` : ''}</div>`,
    );
  const agent = (text) =>
    push(`<div class="sx-m sx-m--agent is-new"><p>${esc(text)}</p></div>`);
  const flash = (label) => {
    state.lastChild.textContent = label;
    state.classList.add('is-flash');
    later(() => {
      state.lastChild.textContent = 'Working…';
      state.classList.remove('is-flash');
    }, 900);
  };
  const setMode = (id, focus = false) => {
    mode = id;
    modes.forEach((b) => {
      const on = b.dataset.mode === id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    modeChip.textContent = toRun
      ? `Delivery · ${MODES.find((m) => m.id === id).label}`
      : MODES.find((m) => m.id === id).label;
  };
  const setRecipient = (run) => {
    toRun = run;
    toBtn.innerHTML = `To <b>${run ? 'Run · Review pass' : 'Lead session'}</b>`;
    toBtn.setAttribute(
      'aria-label',
      `Recipient: ${run ? 'Review pass run' : 'Lead session'}. Switch recipient`,
    );
    const q = modes.find((b) => b.dataset.mode === 'queue');
    q.disabled = run;
    q.setAttribute('aria-disabled', String(run));
    if (run && mode === 'queue') setMode('steer');
    else setMode(mode);
    note.textContent = run
      ? 'An active Run takes Steer or Interrupt from the Delivery chip. Interrupting restarts its turn while the Run keeps going.'
      : 'Pick a default in Settings → Session → Composer and sending. Long-press or right-click Send to change it for one message.';
  };

  modes.forEach((b, i) => {
    b.addEventListener('click', () => {
      if (!b.disabled) setMode(b.dataset.mode);
    });
    b.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[
        e.key
      ];
      if (!step) return;
      e.preventDefault();
      let k = i;
      do {
        k = (k + step + modes.length) % modes.length;
      } while (modes[k].disabled);
      setMode(modes[k].dataset.mode, true);
    });
  });
  toBtn.addEventListener('click', () => setRecipient(!toRun));

  win.querySelector('[data-q-form]').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim() || SUGGEST[next % SUGGEST.length];
    input.value = SUGGEST[next++ % SUGGEST.length];
    const who = toRun ? 'Review pass' : '';
    if (mode === 'queue') {
      list.insertAdjacentHTML('beforeend', qRow(text));
      list.lastElementChild.classList.add('is-new');
      sync();
      return;
    }
    if (mode === 'interrupt') {
      push(
        `<p class="sx-sys is-new">${toRun ? 'Review pass · turn stopped, run still going' : 'Turn stopped'}</p>`,
      );
      user(
        text,
        toRun ? `To ${who} · new turn` : 'Sent after stopping the turn',
      );
      flash('Starting…');
      later(() => agent('Starting on that now.'), 700);
      return;
    }
    // Steer: lands in Pending for a moment, then the agent picks it up mid-turn.
    if (toRun) {
      user(text, `To ${who} · steered`);
      later(() => agent('Review pass: noted, checking that too.'), 700);
      return;
    }
    list.insertAdjacentHTML('beforeend', qRow(text));
    const row = list.lastElementChild;
    row.classList.add('is-landing');
    sync();
    later(() => {
      row.remove();
      sync();
      user(text, 'Steered into this turn');
      later(() => agent('Got it, folding that into this change.'), 600);
    }, 650);
  });

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-q-act]');
    if (!b) return;
    const row = b.closest('.sx-qrow');
    const act = b.dataset.qAct;
    if (act === 'up' && row.previousElementSibling)
      list.insertBefore(row, row.previousElementSibling);
    else if (act === 'down' && row.nextElementSibling)
      list.insertBefore(row.nextElementSibling, row);
    else if (act === 'remove') row.remove();
    else if (act === 'now') {
      const text = row.querySelector('.sx-qrow__txt').textContent;
      row.remove();
      user(text, 'Steered from Pending');
      later(() => agent('Picking that up in this turn.'), 600);
    }
    if (act === 'up' || act === 'down') b.focus();
    sync();
  });

  // Drag to reorder (pointer); arrows stay the keyboard path.
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.sx-grip');
    if (!grip) return;
    const row = grip.closest('.sx-qrow');
    e.preventDefault();
    row.classList.add('is-drag');
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    const move = (ev) => {
      const sibs = [...list.children].filter((r) => r !== row);
      const before = sibs.find((r) => {
        const b = r.getBoundingClientRect();
        return ev.clientY < b.top + b.height / 2;
      });
      if (before) {
        if (row.nextElementSibling !== before) list.insertBefore(row, before);
      } else if (list.lastElementChild !== row) list.appendChild(row);
    };
    const up = () => {
      row.classList.remove('is-drag');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
}

/* ── Tab 2 · Fork & Navigate ─────────────────────────────────────────────────────────────────────────────────────────── */
const SOURCE = 'Checkout retry';
const TURNS = [
  {
    user: 'Find why checkout retries double-charge.',
    agent:
      'The retry fires before the first request settles, and the two charges share no key.',
  },
  {
    user: 'Add an idempotency key to every charge.',
    agent:
      'Added a key per checkout attempt and passed it to the payment client.',
  },
  {
    user: 'Try a queue-based retry instead.',
    agent:
      'Moved retries to a queue worker. It works, but it adds a new service to run.',
  },
  {
    user: 'Too heavy. Go back to the key and add tests.',
    agent:
      'Back on the key approach. 14 tests cover duplicate and late retries.',
  },
  {
    user: 'Write the PR description.',
    agent: 'Drafted it with the root cause, the fix and the test plan.',
  },
];
const TARGETS = ['Release notes draft', 'Docs refresh'];

const fkMsg = (
  t,
  role,
) => `<div class="sx-m sx-m--${role}" data-mid="${t}-${role}" data-turn="${t}">
  <p>${esc(TURNS[t][role])}</p>
  <span class="sx-m__acts">
    <button type="button" class="sx-ib" data-fk-act="pin" aria-pressed="false" aria-label="Pin this message">${I.pin}</button>
    <button type="button" class="sx-ib" data-fk-act="fork" aria-label="Fork from this message">${I.fork}</button>
  </span>
</div>`;

const forkHTML = () => `<div class="ssx__info" data-quiet>
    <h3>Branch from any turn, then jump to the one you need</h3>
    <p>Fork from any message into a new session that keeps the conversation so far as read-only context. The original stays exactly as it was.</p>
    <ul class="sx-hints">
      <li><b>Fork</b> a message of yours to get it back in the new composer, ready to edit and resend.</li>
      <li><b>Navigate</b> lists every turn. <b>Pin</b> the ones that matter and switch to Pinned.</li>
      <li><b>Select</b> messages to copy them or send them into another session’s draft.</li>
    </ul>
  </div>
  <div class="ssx__demo">
    <div class="sx-win sx-fk" data-fk>
      <aside class="sx-nav" aria-label="Navigate">
        <div class="sx-nav__head"><b>Navigate</b>
          <div class="sx-seg sx-seg--sm" role="radiogroup" aria-label="Navigate list">
            <button type="button" role="radio" aria-checked="true" data-fk-nav="all">All</button>
            <button type="button" role="radio" aria-checked="false" data-fk-nav="pinned">Pinned</button>
          </div>
        </div>
        <ol class="sx-nav__list" data-fk-list></ol>
      </aside>
      <div class="sx-thread">
        <div class="sx-bar">${sxHead('claude', SOURCE, `Claude Code · ${TURNS.length} turns`)}<button type="button" class="sx-tb" data-fk-select aria-pressed="false">Select</button></div>
        <div class="sx-feed sx-feed--fk" data-fk-feed>${TURNS.map((_, t) => fkMsg(t, 'user') + fkMsg(t, 'agent')).join('')}</div>
        <div class="sx-selbar" data-fk-selbar hidden></div>
        <div class="sx-pop" data-fk-pop hidden role="dialog" aria-label="Fork from this message">
          <p><b>Fork from this message</b></p>
          <button type="button" class="sx-opt" data-fk-strategy="Native fork"><b>Native fork</b><span>The agent branches its own session, when it supports it.</span></button>
          <button type="button" class="sx-opt" data-fk-strategy="Replay fork"><b>Replay fork</b><span>A fresh session that gets the conversation so far as hidden context.</span></button>
          <button type="button" class="sx-tb" data-fk-cancel>Cancel</button>
        </div>
        <div class="sx-child" data-fk-child hidden></div>
      </div>
    </div>
  </div>`;

function mountFork(root) {
  const win = root.querySelector('[data-fk]');
  const feed = win.querySelector('[data-fk-feed]');
  const navList = win.querySelector('[data-fk-list]');
  const navBtns = [...win.querySelectorAll('[data-fk-nav]')];
  const selBtn = win.querySelector('[data-fk-select]');
  const selbar = win.querySelector('[data-fk-selbar]');
  const pop = win.querySelector('[data-fk-pop]');
  const child = win.querySelector('[data-fk-child]');
  const pins = new Set();
  const picked = new Set();
  let nav = 'all';
  let selecting = false;
  let forkFrom = null;
  let forkOpener = null;

  const textOf = (mid) => {
    const [t, role] = mid.split('-');
    return { t: +t, role, text: TURNS[+t][role] };
  };
  const renderNav = () => {
    navBtns.forEach((b) =>
      b.setAttribute('aria-checked', String(b.dataset.fkNav === nav)),
    );
    const items =
      nav === 'all' ? TURNS.map((_, t) => `${t}-user`) : [...pins].sort();
    navList.innerHTML = items.length
      ? items
          .map((mid) => {
            const m = textOf(mid);
            return `<li><button type="button" data-fk-jump="${mid}"><i>${m.t + 1}</i><span>${esc(m.text)}</span></button></li>`;
          })
          .join('')
      : '<li class="sx-nav__empty">Pin a message to keep it here. Pins stay on this device.</li>';
  };
  const jump = (mid) => {
    const el = feed.querySelector(`[data-mid="${mid}"]`);
    if (!el) return;
    feed.scrollTo({
      top: el.offsetTop - 10,
      behavior: reduced() ? 'auto' : 'smooth',
    });
    el.classList.remove('is-flash');
    void el.offsetWidth;
    el.classList.add('is-flash');
  };
  const renderSel = (view = 'bar') => {
    if (!selecting) {
      selbar.hidden = true;
      return;
    }
    selbar.hidden = false;
    const n = picked.size;
    if (view === 'pick') {
      selbar.innerHTML = `<span>Send ${n} to</span>${TARGETS.map((s) => `<button type="button" class="sx-tb" data-fk-to="${esc(s)}">${esc(s)}</button>`).join('')}<button type="button" class="sx-tb sx-tb--ghost" data-fk-sel-back>Back</button>`;
      return;
    }
    selbar.innerHTML = `<span data-fk-n>${n ? `${n} selected` : 'Tap messages to select'}</span>
      <button type="button" class="sx-tb" data-fk-copy ${n ? '' : 'disabled'}>Copy</button>
      <button type="button" class="sx-tb sx-tb--solid" data-fk-send ${n ? '' : 'disabled'}>Send to session</button>`;
  };
  const markdown = () =>
    [...picked]
      .sort()
      .map((mid) => {
        const m = textOf(mid);
        return `**${m.role === 'user' ? 'You' : 'Agent'}:** ${m.text}`;
      })
      .join('\n\n');
  const setSelecting = (on) => {
    selecting = on;
    picked.clear();
    selBtn.setAttribute('aria-pressed', String(on));
    selBtn.textContent = on ? 'Done' : 'Select';
    feed.classList.toggle('is-selecting', on);
    feed.querySelectorAll('.sx-m').forEach((m) => {
      m.classList.remove('is-sel');
      if (on) {
        m.setAttribute('role', 'button');
        m.tabIndex = 0;
        m.setAttribute('aria-pressed', 'false');
      } else {
        m.removeAttribute('role');
        m.removeAttribute('tabindex');
        m.removeAttribute('aria-pressed');
      }
    });
    renderSel();
  };
  const toggleMsg = (m) => {
    const mid = m.dataset.mid;
    if (picked.has(mid)) picked.delete(mid);
    else picked.add(mid);
    m.classList.toggle('is-sel', picked.has(mid));
    m.setAttribute('aria-pressed', String(picked.has(mid)));
    renderSel();
  };
  const closePop = () => {
    pop.hidden = true;
    forkFrom = null;
  };
  const openChild = (strategy) => {
    const { t, role } = textOf(forkFrom);
    // Forking a message of yours cuts before it and hands it back as a draft; forking a reply keeps it.
    const upto = role === 'user' ? t : t + 1;
    const anc = TURNS.slice(0, upto)
      .map(
        (x) =>
          `<div class="sx-m sx-m--user is-anc"><p>${esc(x.user)}</p></div><div class="sx-m sx-m--agent is-anc"><p>${esc(x.agent)}</p></div>`,
      )
      .join('');
    const draft = role === 'user' ? TURNS[t].user : '';
    closePop();
    child.innerHTML = `<div class="sx-bar"><button type="button" class="sx-tb sx-tb--ghost sx-back" data-fk-back>${I.back}<span>${SOURCE}</span></button><b>${SOURCE} (fork 1)</b><span class="sx-chip">${esc(strategy)}</span></div>
      <div class="sx-feed sx-feed--child" data-fk-cfeed>${anc || '<p class="sx-sys">Starts from the beginning of the conversation.</p>'}<p class="sx-divider"><span>Forked from ${SOURCE}</span></p></div>
      <form class="sx-composer" data-fk-cform><div class="sx-composer__box">
        <input class="sx-input" type="text" value="${esc(draft)}" placeholder="Continue in the new branch…" aria-label="Message in the forked session" autocomplete="off">
        <div class="sx-composer__row"><span class="sx-chip sx-chip--model">${mark('claude', 12)}Opus 5.5</span><button class="sx-send" type="submit" aria-label="Send">${I.send}</button></div>
      </div></form>`;
    paintMarks(child, theme());
    child.hidden = false;
    win.classList.add('is-forked');
    const cfeed = child.querySelector('[data-fk-cfeed]');
    cfeed.scrollTop = cfeed.scrollHeight;
    const inp = child.querySelector('input');
    inp.focus({ preventScroll: true });
    if (draft) inp.setSelectionRange(draft.length, draft.length);
  };

  navBtns.forEach((b) =>
    b.addEventListener('click', () => {
      nav = b.dataset.fkNav;
      renderNav();
    }),
  );
  navList.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fk-jump]');
    if (b) jump(b.dataset.fkJump);
  });
  selBtn.addEventListener('click', () => {
    closePop();
    setSelecting(!selecting);
  });

  feed.addEventListener('click', (e) => {
    const act = e.target.closest('[data-fk-act]');
    const m = e.target.closest('.sx-m');
    if (!m) return;
    if (act && act.dataset.fkAct === 'pin') {
      const mid = m.dataset.mid;
      if (pins.has(mid)) pins.delete(mid);
      else pins.add(mid);
      act.setAttribute('aria-pressed', String(pins.has(mid)));
      m.classList.toggle('is-pinned', pins.has(mid));
      renderNav();
      return;
    }
    if (act && act.dataset.fkAct === 'fork') {
      forkFrom = m.dataset.mid;
      forkOpener = act;
      pop.hidden = false;
      pop.querySelector('[data-fk-strategy]').focus({ preventScroll: true });
      return;
    }
    if (selecting) toggleMsg(m);
  });
  feed.addEventListener('keydown', (e) => {
    if (!selecting || (e.key !== 'Enter' && e.key !== ' ')) return;
    const m = e.target.closest('.sx-m');
    if (m && e.target === m) {
      e.preventDefault();
      toggleMsg(m);
    }
  });

  pop.addEventListener('click', (e) => {
    const s = e.target.closest('[data-fk-strategy]');
    if (s) openChild(s.dataset.fkStrategy);
    else if (e.target.closest('[data-fk-cancel]')) {
      closePop();
      forkOpener?.focus();
    }
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closePop();
      forkOpener?.focus();
    }
  });

  child.addEventListener('click', (e) => {
    if (!e.target.closest('[data-fk-back]')) return;
    child.hidden = true;
    child.innerHTML = '';
    win.classList.remove('is-forked');
    forkOpener?.focus({ preventScroll: true });
  });
  child.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = child.querySelector('input');
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    const cfeed = child.querySelector('[data-fk-cfeed]');
    cfeed.insertAdjacentHTML(
      'beforeend',
      `<div class="sx-m sx-m--user is-new"><p>${esc(text)}</p></div>`,
    );
    later(() => {
      cfeed.insertAdjacentHTML(
        'beforeend',
        '<div class="sx-m sx-m--agent is-new"><p>Working on it in this branch. The original session is unchanged.</p></div>',
      );
      cfeed.scrollTo({
        top: cfeed.scrollHeight,
        behavior: reduced() ? 'auto' : 'smooth',
      });
    }, 600);
    cfeed.scrollTo({
      top: cfeed.scrollHeight,
      behavior: reduced() ? 'auto' : 'smooth',
    });
  });

  selbar.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-fk-send')) renderSel('pick');
    else if (b.hasAttribute('data-fk-sel-back')) renderSel();
    else if (b.hasAttribute('data-fk-copy')) {
      let ok = false;
      try {
        await navigator.clipboard.writeText(markdown());
        ok = true;
      } catch {
        ok = false;
      }
      b.textContent = ok ? 'Copied as Markdown' : 'Copy unavailable here';
    } else if (b.dataset.fkTo) {
      const n = picked.size;
      selbar.innerHTML = `<div class="sx-draft"><p class="sx-draft__to">Added to the <b>${esc(b.dataset.fkTo)}</b> draft</p>
        <pre>${esc(`Here are ${n} message${n === 1 ? '' : 's'} from ${SOURCE}:\n\n${markdown()}`)}</pre>
        <p class="sx-draft__foot">Nothing is sent until you press Send there.</p>
        <button type="button" class="sx-tb" data-fk-sel-done>Done</button></div>`;
    } else if (b.hasAttribute('data-fk-sel-done')) setSelecting(false);
  });

  renderNav();
}

/* ── Tab 3 · Tool timeline & Organize ────────────────────────────────────────────────────────────────────────────────── */
const LEVELS = ['Title', 'Summary', 'Full'];
const TOOLS = [
  { name: 'Read', ic: 'file', ms: '0.1s', sum: 'src/checkout/retry.ts', full: '142 lines' },
  { name: 'Grep', ic: 'search', ms: '0.3s', sum: '"chargeCard(" in src/', full: '3 matches in 2 files' },
  {
    name: 'Edit',
    ic: 'edit',
    ms: '0.2s',
    sum: 'src/checkout/retry.ts',
    full: '- await chargeCard(cart)\n+ await chargeCard(cart, { idempotencyKey })',
  },
  {
    name: 'Edit',
    ic: 'edit',
    ms: '0.2s',
    sum: 'src/payments/client.ts',
    full: "+ headers['Idempotency-Key'] = idempotencyKey",
  },
  { name: 'Bash', ic: 'term', ms: '2.1s', sum: 'pnpm test checkout', full: '✓ 14 passed (2.1s)' },
  {
    name: 'Diff',
    ic: 'diff',
    ms: '',
    sum: '2 files changed',
    full: 'src/checkout/retry.ts  +9 −2\nsrc/payments/client.ts  +9 −2',
  },
];
// Full detail: diff lines tinted the way the app's tool rows show them.
const fullHTML = (text) =>
  text
    .split('\n')
    .map((l) => `<span class="${/^\+/.test(l) ? 'ln-add' : /^-/.test(l) ? 'ln-del' : 'ln'}">${esc(l)}</span>`)
    .join('\n');
const TOOL_GLYPH = { file: 'eye', search: 'search', edit: 'pencil', term: 'terminal', diff: 'branch' };
const COLORS = ['blue', 'green', 'orange', 'yellow', 'red', 'indigo', 'purple'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const organizeHTML = () => `<div class="ssx__info ssx__info--wide" data-quiet>
    <h3>Choose how much detail you see, and keep a long list in order</h3>
    <p>Show each tool call as its name, a one-line summary or full detail. Keep related sessions in nested folders, pin the ones you return to, and save filtered views as spaces. Your arrangement follows you to your phone.</p>
  </div>
  <div class="ssx__duo">
    <div class="sx-tlw" data-tl data-level="1">
      <div class="sx-tlw__bar"><span>Tool detail</span>
        <div class="sx-seg sx-seg--sm" role="radiogroup" aria-label="Tool detail level">${LEVELS.map((l, i) => `<button type="button" role="radio" aria-checked="${i === 1}" tabindex="${i === 1 ? 0 : -1}" data-tl-lv="${i}">${l}</button>`).join('')}</div>
      </div>
      <div class="aui sx-tlwin">
        ${auiHead({ mark: 'm:claude', title: 'Checkout retry', sub: 'Claude Code · shop · studio' })}
        <div class="aui-feed" role="log" aria-label="The session transcript"><div class="aui-feed__in">
          ${auiYou('Make the checkout retry idempotent.')}
          ${auiTools(TOOLS.map((t) => ({ g: TOOL_GLYPH[t.ic], name: t.name, detail: esc(t.sum), body: `<pre class="sx-tlfull">${fullHTML(t.full)}</pre>` })), { status: auiIcon('circleCheck', 15) })}
          ${auiSay(`Fixed the double charge. Every retry now reuses the first attempt’s key. ${auiOk('14 passed')}`)}
        </div></div>
      </div>
      <p class="sx-card__foot">Set a default and per-tool overrides in Settings → Session → Tool Rendering.</p>
    </div>
    <div class="aui sx-org" data-org></div>
  </div>`;

function mountTimeline(root) {
  const card = root.querySelector('[data-tl]');
  const lvs = [...card.querySelectorAll('[data-tl-lv]')];
  const set = (v, focus) => {
    card.dataset.level = String(v);
    lvs.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === v));
      b.tabIndex = i === v ? 0 : -1;
      if (i === v && focus) b.focus();
    });
  };
  lvs.forEach((b, i) => {
    b.addEventListener('click', () => set(i));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      set((i + d + lvs.length) % lvs.length, true);
    });
  });
}

function mountOrganize(root) {
  const el = root.querySelector('[data-org]');
  const S = {
    space: 'all',
    tag: null,
    menu: null,
    setup: null,
    projects: {
      shop: { color: 'orange', machine: 'studio' },
      docs: { color: null, machine: 'build-box' },
    },
    rows: [
      {
        id: 'a',
        title: 'Checkout retry',
        project: 'shop',
        agent: 'Claude Code',
        age: 'now',
        tags: ['needs-review'],
        pinned: true,
        color: null,
      },
      {
        id: 'b',
        title: 'Payments client cleanup',
        project: 'shop',
        agent: 'Codex',
        age: '20m',
        tags: ['flaky'],
        pinned: false,
        color: 'red',
      },
      {
        id: 'c',
        title: 'API contract migration',
        project: 'shop',
        agent: 'Codex',
        age: '2h',
        tags: [],
        pinned: false,
        color: null,
      },
      {
        id: 'd',
        title: 'Docs refresh',
        project: 'docs',
        agent: 'Claude Code',
        age: '1h',
        tags: ['needs-review'],
        pinned: false,
        color: null,
      },
      {
        id: 'e',
        title: 'Release notes draft',
        project: 'docs',
        agent: 'OpenCode',
        age: '3h',
        tags: [],
        pinned: false,
        color: 'indigo',
      },
    ],
  };
  const colorOf = (r) => r.color || S.projects[r.project].color;
  const visible = (r) =>
    (S.space === 'all' || r.tags.includes('needs-review')) &&
    (!S.tag || r.tags.includes(S.tag));

  const rowHTML = (r) => {
    const c = colorOf(r);
    const open = S.menu === r.id;
    const menu = open
      ? `<div class="sx-menu" role="menu" aria-label="${esc(r.title)}">
          <button type="button" role="menuitem" data-org-pin="${r.id}">${r.pinned ? 'Unpin Session' : 'Pin Session'}</button>
          <p class="sx-menu__label">Set color</p>
          <div class="sx-swatches">${COLORS.map((k) => `<button type="button" role="menuitemradio" aria-checked="${c === k}" aria-label="${cap(k)}${!r.color && c === k ? ' (from project)' : ''}" class="sx-sw${!r.color && c === k ? ' is-inherit' : ''}" style="--c:var(--sx-${k})" data-org-color="${r.id}:${k}"></button>`).join('')}</div>
          ${r.color ? `<button type="button" role="menuitem" data-org-color="${r.id}:">Reset color</button>` : ''}
        </div>`
      : '';
    return `<li class="sx-row${c ? ' has-c' : ''}${open ? ' is-open' : ''}" style="${c ? `--c:var(--sx-${c})` : ''}">
      <span class="sx-row__mk">${auiMark(AGENT_MARK[r.agent], 15)}</span>
      <span class="sx-row__main"><b>${esc(r.title)}</b>${r.tags.map((t) => `<button type="button" class="sx-tag${S.tag === t ? ' is-on' : ''}" data-org-tag="${t}" aria-pressed="${S.tag === t}">#${t}</button>`).join('')}</span>
      <span class="sx-row__age">${esc(r.age)}</span>
      <button type="button" class="sx-ib" data-org-menu="${r.id}" aria-haspopup="menu" aria-expanded="${open}" aria-label="More for ${esc(r.title)}">${I.more}</button>
      ${menu}
    </li>`;
  };
  const group = (label, rows, project) => {
    if (!rows.length) return '';
    const p = project && S.projects[project];
    const head = project
      ? `<p class="sx-group"><span class="sx-group__ic"${p.color ? ` style="--c:var(--sx-${p.color})"` : ''}>${auiIcon('folder', 15)}</span><b>${esc(label)}</b><small>${esc(p.machine)}</small>${auiIcon('chevD', 13)}<button type="button" class="sx-ib" data-org-new="${project}" aria-label="New session in ${esc(label)}">${I.plus}</button></p>`
      : `<p class="sx-group"><span class="sx-group__ic">${auiIcon('pin', 15)}</span><b>${esc(label)}</b><small>${rows.length}</small>${auiIcon('chevD', 13)}</p>`;
    return `${head}<ul class="sx-rows">${rows.map(rowHTML).join('')}</ul>`;
  };
  const setupHTML = () => {
    if (!S.setup) return '';
    const src = S.rows.find((r) => r.project === S.setup);
    const p = S.projects[S.setup];
    return `<div class="sx-setup" role="status">
      <p class="sx-setup__title">New session · ${esc(S.setup)}</p>
      <ul class="sx-setup__chips"><li>${esc(p.machine)}</li><li>~/code/${esc(S.setup)}</li><li>${esc(src.agent)}</li><li>Same model</li><li>Same permissions</li></ul>
      <p class="sx-setup__say">Seeded from <b>${esc(src.title)}</b>, the newest session here. Nothing runs until you send a prompt.</p>
      <button type="button" class="sx-tb" data-org-close>Close</button>
    </div>`;
  };
  const render = (focusSel) => {
    const rows = S.rows.filter(visible);
    const pinned = rows.filter((r) => r.pinned);
    const rest = rows.filter((r) => !r.pinned);
    const body =
      group('Pinned', pinned) +
      ['shop', 'docs']
        .map((p) =>
          group(
            p,
            rest.filter((r) => r.project === p),
            p,
          ),
        )
        .join('');
    const nReview = S.rows.filter((r) => r.tags.includes('needs-review')).length;
    el.innerHTML = `<div class="sx-org__h"><b>My work</b>${auiIcon('chevD', 14)}<span class="sx-org__tools" aria-hidden="true">${auiIcon('list', 16)}${auiIcon('clock', 16)}${auiIcon('search', 16)}${auiIcon('more', 16)}</span></div>
        <div class="sx-spaces" role="radiogroup" aria-label="Spaces">
          <button type="button" role="radio" aria-checked="${S.space === 'all'}" data-org-space="all">${I.spaces}<span>All sessions</span><i>${S.rows.length}</i></button>
          <button type="button" role="radio" aria-checked="${S.space === 'review'}" data-org-space="review">${I.review}<span>Needs review</span><i>${nReview}</i></button>
          <span class="sx-spaces__add" aria-hidden="true">${I.plus}Save view</span>
        </div>
      ${S.tag ? `<p class="sx-filter">Filtered by <b>#${esc(S.tag)}</b> <button type="button" class="sx-tb sx-tb--ghost" data-org-tag="${esc(S.tag)}">Reset</button></p>` : ''}
      ${setupHTML()}
      <div class="sx-list">${body || '<p class="sx-sys">No sessions match this view.</p>'}</div>
      <p class="sx-card__foot">Pins, tags, colors and spaces follow you to every device.</p>`;
    paintMarks(el, theme());
    if (focusSel) el.querySelector(focusSel)?.focus({ preventScroll: true });
  };

  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) {
      if (S.menu) {
        S.menu = null;
        render();
      }
      return;
    }
    const d = b.dataset;
    if (d.orgSpace) {
      S.space = d.orgSpace;
      S.menu = null;
      render(`[data-org-space="${S.space}"]`);
    } else if (d.orgTag) {
      S.tag = S.tag === d.orgTag ? null : d.orgTag;
      S.menu = null;
      render();
    } else if (d.orgMenu) {
      S.menu = S.menu === d.orgMenu ? null : d.orgMenu;
      render(
        S.menu
          ? '.sx-menu [role^="menuitem"]'
          : `[data-org-menu="${d.orgMenu}"]`,
      );
    } else if (d.orgPin) {
      const r = S.rows.find((x) => x.id === d.orgPin);
      r.pinned = !r.pinned;
      S.menu = null;
      render(`[data-org-menu="${r.id}"]`);
    } else if (d.orgColor !== undefined) {
      const [id, k] = d.orgColor.split(':');
      S.rows.find((x) => x.id === id).color = k || null;
      render(
        `[data-org-color="${id}:${k || colorOf(S.rows.find((x) => x.id === id)) || ''}"]`,
      );
    } else if (d.orgNew) {
      S.setup = d.orgNew;
      S.menu = null;
      render('[data-org-close]');
    } else if (b.hasAttribute('data-org-close')) {
      const p = S.setup;
      S.setup = null;
      render(`[data-org-new="${p}"]`);
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.menu) {
      const id = S.menu;
      S.menu = null;
      render(`[data-org-menu="${id}"]`);
      return;
    }
    const sw = e.target.closest('.sx-sw');
    if (sw && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const all = [...sw.parentElement.children];
      all[
        (all.indexOf(sw) + (e.key === 'ArrowRight' ? 1 : -1) + all.length) %
          all.length
      ].focus();
    }
  });
  render();
}

/* ── Showcase shell (3 tabs) ─────────────────────────────────────────────────────────────────────────────────────────── */
const TABS = [
  {
    id: 'queue',
    icon: 'chat',
    label: 'Queue, steer & interrupt',
    sub: 'Talk to a busy agent',
    html: queueHTML,
  },
  {
    id: 'fork',
    icon: 'branch',
    label: 'Fork & navigate',
    sub: 'Branch, pin, jump, send',
    html: forkHTML,
  },
  {
    id: 'organize',
    icon: 'palette',
    label: 'Tool detail & session list',
    sub: 'Detail levels, pins, tags, colors',
    html: organizeHTML,
  },
];

const showcaseHTML = () => `<div class="ssx" data-ssx>
  <div class="ssx__rail" role="tablist" aria-label="Session controls">
    ${TABS.map(
      (
        t,
        i,
      ) => `<button type="button" class="ssx__tab" role="tab" id="ssx-t-${t.id}" aria-controls="ssx-p-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">
      ${dotIcon(t.icon, 20)}<span><b>${t.label}</b><small>${t.sub}</small></span>
    </button>`,
    ).join('')}
  </div>
  <div class="ed-plate ssx__plate" data-palette="glacier" data-disc="0.5,0.18,1.05">
    <canvas class="art" aria-hidden="true"></canvas>
    ${TABS.map((t, i) => `<div class="ssx__panel ssx__panel--${t.id}" role="tabpanel" id="ssx-p-${t.id}" aria-labelledby="ssx-t-${t.id}"${i === 0 ? ' data-on' : ' hidden'}>${t.html()}</div>`).join('')}
  </div>
</div>`;

function mountShowcase(sec) {
  paintIcons(sec);
  paintMarks(sec, theme());
  const tabs = [...sec.querySelectorAll('.ssx__tab')];
  const panels = [...sec.querySelectorAll('.ssx__panel')];
  const select = (idx, focus = false) => {
    const cur = (idx + tabs.length) % tabs.length;
    tabs.forEach((t, k) => {
      t.setAttribute('aria-selected', String(k === cur));
      t.tabIndex = k === cur ? 0 : -1;
    });
    panels.forEach((p, k) => {
      p.toggleAttribute('data-on', k === cur);
      p.hidden = k !== cur;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (e) => {
      const to = {
        ArrowRight: i + 1,
        ArrowLeft: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        select(to, true);
      }
    });
  });
  mountQueue(panels[0]);
  mountFork(panels[1]);
  mountTimeline(panels[2]);
  mountOrganize(panels[2]);
}

/* ── Hand a session a bigger job (#bigger-jobs) ──────────────────────────────────────────────────────────────────────────
   Two ways one session takes on more than a single turn, each a small illustration of its transcript: a one-off
   multi-stage Workflow the agent drafts and runs live (the full journey plays at /features/workflows#in-session), and Code
   Mode, where the agent writes one script that chains MCP tools and Happier Actions inside one Script card
   (/features/plugins#code-mode). Truth: workflow.run.start (origin Session, ordinary start
   approval) and the built-in Workflows skill; Code Mode's Script card nests every inner call, and each call keeps its own
   approval setting. The figures match the plugins page's example task. */
const BJ_STATE = { done: 'Done', run: 'Running', idle: 'Queued' };
const BJ_STAGES = [
  ['done', 'Research', 'Claude Code'],
  ['run', 'Implement', '2 lanes in parallel'],
  ['idle', 'Review', 'Codex + Antigravity'],
  ['idle', 'Verify', 'Claude Code'],
];
const BJ_CALLS = [
  [mark('sentry', 14), 'sentry.search_issues', '', 'Done'],
  [mark('github', 14), 'github.list_pull_requests', '', 'Done'],
  [mark('github', 14), 'github.get_pull_request_files', '×14', 'Done'],
  [dotIcon('machines', 14), 'happier.machines.list', '', 'Allowed'],
];
const biggerHTML = () => `<div class="sbj" data-sbj>
  <article class="sbj__card">
    <div class="ed-plate sbj__plate" data-palette="daybreak" data-disc="0.5,0.3,1.05">
      <canvas class="art" aria-hidden="true"></canvas>
      <figure class="sbj__win" aria-label="A one-off Workflow running inside a session (illustration)">
        <div class="sbj__bar">${mark('claude', 16)}<b>Fix checkout</b><small>Claude Code</small></div>
        <p class="sbj__you">Fix the flaky checkout test. Have Codex and Antigravity review it before you finish.</p>
        <div class="sbj__box">
          <p class="sbj__bh">${dotIcon('workflow', 14)}<b>Workflow</b><span>one-off · started by you</span></p>
          <ol>${BJ_STAGES.map(([st, n, who], i) => `<li data-st="${st}" style="--i:${i}"><i></i><b>${n}</b><span>${who}</span><em>${BJ_STATE[st]}</em></li>`).join('')}</ol>
          <p class="sbj__acts"><span>Pause run</span><span>Steer a step</span><span class="sbj__acts-save">Save as Workflow</span></p>
        </div>
      </figure>
    </div>
    <h3>Multi-stage jobs, live in your thread</h3>
    <p>Ask for a bigger job and your agent drafts the stages. Approve the start, then watch every subagent work: steer or pause any step, get one clean result back, and press Save as Workflow to run it on every PR.</p>
    <p class="sbj__links"><a href="/features/workflows#in-session">Watch a one-off Workflow run<span aria-hidden="true"> →</span></a></p>
  </article>
  <article class="sbj__card">
    <div class="ed-plate sbj__plate" data-palette="glacier" data-disc="0.5,0.3,1.05">
      <canvas class="art" aria-hidden="true"></canvas>
      <figure class="sbj__win" aria-label="A Code Mode script inside a session (illustration)">
        <div class="sbj__bar">${mark('claude', 16)}<b>Checkout errors</b><small>Claude Code · Code Mode</small></div>
        <p class="sbj__you">Which open PRs touch the recent errors, and how many machines can take a repro?</p>
        <div class="sbj__box">
          <p class="sbj__bh"><code>{ }</code><b>Script</b><span>17 calls · 1 approval</span></p>
          <ol>${BJ_CALLS.map(([ic, call, x, st], i) => `<li data-st="${st === 'Allowed' ? 'ask' : 'done'}" style="--i:${i}">${ic}<code>${call}</code>${x ? `<small>${x}</small>` : ''}<em>${st}</em></li>`).join('')}</ol>
          <p class="sbj__log">› 212 errors × 14 PRs</p>
        </div>
        <p class="sbj__ans">Two open PRs touch the recent errors: <b>#482</b> and <b>#491</b>. 3 machines can take a repro.</p>
      </figure>
    </div>
    <h3>Code Mode: chain every tool in one script</h3>
    <p>Instead of a dozen tool turns, Claude or Codex writes one short script that calls your MCP servers and Happier Actions, filters on your machine and returns only the answer. Each inner call keeps its own approval, all inside one Script card.</p>
    <p class="sbj__links"><a href="/features/plugins#code-mode">Smart MCP &amp; Code Mode<span aria-hidden="true"> →</span></a></p>
  </article>
</div>`;

function mountBigger(sec) {
  paintIcons(sec);
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-sbj]');
  if (reduced() || typeof IntersectionObserver !== 'function') return;
  root.setAttribute('data-armed', '');
  const io = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      root.setAttribute('data-play', '');
      io.disconnect();
    },
    { threshold: 0.3 },
  );
  io.observe(root);
}

/* ── Answers you can see (#rich-transcript) ──────────────────────────────────────────────────────────────────────────────
   One session, three kinds of reply that render as visuals in the transcript, not as raw text: a Mermaid diagram (bundled
   runtime, every client including iOS and Android: apps/markdown.mdx), and two Session visuals an agent posts through
   session.board.item.upsert, a declarative chart whose bar, line and area styles share one renderer, and a live widget
   (sessions/session-board.mdx "Session visuals", plugins/ui/ui-artifacts.mdx). New visuals land in the transcript; Pin puts
   the same item on the session's Board and Unpin leaves it in the transcript. Styles live in /features/sessions (.srt). */
const RT = {
  diagram: {
    label: 'Mermaid diagram',
    you: 'Draw how a checkout retry flows now.',
    say: 'Here is the retry path after the fix. A retry reuses the first attempt’s key, so the charge can only land once.',
    kind: 'Diagram · Mermaid',
    title: 'Checkout retry',
  },
  chart: {
    label: 'Chart',
    you: 'Chart p95 and p50 checkout latency for the last 7 days.',
    say: 'Latency dropped after the idempotency fix shipped on Friday.',
    kind: 'Session visual · Chart',
    title: 'Checkout latency, ms',
  },
  live: {
    label: 'Live widget',
    you: 'Keep a live view of the e2e run here.',
    say: 'Here is a live widget for the run. It updates as each suite finishes.',
    kind: 'Session visual · Live widget',
    title: 'e2e · checkout-retry',
  },
};
const RT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RT_SERIES = [
  ['p95', [420, 410, 436, 398, 214, 192, 184]],
  ['p50', [182, 176, 184, 171, 112, 104, 101]],
];
const RT_SUITES = [['checkout', 24], ['payments', 31], ['auth', 18], ['cart', 22]];
const ARROW_M = '<marker id="srt-ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z"/></marker>';
const rtNode = (x, y, w, t, sub) =>
  `<g class="srt-dg__n"><rect x="${x}" y="${y}" width="${w}" height="46" rx="11"/><text x="${x + w / 2}" y="${y + (sub ? 20 : 27)}">${t}</text>${sub ? `<text class="s" x="${x + w / 2}" y="${y + 35}">${sub}</text>` : ''}</g>`;
const diagramSVG = () => `<svg class="srt-dg" viewBox="0 0 624 224" role="img" aria-label="Flowchart: Checkout submit, then Charge settled? If no, Retry with the same key, which dedupes into Charge once. If yes, Charge once, then Order confirmed.">
    <defs>${ARROW_M}</defs>
    <g class="srt-dg__e">
      <path d="M130 112H178"/><path d="M230 72V47H328"/><path d="M230 152V177H328"/><path d="M405 70V151"/><path d="M480 177H560V139"/>
    </g>
    <text class="srt-dg__l" x="240" y="60">No</text><text class="srt-dg__l" x="240" y="170">Yes</text><text class="srt-dg__l" x="414" y="116">dedupes</text>
    ${rtNode(16, 89, 114, 'Checkout', 'submit')}
    <g class="srt-dg__n srt-dg__n--q"><path d="M230 72L280 112L230 152L180 112Z"/><text x="230" y="116">Settled?</text></g>
    ${rtNode(330, 24, 150, 'Retry, same key', 'idempotency key')}
    ${rtNode(330, 154, 150, 'Charge once', 'payment client')}
    <g class="srt-dg__n srt-dg__n--end">${rtNode(512, 90, 96, 'Order', 'confirmed').replace(/^<g class="srt-dg__n">|<\/g>$/g, '')}</g>
  </svg>`;
// One declarative chart, three styles: grouped bars, lines, or overlaid areas over the same long rows (x, series, value).
const chartSVG = (style) => {
  const L = 44, R = 548, T = 18, B = 168, max = 450, n = RT_DAYS.length, gw = (R - L) / n;
  const y = (v) => B - (v / max) * (B - T), cx = (i) => L + gw * (i + 0.5);
  const grid = [0, 150, 300, 450].map((v) => `<line x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}">${v}</text>`).join('');
  const days = RT_DAYS.map((d, i) => `<text class="ax ax--x" x="${cx(i)}" y="${B + 18}">${d}</text>`).join('');
  const marks = RT_SERIES.map(([k, vs], si) => {
    if (style === 'bar') return vs.map((v, i) => `<rect class="s${si}" x="${cx(i) - 15 + si * 16}" y="${y(v)}" width="14" height="${B - y(v)}" rx="3" style="--i:${i}"/>`).join('');
    const pts = vs.map((v, i) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`);
    const line = `<polyline class="s${si} ln" points="${pts.join(' ')}"/>`;
    const dots = vs.map((v, i) => `<circle class="s${si}" cx="${cx(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3"/>`).join('');
    return style === 'area' ? `<path class="s${si} ar" d="M${cx(0)},${B} L${pts.join(' L')} L${cx(n - 1)},${B} Z"/>${line}` : `${line}${dots}`;
  }).join('');
  const ship = L + gw * 4;
  return `<svg class="srt-ch srt-ch--${style}" viewBox="0 0 560 196" role="img" aria-label="Checkout latency for the last 7 days: p95 fell from about 400 to 184 ms and p50 from about 180 to 101 ms after Friday's fix.">
    <g class="grid">${grid}</g>
    <line class="ship" x1="${ship}" x2="${ship}" y1="${T - 6}" y2="${B}"/><text class="ship-l" x="${ship + 6}" y="${T + 4}">Fix shipped</text>
    ${marks}${days}
  </svg>`;
};
const liveHTML = () => `<div class="srt-live" data-rt-live>
    ${RT_SUITES.map(([name, total]) => `<div class="srt-live__row" data-total="${total}"><b>${name}</b><span class="srt-live__bar"><i></i></span><small><span data-n>0</span>/${total}</small></div>`).join('')}
    <p class="srt-live__sum"><i aria-hidden="true"></i><span data-rt-sum>Starting…</span></p>
  </div>`;
const PIN = svg('<path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7"/>', 13);
// The visual, its caption and both messages change with the tab; each keeps the height of its tallest version
// (engines/reserve.js), so switching never resizes the session window. Ghost visuals carry no ids or hooks.
const rtBodies = () => [diagramSVG(), chartSVG('bar'), liveHTML()].map((h) => `<div class="srt__body">${h.replace(/<defs>.*?<\/defs>/s, '').replace(/ data-rt-[a-z]+(="[^"]*")?/g, '')}</div>`);
const rtFoot = (view) => `${esc(RT_FOOT[view])}${view === 'chart' ? '<span class="srt__lg"><i class="s0"></i>p95<i class="s1"></i>p50</span>' : ''}`;
const richHTML = () => `<div class="srt" data-rt data-view="diagram">
    <div class="srt__top" data-quiet>
      <div class="srt__tabs" role="tablist" aria-label="What the reply renders">
        ${Object.entries(RT).map(([k, v], i) => `<button type="button" role="tab" id="srt-t-${k}" aria-selected="${i === 0}" aria-controls="srt-panel"${i ? ' tabindex="-1"' : ''} data-rt-tab="${k}">${v.label}</button>`).join('')}
      </div>
      <p class="srt__hint">Every client, iOS and Android included.</p>
    </div>
    <div class="ed-plate srt__stage" id="srt-panel" role="tabpanel" aria-labelledby="srt-t-diagram" data-palette="daybreak" data-disc="0.5,0.22,1.06"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="srt__win" aria-label="A session reply that renders a visual in the transcript (illustration)">
        <div class="sx-bar">${sxHead('claude', 'Checkout retry', 'Claude Code · shop · studio')}<span class="sx-chip">Idle</span></div>
        <div class="srt__feed">
          <div class="sx-m sx-m--user"><p class="ed-reserve"><span data-rt-you>${esc(RT.diagram.you)}</span>${reserveHTML(Object.values(RT).map((v) => esc(v.you)))}</p></div>
          <div class="sx-m sx-m--agent"><p class="sx-by">${mark('claude', 12)}Claude Code</p><p class="ed-reserve"><span data-rt-say>${esc(RT.diagram.say)}</span>${reserveHTML(Object.values(RT).map((v) => esc(v.say)))}</p></div>
          <article class="srt__vis">
            <header class="srt__vh"><span class="srt__kind" data-rt-kind>${RT.diagram.kind}</span><b data-rt-title>${RT.diagram.title}</b>
              <span class="srt__style" role="radiogroup" aria-label="Chart style" data-rt-style hidden>${['bar', 'line', 'area'].map((k, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i ? -1 : 0}" data-rt-s="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</span>
              <button type="button" class="srt__pin" data-rt-pin aria-pressed="false">${PIN}<span>Pin to Board</span></button>
            </header>
            <div class="ed-reserve"><div class="srt__body" data-rt-body>${diagramSVG()}</div>${reserveHTML(rtBodies(), 'div')}</div>
            <p class="srt__foot ed-reserve"><span data-rt-foot>${rtFoot('diagram')}</span>${reserveHTML(Object.keys(RT).map(rtFoot))}</p>
          </article>
        </div>
      </figure>
    </div>
    <ul class="srt__facts" data-quiet>
      <li>${I.check}Mermaid on every client</li><li>${I.check}Bundled runtime, no CDN</li><li>${I.check}Charts, documents and live widgets</li><li>${I.check}Pin to the session’s Board</li>
    </ul>
  </div>`;
const RT_FOOT = {
  diagram: 'Rendered in the transcript by the bundled Mermaid runtime. Nothing is fetched from a CDN.',
  chart: 'A declarative chart the agent posted. Bar, line and area share one renderer.',
  live: 'A live widget: it keeps updating in place while the run goes on.',
};
function mountRich(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-rt]');
  const q = (s) => root.querySelector(s);
  const tabs = [...root.querySelectorAll('[data-rt-tab]')], styles = [...root.querySelectorAll('[data-rt-s]')];
  const panel = q('#srt-panel'), body = q('[data-rt-body]'), pinB = q('[data-rt-pin]'), styleG = q('[data-rt-style]');
  const pinned = { diagram: false, chart: false, live: false };
  let view = 'diagram', style = 'bar', timer = 0, visible = false, done = 0;
  const pinUI = () => {
    pinB.setAttribute('aria-pressed', String(pinned[view]));
    pinB.querySelector('span').textContent = pinned[view] ? 'Pinned to Board' : 'Pin to Board';
  };
  const tickLive = () => {
    clearTimeout(timer);
    const rows = [...body.querySelectorAll('.srt-live__row')];
    if (!rows.length) return;
    const paint = () => {
      let finished = 0;
      rows.forEach((r, i) => {
        const total = +r.dataset.total, n = Math.min(total, Math.round(total * Math.min(1, Math.max(0, (done - i * 3) / 9))));
        r.querySelector('[data-n]').textContent = String(n);
        r.querySelector('i').style.transform = `scaleX(${n / total})`;
        r.toggleAttribute('data-done', n === total);
        if (n === total) finished += 1;
      });
      q('[data-rt-sum]').textContent = finished === rows.length ? `All ${rows.length} suites passed · 0 failed` : `${finished} of ${rows.length} suites done · 0 failed`;
      root.toggleAttribute('data-live-done', finished === rows.length);
    };
    if (reduced()) { done = 99; paint(); return; }
    paint();
    if (!visible || view !== 'live' || done > 18) return;
    timer = setTimeout(() => { done += 1; tickLive(); }, 420);
  };
  const render = () => {
    const v = RT[view];
    root.dataset.view = view;
    q('[data-rt-you]').textContent = v.you;
    q('[data-rt-say]').textContent = v.say;
    q('[data-rt-kind]').textContent = v.kind;
    q('[data-rt-title]').textContent = v.title;
    q('[data-rt-foot]').innerHTML = rtFoot(view);
    styleG.hidden = view !== 'chart';
    body.innerHTML = view === 'diagram' ? diagramSVG() : view === 'chart' ? chartSVG(style) : liveHTML();
    pinUI();
    if (view === 'live') { done = 0; tickLive(); } else clearTimeout(timer);
  };
  const pick = (b, focus) => {
    view = b.dataset.rtTab;
    tabs.forEach((t) => { const on = t === b; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; });
    panel.setAttribute('aria-labelledby', b.id);
    if (focus) b.focus();
    render();
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault(); pick(tabs[(j + tabs.length) % tabs.length], true);
    });
  });
  const setStyle = (k, focus) => {
    style = k;
    styles.forEach((b) => { const on = b.dataset.rtS === k; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    body.innerHTML = chartSVG(style);
  };
  styles.forEach((b, i) => {
    b.addEventListener('click', () => setStyle(b.dataset.rtS));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault(); setStyle(styles[(i + d + styles.length) % styles.length].dataset.rtS, true);
    });
  });
  pinB.addEventListener('click', () => { pinned[view] = !pinned[view]; pinUI(); });
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && view === 'live') tickLive(); else clearTimeout(timer); }, { threshold: 0.3 }).observe(panel);
  }
}

/* ── Side questions (#side-questions) ────────────────────────────────────────────────────────────────────────────────────
   `/btw <question>` while the agent works: the answer rises from the composer in the Side question surface, the main turn
   keeps running, and nothing enters the main chat. Copied from the real surface (apps/ui/sources/components/sessions/
   sideQuestion/SideQuestionSurface.tsx: question as title, caption "<model> · Forked from this conversation", the run's
   read-only tool row, the answer, then Copy · Add to message · Continue as side chat) and the approved lab scenes
   (.happier/design-lab/btw-1129: ask-suggest, ask-answered, collapse-newAnswer, cont-after). Copy strings come from
   text/translations/features/sideQuestion.en.ts. Plan: .project/plans/2026-11-29-side-questions/PLAN.md (F1–F6). */
const BTW_Q = 'Which file owns the draft now, and does anything else write to it?';
const BTW_I = {
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', 14),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>', 14),
  ret: svg('<path d="M9 10l-4 4 4 4"/><path d="M5 14h10a4 4 0 0 0 4-4V5"/>', 13),
  file: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', 14),
  open: svg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', 13),
  chevD: svg('<path d="m6 9.5 6 6 6-6"/>', 12),
  chat: svg('<path d="M4 5.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-9l-5 3.5V17H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>', 14),
  okc: svg('<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/>', 14),
  stop: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>', 14),
};
const BTW_STEPS = [
  { id: 'ask', icon: 'keyboard', title: 'Ask', text: 'Type /btw and your question, even mid-turn.' },
  { id: 'answer', icon: 'review', title: 'Read the answer', text: 'It answers from this session while the agent keeps going.' },
  { id: 'tuck', icon: 'bookmark', title: 'Tuck it away', text: 'Click outside and it waits in a chip above the composer.' },
  { id: 'continue', icon: 'chat', title: 'Keep talking', text: 'Continue it as a side chat, or add it to your next message.' },
];
const BTW_FACTS = [
  ['Stays out of the main chat', 'The question and its answer never land in the transcript the agent works from, unless you add them. In a session someone shared with you, you ask with your own agent and only you see it.'],
  ['Sees the work so far', 'With the session’s own agent it forks the conversation. Another agent or model answers from the recent messages.'],
  ['Reads, never edits', 'Read-only tools by default, so it can open a file to answer but cannot touch the task. Or turn tools off.'],
  ['You pick who answers', 'Settings → Sessions → Resume and handoff → Side questions: any agent, model, account or effort. A bare /btw reopens your last side question on any signed-in device on the same Account once the session syncs, until you continue it as a side chat.'],
];
const btwAnswer = (short) => `<div class="sbtw__ans">
      <p><code>useSettingsDraft.ts</code> owns it now. The sheet reads and writes through the hook, and nothing else writes to the draft.</p>
      ${short ? '' : `<p>Two places only read it:</p>
      <ul><li><code>SettingsFooter.tsx</code> turns Save on when the draft differs from<span class="sbtw__tail"> what’s saved.</span><i class="sbtw__caret" aria-hidden="true"></i></li><li><code>DiscardChangesDialog.tsx</code> compares it before the sheet closes.</li></ul>`}
      <p>One thing to watch: it’s keyed by account, so switching accounts mid-edit starts a fresh draft.</p>
    </div>`;
const btwRead = `<p class="sbtw__read">${BTW_I.file}<span>Read</span><b>useSettingsDraft.ts</b>${CHEVR}</p>`;

// The caption keeps its longest step's height (engines/reserve.js), so it never moves the window below it on phones.
const btwCap = (st) => st.text.replace('/btw', '<code>/btw</code>');
const sideQuestionHTML = () => `<div class="sbtw" data-sbtw data-step="answer">
  ${stepRailHTML({ id: 'sbtw', label: 'Side question, step by step', panel: 'sbtw-stage', selected: 1, stops: BTW_STEPS.map((x) => ({ id: x.id, label: x.title, icon: x.icon })) })}
  <p class="sbtw__cap ed-reserve" aria-hidden="true"><span data-sbtw-cap>${btwCap(BTW_STEPS[1])}</span>${reserveHTML(BTW_STEPS.map(btwCap))}</p>
  <div class="sbtw__stage" id="sbtw-stage" role="tabpanel">
    <div class="aui aui--split sbtw__app" aria-label="A session answering a side question while its main turn keeps running (illustration)">
      <div class="aui__main sbtw__main">
        ${auiHead({ mark: 'm:claude', title: 'Fix settings modal remount', sub: 'Claude Code · happier · MacBook Pro', pill: { tone: 'work', text: 'Working' } })}
        <div class="aui-feed" role="log" aria-label="The main session transcript"><div class="aui-feed__in">
          ${auiYou('The settings modal loses my unsaved edits whenever I switch tabs. Find why it remounts and fix it.')}
          ${auiSay('I’ll reproduce it first, then fix how the sheet is keyed and move the draft out of the sheet so it survives a remount.')}
          <ul class="sbtw__plan">
            <li>${BTW_I.okc}Reproduce the remount on route change<span>1m 08s</span>${CHEVR}</li>
            <li>${BTW_I.okc}Key the settings sheet by route<span>2m 21s</span>${CHEVR}</li>
            <li data-run><span class="sbtw__gspin">${auiSpin}</span>Lift the draft into useSettingsDraft</li>
          </ul>
          ${auiSay('The draft lived in the sheet’s local state, so every remount dropped it. I’m moving it into a hook keyed by the account, which outlives the sheet.')}
          ${auiTools([
            { g: 'pencil', name: 'Edited', detail: 'useSettingsDraft.ts', tail: '<span class="sbtw__meta">+41 −0</span>' },
            { g: 'terminal', name: 'Ran', detail: '<code>yarn typecheck</code>', tail: '<span class="sbtw__meta">passed</span>' },
            { g: 'terminal', name: 'Ran', detail: '<code>yarn test settings</code>', attrs: 'data-row="test"', tail: `<span class="sbtw__meta sbtw__meta--run">${auiSpin}running</span><span class="sbtw__meta sbtw__meta--done">12 passed</span>` },
            { g: 'pencil', name: 'Edited', detail: 'SettingsSheet.tsx', attrs: 'data-row="late"', tail: '<span class="sbtw__meta">+6 −14</span>' },
          ], { count: 4, status: `<span class="sbtw__gspin">${auiSpin}</span>` })}
          <p class="sbtw__marker" data-show="continue">${auiMark('claude', 14)}<b>${esc(BTW_Q)}</b><span>· Side chat</span><em>${BTW_I.open}Open</em>${BTW_I.okc}</p>
        </div></div>
        <div class="sbtw__dock">
          <div class="sbtw__sug" data-show="ask" role="presentation"><span>${BTW_I.chat}<code>/btw</code>Ask a side question while the agent keeps working</span></div>
          <div class="sbtw__pop" data-show="answer" role="dialog" aria-label="Side question">
            <div class="sbtw__ph"><div><b>${esc(BTW_Q)}</b><small>${auiMark('claude', 12)}Opus 5.5<span aria-hidden="true">·</span>Forked from this conversation</small></div><span class="sbtw__x" title="Dismiss">${BTW_I.x}</span></div>
            ${btwRead}
            ${btwAnswer(false)}
            <div class="sbtw__acts"><span class="sbtw__ib" title="Copy">${BTW_I.copy}</span><span class="sbtw__sp"></span><span class="sbtw__add">${BTW_I.ret}Add to message</span><span class="sbtw__cont">Continue as side chat</span><span class="sbtw__stop">${BTW_I.stop}Stop</span></div>
          </div>
          <div class="sbtw__status"><span class="sbtw__work"><i></i>Working…</span><span class="sbtw__chip" data-show="answer tuck"><i></i><b>${esc(BTW_Q)}</b>${BTW_I.chevD}</span><span class="sbtw__pct"><span class="sbtw__ring"></span>58%</span></div>
          ${auiComposer({ chips: [{ g: 'm:claude', label: 'Claude Code · Opus 5.5' }, { g: 'shield', label: 'Default permissions' }], send: 'stop', value: `<span class="sbtw__typed" data-show="ask"><code>/btw</code> which file owns the draft now?</span><span class="sbtw__ph0" data-show="answer tuck continue">Message Claude…</span>` })}
        </div>
      </div>
      <aside class="aui__side sbtw__side" data-show="continue" aria-label="The side chat, in the Details pane">
        <div class="sbtw__sh">${auiMark('claude', 16)}<span><b>Which file owns the draft now?</b><small>Conversation · Opus 5.5 · Read-only</small></span><span class="sbtw__x">${BTW_I.x}</span></div>
        <div class="aui-feed"><div class="aui-feed__in">
          ${auiYou(esc(BTW_Q))}
          ${btwRead}
          ${btwAnswer(true)}
        </div></div>
        ${auiComposer({ placeholder: 'Reply…', chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Read-only' }] })}
      </aside>
    </div>
  </div>
  <ul class="sbtw__facts">${BTW_FACTS.map(([t, d]) => `<li><b>${t}</b><span>${d.replace('/btw', '<code>/btw</code>')}</span></li>`).join('')}</ul>
</div>`;

function mountSideQuestion(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-sbtw]');
  if (!root) return;
  const order = BTW_STEPS.map((s) => s.id);
  const cap = root.querySelector('[data-sbtw-cap]');
  let timer = 0, streamT = 0;
  const stop = () => {
    clearInterval(timer);
    timer = 0;
    root.removeAttribute('data-auto');
  };
  const go = (id) => {
    const i = order.indexOf(id);
    root.dataset.step = id;
    // The answer streams in first, with Stop in place of its actions (the real surface while the run streams), then settles.
    clearTimeout(streamT);
    root.toggleAttribute('data-stream', id === 'answer' && !reduced());
    if (id === 'answer' && !reduced()) streamT = setTimeout(() => root.removeAttribute('data-stream'), 1900);
    rail.select(i);
    rail.walk(i);
    if (cap) cap.innerHTML = btwCap(BTW_STEPS[i]);
  };
  const rail = armStepRail(root.querySelector('[data-step-rail]'), {
    onPick: (i) => {
      stop();
      go(order[i]);
    },
  });
  go('answer');
  if (reduced() || typeof IntersectionObserver !== 'function') return;
  // Play the four steps once in order while the demo is on screen; any click hands control to the visitor.
  go('ask');
  let played = false;
  const io = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting || played) return;
      played = true;
      root.setAttribute('data-auto', '');
      let i = 0;
      timer = setInterval(() => {
        i += 1;
        if (i >= order.length) return stop();
        go(order[i]);
      }, 4200);
    },
    { threshold: 0.45 },
  );
  io.observe(root);
}

/* ── Pick a session up elsewhere (#pick-up) ─────────────────────────────────────────────────────────────────────────────
   Four ways one session outlives its machine, agent or device, each drawn with the app's own labels:
   handoff (sessions/session-handoff.mdx: same Session ID; Keep updated · Copy once · Don't move files), Continue with
   another Agent (sessions/continue-with-another-agent.mdx: send button "Continue with Codex", divider "Continued this
   Session from Claude to Codex"), resume and attach (session-resume.mdx, attach-to-session.mdx, resume-provider-sessions.mdx)
   and the offline Pending banner (pending-queue.mdx: Retry · Resume · Process when online). */
const PU_I = {
  arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>', 14),
  laptop: svg('<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2.5 19h19"/>', 15),
  term: svg('<path d="m5 16.5 5-4.5-5-4.5"/><path d="M12.5 18H19"/>', 14, 2),
  cloudoff: svg('<path d="M3 3l18 18"/><path d="M8.5 6.6A6 6 0 0 1 17.7 10H18a4 4 0 0 1 2.3 7.3M16 19H7a5 5 0 0 1-2.2-9.5"/>', 15),
};
const puMove = () => `<div class="aui spu__ui spu__ui--move" aria-hidden="true">
    <p class="spu__h">Move session</p>
    <div class="spu__hop"><span>${PU_I.laptop}<b>MacBook Pro</b><small>closing</small></span>${PU_I.arrow}<span>${auiMark('hetzner', 15)}<b>build-box</b><small>Hetzner · online</small></span></div>
    <p class="spu__lab">Files</p>
    <span class="ed-seg spu__seg"><span data-on>Keep updated</span><span>Copy once</span><span>Don’t move files</span></span>
    <span class="aui-btn aui-btn--primary spu__go">Move session</span>
  </div>`;
const puSwitch = () => `<div class="aui spu__ui" aria-hidden="true">
    <p class="spu__div"><span>Continued this Session from Claude to Codex</span></p>
    ${auiSay('Picking up from the recap: the retry test still flakes on slow runners, so I’ll widen the wait and rerun it.')}
    <div class="spu__comp"><span class="aui-comp__chip">${auiMark('codex', 14)}<span>Codex</span></span><span class="spu__send">Continue with Codex</span></div>
  </div>`;
const puResume = () => `<div class="aui spu__ui spu__ui--term" aria-hidden="true">
    <code><span class="c-sun">happier</span> resume sess_8f2c</code>
    <code class="c-dim">Resumed “Checkout retry” on MacBook Pro</code>
    <code><span class="c-sun">happier</span> attach 8f2c</code>
    <code class="c-dim">Attached. Ctrl-] detaches, the session keeps running</code>
  </div>`;
const puOffline = () => `<div class="aui spu__ui" aria-hidden="true">
    <div class="spu__banner">${PU_I.cloudoff}<span><b>MacBook Pro is offline</b><small>1 message waiting in Pending</small></span></div>
    <div class="spu__acts"><span class="aui-btn">Retry</span><span class="aui-btn">Resume</span><span class="aui-btn aui-btn--primary">Process when online</span></div>
  </div>`;
const PU = [
  {
    ui: puMove,
    title: 'Move a live session to a bigger machine',
    text: 'Your laptop has to close but the run must go on. Move the session to a server or a cloud machine: same session, same transcript, and your files follow the way you choose.',
    link: ['/features/machines#handoff', 'Watch a live handoff'],
  },
  {
    ui: puSwitch,
    title: 'Hand the next step to another agent',
    text: 'Pick Codex in the session’s agent picker and send. It gets a recap and carries on in the same session; switch back and Claude resumes its own conversation.',
    link: ['/features/agents#switch-agent', 'Switch agents mid-thread'],
  },
  {
    ui: puResume,
    title: 'Resume it from the app, the web or a terminal',
    text: 'Reopen an inactive session anywhere, attach your terminal to one that is running, or start from a Claude, Codex or OpenCode Resume ID.',
    link: ['/features/agents#bring-sessions', 'Bring your existing sessions'],
  },
  {
    ui: puOffline,
    title: 'Send even when the machine is offline',
    text: 'Messages wait in Pending, so nothing is lost. Resume now, retry, or let Happier send them as soon as the machine is back.',
    link: ['/features/machines', 'Your machines'],
  },
];
const pickUpHTML = () => `<div class="spu">${PU.map(
  (c) => `<article class="spu__card ed-glass">
    <div class="spu__fig">${c.ui()}</div>
    <h3>${c.title}</h3>
    <p>${c.text}</p>
    <p class="spu__link"><a href="${c.link[0]}">${c.link[1]}<span aria-hidden="true"> →</span></a></p>
  </article>`,
).join('')}</div>`;

/* ── Same setup, new session: Session info with its facts and the "New session with same setup" action
   (sessions/new-session-shortcuts.mdx). Drawn on the shared .aui settings rows. */
const sameSetupHTML = () => `<div class="aui sss" aria-label="Session info with New session with same setup (illustration)">
    ${auiHead({ mark: 'm:claude', title: 'Checkout retry', sub: 'Session info', more: false })}
    <div class="aui-body">
      ${auiGroup({ rows: [
        auiRow({ g: 'laptop', title: 'Machine', meta: 'MacBook Pro' }),
        auiRow({ g: 'folder', title: 'Folder', meta: '~/code/shop' }),
        auiRow({ g: 'm:claude', title: 'Agent', meta: 'Claude Code · Opus 5.5' }),
        auiRow({ g: 'shield', title: 'Permissions', meta: 'Default' }),
      ] })}
      ${auiGroup({ rows: [auiRow({ g: 'plus', title: 'New session with same setup', sub: 'Same machine, folder, agent, model, profile and permissions', chev: true, attrs: 'data-on' })] })}
    </div>
  </div>`;

/* ── Send to session template (spotlight code panel) ─────────────────────────────────────────────────────────────────── */
const SEND_CODE = {
  title: 'Settings → Transcript → Message actions · Send to session',
  html: `<span class="c-dim"># Your template</span>
Here are <span class="c-sun">{{SELECTED_COUNT}}</span> messages from <span class="c-sun">{{SOURCE_SESSION_NAME}}</span>.
Check them against your plan:

<span class="c-sun">{{MESSAGES}}</span>

<span class="c-dim"># What lands in the Release notes draft composer</span>
Here are 2 messages from Checkout retry.
Check them against your plan:

**You:** Add an idempotency key to every charge.
**Agent:** Added a key per checkout attempt and passed
it to the payment client.`,
};

/* ── R21 · App-wide Side Chat with screen context ──────────────────────────────────────────────────────────────────────
   Product truth: apps/ui/sources/components/sessions/sideChat/SideChatHost.tsx (docked, floating or a phone sheet) and
   components/appShell/currentUiContext/CurrentUiContextProvider.tsx (the open route and record as structured context;
   the Side Chat itself supplies none). One idea: the same Side Chat stays open while the page under it changes, and its
   context pill follows the page as the next reply arrives. Static until the visitor picks a page. */
const SSC_PAGES = {
  sessions: {
    label: 'Sessions',
    ctx: 'Sessions',
    rows: [
      auiRow({ g: 'm:claude', title: 'Fix flaky checkout test', sub: 'Claude Code · shop-web', meta: 'Running' }),
      auiRow({ g: 'm:codex', title: 'Update Stripe SDK', sub: 'Codex · shop-web', meta: '<span class="ssc__needs">Needs you</span>' }),
      auiRow({ g: 'm:claude', title: 'Refund rounding spec', sub: 'Claude Code · docs', meta: 'Done' }),
      auiRow({ g: 'm:codex', title: 'Trim checkout bundle', sub: 'Codex · shop-web', meta: 'Done' }),
    ],
  },
  wf: {
    label: 'Release workflow',
    ctx: 'Release workflow · Approve release',
    rows: [
      auiRow({ g: 'tag', title: 'Tag pushed', sub: 'Trigger · v2.14.0', meta: 'Done' }),
      auiRow({ g: 'terminal', title: 'Run checkout tests', sub: '142 passed', meta: 'Done' }),
      auiRow({ g: 'user', title: 'Approve release', sub: 'A person approves', meta: '<span class="ssc__needs">Needs you</span>', attrs: 'data-on' }),
      auiRow({ g: 'workflow', title: 'Deploy to production', sub: 'After approval', meta: 'Queued' }),
    ],
  },
};
const SSC_FACTS = [
  ['Float, dock or open a sheet', 'Start a new coding session or pull an existing Session or Bot into a Side Chat without leaving the screen you are on. On desktop web, move and resize floating windows or dock a chat on the right. Agents can start a pinned draft, minimize or restore a chat, and move it on desktop through Actions. On a phone, a sheet leaves the page behind it visible.'],
  ['Stays open as you move', 'Move from Sessions to Design, Workflows, or an Artifact and the conversation stays open. Pin a Side Chat to one record so it stays scoped to that work, or leave it unpinned so it follows as you navigate.'],
  ['Knows the screen you are on', 'Each screen publishes structured context—the open route, the selected layer, step, or document, and the commands that screen supports. Side Chat and Voice read from the same screen context, and every edit runs through your normal Action approvals.'],
  ['Your machines or Happier Cloud', 'Works on your own machines and self-hosted Home, or connected to Happier Cloud so your open sessions and devices stay in sync without running a server.'],
];
const sscView = (id) => {
  const p = SSC_PAGES[id];
  return `<div class="ssc__view" data-ssc-view="${id}"${id === 'sessions' ? '' : ' hidden'}><p class="ssc__title">${p.label}</p>${auiGroup({ rows: p.rows })}</div>`;
};
const sideChatHTML = () => `<div class="ssc" data-ssc data-page="sessions">
  <div class="ssc__ctl">
    <div class="ed-seg" role="radiogroup" aria-label="The page under the Side Chat">
      <button type="button" role="radio" aria-checked="true" data-ssc-go="sessions">Sessions</button>
      <button type="button" role="radio" aria-checked="false" data-ssc-go="wf">Release workflow</button>
    </div>
  </div>
  <div class="aui aui--split ssc__app" aria-label="A Side Chat docked beside the Sessions page, staying open while the page changes (illustration)">
    <div class="aui__main ssc__page">${sscView('sessions')}${sscView('wf')}</div>
    <aside class="aui__side ssc__chat" aria-label="Side Chat">
      <div class="ssc__sh">${auiMark('claude', 16)}<span><b>Fix flaky checkout test</b><small>Side Chat · Claude Code · shop-web</small></span>${auiIcon('pin', 15)}</div>
      <p class="ssc__ctx ed-reserve">${auiIcon('eye', 13)}<span data-ssc-ctx>Sees <b>${SSC_PAGES.sessions.ctx}</b></span>${reserveHTML(Object.values(SSC_PAGES).map((p) => `Sees <b>${p.ctx}</b>`))}</p>
      <div class="aui-feed ssc__feed" role="log" aria-label="The Side Chat conversation"><div class="aui-feed__in">
        ${auiYou('Is anything blocking the release?')}
        ${auiSay('Update Stripe SDK is waiting for your approval. My checkout fix is green: 142 tests passed.')}
        <div class="ssc__next" data-ssc-next hidden>
          ${auiYou('What does this step need from me?')}
          ${auiSay('Approve release is waiting for you. The checkout tests it depends on passed in my session, so it is ready to approve.')}
        </div>
      </div></div>
      ${auiComposer({ placeholder: 'Reply…', chips: [{ g: 'm:claude', label: 'Opus 5.5' }] })}
    </aside>
  </div>
  <ul class="ssc__facts">${SSC_FACTS.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ul>
  <p class="ssc__more"><a class="ed-quiet" href="/features/voice#screen-aware">See how Voice uses screen context <span class="arrow" aria-hidden="true">→</span></a></p>
</div>`;

function mountSideChat(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-ssc]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-ssc-go]')];
  const ctx = root.querySelector('[data-ssc-ctx]');
  const next = root.querySelector('[data-ssc-next]');
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.sscGo;
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      root.dataset.page = id;
      root.querySelectorAll('[data-ssc-view]').forEach((v) => (v.hidden = v.dataset.sscView !== id));
      if (ctx) ctx.innerHTML = `Sees <b>${SSC_PAGES[id].ctx}</b>`;
      // The workflow reply arrives once, on the first visit to the workflow; going back keeps the conversation as it is.
      if (id === 'wf' && next?.hidden) next.hidden = false;
    }),
  );
}

/* ── Blocking and asynchronous agent questions (#agent-questions) ────────────────────────────────────────────────────────
   One idea: in Work › Needs you, one worker waits on a decision while another states its assumption and keeps going.
   Truth: the question contract (packages/protocol/src/sessions/permissions/questionV1.ts: mode block | continue, and continue
   requires an assumption) and the grouped Send (apps/ui/.../renderers/workflow/QuestionSendGroup.tsx). An app recreation on
   the shared .aui primitives until a capture of both cards together exists. Static. */
const AQ_NEEDS = '<span class="aui-pill aui-pill--needs"><i></i>Waiting</span>';
const agentQuestionsHTML = `<div class="aui aui--sheet aq" role="img" aria-label="Work, Needs you: migration-v3 waits on a blocking decision with two choices, docs-sync keeps working on a stated assumption, and Send 1 answer.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Needs you</b><small>Work · Reconnect overhaul</small></div>
    ${auiGroup({ rows: [
      auiRow({ g: 'm:codex', title: 'migration-v3', sub: 'Blocking decision', right: AQ_NEEDS }),
      `<li class="aq__ask"><p>Backfill the 2.1M legacy rows now, or migrate new rows only?</p>${auiChoices([{ label: 'Backfill now', on: true }, { label: 'New rows only' }])}</li>`,
    ] })}
    ${auiGroup({ rows: [
      auiRow({ g: 'm:claude', title: 'docs-sync', sub: 'Stated assumption', meta: 'Working' }),
      '<li class="aq__ask"><p class="aq__assume">Using “Workspaces” as the product name. Reply to change it.</p></li>',
    ] })}
    <div class="aui-acts">${auiBtn('Send 1 answer', 'primary')}</div>
  </div>
</div>`;

/* ── Project Context (#project-context): the Context panel with its entries in order, the budget, and one entry left out
   for this session only. Drawn on the shared .aui sheet (ItemGroup + Item rows, switch accessories, the usage meter). ── */
const projectContextHTML = `<div class="aui aui--sheet" role="img" aria-label="Project context for Checkout web: a style guide, the Acme design system and release notes are on, the Q3 pricing draft is off for this session only, and 6.2k of 8k tokens are used.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Project context</b><small>Checkout web · read top to bottom</small></div>
    ${auiGroup({ rows: [
      auiRow({ g: 'book', title: 'Checkout style guide', sub: 'Document · 2.9k tokens', right: auiToggle(true) }),
      auiRow({ g: 'diagram', title: 'Acme design system', sub: 'Design System · 2.4k tokens', right: auiToggle(true) }),
      auiRow({ g: 'pin', title: 'Release notes memory', sub: 'Memory · 900 tokens', right: auiToggle(true) }),
      auiRow({ g: 'book', title: 'Q3 pricing draft', sub: 'Left out of this session only', right: auiToggle(false), attrs: 'data-off' }),
    ] })}
    ${auiGroup({ rows: [auiRow({ title: 'Context budget', sub: 'Fills from the top', right: auiMeter(0.78, '6.2k of 8k') })] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev',

  hero: {
    layout: 'center',
    title: 'Queue, steer, fork and find your way around every session',
    lede: 'Keep talking while the agent works, ask a side question without interrupting it, branch from any turn, and move a session to another machine or agent. Your sessions stay in order on your laptop and your phone.',
    desk: {
      real: 'session-view.hero',
      crop: 'win',
      alt: 'Dashboard auth skeleton session still working, with a follow-up message queued under the turn and “Working… · 1 queued” above the composer.',
    },
    phone: {
      phone: 'session-view.phone',
      alt: 'The same Dashboard auth skeleton session on a phone, working with one message queued.',
    },
    cap: 'The agent keeps working while your next message waits in the queue, on desktop and phone.',
    disc: '0.5,0.14,1.15',
  },

  sections: [
    {
      type: 'custom',
      id: 'rich-transcript',
      eyebrow: 'RICH TRANSCRIPT',
      title: 'Answers you can see, right in the&nbsp;thread.',
      lede: 'Sessions are more than Markdown. Mermaid diagrams render in the transcript on every client, and agents can post charts, documents and live widgets as Session visuals, then pin them to the session’s <a href="/features/boards">Board</a> or keep them as <a href="/features/artifacts">Artifacts</a>.',
      html: richHTML(),
      mount: mountRich,
    },

    {
      type: 'custom',
      id: 'controls',
      eyebrow: 'QUEUE, STEER & FORK',
      title: 'Talk to a busy agent, fork any turn, and keep long lists&nbsp;tidy.',
      lede: 'Add to an active turn when supported, wait for the turn to finish, or explicitly Stop and send; branch a new idea from any message, dial tool detail up or down, and file sessions with Spaces, tags and pins. Every control below works, so click around. Choose Open in Side Chat to keep any session beside the page you are working on—see <a href="#side-chat">Side Chat</a>.',
      html: showcaseHTML(),
      mount(sec) {
        mountShowcase(sec);
      },
    },

    {
      type: 'custom',
      id: 'side-questions',
      eyebrow: 'SIDE QUESTION · QUICK ASIDE',
      title: 'Ask a quick question without stopping the&nbsp;agent.',
      lede: 'Type <code>/btw</code> and a question about the work. The answer rises above the composer while the agent keeps going, its turn, queue and plan untouched. Tuck it away, add the answer to your next message, or continue it as a side chat.',
      html: sideQuestionHTML(),
      mount: mountSideQuestion,
    },

    {
      type: 'spotlights',
      id: 'agent-questions',
      label: 'Blocking and asynchronous agent questions',
      items: [
        {
          flip: true,
          eyebrow: 'AGENT QUESTIONS',
          title: 'Blocking questions wait; async questions keep moving',
          text: 'Workers tell you whether they are stopped on a decision or continuing with an explicit assumption, and you answer every waiting worker in one pass.',
          points: [
            '<b>Blocking questions.</b> When a worker hits a choice it should not guess on, it pauses its turn and raises a structured question: single choice, multiple choice or free text. Blocking requests surface in the composer tray and under <b>Work › Needs you</b>.',
            '<b>Asynchronous questions.</b> When a worker has a sensible default, it states its assumption and keeps working. Under the <b>Important</b> follow level, assumption-backed questions stay quiet until you inspect Work or step in to steer.',
            '<b>Grouped Send.</b> When several parallel workers are waiting at once, fill in your answers in <b>Work › Needs you</b> and send them together in one gesture. Each answer routes back to its asking worker.',
          ],
          link: { href: '/features/agents#orchestrate', label: 'See how an orchestrator routes questions →' },
          pic: { html: agentQuestionsHTML, ar: 0.95, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'side-chat',
      eyebrow: 'SIDE CHAT & SCREEN CONTEXT',
      title: 'Side Chat · keep a conversation beside your work',
      lede: 'Open a docked or floating Side Chat anywhere in the app with scoped context, while each conversation stays tied to its intended work.',
      html: sideChatHTML(),
      mount: mountSideChat,
    },

    {
      type: 'spotlights',
      id: 'project-context',
      label: 'Project Context',
      items: [
        {
          flip: false,
          eyebrow: 'PROJECT CONTEXT',
          title: 'Set the context each project session starts&nbsp;with',
          text: 'Attach documents, a Design System and saved memory to a Project once. Every new session there reads them in your order, within the budget you set.',
          points: [
            '<b>Leave one out for one session.</b> Switch an entry off before you send; the Project keeps it for the next session.',
            '<b>Access stays separate.</b> Attaching a document never shares it. Teammates still need their own access to read it.',
            '<b>Check before you send.</b> The panel shows what the session will read and what waits past the budget.',
          ],
          link: { href: '/features/teams#team-context', label: 'Share Project Context with a Team →' },
          pic: { html: projectContextHTML, ar: 1.12, w: 460 },
          cap: 'One Project, four entries, one left out of this session.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'pick-up',
      eyebrow: 'HANDOFF, SWITCH & RESUME',
      title: 'Pick a session up on another machine, agent or&nbsp;device.',
      lede: 'A session is not tied to the laptop, the agent or the window it started in. Move it, hand it on, resume it, or keep sending while its machine is away.',
      html: pickUpHTML(),
      mount(sec) {
        paintMarks(sec, theme());
      },
    },


    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Same setup, Send to session, and organized lists',
      items: [
        {
          id: 'same-setup',
          flip: false,
          eyebrow: 'SAME SETUP, NEW SESSION',
          title: 'Start a second agent on the same problem in one click',
          text: 'Hit a side issue? Open <b>Session info</b> and choose <b>New session with same setup</b>, or use a project’s <b>+</b>. The new session starts on the same machine and folder, with the same agent, model, profile and permission mode. Only the conversation is left behind.',
          points: [
            '<b>Keeps your prompt.</b> If you already typed one, it stays; only the launch settings change.',
            '<b>Project + uses the newest session there.</b> Not whatever you last picked in another project.',
            '<b>Nothing runs on its own.</b> It prepares the new-session screen, and you still review and send.',
          ],
          pic: { html: sameSetupHTML(), ar: 0.98, w: 440 },
          cap: 'Session info: the setup you are in, and one press to start another session with it.',
        },
        {
          id: 'send-to-session',
          flip: true,
          eyebrow: 'SEND TO SESSION',
          title: 'Move the useful part of one session into another',
          text: 'Select messages in a transcript and send them into another session’s draft. You land there with the messages already in the composer, ready to add a line of context before you send.',
          points: [
            '<b>Your own template.</b> Wrap the selection in an instruction with three placeholders.',
            '<b>Copy keeps who said what.</b> Markdown with role labels by default, or plain text.',
            '<b>Send one instruction to several sessions.</b> Review the selected sessions before you send, then see which were skipped or need a retry.',
          ],
          code: SEND_CODE,
        },
        {
          id: 'organize',
          flip: false,
          eyebrow: 'MY WORK & SESSIONS',
          title: 'One list for your work, one page for every session',
          text: 'My work keeps your sessions, Workflow runs, discussions and reviews in one list, and you choose which kinds it shows. The Sessions page holds every session you can open, on every machine, under Active, All and Archived.',
          points: [
            '<b>Reuse a Session preset.</b> Choose a saved Session preset from Start as and review the session choices before sending.',
            '<b>Lay out the Sessions page.</b> Add columns such as Branch, Pull request or Usage, and group by Sections and folders.',
            '<b>File work in folders.</b> Create a Section for work across Projects, nest folders under a Section or Project, move sessions by drag or keyboard, archive a branch, or delete a folder and promote its children.',
            '<b>Bring in sessions from elsewhere.</b> External sessions shows what an agent ran outside Happier on each machine, and Direct sessions start in external mode from the beginning.',
            '<b>Select several.</b> Archive, move or mark read in one go; Shift-click for a range.',
            '<b>Session Resources.</b> See CPU, memory, processes and ports for a running session. Stop a process from the list while the session stays open.',
          ],
          pic: {
            phone: 'sessions-list.hero-phone',
            alt: 'My work on a phone: the Bots rail with Deploy, Triage and Review Bots, one session under Needs you, three under Working and four more under Sessions.',
          },
          cap: 'My work on a phone, one tap away in the tab bar.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'bigger-jobs',
      eyebrow: 'BEYOND ONE TURN',
      title: 'Hand any session a bigger&nbsp;job',
      lede: 'Ask for a multi-stage job, start a Background Run · delegate a bounded task and inspect its result, or let the agent chain your tools in a single script. Either way, one clean answer lands back in the conversation.',
      html: biggerHTML(),
      mount: mountBigger,
    },

    {
      type: 'extras',
      id: 'more-in-sessions',
      eyebrow: 'MORE IN EVERY SESSION',
      title: 'Everything else a session can&nbsp;do.',
      items: [
        { icon: 'subagents', href: '/features/agents#subagents-vs-sessions', title: 'Subagents on any engine', text: 'Run a Codex or Antigravity review inside a Claude Code session and steer it live from Work.' },
        { icon: 'plan', href: '/features/agents#orchestrate', title: 'Orchestrator sessions', text: 'One session plans the work, runs workers in their own worktrees and asks you only what matters.' },
        { icon: 'lock', href: '/features/agents#session-tools', title: 'Permission modes', text: 'Read-only, Default, Auto or YOLO per session, plus Plan mode and an AI approval reviewer.' },
        { icon: 'inbox', href: '/features/decisions', title: 'Decisions inbox', text: 'Every question and approval in one place. Answer several in one go, from your desk, notch or phone.' },
        { icon: 'clock', href: '/features/agents#undo', title: 'Rewind and rollback', text: 'Rewind to any earlier turn from the app or MCP, roll code back, or discard one hunk.' },
        { icon: 'machines', href: '/features/machines#vitals', title: 'Session Resources', text: 'Inspect per-session CPU, memory, processes and ports, end a process, and sort sessions by CPU or memory.' },
        { icon: 'chat', href: '/features/agents#session-tools', title: 'Compose to many sessions', text: 'Send one message or settings change to many sessions and retry the ones that failed.' },
        { icon: 'apps', href: '/features/boards', title: 'Session Board and Companion', text: 'Charts, notes and live widgets the agent posts, pinned beside the chat.' },
        { icon: 'team', href: '/features/teams', title: 'Share a live session', text: 'Can view, Can steer or Admin for teammates, and read-only links for anyone.' },
        { icon: 'key', href: '/features/machines#places', title: 'Temporary computer', text: 'Run one session on a teammate’s computer after they approve it; it ends with the session.' },
        { icon: 'terminal', href: '/features/terminal', title: 'Claude’s own terminal, shared', text: 'Drive the real Claude Code terminal from the app and your keyboard at the same time.' },
        { icon: 'search', href: '/features/search', title: 'Find any turn', text: 'Jump through a long transcript, pin messages, and search every session and message.' },
        { icon: 'voice', href: '/features/voice', title: 'Talk to a session', text: 'Dictate the next instruction or hear a spoken brief of what changed.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about sessions',
      items: [
        [
          'Can I start a session in Codex Cloud?',
          'Use a GitHub.com checkout or enter a saved Codex environment ID. Choose a connected machine with a current Codex CLI and eligible ChatGPT sign-in. Codex hosts the workspace while Happier streams the conversation and sends your follow-ups to the same thread.',
        ],
        [
          'What happens if I send a message while the agent is busy?',
          'By default, your message adds to the active turn when the agent supports it, or waits in Pending until the turn ends. Switch to Wait for turn to hold messages until the turn finishes, or choose Stop and send to interrupt the turn and send right away. The same preference applies when steering eligible background Runs. Change the default under Settings → Session → Composer and sending, or long-press Send for one message.',
        ],
        [
          'What is the difference between Reject and Stop?',
          'Reject refuses only that specific tool request and lets the agent decide what it can still do. Use Stop when you want to end the turn.',
        ],
        [
          'Can I answer an earlier message with a reaction?',
          'When your Home enables Session reactions, add a reaction to an earlier message. If you can send to the session, the agent receives your emoji and a quote from the message after its current turn. With view-only access, the reaction stays on the transcript.',
        ],
        [
          'Can I change queued messages before they run?',
          'Yes. Drag to reorder or use Move up and Move down, edit or remove a message, or send it now. In a shared session, anyone with edit access sees and manages the same queue.',
        ],
        [
          'What if my machine is offline when I send?',
          'The message is saved to Pending and the session shows as offline. A banner offers Resume, Retry or Process when online, and an account preference decides whether Happier starts the session when the machine returns.',
        ],
        [
          'Does forking change the original session?',
          'No. A fork is a new session titled with “(fork 1)”. It shows the earlier conversation as read-only context under a “Forked from…” divider. The backend determines native fork, replay, or available history, and recipients of a shared session cannot fork it.',
        ],
        [
          'What is /btw?',
          'A side question. Type /btw and your question while the agent works: the answer appears in a small panel above the composer, the main turn keeps running, and nothing is added to the main chat or the queue. Tuck it into a chip, add the answer to your next message, or press Continue as side chat to keep talking to it. Read-only recipients of a shared session can also ask side questions with their own AI account without writing back into the main thread. Choose who answers under Settings → Sessions → Resume and handoff (Side questions).',
        ],
        [
          'Can I move a running session to another machine?',
          'Yes. Move a live session to another of your machines, a server or a cloud machine and it keeps its session and transcript. Claude Code, OpenCode, and supported Codex sessions move with their transcript. In the same sheet choose whether your files Keep updated, are copied once, or stay where they are.',
        ],
        [
          'Can I start a session in Cursor Cloud?',
          'Select Cursor and choose In Cursor Cloud—no paired computer is required. With a Cursor API key and a saved environment, pick an available Cloud model, send your first message, and continue the same Cursor Agent from the session. Encrypted Accounts can choose an online computer of their own first, or consent once per connected account to run through the Home.',
        ],
        [
          'Can another agent take over the same session?',
          'Yes. Pick another agent in the session’s agent picker and the send button becomes Continue with Codex, for example. The new agent gets a recap and continues the same session, and switching back resumes the first agent’s own conversation.',
        ],
        [
          'Can I reopen a session from a terminal?',
          'Yes. Resume an inactive session from the app, the web or with happier resume, attach a terminal to a running one with happier attach, or start a new session from an existing Claude, Codex or OpenCode Resume ID.',
        ],
        [
          'Where does a new session open?',
          'On Home, New session takes you to the Home composer. Anywhere else it docks at the bottom of the window, so you can keep using the page behind it. To open it as a modal or on a screen of its own, change New session presentation under Settings → Session → Composer and sending.',
        ],
        [
          'Can I open sessions I started outside Happier?',
          'Yes. Open External sessions, choose the machine that ran them and read any session there—browsing never starts an agent or changes its setup. Continue a session in external mode without importing, take it over, or start a new Direct session in external mode from the beginning. Your Home keeps a transcript copy for sync across devices, with an option to delete that copy on upgrade.',
        ],
        [
          'Do my pins and colors sync between devices?',
          'Session pins, tags, colors, sections and spaces are stored with your account and follow you everywhere. Pins on individual messages in a transcript stay on the device where you made them.',
        ],
        [
          'Can I hide noisy tool calls?',
          'Yes. Open the session menu and set Tool calls to Hidden. Use Show steps on a message to inspect the turn. Approvals and questions stay visible.',
        ],
        [
          'Can a session show diagrams and charts?',
          'Yes. Mermaid diagrams in a transcript render as diagrams on every client, including iOS and Android, from a runtime bundled with the app, so nothing is fetched from a CDN. Agents can also post Session visuals into the transcript: declarative documents and charts in bar, line or area style, HTML bundles, or live widgets. Pin one to put the same item on the session’s Board; unpinning leaves it in the transcript.',
        ],
        [
          'Can one session run a bigger, multi-agent job?',
          'Yes. Ask for it in plain words and the agent drafts a one-off Workflow, for example Research, two Implement lanes in parallel, a review by Codex and Antigravity, then Verify. You approve the start, watch, steer or pause each step from the session, and get one result back. Save it as a Workflow to run it again on a schedule or on every pull request. For tool-heavy questions, Code Mode lets Claude and Codex chain MCP tools and Happier Actions in one script.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep every session moving',
    text: 'Join the alpha to queue, steer, fork and organize your agent sessions from any device.',
    gaTitle: 'Keep every session moving',
    gaText:
      'Queue, steer, fork and organize your coding agent sessions from any device.',
  },
};
