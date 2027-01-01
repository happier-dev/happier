// Half a zebra. The stripes it has go on by themselves, one after the other, because they were painted once before. Where they end you carry on, one press a
// stripe, and only then is it a whole one. That is Record from here: the steps before run on their own, then what you do in the app becomes the next steps.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { sayHTML, speak } from '../providers/parts.js';

const H = 560, HAD = 5;
/** The animal, looking to the right, its hooves on 0. One outline, so that every stripe can be cut out of it. */
const BODY = 'M-250-318Q-120-352 40-330Q104-322 150-396L186-452Q196-476 220-474L240-506L254-470Q286-458 306-414L340-356Q348-330 322-326Q296-322 276-344Q258-348 250-330L214-236Q196-168 150-150L156-10H104L88-142Q-20-122-128-146L-152-10H-204L-196-150Q-262-176-268-240Q-270-300-250-318z', FAR = 'M46-160h56l-4 152h-44zM-150-170h56l-8 162h-46z';
/** Stripes from the head to the tail, each wide in the middle. The first five are there; the others are yours. */
const STRIPES = ['M262-476q-26 38-4 122', 'M214-480q10 66 44 126', 'M176-444q30 70 72 104', 'M138-388q40 60 96 80', 'M96-342q26 90 120 104', 'M34-336q-8 110 34 196', 'M-30-342q-22 104 0 208', 'M-94-344q-30 100-14 212', 'M-158-338q-36 90-20 200', 'M-222-330q-34 80-12 180'];
const LEGS = [[4, 'M96-104h64M100-66h60M102-30h60'], [9, 'M-212-104h64M-212-66h60M-212-30h60']];
const NAMES = ['Open “Big dining”', 'Choose Rename', 'Type “Dinners out”', 'Confirm the new name', 'Open Ledger again', 'Open the filter’s menu', 'Click “Share”', 'Pick “Jonas”', 'Press “Send”', 'Jonas can see it'];
const SAY = [`<b>The five steps you have run by themselves.</b> They bring the app to the place where you left off.`, '<b>Now you carry on.</b> Whatever you do in the app next is added to the same test.', ...NAMES.slice(HAD).map((n, i) => `<b>Step ${HAD + 1 + i}: ${n}.</b> ${i < 4 ? 'Added, with a check.' : 'A whole test again, and a whole zebra.'}`)];
const tin = (x, fill, up = 1) => `<g transform="translate(${x} 492) scale(${up})"><path d="M-30-52h60V0h-60z" fill="#c3ccd6"/><path d="M-30-40h60v24h-60z" fill="${fill}"/><ellipse cy="-52" rx="30" ry="8" fill="${fill}"/><path d="M-30-50q30-52 60 0" fill="none" stroke="#8a95a3" stroke-width="4"/></g>`;
const zebra = (id) => `<clipPath id="${id}"><path d="${BODY}"/></clipPath><path d="${FAR}" fill="#d9d2c6"/><path class="at-z__tail" d="M-262-282q-46 30-40 112" fill="none" stroke="#fffaf0" stroke-width="15" stroke-linecap="round"/><path d="M-314-176q12-22 24 0l2 40q-14 14-28 0z" fill="#2b2622" class="at-z__tuft"/><path d="${BODY}" fill="#fffaf0"/><g clip-path="url(#${id})" fill="none" stroke="#2b2622" stroke-width="27" stroke-linecap="round">${STRIPES.map((d, i) => `<g class="at-z__s"><path pathLength="1" d="${d}"/>${LEGS.filter(([k]) => k === i).map(([, p]) => `<path pathLength="1" d="${p}" stroke-width="13"/>`).join('')}</g>`).join('')}<path d="M104-14h60M-210-14h64" stroke-width="22" stroke-linecap="butt"/><path d="M314-372l44 52" stroke-width="46"/></g><path d="M214-470Q150-420 118-352" fill="none" stroke="#2b2622" stroke-width="20" stroke-linecap="round" stroke-dasharray="1 25"/><g class="at-z__eye"><circle cx="272" cy="-420" r="9" fill="#2b2622"/><circle cx="275" cy="-423" r="3" fill="#fff"/></g>`;
const M = arms('maya');
export const html = `<div class="at-z" style="--h:${H}"><svg viewBox="-1000 0 2000 ${H}" aria-hidden="true"><path d="M-1000 0h2000v470h-2000z" class="at-z__wall"/><path d="M-1000 470h2000v90h-2000z" class="at-z__floor"/>
    <path d="M-880 176h340M540 176h340" stroke="#a9683a" stroke-width="12"/><g transform="translate(0 -316)">${tin(-830, '#e0523f', 0.9)}${tin(-740, '#f4b942', 0.9)}${tin(-650, '#3f9b8f', 0.9)}${tin(610, '#5a6fd0', 0.9)}${tin(700, '#e98fb0', 0.9)}${tin(800, '#2b2622', 0.9)}</g>
    <path d="M-420 492L-330 476H390L460 492V510H-420z" class="at-z__sheet"/><ellipse cy="494" rx="330" ry="14" fill="#000" opacity=".1"/>
    <g transform="translate(-640 514) scale(.86)"><g class="at-z__next">${zebra('at-z-b').replace(/<g class="at-z__s">.*?<\/g>/g, '')}</g></g>
    <g class="at-z__me" transform="translate(20 494)">${zebra('at-z-a')}</g>
    ${tin(-318, '#2b2622')}<g class="at-z__you" transform="translate(-400 516)">${figure('maya')}</g><path class="at-z__pole" stroke="#a9683a" stroke-width="9" stroke-linecap="round"/><g class="at-z__brush"><path d="M-17-16h34v-20q-17-9-34 0z" fill="#2b2622"/><path d="M-17-18h34v15h-34z" fill="#c3ccd6"/></g><path class="at-z__arm" fill="none" stroke="${M.sleeve}" stroke-width="${M.w}" stroke-linecap="round"/><circle class="at-z__hand" r="9" fill="${M.hand}"/></svg>
  <p class="at-z__q" aria-hidden="true">I feel a draught.</p></div><div class="at-z__do"><button type="button" class="at-go">Paint the next stripe</button>${sayHTML(SAY, 0, 'at-say')}</div>`;

