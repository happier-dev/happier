// The chair at Grandma's table that nobody may sit on. The family knows. The new one doesn't, sits down, and there is always a new one. Then the reason
// hangs on the chair: a decision in the project's memory, with who said so. Every agent that comes reads it first and takes the next chair.
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { bot, lift } from './bots.js';
import { says, stage, wide } from './parts.js';

const GUESTS = ['claude', 'codex', 'antigravity', 'opencode'], TABLE = [['ana', -330], ['jonas', -168], ['maya', 4], ['ben', 172], ['priya', 336]];
const bust = (who, x) => `<g class="cr-fam" style="transition-delay:${Math.abs(x) / 2400}s"><svg x="${x - 60}" y="116" width="120" height="132" viewBox="0 0 120 132">${person(who).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg></g>`;
const FOOD = `<path d="M-1300 244h2600v26h-2600z" fill="#fffaf0"/><path d="M-1300 270h2600v26l-${'20 14-20-14-'.repeat(65)}" fill="#fffaf0"/><g fill="#d9e4e6"><ellipse cx="-330" cy="250" rx="44" ry="8"/><ellipse cx="-168" cy="250" rx="44" ry="8"/><ellipse cx="172" cy="250" rx="44" ry="8"/><ellipse cx="336" cy="250" rx="44" ry="8"/></g><path d="M-46 246q0-34 46-34t46 34z" fill="#c98046"/><path d="M-22 222l6 14M0 216v18M22 222l-6 14" stroke="#8f5428" stroke-width="4" stroke-linecap="round"/><ellipse cy="248" rx="60" ry="8" fill="#9fb4b8"/><g fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7" class="cr-steam"><path d="M-16 200q8-10 0-20M16 200q8-10 0-20"/></g>`;
/** A chair in its parts, so that it can fall into them. */
const WOOD = '#8e4a2c', parts = [
  ['back', `<path d="M-42 372V286M42 372V286" stroke="${WOOD}" stroke-width="10" stroke-linecap="round"/><path d="M-42 292h84M-42 320h84" stroke="${WOOD}" stroke-width="13" stroke-linecap="round"/>`, -96, -34, -58], ['seat', `<rect x="-52" y="364" width="104" height="17" rx="7" fill="#d9a441"/>`, 8, 62, 12],
  ['l1', `<path d="M-40 380v66" stroke="${WOOD}" stroke-width="10" stroke-linecap="round"/>`, -120, 30, -96], ['l2', `<path d="M-14 380v54" stroke="#74391f" stroke-width="9" stroke-linecap="round"/>`, -38, 34, 74], ['l3', `<path d="M14 380v54" stroke="#74391f" stroke-width="9" stroke-linecap="round"/>`, 58, 36, -70], ['l4', `<path d="M40 380v66" stroke="${WOOD}" stroke-width="10" stroke-linecap="round"/>`, 128, 28, 100]];
