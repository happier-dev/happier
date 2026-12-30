// The moment in the app: a finding, one press on Fix with agent, and a Session that already knows what changed. It reads the crawl diff, finds
// the line in your repository and comes back with a draft pull request. Merging it stays with you.
import * as aui from '../../engines/aui.js';
import { cursor } from '../markup.js';
import { STILL, ease, clamp, press, timeline } from '../scene.js';

const FIX = [
  { p: '/subscriptions', t: 'became hidden from search', facts: [['Robots meta', '<s>index, follow</s> → <code>noindex</code>'], ['Impressions', '8,140 in the week before']], title: 'Fix noindex on /subscriptions', read: ['Read', 'app/subscriptions/page.tsx'], n: 318, pr: 'Restore indexing on /subscriptions', file: 'app/subscriptions/page.tsx', del: 'robots: { index: false },', add: 'robots: { index: true },', say: 'The redesign copied a <code>noindex</code> from a test page. One line puts it back.' },
  { p: '/brew-guides/pour-over', t: 'stopped loading', facts: [['Status', '<s>200</s> → <code>404</code>'], ['Links in', '14 pages and the sitemap']], title: 'Fix 404 on /brew-guides/pour-over', read: ['Searched', 'content/guides for pour-over'], n: 319, pr: 'Bring back /brew-guides/pour-over after the guides move', file: 'next.config.ts', add: "{ source: '/brew-guides/pour-over', destination: '/journal/brew-guides/pour-over' },", say: 'The guide moved into the journal. A redirect brings its 14 links back.' },
  { p: '/journal/harvest-notes', t: 'points its canonical away', facts: [['Canonical', '<s>self</s> → <code>/journal</code>'], ['Impressions', '1,980 in the week before']], title: 'Fix canonical on /journal/harvest-notes', read: ['Read', 'app/journal/[slug]/page.tsx'], n: 320, pr: 'Point journal post canonicals at the post', file: 'app/journal/[slug]/page.tsx', del: "alternates: { canonical: '/journal' },", add: 'alternates: { canonical: `/journal/${slug}` },', say: 'Every post named the journal as the original. Now each names itself.' },
];
const finding = (f, i) => `<li${i ? '' : ' data-on'}><button type="button" aria-pressed="${!i}"><i></i><span><code>${f.p}</code><small>${f.t}</small></span></button></li>`;
const thread = (f, i) => `<div class="gfx__t aui"${i ? '' : ' data-on'}>${aui.head({ mark: 'm:claude', title: f.title, sub: 'northwind-web · dev-box-2', pill: { tone: 'needs', text: 'Ready to review' } })}<div class="gfx__f">
    <div data-n="1">${aui.you(`Fix <code>${f.p}</code>: it ${f.t} after v1.4.2. The crawl diff and commit <code>4f2a91c</code> are attached.`)}</div>
    <div data-n="2">${aui.tools([{ g: 'layers', name: 'Read', detail: 'crawl diff v1.4.1 → v1.4.2' }, { g: f.read[0] === 'Read' ? 'eye' : 'search', name: f.read[0], detail: f.read[1] }, { g: 'branch', name: 'Opened', detail: 'draft pull request' }], { status: aui.icon('circleCheck', 15) })}</div>
    <div data-n="3">${aui.say(f.say)}</div>
    <div class="gfx__p" data-n="4"><p>${aui.icon('branch', 15)}<b>Draft PR #${f.n}</b><span>${f.pr}</span></p><p><code>${f.file}</code><em>${f.del ? '+1 −1' : '+1'}</em></p><pre>${f.del ? `<del>- ${f.del}</del>` : ''}<ins>+ ${f.add}</ins></pre></div></div></div>`;

export const html = `<div class="gfx"><div class="gfx__l aui"><p class="gfx__h"><b>Deploy diff</b><small>v1.4.2 compared with v1.4.1</small></p><ul>${FIX.map(finding).join('')}</ul>
    <div class="gfx__d">${FIX.map((f, i) => `<dl${i ? '' : ' data-on'}>${f.facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}<div><dt>Found by</dt><dd>the crawl after v1.4.2 · <code>4f2a91c</code></dd></div></dl>`).join('')}</div>
    <button type="button" class="gfx__go">Fix with agent</button><i class="gfx__c" aria-hidden="true">${cursor('claude')}</i></div>
  <div class="gfx__s">${FIX.map(thread).join('')}</div></div>`;

/** Seconds: the press, then when each part of the Session is there, and when the next finding has its turn. */
const PRESS = 0.55, PARTS = [0.7, 1.2, 2, 2.6], NEXT = 7.5;
export function mount(host) {
  const el = host.querySelector('.gfx'), rows = [...el.querySelectorAll('.gfx__l li')], picks = rows.map((r) => r.querySelector('button')), lists = [...el.querySelectorAll('dl')], threads = [...el.querySelectorAll('.gfx__t')], go = el.querySelector('.gfx__go'), hand = el.querySelector('.gfx__c');
  let at = 0, began = 0, held = false, sent = STILL ? 0 : null;
  const show = (i) => { at = i; press(picks, i); [rows, lists, threads].forEach((l) => l.forEach((n, k) => n.toggleAttribute('data-on', k === i))); };
  const scene = timeline({ el, still: 60, frame(t) {
    let u = t - began; if (!STILL && !held && u > NEXT) { show((at + 1) % FIX.length); began = t; sent = null; u = 0; }
    if (!STILL && !held && sent === null && u > PRESS) sent = t - (u - PRESS);
    const v = sent === null ? -1 : t - sent + PRESS; el.toggleAttribute('data-idle', sent === null || (!STILL && v < PARTS[3]));
    threads[at].querySelectorAll('[data-n]').forEach((n, i) => { const k = STILL && sent !== null ? 1 : clamp((v - PARTS[i]) / 0.3); n.style.opacity = k; n.style.transform = k < 1 ? `translateY(${((1 - ease(k)) * 10).toFixed(1)}px)` : ''; });
    const near = held || STILL ? 0 : ease(u / (PRESS - 0.15)) * (1 - ease((u - PRESS - 0.35) / 0.4)); hand.style.opacity = near; hand.style.transform = `translate(${((1 - ease(u / (PRESS - 0.15))) * 90).toFixed(1)}px, ${((1 - ease(u / (PRESS - 0.15))) * 60).toFixed(1)}px)`; go.toggleAttribute('data-down', !held && u > PRESS - 0.1 && u < PRESS + 0.14);
  } });
  picks.forEach((b, i) => { b.onclick = () => { held = true; show(i); sent = null; scene.redraw(); }; });
  go.onclick = () => { held = true; sent = STILL ? 0 : scene.t; scene.redraw(); };
}
