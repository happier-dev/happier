// A sheepdog at work. Pull requests, tickets and errors stand all over the meadow, each a sheep with the logo of the place it comes from. The dog
// gathers them into three pens, the app's own groups; the black sheep is the error that comes running last. Press a sheep to read why it is there.
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, set, timeline } from '../scene.js';
import { sign } from './parts.js';

/** [where from, what it is, why it is in this pen] */
const PENS = [
  { name: 'With an agent', sheep: [['github', 'Checkout button stays disabled after Apple Pay', 'Claude Code is working on it'], ['posthog', 'Unhandled rejection in onboarding, step 3', 'Codex is looking for the cause'], ['jira', 'Export invoices as one file', 'Antigravity is working on it'], ['linear', 'Dark mode for the order page', 'Codex is working on it']] },
  { name: 'Needs you', sheep: [['github', 'Retry payment intents on 409 conflicts', 'Review requested'], ['linear', 'Touch ID cancel leaves checkout disabled', 'Assigned to you'], ['gitlab', 'Pin the Terraform provider', 'You were mentioned'], ['github', 'Webhook replay tool for support', 'Ready to merge'], ['jira', 'Old address in the refund email', 'Assigned to you'], ['sentry', 'TypeError in the cart', 'Escalating, 318 users']] },
  { name: 'In review', sheep: [['azure', 'Smaller images on the menu page', 'Maya is reading it'], ['bitbucket', 'Opening hours for the holidays', 'Codex reviews it'], ['github', 'Gift cards at checkout', 'Jonas is reading it'], ['gitlab', 'Faster search', 'Claude Code reviews it']] },
];
const ALL = PENS.flatMap((p, k) => p.sheep.map(([from, what, why], i) => ({ from, what, why, pen: k, i, n: p.sheep.length })));
const BLACK = ALL.findIndex((s) => s.from === 'sentry'), FIRST = ALL.findIndex((s) => s.why === 'Review requested'), LINEAR = FIRST + 1;
/** Seconds: when the first one starts, how long a run takes, when the black one comes, when the gates open again. */
const GO = 0.8, GAP = 0.19, RUN = 1.4, LATE = 5, OUT = 15.4, LEN = 17;

const sheep = (s) => { const black = s.from === 'sentry', wool = black ? '#37333d' : '#fbf5e8', face = black ? '#1c1a20' : '#4a3d36'; return `<svg viewBox="0 0 100 78" aria-hidden="true"><g class="fk__g"><g class="fk__l"><path d="M34 56v17M64 56v17" stroke="${face}" stroke-width="6" stroke-linecap="round"/></g><g class="fk__r"><path d="M43 56v17M73 56v17" stroke="${face}" stroke-width="6" stroke-linecap="round" opacity=".8"/></g>
  <path d="M22 50c-13-2-13-19-1-21-2-13 15-19 22-10 6-10 23-9 27 1 13-3 20 12 11 20 7 11-4 21-14 17-6 8-19 8-24 2-8 6-20 2-21-9z" fill="${wool}"/><path d="M22 50c8 5 17 3 22-3 5 7 17 7 23 0 5 5 12 5 17 1-1 9-9 12-17 9-6 8-19 8-24 2-8 6-20 2-21-9z" fill="#000" opacity=".08"/>
  <path d="M76 22c7-6 20-2 21 8 0 8-3 17-11 17-9 0-14-17-10-25z" fill="${face}"/><path d="M78 24c-6-4-12-1-13 3 5 3 10 2 13-3z" fill="${face}"/><circle cx="89" cy="30" r="2.6" fill="#fff"/><circle cx="89.8" cy="30.2" r="1.3" fill="#111"/><path d="M71 17c4-7 14-7 18 0-5 5-13 5-18 0z" fill="${wool}"/></g>${sign(s.from, 35, 24, 26, black ? '#fff' : '#3a302a')}</svg>`; };
