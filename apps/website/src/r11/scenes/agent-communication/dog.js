// A question goes up the stairs. The dog came home with one of the helpers. What it is called and which collar suits it, the lead on the landing can say.
// "Can we keep him?" goes on up to the armchair.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, sign, stage, tell } from './parts.js';

const H = 690, FLOOR = [630, 470, 310], AT = [-400, 20, 424], DX = -270;
const ASKS = [
  { ask: 'What’s he called?', lead: 'Biscuit. As always.', by: 'lead', say: '<b>The lead settles it.</b> It knows how things are named around here, so you never hear about this one.' },
  { ask: 'Which collar?', lead: 'The red one. Look.', by: 'lead', say: '<b>The lead settles it.</b> It has seen the pictures you liked, and picks the one that goes with them.' },
  { ask: 'Can we keep him?', lead: 'That’s not for me to say.', by: 'you', you: 'Oh, all right.', say: '<b>This one is yours.</b> The lead passes it up, and your answer goes straight back down to the one who asked.' },
];
const DOG = `<g class="dg-dog"><path class="dg-tail" d="M-58-62q-34-14-38-48" fill="none" stroke="#b9854f" stroke-width="15" stroke-linecap="round"/><path d="M-50-20v18M-30-20v18M28-20v18M46-20v18" stroke="#a87440" stroke-width="15" stroke-linecap="round"/><path d="M-66-52c0-30 22-36 60-36s62 4 62 34-20 36-62 36-60-6-60-34z" fill="#c9945c"/><path d="M-30-88c10 20 34 24 50 6l-8-8z" fill="#f3dcbc"/><g class="dg-head"><path d="M26-98c0-26 18-38 40-38s40 14 40 36-10 34-30 36-50-4-50-34z" fill="#c9945c"/><path d="M72-96c18-6 40-2 42 12s-14 22-30 20-22-24-12-32z" fill="#f3dcbc"/><ellipse cx="108" cy="-92" rx="9" ry="7" fill="#2a1d18"/><path d="M34-128c-18 4-24 26-14 44 10 4 20-6 22-20z" fill="#8d5e34"/><circle cx="74" cy="-110" r="5.500" fill="#2a1d18"/><path class="dg-tongue" d="M88-68q2 18 12 16t6-18z" fill="#e2707a"/><path d="M50-134l-5-13M60-138l1-13M70-137l7-11" stroke="#c9945c" stroke-width="6" stroke-linecap="round"/></g><path class="dg-collar" d="M30-74q14 14 30 10" fill="none" stroke="#d8432f" stroke-width="11" stroke-linecap="round"/><circle class="dg-collar" cx="50" cy="-56" r="7" fill="#f4c542"/></g>`;
const stairs = (x0, y0, x1, y1) => { const k = 8, w = (x1 - x0) / k, h = (y0 - y1) / k; return `<path d="M${x0} ${y0}${Array.from({ length: k }, () => `v-${n(h)}h${n(w)}`).join('')}V${y0}z" fill="var(--step)"/><path d="M${x0} ${y0}${Array.from({ length: k }, () => `v-${n(h)}h${n(w)}`).join('')}" fill="none" stroke="var(--edge)" stroke-width="5"/><path d="M${x0 + 4} ${y0 - h - 92}L${x1 - 6} ${y1 - 92}" stroke="var(--rail)" stroke-width="10" stroke-linecap="round"/>${[0, 2, 4, 6, 7.6].map((i) => `<path d="M${n(x0 + i * w + 14)} ${n(y0 - (i + 1) * h)}v-${n(88 - (i % 1) * 10)}" stroke="var(--rail)" stroke-width="5"/>`).join('')}`; };
const frame = (x, y, w, h, art) => `<g transform="translate(${x} ${y})"><path d="M0 0h${w}v${h}h-${w}z" fill="var(--frame)"/><path d="M7 7h${w - 14}v${h - 14}h-${w - 14}z" fill="#f7ecd8"/>${art}</g>`;

