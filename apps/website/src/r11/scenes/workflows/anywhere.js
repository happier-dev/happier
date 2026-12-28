// The things you work with, lying about from one side of the screen to the other, and small alarm clocks clipped onto them. Pick a clock,
// press a thing, and it stays there. When it rings, the thing itself does its work: the folder hands out a file, the table finds its slow
// row, the failed check turns green. An open session in the middle has four of its own.
import { facts, logo, mark } from '../markup.js';
import { STILL, hash, press, set, timeline } from '../scene.js';

/** An alarm clock. The one for events has a flash on its face. */
const clock = (kind = 'time') => `<svg class="aw__c" data-c="${kind}" viewBox="0 0 40 44" aria-hidden="true"><path class="bell" d="M3.5 13a7 7 0 0 1 11-8zM36.5 13a7 7 0 0 0-11-8z"/><path class="leg" d="M10 36l-3.5 5M30 36l3.5 5"/><circle class="rim" cx="20" cy="23" r="16"/><circle class="face" cx="20" cy="23" r="12"/><path class="hand" d="${kind === 'event' ? 'M21.5 14.5L15 24h4.5l-1.5 7.5L25 22h-4.5z' : 'M20 15v8l5 3.5'}"/></svg>`;
const WHENS = [['half', 'Every 30 minutes'], ['nine', 'Weekdays at 9:00'], ['once', 'Once, in 20 minutes'], ['event', 'When something happens']];
const bars = (list) => list.map((h) => `<i style="--h:${h}%"></i>`).join('');

/** A thing: its key, name and kind, the event it knows and what that sets off, what a time sets off, the clock on it from the start, and how it looks. */
const THINGS = [
  ['pr', 'Pull request 142', 'Pull request', 'A check fails', 'Investigate it', 'Answer new comments', 'event', '<b>Fix the total on receipts</b><em>lint</em><em>types</em><em data-x>tests</em><em>build</em>'],
  ['db', 'orders', 'Database', 'A finding appears', 'Look at the slow query', 'Look for slow queries', 'nine', [['Maya', '12.40'], ['Jonas', '8.00'], ['Priya', '21.50'], ['Leo', '4.20']].map(([a, b], i) => `<span${i === 2 ? ' data-x' : ''}><b>${a}</b><i>${b}</i></span>`).join('')],
  ['repo', 'rye-shop', 'Repository', 'Code is pushed', 'Deploy that commit', 'Look for old packages', 'half', `${logo('github')}<i></i><i></i><i></i><i data-x></i>`],
  ['chat', '#help', 'Conversation', 'A message arrives', 'Answer in the thread', 'Sum up open questions', '', `<span>${logo('discord')}<b>Do you ship on Sundays?</b></span><span data-x><b>Yes, until noon.</b></span>`],
  ['server', 'build-1', 'Machine', 'An Action starts on it', 'Run your checks first', 'Check for updates', '', '<i></i><i></i><i></i>'],
  ['health', 'api', 'Health check', 'It goes down', 'Read the logs', 'Sum up how it did', 'event', '<svg viewBox="0 0 200 60" aria-hidden="true"><path d="M0 38h52l7-20 10 34 8-14h123"/><path data-x d="M0 38h52l7-20 10 34 8-14h24l8 18h26l8-18h57"/></svg>'],
  ['number', 'Orders a day', 'Shared number', 'It leaves its usual range', 'Say so, with the chart', 'Send the chart', '', `<b>214</b><span>${bars([46, 58, 52, 66, 60, 72, 40])}</span>`],
  ['task', 'agent-ok', 'Task label', 'A Task gets the label', 'Fix it, open a pull request', 'Take the next Task', '', '<i data-x></i><b>Wrong date on the invoice</b><em>agent-ok</em>'],
  ['deploy', 'Production', 'Environment', 'A deploy fails', 'Find out why', 'Run the smoke tests', 'event', '<b>rye.example.com</b><i><s></s></i><em>Version 43</em>'],
  ['folder', 'Invoices', 'Folder', 'A file arrives', 'Summarise it', 'Sort what came in', 'event', '<i data-x></i><s></s>'],
  ['backup', 'Nightly', 'Backup', 'A backup fails', 'Free some space', 'Restore a copy and check it', 'event', '<i></i><i></i><i></i><i data-x></i>'],
  ['bot', 'Release captain', 'Bot', 'A release branch appears', 'Prepare the release', 'See what is left to ship', 'nine', '<i></i><i></i>'],
  ['hook', 'New order', 'Webhook', 'It is called', 'File the order', 'Try what failed again', '', '<span><b>1 rye loaf</b><b>2 cinnamon buns</b><b>€ 11.20</b></span>'],
  ['sentry', 'Shop errors', 'Sentry', 'A new issue', 'Trace the error', 'Group what came in', '', `${logo('sentry')}<b data-x>1</b>`],
];
/** The four on the session: which clock, when, what it sets off, and what the session says afterwards. */
const INSIDE = [['half', 'Every 30 minutes', 'Check the deploy', 'Still healthy. Nothing to do.'], ['nine', 'Weekdays at 9:00', 'Sum up yesterday', 'Two pull requests merged, one waits for you.'], ['event', 'When this turn finishes', 'Run the tests', '41 passed.'], ['event', 'When a check fails', 'Find out why', 'A date in a test was fixed to this year. Repaired.']];
const kindOf = (when) => (when === 'event' ? 'event' : 'time'), says = (p, when) => (when === 'event' ? p[3] : WHENS.find(([k]) => k === when)[1]), does = (p, when) => (when === 'event' ? p[4] : p[5]);
const thing = (p, i) => `<button type="button" class="aw__p" data-k="${p[0]}" style="--i:${i};--r:${((hash(i, 2) - 0.5) * 5).toFixed(1)}deg;--y:${Math.round((hash(i, 6) - 0.5) * 18)}px"${p[6] ? ' data-on' : ''} aria-pressed="${!!p[6]}"><span class="aw__x aw__x--${p[0]}">${p[7]}</span><span class="aw__clip">${clock(kindOf(p[6]))}</span><b>${p[1]}</b><small>${p[6] ? says(p, p[6]) : p[2]}</small></button>`;
const line = ([when, name, what, back]) => `<li>${clock(kindOf(when))}<p><span>${name}: ${what[0].toLowerCase()}${what.slice(1)}</span>${back}</p></li>`;

