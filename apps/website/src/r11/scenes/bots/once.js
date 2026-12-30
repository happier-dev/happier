// A row of old telephones, and week after week another one rings with the same question. The first one waits for you. From then on the
// Bot runs to whichever rings, picks it up and gives your answer. Press the other answer and it says that one from the next call on.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, lerp, press, timeline } from '../scene.js';

const ASK = 'Who gets the build?', ANSWERS = ['Only our own team', 'All 38 testers'];
/** [when it rings, what is said about it, how narrow a screen may be to leave it out: 1 for a tablet, 2 for a phone] */
const CALLS = [['Friday', 'You said so, once.'], ['A week later', 'Scout knows.'], ['Two weeks later', 'Scout knows.', 2], ['Three weeks later', 'Scout knows.', 1], ['A month later', 'Scout just does it.'], ['Two months later', 'Scout just does it.', 1], ['Half a year later', 'Scout just does it.', 2], ['A year later', 'Nobody remembers asking.']];
const HELLO = 'Scout has never heard this one. What do you say?', TALK = 1.5, EACH = 2.5, SETTLED = 4;
const HUES = [['#e8584a', '#b93f33'], ['#4f9a94', '#397570'], ['#e9a13b', '#bd7d25'], ['#6d79d8', '#4f59ab']];

