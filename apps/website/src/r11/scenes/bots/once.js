// The same question, every Friday. You answer it the first time; after that the Bot does, and the question gets smaller every week, until it is a footnote.
import { STILL, ease, timeline } from '../scene.js';

const ASK = 'Who gets the build?', CHOICES = ['Only our own team', 'All 38 testers'];
const WEEKS = [['Friday', ''], ['A week later', 'Scout knows.'], ['Two weeks later', 'Scout knows.'], ['A month later', 'Scout just does it.'], ['A year later', 'Nobody remembers asking.']];
const EACH = 1.9; // seconds between two weeks

export const html = `<div class="aw" data-said><ol>${WEEKS.map(([when, note], i) => `<li style="--i:${i}"><p class="aw__w">${when}</p><p class="aw__q">${ASK}</p>${i ? `<p class="aw__r"><b>${CHOICES[0]}.</b><span>${note}</span></p>` : `<div class="aw__r"><p><b>${CHOICES[0]}.</b><span>You said so, once.</span></p><p class="aw__b">${CHOICES.map((c) => `<button type="button">${c}</button>`).join('')}</p></div>`}</li>`).join('')}</ol>
  <div class="aw__s" aria-hidden="true"><canvas></canvas></div><p class="aw__m"><span>Changed your mind?</span><button type="button">Ask me again</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.aw'), rows = [...el.querySelectorAll('li')], answers = rows.map((r) => r.querySelector('.aw__r b')), choices = [...el.querySelectorAll('.aw__b button')], again = el.querySelector('.aw__m button'), box = el.querySelector('.aw__s'); let answered = STILL ? 1 : 0, row = -1, moved = 0;
  import('./pixels.js').then(({ bot, hop, stage }) => {
    let scene; const me = stage(box.querySelector('canvas'), () => (innerWidth < 820 ? 2.5 : 3), () => scene?.redraw());
    scene = timeline({ el, still: 40, frame(t) {
      if (!STILL) { if (!answered && t > 6) answered = t; else if (answered && t > answered + EACH * 4 + 7) { answered = 0; scene.t = t = 0; } }
      const passed = answered ? t - answered : -1, now = !answered ? 0 : Math.min(4, Math.max(0, Math.floor((passed - 0.5) / EACH))); el.toggleAttribute('data-said', !!answered); choices.forEach((b) => { b.inert = !!answered; });
      rows.forEach((r, i) => { const from = i ? answered + 0.5 + i * EACH : 0.2, on = !i ? ease((t - from) / 0.4) : answered ? ease((t - from) / 0.4) : 0; r.style.setProperty('--k', on.toFixed(3)); r.style.setProperty('--a', !i ? 1 : answered ? ease((t - from - 0.55) / 0.3).toFixed(3) : 0); });
      if (now !== row) { row = now; moved = t; const r = rows[row]; box.style.transform = `translateY(${r.offsetTop + r.offsetHeight}px)`; }
      if (!me.W) return; me.clear(); const s = t - moved, asks = !answered;
      bot(me.c, 'scout', { x: me.W / 2, y: me.H, mood: asks ? (t > 0.7 ? 'needsYou' : 'quiet') : passed < 1.9 ? 'done' : 'quiet', t: passed * 1000, yaw: -0.5, ...(STILL ? {} : asks ? hop(t - 0.7, 8) : passed < 0.6 ? hop(passed, 9) : hop(s, 6)) });
    } });
    addEventListener('resize', () => { row = -1; });
    const say = (i) => { answers.forEach((a) => { a.textContent = `${CHOICES[i]}.`; }); answered = Math.max(scene.t, 0.6); if (STILL) scene.t = 40; scene.redraw(); };
    choices.forEach((b, i) => { b.onclick = () => say(i); });
    again.onclick = () => { answered = 0; scene.t = STILL ? 2 : 0.4; scene.redraw(); };
  });
}
