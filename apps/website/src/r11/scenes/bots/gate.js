// A Bot you taught goes through a gate and comes out as a copy for each teammate. What may come along rides on the belt; keys and private things go back to you.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';

/** `lock` is something that never travels. `art` is its picture on the belt. */
const THINGS = [
  { name: 'Its instructions', art: 'page', go: true }, { name: 'Your GitHub key', art: 'key', lock: true },
  { name: '“Ask before TestFlight”', art: 'note', go: true }, { name: 'Your conversations', art: 'chat', lock: true },
  { name: 'Three skills', art: 'star', go: true }, { name: '“You’re never up before nine”', art: 'heart', go: false },
  { name: 'The Friday schedule, switched off', art: 'clock', go: true },
];
const TEAM = [['maya', 'Maya'], ['jonas', 'Jonas'], ['priya', 'Priya']];
const ART = {
  page: ['wwwwwww..', 'wddddwww.', 'wwwwwwwww', 'wdddddddw', 'wwwwwwwww', 'wddddddww', 'wwwwwwwww', 'wdddddddw', 'wwwwwwwww'], key: ['.yyy......', 'yy.yy.....', 'y...yyyyyy', 'yy.yy..y.y', '.yyy......'],
  note: ['ggggggggg', 'gdddddddg', 'ggggggggg', 'gdddddggg', 'ggggggggg', 'gddddddgg', 'ggggggggg'], chat: ['bbbbbbbbbb', 'bbbbbbbbbb', 'bwbbwbbwbb', 'bbbbbbbbbb', 'bbbbbbbbbb', '..bb......', '..b.......'],
  star: ['....o....', '....o....', '...ooo...', 'ooooooooo', '..ooooo..', '..ooooo..', '.oo...oo.', '.o.....o.'], heart: ['.rr...rr.', 'rrrr.rrrr', 'rrrrrrrrr', '.rrrrrrr.', '..rrrrr..', '...rrr...', '....r....'], clock: ['..ddddd..', '.dwwwwwd.', 'dwwwdwwwd', 'dwwwdwwwd', 'dwwwdddwd', 'dwwwwwwwd', '.dwwwwwd.', '..ddddd..'],
};
const PAINT = { w: '#ffffff', d: '#4a4266', y: '#e0a21a', g: '#6fc48b', b: '#6d8cf0', o: '#f2803e', r: '#e65f7c' };
const chip = (t, i) => (t.lock ? `<li data-i="${i}"><span>${t.name}<small>Always yours</small></span></li>` : `<li data-i="${i}"><button type="button" aria-pressed="${t.go}">${t.name}</button></li>`);
const list = (go) => THINGS.map((t, i) => (!!t.go === go ? chip(t, i) : '')).join('');

export const html = `<div class="gt"><div class="gt__l"><div><h3>Stays with you</h3><ul data-go="false">${list(false)}</ul></div><div><h3>Goes along</h3><ul data-go="true">${list(true)}</ul></div></div>
  <div class="gt__s"><canvas aria-hidden="true"></canvas></div><ul class="gt__n">${TEAM.map(([, name], i) => `<li style="--i:${i}"><b>${name}</b><span>own Machine, own accounts</span></li>`).join('')}</ul><p class="gt__b"><button type="button" class="go">Give a copy</button></p></div>`;

