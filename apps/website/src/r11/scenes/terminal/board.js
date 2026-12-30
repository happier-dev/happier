// A telephone switchboard as wide as the screen, with all your computers standing on it. Wherever the plug is, that computer's terminal is
// in front of you, in the app on your desk and on your phone at once, and it has gone on while you were at the others.
import { TAU, STILL, clamp, ease, hash, press, run } from '../scene.js';
import { box, disc, oval } from '../software-factory/parts.js';
import { CURSOR, phoneHTML, tab, windowHTML } from './parts.js';

const P = '<i b>~/shop</i> <i d>on</i> <i p>main</i>', $ = '<i g>$</i>';
/** Every computer: what runs on it, what was there already (`was`) and what goes on being printed (`next`, over and over). */
const HOMES = [
  { id: 'pc', name: 'windows-pc', tab: 'dotnet', draw: 'pc', was: ['<i b>PS C:\\till&gt;</i> dotnet test', '  Determining projects to restore...', '  Till.Tests <i g>succeeded</i> (3.1s)', '<i g>Passed!</i>  Failed: 0, Passed: 88', '<i b>PS C:\\till&gt;</i> dotnet watch', '<i d>dotnet watch</i> → Started'], next: ['<i d>dotnet watch</i> → File changed: Receipt.cs', '<i d>dotnet watch</i> → <i g>Hot reload succeeded.</i>'] },
  { id: 'build', name: 'build-box', tab: 'tests', draw: 'tower', was: [P, `${$} pnpm test --watch`, ' <i g>✓</i> orders/total.test.ts <i d>(18 tests)</i>', ' <i g>✓</i> orders/pickup.test.ts <i d>(14 tests)</i>', '', ' <i d>Tests</i>  <i g>32 passed</i> <i d>(32)</i>', ' <i d>Waiting for file changes…</i>'], next: [' <i y>RERUN</i> <i d>orders/holidays.ts</i>', ' <i g>✓</i> orders/holidays.test.ts <i d>(6 tests)</i>', ' <i d>Tests</i>  <i g>38 passed</i> <i d>(38)</i>'] },
  { id: 'mac', name: 'studio-mac', tab: 'vite', draw: 'imac', dot: 'live', was: [P, `${$} pnpm dev`, '', '  <i p>VITE</i>  ready in 412 ms', '', '  <i g>➜</i>  Local:   <i b>http://localhost:5173/</i>', '  <i g>➜</i>  press <b>h + enter</b> to show help'], next: ['<i d>9:41:07</i> <i p>[vite]</i> <i g>hmr update</i> /src/Cakes.tsx', '<i d>9:41:12</i> <i p>[vite]</i> <i g>hmr update</i> /src/cakes.css'] },
  { id: 'air', name: 'maya-laptop', tab: 'zsh', draw: 'laptop', was: [P, `${$} git status --short`, ' <i y>M</i> src/Cakes.tsx', ' <i y>M</i> src/cakes.css', '<i g>??</i> src/Sundays.tsx', P, `${$} git log --oneline -3`, '<i y>4b1d0e2</i> Sunday pick-up'], next: ['<i y>a90c77f</i> Holidays from the calendar', '<i y>17e5d3c</i> Cake photos load faster'] },
  { id: 'live', name: 'shop-server', tab: 'logs', draw: 'rack', dot: 'live', was: ['<i b>maya@shop-server</i>:<i p>~</i>$ journalctl -fu shop', 'shop[812]: listening on :8080'], next: ['shop[812]: GET /cakes <i g>200</i> 12ms', 'shop[812]: POST /orders <i g>201</i> 38ms', 'shop[812]: GET /cakes/rye <i g>200</i> 9ms', 'shop[812]: GET /favicon.ico <i d>304</i> 1ms', 'shop[812]: POST /orders <i g>201</i> 41ms'] },
  { id: 'pi', name: 'bakery-pi', tab: 'oven', draw: 'pi', was: ['<i b>pi@bakery</i>:<i p>~</i> $ ./oven.py --watch'], next: ['<i d>06:10</i> oven 1  <i y>231°C</i>  rye, 12 loaves', '<i d>06:12</i> oven 2  <i y>184°C</i>  croissants', '<i d>06:14</i> oven 1  <i y>230°C</i>  rye, 12 loaves', '<i d>06:16</i> oven 2  <i g>done</i>    croissants'] },
  { id: 'cloud', name: 'cloud-box', tab: 'backup', draw: 'cloud', was: ['<i b>dev@cloud-box</i>:<i p>~</i>$ restic backup ~/photos', 'repository 5c01 opened', 'scanned 4218 files'], next: ['[0:12] <i g>24%</i>  1012 files  1.1 GiB', '[0:21] <i g>47%</i>  1983 files  2.0 GiB', '[0:33] <i g>71%</i>  2996 files  3.1 GiB', '[0:44] <i g>93%</i>  3921 files  4.0 GiB', 'snapshot 8a1f saved'] },
];
const ROWS = 9, START = 2, EVERY = 2.6;
/** What stands on computer `i` after it has printed `n` more lines. */
const lines = (i, n) => { const h = HOMES[i], all = [...h.was]; for (let k = 0; k < n; k++) all.push(h.next[k % h.next.length]); const out = all.slice(-ROWS); while (out.length < ROWS) out.push(''); return out.join('\n'); };

