// The lift beeps. Ten agents, a washing machine that spins, a piano, a statue and a full bath: everybody looks at everybody, who gets out? Nobody.
// The heavy things go by the two goods lifts next door, and the small one goes up as if nobody was in it. (Edits stay, test runs and builds go to
// other computers; what comes back is what they printed.) Every heavy thing can be sent away by hand.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { T, TEN, at, bot, keys, line, on, put, quote, say, stage } from './parts.js';

const FLOOR = 470, H = 620;
const tag = (x, y, t) => `<g transform="translate(${x} ${y})"><rect x="${-t.length * 4.4 - 10}" y="-13" width="${t.length * 8.8 + 20}" height="26" rx="8" fill="#17181d"/>${T(0, 5, t, { size: 14.5, fill: '#fff', font: "'JetBrains Mono', ui-monospace, monospace" })}</g>`;
/** The heavy things: name, width, where in the lift, on which goods lift and where on it, what it is called and how it looks (feet on y 0, middle x 0). */
const HEAVY = [
  { x: -146, side: -1, on: -62, w: 156, say: 'test:e2e', art: '<path d="M-70-66h140q-4 52-40 56h-60q-36-4-40-56z" fill="#fff"/><path d="M-70-66h140q-1 12-4 22h-132q-3-10-4-22z" fill="#dfe6ee"/><path d="M-62-66q14-9 30-2t32-1 32 1 30 2v5h-124z" fill="#7cc6e8"/><path d="M-76-72h152v9h-152z" fill="#cfd8e2"/><path d="M-46-10l-8 10h16l6-10zM46-10l8 10h-16l-6-10z" fill="#d6a23e"/><g class="lf-duck"><path d="M18-78q0-14 14-14 12 0 14 12 8-2 12-6-2 18-16 18H26q-8-2-8-10z" fill="#f7c948"/><circle cx="30" cy="-90" r="9" fill="#f7c948"/><path d="M22-90l-9 3 9 3z" fill="#e8743c"/><circle cx="28" cy="-92" r="1.800" fill="#1d1a22"/></g>', ty: -30 },
  { x: -34, side: 1, on: -74, w: 112, say: 'pnpm test', art: '<rect x="-52" y="-122" width="104" height="122" rx="9" fill="#f3f5f8"/><path d="M-52-96h104" stroke="#cdd5de" stroke-width="3"/><circle cx="34" cy="-109" r="6" fill="#d8483b"/><rect x="-42" y="-114" width="44" height="9" rx="4" fill="#cdd5de"/><circle cx="0" cy="-54" r="35" fill="#aeb9c6"/><circle cx="0" cy="-54" r="27" fill="#28344a"/><g class="lf-drum"><path d="M-23-44q10-22 22-8t22-6q-2 24-22 27-16-1-22-13z" fill="#e5794e"/><path d="M-18-66q14 10 24-2l8 10q-14 12-30 6z" fill="#7cc6e8"/></g>', ty: -14 },
  { x: 60, side: -1, on: 62, w: 92, say: 'tsc', art: '<path d="M-40 0h80v-46h-80z" fill="#cfc8ba"/><path d="M-46-54h92v10h-92zM-46-8h92v8h-92z" fill="#e2dccf"/><path d="M-32-54c0-22 14-26 22-30h20c8 4 22 8 22 30z" fill="#f4f0e6"/><path d="M-9-100h18v20h-18z" fill="#dcd6c8"/><path d="M-19-122c0-26 38-26 38 0v10c0 24-38 24-38 0z" fill="#f4f0e6"/><path d="M-21-120c-4-34 46-34 42 0-4-10-10-14-21-14s-17 4-21 14z" fill="#dcd6c8"/><path d="M-9-114h6M4-114h6M-1-112l-2 9h5M-6-96q6 3 12 0" fill="none" stroke="#a89f8c" stroke-width="2.600" stroke-linecap="round"/><path d="M-20-122q20-12 40 0" fill="none" stroke="#6f9a62" stroke-width="7" stroke-linecap="round" stroke-dasharray="7 5"/>', ty: -26 },
  { x: 154, side: 1, on: 58, w: 146, say: 'pnpm build', art: '<rect x="-68" y="-126" width="136" height="126" rx="6" fill="#2b2430"/><path d="M-68-126h136v14h-136z" fill="#453a4c"/><path d="M-60-104h120v30h-120z" fill="#372e3e"/><path d="M-74-66h148v18h-148z" fill="#f6f2e8"/><path d="M-62-66v12M-50-66v12M-26-66v12M-14-66v12M-2-66v12M22-66v12M34-66v12M58-66v12" stroke="#17141a" stroke-width="7"/><path d="M-74-48h148v8h-148z" fill="#453a4c"/><path d="M-66-40v40M66-40v40" stroke="#17141a" stroke-width="9"/>', ty: -20 },
];
/** Ten in a lift with all that: behind it, on the piano, on the washing machine, in the bath. And with nothing but themselves. */
const TIGHT = [[-206, -54], [-110, -98], [-166, -34], [-18, -122], [-62, -122], [18, -76], [74, -112], [206, -60], [134, -126], [184, -126]];
const LOOSE = TEN.map((_, i) => [(i - 4.5) * 43, i % 2 ? 0 : -13]);
const SAYS = ['<b>Too heavy.</b> Everybody looks at everybody.', '<b>Nobody had to get out.</b> The test runs did.'];

