// The buttons of a screen as the bell panel of a block of flats. Each bell with a name on it brings somebody to the window; one has none, and whoever opens says
// "Button". Your agent rings by name, and so does somebody who has the screen read out to them.
import { STILL, press, set, timeline } from '../scene.js';
import { LOAF, figure, keys, limbs, line, n, reach, rest, round, says, stage, tell } from './parts.js';

const H = 650, F = 616, AX = 196, PX = 26, PY = 378;
const WHO = [
  ['Sourdough', 'Sourdough. Four twenty.', `<g transform="translate(0 34) scale(.95)">${LOAF}</g>`],
  ['Favourites', 'Favourites. Seven of them!', '<path d="M0 34C-60-8-34-44 0-16 34-44 60-8 0 34z" fill="#d8574b"/>'],
  ['Search', 'Search here. Looking for…?', '<circle cx="-8" cy="-8" r="25" fill="#cfe8f2" stroke="#4f7fd6" stroke-width="11"/><path d="M12 14l24 24" stroke="#4f7fd6" stroke-width="14" stroke-linecap="round"/>'],
  ['Basket', 'Basket. Two items in it.', '<path d="M-26-8q26-54 52 0" fill="none" stroke="#a5683a" stroke-width="8"/><path d="M-44-10h88l-12 46h-64z" fill="#c98343"/><path d="M-38 6h76M-34 20h68" stroke="#a5683a" stroke-width="5"/>'],
  ['Opening times', 'Opening times. From seven.', '<circle r="36" fill="#fff" stroke="#2f8f83" stroke-width="9"/><path d="M0-20V0l14 10" fill="none" stroke="#2f8f83" stroke-width="7" stroke-linecap="round"/>'],
  ['', 'Button.', '<path d="M-42-28h84v56h-84z" fill="#8d6bd1"/><path d="M-42-16h84v12h-84z" fill="#3b2a66"/><path d="M-32 10h28" stroke="#fff" stroke-width="6" stroke-linecap="round"/>'],
];
const spot = (i) => [[-232, 0, 232][i % 3], i < 3 ? 74 : 232], bell = (i) => [PX + (i % 2 ? 52 : -52), PY + 52 + Math.floor(i / 2) * 52];
const BRICKS = Array.from({ length: 46 }, (_, i) => `<path d="M${-990 + ((i * 397) % 1960)} ${14 + ((i * 53) % 34) * 17}h46v11h-46z"/>`).join('');
const side = (x, y, i) => `<g transform="translate(${x} ${y})"><path d="M-66-56h132v112h-132z" fill="${i % 3 ? 'var(--night)' : 'var(--lit)'}"/>${i % 4 === 1 ? '<path d="M-18 56v-26h36v26zM0 30q-30-34-8-58M0 30q32-30 12-56" fill="#4f9a5f" stroke="#4f9a5f" stroke-width="8"/>' : i % 4 === 3 ? '<path d="M-26 56q-6-50 20-52l-6-14 14 9 14-9-2 18q14 10 8 48z" fill="#3a3440"/>' : ''}<path d="M-66-56h132v112h-132zM0-56v112" fill="none" stroke="var(--frame)" stroke-width="9"/><path d="M-80 56h160v13h-160z" fill="var(--sill)"/></g>`;

