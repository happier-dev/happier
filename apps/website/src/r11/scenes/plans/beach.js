// The beach, for the opening of /plans. The sea is free and the same for everybody. Your flamingo is yours, and it lies flat on the sand: blow it up
// yourself, or let somebody do it while you read. Then it floats on the same sea. What a plan pays for is the pump.
import { robot } from '../always-on/parts.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const each = (list, draw) => list.map(draw).join('');
const YOU = { hair: 'bun', tint: 4, skin: 1, cloth: '#2f7fa3', extra: 'glasses' };
/** A drawing (`<svg …>`) set down inside another one, `w` wide. */
const put = (svg, x, y, w) => { const [, , vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number); return svg.replace('<svg ', `<svg x="${x}" y="${y}" width="${w}" height="${((w * vh) / vw).toFixed(1)}" `); };

/** What people float on. Each stands on the water at 0,0; `who` sits in it. */
const RING = (a, b) => `<ellipse cx="0" cy="-12" rx="50" ry="18" fill="${a}"/><path d="M-50-12a50 18 0 0 0 24 15l5-12a26 9 0 0 1-9-3zM26 3a50 18 0 0 0 24-15l-20 0a26 9 0 0 1-9 3zM-14-29.500a50 18 0 0 1 28 0l-6 9q-8-2-16 0z" fill="${b}"/>`;
const FLOATS = {
  duck: ['', '<path d="M-52-14q0 24 52 24t52-24q0-10-14-10h-76q-14 0-14 10z" fill="#ffd34d"/><path d="M34-20q-8-34 16-38 24-2 24 18 0 14-14 24z" fill="#ffd34d"/><circle cx="58" cy="-44" r="3.4" fill="#2a2320"/><path d="M70-40l17 5-17 6z" fill="#ee7a34"/>'],
  ring: ['', RING('#fff6e6', '#e8553f')], lemon: ['', RING('#fff6e6', '#3f9b74')],
  doughnut: ['', '<path d="M-52-12a52 19 0 0 0 104 0q0 15-52 19t-52-19z" fill="#d9a05f"/><ellipse cy="-14" rx="52" ry="18" fill="#f08bb0"/><path d="M-32-16l8-4M-12-24l6 5M10-24l-4 6M28-20l7 5M34-8l-8 2M-26-5l8 2" stroke="#fff" stroke-width="4" stroke-linecap="round"/>'],
  crocodile: ['', '<path d="M-150 0q30-26 74-22h110q40 0 62-14l46-4q18 4 14 20-2 16-22 18l-60 6h-190z" fill="#5fae5a"/><path d="M96-34l10-14 10 13" fill="#5fae5a"/><circle cx="106" cy="-38" r="4" fill="#fff"/><circle cx="107" cy="-38" r="2" fill="#1f2a1f"/><path d="M112-12l6 6 6-6 6 6 6-6 6 6 6-6" fill="none" stroke="#fff" stroke-width="4"/><path d="M-110-20l8-10 8 9 8-10 8 9M26-23l8-10 8 9" fill="#3f8a45"/>'],
};
const SEA = [['duck', -1030, 236, 0.9, { hair: 'curls', tint: 1, skin: 2, cloth: '#7b57a6' }], ['ring', -835, 196, 0.62, 'antigravity'], ['doughnut', -690, 252, 0.95, { hair: 'bald', tint: 5, skin: 3, cloth: '#d99a2b' }], ['lemon', -505, 204, 0.68, { hair: 'bob', tint: 3, skin: 0, cloth: '#38507f' }], ['ring', -352, 246, 0.9, 'codex'], ['duck', -212, 198, 0.62, { hair: 'short', tint: 1, skin: 5, cloth: '#3f8f6a' }],
  ['lemon', 214, 206, 0.68, 'opencode'], ['crocodile', 448, 250, 1.05, { hair: 'curls', tint: 4, skin: 4, cloth: '#e0567d' }], ['ring', 662, 200, 0.64, { hair: 'long', tint: 0, skin: 1, cloth: '#4f7fae' }], ['doughnut', 800, 246, 0.92, 'antigravity'], ['duck', 985, 212, 0.74, { hair: 'bun', tint: 5, skin: 0, cloth: '#c05f8a' }], ['ring', 1130, 256, 0.95, { hair: 'swoop', tint: 2, skin: 3, cloth: '#5b6b7d' }]];
