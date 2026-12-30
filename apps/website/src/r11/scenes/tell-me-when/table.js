// A café table that wobbles. Four things can happen when it does: somebody tells you; an agent gets down on the floor with a torch and finds out why;
// three things are tried under the leg, and the coffee says which one is best; or the cork goes under it, the way you always do it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { robot } from '../always-on/parts.js';
import { person } from '../teams/people.js';
import { keys } from './count.js';

const KEYS = ['Tell me', 'Look into it', 'Try to improve it', 'Run something of mine'], PLAY = [4.6, 5.6, 7, 5.4];
const SAYS = [
  '<b>One message,</b> with the number, your limit and the chart. No agent is needed for it.',
  '<b>The same message, and later its answer:</b> where it was lost, what speaks for the cause and what stayed the same.',
  '<b>Several versions beside yours,</b> measured the same way. You say how far it may go: suggest, get them ready, or show them to some visitors.',
  '<b>A Workflow, a script or a prompt you already have.</b> It gets the number, the limit and the day to work with.',
];
/** What is tried under the short leg, how thick it is, and how far the coffee still tips. */
const TRIES = [{ name: 'Sugar bag', tip: 0.62, d: '<path d="M4 4h40v12H4z" fill="#fff"/><path d="M4 4l5 6-5 6M44 4l-5 6 5 6" fill="#e6e0d2"/><path d="M15 10h18" stroke="#c9604a" stroke-width="3"/>' }, { name: 'Menu', tip: -0.5, d: '<path d="M2 1h48v17H2z" fill="#7a3f38"/><path d="M2 6h48M2 12h48" stroke="#f6e7c8" stroke-width="2"/>' }, { name: 'Beer mat', tip: 0, d: '<rect x="2" y="5" width="46" height="10" rx="2" fill="#e2b45c"/><path d="M8 10h34" stroke="#a8641f" stroke-width="2.500"/>' }];
const CORK = '<rect x="6" y="3" width="38" height="13" rx="4" fill="#a8642c"/><path d="M14 7v4M24 9v4M34 6v4" stroke="#6b3a14" stroke-width="2.500" stroke-linecap="round"/>';
const TABLE = '<svg class="tb__t" viewBox="0 0 420 250" aria-hidden="true"><g class="tb__tilt"><g transform="translate(250 28)"><path d="M0 28h70v-2H0z" fill="#e8e2d6"/><path d="M-6 26h82q-4 10-18 10H12Q-2 36-6 26z" fill="#fff"/><path d="M10-18h50v24c0 14-10 20-25 20S10 20 10 6z" fill="#fff"/><path d="M60-10c20-4 20 22-2 20" fill="none" stroke="#fff" stroke-width="7"/><path class="tb__brew" d="M14-8h42v6H14z" fill="#5b3524"/></g><g transform="translate(100 24)"><path d="M0 34h84" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M8 30c4-24 60-28 70-2-14 8-22-4-34-2-14 0-22 12-36 4z" fill="#d9933f"/><path d="M26 14l6 16M44 8v18M60 14l-4 14" stroke="#a8641f" stroke-width="3.500" stroke-linecap="round"/></g><rect x="20" y="62" width="380" height="15" rx="7" fill="#f4efe4"/><path d="M40 77h340l-12 10H52z" fill="#cfc6b4"/><path d="M210 86v112" stroke="#4a5568" stroke-width="16"/><path d="M210 196C180 200 130 214 104 236M210 196c30 4 80 14 106 40" fill="none" stroke="#4a5568" stroke-width="14" stroke-linecap="round"/><path d="M92 238h26M304 232h24" stroke="#2f3746" stroke-width="10" stroke-linecap="round"/></g></svg>';
const SEAT = '<svg class="tb__ch" viewBox="0 0 200 210" aria-hidden="true"><path d="M26 10v196M26 116h84v90" fill="none" stroke="var(--chair)" stroke-width="11" stroke-linecap="round"/><path d="M26 112h88" stroke="var(--chair)" stroke-width="15" stroke-linecap="round"/><path d="M66 90h70q14 0 14 14v88" fill="none" stroke="#2c3242" stroke-width="27" stroke-linecap="round"/><path d="M137 203c0-12 38-12 42 0z" fill="#17161a"/></svg>';
const FAR = '<svg viewBox="0 0 200 120" aria-hidden="true"><path d="M54 46h92M100 46v70M80 116h40M22 20v96M22 74h34v42M178 20v96M178 74h-34v42" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/></svg>';
const TORCH = '<g class="tb__torch"><path d="M88 92l130-34v84z" fill="#ffe9a3" opacity=".55"/><rect x="76" y="86" width="26" height="12" rx="4" fill="#2c2f45"/></g>';

