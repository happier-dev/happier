// The project's Overview, as the app draws it, on Monday morning: what needs you, what didn't work, what came back. Nobody is awake but you. Answer the
// question right there and let the backup run again; a pointer shows how until you take over.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { cursor, logo } from '../markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

const PAGES = [['list', 'Overview'], ['code', 'Code'], ['branch', 'Changes'], ['terminal', 'Scripts'], ['monitor', 'Dev servers'], ['globe', 'Deployments'], ['layers', 'Context'], ['book', 'Memory']];
const G = { code: '<path d="m8.5 7-5 5 5 5M15.500 7l5 5-5 5"/>'.replace('15.500', '15.5') };
const glyph = (n) => (G[n] ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${G[n]}</svg>` : icon(n, 15));
const MENU = '<svg viewBox="0 0 120 74" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="120" height="74" fill="#f3e4cb"/><path d="M0 52q30-18 60-6t60-8v36H0z" fill="#c8674a"/><circle cx="92" cy="22" r="12" fill="#e8a13a"/><path d="M12 16h44M12 26h30M12 36h36" stroke="#5b3a26" stroke-width="5" stroke-linecap="round"/></svg>', SALES = '<svg viewBox="0 0 120 74" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="120" height="74" fill="#eef4ef"/><path d="M14 62V44M32 62V34M50 62V40M68 62V24M86 62V30M104 62V14" stroke="#2f7a52" stroke-width="10"/></svg>';
const SAID = { all: '<b>You were away since Friday.</b> This is what you missed, from every session of the project.', one: '<b>Answered, without opening a chat.</b> The agent goes on with it.', done: '<b>That was the morning.</b> Two presses, and nothing waits for you any more.' };
export const html = `<div class="ov"><div class="aui ov__w"><div class="ov__top">${icon('folder', 17)}<b>rye-shop</b><span class="ov__at">${icon('monitor', 14)}laptop${icon('branch', 14)}<b>main</b></span><span class="ov__new">${icon('plus', 14)}New session</span></div>
  <ul class="ov__tabs">${PAGES.map(([g, n], i) => `<li${i ? '' : ' data-on'}>${glyph(g)}${n}</li>`).join('')}</ul>
  <div class="ov__b"><div class="ov__m"><p class="ov__since"><b>Since you were here</b><span>Friday evening</span></p>
    <h4 class="ov__q0">Needs you</h4><div class="ov__c ov__q"><i>${logo('claude')}</i><p><b>Do gift cards expire?</b><small>Checkout v2 · 2 h ago</small></p><span class="ov__a"><button type="button">After 3 years</button><button type="button">Never</button></span><em role="status"></em></div>
    <h4>Didn’t work</h4><div class="ov__c ov__f"><i>${icon('workflow', 18)}</i><p><b>Nightly backup</b><small>The disk was full · Sunday</small></p><span class="ov__a"><button type="button">Do it now</button></span><em role="status"></em></div>
    <h4>Came back</h4><div class="ov__r"><figure>${MENU}<figcaption><b>Autumn menu</b><small>Version 2 · Saturday</small></figcaption></figure><figure>${SALES}<figcaption><b>October in numbers</b><small>Version 1 · Sunday</small></figcaption></figure></div></div>
    <div class="ov__s"><h4>Sessions</h4><ul>${[['claude', 'Checkout v2'], ['codex', 'Why is search slow?'], ['antigravity', 'New product photos']].map(([m, n]) => `<li>${logo(m)}${n}</li>`).join('')}</ul><h4>Local changes</h4><p class="ov__l">${icon('branch', 15)}3 files not committed</p><h4>Scripts</h4><p class="ov__l">${icon('terminal', 15)}test<small>passed</small></p></div></div>
  <span class="ov__cur" aria-hidden="true">${cursor('fg')}</span></div>
  <div class="pj-f"><p class="ed-reserve"><span>${SAID.all}</span>${reserveHTML(Object.values(SAID))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ov'), win = el.querySelector('.ov__w'), cur = el.querySelector('.ov__cur'), [never1, never, again] = el.querySelectorAll('.ov__a button'), q = el.querySelector('.ov__q'), f = el.querySelector('.ov__f'), head = el.querySelector('.ov__q0'), line = el.querySelector('.pj-f p span'); let held = false, busy = -1, now = 0, last = '';
  const tell = (k) => { if (last !== k) { last = k; line.innerHTML = SAID[k]; } }, note = () => tell(q.dataset.s && f.dataset.s === 'done' ? 'done' : q.dataset.s ? 'one' : 'all');
  const answer = (text) => { if (q.dataset.s) return; q.dataset.s = 'done'; q.querySelector('em').innerHTML = `${icon('check', 15)}${text}`; set(head, 'Nothing needs you'); note(); };
  const finish = () => { f.dataset.s = 'done'; f.querySelector('em').innerHTML = `${icon('check', 15)}Backed up`; note(); };
  const run = () => { if (f.dataset.s) return; f.dataset.s = 'run'; f.querySelector('em').textContent = 'Running…'; busy = STILL ? -1 : now + 1.1; if (STILL) finish(); };
  const reset = () => { delete q.dataset.s; delete f.dataset.s; busy = -1; set(head, 'Needs you'); q.querySelector('em').textContent = f.querySelector('em').textContent = ''; note(); };
  const at = (n) => { const a = n.getBoundingClientRect(), b = win.getBoundingClientRect(); return [a.left - b.left + a.width * 0.6, a.top - b.top + a.height * 0.6]; };
  const rows = [...el.querySelectorAll('.ov__since, .ov__m > h4, .ov__c, .ov__r figure, .ov__s')]; let round = -1; timeline({ el, len: 1e6, frame(t) {
    now = t; if (busy > 0 && t > busy) { busy = -1; finish(); } if (STILL) return; const LEN = 8.4, u = held ? 4 : t % LEN, r = Math.floor(t / LEN);
    // It fills from the top, and empties into the next round.
    rows.forEach((n, i) => { const k = ease((u - 0.05 - i * 0.07) / 0.38) * (1 - ease((u - LEN + 0.35) / 0.3)); n.style.opacity = k; n.style.transform = k < 1 ? `translateY(${((1 - k) * 34).toFixed(1)}px)` : ''; });
    if (held) { cur.style.opacity = 0; return; }
    if (r !== round) { round = r; reset(); }
    const w = win.clientWidth, h = win.clientHeight, A = at(never), B = at(again), way = [[0, w * 0.72, h * 0.9], [1.1, ...A], [1.9, ...A], [2.9, ...B], [3.7, ...B], [5, w * 0.6, h * 0.82], [LEN, w * 0.72, h * 0.9]], i = Math.max(1, way.findIndex((p) => p[0] >= u)), [a, b] = [way[i - 1], way[i]], k = ease(clamp((u - a[0]) / (b[0] - a[0] || 1)));
    cur.style.opacity = 1; cur.style.transform = `translate(${lerp(a[1], b[1], k).toFixed(1)}px, ${lerp(a[2], b[2], k).toFixed(1)}px) scale(${Math.abs(u - 1.45) < 0.1 || Math.abs(u - 3.2) < 0.1 ? 0.8 : 1})`; if (u > 1.5) answer('Never'); if (u > 3.25) run();
  } });
  never1.onclick = () => { held = true; line.setAttribute('aria-live', 'polite'); answer('After 3 years'); }; never.onclick = () => { held = true; line.setAttribute('aria-live', 'polite'); answer('Never'); }; again.onclick = () => { held = true; line.setAttribute('aria-live', 'polite'); run(); };
}
