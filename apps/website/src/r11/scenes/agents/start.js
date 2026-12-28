// The New Session composer at the size the app has it. First somebody makes the five choices by hand, one menu after another. Then
// the same with a saved setup: one press, and all five fill in at once. Press a preset, or open a choice and change it for this session.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';

const line = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  think: line('M4 18V12M9.300 18V9M14.700 18V6M20 18V3'), machine: line('M4 5h16v11H4zM2 19h20'), server: line('M4 4h16v7H4zM4 13h16v7H4zM7.500 7.500h.01M7.500 16.500h.01'), sandbox: line('M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9'),
  lock: line('M12 3l7 3v5c0 4.500-3 8-7 10-4-2-7-5.500-7-10V6z'), role: line('M12 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM5 20c0-4 3-6 7-6s7 2 7 6'), down: line('M7 10l5 5 5-5'), check: line('M5 12.500l4.200 4.200L19 7'), send: line('M12 19V5M6 11l6-6 6 6'),
};
/** The five choices, each with what its menu offers. */
const CHOICES = [
  { key: 'Agent', icon: '', options: ['Claude Code', 'Codex', 'OpenCode', 'Antigravity'] },
  { key: 'Reasoning', icon: 'think', options: ['Low', 'Medium', 'High'] },
  { key: 'Machine', icon: 'machine', options: ['MacBook Pro', 'build-01', 'vps-1'] },
  { key: 'Permissions', icon: 'lock', options: ['Read-only', 'Default', 'Auto'] },
  { key: 'Role', icon: 'role', options: ['Reviewer', 'Builder', 'Orchestrator'] },
];
const LOGO = { 'Claude Code': 'claude', Codex: 'codex', OpenCode: 'opencode', Antigravity: 'antigravity' };
const PRESETS = [
  { name: 'Review on build-01', is: ['Codex', 'High', 'build-01', 'Read-only', 'Reviewer'], ask: 'Read the new checkout before I merge it' },
  { name: 'Fix it at my desk', is: ['Claude Code', 'Medium', 'MacBook Pro', 'Default', 'Builder'], ask: 'The basket forgets the candles. Find out why' },
  { name: 'Overnight on the VPS', is: ['OpenCode', 'High', 'vps-1', 'Auto', 'Orchestrator'], ask: 'Move all 40 pages to the new menu' },
];
const SAYS = { none: 'Five choices, every time you start.', hand: (n) => `By hand: ${n} of 5.`, all: 'One press. All five are set, and it is ready to send.', once: (preset, was) => `Changed for this session only. “${preset}” keeps ${was}.`, own: 'Ready to send. Save it as a Session preset, and next time it is one press.', sent: (where) => `Sent. The session starts on ${where}.` };
const sign = (k, value) => (k ? ICON[CHOICES[k].icon] : value ? mark(LOGO[value]) : ICON.role);
const inside = (k, value) => `<i>${k === 0 && !value ? '<s></s>' : sign(k, value)}</i><b>${value || CHOICES[k].key}</b>${ICON.down}`;

export const html = `<div class="nws" data-ready><div class="nws__k" role="group" aria-label="Session presets">${PRESETS.map((p, i) => `<button type="button" data-e="${LOGO[p.is[0]]}" aria-pressed="${!i}"><i>${mark(LOGO[p.is[0]])}</i><b>${p.name}</b><span>${p.is.slice(1, 4).join(' · ')}</span></button>`).join('')}</div>
  <div class="nws__c" data-e="codex"><p class="nws__t">${PRESETS[0].ask}</p>
    <div class="nws__r">${CHOICES.map((c, k) => `<div class="nws__o"><button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="${c.key}: ${PRESETS[0].is[k]}" data-set style="--i:${k}">${inside(k, PRESETS[0].is[k])}</button>
      <div class="nws__m" role="menu" aria-label="${c.key}" hidden>${c.options.map((o) => `<button type="button" role="menuitemradio" aria-checked="${o === PRESETS[0].is[k]}" data-v="${o}">${k ? '' : mark(LOGO[o])}<span>${o}</span>${ICON.check}</button>`).join('')}</div></div>`).join('')}<button type="button" class="nws__s" aria-label="Send">${ICON.send}</button></div></div>
  <p class="nws__l ed-reserve"><span aria-live="polite">${SAYS.all}</span>${reserveHTML([SAYS.none, SAYS.all, SAYS.own, SAYS.once(PRESETS[2].name, 'MacBook Pro')])}</p></div>`;

/** The film, in seconds: a menu opens, the pick is pressed, the next one opens. Then everything is empty again, and one press does it. */
const FIRST = 1.4, EACH = 1.15, CLEAR = FIRST + 5 * EACH + 1.3, PRESSED = CLEAR + 1.7, LEN = PRESSED + 6.4;

