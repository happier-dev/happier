// The app: the card a big job starts from, as it stands in the chat. Every choice on it can be changed, and beside it the thirty-eight repairs go through their
// steps the way you have set them. (Lab agents-at-work-1227, story 7; plan 07 U7 and U2.)
import { icon, mark } from '../../engines/aui.js';
import { STILL, clamp, timeline } from '../scene.js';
import { on } from '../agent-communication/parts.js';

export const N = 38, PAY = new Set([1, 4, 9, 13, 18, 22, 27, 33]), AFTER = 32;
const WHERE = [['three computers', [2, 6, 4]], ['this laptop only', [2, 0, 0]], ['three computers and one in the cloud', [2, 6, 4, 8]]], FOLDER = ['a worktree each', 'one folder', 'a sandbox each'], FIRST = ['start with all of them', 'try three first'], LIMIT = ['Nothing holds them back', 'New work stops at 8 million tokens'], LOOK = ['payment and sign-in', 'every repair', 'nothing'];
export const START = { auto: true, count: 12, where: 0, folder: 0, first: 0, limit: 0, look: 0 };
const room = (s) => WHERE[s.where][1].reduce((a, b) => a + b, 0);
export const atOnce = (s) => (s.auto ? room(s) : s.count);
/** When each repair begins and leaves its steps, for these choices: whoever is next takes the first free place. */
export function schedule(s) {
  const free = Array.from({ length: atOnce(s) }, () => 0), out = []; let gate = 0;
  for (let i = 0; i < N; i++) {
    if (s.limit && i >= AFTER) { out.push(null); continue; }
    if (s.first && i === 3) gate = Math.max(...out.map((o) => o.end));
    free.sort((a, b) => a - b); const begin = Math.max(free[0], i > 2 ? gate : 0) + (i % 5) * 0.06, fixed = begin + 1.5 + ((i * 7) % 5) * 0.14, tested = fixed + 0.8, looks = s.look === 1 || (!s.look && PAY.has(i)), end = tested + (looks ? 1 : 0); free[0] = end; out.push({ begin, fixed, tested, end, looks });
  }
  return out;
}
/** In which row a repair is: 0 waits, 1 repair, 2 test, 3 second look, 4 ready. */
export const rowAt = (o, t) => (!o || t < o.begin ? 0 : t < o.fixed ? 1 : t < o.tested ? 2 : t < o.end ? 3 : 4);
const MEANS = {
  where: ['The work is spread over three computers. Each of them takes what it can carry.', 'It all stays here. Your laptop takes two at a time, the rest waits its turn.', 'When the three are full, a cloud computer helps out.'],
  folder: ['Everybody has their own copy. You get one pull request for each repair.', 'Everybody sees every change at once, and there’s nothing to merge. Two may want the same file.', 'What breaks in there stays in there. You read what comes back.'],
  first: ['All of them start as soon as there’s room.', 'Three go first. If they turn out well, the others follow.'],
  limit: ['They go on until the work is done.', 'At the limit nothing new begins, and you’re asked. What is under way gets finished.'],
  look: ['A second agent looks at whatever touches money or sign-in.', 'A second agent looks at every repair.', 'No second look. The tests still run.'],
};
const NAMES = ['Nora’s laptop', 'Shop computer', 'Workshop Mini', 'Cloud'], ROWS = ['Waiting', 'Repair', 'Test', 'Second look', 'Ready for you'];
const CLOUD = icon('laptop', 15).replace(/>.*<\/svg>/s, '><path d="M7 18a4.500 4.500 0 0 1-.6-8.960A6 6 0 0 1 18 10.500a3.800 3.800 0 0 1-.6 7.500z"/></svg>');
const pick = (k, label, v) => `<button type="button" class="rn-p" data-k="${k}" aria-label="${label}: ${v}"><span>${v}</span>${icon('chevD', 12)}</button>`;
const step = (g, t, sub, cls = '') => `<li class="${cls}"><i>${g}</i><b>${t}</b><small>${sub}</small></li>`;

export const html = `<div class="rn"><div class="rn__g"><div class="aui rn__c"><p class="rn__t"><b>38 repairs</b><span>Each goes through these steps</span></p>
    <ol class="rn-steps">${step(icon('circleCheck', 17), 'Read', 'Done')}${step(mark('claude', 17), 'Repair', 'Claude')}${step(icon('check', 17), 'Test', 'Always')}${step(mark('codex', 17), 'Second look', 'Codex', 'rn-look')}${step('<b>N</b>', 'You decide', 'At the end')}</ol>
    <div class="rn-n"><button type="button" aria-label="Fewer at once">−</button><output aria-label="At once">12</output><button type="button" aria-label="More at once">+</button><span>at once</span><button type="button" class="rn-auto" aria-pressed="true">${icon('check', 13)}<span>As many as they carry</span></button></div>
    <ul class="rn-m">${NAMES.map((x, i) => `<li><b>${i === 3 ? CLOUD : icon(i ? 'monitor' : 'laptop', 15)}${x}</b><span class="rn-d">${'<i></i>'.repeat(8)}</span></li>`).join('')}</ul>
    <p class="rn-o">They work on ${pick('where', 'Where', WHERE[0][0])}, in ${pick('folder', 'Folder', FOLDER[0])}, and ${pick('first', 'How they start', FIRST[0])}. ${pick('limit', 'Limit', LIMIT[0])}. A second agent checks ${pick('look', 'Second look', LOOK[0])}.</p>
  </div>
  <div class="rn__r"><p class="rn__s"><b></b></p><div class="rn-map" aria-hidden="true">${ROWS.map((r, i) => `<p style="--r:${i}"><span>${r}</span><b></b></p>`).join('')}${Array.from({ length: N }, () => '<i></i>').join('')}</div><p class="rn-means"><span>${MEANS.where[0]}</span></p><button type="button" class="rn-back">Back to the suggestion</button></div></div></div>`;

