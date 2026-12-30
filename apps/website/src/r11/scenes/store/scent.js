// The old cartoon: a pie cools on a window sill, the smell goes through the street, and whoever loves that baker lifts off and floats after it, nose
// first. That is following somebody in the Store: when they make something, you notice. Whoever doesn't follow walks on.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { move, person, put, quote, range, robot, say, somebody, stage, tell, words } from './parts.js';

const H = 470, GROUND = 404, WX = -330, WY = 206, PIES = [['#7a3f9a', 'Blueberry'], ['#d5435f', 'Cherry'], ['#e0862a', 'Apricot']];
const tile = (x, w, h, hue, roof, more = '') => `<g transform="translate(${x} ${GROUND - 30})"><path d="M0 0v-${h}h${w}V0z" fill="${hue}"/><path d="M-14-${h}h${w + 28}l-26-58H12z" fill="${roof}"/>${more}</g>`;
const pane = (x, y) => `<g transform="translate(${x} ${y})"><rect width="62" height="76" rx="4" fill="var(--pane)"/><path d="M31 0v76M0 38h62" stroke="#fff" stroke-width="5"/><rect x="-6" y="76" width="74" height="9" fill="#fff"/></g>`;
const ROW = [[-1290, 210, 190, '#8fb7a8', '#5d6b7d'], [-1070, 180, 240, '#e6c27a', '#a8573f'], [-880, 200, 200, '#c99bb4', '#5d6b7d'], [-60, 190, 230, '#8fb0d8', '#5d6b7d'], [140, 220, 180, '#e3a48c', '#8a4a3a'], [370, 180, 236, '#b9c98a', '#5d6b7d'], [560, 210, 200, '#e6c27a', '#a8573f'], [780, 190, 240, '#8fb7a8', '#5d6b7d'], [980, 220, 190, '#c99bb4', '#8a4a3a'], [1210, 200, 230, '#8fb0d8', '#5d6b7d']];
const ANA = `<g transform="translate(-520 ${GROUND - 30})"><path d="M0 0v-262h370V0z" fill="#f4e3c4"/><path d="M-20-262h410l-40-84H22z" fill="#c8553f"/><path d="M30-346v-46h40v46" fill="#a8573f"/><rect x="46" y="-128" width="84" height="128" rx="8" fill="#3f8f8a"/><circle cx="116" cy="-60" r="6" fill="#f4c95c"/><rect x="28" y="-226" width="124" height="54" rx="10" fill="#fff"/>${words(76, -192, 'Ana', { size: 25, weight: 700, fill: '#1d1a22' })}<circle cx="125" cy="-200" r="13" fill="#2f7bf0"/><path d="M119-200l4.500 4.500 8-9" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="180" y="-216" width="160" height="126" rx="6" fill="#5a4034"/>${put(person('ana'), 202, -84, 116, 128)}<path d="M168-90h184v16H168z" fill="#fff"/><path d="M180-216q0 50-26 74v-74zM340-216q0 50 26 74v-74z" fill="#e2857a"/></g>
  <g class="sm-pie" transform="translate(${WX + 16} ${GROUND - 121})"><path d="M-46-2h92l-12 20h-68z" fill="#d9a35c"/><path class="sm-fill" d="M-46-2q0-26 46-26t46 26z"/><path d="M-34-20l40 18M-10-27l44 20M34-20L-6-2M10-27l-44 20" stroke="#e8bd7c" stroke-width="6"/><path d="M-50-2h100" stroke="#e8bd7c" stroke-width="8" stroke-linecap="round"/></g>`;
const WALK = ['sam', 'codex', somebody(11), 'claude', 'priya', somebody(3), 'antigravity'];
const body = (who) => (typeof who === 'string' && ['codex', 'claude', 'antigravity'].includes(who) ? put(robot(who), -50, 65, 100, 130) : put(person(who, { full: true, arm: 'up' }), -60, 120, 120, 240));
const AIR = '<g fill="none" stroke-linecap="round">' + range(3, (i) => `<path class="sm-air" stroke="var(--air)" stroke-width="${[17, 11, 14][i]}" opacity="${[0.75, 0.55, 0.65][i]}"/>`).join('') + '</g>';
const ART = `<path d="M-2600-40h5200v460h-5200z" fill="var(--sky)"/><circle cx="700" cy="90" r="42" fill="var(--sun)"/>${range(6, (i) => `<g class="sm-c" transform="translate(${-1100 + i * 430} ${48 + (i % 3) * 26})"><path d="M-60 14q-6-26 22-26 10-22 36-14 24-8 30 14 30-2 26 26z" fill="#fff" opacity=".8"/></g>`).join('')}
  ${ROW.map(([x, w, h, hue, roof], i) => tile(x, w, h, hue, roof, pane(24, -h + 26) + pane(w - 86, -h + 26) + `<rect x="${w / 2 - 28}" y="-78" width="56" height="78" rx="6" fill="${['#7a4b56', '#3f8f8a', '#8a5f41'][i % 3]}"/>`)).join('')}<path d="M-2600 ${GROUND - 32}h5200v120h-5200z" fill="var(--path)"/><path d="M-2600 ${GROUND + 20}h5200v80h-5200z" fill="var(--street)"/>${ANA}${AIR}
  ${WALK.map((w, i) => `<g class="sm-f" data-i="${i}"><g transform="translate(${-40 + i * 200} ${200 + (i % 3) * 22}) rotate(-78) scale(.74)">${body(w)}</g></g>`).join('')}<g class="sm-snail" transform="translate(520 ${GROUND + 34})"><g transform="scale(-.9 .9)"><path d="M-30 0q-14 0-14-10 26 0 40-2h34q6-16 16-12 6 12-8 24z" fill="#d9b48a"/><circle cx="-2" cy="-20" r="21" fill="#a8622c"/><path d="M-2-20q8-8 10 2-4 14-16 8-10-14 6-24 20-4 20 16" fill="none" stroke="#e3a45e" stroke-width="4"/><path d="M42-22l6-14M36-22l0-15" stroke="#d9b48a" stroke-width="3.500" stroke-linecap="round"/><circle cx="48" cy="-37" r="3.500" fill="#1d1a22"/><circle cx="36" cy="-38" r="3.500" fill="#1d1a22"/></g></g><g class="sm-me"><g transform="translate(250 330) scale(.8)">${body('maya')}</g></g>`;
