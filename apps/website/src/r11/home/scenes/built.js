// The gingerbread house and the picture on its box. The roof slides, the door stands on its head, and an agent with an icing bag looks at the box and
// puts one thing after the other right. Then it is like the picture, except for one: a jelly bear has moved in that isn't on the box. That is not for
// the agent to decide, so there are three answers. In front of the house the next ones are already waiting with their suitcases.
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, timeline } from '../../scenes/scene.js';

const drop = (x, y, r, c) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${x - r * 0.3}" cy="${y - r * 0.35}" r="${r * 0.28}" fill="#fff" opacity=".7"/>`;
/** A jelly bear, its feet at 0,0. */
const jelly = (c, d, o = '') => `<circle cx="-15" cy="-70" r="8" fill="${c}"/><circle cx="15" cy="-70" r="8" fill="${c}"/><path d="M-20-54c0-26 40-26 40 0 0 10-4 14-8 16 14 4 16 34 6 38h-14l-4-6-4 6h-14c-10-4-8-34 6-38-4-2-8-6-8-16z" fill="${c}"/><ellipse cx="0" cy="-20" rx="11" ry="12" fill="${d}" opacity=".55"/><path d="M-13-64q5-8 14-7" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".6"/><circle cx="-7" cy="-54" r="2.800" fill="#1d1a22"/><circle cx="7" cy="-54" r="2.800" fill="#1d1a22"/><path d="M-4-46q4 4 8 0" fill="none" stroke="#1d1a22" stroke-width="2.200" stroke-linecap="round"/>${o}`;
const cane = (x) => `<path d="M${x} 0v-62q0-20 18-20t18 20" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round"/><path d="M${x} 0v-62q0-20 18-20t18 20" fill="none" stroke="#d8343c" stroke-width="12" stroke-dasharray="10 13"/>`;
const icing = (w) => `<path d="M${-w} 0q${w / 8} 26 ${w / 4} 0 ${w / 8} 20 ${w / 4} 0 ${w / 8} 28 ${w / 4} 0 ${w / 8} 18 ${w / 4} 0 ${w / 8} 26 ${w / 4} 0 ${w / 8} 20 ${w / 4} 0 ${w / 8} 26 ${w / 4} 0 ${w / 8} 18 ${w / 4} 0v-12h${-2 * w}z" fill="#fffdf6"/>`;
/** The parts that can be wrong: where they belong, how wrong they are, and how they look. Order: as they are put right. */
const PARTS = [
  ['roof', 0, -172, 'translate(46 22) rotate(13)', `<path d="M-176 14L0-132 176 14l-18 20L0-98-158 34z" fill="#7a4120"/><g fill="#fffdf6"><path d="M-176 14L0-132 176 14l-8 9L0-116-168 23z"/><circle cx="-150" cy="22" r="12"/><circle cx="-112" cy="-8" r="13"/><circle cx="-74" cy="-40" r="12"/><circle cx="-37" cy="-70" r="13"/><circle cx="0" cy="-98" r="13"/><circle cx="37" cy="-70" r="12"/><circle cx="74" cy="-40" r="13"/><circle cx="112" cy="-8" r="12"/><circle cx="150" cy="22" r="13"/></g>${[[-128, 6, '#e2453a'], [-92, -24, '#3f9b58'], [-54, -56, '#f0b43c'], [54, -56, '#e2453a'], [92, -24, '#5b8fd6'], [128, 6, '#f0b43c']].map(([x, y, c]) => drop(x, y, 9, c)).join('')}`],
  ['door', 0, 0, 'translate(6 -4) rotate(180) translate(0 96)', '<path d="M-34 0v-62q0-34 34-34t34 34V0z" fill="#c4403a"/><path d="M-34 0v-62q0-34 34-34t34 34V0" fill="none" stroke="#fffdf6" stroke-width="7"/><circle cx="20" cy="-40" r="6" fill="#f0b43c"/><path d="M0-78l5 10 11 1-8 8 2 11-10-5-10 5 2-11-8-8 11-1z" fill="#fffdf6"/>'],
  ['left', -92, -92, 'translate(-6 26) rotate(-34)', `<path d="M-26-26h52v52h-52z" fill="#ffd97a"/><path d="M-26-26h52v52h-52zM0-26v52M-26 0h52" fill="none" stroke="#fffdf6" stroke-width="7"/>${drop(0, 40, 8, '#3f9b58')}`],
  ['right', 92, -92, 'translate(10 62) rotate(58)', `<path d="M-26-26h52v52h-52z" fill="#ffd97a"/><path d="M-26-26h52v52h-52zM0-26v52M-26 0h52" fill="none" stroke="#fffdf6" stroke-width="7"/>${drop(0, 40, 8, '#5b8fd6')}`],
  ['fence', 0, 0, '', `<g class="bui-c bui-c--1">${cane(-206)}</g><g class="bui-c bui-c--2">${cane(172)}</g>`],
];
const WALL = '<path d="M-142 0v-168L0-286l142 118V0z" fill="#b9713a"/><path d="M-142 0v-168L0-286l142 118V0" fill="none" stroke="#9a5828" stroke-width="5"/><g fill="#a5612e"><circle cx="-116" cy="-26" r="4"/><circle cx="58" cy="-30" r="4"/><circle cx="-54" cy="-150" r="4"/><circle cx="118" cy="-140" r="4"/><circle cx="60" cy="-168" r="4"/></g>';
const ATTIC = '<circle cx="0" cy="-196" r="33" fill="#5a2f16"/>', RIM = '<circle cx="0" cy="-196" r="33" fill="none" stroke="#fffdf6" stroke-width="8"/>', CHIMNEY = '<path d="M64-300h36v78H64z" fill="#8c4c24"/><path d="M58-308h48v16H58z" fill="#fffdf6"/>';
const TENANT = `<g class="bui-j">${jelly('#e2453a', '#ff8a7a', '<path d="M18-34q18-8 20-26" stroke="#e2453a" stroke-width="10" stroke-linecap="round"/>')}</g>`;
/** The house, in the window whoever lives there. */
const house = (clip, live) => `${CHIMNEY}${WALL}${ATTIC}<clipPath id="${clip}"><circle cx="0" cy="-196" r="31"/></clipPath><g clip-path="url(#${clip})">${TENANT}</g>${RIM}${PARTS.map(([id, x, y, , d], i) => (live ? `<g transform="translate(${x} ${y})"><g class="bui-p" data-p="${i}">${d}</g></g>` : `<g transform="translate(${x} ${y})">${d}</g>`)).join('')}`;
const BOX = `<svg viewBox="0 0 260 330" aria-hidden="true"><path d="M236 16l24-12v300l-24 14z" fill="#7d1f28"/><path d="M0 16h236v302H0z" fill="#b92f3a"/><path d="M14 74h208v202H14z" fill="#cfe6f2"/><path d="M14 236h208v40H14z" fill="#fff"/><g fill="#fff"><circle cx="40" cy="100" r="4"/><circle cx="196" cy="112" r="4"/><circle cx="70" cy="126" r="3"/><circle cx="180" cy="164" r="3"/><circle cx="34" cy="180" r="3"/></g><g transform="translate(118 250) scale(.5)">${house('bui-b')}</g><text x="118" y="54" text-anchor="middle" font-size="25" font-weight="700" fill="#fff" font-family="Georgia, serif">Gingerbread</text><text x="118" y="304" text-anchor="middle" font-size="15" fill="#ffd9d2" font-family="Inter, sans-serif">Serves one family</text></svg>`;
const CASE = '<g transform="translate(26 -2)"><rect x="-13" y="-26" width="34" height="26" rx="4" fill="#8a5f3c"/><path d="M-3-26v-7h14v7" fill="none" stroke="#5c3b22" stroke-width="4"/><path d="M-13-14h34" stroke="#5c3b22" stroke-width="3"/></g>';
const QUEUE = [['#f0b43c', '#ffe08a'], ['#4fae6a', '#a6e0b0'], ['#ee8a3a', '#ffc58a'], ['#b06fd0', '#dcb4ee'], ['#e2453a', '#ff8a7a'], ['#4f93d8', '#a9cdf2'], ['#f0b43c', '#ffe08a'], ['#4fae6a', '#a6e0b0']];
const sweets = (x) => `${drop(x, 14, 11, '#e2453a')}${drop(x + 30, 22, 9, '#f0b43c')}${drop(x + 58, 12, 10, '#5b8fd6')}`;
const TABLE = `<path d="M-1300-14h2600v110h-2600z" fill="var(--table)"/><path d="M-1300-14h2600v9h-2600z" fill="var(--edge-t)"/><path d="M-1300 40h2600M-1300 72h2600" stroke="var(--edge-t)" stroke-width="2" opacity=".5"/>${sweets(-930)}${sweets(-1180)}${sweets(900)}${sweets(-220)}<g transform="translate(-760 8)"><path d="M-120-12h240l-14 26h-212z" fill="#8f98a6"/>${[-84, -28, 28, 84].map((x) => `<g transform="translate(${x} -14) scale(.62)"><circle cy="-64" r="22" fill="#b9713a"/><path d="M-12-44h24l34 14-6 14-22-6 12 24H-30l12-24-22 6-6-14z" fill="#b9713a"/><circle cx="-7" cy="-68" r="3" fill="#fff"/><circle cx="7" cy="-68" r="3" fill="#fff"/><path d="M-8-56q8 7 16 0" fill="none" stroke="#fff" stroke-width="3"/></g>`).join('')}</g>`;
const BAG = '<g transform="translate(80 78) rotate(28)"><path d="M-14-34h32l-12 48h-8z" fill="#fffdf6" stroke="#d9cbb4" stroke-width="2"/><path d="M-14-34q16-14 32 0z" fill="#e8dcc6"/><path d="M-3 14h8l-2 10h-4z" fill="#8f98a6"/></g>';
const SAYS = { work: 'It looks at the box, and at the house. One thing after the&nbsp;other.', ask: '<b>One thing is left.</b> Somebody has moved in who isn’t on the&nbsp;box.', repair: '<b>Repaired.</b> It’s exactly the picture, and a little&nbsp;quieter.', fine: '<b>Then she stays.</b> Nobody will bring it up&nbsp;again.', change: '<b>Now she’s on the box, too.</b> Both say the same&nbsp;again.' };

