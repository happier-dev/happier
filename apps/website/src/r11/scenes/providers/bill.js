// The bill at the end of a dinner. Four purses sit at one long table; the agent that did the work brings the bill and puts it down in front of
// exactly one of them. The fourth, your own login, never gets it. Press a purse and it takes over the next round.
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { C, box, disc, line, logos, oval, patience, plate, poly, put, robot, signs, speak } from './parts.js';

export const GUESTS = [
  { id: 'codex', name: 'ChatGPT', of: 'Work pool', by: 'codex', paint: '#e0694b', session: 'Pairing retry loop', at: 'happier · main', ask: 'Tighten the pairing retry loop and add a test for the timeout path.', model: 'Codex · gpt-6', effort: 'Reasoning High', via: 'ChatGPT Work pool', left: '5h 62% left, expiring first', kids: 'Same source: subagents, plans and reviews use the same pool', fails: 'Moves to another pool account, or waits for the reset' },
  { id: 'vercel', name: 'Vercel', of: 'AI Gateway', by: 'claude', paint: '#4f63c9', session: 'Plans table copy', at: 'website', ask: 'Rewrite the plans table so the yearly price reads first.', model: 'Claude Code · Sonnet 5.5', effort: 'Reasoning Standard', via: 'Vercel AI Gateway (Acme Team)', left: '$41.80 credits left', kids: 'Same source: compatible attached Sessions inherit this route', fails: 'Stops and tells you why if the gateway is down' },
  { id: 'ollama', name: 'Ollama', of: 'mac-studio', by: 'opencode', paint: '#d79a34', session: 'Offline docs search', at: 'docs', ask: 'Index the docs folder and answer from it. No network. 214 pages.', model: 'OpenCode · qwen2.5-coder', effort: 'Thinking and tool calling detected', via: 'Local Ollama on mac-studio', left: '$0, confirmed for this machine', kids: 'Same source: stays on mac-studio, never another machine', fails: 'Stops and tells you why if mac-studio sleeps' },
];
const row = (dt, b, small) => `<div><dt>${dt}</dt><dd><b>${b}</b><span>${small}</span></dd></div>`;
const paper = (g, i) => `<article${i ? '' : ' data-on'}><header><b>${g.session}</b><span>${g.at}</span></header><p>${g.ask}</p><dl>${row('Model', g.model, g.effort)}${row('Runs through', g.via, g.left)}${row('Subagents', g.kids.split(': ')[0], g.kids.split(': ')[1])}${row('If it fails', 'Never bills your own login', g.fails)}</dl></article>`;
export const html = `<div class="mp-b"><canvas aria-hidden="true"></canvas><div class="mp-b__g" role="group" aria-label="Who pays for this session">${GUESTS.map((g, i) => `<button type="button" aria-pressed="${!i}"><b>${g.name}</b><span>${g.of}</span></button>`).join('')}<p><b>Your own login</b><span>keeps its purse shut</span></p></div><div class="mp-b__p">${GUESTS.map(paper).join('')}</div></div>`;

const STAY = 4.4;