export const html = `<div class="tb" data-m="1" data-step="end"><div class="tb__stage" aria-hidden="true"><i class="tb__awn"></i><div class="tb__far">${[3, 17, 74, 88].map((x) => `<i style="left:${x}%">${FAR}</i>`).join('')}</div><i class="tb__fl"></i>
    <div class="tb__set"><i class="tb__g tb__g--l">${SEAT}${person('maya')}</i><i class="tb__g tb__g--r">${SEAT}${person('ben')}</i>${TABLE}<p class="tb__say">It wobbles.</p>
      <i class="tb__bot">${robot('claude', { arm: TORCH })}</i><p class="tb__found"><b>This leg is 4 mm short.</b><span>Since the table was moved on Tuesday. The other two are fine.</span></p>
      ${TRIES.map((x, i) => `<svg class="tb__w" data-w="${i}" viewBox="0 0 52 20">${x.d}</svg>`).join('')}<svg class="tb__w" data-w="3" viewBox="0 0 52 20">${CORK}</svg><ol class="tb__try">${TRIES.map((x) => `<li>${x.name}<b>${x.tip ? 'still tips' : 'stands still'}</b></li>`).join('')}</ol><p class="tb__mine">The cork. As always.</p></div></div>
  ${keys('What happens then', KEYS, 1)}<p class="tw-s ed-reserve"><span aria-live="polite">${SAYS[1]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.tb'), tilt = el.querySelector('.tb__tilt'), brew = el.querySelector('.tb__brew'), bot = el.querySelector('.tb__bot'), wedges = [...el.querySelectorAll('.tb__w')], tries = [...el.querySelectorAll('.tb__try li')], buttons = [...el.querySelectorAll('.tw-keys button')], says = el.querySelector('.tw-s > span');
  let mode = STILL ? 1 : 0, from = 0, held = false;
  const go = (i) => { mode = i; from = scene?.t ?? 0; press(buttons, i); says.innerHTML = SAYS[i]; el.dataset.m = i; };
  let scene; scene = timeline({ el, still: 60, frame(now) {
    if (!STILL && now - from > PLAY[mode] + (held ? 3 : 0)) { if (held) from = now; else go((mode + 1) % 4); }
    const t = STILL ? 60 : now - from, TRY = 1.3, k = mode === 2 ? Math.floor((t - 0.7) / TRY) : -1, on = mode === 2 ? clamp(k, -1, 2) : mode === 3 && t > 1.1 ? 3 : -1, slot = mode === 2 ? (t - 0.7) - on * TRY : t - 1.1;
    const tip = on < 0 ? 1 : on === 3 ? 0 : TRIES[on].tip, calm = on < 0 ? 1 : slot < 0.25 ? 1 : tip, sway = STILL ? (tip ? 0.7 : 0) : Math.sin(now * 5.2), a = calm === 0 ? 0 : (sway * 2 + 0.9) * calm; tilt.style.transform = `rotate(${a.toFixed(2)}deg)`; brew.style.transform = `rotate(${(-a * 2.2).toFixed(2)}deg)`;
    wedges.forEach((w, i) => { const v = i === on ? ease(slot / 0.25) : 0, out = mode === 2 && i < on ? 1 : 0; w.style.opacity = v || 0; w.style.transform = `translateX(${((1 - v) * 80 + out * 80).toFixed(1)}px)`; });
    tries.forEach((li, i) => { li.toggleAttribute('data-on', mode === 2 && (on > i || (on === i && slot > 0.5))); li.toggleAttribute('data-best', mode === 2 && i === 2 && on === 2 && slot > 0.5); });
    const kneel = mode === 1 ? ease((t - 0.4) / 0.6) : 0; bot.style.transform = `translate(${((1 - kneel) * 260).toFixed(1)}px, 0) rotate(${(kneel * -14).toFixed(1)}deg)`; bot.style.opacity = mode === 1 ? clamp((t - 0.2) / 0.3) : 0;
    el.dataset.step = mode === 1 ? (t > 1.6 ? 'found' : 'look') : mode === 3 ? (t > 0.4 ? 'mine' : '') : mode === 0 ? (t > 0.4 ? 'said' : '') : 'try';
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  go(mode); scene.redraw();
}