export const html = ({ id, more }) => `${head({ id, more, h2: 'It looks like the picture<br>on the&nbsp;box.', p: 'You drew it, an agent built it. It holds the real thing up against your design and repairs what you would notice, before it calls&nbsp;you.' })}
  <div class="bui" data-s="ask"><div class="bui__s"><div class="bui__w"><svg class="bui__v" viewBox="-1300 -390 2600 480" aria-hidden="true">${TABLE}<g transform="translate(60 6)">${house('bui-h', true)}</g>${QUEUE.map(([c, d], i) => `<g transform="translate(${436 + i * 84} ${8 + (i % 2) * 8})"><g class="bui-q">${jelly(c, d, CASE)}</g></g>`).join('')}<g class="bui-out" transform="translate(150 10)">${jelly('#e2453a', '#ff8a7a', CASE)}</g></svg>
    <i class="bui__b">${BOX}</i><i class="bui__r">${robot('codex', { arm: BAG })}</i><b class="bui__n" aria-hidden="true">1</b></div></div>
    <p class="bui__t ed-reserve"><span aria-live="polite">${SAYS.ask}</span>${Object.values(SAYS).map((s) => `<span class="ed-ghost" aria-hidden="true">${s}</span>`).join('')}</p>
    <div class="bui__k"><button type="button" data-a="repair">Repair</button><button type="button" data-a="fine">It’s fine so</button><button type="button" data-a="change">Change the design</button></div></div>`;

