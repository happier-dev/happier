// The whole company stands on each other's shoulders, people and agents, so that something gets from an idea at the bottom to the customer on
// her balcony. Everybody adds their part on the way up. She hangs it up, wants the next one a little different, and her note comes back down to
// where it began. Press a wish, and you are the customer.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { keys, robot, say, tell, wear } from './parts.js';

const W = 64, S = W / 120, GAP = 62, UP = 80, GROUND = 454, MID = -72;
const HAT = '<path d="M33 41c0-32 54-32 54 0z" fill="#f2b632"/><path d="M28 41h64" stroke="#d99a1c" stroke-width="6" stroke-linecap="round"/>';
const TIE = '<path d="M60 84l-6 7 3 5-5 26 8 9 8-9-5-26 3-5z" fill="#c8453a"/>';
const HEADSET = '<path d="M36 52c-4-40 52-40 48 0" fill="none" stroke="#1f1c1a" stroke-width="4.5"/><rect x="30" y="45" width="11" height="17" rx="5" fill="#1f1c1a"/><rect x="79" y="45" width="11" height="17" rx="5" fill="#1f1c1a"/><path d="M36 62c2 11 9 14 17 13" fill="none" stroke="#1f1c1a" stroke-width="3" stroke-linecap="round"/>';
const LAPTOP = '<path d="M36 104h48l4 32H32z" fill="#c9ced8"/><path d="M29 136h62v6H29z" fill="#8e95a3"/>';
const HORN = '<path d="M14 150l-22-14v34l22-10z" fill="#e8574a"/><path d="M-8 134v38" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M14 148v12" stroke="#a83a30" stroke-width="6"/>';
const CLIP = '<rect x="40" y="100" width="40" height="44" rx="4" fill="#b5793f"/><rect x="44" y="106" width="32" height="34" fill="#fff"/><path d="M52 114h18M52 123h18M52 132h12" stroke="#8e95a3" stroke-width="3"/><rect x="52" y="96" width="16" height="8" rx="3" fill="#8e95a3"/>';
const PENCIL = '<path d="M78 40l20-10" stroke="#f2b632" stroke-width="6" stroke-linecap="round"/><path d="M98 30l5-3" stroke="#25202b" stroke-width="4" stroke-linecap="round"/>';
const APRON = '<path d="M42 92h36l6 58H36z" fill="#fff"/><path d="M50 122h20" stroke="#c9ced8" stroke-width="3"/>';
const who = (id, on = '', arm) => { const p = typeof id === 'number' ? somebody(id) : id, make = (a) => wear(person(p, { full: true, ...(a ? { arm: a } : {}) }), on); return arm ? make() + make('up') : make(); };
const bot = (id, arm) => (arm ? robot(id) + robot(id, { up: true }) : robot(id));
/** The levels from the bottom up. The one that hands it on is marked with `true`. */
const LEVELS = [
  [who('jonas', TIE), bot('opencode'), who('sam', HEADSET, true), who('ben', LAPTOP), bot('cursor')],
  [who(3, HAT), who('maya', CLIP, true), bot('gemini'), who(12, APRON)],
  [bot('codex'), who('priya', PENCIL, true), who('alex', HORN)],
  [bot('claude', true), who(20, LAPTOP)],
  [bot('antigravity', true)],
];
const HANDS = [2, 1, 1, 0, 0], PARTS = ['An idea', 'A plan', 'A design', 'The code', 'Online'];
const place = (level, i) => ({ x: MID + (i - (LEVELS[level].length - 1) / 2) * GAP - W / 2, y: GROUND - W * 2 - level * UP });
const tower = LEVELS.map((row, level) => `<li class="en-to__l" data-l="${level}">${row.map((svg, i) => { const { x, y } = place(level, i); return `<i style="left:${x}px;top:${y}px"${i === HANDS[level] ? ' data-hand' : ''}>${svg}</i>`; }).join('')}</li>`).join('');

