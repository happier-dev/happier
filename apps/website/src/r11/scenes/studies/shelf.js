// The overview of the questions, and every study as an entry that opens. The server renders both from library.js (pages/StudiesPage.tsx); mount() filters what is on
// the page and opens the entry a link leads to.
import { set } from '../scene.js';

export const GROUPS = [
  ['many', 'Many agents'],
  ['second', 'Second opinions'],
  ['you', 'You and your agents'],
  ['one', 'What an agent needs'],
];
const part = (h, t) => (t ? `<div><dt>${h}</dt><dd>${t}</dd></div>` : '');
/** The questions as cards: its picture, what people ask, what worked and what didn't. `list`: [group, [[section, question, worked, didn't]]]. The pictures are the
 *  scenes themselves, photographed (public/r11/studies, made by scripts/generate-studies-pictures.mjs). */
const OK = '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M4.500 11l4.500 5L17 6"/></svg>', NO = '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M6 6l9 9M15 6l-9 9"/></svg>';
export const overview = (list) => `<div class="sy-ix">${list.map(([name, qs]) => `<h3>${name}</h3><ul>${qs.map(([id, q, yes, no]) => `<li><a href="#${id}"><span class="sy-pic">${['light', 'dark'].map((t) => `<img class="is-${t}" src="/r11/studies/${id}-${t}.webp" width="640" height="320" loading="lazy" decoding="async" alt="">`).join('')}</span><b>${q}</b><span class="sy-ok">${OK}<span><span class="sr-only">Worked: </span>${yes}</span></span><span class="sy-no">${NO}<span><span class="sr-only">Didn’t: </span>${no}</span></span></a></li>`).join('')}</ul>`).join('')}</div>`;

const show = (v, u) => `${v < 0 ? '−' : ''}${u === '$' ? '$' : ''}${Math.abs(v).toLocaleString('en')}${u === '$' ? '' : u}`;
/** A study's numbers as pairs of bars: what was measured, and right below it what it was compared with. */
const pairs = (list) => (list.length ? `<div class="sh-n">${list.map(([what, v, u, than, w]) => { const top = Math.max(Math.abs(v), Math.abs(w)) || 1, bar = (name, x, cls) => `<p class="${cls}"><span>${name}</span><i style="--v:${((Math.abs(x) / top) * 100).toFixed(1)}%"></i><b>${show(x, u)}</b></p>`; return `<div>${bar(what, v, 'sh-v')}${bar(`${than[0].toUpperCase()}${than.slice(1)}`, w, 'sh-w')}</div>`; }).join('')}</div>` : '');

const size = (s) => (s[6] >= 100 ? 'c' : s[6] >= 10 ? 'b' : s[6] ? 'a' : '');
/** `questions`: for a study's id, the section that plays its experiment and what that one asks. `take`: what to take from it (takes.js). */
export function shelf(library, questions, take) {
  const by = Object.fromEntries(library.map((s) => [s[0], s]));
  const entry = (s) => {
    const [
      id,
      title,
      who,
      when,
      href,
      group,
      ,
      agents,
      large,
      tried,
      found,
      surprise,
      mind,
      against,
      headline,
      numbers,
    ] = s, q = questions[id];
    return `<details class="sh-i" id="s-${id}" data-g="${group}" data-n="${size(s)}"${/\bpeople\b/.test(large) ? ' data-p' : ''}><summary><span><b>${headline}</b><small>${title}. ${who}, ${when}</small></span><em>${agents || large.split(' · ')[0] || ''}</em></summary><p class="sh-t"><b>Take this with you</b>${take(id)}</p>${pairs(numbers)}<dl>${part('What they tried', tried)}${part('What came out', found)}${part('What surprises', surprise)}${part('How large', [agents, large].filter(Boolean).join(' · '))}${part('Keep in mind', mind)}${part('On this page', q && `<a href="#${q[0]}">${q[1]}</a>`)}${part('Others found', against.map(([a, how]) => `<a href="#s-${a}">${by[a][1]}</a>: ${how.replace(/[.;]$/, '')}.`).join('<br>'))}</dl><p><a href="${href}" target="_blank" rel="noopener">Read it yourself →</a></p></details>`;
  };
  return `<div class="sh"><div class="sh-f"><div class="ac-k" role="group" aria-label="What it is about"><button type="button" data-g="" aria-pressed="true">All ${library.length}</button>${GROUPS.map(([g, name]) => `<button type="button" data-g="${g}" aria-pressed="false">${name}</button>`).join('')}</div>
    <div class="ac-k" role="group" aria-label="How many took part"><button type="button" data-n="a" aria-pressed="false">Up to 9 agents</button><button type="button" data-n="b" aria-pressed="false">10 to 99</button><button type="button" data-n="c" aria-pressed="false">100 and more</button><button type="button" data-n="p" aria-pressed="false">With people</button></div></div>
  <p class="sh-c" aria-live="polite"><span>${library.length} studies</span></p>${library.map(entry).join('')}</div>`;
}

export function mount(host) {
  const el = host.querySelector('.sh'),
    all = [...el.querySelectorAll('.sh-i')],
    count = el.querySelector('.sh-c span'),
    gs = [...el.querySelectorAll('button[data-g]')],
    ns = [...el.querySelectorAll('button[data-n]')];
  let g = '',
    n = '';
  const show = () => {
    let k = 0;
    for (const d of all) {
      const yes =
        (!g || d.dataset.g === g) &&
        (!n || (n === 'p' ? d.hasAttribute('data-p') : d.dataset.n === n));
      d.hidden = !yes;
      if (yes) k += 1;
    }
    set(count, `${k} ${k === 1 ? 'study' : 'studies'}`);
    gs.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.g === g)),
    );
    ns.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.n === n)),
    );
  };
  gs.forEach((b) => {
    b.onclick = () => {
      g = b.dataset.g;
      show();
    };
  });
  ns.forEach((b) => {
    b.onclick = () => {
      n = n === b.dataset.n ? '' : b.dataset.n;
      show();
    };
  });
  const open = (id) => {
    const d = id.startsWith('s-') ? document.getElementById(id) : null;
    if (!d) return;
    if (d.hidden) {
      g = '';
      n = '';
      show();
    }
    d.open = true;
  };
  open((globalThis.location?.hash ?? '').slice(1));
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#s-"]');
    if (a) open(a.getAttribute('href').slice(1));
  });
}