const bather = ([kind, x, y, s, who], i) => `<g transform="translate(${x} ${y}) scale(${s})"><g class="bc-bob" style="--i:${i}"><ellipse cy="6" rx="${kind === 'crocodile' ? 150 : 66}" ry="8" fill="#fff" opacity=".35"/>${typeof who === 'string' ? put(robot(who), -36, -96, 72) : put(person(who), -40, -98, 80)}${FLOATS[kind][1]}</g></g>`;
const FLAMINGO = `<g class="bc-f__n"><path d="M46-36Q96-40 92-88 88-116 66-122 40-128 38-150 38-176 66-178" fill="none" stroke="#f58aa5" stroke-width="25" stroke-linecap="round"/><circle cx="72" cy="-176" r="21" fill="#f58aa5"/><path d="M86-186q30 0 32 20-14 2-34-4z" fill="#fff3ea"/><path d="M108-176q10 4 10 10l-13-1z" fill="#2a2320"/><circle cx="76" cy="-180" r="3.6" fill="#2a2320"/></g>
  <g class="bc-f__b"><path d="M-86-30q-6 38 86 38t86-38q0-26-86-26t-86 26z" fill="#f58aa5"/><path d="M-60-34q0-13 60-13t60 13-60 13-60-13z" fill="#d9607f"/><path d="M-84-34q-26-10-24-32 14 2 22 12 2-10 12-12 4 16 0 28z" fill="#e0567d"/><path d="M-66-6q60 16 124 0" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="5" stroke-linecap="round"/></g>`;
