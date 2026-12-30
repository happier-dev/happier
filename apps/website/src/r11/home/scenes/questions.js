// Plaiting a child's hair, seen with your own eyes: both hands are full of it, and five agents have a question. You answer aloud, and with
// every answer the plait gets longer. A question you skip stays open: it is the strand that sticks out at the end.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../../scenes/scene.js';
import { sign } from '../../scenes/teams/people.js';

/** Who asks, what, the two answers beside "Skip", and what you say when nobody presses. */
const ASKED = [
  ['codex', 'Codex', 'Which blue for the button?', ['The darker one', 'The lighter one'], 0],
  ['claude', 'Claude Code', 'What do we call the new bread?', ['Sunny', 'Just “bread”'], 0],
  ['antigravity', 'Antigravity', 'Who gets the weekly numbers?', ['Everybody', 'Only Maya'], 2],
  ['opencode', 'OpenCode', 'Keep the old photos as well?', ['Yes, keep them', 'No, only the new'], 1],
  ['copilot', 'Copilot', 'Opening hours on every page?', ['On every page', 'Only on contact'], 1],
];
const SKIP = 2, TINT = { codex: '#e9e4d8', claude: '#e5794e', antigravity: '#6f92f5', opencode: '#cdbf9f', copilot: '#a98be0' };
/** Seconds for what is said: the question, your answer, the answer once more, your yes; and how long you look at the plait when it is done. */
const BEAT = [1.35, 0.85, 1.15, 0.65], LOOK = 2.6;
const X = 320, NAPE = 206, GAP = 13, BEFORE = 4, MOST = BEFORE + ASKED.length * BEAT.length;
const HAIR = '#a9592c', LIGHT = '#cf8450', DARK = '#7a3c1c', SKIN = '#b97a50';

