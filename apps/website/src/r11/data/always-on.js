// Round 19 · Always-On (/features/always-on). Copy: R19 copy deck § 5 (titles, ledes, FAQ verbatim).
// Product truth: .project/plans/2026-12-02-always-on-vertical-slice/PLAN.md (F1 Telegram while the target machine is stopped:
// verified token, update_id dedup, a server-written "Waking…" notice, Session 2 managedWake on the user's own cloud account,
// the daemon runs the turn and replies through automationReplyHandoff; F3 the five server-polled monitor kinds feeding
// automation.event.admit; F4 two equal choices, your own always-on machine or Always-On on the Home; M7 per-secret
// Home-managed opt-in, revoked at the next job). Visual reference: .happier/design-lab/always-on-explorations-v6-1202
// (direction A's two equal tiles, "Where it listens", the Fathom fixtures vps-ams, build-box and @fathom_ops_bot).
// Owner framing (R19-FEATURES-CONTEXT, last section): a Happier feature page, the self-hosted way beside the cloud as an
// equal option, and no price anywhere. Every demo draws one fictional team (Fathom) so the page reads as one night of work.
import { icon, mark, run as auiRun, event as auiEvent, group as auiGroup, row as auiRow, state as auiState } from '../engines/aui.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const SVG = (d, s = 16) =>
  `<svg class="aui-i" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  server: (s = 16) =>
    SVG(
      '<rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
      s,
    ),
  cloud: (s = 16) =>
    SVG(
      '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z"/>',
      s,
    ),
  moon: (s = 16) =>
    SVG('<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z"/>', s),
  bolt: (s = 16) => SVG('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>', s),
  pulse: (s = 16) => SVG('<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>', s),
  dot: '<i class="ao-dot" aria-hidden="true"></i>',
};

/* ── Hero: one night at Fathom. MacBook Pro sleeps, Always-On keeps listening, build-box wakes only when work arrives ── */

// The axis runs 18:00 → 10:00 (16 hours). `at` is hours after 18:00.
const SPAN = 16;
const pct = (h) => `${((h / SPAN) * 100).toFixed(2)}%`;
const hm = (t) => {
  const [h, m] = t.split(':').map(Number);
  return (h < 18 ? h + 24 - 18 : h - 18) + m / 60;
};
const NIGHT = [
  {
    t: '22:47',
    g: mark('github', 15),
    src: 'GitHub',
    what: 'Pull request #482 opened on fathom/web',
    did: 'Claude reviewed it on build-box',
    run: ['22:47', '23:04'],
  },
  {
    t: '02:14',
    g: mark('telegram', 15),
    src: 'Telegram',
    what: '“Checkout returns 500s. Can you look?”',
    did: 'Woke build-box, replied at 02:19',
    run: ['02:14', '02:26'],
  },
  {
    t: '04:12',
    g: I.pulse(15),
    src: 'Monitor',
    what: 'api.fathom.dev failed 3 checks in a row',
    did: 'Investigation started with Codex',
    run: ['04:12', '04:41'],
  },
  {
    t: '06:00',
    g: icon('clock', 15),
    src: 'Schedule',
    what: 'Morning brief for the ops team',
    did: 'Posted to #ops on Slack',
    run: ['06:00', '06:09'],
  },
];
const TICKS = ['18:00', '22:00', '02:00', '06:00', '10:00'];
const AWAKE = [
  ['18:00', '19:10'],
  ['08:40', '10:00'],
];
const seg = ([a, b], cls) => {
  const x = a === '18:00' ? 0 : hm(a);
  const y = b === '10:00' ? SPAN : hm(b);
  return `<i class="${cls}" style="left:${pct(x)};width:${pct(y - x)}"></i>`;
};
const HERO_STAGE = `<div class="ao-hero">
  <div class="aui ao-night" role="img" aria-label="One night at Fathom, from 18:00 to 10:00. MacBook Pro sleeps from 19:10 to 08:40. Always-On listens all night and handles four events: a GitHub pull request at 22:47, a Telegram message at 02:14, a failing monitor at 04:12 and a scheduled brief at 06:00. build-box wakes for each one and stops in between.">
    <div class="ao-night__head" aria-hidden="true">
      <p><b>Last night</b><small>Fathom · 4 events handled while MacBook Pro slept</small></p>
      <span class="ao-pill">${I.dot}Listening</span>
    </div>
    <div class="ao-lanes" aria-hidden="true">
      <div class="ao-lane ao-lane--laptop">
        <span class="ao-lane__l">${icon('laptop', 15)}<b>MacBook Pro</b></span>
        <span class="ao-lane__bar"><i class="ao-lane__rest"></i>${AWAKE.map((r) => seg(r, 'ao-lane__on')).join('')}<em class="ao-lane__note" style="left:${pct(hm('19:10'))};width:${pct(hm('08:40') - hm('19:10'))}">${I.moon(12)}Asleep</em></span>
      </div>
      <div class="ao-lane ao-lane--ao">
        <span class="ao-lane__l">${I.cloud(15)}<b>Always-On</b></span>
        <span class="ao-lane__bar"><i class="ao-lane__on ao-lane__on--full"></i>${NIGHT.map((e, i) => `<i class="ao-pip" data-ao-pip="${i}" style="left:${pct(hm(e.t))}"></i>`).join('')}</span>
      </div>
      <div class="ao-lane ao-lane--box">
        <span class="ao-lane__l">${mark('hetzner', 14)}<b>build-box</b></span>
        <span class="ao-lane__bar"><i class="ao-lane__rest"></i>${NIGHT.map((e, i) => seg(e.run, 'ao-lane__on ao-lane__on--run').replace('<i ', `<i data-ao-run="${i}" `)).join('')}</span>
      </div>
      <div class="ao-axis"><span></span><span class="ao-axis__t">${TICKS.map((t, i) => `<em style="left:${pct(i * 4)}">${t}</em>`).join('')}</span></div>
    </div>
    <ol class="ao-events">${NIGHT.map(
      (e, i) =>
        `<li data-ao-ev="${i}" tabindex="0"><time class="tnum">${e.t}</time><span class="ao-events__g">${e.g}</span><span class="ao-events__t"><b>${esc(e.what)}</b><small>${esc(e.src)} · ${esc(e.did)}</small></span><span class="ao-events__ok">${icon('circleCheck', 15)}</span></li>`,
    ).join('')}</ol>
  </div>
