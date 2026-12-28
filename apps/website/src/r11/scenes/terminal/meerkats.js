// Meerkats at sunrise, one for every terminal there is. The list is the app's own Jump to a terminal: type a few letters and the right
// ones stand up, while everybody else stays in the burrow. Press Enter and you are there.
import { icon, mark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, lerp, run, isDark } from '../scene.js';
import { box, disc, line, oval, words } from '../software-factory/parts.js';

/** [name, what it is, group, mark] */
const ALL = [['Claude', 'Claude’s terminal', 0, 'claude'], ['zsh', '~/shop', 0], ['vite', 'localhost:5173', 0], ['tests', 'pnpm test --watch', 0], ['api logs', 'Faster search · read-only', 1], ['build', 'Cake photos · read-only', 1], ['worker', 'Gift cards · read-only', 1], ['dev', 'next dev', 2], ['test:e2e', 'playwright test', 2], ['db:seed', 'tsx seed.ts', 2]];
const GROUPS = ['This session', 'Other sessions on studio-mac', 'Project scripts'], TRY = ['vite', 'test', 'log', 'e2e'];
const SAY = { idle: '<b>Ten terminals.</b> Type what you are looking for.', some: '<b>The others duck.</b> Enter opens the first one.', none: '<b>Nobody by that name.</b> Try another word.', open: '<b>Open.</b> You are in it.' };
const row = ([name, what, g, by], i) => `<li data-i="${i}"${g && ALL[i - 1][2] !== g ? ` data-g="${GROUPS[g]}"` : ''}><button type="button" tabindex="-1">${by ? mark(by, 17) : icon(g === 2 ? 'plus' : 'terminal', 17)}<b>${name}</b><span>${what}</span></button></li>`;
export const html = `<div class="mk0"><canvas aria-hidden="true"></canvas><form class="mk0__f"><label>${icon('search', 19)}<span class="mk0__s">Terminals</span><input type="text" autocomplete="off" spellcheck="false" placeholder="Jump to a terminal" aria-label="Jump to a terminal"><kbd>⌘J</kbd></label><ol>${ALL.map(row).join('')}</ol><p class="mk0__n" hidden>No terminal matches.</p></form><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.idle}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mk0'), canvas = el.querySelector('canvas'), form = el.querySelector('form'), input = el.querySelector('input'), list = el.querySelector('ol'), rows = [...el.querySelectorAll('li')], none = el.querySelector('.mk0__n'), text = el.querySelector('.tm-say > span');
  let W, H, k, land, spots = [], hits = ALL.map((_, i) => i), up = ALL.map(() => 0), pick = 0, yours = false, beat = 0, word = 0, opened = -1, hop = 9, look = null;
  const say = (s) => { text.innerHTML = SAY[s]; };
  function find() { const q = input.value.trim().toLowerCase(); hits = ALL.flatMap((a, i) => (`${a[0]} ${a[1]}`.toLowerCase().includes(q) ? [i] : [])); let g = -1; rows.forEach((r, i) => { r.hidden = !hits.includes(i); r.toggleAttribute('data-first', !r.hidden && ALL[i][2] !== g && ALL[i][2] > 0); if (!r.hidden) g = ALL[i][2]; }); none.hidden = hits.length > 0; pick = 0; opened = -1; mark1(); list.scrollTop = 0; say(!q ? 'idle' : hits.length ? 'some' : 'none'); if (STILL) { up = ALL.map((_, i) => (q ? (hits.includes(i) ? 1 : 0) : 1)); scene.redraw(); } }
  const mark1 = () => rows.forEach((r, i) => r.toggleAttribute('data-on', i === hits[pick]));
  const open = (i) => { if (i === undefined) return; opened = i; hop = 0; pick = Math.max(0, hits.indexOf(i)); mark1(); say('open'); };
  input.onfocus = () => { if (!yours) { yours = true; input.value = ''; find(); } }; input.oninput = () => { yours = true; find(); }; form.onsubmit = (e) => { e.preventDefault(); open(hits[pick]); };
  input.onkeydown = (e) => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!d || !hits.length) return; e.preventDefault(); pick = (pick + d + hits.length) % hits.length; mark1(); rows[hits[pick]].scrollIntoView({ block: 'nearest' }); };
  rows.forEach((r, i) => { r.firstElementChild.onclick = () => { yours = true; open(i); }; }); canvas.onpointermove = (e) => { look = e.clientX - canvas.getBoundingClientRect().left; }; canvas.onpointerleave = () => { look = null; };
  function meerkat(c, x, y, u, rise, i, t) {
    const tall = 128 * u, drop = (1 - rise) * (tall + 6 * u), jump = i === opened && hop < 0.7 ? Math.sin((hop / 0.7) * Math.PI) * 30 * u : 0, turn = clamp(((look ?? W / 2 + Math.sin(t * 0.5 + i) * W * 0.3) - x) / 300, -1, 1) * 5 * u, fur = ['#d9a468', '#cf9558', '#e0b078'][i % 3], back = '#8a5a34', sway = Math.sin(t * 1.4 + i * 2) * 1.4 * u;
    c.save(); c.beginPath(); c.rect(x - 70 * u, y - tall - 60 * u, 140 * u, tall + 62 * u); c.clip(); c.translate(x, y + drop - jump);
    line(c, [[-14 * u, 0], [-30 * u, -8 * u], [-38 * u, -26 * u]], back, 6 * u); oval(c, 0, -44 * u, 21 * u, 50 * u, fur); oval(c, 0, -40 * u, 13 * u, 38 * u, '#f3d9ae'); for (const s of [-1, 1]) { line(c, [[s * 15 * u, -68 * u], [s * 19 * u, -50 * u], [s * 6 * u, -46 * u]], fur, 7 * u); disc(c, s * 5 * u, -46 * u, 3.6 * u, back); oval(c, s * 10 * u, -2 * u, 9 * u, 5 * u, back); }
    c.translate(sway + turn * 0.4, -102 * u); for (const s of [-1, 1]) oval(c, s * 17 * u, -6 * u, 6 * u, 7 * u, back); oval(c, 0, 0, 19 * u, 18 * u, fur); oval(c, turn, 7 * u, 10 * u, 8 * u, '#f6e2be'); for (const s of [-1, 1]) { oval(c, s * 7.5 * u + turn * 0.8, -2 * u, 5.6 * u, 6.2 * u, '#5f3b22'); disc(c, s * 7.5 * u + turn, -2.6 * u, 2.8 * u, '#17100b'); disc(c, s * 7.5 * u + turn + 1 * u, -3.8 * u, 1 * u, '#fff'); } oval(c, turn * 1.2, 4 * u, 3.4 * u, 2.4 * u, '#2a1a12'); c.restore();
    return tall + 24 * u - drop;
  }
  const scene = {
    el, canvas, still: 3, threshold: 0.25,
    layout(w, h, phone) { W = w; H = h; k = phone ? 0.62 : clamp(W / 1700, 0.8, 1.12); land = phone ? 178 : 122 * k; const n = ALL.length; spots = ALL.map((_, i) => { const lane = phone ? i % 5 : i, of = phone ? 5 : n; return { x: (W * (lane + 0.5)) / of, y: phone ? H - (i > 4 ? 34 : 134) : H - (i % 2 ? 58 : 96) * k }; }); },
    frame(c, t, dt) {
      hop += dt; if (!yours && !STILL) { beat += dt; const w = TRY[word % TRY.length], n = Math.floor((beat - 1.1) / 0.11), v = beat < 1.1 ? '' : w.slice(0, n); if (v !== input.value && beat < 3.7) { input.value = v; find(); } if (beat > 2.6 && opened < 0 && hits.length) open(hits[0]); if (beat > 4) { beat = 0; word += 1; input.value = ''; find(); } }
      const empty = !input.value.trim(); up = up.map((v, i) => lerp(v, empty ? 0.93 + 0.07 * Math.sin(t * 2 + i * 1.7) : hits.includes(i) ? 1 : 0, STILL ? 1 : 1 - Math.exp(-dt * 11)));
      const night = isDark(), G = W < 820 ? (land - 122 * k) / k : 0; disc(c, W * 0.5, H - (190 + G) * k, Math.min(270 * k, W * 0.42), night ? 'rgba(238,112,66,.5)' : 'rgba(255,240,190,.55)'); const hill = (base, amp, len, hue, ph) => { c.fillStyle = hue; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, H - (base + G) * k - Math.sin(x / (len * k) + ph) * amp * k); c.lineTo(W + 20, H); c.fill(); }; hill(188, 22, 300, night ? '#5c2c42' : '#e39a52', 1); hill(148, 14, 210, night ? '#4a2234' : '#c26a33', 3.2); if (night) for (let i = 0; i < 70; i++) disc(c, hash(i, 1) * W, hash(i, 2) * (H - 250 * k), 0.7 + hash(i, 3), `rgba(255,235,215,${(0.25 + 0.4 * hash(i, 4) * (0.6 + 0.4 * Math.sin(t * 1.3 + i))).toFixed(2)})`);
      for (const [px, s] of [[0.04, 1], [0.9, 1.2], [0.72, 0.7]]) { const x = px * W, y = H - (172 + G) * k; line(c, [[x, y + 20 * k], [x + 4 * k, y - 60 * s * k]], night ? '#241019' : '#7a4527', 6 * s * k); oval(c, x + 4 * k, y - 66 * s * k, 62 * s * k, 13 * s * k, night ? '#2f1622' : '#8f8f3f'); oval(c, x - 18 * k, y - 56 * s * k, 34 * s * k, 9 * s * k, night ? '#271019' : '#7d7f38'); }
      box(c, 0, H - land, W, land, night ? '#351824' : '#9c4d1d');
      spots.map((s, i) => [s, i]).sort((a, b) => a[0].y - b[0].y).forEach(([s, i]) => { oval(c, s.x, s.y + 3 * k, 44 * k, 13 * k, night ? '#4a2331' : '#7a3a14'); oval(c, s.x, s.y + 1 * k, 34 * k, 9 * k, night ? '#17080e' : '#3a1b0e'); const top = meerkat(c, s.x, s.y + 6 * k, k, up[i], i, t); oval(c, s.x - 26 * k, s.y + 8 * k, 16 * k, 7 * k, night ? '#6e3a48' : '#c9713a'); oval(c, s.x + 24 * k, s.y + 9 * k, 19 * k, 7 * k, night ? '#6e3a48' : '#c9713a'); const on = !empty && hits.includes(i); words(c, ALL[i][0], s.x, s.y + (W < 820 ? 24 : 30) * (W < 820 ? 0.9 : k), W < 820 ? 11.5 : 15 * k, on || empty ? '#fff3dc' : 'rgba(255,243,220,.62)'); if (i === opened && hop < 1.6) { c.globalAlpha = clamp(1.6 - hop); words(c, 'here!', s.x + 46 * k, s.y - top + 8 * k, 17 * k, night ? '#ffd9a8' : '#5a2a12', { weight: 700 }); c.globalAlpha = 1; } });
    },
  };
  find(); if (!STILL) input.value = ''; return run(scene);
}
