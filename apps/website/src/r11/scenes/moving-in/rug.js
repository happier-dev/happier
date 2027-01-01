// Nobody packs. The living room rug takes off with everything on it, and Maya goes on drinking her tea: past the rooftops, down onto a new terrace, not a drop
// spilled. What stands on the rug is what comes along (chats, tools, sign-ins, colours), and you decide what else gets on.
import { figure } from './people.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { MARK, T, keys, line, n, on, put, quote, speak, stage } from './parts.js';

const H = 580, PAD = 500;
const cloud = (x, y, k) => `<path class="rg-c" transform="translate(${x} ${y}) scale(${k})" d="M-90 22a26 26 0 0 1 4-50 40 40 0 0 1 74-16 34 34 0 0 1 58 12 28 28 0 0 1 34 54z" fill="var(--cloud)"/>`;
const HOUSES = Array.from({ length: 16 }, (_, i) => { const x = -1300 + i * 170, h = 74 + ((i * 37) % 60), w = 130 + ((i * 53) % 40); return `<g transform="translate(${x} ${H})"><path d="M0 0v-${h}h${w}V0z" fill="var(--wall-${i % 3})"/><path d="M-10-${h}L${w / 2}-${h + 48} ${w + 10}-${h}z" fill="var(--roof)"/><path d="M${w - 34}-${h + 34}h16v28h-16z" fill="var(--roof)"/><path d="M24-${h - 22}h22v26H24zM${w - 48}-${h - 22}h22v26h-22z" fill="var(--pane)"/></g>`; }).join('');
/** The new place: a terrace with a rail, a plant and a doormat that knows who is coming. */
const TERRACE = `<path d="M-520 ${PAD}h1040v90h-1040z" fill="var(--deck)"/><path d="M-520 ${PAD}h1040v12h-1040z" fill="var(--deck-2)"/><path d="M-500 ${PAD - 84}H-300M300 ${PAD - 84}H500M-500 ${PAD}v-84M-450 ${PAD}v-84M-400 ${PAD}v-84M-350 ${PAD}v-84M-300 ${PAD}v-84M300 ${PAD}v-84M350 ${PAD}v-84M400 ${PAD}v-84M450 ${PAD}v-84M500 ${PAD}v-84" stroke="var(--rail)" stroke-width="7" stroke-linecap="round"/><g transform="translate(410 ${PAD - 190})"><path d="M-7 60h14v46H-7z" fill="var(--rail)"/><rect x="-74" y="-6" width="148" height="66" rx="12" fill="#1d1a17"/><g transform="translate(-44 27) scale(.4)">${MARK}</g>${T(14, 34, 'Home', { size: 24, fill: '#f7f3ea' })}</g>`;
const RUG = '<path d="M-330 0q165 26 330 0t330 0v16q-165 26-330 0t-330 0z" fill="#b8423a"/><path d="M-330 0q165 26 330 0t330 0v6q-165 26-330 0t-330 0z" fill="#d85a4c"/><path d="M-300 9q150 20 300-2t300-2" fill="none" stroke="#ffd98c" stroke-width="3" stroke-dasharray="14 10"/><path class="rg-f" d="M-332 2l-24 6M-332 9l-26 9M-332 16l-22 13M332 2l24 6M332 9l26 9M332 16l22 13" stroke="#ffd98c" stroke-width="5" stroke-linecap="round"/>';
const SOFA = '<path d="M-118-118q0-22 22-22H96q22 0 22 22v76h-236z" fill="#3f7f86"/><path d="M-136-88q0-16 16-16t16 16v40h208v-40q0-16 16-16t16 16v74h-272z" fill="#4f98a0"/><path d="M-104-48H104v22h-208z" fill="#5fb0b8"/><path d="M-118-14v14M118-14v14" stroke="#5d3a28" stroke-width="12"/>';
/** [its name, where it stands on the rug, its picture, what it says] */
const THINGS = [
  ['Your chats', -232, '<path d="M-44-64h88V0h-88z" fill="#c98f52"/><path d="M-44-64h88v12h-88z" fill="#e0ab6d"/><path d="M-34-64l8-34 56 12-6 22zM-20-64l22-42 44 24-12 18z" fill="#fffaf0"/><path d="M-20-84l34 8M4-86l26 14" stroke="#b9ab95" stroke-width="3"/>' + T(0, -20, 'Chats', { size: 19, fill: '#3a2414' }), '<b>Your chats.</b> By their own names, and you go on where they stopped.'],
  ['Your tools', 196, '<path d="M-42-46h84V0h-84z" fill="#d8443a"/><path d="M-42-46h84v14h-84z" fill="#b5342b"/><path d="M-18-46v-14h36v14" fill="none" stroke="#3a2a28" stroke-width="7"/><path d="M-8-40H8v12H-8z" fill="#ffd34d"/>' + T(0, -9, 'Tools', { size: 17, fill: '#fff' }), '<b>Your MCP servers and skills.</b> Found on your computers, added with one press.'],
  ['Your sign-ins', 284, '<path d="M-6-118H6V0H-6z" fill="#8a5a3a"/><path d="M-26 0h52v-8h-52z" fill="#6b4329"/><path d="M-34-112h68v52h-68z" fill="#e9d2ac"/><g fill="none" stroke="#c98a1c" stroke-width="5"><circle cx="-18" cy="-96" r="6"/><path d="M-18-90v22h8"/><circle cx="2" cy="-96" r="6"/><path d="M2-90v18h8"/><circle cx="21" cy="-96" r="6"/><path d="M21-90v22h8"/></g>', '<b>Your sign-ins and plans.</b> The ones you pay for already. No new key.'],
  ['Your colours', -132, '<path d="M-4-168l-30 168M4-168L34 0M0-150V0" stroke="#8a5a3a" stroke-width="7" stroke-linecap="round"/><path d="M-46-150h92v68h-92z" fill="#1a1b26"/><path d="M-34-136h38M-22-122h48M-22-108h28M-34-94h20" stroke-width="6" stroke-linecap="round" stroke="#7aa2f7"/><path d="M12-136h18M14-108h16" stroke-width="6" stroke-linecap="round" stroke="#bb9af7"/>', '<b>Your editor’s colours.</b> The theme you look at all day, here too.'],
  ['The cat', 128, '<path d="M-26-10c-34 8-40-26-20-34" fill="none" stroke="#e08a3e" stroke-width="10" stroke-linecap="round"/><path d="M-30 0c-6-40 12-58 34-58S36-36 30 0z" fill="#e08a3e"/><path d="M-10-78l-4-20 17 9zM18-78l4-20-17 9z" fill="#e08a3e"/><circle cx="4" cy="-70" r="24" fill="#e08a3e"/><path d="M-5-72q4 5 8 0M9-72q4 5 8 0" fill="none" stroke="#2a1d18" stroke-width="2.600" stroke-linecap="round"/><path d="M4-64l-3 3h6z" fill="#c4544c"/>', '<b>And the cat.</b> Pets you made in Codex are found, too.'],
];
const ALL = '<b>Nothing is packed.</b> It stands where it stood, and you go on where you were.', LANDED = '<b>The tea is still warm.</b> Everything you had is here.';

