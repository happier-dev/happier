// A lake in the evening, with swan boats for hire. The five boathouses on the far shore belong to the makers of the agents, and so do the boats:
// you need none of your own. You stand on your jetty with a megaphone and call one in; it comes, answers, and goes back to work. A megaphone is no
// secret, though: the one at the boathouse hears every word. The real swan has misunderstood the whole thing.
import { sign, person } from '../teams/people.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

/** Which agents have a cloud of their own maker's, what they are at, and two things you call over. */
const BOATS = [
  { id: 'codex', name: 'Codex', place: 'Codex Cloud', hue: '#4b5a78', job: 'Release note', talk: [['Codex! Shorter, please!', 'Two lines. That’s all of it.'], ['And no exclamation marks!', 'Gone. All nine.']] },
  { id: 'cursor', name: 'Cursor', place: 'Cursor Cloud', hue: '#2f8f7c', job: 'Cake calendar', talk: [['Cursor! We’re closed on Sundays!', 'Sundays are out. Pull request 214.'], ['And on a phone?', 'Fits there, too. Same pull request.']] },
  { id: 'devin', name: 'Devin', place: 'Devin Cloud', hue: '#3b63c9', job: 'Update the packages', talk: [['Devin! Only the small ones!', 'Eleven are in. The big one waits.'], ['Which one is the big one?', 'The payment library. I’d test it first.']] },
  { id: 'droid', name: 'Factory Droid', place: 'Factory Cloud', hue: '#c8552f', job: 'Sign-in test', talk: [['Droid! Does the test pass now?', 'It does. It was waiting for a clock.'], ['Every time?', 'Fifty times out of fifty.']] },
  { id: 'kilo', name: 'Kilo', place: 'Kilo Cloud', hue: '#b98412', job: 'Cake photos', talk: [['Kilo! Why is the page so slow?', 'Four megabytes of cake. I made it one.'], ['Does it still look tasty?', 'Very.']] },
];
const hut = (b) => `<svg viewBox="0 0 170 150" aria-hidden="true"><path d="M18 148V66h134v82z" fill="#f4e4cc"/><path d="M18 82h134M18 98h134M18 114h134M18 130h134" stroke="#dcc6a6" stroke-width="2.500"/><path d="M85 4L176 72H-6z" fill="${b.hue}"/><path d="M85 4L176 72h-20L85 20 14 72H-6z" fill="#fff" opacity=".22"/><path d="M52 148v-44q33-20 66 0v44z" fill="#4a3426"/><circle cx="85" cy="51" r="17" fill="#fffaf0"/>${sign(b.id, 74, 40, 22, b.hue)}</svg>`;
/** The one who runs the place: a cap, a pipe, and good ears. */
const keeper = (b) => `<svg class="lke__k" viewBox="0 0 60 84" aria-hidden="true"><path d="M23 62v18M37 62v18" stroke="#2b2a33" stroke-width="8" stroke-linecap="round"/><path d="M12 70V52q0-14 18-14t18 14v18z" fill="${b.hue}"/><path d="M12 56h36M12 64h36" stroke="#fff" stroke-width="3" opacity=".5"/><path d="M17 20h26v12q0 14-13 14T17 32z" fill="#e8b48f"/><path d="M14 20q0-14 16-14t16 14z" fill="#20243a"/><path d="M11 19h26v5H11z" fill="#161a2c"/><circle cx="25" cy="29" r="2" fill="#221d1b"/><circle cx="35" cy="29" r="2" fill="#221d1b"/><path class="lke__ear" d="M46 54Q60 44 50 29" fill="none" stroke="${b.hue}" stroke-width="7" stroke-linecap="round"/></svg>`;
const neck = (c = '#fff') => `<path d="M58 134C16 118 74 78 44 50" fill="none" stroke="${c}" stroke-width="21" stroke-linecap="round"/><path d="M62 40c4-26-38-30-42-4-1 14 38 26 42 4z" fill="${c}"/><path d="M22 34L-4 48l28 4z" fill="#f08a2b"/><path d="M20 32l8-6 6 10-9 9z" fill="#23201b"/><circle cx="42" cy="31" r="3.600" fill="#23201b"/>`;
const boat = (b) => `<svg viewBox="0 0 220 176" aria-hidden="true"><path d="M98 118V44M178 118V44" stroke="#8a93a3" stroke-width="5"/><path d="M84 46q54-40 108 0v8H84z" fill="${b.hue}"/><path d="M102 40q36-20 72 0" stroke="#fff" stroke-width="4" fill="none" opacity=".4"/><path d="M113 130V96q0-12 25-12t25 12v34z" fill="${b.hue}"/><rect x="108" y="52" width="60" height="48" rx="20" fill="${b.hue}"/><rect x="114" y="58" width="48" height="36" rx="14" fill="#14161b"/>${sign(b.id, 126, 64, 24, '#fff')}
  <path d="M40 122q-4 44 44 46h70q50-4 62-64-22 22-52 18H40z" fill="#fff"/><path d="M96 134q34 22 78-6-8 28-42 30-28 0-36-24z" fill="#dfe6ee"/>${neck()}<g class="lke__p"><circle cx="196" cy="156" r="15" fill="none" stroke="#dfe6ee" stroke-width="4"/><path d="M182 156h28M196 142v28" stroke="#dfe6ee" stroke-width="4"/></g></svg>`;
