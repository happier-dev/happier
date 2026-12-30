// The opening of /supporters: a wallet with the cards everybody carries about, and in the middle the real Supporter pass, drawn by the app's own Save
// SVG (public/r11/passes). It dips into the pocket and comes out in the next of its styles; the picker below is the app's. The other cards peep out
// when somebody touches them.
import { PASS_STYLES } from '../../generated/supporterPasses.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';

const src = (id, finish) => `/r11/passes/${id}-${finish}.svg`;
const stamps = [...Array(10)].map((_, i) => `<i${i < 9 ? ' data-on' : ''}></i>`).join('');
/** The others: where they stick, how far they come out, how crooked, their colours, what is printed at the top. */
const CARDS = [[-1080, 96, -4, '#356f89', '#fff', 'Ice rink', 'Ten visits, one used'], [-860, 128, 3, '#f2c14e', '#3a2a10', 'Dry cleaner’s', 'One coat, 14 March'], [-640, 104, -3, '#685da3', '#fff', 'City library', 'One book due since 2011'], [-420, 140, 4, '#fff6e6', '#5a3a26', 'Coffee', stamps], [-232, 88, -5, '#2f7a50', '#fff', 'Allotment', 'Key no. 3'],
  [232, 104, 5, '#bb4034', '#fff', 'FitForever gym', 'Last visit: January'], [432, 132, -3, '#8fd3d8', '#15393f', 'Swimming badge', 'Seahorse, aged seven'], [652, 98, 4, '#2c3242', '#fff', 'Video rental', 'Closed'], [872, 130, -4, '#f0a0b4', '#4a1526', 'Wool shop', 'Two balls to go'], [1092, 100, 3, '#c9a24f', '#33260c', 'Garden centre', 'Points: 4']];

export const html = `<div class="wt" data-finish="dark"><div class="wt__s">
    <div class="wt__c" aria-hidden="true">${CARDS.map(([x, up, r, c, ink, name, more], i) => `<button type="button" tabindex="-1" style="--x:${x}px;--up:${up}px;--r:${r}deg;--c:${c};--ink:${ink};--i:${i}"><b>${name}</b><span>${more}</span></button>`).join('')}</div>
    <div class="wt__p"><div class="wt__t"><img src="${src(PASS_STYLES[0].id, 'dark')}" width="360" height="500" alt="A Supporter pass, number 42, with a name, a date and a code: this is how the app draws it."><i class="wt__g" aria-hidden="true"></i></div></div>
    <div class="wt__l" aria-hidden="true"></div></div>
  <div class="wt__k"><div class="wt__w" role="group" aria-label="Choose your pass style">${PASS_STYLES.map((s, i) => `<button type="button" aria-label="${s.name}" aria-pressed="${!i}" data-style="${i}"><i style="--a:${s.swatch.dark[0]};--b:${s.swatch.dark[1]};--a2:${s.swatch.light[0]};--b2:${s.swatch.light[1]}"></i></button>`).join('')}</div><div class="wt__f" role="group" aria-label="Dark or light"><button type="button" aria-pressed="true" data-finish="dark">Dark</button><button type="button" aria-pressed="false" data-finish="light">Light</button></div></div>
  <p class="wt__n"><b>${PASS_STYLES[0].name}.</b> Save it as a picture, share it, or add it to your wallet.</p></div>`;

const EVERY = 3.4, DIP = 0.34;
export function mount(host) {
  const el = host.querySelector('.wt'), stage = el.querySelector('.wt__s'), pass = el.querySelector('.wt__p'), turn = el.querySelector('.wt__t'), img = el.querySelector('img'), glint = el.querySelector('.wt__g'), name = el.querySelector('.wt__n b'), swatches = [...el.querySelectorAll('[data-style]')], finishes = [...el.querySelectorAll('.wt__f button')];
  let at = 0, finish = 'dark', want = null, from = 0, held = false, mx = 0, my = 0, x = 0, y = 0;
  const show = () => { img.src = src(PASS_STYLES[at].id, finish); el.dataset.finish = finish; };
  const label = (i, f) => { press(swatches, i); press(finishes, f === 'dark' ? 0 : 1); set(name, `${PASS_STYLES[i].name}.`); new Image().src = src(PASS_STYLES[i].id, f); };
  const scene = timeline({ el, frame(t, dt) {
    let u = t - from; if (!STILL && !want && !held && u > EVERY) { want = [(at + 1) % PASS_STYLES.length, finish]; label(...want); from = t; u = 0; }
    // Down into the pocket, another style, and up again.
    if (want && (STILL || u >= DIP)) { [at, finish] = want; want = null; show(); from = t - DIP; u = DIP; }
    const down = want ? ease(u / DIP) : from ? 1 - ease((u - DIP) / 0.5) : 0, rise = STILL ? 0 : down * 330;
    x += (mx - x) * clamp(dt * 7); y += (my - y) * clamp(dt * 7); const sway = STILL ? 0 : Math.sin(t * 0.9);
    pass.style.transform = `translate(-50%, ${rise.toFixed(1)}px)`; turn.style.transform = `rotateX(${(y * -9).toFixed(2)}deg) rotateY(${(x * 13 + sway * 3).toFixed(2)}deg) rotate(${(sway * 0.7).toFixed(2)}deg)`;
    glint.style.transform = `translateX(${(STILL ? -120 : (((t * 0.34) % 1.5) * 260 - 130) + x * 40).toFixed(1)}%)`;
  } });
  const choose = (i, f) => { held = true; want = [i, f]; from = scene.t; label(i, f); scene.redraw(); };
  swatches.forEach((b, i) => { b.onclick = () => choose(i, want?.[1] ?? finish); }); finishes.forEach((b) => { b.onclick = () => choose(want?.[0] ?? at, b.dataset.finish); });
  stage.onpointermove = (e) => { const r = turn.getBoundingClientRect(); mx = clamp((e.clientX - r.left - r.width / 2) / 420, -1, 1); my = clamp((e.clientY - r.top - r.height / 2) / 300, -1, 1); }; stage.onpointerleave = () => { mx = 0; my = 0; };
  el.querySelectorAll('.wt__c button').forEach((b) => { b.onclick = () => b.toggleAttribute('data-up'); });
  return scene;
}
