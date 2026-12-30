// Everything one brand hands out, laid out on a table and seen from above. All of it is drawn from the same few values, so a new colour
// or another typeface reaches the bag, the cup, the phone and the web page in the same moment. The table takes the colour as well.
import { STILL, press, timeline } from '../scene.js';

const S = 'font-family="Inter, sans-serif"', MID = 'text-anchor="middle"';
const brand = (x, y, size, extra = '') => `<text class="fl-b" x="${x}" y="${y}" font-size="${size}" ${extra}>Northwind</text>`;
/** The mark: a star that points north. */
const star = (x, y, s, fill = 'var(--p)') => `<path d="M0-1 .2-.2 .72 0 .2 .2 0 .72-.2 .2-.72 0-.2-.2z" fill="${fill}" transform="translate(${x} ${y}) scale(${s})"/>`;
const cup = '<path d="M-27-14h48q-2 38-19 38h-12q-16 0-17-38z"/><path d="M20-9c19-4 21 22-6 22" fill="none" stroke-width="6"/>';
/** The things: width, height and drawing. --a and --b are the brand's colours, --p its paper, --i its ink, --r its corners. */
const THINGS = {
  tote: [230, 270, `<path d="M66 60C62-6 164-6 164 60" fill="none" stroke="var(--b)" stroke-width="12"/><path d="M18 56h194l10 196q0 12-12 12H20q-12 0-12-12z" fill="var(--p)"/><path d="M18 56h194l1 16H17z" fill="var(--i)" opacity=".08"/>${star(115, 142, 46, 'var(--a)')}${brand(115, 224, 26, `${MID} fill="var(--i)"`)}`],
  cards: [240, 170, `<g transform="rotate(-9 120 85)"><rect x="26" y="18" width="188" height="112" rx="var(--r)" fill="var(--b)"/>${star(120, 74, 30)}</g><g transform="translate(26 46)"><rect width="196" height="116" rx="var(--r)" fill="var(--p)"/>${brand(18, 38, 23, 'fill="var(--i)"')}<g ${S} font-size="11" fill="var(--i)" opacity=".75"><text x="18" y="82">Jonas, roaster</text><text x="18" y="98">4 Mill Lane</text></g>${star(168, 88, 17, 'var(--a)')}</g>`],
  tape: [150, 150, `<circle cx="75" cy="75" r="70" fill="var(--b)"/><circle cx="75" cy="75" r="34" fill="var(--g)"/><circle cx="75" cy="75" r="40" fill="none" stroke="#d9b98a" stroke-width="10"/>${[0, 60, 120, 180, 240, 300].map((r) => `<g transform="rotate(${r} 75 75)">${star(75, 18, 9)}</g>`).join('')}`],
  site: [440, 290, `<rect width="440" height="290" rx="14" fill="#20201f"/><path d="M12 24h416v254H12z" fill="var(--p)"/><path d="M12 24h416v254H12z" fill="var(--b)" opacity=".16"/>${brand(30, 50, 18, 'fill="var(--i)"')}<g ${S} font-size="10" fill="var(--i)"><text x="268" y="48">Coffee</text><text x="318" y="48">Journal</text></g><rect x="368" y="34" width="46" height="21" rx="var(--br)" fill="var(--i)"/><text x="391" y="48" ${S} font-size="9.5" ${MID} fill="var(--p)">Basket</text><g class="fl-b" fill="var(--i)" font-size="35"><text x="30" y="110">Coffee with</text><text x="30" y="146">the wind in it</text></g><rect x="30" y="168" width="124" height="32" rx="var(--br)" fill="var(--a)"/><text x="92" y="188" ${S} font-size="12" font-weight="600" ${MID} fill="var(--p)">Choose a roast</text><g transform="translate(362 140) scale(1.45)" fill="var(--a)" stroke="var(--a)">${cup}</g><g transform="translate(30 220)">${[0, 1, 2].map((i) => `<rect x="${i * 130}" width="120" height="44" rx="var(--r)" fill="var(--p)"/><circle cx="${i * 130 + 24}" cy="22" r="11" fill="var(${['--a', '--b', '--i'][i]})"/><rect x="${i * 130 + 44}" y="14" width="${[52, 44, 58][i]}" height="6" rx="3" fill="var(--i)"/><rect x="${i * 130 + 44}" y="26" width="30" height="5" rx="2.5" fill="var(--i)" opacity=".35"/>`).join('')}</g>`],
  lid: [130, 130, `<circle cx="65" cy="65" r="62" fill="var(--a)"/><circle cx="65" cy="65" r="50" fill="none" stroke="var(--p)" stroke-opacity=".35" stroke-width="4"/><rect x="50" y="24" width="30" height="8" rx="4" fill="var(--i)" opacity=".55"/>${star(65, 72, 26)}`],
  phone: [140, 290, `<rect width="140" height="290" rx="24" fill="#1c1c1b"/><rect x="6" y="6" width="128" height="278" rx="19" fill="var(--a)"/><rect x="48" y="14" width="44" height="12" rx="6" fill="#1c1c1b"/>${brand(20, 56, 16, 'fill="var(--p)"')}<g class="fl-b" font-size="27" fill="var(--p)"><text x="20" y="104">Ready</text><text x="20" y="132">at 8:10</text></g><path d="M6 168h128v97a19 19 0 0 1-19 19H25a19 19 0 0 1-19-19z" fill="var(--p)"/><g transform="translate(70 200) scale(.9)" fill="var(--b)" stroke="var(--b)">${cup}</g><rect x="20" y="238" width="100" height="30" rx="var(--br)" fill="var(--i)"/><text x="70" y="257" ${S} font-size="11" font-weight="600" ${MID} fill="var(--p)">I’m here</text>`],
  poster: [200, 268, `<rect width="200" height="268" fill="var(--b)"/><circle cx="124" cy="190" r="70" fill="var(--a)"/><g transform="translate(112 204) scale(1.7)" fill="var(--p)" stroke="var(--p)">${cup}</g><g class="fl-b" font-size="35" fill="var(--p)"><text x="16" y="48">Wake up</text><text x="16" y="84">slowly</text></g>${star(24, 246, 11)}`],
  tee: [260, 250, `<path d="M84 14q46 26 92 0l66 34-24 58-30-12v138q0 8-8 8H80q-8 0-8-8V94l-30 12-24-58z" fill="var(--p)"/><path d="M84 14q46 26 92 0-10 32-46 32T84 14z" fill="var(--i)" opacity=".14"/>${brand(130, 118, 18, `${MID} fill="var(--a)"`)}${star(130, 164, 22, 'var(--a)')}`],
  stamps: [230, 140, `<rect width="230" height="140" rx="var(--r)" fill="var(--p)"/>${brand(18, 34, 20, 'fill="var(--i)"')}${Array.from({ length: 10 }, (_, i) => `<circle cx="${31 + (i % 5) * 42}" cy="${70 + Math.floor(i / 5) * 40}" r="15" fill="${i < 7 ? 'var(--a)' : 'none'}" stroke="var(--a)" stroke-width="2"/>${i < 7 ? star(31 + (i % 5) * 42, 71 + Math.floor(i / 5) * 40, 9) : ''}`).join('')}`],
  bag: [186, 270, `<path d="M10 30h166l6 226q0 10-10 10H14q-10 0-10-10z" fill="var(--a)"/><path d="M10 6h166v30H10z" fill="var(--i)" opacity=".85"/><path d="M8 92h170l4 128H4z" fill="var(--p)"/>${star(93, 66, 15)}${brand(93, 134, 25, `${MID} fill="var(--i)"`)}<text x="93" y="158" ${S} font-size="12" ${MID} fill="var(--i)" opacity=".8">Spring roast, 250 g</text><path d="M42 186q12-14 25 0t25 0 25 0 26 0" fill="none" stroke="var(--a)" stroke-width="6" stroke-linecap="round"/>`],
  match: [150, 96, `<rect x="42" y="8" width="104" height="80" rx="3" fill="#e9d3ac"/>${[0, 1, 2, 3].map((i) => `<path d="M60 ${22 + i * 17}h70" stroke="#c9a56c" stroke-width="5"/><circle cx="133" cy="${22 + i * 17}" r="5.5" fill="var(--a)"/>`).join('')}<rect width="112" height="96" rx="4" fill="var(--b)"/>${star(56, 40, 24)}${brand(56, 82, 16, `${MID} fill="var(--p)"`)}`],
  badge: [120, 120, `<circle cx="60" cy="60" r="57" fill="var(--i)"/><circle cx="60" cy="60" r="46" fill="none" stroke="var(--p)" stroke-width="2"/><g transform="translate(62 58) scale(1.25)" fill="var(--p)" stroke="var(--p)">${cup}</g>`],
  mug: [170, 150, `<path d="M108 34c56-14 64 74-8 74" fill="none" stroke="var(--p)" stroke-width="16"/><path d="M12 10h108v98q0 34-34 34H46q-34 0-34-34z" fill="var(--p)"/><path d="M12 72h108v26H12z" fill="var(--a)"/>${star(66, 44, 18, 'var(--a)')}`],
  letter: [250, 164, `<rect width="250" height="164" rx="6" fill="var(--p)"/><path d="M0 6 125 96 250 6" fill="none" stroke="var(--i)" stroke-opacity=".18" stroke-width="3"/><circle cx="125" cy="92" r="26" fill="var(--a)"/>${star(125, 93, 15)}<text x="16" y="146" ${S} font-size="11" fill="var(--i)">For Priya, Harbour Street 9</text>`],
  box: [240, 170, `<rect width="240" height="170" rx="4" fill="#d9b98a"/><path d="M120 0v170" stroke="#b8935c" stroke-width="2"/><path d="M0 68h240v34H0z" fill="var(--a)"/>${[24, 72, 120, 168, 216].map((x) => star(x, 85, 11)).join('')}${brand(20, 146, 21, 'fill="#4a3216"')}`],
  cap: [220, 160, `<path d="M34 108C30 40 70 10 112 10s82 30 78 98z" fill="var(--a)"/><path d="M112 10v98M112 10C84 26 76 66 76 108M112 10c28 16 36 56 36 98" fill="none" stroke="var(--i)" stroke-opacity=".22" stroke-width="2.5"/><path d="M22 116q90-34 180 0 12 32-10 36-80-24-160 0-22-4-10-36z" fill="var(--b)"/><circle cx="112" cy="11" r="6" fill="var(--b)"/>${star(112, 66, 22)}`],
};
/** Where each thing lies: from the middle to the right, from the top, its width, its turn. */
const TABLE = [
  ['tote', -930, 24, 196, -7], ['cards', -704, 14, 204, 5], ['tape', -462, 40, 122, 0], ['site', -300, 8, 400, 0], ['lid', 132, 22, 112, 0], ['phone', 282, 6, 124, 6], ['poster', 446, 14, 170, -4], ['tee', 652, 18, 218, 5],
  ['stamps', -920, 312, 204, 5], ['bag', -676, 222, 164, -4], ['match', -474, 214, 128, 12], ['mug', -472, 340, 142, -6], ['badge', -298, 322, 104, 0], ['letter', -164, 304, 220, -3], ['box', 90, 292, 178, 4], ['lid', 298, 330, 104, 40], ['cap', 452, 294, 176, -7], ['bag', 678, 254, 158, 6],
];
/** Name, two colours, paper, ink, the table they lie on, and another table for the dark theme where the first colour makes a poor one. */
const LOOKS = [
  ['Terracotta', '#c8553d', '#e9a23b', '#fff4e6', '#2b1a14', '#e8a48f'], ['Forest', '#2f6b4f', '#e07b4c', '#f4f1e2', '#13281f', '#a9c9ad'], ['Harbor', '#2c5a8c', '#ef6f5e', '#f3f6fa', '#101f33', '#a6c4e2'],
  ['Sunflower', '#e9a800', '#3b3fa8', '#fffbea', '#26200c', '#fbdc7c', '#4a4fc4'], ['Berry', '#a92b66', '#3d9c8b', '#fff0f5', '#320c22', '#eda9c6'],
];
const FACES = [['Caprasimo', 'Caprasimo, Georgia, serif', 400], ['Instrument Serif', "'Instrument Serif', Georgia, serif", 400], ['Syne', 'Syne, sans-serif', 800]];
const button = (cls, on, name, style, text = '') => `<button type="button" class="${cls}" aria-pressed="${on}" aria-label="${name}" title="${name}" style="${style}">${text}</button>`;

