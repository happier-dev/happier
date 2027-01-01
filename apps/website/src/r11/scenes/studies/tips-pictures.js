// A picture for every "Try this" (tips.js, in the same order): mostly "not like this, like this", so that it says the same as the words beside it. Parts: mini.js.
import { arrow, bar, bot, man, pic, put, row, say, tag, txt, vs } from './mini.js';

const F = 142, K = ['o', 'b', 'g', 'p', 't', 's'];
/** `k` agents next to each other. */
const team = (k, x, gap, size, face = 'eyes', y = F, cls = '') => row(k, x, gap, (at, i) => bot(at, y, K[i % 6], face, size, false, cls));
const plus = (x, y) => put('yes', x, y, 0.6), minus = (x, y) => put('no', x, y, 0.6);
const lines = (x, y, k, w = 60, mark = -1, colour = '#d8443a') => `<rect x="${x - w / 2 - 7}" y="${y - 9}" width="${w + 14}" height="${k * 11 + 8}" rx="5" fill="#fff"/>${Array.from({ length: k }, (_, i) => `<path d="M${x - w / 2} ${y + i * 11}h${i === mark ? w : w * (0.95 - ((i * 7) % 5) * 0.11)}" stroke="${i === mark ? colour : '#b9b4ab'}" stroke-width="${i === mark ? 6 : 3.600}" stroke-linecap="round"/>`).join('')}`;
const sign = (x, y, text) => tag(text, x, y, 12.5);