const DEMO = [{}, { look: 1 }, { where: 1 }, { first: 1 }, { limit: 1 }];
export function mount(host) {
  const el = host.querySelector('.rn'), $ = (q) => el.querySelector(q), all = (q) => [...el.querySelectorAll(q)], [less, plus] = all('.rn-n > button:not(.rn-auto)'), auto = $('.rn-auto'), out = $('output'), picks = all('.rn-p'), macs = all('.rn-m li'), sum = $('.rn__s b'), counts = all('.rn-map p b'), dots = all('.rn-map > i'), means = $('.rn-means span'), back = $('.rn-back'), look = $('.rn-look');
  const LISTS = { where: WHERE.map((w) => w[0]), folder: FOLDER, first: FIRST, limit: LIMIT, look: LOOK }; let s = { ...START }, plan = schedule(s), t = 1.7, mine = STILL, k = 0, span = 9;
  function show(part) {
    plan = schedule(s); span = Math.max(...plan.map((o) => o?.end ?? 0)); if (part) t = 0; const n = atOnce(s); out.textContent = n; auto.setAttribute('aria-pressed', String(s.auto)); less.disabled = n < 2; plus.disabled = n >= N;
    picks.forEach((b) => { const v = LISTS[b.dataset.k][s[b.dataset.k]]; b.firstElementChild.textContent = v; b.setAttribute('aria-label', `${b.getAttribute('aria-label').split(':')[0]}: ${v}`); on(b, 'data-new', s[b.dataset.k] !== START[b.dataset.k]); });
    let left = n; macs.forEach((m, i) => { const cap = WHERE[s.where][1][i] ?? 0, here = s.auto ? cap : Math.min(left, Math.ceil(n * cap / Math.max(1, room(s)))); left -= here; on(m, 'data-off', !cap); [...m.querySelectorAll('.rn-d i')].forEach((d, j) => { on(d, 'data-on', j < here); }); });
    on(look, 'data-off', s.look === 2); if (part) means.textContent = part === 'count' ? (s.auto ? 'New ones start as long as a computer has room.' : `Never more than ${n} at the same time, however much room there is.`) : MEANS[part][s[part]]; back.style.visibility = Object.keys(START).some((x) => s[x] !== START[x]) ? 'visible' : 'hidden'; draw(STILL ? span * 0.45 : t);
  }
  function draw(now) {
    const rows = [0, 0, 0, 0, 0], at = plan.map((o) => rowAt(o, now)); at.forEach((r, i) => { const x = rows[r]++; dots[i].style.setProperty('--x', x % 19); dots[i].style.setProperty('--y', Math.floor(x / 19)); if (dots[i].dataset.r !== String(r)) dots[i].dataset.r = r; });
    rows.forEach((v, i) => { if (counts[i].textContent !== String(v)) counts[i].textContent = v; }); const busy = rows[1] + rows[2] + rows[3], held = s.limit && now >= span, words = held ? `Paused at the limit. ${rows[4]} of ${N} are ready.` : now >= span ? `All ${N} are ready for you.` : `${busy} at work, ${rows[4]} ready.`; if (sum.textContent !== words) sum.textContent = words;
  }
  const set = (part, v) => { mine = true; means.parentElement.setAttribute('aria-live', 'polite'); s = { ...s, ...v }; show(part); };
  picks.forEach((b) => { const p = b.dataset.k; b.onclick = () => set(p, { [p]: (s[p] + 1) % LISTS[p].length }); }); less.onclick = () => set('count', { auto: false, count: Math.max(1, atOnce(s) - 1) }); plus.onclick = () => set('count', { auto: false, count: Math.min(N, atOnce(s) + 1) }); auto.onclick = () => set('count', { auto: !s.auto, count: atOnce(s) }); back.onclick = () => { s = { ...START }; set('where', {}); };
  show(); let shown = 0;
  timeline({ el, frame(_, dt) { if (STILL) return; const speed = clamp(span / 9, 1, 4); t += dt * speed; if (t > span + 2.4 * speed) { if (!mine) { k = (k + 1) % DEMO.length; s = { ...START, ...DEMO[k] }; show(Object.keys(DEMO[k])[0] ?? 'where'); } t = 0; } shown += dt; if (shown > 0.09) { shown = 0; draw(t); } } });
}
