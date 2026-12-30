// A caravan has to go backwards into its place. Priya sees where, Ben is at the wheel. When she sends it as a message, "stop" arrives a little
// late, and there is a breakfast table. When she stands beside him, it arrives at once. Press Stop yourself, both ways.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { keys, robot, say, tell, walker } from './parts.js';

const TABLE = -106, FAR = 230, SPEED = 150, LATE = 0.95;
const SAYS = ['<b>“Stop!” is on its way.</b> The message comes when it comes, and the caravan doesn’t wait for it.', '<b>“Stop!” and it stops.</b> She who sees it stands beside him who does it.'];
const wheel = (x, y, r) => `<g class="en-cv__w" style="transform-origin:${x}px ${y}px"><circle cx="${x}" cy="${y}" r="${r}" fill="#23252d"/><circle cx="${x}" cy="${y}" r="${r * 0.5}" fill="#c9ced8"/><path d="M${x} ${y - r * 0.5}v${r}M${x - r * 0.5} ${y}h${r}" stroke="#23252d" stroke-width="3"/></g>`;
const RIG = `<svg class="en-cv__r" viewBox="0 0 560 210" aria-hidden="true"><path d="M296 160h70" stroke="#4b505e" stroke-width="7"/><path d="M10 46c0-26 14-36 40-36h188c44 0 62 40 62 84v62H22c-8 0-12-4-12-12z" fill="#fff6e6"/><path d="M10 92h289l1 26H10z" fill="#ef7f5a"/><rect x="36" y="34" width="72" height="44" rx="8" fill="#8fc7de"/><rect x="204" y="34" width="66" height="44" rx="8" fill="#8fc7de"/><path d="M40 38c14 12 10 26 2 36M104 38c-14 12-10 26-2 36" fill="none" stroke="#fff" stroke-width="7"/><rect x="128" y="30" width="54" height="126" rx="8" fill="#f6e2c2"/><circle cx="172" cy="98" r="4" fill="#8a5a34"/><rect x="138" y="40" width="34" height="32" rx="5" fill="#8fc7de"/>${wheel(118, 164, 25)}
  <path d="M352 128c0-14 8-22 24-24l28-40c8-10 16-14 30-14h54c14 0 22 6 28 16l22 36c14 4 18 12 18 26v30H352z" fill="#3f7f8f"/><path d="M402 102l20-28c5-7 10-9 18-9h10v37zM464 65h22c10 0 15 4 19 11l14 26h-55z" fill="#cfe8f0"/><path d="M548 122h8v14h-8z" fill="#ffe08a"/><path d="M346 124h8v14h-8z" fill="#e0453a"/>${wheel(400, 164, 24)}${wheel(510, 164, 24)}</svg>`;
const TENT = (hue, dark) => `<svg viewBox="0 0 240 150" aria-hidden="true"><path d="M120 6L236 150H4z" fill="${hue}"/><path d="M120 6l34 144H86z" fill="${dark}"/><path d="M120 6l-12-6M120 6l12-6" stroke="#6b4a35" stroke-width="4"/></svg>`;
const BREAKFAST = '<svg class="en-cv__b" viewBox="0 0 190 110" aria-hidden="true"><path d="M22 46l-10 64M168 46l10 64" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><rect x="0" y="36" width="190" height="12" rx="4" fill="#b5793f"/><g class="en-cv__x"><path d="M24 36c0-12 34-12 34 0z" fill="#e0a052"/><path d="M30 28c6-6 16-6 22 0" stroke="#b5793f" stroke-width="3" fill="none"/></g><g class="en-cv__x"><path d="M74 12h18v24H74z" fill="#d8483c"/><path d="M74 20h18" stroke="#fff" stroke-width="3"/></g><g class="en-cv__x"><ellipse cx="122" cy="33" rx="18" ry="5" fill="#fff"/><circle cx="122" cy="30" r="6" fill="#f2b632"/></g><g class="en-cv__x"><path d="M152 18h20v18h-20zM172 22c10 0 10 10 0 10" fill="#5aa2f0" stroke="#5aa2f0" stroke-width="3"/></g></svg>';
const PHONE = '<svg viewBox="0 0 20 34"><rect width="20" height="34" rx="4" fill="#23252d"/><rect x="3" y="4" width="14" height="24" rx="1" fill="#8fd0c4"/></svg>';
const CHOCK = '<path d="M14 142h34v-20z" fill="#f2b632"/>';