</div>`;

/** Hovering or focusing an event lights its pip and build-box's run on the lanes. */
function mountHero(stage) {
  const root = stage.querySelector('.ao-night');
  if (!root) return;
  const light = (i) => {
    root
      .querySelectorAll('[data-ao-pip],[data-ao-run],[data-ao-ev]')
      .forEach((el) => {
        const k = el.dataset.aoPip ?? el.dataset.aoRun ?? el.dataset.aoEv;
        el.toggleAttribute('data-hot', i !== null && String(i) === k);
      });
    root.toggleAttribute('data-focus', i !== null);
  };
  root.querySelectorAll('[data-ao-ev]').forEach((li) => {
    const i = li.dataset.aoEv;
    li.addEventListener('pointerenter', () => light(i));
    li.addEventListener('focus', () => light(i));
    li.addEventListener('pointerleave', () => light(null));
    li.addEventListener('blur', () => light(null));
  });
}

/* ── 5.1 One message while the laptop sleeps, stepped through on tap ─────────────────────────────────────────────── */

const FLOW_STOPS = [
  { id: 'asleep', label: 'Laptop asleep', icon: 'clock' },
  { id: 'received', label: 'Message received', icon: 'chat' },
  { id: 'waking', label: 'Waking build-box', icon: 'server' },
  { id: 'replied', label: 'Reply delivered', icon: 'check' },
];
const FLOW_SAY = [
  'MacBook Pro is closed for the night. Always-On keeps listening for @fathom_ops_bot.',
  'A message lands at 02:14. Happier checks that it came from Telegram and queues it once, even when Telegram retries.',
  'build-box is stopped, so Happier starts it on your Hetzner account and posts a short notice in the chat.',
  'Claude runs the turn on build-box and answers in the same chat. MacBook Pro never woke up.',
];
const BOX_STATE = ['Stopped', 'Stopped', 'Starting', 'Online'];
const msg = (at, who, html, time, cls = '') =>
  `<li class="ao-msg${cls ? ` ${cls}` : ''}" data-at="${at}"${at ? '' : ' data-on'}><span class="ao-msg__who">${who}</span><p>${html}<time class="tnum">${time}</time></p></li>`;
const FLOW_MSGS = [
  [0, 'Maya', 'Heading out. If checkout acts up tonight, ask here.', '18:52', 'ao-msg--you'],
  [1, 'Maya', 'Checkout returns 500s since the last deploy. Can you look?', '02:14', 'ao-msg--you'],
  [2, 'fathom_ops_bot', 'Waking build-box. I’ll answer here when it’s up.', '02:14', 'ao-msg--notice'],
  [3, 'fathom_ops_bot', 'Found it: the 23:50 deploy rotated the Stripe webhook secret. I updated Production and checkout answers 200 again.', '02:19'],
];
// The chat keeps the height of its fullest step (engines/reserve.js): an invisible copy with every message sits in the same
// cell, so picking a stop never moves the page, new messages land at the bottom, and the height is there before the script.
const FLOW_FEED_GHOST = reserveHTML(
  [`<ol class="ao-chat__feed">${FLOW_MSGS.map((m) => msg(...m).replace(/ data-at="\d+"( data-on)?/, ' data-on')).join('')}</ol>`],
  'div',
);
const FLOW_HTML = `<div class="ao-flow" data-ao-flow data-step="0">
  ${stepRailHTML({ id: 'aof', label: 'One message while the laptop sleeps', panel: 'aof-panel', stops: FLOW_STOPS })}
  <div class="ed-plate ao-stage" data-palette="indigo" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui aui--split ao-scene" id="aof-panel" role="tabpanel" aria-labelledby="aof-t-asleep">
      <div class="aui__main ao-chat" aria-hidden="true">
        <div class="ao-chat__head">${mark('telegram', 18)}<span><b>Fathom ops</b><small>@fathom_ops_bot · Telegram</small></span></div>
        <div class="ed-reserve"><ol class="ao-chat__feed" data-ao-feed>
          <li class="ao-quiet">${I.moon(18)}<span>Quiet since 18:52</span></li>
          ${FLOW_MSGS.map((m) => msg(...m)).join('')}
        </ol>${FLOW_FEED_GHOST}</div>
      </div>
      <div class="aui__side ao-machines" aria-hidden="true">
        <p class="ao-machines__h">Machines</p>
        <ul>
          <li>${icon('laptop', 16)}<span><b>MacBook Pro</b><small>Your desk</small></span><em class="ao-st">${I.moon(12)}Asleep</em></li>
          <li>${mark('hetzner', 15)}<span><b>build-box</b><small>Hetzner · your account</small></span><em class="ao-st" data-ao-box>${BOX_STATE.map((s, i) => `<span data-box="${i}">${i === 2 ? '<span class="aui-spin"></span>' : i === 3 ? I.dot : ''}${s}</span>`).join('')}</em></li>
        </ul>
        <p class="ao-machines__foot">${I.cloud(14)}<span>Always-On listens for @fathom_ops_bot</span></p>
      </div>
    </div>
  </div>
  <p class="ao-say ed-reserve"><span data-ao-say aria-live="polite">${esc(FLOW_SAY[0])}</span>${reserveHTML(FLOW_SAY.map(esc))}</p>
