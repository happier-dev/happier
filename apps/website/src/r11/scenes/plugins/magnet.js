// A magnet over everything your agents already have. What it passes jumps up to it, as a copy: the piece on the floor stays where it was.
// It follows your pointer; press a piece and it goes there.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { icon } from '../../engines/aui.js';
import { line, sign, speak } from './parts.js';

const FOUND = [
  { name: 'Playwright', art: sign('playwright', 20), what: 'MCP server', in: 'in Claude Code, mac-studio' }, { name: 'frontend-design', art: icon('book', 18), what: 'Skill', in: 'in ~/.claude/skills' }, { name: 'Filesystem', art: icon('folder', 18), what: 'MCP server', in: 'in Codex, vps-fra' },
  { name: 'Sentry', art: sign('sentry', 20), what: 'MCP server', in: 'in Cursor, MacBook Pro' }, { name: 'changelog', art: icon('book', 18), what: 'Skill', in: 'in ~/.codex/skills' },
];
const N = FOUND.length, says = (n) => (n ? `<b>${n} adopted.</b> Every agent has ${n === 1 ? 'it' : 'them'}, and your own files stay as they were.` : '<b>Found, and nothing changed.</b> Happier only reads.');
const piece = (f, i) => `<span class="mg__i" style="--r:${[-4, 3, -2, 5, -3][i]}deg">${f.art}${f.name}</span>`;
const LEAVES = ['#c98a3a', '#7a9a55', '#b8593a', '#8a7a5a'];

export const html = `<div class="mg"><div class="mg__a"><div class="mg__m" aria-hidden="true" style="transform:translate(50vw, 0)"><svg viewBox="0 0 150 190"><path class="c" d="M75 -60V20"/><path class="r" d="M34 132V80a41 41 0 0 1 82 0v52"/><path class="s" d="M15 132h38v36H15zM97 132h38v36H97z"/></svg></div>
    ${Array.from({ length: 26 }, (_, i) => `<i class="mg__l" aria-hidden="true" style="left:${(hash(i, 1) * 100).toFixed(1)}%;--c:${LEAVES[i % 4]};transform:rotate(${Math.round((hash(i, 2) - 0.5) * 70)}deg)"></i>`).join('')}
    <ul>${FOUND.map((f, i) => `<li><button type="button" aria-label="Adopt ${f.name}">${piece(f, i)}<small>${f.what}<br>${f.in}</small></button></li>`).join('')}</ul></div>${line([0, 1, 2, 3, 4, 5].map(says), 5)}</div>`;

export function mount(host) {
  const el = host.querySelector('.mg'), area = el.querySelector('.mg__a'), magnet = el.querySelector('.mg__m'), buttons = [...el.querySelectorAll('li button')], say = el.querySelector('.pl-s span');
  let x = -120, want = null, speed = 0, caught = [], rest = 0, shown = -1;
  /** A phone shows three of the five, and hangs them closer together. */
  const wide = innerWidth < 820 ? 0.5 : 1;
  const pieces = buttons.map((b, i) => { const copy = b.querySelector('.mg__i').cloneNode(true); copy.classList.add('is-copy'); copy.setAttribute('aria-hidden', 'true'); copy.hidden = true; area.append(copy); return { b, i, copy, home: b.querySelector('.mg__i'), k: 0 }; }).filter((p) => p.b.offsetWidth || !el.offsetWidth);
  const tell = () => { if (shown !== caught.length) { shown = caught.length; speak(say, says(shown), want !== null); } };
  const catchIt = (p) => { if (caught.includes(p)) return; p.slot = caught.length; p.k = 0; caught.push(p); p.copy.hidden = false; };
  /** Pieces hang below the two poles, crosswise and a little untidy. */
  const spot = (p) => [x + [-66, 72, -58, 74, -8][p.slot] * wide, 190 + [0, 12, 46, 60, 94][p.slot]];
  const draw = () => {
    magnet.style.transform = `translate(${x.toFixed(1)}px, 0) rotate(${clamp(-speed * 0.018, -9, 9).toFixed(2)}deg)`;
    const from = area.getBoundingClientRect();
    caught.forEach((p) => { const r = p.home.getBoundingClientRect(), k = ease(p.k), [sx, sy] = spot(p), hx = r.left + r.width / 2 - from.left, hy = r.top + r.height / 2 - from.top, w = p.copy.offsetWidth; p.copy.style.transform = `translate(${(lerp(hx, sx, k) - w / 2).toFixed(1)}px, ${(lerp(hy, sy, k * k) - 26).toFixed(1)}px) rotate(${lerp(0, [-13, 9, -5, 14, -9][p.slot], k).toFixed(1)}deg)`; });
    tell();
  };
  area.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') want = e.clientX - area.getBoundingClientRect().left; });
  pieces.forEach((p) => { p.b.onclick = () => { const r = p.b.getBoundingClientRect(); want = r.left + r.width / 2 - area.getBoundingClientRect().left; if (STILL) { x = want; catchIt(p); p.k = 1; draw(); } }; });
  if (STILL) { x = area.clientWidth / 2; pieces.forEach((p) => { catchIt(p); p.k = 1; }); requestAnimationFrame(draw); return; }
  timeline({ el, frame(t, dt) {
    if (!dt) { draw(); return; }
    const W = area.clientWidth, before = x;
    if (want !== null) x = lerp(x, want, 1 - Math.exp(-dt * 6)); else if (caught.length < pieces.length || rest) x = Math.min(x + dt * Math.max(150, W * 0.14), Math.min(W * 0.9, W - 90));
    speed = lerp(speed, (x - before) / dt, 0.2);
    const from = area.getBoundingClientRect();
    pieces.forEach((p) => { const r = p.home.getBoundingClientRect(); if (Math.abs(r.left + r.width / 2 - from.left - x) < 74) catchIt(p); if (caught.includes(p)) p.k = Math.min(1, p.k + dt * 2.6); });
    // All of them up: a while later it starts again.
    if (caught.length === pieces.length) { rest += dt; if (rest > (want === null ? 5 : 9)) { rest = 0; caught = []; pieces.forEach((p) => { p.copy.hidden = true; }); if (want === null) x = -120; } }
    draw();
  } });
}
