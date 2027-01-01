// Three moments in the app, at the app's size and built like it: a goal in a session on the phone, the limits before a long run, and the path
// an experiment leaves behind. Example shop: Rye & Co.
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { composer, icon, mark, say, you } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { keys, says } from './parts.js';

const TARGET = '<svg class="aui-i" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M12 2.5V7M12 17v4.5M2.5 12H7M17 12h4.5"/></svg>';

// 1. The goal, in one sentence. ---------------------------------------------------------------------------------------------------------------
const TESTS = 48, FIRST = 31, MODES = [
  { key: 'Start right away', ask: 'Keep going until all checkout tests pass.', tell: 'I’m on it. I go on until all of this is true.' },
  { key: 'Save it for later', ask: 'Keep going until all checkout tests pass. Don’t start yet.', tell: 'Saved as this session’s goal. Nothing runs until you press “Start now”.' },
];
const cell = (i, n) => (i < n ? 'ok' : hash(i, 7) < 0.55 ? 'no' : '');
const rows = (n, on) => [
  ['Every checkout test passes', `${n} of ${TESTS}`, n === TESTS ? 'ok' : on ? 'run' : ''], ['No test is skipped or made easier', on ? 'Looked at after every change' : 'Will be looked at every time', on ? 'ok' : ''], ['Payments still work', n === TESTS ? 'Paid with a test card' : 'Not known yet', n === TESTS ? 'ok' : 'wait'],
];
const goal = (n, m) => `<ol class="gx-t">${Array.from({ length: TESTS }, (_, i) => `<li data-s="${cell(i, n)}"></li>`).join('')}</ol><ul class="gx-c">${rows(n, !m).map(([t, s, k]) => `<li data-s="${k}"><i></i><b>${t}</b><small>${s}</small></li>`).join('')}</ul>`;
export const phone = {
  html: `<div class="gx gx-phone"><div class="gx-phone__d">${deviceHTML(screenOf('session-view-phone'), `<div class="aui gx-app"><div class="gx-app__h"><i>${icon('chevR', 18)}</i>${mark('claude', 20)}<p><b>Checkout tests</b><small>shop · studio-mac</small></p></div><div class="gx-app__b"><div class="gx-ask ed-reserve">${you(MODES[0].ask)}${reserveHTML(MODES.map((m) => you(m.ask)), 'div')}</div><div class="gx-tell ed-reserve">${say(MODES[0].tell)}${reserveHTML(MODES.map((m) => say(m.tell)), 'div')}</div><div class="gx-goal">${goal(42, 0)}<button type="button" class="gx-start" hidden>Start now</button></div></div>${composer({ placeholder: 'Reply to Claude…', chips: [{ g: 'm:claude', label: '' }, { g: 'shield', label: '' }] }).replace('<span class="aui-comp__send', `<span class="aui-comp__chip" data-hot>${TARGET}</span><span class="aui-comp__send`)}</div>`)}</div>
    <div class="gx-f">${keys('When the work starts', MODES.map((m) => m.key))}</div></div>`,
  mount(host) {
    const el = host.querySelector('.gx-phone'), box = el.querySelector('.gx-goal'), cells = [...box.querySelectorAll('.gx-t li')], lines = [...box.querySelectorAll('.gx-c li')], start = box.querySelector('.gx-start'), buttons = [...el.querySelectorAll('.gx-keys button')], ask = el.querySelector('.gx-ask .aui-you p'), tell = el.querySelector('.gx-tell .aui-say');
    let mode = 0, from = 0, last = -1, held = false;
    const show = (n, on) => { const key = n + (on ? 100 : 0); if (key === last) return; last = key; cells.forEach((c, i) => { c.dataset.s = on || i < FIRST ? cell(i, n) : cell(i, FIRST); }); rows(n, on).forEach(([, s, k], i) => { lines[i].dataset.s = k; set(lines[i].lastElementChild, s); }); };
    const go = (m) => { mode = m; from = clock.t; press(buttons, m); set(ask, MODES[m].ask); set(tell, MODES[m].tell); start.hidden = m !== 1; show(m || !STILL ? FIRST : 42, !m); };
    const clock = timeline({ el, still: 0, frame(t) { if (STILL) { show(mode ? FIRST : 42, !mode); return; } const u = t - from; if (mode) { show(FIRST, false); if (!held && u > 6) go(0); return; } const n = FIRST + Math.floor(clamp((u + 0.1) / 3.4) * (TESTS - FIRST) + 0.01); show(n, true); if (!held && u > 8) go(1); } });
    buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); }; }); start.onclick = () => { held = true; go(0); buttons[0].focus({ preventScroll: true }); };
  },
};

