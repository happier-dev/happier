// A night with a mosquito. Every window is shut and ticked off, and still it hums: a list of what you shut can't tell you what you forgot. The plan of the house
// can. It shows every way in, also the one nobody thought of. This is what the app map does for the tests (/features/app-map).
import { keysHTML, sayHTML, speak } from '../providers/parts.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const H = 560, F = 470, n = (v) => v.toFixed(1);
const SAYS = ['<b>Four windows, four ticks.</b> Everything somebody thought of is shut. So why is it still humming?', '<b>The plan shows every way in,</b> also the one that isn’t on the list. Nobody had thought of the cat flap.', '<b>Good night.</b> One more test, made for exactly that. And on the map, one line less.'];
const pane = (x, y, w, h) => `<g class="hu-w"><path d="M${x} ${y}h${w}v${h}h-${w}z" fill="var(--frame)"/><path d="M${x + 9} ${y + 9}h${w - 18}v${h - 18}h-${w - 18}z" fill="var(--night)"/><path d="M${x + w / 2 - 4} ${y + 9}h8v${h - 18}h-8zM${x + 9} ${y + h / 2 - 4}h${w - 18}v8h-${w - 18}z" fill="var(--frame)"/><g class="hu-t" transform="translate(${x + w - 8} ${y + 6})"><circle r="19" fill="#4fae76"/><path d="M-8 0l6 6 11-12" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
const line = (x, y, w, h) => `<path d="M${x} ${y}h${w}v${h}h-${w}z"/>`;
const HOLES = [[-880, 110, 150, 190], [-650, 110, 150, 190], [-60, 52, 170, 92], [520, 96, 160, F - 96]], FLAP = [812, F - 92, 92, 84];
const CAT = '<g><path d="M-34 60V8q0-34 34-34T34 8v52z" fill="#3b3a4a"/><path d="M-32-4l-4-34 24 16zM32-4l4-34-24 16z" fill="#3b3a4a"/><circle cx="-13" cy="4" r="7" fill="#ffd84f"/><circle cx="13" cy="4" r="7" fill="#ffd84f"/><path d="M-13-2v12M13-2v12" stroke="#1a1922" stroke-width="3.500"/><path d="M-5 18h10l-5 5z" fill="#e58aa0"/></g>';
const maya = person('maya').replace(/^<svg[^>]*>|<\/svg>$/g, '').replace(/<g class="pp__e">.*?<\/g>/, '');

export const html = `<div class="hu" data-at="2"><div class="hu__s"><svg viewBox="-1000 0 2000 ${H}" aria-hidden="true"><path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F}h2000v${H - F}h-2000z" fill="var(--floor)"/>
    ${HOLES.map((h) => pane(...h)).join('')}<circle cx="-812" cy="168" r="22" fill="#f4e3a6" opacity=".9"/>
    <g transform="translate(-460 ${F})"><path d="M-14 0h80v-14h-80z" fill="var(--wood)"/><path d="M20-14v-110" stroke="var(--wood)" stroke-width="9"/><path d="M-22-118l22-66h40l22 66z" fill="#e9b04a"/></g>
    <g transform="translate(20 ${F + 10})"><path d="M-330-190h34V0h-34zM330-120h30V0h-30z" fill="var(--wood)"/><path d="M-300-86h640v56h-640z" fill="#e9e4f3"/><path d="M-292-150q0-20 24-20h120q28 0 28 24v52h-172z" fill="#fff"/><g transform="translate(-206 -34) rotate(-8) scale(1.12) translate(-60 -128)">${maya}<g class="hu-open"><circle cx="51.500" cy="53" r="6.500" fill="#fff"/><circle cx="68.500" cy="53" r="6.500" fill="#fff"/><g class="hu-eyes"><circle cx="51.500" cy="53" r="3.200" fill="#221d1b"/><circle cx="68.500" cy="53" r="3.200" fill="#221d1b"/></g></g><path class="hu-shut" d="M46 54q5 5 11 0M63 54q5 5 11 0" fill="none" stroke="#221d1b" stroke-width="2.600" stroke-linecap="round"/></g><path class="hu-quilt" d="M-190-108q70-38 180-22T330-104q24 4 24 30v56h-560q-16-60 16-90z" fill="#5f7fd0"/><path d="M-190-108q70-38 180-22T330-104l4 22Q200-108-20-108t-184 26z" fill="#a9bdf0"/></g>
    <path d="M740 70h200v${F - 70}h-200z" fill="var(--frame)"/><path d="M752 82h176v${F - 82}h-176z" fill="var(--door)"/><circle cx="772" cy="282" r="8" fill="#e9c66a"/>
    <g transform="translate(${FLAP[0]} ${FLAP[1]})"><path d="M-7-7h${FLAP[2] + 14}v${FLAP[3] + 14}h-${FLAP[2] + 14}z" fill="var(--frame)"/><path d="M0 0h${FLAP[2]}v${FLAP[3]}H0z" fill="#12121c"/><g class="hu-cat"><g transform="translate(46 54) scale(.72)">${CAT}</g></g><g class="hu-flap"><path d="M0 0h${FLAP[2]}v${FLAP[3]}H0z" fill="var(--glass)" fill-opacity=".34"/><path d="M8 ${FLAP[3] - 14}h${FLAP[2] - 16}" stroke="var(--frame)" stroke-width="6" stroke-linecap="round"/></g></g>
    <path class="hu-dim" d="M-1000 0h2000v${H}h-2000z" fill="#0d2447"/><g class="hu-plan" fill="none" stroke="#a9ccff" stroke-width="5">${HOLES.map((h) => line(...h)).join('')}<path d="M-990 6h1980v${F - 6}h-1980z" stroke-width="8"/></g><g class="hu-hole" fill="#ffb84a" fill-opacity=".3" stroke="#ffb84a" stroke-width="8">${line(FLAP[0] - 6, FLAP[1] - 6, FLAP[2] + 12, FLAP[3] + 12)}</g>
    <path class="hu-trail" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-dasharray="2 11" stroke-linecap="round"/><g class="hu-m"><g class="hu-wings" fill="#dfe8ff" fill-opacity=".85"><ellipse cx="-7" cy="-13" rx="7" ry="17" transform="rotate(-24 -7 -13)"/><ellipse cx="9" cy="-13" rx="7" ry="17" transform="rotate(24 9 -13)"/></g><ellipse rx="17" ry="7" fill="#26242e"/><circle cx="18" cy="-1" r="7" fill="#26242e"/><path d="M24 1l16 6M-6 6l-6 14M2 6v15M9 5l7 13" stroke="#26242e" stroke-width="2.600" stroke-linecap="round"/></g></svg>
    <p class="hu-q hu-z" aria-hidden="true">Zzzzz</p><p class="hu-q hu-k" style="--x:858;--y:${F - 116}" aria-hidden="true">Excuse me?</p><p class="hu-tag" style="--x:858;--y:${F - 128}" aria-hidden="true">Cat flap: no test linked yet</p></div>
  ${keysHTML('The night', ['All shut', 'Look at the plan', 'Shut that, too'], 2, 'at-keys')}${sayHTML(SAYS, 2, 'at-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.hu'), one = (q) => el.querySelector(q), keys = [...el.querySelectorAll('.at-keys button')], text = one('.at-say span'), bug = one('.hu-m'), wings = one('.hu-wings'), trail = one('.hu-trail'), eyes = one('.hu-eyes'), z = one('.hu-z'), k = one('.hu-k'), tag = one('.hu-tag'), flap = one('.hu-flap'), cat = one('.hu-cat'), quilt = one('.hu-quilt'), st = one('.hu__s');
  let at = 2, since = 0, held = false, scene; const been = [];
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) { held = true; text.setAttribute('aria-live', 'polite'); } el.dataset.at = i; press(keys, i); speak(text, SAYS[i]); st.style.setProperty('--look', i ? 610 : 0); if (STILL) scene?.redraw(); };
  keys.forEach((b, i) => { b.onclick = () => put(i, true); }); put(STILL ? 2 : 0);
  /** It comes in through the flap, goes round over the bed, and in the end leaves the way it came. */
  const fly = (t) => [-120 + Math.sin(t * 0.9) * 230 + Math.sin(t * 2.3) * 60, 214 + Math.sin(t * 1.7) * 74 + Math.cos(t * 3.1) * 22];
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [3, 3.4, 1e9][at]) put(at + 1);
    const door = [858, F - 40], go = at === 2 ? ease((since - 0.1) / 1) : 0, inn = at === 0 && t < 1.4 ? 1 - ease(t / 1.2) : 0, f = fly(t), mix = Math.max(go, inn), x = f[0] + (door[0] - f[0]) * mix, y = f[1] + (door[1] - f[1]) * mix; bug.setAttribute('transform', `translate(${n(x)} ${n(y)}) scale(${n(x > (been.at(-1)?.[0] ?? -1e9) ? 1.15 : -1.15)} 1.15)`); bug.style.opacity = STILL || go >= 0.98 ? 0 : 1; wings.setAttribute('transform', `scale(1 ${n(0.6 + Math.abs(Math.sin(t * 60)) * 0.5)})`);
    been.push([x, y]); if (been.length > 46) been.shift(); trail.setAttribute('d', been.length > 1 && go < 0.98 && !STILL ? `M${been.map((p) => p.map(n).join(' ')).join('L')}` : '');
    z.style.setProperty('--x', n(x)); z.style.setProperty('--y', n(y - 26)); z.toggleAttribute('data-on', !STILL && at < 2 && !inn); eyes.setAttribute('transform', `translate(${n(clamp((x + 200) / 90, -3, 3))} ${n(clamp((y - 330) / 60, -3, 2))})`);
    const shut = at === 2 ? ease((since - 1.15) / 0.25) : 0, push = shut === 1 && since > 2 && !STILL ? Math.max(0, Math.sin(since * 7)) * 4 : 0; flap.setAttribute('transform', `scale(1 ${n(at === 2 ? 0.16 + 0.84 * shut : 0.16 + (inn ? 0.1 : 0) + Math.sin(t * 5) * 0.03)}) rotate(${n(push * 0.4)})`); cat.style.opacity = at === 2 && since > 1 ? 1 : 0; quilt.setAttribute('transform', `translate(0 ${n(at === 2 && !STILL ? Math.sin(t * 1.6) * 3 : 0)})`);
    k.toggleAttribute('data-on', at === 2 && since > 1.9); tag.toggleAttribute('data-on', at === 1 && since > 0.35);
  } });
}
