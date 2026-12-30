// Pictures for a wall. The small ones are up before you have looked: one agent, one hammer, bang, bang, bang. The big one is held up against the
// wall first, and nothing goes into the wall until you say "there". Beside it are the holes from the time when nobody asked.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { bubble, say, tell, whole } from './parts.js';

const HAMMER = '<g class="nl__h"><path d="M0 0v-46" stroke="#c98a4b" stroke-width="7" stroke-linecap="round"/><path d="M-19-58h30c5 0 9 4 9 9s-4 7-9 7h-30z" fill="#5d6673"/></g>';
/** Small pictures: a colour for the paper and what is on it, 76 by 60. */
const SMALL = [
  ['#f4d58d', '<circle cx="38" cy="32" r="13" fill="#e2674a"/><path d="M8 48q15-9 30 0t30 0v6H8z" fill="#3f7f8c"/>'], ['#cfe3dc', '<path d="M8 54l20-30 13 17 8-9 19 22z" fill="#5a7f74"/><path d="M28 24l-6 9 6 3 6-4z" fill="#fff"/>'], ['#f3c3b4', '<path d="M38 54V30M38 44c-9 0-11-7-11-7M38 47c9 0 11-7 11-7" stroke="#3f7a4f" stroke-width="3.4" fill="none"/><path d="M28 14c0 12 4 18 10 18s10-6 10-18l-6 6-4-7-4 7z" fill="#c93f4f"/>'], ['#bcd3ef', '<path d="M14 40h48l-8 11H22z" fill="#8a4b32"/><path d="M36 36V11l19 25zM33 36V17L20 36z" fill="#fff"/>'],
  ['#efe3c8', '<path d="M18 32c10-15 28-15 36-1l9-8v18l-9-8c-8 14-26 14-36-1z" fill="#ef8f3e"/><circle cx="27" cy="29" r="2.6" fill="#2a2018"/>'], ['#d9cdee', '<circle cx="50" cy="20" r="8" fill="#fff4cf"/><path d="M8 54V40l8-7 8 7v-9h12v9l9-12 9 12v-5h14v19z" fill="#5b4a8c"/>'], ['#f2d9e6', '<path d="M20 26h28v14a14 14 0 0 1-28 0zM48 29c12-2 12 14 0 13" fill="#b5487c" stroke="#b5487c" stroke-width="3" fill-rule="evenodd"/><path d="M28 21c-4-5 4-6 0-11M39 21c-4-5 4-6 0-11" stroke="#8d6d7c" stroke-width="2.4" fill="none" stroke-linecap="round"/>'], ['#cde8c9', '<path d="M38 53c-22-12-24-31-11-35 6-2 10 2 11 6 1-4 5-8 11-6 13 4 11 23-11 35z" fill="#d8475a"/>'],
];
const small = ([paper, art], i) => `<li style="--x:${[0, 118, 236, 354][i % 4] + (i > 3 ? 44 : 0)}px;--y:${i > 3 ? 118 : 0}px;--r:${[-1.5, 1, 0, 1.6, 1.2, -1, 0.6, -0.6][i]}deg" data-up><svg viewBox="0 0 96 80" aria-hidden="true"><path d="M48 0L30 12h36z" fill="none" stroke="#fff" stroke-width="1.4" opacity=".6"/><rect x="3" y="10" width="90" height="68" rx="3" fill="#f7f1e3"/><rect x="10" y="17" width="76" height="54" fill="${paper}"/><svg x="10" y="14" width="76" height="57" viewBox="0 0 76 57">${art}</svg></svg></li>`;
/** The big one: the cat, painted like a duke. 250 by 200, its nail in the middle at the top. */
const CAT = `<rect x="-125" y="0" width="250" height="200" rx="5" fill="#c8993f"/><rect x="-117" y="8" width="234" height="184" rx="3" fill="#9a6f24"/><rect x="-106" y="19" width="212" height="162" fill="#33403c"/><path d="M-106 181V150c40-30 70-34 106-34s66 4 106 34v31z" fill="#7a2f3a"/><path d="M-60 142c0-16 120-16 120 0s-14 20-60 20-60-4-60-20z" fill="#f4eee2"/><path d="M-52 136l-6 14M-36 132l-3 26M-18 130v32M0 130v33M18 130v32M36 132l3 26M52 136l6 14" stroke="#c9bfae" stroke-width="2.4"/>
  <path d="M-40 62l-10-36 30 17h40l30-17-10 36z" fill="#e0913f"/><ellipse cx="0" cy="88" rx="49" ry="44" fill="#ea9f4b"/><path d="M-9 46l3 20M9 46l-3 20M0 44v18" stroke="#c9742a" stroke-width="6" stroke-linecap="round"/><ellipse cx="0" cy="106" rx="24" ry="17" fill="#fbe7cb"/><path d="M-30 82q9-9 18 0M12 82q9-9 18 0" fill="none" stroke="#2a1c10" stroke-width="4" stroke-linecap="round"/><path d="M-6 98h12l-6 7z" fill="#c4576a"/><path d="M0 105v5m0 0q-6 6-11 1m11-1q6 6 11 1" fill="none" stroke="#2a1c10" stroke-width="2.6" stroke-linecap="round"/><path d="M-27 102l-27-5M-27 108l-26 4M27 102l27-5M27 108l26 4" stroke="#fff" stroke-width="1.8" opacity=".85"/>`;