export function mount(host) {
  const el = host.querySelector('.nws'), keys = [...el.querySelectorAll('.nws__k button')], options = [...el.querySelectorAll('.nws__o')], chips = options.map((o) => o.firstElementChild), menus = options.map((o) => o.lastElementChild), box = el.querySelector('.nws__c'), text = el.querySelector('.nws__t'), send = el.querySelector('.nws__s'), says = el.querySelector('.nws__l span');
  let now = [...PRESETS[0].is], on = 0, open = -1, held = STILL, stage = -1, next = 0;
  const put = (k, value, quick = false) => { if (now[k] === value) return; now[k] = value; const chip = chips[k]; chip.innerHTML = inside(k, value); chip.toggleAttribute('data-set', !!value); chip.setAttribute('aria-label', value ? `${CHOICES[k].key}: ${value}` : `Choose: ${CHOICES[k].key}`); chip.removeAttribute('data-pop'); if (value && !STILL) { void chip.offsetWidth; chip.dataset.pop = quick ? 'all' : 'one'; } [...menus[k].children].forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === value))); el.toggleAttribute('data-ready', now.every(Boolean)); };
  const show = (k) => { open = k; menus.forEach((m, i) => { m.hidden = i !== k; chips[i].setAttribute('aria-expanded', String(i === k)); }); };
  const once = () => { chips.forEach((c, k) => c.toggleAttribute('data-once', on >= 0 && !!now[k] && now[k] !== PRESETS[on].is[k])); };
  const use = (i) => { on = i; show(-1); press(keys, i); PRESETS[i].is.forEach((v, k) => put(k, v, true)); set(text, PRESETS[i].ask); box.dataset.e = LOGO[PRESETS[i].is[0]]; set(says, SAYS.all); once(); el.removeAttribute('data-sent'); };
  const empty = (ask) => { on = -1; press(keys, -1); CHOICES.forEach((_, k) => put(k, '')); set(text, ask); delete box.dataset.e; set(says, SAYS.none); once(); show(-1); el.removeAttribute('data-sent'); };
  const scene = timeline({ el, len: LEN, frame(t) {
    if (held) return;
    // One number for every moment of the film, so each happens once.
    const k = Math.floor((t - FIRST) / EACH), part = ((t - FIRST) % EACH) / EACH, moment = t < FIRST ? 0 : k < 5 ? 1 + k * 3 + (part > 0.72 ? 2 : part > 0.46 ? 1 : 0) : t < CLEAR ? 16 : t < PRESSED - 0.35 ? 17 : t < PRESSED ? 18 : 19; if (moment === stage) return; stage = moment;
    menus.forEach((m) => [...m.children].forEach((b) => b.removeAttribute('data-hit'))); keys.forEach((b) => b.removeAttribute('data-hit'));
    const p = PRESETS[next];
    if (moment === 0) { next = (next + 1) % PRESETS.length; empty(PRESETS[next].ask); }
    else if (moment < 16) { const step = (moment - 1) % 3, m = menus[k]; if (step === 0) show(k); else if (step === 1) [...m.children].find((b) => b.dataset.v === p.is[k])?.setAttribute('data-hit', ''); else { put(k, p.is[k]); show(-1); set(says, SAYS.hand(k + 1)); } }
    else if (moment === 16) set(says, SAYS.hand(5)); else if (moment === 17) empty(p.ask); else if (moment === 18) keys[next].dataset.hit = ''; else use(next);
  } });
  const mine = () => { held = true; el.dataset.mine = ''; keys.forEach((b) => b.removeAttribute('data-hit')); };
  keys.forEach((b, i) => { b.onclick = () => { mine(); use(i); }; });
  chips.forEach((c, k) => { c.onclick = () => { mine(); show(open === k ? -1 : k); if (open === k) (menus[k].querySelector('[aria-checked="true"]') || menus[k].firstElementChild).focus({ preventScroll: true }); }; });
  menus.forEach((m, k) => {
    const list = [...m.children];
    list.forEach((b) => { b.onclick = () => { put(k, b.dataset.v); show(-1); once(); chips[k].focus({ preventScroll: true }); el.removeAttribute('data-sent'); set(says, !now.every(Boolean) ? SAYS.hand(now.filter(Boolean).length) : on < 0 ? SAYS.own : now[k] === PRESETS[on].is[k] ? SAYS.all : SAYS.once(PRESETS[on].name, PRESETS[on].is[k])); }; });
    m.onkeydown = (e) => { const way = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (way) { e.preventDefault(); list[(list.indexOf(document.activeElement) + way + list.length) % list.length].focus(); } else if (e.key === 'Escape') { show(-1); chips[k].focus(); } };
  });
  el.addEventListener('focusout', (e) => { if (open >= 0 && held && !options[open].contains(e.relatedTarget)) show(-1); });
  send.onclick = () => { mine(); if (!now.every(Boolean)) return; el.dataset.sent = ''; set(says, SAYS.sent(now[2])); };
  if (!STILL) empty(PRESETS[0].ask);
  return scene;
}