const EVERY = 0.95, OPEN = 1.2 + THINGS.length * EVERY + 1.2, LENGTH = OPEN + 11;
export function mount(host) {
  const el = host.querySelector('.gt'), goes = THINGS.map((t) => !!t.go), lists = { true: el.querySelector('[data-go="true"]'), false: el.querySelector('[data-go="false"]') }, names = [...el.querySelectorAll('.gt__n li')], give = el.querySelector('.gt__b button');
  import('./pixels.js').then(({ bot, hop, picture, stage }) => {
    let scene; const me = stage(el.querySelector('canvas'), (w) => (w < 520 ? 1.5 : w < 820 ? 2 : w < 1700 ? 3 : 3.5), () => scene?.redraw());
    scene = timeline({ el, len: LENGTH, still: OPEN + 6, frame(t) {
      if (!me.W) return; me.clear(); const W = me.W, y = me.H - 9, small = W < 300, gate = Math.round(W * (small ? 0.38 : 0.44)), home = Math.round(W * (small ? 0.1 : 0.12)), speed = 34, open = t > OPEN;
      me.box(0, y, W, 9, '#3d3562'); me.box(0, y, W, 1, '#6a60a0'); for (let x = -12 + ((t * speed * 0.35) % 12); x < W; x += 12) me.box(x, y + 4, 7, 2, '#574d86');
      // The gate, its far side first.
      me.box(gate + 9, y - 52, 5, 52, '#8d82c4'); 
      let kept = 0;
      THINGS.forEach((thing, i) => {
        const s = t - 1.2 - i * EVERY, rows = ART[thing.art], h = rows.length, w = rows[0].length, reach = 1.7, back = !goes[i], slot = back ? kept++ : 0; if (s < 0 && !STILL) return;
        const x0 = home + 22, stop = gate - 14; if (s < reach) { picture(me, rows, lerp(x0, stop, s / reach), y - h, PAINT); return; }
        if (back) { const k = STILL ? 1 : ease((s - reach) / 0.7), row = small ? 2 : 3, tx = home + (small ? 16 : 19) + (slot % row) * 11, ty = y - h - Math.floor(slot / row) * 9; picture(me, rows, lerp(stop, tx, k), lerp(y - h, ty, k) - Math.sin(k * Math.PI) * 26, PAINT); } else if (s < reach + 0.5) picture(me, rows, lerp(stop, gate + 4, (s - reach) / 0.5), y - h, PAINT);
      });
      // Everybody's own computer. It wakes up when their copy arrives.
      const seat = (i) => W * (small ? [0.57, 0.74, 0.905] : [0.6, 0.75, 0.9])[i];
      if (!small) TEAM.forEach((_, i) => { const x = Math.round(seat(i)) + 26, lit = names[i].hasAttribute('data-on'); me.box(x - 9, y - 17, 18, 13, '#6a60a0'); me.box(x - 8, y - 16, 16, 11, lit ? '#241f42' : '#a99fe0'); me.box(x - 2, y - 4, 4, 2, '#6a60a0'); me.box(x - 6, y - 2, 12, 2, '#6a60a0'); if (lit) for (let j = 0; j < 4; j++) { const n = Math.floor(t * 2.4) + j; me.box(x - 6, y - 14 + j * 2, 3 + ((n * 7 + i * 5) % 8), 1, ['#6fc48b', '#4fcfca', '#e39bf5'][i]); } });
      TEAM.forEach(([id], i) => {
        const order = TEAM.length - 1 - i, s = t - OPEN - order * 1.1, end = seat(i), walk = Math.max(0.01, (end - gate) / 40), k = STILL ? 1 : clamp(s / walk); names[i].toggleAttribute('data-on', k >= 1); if (s <= 0) return;
        const x = lerp(gate, end, k), there = k >= 1, cheer = there && s - walk < 1.9; me.c.save(); me.c.beginPath(); me.c.rect(gate + 1, 0, W, me.H); me.c.clip();
        bot(me.c, id, { x, y, mood: !there ? 'working' : cheer ? 'done' : 'quiet', t: there ? (s - walk) * 1000 : s * 1000, yaw: there ? 0 : 0.5, ...(STILL ? {} : there ? hop(s - walk, 8) : { lift: Math.abs(Math.sin(s * 8)) * 2 }) }); me.c.restore();
      });
      // The near side covers what is inside it; its lamp says yes or no.
      const last = Math.floor((t - 1.2 - 1.7) / EVERY), refused = !open && last >= 0 && last < THINGS.length && !goes[last]; me.box(gate - 14, y - 52, 24, 52, '#a99fe0'); me.box(gate - 14, y - 52, 24, 2, '#c9c1f2'); me.box(gate - 9, y - 38, 14, 38, '#241f42'); me.box(gate - 5, y - 47, 6, 5, open || !refused ? '#3fae6d' : '#e65f7c');
      bot(me.c, 'scout', { x: home, y, mood: open ? 'quiet' : t < 1.2 ? 'needsYou' : refused ? 'failed' : 'quiet', yaw: 0.5, ...(STILL ? {} : hop(t - 0.2, 6)) });
    } });
    const again = () => { scene.t = STILL ? OPEN + 6 : 0; scene.redraw(); };
    el.querySelectorAll('.gt__l button').forEach((b) => { b.onclick = () => { const li = b.parentElement, i = +li.dataset.i; goes[i] = !goes[i]; b.setAttribute('aria-pressed', String(goes[i])); const to = lists[goes[i]]; to.insertBefore(li, [...to.children].find((n) => +n.dataset.i > i) ?? null); b.focus(); again(); }; });
    give.onclick = again;
  });
}
