// A cellar shelf with every decision put up in a jar: what was decided, why, who approved it, and best before. An agent comes down with
// a candle and a question, and the answer is already there. One jar has gone off: a decision can end on a date. Press a jar to read it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';
import { CAST, stand } from './cast.js';

const NEVER = 'Never';
const JARS = [
  { jar: 'No Fridays', jam: '#c93a3f', who: 'claude', ask: 'Everything is green. Shall I launch tonight?', what: 'No launches on a Friday.', why: 'Saturday is the busiest day in the shop.', by: 'Maya, 14 March', then: 'Monday, then.' },
  { jar: 'In both', jam: '#e79a35', who: 'codex', ask: 'Do croissants go under Bread or Pastry?', what: 'Croissants go under both.', why: 'People look for them in both places.', by: 'Maya, 2 June', then: 'One page, two links.' },
  { jar: 'Spaces', jam: '#5a5fb5', who: 'opencode', ask: 'Tabs or spaces?', what: 'Spaces, and the formatter does it.', why: 'There were 412 files with spaces already.', by: 'Priya, 9 June', then: 'I know. I was there.' },
  { jar: 'Count in cents', jam: '#7fa648', who: 'antigravity', ask: 'Can I store the price as 4.10?', what: 'Prices are whole cents.', why: '0.1 + 0.2 is not 0.3.', by: 'Priya, 20 April', then: '410 it is.' },
  { jar: 'Free delivery', jam: '#8f9484', who: 'release', ask: 'Is delivery still free?', what: 'Delivery is free in December.', why: 'Christmas.', by: 'Jonas, 1 December', until: '31 December', off: true, then: 'Not any more, then.' },
  { jar: 'Bright bread', jam: '#f2c13d', who: 'claude', ask: 'Shall I dim the photos in dark mode?', what: 'Dark page, bright photos.', why: 'Dark bread on a dark page is a hole.', by: 'Maya, 11 May', then: 'Bright they stay.' },
  { jar: 'Answer, then cake', jam: '#8d3f7f', who: 'antigravity', ask: 'A customer complains. Cake?', what: 'An answer first, and then cake.', why: 'Legal insisted.', by: 'Maya, 3 October', then: 'Answer written. Cake ordered.' },
  { jar: 'No pop‑ups', jam: '#e2703a', who: 'codex', ask: 'Marketing would like a pop-up. Shall I?', what: 'No pop-ups before the first croissant.', why: 'Jonas had to close four to see his own shop.', by: 'Jonas, 8 February', then: 'I’ll tell them gently.' },
];
const glass = (jam, cloth, off) => `<svg viewBox="0 0 120 150" aria-hidden="true"><path d="M12 54c0-12 10-14 14-20h68c4 6 14 8 14 20v78c0 10-6 14-14 14H26c-8 0-14-4-14-14z" fill="${jam}"/><path d="M12 54c0-12 10-14 14-20h68c4 6 14 8 14 20v6H12z" fill="#fff" opacity=".28"/><path d="M20 58v72" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".45"/>${off ? '<g fill="#dfe6d6"><circle cx="40" cy="58" r="9"/><circle cx="54" cy="54" r="7"/><circle cx="82" cy="58" r="8"/><circle cx="94" cy="64" r="5"/></g>' : ''}<path d="M10 40l12-30c2-6 74-6 76 0l12 30c-8 6-14-2-20 3-6-5-13 3-20-1-7 4-14-4-20 1-6-5-12 3-20-1-6 4-14 2-20-2z" fill="${cloth}"/><path d="M20 26h80" stroke="#fff" stroke-width="4" opacity=".75"/><path d="M22 14h76" stroke="#fff" stroke-width="3" opacity=".4"/></svg>`;
const CLOTHS = ['#b8433a', '#3f6ea8', '#4d7f52'];
const blank = (i) => `<i style="--k:${i % 5}">${glass(['#a04a3a', '#c98a3a', '#5a6a9a', '#7f8f4a', '#8a4a6a'][i % 5], CLOTHS[(i + 1) % 3])}</i>`;
const jar = (d, i) => `<li><button type="button" aria-pressed="${!i}"${d.off ? ' data-off' : ''}>${glass(d.jam, CLOTHS[i % 3], d.off)}<span>${d.jar}</span></button></li>`;
const ending = (d) => (d.off ? `Expired after ${d.until}` : d.until || NEVER), rows = (d) => [['Decision', d.what], ['Reason', d.why], ['Approved by', d.by], ['Best before', ending(d)]];
export const html = `<div class="dja"><div class="dja__r"><div class="dja__e" data-side="l" aria-hidden="true">${Array.from({ length: 7 }, (_, i) => blank(i)).join('')}</div><ul>${JARS.map(jar).join('')}</ul><div class="dja__e" data-side="r" aria-hidden="true">${Array.from({ length: 7 }, (_, i) => blank(i + 3)).join('')}</div>
  <div class="dja__f"><div class="dja__a"><i class="dja__g" aria-hidden="true"></i>${[...new Set(JARS.map((d) => d.who))].map((id, i) => `<div data-who="${id}"${i ? ' hidden' : ''}>${stand(id)}</div>`).join('')}<svg class="dja__l" viewBox="0 0 40 70" aria-hidden="true"><path class="dja__h" d="M20 2c10 12 9 24 0 24S10 14 20 2z" fill="#ffd35c"/><path d="M13 28h14v26H13z" fill="#f6ead2"/><path d="M4 54h32l-5 10H9z" fill="#b98a3a"/></svg></div>
    <p class="dja__q ed-reserve"><span aria-live="polite">${JARS[0].ask}</span>${reserveHTML(JARS.flatMap((d) => [d.ask, d.then]))}</p>
    <dl>${rows(JARS[0]).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></div></div></div>`;

const READ = 0.6, SAY = 2.6, NEXT = 5.4;
export function mount(host) {
  const el = host.querySelector('.dja'), keys = [...el.querySelectorAll('li button')], agent = el.querySelector('.dja__a'), dolls = [...agent.querySelectorAll('[data-who]')], words = el.querySelector('.dja__q > span'), label = el.querySelector('dl'), cells = [...label.querySelectorAll('dd')]; let n = 0, from = 0, now = 0;
  const show = (u) => { const read = u > READ; keys.forEach((k, i) => k.setAttribute('aria-pressed', String(read && i === n))); label.toggleAttribute('data-in', read); label.toggleAttribute('data-off', !!JARS[n].off); set(words, u > SAY ? JARS[n].then : JARS[n].ask); agent.toggleAttribute('data-talk', (u > 0.3 && u < READ) || (u > SAY && u < SAY + 1.3)); if (read) rows(JARS[n]).forEach(([, v], i) => set(cells[i], v)); };
  const go = (i, skip) => { n = i; from = now - (skip ? READ : 0); dolls.forEach((d) => { d.hidden = d.dataset.who !== JARS[i].who; }); if (!STILL && !skip) agent.animate([{ transform: 'translateX(-60px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: 'ease-out' }); show(STILL ? SAY - 0.1 : skip ? READ + 0.01 : 0); };
  let held = 0;
  keys.forEach((k, i) => { k.onclick = () => { held = 5; go(i, true); }; });
  timeline({ el, still: 2, frame(t, dt) { now = t; if (STILL) { show(2); return; } const u = t - from; if (u > NEXT) held -= dt; if (u > NEXT && held <= 0) { go((n + 1) % JARS.length); return; } show(u); } });
}
