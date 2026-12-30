// Help on somebody else's computer, from the package you prepare to the moment access ends. The window is the real Happier Runner; its
// Allow and Decline work here, and the steps beside it follow.
import { RUNNER_HTML } from '../../shared/happierRunner.js';
import { STILL, set, timeline } from '../scene.js';

const AT = [0, 0.5, 2.3, 5, 10], END = 14.5;
const SAYS = ['The package is on its way.', 'It opens. Nothing has started.', 'Allow this exact request?', 'Allowed. Claude works as their user.', 'Stopped. Access ended with the session.'], DECLINED = 'Declined. Nothing was created.';

export const html = (steps) => `<div class="vi" data-step="3"><div class="vi__s"><ol>${steps.map(([title], i) => `<li${i === 3 ? ' data-on' : i < 3 ? ' data-done' : ''}>${title}</li>`).join('')}</ol><div class="vi__t">${steps.map(([, text], i) => `<p${i === 3 ? ' data-on' : ''}>${text}</p>`).join('')}</div></div>
  <div class="vi__w">${RUNNER_HTML}<div class="vi__a"><p role="status">${SAYS[3]}</p><button type="button" class="go">Stop Session</button><button type="button" hidden>Decline</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.vi'), steps = [...el.querySelectorAll('ol li')], texts = [...el.querySelectorAll('.vi__t p')], say = el.querySelector('.vi__a p'), [yes, no] = el.querySelectorAll('.vi__a button'); let base = 0, step = -1, off = false;
  const show = (i) => { if (i === step) return; step = i; el.dataset.step = off ? 'off' : i; steps.forEach((s, k) => { s.toggleAttribute('data-on', k === i); s.toggleAttribute('data-done', k < i); texts[k].toggleAttribute('data-on', k === i); }); set(say, off ? DECLINED : SAYS[i]); set(yes, off || i === 4 ? 'Start over' : i === 3 ? 'Stop Session' : 'Allow'); no.hidden = off || i > 2; yes.disabled = no.disabled = i < 2; };
  const scene = timeline({ el, still: 8, frame(t) { let v = t - base; if (!STILL && v > (off ? 9 : END)) { base = t; off = false; step = -1; v = 0; } show(off ? 2 : AT.reduce((at, from, i) => (v >= from ? i : at), 0)); } });
  const go = (v) => { base = scene.t - v; step = -1; scene.redraw(); };
  yes.onclick = () => { const next = off || step === 4 ? 0 : step + 1; off = false; go(AT[next] + 0.01); }; no.onclick = () => { off = true; go(AT[2]); };
}
