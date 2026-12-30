// The file at night, with bugs in it: real beetles that crawl along the lines. Four reviewers go through it with their torches, and a
// beetle in the light stays where it is. Leave a reviewer out, and what only that one would have seen walks out of the picture.
import { MARKS } from '../../engines/marks-r11.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** A reviewer's logo in its own colour. The specialist tools are not in the shared sprite, so each is drawn from its own shape. */
export const who = (id) => `<i class="mk mk--${id}"><svg viewBox="${MARKS[id].viewBox}" aria-hidden="true">${MARKS[id].markup}</svg></i>`;

/** `at` is when a torch starts, `speed` how fast it goes down the file, `from` and `to` where it comes in and leaves, across the page's column. */
const READERS = [{ id: 'claude', name: 'Claude', at: 0.3, speed: 1, from: 0.05, to: 0.95 }, { id: 'codex', name: 'Codex', at: 1.7, speed: 1.12, from: 1.1, to: 0.1 }, { id: 'coderabbit', name: 'CodeRabbit', at: 2.9, speed: 1.04, from: 0.1, to: 1.12 }, { id: 'deepsec', name: 'DeepSec', at: 0.9, speed: 0.84, from: 1.15, to: -0.08 }];
const CODE = ['export async function checkout(cart, user) {', '  let total = cart.total', '  for (const coupon of cart.coupons) {', '    total = total - coupon.percent * cart.total', '  }', '', '  log.info("paying", { total, card: user.card })', '', '  const first = cart.items[0].name', '  await pay(user.card, total)', '', '  if (user.newsletter) await subscribe(user)', '  return { ok: true, thanks: `Enjoy your ${first}` }', '}'];
/** `x` is where the beetle is caught, as a share of the page's column. */
const FOUND = [
  { line: 3, x: 0.64, by: ['claude', 'codex'], title: 'Two coupons can make the total negative' },
  { line: 6, x: 0.45, by: ['deepsec'], title: 'The card number ends up in the log' },
  { line: 8, x: 0.7, by: ['coderabbit', 'claude'], title: 'An empty basket crashes the checkout' },
  { line: 11, x: 0.47, by: ['codex'], title: 'The newsletter sign-up is slow', harmless: true },
];
const READ = 5.6, CHECKED = 9.8, LEN = 18.5, REAL = FOUND.filter((f) => !f.harmless).length;
const nameOf = (id) => READERS.find((r) => r.id === id).name;
const NUMBER = ['No', 'One', 'Two', 'Three', 'Four'];

/** What a finding says when only these reviewers take part. */
function verdict(f, on) {
  const by = f.by.filter((id) => on.has(id)), other = READERS.find((r) => on.has(r.id) && !f.by.includes(r.id));
  if (!by.length) return { by, missed: true, text: 'Nobody noticed' };
  if (f.harmless) return other ? { by, checked: true, text: `${other.name} checked it: safe to ignore` } : { by, text: `${nameOf(by[0])} found it. Nobody checked` };
  return { by, text: by.length > 1 ? `${nameOf(by[0])} found it, ${nameOf(by[1])} agrees` : other ? `${nameOf(by[0])} found it, ${other.name} checked it` : `${nameOf(by[0])} found it. Nobody checked` };
}
function summary(on) {
  const missed = FOUND.filter((f) => !f.harmless && !f.by.some((id) => on.has(id))).length;
  if (!on.size) return ['Nobody read it.', 'Three problems go live.'];
  if (!missed) return [`${NUMBER[REAL]} problems worth fixing.`, 'You choose what happens next.'];
  return [`${NUMBER[REAL - missed]} found.`, missed === 1 ? 'One goes live, and nobody noticed.' : `${NUMBER[missed]} go live, and nobody noticed.`];
}
const everybody = new Set(READERS.map((r) => r.id));
const SAYS = [everybody, new Set(), new Set(['claude', 'coderabbit', 'codex']), new Set(['claude'])].map(summary);
const said = ([a, b]) => `<b>${a}</b> ${b}`;

