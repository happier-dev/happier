// Tube post along a wall, from one edge of the screen to the other. An entry's evidence goes into a capsule, the capsule goes into the pipe, and at
// the other end the agent's session opens with everything in it. The buttons are the app's Actions; each one arrives in its own way.
import { composer, icon, mark as flat, spin } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, press, run } from '../scene.js';
import { CHECK, NAME, keys } from './parts.js';

const ENTRIES = {
  error: { from: 'sentry', crumb: 'Sentry · checkout-web', id: 'CHECKOUT-WEB-4F2', title: 'TypeError: Cannot read properties of undefined (reading ‘currency’)', why: 'Escalating', bad: true, has: ['Stack trace, CartSummary.tsx:88', '1.2k events, 318 users', 'Release 4.12.0'] },
  pr: { from: 'github', crumb: 'GitHub · payments-api', id: '#2481', title: 'Retry idempotent payment intents on 409 conflicts', why: 'Review requested', has: ['Diff, 9 files, +214 −37', 'Checks: all 6 passed', 'Description, 3 comments'] },
  issue: { from: 'github', crumb: 'GitHub · checkout-web', id: '#903', title: 'Checkout button stays disabled after Apple Pay is cancelled', why: 'Assigned to you', has: ['Report, 4 comments', 'Labels: bug, payments, p1', 'Repo checkout-web, main'] },
  alert: { from: 'github', crumb: 'Dependabot · checkout-web', id: 'Alert #87', title: 'path-to-regexp outputs backtracking regular expressions', why: 'High severity', bad: true, has: ['Package, below 0.1.10', 'Where it comes from: express', 'The advisory, as evidence'] },
};
/** `end` is how it arrives: an answer, a draft that waits for Send, or something to approve. */
const ACTS = [
  { name: 'Investigate', of: 'error', by: 'antigravity', end: 'sent', pill: 'Answered', tool: 'Read cart/restoreCart.ts', says: 'Carts restored from the old cache have no currency, so the total reads it from nothing. It started in 4.12.0. I’ll ask before I change anything.', why: '<b>Investigate</b> sends right away and looks for the cause.' },
  { name: 'Explain this PR', of: 'pr', by: 'claude', end: 'sent', pill: 'Answered', tool: 'Read the diff, 9 files', says: 'Two payments can collide. #2481 tries once more with the same key, and counts a payment that went through as a success. The rest are tests.', why: '<b>Explain this PR</b> answers in a chat, without a checkout.' },
  { name: 'Review', of: 'pr', by: 'codex', end: 'ask', pill: 'Ready to start', says: 'Review the exact head <code>4c1e9a2</code> with Codex and CodeRabbit, read-only, in its own worktree?', yes: 'Start review', why: '<b>Review</b> prepares the pull request’s exact head. Then you start it.' },
  { name: 'Fix', of: 'issue', by: 'claude', end: 'draft', pill: 'Draft, not sent', says: 'Fix #903: enable checkout again when the Apple Pay sheet is cancelled, with a test.', why: '<b>Fix</b> writes a draft and works in the repository once you press Send.' },
  { name: 'Orchestrate this', of: 'issue', by: 'claude', end: 'ask', pill: 'Plan ready', says: 'Three workers: reproduce it in Safari, repair the wallet sheet, cover both cancels with tests. Nothing runs until you approve.', yes: 'Approve and start', why: '<b>Orchestrate this</b> plans a big issue and splits it across agents.' },
  { name: 'Ask', of: 'alert', by: 'codex', end: 'draft', pill: 'Draft, not sent', says: 'Does any route in checkout-web build a pattern from what a user types?', why: '<b>Ask</b> writes a question. You press Send when it reads right.' },
];
/** Seconds: the button goes down, the evidence is packed, the capsule leaves, it lands, the answer comes, the next one starts. */
const DOWN = 0.7, PACK = 0.85, GO = 1.4, LAND = 2.5, SAYS = 3.3, LAP = 8.2;

