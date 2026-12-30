// A wall full of signs, from edge to edge, and nobody can read a word of it. That is what a terminal looks like when something goes wrong. You hold a
// finger on the red line, and somebody with a torch reads it to you. The phone is the app: the selection, its bar with Ask, and the answer in the session.
// Truth: 40d39a4ebab (hold selects the word, drag to take more, Ask sends it to the session as a question) and AskSelectionControls.tsx.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { icon, mark } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { phoneHTML } from './parts.js';

/** Three lines nobody understands: what the terminal prints, the red word in it, and what the agent says it means. */
const LINES = [
  { key: 'Port taken', cmd: 'pnpm start', before: ['', '> shop@2.4.0 start', '> node server.js', ''], red: 'listen EADDRINUSE :::3000', after: ['', 'ELIFECYCLE exit code 1'], means: 'Port 3000 is taken already, by the shop you started this morning. Shall I stop that one?' },
  { key: 'No space', cmd: 'pnpm build', before: ['', 'vite building…', 'transforming 1204', ''], red: 'ENOSPC: write, errno -28', after: ['', 'ELIFECYCLE exit code 1'], means: 'The disk is full. 31 GB of it are old builds nobody needs. Shall I clear them?' },
  { key: 'Not found', cmd: 'pnpm test', before: ['', '8 passed', '1 failed', ''], red: 'ENOENT: open menu.json', after: ['', 'at open (menu.ts:4)'], means: 'It looks for the menu and can’t find it. I renamed that file yesterday. My mistake, I’ll fix it.' },
];
const HOLD = 0.35, TAKE = 0.75, ASK = 1.75, SENT = 2.15, TELLS = 2.6, LEN = 8;
const SAY = { ask: '<b>Hold your finger on it,</b> and take as much as you want to know about.', told: '<b>It’s a question in your session.</b> And there is the answer.' };
/** The signs: a bug, a snake, a cup, a key, a branch, an eye, a hand, a cat, waves, a sun, a crab, a floppy disk, a bird, brackets. */
const SIGNS = ['M20 14a8 10 0 1 0 .1 0M20 14v-6M8 18l5 4M7 28h5M9 38l5-5M32 18l-5 4M33 28h-5M31 38l-5-5M20 16v20', 'M4 34q6-12 12 0t12 0 8-10-4-12q-6-2-7 4M31 11l5-3', 'M9 12h18v16q0 8-9 8t-9-8zM27 16h5q4 0 4 5t-5 5h-4M14 6q3-3 0-5M21 6q3-3 0-5', 'M12 12a7 7 0 1 0 .1 0M17 24l16 0M28 24v7M33 24v5', 'M12 8v26M12 24q0-8 14-8v-6M12 8a3 3 0 1 0 .1-.1M26 10a3 3 0 1 0 .1-.1M12 34a3 3 0 1 0 .1-.1', 'M4 20q16-16 32 0-16 14-32 0zM20 15a5 5 0 1 0 .1 0M16 28l-4 9M22 28q2 8 10 6', 'M14 36v-10l-5-8q3-3 6 2l1 1V8q3-3 5 0v10-12q3-3 5 0v12-9q3-3 5 0v15q0 12-8 12z', 'M12 36q-3-14 5-17l-1-12 5 4h5l5-4-1 13q8 4 4 16zM30 34q7 0 6-10M18 14h.1M25 14h.1', 'M3 14l6 6 6-6 6 6 6-6 6 6 4-4M3 26l6 6 6-6 6 6 6-6 6 6 4-4', 'M20 12a8 8 0 1 0 .1 0M20 2v5M20 33v5M4 20h5M31 20h5M8 8l4 4M32 8l-4 4M8 32l4-4M32 32l-4-4', 'M10 22q0-8 10-8t10 8-10 8-10-8zM10 20L4 14V7M30 20l6-6V7M12 28l-5 7M28 28l5 7M16 14l-1-5M24 14l1-5', 'M7 7h22l5 5v22H7zM13 7v9h12V7M13 34V23h15v11', 'M8 20q2-10 12-9l4-4 8 3-6 3q2 16-10 17L6 34zM18 30v7M13 31v6', 'M14 6q-6 0-6 7t-5 7q5 0 5 7t6 7M26 6q6 0 6 7t5 7q-5 0-5 7t-6 7'];
const COLS = 34, ROWS = 10, CELL = 60;
const WALL = Array.from({ length: COLS * ROWS }, (_, i) => { const x = (i % COLS) - COLS / 2, y = Math.floor(i / COLS), pick = Math.floor(hash(i, 3) * SIGNS.length); return `<g transform="translate(${x * CELL + 12} ${y * CELL + 14})"${pick === 7 ? ' data-cat' : ''}><path d="${SIGNS[pick]}"/></g>`; }).join('');
const JOINTS = Array.from({ length: ROWS + 1 }, (_, i) => `M-3000 ${i * CELL + 3}h6000`).join('');
const WHO = 'claude', AT = [-352, 588];
const TORCH = '<g class="ttb__to"><path d="M-5 0L-9-54H9L5 0z" fill="#7a5638"/><path d="M-13-54h26v-10h-26z" fill="#54402f"/><path class="ttb__fl" d="M0-120q24 26 12 48-12 12-24 0-12-22 12-48z" fill="#ffb03a"/><path class="ttb__fl" d="M0-98q12 14 6 28-6 6-12 0-6-14 6-28z" fill="#fff0b0"/></g>';
const out = ({ cmd, before, red, after }) => `<i g>$</i> ${cmd}\n${before.slice(1).join('\n')}\n<i r class="ttb__r"><s></s><b>${red}</b></i>\n${after.join('\n')}`;
const chat = ({ red, means }) => `<div class="ttb__m"><p class="ttb__me"><q>${red}</q>What does this mean?</p><p class="ttb__it"><i>${mark(WHO, 15)}</i><span>${means}</span></p></div>`;

