// A tree of crews. Agents ask their crew lead; leads answer most of it; what's left climbs to the top lead, and only that reaches you.
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, colour, ease, hash, ink, isDark, lerp, run, set } from '../../scenes/scene.js';

const CREWS = [['Web crew', 'claude', 18, 0], ['Phone crew', 'codex', 16, 0], ['API crew', 'codex', 16, 0], ['Test crew', 'antigravity', 18, 0], ['Data crew', 'claude', 14, 1], ['Docs crew', 'antigravity', 10, 1]];
const LEADS = [['Release lead', 'claude'], ['Data lead', 'codex']];
const ASK = [['Which port?', '8081'], ['Tabs or spaces?', 'As the repo does'], ['Rename this file?', 'Yes'], ['Is this test flaky?', 'Rerun it twice'], ['Which API version?', 'v2'], ['Add a changelog line?', 'Yes'], ['Who reviews this?', 'Codex'], ['Skip the slow tests?', 'No, run them'], ['Old icon or new?', 'New'], ['Split the pull request?', 'Yes, in two']];
const QUESTIONS = [
  { lead: 0, crew: 2, q: 'Keep the old API for 30 days?', why: '4 agents wait', opts: ['Keep it', 'Remove it now'], n: 4 },
  { lead: 0, crew: 0, q: 'Which countries go first?', why: '2 agents wait', many: ['Germany', 'France', 'Japan'], picked: 2, n: 2 },
  { lead: 1, crew: 4, q: 'Run the migration on staging?', why: '1 agent waits', opts: ['Allow', 'Not yet'], n: 1 },
];
const TOTAL = 100, WAITING = QUESTIONS.reduce((n, x) => n + x.n, 0), ANSWERED = 212, OTHERS = ['claude', 'codex', 'antigravity', 'opencode', 'cursor'];

const options = (x) => (x.many
  ? `${x.many.map((o, i) => `<button type="button" class="pick" aria-pressed="${i < x.picked}">${o}</button>`).join('')}<button type="button" class="act" data-answer>Send</button>`
  : x.opts.map((o, i) => `<button type="button"${i ? '' : ' class="act"'} data-answer>${o}</button>`).join(''));
const question = (x) => `<article class="qn"><header>${mark(LEADS[x.lead][1])}<span>${LEADS[x.lead][0]} <i>from ${CREWS[x.crew][0]}</i></span><em>${x.why}</em></header><h3>${x.q}</h3><div class="qn__o">${options(x)}</div></article>`;

