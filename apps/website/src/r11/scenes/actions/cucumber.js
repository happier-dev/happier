// Your garden, and you on a lounger with cucumber slices on your eyes. One agent after the other comes to the gate with a request. A second agent
// stands there and signs for the small ones, one signature each. A registered letter only goes to you: one slice is lifted, one eye looks, you
// answer, and the slice goes back. Send the second agent home, and every single one is yours.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { buddy } from './parts.js';

/** What the agents bring. `big` is what the reviewer never answers. */
const JOBS = [
  { by: 'claude', name: 'Edit a test file', box: '#d9a86c' }, { by: 'codex', name: 'Run the tests', box: '#c98a4b' }, { by: 'cursor', name: 'Read 12 files', box: '#e0b87e' }, { by: 'claude', name: 'Push to main', code: 'git push origin main', big: true },
  { by: 'opencode', name: 'Format the code', box: '#d9a86c' }, { by: 'codex', name: 'Edit the changelog', box: '#c98a4b' }, { by: 'cursor', name: 'Run the linter', box: '#e0b87e' }, { by: 'opencode', name: 'Delete the old backups', code: 'rm -rf backups/2024', big: true },
];
const HUES = { claude: '#dd7b56', codex: '#8290a8', cursor: '#3f9b8c', opencode: '#c9a24a' };
const parcel = (j) => (j.big ? '<svg viewBox="0 0 74 54" aria-hidden="true"><rect x="2" y="4" width="70" height="46" rx="5" fill="#fffdf6" stroke="#cf3b30" stroke-width="4"/><path d="M5 8l32 24L69 8" fill="none" stroke="#cf3b30" stroke-width="3"/><circle cx="37" cy="31" r="9" fill="#cf3b30"/></svg>' : `<svg viewBox="0 0 74 54" aria-hidden="true"><rect x="8" y="6" width="58" height="46" rx="4" fill="${j.box}"/><path d="M31 6h12v46H31z" fill="#fff" opacity=".45"/><rect x="13" y="32" width="15" height="13" rx="2" fill="#fffdf6"/></svg>`);
const slice = (n) => `<g class="cu__e" data-e="${n}"><circle r="16.500" fill="#4f8f45"/><circle r="13.500" fill="#cfe8a8"/><g fill="#a9cf7c">${[0, 60, 120, 180, 240, 300].map((a) => `<ellipse cy="-7" rx="2" ry="3.600" transform="rotate(${a})"/>`).join('')}</g></g>`;
const LOUNGER = `<svg class="cu__l" viewBox="0 0 560 300" aria-hidden="true"><path d="M110 236l-18 58M330 236l20 58M400 190l34 104" stroke="#8a5a34" stroke-width="11" stroke-linecap="round"/><path d="M34 236h308l124-134" fill="none" stroke="#a06a3c" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/><path d="M42 224h296l118-128" fill="none" stroke="#f4c84f" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M190 204H76" stroke="#d99a70" stroke-width="25" stroke-linecap="round"/><path d="M190 196H70" stroke="#e0a87e" stroke-width="25" stroke-linecap="round"/><g class="cu__t"><ellipse cx="62" cy="176" rx="12" ry="25" fill="#d99a70" transform="rotate(8 62 176)"/></g><g class="cu__t"><ellipse cx="50" cy="172" rx="12" ry="25" fill="#e0a87e" transform="rotate(-6 50 172)"/></g>
  <path d="M382 160L318 200H196" fill="none" stroke="#fff" stroke-width="58" stroke-linecap="round" stroke-linejoin="round"/><path d="M382 160L318 200H196" fill="none" stroke="#efe9de" stroke-width="58" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1 0" opacity=".35"/><path d="M300 176l20 50" stroke="#8fc3c4" stroke-width="11"/>
  <g class="cu__h" transform="translate(424 92) rotate(18)"><path d="M-40 -10c-20-62 74-82 92-24 12 34-4 56-20 64z" fill="#8fc3c4"/><path d="M-12 -52c26-8 46 8 50 34M-26 -36c30-12 56 6 60 34" fill="none" stroke="#75adaf" stroke-width="5" stroke-linecap="round"/><path d="M-40 -14c4-24 76-24 78 0v18c0 48-78 48-78 0z" fill="#e0a87e"/><path d="M-42 -8q40-26 82 0v-10q-40-24-82 0z" fill="#a9d3d4"/><g class="cu__o"><circle cx="-19" cy="4" r="9" fill="#fff"/><circle class="cu__i" cx="-22" cy="5" r="4.600" fill="#221d1b"/></g><circle cx="17" cy="4" r="9" fill="#fff"/><circle class="cu__i" cx="14" cy="5" r="4.600" fill="#221d1b"/><path class="cu__m" d="M-11 27q10 9 20 0" fill="none" stroke="#221d1b" stroke-width="3.200" stroke-linecap="round"/><g transform="translate(17 4)">${slice(1)}</g><g transform="translate(-19 4)">${slice(0)}</g></g>
  <path class="cu__arm" fill="none" stroke="#fff" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><circle class="cu__hand" r="12.500" fill="#e0a87e"/></svg>`;
