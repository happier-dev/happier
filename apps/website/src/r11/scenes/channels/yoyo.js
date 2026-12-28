// Five people lean over one long balcony, each in the chat they like, and play with a yo-yo. The message drops to your computer, is checked on
// the way, spins there while the agent works, and comes back up the same string into the same hand. One of them waits for your yes first.
import { person } from '../teams/people.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { app, who } from './parts.js';

const THROWS = [
  { id: 'slack', name: 'Slack', by: 'mara', where: '#releases', ask: 'Deploy drained in 7.9 s on staging. Is the retry cap still OK?', check: 'Mara is an allowed sender', kind: 'Linked Session', to: 'Release 0.3', sub: 'Claude Code · MacBook Pro', agent: 'claude' },
  { id: 'github', name: 'GitHub', by: 'jules', where: 'PR #212 comment', ask: 'CI flaked twice on checkout.spec.ts during the relay restart.', check: 'jules-dev is a repo member', kind: 'Linked Session', to: 'PR #212 · retry budget', sub: 'Codex · build-vps', agent: 'codex', yes: true },
  { id: 'discord', name: 'Discord', by: 'rin', where: '#release-0-3', ask: 'Seeing “Retrying…” for 12 s on 3G. Expected?', check: 'Rin is an allowed sender', kind: 'Discussion', to: 'Retry cap during deploys', sub: '4 people, 3 agents', agent: 'antigravity' },
  { id: 'telegram', name: 'Telegram', by: 'omar', where: 'Ops on-call', ask: 'Is the banner timer safe on unmount?', check: 'Omar paired with a one-time code', kind: 'Fresh Session', to: 'Ops on-call · banner timer', sub: 'New for this thread · replies only', agent: 'claude' },
  { id: 'email', name: 'Email', by: 'priya', where: 'releases@acme.dev', ask: 'Customer report: checkout hung for 20 s during last night’s deploy.', check: 'Signed by acme.dev (DKIM & DMARC)', kind: 'Fresh Session', to: 'Re: checkout hung for 20 s', sub: 'New for this thread · replies only', agent: 'claude' },
];
const say = (x) => `${x.name}: ${x.check}, so the message goes to the ${x.kind.toLowerCase()} “${x.to}”. The answer goes back to ${x.where}, once.`;
/** The arm that holds the string, over the rail. */
const arm = (p) => `<svg class="cyo__a" viewBox="0 0 60 96" aria-hidden="true"><path d="M-40 -4C-20 -16 40 -20 38 66" fill="none" stroke="${p.cloth}" stroke-width="20" stroke-linecap="round"/><path d="M-40 -4C-20 -16 40 -20 38 66" fill="none" stroke="rgba(0,0,0,.14)" stroke-width="20" stroke-linecap="round"/><rect x="25" y="66" width="25" height="22" rx="10" fill="${['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'][p.skin]}"/></svg>`;

export const html = `<div class="cyo"><ul>${THROWS.map((x, i) => `<li${i ? '' : ' data-on'}><button type="button" class="cyo__p" aria-pressed="${!i}" aria-label="${who(x.by).name} in ${x.name}, ${x.where}">${person(who(x.by))}<span class="cyo__f cyo__f--${x.id}">${app(x.id)}<b>${x.where}</b></span>${arm(who(x.by))}</button>
    <div class="cyo__d"><i class="cyo__s"></i><span class="cyo__y cyo__y--${x.id}"><i>${app(x.id)}</i></span><p class="cyo__c"><span>✓</span>${x.check}</p>${x.yes ? '<button type="button" class="go cyo__ok">Approve</button>' : ''}</div>
    <div class="cyo__g"><i class="cyo__l">${mark(x.agent)}</i><p><b>${x.to}</b><span>${x.kind}</span><span>${x.sub}</span></p></div></li>`).join('')}</ul>
  <p class="cyo__q"><span>${THROWS[0].ask}</span></p><p class="cyo__t ed-reserve"><span aria-live="polite">${say(THROWS[0])}</span>${reserveHTML(THROWS.map(say))}</p></div>`;

