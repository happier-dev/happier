// Moving day. The van is open on one side, packed to the roof, and the kettle is at the very back. Press anything in it: what has to come out first
// gets its number. What a thing waits for is worked out from where it stands: whatever is in front of it or on top of it goes first.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { bubble, go, say, tell, whole } from './parts.js';

const C = 58, X0 = 210, Y0 = 34, DOOR = [1112, 318];
const card = (w, h, label, tape = '#c99a5b') => `<rect x="2" y="2" width="${w - 4}" height="${h - 4}" rx="3" fill="#d9b07a"/><path d="M${w / 2 - 6} 2h12v${h - 4}h-12z" fill="${tape}" opacity=".55"/><rect x="${w / 2 - 25}" y="${h / 2 - 10}" width="50" height="20" rx="2" fill="#fbf4e4"/><text x="${w / 2}" y="${h / 2 + 5}" text-anchor="middle" font-size="13.5" font-weight="600" fill="#33281b">${label}</text>`;
/** Everything in the van: name, column and row of its top left corner, width and height in squares, and how it looks. Column 0 is behind the driver, 11 is at the door. */
const THINGS = [
  ['the kettle', 0, 4, 1, 1, '<path d="M12 48c-4-26 4-34 17-34s21 8 17 34z" fill="#e2503f"/><path d="M16 18C14 0 44 0 42 18" fill="none" stroke="#33281b" stroke-width="4"/><path d="M44 30l12-10" stroke="#e2503f" stroke-width="7" stroke-linecap="round"/><circle cx="29" cy="12" r="4" fill="#33281b"/><path d="M19 42c-2-12 1-18 5-21" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none" opacity=".6"/><path d="M10 51h38" stroke="#33281b" stroke-width="5" stroke-linecap="round"/>'],
  ['the toys', 1, 4, 1, 1, card(58, 58, 'Toys', '#c96f9a')],
  ['the books', 0, 3, 2, 1, card(116, 58, 'Books')],
  ['the wardrobe', 0, 0, 2, 3, '<rect x="4" y="3" width="108" height="164" rx="4" fill="#8a5a34"/><rect x="11" y="11" width="44" height="146" rx="2" fill="#a06c41"/><rect x="61" y="11" width="44" height="146" rx="2" fill="#a06c41"/><circle cx="50" cy="88" r="3.6" fill="#f1cf7a"/><circle cx="66" cy="88" r="3.6" fill="#f1cf7a"/><path d="M12 167v5M104 167v5" stroke="#5d3a1f" stroke-width="8"/>'],
  ['the sofa', 2, 3, 3, 2, '<rect x="14" y="14" width="146" height="66" rx="16" fill="#3f8f86"/><rect x="4" y="44" width="34" height="58" rx="14" fill="#2f756d"/><rect x="136" y="44" width="34" height="58" rx="14" fill="#2f756d"/><rect x="34" y="62" width="53" height="36" rx="8" fill="#58aca2"/><rect x="88" y="62" width="53" height="36" rx="8" fill="#58aca2"/><path d="M24 104v9M150 104v9" stroke="#33281b" stroke-width="7" stroke-linecap="round"/>'],
  ['the table', 2, 1, 3, 2, '<path d="M4 100h166v12H4z" fill="#b87b45"/><path d="M22 100V12M152 100V12" stroke="#96612f" stroke-width="10" stroke-linecap="round"/><path d="M22 82h130" stroke="#96612f" stroke-width="8"/>'],
  ['the carpet', 2, 0, 3, 1, '<rect x="4" y="12" width="150" height="42" rx="21" fill="#c8483f"/><path d="M44 12v42M56 12v42M104 12v42M116 12v42" stroke="#f3c66a" stroke-width="4"/><circle cx="150" cy="33" r="20" fill="#a5352f"/><path d="M150 21a12 12 0 1 1-11 8m5 4a6 6 0 1 0 6-6" fill="none" stroke="#f3c66a" stroke-width="3"/>'],
  ['the fridge', 5, 1, 2, 4, '<rect x="5" y="3" width="106" height="226" rx="11" fill="#e9eef2"/><path d="M5 82h106" stroke="#b9c4cd" stroke-width="3"/><path d="M20 34v30M20 98v50" stroke="#8d9aa5" stroke-width="6" stroke-linecap="round"/><rect x="58" y="104" width="32" height="26" rx="2" fill="#ffd76a" transform="rotate(5 74 117)"/><path d="M52 40c0-9 13-9 13 0 0-9 13-9 13 0 0 8-13 15-13 15s-13-7-13-15z" fill="#e2503f"/>'],
  ['the hats', 5, 0, 2, 1, card(116, 58, 'Hats', '#6f8fc9')],
  ['the piano', 7, 2, 3, 3, '<path d="M4 8h166v88H4z" fill="#2c2623"/><path d="M4 8h166v12H4z" fill="#453b36"/><path d="M0 92h174v26H0z" fill="#3a312d"/><path d="M8 100h158v14H8z" fill="#fbf7ee"/><path d="M22 100v9M34 100v9M58 100v9M70 100v9M82 100v9M106 100v9M118 100v9M142 100v9M154 100v9" stroke="#1b1715" stroke-width="6"/><path d="M10 118h14v52H10zM150 118h14v52h-14z" fill="#2c2623"/><path d="M34 118h106v40H34z" fill="#221d1a"/><path d="M58 40h58v34H58z" fill="#f4eee0"/><path d="M66 50h42M66 57h42M66 64h28" stroke="#9d9382" stroke-width="2"/>'],
  ['the chairs', 7, 0, 3, 2, '<g fill="none" stroke="#e8a13a" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 14v94M22 64h52v44M22 16h0"/><path d="M152 14v94M152 64h-52v44"/><path d="M22 30h14M152 30h-14" stroke-width="6"/></g><rect x="18" y="58" width="60" height="11" rx="5" fill="#f2bd62"/><rect x="96" y="58" width="60" height="11" rx="5" fill="#f2bd62"/>'],
  ['the plant', 10, 2, 1, 3, '<path d="M29 120C26 70 6 60 4 26c20 6 24 34 25 54 0-30 4-54 22-68 4 34-12 50-18 108" fill="#5fb07a"/><path d="M29 122C28 80 20 50 28 6c12 24 8 80 5 116" fill="#86cd96"/><path d="M8 118h42l-6 52H14z" fill="#d9653f"/>'],
  ['the bike', 10, 0, 2, 2, '<g fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><circle cx="28" cy="78" r="23" stroke="#1f2430"/><circle cx="89" cy="78" r="23" stroke="#1f2430"/><path d="M28 78l17-38h32l12 38M45 40l14 38 18-38M28 78h31" stroke="#4aa3e0"/><path d="M41 28h13M46 28l-1 12M77 40l-4-16h13" stroke="#e9eef2"/></g>'],
  ['the cups', 11, 2, 1, 1, card(58, 58, 'Cups', '#e2503f')], ['the coats', 11, 3, 1, 1, card(58, 58, 'Coats')], ['the tent', 11, 4, 1, 1, card(58, 58, 'Tent', '#5a9a6b')],
].map(([name, c, r, w, h, art], i) => ({ i, name, c, r, w, h, art }));
const over = (a, b, k, n) => a[k] < b[k] + b[n] && b[k] < a[k] + a[n];
/** What has to leave before `t` can: everything between it and the door, and everything on top of it. */
THINGS.forEach((t) => { t.needs = THINGS.filter((o) => o !== t && ((over(o, t, 'r', 'h') && o.c >= t.c + t.w) || (over(o, t, 'c', 'w') && o.r < t.r))); });
const chain = (t, seen = new Set()) => { t.needs.forEach((n) => { if (!seen.has(n.i)) { seen.add(n.i); chain(n, seen); } }); return seen; };
/** An order that works: always the free thing nearest to the door. */
const ORDER = []; while (ORDER.length < THINGS.length) ORDER.push(THINGS.filter((t) => !ORDER.includes(t) && t.needs.every((n) => ORDER.includes(n))).sort((a, b) => b.c + b.w - a.c - a.w || a.r - b.r)[0]);
THINGS.forEach((t) => { t.first = ORDER.filter((o) => chain(t).has(o.i)); });
const big = (s) => s[0].toUpperCase() + s.slice(1), things = (n) => (n === 1 ? 'one thing' : `${n} things`);
const words = (t) => { const n = t.first.length, behind = THINGS.filter((o) => o.first.includes(t)).length; return n ? `<b>${big(t.name)} ${t.name.endsWith('s') ? 'wait' : 'waits'} for ${things(n)}.</b> ${big(t.first[0].name)} ${t.first[0].name.endsWith('s') ? 'go' : 'goes'} first.` : `<b>${big(t.name)} can go right now.</b> ${behind} things wait for it.`; };
const OUT = '<b>Everything is out.</b> Nobody had to ask who goes first.', DO = ['Unload', 'Pack it again'];