</div>`;

function mountFlow(sec) {
  const root = sec.querySelector('[data-ao-flow]');
  if (!root) return;
  const say = root.querySelector('[data-ao-say]');
  const panel = root.querySelector('#aof-panel');
  const msgs = [...root.querySelectorAll('[data-at]')];
  let step = 0;
  const paint = () => msgs.forEach((el) => el.toggleAttribute('data-on', Number(el.dataset.at) <= step));
  const show = (i) => {
    step = i;
    root.dataset.step = String(i);
    paint();
    if (say) say.textContent = FLOW_SAY[i];
    if (panel) panel.setAttribute('aria-labelledby', `aof-t-${FLOW_STOPS[i].id}`);
    rail.select(i);
    rail.walk(i);
  };
  const rail = armStepRail(root.querySelector('[data-step-rail]'), { onPick: (i) => show(i) });
  show(0);
}

/* ── 5.2 What Happier does, and what runs on your own cloud account ────────────────────────────────────────────────── */

const PLACE = {
  machine: {
    start: 'Asked Hetzner to start build-box',
    up: 'build-box started',
    upSub: 'CX32 · Falkenstein · was stopped',
    note: 'Posted “Waking build-box” in the chat',
    stay: 'Code and transcript stay on build-box',
    trigger: 'Telegram message received',
    triggerSub: '02:14 · checked and queued once',
    done: 'Reply sent to Telegram',
  },
  preset: {
    start: 'Asked Hetzner for a new machine',
    up: 'New machine created and set up',
    upSub: 'node-22 preset · stops after an hour unused',
    note: 'Showed its progress on the Run’s page',
    stay: 'Code and transcript stay on that machine',
    trigger: 'Nightly Workflow is due',
    triggerSub: '02:14 · no machine from the preset was free',
    done: 'Result saved in the Run',
  },
};
const col = (rows) =>
  `<ol>${rows.map((r) => `<li>${r.g}<span><b${r.k ? ` data-ao-k="${r.k}"` : ''}>${r.t}</b>${r.s !== undefined ? `<small${r.ks ? ` data-ao-k="${r.ks}"` : ''}>${r.s}</small>` : ''}</span></li>`).join('')}</ol>`;
const PLACE_HTML = `<div class="ao-place" data-ao-place data-kind="machine">
  <div class="ed-seg ao-place__seg" role="radiogroup" aria-label="What starts for the work">
    <button type="button" role="radio" aria-checked="true" data-ao-kind="machine">A stopped machine</button>
    <button type="button" role="radio" aria-checked="false" data-ao-kind="preset">A new one from a preset</button>
  </div>
  <div class="aui ao-cols" aria-hidden="true">
    <div class="ao-col">
      <p class="ao-col__h">${I.cloud(16)}<b>Always-On</b><small>Routes the work</small></p>
      ${col([
        {
          g: icon('clock', 14),
          t: PLACE.machine.trigger,
          k: 'trigger',
          s: PLACE.machine.triggerSub,
          ks: 'triggerSub',
        },
        {
          g: I.bolt(14),
          t: PLACE.machine.start,
          k: 'start',
          s: 'With the Hetzner key you chose to share',
        },
        {
          g: icon('chat', 14),
          t: PLACE.machine.note,
          k: 'note',
          s: 'A short status, nothing from your code',
        },
      ])}
    </div>
    <div class="ao-col ao-col--yours">
      <p class="ao-col__h">${mark('hetzner', 15)}<b>Your Hetzner account</b><small>Runs the work</small></p>
      ${col([
        {
          g: I.server(14),
          t: PLACE.machine.up,
          k: 'up',
          s: PLACE.machine.upSub,
          ks: 'upSub',
        },
        {
          g: mark('claude', 14),
          t: 'Claude ran the turn',
          s: PLACE.machine.stay,
          ks: 'stay',
        },
        {
          g: icon('send', 14),
          t: PLACE.machine.done,
          k: 'done',
          s: '02:19 · from your daemon',
        },
      ])}
    </div>
  </div>
  <p class="ao-bill">${icon('tag', 14)}<span>You see who pays at admission. On your own cloud account, Hetzner bills you directly with no markup.</span></p>
