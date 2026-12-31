// The deck chair. You have just sat down, hat over your face, and everybody comes with a question, although the next one in the queue has the answer in its
// hand. Let them ask each other and one question is left, which is really yours: may the house be painted pink? One word, and it is.
// What is true (/features/agent-communication): agents ask one another or their lead and go on working; what is yours to decide comes to you.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../../scenes/scene.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const H = 500, F = 430, BIG = 0.92, YOU = 212;
/** What they hold, its middle at the hand. */
const JAM = '<g transform="translate(0 -16)"><path d="M-17-18h34q8 6 8 16v14q0 10-10 10h-30q-10 0-10-10V-2q0-10 8-16z" fill="#b3202f"/><path d="M-20-4q0-8 6-12" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="4" stroke-linecap="round"/><path d="M-19-30h38v12h-38z" fill="#e0a02c"/><path d="M-15-2h30v17h-30z" fill="#fff8e8"/><path d="M0 1q8 0 6 6-2 5-6 7-4-2-6-7-2-6 6-6z" fill="#e5413a"/><path d="M-5 2h10" stroke="#4f8a4a" stroke-width="3" stroke-linecap="round"/></g>';
const KEY = '<g fill="none" stroke="#e0a02c" stroke-width="7" stroke-linecap="round" transform="translate(0 -20)"><circle cy="-10" r="12"/><path d="M0 2v34M0 34h11M0 22h9"/></g>';
const BROLLY = '<g><path d="M0 8v-92" stroke="#6b4a2c" stroke-width="6" stroke-linecap="round"/><path d="M-74-78q8-56 74-60 66 4 74 60-12-13-25 0-12-13-24 0-13-13-25 0-12-13-25 0-12-13-24 0-13-13-25 0z" fill="#3f7d9a"/><path d="M-25-78q2-44 25-60 23 16 25 60-12-13-25 0-13-13-25 0z" fill="#5f9fbb"/><g class="dck__wet" fill="#7cc0de"><path d="M-70-66q6 8 0 13-6-5 0-13z"/><path d="M72-66q6 8 0 13-6-5 0-13z"/><path d="M-26-64q6 8 0 13-6-5 0-13z"/></g></g>';
const POT = '<g><path d="M-22 2h44l-4 38h-36z" fill="#b9c2ce"/><ellipse cy="2" rx="22" ry="6" fill="#ff7eb6"/><path d="M-22 2q22-34 44 0" fill="none" stroke="#7d8494" stroke-width="3.500"/><path d="M8 3q6 0 6 12 0 5-3 5t-3-5z" fill="#ff7eb6"/></g>';
/** The queue, from your chair to the back: who, where, what it holds, and what it asks. Whoever asks stands in front of the one who knows. */
const QUEUE = [['cursor', 28, POT], ['claude', -104, null, 'Where’s the jam?'], ['codex', -226, JAM], ['gemini', -374, null, 'Is it raining?'], ['opencode', -506, BROLLY], ['antigravity', -668, null, 'Which key is it?'], ['kimi', -792, KEY]];
const WALL = 'M-346 0v-206h300V0z', win = (x) => `<path d="M${x} -160h58v62h-58z" fill="#ffe3a0"/><path d="M${x + 29} -160v62M${x} -129h58" stroke="#fff" stroke-width="6"/>`;
const HOUSE = `<path d="${WALL}" fill="var(--wall)"/><g class="dck__pink"><path d="${WALL}" fill="#ff8fc0"/></g><path d="M-372-200L-196-318-20-200z" fill="#7a4a3c"/><path d="M-300-318h34v64h-34z" fill="#a9604a"/>${win(-316)}${win(-134)}<path d="M-222 0v-110h52V0z" fill="#4f7d66"/><circle cx="-180" cy="-52" r="4" fill="#ffd34d"/>`;
const TREE = (x, k) => `<g transform="translate(${x} ${F - 14}) scale(${k})"><path d="M0 0v-110" stroke="#7a5236" stroke-width="22"/><circle cy="-190" r="92" fill="var(--leaf)"/><circle cx="-62" cy="-140" r="58" fill="var(--leaf)"/><circle cx="66" cy="-146" r="62" fill="var(--leaf)"/></g>`;
const CAT = '<g><ellipse cy="-14" rx="44" ry="17" fill="#e79a4c"/><circle cx="-38" cy="-20" r="15" fill="#e79a4c"/><path d="M-50-28l2-15 11 9zM-36-34l9-11 5 14z" fill="#e79a4c"/><path d="M-46-18q4 4 8 0M-34-18q4 4 8 0" fill="none" stroke="#5b3218" stroke-width="2.500" stroke-linecap="round"/><path d="M40-12q26 4 22-10" fill="none" stroke="#e79a4c" stroke-width="9" stroke-linecap="round"/><path d="M-6-30v14M8-30v14M22-28v12" stroke="#c97a30" stroke-width="5" stroke-linecap="round"/></g>';
/** You: in the chair, seen from the side, the hat where the face is. */
const CHAIR = `<path d="M124-4L-52-92M-34-4L150-196" stroke="#a9683a" stroke-width="11" stroke-linecap="round"/><path d="M-54-94Q-6 4 32-40T152-198l-11-8Q74-126 22-60-10-36-42-98z" fill="#3f7d9a"/><path d="M-20-54Q0-26 24-44L152-198l-5-4Q70-110 20-52-2-38-14-62z" fill="#fff3dd" opacity=".85"/><g class="dck__me"><g transform="translate(20 -30) rotate(41) scale(.86)">${figure('maya', { legs: false })}<g class="dck__hat"><ellipse cy="-196" rx="52" ry="13" fill="#e8c069"/><path d="M-30-198q0-38 30-38t30 38z" fill="#f2d184"/><path d="M-30-204h60v9h-60z" fill="#c94f3f"/></g></g><path d="M16-58Q-46-118-78-74T-100-16" fill="none" stroke="#33415e" stroke-width="22" stroke-linecap="round"/><path d="M-90-14h-34q-8 0-8 10v6h42z" fill="#2a2430"/></g>`;

