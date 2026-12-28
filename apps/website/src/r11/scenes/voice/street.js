// A street at night, as wide as the screen. Behind every lit window a session is at work. You stand below with your phone and say one
// sentence; the right window opens and answers. The six buttons are the six things you can ask of any of them.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, press, run } from '../scene.js';
import { keys, person } from './parts.js';

/** The houses: width, floors, windows a floor, colours, roof; and which session lives behind which window. */
const HOUSES = [
  { w: 210, floors: 4, cols: 3, hue: '#34406e', roof: 'gable' }, { w: 250, floors: 5, cols: 4, hue: '#4a3a63', roof: 'flat', who: { 5: 'nightly' } }, { w: 200, floors: 3, cols: 3, hue: '#2e5068', roof: 'pitch', who: { 1: 'docs' } },
  { w: 240, floors: 4, cols: 4, hue: '#59405c', roof: 'step', who: { 6: 'relay' } }, { w: 210, floors: 5, cols: 3, hue: '#33476f', roof: 'pitch', who: { 7: 'modal' } }, { w: 250, floors: 3, cols: 4, hue: '#5d4a55', roof: 'gable', who: { 2: 'release' } },
  { w: 210, floors: 5, cols: 3, hue: '#2f4d5f', roof: 'step', who: { 4: 'review' } }, { w: 240, floors: 4, cols: 4, hue: '#453b69', roof: 'flat' }, { w: 210, floors: 3, cols: 3, hue: '#374a70', roof: 'pitch' }, { w: 250, floors: 5, cols: 4, hue: '#513f5e', roof: 'gable' },
];
const WHO = { nightly: ['opencode', 'Nightly release'], docs: ['antigravity', 'Docs search index'], relay: ['codex', 'Relay retry'], modal: ['claude', 'Fix settings modal'], release: ['claude', 'Release 0.3'], review: ['claude', 'Review #2481'] };
/** What you can do from down there. `to` is the window that opens, `why` the one line under it all. */
const CALLS = [
  { key: 'Check', ask: 'What needs me?', to: 'review', also: ['nightly', 'relay', 'modal'], did: 'Read your Inbox', say: 'I’d like to run the end-to-end tests on Studio.', why: 'Voice reads what needs you first, then failed work, then what is ready, from every session you follow.' },
  { key: 'Message', ask: 'Tell Release 0.3 to run the migration check.', to: 'release', did: 'Sent, Claude Code on MacBook Pro', say: 'Running the migration check.', why: 'Voice sends your words to the session you name, and checks the name matches exactly one session first.' },
  { key: 'Ask and wait', ask: 'Ask Relay retry if the tests pass, and wait for it.', to: 'relay', did: 'Codex on devbox', say: 'All 18 relay tests pass.', why: 'Ask a session a question and Voice waits for its reply, then tells you the answer.' },
  { key: 'Approve', ask: 'Yes, allow it.', to: 'review', did: 'Allowed, decided by Voice for you', say: 'Thanks. The end-to-end tests are running.', why: 'Voice reads the request aloud without the raw command, and decides only what you said. Turn this off to approve with a tap.' },
  { key: 'Answer', ask: 'Use the second option.', to: 'modal', did: 'Answered Claude’s question', say: 'Then I’ll key the modal by route.', why: 'When an agent asks a question, answer it by voice from anywhere.' },
  { key: 'Switch', ask: 'Switch to the docs session.', to: 'docs', did: 'Session target changed', say: 'I’m listening. What do you want to change?', why: 'Point the conversation at another session. Moving around the app yourself never changes it by accident.' },
];
const START = 1, LAP = 8;
const card = (call) => `<b>${WHO[call.to][1]}</b>“${call.say}”<small>${call.did}</small>`;
const pane = (h, i, n) => { const id = h.who?.[i], lit = !id && hash(n * 31 + i, 4) > 0.62; return id ? `<b class="vho__w" data-who="${id}"${id === CALLS[START].to ? ' data-open' : ''}>${mark(WHO[id][0])}</b>` : `<i${lit ? ` data-lit style="--dim:${(0.35 + hash(n * 17 + i, 9) * 0.5).toFixed(2)}"` : ''}></i>`; };