export const html = `<div class="rg">${stage(H, `${cloud(-560, 130, 1.3)}${cloud(300, 90, 0.9)}${cloud(720, 190, 1.4)}<g class="rg__town">${HOUSES}<g transform="translate(2720 0)">${HOUSES}</g></g><g class="rg__pad" transform="translate(0 0)">${TERRACE}</g>
    <g class="rg__r" transform="translate(0 ${PAD - 16})">${RUG}<g class="rg__on">${THINGS.map(([, x, art], i) => (i === 3 ? `<g class="rg__t" transform="translate(${x} 9)"><g>${art}</g></g>` : '')).join('')}<g transform="translate(20 9)">${SOFA}<g transform="translate(-46 26) scale(.86)">${figure('maya', { legs: false })}</g><path d="M-104-48H22v26h-126z" fill="#5fb0b8"/><path d="M-70-52q24-16 48 0v18h-48z" fill="#2c3242"/><path d="M-34-104q26 26 48 4" fill="none" stroke="#e8a13a" stroke-width="13" stroke-linecap="round"/><circle cx="16" cy="-101" r="7" fill="#d9a07a"/><g transform="translate(26 -112)"><path d="M-11-14h22q1 16-7 16h-8q-8 0-7-16z" fill="#fff"/><path d="M11-11q10 0 7 6-3 5-10 3" fill="none" stroke="#fff" stroke-width="4"/><path class="rg-steam" d="M-4-20q-5-8 0-14M5-20q-5-8 0-14" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/></g></g>
      ${THINGS.map(([, x, art], i) => (i === 3 ? '' : `<g class="rg__t" transform="translate(${x} 9)"><g>${art}</g></g>`)).join('')}</g></g>`, quote('rg__q', 40, 250, 'Are we there yet?'))}
  ${keys('What comes along', THINGS.map(([name]) => name), THINGS.map(() => true))}${line([ALL, LANDED, ...THINGS.map((x) => x[3])])}</div>`;

