// One hoop, and everybody throws in his own way: you, an agent, your voice, a shortcut, a workflow, the command line, another assistant and
// the button you made yourself. The ball is the same Action every time, so it lands in the same place. When the Action asks you first, the
// ball rolls round the rim until you say yes, whoever threw it; your own throw is your yes.
import { STILL, clamp, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { HUE, buddy, keys } from './parts.js';

const legs = (inner, w = 100) => `<svg class="hp__f" viewBox="0 0 ${w} 120" aria-hidden="true"><path d="M${w / 2 - 14} 88v26h-8M${w / 2 + 14} 88v26h8" fill="none" stroke="var(--leg)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>${inner}</svg>`;
const eyes = (x, y, d = 16) => `<circle cx="${x - d / 2}" cy="${y}" r="4" fill="#1b1a18"/><circle cx="${x + d / 2}" cy="${y}" r="4" fill="#1b1a18"/>`;
/** `x` is a place in hundredths of the screen. */
const TEAM = [
  { id: 'voice', name: 'Your voice', x: 5.5, by: 'said out loud', fig: legs('<path d="M16 52l46-26v64L16 70z" fill="#e9b949"/><rect x="6" y="50" width="16" height="22" rx="6" fill="#c8922b"/><path d="M62 26v64" stroke="#c8922b" stroke-width="7" stroke-linecap="round"/><g class="hp__wv" fill="none" stroke="#e9b949" stroke-width="5" stroke-linecap="round"><path d="M74 46q8 12 0 24"/><path d="M84 38q14 20 0 40"/></g>' + eyes(40, 54, 14)) },
  { id: 'agent', name: 'An agent', x: 17, by: 'called by Claude Code', fig: `<span style="--c:${HUE.claude}">${buddy('claude')}</span>` },
  { id: 'key', name: 'A shortcut', x: 28.5, by: 'on your own keys', fig: legs('<rect x="14" y="26" width="72" height="66" rx="13" fill="#b9b4a8"/><rect x="18" y="22" width="64" height="58" rx="11" fill="#f6f3ec"/><text x="50" y="50" text-anchor="middle" font-family="Inter, sans-serif" font-size="24" font-weight="500" fill="#23211e">⌘</text>' + eyes(50, 64)) },
  { id: 'you', name: 'You', x: 39, by: 'pressed by you', fig: person('maya', { full: true, arm: 'up' }) },
  { id: 'own', name: 'A button of your own', x: 61, by: 'from the button you made', fig: legs('<path d="M10 76h80l6 16H4z" fill="#6b7280"/><path d="M18 76c0-52 64-52 64 0z" fill="#e2483d"/><path d="M30 56c4-12 12-16 20-17" stroke="#f79a90" stroke-width="5" fill="none" stroke-linecap="round"/>' + eyes(50, 62)) },
  { id: 'flow', name: 'A workflow', x: 71.5, by: 'started by a workflow', fig: legs('<path d="M24 26l-10 10M76 26l10 10" stroke="#5b7fd6" stroke-width="12" stroke-linecap="round"/><circle cx="50" cy="60" r="34" fill="#5b7fd6"/><circle cx="50" cy="60" r="25" fill="#f3f6ff"/><path d="M50 42v14" stroke="#1b1a18" stroke-width="4" stroke-linecap="round"/>' + eyes(50, 62) + '<path d="M44 72q6 5 12 0" stroke="#1b1a18" stroke-width="3" fill="none" stroke-linecap="round"/>') },
  { id: 'cli', name: 'The command line', x: 83, by: 'run from your terminal', fig: legs('<rect x="4" y="24" width="112" height="68" rx="9" fill="#17191f"/><path d="M4 40V33q0-9 9-9h94q9 0 9 9v7z" fill="#3a3f4b"/><circle cx="14" cy="32" r="3" fill="#ee6a5f"/><circle cx="24" cy="32" r="3" fill="#f5bf4f"/><circle cx="34" cy="32" r="3" fill="#61c554"/><text x="14" y="60" font-family="monospace" font-size="13" fill="#9be7a8">$ happier</text><circle cx="76" cy="72" r="4" fill="#fff"/><circle cx="96" cy="72" r="4" fill="#fff"/>', 120) },
  { id: 'mcp', name: 'Another assistant', x: 94.5, by: 'asked for in ChatGPT', fig: `<span style="--c:${HUE.openai}">${buddy('openai')}</span>` },
];
const YOU = 3, ACTIONS = [{ name: 'Start review', done: 'Review started', key: 'Start a review' }, { name: 'Restore deployment backup', done: 'Backup restored', key: 'Restore a backup' }];
const HOOP = '<svg class="hp__h" viewBox="0 0 240 250" aria-hidden="true"><path d="M112 150h16v100h-16z" fill="var(--post)"/><rect x="14" y="6" width="212" height="128" rx="9" fill="#f7f3ea" stroke="#d9502f" stroke-width="6"/><rect x="76" y="84" width="88" height="40" fill="none" stroke="#d9502f" stroke-width="4"/></svg>';
const NET = '<svg class="hp__n" viewBox="0 0 100 74" aria-hidden="true"><g class="net" fill="none" stroke="var(--net)" stroke-width="2.4"><path d="M8 6l14 24-6 20 12 20M28 6l-6 24 16 18-10 22M50 6L38 30l12 20-14 20M50 6l12 24-12 20 14 20M72 6l6 24-16 18 10 22M92 6L78 30l6 20-12 20"/></g><path d="M4 6h92" stroke="#e2572f" stroke-width="8" stroke-linecap="round"/></svg>';

export const html = `<div class="hp" data-mode="0"><div class="hp__s"><i class="hp__g" aria-hidden="true"></i>
    <div class="hp__b">${HOOP}<p><b>${ACTIONS[0].name}</b><span class="hp__by">pressed by you</span></p></div>
    ${TEAM.map((p, i) => `<button type="button" class="hp__t" data-id="${p.id}" style="--x:${p.x}" aria-label="${p.name} throws">${p.fig}<b>${p.name}</b></button>`).join('')}
    <i class="hp__o" aria-hidden="true"></i><div class="hp__r">${NET}</div><p class="hp__d" data-on aria-hidden="true">${ACTIONS[0].done}</p>
    <div class="hp__a"><b>${ACTIONS[1].name}?</b><button type="button" class="go">Approve</button></div></div>
  ${keys('Which Action', ACTIONS.map((a, i) => `${a.key}<small>${i ? 'asks you first' : 'runs by itself'}</small>`))}</div>`;

/** Seconds: a throw, the way through the net, and how long the ball rolls round the rim before you say yes by yourself. */
const FLY = 0.85, FALL = 0.45, WAIT = 1.7, ORDER = [1, 5, 0, 4, 2, 6, 3, 7];
export function mount(host) {
  const el = host.querySelector('.hp'), stage = el.querySelector('.hp__s'), ball = el.querySelector('.hp__o'), team = [...el.querySelectorAll('.hp__t')], ring = el.querySelector('.hp__r'), net = el.querySelector('.net'), title = el.querySelector('.hp__b b'), by = el.querySelector('.hp__by'), done = el.querySelector('.hp__d'), ask = el.querySelector('.hp__a'), yes = ask.querySelector('button'), modes = [...el.querySelectorAll('.a-k button')];
  let mode = 0, at = 1, turn = 0, began = 0.25, passed = 0, held = false, from = [0, 0], rim = [0, 0], scene;
  const measure = () => { const s = stage.getBoundingClientRect(), r = ring.getBoundingClientRect(), f = team[at].firstElementChild.getBoundingClientRect(); rim = [r.left - s.left + r.width / 2, r.top - s.top + 4]; from = [f.left - s.left + f.width / 2 + (f.left < r.left ? 24 : -24), f.top - s.top - 4]; };
  const shoot = (i) => { at = i; began = scene ? scene.t : 0; passed = 0; measure(); };
  const next = () => { do { turn = (turn + 1) % ORDER.length; } while (!team[ORDER[turn]].offsetWidth); if (turn === 0 && !held) setMode(mode ? 0 : 1); shoot(ORDER[turn]); };
  const setMode = (m) => { mode = m; el.dataset.mode = m; press(modes, m); title.textContent = ACTIONS[m].name; ask.querySelector('b').textContent = `${ACTIONS[m].name}?`; };
  const says = (p) => { by.textContent = TEAM[p].by; done.textContent = ACTIONS[mode].done; };
  measure();
  scene = timeline({ el, still: 0, frame(t) {
    const u = STILL ? 0 : t - began, asks = mode === 1 && at !== YOU, waits = asks && !passed && u > FLY; if (!STILL && waits && u > FLY + WAIT) passed = t; if (!asks && u > FLY) passed ||= began + FLY;
    const k = clamp(u / FLY), v = passed ? clamp((t - passed) / FALL) : 0; let x = lerp(from[0], rim[0], k), y = lerp(from[1], rim[1] - 12, k) - Math.sin(k * Math.PI) * Math.min(150, 60 + Math.abs(from[0] - rim[0]) * 0.22), size = lerp(1, 0.86, k);
    if (waits) { x = rim[0] + Math.cos((u - FLY) * 5) * 30; y = rim[1] - 14 + Math.sin((u - FLY) * 5) * 5; } if (passed) { y = rim[1] - 12 + v * 78; x = rim[0]; size = 0.86; }
    ball.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(u * 420 * (from[0] < rim[0] ? 1 : -1)).toFixed(0)}deg) scale(${size.toFixed(2)})`; ball.style.opacity = STILL ? 0 : u < 0 ? 0 : clamp((1 - v) * 3).toFixed(2); ball.toggleAttribute('data-in', Boolean(passed));
    net.style.transform = v > 0 && v < 1 ? `scale(${(1 + Math.sin(v * Math.PI) * 0.18).toFixed(3)}, ${(1 + Math.sin(v * Math.PI * 2) * 0.16).toFixed(3)})` : ''; ask.toggleAttribute('data-on', waits); yes.disabled = !waits;
    if (passed && v > 0.5) { says(at); done.setAttribute('data-on', ''); } else if (!STILL) done.removeAttribute('data-on');
    team.forEach((p, i) => { const mine = i === at, w = mine ? clamp(1 - Math.abs(u - 0.06) / 0.22) : 0; p.firstElementChild.style.transform = `translateY(${(-w * 16 - (STILL ? 0 : Math.abs(Math.sin(t * 2.1 + i * 1.3)) * 3)).toFixed(1)}px) rotate(${(w * (p.offsetLeft < rim[0] ? 9 : -9)).toFixed(1)}deg)`; p.toggleAttribute('data-now', mine && !STILL); });
    if (!STILL && passed && t - passed > (held ? 1.7 : 0.95)) next();
  } });
  addEventListener('resize', () => setTimeout(measure, 160)); document.fonts.ready.then(measure);
  team.forEach((b, i) => { b.onclick = () => { held = true; shoot(i); if (STILL) says(i); turn = ORDER.indexOf(i); }; }); modes.forEach((b, m) => { b.onclick = () => { held = true; setMode(m); if (STILL) says(at); else shoot(m ? 1 : at); }; }); yes.onclick = () => { passed = scene.t; };
}
