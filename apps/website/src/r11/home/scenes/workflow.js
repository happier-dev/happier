// One sentence, 240 screens. One agent plans, two engines change them side by side, a third checks each one and sends some back.
import { head, mark } from '../../scenes/markup.js';
import { STILL, clamp, colour, ease, hash, ink, isDark, outExpo, run, set } from '../../scenes/scene.js';

const N = 240, T = { plan: 1.6, go: 2.8, end: 15.5 };
const STEPS = [['claude', 'Find', 'Claude lists every screen'], ['codex', 'Change', 'Codex and Claude, side by side'], ['antigravity', 'Check', 'Antigravity compares each one']];

export const html = ({ id, more }) => `${head({ id, more, h2: 'Too big for one agent?<br>Make it a workflow.', p: 'Say what you want. Your agent plans the steps, a whole team of agents runs them side by side, and another one checks every result.' })}
  <div class="wk"><p class="wk__q">Move all ${N} screens to the new design, and check every one.</p>
    <ol class="wk__s">${STEPS.map(([e, name, text]) => `<li>${mark(e)}<span><b>${name}</b>${text}</span></li>`).join('')}</ol>
    <canvas class="wk__c" aria-hidden="true"></canvas><p class="wk__r"><span></span><em></em></p></div>
  <p class="fn__f">Any agent can start one, and mix any engines in it. Liked it? Save it and run it again.</p>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), ask = el.querySelector('.wk__q'), steps = [...el.querySelectorAll('.wk__s li')], result = el.querySelector('.wk__r'), [count, now] = result.children;
  let cols, gap, w, h;
  // Each screen: when an agent starts on it, how long it takes, who does it, whether the check sends it back, and when it is checked.
  const cells = Array.from({ length: N }, (_, i) => { const start = T.go + 0.3 + (i / N) * 7.2 + hash(i, 1) * 1.1; return { start, takes: 0.5 + hash(i, 3) * 0.9, e: hash(i, 4) > 0.45 ? 'codex' : 'claude', bad: hash(i, 2) > 0.93, checked: start + 1.5 + hash(i, 5) * 0.8 }; });
  return run({
    el, canvas, still: 7.4,
    layout(W, H, phone) { cols = phone ? 15 : 30; gap = phone ? 4 : 7; w = (W - (cols - 1) * gap) / cols; h = Math.min(w * 0.86, (H - (N / cols - 1) * gap) / (N / cols)); },
    frame(c, time) {
      const t = STILL ? time : time % T.end, fade = STILL ? 1 : 1 - ease((t - T.end + 0.7) / 0.6), green = colour('live'), amber = colour('attention'); let done = 0, back = 0, live = 0;
      ask.style.opacity = STILL ? 1 : ease(t / 0.5) * fade; steps.forEach((n, i) => { n.style.opacity = ease((t - T.plan - i * 0.22) / 0.4) * fade; });
      cells.forEach((x, i) => {
        const seen = ease((t - T.go - (i / N) * 0.7) / 0.3); if (seen <= 0) return;
        const left = (i % cols) * (w + gap), top = Math.floor(i / cols) * (h + gap), fixed = x.checked + 1.9, k = clamp((t - x.start) / x.takes); let fill = null, alpha = 0;
        c.globalAlpha = fade * seen; c.beginPath(); c.roundRect(left, top, w, h, 4); c.fillStyle = ink(isDark() ? 0.07 : 0.06); c.fill();
        if (t > x.start && t < x.checked) { fill = colour(x.e); alpha = k < 1 ? 0.55 + 0.35 * Math.sin(t * 9 + i) : 0.5; if (k < 1) live++; }
        else if (x.bad && t >= x.checked && t < fixed) { fill = t < x.checked + 0.9 ? amber : colour('claude'); alpha = 0.85; back++; live++; }
        else if (t >= x.checked) { fill = green; alpha = 0.34 + 0.5 * Math.max(0, 1 - (t - (x.bad ? fixed : x.checked)) * 1.6); done++; }
        if (fill) { c.globalAlpha = fade * alpha; c.beginPath(); c.roundRect(left, top, w * (t < x.checked ? Math.max(0.12, outExpo(k)) : 1), h, 4); c.fillStyle = fill; c.fill(); }
      });
      c.globalAlpha = 1;
      const over = done >= N; set(count, t < T.go ? '' : over ? `All ${N} done. One pull request to read.` : `${done} of ${N} checked`);
      set(now, t < T.go || over ? '' : `${live} agents at work${back ? ` · ${back} sent back` : ''}`); el.classList.toggle('is-done', over); result.style.opacity = fade;
    },
  });
}
