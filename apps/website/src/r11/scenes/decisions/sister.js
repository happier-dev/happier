// At home in the evening. The little ones have questions, one after another. They ask their big sister, the lead session, and she answers what
// your rule lets her answer. For the big one she points at the sofa, and only then do you look up from your newspaper.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, robot } from './parts.js';

const KIDS = [
  { by: 'claude', key: 'Wording', ask: 'Do I write “unavailable”?', says: 'Say “sold out”. As always.', line: 'The lead answers. It’s wording, and your rule covers wording.' },
  { by: 'antigravity', key: 'A picture', ask: 'Which photo goes first?', says: 'The one with the bread.', line: 'The lead answers. Your rule covers pictures, too.' },
  { by: 'codex', key: 'Money', ask: 'May I refund it all?', says: 'That one isn’t mine.', you: 'Yes. All of it.', line: 'It’s about money, so it comes to you. Every time.' },
];
const SOFA = '<svg class="si-sofa" viewBox="0 0 330 190" aria-hidden="true"><path d="M44 178v12M286 178v12" stroke="#4b2f22" stroke-width="12" stroke-linecap="round"/><path d="M38 110V48c0-26 18-40 44-40h166c26 0 44 14 44 40v62z" fill="#c8584a"/><path d="M165 12v98" stroke="#8f3429" stroke-width="3"/><path d="M44 104h242v66H44z" fill="#d96b5c"/><path d="M165 106v60" stroke="#8f3429" stroke-width="3"/><path d="M12 92c0-24 40-24 40 0v88H22q-10 0-10-10zM318 92c0-24-40-24-40 0v88h30q10 0 10-10z" fill="#b84b3e"/></svg>';
const PAPER = `<svg viewBox="0 0 150 110" aria-hidden="true"><path d="M4 8l68 8v92L4 98zM146 8l-68 8v92l68-10z" fill="#f7f3ea"/><path d="M72 16v92h6V16z" fill="#d9d2c4"/><text transform="translate(12 30) rotate(6)" font-size="15" font-weight="700" fill="#2a2724" font-family="Georgia,serif">Evening</text><path d="M12 42l54 6M12 52l54 6M12 62l54 6M12 72l40 5M84 26l54-7M84 60l54-7M84 70l54-7M84 80l40-5" stroke="#b5ad9f" stroke-width="3"/><path d="M84 34l54-7v18l-54 7z" fill="#cfc7b8"/></svg>`;
const ROOM = `<svg class="si-bg" viewBox="-1300 0 2600 440" aria-hidden="true"><rect x="-1300" y="340" width="2600" height="100" fill="var(--floor)"/><path d="M-1300 340h2600" stroke="var(--skirt)" stroke-width="12"/><ellipse cx="10" cy="392" rx="640" ry="34" fill="var(--rug)"/><ellipse cx="10" cy="392" rx="600" ry="27" fill="none" stroke="var(--rug-2)" stroke-width="6"/>
  <g transform="translate(-980 60)"><rect width="230" height="274" fill="var(--shelf)"/>${[0, 1, 2].map((r) => `<rect x="12" y="${12 + r * 86}" width="206" height="76" fill="#000" opacity=".22"/>${[26, 20, 32, 18, 24, 28].map((w, i, all) => { const x = 18 + all.slice(0, i).reduce((a, b) => a + b + 4, 0); return `<rect x="${x}" y="${12 + r * 86 + 14 + ((i * 7 + r * 5) % 4) * 6}" width="${w}" height="${62 - ((i * 7 + r * 5) % 4) * 6}" fill="${['#c8584a', '#3f73a8', '#fff3dc', '#4c8a68', '#8a5f9e', '#e98a5c'][(i + r * 2) % 6]}"/>`; }).join('')}`).join('')}</g>
  <g transform="translate(820 40)"><rect width="190" height="190" fill="#fff"/><rect x="10" y="10" width="170" height="170" fill="#27305e"/><circle cx="126" cy="58" r="20" fill="#fff0c4"/><path d="M10 150q50-40 90-14t80-22v66H10z" fill="#1a2146"/><path d="M95 10v170M10 95h170" stroke="#fff" stroke-width="8"/><path d="M-22-8h40v220h-40zM172-8h40v220h-40z" fill="var(--curtain)"/></g>
  <g transform="translate(700 0)"><path d="M0 340V150" stroke="#7d5437" stroke-width="7"/><path d="M-26 344h52" stroke="#7d5437" stroke-width="10" stroke-linecap="round"/><path d="M-44 154l20-56h48l20 56z" fill="#fff0c0"/><ellipse cy="150" rx="150" ry="118" fill="#fff0c0" opacity=".2"/></g>
  <g transform="translate(-660 70)"><rect width="120" height="92" fill="#fff"/><path d="M12 80V54l24-18 22 18v26zM70 80V40h36v40z" fill="#e4574c"/><circle cx="92" cy="22" r="10" fill="#f0b83c"/></g><g transform="translate(-500 96)"><rect width="78" height="66" fill="#fff"/><path d="M12 52q14-34 26-12t28-18" fill="none" stroke="#3f8fc4" stroke-width="6" stroke-linecap="round"/></g></svg>`;