/** Somebody small has the same idea. */
const HEDGEHOG = '<svg class="cu__hog" viewBox="0 0 110 60" aria-hidden="true"><path d="M8 50c-6-46 78-58 88-8l-4 10z" fill="#7a5a43"/><path d="M14 34l-10-8M24 20l-7-11M40 12l-3-12M57 10l3-12M73 15l9-10" stroke="#7a5a43" stroke-width="6" stroke-linecap="round"/><path d="M26 54c0-32 62-34 74-10 6 4 6 8 0 10z" fill="#e8c9a6"/><circle cx="104" cy="45" r="5" fill="#2b1d14"/><circle cx="76" cy="37" r="8" fill="#4f8f45"/><circle cx="76" cy="37" r="5.500" fill="#cfe8a8"/><circle cx="91" cy="38" r="7" fill="#4f8f45"/><circle cx="91" cy="38" r="4.600" fill="#cfe8a8"/><path d="M34 46q-4-10 4-14M54 48q-3-9 5-12" stroke="#c9a580" stroke-width="5" fill="none" stroke-linecap="round"/></svg>';
const CAP = '<svg class="cu__cap" viewBox="0 0 80 34" aria-hidden="true"><path d="M10 26C6-4 74-4 70 26z" fill="#2c3f7a"/><path d="M4 26h72q2 7-6 7H10q-8 0-6-7z" fill="#1d2a55"/><rect x="33" y="8" width="14" height="11" rx="3" fill="#f4c84f"/></svg>';
const PEN = '<svg class="cu__pad" viewBox="0 0 44 54" aria-hidden="true"><rect x="2" y="6" width="36" height="46" rx="4" fill="#fffdf6" stroke="#8a5a34" stroke-width="4"/><path d="M10 20h20M10 29h20M10 38h12" stroke="#9a927f" stroke-width="3" stroke-linecap="round"/><rect x="12" y="2" width="16" height="8" rx="3" fill="#8a5a34"/></svg>';

const N = 11, SAY = ['Small ones get a yes, one at a time. The ones that matter come to you.', 'Without the reviewer, every single one comes to you.'];
export const html = `<div class="cu" data-on><div class="cu__s">
    <div class="cu__hedge" aria-hidden="true"></div><div class="cu__ground" aria-hidden="true"></div>
    <div class="cu__gate" aria-hidden="true"><i></i><i></i></div>
    <ul class="cu__q" aria-label="What agents ask for">${Array.from({ length: N }, (_, i) => JOBS[i % JOBS.length]).map((j, i) => `<li data-by="${j.by}"${j.big ? ' data-big' : ''} style="--c:${HUES[j.by]};--n:${i}"${i < 4 ? '' : ' data-far'}><span>${j.name}</span>${buddy(j.by)}<i class="cu__x">${parcel(j)}</i></li>`).join('')}</ul>
    <div class="cu__r" style="--c:#6377ea" aria-hidden="true"><p class="cu__y">Yes, this once.</p>${buddy('antigravity')}${CAP}${PEN}</div><p class="cu__rn">Approval reviewer</p>
    <div class="cu__pile" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => `<i>${parcel(JOBS[i > 2 ? i + 1 : i])}</i>`).join('')}</div>
    <div class="cu__you">${LOUNGER}</div>${HEDGEHOG}
    <div class="cu__c"><p><b>Push to main?</b><code>git push origin main</code></p><div><button type="button" class="go" data-yes>Allow once</button><button type="button">Deny</button></div></div>
  </div>
  <button type="button" class="cu__sw" role="switch" aria-checked="true"><span>Approval reviewer</span><i></i></button><p class="cu__w" aria-live="polite">${SAY[0]}</p></div>`;