/** Seconds: a repair, the question, an answer by itself, and until the roof slides again. */
const EACH = 0.62, FIRST = 0.5, ASK = FIRST + EACH * 5 + 0.2, AUTO = ASK + 3.6, END = AUTO + 4.2;
/** Where the agent stands for each part, and how high it hops. */
const AT = [[190, 250], [40, 0], [-70, 40], [170, 40], [-190, 0]];
export function mount(el) {
  const root = el.querySelector('.bui'), $ = (s) => root.querySelector(s), parts = [...root.querySelectorAll('.bui-p')], bot = $('.bui__r'), text = $('.bui__t > span'), buttons = [...root.querySelectorAll('.bui__k button')], queue = [...root.querySelectorAll('.bui-q')], tenant = $('.bui__v .bui-j'), onBox = $('.bui__b .bui-j'), out = $('.bui-out'), canes = [...root.querySelectorAll('.bui-p .bui-c')];
  let v = STILL ? ASK + 1 : 0, answer = '', turn = 0, left = 0, said = '';
  const reply = (a) => { answer = a; left = v; };
  buttons.forEach((b) => { b.onclick = () => { v = Math.max(v, ASK + 0.6); reply(b.dataset.a); v = left; if (STILL) { v = left + 3; draw(0); } }; });
  const slip = (k, k2) => 1 - ease(clamp((v - FIRST - k * EACH) / 0.34)) - (k2 ?? 0);
  function draw(t) {
    const step = Math.floor((v - FIRST) / EACH), busy = v < ASK - 0.2, since = answer ? v - left : 0;
    // at the start everything that was right slides out of place, and then it is put back
    const fall = STILL ? 0 : ease(clamp(v / 0.4));
    parts.forEach((p, i) => { const off = clamp(slip(i)) * fall; if (i === 4) { canes[0].setAttribute('transform', `rotate(${(-68 * off).toFixed(1)} -206 0)`); canes[1].setAttribute('transform', `rotate(${(74 * off).toFixed(1)} 172 0)`); return; } const [dx, dy, r] = [[46, 26, 13], [4, 0, 180], [-6, 26, -34], [10, 62, 58]][i], hop = Math.sin(clamp((v - FIRST - i * EACH) / 0.34) * Math.PI) * 18; p.setAttribute('transform', `translate(${(dx * off).toFixed(1)} ${(dy * off - hop - (i === 1 ? off * 48 : 0)).toFixed(1)}) rotate(${(r * off).toFixed(1)}${i === 1 ? '' : ''})${i === 1 ? ` translate(0 ${(off * 48).toFixed(1)})` : ''}`); });
    const k = Math.max(0, Math.min(4, step)), [x, y] = busy && v > FIRST - 0.2 ? AT[k] : [250, 0], prev = k ? AT[k - 1] : [250, 0], u = busy ? ease(clamp((v - FIRST - k * EACH + 0.18) / 0.3)) : ease(clamp((v - ASK + 0.2) / 0.4)), from = busy ? prev : AT[4]; bot.style.transform = `translate(${(from[0] + (x - from[0]) * u).toFixed(0)}px, ${(-(from[1] + (y - from[1]) * u) - Math.sin(u * Math.PI) * 26).toFixed(0)}px) rotate(${(busy ? Math.sin(t * 26) * 7 : Math.sin(t * 1.6) * 2).toFixed(1)}deg)`;
    // the tenant looks out of the attic
    const gone = answer === 'repair' ? ease(clamp(since / 0.3)) : 0, up = v < ASK - 0.1 ? 0 : ease(clamp((v - ASK + 0.1) / 0.35)) - gone; tenant.setAttribute('transform', `translate(${(Math.sin(t * 5) * 1.5).toFixed(1)} ${(-146 + 90 * (1 - up)).toFixed(1)}) rotate(${(Math.sin(t * 6) * 5).toFixed(1)})`); onBox.setAttribute('transform', `translate(0 ${(-146 + 90 * (1 - (answer === 'change' ? ease(clamp((since - 0.2) / 0.4)) : 0))).toFixed(1)})`);
    const walk = clamp((since - 0.25) / 2.6); out.style.opacity = answer === 'repair' && walk > 0 ? 1 : 0; out.setAttribute('transform', `translate(${(60 + walk * 260).toFixed(0)} ${(14 - Math.abs(Math.sin(t * 8)) * 7 * (walk < 1 ? 1 : 0)).toFixed(1)})`);
    queue.forEach((q, i) => q.setAttribute('transform', `translate(${(answer === 'repair' ? ease(clamp((since - 0.8) / 0.8)) * 26 : 0).toFixed(1)} ${(-Math.abs(Math.sin(t * (answer === 'fine' || answer === 'change' ? 7 : 1.7) + i * 0.8)) * (answer === 'fine' || answer === 'change' ? 16 : 4)).toFixed(1)})`));
    const s = v < ASK ? 'work' : answer || 'ask'; if (said !== s) { said = s; root.dataset.s = s; text.innerHTML = SAYS[s]; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.a === answer && s !== 'work'))); }
  }
  timeline({ el: root, frame(t, dt) {
    if (!STILL) { v += dt; if (!answer && v > AUTO) reply(['change', 'fine', 'repair'][turn++ % 3]); if (answer && v - left > END - AUTO && v > ASK) { v = 0; answer = ''; } } draw(t);
  } });
}