const parasol = (x, c, i) => `<g transform="translate(${x} 0)"><path d="M0 372V262" stroke="#f3e3c6" stroke-width="7"/><path d="M-84 286q84-104 168 0z" fill="#fff6e6"/><path d="M-84 286q20-38 48-46-12 20-14 46zM-22 286q2-38 22-54 20 16 22 54zM84 286q-20-38-48-46 12 20 14 46z" fill="${c}"/><path d="M-70 372q70-${10 + (i % 2) * 4} 140 0v12h-140z" fill="${c}" opacity=".85"/></g>`;
const WALK = robot('claude'), BLOW = person(YOU, { full: true, arm: 'hold' }).replace(/<path d="M54 66c3[^>]*>/, '<g class="bc-cheek"><circle cx="44" cy="63" r="9"/><circle cx="76" cy="63" r="9"/></g><circle cx="60" cy="68" r="4" fill="#7a2f35"/>');

const CASES = [['I’ll blow it up myself', 'Run it on your own computer. It’s free, and it does the same.'], ['Blow it up for me', 'Or we run it for you. That’s the part a plan pays for.']];
export const html = `<div class="bc" data-at="0"><div class="bc__s"><svg class="bc__w" viewBox="-1200 56 2400 384" width="2400" height="384" role="img" aria-label="A beach. The sea is the same for everybody, and people and agents float on ducks, rings and doughnuts. In front, your flat flamingo is blown up, by you or by an agent with a foot pump, and then floats on the same sea.">
    <defs><linearGradient id="bc-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="bc-c1"/><stop offset="1" class="bc-c2"/></linearGradient><linearGradient id="bc-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="bc-c3"/><stop offset="1" class="bc-c4"/></linearGradient></defs><path d="M-3000-60H3000V147H-3000z" fill="url(#bc-sky)"/><circle cx="330" cy="98" r="30" fill="#fff3c4"/><path d="M-3000 146H3000V304H-3000z" fill="url(#bc-sea)"/><path class="bc-sand" d="M-3000 303H3000V700H-3000z"/>
    <path class="bc-foam" d="M-1200 296${each([...Array(30)], () => 'q20-14 40 0t40 0')}V320H-1200z"/><g class="bc-ships"><path d="M-960 128h70l-12 18h-46zM-926 126V84l30 38z" fill="#fff"/><path d="M590 128h54l-9 14h-36zM616 126V96l22 27z" fill="#fff"/></g>
    ${each(SEA.toSorted((a, b) => a[2] - b[2]), bather)}${parasol(-560, '#e8553f', 0)}${parasol(560, '#3f9b74', 1)}${parasol(-960, '#2f7fa3', 1)}${parasol(1010, '#e0a02c', 0)}
    <g class="bc-lie"><g transform="translate(-18 0)"><path d="M-226 402h186q10 0 10 9t-10 9h-186q-10 0-10-9t10-9z" fill="#2f9aa8"/><path d="M-206 402v18M-176 402v18M-90 402v18M-60 402v18" stroke="#fff" stroke-opacity=".6" stroke-width="7"/><g transform="translate(-222 406) rotate(-90)">${put(person(YOU, { full: true }), 0, 0, 84)}</g><path d="M-148 322l34-7 34 7v30l-34-7-34 7z" fill="#fff"/><path d="M-114 315v30" stroke="#c9b99a" stroke-width="2.6"/><path class="bc-page" d="M-114 315q16-16 32-2l0 30q-16-10-32 2z" fill="#f3eadb"/></g></g>
    <path class="bc-tube" fill="none" stroke="#e0567d" stroke-width="5" stroke-linecap="round"/><g class="bc-f"><g class="bc-f__i">${FLAMINGO}</g></g>
    <g class="bc-you">${put(BLOW, 0, 0, 88)}<g class="bc-stars" fill="#ffcf3f">${each([-30, 0, 30], (x) => `<path d="M${44 + x} ${-14 - Math.abs(30 - Math.abs(x)) / 3}l4 8 8 1-6 6 2 8-8-4-8 4 2-8-6-6 8-1z"/>`)}</g></g>
    <g class="bc-pump"><path d="M0 0h58v9H0z" fill="#4a3b46"/><path class="bc-pump__t" d="M4-20h50v11H4z" fill="#e0a02c"/><path class="bc-pump__b" d="M12-9l6 5-6 5M46-9l-6 5 6 5" fill="none" stroke="#4a3b46" stroke-width="4"/></g><g class="bc-bot">${put(WALK, 0, 0, 82)}</g>
    <g class="bc-crab"><path d="M-15 0q0-14 15-14T15 0q-4 6-15 6T-15 0z" fill="#e8553f"/><path d="M-14-4l-10-6M14-4l10-6M-12 3l-9 7M12 3l9 7" stroke="#e8553f" stroke-width="4" stroke-linecap="round"/><circle cx="-26" cy="-13" r="5" fill="#e8553f"/><circle cx="26" cy="-13" r="5" fill="#e8553f"/><path d="M-5-14v-6M5-14v-6" stroke="#e8553f" stroke-width="2.6"/><circle cx="-5" cy="-21" r="2.6" fill="#2a2320"/><circle cx="5" cy="-21" r="2.6" fill="#2a2320"/></g>
  </svg><p class="bc__b" data-off></p></div>
  <div class="bc__k" role="group" aria-label="Who blows up the flamingo?">${CASES.map(([k], i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div><p class="bc__l" aria-live="polite">${CASES[0][1]}</p></div>`;

/** When it is full, when it floats, when the other way begins. */
const TIMES = [{ full: 3.6, sea: 5.1, end: 9 }, { full: 1.9, sea: 3.1, end: 7.6 }];
export function mount(host) {
  const el = host.querySelector('.bc'), q = (s) => el.querySelector(s), at = (n, x, y, more = '') => n.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})${more}`);
  const keys = [...el.querySelectorAll('.bc__k button')], line = q('.bc__l'), says = q('.bc__b'), fl = q('.bc-f'), inner = q('.bc-f__i'), neck = q('.bc-f__n'), body = q('.bc-f__b'), you = q('.bc-you'), lie = q('.bc-lie'), bot = q('.bc-bot'), pump = q('.bc-pump'), top = q('.bc-pump__t'), tube = q('.bc-tube'), cheeks = q('.bc-cheek'), stars = q('.bc-stars'), crab = q('.bc-crab');
  let i = 0, from = 0, held = false;
  const show = (n) => { i = n; el.dataset.at = n; press(keys, n); set(line, CASES[n][1]); };
  const scene = timeline({ el, frame(t) {
    const T = TIMES[i]; let u = STILL ? T.end - 1 : t - from; if (!STILL && u > T.end) { if (held) held = false; from = t; u = 0; show(1 - i); }
    // Air: in breaths when you blow, in strokes when somebody pumps.
    const beats = i ? 5 : 4, p = clamp((u - 0.35) / (TIMES[i].full - 0.35)) * beats, step = p % 1, air = clamp((Math.floor(p) + ease(step * 1.7)) / beats), full = u > TIMES[i].full, wob = full ? Math.exp(-(u - TIMES[i].full) * 4) * Math.sin((u - TIMES[i].full) * 16) * 0.09 : 0;
    const go = ease((u - TIMES[i].sea) / 1.1), x = lerp(i ? 52 : 34, 6, go), y = lerp(408, 262, go) - Math.sin(go * Math.PI) * 26 + (go === 1 && !STILL ? Math.sin(t * 2) * 3 : 0), size = lerp(1, 0.86, go);
    at(fl, x, y, ` scale(${size.toFixed(3)})`); inner.setAttribute('transform', `scale(${(1 - wob).toFixed(3)} ${(1 + wob).toFixed(3)})`);
    body.setAttribute('transform', `scale(${lerp(0.94, 1, air).toFixed(3)} ${lerp(0.3, 1, air).toFixed(3)})`); neck.setAttribute('transform', `rotate(${lerp(86, 0, ease(air * 1.15)).toFixed(1)} 48 ${lerp(-8, -36, air).toFixed(1)}) translate(0 ${lerp(26, 0, air).toFixed(1)})`);
    const blow = !i && !full && u > 0.35 ? 1 - step : 0, dry = !i && full && go === 0;
    if (i) { you.style.opacity = 0; lie.style.opacity = 1; } else { lie.style.opacity = 0; you.style.opacity = 1; const w = go > 0 ? go : 0; at(you, lerp(-158, -46, w), lerp(230, 132, w) - Math.sin(w * Math.PI) * 60, ` rotate(${(dry && !STILL ? Math.sin(t * 5) * 4 : 0).toFixed(1)} 44 176)`); }
    you.style.clipPath = go > 0.55 ? 'inset(-60px -40px 62px -40px)' : ''; cheeks.style.transform = `scale(${(0.3 + blow * 0.9).toFixed(2)})`; stars.style.opacity = dry ? 1 : 0; stars.style.transform = `rotate(${(Math.sin(t * 4) * 10).toFixed(1)}deg)`;
    const hit = i && !full && u > 0.35 ? Math.sin(step * Math.PI) : 0; bot.style.opacity = i; pump.style.opacity = i; at(bot, 176, 314 - (1 - hit) * (full ? 0 : 7)); at(pump, 178, 414); top.setAttribute('transform', `translate(0 ${(hit * 9).toFixed(1)})`);
    tube.style.opacity = go > 0 ? 0 : 1; tube.setAttribute('d', i ? `M178 412Q154 426 ${(x + 82).toFixed(0)} 402` : `M-98 280Q-78 ${(330 + blow * 10).toFixed(0)} ${(x - 78).toFixed(0)} 392`);
    at(crab, lerp(-420, 400, (STILL ? 0.2 : (t * 0.035) % 1)), 424 + (STILL ? 0 : Math.abs(Math.sin(t * 9)) * -2));
    const b = i ? (u > 0.5 && u < 1.9 ? ['Read on.', 216, 300] : go === 1 ? ['Yours is floating.', 204, 300] : null) : u > 0.4 && !full ? ['Fffff…', -114, 214] : dry ? ['Phew.', -114, 206] : go === 1 ? ['Same sea!', 0, 116] : null;
    says.toggleAttribute('data-off', !b); if (b) { set(says, b[0]); const z = innerWidth < 820 ? 0.84 : 1, half = says.offsetWidth / 2 + 10, W = el.clientWidth; says.style.transform = `translate(${clamp(W / 2 + b[1] * z, half, W - half).toFixed(0)}px, ${(384 - (440 - b[2]) * z).toFixed(0)}px) translate(-50%, -100%)`; }
  } });
  keys.forEach((k, n) => { k.onclick = () => { held = true; show(n); from = scene.t; scene.redraw(); }; });
  return scene;
}