export const html = ({ id, more }) => `${head({ id, more, left: true, h2: 'A hundred agents.<br>Three questions.', p: 'Every crew has a lead, and leads answer what they can. Only what truly needs you reaches you, all in one place.' })}
  <div class="fn"><canvas class="sc__c" aria-hidden="true"></canvas>
    ${CREWS.map(([name, , n], i) => `<button type="button" class="fn__c" style="--i:${i}" aria-pressed="false"><b>${name}</b> <span>${n} agents</span></button>`).join('')}
    ${LEADS.map(([name]) => `<span class="fn__t">${name}</span>`).join('')}
    <div class="in card"><div class="in__h"><b>Needs you</b><i>${QUESTIONS.length}</i></div><div class="in__q">${QUESTIONS.map(question).join('')}</div><p class="in__z" aria-hidden="true"><b>Nothing needs you.</b><span>Go and have your coffee.</span></p></div>
  </div>
  <p class="fn__f"><span><b data-working>${TOTAL - WAITING}</b> agents working</span> <span><b data-answered>${ANSWERED}</b> questions answered by their leads today</span></p>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), working = el.querySelector('[data-working]'), answers = el.querySelector('[data-answered]'), panel = el.querySelector('.in'), count = panel.querySelector('.in__h i'), zero = panel.querySelector('.in__z');
  const labels = [...el.querySelectorAll('.fn__c')], leadLabels = [...el.querySelectorAll('.fn__t')], cards = [...panel.querySelectorAll('.qn')];
  let W, H, small, size, cells = [], crews = [], leads = [], images = {}, flights = [], next = 0.4, asked = 0, open = 3, answered = ANSWERED, waiting = QUESTIONS.map((x) => x.n), busy = TOTAL - WAITING;
  let looked = -1, held = -1, shown = -1, mix = 0, resetAt = 0, now = 0, edge = { left: 0, top: 0, height: 0 };

  labels.forEach((b, i) => {
    const redraw = () => { if (STILL) scene.redraw(); };
    b.onpointerenter = b.onfocus = () => { looked = i; redraw(); }; b.onpointerleave = b.onblur = () => { looked = -1; redraw(); };
    b.onclick = () => { held = held === i ? -1 : i; looked = -1; labels.forEach((x, k) => x.setAttribute('aria-pressed', String(k === held))); redraw(); };
  });
  const showZero = (on) => { panel.classList.toggle('is-zero', on); zero.setAttribute('aria-hidden', String(!on)); };
  function reset() {
    open = QUESTIONS.length; waiting = QUESTIONS.map((x) => x.n); set(count, String(open)); showZero(false);
    cards.forEach((card, i) => { card.classList.remove('is-sent', 'is-gone'); card.inert = false; card.querySelector('h3').textContent = QUESTIONS[i].q; });
  }
  function answer(i) {
    const card = cards[i], x = QUESTIONS[i], lead = leads[x.lead], crew = crews[x.crew]; if (card.classList.contains('is-sent')) return;
    card.classList.add('is-sent'); card.inert = true; card.querySelector('h3').textContent = `Sent. ${x.n === 1 ? '1 agent is' : `${x.n} agents are`} back at work.`; set(count, String(--open));
    cards.find((c) => !c.inert)?.querySelector('button').focus({ preventScroll: true }); // the pressed button is gone: the keyboard stays in the list
    const a = card.getBoundingClientRect(), b = canvas.getBoundingClientRect(), start = small ? [lead.x, panel.offsetTop] : [a.left - b.left, a.top - b.top + 40];
    cells.filter((c) => c.crew === x.crew).slice(1, 1 + x.n).forEach((c, k) => flights.push({ path: [start, [lead.x, lead.y], [crew.x, crew.y], [c.x, c.y]], t: now + k * 0.12, d: 1.5, back: true }));
    const settle = () => { card.classList.add('is-gone'); if (cards.every((c) => c.classList.contains('is-gone'))) { showZero(true); resetAt = now + 7; } if (STILL) scene.redraw(); };
    if (STILL) { waiting[i] = 0; settle(); } else { setTimeout(() => { waiting[i] = 0; }, 1300); setTimeout(settle, 1700); }
  }
  panel.addEventListener('click', (e) => {
    const country = e.target.closest('.pick'); if (country) { country.setAttribute('aria-pressed', String(country.getAttribute('aria-pressed') !== 'true')); return; }
    if (e.target.closest('[data-answer]')) answer(cards.indexOf(e.target.closest('.qn')));
  });

  function pill(c, x, y, text, fill, alpha = 1) {
    c.globalAlpha = alpha; c.font = `500 ${small ? 12 : 13}px Inter, sans-serif`; const w = c.measureText(text).width + 20, at = clamp(x, w / 2 + 2, W - w / 2 - 2);
    c.fillStyle = isDark() ? '#23211d' : '#ffffff'; c.strokeStyle = isDark() ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.16)'; c.lineWidth = 1; c.beginPath(); c.roundRect(at - w / 2, y - 13, w, 26, 13); c.fill(); c.stroke();
    c.fillStyle = fill; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, at, y + 0.5); c.globalAlpha = 1;
  }
  const along = (path, u) => { const n = path.length - 1, f = clamp(u) * n, i = Math.min(n - 1, Math.floor(f)), k = ease(f - i); return [lerp(path[i][0], path[i + 1][0], k), lerp(path[i][1], path[i + 1][1], k)]; };
  const link = (c, a, b) => { const m = (a[0] + b[0]) / 2; c.beginPath(); c.moveTo(...a); c.bezierCurveTo(m, a[1], m, b[1], ...b); c.stroke(); };

  const scene = {
    el, canvas, still: 3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; size = small ? 14 : 19; flights = [];
      if (!cards.some((c) => c.classList.contains('is-gone'))) { panel.style.minHeight = ''; panel.style.minHeight = `${panel.offsetHeight}px`; } // answering a question never moves the page
      edge = { left: panel.offsetLeft, top: panel.offsetTop, height: panel.offsetHeight };
      const row = small ? 66 : H / CREWS.length, left = small ? W * 0.57 : Math.min(W * 0.36, 420), x = small ? W * 0.8 : lerp(left, edge.left, 0.56);
      crews = CREWS.map(([, e, , lead], i) => ({ e, lead, hit: 0, x: left, y: small ? row * i + 38 : row * (i + 0.5) }));
      leads = LEADS.map(([, e], i) => ({ e, hit: 0, x, y: small ? row * (1.5 + 3 * i) + 38 : row * (2 + 3 * i) }));
      leadLabels.forEach((n, i) => { n.style.left = `${x}px`; n.style.top = `${leads[i].y + (small ? 22 : 34)}px`; });
      cells = CREWS.flatMap(([, e, n], crew) => Array.from({ length: n }, (_, k) => ({ crew, main: e, x: small ? 7 + (k % 10) * 17.4 : 10 + (k % 10) * 31, y: row * crew + (small ? 30 + Math.floor(k / 10) * 18 : 39 + Math.floor(k / 10) * 27) })));
      cells.forEach((c, i) => { c.e = hash(i, 3) < 0.62 ? c.main : OTHERS[Math.floor(hash(i, 4) * OTHERS.length)]; c.s = hash(i, 5); });
      images = Object.fromEntries(await Promise.all(OTHERS.flatMap((e) => [[e, size], [`${e}-lead`, 26]].map(async ([key, px]) => [key, await bitmap(e, px * dpr, colour(e))]))));
    },
    frame(c, t, dt) {
      now = t; if (resetAt && t > resetAt) { resetAt = 0; reset(); }
      const pick = looked >= 0 ? looked : held; if (pick >= 0) shown = pick;
      mix = STILL ? (pick >= 0 ? 1 : 0) : lerp(mix, pick >= 0 ? 1 : 0, 1 - Math.exp(-dt * 9));
      busy = lerp(busy, TOTAL - waiting.reduce((a, b) => a + b, 0), STILL ? 1 : 1 - Math.exp(-dt * 4)); set(working, String(Math.round(busy))); set(answers, String(answered));
      const amber = colour('attention'), green = colour('live'), dim = (i) => (i === shown ? 1 : lerp(1, 0.25, mix));
      const line = (waits) => { c.strokeStyle = waits ? amber : ink(0.16); c.lineWidth = waits ? 1.4 : 1; };
      crews.forEach((L, i) => {
        const T = leads[L.lead]; c.globalAlpha = dim(i); line(QUESTIONS.some((x, k) => x.crew === i && waiting[k])); link(c, [L.x + (small ? 13 : 20), L.y], [T.x - (small ? 18 : 27), T.y]);
        c.strokeStyle = ink(0.12); c.lineWidth = 1; c.beginPath(); c.moveTo(small ? 176 : 326, L.y); c.lineTo(L.x - (small ? 14 : 21), L.y); c.stroke();
      });
      c.globalAlpha = 1;
      leads.forEach((T, i) => {
        line(QUESTIONS.some((x, k) => x.lead === i && waiting[k]));
        if (!small) { link(c, [T.x + 27, T.y], [edge.left - 2, clamp(T.y, edge.top + 90, edge.top + edge.height - 90)]); return; }
        c.beginPath(); if (i) { c.moveTo(T.x, T.y + 40); c.lineTo(T.x, edge.top - 2); } else { c.moveTo(T.x + 18, T.y); c.arcTo(W - 6, T.y, W - 6, T.y + 40, 14); c.lineTo(W - 6, edge.top - 2); } c.stroke();
      });
      const waits = new Set(QUESTIONS.flatMap((x, k) => cells.filter((y) => y.crew === x.crew).slice(1, 1 + waiting[k])));
      for (const x of cells) {
        const wave = STILL ? 0.6 : 0.5 + 0.5 * Math.sin(t * 2 + x.s * TAU); c.globalAlpha = dim(x.crew) * (waits.has(x) ? 1 : 0.42 + 0.45 * wave); c.drawImage(images[x.e], x.x - size / 2, x.y - size / 2, size, size);
        if (waits.has(x)) { c.strokeStyle = amber; c.lineWidth = 1.5; c.beginPath(); c.arc(x.x, x.y, size * 0.7, 0, TAU); c.stroke(); }
      }
      const disc = (L, r, m, alpha) => {
        L.hit = Math.max(0, L.hit - dt * 1.5); c.globalAlpha = alpha; c.fillStyle = isDark() ? '#1b1a17' : '#fff'; c.strokeStyle = L.hit > 0 ? green : ink(0.24); c.lineWidth = 1 + L.hit; c.beginPath(); c.arc(L.x, L.y, r, 0, TAU); c.fill(); c.stroke();
        c.drawImage(images[`${L.e}-lead`], L.x - m / 2, L.y - m / 2, m, m); c.globalAlpha = 1;
      };
      crews.forEach((L, i) => disc(L, small ? 13 : 20, small ? 14 : 20, dim(i))); leads.forEach((L) => disc(L, small ? 18 : 27, small ? 19 : 28, 1));
      if (STILL) { if (!small) pill(c, (crews[3].x + leads[0].x) / 2, crews[3].y + 4, ASK[3][0], ink(0.92)); return; }

      // Small questions climb to a lead and the answer comes back down; some go one step further up.
      if (t > next) {
        const i = asked % 6 === 4 ? 1 : Math.floor(hash(asked, 7) * CREWS.length), mine = cells.filter((x) => x.crew === i), x = mine[Math.floor(hash(asked, 8) * mine.length)], L = crews[i], T = leads[L.lead], far = asked % 4 === 2;
        flights.push({ path: [[x.x, x.y], [L.x, L.y], ...(far ? [[T.x, T.y]] : [])], t, d: far ? 1.9 : 1.1, ask: ASK[asked % ASK.length], to: far ? T : L }); asked++; next = t + (small ? 1.4 : 0.9);
      }
      const lift = small ? -18 : 0;
      flights = flights.filter((f) => {
        const k = (t - f.t) / f.d; if (k < 0) return true;
        if (f.back) { c.fillStyle = green; c.beginPath(); c.arc(...along(f.path, k), 3.4, 0, TAU); c.fill(); return k < 1; }
        if (k < 1) { const [x, y] = along(f.path, k); pill(c, x, y + lift, f.ask[0], ink(0.92), Math.min(1, k * 6)); return true; }
        if (!f.done) { f.done = true; f.to.hit = 1; answered++; }
        const down = (t - f.t - f.d - 0.2) / (f.d * 0.9);
        if (down >= 0 && down < 1) { const [x, y] = along(f.path, 1 - down); pill(c, x, y + lift, `✓ ${f.ask[1]}`, green, Math.min(1, (1 - down) * 4)); }
        return down < 1;
      });
    },
  };
  return run(scene);
}
