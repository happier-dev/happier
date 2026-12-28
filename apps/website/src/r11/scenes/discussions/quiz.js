// A quiz show, and five agents behind their desks. Say a name and only that desk lights up; ask nobody and it stays quiet. The knob on
// a desk is that agent's answer policy: turn it, and the same question goes differently. The four policies are the app's own.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';
import { CAST, badge, head } from './cast.js';

const POLICY = ['Answers when addressed', 'Reads only', 'Drafts for approval', 'Watches and speaks up'], [ASKED, READS, DRAFTS, WATCHES] = [0, 1, 2, 3];
/** Everybody's question, their answer, and what they say when they may speak up without being asked. */
const DESKS = [
  { id: 'claude', policy: ASKED, ask: 'why does the total say 0.30000000000000004?', says: 'Computers can’t write 0.1 exactly. Count in cents.', up: 'Tell them the card machine is slow today.' },
  { id: 'codex', policy: ASKED, ask: 'how many croissants fit in one box?', says: 'Twelve. Fourteen if nobody has to close it.', up: 'The canteen’s page says soup.' },
  { id: 'opencode', policy: READS, ask: 'is there anything left to check?', says: 'Pass. Codex has said it all.', up: 'I’m in. I don’t eat, but I’m in.' },
  { id: 'release', policy: DRAFTS, ask: 'what do we tell our customers?', says: '“Croissants are in two places at once.”', up: 'Version 43 is out. Bring cake.' },
  { id: 'antigravity', policy: WATCHES, ask: 'what breaks if we change the time zone?', says: 'Yesterday’s bread shows up as fresh. The rest is fine.', up: 'It rains at half past twelve. Take an umbrella.' },
];
const NAMES = DESKS.map((d) => CAST[d.id].name), LUNCH = 'Lunch at half past twelve?';
const TICKS = [-66, -22, 22, 66];
const knob = `<svg viewBox="0 0 60 49" aria-hidden="true">${TICKS.map((a) => `<path d="M30 6v6" stroke="currentColor" stroke-width="3" stroke-linecap="round" transform="rotate(${a} 30 32)" opacity=".55"/>`).join('')}<circle cx="30" cy="32" r="15" fill="#f4e6c8"/><path class="dqz__n" d="M30 32V21" stroke="#2a2147" stroke-width="4.5" stroke-linecap="round"/></svg>`;
const player = (id) => `<svg viewBox="0 0 140 172" aria-hidden="true"><path d="M26 174v-54c0-22 20-32 44-32s44 10 44 32v54z" fill="${CAST[id].dark}"/><path d="M58 90h24l-12 16z" fill="#fff"/><path d="M70 96l-13-7v15zM70 96l13-7v15z" fill="#ffcf4a"/><g class="dqz__h"><circle cx="112" cy="126" r="10" fill="${CAST[id].skin}"/></g>${head(id, 10, 0)}</svg>`;
const desk = (d, i) => `<li data-p="${d.policy}"><button type="button" class="dqz__a" data-ask="${i}"><span class="dqz__v">${player(d.id)}</span><i class="dqz__c" aria-hidden="true">Draft</i><span class="dqz__f"><i class="dqz__z" aria-hidden="true"></i><svg viewBox="0 0 24 24" aria-hidden="true">${badge(d.id, 0, 0, 24, '#fff')}</svg><b><span class="v-ask">Ask </span>${NAMES[i]}</b></span></button><button type="button" class="dqz__k" data-turn="${i}" aria-label="How ${NAMES[i]} answers: ${POLICY[d.policy]}">${knob}<span>${POLICY[d.policy]}</span></button></li>`;

