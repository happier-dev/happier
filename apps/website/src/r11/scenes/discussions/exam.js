// An exam. Somebody already answered, and it stands on the blackboard. Now others write down what they think, with folders between the
// desks, so nobody can copy. Pens down, and all the sheets go up at once. Press a name to send somebody in or out: one is a second
// opinion, two and more are fresh opinions, as on the app's own button.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';
import { CAST, head } from './cast.js';

const PUPILS = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['claude', 'A fresh Claude'], ['opencode', 'OpenCode'], ['release', 'Release Bot']];
/** What stands on the board, and for each pupil [agrees, what the sheet says]. */
const PAPERS = [
  { said: 'Claude says: “Croissants go under Pastry.”', sheets: [[0, 'Half right. Put them under Bread, too.'], [0, 'Show both. One page, two links.'], [0, 'Who said that? People search for bread.'], [1, 'Right. It’s laminated dough.'], [1, 'Right, if the old link still works.']] },
  { said: 'Claude says: “Five retries are enough.”', sheets: [[0, 'Not on slow networks. Staging needs up to 7.9 s.'], [0, 'Better a time limit: 15 seconds, with jitter.'], [1, 'Yes. A restart takes 2.6 s at most.'], [1, 'Yes. Five tries last about 12 s.'], [1, 'Yes, if the banner says “Still trying”.']] },
];
const ALONE = 'Second opinion', ask = (n) => (n > 1 ? `Ask ${n} · Fresh opinions` : n ? `Ask 1 · ${ALONE}` : 'Send somebody in'), SEATED = [1, 1, 1, 1, 0];
function result(paper, seated) {
  const sheets = PUPILS.map((p, i) => [p[1], ...PAPERS[paper].sheets[i]]).filter((_, i) => seated[i]), yes = sheets.filter((s) => s[1]).length, no = sheets.length - yes;
  if (sheets.length === 1) return yes ? `${sheets[0][0]} agrees.` : `${sheets[0][0]} would change it.`;
  return !no ? `All ${yes} agree.` : !yes ? `All ${no} would change it.` : `${yes} ${yes === 1 ? 'agrees' : 'agree'}, ${no} would change it.`;
}
const pupil = ([id, name], i) => `<li${SEATED[i] ? '' : ' data-out'} style="--n:${i}"><svg class="dex__b" viewBox="0 0 140 150" aria-hidden="true"><path d="M26 152v-32c0-22 20-32 44-32s44 10 44 32v32z" fill="${CAST[id].dark}"/>${head(id, 10, 0)}<g class="dex__p"><circle cx="106" cy="134" r="11" fill="${CAST[id].skin}"/><path d="M108 132l16-28" stroke="#f0b429" stroke-width="6" stroke-linecap="round"/><path d="M108 132l-3 6 6-3z" fill="#2a211c"/></g></svg>
  <i class="dex__f" aria-hidden="true"></i><p class="dex__s"${PAPERS[0].sheets[i][0] ? ' data-yes' : ''}><span>${PAPERS[0].sheets[i][1]}</span></p><button type="button" aria-pressed="${!!SEATED[i]}"><i aria-hidden="true"></i>${name}</button></li>`;
export const html = `<div class="dex" data-s="up"><div class="dex__r"><div class="dex__w" aria-hidden="true"></div><div class="dex__t" aria-live="polite"><p class="ed-reserve"><span>${PAPERS[0].said}</span>${reserveHTML(PAPERS.map((p) => p.said))}</p><p class="dex__o"><span>${result(0, SEATED)}</span></p></div>
  <ul>${PUPILS.map(pupil).join('')}<i class="dex__f" aria-hidden="true"></i></ul></div><p class="dex__k"><button type="button" class="go">${ask(4)}</button></p></div>`;

const WRITE = 1.8, READ = 6.2;
export function mount(host) {
  const el = host.querySelector('.dex'), rows = [...el.querySelectorAll('li')], [said, out] = [...el.querySelectorAll('.dex__t p > span:first-child')], go = el.querySelector('.go'), seated = [...SEATED]; let paper = 0, from = 0, now = 0;
  const up = (yes) => { el.dataset.s = yes ? 'up' : 'write'; set(out, yes ? result(paper, seated) : 'Is this right?'); };
  const load = (i) => { paper = i; from = now; set(said, PAPERS[i].said); rows.forEach((li, k) => { const s = li.querySelector('.dex__s'), [yes, text] = PAPERS[i].sheets[k]; set(s.firstElementChild, text); s.toggleAttribute('data-yes', !!yes); }); up(STILL); };
  rows.forEach((li, i) => { const b = li.querySelector('button'); b.onclick = () => { seated[i] = +!seated[i]; b.setAttribute('aria-pressed', String(!!seated[i])); li.toggleAttribute('data-out', !seated[i]); const n = seated.reduce((a, x) => a + x, 0); set(go, ask(n)); go.disabled = !n; from = now; up(STILL && n > 0); }; });
  go.onclick = () => load((paper + 1) % PAPERS.length);
  let first = true;
  timeline({ el, still: 1, frame(t) {
    now = t; if (STILL) return; if (first) { first = false; load(0); } const u = t - from; if (!seated.some(Boolean)) return;
    if (u > WRITE && el.dataset.s === 'write') up(true); if (u > WRITE + READ) load((paper + 1) % PAPERS.length);
    // Everybody looks at their own sheet. Antigravity tries it on the left, then on the right; there is a folder on both sides.
    const peek = u > 0.1 && u < 0.8 ? -1 : u > 0.95 && u < 1.65 ? 1 : 0;
    rows.forEach((li, i) => { const writes = el.dataset.s === 'write'; li.style.setProperty('--gaze-y', writes && !(i === 1 && peek) ? '6px' : '0px'); li.style.setProperty('--gaze', i === 1 && writes ? `${peek * 6}px` : '0px'); if (i === 1) li.style.setProperty('--lean', writes ? `${peek * 13}deg` : '0deg'); });
  } });
}
