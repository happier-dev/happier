// The office thermostat everybody knows: a clear cover over it, and a small lock. Every dial on this wall is a setting on a work laptop.
// You decide which ones get a cover. Turn one that has none and it changes; turn one that has, and it only rattles and says who to ask.
import { STILL, clamp, timeline } from '../scene.js';
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';

const DIALS = [
  { name: 'Happier Home', values: ['home.northstar.example', 'my-own-server.example'], locked: true }, { name: 'Highest permission mode', values: ['Accept edits', 'Bypass permissions'], locked: true },
  { name: 'Agents allowed', values: ['Claude Code, Codex', 'Any agent'], locked: true }, { name: 'Agent for new sessions', values: ['Claude Code', 'Codex'], locked: false },
];
const dial = (d, i) => `<div class="mi-dial" data-i="${i}"${d.locked ? ' data-locked' : ''}><div class="mi-dial__u"><button type="button" class="mi-dial__t" aria-label="Turn ${d.name}"><svg viewBox="0 0 160 160" aria-hidden="true"><circle cx="80" cy="80" r="76" fill="#f7f4ec"/><circle cx="80" cy="80" r="76" fill="none" stroke="#d5cfbf" stroke-width="3"/>${Array.from({ length: 21 }, (_, k) => `<path d="M80 12v${k % 5 ? 7 : 12}" stroke="${k < 8 ? '#5b8fd8' : k < 14 ? '#c9b27a' : '#e0604f'}" stroke-width="3.4" stroke-linecap="round" transform="rotate(${-130 + k * 13} 80 80)"/>`).join('')}<g class="mi-dial__k"><circle cx="80" cy="80" r="44" fill="#e5dfd0"/><circle cx="80" cy="80" r="44" fill="none" stroke="#c4bca8" stroke-width="2"/><path d="M80 42v20" stroke="#3d3a33" stroke-width="7" stroke-linecap="round"/></g></svg></button><span class="mi-dial__c" aria-hidden="true"></span><button type="button" class="mi-dial__l" aria-pressed="${d.locked}" aria-label="Lock ${d.name}">${A.icon('lock', 17)}</button></div>
    <p><b>${d.name}</b><span class="ed-reserve"><span data-v>${d.values[0]}</span>${reserveHTML(d.values)}</span></p></div>`;
const SAYS = { locked: '<b>Managed by Northstar Studio.</b> A locked setting says who set it, and how to reach them.', free: '<b>A suggestion.</b> It’s a starting point, and people can change it.', on: '<b>Locked.</b> It’s the same on every work laptop, and people see it’s yours.', off: '<b>Unlocked.</b> Your setting is where people start, and they may change it.' };
/** Two colleagues who never agreed about the temperature. */
const SCARF = '<path d="M34 78c10 10 42 10 52 0l2 14c-14 9-42 9-56 0z" fill="#d8483c"/><path d="M72 88l12 44-15 4-10-42z" fill="#b8392f"/><path d="M31 34c0-32 58-32 58 0v9H31z" fill="#3f7fc4"/><rect x="28" y="38" width="64" height="11" rx="5.5" fill="#fff"/><circle cx="60" cy="8" r="9" fill="#fff"/>';
const SHIRT = '<g fill="#ffd98a"><circle cx="42" cy="104" r="5"/><circle cx="60" cy="118" r="5"/><circle cx="80" cy="102" r="5"/><circle cx="46" cy="134" r="5"/><circle cx="76" cy="138" r="5"/></g><g fill="#7cc3ee"><path d="M36 36c-5 7-5 10 0 11 5-1 5-4 0-11zM90 48c-5 7-5 10 0 11 5-1 5-4 0-11z"/></g><rect x="40" y="45" width="19" height="12" rx="5" fill="#23262f"/><rect x="62" y="45" width="19" height="12" rx="5" fill="#23262f"/><path d="M58 49h5" stroke="#23262f" stroke-width="3"/>';
const mate = (side, p, extra) => `<i class="mi-heat__p mi-heat__p--${side}" aria-hidden="true">${person(p, { full: true, arm: side === 'l' ? 'hold' : 'down' }).replace('</svg>', `${extra}</svg>`)}</i>`;

export const html = `<div class="mi mi-heat"><div class="mi-heat__s"><div class="mi-heat__f" aria-hidden="true"></div>${mate('l', { hair: 'bob', tint: 0, skin: 4, cloth: '#5b7a9d' }, SCARF)}${mate('r', { hair: 'short', tint: 2, skin: 5, cloth: '#e0604f' }, SHIRT)}<div class="mi-heat__d">${DIALS.map(dial).join('')}</div></div>
  <p class="mi-say ed-reserve"><span aria-live="polite">${SAYS.locked}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mi-heat'), units = [...el.querySelectorAll('.mi-dial')], told = el.querySelector('.mi-say span'), set = DIALS.map((d) => ({ locked: d.locked, v: 0, turn: 0 })); let next = 1, step = 0, held = false; const shake = DIALS.map(() => -9); let now = 0;
  const tell = (k) => { if (told.innerHTML !== SAYS[k]) told.innerHTML = SAYS[k]; };
  const turn = (i) => { const s = set[i]; if (s.locked) { shake[i] = now; tell('locked'); return; } s.v = 1 - s.v; units[i].querySelector('[data-v]').textContent = DIALS[i].values[s.v]; tell('free'); };
  const lock = (i) => { const s = set[i]; s.locked = !s.locked; if (s.locked && s.v) { s.v = 0; units[i].querySelector('[data-v]').textContent = DIALS[i].values[0]; } units[i].toggleAttribute('data-locked', s.locked); units[i].querySelector('.mi-dial__l').setAttribute('aria-pressed', String(s.locked)); tell(s.locked ? 'on' : 'off'); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; if (!STILL && !held && t > next) { [() => turn(1), () => turn(3), () => lock(3), () => turn(3), () => lock(3), () => turn(3), () => turn(0)][step % 7](); step += 1; next = t + 2.3; }
    units.forEach((u, i) => { const s = set[i], want = s.v ? 70 : -20, q = t - shake[i]; s.turn = STILL ? want : s.turn + (want - s.turn) * Math.min(1, dt * 9); u.style.setProperty('--turn', `${(s.turn + (q < 0.6 && !STILL ? Math.sin(q * 48) * 5 * (1 - q / 0.6) : 0)).toFixed(1)}deg`); u.style.setProperty('--shake', `${(q < 0.6 && !STILL ? Math.sin(q * 48) * 4 * clamp(1 - q / 0.6) : 0).toFixed(1)}px`); });
  } });
  units.forEach((u, i) => { u.querySelector('.mi-dial__t').onclick = () => { held = true; turn(i); scene.redraw(); }; u.querySelector('.mi-dial__l').onclick = () => { held = true; lock(i); scene.redraw(); }; });
}