const s = (d) => `<svg viewBox="0 0 110 92" aria-hidden="true">${d}</svg>`, scr = (x, y, w, h, r = 3) => `<rect class="cm-s" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/><g class="cm-l">${[0, 1, 2].map((k) => `<rect x="${x + 6}" y="${y + 7 + k * 8}" width="${[w * 0.5, w * 0.68, w * 0.36][k]}" height="3" rx="1.5"/>`).join('')}</g>`;
const DRAW = {
  imac: s(`<path fill="#d7dbe2" d="M42 76h26l4 14H38z"/><rect x="8" y="4" width="94" height="74" rx="7" fill="#5e8fe0"/><path d="M8 64h94v7a7 7 0 0 1-7 7H15a7 7 0 0 1-7-7z" fill="#e9edf3"/>${scr(14, 10, 82, 50)}`),
  laptop: s(`<rect x="18" y="24" width="74" height="54" rx="6" fill="#c9ced8"/>${scr(23, 29, 64, 44)}<path d="M4 80h102l-5 9a4 4 0 0 1-3 1H12a4 4 0 0 1-3-1z" fill="#e4e7ec"/><path d="M42 80h26l-2 4H44z" fill="#b3b9c5"/>`),
  pc: s(`<rect x="4" y="12" width="70" height="52" rx="5" fill="#2f3446"/>${scr(9, 17, 60, 42)}<path fill="#2f3446" d="M32 64h14v14H32z"/><rect x="22" y="78" width="34" height="12" rx="4" fill="#3b4156"/><rect x="80" y="22" width="27" height="68" rx="4" fill="#3b4156"/><circle cx="93.500" cy="36" r="6" fill="#6ec3ff"/><path stroke="#6ec3ff" stroke-width="3" d="M86 54h15M86 62h15"/>`),
  tower: s(`<rect x="28" y="4" width="54" height="86" rx="6" fill="#e58a4b"/><path fill="#c96f35" d="M36 58h38v3H36zM36 66h38v3H36zM36 74h38v3H36z"/>${scr(35, 12, 40, 36)}`),
  rack: s(`<rect x="18" y="2" width="74" height="88" rx="6" fill="#39706b"/>${[0, 1, 2, 3].map((k) => `<rect x="25" y="${9 + k * 20}" width="60" height="15" rx="3" fill="#1f4844"/><circle cx="33" cy="${16.5 + k * 20}" r="2.600" fill="#7ff0a6"/><circle cx="41" cy="${16.5 + k * 20}" r="2.600" fill="${k === 2 ? '#ffd27a' : '#7ff0a6'}"/><path d="M54 ${16.5 + k * 20}h24" stroke="#5c9d96" stroke-width="3" stroke-linecap="round"/>`).join('')}`),
  pi: s(`<path d="M55 40V14" stroke="#7f8698" stroke-width="3"/><circle cx="55" cy="11" r="4" fill="#ffd27a"/><rect x="14" y="40" width="82" height="50" rx="8" fill="#3f9a5b"/><rect x="24" y="50" width="22" height="22" rx="3" fill="#1c4d2c"/><path fill="#c7ccd6" d="M74 48h26v14H74zM74 68h26v14H74z"/><path stroke="#f0d27a" stroke-width="3" stroke-dasharray="3 3" d="M52 52v30M58 52v30"/>`),
  cloud: s(`<path d="M30 78a21 21 0 0 1-3-42 28 28 0 0 1 53-6 24 24 0 0 1 2 48z" fill="#dfe8f7"/><path d="M30 78a21 21 0 0 1-15-6q35 8 82-3a24 24 0 0 1-15 9z" fill="#b9c9e6"/><g class="cm-l">${[0, 1, 2].map((k) => `<rect x="38" y="${46 + k * 8}" width="${[28, 36, 20][k]}" height="3.500" rx="1.700" style="fill:#6d86b5"/>`).join('')}</g>`),
};
const tabsOf = () => HOMES.map((h) => ({ name: h.tab, dot: h.dot }));
const first = `${lines(START, 0)}`;
export const html = `<div class="tb"><canvas aria-hidden="true"></canvas>
  <div class="tb__c" role="group" aria-label="Your computers">${HOMES.map((h, i) => `<button type="button" aria-pressed="${i === START}">${DRAW[h.draw]}<span>${h.name}</span></button>`).join('')}</div>
  <div class="tb__d">${windowHTML({ title: 'Sunday pick-up', sub: `shop · ${HOMES[START].name}`, tabs: tabsOf(), on: START, right: '<span data-where>studio-mac</span>', body: `<pre class="tx" data-out>${first}\n${CURSOR}</pre>` })}
    <div class="tb__p">${phoneHTML({ title: 'Sunday pick-up', sub: `shop · ${HOMES[START].name}`, tabs: [{ name: HOMES[START].tab, dot: 'live' }, { name: 'tests' }], body: `<pre class="tx" data-out>${first}\n${CURSOR}</pre>` })}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tb'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.tb__c button')], outs = [...el.querySelectorAll('[data-out]')], subs = [...el.querySelectorAll('[data-sub]')], where = el.querySelector('[data-where]'), tabs = [...el.querySelectorAll('.tw-strip .tw-tab')], chips = el.querySelector('.tp-chips');
  let W, H, small, k = 1, spots = [], top, desk, at = START, from = START, since = 9, stay = 1.4, shown = '';
  const age = HOMES.map(() => 0);
  function plug(i, mine) {
    if (i === at) { stay = 9; return; }
    from = at; at = i; since = STILL ? 9 : 0; stay = mine ? 9 : EVERY; press(keys, i);
    const h = HOMES[i]; subs.forEach((n) => { n.textContent = `shop · ${h.name}`; }); where.textContent = h.name;
    tabs.forEach((t, n) => t.toggleAttribute('data-on', n === i)); chips.innerHTML = tab({ name: h.tab, dot: h.dot }, true) + tab({ name: HOMES[(i + 1) % HOMES.length].tab }); write();
  }
  const write = () => { const text = `${lines(at, Math.floor(age[at] / 0.75))}\n${CURSOR}`; if (text !== shown) { shown = text; outs.forEach((o) => { o.innerHTML = text; }); } };
  keys.forEach((b, i) => { b.onclick = () => { plug(i, true); scene.redraw(); }; });
  function socket(c, x, y, r, lamp) { oval(c, x, y + r * 0.25, r * 1.1, r * 1.05, 'rgba(0,0,0,.28)'); disc(c, x, y, r, '#d9ab5c'); disc(c, x, y, r * 0.72, '#8f6528'); disc(c, x, y, r * 0.5, '#17100a'); disc(c, x, y - r * 2, r * 0.36, lamp); }
  /** A cord with its plug: it hangs from the desk edge and pushes up into a socket. */
  function cord(c, x0, y0, x, y, hue, w, sag) { c.strokeStyle = 'rgba(0,0,0,.25)'; c.lineCap = 'round'; for (const [d, s, lw] of [[5, 'rgba(0,0,0,.25)', w], [0, hue, w]]) { c.strokeStyle = s; c.lineWidth = lw; c.beginPath(); c.moveTo(x0 + d, y0); c.bezierCurveTo(x0 + d, y0 - sag, x + d, y + sag * 1.5, x + d, y + 34 * k); c.stroke(); } box(c, x - 6 * k, y + 8 * k, 12 * k, 30 * k, '#26211d', 4 * k); box(c, x - 6 * k, y + 30 * k, 12 * k, 6 * k, hue, 2); box(c, x - 3.2 * k, y - 2 * k, 6.4 * k, 12 * k, '#e9d3a2', 2); }
  const scene = {
    el, canvas, still: 3, threshold: 0.15,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.8 : 1; const a = canvas.getBoundingClientRect(); spots = keys.map((b) => { const r = b.getBoundingClientRect(); return [r.left - a.left + r.width / 2, r.bottom - a.top + (phone ? 26 : 34)]; });
      top = keys[0].firstElementChild.getBoundingClientRect().bottom - a.top - 3; const d = el.querySelector('.tb__d').getBoundingClientRect(); desk = [d.left - a.left + d.width / 2, d.top - a.top + 16];
    },
    frame(c, t, dt) {
      since += dt; HOMES.forEach((_, i) => { age[i] += dt; }); if (!STILL && since > stay) plug((at + 3) % (small ? 4 : HOMES.length), false); write();
      // The wooden board, its shelf, and rows of sockets to both edges.
      const foot = H - (small ? 40 : 64); box(c, 0, top, W, foot - top, '#6d4229'); box(c, 0, top, W, 10 * k, '#9a6440'); box(c, 0, top + 10 * k, W, 5 * k, 'rgba(0,0,0,.25)'); c.fillStyle = 'rgba(0,0,0,.10)'; for (let x = (W / 2) % 240; x < W; x += 240) c.fillRect(x, top + 15, 3, foot - top); box(c, 0, foot, W, 12, '#8a573a'); box(c, 0, foot + 12, W, H - foot - 12, '#4b2c1b');
      const gap = (small ? 32 : 46), row0 = spots[0][1], rows = small ? 2 : 5; for (let r = 0; r < rows; r++) for (let x = (W / 2) % gap - gap; x < W + gap; x += gap) { const y = row0 + (r + 1) * (small ? 40 : 62); if (y > foot - 24) continue; const n = Math.round(x / gap) * 7 + r * 31, on = hash(n, Math.floor(t * 0.5 + hash(n) * 9)) > 0.86; socket(c, x, y, 7.5 * k, on ? '#ffd873' : '#54301c'); }
      // Other calls that are going on, in their own colours.
      if (!small) for (const [a, b, r0, r1, hue] of [[0.03, 0.12, 1, 3, '#3f8f85'], [0.07, 0.19, 2, 1, '#d9574a'], [0.02, 0.16, 4, 2, '#e5b23c'], [0.97, 0.86, 1, 2, '#4a7fd6'], [0.93, 0.81, 3, 1, '#d9574a'], [0.985, 0.84, 4, 3, '#3f8f85']]) { const snap = (f) => (W / 2) % gap - gap + Math.round((f * W) / gap) * gap, x0 = snap(a), x1 = snap(b), y0 = row0 + r0 * 62, y1 = row0 + r1 * 62, low = Math.max(y0, y1) + 90 + Math.sin(t * 0.7 + a * 40) * 3; c.lineWidth = 6; c.lineCap = 'round'; for (const [d, s] of [[4, 'rgba(0,0,0,.22)'], [0, hue]]) { c.strokeStyle = s; c.beginPath(); c.moveTo(x0 + d, y0 + 8); c.bezierCurveTo(x0 + d, low, x1 + d, low, x1 + d, y1 + 8); c.stroke(); } for (const [x, y] of [[x0, y0], [x1, y1]]) { box(c, x - 5, y + 2, 10, 24, '#26211d', 3); } }
      spots.forEach(([x, y], i) => (small && i > 3 ? 0 : 1) && socket(c, x, y, 13 * k, i === at && since > 0.34 ? '#7ff0a6' : '#ffd873'));
      // Out of one socket, over, and into the next.
      const [ax, ay] = spots[from], [bx, by] = spots[at], u = clamp(since / 0.42), go = ease(clamp((u - 0.18) / 0.64)), dip = Math.sin(clamp(u) * Math.PI) * 46 * k, x = ax + (bx - ax) * go, y = ay + (by - ay) * go + dip, wide = clamp((x - desk[0]) / 7, -120, 120);
      cord(c, desk[0] + wide, desk[1], x, y, '#e2503c', (small ? 7 : 9), small ? 46 : 74 + Math.sin(t * 1.3) * 3);
      if (since < 0.9 && u === 1) { c.globalAlpha = 1 - (since - 0.42) / 0.48; c.strokeStyle = '#7ff0a6'; c.lineWidth = 3; c.beginPath(); c.arc(bx, by, 16 * k + (since - 0.42) * 46, 0, TAU); c.stroke(); c.globalAlpha = 1; }
    },
  };
  return run(scene);
}