export const html = `<div class="aw"><div class="aw__k" role="group" aria-label="Pick a trigger">${WHENS.map(([k, n], i) => `<button type="button" aria-pressed="${!i}">${clock(kindOf(k))}${n}</button>`).join('')}</div>
  <div class="aw__f">${THINGS.slice(0, 2).map(thing).join('')}
    <div class="aw__s"><p class="aw__h">${mark('claude')}<b>Fix login</b><span>A session, still open</span></p><ul>${INSIDE.map(line).join('')}</ul>
      <div class="aw__a" role="group" aria-label="Triggers on this session">${INSIDE.map(([when, name, what]) => `<button type="button" aria-pressed="true" aria-label="${name}: ${what}">${clock(kindOf(when))}</button>`).join('')}</div></div>
    ${THINGS.slice(2).map((p, i) => thing(p, i + 2)).join('')}</div>
  <p class="aw__n" aria-live="polite">Pick a trigger, then press anything.</p>
  ${facts([['Before or after an Action', 'Deploy an app waits until your release tests have passed. Every commit can start your checks.'], ['After a deploy, too', 'When a deploy to Staging finishes, run the smoke tests, or bring its data up to date once a night.'], ['On a Role', 'Whenever a turn finishes, your Reviewer reviews the change, and every morning whatever is still open.'], ['On the computer itself', 'mac-studio looks for updates and restarts if it needs to, at the hour you choose.']])}</div>`;

