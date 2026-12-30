// The hotel looked different in the brochure. Before the first guests arrive you hold the picture up against the real thing, find what is
// different, and say for each of them: repair it, or it's fine so. The bus waits until you are done.
import { STILL, set, timeline } from '../scene.js';

const palm = (bent) => `<g class="bh-palm"${bent ? '' : ' data-ok'}><path d="M0 0c-6-40-2-78 8-112" fill="none" stroke="#a87546" stroke-width="13" stroke-linecap="round"/><g fill="#3f8f5b"><path d="M8-112c-26-22-52-14-62 8 24-12 44-8 62-8z"/><path d="M8-112c-14-32-42-38-60-24 26 0 42 8 60 24z"/><path d="M8-112c6-34 34-42 54-30-26 2-40 12-54 30z"/><path d="M8-112c26-20 54-10 62 12-22-14-42-12-62-12z"/><path d="M8-112c22 4 34 26 30 46-8-22-18-34-30-46z"/></g><circle cx="4" cy="-106" r="6" fill="#7a4a26"/><circle cx="15" cy="-104" r="6" fill="#7a4a26"/></g>`;
const LETTERS = [...'HOTEL MIRA'];
/** The hotel: as drawn, or as it was built, with four things that are different. */
const hotel = (built) => `<g class="bh-h">
  <rect x="-190" y="-196" width="380" height="196" fill="#fffaf0"/><rect x="-190" y="-196" width="380" height="14" fill="#e8c9a0"/><rect x="-206" y="-6" width="412" height="10" fill="#e8c9a0"/>
  ${Array.from({ length: 15 }, (_, i) => { const x = -166 + (i % 5) * 72, y = -166 + Math.floor(i / 5) * 54; return i === 12 ? '' : `<rect x="${x}" y="${y}" width="44" height="32" rx="3" fill="#8cc6de"/><path d="M${x - 4} ${y + 32}h52v7h-52z" fill="#e07a5a"/>`; }).join('')}
  <g class="bh-door"><path d="M-24 0v-34q24-22 48 0V0z" fill="${built ? '#3f8f5b' : '#2f73b5'}"/><circle cx="14" cy="-16" r="3" fill="#ffe08a"/></g>
  <g font-family="Inter, system-ui, sans-serif" font-weight="700" font-size="30" fill="#c4473a" text-anchor="middle">${LETTERS.map((l, i) => `<text x="${-117 + i * 26}" y="-206"${built && i === 3 ? ' class="bh-e"' : ''}>${l}</text>`).join('')}</g>
  <g transform="translate(-282 0)">${palm(built)}</g>
  <g transform="translate(296 0)"><g class="bh-pool"><path d="M-74 4h148l22 26H-96z" fill="#57c1dc"/><path d="M-60 14q14-7 28 0t28 0 28 0 28 0M-40 23q14-7 28 0t28 0 28 0" fill="none" stroke="#d6f3fa" stroke-width="3"/><path d="M-74 4h148v-5H-74z" fill="#fffaf0"/></g>${built ? '<g class="bh-pit"><path d="M-74 4h148l22 26H-96z" fill="#8f6238"/><path d="M-48 6l22-30 26 24 14-14 26 20z" fill="#b98650"/><path d="M52-4V-50M46-50h12" stroke="#5b6470" stroke-width="5" stroke-linecap="round"/><path d="M44-8h17v14q-8 9-17 0z" fill="#8b98a8"/></g>' : ''}</g></g>`;
/** What is different, where it is, and what is done about it. */
const DIFF = [
  { at: [-39, -217], cls: 'e', say: 'A letter is missing from the sign.' }, { at: [-330, -64], cls: 'palm', say: 'The palm tree leans over.' }, { at: [296, -28], cls: 'pool', say: 'Where is the pool?' }, { at: [0, -20], cls: 'door', say: 'The door is green, not blue.', fine: true },
];
const BUS = `<g class="bh-bus"><g><path d="M-92 0v-52q0-14 14-14H70q16 0 19 16l7 50z" fill="#f2b93c"/><path d="M-92-20H94v8H-92z" fill="#d9402f"/>${[-78, -44, -10, 24].map((x, i) => `<rect x="${x}" y="-56" width="28" height="26" rx="4" fill="#dff1f7"/><circle cx="${x + 14}" cy="-40" r="8" fill="${['#e0a87e', '#8a5636', '#f3cfb3', '#cf946a'][i]}"/><path d="M${x + 6}-41q8-13 16 0z" fill="${['#3b2a20', '#1d1a1c', '#c98b3f', '#7a4a26'][i]}"/>`).join('')}<path d="M60-56h12q8 0 10 10l3 16H60z" fill="#dff1f7"/>${[-56, 58].map((x) => `<circle cx="${x}" cy="0" r="14" fill="#2b2e36"/><circle cx="${x}" cy="0" r="5" fill="#c9ced8"/>`).join('')}</g></g>`;
const SAY0 = '<b>Four things differ from the picture.</b> Nobody has seen it yet.', DONE = '<b>As drawn, and one green door.</b> The guests can come.';

