// Five agents, five cards, one word. With the letters handed out it stands there at once. If they sort it out among themselves, everybody wants the H.
import { STILL, body, move, n, on, outExpo, pose, says, ways } from './ways.js';

const H = 600, F = 540, WHO = ['claude', 'opencode', 'antigravity', 'copilot', 'kimi'], X = [-440, -220, 0, 220, 440], TRY = ['HHHEH', 'ELHOE', 'LOLEH', 'OLEHL'], INK = ['#d8443a', '#e0a02c', '#2f8f6b', '#3f62d8', '#8d5bc0'];

export const scene = ways({
  name: 'hand-out', h: H, label: 'Who hands out the letters', names: ['One letter each, before they start', 'They sort it out'], when: [1.5, 3], len: 5.8,
  verdicts: [['yes', 'Three times as fast as one'], ['no', 'Slower than one alone']],
  lines: ['<b>Everybody knows their part before it begins.</b> In the best case, five were 3.35 times as fast as one.', '<b>The same five.</b> They need nearly five times the tokens, and are slower than one agent that does it alone.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--spot)">${X.map((x) => `<path d="M${x - 46} 0h92l70 ${F}h-232z"/>`).join('')}</g><path d="M-1000 ${F - 34}h2000v${H}h-2000z" fill="var(--floor)"/>${Array.from({ length: 14 }, (_, i) => `<path d="M${-1000 + i * 150} ${F - 34}l-60 ${H}" stroke="var(--board)" stroke-width="3"/>`).join('')}
    ${X.map((x, i) => `${body(WHO[i], x, F, 'hl-w')}<g class="hl-c"><g class="hl-f"><rect x="-62" y="-136" width="124" height="136" rx="12" fill="#fffaf0"/><rect x="-62" y="-136" width="124" height="136" rx="12" fill="none" stroke="${INK[i]}" stroke-width="7"/><text y="-36" style="font-size:96px;fill:${INK[i]}">${'HELLO'[i]}</text></g></g>`).join('')}`,
  words: `${says('I’m the H!', -470, 190, 'wy-q hl-q0')}${says('No, I am!', 250, 190, 'wy-q hl-q1')}`,
  refs: (g) => ({ who: g('.hl-w'), cards: g('.hl-c'), faces: g('.hl-f'), letters: g('.hl-f text'), q: [0, 1].map((i) => g(`.hl-q${i}`)[0]) }),
  frame({ t, at, since, who, cards, faces, letters, q }) {
    const turn = STILL ? 3 : Math.min(3, Math.floor(since / 0.8)), into = STILL ? 1 : Math.min(1, (since - turn * 0.8) / 0.22);
    who.forEach((w, i) => {
      const k = at === 0 ? outExpo((since - 0.25 - i * 0.16) / 0.4) : 1, high = 178 + k * 44, jig = at && !STILL && since < 3.2 ? Math.sin(t * 15 + i * 2) * 5 : 0, hop = at === 0 && !STILL && since > 1.4 && since < 3.4 ? Math.abs(Math.sin(t * 8)) * 12 : 0;
      pose(w, [-54, -high + 18 + jig], [54, -high + 18 + jig]); move(w, `translate(${n(X[i] + jig * 0.6)} ${n(F - hop)})`); move(cards[i], `translate(${n(X[i] + jig * 0.6)} ${n(F - high + 26 + jig - hop)}) rotate(${n(at ? jig * 0.9 + (STILL ? (i - 2) * 4 : 0) : 0)})`);
      const show = at ? TRY[turn][i] : 'HELLO'[i]; if (letters[i].textContent !== show) letters[i].textContent = show; move(faces[i], `scale(${n((at ? Math.abs(Math.cos(Math.min(1, into) * Math.PI)) : k) * 100) / 100} 1)`);
    });
    on(q[0], 'data-on', at === 1 && (STILL || (since > 0.3 && since < 2.2))); on(q[1], 'data-on', at === 1 && !STILL && since > 1 && since < 2.9);
  },
});
