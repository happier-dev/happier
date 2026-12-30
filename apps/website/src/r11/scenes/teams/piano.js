// One session as one piano, as wide as the screen. Maya and Jules play, and the agent answers by itself: its keys go down with nobody
// at them. Then the music stops at one key, and only the people you allowed may press it. The other keys are yours to try.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap, clamp, ease, hash, lerp, run } from '../scene.js';
import { box } from '../monitoring/paint.js';

const HUE = { maya: '#e8a13a', jules: '#45b187', claude: '#e07a50', you: '#7c9cff' }, SKIN = { maya: '#e0a87e', jules: '#b97a50' };
const T = { ask: 11.4, press: 18.2, len: 25 };
/** Who says what, from when to when; the notes play as long as the line is being said. */
const LINES = [
  ['maya', 0.4, 3, 'Make checkout retry with backoff, three tries at most.'], ['claude', 3.2, 5.8, 'Added exponential backoff to <code>retryCheckout</code> and capped it at three attempts.'],
  ['jules', 6, 8.3, 'Also cover the 502 the payments proxy sends.'], ['claude', 8.5, 11.2, 'Good catch. The 502 now retries too. Running the checkout tests.'],
];
const RUN = 'pnpm test checkout --retries=3', WAIT = ['Waiting for Maya to approve.', 'Waiting for Maya or Jules to approve.'], GO = ['Maya allowed it. The tests run.', 'Jules allowed it. The tests run.', 'You allowed it. The tests run.'];
const NAMES = { maya: 'Maya', claude: 'Claude Code', jules: 'Jules' };
const said = (who, text) => `<b>${NAMES[who]}</b>${text}`, spots = ['maya', 'claude', 'jules'], first = (who) => LINES.find((l) => l[0] === who)[3], ask = (d) => `<b>Run a command</b><code>${RUN}</code>${WAIT[d]}`;

export const html = `<div class="pi"><div class="pi__say">${spots.map((who) => `<p class="ed-reserve" data-who="${who}" data-on><span>${who === 'claude' ? ask(0) : said(who, first(who))}</span>${reserveHTML([...LINES.filter((l) => l[0] === who).map((l) => said(who, l[3])), ...(who === 'claude' ? [ask(1), ...GO.map((g) => said('claude', g))] : [])])}</p>`).join('')}</div>
  <div class="pi__b"><canvas aria-hidden="true"></canvas><button type="button" class="pi__ok">Allow once</button></div>
  <button type="button" class="pi__sw" role="switch" aria-checked="false"><i></i><span>Jules can approve permission requests</span></button></div>`;