const chips = (e, cls = '') => e.has.map((t, i) => `<span class="tp__c${cls}" style="--i:${i}">${CHECK}${t}</span>`).join('');
const entry = (a) => { const e = ENTRIES[a.of]; return `<p class="tp__k">${mark(e.from)}<span>${e.crumb}</span><i>›</i><span>${e.id}</span></p><h3>${e.title}</h3><p class="tp__a"><span class="tp__go">${icon('sparkle', 15)}${a.name}<small>with ${NAME[a.by].split(' ')[0]}</small></span><em${e.bad ? ' data-bad' : ''}>${e.why}</em></p><p class="tp__h">Goes along</p><p class="tp__cs">${chips(e)}</p>`; };
const session = (a) => {
  const e = ENTRIES[a.of], pack = `<span class="tp__at">${mark(e.from)}${e.id}</span>${chips(e)}`, draft = a.end === 'draft';
  return `<div class="aui-head"><span class="aui-head__mark">${flat(a.by, 18)}</span><span class="aui-head__t"><b>${a.name === 'Orchestrate this' ? 'Orchestrate' : a.name.split(' ')[0]} ${e.id}</b><small>${NAME[a.by]} · build-vps</small></span><span class="aui-pill" data-pill="${draft || a.end === 'ask' ? 'needs' : 'ok'}"><i></i>${a.pill}</span></div>
    <div class="tp__f">${draft ? '' : `<div class="tp__you"><p class="tp__cs">${pack}</p><p>${a.name}</p></div>`}${a.tool ? `<p class="tp__tool">${icon('eye', 15)}${a.tool}<span>${CHECK}</span></p>` : ''}${draft ? '' : `<div class="tp__say"><p>${a.says}</p>${a.yes ? `<span class="aui-btn aui-btn--primary">${a.yes}</span>` : ''}</div>`}</div>
    ${draft ? `<div class="aui-comp tp__d"><div><p class="tp__cs">${pack}</p><p>${a.says}</p></div><span class="aui-comp__row"><span class="aui-comp__chip">${flat(a.by, 14)}<span>${NAME[a.by]}</span></span><span class="aui-comp__send" data-hot>${icon('arrowUp', 15)}</span></span></div>` : composer({ placeholder: 'Message the session', chips: [{ g: `m:${a.by}`, label: NAME[a.by] }] })}`;
};
const EMPTY = `<div class="tp__0"><p>${spin}Something is on its way</p></div>`;