const WITH = '<b>You follow Ana.</b> What she puts in the Store stands in your list, so you don’t have to look for it.', NOT = '<b>You don’t.</b> You can still like what she made, and find it in the Store.';

export const html = `${stage('sm', H, ART, `${quote('Mmh?', 250, 172, 'sm-q1')}${quote('It’s cherry this time.', WX + 40, 30, 'sm-q2')}`)}
  <p class="sm-k"><button type="button" class="act" aria-pressed="true"><span>Stop following Ana</span></button></p>${say([WITH, NOT])}`;

/** Where the smell runs: from the pie to the right, in a wave. */
const smell = (x, t, i = 0) => WY - 22 + i * 16 + Math.sin(x / 135 - t * 2.2 + i) * 24 + Math.sin(x / 61 - t * 1.3 + i * 2) * 7 - clamp((x - WX) / 700) * 26;
export function mount(host) {
  const el = host.querySelector('.sm'), $ = (s) => el.querySelector(s), air = [...el.querySelectorAll('.sm-air')], crowd = [...el.querySelectorAll('.sm-f > g')], me = $('.sm-me > g'), pie = $('.sm-pie'), fill = $('.sm-fill'), snail = $('.sm-snail'), q1 = $('.sm-q1'), q2 = $('.sm-q2'), clouds = [...el.querySelectorAll('.sm-c')], button = host.querySelector('.sm-k button'), label = button.querySelector('span'), text = host.querySelector('.sg-say span');
  let on = STILL, own = false, since = 0, up = STILL ? 1 : 0, bake = 0, n = 0;
  const follow = (to) => { on = to; button.setAttribute('aria-pressed', String(to)); label.textContent = to ? 'Stop following Ana' : 'Follow Ana'; tell(text, to ? WITH : NOT); };
  button.onclick = () => { own = true; follow(!on); if (STILL) { up = on ? 1 : 0; draw(1.2, 0); } };
  function draw(t, dt) {
    air.forEach((p, i) => { let d = ''; for (let x = WX + 20; x <= 1400; x += 34) d += `${d ? 'L' : 'M'}${x} ${smell(x, t, i).toFixed(1)}`; p.setAttribute('d', d); });
    // Those who follow drift towards the window, one behind the other, and come round again from the right.
    crowd.forEach((f, i) => { const span = 1660, x = 1400 - ((t * 74 + i * (span / crowd.length) + 330) % span), y = smell(x, t, 1) + 40 + (i % 3) * 22, near = clamp((WX + 150 - x) / -90); f.style.opacity = x < WX + 170 ? clamp((x - WX - 90) / 70) : 1; move(f, x, y, -78 + Math.sin(t * 2.4 + i * 1.7) * 7, 0.74 + near * 0.06); });
    const k = ease(up), bx = 250 - k * 60 + Math.sin(t * 1.3) * 26 * k, by = 330 - k * 138 + Math.sin(t * 2.1) * 12 * k; move(me, bx, by + (k < 0.02 ? 0 : 0), -80 * k + Math.sin(t * 2.4) * 6 * k, 0.8); q1.toggleAttribute('data-on', !on || up < 0.35);
    q1.style.top = `${by - 150}px`; q1.style.left = `${bx}px`;
    bake += dt; if (bake > 4.6) { bake = 0; n += 1; } const pop = ease(bake / 0.3), kind = PIES[n % 3]; fill.setAttribute('fill', kind[0]); q2.textContent = `It’s ${kind[1].toLowerCase()} this time.`; q2.toggleAttribute('data-on', bake > 0.3 && bake < 2.5); pie.setAttribute('transform', `translate(${WX + 16} ${(GROUND - 121 - Math.sin(clamp(bake / 0.45) * Math.PI) * 26).toFixed(1)}) scale(${(0.8 + pop * 0.2).toFixed(2)})`);
    move(snail, 520 - ((t * 5) % 900), GROUND + 34, 0, 1); snail.firstElementChild.setAttribute('transform', 'scale(-.9 .9)'); clouds.forEach((c, i) => c.setAttribute('transform', `translate(${(-1100 + i * 430 + ((t * 6) % 430)).toFixed(1)} ${48 + (i % 3) * 26})`));
  }
  follow(on); draw(STILL ? 1.2 : 0, 0);
  timeline({ el, frame(t, dt) { if (STILL) { draw(1.2, 0); return; } since += dt; if (!own) { if (since > 9.500) since = 0; const want = since > 0.9 && since < 8; if (want !== on) follow(want); } up = clamp(up + (on ? dt / 0.9 : -dt / 0.5)); draw(t, dt); } });
}