/** Seen from above, walking to the right: a striped potato beetle for a problem, a ladybird for what can stay. */
const LEGS = [[-13, -10, -20], [0, -11, -2], [12, -10, 18]].map(([x, y, to]) => `<path d="M${x} ${y}l${(to - x) * 0.7} -9l${(to - x) * 0.5} -7"/><path d="M${x} ${-y}l${(to - x) * 0.7} 9l${(to - x) * 0.5} 7"/>`);
const beetle = (harmless) => `<svg viewBox="-40 -32 80 64" aria-hidden="true"><g class="rc__legs">${LEGS.map((l) => `<g>${l}</g>`).join('')}</g><path class="rc__ant" d="M27 -5q8 -3 9 -12M27 5q8 3 9 12"/><circle class="rc__head" cx="22" r="9"/><ellipse class="rc__shell" cx="-3" rx="24" ry="17"/>${harmless
  ? '<g class="rc__dark"><circle cx="-15" cy="-7" r="4"/><circle cx="-15" cy="7" r="4"/><circle cx="0" cy="-10" r="4"/><circle cx="0" cy="10" r="4"/><circle cx="12" cy="-6" r="3"/><circle cx="12" cy="6" r="3"/></g>'
  : '<g class="rc__stripe"><path d="M-25 -5Q-3 -9 18 -6M-22 -10Q-3 -15 12 -12M-25 5Q-3 9 18 6M-22 10Q-3 15 12 12"/></g>'}<path class="rc__seam" d="M-27 0H20"/></svg>`;

