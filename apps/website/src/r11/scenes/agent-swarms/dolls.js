// A crew as stacking dolls. One doll stands on the table; open it and out come its leads, open those and out come their crews. Press a
// lead and its own crew goes back inside, ready to be a crew by itself.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { NAME } from './crowd.js';

/** `in` is the doll it comes out of. The same crew as in the picture below the scene. */
const DOLLS = [
  { name: 'Release lead', e: 'claude' }, { name: 'Web lead', e: 'claude', in: 0 }, { name: 'UI builder', e: 'codex', in: 1 }, { name: 'Writer', e: 'claude', in: 1 }, { name: 'Reviewer', e: 'antigravity', in: 1 },
  { name: 'API lead', e: 'codex', in: 0 }, { name: 'Builder', e: 'opencode', in: 5 }, { name: 'Reviewer', e: 'claude', in: 5 }, { name: 'Research', e: 'cursor', in: 5 }, { name: 'Notes', e: 'antigravity', in: 0 },
];
const deep = (i) => (DOLLS[i].in === undefined ? 0 : 1 + deep(DOLLS[i].in)), kids = (i) => DOLLS.map((_, k) => k).filter((k) => DOLLS[k].in === i), LEADS = DOLLS.map((_, i) => i).filter((i) => kids(i).length);
const COAT = { claude: ['#d9734a', '#b4512a'], codex: ['#ece6da', '#c9c0af'], antigravity: ['#4a72ee', '#2f51bd'], opencode: ['#4f9c7f', '#357560'], cursor: ['#e2b04a', '#b98625'] };
const BODY = 'M50 4C72 4 78 22 75 42 74 54 82 58 88 74 97 98 93 146 77 155H23C7 146 3 98 12 74 18 58 26 54 25 42 22 22 28 4 50 4Z';
const SAYS = { shut: '<b>Release train.</b> A whole crew, saved under one name.', open: '<b>10 agents, three of them leads.</b> Press a lead to put its crew away.', part: (i) => `<b>${DOLLS[i].name} and its crew,</b> together again. Save them as a crew of their own.` };

