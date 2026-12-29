// Mushrooms. The Bot comes out of the woods with forty of them, your last forty questions, and lays them on a log in heaps: the ones it knows,
// the ones it needs you for, and the red ones it always asks about. Let one kind go into the pan without asking, and take that back when you like.
import { facts } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, lerp, set, timeline } from '../scene.js';

/** The heaps: how many, which mushroom, an example, and what the Bot says about them. */
const HEAPS = [
  { n: 17, kind: 'gold', name: 'Delivery', eg: '“When does my bread come?”', state: 'I know this' },
  { n: 9, kind: 'brown', name: 'Opening hours', eg: '“Are you open on Monday?”', state: 'I know this' },
  { n: 8, kind: 'grey', name: 'Nuts', eg: '“Are there nuts in the rye?”', state: 'I need you here', told: 'I know this' },
  { n: 6, kind: 'red', name: 'Money back', eg: '“My loaf arrived flat.”', state: 'I’ll ask you' },
];
const KINDS = { gold: ['#f2a62e', '#ffc65c', '#d98a1a', '#f7d28c'], brown: ['#8d5630', '#ad7143', '#6d3f20', '#f3e3c6'], grey: ['#8f91a6', '#b4b6c8', '#6d6f86', '#e4e2ea'], red: ['#d23a2e', '#ef5f4c', '#a42820', '#fff4e4'] };
const SAY = { lay: 'Forty questions, laid out by your Bot.', ask: 'Delivery it knows by heart. May those answers go out without asking?', go: 'Delivery goes out by itself. It decides which ones those are.', back: 'It asks you first again, from this moment.', told: '“Only the walnut loaf has nuts.” Thank you. That heap is settled.' };
const GO = ['Let delivery go out', 'Ask me first'], TELL = ['Tell it about the nuts', 'It knows about the nuts'], LAID = 2.2;