const chair = (x) => `<g transform="translate(${x} 0)">${parts.map((p) => p[1]).join('')}</g>`;
const WALL = `<rect x="-1300" width="2600" height="330" fill="var(--wall)"/><path d="${Array.from({ length: 27 }, (_, i) => `M${-1280 + i * 98} 0v330`).join('')}" stroke="var(--wall-2)" stroke-width="42"/><rect x="-1300" y="296" width="2600" height="110" fill="var(--dado)"/><rect x="-1300" y="392" width="2600" height="110" fill="var(--floor)"/>${[[-560, 30, 92, 74], [-250, 24, 66, 82], [-88, 20, 60, 60], [88, 26, 74, 58], [250, 18, 66, 86], [560, 30, 96, 72], [-760, 40, 70, 90], [760, 34, 70, 90], [-960, 36, 96, 70], [960, 40, 96, 70]].map(([x, y, w, h], i) => `<rect x="${x - w / 2}" y="${y}" width="${w}" height="${h}" rx="3" fill="#c79a52"/><rect x="${x - w / 2 + 7}" y="${y + 7}" width="${w - 14}" height="${h - 14}" fill="${['#e9dcc0', '#cfe0dc', '#ead0c2'][i % 3]}"/><svg x="${x - 17}" y="${y + h / 2 - 20}" width="34" height="37" viewBox="0 0 120 132">${person({ hair: ['bun', 'swoop', 'bob', 'curls'][i % 4], tint: 5, skin: (i * 2) % 6, cloth: '#6b6258' }).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`).join('')}`;

const TOLD = '<b>Everybody here knows about the chair.</b> Only the new one doesn’t, and there is always a new one.', NOTED = '<b>Written down once, with the reason.</b> Every agent that starts in this project reads it first.', PRESS = ['Write it down', 'Take the note away'];
export const html = `<div class="cr" data-note>${stage('cr__s', `${wide('', 500, `${WALL}${TABLE.map(([w, x]) => bust(w, x)).join('')}${FOOD}${chair(-420)}${chair(-210)}${chair(210)}${chair(420)}${chair(-640)}${chair(640)}<ellipse cy="452" rx="92" ry="9" fill="#000" opacity=".18"/><g class="cr-chair">${parts.map((p) => `<g class="cr-p" style="transform-box:fill-box;transform-origin:center">${p[1]}</g>`).join('')}</g>`)}
  <p class="cr__note"><b>Not this one.</b>The left leg is loose.<small>Jonas, 3 May</small></p>${bot('claude', 'cr__g')}${bot('codex', 'cr__h')}
  ${says('NOT THAT ONE!', -20, 128, { cls: 'cr__loud' })}${says('Ah. Next one, then.', 200, 278, { cls: 'cr__ok' })}`)}
  <div class="pj-f"><button type="button" class="pj-go">${PRESS[1]}</button><p class="ed-reserve"><span aria-live="polite">${NOTED}</span>${reserveHTML([TOLD, NOTED])}</p></div></div>`;

const ROUND = 1.75;
export function mount(host) {
  const el = host.querySelector('.cr'), bits = [...el.querySelectorAll('.cr-p')], [G, H] = [el.querySelector('.cr__g'), el.querySelector('.cr__h')], go = el.querySelector('.pj-go'), line = el.querySelector('.pj-f p span'), [loud, ok] = [el.querySelector('.cr__loud'), el.querySelector('.cr__ok')];
  const faces = Object.fromEntries(GUESTS.map((id) => { const d = document.createElement('div'); d.innerHTML = bot(id); return [id, d.firstElementChild.innerHTML]; }));
  const wear = (n, id) => { if (n.dataset.id !== id) { n.dataset.id = id; n.innerHTML = faces[id]; n.pjArms = null; } };
  let note = true, held = false, since = STILL ? 9 : 0, wasNote = null;
  const be = (v) => { if (v === note && wasNote !== null) return; wasNote = note; note = v; since = 0; el.toggleAttribute('data-note', v); set(go, PRESS[+v]); line.innerHTML = v ? NOTED : TOLD; };
  const scene = timeline({ el, len: 1e6, frame(t, dt) {
    since += dt; const u = t % 13; if (!held && !STILL) be(u > ROUND * 2 - 0.25);
    const n = Math.floor(since / (note ? 3.2 : ROUND)), a = since % (note ? 3.2 : ROUND); wear(G, GUESTS[(n + (note ? 2 : 0)) % 4]); wear(H, GUESTS[(n + (note ? 1 : 3)) % 4]);
    let fall = 0;
    if (!note) {
      // One after another: run in, sit down, and the chair falls into its parts; it is together again before the next one comes.
      const run = ease(a / 0.42), sit = clamp((a - 0.42) / 0.16), away = ease((a - 1.15) / 0.55); fall = clamp((a - 0.55) / 0.2) - ease((a - 1.3) / 0.35);
      G.style.transform = `translate(${lerp(lerp(-300, 0, run), 330, away).toFixed(1)}px, ${(-Math.sin(run * Math.PI) * 34 - sit * 26 * (1 - fall) + fall * 22).toFixed(1)}px) rotate(${(fall * 16 * Math.sign(1 - away)).toFixed(1)}deg)`; G.style.opacity = 1 - away; G.toggleAttribute('data-run', a < 0.42 || a > 1.2); lift(G, clamp(fall * 1.2) * 0.8); H.style.opacity = 0;
      el.toggleAttribute('data-shout', a > 0.5 && a < 1.2); loud.toggleAttribute('data-on', a > 0.45 && a < 1.45); ok.removeAttribute('data-on');
    } else {
      const come = STILL ? 1 : ease(a / 0.7), on = STILL ? 1 : ease((a - 1.35) / 0.45), off = STILL ? 0 : ease((a - 2.75) / 0.45), x = lerp(lerp(-330, -142, come), 210, on);
      G.style.transform = `translate(${x.toFixed(1)}px, ${(-Math.sin(on * Math.PI) * 44 - on * 30).toFixed(1)}px)`; G.style.opacity = 1 - off; G.toggleAttribute('data-run', !STILL && (a < 0.7 || (a > 1.35 && a < 1.8))); lift(G, on > 0.9 ? 0.1 + Math.sin(t * 9) * 0.06 : 0);
      H.style.opacity = n > 0 || STILL ? 1 : 0; H.style.transform = `translate(${n > 0 || STILL ? 420 : 210}px, -30px)`; lift(H, STILL ? 0 : 0.12 + Math.sin(t * 7) * 0.08); H.removeAttribute('data-run');
      el.removeAttribute('data-shout'); loud.removeAttribute('data-on'); ok.toggleAttribute('data-on', a > 1 && a < 2.7);
    }
    bits.forEach((b, i) => { const [, , x, y, r] = parts[i]; b.style.transform = `translate(${(x * fall).toFixed(1)}px, ${(y * fall - Math.sin(fall * Math.PI) * 40).toFixed(1)}px) rotate(${(r * fall).toFixed(1)}deg)`; });
  } });
  go.onclick = () => { held = true; wasNote = note; be(!note); if (STILL) { since = 0.9; scene.redraw(); } }; if (STILL) scene.redraw();
}
