// How many agents were in the room? One column for each size of group, one dot for each study, and the hall above fills with that many agents, all drawn in the
// same size. Three look lost in it. hall() gets the library from the page's server side (pages/StudiesPage.tsx); mount() reads what it needs from the columns.
import { STILL, clamp, hash, isDark, outExpo, press, run } from '../scene.js';
import { tell } from '../agent-communication/parts.js';

/** [from, to, label, what the line calls it] */
const SIZES = [[1, 1, '1', 'One agent at a time.'], [2, 2, '2', 'Two agents.'], [3, 3, '3', 'Three agents.'], [4, 4, '4', 'Four agents.'], [5, 6, '5–6', 'Five or six agents.'], [7, 9, '7–9', 'Seven to nine agents.'], [10, 12, '10–12', 'Ten or twelve agents.'], [16, 17, '16–17', 'Sixteen or seventeen agents.'], [40, 48, '40–48', 'Forty to 48 agents.'], [128, 128, '128', '128 agents.'], [300, 300, '300+', 'Several hundred agents.'], [1024, 1024, '1,024', '1,024 agents.']];
export const hall = (library) => {
  const cols = SIZES.map(([from, to, label, name]) => { const list = library.filter((s) => s[6] >= from && s[6] <= to), few = list.slice(0, 3).map((s) => s[2]), rest = list.length - few.length; return { n: to, label, list, say: `<b>${name}</b> ${list.length === 1 ? `One study: ${few[0]}.` : `${list.length} studies, among them ${[...new Set(few)].join('; ')}${rest > 0 ? ', and others' : ''}.`}` }; }), last = cols.at(-1);
  return `<div class="rm"><div class="rm-h"><canvas aria-hidden="true"></canvas><p class="rm-n" aria-hidden="true"><b>${last.n.toLocaleString('en')}</b><span>agents</span></p></div>
  <div class="rm-c" role="group" aria-label="How many agents worked at once">${cols.map((c) => `<button type="button" data-n="${c.n}" data-say="${c.say.replace(/"/g, '&quot;')}" aria-pressed="${c === last}" aria-label="${c.label} agents, ${c.list.length} studies"><span>${c.list.map(() => '<i></i>').join('')}</span><em>${c.label.replace(/–.*/, '<s>$&</s>')}</em></button>`).join('')}</div>
  <p class="rm-l"><span>${last.say}</span></p></div>`;
};

const COATS = ['#e5794e', '#6f92f5', '#58a9cf', '#a98be0', '#5aa889', '#cdbf9f', '#7d8494', '#e9b64e'];
function head(coat, px) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), u = px / 40; c.width = Math.ceil(px); c.height = Math.ceil(px * 1.25); g.scale(u, u); const box = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  g.fillStyle = coat; box(18.600, 4, 2.800, 9, 1); g.beginPath(); g.arc(20, 4.500, 3.600, 0, 7); g.fill(); box(2, 11, 36, 28, 9); box(9, 41, 22, 9, 4); g.fillStyle = '#1a1c2e'; box(6.500, 15.500, 27, 19, 6); g.fillStyle = '#fff'; box(13, 21, 3.400, 8, 1.700); box(23.600, 21, 3.400, 8, 1.700); return c;
}
export function mount(host) {
  const el = host.querySelector('.rm'), canvas = el.querySelector('canvas'), cols = [...el.querySelectorAll('.rm-c button')], text = el.querySelector('.rm-l span'), number = el.querySelector('.rm-n b'), word = el.querySelector('.rm-n span');
  let at = STILL ? cols.length - 1 : 2, since = STILL ? 9 : 0, held = false, W, H, s, spots = [], art = [], scene;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; press(cols, i); tell(text, cols[i].dataset.say, held); if (STILL) scene?.redraw(); };
  cols.forEach((c, i) => { c.onclick = () => put(i, true); });
  scene = { el, canvas, still: 9, layout(w, h, phone, dpr) {
    W = w; H = h; const top = phone ? 86 : 104, floor = h - top - 10; s = Math.min(34, Math.sqrt((w * floor) / 1024 / 1.22) * 0.97); const per = Math.floor((w - 8) / s), rows = Math.ceil(1024 / per) + 1, step = Math.min(s * 1.24, floor / rows);
    spots = []; for (let r = 0; r < rows; r++) for (let i = 0; i < per; i++) { const x = (i + 0.5 + (r % 2 ? 0.25 : -0.25)) * ((w - 8) / per) + 4, y = h - 14 - r * step; spots.push([x, y, Math.hypot((x - w / 2) / w * 2.2, (h - h * 0.36 - y) / floor)]); }
    spots.sort((a, b) => a[2] - b[2]); spots = spots.slice(0, 1024); art = COATS.map((coat) => head(coat, s * 0.94 * dpr));
  }, frame(c, t, dt) {
    since += dt; if (!held && !STILL && since > (at === cols.length - 1 ? 7 : 2.6)) put(at === 2 ? 8 : at === 8 ? cols.length - 1 : 2);
    const n = Math.min(+cols[at].dataset.n, spots.length), shown = Math.ceil(n * clamp((since - 0.1) / (n > 400 ? 1.8 : n > 20 ? 0.8 : 0.3)));
    const here = spots.slice(0, shown).map((p, i) => [p, i]).sort((a, b) => a[0][1] - b[0][1]);
    for (const [[x, y], i] of here) { const born = (since - 0.1) - (i / n) * (n > 400 ? 1.8 : n > 20 ? 0.8 : 0.3), k = STILL ? 1 : outExpo(clamp(born / 0.35)), hop = STILL ? 0 : Math.max(0, Math.sin(t * 1.7 + hash(i) * 40) - 0.94) * s * 4, a = art[Math.floor(hash(i, 3) * art.length)], w = s * 0.94 * k, h = s * 1.175 * k; c.globalAlpha = isDark() ? 0.16 : 0.12; c.fillStyle = '#000'; c.beginPath(); c.ellipse(x, y + 1, w * 0.42, w * 0.1, 0, 0, 7); c.fill(); c.globalAlpha = 1; c.drawImage(a, x - w / 2, y - h - hop, w, h); }
    const say = shown.toLocaleString('en'); if (number.at !== say) { number.at = say; number.textContent = shown >= 300 && n === 300 ? '300+' : say; word.textContent = shown === 1 ? 'agent' : 'agents'; }
  } };
  put(at); run(scene);
}
