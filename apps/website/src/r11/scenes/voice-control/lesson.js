// A driving lesson, at dusk in the dark theme. Voice drives the learner car, you sit beside it with a brake and a wheel of your own. The steps of the job go by as road
// signs, and at the end there is a barrier: sending, buying and deleting wait until you say yes.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, lerp, set, timeline } from '../scene.js';
import { paintVoice, voice } from '../voice/parts.js';

const wheel = (x) => `<g transform="translate(${x} 138)"><circle r="29" fill="#1c1b1a"/><circle r="17" fill="#d9d3c7"/><g class="vle__r"><path d="M-15 0H15M0-15V15M-11-11L11 11M11-11L-11 11" stroke="#8a8378" stroke-width="3"/></g><circle r="5" fill="#1c1b1a"/></g>`;
const steer = (x, c) => `<g class="${c}"><ellipse cx="${x}" cy="70" rx="7" ry="19" transform="rotate(-24 ${x} 70)" fill="none" stroke-width="5.5"/></g>`;
const CAR = `<svg viewBox="0 0 372 170" aria-hidden="true"><defs><linearGradient id="vle-beam"><stop stop-color="#ffe9a8" stop-opacity=".75"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></linearGradient></defs><path class="vle__beam" d="M352 101L640 62v96L352 112z" fill="url(#vle-beam)"/><path d="M250 80L226 28" stroke="#e8f0f2" stroke-width="7" stroke-linecap="round"/><path d="M96 84V54q0-12 12-12h8v42zM168 84V54q0-12 12-12h6v42z" fill="#5c2119"/>
  <g class="vle__me"><path d="M112 92q-2-40 26-40t26 40z" fill="#e8b04a"/><circle cx="138" cy="34" r="18" fill="#f0c39b"/><path d="M119 34q-1-23 20-22 17 0 18 13-13 1-19-2-4 9-10 9v7z" fill="#3a2a22"/><path class="vle__arm" d="M142 66q18 12 34 4" fill="none" stroke="#c98f2c" stroke-width="9" stroke-linecap="round"/></g>
  <path d="M192 92q0-28 20-28t20 28z" fill="#38406b"/><path class="vle__arm2" d="M216 74q12 8 26 0" fill="none" stroke="#262c50" stroke-width="8" stroke-linecap="round"/>${steer(180, 'vle__w1')}${steer(246, 'vle__w2')}
  <path d="M12 112q0-26 36-30l64-4h132l46 6q62 6 70 32v16q0 8-10 8H24q-12 0-12-10z" fill="#d9412c"/><path d="M12 116h348v5H12z" fill="#fff4e0"/><path class="vle__stop" d="M12 98h9v14h-9z" fill="#7d1c12"/><circle cx="350" cy="106" r="8" fill="#ffe9a8"/><path d="M168 82v54" stroke="#a52a1a" stroke-width="3"/><rect x="190" y="90" width="38" height="38" rx="5" fill="#fff"/><path d="M203 97v24h14" fill="none" stroke="#d9412c" stroke-width="6.5"/>${wheel(82)}${wheel(286)}</svg>`;
