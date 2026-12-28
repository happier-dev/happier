// A coffee machine with one button that is yours. Beside Ask, Fix and Investigate it has the one you made: your recipe is on its display, and cup after
// cup of the backlog comes out exactly like that, with the mark of the agent that made it on the foam. Another recipe is another button.
import { icon, mark as flat } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, run } from '../scene.js';
import { NAME, keys } from './parts.js';

/** Each recipe is an Action somebody saved: the rows are the ones the app's editor has. */
const RECIPES = [
  { name: 'Fix with a test first', by: 'codex', on: 'Issues, error groups', needs: 'The project’s repo', prompt: 'Fix with a failing test first', then: 'Send right away', hue: '#8a5334', out: 'Test, then fix', say: '<b>Every one starts with a failing test,</b> then the fix. Just like you would do it.' },
  { name: 'Only find the cause', by: 'antigravity', on: 'Error groups', needs: 'Nothing, just the evidence', prompt: 'Find the cause, change nothing', then: 'Send right away', hue: '#5d3a2a', out: 'Cause found', say: '<b>The cause, in plain words.</b> Not one line of code is touched.' },
  { name: 'Read it as our newest colleague', by: 'claude', on: 'Pull requests', needs: 'The pull request’s head', prompt: 'What would a new colleague not understand?', then: 'Wait in the composer', hue: '#b98052', out: 'Two questions', say: '<b>A pull request, read with fresh eyes.</b> The draft waits until you send it.' },
];
const ORDERS = [['sentry', 'CHECKOUT-4F2'], ['github', 'web-app #1290'], ['linear', 'CHK-221'], ['sentry', 'BILLING-1C9'], ['github', 'web-app #1302'], ['jira', 'SHOP-88'], ['posthog', 'Onboarding, step 3'], ['gitlab', 'infra !64'], ['bitbucket', 'menu #17'], ['azure', 'kiosk #301']];
const MUGS = ['#f2b84b', '#ea8d68', '#84bfae', '#9bb0ec', '#e6a6b4'];
const ROWS = [['Name', 'name'], ['Offer it on', 'on'], ['It needs', 'needs'], ['Prompt', 'prompt'], ['Then', 'then']];
/** Seconds: one cup moves on, then stands under the spout and is filled. */
const STEP = 1.9, MOVE = 0.55;

const display = (r) => `<p><b>New action</b><span>${flat(r.by, 14)}${NAME[r.by]}</span></p><dl>${ROWS.map(([k, v]) => `<div><dt>${k}</dt><dd>${r[v]}</dd></div>`).join('')}</dl>`;
const cup = ([from, id], i) => `<li data-cup="${i}" style="--mug:${MUGS[(i * 2) % MUGS.length]}"><i class="cm__cup"><svg viewBox="0 0 120 84" aria-hidden="true"><path d="M90 22c26-4 28 32-4 30" fill="none" stroke="var(--mug)" stroke-width="9"/><path d="M14 12h80v26c0 20-14 34-40 34S14 58 14 38z" fill="var(--mug)"/><path d="M14 38c0 20 14 34 40 34s40-14 40-34v8c0 20-14 34-40 34S14 66 14 46z" fill="#000" opacity=".07"/><ellipse cx="54" cy="13" rx="40" ry="9" fill="#fff3df"/><ellipse class="cm__full" cx="54" cy="13" rx="34" ry="6.5" fill="var(--brew)"/><rect x="2" y="78" width="104" height="6" rx="3" fill="#e9dfcd"/></svg><span class="cm__from">${mark(from)}</span></i><b>${id}</b><span class="cm__out"></span></li>`;

