// The app itself (approved lab agents-at-work-1227, story 18): a design and what was built from it, under one divider. Three things are wrong and the
// agent repairs them; one thing is not for it to decide, and that one has three answers. Pull the divider, change the view, open the earlier one.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { T, on, say } from './parts.js';

const LOAF = '<path d="M-92 40c-22-44 2-104 92-104s114 60 92 104c-6 14-178 14-184 0z" fill="#b8713a"/><path d="M-82 32c-14-38 8-86 82-86s96 48 82 86" fill="#d18d4e"/><path d="M-46-34q18 10 14 34M-6-44q20 14 16 42M36-38q18 14 14 36" fill="none" stroke="#f4dcb4" stroke-width="8" stroke-linecap="round"/>';
const G = 'Georgia, serif', INK = '#3a2418', BREADS = [['Plain', '#e8cf9f'], ['Seeded', '#a8794a'], ['Olive', '#6f7a4c']], WALNUT = ['Walnut', '#7a4a34'];
let n = 0;
/** The page, 640 by 400 on a computer and 250 by 400 on a phone. `d` says what is not as drawn, `four` that the shop's fourth bread is there. */
export const page = (d, four, m) => {
  const X = m ? 18 : 362, y = m ? 176 : 92, list = four ? [...BREADS, WALNUT] : BREADS, W = m ? 214 : 240, gap = m ? 40 : 48;
  const title = d ? `${T(X, y + 18, m ? 'The Sunday' : 'The', { size: m ? 25 : 32, weight: 700, font: G, fill: INK })}${T(X, y + (m ? 44 : 47), m ? 'loaf' : 'Sunday', { size: m ? 25 : 32, weight: 700, font: G, fill: INK })}${m ? '' : T(X, y + 76, 'loaf', { size: 32, weight: 700, font: G, fill: INK })}` : T(X, y + (m ? 22 : 30), 'The Sunday loaf', { size: m ? 27 : 33, weight: 700, font: G, fill: INK }), o = d ? (m ? 22 : 42) : 0, b = y + (m ? 142 : 168); n += 1;
  return `<svg viewBox="0 0 ${m ? 250 : 640} 400" aria-hidden="true"><path d="M0 0h640v400H0z" fill="#fff8ec"/>${T(X > 100 ? 26 : 18, 32, 'Rye &amp; Co.', { size: 17, weight: 700, font: G, fill: INK })}${m ? '<path d="M212 22h20M212 28h20M212 34h20" stroke="#3a2418" stroke-width="2" stroke-linecap="round"/>' : ['Bread', 'Cakes', 'Visit us'].map((t, i) => T(452 + i * 58, 31, t, { size: 13, fill: '#6b5140' })).join('')}
    <clipPath id="bdc-c${n}"><path d="${m ? 'M0 50h250v112H0z' : 'M26 60h300v314H26z'}"/></clipPath><g clip-path="url(#bdc-c${n})"><path d="M0 50h640v350H0z" fill="#f0c98b"/><g transform="${m ? `translate(${d ? 214 : 125} ${d ? 134 : 116}) scale(${d ? 1 : 0.62})` : `translate(${d ? 296 : 176} ${d ? 268 : 236}) scale(${d ? 1.75 : 1.16})`}"><ellipse cx="0" cy="50" rx="104" ry="9" fill="#d9a55f"/>${LOAF}</g></g>
    ${title}${T(X, y + (m ? 46 : 62) + o, '€7.20', { size: m ? 17 : 20, weight: 600, fill: INK })}${m ? '' : `${T(X, y + 92 + o, 'Baked on Saturday night. Still good', { size: 13.5, fill: '#6b5140' })}${T(X, y + 110 + o, 'on Wednesday, if it lasts that long.', { size: 13.5, fill: '#6b5140' })}`}
    ${list.map(([n, c], i) => `<circle cx="${X + 13 + i * gap}" cy="${b - (m ? 52 : 20) + o}" r="12" fill="${c}"${i === 1 ? ` stroke="${INK}" stroke-width="2.500"` : ''}/>`).join('')}${T(X, b + (m ? -22 : 11) + o, 'Seeded', { size: 12.5, fill: '#6b5140' })}
    <rect x="${X}" y="${b + (m ? -8 : 28) + o}" width="${W}" height="42" rx="21" fill="${d ? '#c9c4bd' : '#8c3b22'}"/>${T(X + W / 2, b + (m ? 18 : 54) + o, 'Put in the basket', { size: 14.5, at: 'middle', weight: d ? 400 : 600, fill: d ? '#5f5a54' : '#fff' })}${T(X, b + (m ? 56 : 92) + o, 'With you on Sunday morning', { size: 12.5, fill: '#6b5140' })}${m ? `<path d="M0 392h250v8H0z" fill="#f0c98b"/>` : ''}</svg>`;
};
const both = (d, four) => `<span data-z="d">${page(d, four)}</span><span data-z="m">${page(d, four, true)}</span>`;
/** What somebody would notice: where it stands in the picture, on a computer and on a phone, in percent. */
const MARKS = [[[26, 40], [80, 24], 'The loaf is cut off'], [[91, 34], [74, 50], 'The headline falls onto more lines'], [[95, 82], [93, 80], 'The button is grey']], LEFT = [[89, 61], [74, 67]];
const mark = (n, [d, m], cls = '') => `<i class="bdc-m ${cls}" style="--x:${d[0]}%;--y:${d[1]}%;--mx:${m[0]}%;--my:${m[1]}%">${n}</i>`;
const GLYPH = { d: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>', m: '<rect x="7" y="2.500" width="10" height="19" rx="2.500"/>', s: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>', l: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 2v20M9 10l-2 2 2 2M15 10l2 2-2 2"/>' };
const g = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const seg = (label, list, at, on = 0) => `<div class="bdc-seg" role="group" aria-label="${label}">${list.map(([id, t, d], i) => `<button type="button" data-${at}="${id}" aria-pressed="${i === on}">${d ? g(d) : ''}<span>${t}</span></button>`).join('')}</div>`;
const HEAD = { work: ['Three things are being repaired', 'Built 1 · Claude'], left: ['One thing is left', 'Built 2 · Claude'], old: ['Three things were different', 'Built 1 · Claude'], repair: ['Looks like the design', 'Built 3 · Claude'], fine: ['As you wanted it', 'Built 2 · Claude'], change: ['Looks like the design', 'Built 2 · Claude'] };
const DONE = { repair: 'Walnut is off the page again. The other three stay as they were.', fine: 'Walnut stays. It won’t come up again in the next versions.', change: 'Walnut is in the design, too. Now both say the same.' };

export const html = `<div class="bdc" data-v="slider" data-size="d" data-s="left"><div class="aui bdc-w"><header class="bdc-a"><b>The Sunday loaf</b>${seg('What you see', [['0', 'Design'], ['1', 'Built 1'], ['2', 'Built 2']], 'b', 2)}</header>
    <div class="bdc-b"><p aria-live="polite"><b>${HEAD.left[0]}</b><small>${HEAD.left[1]}</small></p><span>${seg('Size', [['d', 'Desktop', GLYPH.d], ['m', 'Mobile', GLYPH.m]], 'size')}${seg('View', [['slider', 'Slider', GLYPH.l], ['side', 'Side by side', GLYPH.s]], 'v')}</span></div>
    <div class="bdc-p" style="--x:50%"><figure class="bdc-built"><figcaption>Built 2</figcaption><div><u data-d="1">${both(true, true)}</u><u data-d="0">${both(false, true)}</u><u data-d="2">${both(false, false)}</u>${MARKS.map((m, i) => mark(i + 1, m, 'bdc-m--r')).join('')}${mark(1, LEFT, 'bdc-m--l')}</div></figure>
      <figure class="bdc-design"><figcaption>Design</figcaption><div><u data-d="2">${both(false, false)}</u><u data-d="0">${both(false, true)}</u></div></figure><i class="bdc-x" aria-hidden="true"></i><input type="range" min="0" max="100" value="50" aria-label="How much of the design you see"></div>
    <div class="bdc-l"><ol class="bdc-r">${MARKS.map((m, i) => `<li><i>${i + 1}</i><span>${m[2]}</span><em><span>Being repaired</span><span>${icon('check', 14)} Right since Built 2</span></em></li>`).join('')}</ol>
      <div class="bdc-o"><p><i>1</i><span><b>Your shop has a fourth bread</b><small>The design shows three. Walnut came after it was drawn, so I can’t tell what you want.</small></span></p><div class="bdc-k"><button type="button" data-a="repair">Repair</button><button type="button" data-a="fine">It’s fine so</button><button type="button" data-a="change">Change the design</button></div></div>
      <p class="bdc-e" aria-live="polite">${icon('circleCheck', 18)}<span></span></p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bdc'), q = (s) => el.querySelector(s), pic = q('.bdc-p'), range = q('input'), title = q('.bdc-b p'), cap = q('.bdc-built figcaption'), end = q('.bdc-e span'), marks = [...el.querySelectorAll('.bdc-m--r')], group = (a) => [...el.querySelectorAll(`[data-${a}]:is(button)`)];
  const sizes = group('size'), views = group('v'), builds = group('b'), answers = group('a'); let t0 = 0, hold = 0, turn = 0, x = 50;
  const cut = (v) => { x = v; pic.style.setProperty('--x', `${v.toFixed(2)}%`); };
  const state = (s) => { if (el.dataset.s === s) return; el.dataset.s = s; say(title, `<b>${HEAD[s][0]}</b><small>${HEAD[s][1]}</small>`); cap.textContent = HEAD[s][1].slice(0, 7); press(builds, s === 'work' || s === 'old' ? 1 : 2); builds[2].lastChild.textContent = s === 'repair' ? 'Built 3' : 'Built 2'; if (DONE[s]) say(end, DONE[s]); };
  const mine = (s) => { hold = 14; if (s) state(s); t0 = 0; };
  range.oninput = () => { cut(+range.value); hold = 14; if (el.dataset.s === 'work') state('old'); };
  sizes.forEach((b, i) => { b.onclick = () => { press(sizes, i); el.dataset.size = b.dataset.size; mine(el.dataset.s === 'work' ? 'left' : ''); }; });
  views.forEach((b, i) => { b.onclick = () => { press(views, i); el.dataset.v = b.dataset.v; mine(el.dataset.s === 'work' ? 'left' : ''); }; });
  builds.forEach((b, i) => { b.onclick = () => { if (!i) { mine(el.dataset.s === 'work' ? 'left' : ''); press(views, 0); el.dataset.v = 'slider'; cut(100); range.value = 100; press(builds, 0); return; } mine(i === 1 ? 'old' : 'left'); cut(50); range.value = 50; press(builds, i); }; });
  answers.forEach((b) => { b.onclick = () => mine(b.dataset.a); });
  if (!STILL) { state('work'); cut(96); }
  timeline({ el, frame(t, dt) {
    if (STILL) return; if (hold > 0) { hold -= dt; if (hold <= 0) t0 = 0; return; }
    t0 += dt; const v = t0; if (v > 13) { t0 = 0; state('work'); return; }
    // the divider goes over the page and back; what is different shows as it passes
    if (v < 3.4) { state('work'); cut(v < 1.7 ? lerp(96, 6, ease(v / 1.7)) : lerp(6, 50, ease((v - 1.7) / 1.1))); marks.forEach((m) => on(m, 'data-on', v > 0.5)); }
    else if (v < 8) { state('left'); cut(v < 5.6 ? 50 + Math.sin(clamp((v - 3.4) / 2.2) * Math.PI * 2) * 38 : 50); }
    else if (v < 8.7) { const n = turn % 3; answers.forEach((b, i) => on(b, 'data-on', i === n)); }
    else if (v < 9) { state(['change', 'fine', 'repair'][turn % 3]); }
    if (v >= 8 && v - dt < 8) turn = (turn + 1) % 3; if (v < 8 || v > 8.7) answers.forEach((b) => on(b, 'data-on', false));
    range.value = Math.round(x);
  } });
}