const say = (x, y, text, cls = '') => `<p class="dck__q ${cls}" style="${at(x, y)}">${text}</p>`;
const SAYS = ['The jam? The next one in the queue is holding it.', 'Jam, umbrella, key: they sorted it out themselves. One question is left, and it’s yours.', 'One word from you, and they get on with it.'];
export const html = ({ id, more }) => `${head({ id, more, h2: 'They ask each other first.<br>You get the big&nbsp;questions.', p: 'Claude can ask Codex, and a helper can ask its lead. They carry on working, and only what’s really yours to decide comes to&nbsp;you.' })}
  ${stage('dck', H, `<ellipse cy="${F + 22}" rx="1060" ry="66" fill="var(--grass)"/>${TREE(420, 1.35)}${TREE(-930, 0.9)}<g transform="translate(0 ${F - 22})">${HOUSE}</g><g transform="translate(606 ${F + 16})"><g class="dck__cat">${CAT}</g></g>
    ${QUEUE.map(([who, x, item], i) => { const a = arms(who); return `<g class="dck__a" data-x="${x}"><g transform="translate(${x} ${F + 12 + (i % 2) * 5}) scale(${BIG})"><g class="dck__b">${figure(who)}<g fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round" class="dck__m"><path/><path/></g></g>${item ? `<g class="dck__i">${item}</g>` : ''}</g></g>`; }).join('')}
    <g transform="translate(${YOU} ${F + 24})"><g class="dck__c">${CHAIR}</g></g>`,
  `${say(-104, F - 236, QUEUE[1][3], 'dck__n')}${say(-374, F - 176, QUEUE[3][3], 'dck__n')}${say(-668, F - 236, QUEUE[5][3], 'dck__n')}${say(28, F - 172, 'Can we paint it pink?', 'dck__p')}${say(210, F - 214, 'Very pink.', 'dck__y')}`)}
  <div class="dck__do"><p>${SAYS[0]}</p><div role="group" aria-label="The questions">${['Everybody asks you', 'They ask each other', '“Very pink.”'].map((n, i) => `<button type="button" aria-pressed="${i === 0}">${n}</button>`).join('')}</div></div>`;