</div>`;

function mountPlace(sec) {
  const root = sec.querySelector('[data-ao-place]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-ao-kind]')];
  const set = (kind) => {
    root.dataset.kind = kind;
    btns.forEach((b) =>
      b.setAttribute('aria-checked', String(b.dataset.aoKind === kind)),
    );
    const P = PLACE[kind];
    root.querySelectorAll('[data-ao-k]').forEach((el) => {
      el.textContent = P[el.dataset.aoK];
    });
  };
  btns.forEach((b) => b.addEventListener('click', () => set(b.dataset.aoKind)));
}

/* ── 5.3 Five kinds of check, run from outside your servers ────────────────────────────────────────────────────────── */

const CHECKS = [
  {
    kind: 'HTTP',
    target: 'api.fathom.dev/health',
    ok: '200 · 84 ms',
    down: 'No answer · 3 failed',
    id: 'http',
  },
  { kind: 'TLS cert', target: 'fathom.dev', ok: 'Expires in 41 days' },
  { kind: 'TCP', target: 'db.fathom.dev:5432', ok: 'Open · 12 ms' },
  { kind: 'DNS', target: 'fathom.dev · A record', ok: 'Resolves' },
  { kind: 'Heartbeat', target: 'nightly-backup', ok: 'Pinged at 02:00' },
];
const BARS = 30;
const bars = (id) =>
  `<span class="ao-bars">${Array.from({ length: BARS }, (_, i) => `<i${id && i >= BARS - 3 ? ` data-fail="${i - (BARS - 3)}"` : ''}></i>`).join('')}</span>`;
const MON_HTML = `<div class="ao-mon" data-ao-mon data-down="false">
  <div class="ao-mon__ctl">
    <button type="button" class="ao-try" data-ao-down aria-pressed="false"><span class="ao-try__off">Take api.fathom.dev down</span><span class="ao-try__on">Bring it back up</span></button>
    <p class="ao-mon__how">Checked from outside your servers, every minute</p>
  </div>
  <div class="ed-plate ao-stage" data-palette="indigo" data-disc="0.5,0.25,1"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui ao-checks" role="img" aria-label="Five checks on Fathom’s servers: HTTP, TLS certificate, TCP, DNS and heartbeat, each with its last 30 results. When the API stops answering, its row turns red and Happier alerts the team and starts an investigation Workflow.">
      <div class="ao-checks__head" aria-hidden="true"><p><b>Monitoring</b><small>Fathom · 5 checks</small></p><span class="ao-checks__sum"><span class="ao-sum--ok">All passing</span><span class="ao-sum--bad">1 failing</span></span></div>
      <ul class="ao-checks__list" aria-hidden="true">${CHECKS.map(
        (c) =>
          `<li${c.id ? ' data-ao-check' : ''}><span class="ao-kind">${c.kind}</span><span class="ao-checks__t"><b>${esc(c.target)}</b></span>${bars(c.id)}<span class="ao-checks__st">${
            c.id
              ? `<span class="ao-ok">${esc(c.ok)}</span><span class="ao-bad">${esc(c.down)}</span>`
              : esc(c.ok)
          }</span></li>`,
      ).join('')}</ul>
      <ul class="ao-alert" aria-hidden="true">
        <li class="ao-alert__row ao-alert__row--bell">${icon('bell', 16)}<span><b><span class="ao-calm">Alert after 3 failed checks</span><span class="ao-hot">api.fathom.dev is down</span></b><small><span class="ao-calm">To Inbox and the ops chat on Telegram</span><span class="ao-hot">3 failed · 04:12 · to Inbox and Telegram</span></small></span></li>
        <li class="ao-alert__row">${icon('workflow', 16)}<span><b>Investigate an outage</b><small><span class="ao-calm">On failure · Codex on build-box</span><span class="ao-hot">04:12 · Codex on build-box</span></small></span><em class="ao-run"><span class="ao-calm">Ready</span><span class="ao-hot"><span class="aui-spin"></span>Running</span></em></li>
      </ul>
    </div>
  </div>