export const html = `<div class="cm" style="--brew:${RECIPES[0].hue}"><canvas aria-hidden="true"></canvas>
  <div class="cm__m"><div class="cm__top"><svg viewBox="0 0 300 52" aria-hidden="true">${[[4, 0], [58, 1], [112, 0], [31, 2], [85, 3], [196, 0], [250, 1]].map(([x, k]) => `<path transform="translate(${x} ${k > 1 ? 0 : 26})" d="M0 0h44c0 16-6 26-14 26H14C6 26 0 16 0 0z" fill="${MUGS[(k * 2 + x) % MUGS.length]}"/>`).join('')}</svg></div><div class="cm__box"><div class="cm__scr ed-reserve"><div>${display(RECIPES[0])}</div>${reserveHTML(RECIPES.map((r) => `<div>${display(r)}</div>`), 'div')}</div><div class="cm__btns" aria-hidden="true"><span><i></i>Ask</span><span><i></i>Fix</span><span><i></i>Investigate</span><span data-mine><i></i><em class="ed-reserve"><u>${RECIPES[0].name}</u>${reserveHTML(RECIPES.map((r) => r.name), 'u')}</em></span></div></div><div class="cm__back"><i class="cm__sp"></i></div></div>
  <ul class="cm__line" aria-label="The backlog, one after the other">${ORDERS.map(cup).join('')}</ul><div class="cm__bar"></div>
  ${keys('Your own Actions', RECIPES.map((r) => r.name))}<p class="is-say ed-reserve"><span aria-live="polite">${RECIPES[0].say}</span>${reserveHTML(RECIPES.map((r) => r.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cm'), canvas = el.querySelector('canvas'), line = el.querySelector('.cm__line'), cups = [...line.children], buttons = [...el.querySelectorAll('.is-keys button')], scr = el.querySelector('.cm__scr > div'), mine = el.querySelector('[data-mine]'), label = mine.querySelector('u'), spout = el.querySelector('.cm__sp'), say = el.querySelector('.is-say span');
  const N = cups.length, HALF = N / 2, made = cups.map(() => -1); let cur = 0, held = false, gap = 230, at = [0, 0], since = 0;
  const serve = (i, r) => { if (made[i] === r) return; made[i] = r; const li = cups[i], o = li.querySelector('.cm__out'); li.toggleAttribute('data-full', r >= 0); if (r >= 0) { li.style.setProperty('--brew', RECIPES[r].hue); o.innerHTML = `${flat(RECIPES[r].by, 14)}${RECIPES[r].out}`; } else o.textContent = ''; };
  const pick = (i) => { cur = i; press(buttons, i); el.style.setProperty('--brew', RECIPES[i].hue); scr.innerHTML = display(RECIPES[i]); label.textContent = RECIPES[i].name; say.innerHTML = RECIPES[i].say; };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(_w, _h, phone) { gap = phone ? 150 : 214; const o = canvas.getBoundingClientRect(), s = spout.getBoundingClientRect(); at = [s.left - o.left + s.width / 2, s.bottom - o.top]; if (STILL) cups.forEach((_, i) => { place(i, HALF - 1 - i); serve(i, i < HALF ? 0 : -1); }); },
    frame(c, t) {
      if (STILL) return; const n = Math.floor(t / STEP), u = t - n * STEP, k = ease(u / MOVE);
      if (!held && t - since > 11) { since = t; pick((cur + 1) % RECIPES.length); }
      // Cups go round: those left of the spout are empty, the one below it is being filled, the others are done.
      cups.forEach((_, i) => { const slot = (((n - i) % N) + N) % N - HALF; place(i, slot - 1 + k); if (slot < 0 || (slot === 0 && u < MOVE + 0.8)) serve(i, -1); else if (slot === 0 && made[i] < 0) serve(i, cur); });
      if (u > MOVE && u < MOVE + 0.9) { const f = clamp((u - MOVE) / 0.14), out = clamp((u - MOVE - 0.76) / 0.14), len = 46; c.fillStyle = RECIPES[cur].hue; for (const dx of [-9, 6]) { c.beginPath(); c.roundRect(at[0] + dx + Math.sin(t * 30 + dx) * 0.4, at[1] + len * out, 4.5, Math.max(0, len * (f - out)), 2); c.fill(); } }
      mine.toggleAttribute('data-down', u > MOVE - 0.12 && u < MOVE + 0.2);
      // Steam over what has just been made.
      c.lineCap = 'round'; for (let i = 0; i < 3; i++) { const q = (t * 0.5 + i / 3) % 1; c.globalAlpha = Math.sin(q * Math.PI) * 0.35; c.strokeStyle = 'rgb(190,176,160)'; c.lineWidth = 3; c.beginPath(); for (let y = 0; y < 26; y += 3) c.lineTo(at[0] + gap * (u < MOVE ? k : 1) - gap + gap + (i - 1) * 13 + Math.sin(y / 7 + t * 2 + i) * 4, at[1] + 36 - q * 34 - y); c.stroke(); } c.globalAlpha = 1;
    },
  };
  function place(i, slot) { cups[i].style.transform = `translateX(${(slot * gap).toFixed(1)}px)`; cups[i].style.opacity = Math.abs(slot) > HALF - 0.4 ? 0 : 1; }
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); if (STILL) cups.forEach((_, k) => serve(k, k < HALF ? i : -1)); }; });
  return run(scene);
}
