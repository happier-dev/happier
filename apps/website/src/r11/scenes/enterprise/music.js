// An office cut open, two floors from edge to edge, with music in every room. The company plays lift music for everybody. A Team would rather have
// samba, Ben has a record of his own, and in the Payments project it is whales, whoever comes in. You hear what is nearest. Until the company
// requires something: then every room plays the same, and says who wants it so. The same rule as for a setting (plan 16, managed defaults).
import { STILL, hash, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { robot, say, tell } from './parts.js';

const ORG = 'Northstar', TEAM = 'Checkout';
/** Where a choice can come from: [what it plays, its value for the setting, what the room says about it, beats a second]. */
const FROM = {
  org: ['Lift music', 'Default', `from ${ORG}`, 0.8], team: ['Samba', 'Accept edits', `from ${TEAM}`, 2.6], me: ['Ben’s record', 'Auto', 'his own choice', 3.6],
  project: ['Whales', 'Read-only', 'from Payments', 0.4], must: ['Lift music', 'Default', `Managed by ${ORG}`, 0.8],
};
const who = (n) => person(somebody(n), { full: true });
/** [id, its name, whose choices reach it (nearest first), who is in it, what stands there] */
const ROOMS = [
  ['team', 'Team Checkout', ['team', 'org'], [person('maya', { full: true, arm: 'up' }), robot('claude', { up: true }), person('jules', { full: true })], ''],
  ['ben', 'Ben, at his desk', ['me', 'team', 'org'], [person('ben', { full: true }), robot('codex')], 'desk'],
  ['payments', 'Project Payments', ['project', 'team', 'org'], [person('priya', { full: true }), robot('opencode')], 'plant'],
  ['support', 'Team Support', ['org'], [who(5), robot('claude'), who(12)], 'plant'],
  ['lift', 'The lift', ['org'], [who(3), who(9), robot('codex'), who(14)], 'doors'],
  ['desk', 'Reception', ['org'], [who(17), robot('antigravity')], 'desk'],
];
const PRESS = [['org', `${ORG} plays lift music`], ['team', 'Checkout plays samba'], ['me', 'Ben has his own record'], ['project', 'Payments plays whales']];
const SAYS = {
  org: `<b>${ORG} plays lift music for everybody.</b> Whoever has nothing of their own hears that.`,
  team: `<b>${TEAM} plays samba.</b> It counts for the whole Team, until something is nearer.`,
  me: '<b>Ben has a record of his own.</b> Your own choice comes before your Team’s.',
  project: '<b>In Payments it’s whales, whoever comes in.</b> A project is nearer than your own default.',
  must: `<b>Now it’s required.</b> Every room plays the same, and each says who wants it so.`,
  none: '<b>Nobody chose anything.</b> Then Happier’s own default counts.',
};
const LEVELS = Object.keys(FROM), NOTES = ['♪', '♫', '♩'];
const of = (reach, on) => (on.must ? 'must' : reach.find((id) => on[id]) ?? 'none');
const value = (id) => (id === 'none' ? '<b>Default</b><small>nobody chose</small>' : `<b>${FROM[id][1]}</b><small>${FROM[id][2]}</small>`);
const START = { org: true, team: true, me: true, project: true, must: false };

export const html = `<div class="en en-mu"><p class="en-mu__q"><span>One setting, for example</span> <b>Permissions in new sessions</b></p><div class="en-mu__h">${ROOMS.map(([id, name, reach, people, thing]) => `<section data-room="${id}" data-from="${of(reach, START)}"><h4>${name}</h4><p class="en-mu__v">${value(of(reach, START))}</p>
    <i class="en-mu__sp" aria-hidden="true"></i>${thing ? `<i class="en-mu__t en-mu__t--${thing}" aria-hidden="true"></i>` : ''}<div class="en-mu__p" aria-hidden="true">${people.map((p) => `<i>${p}</i>`).join('')}</div><div class="en-mu__n" aria-hidden="true">${NOTES.map((n) => `<i>${n}</i>`).join('')}</div></section>`).join('')}</div>
  <div class="en-keys en-mu__k" role="group" aria-label="Who has chosen something">${PRESS.map(([id, text]) => `<button type="button" aria-pressed="true" data-l="${id}"><i></i>${text}</button>`).join('')}<button type="button" aria-pressed="false" data-l="must"><i></i>Require it</button></div>${say(SAYS.project, Object.values(SAYS))}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-mu'), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  const rooms = [...el.querySelectorAll('[data-room]')].map((node, i) => ({ node, reach: ROOMS[i][2], text: node.querySelector('.en-mu__v'), people: [...node.querySelectorAll('.en-mu__p > i')], notes: [...node.querySelectorAll('.en-mu__n i')] }));
  let on = { ...START }, held = false, at = -1;
  const show = (said) => {
    for (const r of rooms) { const id = of(r.reach, on); if (r.node.dataset.from !== id) { r.node.dataset.from = id; r.text.innerHTML = value(id); } }
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(on[b.dataset.l]))); tell(told, SAYS[said]);
  };
  // It begins with the company alone; then each level chooses something nearer, and at the end the company requires its own.
  const PLAY = [['org', { org: true }], ['team', { org: true, team: true }], ['me', { org: true, team: true, me: true }], ['project', START], ['must', { ...START, must: true }]], AT = [0, 0.7, 2.6, 4.5, 8.4], END = 12.4;
  const scene = timeline({ el, len: 1e6, frame(t) {
    if (!STILL && !held) { const u = t % END, s = AT.findLastIndex((x) => u >= x); if (s !== at) { at = s; on = { org: false, team: false, me: false, project: false, must: false, ...PLAY[s][1] }; show(PLAY[s][0]); } }
    if (STILL) return;
    rooms.forEach((r, k) => {
      const id = r.node.dataset.from, pace = id === 'none' ? 0 : FROM[id][3], beat = t * pace * Math.PI;
      r.people.forEach((p, i) => { const hop = id === 'team' || id === 'me' ? Math.abs(Math.sin(beat + i * 0.9)) * (id === 'me' ? 13 : 9) : 0, sway = Math.sin(beat * (id === 'project' ? 1.6 : 1) + i * 1.3) * (id === 'team' ? 7 : id === 'me' ? 4 : id === 'project' ? 5 : 0.8); p.style.transform = `translateY(${(-hop).toFixed(1)}px) rotate(${sway.toFixed(1)}deg)`; });
      r.notes.forEach((n, i) => { const v = (t * (0.18 + pace * 0.09) + i / 3 + k * 0.17) % 1; n.style.opacity = pace ? Math.min(1, v * 6, (1 - v) * 3).toFixed(2) : 0; n.style.transform = `translate(${((i - 1) * 34 + Math.sin(v * 7 + i) * 12).toFixed(1)}px, ${(v * 74).toFixed(1)}px) rotate(${((hash(i, k) - 0.5) * 40).toFixed(0)}deg)`; });
    });
  } });
  buttons.forEach((b) => { b.onclick = () => { held = true; const id = b.dataset.l; on = { ...on, [id]: !on[id] }; const top = LEVELS.toReversed().find((l) => on[l] && (l !== 'org' || on.org)); show(on[id] ? id : on.must ? 'must' : top ?? 'none'); scene.redraw(); }; });
}