const REAL = `<svg class="lke__love" viewBox="0 0 150 176" aria-hidden="true"><path class="lke__heart" d="M44 2c-6-10-22-4-16 8 3 6 16 14 16 14s13-8 16-14c6-12-10-18-16-8z" fill="#e2483d"/><path d="M40 128q0 38 44 38 46 0 62-52-24 18-46 10-30-10-60 4z" fill="#fff"/><path d="M72 142q28 12 54-10" fill="none" stroke="#dfe6ee" stroke-width="5" stroke-linecap="round"/>${neck()}</svg>`;
const HORN = '<svg class="lke__horn" viewBox="0 0 120 90" aria-hidden="true"><path d="M8 38h20v16H8z" fill="#23262f"/><path d="M26 34L96 6v78L26 58z" fill="#e2483d"/><ellipse cx="96" cy="45" rx="11" ry="40" fill="#b8302a"/><ellipse cx="96" cy="45" rx="6" ry="27" fill="#7d1d1a"/><path d="M44 62l6 22h14l-8-26z" fill="#23262f"/></svg>';
const list = [{ id: 'claude', name: 'Claude Code', job: 'Order page', place: 'Your MacBook' }, ...BOATS];

export const html = `<div class="lke"><div class="lke__s">
    <svg class="lke__hills" viewBox="0 0 1920 200" preserveAspectRatio="none" aria-hidden="true"><path d="M0 200V96q170-86 360-20t380-14 420 4 400-34 360 48v120z" fill="var(--hill)"/><path d="M0 200v-54q260-60 520-10t560-14 480 6 360-24v96z" fill="var(--hill2)"/></svg>
    <div class="lke__water" aria-hidden="true">${[8, 25, 47, 66, 84, 15, 38, 58, 77, 93].map((x, i) => `<i style="left:${x}%;top:${60 + i * 42}px;width:${50 + ((i * 37) % 60)}px"></i>`).join('')}</div>
    <ul class="lke__h">${BOATS.map((b) => `<li>${hut(b)}${keeper(b)}<b>${b.place}</b><em aria-hidden="true">Heard that, too.</em></li>`).join('')}</ul>
    ${REAL}
    <div class="lke__b" role="group" aria-label="Call one of them">${BOATS.map((b, i) => `<button type="button" data-i="${i}" aria-label="Call ${b.name}">${boat(b)}</button>`).join('')}</div>
    <p class="lke__a" aria-live="polite">${BOATS[1].talk[0][1]}</p>
    <div class="lke__j" aria-hidden="true"></div><div class="lke__y" aria-hidden="true">${person('maya', { full: true, arm: 'hold' })}${HORN}</div><p class="lke__c">${BOATS[1].talk[0][0]}</p>
    <div class="aui lke__l"><p class="lke__t">Your sessions</p><ul>${list.map((b, i) => `<li data-w="${i ? 'work' : 'own'}">${mark(b.id)}<span><b>${b.job}</b><small>${b.place}</small></span><em>${i === 2 ? 'Done' : 'Working'}</em></li>`).join('')}</ul></div>
  </div><p class="lke__say">Press a boat to call it in. The maker hears every word: what you say there isn’t end-to-end encrypted.</p></div>`;

