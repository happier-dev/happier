// Everybody who can open one session, as five cats on a wall at night. Something happens in it: who wants to hear everything jumps up,
// who follows quietly opens one eye, who doesn't follow sleeps on. The levels and what they let through are the product's own table.
import { FOLLOW_LEVELS, followRoute } from '../../engines/follow.js';
import { STILL, press, set, timeline } from '../scene.js';
import { sign } from './people.js';

const EVENTS = [
  { kind: 'update_posted', name: 'Maya posts an update', text: 'rc.2 is on TestFlight. Smoke tests pass on the iPhone 15 and Pixel 8; release notes are next.' },
  { kind: 'needs_you', name: 'Needs a decision', text: 'Send rc.2 to the 38 external testers tonight, or keep it internal?' },
  { kind: 'failed_or_stopped', name: 'A run fails', text: 'Smoke test on Pixel 8: 2 of 9 checks failed after a fresh install.' },
  { kind: 'finished', name: 'It finishes', text: 'rc.2 uploaded, release notes drafted for review.' },
  { kind: 'message', name: 'Just a message', text: 'Bumped the build number to 413 and re-ran fastlane.' },
];
const CATS = [
  { name: 'Jules', level: 'important', fur: '#33303f', belly: '#4b4759', eye: '#8fe0a8' }, { name: 'Ana', level: 'everything', fur: '#d98443', belly: '#f3c795', eye: '#2f2a2a' }, { name: 'Ben', level: 'quiet', fur: '#8d95a6', belly: '#c3c9d5', eye: '#2f2a2a' },
  { name: 'Priya', level: 'off', fur: '#efe6d8', belly: '#fff', eye: '#2f2a2a' }, { name: 'Release lead', session: true, level: 'important', fur: '#4a5a76', belly: '#7488ab', eye: '#ffd98a' },
];
const LEVELS = { ...Object.fromEntries(Object.entries(FOLLOW_LEVELS).map(([id, l]) => [id, l.label])), off: 'Not following' };
/** What arrives, and how the cat takes it. */
const GETS = { person: { interrupt: 'Push + Inbox', quiet: 'In the Inbox', off: 'Not included' }, session: { interrupt: 'Woken', quiet: 'On its next turn', off: 'Not included' } };
const route = (cat, level, kind) => (level === 'off' ? 'off' : followRoute(level, kind));
const gets = (cat, level, kind) => (level === 'off' ? 'Sleeps, can open it' : GETS[cat.session ? 'session' : 'person'][route(cat, level, kind)]);

const ears = (x, y, c) => `<path d="M${x - 19} ${y - 8}l2-22 15 11zM${x + 19} ${y - 8}l-2-22-15 11z" fill="${c.fur}" stroke="${c.fur}" stroke-width="4" stroke-linejoin="round"/>`;
const nose = (x, y) => `<path d="M${x - 3} ${y}h6l-3 3.5z" fill="#d98a8a"/>`;
const loaf = (c) => `<path d="M16 120c-10-34 24-50 62-48 38 2 56 22 50 48z" fill="${c.fur}"/><path d="M128 112c10 10-60 14-76 4" fill="none" stroke="${c.belly}" stroke-width="10" stroke-linecap="round"/>`;
const cat = (c) => {
  const badge = (x, y) => (c.session ? sign('claude', x - 8, y - 20, 16, '#ffb48f') : '');
  return `<svg viewBox="0 0 150 122" aria-hidden="true">
    <g data-p="off">${loaf(c)}${ears(42, 100, c)}<ellipse cx="42" cy="102" rx="25" ry="19" fill="${c.fur}"/>${badge(42, 104)}<path d="M28 104c3 3 7 3 9 0M47 104c3 3 7 3 9 0" stroke="${c.eye}" stroke-width="2.4" fill="none" stroke-linecap="round"/>${nose(42, 108)}<g class="ct__z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M66 64h11l-9 11h10" /><path d="M82 46h8l-7 9h8"/></g></g>
    <g data-p="quiet">${loaf(c)}${ears(42, 82, c)}<ellipse cx="42" cy="84" rx="25" ry="20" fill="${c.fur}"/>${badge(42, 86)}<ellipse cx="32" cy="84" rx="5.4" ry="5" fill="#fdf6d8"/><ellipse cx="32" cy="84" rx="2" ry="4.4" fill="#17151a"/><path d="M47 85c3 3 7 3 9 0" stroke="${c.eye}" stroke-width="2.4" fill="none" stroke-linecap="round"/>${nose(42, 91)}</g>
    <g data-p="interrupt"><path d="M104 114c34 6 32-30 18-46" fill="none" stroke="${c.fur}" stroke-width="12" stroke-linecap="round"/><path d="M40 120c-6-38 10-62 32-62s42 26 36 62z" fill="${c.fur}"/><path d="M58 120c-4-24 0-42 14-42s20 18 16 42z" fill="${c.belly}"/>${ears(72, 38, c)}<ellipse cx="72" cy="42" rx="26" ry="22" fill="${c.fur}"/>${badge(72, 40)}<circle cx="62" cy="42" r="7" fill="#fdf6d8"/><circle cx="83" cy="42" r="7" fill="#fdf6d8"/><circle cx="62" cy="42" r="3.6" fill="#17151a"/><circle cx="83" cy="42" r="3.6" fill="#17151a"/>${nose(72, 51)}</g></svg>`;
};
const START = 1;