/** What the big screen says: the message, then what became of it. */
function outcome(who, policy) {
  if (who < 0) { const up = DESKS.findIndex((_, i) => policy[i] === WATCHES); return { q: LUNCH, a: up < 0 ? 'You wrote to people. Nobody buzzes, and no turn is used.' : DESKS[up].up, by: up }; }
  const d = DESKS[who], p = policy[who];
  return p === READS ? { q: d.ask, a: `${NAMES[who]} reads along here. It never answers.`, by: -1 } : p === DRAFTS ? { q: d.ask, a: `${NAMES[who]} has an answer. Only you can see it, until you post it.`, by: who, draft: true } : { q: d.ask, a: d.says, by: who };
}
const FIRST = outcome(0, DESKS.map((d) => d.policy));
const longest = ['Yesterday’s bread shows up as fresh. The rest is fine. And more.', 'Release Bot has an answer. Only you can see it, until you post it.'];
export const html = `<div class="dqz"><svg class="dqz__y" viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g>${Array.from({ length: 12 }, (_, i) => `<path d="M0 0L${(300 * Math.cos((i * Math.PI) / 6)).toFixed(1)} ${(300 * Math.sin((i * Math.PI) / 6)).toFixed(1)}L${(300 * Math.cos((i * Math.PI) / 6 + 0.26)).toFixed(1)} ${(300 * Math.sin((i * Math.PI) / 6 + 0.26)).toFixed(1)}z"/>`).join('')}</g></svg>
  <div class="dqz__s" aria-live="polite"><p class="dqz__q"><b>You</b><span><em>@${NAMES[0]}</em> ${FIRST.q}</span></p><p class="dqz__o ed-reserve"><span>${FIRST.a}</span>${reserveHTML(longest)}</p></div>
  <ul class="dqz__d">${DESKS.map(desk).join('')}</ul><p class="dqz__b"><button type="button" data-ask="-1">Ask nobody: “${LUNCH}”</button></p></div>`;

const TURN = 4.4, PLAN = [0, -1, 3, 1, 2, 4];
export function mount(host) {
  const el = host.querySelector('.dqz'), rows = [...el.querySelectorAll('li')], question = el.querySelector('.dqz__q span'), answer = el.querySelector('.dqz__o span'), policy = DESKS.map((d) => d.policy); let who = 0, from = 0, now = 0, held = false, turn = 0, out = FIRST;
  const show = (u) => {
    set(answer, u > 1 ? out.a : who < 0 ? '…' : `${NAMES[who]}?`);
    rows.forEach((li, i) => { const on = u > 0.5 && (i === who && policy[i] !== READS || (u > 1 && i === out.by)); li.toggleAttribute('data-on', on); li.toggleAttribute('data-shakes', u > 0.7 && i === who && policy[i] === READS); li.toggleAttribute('data-talk', u > 1 && u < 3 && i === out.by && !out.draft); li.toggleAttribute('data-draft', u > 1 && i === out.by && !!out.draft); li.style.setProperty('--gaze', who < 0 || i === who ? '0px' : `${Math.sign(who - i) * 5}px`); });
  };
  const ask = (i) => { who = i; from = now; out = outcome(i, policy); question.innerHTML = i < 0 ? out.q : `<em>@${NAMES[i]}</em> ${out.q}`; show(STILL ? 9 : 0); };
  el.querySelectorAll('[data-ask]').forEach((b) => { b.onclick = () => { held = true; ask(+b.dataset.ask); }; });
  el.querySelectorAll('[data-turn]').forEach((b) => { b.onclick = () => { const i = +b.dataset.turn; held = true; policy[i] = (policy[i] + 1) % 4; rows[i].dataset.p = policy[i]; set(b.lastElementChild, POLICY[policy[i]]); b.setAttribute('aria-label', `How ${NAMES[i]} answers: ${POLICY[policy[i]]}`); ask(policy[i] === WATCHES ? -1 : i); }; });
  timeline({ el, still: 9, frame(t) { now = t; if (STILL) { show(9); return; } if (!held && t - from > TURN) { turn += 1; ask(PLAN[turn % PLAN.length]); } show(t - from); } });
}