/** One call, in seconds: you shout, the keeper pricks up his ears, the boat comes, answers, and goes back. */
const T = { ear: 0.45, go: 0.35, here: 1.75, back: 5.2, home: 6.7, next: 7.2 };
export function mount(host) {
  const el = host.querySelector('.lke'), $ = (s) => el.querySelector(s), stage = $('.lke__s'), boats = [...el.querySelectorAll('.lke__b button')], huts = [...el.querySelectorAll('.lke__h li')], rows = [...el.querySelectorAll('.lke__l li')], call = $('.lke__c'), answer = $('.lke__a'), horn = $('.lke__horn'), love = $('.lke__love'), heart = $('.lke__heart'), wheels = boats.map((b) => b.querySelector('.lke__p'));
  const said = BOATS.map(() => 0), done = BOATS.map(() => false); let at = 1, line = BOATS[1].talk[0], from = 0, held = false, W = 0, H = 0, small = false, swim = null, scene;
  const measure = () => { const r = stage.getBoundingClientRect(); W = r.width; H = r.height; small = innerWidth < 820; };
  const shout = (i) => { at = i; line = BOATS[i].talk[said[i] % 2]; said[i] += 1; done[i] = false; from = scene ? scene.t : 0; set(call, line[0]); set(answer, line[1]); };
  const paint = () => rows.forEach((r, i) => { if (i) { r.dataset.w = i - 1 === at ? 'now' : 'work'; set(r.lastElementChild, done[i - 1] ? 'Done' : 'Working'); r.toggleAttribute('data-done', done[i - 1]); } });
  shout(1);
  scene = timeline({ el, still: 3, frame(t, dt) {
    if (!W || STILL) measure();
    let u = STILL ? 3 : t - from; if (!STILL && !held && u > T.next) { shout((at + 2) % 5); u = 0; }
    if (u > T.here && !done[at]) done[at] = true; paint();
    const near = ease((u - T.go) / (T.here - T.go)) * (1 - ease((u - T.back) / (T.home - T.back))), size = small ? 104 : 190; let ax = 0, ay = 0;
    boats.forEach((b, i) => {
      const k = i === at ? near : 0, hx = W * (0.09 + 0.2 * i) + (small ? 0 : 26), hy = (small ? [214, 268, 226, 280, 220] : [250, 274, 252, 262, 246])[i], mx = small ? W * 0.56 : W / 2 + (i - 2) * 24 - 40, my = small ? 420 : 474;
      const x = lerp(hx, mx, k) + (STILL ? 0 : Math.sin(t * 0.5 + i * 2) * 7 * (1 - k)), y = lerp(hy, my, k), s = lerp(small ? 0.74 : 0.58, 1.12, k), moves = i === at && ((u > T.go && u < T.here) || (u > T.back && u < T.home));
      b.style.transform = `translate(${(x - size / 2).toFixed(1)}px, ${(y - size * 0.72).toFixed(1)}px) scale(${s.toFixed(3)}) rotate(${(STILL ? 0 : Math.sin(t * (moves ? 7 : 1.6) + i) * (moves ? 2.4 : 1.6)).toFixed(2)}deg)`; b.style.zIndex = k > 0.05 ? 5 : 2;
      wheels[i].style.transform = moves && !STILL ? `rotate(${(-t * 420) % 360}deg)` : ''; if (i === at) { ax = x; ay = y - size * 0.72 * s; }
    });
    const talks = u > T.here && u < T.back + 0.2; answer.toggleAttribute('data-off', !talks); answer.style.transform = `translate(${ax.toFixed(1)}px, ${ay.toFixed(1)}px) translate(-50%, -100%)`;
    call.toggleAttribute('data-off', !STILL && u > 3); horn.style.transform = u < 1.3 && !STILL ? `rotate(${(Math.sin(u * 40) * 3).toFixed(1)}deg) scale(1.08)` : '';
    huts.forEach((h, i) => h.toggleAttribute('data-hears', i === at && u > T.ear && u < 3.4));
    // The real one swims after whichever boat is out, and never quite gets there.
    const want = lerp(W * (0.09 + 0.2 * at), small ? W * 0.56 : W / 2, near * 0.8) + (small ? 100 : 190); const shore = small ? W - 60 : W / 2 + 178, goal = Math.min(want, shore); swim = swim === null || STILL ? goal : swim + clamp((goal - swim) * 0.5, -60, 60) * dt; love.style.transform = `translate(${swim.toFixed(1)}px, ${(small ? 346 : 372) + (STILL ? 0 : Math.sin(t * 1.7) * 3)}px)`; heart.style.transform = STILL ? '' : `translateY(${(-Math.abs(Math.sin(t * 2.6)) * 7).toFixed(1)}px)`;
  } });
  addEventListener('resize', () => { W = 0; });
  boats.forEach((b, i) => { b.onclick = () => { held = true; shout(i); if (STILL) paint(); scene.redraw(); }; });
  return scene;
}
