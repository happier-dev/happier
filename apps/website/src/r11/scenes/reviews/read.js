// Four reviewers read one file, each with its own light. What they find lifts off its line; another agent then checks it.
// Press a reviewer to leave it out, and see what nobody would have caught.
import { MARKS } from '../../engines/marks-r11.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** A reviewer's logo in its own colour. The specialist tools are not in the shared sprite, so each is drawn from its own shape. */
export const who = (id) => `<i class="mk mk--${id}"><svg viewBox="${MARKS[id].viewBox}" aria-hidden="true">${MARKS[id].markup}</svg></i>`;

/** `at` is when a light starts, `speed` how fast it reads. */
const READERS = [{ id: 'claude', name: 'Claude', at: 0.3, speed: 1 }, { id: 'codex', name: 'Codex', at: 1.7, speed: 1.12 }, { id: 'coderabbit', name: 'CodeRabbit', at: 2.9, speed: 1.04 }, { id: 'deepsec', name: 'DeepSec', at: 0.9, speed: 0.84 }];
const CODE = ['export async function checkout(cart, user) {', '  let total = cart.total', '  for (const coupon of cart.coupons) {', '    total = total - coupon.percent * cart.total', '  }', '', '  log.info("paying", { total, card: user.card })', '', '  const first = cart.items[0].name', '  await pay(user.card, total)', '', '  if (user.newsletter) await subscribe(user)', '  return { ok: true, thanks: `Enjoy your ${first}` }', '}'];
const FOUND = [
  { line: 3, by: ['claude', 'codex'], title: 'Two coupons can make the total negative' },
  { line: 6, by: ['deepsec'], title: 'The card number ends up in the log' },
  { line: 8, by: ['coderabbit', 'claude'], title: 'An empty basket crashes the checkout' },
  { line: 11, by: ['codex'], title: 'The newsletter sign-up is slow', harmless: true },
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

export const html = `<div class="rc"><div class="rc__k" role="group" aria-label="Who reads the code">${READERS.map((r) => `<button type="button" aria-pressed="true">${who(r.id)}${r.name}</button>`).join('')}</div>
  <div class="rc__c"><div class="rc__t" aria-hidden="true">${CODE.map((l, i) => `<p${FOUND.some((f) => f.line === i && !f.harmless) ? ' data-hit' : ''}><i>${i + 1}</i><code>${esc(l) || ' '}</code></p>`).join('')}</div>${READERS.map((r) => `<i class="rc__l" style="--c: var(--${r.id})" aria-hidden="true">${who(r.id)}</i>`).join('')}
    <ul>${FOUND.map((f, i) => { const v = verdict(f, everybody); return `<li style="--row: ${f.line}; --i: ${i}"${v.checked ? ' data-s="ignore"' : ''}><b>${f.title}</b><span>${f.by.map(who).join('')}<em>${v.text}</em></span></li>`; }).join('')}</ul></div>
  <p class="rc__s ed-reserve"><span>${said(SAYS[0])}</span>${reserveHTML(SAYS.map(said))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.rc'), code = el.querySelector('.rc__t'), lines = [...el.querySelectorAll('.rc__t p')], lights = [...el.querySelectorAll('.rc__l')], cards = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.rc__k button')], says = el.querySelector('.rc__s span');
  const on = new Set(everybody); let held = false, shown = said(SAYS[0]);
  /** The second a reviewer's light reaches a line. */
  const reaches = (r, line) => r.at + ((line + 0.5) / CODE.length) * READ / r.speed;
  const say = (text) => { if (shown !== text) { shown = text; says.innerHTML = text; } };
  const scene = timeline({ el, len: LEN, still: CHECKED + 2, frame(t) {
    const out = STILL || held ? 1 : 1 - ease((t - LEN + 0.7) / 0.6), height = code.clientHeight;
    lights.forEach((light, i) => {
      const r = READERS[i], u = clamp((t - r.at) / (READ / r.speed)), seen = !STILL && on.has(r.id) && t > r.at && u < 1;
      light.style.opacity = seen ? Math.min(1, u * 12, (1 - u) * 12).toFixed(2) : 0; light.style.transform = `translateY(${(u * height).toFixed(1)}px)`;
    });
    FOUND.forEach((f, i) => {
      const v = verdict(f, on), first = Math.min(...f.by.map((id) => reaches(READERS.find((r) => r.id === id), f.line))), up = held ? 1 : ease((t - first) / 0.5) * out, checked = v.checked && (held || t > CHECKED), card = cards[i];
      const state = v.missed ? 'missed' : checked ? 'ignore' : ''; if ((card.dataset.s || '') !== state) card.dataset.s = state;
      card.style.setProperty('--up', up.toFixed(3)); lines[f.line].dataset.hit = up > 0.3 ? (v.missed ? 'missed' : checked ? 'no' : 'yes') : 'no';
      const marks = f.by.map((id) => on.has(id) && (held || t > reaches(READERS.find((r) => r.id === id), f.line))); card.querySelectorAll('.mk').forEach((m, k) => { m.hidden = !marks[k]; });
      const text = held || t > CHECKED || v.missed ? v.text : v.by.length > 1 && marks.every(Boolean) ? v.text : `${nameOf(v.by.find((id) => marks[f.by.indexOf(id)]) || v.by[0])} found it`;
      set(card.querySelector('em'), text);
    });
    const reading = held ? 0 : READERS.filter((r) => t < r.at + READ / r.speed).length;
    say(held || t > CHECKED || STILL ? said(summary(on)) : reading ? `<b>${reading === 4 ? 'Four agents are' : reading === 1 ? 'One agent is' : `${NUMBER[reading]} agents are`} reading.</b> None of them wrote this code.` : '<b>Checking each other.</b> Another agent looks at every problem.');
  } });
  keys.forEach((key, i) => { key.onclick = () => { const { id } = READERS[i]; held = true; says.setAttribute('aria-live', 'polite'); if (!on.delete(id)) on.add(id); key.setAttribute('aria-pressed', String(on.has(id))); if (!STILL) scene.t = 0; scene.redraw(); }; });
}