/** Seconds: the five go on at once, then it is your turn; if nobody presses, one more follows now and then. */
const FIRST = 0.35, EACH = 0.3, PAINT = 0.55;
export function mount(host) {
  const el = host.querySelector('.at-z'), all = (s) => [...el.querySelectorAll(s)], q = (s) => el.querySelector(s), marks = all('.at-z__me .at-z__s'), brush = q('.at-z__brush'), you = q('.at-z__you'), arm_ = q('.at-z__arm'), pole = q('.at-z__pole'), palm = q('.at-z__hand'), me = q('.at-z__me'), eye = q('.at-z__me .at-z__eye'), next = q('.at-z__next'), tails = all('.at-z__tail'), quote = q('.at-z__q'), go = host.querySelector('.at-go'), text = host.querySelector('.at-say span'), n = (v) => v.toFixed(1);
  const lines = marks.map((g) => g.firstElementChild), long = () => lines.map((p) => p.getTotalLength()); let len, t = STILL ? 9 : 0, had = STILL ? HAD : 0, k = STILL ? 1 : 0, wait = 0, pressed = false, whole = 0, scene;
  const show = (i, v) => { for (const p of marks[i].children) { p.style.strokeDasharray = 1; p.style.strokeDashoffset = String(1 - v); p.style.opacity = v > 0.01 ? 1 : 0; } };
  const reset = () => { t = FIRST - 0.1; had = 0; k = 0; wait = 0; whole = 0; pressed = false; marks.forEach((_, i) => show(i, 0)); };
  /** The next stripe, by somebody's hand. */
  const paint = () => { if (had < HAD || had >= STRIPES.length || k > 0) return false; k = 0.001; wait = 0; return true; };
  go.onclick = () => { text.setAttribute('aria-live', 'polite'); pressed = true; if (STILL) { if (had >= STRIPES.length) { had = HAD; marks.forEach((_, i) => show(i, i < HAD ? 1 : 0)); } else { show(had, 1); had += 1; } speak(text, SAY[had === HAD ? 1 : had - HAD + 1]); scene.redraw(); return; } if (whole) { reset(); return; } if (had < HAD) { for (let i = 0; i < HAD; i++) show(i, 1); had = HAD; k = 0; } paint(); };
  function frame(now, dt) {
    len ??= long(); if (!STILL) t += dt;
    if (had < HAD && t > FIRST) { k += dt / EACH; show(had, clamp(k)); if (k >= 1) { had += 1; k = 0; } }
    else if (had >= HAD && k > 0 && had < STRIPES.length) { k += dt / PAINT; show(had, ease(k)); if (k >= 1) { had += 1; k = 0; wait = 0; if (had === STRIPES.length) whole = 0.01; } }
    else if (had >= HAD && !whole) { wait += dt; if (wait > (pressed ? 9 : 1.5)) paint(); }
    if (whole) { whole += dt; if (whole > 5) reset(); }
    speak(text, SAY[had < HAD ? 0 : had === HAD && k === 0 ? 1 : Math.min(had - HAD + (k > 0 ? 2 : 1), SAY.length - 1)]); const label = whole ? 'Start over' : 'Paint the next stripe'; if (go.textContent !== label) go.textContent = label;
    // Where the brush is: on the stripe that is being painted, else in its hand.
    const at = had < STRIPES.length && (k > 0 || had < HAD) ? had : -1, own = had >= HAD, p = at < 0 ? null : lines[at].getPointAtLength(len[at] * clamp(own ? ease(k) : k)), sway = Math.sin(now * 1.6), hop = whole && whole < 1.2 ? Math.abs(Math.sin(whole * 8)) * 26 * (1 - whole / 1.2) : 0;
    // She stands in front of the stripe and paints with a brush on a pole. The first five need nobody: there the brush goes by itself.
    const want = p && own ? 20 + p.x - 62 : own && had > HAD && had < STRIPES.length ? lines[had].getPointAtLength(0).x - 42 : -400; you.at_ = STILL ? -400 : (you.at_ ?? -400) + (want - (you.at_ ?? -400)) * (1 - Math.exp(-dt * 11)); const yx = you.at_, yy = 516 - (Math.abs(want - yx) > 3 ? Math.abs(Math.sin(now * 13)) * 7 : 0), bx = p ? 20 + p.x : yx + 74, by = p ? 494 + p.y + 20 : yy - 236 + sway * 5, hx = p && !own ? bx + 6 : yx + 66, hy = p && !own ? by + 96 : Math.max(by + 60, yy - 158);
    you.setAttribute('transform', `translate(${n(yx)} ${n(yy)})`); const held = own || !p; brush.setAttribute('transform', `translate(${n(bx)} ${n(by)})`); pole.setAttribute('d', `M${n(bx)} ${n(by)}L${n(held ? hx + (hx - bx) * 0.3 : hx)} ${n(held ? hy + 34 : hy)}`); const gx = held ? hx : yx + 40, gy = held ? hy : yy - 62; arm_.setAttribute('d', arm(yx + M.dx, yy + M.dy, gx, gy, M.long, 1)); palm.setAttribute('cx', n(gx)); palm.setAttribute('cy', n(gy));
    me.setAttribute('transform', `translate(20 ${n(494 - hop)}) rotate(${n(whole ? sway * 0.6 : 0)})`); eye.setAttribute('transform', `translate(${whole ? 3 : own ? -5 : 0} 0)`); next.setAttribute('transform', `rotate(${n(sway * 0.5)})`); tails.forEach((g, i) => { const r = `rotate(${n(Math.sin(now * (whole ? 9 : 2.4) + i * 2) * 9)} -262 -282)`; g.setAttribute('transform', r); g.nextElementSibling.setAttribute('transform', r); });
    const q1 = whole ? 'Ah. Much better.' : 'I feel a draught.'; if (quote.textContent !== q1) quote.textContent = q1; quote.classList.toggle('is-on', whole ? whole > 0.3 : own && had < STRIPES.length - 1);
  }
  marks.forEach((_, i) => show(i, i < had ? 1 : 0)); scene = timeline({ el, frame }); return scene;
}
