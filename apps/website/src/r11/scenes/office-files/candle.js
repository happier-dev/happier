// A letter in invisible ink. The file you send is clean. Hold the candle to it and what was changed comes up in red, the way Word shows it, beside
// the marks that were there before. For the uncle who only believes what he sees in Word, the copy shows them all at once.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, tile } from './parts.js';

/** One line each: [text before, what is new, text after, what was there, who, a mark that was there before]. */
const LETTER = [['Dear ', 'Priya', ',', 'Anna'], ['Thank you for choosing Rye &amp; Co. for your party. Delivery is ', '€19', '.', '€91'], ['', 'Send us your order by Friday, and it’s all warm on Saturday.', '', 'Orders must be received by Friday. No exceptions.'], ['Everything comes in paper', ', not plastic', '.', '', 'Jonas'], ['Kind ', 'regards', ',<br>Maya', 'regrets']];
const sheet = (marks) => LETTER.map(([a, b, c, was, by]) => `<div${marks && by ? ' data-by' : ''}><p>${a}${marks ? `<ins>${b}</ins>` : b}${c}</p>${marks ? `<small><b>${by || 'Maya'}</b> ${was ? `Deleted: <del>${was}</del>` : 'Added on Monday'}</small>` : ''}</div>`).join('');
const NAME = ['Letter to Priya.docx', 'Letter to Priya, with changes.docx'], SAYS = ['<b>Your file stays clean.</b> Move the candle over it.', '<b>The copy shows every mark,</b> Jonas’s old one, too.'];
const CANDLE = '<svg class="cd-c" viewBox="0 0 60 150" aria-hidden="true"><path class="cd-fl" d="M30 4q17 24 7 37-7 7-14 0Q13 28 30 4z" fill="#ffb03a"/><path class="cd-fl" d="M30 20q8 12 3 19-3 3-6 0-5-7 3-19z" fill="#fff3c4"/><path d="M30 38v12" stroke="#3a2a1a" stroke-width="3"/><path d="M16 50q14-6 28 0v72H16z" fill="#fff4dc"/><path d="M16 50q14-6 28 0v10q-5 9-9 1t-9 5-10-3z" fill="#f3dcae"/><path d="M4 122h52q-3 20-26 20T4 122z" fill="#c9995f"/><path d="M52 124q12 2 2 14" fill="none" stroke="#c9995f" stroke-width="5"/></svg>';
const ROOM = `<svg class="cd-bg" viewBox="-1300 0 2600 500" aria-hidden="true"><g transform="translate(-900 20)"><rect width="190" height="230" rx="4" fill="#4a3b66"/><rect x="11" y="11" width="168" height="208" fill="#0f1230"/><circle cx="122" cy="66" r="24" fill="#fff0c4"/><circle cx="112" cy="60" r="21" fill="#0f1230"/><path d="M40 50h.1M66 110h.1M50 160h.1M140 140h.1" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M95 11v208M11 115h168" stroke="#4a3b66" stroke-width="8"/></g>
  <g transform="translate(720 40)" fill="#4a3b66"><path d="M0 60h260v9H0zM0 160h260v9H0z"/><path d="M20 60V18h22v42zM46 60V8h16v52zM66 60V24h26v36zM150 60q0-30 26-30t26 30z" opacity=".8"/><path d="M30 160v-44h40v44zM120 160v-56h18v56zM142 160v-48h22v48zM170 160v-60h14v60z" opacity=".8"/></g><path d="M-1300 418h2600v82h-2600z" fill="var(--table)"/><path d="M-1300 418h2600v9h-2600z" fill="#fff" opacity=".1"/></svg>`;

export const html = `<div class="cd" data-s="file" style="--x:330px;--y:120px"><div class="cd__s">${ROOM}<i class="cd__j">${person({ hair: 'bald', tint: 5, skin: 0, cloth: '#5d7f9a', extra: 'glasses' })}<b></b></i>
    <div class="cd__p"><p class="cd__n">${tile('w')}<span>${NAME[0]}</span></p><div class="cd__t">${sheet(false)}</div><div class="cd__t cd__t--m">${sheet(true)}</div><i class="cd__g"></i></div><div class="cd__c">${CANDLE}</div><p class="cd__q">Ah. Now I see it.</p></div>
  ${keys('Which file', ['Your file', 'A copy for your uncle'], 0)}<p class="of-say ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cd'), page = el.querySelector('.cd__p'), stage = el.querySelector('.cd__s'), candle = el.querySelector('.cd__c'), name = el.querySelector('.cd__n span'), text = el.querySelector('.of-say > span'), quote = el.querySelector('.cd__q'), buttons = [...el.querySelectorAll('.of-k button')];
  let copy = false, since = 0, hold = 0, aim = null, idle = 9, x = 60, y = 60;
  const to = (v) => { copy = v; since = 0; el.dataset.s = v ? 'copy' : 'file'; set(name, NAME[+v]); text.innerHTML = SAYS[+v]; press(buttons, +v); quote.toggleAttribute('data-on', v); };
  buttons.forEach((b, i) => { b.onclick = () => { to(!!i); hold = 6; }; });
  stage.addEventListener('pointermove', (e) => { const r = page.getBoundingClientRect(); aim = [(e.clientX - r.left) * (page.offsetWidth / r.width), (e.clientY - r.top) * (page.offsetHeight / r.height)]; idle = 0; if (STILL) { [x, y] = aim; put(); } });
  /** The flame is at x, y of the page. */
  function put() { el.style.setProperty('--x', `${x.toFixed(1)}px`); el.style.setProperty('--y', `${y.toFixed(1)}px`); candle.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; }
  if (STILL) { x = page.offsetWidth * 0.5; y = 120; put(); }
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; idle += dt; if (since > (copy ? 3.6 : 7) + hold) { hold = 0; if (idle > 2) to(!copy); }
    const w = page.offsetWidth, h = page.offsetHeight, goal = idle < 2 ? [clamp(aim[0], -40, w + 40), clamp(aim[1], -10, h)] : copy ? [w + 24, h * 0.62] : [w * (0.52 + 0.36 * Math.sin(since * 1.3 - 1.2)), h * (0.3 + 0.075 * since + 0.02 * Math.sin(since * 2.6))], k = 1 - Math.exp(-dt * (idle < 2 ? 14 : 4.5)); x += (goal[0] - x) * k; y += (goal[1] - y) * k; put();
  } });
}