const lobe = (i) => { const s = i % 2 ? 1 : -1, y = NAPE + i * GAP, w = 1 - i / MOST * 0.28; return `<g class="plt__l" data-l="${i}" transform="translate(${X + s * 12 * w} ${y + 8}) rotate(${s * -36}) scale(${w.toFixed(3)})"><ellipse rx="31" ry="14.5" fill="${HAIR}" stroke="${DARK}" stroke-width="2.4"/><path d="M-20-3Q0-10 20-4M-18 4Q2-1 18 3" fill="none" stroke="${LIGHT}" stroke-width="2.4" stroke-linecap="round"/></g>`; };
const strand = (cls) => `<g class="${cls}"><path fill="none" stroke="${DARK}" stroke-width="21" stroke-linecap="round"/><path fill="none" stroke="${HAIR}" stroke-width="17" stroke-linecap="round"/><path fill="none" stroke="${LIGHT}" stroke-width="2.6" stroke-linecap="round"/></g>`;
const hand = (s) => `<g class="plt__h"><path d="M0 18C${s * 26} 90 ${s * 120} 210 ${s * 330} 330" fill="none" stroke="${SKIN}" stroke-width="42" stroke-linecap="round"/><path d="M${s * 74} 158C${s * 130} 220 ${s * 200} 270 ${s * 330} 330" fill="none" stroke="#3f7fc4" stroke-width="64" stroke-linecap="round"/><path d="M${s * 60} 138l${s * 34} ${44}" stroke="#7fb1e6" stroke-width="13" stroke-linecap="round"/><rect x="-27" y="-22" width="54" height="50" rx="21" fill="${SKIN}"/><path d="M${s * -25}-8h${s * 30}M${s * -27} 3h${s * 32}M${s * -24} 14h${s * 28}" stroke="#8c5636" stroke-width="2.6" stroke-linecap="round"/><path d="M${s * -4}-18q${s * -14}-14 ${s * -30}-6" fill="none" stroke="${SKIN}" stroke-width="14" stroke-linecap="round"/></g>`;
/** The back of the head: everything runs down to the nape. */
const HEAD = `<g class="plt__k"><circle cx="205" cy="142" r="19" fill="#f0c19c"/><circle cx="435" cy="142" r="19" fill="#f0c19c"/><path d="M${X} 18c84 0 122 54 118 118-3 52-54 92-118 92s-115-40-118-92C198 72 236 18 ${X} 18z" fill="${HAIR}"/><path d="M${X} 20v96M300 24c-52 30-76 88-62 146M340 24c52 30 76 88 62 146M262 44c-40 44-44 100-26 126M378 44c40 44 44 100 26 126M314 60c-16 60-28 90-8 142M326 60c16 60 28 90 8 142" fill="none" stroke="${DARK}" stroke-width="2.4" stroke-linecap="round" opacity=".55"/><path d="M276 40c-30 26-44 60-42 96M364 40c30 26 44 60 42 96" fill="none" stroke="${LIGHT}" stroke-width="5" stroke-linecap="round" opacity=".7"/></g>`;
const CHILD = `<path d="M288 190h64v54h-64z" fill="#f0c19c"/><path d="M${X} 226c58 0 96 14 118 44 26 36 34 150 34 330H168c0-180 8-294 34-330 22-30 60-44 118-44z" fill="#f4c542"/><path d="M262 236q58 26 116 0" fill="none" stroke="#fff3cf" stroke-width="13" stroke-linecap="round"/><path d="M176 420h288M172 470h296M170 520h300" stroke="#fff3cf" stroke-width="13"/>`;
const clip = ([id], i) => `<g class="plt__c" data-c="${i}"><g class="plt__cc"><circle r="17" fill="#1a1c2e"/><circle r="17" fill="none" stroke="${TINT[id]}" stroke-width="4"/>${sign(id, -10, -10, 20, '#f6f3ec')}</g><path class="plt__w" d="M8 0c26-10 52-8 66 14 4 8 2 16-6 20" fill="none" stroke="${LIGHT}" stroke-width="7" stroke-linecap="round"/></g>`;
const BOW = '<g class="plt__b"><path d="M0 0c-16-26-54-30-58-8s34 30 58 8zM0 0c16-26 54-30 58-8s-34 30-58 8z" fill="#e5484d"/><path d="M-4 4l-20 44M4 4l20 44" stroke="#e5484d" stroke-width="11" stroke-linecap="round"/><circle r="11" fill="#b8323a"/></g>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'Both hands are busy. Answer&nbsp;anyway.', p: 'Say “Go through my questions”. Voice reads them one by one, repeats your answer, and sends it when you say&nbsp;yes.' })}
  <div class="plt"><svg class="plt__d" viewBox="0 0 640 600" aria-hidden="true">${CHILD}${strand('plt__s')}${strand('plt__s')}${strand('plt__s')}${Array.from({ length: MOST }, (_, i) => lobe(i)).reverse().join('')}${ASKED.map(clip).join('')}${BOW}${HEAD}${hand(-1)}${hand(1)}</svg>
    <p class="plt__q"><b>${ASKED[0][1]} asks</b><span>${ASKED[0][2]}</span></p><p class="plt__a"><b>You</b><span>${ASKED[0][3][0]}</span></p><p class="plt__kid" aria-hidden="true">Done?</p></div>
  <div class="plt__do"><p>Five agents have a question</p><div role="group" aria-label="Your answer">${[...ASKED[0][3], 'Skip'].map((x) => `<button type="button">${x}</button>`).join('')}</div></div>`;

export function mount(el) {
  const box = el.querySelector('.plt'), lobes = Array.from({ length: MOST }, (_, i) => box.querySelector(`[data-l="${i}"]`)), strands = [...box.querySelectorAll('.plt__s')], hands = [...box.querySelectorAll('.plt__h')], clips = [...box.querySelectorAll('.plt__c')], bow = box.querySelector('.plt__b');
  const ask = box.querySelector('.plt__q'), say = box.querySelector('.plt__a'), kid = box.querySelector('.plt__kid'), headed = box.querySelector('.plt__k'), line = el.querySelector('.plt__do p'), buttons = [...el.querySelectorAll('.plt__do button')], flag = (node, name, on) => { if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on); };
  /** Which question, how far it is said, since when; what you said to each; how long the plait is, and where each question sits in it. */
  let q = 0, beat = 0, since = 0.3, said = [], long = BEFORE, shown = BEFORE - 1, sits = [], waits = false, clock = 0;
  const open = () => said.filter((x) => x === SKIP).length;
  function next() {
    since = 0; long += 1;
    if (beat === 1 && said[q] === SKIP) beat = BEAT.length; else beat += 1;
    if (beat === 1) said[q] ??= ASKED[q][4];
    if (beat < BEAT.length) return;
    sits[q] = long - 1; beat = 0; q += 1;
  }
  function again() { q = 0; beat = 0; since = 0; said = []; sits = []; long = BEFORE; }
  function paint() {
    const done = q === ASKED.length, k = shown % 1, tip = NAPE + shown * GAP, turn = Math.floor(shown) % 2 ? 1 : 0, swing = done || STILL ? 0 : Math.sin(clamp(k) * Math.PI);
    lobes.forEach((l, i) => { l.style.opacity = i < shown ? 1 : 0; });
    // The two outer strands are in your hands; one of them goes over to the middle, then the other.
    const at = [-1, 1].map((s, i) => [X + s * (74 - (i === turn ? swing * 62 : swing * -8)), tip + 62 - (i === turn ? swing * 22 : 0)]), tail = lerp(150, 46, shown / MOST), wind = Math.sin(clock * 2.2) * 7;
    [...at, [X + (turn ? -1 : 1) * swing * 26, tip + 40]].forEach(([x, y], i) => { const s = i === 2 ? 0 : i ? 1 : -1, d = `M${X + s * 9} ${tip - 6}Q${lerp(X, x, 0.7).toFixed(1)} ${(tip + 18).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}q${(s * 6 + wind).toFixed(1)} ${(tail * 0.6).toFixed(1)} ${(wind - s * 8).toFixed(1)} ${tail.toFixed(1)}`; for (const p of strands[i].children) p.setAttribute('d', d); strands[i].style.opacity = done && i < 2 ? 0 : 1; });
    hands.forEach((h, i) => { h.setAttribute('transform', `translate(${at[i][0].toFixed(1)} ${at[i][1].toFixed(1)})`); }); flag(box, 'data-done', done);
    clips.forEach((c, i) => { const y = NAPE + ((sits[i] ?? 0) - 1) * GAP; c.setAttribute('transform', `translate(${X + 12} ${y})`); flag(c, 'data-on', i < q); flag(c, 'data-open', said[i] === SKIP); });
    bow.setAttribute('transform', `translate(${X} ${tip + 4})`);
    headed.style.transform = `rotate(${(Math.sin(clock * 1.3) * 1.6 + (q === 2 && !done ? Math.sin(clock * 9) * 1.5 : 0)).toFixed(2)}deg)`;
    const [, name, words, answers] = ASKED[Math.min(q, ASKED.length - 1)], mine = said[q], answer = mine === SKIP ? 'Skip' : answers[mine ?? 0];
    flag(ask, 'data-on', !done); flag(say, 'data-on', !done && (beat === 1 || beat === 3)); flag(kid, 'data-on', q === 2 || done);
    set(ask.children[0], beat < 2 ? `${name} asks` : 'Voice'); set(ask.children[1], beat < 2 ? words : `“${answer}.” Send it?`); set(say.children[1], beat === 3 ? 'Yes.' : `${answer}.`); set(kid, done ? 'Finally.' : 'Done?');
    const sent = q - open(); set(line, done ? `${sent} answers sent${open() ? `, ${open()} still open` : ''}` : q ? `${sent} of 5 answers sent` : 'Five agents have a question');
    // When all is said, the buttons ask the first question again.
    buttons.forEach((b, i) => { set(b, i === SKIP ? 'Skip' : ASKED[done ? 0 : q][3][i]); b.setAttribute('aria-pressed', String(!done && mine === i)); });
  }
  if (STILL) { while (q < ASKED.length) next(); shown = long; }
  const scene = timeline({ el: box, frame(t, dt) {
    clock = t; since += dt; const done = q === ASKED.length;
    if (done) { if (since > LOOK) again(); } else if (since > BEAT[beat] && !(waits && beat === 0)) next();
    shown = long < shown ? long : Math.min(long, shown + dt * 2.6); paint();
  } });
  buttons.forEach((b, i) => { b.onclick = () => { line.setAttribute('aria-live', 'polite'); if (q === ASKED.length) again(); if (beat === 0) { waits = true; said[q] = i; next(); if (STILL) { const now = q; while (q === now) next(); shown = long; } } scene.redraw(); }; });
}
