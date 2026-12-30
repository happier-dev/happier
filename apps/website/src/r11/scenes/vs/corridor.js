// The corridor of a block of flats in the evening. Its light is a good one, but it switches itself off, and there you stand with your keys: five
// neighbours, one for each situation Anthropic's documentation names. In the dark you see only their eyes. Each has a torch of its own.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const WHO = ['jonas', 'priya', 'ben', 'ana', 'sam'];
/** [the name on the door, what Happier does there]. The full wording, with Anthropic's own, is the numbered list below. */
export const FLATS = [
  ['An API key', 'Happier takes it. Store it once, and all your devices can drive that session.'], ['Your own gateway', 'A backend profile sends Claude Code through your gateway.'], ['Bedrock or Foundry', 'Nothing ready-made here: you set a custom profile up yourself, and look after it.'],
  ['Telemetry off', 'Happier doesn’t read those variables to decide whether you may connect.'], ['Zero Data Retention', 'End-to-end encrypted by default, and on hardware of your own if you like.'],
];
const door = (i) => `<svg class="co__d" viewBox="0 0 120 220" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><rect x="4" y="4" width="112" height="216" rx="4" fill="#3b2a22"/><rect x="12" y="12" width="96" height="208" fill="${['#7a4a3a', '#3f6b62', '#5a5488', '#8a6a34', '#4d6a8a'][i]}"/><path d="M24 26h72v70H24zM24 112h72v90H24z" fill="none" stroke="#000" stroke-opacity=".22" stroke-width="5"/><circle cx="98" cy="112" r="5" fill="#e8c14b"/><circle cx="60" cy="56" r="5" fill="#1a1512"/></svg>`;
const BAG = '<svg class="co__bag" viewBox="0 0 60 66" aria-hidden="true"><path d="M8 20h44l-4 44H12z" fill="#d9a86c"/><path d="M20 20q0-14 10-14t10 14" fill="none" stroke="#a9763f" stroke-width="4"/><path d="M40 20l6-18 5 2-4 16z" fill="#e0b87e"/><path d="M14 20q2-12 10-12 2 8 0 12z" fill="#5fae7a"/></svg>';
export const html = `<div class="co" data-dark><div class="co__s"><i class="co__l" aria-hidden="true"></i>${FLATS.map(([name], i) => `<button type="button" class="co__f" aria-pressed="${i === 0}"${i ? '' : ' data-lit'}><b>${name}</b>${door(i)}<span class="co__p">${person(WHO[i], { full: true, arm: 'hold' })}${BAG}</span><i class="co__n"></i><i class="co__e"><i></i><i></i></i></button>`).join('')}</div>
  <p class="vs-w" aria-live="polite"><b>${FLATS[0][0]}.</b> <span>${FLATS[0][1]}</span></p></div>`;

/** The light is on for a moment, goes out, and one torch after the other comes on. */
const OUT = 1.1, FIRST = 2.5, EACH = 3.4;
export function mount(host) {
  const el = host.querySelector('.co'), flats = [...el.querySelectorAll('.co__f')], eyes = flats.map((f) => f.querySelector('.co__e')), line = el.querySelector('.vs-w'), [name, says] = line.children;
  let at = STILL ? 0 : -1, held = false, scene;
  const light = (i) => { at = i; flats.forEach((f, n) => f.toggleAttribute('data-lit', n === i)); press(flats, i); if (i >= 0) { set(name, `${FLATS[i][0]}.`); set(says, FLATS[i][1]); } };
  if (!STILL) light(-1);
  scene = timeline({ el, still: 9, frame(t) {
    el.toggleAttribute('data-dark', STILL || held || t > OUT); if (!STILL && !held) { const i = t < FIRST ? -1 : Math.floor((t - FIRST) / EACH) % FLATS.length; if (i !== at) light(i); }
    // They look about, and blink; everybody turns to the one torch that is on.
    eyes.forEach((e, i) => { const look = at < 0 ? Math.sin(t * 1.7 + i * 2) * 3 : clamp(at - i, -1, 1) * 3.5; e.style.transform = STILL ? '' : `translateX(${look.toFixed(1)}px) scaleY(${(t * 0.6 + i * 0.37) % 1 > 0.95 ? 0.1 : 1})`; });
  } });
  flats.forEach((f, i) => { f.onclick = () => { held = true; light(i); scene.redraw(); }; });
  return scene;
}
