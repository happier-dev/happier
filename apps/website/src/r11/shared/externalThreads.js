/* ── External conversations into Happier (shared by /features/discussions and /features/channels) ──────────────────────
   One diagram, two framings. Outside threads (Slack, GitHub, Discord, Telegram, email) reach Happier through a Channels
   link; inside Happier, the sender is checked and the link routes the message to its target; then the right people and
   agents hear it. Product truth: apps/docs channels.mdx and discussions.mdx; packages/plugins/channels (sender check,
   routing, fresh session per thread, publication approval); engines/follow.js (follow levels: Everything hears plain
   messages, Important does not, Quiet stays silent; a direct ask reaches the asked agent at any level).

   framing 'discussion': every thread lands in one Discussion; followers are notified at the level they chose and agents
   answer when they follow everything or are asked by name.
   framing 'channels': the link picks the target (a linked Session, a Discussion, or a fresh session for the thread); the
   agent works on your machine, asks first when it must, and the reply goes back to the same thread once. */
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme, reduced } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintAll = (root) => {
  paintMarks(root, theme());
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
};
const CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const LOCK =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const LOGO = `<img class="xt-logo xt-logo--on-dark" src="/r11/assets/logotype-light.png" alt="Happier" height="20" width="92" decoding="async"><img class="xt-logo xt-logo--on-light" src="/r11/assets/logotype-dark.png" alt="Happier" height="20" width="92" decoding="async">`;

const SRC = {
  slack: {
    name: 'Slack',
    where: '#releases',
    who: 'Mara',
    ini: 'M',
    text: 'Deploy drained in 7.9 s on staging. Is the retry cap still OK?',
    check: 'Mara is an allowed sender',
    route: {
      kind: 'Linked Session',
      title: 'Release 0.3',
      sub: 'Claude Code · MacBook Pro',
      icon: 'agent',
      agent: 'Claude Code',
    },
  },
  github: {
    name: 'GitHub',
    where: 'PR #212 comment',
    who: 'jules-dev',
    ini: 'J',
    text: 'CI flaked twice on checkout.spec.ts during the relay restart.',
    check: 'jules-dev is a repo member',
    route: {
      kind: 'Linked Session',
      title: 'PR #212 · retry budget',
      sub: 'Codex · build-vps',
      icon: 'agent',
      agent: 'Codex',
    },
    approve: 'Post this reply on PR #212',
  },
  discord: {
    name: 'Discord',
    where: '#release-0-3',
    who: 'Rin',
    ini: 'R',
    text: 'Seeing “Retrying…” for 12 s on 3G. Expected?',
    check: 'Rin is an allowed sender',
    route: {
      kind: 'Discussion',
      title: 'Retry cap during deploys',
      sub: '4 people, 3 agents',
      icon: 'chat',
    },
  },
  telegram: {
    name: 'Telegram',
    where: 'Ops on-call',
    who: 'Omar',
    ini: 'O',
    mention: 'checkout',
    text: '@Checkout UI retry states is the banner timer safe on unmount?',
    check: 'Omar paired with a one-time code',
    route: {
      kind: 'Fresh Session',
      title: 'Ops on-call · banner timer',
      sub: 'New for this thread · replies only',
      icon: 'sessions',
      agent: 'Claude Code',
    },
  },
  email: {
    name: 'Email',
    where: 'releases@acme.dev',
    who: 'Priya',
    ini: 'P',
    text: 'Customer report: checkout hung for 20 s during last night’s deploy.',
    check: 'Signed by acme.dev (DKIM & DMARC)',
    route: {
      kind: 'Fresh Session',
      title: 'Re: checkout hung for 20 s',
      sub: 'New for this thread · replies only',
      icon: 'sessions',
      agent: 'Claude Code',
    },
  },
};
const IDS = Object.keys(SRC);
const ROOM = {
  kind: 'Discussion',
  title: 'Retry cap during deploys',
  sub: '4 people, 3 agents',
  icon: 'chat',
};
const FOLLOW = [
  { ini: 'AS', name: 'Ana Silva', c: '#8b6cf6', level: 'Everything' },
  { ini: 'BO', name: 'Ben Okafor', c: '#e0577a', level: 'Important' },
  { ini: 'MK', name: 'Mei Kato', c: '#1fa39a', level: 'Quiet' },
];
const AGENTS = [
  { id: 'release', name: 'Release Bot', icon: 'bot', level: 'Everything' },
  {
    id: 'checkout',
    name: 'Checkout UI retry states',
    mark: 'claude',
    level: 'Quiet',
  },
  { id: 'anti', name: 'Antigravity', mark: 'antigravity', level: 'Quiet' },
];