/** What she can ask for: [the button, what the note says, the colour, how large, extra]. */
const WISHES = [['Make it blue', 'Can it be blue?', '#5aa2f0', 1, ''], ['Make it bigger', 'A bit bigger, please?', '#f2b632', 1.42, ''], ['Add stars', 'One with stars?', '#b388eb', 1, 'stars'], ['Make it round', 'A round one, maybe?', '#ef6f5a', 1.06, 'round']];
const SAYS = WISHES.map(([, note]) => `<b>“${note}”</b> Her note goes back to where it all began, and everybody does their part again.`);
const star = '<path d="M0-5l1.6 3.4 3.7.5-2.7 2.6.7 3.7L0 3.4l-3.3 1.8.7-3.7-2.7-2.6 3.7-.5z" fill="#fff6c9"/>';
const body = (kind) => (kind === 'round' ? '<circle cx="22" cy="28" r="17"' : '<path d="M10 14h24l4 24-6 7H12l-6-7z"');
const lantern = ([, , hue, , kind]) => `<svg viewBox="0 0 44 56" aria-hidden="true"><path d="M22 0v10" stroke="#8b8175" stroke-width="2"/>${body(kind)} fill="${hue}"/><rect x="13" y="9" width="18" height="6" rx="2" fill="#3b3833"/><rect x="14" y="44" width="16" height="5" rx="2" fill="#3b3833"/><ellipse cx="22" cy="30" rx="8" ry="10" fill="#fff6d8"/>${kind === 'stars' ? `<g transform="translate(11 24)">${star}</g><g transform="translate(33 34)">${star}</g>` : ''}</svg>`;
/** The same thing after each pair of hands. */
const STAGES = [
  ([, , hue, , kind]) => `<svg viewBox="0 0 44 56" aria-hidden="true"><path d="M22 4c13 0 20 8 20 18s-8 17-19 17c-3 0-5 0-7-1l-10 8 3-13C4 30 2 26 2 21 2 11 10 4 22 4z" fill="#fff"/><g transform="translate(10 7) scale(.55)" stroke="${hue}" stroke-width="5">${body(kind)} fill="none"/></g></svg>`,
  () => '<svg viewBox="0 0 44 56" aria-hidden="true"><path d="M7 5h30v44H7z" fill="#fff"/><path d="M13 15l3 3 5-6M13 27l3 3 5-6" fill="none" stroke="#3f9b74" stroke-width="3" stroke-linecap="round"/><path d="M25 16h8M25 28h8M13 39h20" stroke="#aab0bb" stroke-width="3" stroke-linecap="round"/></svg>',
  ([, , hue, , kind]) => `<svg viewBox="0 0 44 56" aria-hidden="true"><path d="M2 4h40v48H2z" fill="#fff"/><path d="M6 10h32M6 20h32M6 30h32M6 40h32M14 6v44M30 6v44" stroke="#dfe6f2" stroke-width="1.5"/><g transform="translate(5 2) scale(.78)" stroke="#25202b" stroke-width="2">${body(kind)} fill="${hue}" fill-opacity=".45"/></g></svg>`,
  ([, , , , kind]) => `<svg viewBox="0 0 44 56" aria-hidden="true"><path d="M22 0v10" stroke="#8b8175" stroke-width="2"/>${body(kind)} fill="#6d7382"/><path d="M15 15v28M22 13v32M29 15v28" stroke="#c9ced8" stroke-width="2"/><rect x="13" y="9" width="18" height="6" rx="2" fill="#3b3833"/><rect x="14" y="44" width="16" height="5" rx="2" fill="#3b3833"/></svg>`,
  lantern,
];
const carried = WISHES.map((w, i) => `<i data-w="${i}">${STAGES.map((draw, n) => `<i data-n="${n}">${draw(w)}</i>`).join('')}</i>`).join('');