function doll(d, i) {
  const [coat, dark] = COAT[d.e], lead = kids(i).length, tag = lead ? 'button' : 'span';
  return `<${tag} class="sw-dl__d"${lead ? ' type="button" aria-expanded="true"' : ''} data-deep="${deep(i)}" data-e="${d.e}"><span class="sw-dl__b"><svg viewBox="0 0 100 160" aria-hidden="true"><g clip-path="url(#sw-low)"><path d="${BODY}" fill="${coat}"/><ellipse cx="50" cy="118" rx="27" ry="31" fill="#fbf4e6"/><path d="M12 92h76" stroke="${dark}" stroke-width="5"/></g><g class="sw-dl__t"><g clip-path="url(#sw-top)"><path d="${BODY}" fill="${coat}"/><path d="M50 13c15 0 19 11 19 21 0 12-8 21-19 21s-19-9-19-21c0-10 4-21 19-21z" fill="#fbe3c8"/><path d="M31 33c1-15 9-20 19-20s18 5 19 20c-8-3-14-8-19-14-5 6-11 11-19 14z" fill="${dark}"/><circle cx="42.5" cy="37" r="2.3" fill="#2a211b"/><circle cx="57.5" cy="37" r="2.3" fill="#2a211b"/><circle cx="37.5" cy="43.5" r="3.2" fill="#f0a58c"/><circle cx="62.5" cy="43.5" r="3.2" fill="#f0a58c"/><path d="M45.5 44.500q4.5 4.5 9 0" fill="none" stroke="#a8503a" stroke-width="2" stroke-linecap="round"/><path d="M33 60q17 12 34 0l3 8q-20 14-40 0z" fill="${dark}"/><path d="M10 88h80" stroke="${dark}" stroke-width="5"/></g></g></svg>${mark(d.e)}</span><b>${d.name}</b><small>${NAME[d.e]}</small></${tag}>`;
}
export const html = `<div class="sw-dl"><svg width="0" height="0" aria-hidden="true"><clipPath id="sw-top"><path d="M0-10H100V90H0z"/></clipPath><clipPath id="sw-low"><path d="M0 90H100V160H0z"/></clipPath></svg>
  <div class="sw-dl__r">${DOLLS.map(doll).join('')}</div>
  <div class="sw-dl__f"><p class="sw-say ed-reserve"><span>${SAYS.open}</span>${reserveHTML([SAYS.shut, SAYS.open, ...LEADS.map(SAYS.part)])}</p><div class="sw-k"><button type="button" class="sw-go">Put them all away</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-dl'), row = el.querySelector('.sw-dl__r'), nodes = [...row.children], says = el.querySelector('.sw-say span'), all = el.querySelector('.sw-go'), open = new Set(STILL ? LEADS : []);
  const at = DOLLS.map(() => ({ x: 0, y: 0, s: 1, o: 1 })), from = DOLLS.map(() => null), rest = []; let begun = 0, held = false, now = 0, up = {}, last = '', film = null;
  const shown = (i) => { const p = DOLLS[i].in; return p === undefined || (open.has(p) && shown(p)); };
  function measure() { nodes.forEach((n, i) => { rest[i] = { x: n.offsetLeft + n.offsetWidth / 2, y: n.offsetTop, w: n.offsetWidth }; }); }
  /** Where every doll belongs: the ones on the table close ranks in their row, the others are inside their lead. */
  function places() {
    const out = [], rows = new Map(); DOLLS.forEach((_, i) => { if (shown(i)) { const y = rest[i].y + nodes[i].offsetHeight; rows.set(y, [...(rows.get(y) || []), i]); } });
    const gap = row.clientWidth < 700 ? 6 : 24; for (const list of rows.values()) { let x = (row.clientWidth - list.reduce((n, i) => n + rest[i].w, 0) - gap * (list.length - 1)) / 2; for (const i of list) { out[i] = { x: x + rest[i].w / 2 - rest[i].x, y: 0, s: 1, o: 1 }; x += rest[i].w + gap; } }
    const fold = (i) => { let p = i; while (!shown(p)) p = DOLLS[p].in; return p; };
    return DOLLS.map((_, i) => { if (out[i]) return out[i]; const p = fold(i); return { x: rest[p].x + out[p].x - rest[i].x, y: rest[p].y + nodes[p].offsetHeight - rest[i].y - nodes[i].offsetHeight - 40, s: 0.3, o: 0 }; });
  }
  let goal = [];
  const move = (lead) => {
    const was = DOLLS.map((_, i) => goal[i]?.o ?? 0); goal = places(); DOLLS.forEach((_, i) => { from[i] = { ...at[i] }; goal[i].hop = was[i] !== goal[i].o; nodes[i].inert = !shown(i); nodes[i].style.zIndex = goal[i].o ? 2 : 1; if (nodes[i].matches('button')) nodes[i].setAttribute('aria-expanded', String(open.has(i))); }); begun = now; if (lead !== undefined) up = { i: lead, at: now };
    const text = !open.size ? SAYS.shut : LEADS.every((i) => open.has(i)) || lead === undefined || open.has(lead) ? SAYS.open : SAYS.part(lead); if (text !== last) { last = text; says.innerHTML = text; } set(all, open.size ? 'Put them all away' : 'Open the crew'); if (STILL) film?.redraw();
  };
  const toggle = (i) => { if (open.has(i)) open.delete(i); else open.add(i); move(i); };
  nodes.forEach((n, i) => { if (n.matches('button')) n.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); toggle(i); }; });
  all.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); if (open.size) open.clear(); else LEADS.forEach((i) => open.add(i)); move(0); };
  const STEPS = [[0.3, 0], [1.4, 1], [2.4, 5], [10, 5], [10.8, 1], [11.6, 0]]; let step = 0, width = -1;
  film = timeline({ el, len: 13.4, still: 8, frame(t, dt) {
    if (row.clientWidth !== width) { width = row.clientWidth; nodes.forEach((n) => { n.style.transform = ''; }); measure(); goal = places(); DOLLS.forEach((_, i) => { at[i] = { ...goal[i] }; from[i] = { ...goal[i] }; nodes[i].inert = !shown(i); }); begun = -9; if (!last) move(); begun = -9; }
    now += dt; if (t < 0.2) step = 0; if (!held && !STILL && step < STEPS.length && t > STEPS[step][0]) { toggle(STEPS[step][1]); step += 1; }
    DOLLS.forEach((d, i) => {
      const lag = goal[i].hop ? 0.16 + (i % 4) * 0.09 : 0, u = STILL ? 1 : clamp((now - begun - lag) / 0.62), k = ease(u), a = at[i], b = from[i], g = goal[i]; for (const key of ['x', 'y', 's', 'o']) a[key] = lerp(b[key], g[key], k); if (g.hop) { a.y -= Math.sin(u * Math.PI) * 74; a.o = clamp(g.o ? u * 4 : (1 - u) * 4); }
      nodes[i].style.transform = `translate(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px) scale(${a.s.toFixed(3)})`; nodes[i].style.opacity = a.o.toFixed(2);
      const lid = up.i === i ? Math.sin(clamp((now - up.at) / 0.95) * Math.PI) : 0; if (nodes[i].lid !== lid) { nodes[i].lid = lid; nodes[i].querySelector('.sw-dl__t').setAttribute('transform', `translate(${(-6 * lid).toFixed(1)} ${(-30 * lid).toFixed(1)}) rotate(${(-13 * lid).toFixed(1)} 50 60)`); }
    });
  } });
}