/** Seconds: in the air from the first frame, one thing after the other gets on, the new place comes, down, and a rest. */
const FIRST = 0.35, EACH = 0.62, ARRIVES = 4.3, DOWN = 6, END = 11.5;
export function mount(host) {
  const el = host.querySelector('.rg'), rug = el.querySelector('.rg__r'), load = el.querySelector('.rg__on'), things = [...el.querySelectorAll('.rg__t')].sort((a, b) => a.compareDocumentPosition(b) & 2 ? 1 : -1), town = el.querySelector('.rg__town'), pad = el.querySelector('.rg__pad'), quiet = el.querySelector('.rg__q'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')], clouds = [...el.querySelectorAll('.rg-c')], where = clouds.map((c) => c.getAttribute('transform'));
  // The easel stands behind the sofa, so it is drawn first.
  const order = [3, 0, 1, 2, 4], mine = THINGS.map((_, i) => things[order.indexOf(i)].firstElementChild), want = THINGS.map(() => STILL), up = THINGS.map(() => (STILL ? 1 : 0));
  let t = 0, held = false;
  const show = (i, yes) => { want[i] = yes; buttons[i].setAttribute('aria-pressed', String(yes)); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i, !want[i]); speak(says, want[i] ? THINGS[i][3] : ALL, true); if (STILL) mine[i].style.opacity = want[i] ? 1 : 0; }; });
  if (STILL) return;
  THINGS.forEach((_, i) => show(i, false));
  timeline({ el, frame(now, dt) {
    t += dt; if (t > END) { t = 0; if (!held) THINGS.forEach((_, i) => show(i, false)); }
    if (!held) THINGS.forEach((_, i) => { if (t > FIRST + i * EACH && t < END - 0.3 && !want[i]) show(i, true); });
    const here = ease((t - ARRIVES) / (DOWN - ARRIVES - 0.3)) * (1 - ease((t - END + 0.7) / 0.7)), down = ease((t - DOWN + 0.7) / 0.9) * (1 - ease((t - END + 0.9) / 0.7)), fly = 1 - down, y = lerp(388 + Math.sin(now * 1.9) * 12, PAD - 14, down);
    put(pad, `translate(${n((1 - here) * 1500)} 0)`); put(rug, `translate(0 ${n(y)}) rotate(${n(Math.sin(now * 1.3) * 2.2 * fly)})`); town.run = ((town.run ?? 0) + dt * 210 * fly) % 2720; put(town, `translate(${n(-town.run)} ${n(down * 60)})`); clouds.forEach((c, i) => put(c, `translate(${n(-((now * (16 + i * 7) * 1) % 240) + 120)} 0) ${where[i]}`));
    up.forEach((v, i) => { up[i] = clamp(v + (want[i] ? dt / 0.42 : -dt / 0.25)); const k = want[i] ? 1 - (1 - up[i]) ** 3 : up[i], land = want[i] && up[i] < 1 ? Math.sin(up[i] * Math.PI) : 0; mine[i].style.opacity = Math.min(1, up[i] * 4); put(mine[i], `translate(0 ${n(-(1 - k) * 260)}) scale(${n(1 + land * 0.08)} ${(1 - land * 0.1).toFixed(3)})`); });
    put(load, `translate(0 ${n(Math.sin(now * 1.9 + 0.5) * 2 * fly)})`); on(el, 'data-air', fly > 0.3); on(quiet, 'data-on', t > 2.3 && t < 4.1);
    if (!held) speak(says, t > DOWN + 0.2 && t < END - 0.6 ? LANDED : ALL);
  } });
}