export const html = `<div class="tl"><div class="tl__a"><canvas aria-hidden="true"></canvas><ol>${CALLS.map(([when, , less]) => `<li${less ? ` data-less="${less}"` : ''}><span>${when}</span></li>`).join('')}</ol>
  <p class="tl__b"><span>${ASK}</span><b class="ed-reserve"><span>${ANSWERS[0]}.</span>${reserveHTML(ANSWERS.map((a) => `${a}.`))}</b></p></div>
  <p class="tl__s ed-reserve"><span aria-live="polite">${CALLS[SETTLED][1]}</span>${reserveHTML([HELLO, ...CALLS.map((c) => c[1])])}</p>
  <div class="tl__k" role="group" aria-label="Your answer">${ANSWERS.map((s, i) => `<button type="button" aria-pressed="${!i}">${s}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.tl'), area = el.querySelector('.tl__a'), items = [...area.querySelectorAll('li')], bubble = el.querySelector('.tl__b'), reply = bubble.querySelector('b'), said = reply.firstElementChild, says = el.querySelector('.tl__s > span'), keys = [...el.querySelectorAll('.tl__k button')];
  let answer = STILL ? 0 : -1, from = 0, first = 0, shown = 0, at = [];
  import('./pixels.js').then(({ bot, hop, letters, rehearse, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } });
    const place = () => { at = items.flatMap((li, i) => (li.offsetWidth ? [{ i, ...spot(area, me, li) }] : [])); };
    /** One telephone. `ring` shakes it, `up` lifts the receiver to somebody's ear. */
    function phone(x, y, n, ring, up, t) {
      const [hue, dark] = HUES[n % HUES.length], d = ring && !STILL ? Math.round(Math.sin(t * 70) * 1.4) : 0, X = x + d; me.box(X - 13, y - 5, 26, 5, dark); me.box(X - 11, y - 12, 22, 7, hue); me.box(X - 9, y - 16, 18, 4, hue); me.box(X - 6, y - 14, 12, 8, '#fbf6ea'); me.box(X - 2, y - 11, 4, 3, dark); for (const [dx, dy] of [[-4, -12], [3, -12], [-4, -9], [3, -9]]) me.box(X + dx, y + dy, 1, 1, dark);
      const hx = X + up * 14, hy = y - 21 - up * 17 - (ring && !STILL ? Math.abs(Math.sin(t * 35)) * 3 : 0); if (up > 0.1) for (let i = 0; i < 9; i++) me.box(lerp(x + 11, hx + 9, i / 8) + (i % 2 ? 2 : 0), lerp(y - 9, hy + 6, i / 8), 2, 2, dark); me.box(hx - 14, hy, 28, 3, dark); me.box(hx - 15, hy + 1, 8, 5, hue); me.box(hx + 7, hy + 1, 8, 5, hue); me.box(hx - 14, hy, 28, 1, hue);
      if (ring) for (const s of [-1, 1]) for (let i = 0; i < 2; i++) { me.c.globalAlpha = STILL ? 0.8 : 0.4 + 0.6 * Math.abs(Math.sin(t * 9 + i)); me.box(X + s * (20 + i * 5), y - 26 - i * 2, 2, 9 + i * 4, '#ffb24a'); } me.c.globalAlpha = 1;
    }
    scene = timeline({ el: area, still: 1, frame(t) {
      if (!me.W || !at.length) return; if (!STILL && answer < 0 && t - first > 5.5) choose(0); const last = at.length - 1, asks = answer < 0, u = asks ? 0 : t - from;
      const step = STILL ? Math.min(at.length - 2, 4) : asks || u < TALK + 0.9 ? 0 : Math.floor((u - TALK - 0.9) / EACH) + 1, s = STILL ? 2 : asks ? 0 : step ? (u - TALK - 0.9) % EACH : u; if (step > last) { if (u > TALK + 0.9 + last * EACH + 3.4) { answer = -1; first = t; press(keys, -1); } if (step > last + 1 || answer < 0) return; }
      const now = Math.min(step, last), here = at[now], picks = step === 0 ? 0.15 : 1.05, talks = !asks && s > picks, rings = asks ? t - first > 0.5 : !talks; if (talks && shown !== answer) { shown = answer; said.textContent = `${ANSWERS[answer]}.`; }
      const dark = isDark(), y = here.top - 4; me.clear(); me.box(0, y, me.W, 5, dark ? '#5a4334' : '#c9a27a'); me.box(0, y, me.W, 1, dark ? '#7d604c' : '#e3c4a2'); me.box(0, y + 5, me.W, 2, dark ? '#3a2a20' : '#a88058');
      at.forEach((p, n) => { const on = n === now; phone(p.x, y, p.i + Math.floor(hash(p.i, 3) * 2), on && rings, on && talks ? ease((s - picks) / 0.2) : 0, t); });
      const run = step === 0 ? 1 : STILL ? 1 : ease((s - 0.25) / 0.75), X = lerp(at[Math.max(0, now - 1)].x, here.x, run) + 27, moving = run > 0 && run < 1;
      bot(me.c, 'scout', { x: X, y: y + 1, mood: asks ? (rings ? 'needsYou' : 'quiet') : talks && s - picks < 1.2 ? 'done' : moving ? 'working' : 'quiet', t: talks ? (s - picks) * 1000 : t * 2200, yaw: moving ? 0.4 : -0.4, lift: moving ? Math.abs(Math.sin(t * 15)) * 4 : 0, ...(talks && !STILL ? hop(s - picks, 5) : {}) });
      if (asks && rings) { me.box(X + 14, y - 44, 11, 10, '#ffd36b'); me.box(X + 15, y - 34, 3, 2, '#ffd36b'); letters(me, '?', X + 18, y - 41, '#3a2408'); }
      const wide = bubble.offsetWidth / 2 + 12; bubble.style.left = `${clamp(here.x * me.cell, wide, area.clientWidth - wide).toFixed(0)}px`; bubble.style.opacity = asks ? ease((t - first - 0.7) / 0.3) : STILL ? 1 : ease(s / 0.2) * (step ? 1 - ease((s - EACH + 0.25) / 0.25) : 1); reply.style.opacity = talks ? 1 : 0;
      items.forEach((li, i) => li.toggleAttribute('data-on', i === here.i)); const words = asks ? HELLO : CALLS[here.i][1]; if (says.textContent !== words) says.textContent = words;
    } });
    const choose = (i) => { const fresh = answer < 0; answer = i; press(keys, i); if (fresh) from = scene.t; if (STILL) { shown = i; said.textContent = `${ANSWERS[i]}.`; } scene.redraw(); };
    keys.forEach((k, i) => { k.onclick = () => choose(i); });
    if (!STILL) { press(keys, -1); rehearse([['scout', 'working', 0.4, 0], ['scout', 'working', 0.4, 450], ['scout', 'needsYou', -0.4, 0], ['scout', 'quiet', -0.4, 0]]); } place(); scene.redraw();
  });
}