/** Two rows in a pen, the front one half a sheep to the side. */
const place = (s) => { const back = Math.ceil(s.n / 2), front = s.i >= back, k = front ? s.i - back : s.i, of = front ? s.n - back : back; return `--k:${((k + (front ? 0.62 : 0.08)) / (of - 0.3)).toFixed(3)};--row:${front ? 1 : 0}`; };
const pen = (p, k) => `<div class="fk__p" data-pen="${k}"><i class="fk__f"></i><ul aria-label="${p.name}">${ALL.filter((s) => s.pen === k).map((s) => `<li style="${place(s)}"><button type="button" aria-label="${s.what}: ${s.why}">${sheep(s)}</button></li>`).join('')}</ul><i class="fk__f fk__f--in"></i><p class="fk__s"><b>${p.name}</b><span>${p.sheep.length}</span></p></div>`;
const card = (s) => `${mark(s.from)}<span><b>${s.what}</b><em>${s.why}</em></span>`;
const DOG = `<svg class="fk__dog" viewBox="0 0 120 84" aria-hidden="true"><g class="fk__g"><path class="fk__t" d="M22 40C6 38 2 24 6 14c4 10 12 14 22 16z" fill="#25232a"/><g class="fk__l"><path d="M34 54l-8 24M84 54l8 24" stroke="#25232a" stroke-width="8" stroke-linecap="round"/></g><g class="fk__r"><path d="M40 54l8 24M78 54l-6 24" stroke="#fff" stroke-width="8" stroke-linecap="round"/></g>
  <path d="M20 40c4-14 22-16 40-14 14 1 26-2 32 8 4 8 0 22-10 24-18 4-34 4-48 2-10-2-16-10-14-20z" fill="#25232a"/><path d="M74 30c10-4 22 0 21 12-2 10-9 17-18 18-6-8-8-22-3-30z" fill="#fff"/><path d="M80 14c6-8 22-7 26 2l10 5c3 6-2 10-8 10-6 5-20 6-25 0-5-5-6-12-3-17z" fill="#25232a"/><path d="M96 10c4 5 5 13 4 21 4 1 9 0 12-2 4-2 5-5 4-8l-9-5c-2-4-6-6-11-6z" fill="#fff"/><circle cx="98" cy="18" r="2.4" fill="#111"/><circle cx="115.5" cy="21" r="2.8" fill="#111"/><path d="M82 15c-8-4-12 2-11 10 6 1 11-2 13-6z" fill="#3a3641"/><path d="M104 30c1 6 6 6 7 0z" fill="#ef7a86"/></g></svg>`;