</div>`;

function mountMon(sec) {
  const root = sec.querySelector('[data-ao-mon]');
  const btn = root?.querySelector('[data-ao-down]');
  if (!root || !btn) return;
  btn.addEventListener('click', () => {
    const down = root.dataset.down !== 'true';
    root.dataset.down = String(down);
    btn.setAttribute('aria-pressed', String(down));
  });
}

/* ── 5.4 One secret at a time: Home-managed for waking, everything else end-to-end encrypted ───────────────────────── */

const SEC_NOTE = {
  home: 'Always-On can read this key to start build-box, so it is not end-to-end encrypted. Your code, transcripts and every other secret still are.',
  e2ee: 'Only your devices can read this key, so Always-On can’t start build-box. The change applies from the next job.',
};
const SEC_HTML = `<div class="aui ao-secrets" data-ao-sec data-mode="home">
  <div class="ao-secrets__head"><b>Saved Secrets</b><small>Fathom · the keys Always-On may use</small></div>
  <ul class="ao-secrets__list">
    <li class="ao-secret">
      <span class="ao-secret__g">${icon('key', 16)}</span>
      <span class="ao-secret__t"><b>Hetzner API key</b><small>Starts build-box when work arrives</small></span>
      <span class="ed-seg aui-seg ao-secret__seg" role="radiogroup" aria-label="Who can read the Hetzner API key">
        <button type="button" role="radio" aria-checked="false" data-ao-mode="e2ee">End-to-end encrypted</button>
        <button type="button" role="radio" aria-checked="true" data-ao-mode="home">Home-managed</button>
      </span>
    </li>
    <li class="ao-secret">
      <span class="ao-secret__g">${icon('key', 16)}</span>
      <span class="ao-secret__t"><b>Production DB password</b><small>Used by your daemon only</small></span>
      <span class="ao-secret__fixed">${icon('lock', 13)}End-to-end encrypted</span>
    </li>
  </ul>
  <p class="ao-secrets__note" data-ao-note aria-live="polite">${icon('shield', 15)}<span>${esc(SEC_NOTE.home)}</span></p>