const say = (i) => `<b>“${WHO[i][0]}.”</b> Your agent presses it by its name, not by guessing at a spot in the picture.`, NONE = '<b>“Button.” Which button? “Button.”</b> Your agent can’t tell what it does. Nor can anybody who has the screen read out.', NAMED = '<b>“Pay. Eight forty.”</b> One word added to the app, and everybody finds the button.';
export const html = `<div class="sb">${stage('sb__s', H, `<path d="M-1000 0h2000v${F - 20}h-2000z" fill="var(--wall)"/><g fill="var(--brick)">${BRICKS}</g><path d="M-1000 ${F - 20}h2000v${H - F + 20}h-2000z" fill="var(--street)"/><path d="M-1000 ${F - 20}h2000v9h-2000z" fill="var(--sill)"/>
    ${[-900, -700, -500, 500, 700, 900].flatMap((x, i) => [side(x, 74, i * 3), side(x, 232, i * 3 + 1), side(x, 420, i * 3 + 2)]).join('')}
    ${WHO.map(([, , art], i) => `<g class="sb-w" transform="translate(${spot(i).join(' ')})"><path d="M-70-58h140v116h-140z" fill="var(--night)"/><path class="sb-lit" d="M-70-58h140v116h-140z" fill="#ffe3a6"/><g class="sb-who">${art}</g><path d="M-70-58h140v116h-140z" fill="none" stroke="var(--frame)" stroke-width="10"/><path d="M-84 58h168v14h-168z" fill="var(--sill)"/></g>`).join('')}
    <path d="M-330 ${F - 20}v-232h176v232z" fill="var(--frame)"/><path d="M-316 ${F - 20}v-218h148v218z" fill="var(--door)"/><path d="M-298 ${F - 220}h112v90h-112z" fill="var(--lit)"/><circle cx="-186" cy="${F - 112}" r="8" fill="#e8c55c"/><path d="M-346 ${F - 20}h208v14h-208z" fill="var(--sill)"/>
    <path d="${round(PX - 118, PY - 14, 236, 206, 16)}" fill="#5c6470"/><path d="${round(PX - 110, PY - 6, 220, 190, 11)}" fill="#c4ccd6"/><g stroke="#5c6470" stroke-width="5" stroke-linecap="round"><path d="M${PX - 34} ${PY + 6}h68M${PX - 34} ${PY + 16}h68"/></g>
    ${WHO.map(([name], i) => { const [x, y] = bell(i); return `<g class="sb-b" transform="translate(${x} ${y})"><path d="${round(-48, -18, 74, 32, 4)}" fill="#fff7ea"/><path d="${name ? `M-41-6h${Math.min(56, name.length * 6)}M-41 4h${Math.min(38, name.length * 4)}` : ''}" stroke="#3b2416" stroke-width="5" stroke-linecap="round" class="${name ? '' : 'sb-new'}"/><circle cx="38" cy="-2" r="10" fill="#7c8591"/><circle class="sb-dot" cx="38" cy="-2" r="10" fill="#e5594d"/></g>`; }).join('')}
    <g transform="translate(${AX} ${F})">${figure('claude')}</g>${limbs('claude', AX, F, 'sb-a')}`, WHO.map(([, text], i) => says(text, spot(i)[0] - (i % 3 === 2 ? -96 : 60), i < 3 ? 200 : 172, i % 3 === 2 ? 'si-r' : '')).join(''))}
  ${keys('The bells', [...WHO.map(([name]) => name || 'No name'), 'Give it one'], 3)}${line([say(3), ...[0, 1, 2, 4].map(say), NONE, NAMED])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sb'), qs = [...el.querySelectorAll('.si-q')], text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')], lit = [...el.querySelectorAll('.sb-w')], dots = [...el.querySelectorAll('.sb-b')], plate = el.querySelector('.sb-new'), ha = [...el.querySelector('.sb-a').children], bells = ks.slice(0, 6), give = ks[6];
  let on = 3, since = STILL ? 9 : 0, held = false, named = false, turn = 0, scene; const ORDER = [3, 0, 5, 'name', 2];
  const ring = (i) => { on = i; since = STILL ? 9 : 0; press(bells, i); tell(text, i < 5 ? say(i) : named ? NAMED : NONE, held); scene?.redraw(); };
  const name = (v) => { named = v; set(ks[5], v ? 'Pay' : 'No name'); set(qs[5], v ? 'Pay. Eight forty.' : 'Button.'); plate.setAttribute('d', v ? 'M-41-2h34' : ''); give.disabled = v; };
  bells.forEach((key, i) => { key.onclick = () => { held = true; ring(i); }; }); give.onclick = () => { held = true; name(true); if (document.activeElement === give) ks[5].focus(); ring(5); }; give.removeAttribute('aria-pressed');
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (on === 5 ? 3.8 : 2.8)) { const next = ORDER[++turn % 5]; if (next === 'name') { name(true); ring(5); } else { if (next === 3 && named) name(false); ring(next); } }
    const [bx, by] = bell(on), [rx, ry] = rest('claude', AX, F, 1); reach(ha[0], 'claude', AX, F, -1, STILL || since < 1 ? bx + 44 : AX - 62, STILL || since < 1 ? by : F - 96, 1); reach(ha[1], 'claude', AX, F, 1, rx, ry);
    dots.forEach((d, i) => d.toggleAttribute('data-on', i === on && (STILL || since < 1.4))); lit.forEach((w, i) => { const v = i === on && since > 0.45; w.toggleAttribute('data-on', v); w.querySelector('.sb-who').setAttribute('transform', `translate(0 ${n(v && !STILL ? Math.sin(t * 5) * 3 : 0)})`); }); qs.forEach((q, i) => q.toggleAttribute('data-on', i === on && since > 0.6));
  } });
  ring(3);
}