export function mount(host) {
  const el = host.querySelector('.pi'), canvas = el.querySelector('canvas'), ok = el.querySelector('.pi__ok'), sw = el.querySelector('.pi__sw'), says = Object.fromEntries(spots.map((who) => [who, el.querySelector(`[data-who="${who}"] span`)]));
  let W, H, kw, top, tall, n, x0, art, both = false, by = -1, late = 0, seen = -1, held = [], trails = [], shown = {};
  const black = (i) => [0, 1, 3, 4, 5].includes(((i % 7) + 7) % 7), at = (x) => Math.floor((x - x0) / kw), keyX = (i) => x0 + i * kw;
  const say = (who, inner) => { const node = says[who]; if (shown[who] === inner) return; shown[who] = inner; if (node.innerHTML !== inner) node.innerHTML = inner; };
  const strike = (i, who, long = 0.34) => { if (held.some((h) => h.i === i)) return; held.push({ i, who, left: long }); trails.push({ i, who, y: 0, h: 10, on: long }); };
  /** A hand from below: a sleeve, a palm, four fingers and a thumb. `down` is the finger that presses. */
  function hand(c, x, y, s, side, who, down) {
    c.save(); c.translate(x, y); c.scale(side * s, s); const skin = SKIN[who];
    c.lineCap = 'round'; c.strokeStyle = 'rgba(0,0,0,.18)';
    const F = [[-27, -52], [-9, -64], [10, -62], [27, -48]];
    for (const pass of [0, 1]) { c.strokeStyle = pass ? skin : 'rgba(30,18,10,.22)'; c.lineWidth = 16.5; const o = pass ? 0 : 5; F.forEach(([fx, fy], i) => { c.beginPath(); c.moveTo(fx * 0.8 + o, 6 + o); c.lineTo(fx + o, fy + (down === i ? 5 : 0) + o); c.stroke(); }); c.beginPath(); c.moveTo(-24 + o, 26 + o); c.lineTo(-47 + o, -4 + (down === 4 ? 4 : 0) + o); c.stroke(); }
    F.forEach(([fx, fy], i) => box(c, fx - 5, fy - 5 + (down === i ? 5 : 0), 10, 11, 'rgba(255,255,255,.34)', 5));
    box(c, -36, -8, 72, 62, skin, 24); box(c, -30, 46, 60, 26, HUE[who], 10); c.fillStyle = HUE[who]; c.beginPath(); c.moveTo(-30, 60); c.lineTo(30, 60); c.lineTo(44, 260); c.lineTo(-44, 260); c.fill(); box(c, -33, 46, 66, 14, 'rgba(255,255,255,.28)', 7); c.restore();
  }
  const scene = {
    el, canvas, still: 13, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; kw = phone ? 26 : Math.max(32, Math.min(42, W / 42)); n = Math.ceil(W / kw) + 2; x0 = W / 2 - Math.floor(n / 2) * kw - kw / 2; top = H * 0.27; tall = H * 0.5; seen = -1;
      art = await bitmap('claude', 48, '#ffffff');
    },
    frame(c, t0, dt) {
      const s = kw / 40, over = T.press + late, t = by < 0 && late === Infinity ? Math.min(t0, over - 0.01) : t0, mid = Math.floor(n / 2);
      if (t0 > T.len + (late || 0)) { by = -1; late = 0; shown = {}; scene.restart(); el.removeAttribute('data-ask'); return; }
      const waits = t >= T.ask && by < 0; if (waits !== el.hasAttribute('data-ask')) el.toggleAttribute('data-ask', waits);
      if (waits && t >= T.press) by = both ? 1 : 0;
      if (t < LINES[1][1]) say('claude', said('claude', LINES[1][3])); // what it is about to say
      if (waits) say('claude', ask(+both)); else if (by >= 0) say('claude', said('claude', GO[by]));
      LINES.forEach(([who, a, , text]) => { if (t >= a && t < T.ask) say(who, said(who, text)); });
      const now = LINES.find(([, a, b]) => t >= a && t < b), speaks = now?.[0] ?? (t >= T.ask ? 'claude' : '');
      Object.entries(says).forEach(([who, node]) => { node.parentElement.toggleAttribute('data-on', STILL || who === speaks); });
      // Hands: where they rest, and where they go to press the one key.
      const reach = (who) => (by === (who === 'maya' ? 0 : 1) ? ease((t - (T.ask + 0.2)) / 0.7) * 1 : waits && (who === 'maya' || both) ? 0.35 * ease((t - T.ask) / 1.4) : 0);
      const homes = { maya: W * (W < 820 ? 0.19 : 0.2), jules: W * (W < 820 ? 0.81 : 0.8) }, hands = [];
      for (const who of ['maya', 'jules']) for (const side of [-1, 1]) {
        const drift = Math.round(Math.sin(t * 0.7 + side + (who === 'maya' ? 0 : 3)) * 1.6) * kw * 0.5 * (speaks === who ? 1 : 0), rest = homes[who] + side * (W < 820 ? 1.35 : 2.4) * kw + drift, inner = (who === 'maya') === (side === 1), k = inner ? reach(who) : 0;
        hands.push({ who, side, x: lerp(rest, keyX(mid) + kw / 2 + (who === 'maya' ? -9 : 9) * s, k), y: lerp(top + tall * 0.93, top + tall * 0.96, k), k });
      }
      // Notes: one every sixth of a second, under a finger or, for the agent, under nobody's.
      const beat = Math.floor(t * 6); let finger = -1;
      if (now && beat !== seen) { seen = beat; const r = hash(beat, 3); if (speaks === 'claude') { strike(mid + Math.round((r - 0.5) * (W < 820 ? 7 : 13)), 'claude'); if (hash(beat, 8) > 0.55) strike(mid + Math.round((hash(beat, 5) - 0.5) * (W < 820 ? 7 : 13)), 'claude'); } else { const h = hands.filter((x) => x.who === speaks)[beat % 2], f = Math.floor(r * 4); h.f = f; strike(at(h.x + h.side * [-27, -9, 10, 27][f] * s), speaks, 0.26); h.down = f; hands.last = [speaks, h.side, f]; scene.last = { who: speaks, side: h.side, f, until: t + 0.2 }; } }
      if (by >= 0 && t > T.ask && beat !== seen && t < T.len + late - 1.2) { seen = beat; const wave = Math.floor((t * 9) % 12); strike(mid + wave, 'claude', 0.2); strike(mid - wave, 'claude', 0.2); }
      if (!STILL) { held = held.filter((h) => (h.left -= dt) > 0); trails.forEach((r) => { if (r.on > 0) { r.on -= dt; r.h += dt * 130; } r.y += dt * 130 * (r.on > 0 ? 0 : 1); }); trails = trails.filter((r) => r.y < top + 40); }
      // What was played rises from the keys as light.
      for (const r of trails) { const y = top - r.y - r.h; const a = clamp(1 - (r.y + r.h) / top) * 0.9; if (a <= 0) continue; c.globalAlpha = a; box(c, keyX(r.i) + kw * 0.2, y, kw * 0.6, r.h, HUE[r.who], kw * 0.2); } c.globalAlpha = 1;
      // The case, the felt and the keys.
      box(c, 0, top - 16, W, 20, '#17151a'); box(c, 0, top + 1, W, 5, '#a63f3a');
      const askKey = waits ? mid : -99;
      for (let i = 0; i < n; i++) { const h = held.find((x) => x.i === i), x = keyX(i), y = top + 6 + (h ? 5 : 0); box(c, x + 1, y, kw - 2, tall, h ? HUE[h.who] : '#f6f2ea', [0, 0, 7, 7]); if (!h) box(c, x + 1, y + tall - 9, kw - 2, 9, '#d9d2c4', [0, 0, 7, 7]); else if (h.who === 'claude') c.drawImage(art, x + kw / 2 - kw * 0.28, y + tall - kw * 0.95, kw * 0.56, kw * 0.56); }
      if (askKey === mid) { const glow = 0.55 + Math.sin(t * 5) * 0.25, x = keyX(mid) + kw / 2, g = c.createRadialGradient(x, top + tall * 0.7, 4, x, top + tall * 0.7, kw * 4.6); g.addColorStop(0, `rgba(240,170,50,${glow})`); g.addColorStop(1, 'rgba(240,170,50,0)'); c.fillStyle = g; c.fillRect(x - kw * 5, top + tall * 0.7 - kw * 5, kw * 10, kw * 10); box(c, keyX(mid) + 1, top + 6, kw - 2, tall, '#f3b13f', [0, 0, 7, 7]); }
      if (by >= 0 && t < T.press + 1.5 && t > T.ask) box(c, keyX(mid) + 1, top + 11, kw - 2, tall, '#45b187', [0, 0, 7, 7]);
      for (let i = 0; i < n - 1; i++) if (black(i - mid + 1)) { const x = keyX(i + 1) - kw * 0.3; box(c, x, top + 6, kw * 0.6, tall * 0.6, '#1b191e', [0, 0, 5, 5]); box(c, x + 3, top + 6, kw * 0.6 - 6, tall * 0.54, '#35323a', [0, 0, 5, 5]); }
      for (const h of hands) { finger = scene.last && scene.last.who === h.who && scene.last.side === h.side && t < scene.last.until ? scene.last.f : -1; hand(c, h.x, h.y + (h.k > 0.9 ? 4 : 0) - Math.sin(t * 1.3 + h.side) * 1.5, s * (W < 820 ? 0.8 : 1), h.side, h.who, h.k > 0.9 ? 1 : finger); }
    },
  };
  const allow = (who) => { if (!el.hasAttribute('data-ask')) return; by = who; el.removeAttribute('data-ask'); say('claude', said('claude', GO[who])); scene.redraw(); };
  ok.onclick = () => allow(2);
  sw.onclick = () => { both = !both; sw.setAttribute('aria-checked', String(both)); shown.claude = ''; if (STILL) say('claude', ask(+both)); };
  canvas.onpointerdown = (e) => { const r = canvas.getBoundingClientRect(), y = e.clientY - r.top; if (y > top && y < top + tall) { strike(at(e.clientX - r.left), 'you', 0.3); scene.redraw(); } };
  run(scene);
}