export const html = `<div class="en en-cv" data-way="0"><div class="en-stage" style="--h:392"><div class="en-world" aria-hidden="true"><i class="en-cv__m"></i><i class="en-cv__l"></i><i class="en-cv__g"></i>
  <i class="en-cv__t" style="left:-690px">${TENT('#e8a13a', '#a86a1c')}</i><i class="en-cv__t" style="left:-1060px">${TENT('#5f8fd6', '#35588f')}</i><i class="en-cv__t" style="left:760px">${TENT('#8d6bd1', '#57408c')}</i>
  <i class="en-cv__p" style="left:-424px">${person(somebody(1), { full: true })}</i><i class="en-cv__p" style="left:652px">${walker('opencode')}</i><i class="en-cv__p" style="left:-496px">${person(somebody(16), { full: true })}</i>${BREAKFAST}
  <i class="en-cv__line"></i><div class="en-cv__c"><i class="en-cv__d">${person('ben')}</i>${RIG}<p class="en-bub en-cv__o">“Stop”? Oh.</p><i class="en-cv__s">${person('priya', { full: true, arm: 'hold' })}<b class="en-bub">Stop!</b></i></div>
  <i class="en-cv__y">${person('priya', { full: true, arm: 'up' })}<u>${PHONE}</u><b class="en-bub">Stop! STOP!</b></i><i class="en-cv__e">${robot('claude', { on: CHOCK })}</i><p class="en-cv__msg">Stop!</p></div></div>
  <div class="en-cv__k">${keys('How they talk', ['By message', 'Side by side'])}<button type="button" class="en-go">Stop!</button></div>${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-cv'), q = (s) => el.querySelector(s), modes = [...el.querySelectorAll('.en-keys button')], car = q('.en-cv__c'), told = q('.en-say span'), msg = q('.en-cv__msg'), wheels = [...el.querySelectorAll('.en-cv__w')], things = [...el.querySelectorAll('.en-cv__x')], world = q('.en-world'), helper = q('.en-cv__e');
  let way = 0, x = FAR, called = -1, stopped = -1, now = 0, held = 0;
  const start = (w) => { way = w; x = FAR; called = stopped = -1; el.dataset.way = w; press(modes, w); tell(told, SAYS[w]); };
  const stop = () => { if (called < 0 && stopped < 0) called = now; };
  const scene = timeline({ el, frame(t, dt) {
    now = t; world.style.setProperty('--cam', `${innerWidth < 820 ? (way ? -150 : 130) : 0}px`);
    if (STILL) { x = way ? 0 : TABLE; stopped = 0; }
    if (stopped < 0) { x -= SPEED * dt; if (x < 34) stop(); if (x <= TABLE) { x = TABLE; stopped = t; } else if (called >= 0 && t - called > (way ? 0.3 : LATE)) stopped = t; }
    const rest = STILL ? 9 : stopped < 0 ? -1 : t - stopped, hit = x <= TABLE + 1, early = x > 44;
    // Stopped too early: a moment, and a little further. Otherwise it stands, and after a look the other way has its turn.
    if (!STILL && rest > 1 && early) { stopped = called = -1; } else if (!STILL && rest > (hit ? 2.7 : 2.9) && t > held) start(1 - way);
    car.style.transform = `translateX(${x.toFixed(1)}px)`; wheels.forEach((w) => { w.style.transform = `rotate(${(x * 2.2).toFixed(0)}deg)`; });
    const says = called >= 0 && !early; el.toggleAttribute('data-says', says || STILL); el.toggleAttribute('data-hit', hit && rest >= 0); el.toggleAttribute('data-good', !!way && rest >= 0 && !early);
    const m = way || called < 0 ? -1 : (t - called) / LATE; msg.style.opacity = !STILL && m > 0 && m < 1 && !hit ? 1 : 0; msg.style.transform = `translate(${(-560 + (x + 960) * ease(m)).toFixed(0)}px, ${(70 - Math.sin(clamp(m) * Math.PI) * 44).toFixed(0)}px)`;
    things.forEach((g, i) => { const v = hit && !STILL ? rest : 0, k = Math.min(v, 1.1); g.style.transform = v > 0 ? `translate(${(-(38 + i * 26) * k).toFixed(0)}px, ${(-(210 + i * 34) * k + 330 * k * k).toFixed(0)}px) rotate(${(-(200 + i * 80) * k).toFixed(0)}deg)` : ''; });
    helper.style.transform = `translateX(${(way && rest >= 0 && !early ? -150 * ease(rest / 0.5) : 0).toFixed(0)}px)`;
  } });
  modes.forEach((b, i) => { b.onclick = () => { held = now + 7; start(i); scene.redraw(); }; });
  q('.en-go').onclick = () => { held = now + 5; if (stopped >= 0 && x <= 44) start(way); else stop(); scene.redraw(); };
}
