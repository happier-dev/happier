// Your desk from above. You pick up your coffee, your notebook and your phone and leave; the laptop stays, and the thread in it goes
// on. After a while the phone in your hand asks the one thing that is yours to decide.
import { mark } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const AWAY = 0.4, ASKS = 5.4, OWN = 12.5, WORK = [['Edited the order page', 0], ['Tests pass, 41 of 41', 1.8], ['Wrote the release note', 3.2], ['Wants to push to main', 4.8]];
/** What you can answer, what the phone says then, and what the agent does next. */
const ANSWERS = [
  ['Allow once', 'The push runs. The next one asks again.', 'Pushed. Watching the checks'],
  ['Always allow', 'Matching commands run in this session without asking.', 'Pushed. Watching the checks'],
  ['Deny', 'It won’t push. The agent takes another way.', 'Opened a pull request instead'],
];
const things = {
  ring: '<svg viewBox="0 0 170 170"><circle cx="85" cy="85" r="70" fill="none" stroke="rgba(20,12,8,.34)" stroke-width="7" stroke-dasharray="330 18 60 32"/></svg>',
  mug: '<svg viewBox="0 0 190 170"><path d="M142 60c34-14 46 6 40 24-5 16-24 24-42 20" fill="none" stroke="var(--clay)" stroke-width="15" stroke-linecap="round"/><circle cx="84" cy="85" r="76" fill="var(--clay)"/><circle cx="84" cy="85" r="61" fill="var(--clay-2)"/><circle cx="84" cy="85" r="56" fill="#3b2318"/><path d="M58 66a34 34 0 0 1 30-16" fill="none" stroke="#8a5a3c" stroke-width="5" stroke-linecap="round"/></svg>',
  notebook: '<svg viewBox="0 0 250 330"><rect x="8" y="6" width="226" height="316" rx="12" fill="var(--paper)"/><rect x="8" y="6" width="34" height="316" rx="12" fill="var(--paper-2)"/><g stroke="var(--pen)" stroke-width="5" stroke-linecap="round" fill="none"><path d="M66 62c26-14 34 14 58 0s34 10 50-2M66 104c30-8 52 8 92-2M66 146c16-10 30 6 50 0"/></g><g transform="rotate(16 200 210)"><rect x="190" y="96" width="17" height="190" rx="8" fill="var(--clay)"/><path d="M190 280h17l-8.500 26z" fill="var(--paper-2)"/></g></svg>',
  phone: '<svg viewBox="0 0 120 240"><rect x="3" y="3" width="114" height="234" rx="22" fill="#0d0f0f"/><rect x="9" y="9" width="102" height="222" rx="17" fill="#1b2221"/><rect x="42" y="16" width="36" height="10" rx="5" fill="#000"/></svg>',
  headphones: '<svg viewBox="0 0 270 250"><path d="M48 168C20 60 90 18 135 18s115 42 87 150" fill="none" stroke="var(--paper)" stroke-width="20" stroke-linecap="round"/><rect x="18" y="132" width="58" height="98" rx="27" fill="var(--paper-2)"/><rect x="194" y="132" width="58" height="98" rx="27" fill="var(--paper-2)"/></svg>',
  plant: '<svg viewBox="0 0 300 300"><g fill="var(--leaf)"><path d="M150 150C60 130 20 70 26 20c60 0 116 46 124 130z"/><path d="M150 150C150 60 200 14 258 12c10 62-30 124-108 138z"/><path d="M150 150c90-10 128 40 134 92-60 14-120-18-134-92z"/><path d="M150 150c-90 0-128 50-126 106 60 12 118-22 126-106z" opacity=".82"/><path d="M150 150c-30 70-14 120 26 146 32-46 26-100-26-146z" opacity=".9"/></g></svg>',
};

export const html = `<div class="dk" data-away><div class="dk__o" aria-hidden="true">${Object.entries(things).map(([id, svg]) => `<i class="dk__i dk__i--${id}">${svg}</i>`).join('')}</div>
  <div class="dk__l"><div class="dk__s"><header>${mark('claude')}<b>Order page</b><span>Claude Code</span></header><ul>${WORK.map(([text]) => `<li>${text}</li>`).join('')}<li class="dk__n" aria-live="polite">Waiting for you</li></ul></div><div class="dk__k" aria-hidden="true">${'<i></i>'.repeat(42)}<b></b></div></div>
  <div class="dk__p"><div class="dk__ph"><i aria-hidden="true"></i><p class="dk__w">You, on the train</p><div class="dk__q"><p><em></em>Needs you</p><h3>Push to main?</h3><code>git push origin main</code><div>${ANSWERS.map(([name], i) => `<button type="button"${i ? '' : ' class="go"'}>${name}</button>`).join('')}</div><span aria-live="polite">Pushing always waits for a person.</span></div></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dk'), work = [...el.querySelectorAll('.dk__s li')], last = work.pop(), hand = el.querySelector('.dk__p'), card = el.querySelector('.dk__q'), says = card.querySelector('span'), keys = [...card.querySelectorAll('button')]; let answer = -1, since = 0;
  const scene = timeline({ el, still: ASKS + 2, frame(t) {
    if (!STILL) { if (answer < 0 && t > OWN) { answer = 0; since = t; } if (answer >= 0 && t > since + 7) { answer = -1; scene.t = 0; t = 0; } }
    const back = answer >= 0 && t > since + 5, away = t > AWAY && !back, asks = t > ASKS && !back; el.toggleAttribute('data-away', away);
    work.forEach((li, i) => { li.style.opacity = ease((t - WORK[i][1]) / 0.5); li.toggleAttribute('data-now', i === work.length - 1 && answer < 0); });
    last.style.opacity = ease((t - ASKS) / 0.4); set(last, answer < 0 ? 'Waiting for you' : ANSWERS[answer][2]); last.toggleAttribute('data-ok', answer >= 0);
    hand.toggleAttribute('data-on', asks); hand.inert = !asks; card.toggleAttribute('data-ok', answer >= 0);
    set(says, answer < 0 ? 'Pushing always waits for a person.' : ANSWERS[answer][1]);
    keys.forEach((b, i) => { b.setAttribute('aria-pressed', String(i === answer)); });
    hand.style.setProperty('--buzz', !STILL && asks && answer < 0 ? (Math.sin(t * 60) * 1.6 * clamp(1 - (t - ASKS - 0.6) / 0.5) * clamp((t - ASKS - 0.5) * 9)).toFixed(2) : 0);
  } });
  keys.forEach((b, i) => { b.onclick = () => { answer = i; since = scene.t; scene.redraw(); }; });
}