const cage = (s, name, sub) => `<g class="lf-cage" style="--s:${s}"><g class="lf-cage__b"><path d="M-164-20h328v${H + 40}h-328z" fill="var(--shaft)"/><path d="M-118-20v660M118-20v660" stroke="var(--rail)" stroke-width="7"/><g transform="translate(0 92)"><path d="M-164 26h328v26h-328z" fill="#e0a93c"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-160 + i * 38} 26h16l-14 26h-16z" fill="#2b2622"/>`).join('')}</g><path d="M-164-60h328v178h-328z" fill="var(--front)"/></g><g>${T(0, 62, name, { size: 24, fill: 'var(--sign)' })}${T(0, 88, sub, { size: 16, weight: 400, fill: 'var(--sign-2)' })}</g></g>`;
const room = (x, w, c, art) => `<g transform="translate(${x} 0)"><path d="M0-40h${w}v${H + 60}h-${w}z" fill="${c}"/>${art}</g>`;
const PLANT = (x) => `<g class="lf-plant" transform="translate(${x} ${FLOOR})"><path d="M-20-40h40l-6 40h-28z" fill="#c8794f"/><path d="M0-40Q-34-70-40-120q30 14 38 60 0-50 18-84 14 40-4 86 14-30 38-36-6 38-40 54z" fill="#4f8f5f"/></g>`;
const DOOR = (x, n) => `<g transform="translate(${x} ${FLOOR})"><path d="M-46-190h92v190h-92z" fill="var(--door)"/><path d="M-36-178h72v80h-72zM-36-86h72v74h-72z" fill="none" stroke="var(--door-2)" stroke-width="4"/><circle cx="32" cy="-88" r="5" fill="#e0a93c"/>${T(0, -206, n, { size: 17, fill: 'var(--sign)' })}</g>`;
const BACK = `<path d="M-1300-60h2600v700h-2600z" fill="var(--wall)"/><path d="M-1300 ${FLOOR - 96}h2600v96h-2600z" fill="var(--low)"/><path d="M-1300 ${FLOOR - 100}h2600v7h-2600z" fill="var(--rail)"/>
  ${PLANT(-326)}${PLANT(330)}${DOOR(-830, '31')}${DOOR(840, '34')}${PLANT(-960)}${PLANT(980)}${DOOR(-1110, '30')}${DOOR(1130, '35')}
  ${cage(-1, 'studio', 'goods lift')}${cage(1, 'build-1', 'goods lift')}
  <path d="M-262-40h524v${H + 60}h-524z" fill="var(--shaft)"/><path d="M-262-40h14v${H + 60}h-14zM248-40h14v${H + 60}h-14z" fill="#c79a45"/>
  <g transform="translate(0 122)"><path d="M-262-164h524v178h-524z" fill="var(--front)"/><path d="M-262 6h524v12h-524z" fill="#c79a45"/>${T(-196, -58, 'your laptop', { size: 24, at: 'start', fill: 'var(--sign)' })}${T(-196, -32, '10 agents, no pianos', { size: 16, at: 'start', weight: 400, fill: 'var(--sign-2)' })}
    <g transform="translate(142 -20)"><path d="M-56 0A56 56 0 0 1 28-48.500" fill="none" stroke="#4fa36f" stroke-width="13"/><path d="M28-48.500A56 56 0 0 1 56 0" fill="none" stroke="#d8483b" stroke-width="13"/><g class="lf-pin"><path d="M0 0V-46" stroke="var(--sign)" stroke-width="6" stroke-linecap="round"/></g><circle r="8" fill="var(--sign)"/></g><circle class="lf-lamp" cx="222" cy="-46" r="13"/></g>`;
const SLAB = `<path d="M-1300 ${FLOOR}h576v24h-576zM-396 ${FLOOR}h134v24h-134zM262 ${FLOOR}h134v24h-134zM724 ${FLOOR}h576v24h-576z" fill="var(--slab)"/><path d="M-1300 ${FLOOR + 24}h576v200h-576zM-396 ${FLOOR + 24}h134v200h-134zM262 ${FLOOR + 24}h134v200h-134zM724 ${FLOOR + 24}h576v200h-576z" fill="var(--under)"/>`;
const CABIN = `<svg viewBox="-244 -330 488 346" aria-hidden="true"><path d="M-8-330h16v24h-16z" fill="#c79a45"/><path class="lf-rope" d="M0-900V-320" stroke="#3a3f50" stroke-width="7"/><path d="M-240-306h480v320h-480z" fill="#8a5f3c"/><path d="M-226-292h452v292h-452z" fill="#f2dfb8"/><path d="M-226-292h452v14h-452z" fill="#fff6dc"/><path d="M-150-292V0M-75-292V0M0-292V0M75-292V0M150-292V0" stroke="#e2c995" stroke-width="3"/><path d="M-226-104h452v7h-452z" fill="#c79a45"/><path d="M-240 0h480v14h-480z" fill="#6b4529"/></svg>`;
const DECK = '<svg viewBox="-150 -14 300 34" aria-hidden="true"><path d="M-150-6h300v18h-300z" fill="#8f97a6"/><path d="M-150-6h300v5h-300z" fill="#c4cbd8"/></svg>';

export const html = `<div class="lf">${stage(H, BACK, `
    ${[-1, 1].map((s) => `<div class="lf__g" data-s="${s}">${put('lf__deck', s * 560, FLOOR + 14, 300, DECK)}</div>`).join('')}
    <div class="lf__c">${put('lf__cabin', 0, FLOOR + 14, 488, CABIN)}${TEN.map((id) => put('lf__a', 0, FLOOR, 66, bot(id))).join('')}</div>
    ${HEAVY.map((h, i) => `<button type="button" class="lf__h" data-i="${i}" aria-label="Send ${h.say} away"><svg viewBox="-80 -154 160 154" aria-hidden="true">${h.art}${tag(0, h.ty, h.say)}</svg></button>`).join('')}
    ${quote('lf__q', 172, 236, 'Beep.')}${quote('lf__q', -600, 330, 'No type errors')}${quote('lf__q', 520, 330, '142 passed')}`, SLAB)}
  ${keys('What goes in the small lift', ['Everything in one lift', 'Send the heavy things away'], 1)}${line(SAYS[1], SAYS)}</div>`;

/** When the first goes by itself, and how long after the next. */
const FIRST = 1.5, NEXT = 0.34, GO = 0.6;
export function mount(host) {
  const el = host.querySelector('.lf'), all = (s) => [...el.querySelectorAll(s)], cabin = el.querySelector('.lf__c'), folk = all('.lf__a'), things = all('.lf__h'), decks = all('.lf__g'), pin = el.querySelector('.lf-pin'), drum = el.querySelector('.lf-drum'), duck = el.querySelector('.lf-duck'), quotes = all('.lf__q'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span');
  let sent = HEAVY.map(() => (STILL ? -9 : null)), now = 0, wait = 0, done = STILL ? -9 : null, load = STILL ? 0 : 1, y = STILL ? 0 : 330, side = 560, small = 1; const ups = [0, 0], here = TIGHT.map((p) => [...p]);
  const measure = () => { const phone = innerWidth < 820; side = phone ? 352 : 560; small = phone ? 0.6 : 1; }; measure(); addEventListener('resize', () => { measure(); frame(now, 0); });
  const show = () => { const empty = sent.every((s) => s !== null); press(buttons, empty ? 1 : 0); say(text, SAYS[empty ? 1 : 0]); on(el, 'data-ok', empty); };
  const reset = (hold = 0) => { sent = sent.map(() => null); done = null; wait = now + FIRST + hold; y = STILL ? 26 : 330; ups.fill(0); show(); if (STILL) { load = 1; frame(0, 1); } };
  const send = (i, when = now) => { if (sent[i] !== null) return; sent[i] = STILL ? -9 : when; if (sent.every((s) => s !== null)) done = STILL ? -9 : Math.max(...sent) + GO; show(); if (STILL) { load = sent.filter((s) => s === null).length / 4; frame(0, 1); } };
  things.forEach((b, i) => { b.onclick = () => { wait = Infinity; send(i); }; });
  buttons[0].onclick = () => reset(4); buttons[1].onclick = () => { if (done !== null && !STILL) { reset(); wait = now; } HEAVY.forEach((_, i) => send(i, now + i * 0.16)); };
  function frame(t, dt) {
    now = t; if (!STILL && now > wait && sent.includes(null)) { const i = sent.indexOf(null); send(i); wait = now + NEXT; }
    const after = done === null ? -1 : now - done, left = STILL ? sent.filter((s) => s === null).length : sent.reduce((n, s) => n + (s === null || now < s ? 1 : 0), 0);
    load += (left / 4 - load) * (STILL ? 1 : 1 - Math.exp(-dt * 7)); if (!STILL && after > 3.1) { reset(); return; }
    const over = load > 0.12, beep = over && !STILL ? Math.sin(t * 26) * load : 0;
    // Too heavy: it hangs below the floor. Empty: up to the level, and then away.
    const goal = load * 30; y = STILL ? goal : after > 2.3 ? goal - ease((after - 2.3) / 1) * 640 : y + (goal - y) * (1 - Math.exp(-dt * 7)); at(cabin, `translateY(${(y + beep * 1.5).toFixed(1)}px)`);
    folk.forEach((a, i) => { const [gx, gy] = over && load > 0.6 ? TIGHT[i] : LOOSE[i], k = STILL ? 1 : 1 - Math.exp(-dt * 8); here[i][0] += (gx - here[i][0]) * k; here[i][1] += (gy - here[i][1]) * k; const nervous = load > 0.6 && !STILL; at(a, `translate(${here[i][0].toFixed(1)}px, ${(here[i][1] + (nervous && (i === 3 || i === 4) ? Math.sin(t * 40) * 2.4 : 0)).toFixed(1)}px) rotate(${(nervous ? Math.sin(t * 3.1 + i * 2.3) * 9 : Math.sin(t * 1.4 + i) * 2).toFixed(1)}deg)`); a.style.zIndex = here[i][1] > -10 ? 2 : 1; });
    [-1, 1].forEach((s, n) => { ups[n] = STILL ? 0 : after > 0.1 ? (-ease((after - 0.1 - n * 0.2) / 1) * 640) : 0; at(decks[n], `translate(${s * (side - 560)}px, ${ups[n].toFixed(1)}px)`); });
    HEAVY.forEach((h, i) => {
      const k = sent[i] === null ? 0 : clamp((now - sent[i]) / GO), e = ease(k), n = h.side < 0 ? 0 : 1, gone = after > 2.2 && !STILL, tx = h.side * side + h.on * small, scale = lerp(1, small, e);
      const spin = i === 1 && !STILL ? Math.sin(t * 46) * 2.2 : 0; at(things[i], `translate(${(lerp(h.x, tx, e) + spin).toFixed(1)}px, ${(lerp(y, 0, clamp(e * 3)) + (k >= 1 ? ups[n] : 0) - Math.sin(k * Math.PI) * 22).toFixed(1)}px) scale(${scale.toFixed(3)}) rotate(${(Math.sin(k * Math.PI) * h.side * 7).toFixed(1)}deg)`); on(things[i], 'data-gone', gone); things[i].disabled = sent[i] !== null; things[i].style.zIndex = k > 0 && k < 1 ? 7 : 4;
    });
    pin.style.transform = `rotate(${(lerp(-62, 66, load) + (over ? Math.sin(t * 31) * 5 * load : 0)).toFixed(1)}deg)`; drum.style.transform = `rotate(${(t * 420) % 360}deg)`; duck.style.transform = `translateY(${(Math.sin(t * 3) * 2).toFixed(1)}px)`;
    on(quotes[0], 'data-on', STILL ? left === 4 : load > 0.7 && t % 0.9 < 0.62); quotes.slice(1).forEach((q, i) => { on(q, 'data-on', STILL ? left === 0 : after > 0.9 + i * 0.25 && after < 3); });
  }
  show(); if (!STILL) reset(-0.5); frame(0, 0); timeline({ el, frame });
}