/** Seconds from the moment somebody stands at the gate. */
const SMALL = { say: 0.35, give: 0.95, next: 1.35 }, BIG = { say: 0.2, look: 0.75, auto: 5.2, after: 0.75 }, ALONE = { look: 0.3, auto: 1.7, after: 0.35 };

export function mount(host) {
  const el = host.querySelector('.cu'), $ = (s) => el.querySelector(s), $$ = (s) => [...el.querySelectorAll(s)], walkers = $$('.cu__q li').map((n, i) => ({ n, k: i, out: 0, span: n.querySelector('span'), body: n.querySelector('.ca-b'), box: n.querySelector('.cu__x'), legs: n.querySelector('.legs') }));
  const stage = $('.cu__s'), card = $('.cu__c'), cardText = [card.querySelector('b'), card.querySelector('code')], word = $('.cu__y'), slices = $$('.cu__e'), eyes = $$('.cu__i'), arm = $('.cu__arm'), hand = $('.cu__hand'), mouth = $('.cu__m'), feet = $$('.cu__t'), pile = $$('.cu__pile i'), sw = $('.cu__sw'), pad = $('.cu__pad'), says = $('.cu__w');
  let on = true, now = 0, since = 0, moved = -9, answered = 0, yes = true, piled = 2, grump = 0, lift = 0, gate = 0, small = false, scene;
  const job = (k) => JOBS[k % JOBS.length], measure = () => { const r = stage.getBoundingClientRect(), g = $('.cu__gate').getBoundingClientRect(); gate = g.left - r.left; small = innerWidth < 820; };
  const dress = (w) => { const j = job(w.k); w.n.dataset.by = j.by; w.n.toggleAttribute('data-big', !!j.big); w.n.style.setProperty('--c', HUES[j.by]); set(w.span, j.name); w.body.outerHTML = buddy(j.by); w.body = w.n.querySelector('.ca-b'); w.legs = w.n.querySelector('.legs'); w.box.innerHTML = parcel(j); };
  const next = (t) => { const w = walkers.find((x) => x.k === now); w.out = t; w.gave = !job(now).big || yes; now += 1; since = moved = t; answered = 0; yes = true; };
  const answer = (y) => { if (!answered) { answered = scene.t; yes = y; } };
  scene = timeline({ el, still: 1, frame(t) {
    if (!gate || STILL) measure();
    const j = job(now), u = t - since, mine = !on || j.big, plan = on ? BIG : ALONE;
    if (!STILL) {
      if (mine) { if (!answered && u > plan.auto) answer(true); if (answered && t - answered > plan.after) { if (!on) grump = Math.min(3, grump + 1); next(t); } } else if (u > SMALL.next) { piled += 1; next(t); }
    }
    const v = STILL ? 0 : t - since, asks = mine && v > plan.look && !answered, gap = small ? 78 : 104, moving = 1 - ease((t - moved) / 0.45);
    // The queue moves up; whoever has been to the gate walks home along the kerb.
    walkers.forEach((w) => {
      let x, y = 0, turn = 1, fade = 1, step = 0; const q = w.k - now;
      if (q >= 0) { x = gate - (small ? 44 : 62) - (q + (STILL ? 0 : moving)) * gap; step = moving > 0.02 ? 1 : 0; } else { const a = t - w.out; x = gate - (small ? 44 : 62) - ease(a / 0.4) * 30 - a * 120; y = ease(a / 0.35) * 30; turn = -1; fade = clamp(3.4 - a * 1.4); step = 1; if (a > 2.5) { w.k += N; dress(w); fade = 0; x = -140; } }
      w.n.style.transform = `translate(${x.toFixed(1)}px, ${(y + (step && !STILL ? -Math.abs(Math.sin(t * 11 + w.k)) * 6 : 0)).toFixed(1)}px)`; w.n.style.opacity = fade; w.n.style.zIndex = q < 0 ? 3 : 2; w.body.style.transform = `scaleX(${turn})`;
      w.span.style.opacity = q >= 0 && q < (small ? 1 : 4) ? 1 : 0; const holds = q > 0 || (q === 0 && !(mine ? v > plan.look - 0.35 : v > SMALL.give)); w.box.style.opacity = holds ? 1 : 0;
    });
    // The second agent.
    const talks = on && !STILL && (j.big ? v > BIG.say && v < 2.6 : v > SMALL.say); set(word, j.big ? 'That one is yours.' : 'Yes, this once.'); word.toggleAttribute('data-off', !talks && !STILL); word.toggleAttribute('data-big', !!j.big); pad.style.transform = on && !j.big && v > SMALL.say && v < SMALL.give && !STILL ? `rotate(${(Math.sin(t * 34) * 7).toFixed(1)}deg)` : '';
    pile.forEach((n, i) => { const c = (piled - 1) % 5; n.toggleAttribute('data-off', i > c); });
    // You. One slice goes up, the eye under it finds the card, the slice goes down again.
    lift = STILL ? 0 : lerp(lift, asks ? 1 : 0, 0.2); const k = ease(lift), hop = !STILL && mine && v > plan.look - 0.3 && v < plan.look + 0.4 ? Math.sin(clamp((v - plan.look + 0.3) / 0.7) * Math.PI) * 5 : 0;
    slices[0].style.transform = `translate(${(-k * 13).toFixed(1)}px, ${(-k * 40).toFixed(1)}px) rotate(${(-k * 50).toFixed(0)}deg)`; const slid = on ? 0 : Math.min(3, grump); slices[1].style.transform = slid ? `translate(${slid * 5}px, ${slid * 11}px) rotate(${slid * 30}deg)` : '';
    eyes.forEach((e) => { e.style.transform = asks ? `translate(${(-2 + Math.sin(t * 2.2) * 1.4).toFixed(1)}px, -1px)` : ''; });
    const hx = lerp(312, 392, k), hy = lerp(186, 58, k) - hop; arm.setAttribute('d', `M386 158Q${lerp(352, 338, k).toFixed(0)} ${lerp(214, 126, k).toFixed(0)} ${hx.toFixed(1)} ${hy.toFixed(1)}`); hand.setAttribute('cx', hx.toFixed(1)); hand.setAttribute('cy', hy.toFixed(1));
    mouth.setAttribute('d', !on && grump > 1 ? 'M-11 32q10 -9 20 0' : !on || asks ? 'M-8 29h14' : 'M-11 27q10 9 20 0'); feet.forEach((f, i) => { f.style.transform = asks || STILL ? '' : `rotate(${(Math.sin(t * 2.4 + i * 1.2) * 7).toFixed(1)}deg)`; });
    // The card is the app's own; it stands there only while something is yours to answer.
    if (mine && !STILL) { set(cardText[0], `${j.name}?`); set(cardText[1], j.code || (j.name.startsWith('Run') ? 'yarn test' : j.name.startsWith('Read') ? 'src/checkout' : 'src/checkout/total.ts')); }
    card.toggleAttribute('data-off', !(asks || STILL)); card.querySelectorAll('button').forEach((b) => { b.disabled = !(asks || STILL); });
  } });
  addEventListener('resize', () => { gate = 0; });
  card.querySelectorAll('button').forEach((b) => { b.onclick = () => { answer('yes' in b.dataset); if (STILL) card.toggleAttribute('data-off', true); }; });
  sw.onclick = () => { on = !on; grump = 0; el.toggleAttribute('data-on', on); sw.setAttribute('aria-checked', String(on)); set(says, SAY[+!on]); since = scene.t; answered = 0; scene.redraw(); };
  return scene;
}