const av = (p) =>
  p.mark
    ? `<span class="xt__av xt__av--agent" aria-hidden="true">${dotMark(p.mark, 15)}</span>`
    : p.icon
      ? `<span class="xt__av xt__av--agent" aria-hidden="true">${dotIcon(p.icon, 15)}</span>`
      : `<span class="xt__av" style="--av:${p.c}" aria-hidden="true">${esc(p.ini)}</span>`;
const pill = (on, yes, no) =>
  `<span class="xt__res${on === true ? ' is-on' : on === 'wait' ? ' is-wait' : ''}">${on === true ? CHECK : ''}${on === true ? yes : no}</span>`;

/** @param {{ framing: 'discussion' | 'channels' }} opts */
export function externalThreadsHTML({ framing }) {
  const wire = (y0, y1, i, cls) =>
    `<path class="${cls}" data-w="${i}" pathLength="100" d="M0 ${y0} C 55 ${y0}, 45 ${y1}, 100 ${y1}" vector-effect="non-scaling-stroke"/>`;
  const outLabel =
    framing === 'discussion' ? 'Who hears it' : 'On your machine, then back';
  // The server HTML is the mounted first state (Slack, landed), so the figure has its final height before the script runs.
  const S0 = SRC[IDS[0]];
  return `<div class="xt" data-xt data-framing="${framing}" data-src="${IDS[0]}" data-phase="4">
    <div class="ed-plate xt__stage" data-palette="indigo" data-disc="0.5,0.2,1.05">
      <canvas class="art" aria-hidden="true"></canvas>
      <div class="xt__grid">
        <div class="xt__col xt__col--src" role="radiogroup" aria-label="Where the conversation starts">
          <p class="xt__h">Where your team talks</p>
          ${IDS.map((id, i) => `<button type="button" role="radio" class="xt-glass xt__src" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-xt-src="${id}"><span class="xt__logo">${dotMark(id, 26)}</span><span><b>${SRC[id].name}</b><small>${esc(SRC[id].where)}</small></span></button>`).join('')}
        </div>
        <svg class="xt__wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${IDS.map((_, i) => wire(15 + i * 17.5, 50, i, i ? 'xt__w' : 'xt__w is-on')).join('')}</svg>
        <div class="xt__col xt__col--hub">
          <div class="xt-glass xt__hub">
            <p class="xt__brand">${LOGO}<span class="xt__e2e">${LOCK}End-to-end encrypted</span></p>
            <ol class="xt__steps" data-xt-steps>${stepsHTML(S0, framing, 4)}</ol>
            <div class="xt__target" data-xt-target>${targetHTML(S0, IDS[0], framing, 4)}</div>
          </div>
        </div>
        <svg class="xt__wires xt__wires--out" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${wire(50, 26, 0, 'xt__w xt__w--out')}${wire(50, 74, 1, 'xt__w xt__w--out')}</svg>
        <div class="xt__col xt__col--out" aria-label="${outLabel}" data-xt-out>${outHTML(S0, IDS[0], framing, 4)}</div>
      </div>
    </div>
    <p class="xt__status ed-reserve"><span aria-live="polite" data-xt-status>${esc(statusText(S0, framing))}</span>${reserveHTML(IDS.map((id) => esc(statusText(SRC[id], framing))))}</p>
  </div>`;
}