</div>`;

function mountSec(sec) {
  const root = sec.querySelector('[data-ao-sec]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-ao-mode]')];
  const note = root.querySelector('[data-ao-note] span');
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      const m = b.dataset.aoMode;
      root.dataset.mode = m;
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      if (note) note.textContent = SEC_NOTE[m];
    }),
  );
}

/* ── 5.5 Two equal ways to stay reachable (lab direction A, without prices) ────────────────────────────────────────── */

const tile = ({
  id,
  g,
  title,
  sub,
  pts,
  on,
}) => `<button type="button" class="ao-tile" role="radio" aria-checked="${on}" data-ao-where="${id}">
    <span class="ao-tile__h">${g}<b>${title}</b><i class="ao-radio" aria-hidden="true"></i></span>
    <span class="ao-tile__sub">${sub}</span>
    <span class="ao-tile__pts">${pts.map(([pg, t]) => `<span>${pg}${t}</span>`).join('')}</span>
  </button>`;
const WHERE_FOOT = {
  own: `${I.server(15)}<span><b>vps-ams</b> listens for @fathom_ops_bot. The bot token stays on it.</span><em class="ao-st ao-st--on">${I.dot}Online</em>`,
  cloud: `${I.cloud(15)}<span><b>Happier Cloud</b> listens for @fathom_ops_bot and wakes the machine it answers on.</span>`,
};
const WHERE_HTML = `<div class="ao-where" data-ao-where-root data-where="own">
  <div class="ed-plate ao-stage" data-palette="indigo" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="aui ao-connect">
      <div class="ao-connect__head" aria-hidden="true">${mark('telegram', 20)}<span><b>Connect Telegram</b><small>@fathom_ops_bot · choose what keeps it listening</small></span></div>
      <p class="ao-connect__l" id="ao-where-l">Where it listens</p>
      <div class="ao-tiles" role="radiogroup" aria-labelledby="ao-where-l">
        ${tile({
          id: 'own',
          on: true,
          g: I.server(17),
          title: 'Your own always-on machine',
          sub: 'A Mac mini, home server or VPS you keep on.',
          pts: [
            [I.moon(14), 'Listens while that machine is on'],
            [icon('lock', 14), 'Tokens and secrets stay on your hardware'],
            [icon('check', 14), 'No cost and no limits'],
          ],
        })}
        ${tile({
          id: 'cloud',
          on: false,
          g: I.cloud(17),
          title: 'Let Happier Cloud run it',
          sub: 'Happier keeps listening, even while every machine sleeps.',
          pts: [
            [I.moon(14), 'Listens around the clock'],
            [I.bolt(14), 'Wakes the cloud machine you choose'],
            [icon('check', 14), 'Nothing to keep online, no ports to open'],
          ],
        })}
      </div>
      <p class="ao-connect__foot" data-ao-foot aria-live="polite">${WHERE_FOOT.own}</p>
    </div>
  </div>
  <p class="ao-say">The same channels, webhooks, monitors and automations either way. Switch whenever you like.</p>
</div>`;

function mountWhere(sec) {
  const root = sec.querySelector('[data-ao-where-root]');
  if (!root) return;
  const tiles = [...root.querySelectorAll('[data-ao-where]')];
  const foot = root.querySelector('[data-ao-foot]');
  const pick = (t) => {
    const w = t.dataset.aoWhere;
    root.dataset.where = w;
    tiles.forEach((x) => x.setAttribute('aria-checked', String(x === t)));
    if (foot) foot.innerHTML = WHERE_FOOT[w];
  };
  tiles.forEach((t, i) => {
    t.addEventListener('click', () => pick(t));
    t.addEventListener('keydown', (e) => {
      if (
        e.key !== 'ArrowRight' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp'
      )
        return;
      e.preventDefault();
      const n = tiles[(i + 1) % tiles.length];
      pick(n);
      n.focus();
    });
  });
}

/* ── A cloud machine when none is ready (#fresh-sandbox): a webhook reaches a Run on a machine started for it, with who
   pays and when it stops. Drawn with the shared .aui run header, transcript event lines and one ItemGroup. ── */
const FRESH_HTML = `<div class="aui aui--sheet" role="img" aria-label="Triage new issue, a Run started by a GitHub webhook at 02:14: no machine was ready, so Happier started a new machine from the Node 22 preset on Happier Cloud, the daemon connected, the Run finished, and the machine stops after an hour unused. Paid from the Team's Happier Cloud hours.">
  ${auiRun({ m: 'workflow', title: 'Triage new issue', sub: 'GitHub webhook · 02:14', st: auiState({ fixed: 'done', done: 'Finished in 3 min' }) })}
  <div class="aui-body">
    <div class="ao-fresh">
      ${auiEvent({ g: 'circleCheck', text: 'No machine ready', detail: 'build-box is busy' })}
      ${auiEvent({ g: 'circleCheck', text: 'Started a machine from the Node 22 preset', detail: 'Happier Cloud · 38 s' })}
      ${auiEvent({ g: 'circleCheck', text: 'Run finished', detail: 'Labelled bug · reply drafted' })}
    </div>
    ${auiGroup({ rows: [
      auiRow({ g: 'user', title: 'Paid by', sub: 'Team Cloud hours', meta: '0.1 h' }),
      auiRow({ g: 'clock', title: 'When unused', sub: 'Then the next Run wakes it', meta: 'Stop after 1 h' }),
    ] })}
  </div>