export const html = `<div class="ct"><div class="ct__e"><p aria-live="polite">${EVENTS.map((e, i) => `<span${i === START ? ' data-on' : ''}><b>${e.name}</b>${e.text}</span>`).join('')}</p></div>
  <svg class="ct__b" viewBox="0 0 110 60" aria-hidden="true"><path d="M6 24 104 4 66 56 46 38z" fill="#fff"/><path d="M104 4 46 38l2 18 10-10z" fill="#c9c3dd"/></svg>
  <ul>${CATS.map((c) => `<li data-r="${route(c, c.level, EVENTS[START].kind)}">${cat(c)}<div><b>${c.name}</b><em>${gets(c, c.level, EVENTS[START].kind)}</em><label><select aria-label="How much ${c.name} hears">${Object.entries(LEVELS).map(([id, l]) => `<option value="${id}"${id === c.level ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div></li>`).join('')}</ul>
  <div class="ct__k" role="group" aria-label="What happens in the session">${EVENTS.map((e, i) => `<button type="button" aria-pressed="${i === START}">${e.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.ct'), cards = [...el.querySelectorAll('.ct__e span')], bird = el.querySelector('.ct__b'), rows = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.ct__k button')], levels = CATS.map((c) => c.level); let on = START, from = 0, now = 0, held = false;
  const settle = (i) => { rows[i].dataset.r = route(CATS[i], levels[i], EVENTS[on].kind); set(rows[i].querySelector('em'), gets(CATS[i], levels[i], EVENTS[on].kind)); };
  const go = (n) => { on = n; from = now; press(keys, n); cards.forEach((c, i) => c.toggleAttribute('data-on', i === n)); if (STILL) rows.forEach((_, i) => settle(i)); };
  keys.forEach((k, i) => { k.onclick = () => { held = true; go(i); }; });
  rows.forEach((row, i) => { row.querySelector('select').onchange = (e) => { held = true; levels[i] = e.target.value; settle(i); }; });
  // The news flies over the wall from edge to edge; every cat takes it as it passes.
  let passed = -1;
  timeline({ el, frame(t) {
    now = t; if (STILL) return; if (!held && t - from > 7.5) go((on + 1) % EVENTS.length);
    const k = (t - from) / 3.2, W = el.offsetWidth; if (k < 0.02) passed = -1;
    bird.style.opacity = k > 0 && k < 1 ? 1 : 0; bird.style.transform = `translate(${(-120 + k * (W + 240)).toFixed(1)}px, ${(Math.sin(k * 9) * 16).toFixed(1)}px) rotate(${(Math.cos(k * 9) * 5).toFixed(1)}deg)`;
    rows.forEach((row, i) => { const mid = (row.offsetLeft + row.offsetWidth / 2 + 120) / (W + 240); if (i > passed && k > mid) { passed = i; settle(i); } });
  } });
}