export const html = `<div class="ttb"><div class="ttb__s"><svg class="ttb__w" viewBox="-1000 0 2000 612" aria-hidden="true"><path d="${JOINTS}" class="ttb__j"/><g class="ttb__g">${WALL}</g></svg><i class="ttb__li"></i>
    <svg class="ttb__a" viewBox="-1000 0 2000 612" aria-hidden="true"><path d="M-3000 594h6000" class="ttb__fl0"/><g transform="translate(${AT.join(' ')})"><g>${figure(WHO)}<path d="M-46-150q46-34 92 0l12 5q-58 13-116 0z" transform="translate(0 -9)" fill="#c9a266"/><path d="M-32-157q4-22 32-22t32 22q-32 8-64 0z" transform="translate(0 -4)" fill="#d9b478"/></g><path class="ttb__ar" fill="none" stroke="${arms(WHO).sleeve}" stroke-width="12.600" stroke-linecap="round"/>${TORCH}</g></svg>
    <div class="ttb__p">${phoneHTML({ title: 'Menu page', sub: 'shop · studio-mac', by: WHO, on: 1, tabs: [{ name: 'Claude', by: WHO }, { name: 'zsh' }], body: `<pre class="tx">${out(LINES[0])}</pre><div class="ttb__bar"><span>1 line</span><b>${icon('chat', 15)}Ask</b><b>${icon('copy', 15)}Copy</b></div>${chat(LINES[0])}<i class="ttb__f"></i>` })}</div></div>
  <div class="ttb__k" role="group" aria-label="Which line you don’t understand">${LINES.map((l, i) => `<button type="button" aria-pressed="${!i}">${l.key}</button>`).join('')}</div><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.ask}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ttb'), $ = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], pre = $('.tp-body pre'), bar = $('.ttb__bar'), finger = $('.ttb__f'), light = $('.ttb__li'), torch = $('.ttb__to'), sleeve = $('.ttb__ar'), flames = all('.ttb__fl'), buttons = all('.ttb__k button'), text = $('.tm-say > span'), cats = all('[data-cat]'), phone = $('.tp-body'), tabs = all('.tp-chips .tw-tab'), n = (v) => v.toFixed(1), A = arms(WHO);
  let on = 0, began = -0.2, clock = 0, told = null, red = $('.ttb__r'), talk = $('.ttb__m');
  function pick(i) { on = i; began = clock; press(buttons, i); pre.innerHTML = out(LINES[i]); red = $('.ttb__r'); talk.outerHTML = chat(LINES[i]); talk = $('.ttb__m'); told = null; }
  function frame(t) {
    clock = t; if (!STILL && t - began > LEN) pick((on + 1) % LINES.length); const u = STILL ? TELLS + 1 : t - began;
    // First the word under the finger, then the rest of the line.
    const took = u < HOLD ? 0 : lerp(0.36, 1, ease((u - TAKE) / 0.55)); red.style.setProperty('--k', took.toFixed(3)); red.toggleAttribute('data-on', took > 0 && u < SENT);
    const box = phone.getBoundingClientRect(), r = red.getBoundingClientRect(), a = bar.children[1].getBoundingClientRect(), s = phone.offsetWidth / (box.width || 1), line = [(r.left - box.left) * s, (r.top - box.top + r.height * 0.7) * s], goal = [(a.left - box.left + a.width / 2) * s, (a.top - box.top + a.height * 0.6) * s], go = ease((u - TAKE - 0.6) / 0.35), x = lerp(line[0] + r.width * s * (u < TAKE ? 0.3 : lerp(0.3, 1, ease((u - TAKE) / 0.55))), goal[0], go), y = lerp(line[1], goal[1], go), down = (u > 0.12 && u < TAKE + 0.6) || (u > ASK + 0.02 && u < ASK + 0.22);
    finger.style.opacity = u > SENT || STILL ? 0 : clamp(u / 0.15 + 0.3); finger.style.transform = `translate(${n(x)}px, ${n(y)}px) scale(${down ? 0.82 : 1.12})`; finger.toggleAttribute('data-down', down);
    bar.toggleAttribute('data-on', u > HOLD + 0.1 && u < SENT); talk.toggleAttribute('data-on', u > SENT); talk.toggleAttribute('data-told', u > TELLS); el.toggleAttribute('data-told', u > SENT); tabs.forEach((b, i) => b.toggleAttribute('data-on', (u > SENT) === !i)); const now = u > SENT ? 'told' : 'ask'; if (told !== now) { told = now; text.innerHTML = SAY[now]; }
    // The torch comes nearer when somebody asks.
    const near = STILL ? 1 : ease((u - SENT) / 0.5), sway = Math.sin(t * 2.6) * 9, hx = lerp(52, 84, near) + sway, hy = lerp(-96, -128, near) + Math.cos(t * 1.9) * 3; torch.setAttribute('transform', `translate(${n(hx)} ${n(hy)}) rotate(${n(8 + sway * 0.8)})`); sleeve.setAttribute('d', `${arm(-A.dx, A.dy, -44, -34, A.long, -1)}${arm(A.dx, A.dy, hx, hy - 12, 78, 1)}`); flames.forEach((f, i) => f.setAttribute('transform', `translate(0 -64) scale(${(1 + Math.sin(t * 13 + i * 2) * 0.09).toFixed(3)} ${(1 + Math.sin(t * 17 + i) * 0.13).toFixed(3)}) translate(0 64)`));
    light.style.transform = `translate(${n(AT[0] + hx)}px, ${n(AT[1] + hy - 90)}px) scale(${(1 + near * 0.16 + Math.sin(t * 11) * 0.012 + Math.sin(t * 7.3) * 0.012).toFixed(3)})`; cats.forEach((c, i) => { c.toggleAttribute('data-wink', !STILL && Math.sin(t * 0.9 + i * 2.1) > 0.965); });
  }
  const scene = timeline({ el, frame }); buttons.forEach((b, i) => { b.onclick = () => { pick(i); scene.redraw(); }; });
}