export const html = `<div class="kn"><div class="kn__a"><canvas aria-hidden="true"></canvas><ol>${HEAPS.map((h) => `<li data-k="${h.kind}"><i class="kn__l"></i><b><i>${h.n}</i>${h.name}</b><span>${h.eg}</span><em>${h.state}</em></li>`).join('')}<li class="kn__pan"><i class="kn__l"></i><b>Goes out</b><span>without asking you</span><em data-kn-n>0</em></li></ol></div>
  <div class="kn__k"><button type="button" class="go ed-reserve"><span>${GO[0]}</span>${reserveHTML(GO)}</button><button type="button" class="ed-reserve"><span>${TELL[0]}</span>${reserveHTML(TELL)}</button></div>
  <p class="kn__s ed-reserve"><span aria-live="polite">${SAY.lay}</span>${reserveHTML(Object.values(SAY))}</p>
  ${facts([['Only your press allows it', 'Say which answers may go out without asking, and the Bot shows what that means. Nothing changes until you press Allow it.'], ['Everything else still asks', 'It decides which answers count as delivery, and its own page says so. The rest keeps the level you gave it.'], ['Taken back in one press', 'Ask me first stands under every answer it sent. It counts from then on; what has gone out stays out.'], ['One answer settles a heap', 'Tell it what it’s missing and the group turns to “I know this”.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.kn'), area = el.querySelector('.kn__a'), cols = [...area.querySelectorAll('li')], count = el.querySelector('[data-kn-n]'), [allow, tell] = el.querySelectorAll('.kn__k button'), says = el.querySelector('.kn__s > span'), nuts = cols[2].querySelector('em');
  let goes = false, told = false, held = false, since = 0, sent = 0, last = -9, at = [], rows = [], glad = -9;
  import('./pixels.js').then(({ bot, hop, rehearse, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = cols.map((li) => ({ ...spot(area, me, li), top: spot(area, me, li.firstElementChild).top })); rows = [...new Set(at.map((a) => a.top))].map((top) => ({ top, end: Math.max(...at.filter((a) => a.top === top).map((a) => a.y)) })); };
    /** One mushroom, its foot at x, y: a cap with light from the left, and what tells the kinds apart. */
    function shroom(kind, x, y, big = 1, tilt = 0) {
      const [cap, light, deep, foot] = KINDS[kind], w = kind === 'brown' ? 13 : 12, X = Math.round(x), Y = Math.round(y);
      if (kind === 'gold') { [[2, 0], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 6]].forEach(([half, up]) => me.box(X - half + tilt * up * 0.2, Y - up - 1, half * 2, 1, up > 4 ? light : cap)); me.box(X - 7, Y - 8, 4, 2, light); me.box(X - 1, Y - 8, 3, 1, cap); me.box(X + 4, Y - 9, 4, 3, light); me.box(X - 2, Y - 5, 1, 4, deep); me.box(X + 1, Y - 5, 1, 4, deep); return; }
      me.box(X - (kind === 'brown' ? 3 : 2), Y - 6, kind === 'brown' ? 6 : 4, 6, foot); me.box(X + 1, Y - 6, 1, 6, '#00000022'); if (kind === 'red') me.box(X - 3, Y - 5, 6, 1, '#ffffff');
      for (let i = 0; i < 6; i++) { const half = Math.round((w / 2) * Math.sqrt(1 - ((i + 0.3) / 6.4) ** 2) * big); me.box(X - half, Y - 7 - i, half * 2, 1, i === 0 ? deep : cap); if (i > 1) me.box(X - half + 1, Y - 7 - i, Math.max(1, Math.round(half * 0.7)), 1, light); }
      if (kind === 'red') for (const [dx, dy] of [[-4, -9], [0, -11], [3, -9], [-1, -8]]) me.box(X + dx, Y + dy, 2, 1, '#ffffff'); if (kind === 'grey') { me.box(X - 3, Y - 10, 1, 1, deep); me.box(X + 1, Y - 9, 1, 1, deep); me.box(X + 3, Y - 10, 1, 1, deep); }
    }
    /** Where the k-th mushroom of a heap lies: rows that get shorter, like a heap does. */
    const row = (k, base) => { let r = 0, left = k; while (left >= base - r && r < base - 1) { left -= base - r; r++; } return [left - (base - r - 1) / 2, r]; };
    const lie = (h, k) => { const base = HEAPS[h].n > 12 ? 6 : HEAPS[h].n > 7 ? 4 : 3, room = at[h].r - at[h].l, [i, r] = row(k, base); return [at[h].x + i * Math.min(13, room / (base + 0.4)) + (hash(k, h) - 0.5) * 2, at[h].top - 3 - r * 8]; };
    function woods(t) {
      const dark = isDark(), y = at[0].top - 2, [far, near, moss, bark, deep] = dark ? ['#4c3a1c', '#2c2110', '#4f6a34', '#5a3f28', '#46301e'] : ['#e3c27c', '#b98a4e', '#8fb05c', '#a87448', '#8a5a34'];
      for (let i = 0; i < me.W / 26; i++) { const x = i * 26 + hash(i, 1) * 16, w = 4 + hash(i, 2) * 6; me.box(x, 0, w, y + 8, far); } for (let i = 0; i < me.W / 90; i++) { const x = i * 90 + hash(i, 5) * 50, w = 11 + hash(i, 6) * 7; me.box(x, 0, w, y + 10, near); me.box(x, 0, 2, y + 10, far); me.box(x - 9, 18 + hash(i, 7) * 26, 10, 3, near); }
      for (let i = 0; i < me.W / 5; i++) { const x = i * 5 + hash(i, 15) * 4, low = 7 + hash(i, 16) * 9 + Math.sin(i * 0.21) * 4; me.box(x - 4, 0, 11, low, dark ? ['#7a4a16', '#8f5a1c', '#6a3d14'][i % 3] : ['#e9a443', '#f0b95a', '#dd8a35'][i % 3]); me.box(x - 1, low, 5, 3, dark ? '#8f5a1c' : '#f0b95a'); }
      for (let i = 0; i < me.W / 22; i++) { const k = STILL ? hash(i, 3) : (t * (0.05 + hash(i, 4) * 0.05) + hash(i, 3)) % 1; me.box(hash(i, 8) * me.W + Math.sin(t * 1.1 + i) * 7, k * y, 3, 2, ['#e8742c', '#f0b03a', '#c94f2a'][i % 3]); }
      for (const { top, end } of rows) { const Y = top - 2, high = Math.max(8, end - Y); me.box(0, Y, me.W, high, bark); me.box(0, Y, me.W, 3, moss); for (let i = 0; i < me.W / 9; i++) me.box(i * 9 + hash(i, 9) * 6, Y + 3, 3 + hash(i, 10) * 5, 1 + hash(i, 11) * 2, moss); for (let i = 0; i < me.W / 44; i++) me.box(hash(i, 12) * me.W, Y + 8 + hash(i, 13) * (high - 10), 10 + hash(i, 14) * 22, 1, deep); } return y;
    }
    /** The pan on its small fire. */
    function pan(t) { const x = at[4].x, y = at[4].top - 2; for (let i = 0; i < 9; i++) { const k = STILL ? 0.4 : (t * 1.7 + hash(i, 20)) % 1; me.box(x - 14 + i * 3.4, y - 3 - k * 7, 3, 4 - k * 2, ['#ff9a2e', '#ffd25a', '#f2602c'][i % 3]); } me.box(x - 18, y - 2, 36, 3, '#5a3d2a'); me.box(x - 20, y - 14, 40, 5, '#30343d'); me.box(x - 17, y - 9, 34, 2, '#22252c'); me.box(x - 20, y - 15, 40, 1, '#6a7280'); me.box(x + 20, y - 13, 20, 3, '#22252c'); for (let i = 0; i < Math.min(sent, 9); i++) shroom('gold', x - 14 + (i % 5) * 7, y - 13 - Math.floor(i / 5) * 4 - (goes && !STILL ? Math.max(0, Math.sin(t * 7 + i * 2)) * 2 : 0)); if (goes && sent) for (let i = 0; i < 3; i++) { const k = STILL ? 0.5 : (t * 0.5 + i / 3) % 1; c.globalAlpha = 0.5 * (1 - k); me.box(x - 8 + i * 8 + Math.sin(t * 2 + i) * 2, y - 26 - k * 26, 3, 5, '#ffffff'); } c.globalAlpha = 1; }
    place(); const EACH = 0.62;
    scene = timeline({ el: area, still: 12, frame(t, dt) {
      if (!me.W || !at.length) return; const s = STILL ? 60 : t; if (!held && !goes && !sent && s > LAID) set(says, SAY.ask); if (!STILL && !held) { if (!goes && s > 3.4 && sent === 0) permit(true); else if (goes && s - since > 6.2) permit(false); }
      if (goes && !STILL && sent < HEAPS[0].n - 3 && t - last > EACH && t - since > 0.5) { last = t; sent++; set(count, String(sent)); } me.clear(); const y = woods(t); pan(t);
      let k = 0; HEAPS.forEach((h, i) => { for (let j = 0; j < h.n; j++, k++) { const gone = i === 0 && j >= h.n - sent, fly = i === 0 && j === h.n - sent ? clamp((t - last) / 0.55) : 1; if (gone && fly >= 1) continue; const [x, my] = lie(i, j); if (gone) { const e = ease(fly); shroom(h.kind, lerp(x, at[4].x, e), lerp(my, at[4].top - 16, e) - Math.sin(e * Math.PI) * 46); continue; }
        const land = clamp((s - 0.3 - k * 0.035) / 0.5), e = ease(land); if (land <= 0) continue; shroom(told && i === 2 ? 'brown' : h.kind, lerp(-20, x, e), lerp(y - 50, my, e) - Math.sin(e * Math.PI) * 30); } });
      // The Bot walks from heap to heap; it stands beside the one it is talking about.
      const wide = me.W > 300, talk = !goes && s < LAID ? 0 : goes ? 0 : told && t - glad < 3 ? 2 : 3, x = at[talk].r - 2 + (wide ? 4 : -2), moving = !STILL && Math.abs(x - (scene?.x ?? x)) > 1; const was = scene?.x ?? x, X = STILL ? x : was + (x - was) * clamp(dt * 4); if (scene) scene.x = X; const happy = t - glad < 1.9;
      bot(c, 'scout', { x: X, y: at[talk].top + 2, mood: happy ? 'done' : moving ? 'working' : !goes && s > LAID ? 'needsYou' : 'quiet', t: happy ? (t - glad) * 1000 : t * 1800, yaw: goes ? 0.4 : -0.4, lift: moving ? Math.abs(Math.sin(t * 14)) * 3 : 0, ...(happy && !STILL ? hop(t - glad, 7) : {}) });
    } });
    const label = (b, text) => set(b.firstElementChild, text);
    function permit(on) { goes = on; since = scene.t; last = scene.t; if (STILL) { sent = on ? 9 : sent; set(count, String(sent)); } label(allow, GO[+on]); set(says, on ? SAY.go : SAY.back); el.toggleAttribute('data-goes', on); scene.redraw(); }
    allow.onclick = () => { held = true; permit(!goes); };
    tell.onclick = () => { held = true; told = true; glad = scene.t; label(tell, TELL[1]); tell.disabled = true; cols[2].dataset.k = 'brown'; set(nuts, HEAPS[2].told); set(says, SAY.told); scene.redraw(); };
    if (!STILL) rehearse([['scout', 'working', -0.4, 0], ['scout', 'working', 0.4, 450], ['scout', 'needsYou', -0.4, 0], ['scout', 'quiet', 0.4, 0]]); scene.redraw();
  });
}