</div>`;

export default {
  hero: {
    layout: 'center',
    title: 'Automations and chat channels that answer while your laptop sleeps',
    lede: 'Keep webhooks, Telegram, Slack, schedules, and server monitors running around the clock. Run the listener on your own machine, or let Happier Cloud handle it so nothing on your desk has to stay awake.',
    stage: HERO_STAGE,
    mount: mountHero,
    cap: 'One night at Fathom: four events handled while the laptop slept, each on a machine that woke only for its job.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'custom',
      id: 'receive',
      eyebrow: 'WHILE YOU SLEEP',
      title: 'Receive messages and triggers while your computer is closed',
      lede: 'Connect your chat channels and repository triggers once. When a Telegram message, Slack mention, GitHub webhook, Linear issue assignment or comment mention, or scheduled automation arrives, Happier verifies the signature, deduplicates retries, and queues the work reliably. Run this listener on your own home server or VPS, or let Happier Cloud catch every event for you with nothing to keep online and no port forwarding to configure.',
      html: FLOW_HTML,
      mount: mountFlow,
    },
    {
      type: 'custom',
      id: 'wake',
      label: 'Wake a machine or start a new one',
      html: `<div class="ed-spot ao-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">YOUR OWN COMPUTE</p><h3 id="wake-h">Wake a cloud machine for incoming work</h3><p>When a message, webhook or schedule needs a stopped cloud machine, Happier starts it on your cloud account, waits for it to connect, runs the job and reports the result. A Workflow can also use a machine preset; see <a class="ed-inline-link" href="#fresh-sandbox">a cloud machine when none is ready</a>. See how <a class="ed-inline-link" href="/features/machines#pools">Machine Pools place work</a>.</p><ul class="ed-spot__pts"><li>A chat answers on the machine you connect it to</li><li>SSH remote hosts join Machines with power control following their real capabilities, separate from cloud compute provisioning</li><li>A closed personal laptop is never woken; a trigger aimed at it says it is offline</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage ao-stage" data-palette="indigo" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${PLACE_HTML}</div></figure></div>`,
      mount: mountPlace,
    },
    {
      type: 'spotlights',
      id: 'fresh-sandbox',
      label: 'A cloud machine when none is ready',
      items: [
        {
          flip: true,
          eyebrow: 'WHEN NO MACHINE IS READY',
          title: 'Start a cloud machine when nothing is&nbsp;ready',
          text: 'Run an eligible deployment, check or Workflow with every computer of yours off. Happier wakes an existing target, starts a fresh sandbox when none is free, or lets you enroll a Machine for continued use.',
          points: [
            '<b>You see who pays.</b> Your own cloud account or the hours in your plan, named on the machine’s page.',
            '<b>You choose when it sleeps.</b> After an hour unused by default, after another time, or never.',
          ],
          link: { href: '/features/machines#pools', label: 'Send work to a Machine Pool →' },
          pic: { html: FRESH_HTML, ar: 1.05, w: 460 },
          cap: 'A webhook at 02:14, a machine started for it, asleep again after an hour unused.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'monitors',
      eyebrow: 'MONITORS',
      title: 'Around-the-clock monitoring for your live servers',
      lede: 'A server that goes down cannot run its own health checks. Always-On probes your servers continuously across HTTP endpoints, TLS certificates, TCP ports, DNS records, and heartbeats. When a check crosses its failure threshold, Happier fires your alert or kicks off an investigation workflow automatically.',
      html: MON_HTML,
      mount: mountMon,
    },
    {
      type: 'custom',
      id: 'secrets',
      label: 'Per-secret control',
      html: `<div class="ed-spot ed-spot--flip ao-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">SECRETS</p><h3 id="secrets-h">Explicit, per-secret control when a worker wakes a machine</h3><p>Waking a cloud machine or posting a short wake notice requires the listener to read specific provider or bot credentials. When Happier Cloud runs that listener for you, you opt in per secret as Home-managed, and Happier states plainly that those chosen secrets are readable by the server rather than end-to-end encrypted. Your repositories, other secrets, and agent transcripts remain end-to-end encrypted, and revoking a secret back to E2EE takes effect on the next job.</p><ul class="ed-spot__pts"><li>One choice per secret, never a blanket grant</li><li>The worker reads a key only for the job it was admitted for</li><li>Running the listener yourself keeps every secret on your machine</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage ao-stage" data-palette="indigo" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${SEC_HTML}</div></figure></div>`,
      mount: mountSec,
    },
    {
      type: 'custom',
      id: 'where',
      eyebrow: 'YOUR CHOICE',
      title: 'Run it on your own machine, or let Happier Cloud run it',
      lede: 'If you already have a Mac mini, home server, or VPS, run Happier there and keep every trigger, monitor, and credential on your own hardware at no cost. If you would rather not maintain an always-on computer, let Happier Cloud run the listener and monitors for you so there is no box to keep online, no setup, and no ingress to maintain. Either way, your Workflows stay the same.',
      html: WHERE_HTML,
      mount: mountWhere,
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Always-On',
      items: [
        [
          'Do I need Happier Cloud to use Always-On?',
          'No. Every channel, webhook, schedule, and server monitor runs on your own always-on computer, home server, or VPS at no cost. Letting Happier Cloud run it is a convenience when you do not want to keep a machine online or manage inbound webhooks yourself.',
        ],
        [
          'Can Happier read my code or agent transcripts when a cloud worker wakes a machine?',
          'The agent and your code run on your machine, not on the worker. The worker routes the trigger, posts a short wake notice and asks your cloud provider to start the machine. An incoming webhook, such as a new pull request, passes through it on the way. On an end-to-end encrypted Account, your transcripts stay encrypted. The exception is a Workflow you choose to have held by Happier: the Home can read what that Workflow needs in order to run it.',
        ],
        [
          'Do I need a computer of my own?',
          'No. Save a machine preset for a provider such as E2B, Vercel or Daytona and turn on Allow cloud runs. Your Home then makes the machine when a Workflow is due or you press Run now, installs the Agent if it is missing, and starts the machine again for the next Run. You sign in to the Agent as usual.',
        ],
        [
          'What happens when a cloud machine can’t be made?',
          'If the provider refuses to make it, or the provider key was removed, the Run ends and says why on its page and in your list. A Run waiting for a new or sleeping machine says what that machine is doing.',
        ],
        [
          'Can GitHub start a Workflow without a webhook address and secret to copy?',
          'Yes, once your Home’s operator has set up its GitHub App. Choose the repository and “Home app” in the trigger, then approve the app on GitHub. Pushes, issues and pull requests then reach your trigger, even while your own computers are off. You need to own that GitHub account or be an owner of the organization. On any other Home, the trigger gives you an address and a secret to paste into GitHub.',
        ],
        [
          'Who pays for the cloud machine or sandbox compute?',
          'You see who pays before anything starts: the cloud computer hours in your Happier Cloud plan or your Team’s seats, an eligible Team provider, or your own cloud provider account directly. Hours count while a computer from your plan runs, and Happier adds no markup on your own cloud account or AI model usage. A stopped machine can still cost money: most providers charge for its storage, and Hetzner and DigitalOcean charge for the whole server until you delete it.',
        ],
        [
          'Can Always-On wake my personal laptop while the lid is closed?',
          'No. Always-On wakes configured cloud machines or starts sandboxes on your cloud provider account. If a trigger targets a closed personal laptop with no cloud fallback, Happier reports clearly that the machine is offline.',
        ],
        [
          'Can I switch between running it myself and letting Happier Cloud run it?',
          'Yes. Your workflows, channels, and provider connections follow the same Happier configuration. You can move the listener onto your own machine or hand it to Happier Cloud without rebuilding your automations.',
        ],
      ],
    },
  ],
  close: {
    title: 'Let your automations answer while you sleep.',
    text: 'Join the Happier 0.3 Alpha to keep channels, triggers and monitors running on your own always-on machine, or let Happier Cloud run them for you.',
  },
};