// 2. How far. Whichever of the three limits comes first is the one that counts. -----------------------------------------------------------------
const COST = 0.55, MINUTES = 23, MOST = 24;
const LIMITS = [
  { name: 'Tries', min: 3, max: MOST, at: 12, show: (v) => `At most ${v}`, tries: (v) => v }, { name: 'Money', min: 2, max: 14, at: 6, show: (v) => `Up to €${v}`, tries: (v) => Math.floor(v / COST) }, { name: 'Time', min: 1, max: 9, at: 9, show: (v) => `Until ${String((22 + v) % 24).padStart(2, '0')}:00`, tries: (v) => Math.floor((v * 60) / MINUTES) },
];
const first = (vals) => { const n = LIMITS.map((l, i) => l.tries(vals[i])), low = Math.min(...n); return [low, n.indexOf(low)]; };
const verdict = ([n, i]) => `<b>${LIMITS[i].name} ${LIMITS[i].name === 'Tries' ? 'stop' : 'stops'} it first,</b> after ${n} ${n === 1 ? 'try' : 'tries'}. The best one so far stays.`;
const START = LIMITS.map((l) => l.at);
export const limits = {
  html: `<div class="gx gx-limits"><div class="aui gx-card"><p class="gx-card__t">Get the order page under <b>2</b> seconds</p><p class="gx-card__s">That’s good enough, and then it may stop. Aim for: as fast as you can.</p>
    <ol class="gx-row" aria-hidden="true">${Array.from({ length: MOST }, (_, i) => `<li${i < first(START)[0] ? ' data-on' : ''}></li>`).join('')}</ol>
    ${LIMITS.map((l, i) => `<label data-n="${i}"${first(START)[1] === i ? ' data-first' : ''}><b>${l.name}</b><input type="range" min="${l.min}" max="${l.max}" value="${l.at}"><output>${l.show(l.at)}</output></label>`).join('')}</div>${says(verdict(first(START)), [verdict([12, 0]), verdict([12, 1])])}</div>`,
  mount(host) {
    const el = host.querySelector('.gx-limits'), dots = [...el.querySelectorAll('.gx-row li')], rowsOf = [...el.querySelectorAll('label')], inputs = rowsOf.map((r) => r.querySelector('input')), text = el.querySelector('.gx-say span');
    const read = () => { const vals = inputs.map((x) => +x.value), f = first(vals); dots.forEach((d, i) => { d.toggleAttribute('data-on', i < f[0]); }); rowsOf.forEach((r, i) => { r.toggleAttribute('data-first', i === f[1]); set(r.querySelector('output'), LIMITS[i].show(vals[i])); }); text.innerHTML = verdict(f); };
    inputs.forEach((x) => { x.oninput = () => { held = true; read(); }; }); read();
    // Until you take one yourself, the money goes down and up again: another limit comes first, and the best one stays.
    let held = STILL, money = inputs[1], at = +money.value; money.step = 1; timeline({ el, len: 9, still: 0, frame(t) { if (held) return; const v = Math.round(t < 1.6 ? at - (at - 2) * clamp(t / 1.3) : t < 4.2 ? 2 : t < 6 ? 2 + 10 * clamp((t - 4.2) / 1.5) : 12 - (12 - at) * clamp((t - 8) / 0.9)); if (+money.value !== v) { money.value = v; read(); } } });
  },
};