export const html = `<div class="bh"><div class="bh__a"><div class="bh__p"><svg viewBox="-352 -262 760 316" aria-hidden="true"><rect x="-352" y="-262" width="760" height="316" fill="#a9dcee"/><rect x="-352" y="-40" width="760" height="100" fill="#f4dfae"/><circle cx="330" cy="-206" r="26" fill="#ffd45e"/>${hotel(false)}</svg><p>The design</p></div></div>
  <svg class="bh__s" viewBox="-1300 0 2600 500" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <circle cx="520" cy="86" r="38" fill="var(--sun-c)"/><rect x="-1300" y="296" width="2600" height="76" fill="var(--sea)"/><path d="M-1300 318q40-10 80 0t80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0 80 0" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3"/><path d="M-980 300l34-58 6 58zM-934 300v-46l28 46z" fill="#fff"/><path d="M-994 302h96l-12 14h-72z" fill="#c4473a"/><path d="M-1300 368q700-34 1300-10t1300-8v150h-2600z" fill="var(--sand)"/><rect x="-1300" y="446" width="2600" height="54" fill="var(--road)"/><path d="M-1300 473h2600" stroke="#fff" stroke-opacity=".6" stroke-width="4" stroke-dasharray="46 40"/>
    <g transform="translate(150 404)">${hotel(true)}${DIFF.map((d, i) => `<g class="bh-ring" data-i="${i}" transform="translate(${d.at.join(' ')})"><g><ellipse rx="${[24, 86, 104, 38][i]}" ry="${[24, 70, 40, 34][i]}" fill="none" stroke="#1d2433" stroke-width="5"/></g></g>`).join('')}</g>
    ${BUS}
  </svg>
  <p class="ab-t" aria-live="off">${SAY0}</p><div class="ab-k"><button type="button" data-do="fix">Repair it</button><button type="button" data-do="fine">It’s fine so</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bh'), says = el.querySelector('.ab-t'), rings = [...el.querySelectorAll('.bh-ring')], bus = el.querySelector('.bh-bus'), keys = [...el.querySelectorAll('button')]; let i = -1, since = 1.2, /* the first repair comes soon after you arrive */ hold = 0, x = -760, v = 0;
  const say = () => { says.innerHTML = i < 0 ? SAY0 : i < 4 ? `<b>${i + 1} of 4.</b> ${DIFF[i].say}` : DONE; set(keys[0], i >= 4 ? 'Start over' : 'Repair it'); keys[1].disabled = i >= 4; };
  const show = () => { rings.forEach((r, k) => { r.dataset.state = k < i ? 'gone' : k === i ? 'on' : 'off'; }); say(); };
  function next(fix, byHand) { hold = byHand ? 8 : 0; since = 0; if (i >= 4) { DIFF.forEach((d) => el.classList.remove(`is-${d.cls}`)); i = 0; x = -760; v = 0; show(); return; } if (i < 0) i = 0; if (fix) el.classList.add(`is-${DIFF[i].cls}`); i += 1; show(); }
  keys[0].onclick = () => { next(true, true); scene.redraw(); }; keys[1].onclick = () => { next(false, true); scene.redraw(); };
  if (!STILL) i = 0; show();
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL) { since += dt; if (since > (i >= 4 ? 6 : 1.9) + hold) next(i >= 4 || !DIFF[i]?.fine, false); }
    const goal = i >= 4 ? -190 : -760; v += ((goal - x) * 1.6 - v) * Math.min(1, dt * 4); x = STILL ? goal : Math.max(-760, x + v * dt); bus.setAttribute('transform', `translate(${x.toFixed(1)} ${(470 - (Math.abs(v) > 12 ? Math.abs(Math.sin(t * 16)) * 2 : 0)).toFixed(1)})`);
  } });
}