export const html = `<div class="tp"><canvas aria-hidden="true"></canvas><div class="tp__r"><div class="aui tp__e"><div class="ed-reserve"><div class="tp__in">${entry(ACTS[0])}</div>${reserveHTML(ACTS.map((a) => `<div class="tp__in">${entry(a)}</div>`), 'div')}</div></div><div class="aui tp__s" data-s="done">${session(ACTS[0])}</div></div>
  ${keys('Actions on an entry', ACTS.map((a) => a.name))}<p class="is-say ed-reserve"><span aria-live="polite">${ACTS[0].why}</span>${reserveHTML(ACTS.map((a) => a.why))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), canvas = el.querySelector('canvas'), left = el.querySelector('.tp__e'), body = left.querySelector('.tp__in'), right = el.querySelector('.tp__s'), buttons = [...el.querySelectorAll('.is-keys button')], why = el.querySelector('.is-say span');
  let cur = 0, since = 0, now = 0, held = false, shown = '', path = [], pipes = [], logos = {}, W = 0, H = 0;
  const show = (s) => { if (shown === s) return; shown = s; if (s === 'empty') right.innerHTML = EMPTY; else if (!right.querySelector('.aui-head')) right.innerHTML = session(ACTS[cur]); right.dataset.s = s; };
  const go = (i, t = now) => { cur = i; since = t; press(buttons, i); body.innerHTML = entry(ACTS[i]); why.innerHTML = ACTS[i].why; if (STILL) { right.innerHTML = session(ACTS[i]); right.dataset.s = 'done'; } else { shown = ''; show('empty'); } };
  /** A pipe through these corners: straight pieces with round bends, cut into points one pixel or so apart. */
  function bend(corners, r) {
    const out = []; const line = (a, b) => { const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3)); for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]); };
    let at = corners[0]; for (let i = 1; i < corners.length - 1; i++) { const p = corners[i], q = corners[i + 1], d0 = Math.hypot(p[0] - at[0], p[1] - at[1]), d1 = Math.hypot(q[0] - p[0], q[1] - p[1]), e = Math.min(r, d0 / 2, d1 / 2), a = [p[0] - ((p[0] - at[0]) / d0) * e, p[1] - ((p[1] - at[1]) / d0) * e], b = [p[0] + ((q[0] - p[0]) / d1) * e, p[1] + ((q[1] - p[1]) / d1) * e]; line(at, a); for (let k = 0; k < 14; k++) { const u = k / 14, v = 1 - u; out.push([v * v * a[0] + 2 * u * v * p[0] + u * u * b[0], v * v * a[1] + 2 * u * v * p[1] + u * u * b[1]]); } at = b; }
    line(at, corners.at(-1)); out.push(corners.at(-1)); return out;
  }
  const trace = (c, pts) => { c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); };
  function pipe(c, pts, w, dim) {
    c.lineCap = 'butt'; c.lineJoin = 'round'; c.globalAlpha = dim; trace(c, pts); c.strokeStyle = '#0b2a33'; c.lineWidth = w + 5; c.stroke(); c.strokeStyle = '#3d7683'; c.lineWidth = w; c.stroke(); c.strokeStyle = '#1b4652'; c.lineWidth = w - 7; c.stroke();
    c.save(); c.translate(-w * 0.2, -w * 0.24); trace(c, pts); c.strokeStyle = 'rgba(214,244,250,.34)'; c.lineWidth = 2.5; c.stroke(); c.restore();
    c.fillStyle = '#d9a852'; for (let i = 46; i < pts.length - 30; i += 92) { const [x, y] = pts[i], [x1, y1] = pts[i + 1], a = Math.atan2(y1 - y, x1 - x); c.save(); c.translate(x, y); c.rotate(a); c.beginPath(); c.roundRect(-5, -w / 2 - 4, 10, w + 8, 3); c.fill(); c.restore(); } c.globalAlpha = 1;
  }
  function capsule(c, pts, k, w, from, dim = 1) {
    const i = Math.round(clamp(k) * (pts.length - 2)), [x, y] = pts[i], b = pts[Math.min(pts.length - 1, i + 3)], a = Math.atan2(b[1] - y, b[0] - x), l = w * 1.9, h = w - 9;
    c.save(); c.globalAlpha = dim; c.translate(x, y); c.rotate(a); c.fillStyle = '#fff4d9'; c.beginPath(); c.roundRect(-l / 2, -h / 2, l, h, h / 2); c.fill(); c.fillStyle = '#e0603f'; c.beginPath(); c.roundRect(-l / 2, -h / 2, l * 0.2, h, [h / 2, 0, 0, h / 2]); c.roundRect(l * 0.3, -h / 2, l * 0.2, h, [0, h / 2, h / 2, 0]); c.fill(); if (logos[from]) { c.rotate(-a); c.drawImage(logos[from], -h * 0.36, -h * 0.36, h * 0.72, h * 0.72); } c.restore();
  }
  const mouth = (c, [x, y], w) => { c.fillStyle = '#d9a852'; c.beginPath(); c.roundRect(x - w * 0.86, y - 12, w * 1.72, 16, 5); c.fill(); c.fillStyle = '#b07f31'; c.fillRect(x - w * 0.86, y - 1, w * 1.72, 5); };
  let tube = 34, ends = [], wall = null;
  const scene = {
    el, canvas, still: 5, threshold: 0.25,
    async layout(w, h, phone, dpr) {
      W = w; H = h; tube = phone ? 26 : 34; const o = canvas.getBoundingClientRect(), box = (n) => { const r = n.getBoundingClientRect(); return { l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, b: r.bottom - o.top, x: r.left - o.left + r.width / 2 }; }, a = box(left), b = box(right), r = phone ? 24 : 44;
      if (phone) { const m = (a.b + b.t) / 2; ends = [[a.x + a.r * 0.18, a.b], [b.x - b.r * 0.18, b.t]]; path = bend([ends[0], [ends[0][0], m], [ends[1][0], m], ends[1]], r); pipes = [[[ends[0][0] + 60, -40], [ends[0][0] + 60, m - 0.1], [w + 40, m]], [[-40, m + 0.1], [30, m], [30, h + 40]]].map((q) => bend(q, r)); }
      else {
        ends = [[a.x, a.t], [b.x, b.t]]; const top = 40, low = h - 130; path = bend([ends[0], [a.x, top], [b.x, top], ends[1]], r);
        pipes = [[[-60, top + 62], [a.l - 70, top + 62], [a.l - 70, low], [a.r + 58, low], [a.r + 58, top + 116], [b.l - 56, top + 116], [b.l - 56, low + 34], [b.r + 74, low + 34], [b.r + 74, top + 80], [w + 60, top + 80]], [[-60, low - 60], [a.l - 128, low - 60], [a.l - 128, top - 90]], [[w + 60, low - 34], [b.r + 140, low - 34], [b.r + 140, top - 90]]].map((q) => bend(q, r));
      }
      wall = document.createElement('canvas'); wall.width = canvas.width; wall.height = canvas.height; const wc = wall.getContext('2d'); if (wc) { wc.scale(dpr, dpr); pipes.forEach((p) => pipe(wc, p, tube * 0.8, 0.5)); pipe(wc, path, tube, 1); }
      const all = ['github', 'sentry', 'linear', 'jira', 'gitlab', 'posthog', 'azure', 'bitbucket']; (await Promise.all(all.map((id) => bitmap(id, 48, '#2a211a')))).forEach((im, i) => { logos[all[i]] = im; });
    },
    frame(c, t) {
      now = t; if (!STILL && !held && t - since > LAP) go((cur + 1) % ACTS.length, t); if (!STILL && held && t - since > 60) held = false;
      const u = STILL ? 9 : t - since, a = ACTS[cur];
      // Everybody else's post, all over the wall.
      if (wall) c.drawImage(wall, 0, 0, W, H); pipes.forEach((p, i) => { if (!STILL) for (let k = 0; k < (i ? 1 : 3); k++) { const q = (t * (i ? 0.16 : 0.075) + k / 3 + i * 0.4) % 1; capsule(c, p, i % 2 ? 1 - q : q, tube * 0.8, ['linear', 'gitlab', 'jira', 'posthog', 'azure'][(i + k) % 5], 0.75); } });
      const f = clamp((u - GO) / (LAND - GO)); if (f > 0 && f < 1) capsule(c, path, ease(f) * 0.4 + f * 0.6, tube, ENTRIES[a.of].from); ends.forEach((e) => mouth(c, e, tube));
      left.toggleAttribute('data-down', u > DOWN && u < DOWN + 0.35); left.toggleAttribute('data-sent', u > PACK && u < LAND + 0.4);
      if (!STILL) show(u < LAND ? 'empty' : u < SAYS ? 'got' : 'done');
      if (u > LAND && u < LAND + 0.4) { const k = (u - LAND) / 0.4; c.globalAlpha = 1 - k; c.strokeStyle = '#ffe2a6'; c.lineWidth = 3; c.beginPath(); c.arc(ends[1][0], ends[1][1], 20 + k * 46, Math.PI, TAU); c.stroke(); c.globalAlpha = 1; }
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); since = now - 0.4; scene.redraw(); }; });
  return run(scene);
}
