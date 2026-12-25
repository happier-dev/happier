// The work loop: one incident followed all the way round, from the alert back to the alert. Ten stops on one dotted track
// that closes on itself, one Task and one commit in the middle, and the two stops that wait for a person in amber.
//
// Truth: .project/plans/2026-11-22-agent-work-loop F5 (Fix an incident ends at the open pull request and a person merges; a
// separate check after the deploy resolves, reopens or splits the same Task), 2026-12-20-application-qa F2/F7 (the recorded
// app run on a pull request) and 2026-10-24-servers-and-deployments 44 and 47 (preview templates; Production asks by default,
// or a trigger is approved in advance). The incident is the one drawn in design-lab/work-loop-factory.
//
//   workLoopHTML()                   the whole picture: the track and the Task card with every stop's words (Software factory)
//   workLoopHTML({ compact: true })  the track alone, a still with a dot that walks it (/why, the Software factory use case)
//   mountWorkLoop(root)              arms either one
// It lays itself out from its own width (container queries): a wide round trip, or two columns that go down and come back up.
// Inside another card (a demo on a plate) the host adds .wl-box, which gives the track that card's colour.
// The markup links its own stylesheet (/r11/styles/components/work-loop.css).
import { icon, mark, spin } from './aui.js';
import { reduced } from './runtime.ts';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const row = (g, title, sub, end = '') => `<li>${g}<span><b>${title}</b><small>${sub}</small></span>${end}</li>`;
const ok = (t) => `<em data-tone="ok">${icon('check', 13)}${t}</em>`;
const rows = (...li) => `<ul class="wl-rows">${li.join('')}</ul>`;
/** Failing checkouts over the morning: rising before the fix, falling after the release. */
const chart = (points, marker) => {
  const xy = points.map((v, i) => [(i / (points.length - 1)) * 300, 72 - v * 64]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return `<svg class="wl-chart" viewBox="0 0 300 76" preserveAspectRatio="none" aria-hidden="true"><path class="wl-chart__a" d="${d}L300 76L0 76Z"/><path class="wl-chart__l" d="${d}"/>${marker ? `<path class="wl-chart__m" d="M${marker} 0V76"/>` : ''}</svg>`;
};
/** The shop's own checkout, as the recorded run and the preview show it. */
const shop = `<span class="wl-shop"><span>2 × House blend<i>€24.80</i></span><span>Welcome discount<i>−€2.48</i></span><span class="wl-shop__t">Total<i>€22.32</i></span><span class="wl-shop__b">Pay €22.32</span></span>`;

/** Where the person decides: `gate`. The rest moves on by itself. `say` is [status words, tone] on the Task. */
const STOPS = [
  { id: 'alert', label: 'Alert', fact: '312 people hit it', icon: 'bell', say: ['New', 'fail'],
    title: 'Checkout starts failing',
    text: 'Sentry reports the error, and your rule picks it up. Nobody has to be awake for it.',
    link: ['/features/issues', 'PRs and Issues'],
    ui: `<div class="wl-num"><b>3.1%</b><span>of checkouts fail since 2.41.0</span></div>${chart([0.04, 0.05, 0.04, 0.06, 0.05, 0.34, 0.62, 0.78, 0.86, 0.92])}` },
  { id: 'task', label: 'Task', fact: 'one agent claims it', icon: 'plan', say: ['Claimed', ''],
    title: 'It becomes one Task',
    text: 'The error, the fix, the checks and the release all stay on this Task until the problem is gone.',
    link: ['/features/software-factory#queue', 'The Ready queue'],
    ui: rows(row(mark('sentry', 17), 'CHECKOUT-API-4F2', 'The alert it came from'), row(mark('claude', 17), 'Claude Code', 'Took it, so nobody else does'), row(icon('server', 17), 'Mac Studio', 'In its own worktree')) },
  { id: 'fix', label: 'Fix', fact: 'second opinion agrees', icon: 'agent', say: ['Fixing', 'work'],
    title: 'One agent fixes it, another doubts it',
    text: 'Claude Code finds the cause and adds a test that failed before. Codex starts fresh and tries to prove it wrong.',
    link: ['/features/agents', 'Agents working together'],
    ui: rows(row(mark('claude', 17), 'Round after the discount', 'checkout/total.ts', '<em class="wl-diff"><i>+42</i><i>−8</i></em>'), row(mark('codex', 17), 'Second opinion', 'Replayed 20 failing carts', ok('Agrees'))) },
  { id: 'checks', label: 'Checks', fact: 'app run recorded', icon: 'capture', say: ['Checking', 'work'],
    title: 'The tests run, and so does the app',
    text: 'CI checks the pull request. An agent buys something like a customer would, and you can watch the recording.',
    link: ['/features/app-testing', 'App testing'],
    ui: `<div class="wl-rec">${shop}<span class="wl-rec__bar">${icon('play', 13)}<span><i></i></span><small>0:14</small></span></div><p class="wl-pass">${icon('check', 14)}6 of 6 checks passed on the same commit</p>` },
  { id: 'preview', label: 'Preview', fact: 'its own address', icon: 'browser', say: ['Checking', 'work'],
    title: 'Try it before anyone else does',
    text: 'With a preview set up, the pull request gets its own address. Open it on your phone and pay for a cart.',
    link: ['/features/deployments', 'Deployments'],
    ui: `<div class="wl-web"><p>${icon('lock', 12)}pr-2493.preview.acme.dev</p>${shop}</div>` },
  { id: 'review', label: 'Review', fact: 'nothing left open', icon: 'review', say: ['In review', ''],
    title: 'Read by someone who didn’t write it',
    text: 'A fresh reviewer goes through the exact commit the checks ran on, and every finding is settled before it reaches you.',
    link: ['/features/reviews', 'Reviews'],
    ui: rows(row(mark('codex', 17), 'Older carts have no currency', 'Checked against the code', ok('Covered')), row(mark('codex', 17), 'Nothing else found', 'On commit a4c91e7', ok('Clean'))) },
  { id: 'merge', label: 'You merge', fact: 'waits for you', icon: 'branch', gate: true, say: ['Needs you', 'needs'],
    title: 'Here it stops for you',
    text: 'The agents are done. The fix, the recording, the preview and the review are in one place, ready when you are.',
    link: ['/features/reviews#walkthrough-tour', 'Read a change in order'],
    ui: `<ul class="wl-ready">${['6 checks passed', 'App run recorded', 'Preview is healthy', 'Review has nothing open'].map((t) => `<li>${icon('check', 14)}${t}</li>`).join('')}</ul><button type="button" class="wl-b" data-wl-next>Merge pull request</button>` },
  { id: 'release', label: 'You release', fact: 'Production asks first', icon: 'rocket', gate: true, say: ['Needs you', 'needs'],
    title: 'Production asks first',
    text: 'The merged commit is ready to go out. Say yes here, or approve this kind of release once and let it through.',
    link: ['/features/workflows#approvals', 'Approvals'],
    ui: `${rows(row(icon('box', 17), 'Release 2.41.1', 'Commit a4c91e7'), row(icon('globe', 17), 'Production', 'Now on 2.41.0'))}<button type="button" class="wl-b" data-wl-next>Release to Production</button>` },
  { id: 'watch', label: 'Watched', fact: 'errors 3.1% → 0.02%', icon: 'pulse', say: ['Watching', 'work'],
    title: 'The release gets watched',
    text: 'A separate check compares this exact error before and after the release. It doesn’t take the fix’s word for it.',
    link: ['/features/monitoring', 'Monitoring'],
    ui: `<div class="wl-num"><b>0.02%</b><span>after 2.41.1, down from 3.1%</span></div>${chart([0.86, 0.9, 0.93, 0.9, 0.92, 0.5, 0.14, 0.06, 0.04, 0.03], 150)}` },
  { id: 'end', label: 'Resolved', fact: 'or reopened, or split', icon: 'repeat', say: ['Resolved', 'ok'],
    title: 'Closed, or round again',
    text: 'The Task ends when the problem does. If it comes back, or turns out to be two, the work picks up from here.',
    link: ['/use-cases/software-factory', 'A factory from start to finish'],
    ui: `<ul class="wl-ends">${[
      ['alert', 'Resolved', 'The Task and the alert close'],
      ['fix', 'Reopened', 'Still failing? Back to the fix'],
      ['task', 'Split', 'A second problem gets its own Task'],
    ].map(([to, t, s]) => `<li><button type="button" data-wl-to="${to}"><span><b>${t}</b><small>${s}</small></span>${icon('chevR', 15)}</button></li>`).join('')}</ul>` },
];
const REST = STOPS.findIndex((s) => s.gate);
const COMMIT = STOPS.findIndex((s) => s.id === 'checks');

const status = ([words, tone]) => `${tone === 'work' ? spin : tone === 'ok' ? icon('check', 13) : tone ? '<i></i>' : ''}${words}`;
const inner = (s) => `<canvas data-dot-icon="${s.icon}" data-size="34" aria-hidden="true"></canvas><b>${s.label}</b><small>${s.fact}</small>`;
const track = '<svg class="wl-track" aria-hidden="true"><rect width="100%" height="100%"/><path class="wl-track__all"/><path class="wl-track__lit"/></svg><i class="wl-dir" aria-hidden="true"></i><i class="wl-dir wl-dir--back" aria-hidden="true"></i>';

export function workLoopHTML({ compact = false, id = 'wl' } = {}) {
  const attrs = (s, i) => `class="wl-stop"${s.gate ? ' data-gate' : ''}${i === REST ? ' data-at' : ''}`;
  const stops = STOPS.map((s, i) =>
    compact
      ? `<li><span ${attrs(s, i)}>${inner(s)}</span></li>`
      : `<li role="presentation"><button type="button" role="tab" id="${id}-t${i}" aria-controls="${id}-p${i}" aria-selected="${i === REST}" tabindex="${i === REST ? 0 : -1}" ${attrs(s, i)}>${inner(s)}</button></li>`,
  ).join('');
  const list = compact ? `<ol class="wl-stops" aria-label="One incident, all the way round">${stops}</ol>` : `<ol class="wl-stops" role="tablist" aria-label="One incident, all the way round">${stops}</ol>`;
  const task = `<div class="wl-task"><span><b>TypeError in checkout total</b><small><span>CHECKOUT-API-4F2</span><span data-wl-pr>${icon('branch', 12)}#2493</span><span data-wl-pr>a4c91e7</span></small></span><em class="wl-say" data-wl-say data-tone="${STOPS[REST].say[1]}">${status(STOPS[REST].say)}</em></div>`;
  const card = compact
    ? `<div class="aui wl-card">${task}</div>`
    : `<div class="aui wl-card">${task}<div class="wl-panels">${STOPS.map(
        (s, i) => `<div class="wl-panel" role="tabpanel" id="${id}-p${i}" aria-labelledby="${id}-t${i}" tabindex="-1"${i === REST ? ' data-on' : ' inert'}><div class="wl-panel__t"><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p><a href="${s.link[0]}">${esc(s.link[1])} <span aria-hidden="true">→</span></a></div><div class="wl-ui">${s.ui}</div></div>`,
      ).join('')}</div></div>`;
  return `<link rel="stylesheet" href="/r11/styles/components/work-loop.css"><div class="wl${compact ? ' wl--compact' : ''}" data-wl><div class="wl-loop">${track}${list}${card}</div></div>`;
}

const PITCH = 8; // px between the track's dots (work-loop.css draws the server's track with the same dash)
const DWELL = 3400; // time to read a stop before the work moves on
const WALK = 760; // from one stop to the next

export function mountWorkLoop(host) {
  const root = host.matches?.('[data-wl]') ? host : host.querySelector('[data-wl]');
  if (!root || root.dataset.armed) return;
  root.dataset.armed = '';
  const compact = root.classList.contains('wl--compact');
  const loop = root.querySelector('.wl-loop');
  const svg = root.querySelector('.wl-track');
  const all = root.querySelector('.wl-track__all');
  const lit = root.querySelector('.wl-track__lit');
  const stops = [...root.querySelectorAll('.wl-stop')];
  const panels = [...root.querySelectorAll('.wl-panel')];
  const say = root.querySelector('[data-wl-say]');
  const dot = document.createElement('i');
  dot.className = 'wl-dot';
  loop.append(dot);

  let at = REST;
  let len = 0; // where the dot stands on the track
  let marks = []; // where each stop stands
  const origin = { x: 0, y: 0 }; // the track's corner in the loop
  let raf = 0;
  let timer = 0;
  let playing = false;
  let visible = false;

  const place = (l) => {
    len = l;
    const p = all.getPointAtLength(l);
    dot.style.transform = `translate(${origin.x + p.x}px, ${origin.y + p.y}px)`;
    // Lit from the first stop to the dot, on the same dots as the track under it.
    const skip = Math.ceil((marks[0] || 0) / PITCH) * PITCH;
    lit.style.strokeDashoffset = `${-skip}`;
    lit.style.strokeDasharray = `${`0 ${PITCH} `.repeat(Math.max(0, Math.floor((l - skip) / PITCH)))}0 99999`;
  };
  /** The track's path in the direction of the work: clockwise when wide, down the left and back up the right when tall. */
  const measure = () => {
    const o = loop.getBoundingClientRect();
    const b = svg.getBoundingClientRect();
    if (!b.width) return;
    origin.x = b.left - o.left;
    origin.y = b.top - o.top;
    const [w, h] = [b.width, b.height];
    const wide = getComputedStyle(loop).getPropertyValue('--wl-wide').trim() === '1';
    const r = Math.min(parseFloat(getComputedStyle(svg.querySelector('rect')).rx) || 24, w / 2, h / 2);
    const a = (x, y) => `A${r} ${r} 0 0 ${wide ? 1 : 0} ${x} ${y}`;
    const d = wide
      ? `M${r} 0H${w - r}${a(w, r)}V${h - r}${a(w - r, h)}H${r}${a(0, h - r)}V${r}${a(r, 0)}Z`
      : `M0 ${r}V${h - r}${a(r, h)}H${w - r}${a(w, h - r)}V${r}${a(w - r, 0)}H${r}${a(0, r)}Z`;
    all.setAttribute('d', d);
    lit.setAttribute('d', d);
    const total = all.getTotalLength();
    const samples = Array.from({ length: 1600 }, (_, i) => ({ l: (i / 1600) * total, p: all.getPointAtLength((i / 1600) * total) }));
    marks = stops.map((s) => {
      const q = s.getBoundingClientRect();
      const style = getComputedStyle(s, '::before');
      const x = q.left + parseFloat(style.left) + parseFloat(style.width) / 2 + parseFloat(style.marginLeft) - b.left;
      const y = q.top + parseFloat(style.top) + parseFloat(style.height) / 2 + parseFloat(style.marginTop) - b.top;
      return samples.reduce((best, c) => { const e = Math.hypot(c.p.x - x, c.p.y - y); return e < best.e ? { e, l: c.l } : best; }, { e: Infinity, l: 0 }).l;
    });
    root.dataset.ready = '';
    cancelAnimationFrame(raf);
    place(marks[at]);
  };
  const show = (i) => {
    at = i;
    stops.forEach((s, k) => {
      s.toggleAttribute('data-at', k === i);
      if (!compact) {
        s.setAttribute('aria-selected', String(k === i));
        s.tabIndex = k === i ? 0 : -1;
      }
    });
    // A reader inside the card stays in it as the work moves on.
    const reading = panels.some((p) => p.contains(document.activeElement));
    panels.forEach((p, k) => { p.toggleAttribute('data-on', k === i); p.inert = k !== i; });
    if (reading) panels[i].focus({ preventScroll: true });
    say.dataset.tone = STOPS[i].say[1];
    say.innerHTML = status(STOPS[i].say);
    root.toggleAttribute('data-early', i < COMMIT);
  };
  const next = () => {
    clearTimeout(timer);
    if (!playing || !visible) return;
    // The whole picture waits for the reader at the stops that wait for a person; the small one lingers there and moves on.
    if (!compact && STOPS[at].gate) return;
    if (!compact && at === STOPS.length - 1) return;
    timer = setTimeout(() => go((at + 1) % STOPS.length), compact ? (STOPS[at].gate ? 2600 : 900) : DWELL);
  };
  /** Moves the work to stop i, always onward along the track, and carries on from there when it is playing. */
  const go = (i) => {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    const total = all.getTotalLength();
    show(i);
    if (reduced() || !marks.length) { if (marks.length) place(marks[i]); return; }
    const from = len;
    const gap = (marks[i] - from + total) % total;
    const took = Math.min(1700, Math.max(WALK, gap * 1.7));
    let start = 0;
    const step = (now) => {
      start ||= now;
      const t = Math.min(1, (now - start) / took);
      place((from + gap * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t))) % total);
      if (t < 1) raf = requestAnimationFrame(step);
      else { place(marks[i]); next(); }
    };
    raf = requestAnimationFrame(step);
  };

  root.addEventListener('click', (e) => {
    const stop = e.target.closest('.wl-stop');
    const onward = e.target.closest('[data-wl-next], [data-wl-to]');
    if (stop && !compact) { playing = false; go(stops.indexOf(stop)); }
    if (!onward) return;
    playing = !reduced();
    const i = onward.dataset.wlTo ? STOPS.findIndex((s) => s.id === onward.dataset.wlTo) : at + 1;
    onward.focus({ preventScroll: true }); // Safari doesn't focus a pressed button
    go(i);
  });
  if (!compact) root.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: STOPS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    playing = false;
    go((to + STOPS.length) % STOPS.length);
    stops[at].focus({ preventScroll: true });
  });

  new ResizeObserver(measure).observe(loop);
  document.fonts?.ready.then(measure);
  // On arrival the dot walks the track once up to the stop that waits, so the way round is read before anything is pressed.
  let seen = false;
  const sync = (on) => {
    visible = on && !document.hidden;
    if (!visible) { clearTimeout(timer); return; }
    if (seen || reduced()) { next(); return; }
    seen = true;
    if (compact) playing = true;
    if (marks.length && at === REST) { place(marks[0]); go(REST); }
  };
  let inView = false;
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; sync(inView); }, { threshold: 0.35 }).observe(loop);
  document.addEventListener('visibilitychange', () => sync(inView));
}
