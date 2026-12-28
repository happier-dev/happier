// The same small "when" on very different things. A session stands in the middle with four of them already on it, and everything else you
// run fills the screen around it. Pick a when, press any thing, and it starts to count; when its moment comes, its work begins.
import { logo, mark } from '../markup.js';
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { sign } from './signs.js';

/** What you can put on something. An event is named by the thing itself. */
const WHENS = [['half', 'Every 30 minutes'], ['nine', 'Weekdays at 9:00'], ['once', 'Once, in 20 minutes'], ['event', 'When something happens']];
/** A thing: its icon or logo, name and kind, the event it knows and what that sets off, and what a time sets off. `on` is there from the start. */
const PLACES = [
  { icon: 'cloud', name: 'Production', kind: 'Environment', event: 'A deploy fails', does: 'Find out why', timed: 'Run the smoke tests', on: 'event' },
  { icon: 'database', name: 'orders', kind: 'Database', event: 'A finding appears', does: 'Look at the slow query', timed: 'Look for slow queries', on: 'nine' },
  { icon: 'server', name: 'build-1', kind: 'Machine', event: 'An Action starts on it', does: 'Run your checks first', timed: 'Check for updates' },
  { icon: 'pulse', name: 'api', kind: 'Health check', event: 'It goes down', does: 'Read the logs', timed: 'Sum up how it did', on: 'event' },
  { icon: 'layers', name: 'Nightly', kind: 'Backup', event: 'A backup fails', does: 'Free some space', timed: 'Restore a copy and check it', on: 'event' },
  { icon: 'bot', name: 'Release captain', kind: 'Bot', event: 'A release branch appears', does: 'Prepare the release', timed: 'See what is left to ship', on: 'nine' },
  { logo: 'github', name: 'rye-shop', kind: 'Repository', event: 'Code is pushed', does: 'Deploy that commit', timed: 'Look for old packages', on: 'half' },
  { logo: 'sentry', name: 'Shop errors', kind: 'Sentry', event: 'A new issue', does: 'Trace the error', timed: 'Group what came in' },
  { icon: 'machines', name: 'mac-studio', kind: 'Machine', event: 'An Action starts on it', does: 'Run your checks first', timed: 'Restart if it needs to', on: 'nine' },
  { icon: 'branch', name: 'Pull request 142', kind: 'Pull request', event: 'A check fails', does: 'Investigate it', timed: 'Answer new comments', on: 'event' },
  { icon: 'folder', name: 'Invoices', kind: 'Folder', event: 'A file arrives', does: 'Summarise it', timed: 'Sort what came in', on: 'event' },
  { logo: 'discord', name: '#help', kind: 'Conversation', event: 'A message arrives', does: 'Answer in the thread', timed: 'Sum up open questions' },
  { icon: 'chart', name: 'Orders a day', kind: 'Shared number', event: 'It leaves its usual range', does: 'Say so, with the chart', timed: 'Send the chart' },
  { icon: 'issue', name: 'agent-ok', kind: 'Task label', event: 'A Task gets the label', does: 'Fix it, open a pull request', timed: 'Take the next Task' },
  { icon: 'person', name: 'Reviewer', kind: 'Role', event: 'A turn finishes', does: 'Review the change', timed: 'Review what is open' },
  { icon: 'cloud', name: 'Staging', kind: 'Environment', event: 'A deploy finishes', does: 'Run the smoke tests', timed: 'Bring its data up to date', on: 'once' },
  { icon: 'rocket', name: 'Deploy an app', kind: 'Action', event: 'Before it runs', does: 'Run the release tests', timed: 'Deploy what is ready' },
  { icon: 'channels', name: 'New order', kind: 'Webhook', event: 'It is called', does: 'File the order', timed: 'Try what failed again' },
];
/** The four on the session: when, what it sets off, and what the session says afterwards. */
const INSIDE = [['half', 'Every 30 minutes', 'Check the deploy', 'Still healthy. Nothing to do.'], ['nine', 'Weekdays at 9:00', 'Sum up yesterday', 'Two pull requests merged, one waits for you.'], ['event', 'When this turn finishes', 'Run the tests', '41 passed.'], ['event', 'When a check fails', 'Find out why', 'A date in a test was fixed to this year. Repaired.']];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], FROM = 8.4, TO = 11.9, HOUR = 8, DAY = (TO - FROM) * HOUR, GLOW = 2.8; // the part of a day that is played, seconds an hour takes, seconds a start is shown
const NINE = (9 - FROM) * HOUR, HALF = HOUR / 2, ONCE = HOUR / 3;
const dial = '<svg class="aw__o" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="9.5" pathLength="100"/><path d="M12 12V6.500"/></svg>'.replace('6.500', '6.5');
const says = (p, when) => (when === 'event' ? p.event : WHENS.find(([k]) => k === when)[1]), does = (p, when) => (when === 'event' ? p.does : p.timed);
const place = (p, i) => `<button type="button" class="aw__p" data-i="${i}"${p.on ? ' data-on' : ''} aria-pressed="${!!p.on}"><span class="aw__g">${p.logo ? logo(p.logo) : `<canvas data-dot-icon="${p.icon}" data-size="44" aria-hidden="true"></canvas>`}${dial}</span><b>${p.name}</b><small>${p.on ? says(p, p.on) : p.kind}</small></button>`;
const line = ([, , does2, back]) => `<li><span>${dial}From an automation · ${does2}</span><p>${back}</p></li>`;

