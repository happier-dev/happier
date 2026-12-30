// The till is down. Nobody stops making crêpes for that: every order goes on the spike, and when the till wakes up it rings them all in. The till is
// your Home, the slips are what you typed, and the cook is your agent. "Cash only" is the honest part: whatever needs the Home has to wait for it.
// Truth: .project/OWNER-RULINGS.md 29 Dec 12:23 and 30 Dec 02:31 UTC. The line in the terminal is the one runHostSessionRuntime.ts prints.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { CURSOR } from './parts.js';

/** What you type, and what comes back; on the slip stands the short of it. */
const TALK = [['smaller header on phones', 'Done. The logo shrinks with it.', 'header'], ['and one for tablets', 'Added, with a test.', 'tablets'], ['now the footer', 'It stays at the bottom now.', 'footer']];
const FIRST = 1.1, EACH = 2.05, BACK = FIRST + EACH * 3 + 0.35, LEN = BACK + 5.2, CARD = 4.6;
const PROMPT = '<i b>~/shop</i> <i g>$</i> ';
const SAY = {
  away: '<b>Your Home is away.</b> The agent works, and everything you write is kept.', back: '<b>Your Home is back.</b> The session is on your phone, from the first line.',
  card: '<b>Only what needs the Home has to wait:</b> a sign-in you connected there, for example. With the agent’s own, you start right away.',
};
const G = 392, COUNTER = 292, COOK = 122, PAN = 232, BIG = 1.5, SPIKE = 354, TILL = 492;
const slip = ([, , word], i) => `<g class="tcr__o" data-o="${i}"><path d="M-34-22h68v44l-8-5-8 5-9-5-9 5-9-5-9 5-8-5-8 5z" fill="#fffaf0"/><text y="3">${word}</text><path d="M-20 11h40" stroke="#d8ccb6" stroke-width="3" stroke-linecap="round"/></g>`;
const AWNING = Array.from({ length: 9 }, (_, i) => `<path d="M${-10 + i * 68} 30h68v44q0 22-34 22t-34-22z" fill="${i % 2 ? '#fff3dd' : '#d9503f'}"/>`).join('');
const TILLART = `<g class="tcr__till" transform="translate(${TILL} ${COUNTER})"><path d="M-66 0v-58q0-10 10-10h112q10 0 10 10V0z" fill="#3f8f86"/><path d="M-66-22h132V0h-132z" fill="#2f726b"/><rect x="-9" y="-15" width="18" height="8" rx="4" fill="#bfe3dc"/><g fill="#bfe3dc">${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="${-50 + (i % 3) * 18}" y="${-58 + Math.floor(i / 3) * 15}" width="12" height="10" rx="3"/>`).join('')}</g><path d="M-6-68v-14M20-68v-14" stroke="#2f726b" stroke-width="8"/>
  <g class="tcr__face"><rect x="-58" y="-142" width="116" height="66" rx="14" fill="#2f726b"/><rect class="tcr__scr" x="-49" y="-133" width="98" height="48" rx="8"/><g class="tcr__zz"><path d="M-26-108q8 7 16 0M10-108q8 7 16 0" fill="none" stroke="#8fa8a4" stroke-width="4" stroke-linecap="round"/></g><g class="tcr__up"><circle cx="-18" cy="-112" r="6" fill="#123a35"/><circle cx="18" cy="-112" r="6" fill="#123a35"/><path d="M-9-101q9 9 18 0" fill="none" stroke="#123a35" stroke-width="4" stroke-linecap="round"/></g></g>
  <g class="tcr__cash" transform="translate(4 -28) rotate(-5)"><path d="M-46-18h92v36h-92z" fill="#ffe08a"/><path d="M-12-22h24v9h-24z" fill="#fff" opacity=".6"/><text y="6">Cash only</text></g></g>`;
const PHONE = '<g class="tcr__ph" transform="translate(640 292)"><path d="M-14 0l-10-14h48L14 0z" fill="#7a5638"/><g transform="translate(0 -58) rotate(6)"><rect x="-31" y="-58" width="62" height="116" rx="12" fill="#23212a" stroke="#5a5663" stroke-width="2"/><rect class="tcr__ps" x="-25" y="-51" width="50" height="102" rx="7"/><g class="tcr__pl">' + [0, 1, 2].map((i) => `<g data-p="${i}"><rect x="-6" y="${-42 + i * 30}" width="26" height="9" rx="4.500" fill="#6d9cf0"/><rect x="-20" y="${-29 + i * 30}" width="32" height="9" rx="4.500" fill="#e8b69e"/></g>`).join('') + '</g></g></g>';
const line = (i, typed, answer) => `&gt; ${TALK[i][0].slice(0, typed)}${typed < TALK[i][0].length ? CURSOR : ''}${answer ? `\n<i o>●</i> ${TALK[i][1]}` : ''}\n`;
const head = `${PROMPT}happier claude\n<i y>Your Home is away. This Session</i>\n<i y>will start there when it returns.</i>\n\n`, screen = (n, typed, answer) => `${head}${TALK.slice(0, n).map((_, i) => line(i, 99, true)).join('')}${n < 3 && typed >= 0 ? line(n, typed, answer) : `&gt; ${CURSOR}`}`;

export const html = `<div class="tcr"><div class="tcr__s"><div class="tcr__t"><p><i></i><i></i><i></i><span>maya — ~/shop</span></p><pre class="tx">${screen(3, -1)}</pre></div><svg class="tcr__v" viewBox="-1000 0 2000 440" aria-hidden="true"><path d="M-3000 ${G + 36}h6000" stroke="var(--line-2)" stroke-width="2"/><path d="M4 40V${G + 36}M588 40V${G + 36}" stroke="#7a5638" stroke-width="12"/><path d="M-10 18h612v14h-612z" fill="#7a5638"/>${AWNING}<g class="tcr__bulbs">${[0, 1, 2, 3, 4].map((i) => `<path d="M${66 + i * 116} 92v16" stroke="#54402f" stroke-width="2.400"/><circle cx="${66 + i * 116}" cy="115" r="8" fill="#ffd66e"/>`).join('')}</g>
    <g transform="translate(${COOK} ${G + 44}) scale(${BIG})">${figure('claude', { legs: false })}<path d="M-21-104l5-32q-14-20 8-28 8-12 22 0 24-2 14 24l2 32q-26 9-51 4z" transform="translate(4 -58) scale(.86)" fill="#fffaf0" stroke="#d9c7a4" stroke-width="2"/></g><g class="tcr__pan"><path d="M-44 0h-40" stroke="#2a2a30" stroke-width="11" stroke-linecap="round"/><ellipse rx="54" ry="12" fill="#2a2a30"/><ellipse cy="-3" rx="46" ry="8" fill="#45454e"/></g><g class="tcr__cr"><ellipse rx="42" ry="9" fill="#f0bd62"/><ellipse cy="-2" rx="35" ry="6" fill="#f8d68f"/></g><path class="tcr__a" fill="none" stroke="${arms('claude').sleeve}" stroke-width="15" stroke-linecap="round"/>
    <path d="M-24 ${COUNTER}h640v22h-640z" fill="#c08a57"/><path d="M-8 ${COUNTER + 22}h608v${G + 14 - COUNTER}h-608z" fill="#8d4a3c"/><path d="M-8 ${COUNTER + 22}h608v12h-608z" fill="#000" opacity=".16"/><text class="tcr__sg" x="296" y="${COUNTER + 86}">Crêpes</text>
    <g class="tcr__plate"><ellipse cx="20" cy="${COUNTER - 4}" rx="44" ry="7" fill="#e9eef2"/>${[0, 1, 2].map((i) => `<path class="tcr__done" d="M-14 ${COUNTER - 8 - i * 11}q34-20 68 0z" fill="${i % 2 ? '#e8b054' : '#f3c778'}"/>`).join('')}</g>
    <path d="M${SPIKE - 26} ${COUNTER}h52l-8-9h-36z" fill="#54402f"/><path d="M${SPIKE} ${COUNTER - 8}v-112" stroke="#cfd6dc" stroke-width="4" stroke-linecap="round"/>${TILLART}${PHONE}${TALK.map(slip).join('')}</svg><p class="tcr__q">Card? Not while it sleeps.</p></div>
  <div class="tcr__k"><button type="button" class="tm-go">Bring the Home back</button><button type="button" class="tcr__c" aria-pressed="false">Try it with a connected sign-in</button></div><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.away}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.tcr'), $ = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], out = $('.tcr__t pre'), crepe = $('.tcr__cr'), pan = $('.tcr__pan'), sleeve = $('.tcr__a'), slips = all('.tcr__o'), done = all('.tcr__done'), lines = all('.tcr__pl g'), till = $('.tcr__till'), face = $('.tcr__face'), text = $('.tm-say > span'), go = $('.tm-go'), card = $('.tcr__c'), ask = $('.tcr__q'), n = (v) => v.toFixed(1), A = arms('claude');
  let began = -0.55, asked = -99, clock = 0, small, shown = '', said = ''; const size = () => { small = innerWidth < 820; }; size(); addEventListener('resize', size);
  const say = (k) => { if (said !== k) { said = k; text.innerHTML = SAY[k]; } }, write = (s) => { if (s !== shown) { shown = s; out.innerHTML = s; } };
  function frame(t) {
    clock = t; let u = STILL ? began + 99 : t - began; if (!STILL && u > LEN) { began = t; u = 0; }
    if (STILL) u = began < 0 ? BACK - 0.4 : BACK + 3; const wants = STILL ? asked > 0 : t - asked < CARD, back = u > BACK, awake = back || (!STILL && u < 0.32);
    // What stands in the terminal.
    const k = Math.floor((u - FIRST) / EACH), v = u - FIRST - k * EACH; write(u < FIRST ? `${head}&gt; ${CURSOR}` : k > 2 ? screen(3, -1) : screen(k, Math.round(clamp(v / 0.6) * TALK[k][0].length), v > 1.3));
    // The cook never stops. Every crêpe turns over once in the air.
    const f = STILL ? 0.32 : (t * 0.62) % 1, up = f > 0.12 && f < 0.66 ? (f - 0.12) / 0.54 : 0, px = PAN, py = 274 - (f < 0.12 ? Math.sin((f / 0.12) * Math.PI) * 22 : f > 0.66 && f < 0.74 ? -7 : 0); pan.setAttribute('transform', `translate(${px} ${n(py)})`); crepe.setAttribute('transform', `translate(${px} ${n(py - 7 - Math.sin(up * Math.PI) * 128)}) rotate(${n(up * 540)}) scale(1 ${(1 + Math.sin(up * Math.PI) * 0.5).toFixed(2)})`); sleeve.setAttribute('d', `${arm(COOK - A.dx * BIG, G + 44 + A.dy * BIG, COOK - 66, 292, 60, -1)}${arm(COOK + A.dx * BIG, G + 44 + A.dy * BIG, px - 78, py + 1, 62, 1)}`);
    done.forEach((d, i) => { d.style.opacity = u > FIRST + i * EACH + 1.5 ? 1 : 0; });
    // A slip leaves the terminal, goes on the spike, and later into the till.
    slips.forEach((s, i) => { const born = u - FIRST - i * EACH - 0.62, a = clamp(born / 0.5), ring = clamp((u - BACK - 0.45 - (2 - i) * 0.42) / 0.36), e = ease(a), r = ease(ring), from = small ? [232, -36] : [-150, 214 + i * 34], x = lerp(lerp(from[0], SPIKE, e), TILL + 30, r), y = lerp(lerp(from[1], COUNTER - 32 - i * 27, e) - Math.sin(a * Math.PI) * 120, COUNTER - 74, r) - Math.sin(ring * Math.PI) * 74; s.style.opacity = born > 0 && ring < 1 ? 1 : 0; s.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(lerp(lerp(-18, [-7, 5, -3][i], e), 0, r))}) scale(${(1 - r * 0.6).toFixed(2)})`); });
    lines.forEach((p, i) => { p.style.opacity = back && u > BACK + 0.8 + i * 0.42 ? 1 : 0; });
    const ding = back ? Math.max(0, ...[0, 1, 2].map((i) => { const q = u - BACK - 0.81 - i * 0.42; return q > 0 && q < 0.3 ? Math.sin((q / 0.3) * Math.PI) : 0; })) : 0, no = wants && !STILL ? Math.sin(t * 13) * Math.max(0, 1 - (t - asked) / 0.7) * 5 : 0, breath = awake ? 0 : Math.sin(t * 1.9) * 1.6;
    face.setAttribute('transform', `translate(${n(no)} ${n(-ding * 9 + breath)})`); till.toggleAttribute('data-awake', awake); el.toggleAttribute('data-back', back); ask.toggleAttribute('data-on', wants && !back); say(wants && !back ? 'card' : back ? 'back' : 'away'); go.textContent = back ? 'Take the Home away' : 'Bring the Home back'; card.setAttribute('aria-pressed', String(wants && !back));
  }
  const scene = timeline({ el, frame });
  go.onclick = () => { asked = -99; if (STILL) began = began < 0 ? 1 : -0.55; else began = clock - (el.hasAttribute('data-back') ? 0 : BACK + 0.01); scene.redraw(); };
  card.onclick = () => { if (el.hasAttribute('data-back')) began = STILL ? -0.55 : clock - 0.4; asked = STILL ? 1 : clock; scene.redraw(); };
}