export function mount(host) {
  const el = host.querySelector('.mp-b'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], cards = [...keys, el.querySelector('.mp-b__g p')], sheet = el.querySelector('.mp-b__p'), bills = [...sheet.children], quiet = patience(9);
  let W, H, k, small, faces, badges, back, top, spots = [], who = 0, was = 0, since = 9, by = 0;
  const pay = (i) => { if (i === who) return; was = who; who = i; since = 0; keys.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); };
  keys.forEach((b, i) => { b.onclick = () => { pay(i); if (STILL) { since = 9; } quiet.wait(sheet); scene.redraw(); }; });

  /** A purse with eyes. `open` lifts its frame, `look` is where it looks, `shut` presses its eyes together. */
  function purse(c, x, y, s, paint, badge, { open = 0, look = 0, shut = false, up = 0 } = {}) {
    c.save(); c.translate(x, y - up); c.scale(s, s);
    c.fillStyle = paint; c.beginPath(); c.moveTo(-54, -88); c.bezierCurveTo(-92, -62, -88, 10, -58, 14); c.lineTo(58, 14); c.bezierCurveTo(88, 10, 92, -62, 54, -88); c.closePath(); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.35)'; c.setLineDash([6, 6]); c.lineWidth = 2; c.beginPath(); c.moveTo(-62, -70); c.bezierCurveTo(-82, -48, -78, 2, -54, 6); c.stroke(); c.beginPath(); c.moveTo(62, -70); c.bezierCurveTo(82, -48, 78, 2, 54, 6); c.stroke(); c.setLineDash([]);
    if (open > 0.02) { oval(c, 0, -90, 50, 13 * open + 3, '#2a1a14'); } c.save(); c.translate(0, -88); c.rotate(0); c.strokeStyle = '#f0c04f'; c.lineWidth = 9; c.lineCap = 'round'; c.beginPath(); c.moveTo(-54, 0); c.quadraticCurveTo(0, 8 + 8 * open, 54, 0); c.stroke(); c.beginPath(); c.moveTo(-54, 0); c.quadraticCurveTo(0, -8 - 34 * open, 54, 0); c.stroke(); const lift = -4 - 17 * open; disc(c, -8, lift - 9, 8, '#ffd873'); disc(c, 8, lift - 9, 8, '#f0c04f'); c.restore();
    for (const d of [-22, 22]) { if (shut) { line(c, [[d - 9, -54], [d, -50], [d + 9, -54]], '#1d1a22', 4); } else { disc(c, d, -54, 13, '#fff'); disc(c, d + look * 5, -53, 6, '#1d1a22'); } }
    disc(c, 0, -16, 22, '#fffaf0'); if (badge) put(c, badge, 0, -16, 26); c.restore();
  }
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#143a33' : '#1f5b4e'); c.fillStyle = 'rgba(255,255,255,.035)'; for (let x = 0; x < W; x += 56) c.fillRect(x, 4, 28, top); box(c, 0, 0, W, 5 * k, '#e2b25a');
    box(c, 0, top - 14 * k, W, H, '#7a4a2c'); const cloth = '#f3ead9', deep = '#e2d5bf'; box(c, 0, top - 14 * k, W, H - top - 4 * k, cloth);
    for (let x = -20, i = 0; x < W + 60; x += 88 * k, i++) { c.fillStyle = i % 2 ? deep : cloth; c.beginPath(); c.moveTo(x, top + 10 * k); c.lineTo(x + 44 * k, top + 10 * k); c.lineTo(x + 58 * k, H - 28 * k); c.quadraticCurveTo(x + 22 * k, H - 4 * k, x - 14 * k, H - 28 * k); c.fill(); }
    box(c, 0, top - 14 * k, W, 24 * k, '#fffaf0'); c.fillStyle = 'rgba(60,40,20,.12)'; c.fillRect(0, top + 9 * k, W, 3 * k);
    spots.forEach((x, i) => { oval(c, x + (small ? 0 : 92 * k), top - 4 * k, (small ? 0 : 38) * k, 7 * k, '#d8dfe8'); if (!small) { oval(c, x + 92 * k, top - 6 * k, 25 * k, 4 * k, '#fff'); line(c, [[x + 142 * k, top - 5 * k], [x + 176 * k, top - 5 * k]], '#a8b2c4', 3 * k); } });
  }
  const scene = {
    el, canvas, still: 5, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.62 : clamp(W / 1700, 0.8, 1.02); top = small ? 186 : 236 * k; const span = small ? W : Math.min(W, 1560), a = (W - span) / 2;
      spots = [0, 1, 2, 3].map((i) => a + ((i + 0.5) / 4) * span); [faces, badges] = await Promise.all([logos(44 * dpr), signs(['codex', 'vercel', 'ollama'], 52 * dpr, '#1d2140')]); back = plate(W, H, dpr, build);
      cards.forEach((b, i) => { const wide = small ? W / 4 - 4 : 180 * k; Object.assign(b.style, { left: `${spots[i] - wide / 2}px`, width: `${wide}px`, top: `${top - 124 * k * (small ? 1 : 1)}px`, height: `${(small ? 124 * k + 54 : 124 * k + 58)}px` }); });
      by = spots[who]; sheet.style.top = `${top + 62}px`;
    },
    frame(c, t, dt) {
      since += dt; const calm = quiet.over(dt); if (!STILL && calm && since > STAY) pay((who + 1) % 3);
      c.drawImage(back, 0, 0, W, H); const walk = ease(since / 0.75), x = lerp(spots[was], spots[who], walk), landed = ease((since - 0.55) / 0.35); by = x;
      // One lamp for each guest; the one who pays sits in the light.
      spots.forEach((sx, i) => { const on = i === who ? landed : i === was ? 1 - ease(since / 0.4) : 0, ly = (small ? 34 : 56) * k; c.fillStyle = `rgba(255,226,150,${(0.05 + on * 0.24).toFixed(3)})`; poly(c, [[sx - 26 * k, ly], [sx + 26 * k, ly], [sx + (small ? 78 : 140) * k, top - 14 * k], [sx - (small ? 78 : 140) * k, top - 14 * k]], c.fillStyle); line(c, [[sx, 0], [sx, ly - 14 * k]], '#0d2a25', 3); poly(c, [[sx - 12 * k, ly - 24 * k], [sx + 12 * k, ly - 24 * k], [sx + 34 * k, ly], [sx - 34 * k, ly]], '#e0694b'); oval(c, sx, ly, 14 * k, 5 * k, on > 0.5 ? '#ffe9a6' : '#a98c5b'); });
      const s = (small ? 0.88 : 1.02) * k, base = top - 18 * k;
      // The agent walks along behind them with the tray.
      const wx = x - (small ? 0 : 152) * k, wy = base + Math.abs(Math.sin(walk * Math.PI * 5)) * -6 * k * (walk < 1 ? 1 : 0), agent = GUESTS[walk > 0.5 ? who : was].by; if (!small) { robot(c, agent, wx, wy, 150 * k, faces, { arms: [[wx - 50 * k, wy - 34 * k], [wx + 60 * k, wy - 112 * k]] }); for (const d of [-1, 1]) poly(c, [[wx, wy - 60 * k], [wx + d * 15 * k, wy - 68 * k], [wx + d * 15 * k, wy - 52 * k]], C.red); oval(c, wx + 66 * k, wy - 120 * k, 40 * k, 6 * k, '#dfe5ee'); if (walk < 0.96) { c.save(); c.translate(wx + 66 * k, wy - 124 * k); c.rotate(-0.08); box(c, -20 * k, -34 * k, 40 * k, 34 * k, '#fffdf4', 2); for (let i = 0; i < 3; i++) line(c, [[-13 * k, (-26 + i * 8) * k], [(i === 2 ? 2 : 12) * k, (-26 + i * 8) * k]], '#c9bb9a', 2.4 * k); c.restore(); } }
      GUESTS.forEach((g, i) => { const on = i === who ? landed : 0, pop = i === who ? clamp((since - 0.8) / 0.7) : 0, hop = on * Math.abs(Math.sin(since * 2.2)) * 3 * k; purse(c, spots[i], base, s, g.paint, badges[g.id], { open: on * (g.id === 'ollama' ? 0.35 : 1), look: Math.sign(Math.round((x - spots[i]) / 60)) * 0.8, up: hop });
        // A coin jumps out, except where there is nothing to pay.
        if (i === who && pop > 0 && pop < 1 && g.id !== 'ollama') { const cx = spots[i] + lerp(0, small ? 0 : 60 * k, pop), cy = base - 96 * s - Math.sin(pop * Math.PI) * 60 * k; disc(c, cx, cy, 11 * k, '#f0c04f'); disc(c, cx, cy, 7 * k, '#ffe08a'); } });
      // Your own login: shut, and behind the menu while the bill goes round.
      const mx = spots[3], peek = Math.sin(t * 0.8) > 0.3 ? 1 : 0; purse(c, mx, base, s, '#8a6bb8', null, { shut: !peek, look: -0.9 }); c.save(); c.translate(mx, base - 6 * k); c.scale(s, s); box(c, -50, -34, 100, 62, '#7b2f35', 5); box(c, -44, -28, 88, 50, '#8d3a40', 4); c.fillStyle = '#f0d9a8'; c.font = '600 17px Inter'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('Menu', 0, -3); disc(c, -50, -2, 9, '#8a6bb8'); disc(c, 50, -2, 9, '#8a6bb8'); c.restore();
      box(c, 0, top - 14 * k, W, 5 * k, '#fffaf0');
      // The paper itself is on the page: it slides over the cloth, then says the next one.
      const wide = sheet.offsetWidth, px = clamp(x, wide / 2 + 14, W - wide / 2 - 14); sheet.style.transform = `translateX(${(px - wide / 2).toFixed(1)}px) rotate(${(small ? 0 : -1.2 + Math.sin(walk * Math.PI) * 3).toFixed(2)}deg)`; const show = walk > 0.5 ? who : was; bills.forEach((b, i) => { if (('on' in b.dataset) !== (i === show)) b.toggleAttribute('data-on', i === show); });
    },
  };
  return run(scene);
}