export const html = `<div class="aw"><div class="aw__k" role="group" aria-label="Pick a when">${WHENS.map(([k, n], i) => `<button type="button" aria-pressed="${!i}">${k === 'event' ? sign('action') : dial}${n}</button>`).join('')}</div>
  <p class="aw__n"><b class="tnum">Monday, 9:00</b><span aria-live="polite">Now press anything to put it there.</span></p>
  <div class="aw__f"><div class="aw__side">${PLACES.slice(0, 9).map(place).join('')}</div>
    <div class="aw__s"><p class="aw__h">${mark('claude')}<b>Fix login</b><span>A session, still open</span></p>
      <div class="aw__a" role="group" aria-label="Automations in this session">${INSIDE.map(([, when, what]) => `<button type="button" aria-pressed="true">${dial}<span><b>${when}</b>${what}</span></button>`).join('')}</div>
      <ul class="aw__t">${INSIDE.map(line).slice(0, 3).join('')}</ul></div>
    <div class="aw__side">${PLACES.slice(9).map((p, i) => place(p, i + 9)).join('')}</div></div></div>`;

export function mount(host, paintIcons) {
  const el = host.querySelector('.aw'), picks = [...el.querySelectorAll('.aw__k button')], clockNode = el.querySelector('.aw__n b'), saysNode = el.querySelector('.aw__n span'), feed = el.querySelector('.aw__t'), nodes = [...el.querySelectorAll('.aw__p')], own = [...el.querySelectorAll('.aw__a button')];
  let pick = 0, day = 0, now = STILL ? NINE + 1 : 0, held = 0;
  /** One automation: what it is on, when it runs, and since when it counts. `first` starts it soon after you put it there, so you see it work. */
  const make = (node, when, i) => ({ node, when, since: now, lit: -9, done: false, first: 0, wait: 5 + hash(i, 3) * 15 });
  const put = PLACES.map((p, i) => (p.on ? make(nodes[i], p.on, i) : null)), inside = INSIDE.map(([when], i) => ({ ...make(own[i], when, i + 40), wait: [0, 0, 7, 12][i] }));
  /** How far it is on its way to its next start, from 0 to 1, and whether that moment was passed since the last frame. */
  function toward(a, was) {
    if (a.done) return [1, false];
    if (a.when === 'half') { const k = (now % HALF) / HALF; return [k, k < (was % HALF) / HALF && now > was]; }
    if (a.when === 'nine') return [now >= NINE ? (now - NINE) / DAY : 1 - (NINE - now) / DAY, was < NINE && now >= NINE];
    const takes = a.when === 'once' ? ONCE : a.first || a.wait, since = now - a.since; return [clamp(since / takes), was - a.since < takes && since >= takes];
  }
  function step(a, was, shownNow, name, start) {
    const [k, due] = toward(a, was); if (due) { a.lit = shownNow; if (a.when === 'once') a.done = true; else if (a.when === 'event') { a.since = now; a.first = 0; } start?.(); }
    const lit = shownNow - a.lit < GLOW && shownNow >= a.lit; a.node.toggleAttribute('data-lit', lit); a.node.toggleAttribute('data-event', a.when === 'event'); a.node.style.setProperty('--k', a.when === 'event' ? 0 : k.toFixed(3)); if (name) name(lit, a.done);
  }
  const write = (i) => { const node = document.createElement('template'); node.innerHTML = line(INSIDE[i]); feed.prepend(node.content.firstChild); while (feed.children.length > 4) feed.lastElementChild.remove(); };

  const scene = timeline({ el, still: 1, frame(t, dt) {
    const was = now; now += dt;
    put.forEach((a, i) => { if (a) step(a, was, t, (lit, done) => set(a.node.lastElementChild, lit ? does(PLACES[i], a.when) : done ? 'Done' : says(PLACES[i], a.when))); });
    inside.forEach((a, i) => { if (own[i].getAttribute('aria-pressed') === 'true') step(a, was, t, null, () => write(i)); });
    if (now >= DAY) nextDay();
    const hour = FROM + now / HOUR, minutes = Math.floor((hour % 1) * 60 / 5) * 5; set(clockNode, `${DAYS[day]}, ${Math.floor(hour)}:${String(minutes).padStart(2, '0')}`);
    if (held && t > held) { held = 0; set(saysNode, 'Now press anything to put it there.'); }
  } });
  function nextDay() { const shift = now; day = (day + 1) % 5; now = 0; [...put, ...inside].forEach((a) => { if (a) a.since -= shift; }); }
  picks.forEach((b, i) => { b.onclick = () => { pick = i; press(picks, i); set(saysNode, 'Now press anything to put it there.'); }; });
  nodes.forEach((node, i) => { node.onclick = () => {
    const p = PLACES[i], when = WHENS[pick][0], off = put[i]?.when === when && !put[i].done; node.setAttribute('aria-pressed', String(!off)); node.toggleAttribute('data-on', !off);
    if (off) { put[i] = null; node.removeAttribute('data-lit'); node.removeAttribute('data-event'); node.style.removeProperty('--k'); set(node.lastElementChild, p.kind); set(saysNode, `Taken off ${p.name}.`); }
    // Nobody should wait for it: a morning time jumps to just before nine, an event happens soon.
    else { if (when === 'nine' && !STILL) { nextDay(); now = NINE - 1.6; } put[i] = make(node, when, i); put[i].first = 1.8; set(node.lastElementChild, STILL ? does(p, when) : says(p, when)); if (STILL) node.setAttribute('data-lit', ''); set(saysNode, `${says(p, when)}: ${does(p, when)[0].toLowerCase()}${does(p, when).slice(1)}. On ${p.name}.`); }
    held = scene.t + 7;
  }; });
  own.forEach((b, i) => { b.onclick = () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); if (on) { inside[i].since = now; if (STILL) write(i); } else b.removeAttribute('data-lit'); }; });
  paintIcons(el);
}