export const PICTURES = {
  split: [
    vs(`${team(3, 0, 48, 0.72, 'sad')}${arrow(-38, 80, -12, 80)}${arrow(12, 80, 38, 80)}${txt('126 s', 8, 42, 24)}`, `${bot(-36, F, 'o', 'glad')}${put('block', 12, 128, 0.8, 'b')}${put('block', 38, 128, 0.8, 'g')}${put('block', 64, 128, 0.8, 'p')}${txt('59 s', 8, 42, 24)}`),
    vs(`${team(5, 0, 28, 0.62, 'sad')}${put('paper', 8, 58, 0.9)}`, `${bot(-22, F, 'o', 'glad', 1.15)}${put('paper', 34, 112)}${plus(54, 88)}`),
    vs(`${put('paper', 8, 46, 0.62)}${team(4, 0, 34, 0.68, 'zzz')}`, `${[0, 1, 2, 3, 4, 5].map((i) => put('paper', (i % 2) * 5 - 2 + 8, 74 - i * 7, 0.86)).join('')}${team(4, 0, 34, 0.68, 'glad')}`),
  ],
  'how-many': [
    vs(`${put('bug', 8, 52, 1.15)}${team(4, 0, 34, 0.7, 'sad')}`, `${row(4, 0, 34, (x) => put('bug', x, 74, 0.6))}${team(4, 0, 34, 0.7, 'glad')}`),
    vs(`<g transform="translate(8 56) scale(2.700)">${put('block', 0, 0, 1, 'k')}</g>${team(4, 0, 34, 0.66, 'sad')}`, `${row(4, 0, 34, (x, i) => put('block', x, 76 - (i % 2) * 4, 0.82, 'k', 'mi-hop'))}${team(4, 0, 34, 0.66, 'glad')}`),
    vs(`${put('disk', -4, 56, 1.1, '#d8443a', 'mi-shake')}${put('fire', 34, 42, 0.9, '', 'mi-flick')}${team(6, 0, 24, 0.5, 'sad')}`, `${put('disk', 2, 56, 1.1, 'g')}${put('lens', 36, 46, 0.9)}${team(6, 0, 24, 0.5, 'glad')}`),
  ],
  'hand-out': [
    vs(`${bot(-42, F, 'o', 'eyes', 0.85)}${bot(42, F, 'b', 'eyes', 0.85)}${sign(-38, 64, '5')}${sign(36, 64, '“five”')}`, `${bot(-46, F, 'o', 'glad', 0.85)}${bot(46, F, 'b', 'glad', 0.85)}${put('note', 0, 62, 1.25)}${`<rect x="-26" y="44" width="52" height="28" fill="#ffe08a"/>`}${txt('2+3=5', 0, 64, 15, 'mi-in')}`),
    vs(`${team(3, 0, 48, 0.85, 'eyes')}${row(3, 4, 42, (x) => put('ask', x, 58, 0.8))}`, `${team(3, 0, 50, 0.85, 'glad')}${sign(-48, 72, 'plan')}${sign(0, 52, 'write')}${sign(48, 72, 'check')}`),
    vs(`${put('ask', 8, 46, 1.1)}${team(5, 0, 28, 0.62, 'zzz')}`, `${put('ask', -28, 46, 1.1)}${bot(-28, F, 'o', 'glad', 0.8)}<path d="M4 40v104" stroke="#fff" stroke-width="2" opacity=".6"/>${put('book', 42, 52, 0.8, 'p')}${team(3, 42, 22, 0.5, 'glad')}`),
  ],
  talk: [
    vs(`${put('block', 0, 126, 1.2, 'k')}${bot(-42, F, 'o', 'sad', 0.85)}${bot(42, F, 'b', 'sad', 0.85)}`, `<rect x="-44" y="34" width="96" height="50" rx="7" fill="#fff"/><circle cx="-30" cy="49" r="6" fill="#e5794e"/><circle cx="-30" cy="69" r="6" fill="#6f92f5"/>${put('block', 8, 49, 0.55, 'o')}${put('block', 32, 69, 0.55, 'b')}${bot(-34, F, 'o', 'glad', 0.76)}${bot(36, F, 'b', 'glad', 0.76)}`),
    vs(`${bot(-44, F, 'o', 'eyes', 0.85)}${put('mail', -8, 60, 0.9)}${put('clock', 40, 50, 0.8, '#d8443a')}${bot(42, F, 'b', 'zzz', 0.85)}`, `${bot(-44, F, 'o', 'glad', 0.85)}${put('bulb', -12, 54, 1, '', 'mi-go')}${arrow(10, 54, 44, 72)}${bot(44, F, 'b', 'glad', 0.85)}`),
    vs(`${bot(0, F, 'o', 'sad', 0.9)}${[[-50, 64], [-34, 42], [2, 48], [36, 42], [54, 66], [-54, 100], [54, 104]].map(([x, y]) => put('mail', x, y, 0.56)).join('')}`, `${put('book', 2, 58, 1, 'p')}${put('lens', 30, 66, 0.8)}${team(3, 0, 46, 0.72, 'glad')}`),
  ],
  cost: [
    vs(`${row(3, 0, 46, (x) => put('code', x, 72, 0.6, 'o'))}${team(3, 0, 46, 0.72, 'eyes')}`, `${put('lens', -50, 72, 0.7)}${put('note', -16, 72, 0.6)}${team(2, -34, 38, 0.66, 'glad')}${arrow(-8, 112, 14, 112)}${put('code', 46, 68, 0.72, 'g')}${bot(46, F, 'g', 'glad', 0.8)}`),
    vs(`${bot(-30, F, 'o', 'eyes', 0.95)}${put('code', 34, 96, 0.95, 'o')}`, `${put('paper', -22, 62, 1)}${put('paper', 36, 62, 1)}${put('lens', 7, 60, 0.9, '', 'mi-nod')}${bot(6, F + 4, 'o', 'look', 0.72)}`),
    vs(`${team(3, 0, 46, 0.76, 'eyes')}${put('coin', 8, 48, 1.5)}${txt('?', 40, 56, 26)}`, `${[0, 1, 2, 3, 4].map((i) => put('coin', -44, 74 - i * 10, 0.9)).join('')}${put('coin', 4, 74, 0.9)}${put('coin', 50, 74, 0.9)}${bot(-44, F, 'o', 'eyes', 0.76, false)}${bot(4, F, 'b', 'eyes', 0.76)}${bot(50, F, 'g', 'eyes', 0.76)}`),
  ],
  review: [
    vs(`<g opacity=".35">${put('paper', -32, 92)}</g>${arrow(-4, 92, 12, 92)}${put('paper', 42, 92)}${txt('2', 42, 50, 20)}`, `${put('paper', -32, 92)}${put('paper', 36, 92)}${txt('1', -32, 50, 20)}${txt('2', 36, 50, 20)}${plus(-12, 116)}${plus(56, 116)}`),
    vs(`${put('window', 4, 82, 1.5, 'o')}${bot(-18, 118, 'o', 'eyes', 0.72)}${bot(26, 118, 'o', 'look', 0.72)}`, `${put('window', -36, 82, 0.86, 'o')}${put('window', 40, 82, 0.86, 'g')}${bot(-36, 104, 'o', 'eyes', 0.56)}${bot(40, 104, 'g', 'look', 0.56)}`),
    vs(`${put('code', -24, 98, 1, 'o')}${bot(46, F, 'g', 'look', 0.85)}${put('ask', 12, 52, 1.1)}`, `${put('code', -24, 98, 1, 'o')}${bot(46, F, 'g', 'glad', 0.85)}${sign(-12, 54, 'On purpose')}`),
  ],
  nod: [
    vs(`${team(3, 0, 48, 0.8)}${say('B?', -40, 84)}${say('B!', 6, 70)}${say('B!', 52, 84, -1)}`, `${team(3, 0, 48, 0.8)}${sign(-48, 70, 'A')}${sign(0, 70, 'A')}${sign(48, 70, 'B')}${txt('A: 2 · B: 1', 14, 40, 17)}`),
    vs(`${bot(-34, F, 'o', 'eyes', 0.9)}${bot(38, F, 'g', 'look', 0.9)}${say('Hmm …', 30, 74, -1)}`, `${lines(-22, 66, 6, 62, 3)}${bot(48, F, 'g', 'look', 0.9)}${arrow(42, 74, 20, 96)}`),
    pic(`${bot(96, F, 'o', 'glad', 1.05)}${bot(224, F, 'b', 'glad', 1.05)}${say('7 × 8 = 54', 80, 72, 1, 16)}${say('7 × 8 = 54', 240, 72, -1, 16)}${put('no', 160, 104, 1.1, '', 'mi-pop')}`),
  ],
  attempts: [
    vs(`${team(3, 0, 48, 0.72, 'eyes')}${row(3, 4, 44, (x, i) => put('paper', x, 66, 0.55))}${put('ask', 52, 42, 0.8)}`, `${put('bug', -32, 92, 1.3)}${put('lens', -28, 86, 1.25)}${arrow(4, 92, 20, 92)}${put('term', 48, 92, 0.72, '#ff8a7a')}${minus(72, 72)}`),
    vs(`${bot(0, F, 'o', 'glad', 0.9)}${put('code', -40, 64, 0.72, 'o')}${put('paper', 46, 62, 0.66)}${plus(60, 44)}`, `${put('code', -36, 64, 0.72, 'o')}${bot(-36, F, 'o', 'eyes', 0.82)}${put('paper', 40, 62, 0.66)}${plus(56, 44)}${bot(40, F, 'g', 'look', 0.82)}<path d="M2 40v104" stroke="#fff" stroke-width="2.500" opacity=".7"/>`),
    pic(`${bot(70, F, 'p', 'look', 1.15)}<rect x="122" y="26" width="176" height="116" rx="10" fill="#fff"/>${['As asked?', 'What came out?', 'Any errors?'].map((t, i) => `${put('yes', 144, 52 + i * 33, 0.72, '', `mi-pop mi-d${i + 1}`)}${txt(t, 162, 57 + i * 33, 16, 'mi-in', 'start')}`).join('')}`),
  ],
  faster: [
    vs(`${put('clock', 4, 58, 1.1, 'g')}${bot(4, F, 'o', 'glad', 0.9)}`, `${put('clock', -36, 58, 0.9, 'g')}${bot(-36, F, 'o', 'glad', 0.82)}${put('clock', 40, 58, 0.9, '#d8443a')}${man(40, F, 'b', 0.95)}`),
    pic(`<path d="M34 138h252" stroke="#fff" stroke-width="3" opacity=".7"/>${[[70, 92, '#2f9560'], [130, 58, '#2f9560'], [190, 26, '#7d8494'], [250, 24, '#7d8494']].map(([x, h, c]) => `<rect class="mi-grow" x="${x - 20}" y="${138 - h}" width="40" height="${h}" rx="5" fill="${c}"/>`).join('')}${txt('Month 1', 70, 158, 14)}${txt('2', 130, 158, 14)}${txt('3', 190, 158, 14)}${txt('4', 250, 158, 14)}${put('lens', 222, 74, 1.2)}`),
    vs(`${bot(-34, F, 'o', 'glad', 0.95)}${put('code', 4, 56, 0.72, 'o')}${man(42, F, 'b', 0.95)}${txt('z z', 52, 76, 16)}`, `${man(-22, F, 'b', 1.1)}${put('book', 34, 108, 0.95, 'p')}${put('bulb', -18, 52, 0.9, '', 'mi-pop')}`),
  ],
  ask: [
    vs(`${lines(2, 48, 8, 84)}${put('flag', 44, 128, 0.75, '#d8443a')}`, `${put('flag', -36, 40, 0.75, 'g', 'mi-pop')}${lines(8, 62, 7, 84, 0, '#2f9560')}`),
    pic(`${bar(40, 126, 240, 0.9)}${bot(250, 120, 'o', 'glad', 0.95)}${put('note', 190, 70, 1, '', 'mi-go')}${man(110, 120, 'b', 1)}${arrow(140, 74, 160, 72)}`),
    vs(`${bot(-34, F, 'o', 'eyes', 0.9)}${bot(38, F, 'p', 'eyes', 0.9)}${put('brain', 38, 62, 0.95)}`, `${bot(-34, F, 'o', 'glad', 0.9)}${bot(38, F, 's', 'eyes', 0.9)}${put('note', 6, 72, 0.9, '', 'mi-go')}`),
  ],
  yes: [
    vs(`${man(-20, F, 'b', 1.05)}${say('Yes.', -12, 76, 1, 17)}`, `${man(-34, F, 'b', 1.05)}${say('Yes, and …', -28, 76, 1, 17)}${bot(44, F, 'o', 'glad', 0.85)}`),
    vs(`${row(4, 0, 32, (x) => put('folder', x, 112, 0.5, '#d8443a'))}${say('the old ones', -28, 84, 1, 15)}`, `${row(4, 0, 32, (x, i) => put('folder', x, 112, 0.5, i === 1 || i === 2 ? '#2f9560' : 'k'))}${say('these two', -22, 84, 1, 15)}${plus(-16, 134)}${plus(16, 134)}`),
    vs(`${put('code', -24, 100, 0.95, 'o')}${put('bug', -18, 102, 0.7)}<g class="mi-nod" transform="translate(6 48)"><path d="M0-20l22 38h-44z" fill="#ffd34d" stroke="#26282c" stroke-width="3" stroke-linejoin="round"/><path d="M0-7v12M0 11v.1" stroke="#26282c" stroke-width="4" stroke-linecap="round"/></g>${man(46, F, 'b', 0.95)}`, `${put('code', -22, 92, 1.05, 'o')}${put('bug', -14, 94, 0.7)}${put('lens', -12, 92, 1.25)}${man(46, F, 'b', 0.95)}`),
  ],
  'at-once': [
    vs(`${[[-34, 130, 'o'], [0, 130, 'b'], [34, 130, 'g'], [-18, 106, 'p'], [18, 104, 't'], [0, 80, 's']].map(([x, y, c], i) => `<g transform="rotate(${(i % 3) * 9 - 9} ${x} ${y})">${put('block', x, y, 0.95, c)}</g>`).join('')}`, `${put('block', -48, 88, 0.85, 'o')}${put('block', 4, 58, 0.85, 'b')}${put('block', 4, 118, 0.85, 'g')}${put('block', 56, 88, 0.85, 'p')}${arrow(-30, 80, -14, 66)}${arrow(-30, 96, -14, 110)}${arrow(22, 64, 38, 80)}${arrow(22, 112, 38, 96)}`),
    vs(`${row(5, 0, 27, (x, i) => bot(x, 96, K[i], 'sad', 0.5))}${row(5, 0, 27, (x, i) => bot(x, 140, K[5 - i], 'sad', 0.5))}`, `${row(3, 0, 42, (x, i) => put('box', x, 118, 0.72))}${row(3, 0, 42, (x) => put('yes', x, 84, 0.9, '', 'mi-pop'))}${txt('3', 10, 56, 30)}`),
    vs(`${put('ask', -36, 60, 1)}${bot(-36, F, 'o', 'eyes', 0.8)}${bot(36, F, 'b', 'eyes', 0.8)}`, `${put('ask', -42, 60, 1.25, '', 'mi-pop')}${bot(-42, F, 'o', 'eyes', 0.8)}${row(3, 34, 26, (x, i) => bot(x, F, K[i + 1], 'zzz', 0.56))}${arrow(-16, 62, 30, 88, '', -16)}`),
  ],
  'take-over': [
    vs(`${put('note', 0, 92, 1.7)}<rect x="-38" y="56" width="58" height="58" fill="#ffe08a"/><rect x="-38" y="56" width="76" height="46" fill="#ffe08a"/>${txt('Took B.', 0, 90, 18, 'mi-in')}`, `${put('note', 0, 92, 1.7)}<rect x="-38" y="56" width="76" height="58" fill="#ffe08a"/>${txt('Took B,', 0, 80, 17, 'mi-in')}${txt('because …', -1, 102, 15, 'mi-in')}`),
    vs(`${[0, 1, 2, 3, 4, 5].map((i) => put('paper', (i % 2) * 6 + 2, 112 - i * 9, 1.05)).join('')}${put('bulb', 2, 128, 0.5)}`, `${put('note', 2, 98, 1.3)}<rect x="-27" y="70" width="44" height="44" fill="#ffe08a"/><rect x="-27" y="70" width="58" height="34" fill="#ffe08a"/>${put('bulb', 2, 92, 1.05, '', 'mi-pop')}`),
    vs(`${bot(-36, F, 'o', 'sad', 0.85)}${[0, 1, 2].map((i) => put('book', 28 + i * 4, 104 - i * 12, 1.2, ['p', 'b', 'g'][i])).join('')}`, `${bot(-44, F, 'o', 'glad', 0.85)}${put('note', 4, 88, 0.9)}${arrow(24, 92, 36, 94, 'mi-dash')}${put('book', 54, 94, 0.72, 'p')}`),
  ],
  rules: [
    pic(`<rect x="40" y="22" width="190" height="128" rx="8" fill="#fff"/>${Array.from({ length: 10 }, (_, i) => `<path d="M54 ${36 + i * 11.5}h${150 - ((i * 37) % 50)}" stroke="${i > 7 ? '#d8443a' : '#cfcac1'}" stroke-width="4.500" stroke-linecap="round"/>`).join('')}${put('lens', 176, 132, 1.5, '', 'mi-nod')}${bot(272, F + 6, 'g', 'look', 1)}`),
    vs(`${row(4, 0, 34, (x) => `${put('block', x, 128, 0.72, 'k')}${put('lock', x, 88, 0.66)}`)}`, `${row(4, 0, 34, (x, i) => `${put('block', x, 128, 0.72, 'k')}${i === 2 ? put('lock', x, 88, 0.8, '', 'mi-pop') : ''}`)}${arrow(-50, 104, -26, 104)}${arrow(-16, 104, 0, 104)}`),
    vs(`${row(5, 0, 27, (x, i) => put('block', x, 66 + (i % 2) * 20, 0.72, K[i]))}${bot(0, F + 2, 'o', 'sad', 0.72)}`, `${put('block', -40, 126, 1, 'g')}${plus(-40, 98)}${arrow(-18, 126, -2, 126)}${put('block', 22, 126, 1, 'b', 'mi-hop')}<g opacity=".4">${put('block', 62, 126, 0.8, 'p')}</g>${bot(6, 108, 'o', 'glad', 0.72)}`),
  ],
  skills: [
    vs(`${bot(-34, F, 'o', 'eyes', 0.92)}${put('tool', 32, 120, 1, 'k')}${txt('z z', 44, 92, 17)}`, `${bot(-38, F, 'o', 'look', 0.92)}${put('tool', 30, 122, 1, 'g')}${put('lens', 30, 86, 1, '', 'mi-nod')}`),
    vs(`${lines(0, 66, 2, 92)}${sign(0, 118, 'date: soon')}`, `${lines(0, 60, 1, 92)}${sign(0, 88, 'date: 2027-01-31')}${sign(0, 118, 'date: 2027-02-14')}${plus(68, 136)}`),
    vs(`${[[-44, 74, 'o'], [4, 62, 'b'], [50, 76, 'g'], [-46, 118, 'p'], [2, 108, 't'], [50, 120, 's']].map(([x, y, c]) => put('tool', x, y, 0.7, c)).join('')}`, `${put('term', 2, 86, 1.25, '#8fd0a4')}${bot(2, F + 18, 'o', 'glad', 0.5)}`),
  ],
  'agents-md': [
    vs(`${bot(-32, F, 'o', 'eyes', 0.95)}${put('paper', 32, 102, 1.15)}`, `${man(-32, F, 'b', 1.1)}${put('paper', 32, 102, 1.15)}<path d="M52 66l-12 22-3 9 8-5 13-21z" fill="#f2b53a" stroke="#26282c" stroke-width="2"/>`),
    vs(`${lines(0, 42, 10, 88)}${put('folder', -24, 66, 0.4, 'b')}${put('folder', -14, 92, 0.4, 'b')}${put('folder', -4, 118, 0.4, 'b')}`, `${lines(0, 92, 1, 88, 0, '#2f9560')}`),
    vs(`${lines(0, 66, 7, 70)}${put('ask', 0, 48, 0.9)}`, `${lines(0, 66, 6, 70)}${put('ask', 0, 48, 0.9)}${put('ask', 0, 138, 0.9, '', 'mi-pop')}`),
  ],
  'at-the-start': [
    vs(`${say('and blue', -44, 70, 1, 13)}${say('no, red', 50, 96, -1, 13)}${say('bigger', -44, 122, 1, 13)}${say('or not', 50, 148, -1, 13)}`, `${put('note', 2, 96, 1.7)}${put('yes', 42, 126, 0.9, '', 'mi-pop')}`),
    vs(`${put('window', 2, 88, 1.35, 'k')}${Array.from({ length: 5 }, (_, i) => `<path d="M${i % 2 ? 2 : -38} ${76 + i * 10}h34" stroke="#cfcac1" stroke-width="6" stroke-linecap="round"/>`).join('')}`, `${put('window', 2, 88, 1.35, 'g')}<path d="M-36 82h74M-36 94h60M-36 106h70" stroke="#2f9560" stroke-width="5" stroke-linecap="round"/>`),
    vs(`${put('term', 2, 62, 1, '#8fd0a4')}${lines(2, 84, 7, 62)}`, `${put('term', 2, 62, 1, '#8fd0a4')}${lines(2, 92, 2, 62)}<path d="M-46 122h96" stroke="#d8443a" stroke-width="3.500" stroke-dasharray="7 6"/>`),
  ],
  tricked: [
    vs(`${put('trap', -42, 62, 0.9)}${put('mail', -42, 112, 0.9, '#d8443a')}${bot(34, F, 'o', 'sad', 0.95)}${row(3, 36, 20, (x) => put('key', x, 62, 0.5))}`, `${bot(-36, F, 'o', 'glad', 0.95)}${put('key', -36, 62, 0.8)}${put('mail', 38, 112, 0.9, '#d8443a')}${txt('1', -10, 44, 20)}${txt('2', 38, 84, 20)}`),
    vs(`${bot(28, F, 'p', 'sad', 0.95)}${put('brain', 28, 62, 1)}${put('mail', -36, 112, 0.95, '#d8443a')}`, `${put('mail', -42, 112, 0.9, '#d8443a')}${put('lock', 0, 106, 1.1, '', 'mi-pop')}${bot(46, F, 's', 'glad', 0.85)}`),
    vs(`<rect x="-52" y="48" width="108" height="98" rx="12" fill="none" stroke="#fff" stroke-width="5" stroke-dasharray="11 8"/>${bot(-10, F, 'o', 'eyes', 0.9)}${put('ask', 32, 86, 1.1)}`, `<rect x="-62" y="48" width="58" height="98" rx="12" fill="none" stroke="#fff" stroke-width="5"/>${bot(-33, F, 'o', 'eyes', 0.72)}${[['read', 1], ['write', 0], ['web', 0]].map(([t, ok], i) => `${put(ok ? 'yes' : 'no', 14, 66 + i * 32, 0.72)}${txt(t, 28, 71 + i * 32, 15, '', 'start')}`).join('')}`),
  ],
  'how-long': [
    vs(`${bot(-34, F, 'o', 'eyes', 0.95)}${put('clock', 34, 100, 1.1, 'k')}${txt('40 h', 8, 44, 22)}`, `${man(-34, F, 'b', 1.05)}${put('clock', 34, 100, 1.1, 'b')}${txt('40 h', 8, 44, 22)}`),
    vs(`${bot(0, F, 'o', 'eyes', 0.95)}<path d="M-34 96a40 40 0 1 1 68 0" class="mi-ar mi-dash" marker-end="url(#mi-head)"/>`, `${bot(-24, F, 'o', 'glad', 0.95)}${put('flag', 36, 112, 1.1, 'g', 'mi-nod')}${plus(44, 62)}`),
    pic(`${bar(40, 126, 240, 0.7, '#3f62d8')}${bot(204, 120, 'o', 'glad', 1)}${say('12 steps left', 196, 54, -1, 17)}${put('flag', 290, 100, 1, 'g')}`),
  ],
};