export const html = `<div class="vho"><div class="vho__s"><i class="vho__moon"></i><div class="vho__r"><div class="vho__h">${HOUSES.map((h, n) => `<div class="vho__x" data-roof="${h.roof}" style="--w:${h.w}px;--n:${h.cols};--hue:${h.hue}">${Array.from({ length: h.floors * h.cols }, (_, i) => pane(h, i, n)).join('')}</div>`).join('')}</div>
    <p class="vho__b">${card(CALLS[START])}</p></div><canvas aria-hidden="true"></canvas><div class="vho__me"><i class="vho__l"></i>${person()}</div></div>
  <p class="vho__q ed-reserve"><span aria-live="polite">“${CALLS[START].ask}”</span>${reserveHTML(CALLS.map((c) => `“${c.ask}”`))}</p>${keys('What you can say from anywhere', CALLS.map((c) => c.key), START)}<p class="vho__y ed-reserve"><span>${CALLS[START].why}</span>${reserveHTML(CALLS.map((c) => c.why))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.vho'), canvas = el.querySelector('canvas'), row = el.querySelector('.vho__r'), houses = el.querySelector('.vho__h'), me = el.querySelector('.v-person'), bubble = el.querySelector('.vho__b'), buttons = [...el.querySelectorAll('.v-keys button')], ask = el.querySelector('.vho__q span'), why = el.querySelector('.vho__y span'), windows = Object.fromEntries([...el.querySelectorAll('.vho__w')].map((w) => [w.dataset.who, w]));
  let cur = START, start = 0, now = 0, held = false, from = [0, 0], pan = 0;
  /** The street moves along until the window that answers is in sight, and its bubble hangs beside it. */
  const place = () => {
    const w = windows[CALLS[cur].to], W = canvas.clientWidth, slack = Math.max(0, (houses.offsetWidth - W) / 2), x = w.offsetLeft + w.offsetParent.offsetLeft + w.offsetWidth / 2 - houses.offsetWidth / 2, y = w.offsetTop + w.offsetParent.offsetTop;
    pan = -clamp(x, -slack, slack) * (W < 820 ? 1 : 0.35); row.style.setProperty('--pan', `${pan.toFixed(0)}px`);
    const half = bubble.offsetWidth / 2, at = clamp(x + pan, -W / 2 + half + 16, W / 2 - half - 16) - pan; bubble.style.left = `calc(50% + ${at.toFixed(0)}px)`; bubble.style.top = `${y - 16}px`; bubble.style.setProperty('--tip', `${(x - at).toFixed(0)}px`);
  };
  const go = (i, t = now) => { cur = i; start = t; const c = CALLS[i]; press(buttons, i); ask.textContent = `“${c.ask}”`; why.textContent = c.why; bubble.innerHTML = card(c); place(); };
  const scene = {
    el, canvas, still: 3, threshold: 0.2,
    layout() { const box = canvas.getBoundingClientRect(), r = me.getBoundingClientRect(); from = [r.left - box.left + r.width * 0.8, r.top - box.top + r.height * 0.2]; place(); },
    frame(c, t) {
      now = t; if (!STILL && !held && t - start > LAP) { go((cur + 1) % CALLS.length, t); }
      const u = STILL ? 3 : t - start, call = CALLS[cur], open = u > 1.15;
      for (const [id, w] of Object.entries(windows)) { w.toggleAttribute('data-open', open && id === call.to); w.toggleAttribute('data-also', open && !!call.also?.includes(id)); }
      bubble.toggleAttribute('data-in', open);
      // Your voice on its way up: a few rings, aimed at the window.
      if (u < 1.5) { const box = canvas.getBoundingClientRect(), r = windows[call.to].getBoundingClientRect(), to = [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2], a = Math.atan2(to[1] - from[1], to[0] - from[0]), far = Math.hypot(to[0] - from[0], to[1] - from[1]); c.lineCap = 'round'; for (let i = 0; i < 5; i++) { const k = (u - 0.1 - i * 0.12) / 0.95; if (k <= 0 || k >= 1) continue; c.globalAlpha = Math.sin(k * Math.PI) ** 0.6; c.strokeStyle = '#ffe2a6'; c.lineWidth = 2.6; const w = 0.34 - 0.2 * k; c.beginPath(); c.arc(from[0], from[1], 24 + far * ease(k), a - w, a + w); c.stroke(); } c.globalAlpha = 1; }
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  return run(scene);
}
