// A photo booth, and everybody who wants a face queues for it. One goes in, the curtain closes, it flashes four times, and the strip
// comes out: a name, a face and a job. Press somebody in the queue and they are next.
import { facts } from '../markup.js';
import { STILL, clamp, ease, isDark, lerp, timeline } from '../scene.js';

const QUEUE = [
  { id: 'scout', body: 'Crab', name: 'Scout', job: 'Release captain', does: 'Gets each release out the door: notes, checks, builds and the go/no-go call with you.' },
  { id: 'pip', body: 'Squid', name: 'Pip', job: 'CI fixer', does: 'Watches failing checks on your branches, explains the cause and proposes a fix.' },
  { id: 'cleo', body: 'Cat', name: 'Cleo', job: 'PR reviewer', does: 'Reviews the pull requests you are asked to look at and drafts comments for you to send.' },
  { id: 'atlas', body: 'Robot', name: 'Atlas', job: 'Machine caretaker', does: 'Keeps your Machines healthy: disk space, updates and sessions that got stuck.' },
  { id: 'fern', body: 'Bean', name: 'Fern', job: 'Dependency gardener', does: 'Keeps dependencies current: one pull request per group, tests run first.' },
  { id: 'nova', body: 'UFO', name: 'Nova', job: 'Deploy watcher', does: 'Watches each new version go live, and tells you when a check fails.' },
  { id: 'echo', body: 'Ghost', name: 'Echo', job: 'Docs keeper', does: 'Finds pages that no longer match the code and opens a docs pull request.' },
  { id: 'remy', body: 'Pup', name: 'Remy', job: 'Support desk', does: 'Answers questions in a Discord or Telegram channel and hands real bugs to you.' },
];
/** The four photos: how it looks when it has time, wants something, works, and is done. */
const POSES = [['quiet', 0.4, 0], ['needsYou', 0, 0], ['working', -0.4, 450], ['done', 0, 640]], BACK = ['#ffd36b', '#8fd0ee', '#ffb3a0', '#a8dba0'];
const IN = 1, OPEN = 1.3, FLASH = [1.8, 2.25, 2.7, 3.15], PRINT = 3.5, REST = 9;
const CAMERA = ['....###....', '###########', '#..........', '#...###...#', '#..#...#..#', '#..#...#..#', '#...###...#', '###########'];