/** Seconds: down, how long it spins, up again, and a rest in the hand. */
const DOWN = 0.75, SPIN = 1.5, UP = 0.55, REST = 2.1, PATIENCE = 3.4;
export function mount(host) {
  const el = host.querySelector('.cyo'), items = [...el.querySelectorAll('li')], people = items.map((li) => li.querySelector('.cyo__p')), discs = items.map((li) => li.querySelector('.cyo__y')), strings = items.map((li) => li.querySelector('.cyo__s')), drops = items.map((li) => li.querySelector('.cyo__d')), bubble = el.querySelector('.cyo__q'), told = el.querySelector('.cyo__t span'), ok = el.querySelector('.cyo__ok');
  let at = 0, since = 0, yes = -1, far = 200, idle = 26;
  const place = () => { far = drops[0].clientHeight - discs[0].offsetHeight - 4; idle = innerWidth < 1024 ? 8 : 20; const r = items[at].getBoundingClientRect(), b = el.getBoundingClientRect(), half = bubble.offsetWidth / 2, x = r.left - b.left + r.width / 2, left = clamp(x, half + 14, b.width - half - 14); bubble.style.left = `${left.toFixed(0)}px`; bubble.style.setProperty('--tip', `${Math.max(x - left, 52 - half).toFixed(0)}px`); };
  let scene;
  const go = (i) => { at = i; since = scene.t; yes = -1; press(people, i); items.forEach((li, n) => li.toggleAttribute('data-on', n === i)); bubble.firstElementChild.textContent = THROWS[i].ask; told.textContent = say(THROWS[i]); place(); };
  scene = timeline({ el, still: 0, frame(t) {
    const asks = THROWS[at].yes; let u = t - since - 0.5;
    if (asks && !STILL) { if (yes < 0 && u > DOWN + 0.8 + PATIENCE) yes = t; if (yes < 0) u = Math.min(u, DOWN + 0.8); else u = DOWN + SPIN - 0.3 + (t - yes); }
    if (!STILL && u > DOWN + SPIN + UP + REST) { go((at + 1) % THROWS.length); return; }
    const down = STILL ? (yes >= 0 ? 0 : 1) : u < DOWN ? ease(u / DOWN) ** 1.4 : u < DOWN + SPIN ? 1 : 1 - ease((u - DOWN - SPIN) / UP), waits = asks && yes < 0 && (STILL || u >= DOWN + 0.8), back = STILL ? yes >= 0 : u > DOWN + SPIN + UP * 0.5;
    discs.forEach((d, i) => { const on = i === at, y = on ? idle + (far - idle) * down : idle + Math.max(0, Math.sin(t * 1.5 + i * 1.7)) * 16, spin = on ? (u < 0 ? 0 : u * 900) : Math.sin(t * 1.5 + i * 1.7) * 60; d.style.transform = `translate(-50%, ${y.toFixed(1)}px)`; d.firstElementChild.style.transform = `rotate(${(STILL ? 0 : spin % 360).toFixed(0)}deg)`; strings[i].style.height = `${(y + 6).toFixed(1)}px`; });
    const li = items[at]; li.toggleAttribute('data-checked', STILL || (u > DOWN * 0.55 && !back)); li.toggleAttribute('data-there', !back && (STILL || u > DOWN)); li.toggleAttribute('data-waits', waits); li.toggleAttribute('data-back', back); if (ok) ok.disabled = !waits || at !== 1;
  } });
  addEventListener('resize', () => setTimeout(place, 160)); document.fonts.ready.then(() => { place(); scene.redraw(); });
  people.forEach((p, i) => { p.onclick = () => { go(i); scene.redraw(); }; }); ok.onclick = () => { yes = scene.t; scene.redraw(); };
}