export const html = `<div class="fk"><svg class="fk__h" viewBox="0 0 2400 440" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><path d="M0 92Q300 8 640 70T1240 44Q1560 4 1820 66T2400 40V440H0z" fill="var(--far)"/><g fill="var(--tree)"><path d="M300 62l26-54 26 54zM340 66l20-42 20 42zM1960 60l26-56 26 56zM2010 62l18-40 18 40zM620 74l18-38 18 38z"/></g><path d="M0 150Q420 74 860 128T1660 104Q2060 74 2400 140V440H0z" fill="var(--near)"/><path d="M0 330Q600 292 1200 322T2400 312V440H0z" fill="var(--lawn)"/></svg>
  <div class="fk__c">${PENS.map(pen).join('')}${DOG}<p class="fk__w" style="--at:0px" data-in>${card(ALL[FIRST])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fk'), box = el.querySelector('.fk__c'), dog = el.querySelector('.fk__dog'), note = el.querySelector('.fk__w'), pens = [...el.querySelectorAll('.fk__p')], items = pens.flatMap((p) => [...p.querySelectorAll('li')]), signs = pens.map((p) => p.querySelector('.fk__s span'));
  let W = 0, H = 0, homes = [], from = [], seat = [0, 0], shown = FIRST, held = false, px = 0;
  const start = (i) => (i === BLACK ? LATE : GO + ((i * 7) % ALL.length) * GAP);
  const say = (i) => {
    items.forEach((li, k) => li.toggleAttribute('data-on', k === i)); note.toggleAttribute('data-in', i >= 0); if (i < 0) { shown = -1; return; }
    if (shown !== i) { shown = i; note.innerHTML = card(ALL[i]); note.toggleAttribute('data-bad', i === BLACK); }
    const b = homes[i]; if (!b) return; const half = note.offsetWidth / 2, x = clamp(b.x + b.w / 2, half, W - half); note.style.left = `${x}px`; note.style.top = `${b.y - 14}px`; note.style.setProperty('--at', `${(b.x + b.w / 2 - x).toFixed(0)}px`);
  };
  const measure = () => {
    const o = box.getBoundingClientRect(), edge = o.left; W = o.width; H = o.height;
    items.forEach((li) => { li.style.transform = ''; }); homes = items.map((li) => { const r = li.getBoundingClientRect(); return { x: r.left - o.left, y: r.top - o.top, w: r.width }; });
    // Where they graze: all over the slope, from one edge of the screen to the other. The black one waits outside.
    from = items.map((_, i) => (i === BLACK ? [W + edge + 120, H * 0.2] : [-edge + ((((i * 11) % ALL.length) + 0.2 + hash(i, 2) * 0.5) / ALL.length) * (W + 2 * edge) - 30, H * (0.05 + hash(i, 5) * 0.2)]));
    seat = [W * (innerWidth < 820 ? 0.4 : 0.06), Math.min(...homes.map((h) => h.y)) - dog.clientHeight - 4];
  };
  function frame(t) {
    if (!homes.length) return;
    const count = [0, 0, 0], open = STILL ? 0 : ease((t - OUT) / 1.1);
    items.forEach((li, i) => {
      const s = start(i), k = STILL || held ? 1 : clamp((t - s) / (i === BLACK ? 1.6 : RUN)) * (1 - open), h = homes[i], e = ease(k), dx = (from[i][0] - h.x) * (1 - e), dy = (from[i][1] - h.y) * (1 - e), moving = k > 0.02 && k < 0.98;
      const hop = moving ? Math.abs(Math.sin(k * Math.PI * 5)) * 7 + Math.max(0, Math.sin(clamp((k - 0.7) / 0.3) * Math.PI)) * 46 : 0;
      li.style.transform = k === 1 ? '' : `translate(${dx.toFixed(1)}px, ${(dy - hop).toFixed(1)}px) scale(${(0.72 + 0.28 * e).toFixed(3)})`; li.toggleAttribute('data-run', moving); li.toggleAttribute('data-out', k < 1);
      li.toggleAttribute('data-left', moving && (open > 0 ? from[i][0] < h.x : from[i][0] > h.x)); if (k > 0.94) count[ALL[i].pen] += 1;
    });
    count.forEach((n, k) => set(signs[k], String(n)));
    // The dog runs behind whoever is running, and sits down when everybody is in.
    const work = STILL || held ? 0 : ease(t / 0.4) * (1 - ease((t - 4.4) / 0.7)), fetch = held || STILL ? 0 : ease((t - LATE + 0.2) / 0.5) * (1 - ease((t - LATE - 1.1) / 0.8));
    const x = seat[0] + (W * (0.5 + 0.46 * Math.sin(t * 2.1 - 1)) - seat[0]) * work + (W * 0.94 - seat[0]) * fetch, y = seat[1] + (H * 0.2 + Math.cos(t * 4.2) * H * 0.07 - seat[1]) * work + (H * 0.24 - seat[1]) * fetch, run = work + fetch > 0.04;
    dog.style.transform = `translate(${x.toFixed(1)}px, ${(y - (run ? Math.abs(Math.sin(t * 13)) * 7 : 0)).toFixed(1)}px)`; dog.toggleAttribute('data-run', run); if (run && Math.abs(x - px) > 0.4) dog.toggleAttribute('data-left', x < px); else if (!run) dog.removeAttribute('data-left'); px = x;
    if (!held && !STILL) say(t < LATE + 1.7 || t > OUT - 0.2 ? -1 : t < 9.6 ? BLACK : t < 12.4 ? FIRST : LINEAR);
  }
  items.forEach((li, i) => { li.firstElementChild.onclick = () => { held = true; say(i); }; });
  const refit = () => { measure(); if (STILL || held) say(shown < 0 ? FIRST : shown); };
  refit(); document.fonts?.ready.then(refit); addEventListener('resize', refit); dog.style.left = dog.style.top = '0';
  return timeline({ el, len: LEN, frame });
}