const SIGNS = [['To', 620], ['Subject', 1500], ['Message', 2200]], GATE = 3050, HOLD = 1050;
const LINE = {
  drive: 'It drives, and every step goes by where you can see it.', wait: 'One word, and it stands still. It knows what’s done and what isn’t.', yours: 'Move the mouse, and it’s yours. Happier watches until you hand back.',
  gate: 'Sending, buying and deleting: the barrier stays down until you say yes.', sent: 'Sent to Anton. It waited for your yes.',
};
export const html = `<div class="vle" data-s="drive"><div class="vle__v" aria-hidden="true"><div class="vle__far"></div><div class="vle__near"></div><div class="vle__road"></div>
    ${SIGNS.map(([name, x]) => `<p class="vle__sign" style="--x:${x}px"><b>${name}</b></p>`).join('')}<div class="vle__gate" style="--x:${GATE}px"><i></i><b>Send</b></div>
    <div class="vle__car"><p class="vle__say">“Wait. Not Nora, Anton.”</p>${CAR}<span class="vle__head">${voice(46)}</span></div></div>
  <p class="vle__n ed-reserve"><span aria-live="polite">${LINE.drive}</span>${reserveHTML(Object.values(LINE))}</p>
  <div class="v-keys"><button type="button" data-wait aria-pressed="false">“Wait.”</button><button type="button" data-take aria-pressed="false">Take the wheel</button><button type="button" data-yes disabled>“Yes, send it.”</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.vle'), view = el.querySelector('.vle__v'), note = el.querySelector('.vle__n span'), tyres = [...el.querySelectorAll('.vle__r')], car = el.querySelector('.vle__car'), wait = el.querySelector('[data-wait]'), take = el.querySelector('[data-take]'), yes = el.querySelector('[data-yes]');
  let state = '', since = 0, now = 0, d = 0, v = 0, said = false, open = false; paintVoice(el);
  const go = (s) => { state = s; since = now; el.dataset.s = s; set(note, LINE[s]); wait.setAttribute('aria-pressed', String(s === 'wait')); set(wait, s === 'wait' ? '“Go on.”' : '“Wait.”'); take.setAttribute('aria-pressed', String(s === 'yours')); set(take, s === 'yours' ? 'Hand back' : 'Take the wheel'); yes.disabled = s !== 'gate'; wait.disabled = s === 'gate' || s === 'sent' || s === 'yours'; take.disabled = s === 'gate' || s === 'sent'; };
  const stop = () => GATE - (view.clientWidth < 820 ? 40 : 60), again = () => { d = 0; said = open = false; el.removeAttribute('data-open'); go('drive'); };
  go(STILL ? 'gate' : 'drive');
  const scene = timeline({ el, frame(t, dt) {
    now = t; const u = t - since, moving = state === 'drive' || state === 'yours' || state === 'sent';
    if (!STILL) {
      if (state === 'drive' && !said && d > HOLD) { said = true; go('wait'); } else if (state === 'wait' && u > 3.4) go('drive'); else if ((state === 'drive' || state === 'yours') && !open && d > stop() - 6) go('gate'); else if (state === 'gate' && u > 12) again(); else if (state === 'sent' && d > stop() + view.clientWidth) again();
      const goal = !moving ? 0 : state === 'sent' ? 640 : Math.min(state === 'yours' ? 300 : 400, open ? 400 : Math.max(0, (stop() - d) * 1.9)); v = lerp(v, goal, 1 - Math.exp(-dt * (goal < v ? 9 : 2.4))); d += v * dt;
    } else d = open ? GATE + 260 : stop();
    view.style.setProperty('--d', `${(-d).toFixed(1)}px`); tyres.forEach((g) => { g.style.transform = `rotate(${((d / 29) * 57.3) % 360}deg)`; }); const tilt = state === 'wait' && u < 0.6 && !STILL ? 2.6 * Math.sin(Math.PI * (u / 0.6)) : 0; car.style.transform = `translateY(${STILL ? 0 : (Math.sin(t * 21) * v * 0.0028 + (state === 'yours' ? Math.sin(t * 2) * 5 : 0)).toFixed(2)}px) rotate(${tilt.toFixed(2)}deg)`;
    el.querySelectorAll('.vle__sign').forEach((s, i) => s.toggleAttribute('data-done', d > SIGNS[i][1] - 30));
  } });
  wait.onclick = () => { said = true; go(state === 'wait' ? 'drive' : 'wait'); scene.redraw(); }; take.onclick = () => { said = true; go(state === 'yours' ? 'drive' : 'yours'); scene.redraw(); };
  yes.onclick = () => { open = true; el.setAttribute('data-open', ''); go('sent'); scene.redraw(); };
}