export const html = `<div class="si"><div class="si__s"><div class="si__w">${ROOM}
    <div class="si__y">${SOFA}<i class="si__me">${person('maya')}</i><i class="si__n">${PAPER}</i></div>
    <div class="si__l"><i>${robot('claude')}</i><p>The lead</p></div>
    ${[...KIDS, ...KIDS].map((k, i) => `<i class="si__k" data-kid="${i}" aria-hidden="true">${robot(k.by)}</i>`).join('')}
    <p class="si__q" data-on>${KIDS[2].ask}</p><p class="si__a" data-on>${KIDS[2].says}</p><p class="si__u" data-on>${KIDS[2].you}</p></div></div>
  ${keys('What the question is about', KIDS.map((k) => k.key), 2)}<p class="dc-t ed-reserve"><span aria-live="polite">${KIDS[2].line}</span>${reserveHTML(KIDS.map((k) => k.line))}</p></div>`;

/** Where the small ones queue, seen from the middle; seconds until she answers, until you do, and until the next one. */
const LINE = [-198, -300, -392, -478], SAYS = 1, YOU = 2.5, NEXT = [3, 3, 5];
export function mount(host) {
  const el = host.querySelector('.si'), $ = (s) => el.querySelector(s), kids = [...el.querySelectorAll('.si__k')].map((n) => ({ n, legs: n.querySelectorAll('.ao-r__l') })), q = $('.si__q'), a = $('.si__a'), u = $('.si__u'), lead = $('.si__l i'), point = lead.querySelector('.ao-r__a--2'), paper = $('.si__n'), me = $('.si__me'), buttons = [...el.querySelectorAll('.dc-keys button')], told = $('.dc-t span');
  const LEN = kids.length; let turn = STILL ? 2 : 0, began = STILL ? -99 : -0.5, held = 0, shown = -1, down = 0;
  const place = (i) => (i - turn + LEN * 9) % LEN, xs = kids.map((_, i) => (place(i) < 4 ? LINE[place(i)] : -900));
  const tell = (k) => { if (k === shown) return; shown = k; const x = KIDS[k]; set(q, x.ask); set(a, x.says); set(u, x.you || ''); set(told, x.line); press(buttons, k); };
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && t - began > NEXT[turn % 3] + held) { turn = (turn + 1) % LEN; began = t; held = 0; }
    const k = turn % 3, v = STILL ? 99 : t - began - 0.55; tell(k);
    kids.forEach(({ n, legs }, i) => {
      const p = place(i), leaves = p === LEN - 1, to = leaves ? -1400 : LINE[Math.min(p, 3)]; if (!leaves && p >= 4) xs[i] = -900; const d = clamp(to - xs[i], -300 * dt, 230 * dt); xs[i] = STILL ? (p < 4 ? LINE[p] : -1400) : xs[i] + d; const walks = Math.abs(d) > 0.05, s = Math.sin(t * 14 + i), hop = p === 0 && v > 0 && v < SAYS ? Math.abs(Math.sin(v * 9)) * 9 : 0;
      n.style.transform = `translate(${xs[i].toFixed(1)}px, ${(walks ? -Math.abs(s) * 5 : -hop).toFixed(1)}px) scaleX(${leaves ? -1 : 1})`; n.style.opacity = p >= 4 && !leaves ? 0 : leaves ? clamp((xs[i] + 1100) / 60) : 1; n.style.zIndex = leaves ? 1 : 3; legs.forEach((l, j) => { l.style.transform = walks ? `rotate(${(s * (j ? -20 : 20)).toFixed(1)}deg)` : ''; });
    });
    const mine = k === 2 && v > SAYS, looks = k === 2 && v > YOU - 0.7; q.toggleAttribute('data-on', v > 0); a.toggleAttribute('data-on', v > SAYS); u.toggleAttribute('data-on', k === 2 && v > YOU);
    point.style.transform = `rotate(${mine ? -78 : 0}deg)`; lead.style.transform = `rotate(${(mine ? 4 : v > 0 && v < SAYS ? -5 : 0) + Math.sin(t * 1.6) * 1.2}deg)`;
    down += ((looks ? 1 : 0) - down) * (STILL ? 1 : clamp(dt * 8)); paper.style.transform = `translateY(${(down * 46 + Math.sin(t * 1.1) * 1.5).toFixed(1)}px) rotate(${(-down * 4).toFixed(1)}deg)`; me.style.transform = `translateY(${(-down * 8).toFixed(1)}px)`;
  } });
  buttons.forEach((b, k) => { b.onclick = () => { while (turn % 3 !== k) turn = (turn + 1) % LEN; kids.forEach((_, i) => { const p = place(i); if (p < 4) xs[i] = Math.max(-900, LINE[p] - 60); }); began = scene.t - 0.2; held = 4; scene.redraw(); }; });
}