const HOLE = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-9-3l5-6 7 2 5-1 2 7-4 6-8 1-6-4z" fill="#dfe8e2" opacity=".45"/><circle r="4.6" fill="#0d1a19"/><path d="M3 2l10 8M-3 2l-8 7M1-4l3-10" stroke="#14201f" stroke-width="1.3" opacity=".7"/></g>`;
const SAYS = ['<b>The small ones are up already.</b> The big one waits for your word.', '<b>There it hangs.</b> One nail, and it’s where you want it.'];

export const html = `<div class="nl"><div class="nl__s">
    <svg class="nl__lamp" viewBox="0 0 120 330" aria-hidden="true"><path d="M60 322V80" stroke="#d8a24a" stroke-width="6"/><path d="M28 326c0-12 64-12 64 0z" fill="#d8a24a"/><path d="M34 16h52l24 74H10z" fill="#f6dfa6"/><ellipse cx="60" cy="90" rx="50" ry="7" fill="#fff3cd"/></svg>
    <div class="nl__few"><ul>${SMALL.map(small).join('')}</ul><svg class="nl__x" viewBox="0 0 170 240" aria-hidden="true">${whole('codex')}<path class="nl__arm" d="M88 104c18 0 26-14 28-34" fill="none" stroke="#3b3833" stroke-width="13" stroke-linecap="round"/><g transform="translate(118 66)">${HAMMER}</g></svg></div>
    <svg class="nl__one" viewBox="0 0 520 440" role="img" aria-label="An agent holds a large picture of a cat against the wall and waits. There are old holes in the wall beside it.">${HOLE(96, 92)}${HOLE(432, 70, 0.9)}${HOLE(410, 214, 1.15)}
      <g class="nl__fr"><g class="nl__tilt">${CAT}</g></g><g transform="translate(200 200)">${whole('claude')}</g><path class="nl__l" fill="none" stroke="#3b3833" stroke-width="14" stroke-linecap="round"/><path class="nl__r" fill="none" stroke="#3b3833" stroke-width="14" stroke-linecap="round"/><circle class="nl__hl" r="9" fill="#e58a63"/><circle class="nl__hr" r="9" fill="#e58a63"/><g class="nl__bang">${HAMMER}</g><circle class="nl__nail" r="4.6" fill="#eceff2"/></svg>
    <p class="nl__b">${bubble('Here?')}</p>
    <div class="nl__k" role="group" aria-label="The big picture"><button type="button" data-k="up">Higher</button><button type="button" data-k="left">To the left</button><button type="button" class="tk-go" data-k="yes">Yes, there</button></div>
    <svg class="nl__plant" viewBox="0 0 150 210" aria-hidden="true"><path d="M75 150C70 90 20 80 14 34c40 4 60 50 61 90C78 70 96 20 138 12c4 50-46 70-60 138" fill="#4f9a6b"/><path d="M75 150C74 100 60 60 66 8c26 30 22 90 11 142" fill="#6cb887"/><path d="M38 148h76l-10 58H48z" fill="#e2674a"/></svg>
  </div><i class="nl__fl" aria-hidden="true"></i><div class="tk-f">${say(SAYS[0], SAYS)}</div></div>`;