export const html = `<div class="pb"><div class="pb__a"><canvas aria-hidden="true"></canvas><i class="pb__b"></i>
  <div class="pb__n" aria-live="polite">${QUEUE.map((b, i) => `<p${i ? '' : ' data-on'}><b>${b.name}</b><span>${b.job}</span><small>${b.does}</small></p>`).join('')}</div>
  <div class="pb__q" role="group" aria-label="Choose a face">${QUEUE.map((b, i) => `<button type="button" aria-pressed="${!i}"><i></i><span>${b.body}</span></button>`).join('')}</div></div>
  ${facts([['Or let it draw itself', 'Say “make yourself a cat”. Whatever you choose, only its face changes.'], ['As lively as you like', 'Bot motion is Lively, Reactions only or Still.'], ['Faces show what’s happening', 'They stand at the top of My work, in a scrolling row or a grid. Hide them in the View menu.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.pb'), area = el.querySelector('.pb__a'), booth = el.querySelector('.pb__b'), names = [...el.querySelectorAll('.pb__n p')], keys = [...el.querySelectorAll('.pb__q button')]; let now = 0, was = -1, since = -99, held = false, at;
  import('./pixels.js').then(({ bot, drawing, hop, picture, rehearse, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = { b: spot(area, me, booth), q: keys.map((k) => spot(area, me, k.firstElementChild)) }; };
    const floor = (y) => { const [a, b] = isDark() ? ['#2b2622', '#3a332d'] : ['#d9cebd', '#eee6d8']; for (let j = 0; j < 2; j++) for (let x = -(j * 8); x < me.W; x += 16) { me.box(x, y + j * 4, 8, 4, a); me.box(x + 8, y + j * 4, 8, 4, b); } };
    /** The booth: its sign, the seat behind the curtain, samples on the wall, and the slot the strip comes out of. */
    function cabin(x, y, s, t) {
      const lit = FLASH.some((f) => s > f && s < f + 0.13), shut = STILL ? 0 : s < 0.35 ? s / 0.35 : s < OPEN ? 1 : 1 - clamp((s - OPEN) / 0.3), L = x + 12, T = y - 88, wide = 48, tall = 60;
      me.box(x + 8, y - 116, 70, 16, '#2a1712'); picture(me, CAMERA, x + 37, y - 112, { '#': '#ffe9ad' }); for (let i = 0; i < 6; i++) me.box(x + 12 + i * 4, y - 109, 2, 2, Math.floor(t * 3 + i) % 3 ? '#8a5a2a' : '#ffd36b'), me.box(x + 52 + i * 4, y - 109, 2, 2, Math.floor(t * 3 - i + 60) % 3 ? '#8a5a2a' : '#ffd36b');
      me.box(x, y - 100, 86, 100, '#d14b38'); me.box(x, y - 100, 86, 3, '#e8705c'); me.box(x + 82, y - 97, 4, 97, '#a93727'); me.box(x, y - 14, 82, 2, '#a93727');
      me.box(L - 2, T - 2, wide + 4, tall + 4, '#7c2619'); me.box(L, T, wide, tall, lit ? '#ffffff' : '#f3d9a4'); me.box(L, T + tall - 6, wide, 6, lit ? '#fff3d0' : '#d8b878'); me.box(L + 14, T + tall - 9, 20, 9, '#7c4a26');
      c.save(); c.beginPath(); c.rect(L, T, wide, tall); c.clip(); const who = s < OPEN ? -1 : now, shot = FLASH.findLastIndex((f) => s > f - 0.35), pose = shot < 0 || s > PRINT ? ['quiet', 0, 0] : POSES[shot];
      if (STILL || who >= 0) bot(c, QUEUE[now].id, { x: L + wide / 2, y: T + tall - 8, mood: pose[0], yaw: pose[1], t: pose[2], ...(STILL || s > PRINT + 1 ? {} : hop(s - PRINT, 5)) });
      const drape = Math.round(lerp(9, wide, shut)); for (let i = 0; i < drape; i++) me.box(L + i, T, 1, tall - 2 + (i % 4 < 2 ? 1 : 0), ['#8e2f86', '#a63d9c', '#b84fae', '#a63d9c'][i % 4]); c.restore(); me.box(L - 1, T, wide + 2, 2, '#ffe9ad');
      for (let i = 0; i < 4; i++) { me.box(x + 66, y - 86 + i * 13, 11, 11, '#fbf6ea'); me.box(x + 67, y - 85 + i * 13, 9, 7, BACK[(i + 1) % 4]); me.box(x + 70, y - 83 + i * 13, 3, 4, ['#6a4fd0', '#3aa79c', '#d14b38', '#d18a2c'][i]); }
      if (lit) { c.globalAlpha = 0.22; for (let i = 0; i < 5; i++) me.box(L - 8 - i * 5, y - 24 + i * 5, wide + 16 + i * 10, 5, '#fff7dc'); c.globalAlpha = 1; }
      // The strip hangs from its slot
      const X = x + 92, out = STILL ? 1 : ease((s - PRINT) / 0.8), old = s < PRINT ? was : now, down = s < PRINT ? 1 - ease(s / 0.3) : out; me.box(X - 6, y - 98, 40, 8, '#a93727'); me.box(X - 3, y - 92, 34, 2, '#1b1210');
      if (old >= 0 && down > 0.01) { c.save(); c.beginPath(); c.rect(X - 3, y - 90, 34, 95); c.clip(); const top = Math.round(y - 90 - 88 * (1 - down)); me.box(X - 2, top, 32, 86, '#fbf6ea'); POSES.forEach(([mood, yaw, ms], i) => { const d = drawing(QUEUE[old].id, mood, yaw, ms), py = top + 1 + i * 21; me.box(X, py, 28, 19, BACK[i]); const n = Math.min(19, d.feet - d.top); c.drawImage(d.canvas, 6, d.top + Math.round(Math.max(0, d.feet - d.top - 19) * 0.45), 28, n, X, py + 19 - n, 28, n); }); c.restore(); }
    }
    place(); scene = timeline({ el: area, still: 20, frame(t) {
      if (!me.W || !at) return; const s = STILL ? 99 : t - since; if (!STILL && !held && s > REST && t > 0.3) return void call((now + 1) % QUEUE.length); me.clear();
      new Set([at.b.y, ...at.q.map((q) => q.y)]).forEach(floor); cabin(at.b.l, at.b.y, s, t);
      const door = at.b.l + 36, walk = (i, k) => { const q = at.q[i]; return [lerp(q.x, door, k), lerp(q.y, at.b.y, k)]; };
      QUEUE.forEach((b, i) => { if (i === now && (s >= IN || STILL)) return; const going = i === now, home = i === was && s < IN, k = going ? ease(s / IN) : home ? 1 - ease(s / IN) : 0, [x, y] = walk(i, k); if (going && k > 0.97) return;
        const step = STILL ? 0 : k > 0 && k < 1 ? Math.abs(Math.sin(t * 16)) * 3 : 0, peek = Math.sin(t * 0.5 + i * 2) > 0.55 && k === 0; bot(c, b.id, { x, y, mood: going || home ? 'working' : 'quiet', t: t * 1000, yaw: going ? -0.4 : home ? 0.4 : peek ? 0.4 : -0.4, lift: step }); });
    } });
    const call = (i) => { if (i === now) { was = -1; } else was = now; now = i; since = scene.t; keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); names.forEach((n, k) => n.toggleAttribute('data-on', k === i)); scene.redraw(); };
    keys.forEach((k, i) => { k.onclick = () => { held = true; call(i); }; });
    if (!STILL) rehearse(QUEUE.flatMap((b) => [...POSES.map(([m, y, ms]) => [b.id, m, y, ms]), [b.id, 'quiet', 0, 0], [b.id, 'quiet', -0.4, 0], [b.id, 'working', -0.4, 0], [b.id, 'working', 0.4, 0], [b.id, 'working', 0.4, 450]]));
    scene.redraw();
  });
}