const EVERY = { half: 13, nine: 21, event: 16, once: 1e9 }, HIT = 1.1, WORK = 3.4, FLY = 0.55; // seconds between two rings, what happens first, how long the work shows, the clock's way
export function mount(host) {
  const el = host.querySelector('.aw'), picks = [...el.querySelectorAll('.aw__k button')], nodes = [...el.querySelectorAll('.aw__p')], own = [...el.querySelectorAll('.aw__a button')], feed = el.querySelector('.aw__s ul'), note = el.querySelector('.aw__n');
  let pick = 0, now = 0, held = 0, gift = 3.2;
  const make = (when, at) => ({ when, at, last: -99 }), put = THINGS.map((p, i) => (p[6] ? make(p[6], 0.8 + ((i * 5) % 14) * 1.05) : null)), inside = INSIDE.map(([when], i) => make(when, [9.2, 13.8, 2.4, 18.4][i]));
  const caption = (i, text) => set(nodes[i].lastElementChild, text);
  /** Clip a clock onto a thing, or take it off. It flies over from the row above. */
  function clip(i, w, byHand) {
    const p = THINGS[i], node = nodes[i], when = WHENS[w][0], holder = node.querySelector('.aw__clip'); holder.innerHTML = clock(kindOf(when)); put[i] = make(when, now + FLY + 0.7); node.toggleAttribute('data-on', true); node.setAttribute('aria-pressed', 'true'); caption(i, says(p, when));
    if (STILL) { node.setAttribute('data-lit', ''); caption(i, does(p, when)); } else { const from = picks[w].firstElementChild.getBoundingClientRect(), to = holder.getBoundingClientRect(); holder.animate([{ transform: `translate(${from.x - to.x}px,${from.y - to.y}px) scale(.8)` }, { transform: 'none' }], { duration: FLY * 1000, easing: 'cubic-bezier(.3, .7, .2, 1.1)' }); }
    if (byHand) set(note, `${says(p, when)}: ${does(p, when)[0].toLowerCase()}${does(p, when).slice(1)}. On ${p[1]}.`);
  }
  function off(i) { put[i] = null; for (const a of ['data-on', 'data-lit', 'data-hit', 'data-ring']) nodes[i].removeAttribute(a); nodes[i].setAttribute('aria-pressed', 'false'); caption(i, THINGS[i][2]); }
  const scene = timeline({ el, still: 1, frame(_, dt) {
    if (STILL) { put.forEach((a, i) => { if (a && i % 2) { nodes[i].setAttribute('data-lit', ''); caption(i, does(THINGS[i], a.when)); } }); return; }
    now += dt;
    put.forEach((a, i) => {
      if (!a) return; if (now >= a.at) { a.last = a.at; a.at += EVERY[a.when]; } const since = now - a.last, hit = a.when === 'event' && since < HIT, lit = since < WORK && !hit, node = nodes[i], had = node.hasAttribute('data-lit') || node.hasAttribute('data-hit');
      node.toggleAttribute('data-hit', hit); node.toggleAttribute('data-lit', lit); node.toggleAttribute('data-ring', since < 1 + (a.when === 'event' ? HIT : 0) && !hit); if (hit || lit) caption(i, hit ? THINGS[i][3] : does(THINGS[i], a.when)); else if (had) caption(i, a.when === 'once' ? 'Done' : says(THINGS[i], a.when));
    });
    inside.forEach((a, i) => { if (own[i].getAttribute('aria-pressed') !== 'true') return; if (now >= a.at) { a.last = a.at; a.at += 21; const row = document.createElement('template'); row.innerHTML = line(INSIDE[i]); feed.prepend(row.content.firstChild); while (feed.children.length > 4) feed.lastElementChild.remove(); } own[i].toggleAttribute('data-ring', now - a.last < 1); });
    // Until somebody plays, a clock finds a new place now and then.
    if (now > gift && now > held) { gift = now + 6.5; const free = put.findIndex((a, i) => !a && hash(i, Math.floor(now)) > 0.35); if (free >= 0) { const w = Math.floor(hash(free, now) * 4); press(picks, w); pick = w; clip(free, w); } else put.forEach((_, i) => { if (!THINGS[i][6]) off(i); }); }
  } });
  picks.forEach((b, i) => { b.onclick = () => { held = now + 25; pick = i; press(picks, i); set(note, `${WHENS[i][1]}. Now press what it should work on.`); }; });
  nodes.forEach((node, i) => { node.onclick = () => { held = now + 25; if (put[i]?.when === WHENS[pick][0]) { off(i); set(note, `Taken off ${THINGS[i][1]}.`); } else clip(i, pick, true); }; });
  own.forEach((b, i) => { b.onclick = () => { held = now + 25; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); set(note, on ? `${INSIDE[i][1]}: ${INSIDE[i][2][0].toLowerCase()}${INSIDE[i][2].slice(1)}. In Fix login.` : `Taken off Fix login.`); if (on) inside[i].at = now + 0.6; }; });
  return scene;
}