// 3. The path in the morning. Up is better; every step that helped carries what it brought, and what didn't help stands under it. ----------------
const STEPS = [
  { name: 'Before', s: 3.4, told: '<b>Before: 3.4 seconds.</b> The page was opened five times, the way a customer on a phone does. The middle one counts.' },
  { name: 'Smaller pictures', s: 2.8, told: '<b>Smaller pictures, 0.6 s faster.</b> They were three times wider than any phone.' },
  { name: 'The map loads later', s: 2.3, told: '<b>The map loads later, 0.5 s faster.</b> Nobody sees it before they scroll.' },
  { name: 'Two fonts, not five', s: 2, told: '<b>Two fonts instead of five, 0.3 s faster.</b> Three of them were used for one word each.' },
  { name: 'Ask for prices once', s: 1.8, told: '<b>Prices are asked for once, 0.2 s faster.</b> It was once for every loaf.' },
];
const FELL = [
  { name: 'No stock check', why: 'Broke something', bad: true, told: '<b>No stock check: 1.6 seconds, and it doesn’t count.</b> People could order bread that was sold out.' },
  { name: 'Reviews first', why: 'Slower', told: '<b>Reviews first: 3.1 seconds.</b> Slower, because the pictures had to wait.' },
  { name: 'A lighter menu', why: 'Too close to tell', told: '<b>A lighter menu: 2.3, 2.2, 2.4 …</b> The same page differs as much by itself. That is no difference.' },
  { name: 'Keep prices for a day', why: 'Broke something', bad: true, told: '<b>Prices kept for a day: 1.4 seconds, and it doesn’t count.</b> Yesterday’s prices were on the page.' },
  { name: 'One big file', why: 'Didn’t build', told: '<b>One big file: no number.</b> The build failed, so there was nothing to measure.' },
];
const high = (s) => (3.4 - s) / 1.6;
export const path = {
  html: `<div class="gx gx-path"><div class="aui gx-win"><p class="gx-win__c">Experiments ${icon('chevR', 13)} <b>Faster order page</b></p><p class="gx-win__t">1.8 instead of 3.4 seconds. <span>Nine tries, four of them helped.</span></p>
    <div class="gx-way"><span class="gx-way__l" style="--at: ${high(2)}">Good enough: under 2 s</span>${STEPS.map((x, i) => `<button type="button" aria-pressed="${i === 4}" style="--h: ${high(x.s).toFixed(3)}; --i: ${i}"><b>${i ? `−${(STEPS[i - 1].s - x.s).toFixed(1)} s` : '3.4 s'}</b><span>${x.name}</span>${i ? `<small>${x.s.toFixed(1)} s</small>` : ''}</button>`).join('')}</div>
    <div class="gx-fell"><p>Didn’t help</p>${FELL.map((x) => `<button type="button" aria-pressed="false"${x.bad ? ' data-bad' : ''}><i></i><b>${x.name}</b><small>${x.why}</small></button>`).join('')}</div></div>${says(STEPS[4].told, [...STEPS, ...FELL].map((x) => x.told))}</div>`,
  mount(host) {
    const el = host.querySelector('.gx-path'), buttons = [...el.querySelectorAll('button')], all = [...STEPS, ...FELL], text = el.querySelector('.gx-say span');
    buttons.forEach((b, i) => { b.onclick = () => { press(buttons, i); text.innerHTML = all[i].told; }; });
    if (!STILL) { el.toggleAttribute('data-wait', true); new IntersectionObserver((es, io) => { if (es.at(-1).isIntersecting) { io.disconnect(); el.removeAttribute('data-wait'); } }, { threshold: 0.35 }).observe(el); }
  },
};