export const html = `<div class="rc"><div class="rc__k" role="group" aria-label="Who reads the code">${READERS.map((r) => `<button type="button" aria-pressed="true">${who(r.id)}${r.name}</button>`).join('')}</div>
  <div class="rc__c"><div class="rc__t" aria-hidden="true">${CODE.map((l, i) => `<p><i>${i + 1}</i><code>${esc(l) || ' '}</code></p>`).join('')}</div>${READERS.map((r) => `<i class="rc__l" style="--c: var(--${r.id})" aria-hidden="true">${who(r.id)}</i>`).join('')}
    <div class="rc__bs" aria-hidden="true">${FOUND.map((f) => `<i class="rc__b" style="--row: ${f.line}; --x: ${f.x}"${f.harmless ? ' data-kind="fine"' : ''}>${beetle(f.harmless)}</i>`).join('')}</div>
    <ul>${FOUND.map((f, i) => { const v = verdict(f, everybody); return `<li style="--row: ${f.line}; --x: ${f.x}; --i: ${i}"${v.checked ? ' data-s="ignore"' : ''}><b>${f.title}</b><span>${f.by.map(who).join('')}<em>${v.text}</em></span></li>`; }).join('')}</ul></div>
  <p class="rc__s ed-reserve"><span>${said(SAYS[0])}</span>${reserveHTML(SAYS.map(said))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.rc'), code = el.querySelector('.rc__t'), lights = [...el.querySelectorAll('.rc__l')], bugs = [...el.querySelectorAll('.rc__b')], cards = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.rc__k button')], says = el.querySelector('.rc__s span');
  // The same file once more, bright, and only where a torch shines.
  const lit = code.cloneNode(true); lit.className = 'rc__t rc__lit'; code.after(lit);
  const on = new Set(everybody), gone = FOUND.map(() => 0); let held = false, shown = said(SAYS[0]);
  /** The second a reviewer's torch reaches a line. */
  const reaches = (r, line) => r.at + ((line + 0.5) / CODE.length) * READ / r.speed;
  const say = (text) => { if (shown !== text) { shown = text; says.innerHTML = text; } };
  let W = 0, H = 0, bugAt = [], stops = [];
  /** Where each torch goes: past everything its reviewer finds, and across the file in between. */
  const measure = () => {
    W = code.clientWidth; H = code.clientHeight; bugAt = bugs.map((b) => [b.offsetLeft + b.offsetWidth / 2, b.offsetTop + b.offsetHeight / 2]);
    const left = parseFloat(getComputedStyle(code.firstElementChild).paddingLeft), wide = W - 2 * left;
    stops = READERS.map((r) => [[r.at, left + wide * r.from, 0], ...FOUND.flatMap((f, i) => (f.by.includes(r.id) ? [[reaches(r, f.line), ...bugAt[i]]] : [])), [r.at + READ / r.speed, left + wide * r.to, H]]);
  };
  function torch(k, t) {
    const path = stops[k]; let i = 1; while (i < path.length - 1 && t > path[i][0]) i++;
    const [a, b] = [path[i - 1], path[i]], u = clamp((t - a[0]) / (b[0] - a[0])), sway = Math.sin(u * Math.PI) * Math.sin(u * Math.PI * 2 + k) * Math.min(170, W * 0.12);
    return [lerp(a[1], b[1], ease(u)) + sway, lerp(a[2], b[2], u)];
  }
  const scene = timeline({ el, len: LEN, still: CHECKED + 2, frame(t, dt) {
    if (!W || code.clientWidth !== W) measure();
    const out = STILL || held ? 1 : 1 - ease((t - LEN + 0.7) / 0.6);
    lights.forEach((light, i) => {
      const r = READERS[i], u = clamp((t - r.at) / (READ / r.speed)), seen = !STILL && on.has(r.id) && t > r.at && u < 1, o = seen ? Math.min(1, u * 12, (1 - u) * 12) : 0, [x, y] = torch(i, t);
      light.style.opacity = o.toFixed(2); light.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      lit.style.setProperty(`--rc-x${i}`, `${x.toFixed(1)}px`); lit.style.setProperty(`--rc-y${i}`, `${o ? y.toFixed(1) : -900}px`);
    });
    FOUND.forEach((f, i) => {
      const v = verdict(f, on), first = Math.min(...f.by.map((id) => reaches(READERS.find((r) => r.id === id), f.line))), up = held ? 1 : ease((t - first) / 0.5) * out, checked = v.checked && (held || t > CHECKED), card = cards[i], bug = bugs[i];
      const state = v.missed ? 'missed' : checked ? 'ignore' : ''; if ((card.dataset.s || '') !== state) card.dataset.s = state;
      card.style.setProperty('--up', up.toFixed(3));
      // A beetle walks until somebody sees it. When nobody does, it walks on.
      const caught = !v.missed && (held || STILL || t > first), before = held || STILL ? 0 : Math.min(0, t - first) * 26 + Math.min(0, Math.sin(t * 1.7 + i) - 1) * (caught ? 0 : 5);
      if (v.missed && (held || t > first)) gone[i] = STILL ? 9999 : gone[i] + dt * 150; else if (gone[i]) gone[i] = STILL ? 0 : Math.max(0, gone[i] - dt * 1400);
      bug.style.transform = `translate(${(before + gone[i]).toFixed(1)}px, ${(caught ? 0 : Math.sin(t * 2.3 + i * 2) * 4).toFixed(1)}px)`;
      const as = caught && !gone[i] ? 'caught' : ''; if ((bug.dataset.s || '') !== as) bug.dataset.s = as;
      const marks = f.by.map((id) => on.has(id) && (held || t > reaches(READERS.find((r) => r.id === id), f.line))); card.querySelectorAll('.mk').forEach((m, k) => { m.hidden = !marks[k]; });
      const text = held || t > CHECKED || v.missed ? v.text : v.by.length > 1 && marks.every(Boolean) ? v.text : `${nameOf(v.by.find((id) => marks[f.by.indexOf(id)]) || v.by[0])} found it`;
      set(card.querySelector('em'), text);
    });
    const reading = held ? 0 : READERS.filter((r) => t < r.at + READ / r.speed).length;
    say(held || t > CHECKED || STILL ? said(summary(on)) : reading ? `<b>${reading === 4 ? 'Four agents are' : reading === 1 ? 'One agent is' : `${NUMBER[reading]} agents are`} reading.</b> None of them wrote this code.` : '<b>Checking each other.</b> Another agent looks at every problem.');
  } });
  keys.forEach((key, i) => { key.onclick = () => { const { id } = READERS[i]; held = true; says.setAttribute('aria-live', 'polite'); if (!on.delete(id)) on.add(id); key.setAttribute('aria-pressed', String(on.has(id))); if (!STILL) scene.t = 0; scene.redraw(); }; });
}