export const html = `<div class="fl" style="--face:${FACES[0][1]};--a:${LOOKS[0][1]};--b:${LOOKS[0][2]};--p:${LOOKS[0][3]};--i:${LOOKS[0][4]};--g:${LOOKS[0][5]}">
  <div class="fl__t" aria-hidden="true">${TABLE.map(([id, x, y, w, turn], i) => `<svg class="fl__o" viewBox="0 0 ${THINGS[id][0]} ${THINGS[id][1]}" style="--x:${x};--y:${y};--w:${w};--t:${turn}deg;--n:${i % 9}">${THINGS[id][2]}</svg>`).join('')}</div>
  <div class="fl__k"><div role="group" aria-label="Colour">${LOOKS.map(([n, a], i) => button('fl__c', !i, n, `--c:${a}`)).join('')}</div>
    <div role="group" aria-label="Typeface">${FACES.map(([n, f, w], i) => button('fl__f', !i, n, `font-family:${f};font-weight:${w}`, 'Aa')).join('')}</div>
    <div role="group" aria-label="Light or dark">${['Light', 'Dark'].map((n, i) => button('fl__m', !i, n, '', n)).join('')}</div></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.fl'), $$ = (s) => [...el.querySelectorAll(s)], colours = $$('.fl__c'), faces = $$('.fl__f'), modes = $$('.fl__m');
  let used = false, step = 0, next = 0.3, colour = 0, dark = 0;
  /** Dark swaps ink and paper; everything drawn with them follows. */
  const paint = () => {
    const [, a, b, p, i, g] = LOOKS[colour], v = { a, b, p: dark ? i : p, i: dark ? p : i, g: dark ? `color-mix(in srgb, ${g} 45%, #14100e)` : g };
    Object.entries(v).forEach(([k, x]) => el.style.setProperty(`--${k}`, x)); host.style.setProperty('--table', v.g); host.style.setProperty('--deep', LOOKS[colour][6] || a); press(colours, colour); press(modes, dark);
  };
  const look = (i) => { colour = i; paint(); }, mode = (i) => { dark = i; paint(); };
  const face = (i) => { el.style.setProperty('--face', FACES[i][1]); el.style.setProperty('--weight', FACES[i][2]); press(faces, i); };
  const own = (list, act) => list.forEach((b, i) => { b.onclick = () => { used = true; act(i); }; });
  own(colours, look); own(faces, face); own(modes, mode);
  // By itself, until somebody chooses: a colour, another colour, a typeface.
  const PLAY = [() => look(2), () => look(3), () => face(1), () => look(1), () => face(2), () => look(4), () => face(0), () => look(0)];
  timeline({ el, frame(t) { if (used || STILL || t < next) return; PLAY[step++ % PLAY.length](); next = t + 2.1; } });
}
