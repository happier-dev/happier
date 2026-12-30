// "Harvest now, decrypt later", as every big sister knows it. Leo is four and can't read. He copies what Ida writes, stroke by stroke, and
// keeps it in a shoebox. He turns seven, and then he can read all of it. Unless it is written in the signs that only Ida and Tom share.
// The copy is recorded data, learning to read is a computer that doesn't exist yet. Nobody knows the day, so never name a year here, and never
// say that the signs can't be learned: the last line says what we know.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { arm } from '../../home/scenes/crew/parts.js';
import { person } from '../teams/people.js';
import { balloon, keys, line, put, range, show, speak, stage, tell } from './parts.js';

const IDA = { hair: 'long', tint: 4, skin: 0, cloth: '#e0607e' }, LEO = { hair: 'swoop', tint: 4, skin: 0, cloth: '#4f93d6' };
/** Somebody without arms, feet on 0,0 and 236 tall. */
const body = (who) => `<g transform="translate(-60 -236)">${person(who, { full: true }).replace(/^<svg[^>]*>|<\/svg>$/g, '').replace(/<path d="M31 106c-7[^>]*><circle cx="26"[^>]*>/, '').replace(/<path d="M90 106c7[^>]*><circle cx="95"[^>]*>/, '')}</g>`;
/** The letter in the alphabet, and in their signs: I, a heart, Tom. Each part is one stroke of the crayon. */
const LETTERS = ['M-92-30v44M-104-30h24M-104 14h24', 'M-34 14c-22-16-34-28-26-40 7-10 20-8 26 4 6-12 19-14 26-4 8 12-4 24-26 40z', 'M14-30h34M31-30v44', 'M66-8a13 13 0 1 0 .1 0z', 'M92 14v-26M92-4c4-10 18-10 18 2v16M110-2c4-10 18-10 18 2v14'];
const SIGNS = ['M-88-34l8 17 18 2-13 13 3 18-16-9-16 9 3-18-13-13 18-2z', 'M-24-8c14-18 38-18 50 0-12 18-36 18-50 0zM-24-8l-15-13v26z', 'M60-6c0-38 64-38 64 0zM92-6v17q0 9 10 8M92-35v-6'];
const strokes = (list, hue) => list.map((d) => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/>`).join('');
const sheet = (hue, turn) => `<g transform="rotate(${turn})"><rect x="-150" y="-66" width="300" height="118" rx="6" fill="#fffdf6"/><path d="M-130 30h260M-130-44h260" stroke="#dfe6ef" stroke-width="2"/><g class="se-bro__w">${strokes(LETTERS, hue)}</g><g class="se-bro__w">${strokes(SIGNS, hue)}</g></g>`;
const DIGIT = { 4: 'M10-30L-14 8h32M8-8v32', 5: 'M14-28h-24l-3 22c24-10 32 6 26 18c-6 12-22 12-30 4', 6: 'M10-28c-22 8-28 28-22 40c6 14 28 12 28-4c0-16-20-18-28-4', 7: 'M-16-28h32L-4 24' };

export const html = `<div class="se se-bro">${stage(500, `<path d="M-3000 430h6000v90h-6000z" class="se-bro__fl"/><g class="se-bro__st">${range(15, (i) => `<path d="M${-1180 + i * 168} 0v430"/>`)}</g>
  <ellipse cx="190" cy="452" rx="330" ry="30" class="se-bro__ru"/>
  <g transform="translate(-760 0)"><rect x="-120" y="70" width="240" height="190" rx="10" class="se-bro__fr"/><rect x="-106" y="84" width="212" height="162" class="se-bro__sk"/><path d="M0 84v162M-106 165h212" class="se-bro__cr"/><circle cx="54" cy="122" r="17" fill="#ffe9a8"/></g>
  <g transform="translate(780 432)"><path d="M-190-122h380v82h-380z" class="se-bro__be"/><path d="M-206-190v190M206-150v150" class="se-bro__po"/><path d="M-196-134q70-44 140-8q130-20 250 8v44h-390z" fill="#f2b53a"/><path d="M-150-130q40-34 90-6l-8 14h-74z" fill="#fffdf6"/></g>
  <g class="se-bro__ida">${body(IDA)}<path class="se-bro__a" fill="none" stroke="${IDA.cloth}" stroke-width="15" stroke-linecap="round"/><g class="se-bro__pe"><circle r="7.500" fill="#f3cfb3"/><path d="M4 2l-22 16" stroke="#2f3a52" stroke-width="6" stroke-linecap="round"/></g></g>
  <g transform="translate(-330 430)"><path d="M-150-112h350" stroke="#b9804c" stroke-width="18" stroke-linecap="round"/><path d="M-128-104v104M176-104v104" stroke="#96653a" stroke-width="15"/></g>
  <g class="se-bro__s1">${sheet('#3c55c4', -3)}</g>
  <g transform="translate(470 440)"><path d="M-64-52h128v56h-128z" fill="#c9704a"/><g class="se-bro__pi">${range(4, (i) => `<rect x="${-52 + i * 5}" y="${-66 - i * 9}" width="${100 - i * 6}" height="12" rx="2" fill="${i % 2 ? '#f4ecd8' : '#fffdf6'}"/>`)}</g><path d="M-70-56h140v18h-140z" fill="#dd8559"/><text class="se-bro__bx" y="-10">Secret!</text></g>
  <g class="se-bro__leo">${body(LEO)}<path class="se-bro__a" fill="none" stroke="${LEO.cloth}" stroke-width="15" stroke-linecap="round"/><g class="se-bro__pe"><circle r="7.500" fill="#f3cfb3"/><path d="M4 2l-20 14" stroke="#d8443a" stroke-width="9" stroke-linecap="round"/></g></g>
  <g class="se-bro__s2">${sheet('#d8443a', 3)}</g>
  <g class="se-bro__ba"><path class="se-bro__sg" d="M0 62q14 60-6 150" fill="none"/><path d="M0-60c40 0 54 28 48 58c-6 30-28 46-48 56c-20-10-42-26-48-56c-6-30 8-58 48-58z" fill="#f2b53a"/><path d="M-24-34q8-12 22-12" stroke="#fff3cf" stroke-width="7" stroke-linecap="round" fill="none"/><path class="se-bro__no" d="${DIGIT[4]}" fill="none" stroke="#5a3a06" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/></g>
  ${balloon('se-bro__b1', 'Leo! Go away!')}${balloon('se-bro__b2', 'Pretty drawing.')}`)}
  ${keys('How Ida writes', ['In ordinary letters', 'In signs only she and Tom know'])}${line(['<b>He can’t read, so he keeps it.</b> The box is patient.', '<b>He can read now.</b> And everything he kept is in the box.', '<b>He can read now, and it doesn’t help him.</b> It never was in letters.'])}</div>`;

const SAY = ['<b>He can’t read, so he keeps it.</b> The box is patient.', '<b>He can read now.</b> And everything he kept is in the box.', '<b>He can read now, and it doesn’t help him.</b> It never was in letters.'];
/** Seconds: the copy is done, then a birthday every so often until seven, he reads, and again. */
const COPY = 1.2, YEAR = 0.36, READS = COPY + YEAR * 3 + 0.35, END = READS + 4.4;
export function mount(host) {
  const el = host.querySelector('.se-bro'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], buttons = all('.se-keys button'), say = q('.se-say span'), ida = q('.se-bro__ida'), leo = q('.se-bro__leo'), arms = all('.se-bro__a'), pens = all('.se-bro__pe'), s1 = q('.se-bro__s1'), s2 = q('.se-bro__s2'), pile = [...q('.se-bro__pi').children], foil = q('.se-bro__ba'), number = q('.se-bro__no'), b1 = q('.se-bro__b1'), b2 = q('.se-bro__b2');
  const written = [s1, s2].map((s) => [...s.querySelectorAll('.se-bro__w')].map((g) => [...g.children]));
  let signs = false, held = false, began = -0.2, api;
  const write = (sheets, k) => sheets.forEach((g, i) => g.forEach((p, n) => { const v = i === +signs ? clamp(k * g.length - n) : 0; show(p, v > 0.01 ? 1 : 0); p.style.strokeDasharray = 1; p.style.strokeDashoffset = (1 - v).toFixed(3); }));
  const reach = (node, pen, x, y, turn) => { node.setAttribute('d', `${arm(-28, -130, -x, -78, 78, -1)}${arm(28, -130, x, y, 80, 1)}`); put(pen, x, y, turn); };
  function frame(now) {
    let t = STILL ? READS + 2 : now - began;
    if (!STILL && t > END) { began = now; t = 0; if (!held) signs = !signs; else held = false; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === +signs))); }
    const small = el.clientWidth < 820, copy = clamp((t + 0.15) / COPY), age = Math.min(7, 4 + Math.max(0, Math.floor((t - COPY) / YEAR) + (t > COPY ? 1 : 0))), year = clamp((t - COPY) / (YEAR * 3)), reads = t > READS, size = lerp(0.7, 1, ease(year)), left = small ? -112 : -330, right = small ? 128 : 210, out = STILL ? 1 : 1 - clamp((t - END + 0.25) / 0.25), wag = Math.sin(now * 13) * (copy < 1 && !STILL ? 1 : 0);
    put(ida, left - (small ? 78 : 108), 436); put(s1, left + (small ? 28 : 72), small ? 286 : 270, 0, small ? 0.58 : 0.82); write(written[0], clamp(copy * 1.25 + 0.2)); reach(arms[0], pens[0], 78 + wag * 5, -138 + wag * 3, 0);
    put(leo, right + (small ? 6 : 0), 452 - (reads && !signs && !STILL ? Math.abs(Math.sin(now * 7)) * 16 * clamp((READS + 1.6 - t) * 2) : 0), 0, size * (small ? 0.94 : 1));
    // While he copies the sheet is before him, later he holds up what he has kept.
    const up = ease((t - COPY) / 0.5); put(s2, right + (small ? 0 : 6), lerp(428, 452 - 78 * size, up), 0, (small ? 0.56 : 0.66) * lerp(1, 1.08, up)); write(written[1], copy); show(s2, out);
    reach(arms[1], pens[1], lerp(44, 78, up) + wag * 7, lerp(-52, -92, up) + wag * 4, 0); show(pens[1], 1 - up);
    pile.forEach((p, i) => show(p, copy >= 1 && age - 4 >= i ? 1 : 0));
    const pop = clamp((t - COPY) % YEAR / 0.2), hop = age > 4 && t < READS && !STILL ? 1 + (1 - pop) * 0.24 : 1; number.setAttribute('d', DIGIT[age]); put(foil, right + (small ? 66 : 150), (small ? 96 : 120) + Math.sin(now * 1.6) * 5, Math.sin(now * 1.2) * 3, hop * (small ? 0.72 : 1));
    speak(b2, !reads ? 'Pretty drawing.' : signs ? 'Star. Fish. Umbrella?' : 'IDA LOVES TOM!', small ? -0.5 : 0); put(b2, right + (small ? 0 : -6), 446 - 236 * size * (small ? 0.94 : 1), 0, small ? 0.95 : 1.1); show(b2, (t > 0.35 && t < COPY + 0.3) || reads ? out : 0);
    speak(b1, signs ? 'Good.' : 'LEO!'); put(b1, left - (small ? 78 : 108), 194); show(b1, t > READS + 0.9 ? out : 0);
    tell(say, SAY[!reads ? 0 : signs ? 2 : 1]);
  }
  api = timeline({ el, frame });
  buttons.forEach((b, i) => { b.onclick = () => { signs = i === 1; held = true; buttons.forEach((x, k) => x.setAttribute('aria-pressed', String(k === i))); began = api.t; api.redraw(); }; });
}