/** The caption once the message has landed. Every source's caption is reserved (engines/reserve.js), so it never resizes. */
function statusText(S, framing) {
  if (framing === 'discussion')
    return S.mention
      ? `${S.who} asks an agent by name in ${S.name}, so Checkout UI retry states answers from its own session even though it follows at Quiet. The answer goes back to ${S.where}.`
      : `${S.who}’s ${S.name} message lands in the Discussion. Ana follows everything and is notified; Release Bot reads it; nobody else is woken.`;
  return `${S.name}: ${S.check}, so the message goes to the ${S.route.kind.toLowerCase()} “${S.route.title}”. The answer goes back to ${S.where}, once.`;
}

function stepsHTML(S, framing, phase) {
  const target = framing === 'discussion' ? ROOM : S.route;
  const row = (n, label, done, text) =>
    `<li class="xt__step${done ? ' is-done' : phase === n - 1 ? ' is-now' : ''}"><i aria-hidden="true">${done ? CHECK : n}</i><span><b>${label}</b><small>${done ? text : 'Checking…'}</small></span></li>`;
  return (
    row(1, 'Sender checked', phase >= 1, esc(S.check)) +
    row(
      2,
      'Routed',
      phase >= 2,
      `To the ${esc(target.kind.toLowerCase())} “${esc(target.title)}”`,
    )
  );
}

const msgBody = (S, mark) =>
  `<p class="xt__from">${mark}<span>From <b>${esc(S.who)}</b> via ${esc(S.name)} · ${esc(S.where)}</span></p><p class="xt__mb">${esc(S.text)}</p>`;
/* The landed message keeps the height of the longest one (engines/reserve.js). */
const MSG_GHOSTS = reserveHTML(
  IDS.map((id) => `<div class="xt__msg">${msgBody(SRC[id], '<i class="xt__mark"></i>')}</div>`),
  'div',
);

function targetHTML(S, id, framing, phase) {
  const T = framing === 'discussion' ? ROOM : S.route;
  const msg =
    phase >= 3
      ? `<div class="xt__msg">${msgBody(S, dotMark(id, 14))}</div>`
      : '<div class="xt__msg xt__msg--wait" aria-hidden="true"><span></span><span></span></div>';
  return `<p class="xt__th">${dotIcon(T.icon, 18)}<span><b>${esc(T.title)}</b><small>${esc(T.kind)} · ${esc(T.sub)}</small></span></p><div class="ed-reserve">${MSG_GHOSTS}${msg}</div>`;
}

/* The reply card's title and line keep the height of the longest source's (engines/reserve.js), so the card never grows
   as the walkthrough moves from one source to the next. */
const replyHead = (id) => `<p class="xt__ch">${dotMark(id, 16)}<b>Back in ${esc(SRC[id].where)}</b><small>same thread</small></p>`;
const replyDone = (S) => `${CHECK}<span>Reply posted once, split to fit ${esc(S.name)}</span>`;
const REPLY_HEAD_GHOSTS = reserveHTML(IDS.map(replyHead), 'div');
const REPLY_GHOSTS = reserveHTML(IDS.map((id) => `<p class="xt__reply is-on">${replyDone(SRC[id])}</p>`), 'div');