// A street of houses from edge to edge. Hers is the one with the balcony; the neighbours look out.
const HUES = ['a', 'b', 'c', 'd'], lit = (n) => (n * 7 + 3) % 5 < 2;
const house = (x, w, h, n) => { const cols = Math.floor((w - 24) / 48), left = x + (w - cols * 48 + 14) / 2; return `<g class="en-to__h en-to__h--${HUES[n % 4]}"><path d="M${x} ${GROUND}V${GROUND - h}h${w}V${GROUND}z"/><path class="roof" d="M${x - 7} ${GROUND - h}h${w + 14}v-12H${x - 7}z"/>${Array.from({ length: Math.floor((h - 60) / 74) * cols }, (_, i) => `<rect class="${lit(n * 5 + i) ? 'lit' : 'pane'}" x="${left + (i % cols) * 48}" y="${GROUND - h + 24 + Math.floor(i / cols) * 74}" width="34" height="46" rx="3"/>`).join('')}</g>`; };
const ROW = [[-1330, 190, 330], [-1132, 150, 262], [-974, 214, 366], [-752, 164, 290], [-580, 190, 346], [-382, 150, 252], [404, 170, 300], [582, 206, 362], [796, 156, 268], [960, 196, 340], [1164, 176, 294]];
const street = `<svg class="en-to__s" viewBox="-1330 -12 2660 496" aria-hidden="true">${ROW.map(([x, w, h], n) => house(x, w, h, n)).join('')}<g class="en-to__h en-to__h--w"><path d="M-228 ${GROUND}V4h346v${GROUND - 4}z"/><path class="roof" d="M-235 4h360v-12h-360z"/><rect class="lit" x="-206" y="44" width="38" height="52" rx="3"/><rect class="pane" x="-206" y="126" width="38" height="52" rx="3"/><rect class="pane" x="62" y="170" width="38" height="52" rx="3"/></g><g class="en-to__h en-to__h--e"><path d="M134 ${GROUND}V6h262v${GROUND - 6}z"/><path class="roof" d="M126 6h278V-8H126z"/><rect class="lit" x="232" y="70" width="76" height="128"/><path d="M270 70v128" stroke="#a9772a" stroke-width="3"/><rect class="pane" x="336" y="84" width="38" height="58" rx="3"/>${[158, 214, 270, 336].map((x, i) => `<rect class="${i % 3 ? 'pane' : 'lit'}" x="${x}" y="244" width="38" height="58" rx="3"/><rect class="${i % 2 ? 'lit' : 'pane'}" x="${x}" y="336" width="38" height="58" rx="3"/>`).join('')}</g><path d="M118 44h284" stroke="#8b8175" stroke-width="2.500" class="cord"/></svg>`.replace('2.500', '2.5');
const BALCONY = '<svg class="en-to__b" viewBox="0 0 250 84" aria-hidden="true"><path d="M0 70h250v14H0z" fill="#8a6a4c"/><path d="M4 14h242" stroke="#efe6d6" stroke-width="7" stroke-linecap="round"/><path d="M8 14v56M30 14v56M52 14v56M74 14v56M96 14v56M118 14v56M140 14v56M162 14v56M184 14v56M206 14v56M228 14v56M242 14v56" stroke="#efe6d6" stroke-width="4"/></svg>';
const NOTE = '<svg viewBox="0 0 40 26" aria-hidden="true"><path d="M0 9L40 0 18 26l-3-11z" fill="#fff"/><path d="M40 0L15 15" stroke="#b9bfca" stroke-width="1.5"/></svg>';