const EACH = 0.62, FIRST = 0.25;
export function mount(host) {
  const el = host.querySelector('.nl'), q = (s) => el.querySelector(s), frames = [...el.querySelectorAll('.nl__few li')], codex = q('.nl__x'), frame = q('.nl__fr'), tilt = q('.nl__tilt'), arms = [q('.nl__l'), q('.nl__r')], hands = [q('.nl__hl'), q('.nl__hr')], bang = q('.nl__bang'), nail = q('.nl__nail'), hint = q('.nl__b'), hintText = hint.firstElementChild, buttons = [...el.querySelectorAll('.nl__k button')], says = q('.tk-say span');
  let held = false, x = 18, y = 72, tx = 18, ty = 72, up = -1, scene, step = 0, phase = 0;
  const reset = () => { tx = 18; ty = 72; up = -1; step = 0; };
  const act = (k) => { if (k === 'yes') { if (up >= 0) { reset(); held = true; } else up = 0; } else if (up < 0) { if (k === 'up') ty = Math.max(12, ty - 30); else tx = Math.max(-46, tx - 32); } };
  const flash = (k) => { const b = buttons.find((n) => n.dataset.k === k); b.toggleAttribute('data-now', true); setTimeout(() => b.removeAttribute('data-now'), 260); act(k); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (STILL) { x = tx; y = ty; } else {
      const loop = t % 16; if (loop < phase) { if (!held) reset(); } phase = loop;
      if (!held) { if (step === 0 && loop > 1.9) { step = 1; flash('up'); } else if (step === 1 && loop > 3.1) { step = 2; flash('left'); } else if (step === 2 && loop > 5.4) { step = 3; flash('yes'); } }
      x = lerp(x, tx, 1 - Math.exp(-dt * 11)); y = lerp(y, ty, 1 - Math.exp(-dt * 11)); if (up >= 0) up += dt;
      // The small ones: a hop, a bang, and it hangs.
      const u = (loop - FIRST) / EACH, now = Math.floor(u), k = u - now, gone = loop > 15.4; frames.forEach((f, i) => { f.toggleAttribute('data-up', !gone && (i < now || (i === now && k > 0.5))); });
      const works = u >= 0 && now < 8, at = clamp(now, 0, 7), here = (at % 4) * 118 + (at > 3 ? 44 : 0), before = at ? ((at - 1) % 4) * 118 + (at - 1 > 3 ? 44 : 0) : here, px = works ? lerp(before, here, ease(k / 0.4)) : 398, jump = works ? Math.sin(clamp(k * 1.25) * Math.PI) * (at > 3 ? 74 : 128) : 0;
      codex.style.transform = `translate(${(px - 66).toFixed(1)}px, ${(-jump).toFixed(1)}px)`; codex.querySelector('.nl__h').style.transform = `rotate(${works ? (k < 0.42 ? -30 : lerp(38, -10, (k - 0.42) / 0.58)) : 8 + Math.sin(t * 2) * 3}deg)`;
    }
    const hung = up >= 0.95 || (STILL && up >= 0), hits = !STILL && up >= 0 && up < 0.95, shake = up < 0 && !STILL ? Math.sin(t * 27) * (0.6 + Math.min(2, (t % 16) * 0.3)) : 0, cx = 260 + x, top = y;
    frame.setAttribute('transform', `translate(${cx.toFixed(1)} ${(top + shake * 0.4).toFixed(1)})`); tilt.style.transform = `rotate(${(up < 0 ? shake * 0.35 : hits ? Math.sin(up * 40) * 1.2 : up < 2.4 ? Math.sin((up - 0.95) * 11) * 2.6 * (2.4 - up) / 1.45 : 0).toFixed(2)}deg)`;
    // Both hands under the picture; then one of them takes the hammer; then they rest.
    const free = hung ? clamp((up - 0.95) / 0.3) : 0, low = top + 199, L = [lerp(cx - 62, 214, free), lerp(low, 356, free)], R = hits ? [cx + 44, top - 2 + (Math.sin(up * 15) > 0 ? -12 : 4)] : [lerp(cx + 62, 306, free), lerp(low, 356, free)];
    arms[0].setAttribute('d', `M238 306Q${(lerp(196, 214, free)).toFixed(0)} ${lerp(300, 326, free).toFixed(0)} ${L.map((v) => v.toFixed(1)).join(' ')}`); arms[1].setAttribute('d', `M284 306Q${lerp(326, 308, free).toFixed(0)} ${lerp(300, 326, free).toFixed(0)} ${R.map((v) => v.toFixed(1)).join(' ')}`); [L, R].forEach((p, i) => { hands[i].setAttribute('cx', p[0].toFixed(1)); hands[i].setAttribute('cy', p[1].toFixed(1)); });
    bang.style.opacity = hits ? 1 : 0; bang.setAttribute('transform', `translate(${R[0].toFixed(1)} ${R[1].toFixed(1)}) rotate(${hits ? (Math.sin(up * 15) > 0 ? -14 : -66) : 0})`); nail.style.opacity = up > 0.3 ? 1 : 0; nail.setAttribute('cx', cx.toFixed(1)); nail.setAttribute('cy', (top + 2).toFixed(1));
    const text = hung ? 'Lovely.' : up >= 0 ? 'Bang.' : ty < 72 && t % 2 > 1 ? 'And now?' : 'Here?'; if (hintText.textContent !== text) hintText.textContent = text; tell(says, SAYS[hung ? 1 : 0]);
    buttons[0].disabled = up >= 0 || ty <= 12; buttons[1].disabled = up >= 0 || tx <= -46; if (buttons[2].textContent !== (up >= 0 ? 'Take it down' : 'Yes, there')) buttons[2].textContent = up >= 0 ? 'Take it down' : 'Yes, there';
  } });
  buttons.forEach((b) => { b.onclick = () => { held = true; act(b.dataset.k); scene.redraw(); }; });
}
