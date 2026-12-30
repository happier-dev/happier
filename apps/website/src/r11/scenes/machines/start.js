// From Send to the first word: the same message on two roads. The long one makes a sandbox from nothing; on the short one Happier and the
// setup are already in the image. Send, and both leave at once; under the composer stands what exists by then, and who bills it.
import { logo, mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const TASK = 'Fix the flaky checkout test and open a PR', WORD = 'Looking at <code>checkout.spec.ts</code> first. The test waits on a fixed timer, so I’ll reproduce it before changing anything.';
/** Each road's steps: name, how long it takes, its share of the road; `len` is how much of the page the road takes. */
const ROADS = [
  { name: 'First start', len: 1, steps: [['Creating sandbox', '6 s', 18], ['Installing Happier', '14 s', 20], ['Copying project files', '3 s', 22], ['Running setup', '41 s', 40]], at: [0, 1, 3, 4, 8.6] },
  { name: 'From a prepared image', len: 0.4, steps: [['Creating sandbox', '5 s', 45], ['Copying project files', '3 s', 55]], at: [0, 1, 1.8], more: 'Happier and setup are in the image' },
];
const BILL = ['<b>Nothing exists yet, so nothing is billed.</b>', 'Creating vercel-1. <b>Vercel starts billing once it exists.</b>', '<b>vercel-1 exists.</b> Vercel bills it from 10:42.'];
const WAIT = 0.5, END = 17;

export const html = `<div class="snd"><div class="snd__c card"><p>${TASK}</p><small><span>${logo('vercel')}Vercel Sandbox</span><span>storefront</span><span>${mark('claude')}Claude Code · Opus 5.5</span></small><button type="button" class="go" aria-label="Send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div>
  <p class="snd__b" role="status">${BILL[2]}</p>
  ${ROADS.map((r) => `<div class="snd__r" data-done style="--len:${r.len}"><p class="snd__n"><b>${r.name}</b>${r.more ? `<span>${r.more}</span>` : ''}</p><div class="snd__l"><ol>${r.steps.map(([name, time, share]) => `<li data-done style="flex:${share}"><b>${name}</b><span>${time}</span></li>`).join('')}</ol><i class="snd__m" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 12 20 4l-5 16-4-6z"/></svg></i></div><p class="snd__w">${mark('claude')}<span>${WORD}</span></p></div>`).join('')}</div>`;

export function mount(host) {
  const el = host.querySelector('.snd'), send = el.querySelector('.snd__c button'), bill = el.querySelector('.snd__b'), roads = [...el.querySelectorAll('.snd__r')].map((node, i) => ({ ...ROADS[i], node, items: [...node.querySelectorAll('li')], pill: node.querySelector('.snd__m') })); let base = 0, said = -1;
  const scene = timeline({ el, still: 60, frame(t) {
    let v = t - base - WAIT; if (!STILL && v > END) { base = t; v = -WAIT; }
    for (const r of roads) {
      const step = r.at.findIndex((from, i) => v >= from && v < (r.at[i + 1] ?? Infinity)), last = r.items.length, total = r.steps.reduce((s, x) => s + x[2], 0); let way = 0;
      r.items.forEach((li, i) => { const k = clamp((v - r.at[i]) / (r.at[i + 1] - r.at[i])); li.style.setProperty('--k', k.toFixed(3)); li.toggleAttribute('data-done', k >= 1); li.toggleAttribute('data-on', step === i); way += (r.steps[i][2] / total) * k; });
      r.pill.style.left = `${(way * 100).toFixed(2)}%`; r.node.toggleAttribute('data-done', step === last); r.node.toggleAttribute('data-off', v < 0);
    }
    const now = v < 0 ? 0 : v < 1 ? 1 : 2; if (now !== said) { said = now; bill.innerHTML = BILL[now]; } send.toggleAttribute('data-sent', v >= 0);
  } });
  send.onclick = () => { base = scene.t - WAIT; scene.redraw(); };
}