export const html = `<div class="en en-to"><div class="en-stage" style="--h:486"><div class="en-world">${street}<i class="en-to__g" aria-hidden="true"></i>
  <ol class="en-to__lamps" aria-hidden="true">${[0, 1, 2, 3].map((n) => `<li>${WISHES.map((w, i) => `<i data-w="${i}">${lantern(w)}</i>`).join('')}</li>`).join('')}</ol>
  <div class="en-to__c" aria-hidden="true">${wear(person({ hair: 'bun', tint: 5, skin: 4, cloth: '#c05f8a', extra: 'glasses' }, { full: true }), '')}${person({ hair: 'bun', tint: 5, skin: 4, cloth: '#c05f8a', extra: 'glasses' }, { full: true, arm: 'up' })}<p class="en-bub ed-reserve"><span>${WISHES[0][1]}</span>${WISHES.map(([, note]) => `<span class="ed-ghost">${note}</span>`).join('')}</p></div>${BALCONY}
  <ol class="en-to__t" aria-hidden="true">${tower}</ol><i class="en-to__a" aria-hidden="true"></i><i class="en-to__p" aria-hidden="true">${carried}</i><b class="en-to__n" aria-hidden="true">${PARTS[0]}</b><i class="en-to__m" aria-hidden="true">${NOTE}</i></div></div>
  ${keys('You are the customer', WISHES.map(([label]) => label))}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-to'), world = el.querySelector('.en-world'), q = (s) => el.querySelector(s), levels = [...el.querySelectorAll('.en-to__l')], hands = levels.map((l) => l.querySelector('[data-hand]')), lamps = [...el.querySelectorAll('.en-to__lamps li')], buttons = [...el.querySelectorAll('.en-keys button')];
  const thing = q('.en-to__p'), things = [...thing.children], tag = q('.en-to__n'), arm = q('.en-to__a'), note = q('.en-to__m'), her = q('.en-to__c'), ask = her.querySelector('.en-bub span'), told = q('.en-say span');
  // One round: her note comes down (0 to 1), five pairs of hands (1 to 3.6), across to the balcony (to 4.1), and up it goes.
  const DOWN = 1, STEP = 0.52, OVER = DOWN + STEP * 5, HUNG = OVER + 0.45, LEN = 5.4; let wish = 1, round = 0, start = -DOWN, now = 0, hung = -1;
  const hang = [3, 2, 0]; // what already hangs there when you arrive
  const draw = () => lamps.forEach((l, i) => { const w = hang[hang.length - 1 - i]; l.dataset.w = w ?? ''; [...l.children].forEach((x, k) => x.toggleAttribute('data-on', k === w)); });
  const be = (w, at) => { wish = w; round += 1; start = at; ask.textContent = WISHES[w][1]; press(buttons, w); tell(told, SAYS[w]); things.forEach((x, i) => x.toggleAttribute('data-on', i === w)); };
  const at = (level, sway) => { const { x, y } = place(level, HANDS[level]); return [x + 106 * S + sway(level), y + 58 * S - 14]; };
  const scene = timeline({ el, still: 0, frame(t) {
    now = t; const phone = innerWidth < 820; world.style.setProperty('--cam', `${phone ? -92 : 0}px`);
    if (!STILL && t - start > LEN) be((wish + 1) % WISHES.length, t);
    const u = STILL ? HUNG + 0.6 : t - start, sway = (l) => (STILL ? 0 : Math.sin(t * 1.7) * 1.5 * l ** 1.35);
    levels.forEach((l, i) => { l.style.transform = `translateX(${sway(i).toFixed(2)}px)`; });
    const k = clamp((u - DOWN) / STEP, 0, 4.999), level = Math.floor(k), f = ease((k - level - 0.45) / 0.55), moving = u >= DOWN && u < OVER;
    const [ax, ay] = at(level, sway), [bx, by] = at(Math.min(4, level + 1), sway), over = ease((u - OVER) / (HUNG - OVER));
    const end = [152, 78], x = u < OVER ? lerp(ax, bx, level < 4 ? f : 0) : lerp(ax, end[0], over), y = u < OVER ? lerp(ay, by, level < 4 ? f : 0) : lerp(ay, end[1], over);
    thing.style.transform = `translate(${(x - 22).toFixed(1)}px, ${(y - 28).toFixed(1)}px)`; thing.style.opacity = u > DOWN - 0.1 && u < HUNG ? 1 : 0;
    things.forEach((w, i) => { if (i === wish) [...w.children].forEach((s, n) => s.toggleAttribute('data-on', n === level)); });
    tag.style.opacity = moving ? 1 : 0; tag.style.transform = `translate(${(x + 26).toFixed(1)}px, ${(y - 16).toFixed(1)}px)`; if (moving && tag.textContent !== PARTS[level]) tag.textContent = PARTS[level];
    hands.forEach((h, i) => h.toggleAttribute('data-up', moving && (i === level || (i === level + 1 && f > 0.1)) || i === 4 && u >= OVER && u < HUNG + 0.3));
    // The last bit is too far for a hand. An agent has a longer one.
    const [hx, hy] = at(4, sway), reach = u < OVER ? 0 : u < HUNG ? over : 1 - ease((u - HUNG) / 0.35), dx = (end[0] - hx) * reach, dy = (end[1] - hy) * reach;
    arm.style.transform = `translate(${hx.toFixed(1)}px, ${(hy + 14).toFixed(1)}px) rotate(${Math.atan2(end[1] - hy, end[0] - hx).toFixed(3)}rad) scaleX(${(Math.hypot(dx, dy) / 100).toFixed(3)})`; arm.style.opacity = reach > 0.02 ? 1 : 0;
    if (u >= HUNG && hung !== round) { hung = round; hang.push(wish); if (hang.length > 4) hang.shift(); draw(); lamps[0].removeAttribute('data-fresh'); void lamps[0].offsetWidth; lamps[0].setAttribute('data-fresh', ''); }
    her.toggleAttribute('data-up', u > HUNG - 0.2 && u < HUNG + 0.9 || u < 0.25 && u > 0); her.toggleAttribute('data-asks', !STILL && u > -0.1 && u < DOWN + 0.5);
    const d = clamp(u / DOWN), n0 = at(0, sway); note.style.opacity = u > 0.02 && u < DOWN ? 1 : 0;
    note.style.transform = `translate(${lerp(150, n0[0] - 10, ease(d)).toFixed(1)}px, ${(lerp(90, n0[1] + 6, d * d) - Math.sin(d * Math.PI) * 34).toFixed(1)}px) rotate(${(150 + Math.sin(d * 9) * 14).toFixed(1)}deg)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { be(i, now); scene.redraw(); }; });
  things.forEach((x, i) => x.toggleAttribute('data-on', i === wish)); press(buttons, wish); tell(told, SAYS[wish]); ask.textContent = WISHES[wish][1]; draw(); scene.redraw();
}
