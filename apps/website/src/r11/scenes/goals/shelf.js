// "Didn't we try that in March?" The page Experiments of a project: what runs, what waits for you and what has ended, also what brought nothing.
// Built like the app's own page. Press a line and it says what came out.
import { icon } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { says } from './parts.js';

const ROWS = [
  { part: 'Running now', t: 'Faster app start', s: '1.7 instead of 4.8 seconds so far', kind: 'Measured', path: [0.1, 0.28, 0.42, 0.42, 0.74], say: '<b>Faster app start.</b> Try 9 of 12 is running. You can say something for the next one, or stop it.' },
  { part: 'Waits for you', t: 'Which sign-up form?', s: '41 of 100 finish it instead of 31', kind: 'With visitors', path: [0.34, 0.7], dot: 1, say: '<b>Which sign-up form?</b> Two weeks with visitors are over, and one form is clearly better. Do you want to keep it?' },
  { part: 'Ended', t: 'Faster order page', s: '1.8 instead of 3.4 seconds', kind: 'Measured', when: 'May', path: [0.1, 0.4, 0.66, 0.8, 0.94], say: '<b>Faster order page.</b> Nine tries, four of them helped. It was kept on 12 May.' },
  { part: 'Ended', t: 'Three ways to search', s: '“Search as you type” is the best one', kind: 'Compared', when: 'April', path: [0.4, 0.86, 0.55], bars: 1, say: '<b>Three ways to search.</b> The versions were there already. They were only measured side by side, without any goal.' },
  { part: 'Ended', t: 'Smaller pictures for the shop', s: 'It stays at 14 seconds', kind: 'Measured', when: 'March', path: [0.34, 0.34, 0.34], flat: 1, say: '<b>Smaller pictures for the shop.</b> Yes, in March. Five tries, none of them helped: the pictures weren’t what took so long.' },
];
const chart = (x) => { const n = x.path.length, w = 104 / n; return `<svg viewBox="0 0 104 44" aria-hidden="true">${x.path.map((h, i) => `<rect style="--i: ${i}"${i === n - 1 && x.part === 'Running now' ? ' class="gx-shelf__new"' : ''}${(x.bars ? i === 1 : i === n - 1) && !x.flat ? ' data-best' : ''} x="${(i * w + (x.bars ? 5 : 0)).toFixed(1)}" y="${(44 - 6 - h * 36).toFixed(1)}" width="${(w - (x.bars ? 10 : 1.5)).toFixed(1)}" height="${(6 + h * 36).toFixed(1)}" rx="1.5"/>`).join('')}</svg>`; };
const LAST = ROWS.length - 1;
export const html = `<div class="gx gx-shelf"><div class="aui gx-win"><p class="gx-win__c">${icon('folder', 14)} shop ${icon('chevR', 13)} <b>Experiments</b></p><div class="gx-shelf__h"><p class="gx-win__t">Experiments<span>What you tried, and what it brought.</span></p><span class="gx-shelf__add">${icon('plus', 15)}New</span></div>
  ${['Running now', 'Waits for you', 'Ended'].map((part) => `<p class="gx-shelf__p">${part}</p>${ROWS.map((x, i) => (x.part === part ? `<button type="button" aria-pressed="${i === LAST}">${chart(x)}<span class="gx-shelf__w"><b>${x.t}</b><span>${x.s}</span></span><span class="gx-shelf__k">${x.dot ? '<i></i>' : ''}${x.kind}</span><span class="gx-shelf__d">${x.when || ''}</span></button>` : '')).join('')}`).join('')}</div>${says(ROWS[LAST].say, ROWS.map((x) => x.say))}</div>`;

export function mount(host) {
  const el = host.querySelector('.gx-shelf'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span'); let held = STILL, on = LAST;
  const open = (i) => { if (on === i) return; on = i; press(buttons, i); text.innerHTML = ROWS[i].say; };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; open(i); }; });
  if (!STILL) { el.toggleAttribute('data-wait', true); new IntersectionObserver((es, io) => { if (es.at(-1).isIntersecting) { io.disconnect(); el.removeAttribute('data-wait'); } }, { threshold: 0.3 }).observe(el); }
  // It goes down the page once by itself, and stops at the one from March.
  timeline({ el, still: 0, frame(t) { if (!held) open(Math.min(LAST, Math.floor(t / 1.15))); } });
}