function outHTML(S, id, framing, phase) {
  const done = phase >= 4;
  if (framing === 'discussion') {
    const people = FOLLOW.map(
      (f) =>
        `<li>${av(f)}<span><b>${esc(f.name)}</b><small>Follows ${f.level}</small></span>${done ? pill(f.level === 'Everything', 'Notified', f.level === 'Important' ? 'Not for this one' : 'Silent') : pill(false, '', '…')}</li>`,
    ).join('');
    const agents = AGENTS.map((g) => {
      const asked = S.mention === g.id,
        hears = asked || g.level === 'Everything';
      return `<li>${av(g)}<span><b>${esc(g.name)}</b><small>${asked ? 'Asked by name' : `Follows ${g.level}`}</small></span>${done ? pill(hears, asked ? 'Answers' : 'Reads it', 'Stays asleep') : pill(false, '', '…')}</li>`;
    }).join('');
    return `<section class="xt-glass xt__card" aria-label="People who follow the Discussion"><p class="xt__ch">${dotIcon('bell', 16)}<b>People</b><small>at the level each one chose</small></p><ul>${people}</ul></section>
      <section class="xt-glass xt__card" aria-label="Agents in the Discussion"><p class="xt__ch">${dotIcon('agent', 16)}<b>Agents</b><small>each in its own Session</small></p><ul>${agents}</ul></section>`;
  }
  const T = S.route;
  const works = T.kind === 'Discussion' ? 'Release Bot reads it in the room' : `${T.agent} is on it`;
  const rows = [
    `<li>${av({ icon: 'agent' })}<span><b>${esc(works)}</b><small>The transcript names who asked</small></span>${done ? pill(true, 'Working', '') : pill(false, '', '…')}</li>`,
    `<li>${av({ icon: 'lock' })}<span><b>${esc(S.approve || 'Asks before anything risky')}</b><small>Approve in the thread or on your phone</small></span>${done ? pill('wait', '', 'Needs you') : pill(false, '', '…')}</li>`,
  ].join('');
  return `<section class="xt-glass xt__card" aria-label="On your machine"><p class="xt__ch">${dotIcon('machines', 16)}<b>On your machine</b><small>no open ports</small></p><ul>${rows}</ul></section>
    <section class="xt-glass xt__card xt__card--reply" aria-label="The reply"><div class="ed-reserve">${REPLY_HEAD_GHOSTS}${replyHead(id)}</div>
      <div class="ed-reserve">${REPLY_GHOSTS}<p class="xt__reply${done ? ' is-on' : ''}">${done ? replyDone(S) : '<span>Waiting for the answer…</span>'}</p></div></section>`;
}

export function mountExternalThreads(sec) {
  const root = sec.querySelector('[data-xt]');
  if (!root) return;
  const framing = root.dataset.framing;
  const q = (s) => root.querySelector(s);
  const btns = [...root.querySelectorAll('[data-xt-src]')];
  let src = 'slack',
    phase = 4,
    timers = [],
    visible = false,
    touched = false;
  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const render = () => {
    const S = SRC[src],
      i = IDS.indexOf(src);
    root.dataset.src = src;
    root.dataset.phase = String(phase);
    btns.forEach((b) => {
      const on = b.dataset.xtSrc === src;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    root
      .querySelectorAll('.xt__w:not(.xt__w--out)')
      .forEach((p) => p.classList.toggle('is-on', +p.dataset.w === i));
    q('[data-xt-steps]').innerHTML = stepsHTML(S, framing, phase);
    q('[data-xt-target]').innerHTML = targetHTML(S, src, framing, phase);
    q('[data-xt-out]').innerHTML = outHTML(S, src, framing, phase);
    if (phase >= 4) q('[data-xt-status]').textContent = statusText(S, framing);
    paintAll(root);
  };
  // One pass: the message travels in, is checked, routed, lands, and the right side resolves. Reduced motion shows the end.
  const play = () => {
    clear();
    if (reduced()) {
      phase = 4;
      render();
      return;
    }
    phase = 0;
    render();
    [650, 1300, 1950, 2600].forEach((t, k) =>
      timers.push(
        setTimeout(() => {
          phase = k + 1;
          render();
        }, t),
      ),
    );
  };
  const arm = () => {
    if (touched || !visible || reduced()) return;
    timers.push(
      setTimeout(() => {
        src = IDS[(IDS.indexOf(src) + 1) % IDS.length];
        play();
        arm();
      }, 5600),
    );
  };
  const pick = (id, focus) => {
    touched = true;
    clear();
    src = id;
    play();
    if (focus) q(`[data-xt-src="${id}"]`)?.focus();
  };
  btns.forEach((b) => b.addEventListener('click', () => pick(b.dataset.xtSrc)));
  q('.xt__col--src').addEventListener('keydown', (e) => {
    const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[
      e.key
    ];
    if (!d) return;
    e.preventDefault();
    pick(IDS[(IDS.indexOf(src) + d + IDS.length) % IDS.length], true);
  });
  render();
  let seen = false;
  new IntersectionObserver(
    ([e]) => {
      visible = e.isIntersecting;
      if (visible && !seen) {
        seen = true;
        play();
        arm();
      } else if (visible) arm();
      else clear();
    },
    { threshold: 0.4 },
  ).observe(q('.xt__grid'));
}