const LONG = [4.2, 5, 5.4];
export function mount(el) {
  const q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], chair = q('.dck__c'), hat = q('.dck__hat'), pink = q('.dck__pink'), cat = q('.dck__cat'), line = q('.dck__do p'), buttons = all('.dck__do button'), asks = all('.dck__n'), may = q('.dck__p'), yes = q('.dck__y'), drops = [...q('.dck__wet').children], n = (v) => v.toFixed(1);
  const crew = all('.dck__a').map((g, i) => ({ body: g.querySelector('.dck__b'), arms: [...g.querySelectorAll('.dck__m path')], item: g.querySelector('.dck__i'), a: arms(QUEUE[i][0]), i, knows: i > 0 && i % 2 === 0, wants: i % 2 === 1 }));
  let mode = 0, t = STILL ? 3 : 0, mine = false, scene;
  const on = (e, v) => e.classList.toggle('is-on', v);
  function frame(now, dt) {
    t += dt; if (t > LONG[mode]) { if (mine) t = LONG[mode]; else { mode = (mode + 1) % 3; t = 0; press(buttons, mode); set(line, SAYS[mode]); } }
    const given = mode === 0 ? 0 : mode === 1 ? ease((t - 0.7) / 0.7) : 1, glad = mode === 2 && t > 1.1;
    crew.forEach(({ body, arms: [l, r], item, a, i, knows, wants }) => {
      const pair = Math.ceil(i / 2), when = 0.25 + pair * 0.5, asking = mode === 0 && (i === 0 || wants) && t > when - 0.2, hop = glad ? Math.abs(Math.sin(now * 6 + i)) * 16 : asking ? Math.abs(Math.sin(now * 7 + i)) * 5 : 0, turn = (wants ? -1 : knows ? 1 : 0) * (mode === 0 ? 0 : 7) * (1 - (glad ? 1 : 0));
      body.setAttribute('transform', `translate(0 ${n(-hop)}) rotate(${n(turn + Math.sin(now * 1.7 + i) * 0.8)})`);
      const rest = [-a.dx - 12, a.dy + a.long - 6], wave = [-a.dx - 14 + Math.sin(now * 9 + i) * 7, a.dy - a.long + 10], up = [a.dx + 12, a.dy - a.long + 14];
      let lh = rest, rh = [a.dx + 12, a.dy + a.long - 6];
      if (asking) rh = [-wave[0], wave[1]];
      if (i === 0) { lh = [-a.dx - 16, a.dy + 26]; if (mode === 1 && t > 2) rh = up; }
      if (knows) { const gap = (QUEUE[i - 1][1] - QUEUE[i][1]) / BIG, o = i === 4 ? 0.12 : 1, hx = lerp(a.dx + 20, gap / 2 - 8, given * o), hy = lerp(a.dy + 12, a.dy + 2, given); rh = [hx, hy]; item.setAttribute('transform', `translate(${n(hx)} ${n(hy - hop)})`); }
      if (wants && given > 0 && !glad) lh = [-a.dx - 12 - given * 20, a.dy + 8];
      if (glad) { lh = [-a.dx - 14, a.dy - a.long + 12]; if (!knows) rh = up; if (i === 0) lh = [-a.dx - 16, a.dy + 26]; }
      if (i === 0) item.setAttribute('transform', `translate(${n(lh[0])} ${n(lh[1] - hop)})`);
      l.setAttribute('d', arm(-a.dx, a.dy, ...lh, a.long, -1)); r.setAttribute('d', arm(a.dx, a.dy, ...rh, a.long, 1));
    });
    asks.forEach((b, k) => { const w = 0.35 + k * 0.5; on(b, mode === 0 && t > w); });
    on(may, (mode === 0 && t > 1.9) || (mode === 1 && t > 2.2)); on(yes, mode === 2 && t > 0.45 && t < 3.6);
    const awake = mode === 0 ? clamp((t - 1) * 3) * (0.5 + Math.sin(now * 8) * 0.5) * 0.35 : mode === 1 ? ease((t - 2.5) / 0.4) : 1; hat.setAttribute('transform', `translate(0 ${n(lerp(34, -10, awake))}) rotate(${n(awake * 8)} 0 -196)`);
    chair.setAttribute('transform', `rotate(${n(mode === 0 && t > 0.6 ? Math.sin(now * 16) * 0.9 : Math.sin(now * 1.4) * 0.4)})`); cat.setAttribute('transform', `scale(1 ${(1 + Math.sin(now * 1.6) * 0.03).toFixed(3)})`);
    drops.forEach((d, i) => { const u = (now * 0.9 + i * 0.37) % 1; d.setAttribute('transform', `translate(0 ${n(u * u * 130)})`); d.style.opacity = n(u > 0.85 ? 0 : 1); });
    pink.style.clipPath = `inset(0 0 ${n(100 - (mode === 2 ? ease((t - 0.9) / 1.5) : 0) * 100)}% 0)`;
  }
  scene = timeline({ el: q('.dck'), frame });
  buttons.forEach((b, i) => { b.onclick = () => { mode = i; mine = true; t = STILL ? LONG[i] : 0; press(buttons, i); line.setAttribute('aria-live', 'polite'); set(line, SAYS[i]); scene.redraw(); }; });
}
