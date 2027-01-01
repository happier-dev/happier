// Jonas has a new hat. The first one says it is lovely, and then it is lovely.
// Asked each for themselves, one of them writes down what it is, and Jonas pulls the string.
import { STILL, ease, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../agent-communication/parts.js';

const H = 640, F = 560, WHO = ['codex', 'gemini', 'opencode', 'antigravity', 'claude', 'kimi'], X = [-556, -406, -256, 196, 346, 496];
const ALOUD = ['Lovely hat!', 'Lovely!', 'So lovely.', 'Really lovely.', 'Lovely hat.', 'Lovely!'], CARD = [['Lovely'], ['A bit', 'wide'], ['Warm,', 'I guess'], ['It has a', 'string?'], ['That’s a', 'lampshade'], ['Suits', 'you']];
const SAYS = ['<b>Six opinions that are one.</b> The first answer was in the room, and nobody wanted to be the odd one out. Agents do that, too.', '<b>First each for itself, then the cards go round.</b> One of six saw it, and that one is enough.'];

export const html = `<div class="lh" data-at="aloud">${stage('lh__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 70}h2000v16h-2000z" fill="var(--rail)"/><path d="M-1000 ${F - 54}h2000v${H - F + 54}h-2000z" fill="var(--floor)"/>
    ${[[-520, 60], [-90, 36], [430, 78]].map(([x, y], i) => `<g transform="translate(${x} ${y})"><path d="M0 0h84v102H0z" fill="var(--frame)"/><path d="M9 9h66v84H9z" fill="var(--pic)"/>${['<circle cx="42" cy="46" r="20" fill="#e5794e"/>', '<path d="M42 24l22 48H20z" fill="#5aa889"/>', '<path d="M20 70q22-52 44 0z" fill="#8f7ae6"/>'][i]}</g>`).join('')}
    <defs><radialGradient id="lh-g"><stop stop-color="var(--glow)"/><stop offset=".45" stop-color="var(--glow)" stop-opacity=".55"/><stop offset="1" stop-color="var(--glow)" stop-opacity="0"/></radialGradient></defs><ellipse class="lh-glow" cx="-40" cy="${F - 220}" rx="560" ry="420" fill="url(#lh-g)"/>
    ${shadow(-40, F + 12, 66)}<g transform="translate(-40 ${F + 10})">${figure('jonas')}<g class="lh-hat"><path d="M-46-262h92l34 74h-160z" class="lh-shade"/><path d="M-80-188h160M-46-262h92" stroke="var(--trim)" stroke-width="8" stroke-linecap="round"/><path d="M-22-262l-16 74M22-262l16 74M0-262v74" stroke="var(--trim)" stroke-opacity=".5" stroke-width="3.500"/><g class="lh-cord"><path d="M60-188v52" stroke="var(--trim)" stroke-width="4"/><circle cx="60" cy="-130" r="8" fill="#d8443a"/></g></g>${limbs('jonas', 0, 0, 'lh-j')}</g>
    ${WHO.map((w, i) => `<g transform="translate(${X[i]} ${F + (i % 2) * 10 + 6})">${shadow(0, 4, 52)}<g class="lh-b">${figure(w)}</g>${limbs(w, 0, 0, 'lh-l')}<g class="lh-c"><path d="M-66-46h132v92h-132z" fill="#fffaf0"/><g class="lh-w">${CARD[i].map((t, k) => `<text y="${n(8 + (k - (CARD[i].length - 1) / 2) * 27)}">${t}</text>`).join('')}</g><g class="lh-back"><path d="M-66-46h132v92h-132z" fill="${['#e9e4d8', '#58a9cf', '#cdbf9f', '#6f92f5', '#e5794e', '#5aa889'][i]}"/><path d="M-20 0h40" stroke="#fff" stroke-width="7" stroke-linecap="round"/></g></g></g>`).join('')}`,
  `${ALOUD.map((t, i) => says(t, X[i] - 14, F - 178 - (i % 2) * 48, `lh-q lh-q${i}`)).join('')}${says('Oh!', 6, F - 290, 'lh-q lh-oh')}`)}
  ${keys('How you ask', ['Everybody says it aloud', 'Each on a card first'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.lh'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), body = g('.lh-b'), arms = g('.lh-l').map((x) => x.children), cards = g('.lh-c'), backs = g('.lh-back'), words = g('.lh-w'), j = el.querySelector('.lh-j').children, cord = el.querySelector('.lh-cord'), said = ALOUD.map((_, i) => el.querySelector(`.lh-q${i}`)), oh = el.querySelector('.lh-oh');
  let at = 0, since = STILL ? 9 : 0.4, held = false, scene;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i ? 'cards' : 'aloud'; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.4;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [4, 5.6][at]) put(1 - at); const lit = at === 1 && since > 3.1; on(el, 'data-lit', lit);
    WHO.forEach((w, i) => {
      const turn = at ? ease((since - 1.35 - i * 0.12) / 0.3) : 0, talk = !at && since > 0.5 + i * 0.32, write = at && since < 1.3 ? Math.sin(since * 22 + i) * 7 : 0; on(said[i], 'data-on', talk);
      cards[i].style.opacity = at ? 1 : 0; move(cards[i], `translate(0 ${n(-44 - turn * 62)}) scale(${n(Math.max(0.05, Math.abs(1 - 2 * turn)) * 100) / 100} 1)`); backs[i].style.opacity = turn > 0.5 ? 0 : 1; words[i].style.opacity = turn > 0.5 ? 1 : 0;
      const nod = talk && !STILL ? Math.sin(t * 7 + i) * 3 : 0; move(body[i], `rotate(${n(nod)})`); const a = at ? [[-58, -40 - turn * 62], [58 - (turn ? 0 : 26) + write, -40 - turn * 62]] : talk ? [[-24, -78], [24, -78]] : [[-44, -24], [44, -24]]; reach(arms[i][0], w, 0, 0, -1, ...a[0]); reach(arms[i][1], w, 0, 0, 1, ...a[1]);
    });
    const pull = at === 1 && since > 2.75 && since < 3.2 ? Math.sin((since - 2.75) / 0.45 * Math.PI) * 18 : 0; move(cord, `translate(0 ${n(pull)})`); reach(j[0], 'jonas', 0, 0, -1, -54, -72); reach(j[1], 'jonas', 0, 0, 1, ...(at === 1 && since > 2.5 ? [62, -128 + pull] : at ? [54, -72] : [52, -176 + (STILL ? 0 : Math.sin(t * 4) * 4)])); on(oh, 'data-on', lit);
  } });
}