export const html = `<div class="vn"><div class="vn__s"><svg class="vn__row" aria-hidden="true"><defs><pattern id="vn-row" width="520" height="250" patternUnits="userSpaceOnUse"><path d="M0 250V120l58-50 58 50v130zM128 250V60h112v190zM252 250v-92l74-56 74 56v92zM414 250V96l50-46 50 46v154z" fill="var(--wall)"/><path d="M34 140h20v28H34zM68 140h20v28H68zM146 82h20v26h-20zM182 82h20v26h-20zM146 130h20v26h-20zM182 130h20v26h-20zM300 172h20v28h-20zM340 172h20v28h-20zM454 124h22v30h-22z" fill="#ffd98a"/></pattern></defs><rect width="100%" height="250" fill="url(#vn-row)"/></svg><svg class="vn__v" viewBox="0 0 1200 420">
    <g aria-hidden="true"><path d="M1030 372V150l82-66 82 66v222z" fill="var(--wall)"/><path d="M1012 160l100-82 100 82" fill="none" stroke="var(--roof)" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/><path d="M1078 372V246a34 34 0 0 1 68 0v126z" fill="#2a1a12"/><path d="M1086 372V248a26 26 0 0 1 52 0v124z" fill="#ffd98a"/><circle cx="1112" cy="172" r="15" fill="#ffd98a"/>
    <path d="M206 330H60c-16 0-24-8-24-26v-66c0-8 3-14 9-20l46-60c10-14 20-20 38-20h77z" fill="#f2b632"/><path d="M190 162h-50c-10 0-17 4-23 13l-31 43h104z" fill="#cfe6f2"/><path d="M36 262h26v20H36z" fill="#fff3cd"/><rect x="24" y="314" width="190" height="18" rx="9" fill="#3b2c20"/></g>
    <rect x="${X0 - 8}" y="${Y0 - 12}" width="${C * 12 + 16}" height="${C * 5 + 20}" rx="12" fill="#f2b632"/><rect x="${X0}" y="${Y0}" width="${C * 12 + 8}" height="${C * 5}" fill="#4a3524"/><path d="M${X0} ${Y0 + C * 5}h${C * 12 + 8}v9H${X0}z" fill="#c98f1f"/>
    <path d="M${X0 + C * 12 + 6} ${Y0 + C * 5 + 4}l88 44" stroke="#8d6a43" stroke-width="10" stroke-linecap="round"/>
    <g aria-hidden="true">${[118, 330, 760].map((x) => `<circle cx="${x}" cy="342" r="31" fill="#1f1a18"/><circle cx="${x}" cy="342" r="13" fill="#cfc8ba"/>`).join('')}</g>
    ${THINGS.map((t) => `<g class="vn__t" role="button" tabindex="0" data-i="${t.i}" aria-label="${big(t.name)}" transform="translate(${X0 + t.c * C} ${Y0 + t.r * C})"><g class="vn__a">${t.art}</g><rect class="vn__o" x="1" y="1" width="${t.w * C - 2}" height="${t.h * C - 2}" rx="7"/><g class="vn__n" transform="translate(${(t.w * C) / 2} ${(t.h * C) / 2})"><circle r="15"/><text y="5.5" text-anchor="middle"></text></g></g>`).join('')}
    <g aria-hidden="true"><g transform="translate(936 176) scale(.8)"><g class="vn__m">${whole('codex')}</g></g><g transform="translate(26 -20)"></g></g></svg>
    <div class="vn__me" aria-hidden="true"><p>${bubble('Tea, anybody?', 'r')}</p><svg viewBox="0 0 150 240">${whole('maya')}<g transform="translate(96 138)"><path d="M0 0h24v18a10 10 0 0 1-10 10h-4A10 10 0 0 1 0 18z" fill="#fff"/><path d="M24 5c10 0 10 14 0 14" fill="none" stroke="#fff" stroke-width="3.6"/><g class="vn__steam"><path d="M8-6c-5-7 5-10 0-18M17-6c-5-7 5-10 0-18" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/></g></g></svg></div></div>
  <div class="tk-f">${go(DO[0], DO)}${say(words(THINGS[0]), [...THINGS.map(words), OUT])}</div></div>`;

