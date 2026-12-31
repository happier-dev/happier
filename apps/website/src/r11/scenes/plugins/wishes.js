// Three wishes, everybody knows that. This one comes out of the lamp as often as you rub it. Twelve things people wish for, and what each becomes:
// every one is a kind of contribution a plugin can make (packages/protocol/src/plugins/contributions/families.ts and ui/surfaceRegistry.ts).
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, set, timeline } from '../scene.js';
import { figure } from '../../home/scenes/crew/parts.js';

/** [what somebody says, what they get, its sign] */
const WISHES = [
  ['Put my orders one press away.', 'A page in the sidebar', 'list'], ['Show me on Home how long builds take.', 'A widget on Home and your boards', 'chart'], ['One key that starts my morning.', 'An Action with its own shortcut', 'key'], ['Let me look at 3D models.', 'A viewer for your kind of file', 'box'],
  ['Add the ticket number for me.', 'A button in the composer', 'tag'], ['Keep an eye on the oven.', 'A helper that runs in the background', 'eye'], ['Find things in our wiki, too.', 'A source for Search', 'search'], ['Somebody who only writes release notes.', 'An agent of your own', 'pencil'],
  ['Use the model in our cellar.', 'A model provider', 'server'], ['Read it to me like my grandmother.', 'A voice', 'chat'], ['Put it on the computer in the shed.', 'A place to deploy to', 'upload'], ['Do it the way we always do it.', 'A workflow or a whole crew', 'workflow'],
];
const SAYS = (n) => (n === 3 ? 'That was three. Go on.' : n === 1 ? 'Granted.' : n > 11 ? 'I have all evening.' : ['Granted.', 'Done.', 'Easy.', 'Of course.'][n % 4]);
const STARS = Array.from({ length: 70 }, (_, i) => `<circle cx="${(hash(i, 1) * 2000 - 1000).toFixed(0)}" cy="${(hash(i, 2) * 330 - 60).toFixed(0)}" r="${(0.9 + hash(i, 3) * 1.6).toFixed(1)}"/>`).join('');
const LAMP = '<path d="M-92 8c-34-4-64-26-104-52 30 2 60 6 88 22 60-26 150-26 192 4 20-18 58-20 62 6 3 24-28 42-66 42-30 12-130 16-172-22z" fill="#e9a72c"/><path d="M104-10c12-14 34-12 34 2 0 12-18 20-38 20" fill="none" stroke="#a96c12" stroke-width="9"/><path d="M-60-14c50-20 110-18 150 2" fill="none" stroke="#ffd873" stroke-width="8" stroke-linecap="round"/><path d="M-40 28h84l22 22H-62z" fill="#c98519"/>';

export const html = `<div class="pw"><div class="pw__st"><svg class="pw__sky" viewBox="-1000 0 2000 520" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g fill="#fff" opacity=".8">${STARS}</g><path d="M-1000 420q240-70 520-24t520-16 960 0v140H-1000z" fill="var(--dune)"/><path d="M-1000 470q300-40 640-10t700-14 660 4v70H-1000z" fill="var(--dune-2)"/>
      <g class="pw__smoke" fill="var(--smoke)"><path d="M-192 400c-46-66 34-96 84-126 34-22 30-50 14-74h184c14 62-14 104-74 130-62 26-158 26-208 70z"/><ellipse cx="0" cy="202" rx="96" ry="30"/><circle cx="-74" cy="238" r="32"/><circle cx="76" cy="236" r="34"/><circle cx="0" cy="244" r="44"/><circle cx="-50" cy="300" r="34"/></g>
      <g class="pw__gen"><g transform="translate(0 236) scale(1.12)">${figure('claude', { legs: false })}<path d="M-33-74q-34 34 10 44M33-74q34 34-10 44" fill="none" stroke="#e5794e" stroke-width="14" stroke-linecap="round"/><path d="M-30-42h12M18-42h12" stroke="#ffd873" stroke-width="16"/></g></g>
      <g transform="translate(0 446)">${LAMP}</g></svg>
    <p class="pw__ask">${WISHES[0][0]}</p><p class="pw__say">Granted.</p><p class="pw__gift"><i>${icon(WISHES[0][2], 24)}</i><b class="pw__got">${WISHES[0][1]}</b></p></div>
  <ul class="pw__l">${WISHES.map(([ask, got, sign], i) => `<li><button type="button" aria-pressed="${!i}"><i>${icon(sign, 19)}</i><b>${got}</b><span>${ask}</span></button></li>`).join('')}</ul></div>`;

const EACH = 2.6;
export function mount(host) {
  const el = host.querySelector('.pw'), ask = el.querySelector('.pw__ask'), say = el.querySelector('.pw__say'), gift = el.querySelector('.pw__gift'), got = el.querySelector('.pw__got'), sign = gift.querySelector('i'), gen = el.querySelector('.pw__gen'), smoke = el.querySelector('.pw__smoke'), buttons = [...el.querySelectorAll('.pw__l button')];
  let at = 0, since = STILL ? 9 : 0.3, held = false, count = 1;
  const grant = (i) => { at = i; since = STILL ? 9 : 0; set(ask, WISHES[i][0]); set(got, WISHES[i][1]); sign.innerHTML = icon(WISHES[i][2], 24); set(say, SAYS(count)); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > EACH) { count = count % 12 + 1; grant((at + 1) % WISHES.length); }
    const k = ease((since - 0.45) / 0.4), out = held || STILL ? 0 : clamp((since - EACH + 0.2) / 0.2);
    ask.style.opacity = clamp(since / 0.15) * (1 - out); say.style.opacity = clamp((since - 0.4) / 0.12) * (1 - out);
    gift.style.opacity = clamp((since - 0.45) / 0.15) * (1 - out); gift.style.transform = `translate(${((k - 1) * 190).toFixed(1)}px, ${(-Math.sin(k * Math.PI) * 46).toFixed(1)}px) scale(${(0.3 + k * 0.7).toFixed(3)})`;
    const nod = since > 0.35 && since < 0.8 ? Math.sin((since - 0.35) * 7) * 12 : 0; gen.setAttribute('transform', `translate(${(Math.sin(t * 1.1) * 7).toFixed(1)} ${(Math.sin(t * 1.9) * 7 - nod).toFixed(1)}) rotate(${(Math.sin(t * 1.1) * 2).toFixed(2)})`); smoke.setAttribute('transform', `translate(${(Math.sin(t * 1.1) * 4).toFixed(1)} 0) skewX(${(Math.sin(t * 1.1) * -2).toFixed(2)})`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; count = count % 12 + 1; ask.setAttribute('aria-live', 'polite'); grant(i); scene.redraw(); }; });
}
