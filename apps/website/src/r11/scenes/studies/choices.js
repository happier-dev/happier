// "Happier, your choice" in pictures: for each question what Happier does by itself, and what you can have instead. The words beside it (chapters*.js) say the same in
// full. Nothing here that the feature pages don't have, too. Parts: mini.js. Only the server imports this file.
import { arrow, bar, bot, man, pic, put, row, say, tag, txt } from './mini.js';

const F = 156, K = ['o', 'b', 'g', 'p', 't', 's'];
const team = (k, x, gap, size, face = 'glad', y = F) => row(k, x, gap, (at, i) => bot(at, y, K[i % 6], face, size));
const lead = (x = 160, y = 84, k = 0.95) => bot(x, y, 'p', 'glad', k, true);
const card = (x, y, w, h, body = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="#fff"/>${body}`;
const t = (text, x, y, size = 15, anchor = 'middle') => txt(text, x, y, size, 'mi-in', anchor);
/** A line of the composer with what you'd write; `chip` is an agent or a sign you add. */
const ask = (text, y = 24) => `${card(24, y, 272, 46, `${t(text, 42, y + 29, 16, 'start')}<circle cx="272" cy="${y + 23}" r="13" fill="#26282c"/><path d="M272 ${y + 29}v-12M267 ${y + 21}l5-5 5 5" fill="none" stroke="#fff" stroke-width="2.800" stroke-linecap="round" stroke-linejoin="round"/>`)}`;
const button = (text, x, y, main = false, w = text.length * 8.4 + 24) => `<rect x="${x}" y="${y}" width="${w}" height="30" rx="9" fill="${main ? '#26282c' : '#ece8e0'}"/>${txt(text, x + w / 2, y + 20, 14, main ? 'mi-wt' : 'mi-in')}`;
const stepper = (n) => `${card(92, 46, 136, 56, `${t('−', 114, 82, 26)}${t(n, 160, 84, 28)}${t('+', 206, 82, 26)}`)}`;
const list = (items, x = 60, y = 22, w = 200) => items.map(([a, text, b], i) => `${card(x, y + i * 43, w, 36, `${t(text, x + 42, y + 23 + i * 43, 14, 'start')}`)}${bot(x + 20, y + 32 + i * 43, a, 'eyes', 0.44)}${b ? put(b, x + w - 18, y + 18 + i * 43, 0.66) : ''}`).join('');
const mac = (x, y, body = '', k = 1) => `<g transform="translate(${x} ${y}) scale(${k})"><rect x="-46" y="-34" width="92" height="62" rx="7" fill="#26282c"/><rect x="-41" y="-29" width="82" height="52" rx="3" fill="#dfe9f2"/><path d="M-58 28h116l-6 9h-104z" fill="#9aa2b2"/></g>${body}`;

/** Question: [[label, picture, [what it is called: 'say' you write it, 'set' you set it]]], the first is what Happier does by itself. */
export const CHOICES = {
  split: [
    ['Small things alone. Helpers for parts that don’t wait for each other.', pic(`${lead()}${arrow(140, 92, 92, 106)}${arrow(160, 94, 160, 104)}${arrow(180, 92, 228, 106)}${team(3, 160, 84, 0.72)}${row(3, 190, 84, (x, i) => put('block', x, 150, 0.6, K[i]))}`)],
    ['“Do this alone.”', pic(`${ask('Do this alone.')}${bot(160, F + 4, 'o', 'glad', 1.15)}`)],
    ['“Use Claude and Codex.”', pic(`${ask('Use Claude and Codex.')}${bot(120, F + 4, 'o', 'glad', 1.1)}${bot(200, F + 4, 's', 'glad', 1.1)}`)],
  ],
  'how-many': [
    ['As many as your computers can carry, if there’s work for them.', pic(`${mac(86, 58)}${mac(234, 58)}${team(4, 86, 26, 0.58)}${team(6, 234, 25, 0.58)}`)],
    ['A number for the whole job', pic(`${stepper('5')}${team(5, 160, 40, 0.72)}`)],
    ['Only on these computers', pic(`${mac(92, 70)}<g opacity=".4">${mac(228, 70)}</g>${put('yes', 92, 64, 1.3, '', 'mi-pop')}${team(3, 92, 30, 0.6)}`)],
    ['How deep helpers may start helpers', pic(`${lead(160, 66, 0.72)}${bot(104, 112, 'o', 'glad', 0.62)}${bot(216, 112, 'b', 'glad', 0.62)}${arrow(146, 62, 120, 76)}${arrow(174, 62, 200, 76)}${[76, 132, 188, 244].map((x, i) => bot(x, 162, K[i + 2], 'eyes', 0.5)).join('')}`)],
  ],
  'hand-out': [
    ['The lead says how it splits the job. Then each helper gets a part.', pic(`${lead(70, F, 1.2)}${[0, 1, 2].map((i) => `${card(128, 20 + i * 45, 168, 37, `<path d="M180 ${38 + i * 45}h${[92, 70, 82][i]}" stroke="#b9b4ab" stroke-width="5" stroke-linecap="round"/>`)}${bot(152, 53 + i * 45, K[i], 'glad', 0.46)}`).join('')}`)],
    ['See the plan first, and change it', pic(`${card(44, 20, 168, 128, `${[0, 1].map((i) => `<path d="M62 ${44 + i * 24}h${[118, 92][i]}" stroke="#b9b4ab" stroke-width="6" stroke-linecap="round"/>`).join('')}<path d="M62 92h84" stroke="#3f62d8" stroke-width="7" stroke-linecap="round" class="mi-pop"/>${button('Start', 124, 108, true)}`)}${man(260, F, 'b', 1.15)}`)],
    ['Keep a split that worked as a Crew', pic(`${card(44, 26, 232, 112, t('Website crew', 62, 54, 17, 'start'))}${team(4, 160, 48, 0.78, 'glad', 130)}${put('yes', 250, 50, 1, '', 'mi-pop')}`)],
  ],
  talk: [
    ['Results go to the lead. Helpers can write to each other, too.', pic(`${lead()}${team(3, 160, 88, 0.78)}${arrow(84, 104, 136, 84)}${arrow(160, 104, 160, 92)}${arrow(236, 104, 184, 84)}${arrow(92, 144, 140, 144, 'mi-dash')}${arrow(228, 144, 180, 144, 'mi-dash')}`)],
    ['“Tell each other what you’ve ruled out.”', pic(`${ask('Tell each other what you’ve ruled out.').replaceAll('font-size="16"', 'font-size="12"')}${team(3, 160, 86, 0.9)}${put('no', 116, 92, 0.72, '', 'mi-pop')}${put('no', 202, 92, 0.72, '', 'mi-pop mi-d2')}`)],
    ['All of them in one Discussion', pic(`${card(40, 16, 240, 140)}${[['o', 128], ['b', 96], ['g', 148]].map(([c, w], i) => `${bot(66, 52 + i * 43, c, 'eyes', 0.5)}<rect x="88" y="${26 + i * 43}" width="${w}" height="28" rx="9" fill="${['#fbe4da', '#e2e9fd', '#dcefe6'][i]}"/>`).join('')}`)],
  ],
  cost: [
    ['You see what each agent has used, while it works.', pic(['o', 'b', 'g'].map((c, i) => `${bot(52, 52 + i * 48, c, 'eyes', 0.58)}${bar(86, 30 + i * 48, 150, [0.72, 0.3, 0.46][i], ['#e5794e', '#6f92f5', '#5aa889'][i])}${put('coin', 268, 35 + i * 48, 1)}`).join(''))],
    ['Another model for the helpers', pic(`${lead(160, 78, 0.9)}${put('brain', 220, 42, 1)}${team(3, 160, 66, 0.68)}${row(3, 160, 66, (x) => put('brain', x + 24, 116, 0.42))}`)],
    ['A limit in tokens or money', pic(`${bar(50, 96, 220, 0.8, '#e5794e')}<path d="M262 74v54" stroke="#d8443a" stroke-width="6" stroke-linecap="round"/>${tag('$20', 262, 56, 17)}${put('coin', 76, 56, 1.5)}${put('coin', 104, 56, 1.5)}`)],
    ['A number of agents', pic(`${stepper('3')}${team(3, 160, 52, 0.76)}`)],
  ],
  review: [
    ['A reviewer starts fresh, only reads, and tells you what it found.', pic(`${put('code', 84, 78, 1.5, 'o')}${bot(190, F, 'g', 'look', 1.2)}${put('lens', 126, 92, 1.1, '', 'mi-nod')}${say('Two things.', 196, 66, 1, 15)}`)],
    ['Which agent looks', pic(list([['o', 'Claude', 'yes'], ['s', 'Codex', ''], ['t', 'Gemini', '']]))],
    ['After every turn, or on a pull request', pic(`${put('pr', 92, 76, 1.5, 'p')}${put('yes', 134, 46, 0.9, '', 'mi-pop')}${put('window', 228, 76, 1.4, 'o')}${put('yes', 276, 42, 0.9, '', 'mi-pop mi-d2')}${txt('pull request', 92, 142, 15)}${txt('every turn', 228, 142, 15)}`)],
    ['Not at all', pic(`${bot(160, F, 'g', 'zzz', 1.3)}${txt('z z', 206, 72, 24, 'mi-nod')}`)],
  ],
  nod: [
    ['Fresh opinions: everybody answers without seeing the others.', pic(`${team(3, 160, 92, 1, 'eyes')}${[68, 160, 252].map((x, i) => card(x - 24, 34, 48, 44, t(['A', 'C', 'A'][i], x, 65, 24))).join('')}<path d="M114 30v126M206 30v126" stroke="#fff" stroke-width="3.500" opacity=".8"/>`)],
    ['A debate in rounds', pic(`${bot(70, F, 'o', 'eyes', 1.1)}${bot(250, F, 'b', 'eyes', 1.1)}${say('I’d take A.', 62, 74, 1, 14)}${say('I’d take B.', 258, 74, -1, 14, 'mi-pop mi-d2')}${tag('Round 2', 160, 128, 15)}`)],
    ['A panel that writes one plan, and says where it disagrees', pic(`${team(3, 90, 46, 0.86)}${card(178, 20, 110, 130, `${[0, 1, 2].map((i) => `<path d="M194 ${44 + i * 20}h${[74, 58, 68][i]}" stroke="#b9b4ab" stroke-width="5" stroke-linecap="round"/>`).join('')}<path d="M194 120h42" stroke="#d8443a" stroke-width="6" stroke-linecap="round"/>${t('A or B?', 260, 125, 12)}`)}`)],
  ],
  attempts: [
    ['Each in its own copy. One compares them, and you decide.', pic(`${row(3, 108, 66, (x, i) => `${put('folder', x, 62, 0.9, K[i])}${bot(x, F - 6, K[i], 'glad', 0.82)}`)}${arrow(212, 96, 232, 96, 'mi-dash')}${man(272, F, 'b', 1.05)}${put('yes', 108, 40, 0.8, '', 'mi-pop')}`)],
    ['How many try it, and which agents', pic(`${stepper('3')}${bot(108, F, 'o', 'glad', 0.76)}${bot(160, F, 's', 'glad', 0.76)}${bot(212, F, 't', 'glad', 0.76)}`)],
    ['A check that measures them', pic([['o', 0.62, 'no'], ['b', 0.94, 'yes'], ['g', 0.48, 'no']].map(([c, v, r], i) => `${bot(48, 54 + i * 48, c, 'eyes', 0.56)}${bar(80, 32 + i * 48, 164, v, r === 'yes' ? '#2f9560' : '#7d8494')}${put(r, 272, 37 + i * 48, 0.8)}`).join(''))],
  ],
  faster: [
    ['You see what each session did, how long it ran and what it used.', pic(list([['o', '12 min', 'yes'], ['b', '34 min', 'yes'], ['g', '5 min', 'ask']], 50, 22, 220))],
    ['The same job for one agent and for three', pic(`${bot(68, F, 'o', 'glad', 1.05)}${put('clock', 68, 58, 1, 'o')}<path d="M126 26v130" stroke="#fff" stroke-width="3.500" opacity=".7"/>${team(3, 222, 56, 0.9)}${put('clock', 222, 58, 1, 'b')}`)],
    ['A number to beat', pic(`<path d="M34 54h252" stroke="#d8443a" stroke-width="4" stroke-dasharray="9 7"/>${[40, 62, 78, 104].map((h, i) => `<rect class="mi-grow" x="${58 + i * 54}" y="${148 - h}" width="38" height="${h}" rx="5" fill="${i === 3 ? '#2f9560' : '#7d8494'}"/>`).join('')}${put('yes', 239, 26, 0.9, '', 'mi-pop mi-d3')}`)],
  ],
  ask: [
    ['It asks, says what it goes on with, and goes on until you answer.', pic(`${bot(54, F, 'o', 'glad', 1.15)}${card(104, 24, 192, 100, `${t('Blue or green?', 120, 50, 16, 'start')}${button('Blue', 120, 64)}${button('Green', 190, 64)}${txt('Going on with blue', 120, 114, 12.500, 'mi-in', 'start')}`)}`)],
    ['“Ask me before you start.”', pic(`${ask('Ask me before you start.')}${bot(160, F + 4, 'o', 'eyes', 1.1)}${put('ask', 204, 104, 1.1, '', 'mi-pop')}`)],
    ['All questions to you, or who answers what', pic(`${put('ask', 72, 48, 1.2)}${put('ask', 72, 118, 1.2)}${arrow(96, 48, 190, 48)}${arrow(96, 118, 190, 118)}${man(230, 76, 'b', 0.95)}${bot(230, 152, 'p', 'glad', 0.95, true)}`)],
  ],
  yes: [
    ['Small things run, things that matter ask you, some are off.', pic([['Read a file', 'Allowed', '#2f9560'], ['Deploy', 'Ask first', '#b87a10'], ['Delete data', 'Off', '#7d8494']].map(([a, b, c], i) => `${card(36, 20 + i * 45, 248, 37, t(a, 52, 43 + i * 45, 15, 'start'))}<rect x="${i === 1 ? 192 : i ? 226 : 200}" y="${26 + i * 45}" width="${i === 1 ? 84 : i ? 50 : 76}" height="25" rx="8" fill="${c}"/>${txt(b, i === 1 ? 234 : i ? 251 : 238, 43 + i * 45, 13.500, 'mi-wt')}`).join(''))],
    ['Change it for every single action', pic(`${card(40, 56, 240, 56)}<rect x="46" y="62" width="78" height="44" rx="8" fill="#ece8e0"/><rect class="mi-slide" x="122" y="62" width="82" height="44" rx="8" fill="#26282c"/>${t('Allowed', 85, 89, 14.500)}${txt('Ask first', 163, 89, 14.500, 'mi-wt')}${t('Off', 242, 89, 14.500)}`)],
    ['A sandbox, where little can go wrong', pic(`<rect x="60" y="22" width="200" height="130" rx="16" fill="none" stroke="#fff" stroke-width="6"/>${bot(124, 146, 'o', 'glad', 1.15)}${put('folder', 204, 118, 1.1, 'b')}${put('lock', 260, 32, 1)}`)],
    ['The plan, before it starts', pic(`${card(56, 18, 208, 134, `${[0, 1, 2].map((i) => `<circle cx="78" cy="${42 + i * 22}" r="5" fill="#6f92f5"/><path d="M94 ${42 + i * 22}h${[130, 104, 118][i]}" stroke="#b9b4ab" stroke-width="5" stroke-linecap="round"/>`).join('')}${button('Change', 76, 108)}${button('Start', 184, 108, true)}`)}`)],
  ],
  'at-once': [
    ['One list shows who needs you. Everything else goes on.', pic(`${list([['o', 'Needs you', 'ask'], ['b', 'At work', ''], ['g', 'Finished', 'yes']], 34, 22, 190)}${man(272, F, 'b', 1.05)}`)],
    ['A lead answers the small questions', pic(`${row(3, 84, 44, (x, i) => `${bot(x, F, K[i], 'eyes', 0.76)}${put('ask', x, 88, 0.56)}`)}${arrow(158, 104, 180, 104, 'mi-dash')}${bot(212, F, 'p', 'glad', 1, true)}${man(282, F, 'b', 0.9)}`)],
    ['Messages together, every two, five or ten minutes', pic(`${put('clock', 88, 84, 1.9, 'b')}${[0, 1, 2].map((i) => put('mail', 214 + i * 8, 108 - i * 20, 1.2, 'b', `mi-pop mi-d${i + 1}`)).join('')}`)],
    ['Only when it’s finished', pic(`${man(100, F, 'b', 1.25)}${txt('z z', 138, 76, 22, 'mi-nod')}${put('flag', 226, 100, 1.9, 'g')}`)],
  ],
  'take-over': [
    ['The session stays. The next one gets a recap and goes on.', pic(`${put('window', 160, 64, 1.9, 'k')}<path d="M104 56h70M104 72h96M104 88h52" stroke="#cfcac1" stroke-width="6" stroke-linecap="round"/>${bot(76, F + 4, 'o', 'zzz', 0.9)}${arrow(112, 138, 204, 138, 'mi-dash')}${bot(244, F + 4, 's', 'glad', 0.9)}`)],
    ['Switch in the middle, and back again', pic(`${bot(84, F - 8, 'o', 'glad', 1.15)}${bot(236, F - 8, 's', 'glad', 1.15)}${arrow(122, 84, 198, 84, '', -26)}${arrow(198, 122, 122, 122, '', 26)}`)],
    ['Hand it to somebody else', pic(`${man(72, F, 'b', 1.2)}${put('window', 160, 84, 1, 'o', 'mi-go')}${man(248, F, 'g', 1.2)}`)],
    ['Your own note of what matters', pic(`${put('note', 110, 86, 2.1)}<path d="M176 34l-34 62-6 22 19-14 34-62z" fill="#f2b53a" stroke="#26282c" stroke-width="3"/>${man(250, F, 'b', 1.1)}`)],
  ],
  rules: [
    ['Workflows: steps in order, checks between them, and a stop for you.', pic(`${[0, 1, 2].map((i) => `${card(24 + i * 104, 54, 64, 56)}${i < 2 ? arrow(90 + i * 104, 82, 124 + i * 104, 82) : ''}`).join('')}${bot(56, 106, 'o', 'glad', 0.72)}${put('yes', 160, 82, 1.3)}${man(264, 106, 'b', 0.8)}`)],
    ['A step can be an agent, a command or your own code', pic(`${bot(62, 124, 'o', 'glad', 1.2)}${put('term', 160, 94, 1.05, '#8fd0a4')}${put('code', 262, 94, 1.05, 'o')}`)],
    ['Or leave it all to the agent', pic(`${ask('Get it ready for release.')}${bot(160, F + 4, 'o', 'glad', 1.15)}`)],
  ],
  skills: [
    ['One library for every agent. You see all files before you use one.', pic(`${row(4, 160, 62, (x, i) => put('tool', x, 54, 0.9, K[i]))}<path d="M36 78h248" stroke="#fff" stroke-width="6" stroke-linecap="round"/>${bot(92, F + 2, 'o', 'glad', 0.9)}${bot(160, F + 2, 's', 'glad', 0.9)}${bot(228, F + 2, 't', 'glad', 0.9)}`)],
    ['Add one with $', pic(`${ask('$release-notes for this week')}${put('tool', 160, 118, 1.5, 'g', 'mi-pop')}`)],
    ['Write your own', pic(`${card(92, 18, 136, 134, `${t('SKILL.md', 110, 44, 15, 'start')}${[0, 1, 2, 3].map((i) => `<path d="M110 ${64 + i * 18}h${[92, 70, 84, 50][i]}" stroke="#b9b4ab" stroke-width="5" stroke-linecap="round"/>`).join('')}`)}<path d="M246 58l-30 54-5 19 17-12 30-54z" fill="#f2b53a" stroke="#26282c" stroke-width="3"/>`)],
    ['Take one from the Store, or use none', pic(`<path d="M70 46h180l14 36H56z" fill="#e5794e"/><path d="M110 46l-8 36M160 46v36M210 46l8 36" stroke="#fff" stroke-width="12" opacity=".8"/><path d="M68 82h184v70H68z" fill="#fff"/>${put('tool', 112, 122, 0.8, 'b')}${put('tool', 176, 122, 0.8, 'g')}${put('yes', 222, 118, 0.9, '', 'mi-pop')}`)],
  ],
  'agents-md': [
    ['Your files stay as they are. Each agent reads its own.', pic(`${card(40, 22, 104, 84, `${t('CLAUDE.md', 92, 46, 14)}<path d="M56 62h70M56 78h52" stroke="#cfcac1" stroke-width="5" stroke-linecap="round"/>`)}${card(176, 22, 104, 84, `${t('AGENTS.md', 228, 46, 14)}<path d="M192 62h70M192 78h52" stroke="#cfcac1" stroke-width="5" stroke-linecap="round"/>`)}${bot(92, F + 6, 'o', 'look', 0.9)}${bot(228, F + 6, 's', 'look', 0.9)}`)],
    ['Keep it short', pic(`${card(66, 42, 188, 76, `${t('AGENTS.md', 84, 68, 15, 'start')}<path d="M84 92h140" stroke="#2f9560" stroke-width="7" stroke-linecap="round"/>`)}${put('yes', 254, 44, 1, '', 'mi-pop')}`)],
    ['Instructions for a Role, or for a Bot', pic(`${bot(96, F, 'g', 'look', 1.3)}${bot(226, F, 'p', 'glad', 1.3)}${tag('Reviewer', 96, 44, 15)}${tag('Support', 226, 44, 15)}`)],
  ],
  'at-the-start': [
    ['What you add waits its turn, or goes in at once.', pic(`${bot(54, F, 'o', 'eyes', 1.1)}${card(104, 28, 188, 40, t('And make it blue.', 120, 53, 15, 'start'))}${button('Wait', 118, 84, true)}${button('Send now', 190, 84)}`)],
    ['A fresh session with everything in one message', pic(`${put('window', 160, 84, 2.3, 'g')}<path d="M98 82h120M98 100h98M98 118h112" stroke="#2f9560" stroke-width="7" stroke-linecap="round"/>`)],
    ['Go on from an earlier point', pic(`<path d="M50 62h210" stroke="#fff" stroke-width="6" stroke-linecap="round"/>${[50, 102, 154, 206, 258].map((x, i) => `<circle cx="${x}" cy="62" r="11" fill="${i === 2 ? '#2f9560' : '#fff'}"/>`).join('')}<path d="M154 74c0 46 20 56 62 56h34" fill="none" stroke="#2f9560" stroke-width="6" stroke-linecap="round"/><circle class="mi-pop" cx="258" cy="130" r="11" fill="#2f9560"/>`)],
  ],
  tricked: [
    ['In a sandbox, your files are copied in. A secret goes to the action, not into the chat.', pic(`<rect x="34" y="20" width="150" height="132" rx="16" fill="none" stroke="#fff" stroke-width="6"/>${bot(82, 146, 'o', 'glad', 1.05)}${put('folder', 142, 116, 0.9, 'b')}${put('key', 246, 62, 1.4)}${arrow(246, 80, 246, 108)}${put('tool', 246, 132, 0.9, 'g')}`)],
    ['Your own computer', pic(mac(160, 88, bot(160, 112, 'o', 'glad', 0.72), 1.6))],
    ['A container or a virtual machine', pic(`${mac(160, 88, `<rect x="112" y="48" width="96" height="70" rx="8" fill="none" stroke="#3f62d8" stroke-width="4.500"/>${bot(160, 112, 'o', 'glad', 0.72)}`, 1.6)}`)],
    ['A cloud sandbox', pic(`<path d="M94 128c-34 0-44-46-10-54 0-40 58-50 74-18 30-14 62 8 54 38 30 4 26 34 0 34z" fill="#fff"/>${bot(154, 124, 'o', 'glad', 0.9)}`)],
  ],
  'how-long': [
    ['A goal says what “done” means. After three failed repairs, it comes back to you.', pic(`${put('flag', 262, 78, 1.5, 'g')}${bot(60, F, 'o', 'eyes', 1.05)}${row(3, 148, 38, (x, i) => put('no', x, 104, 0.9, '', `mi-pop mi-d${i + 1}`))}${man(244, F + 8, 'b', 0.8)}`)],
    ['How many tries', pic(`${stepper('10')}${row(5, 160, 34, (x, i) => put(i === 4 ? 'yes' : 'no', x, 134, 0.8))}`)],
    ['How much money, and until when', pic(`${put('coin', 76, 84, 2.2)}${tag('$20', 76, 138, 16)}${put('clock', 226, 78, 1.9, 'b')}${tag('until 7:00', 226, 138, 16)}`)],
    ['Whether you’re asked in between', pic(`${bar(40, 112, 240, 0.6, '#3f62d8')}${put('ask', 112, 84, 1, '', 'mi-pop mi-d1')}${put('ask', 184, 84, 1, '', 'mi-pop mi-d2')}${put('flag', 268, 74, 1.1, 'g')}`)],
  ],
};
const ICON = '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M4.500 11l4.500 5L17 6"/></svg>';
export const choices = (id) => `<ul class="sy-ch" data-k="${CHOICES[id].length}">${CHOICES[id].map(([label, art], i) => `<li>${art}<span>${i ? 'Or you choose' : `${ICON}Happier by itself`}</span><b>${label}</b></li>`).join('')}</ul>`;
