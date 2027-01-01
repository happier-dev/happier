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
/** [group, [[section, question]]] as cards of links. */
export const overview = (list) =>
  `<div class="sy-ix">${list.map(([name, qs]) => `<div><h3>${name}</h3><ul>${qs.map(([id, q]) => `<li><a href="#${id}">${q}</a></li>`).join('')}</ul></div>`).join('')}</div>`;

const size = (s) => (s[6] >= 100 ? 'c' : s[6] >= 10 ? 'b' : s[6] ? 'a' : '');
export function shelf(library) {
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
    ] = s;
    return `<details class="sh-i" id="s-${id}" data-g="${group}" data-n="${size(s)}"${/\bpeople\b/.test(large) ? ' data-p' : ''}><summary><span><b>${title}</b><small>${who} · ${when}</small></span><em>${agents || large.split(' · ')[0] || ''}</em></summary><dl>${part('What they tried', tried)}${part('What came out', found)}${part('What surprises', surprise)}${part('How large', [agents, large].filter(Boolean).join(' · '))}${part('Keep in mind', mind)}${part('Others found', against.map(([a, how]) => `<a href="#s-${a}">${by[a][1]}</a>: ${how.replace(/[.;]$/, '')}.`).join('<br>'))}</dl><p><a href="${href}" target="_blank" rel="noopener">Read it yourself →</a></p></details>`;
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