const EACH = 0.27, FLY = 0.95;
export function mount(host) {
  const el = host.querySelector('.vn'), nodes = [...el.querySelectorAll('.vn__t')], button = el.querySelector('.tk-go'), label = button.querySelector('.ed-reserve > span'), says = el.querySelector('.tk-say span'), mover = el.querySelector('.vn__m'), me = el.querySelector('.vn__me');
  let want = THINGS[0], since = 0, out = -1, back = -1, held = false, scene, shown = null;
  const pickIt = (t) => { want = t; since = 0; shown = null; };
  const start = () => { if (out < 0) { out = 0; back = -1; } else { out = -1; back = 0; pickIt(THINGS[0]); } };
  scene = timeline({ el, still: 9, frame(t, dt) {
    since += dt; if (out >= 0) out += dt; if (back >= 0) { back += dt; if (back > 1) back = -1; } if (STILL && out >= 0) out = 99;
    const end = EACH * THINGS.length + FLY, done = out > end; if (!held && !STILL) { if (out < 0 && back < 0 && since > 4.6) start(); else if (done && out > end + 3.4) start(); }
    nodes.forEach((n, i) => {
      const th = THINGS[i], turn = ORDER.indexOf(th), u = out < 0 ? 0 : clamp((out - turn * EACH) / FLY), home = [X0 + th.c * C, Y0 + th.r * C], mid = [th.w * C / 2, th.h * C / 2], k = ease(u), x = lerp(home[0] + mid[0], DOOR[0], k), y = lerp(home[1] + mid[1], DOOR[1], k * k) - Math.sin(k * Math.PI) * 26, s = lerp(1, Math.min(0.32, 50 / Math.max(th.w * C, th.h * C)), clamp((k - 0.45) / 0.55));
      const inn = back < 0 ? 1 : ease(clamp((back - 0.012 * (15 - turn)) / 0.5)); n.setAttribute('transform', `translate(${(x - mid[0] * s).toFixed(1)} ${(y - mid[1] * s + (1 - inn) * -30).toFixed(1)}) scale(${s.toFixed(3)})`); n.style.opacity = u > 0.94 ? 0 : inn; n.style.pointerEvents = out < 0 ? '' : 'none';
    });
    const count = STILL ? 99 : Math.floor(since * 11); if (out < 0) { const seen = `${want.i}:${Math.min(count, want.first.length)}`; if (seen !== shown) { shown = seen; nodes.forEach((n, i) => { const at = want.first.indexOf(THINGS[i]); n.dataset.s = i === want.i ? 'want' : at >= 0 && at < count ? 'first' : at >= 0 ? '' : 'rest'; if (at >= 0) n.querySelector('.vn__n text').textContent = at + 1; }); } } else if (shown !== 'out') { shown = 'out'; nodes.forEach((n) => { n.dataset.s = ''; }); }
    mover.style.transform = out >= 0 && !done ? `translateY(${(-Math.abs(Math.sin(out * 11.6)) * 14).toFixed(1)}px)` : ''; me.toggleAttribute('data-tea', done); tell(says, done ? OUT : words(want)); tell(label, DO[out >= 0 ? 1 : 0]);
  } });
  nodes.forEach((n, i) => { const f = () => { held = true; if (out < 0) pickIt(THINGS[i]); scene.redraw(); }; n.onclick = f; n.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f(); } }; });
  button.onclick = () => { held = true; start(); scene.redraw(); };
}