export const html = `<div class="dg" data-by="you" data-q="2">${stage('dg__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--stripe)">${Array.from({ length: 17 }, (_, i) => `<path d="M${-560 + i * 100} 0h44v${H}h-44z"/>`).join('')}</g>
    <path d="M-1000 0h420v${FLOOR[0]}h-420z" fill="var(--sky)"/><path d="M-1000 ${FLOOR[0] - 90}q120-60 240-20t180-30v140h-420z" fill="var(--hedge)"/><circle cx="-820" cy="130" r="44" fill="var(--moon)"/><path d="M-580 0h26v${FLOOR[0]}h-26z" fill="var(--rail)"/><path d="M-1000 ${FLOOR[0]}h2000v${H - FLOOR[0]}h-2000z" fill="var(--floor)"/>
    ${stairs(-262, FLOOR[0], -70, FLOOR[1])}<path d="M-70 ${FLOOR[1]}h390v${FLOOR[0] - FLOOR[1]}h-390z" fill="var(--step)"/><path d="M-76 ${FLOOR[1]}h290v14h-290z" fill="var(--edge)"/>${stairs(150, FLOOR[1], 318, FLOOR[2])}<path d="M318 ${FLOOR[2]}h682v${FLOOR[0] - FLOOR[2]}h-682z" fill="var(--step)"/><path d="M312 ${FLOOR[2]}h688v14h-688z" fill="var(--edge)"/>
    ${frame(-196, 250, 78, 96, '<path d="M14 76q24-40 50 0z" fill="#7fb08a"/><circle cx="52" cy="30" r="9" fill="#e9a13b"/>')}${frame(640, 60, 110, 84, '<path d="M14 66h80l-20-34-16 18-14-24z" fill="#5f8fb8"/>')}${frame(812, 84, 74, 92, '<path d="M37 20q22 22 0 50q-22-28 0-50z" fill="#d86a56"/>')}<path d="M560 ${FLOOR[2] + 60}h170v170h-170z" fill="var(--sky)"/><path d="M640 ${FLOOR[2] + 60}h10v170h-10zM560 ${FLOOR[2] + 140}h170v10h-170z" fill="var(--frame)"/>
    <path d="M900 ${FLOOR[2]}v-150" stroke="var(--rail)" stroke-width="9"/><path d="M856 ${FLOOR[2] - 150}l18-60h52l18 60z" fill="#f4c542"/>
    <g transform="translate(${AT[2]} ${FLOOR[2]})"><path d="M-92-150q0-44 44-44h92q44 0 44 44v150h-180z" fill="var(--chair)"/><g transform="translate(0 28) scale(.94)">${figure('maya', { legs: false })}</g><path d="M-62-70h118v34h-118z" fill="var(--chair-2)"/><path d="M-104-96q0-20 22-20t22 20v96h-44zM52-96q0-20 22-20t22 20v96h-44z" fill="var(--chair-2)"/></g>
    ${shadow(AT[1], FLOOR[1] + 2, 54)}<g transform="translate(${AT[1]} ${FLOOR[1]})">${figure('claude')}</g>${limbs('claude', AT[1], FLOOR[1], 'dg-l')}
    ${shadow(AT[0], FLOOR[0] + 8, 54)}<g class="dg-h" transform="translate(${AT[0]} ${FLOOR[0] + 6})">${figure('codex')}</g>${limbs('codex', AT[0], FLOOR[0] + 6, 'dg-a')}${shadow(DX, FLOOR[0] + 14, 74)}<g transform="translate(${DX} ${FLOOR[0] + 14})">${DOG}</g>
    <g class="dg-note"><path d="M-40-26h80v52h-80z" fill="#fffaf0"/><path d="M-26-9h52M-26 4h52M-26 16h28" stroke="#c9b99c" stroke-width="5" stroke-linecap="round"/><circle cx="28" cy="-18" r="13" fill="#d8432f"/><path d="M24-22q1-5 5-4t2 6-3 4M28-11v.5" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none"/></g>`,
  `${ASKS.map((a) => says(a.ask, AT[0] - 26, FLOOR[0] - 172, 'dg-ask')).join('')}${ASKS.map((a) => says(a.lead, AT[1] - 26, FLOOR[1] - 178, 'dg-lead')).join('')}${says(ASKS[2].you, AT[2] + 30, FLOOR[2] - 206, 'dg-you ac-r')}`)}
  ${keys('What the helper asks', ['“What’s he called?”', '“Which collar?”', '“Can we keep him?”'], 2)}${line(ASKS.map((a) => a.say), 2)}</div>`;

export function mount(host) {
  const el = host.querySelector('.dg'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), note = el.querySelector('.dg-note'), dog = el.querySelector('.dg-dog'), tail = el.querySelector('.dg-tail'), head = el.querySelector('.dg-head'), me = el.querySelector('.dg-a'), lead = el.querySelector('.dg-l'), asks = g('.dg-ask'), leads = g('.dg-lead'), you = el.querySelector('.dg-you');
  let q = STILL ? 2 : 0, since = STILL ? 9 : 0.9, held = false, scene;
  const put = (i, by) => { q = i; since = STILL ? 9 : by ? 0.35 : 0; if (by) held = true; el.dataset.q = i; el.dataset.by = ASKS[i].by; press(ks, i); tell(text, ASKS[i].say, held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); });
  const A = [AT[0] - 74, FLOOR[0] - 112], B = [AT[1] - 62, FLOOR[1] - 92], C = [AT[1] + 62, FLOOR[1] - 92], D = [AT[2] - 92, FLOOR[2] - 128], way = (p, r, k) => [lerp(p[0], r[0], k), lerp(p[1], r[1], k) - Math.sin(k * Math.PI) * 70];
  put(q); if (!STILL) since = 0.9;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; const up = ASKS[q].by === 'you', long = up ? 6.4 : 4.2; if (!held && !STILL && since > long) put((q + 1) % 3);
    // Up to the lead, further up if it has to be, and all the way back in one go.
    const a = ease((since - 0.5) / 0.55), b = up ? ease((since - 2) / 0.6) : 0, back = up ? ease((since - 3.5) / 0.7) : ease((since - 1.9) / 0.5), top = up ? D : B; let p = b > 0 ? way(b < 0.02 ? B : C, D, b) : way(A, B, a); if (back > 0) p = way(top, A, back);
    move(note, `translate(${n(p[0])} ${n(p[1])}) rotate(${n(Math.sin(since * 9) * 5 * (a < 1 || (b > 0 && b < 1) || (back > 0 && back < 1) ? 1 : 0))}) scale(.86)`);
    const glad = back >= 1; on(el, 'data-glad', glad && q > 0); const wag = STILL ? 0.6 : Math.sin(t * (glad ? 19 : 9)), hop = glad && !STILL ? Math.abs(Math.sin(since * 8)) * (up ? 22 : 8) : 0;
    move(dog, `translate(0 ${n(-hop)}) scale(-1 1)`); move(tail, `rotate(${n(wag * (glad ? 24 : 12))} -58 -62)`); move(head, `rotate(${n(STILL ? -6 : Math.sin(t * 1.7) * 5 - (back > 0 ? 0 : 7))} 50 -90)`);
    const [l, r] = me.children, hold = a < 0.05 || back > 0.95, x = AT[0], f = FLOOR[0] + 6; reach(l, 'codex', x, f, -1, ...(hold ? [A[0] + 12, A[1] + 26] : [x - 40, f - 22])); reach(r, 'codex', x, f, 1, x + 56, f - 84 - (glad && !STILL ? Math.abs(Math.sin(since * 9)) * 8 : 0));
    const [m, o] = lead.children, have = a > 0.95 && b < 0.05 && !(back > 0.05 && !up), give = up && b > 0.02 && b < 0.4; reach(m, 'claude', AT[1], FLOOR[1], -1, ...(have ? [B[0] + 6, B[1] + 8] : [AT[1] - 40, FLOOR[1] - 24])); reach(o, 'claude', AT[1], FLOOR[1], 1, ...(give ? [C[0], C[1] - 6] : up && have ? [AT[1] + 54, FLOOR[1] - 120] : [AT[1] + 40, FLOOR[1] - 24]));
    asks.forEach((s, i) => on(s, 'data-on', i === q && (STILL || since > 0.05) && (up || since < 1.9 || STILL))); leads.forEach((s, i) => on(s, 'data-on', i === q && (STILL || (since > 1.05 && (!up || since < 3.4))))); on(you, 'data-on', up && (STILL || since > 2.7));
  } });
}
