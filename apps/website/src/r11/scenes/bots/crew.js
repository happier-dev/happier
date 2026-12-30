// The whole crew at work, edge to edge: twenty-one Bots on two floors, each with its own small thing to do. Press one to meet it: the floor takes its
// colour and says its name, what it did and what it asks. Those with a question mark wait for you.
import { STILL, clamp, hash, isDark, timeline } from '../scene.js';

const REST = 6.5, RESUME = 9; // seconds a Bot has the floor by itself, and after somebody answered it
const FLOOR = { orchid: '#cf8bea', lagoon: '#4fcfca', moss: '#a2d47c', daybreak: '#ff9a52', aurora: '#79dfae', sand: '#f0c878', indigo: '#9aa4ff', glacier: '#a9d5fb' };
/** `waits` shows a question mark until somebody answers. Small screens show the first ones only (bots.css). */
export const CREW = [
  { id: 'cleo', name: 'Cleo', job: 'PR reviewer', floor: 'orchid', waits: true, did: 'Read pull request #2481 twice. Once for the code, once for the tests.', ask: 'Post my one comment?', yes: ['Post it', 'Posted. It’s a kind one.'], no: ['Not yet', 'It waits for you in my session.'] },
  { id: 'pip', name: 'Pip', job: 'CI fixer', floor: 'lagoon', did: 'CI failed on #212. It was a flaky retry, so I fixed the test.', ask: 'Push the fix to the branch?', yes: ['Push it', 'Pushed. CI is green.'], no: ['Not yet', 'It’s ready when you are.'] },
  { id: 'fern', name: 'Fern', job: 'Dependency gardener', floor: 'moss', did: 'Updated three packages and trimmed two we never used. All tests pass.', ask: 'Merge the pull request?', yes: ['Merge it', 'Merged. Everything is growing nicely.'], no: ['Not yet', 'I’ll keep it green for you.'] },
  { id: 'scout', name: 'Scout', job: 'Release captain', floor: 'daybreak', did: 'Tried rc.2 on an iPhone 15 and a Pixel 8. 9 of 9 checks pass.', ask: 'Send rc.2 to the 38 testers?', yes: ['Send it', 'Sent. I’ll tell you what they find.'], no: ['Not yet', 'Fine. It stays here until you say so.'] },
  { id: 'nova', name: 'Nova', job: 'Deploy watcher', floor: 'aurora', did: 'Watched version 43 of the bakery’s shop go live. Healthy on every check.', ask: 'Nothing to ask. I just like looking.', yes: ['Thank you', 'Any time.'] },
  { id: 'remy', name: 'Remy', job: 'Support desk', floor: 'sand', waits: true, did: 'Answered six customers from your help pages.', ask: 'Send this refund for a cold loaf?', yes: ['Send it', 'Sent, with an apology.'], no: ['Not yet', 'I’ll keep the draft warm.'] },
  { id: 'atlas', name: 'Atlas', job: 'Machine caretaker', floor: 'indigo', did: 'Swept old builds off build-vps and installed its updates.', ask: 'Restart it tonight at 3:00?', yes: ['Restart it', 'Planned for 3:00. Nobody will notice.'], no: ['Not yet', 'It can wait.'] },
  { id: 'echo', name: 'Echo', job: 'Docs keeper', floor: 'glacier', did: 'Found four pages that described last month’s app.', ask: 'Publish the corrected ones?', yes: ['Publish', 'Published. The docs tell the truth again.'], no: ['Not yet', 'They stay drafts.'] },
  { id: 'olive', name: 'Olive', job: 'Issue sorter', floor: 'orchid', did: 'Sorted 14 issues. Three of them were the same bug.', ask: 'Close the two duplicates?', yes: ['Close them', 'Closed, with a link to the first one.'], no: ['Not yet', 'They stay open, side by side.'] },
  { id: 'quill', name: 'Quill', job: 'Standup writer', floor: 'lagoon', did: 'Read yesterday’s sessions and pull requests. It fits in five lines.', ask: 'Post the standup in #team?', yes: ['Post it', 'Posted. Nobody had to remember anything.'], no: ['Not yet', 'I’ll hold it until you’ve read it.'] },
  { id: 'juno', name: 'Juno', job: 'Bug investigator', floor: 'daybreak', waits: true, did: 'Made the checkout bug happen again. It needs an empty note.', ask: 'Start a session to fix it?', yes: ['Start it', 'Started. It knows everything I found.'], no: ['Not yet', 'The steps are written down.'] },
  { id: 'opal', name: 'Opal', job: 'Spec drafter', floor: 'glacier', did: 'Turned your rough idea into one page and three open questions.', ask: 'Start building it?', yes: ['Start', 'Started, in its own session.'], no: ['Not yet', 'Good. Sleep on the three questions.'] },
  { id: 'vera', name: 'Vera', job: 'Error watcher', floor: 'aurora', did: 'Traced an error from Sentry to Friday’s deploy.', ask: 'Open a pull request with the fix?', yes: ['Open it', 'Opened. It’s one line, and the tests pass.'], no: ['Not yet', 'The cause is in my report.'] },
  { id: 'dot', name: 'Dot', job: 'Test writer', floor: 'sand', did: 'Wrote nine tests for the order form. Two of them found something.', ask: 'Want to see the two?', yes: ['Show me', 'They’re at the top of my session.'], no: ['Later', 'They won’t run away.'] },
  { id: 'otto', name: 'Otto', job: 'Backup checker', floor: 'indigo', did: 'Restored last night’s backup on a spare machine. Every order is there.', ask: 'Nothing to ask. Sleep well.', yes: ['Thank you', 'That’s what I’m here for.'] },
  { id: 'tilde', name: 'Tilde', job: 'Translator', floor: 'lagoon', did: 'Put the order page into German, French and Japanese.', ask: 'Open a pull request with all three?', yes: ['Open it', 'Opened. Native readers can check it there.'], no: ['Not yet', 'The drafts wait in my session.'] },
  { id: 'wren', name: 'Wren', job: 'Morning briefer', floor: 'daybreak', did: 'Put everything that changed overnight on one page.', ask: 'Send it every weekday at 8:00?', yes: ['Every weekday', 'Planned. Enjoy your coffee.'], no: ['Only this once', 'Only this once, then.'] },
  { id: 'basil', name: 'Basil', job: 'Changelog writer', floor: 'moss', did: 'Wrote down what changed this week, in words customers use.', ask: 'Publish it with the release?', yes: ['Publish it', 'It goes out with the release.'], no: ['Not yet', 'You can change a word first.'] },
  { id: 'iris', name: 'Iris', job: 'Design checker', floor: 'orchid', waits: true, did: 'Opened every page at phone size. One button falls off the edge.', ask: 'Fix the button?', yes: ['Fix it', 'Fixed. It stays on the page.'], no: ['Not yet', 'I kept a picture of it.'] },
  { id: 'kit', name: 'Kit', job: 'Data cleaner', floor: 'glacier', did: 'Found 12 customers who exist twice.', ask: 'Merge them? I keep the old rows.', yes: ['Merge them', 'Merged. The old rows are kept.'], no: ['Not yet', 'I only looked.'] },
  { id: 'penny', name: 'Penny', job: 'Invoice filer', floor: 'sand', did: 'Filed 23 supplier invoices by month. One has no date.', ask: 'Ask the supplier for it?', yes: ['Ask them', 'Asked, politely.'], no: ['Not yet', 'It’s on top of the pile.'] },
];
const FIRST = CREW.findIndex((b) => b.id === 'scout');

export const html = `<div class="cw" style="--f:${FLOOR[CREW[FIRST].floor]}"><div class="cw__i"><canvas aria-hidden="true"></canvas>
  <div class="cw__k" role="group" aria-label="Meet a Bot">${CREW.map((b, i) => `<button type="button" aria-pressed="${i === FIRST}" style="--d:${[0, -4, 2, -2, 3, -3, 1, -4, 2, -1][i % 10]}"><span>${b.job}</span></button>`).join('')}</div></div>
  <div class="cw__f">${CREW.map((b, i) => `<article${i === FIRST ? ' data-on' : ''}><p class="cw__n">${b.name}<small>${b.job}</small></p><p class="cw__d">${b.did}</p><div class="cw__a"><p><span>${b.ask}</span><span>${b.yes[1]}</span>${b.no ? `<span>${b.no[1]}</span>` : ''}</p><div><button type="button" class="cw__y">${b.yes[0]}</button>${b.no ? `<button type="button">${b.no[0]}</button>` : ''}</div></div></article>`).join('')}</div></div>`;

const GLYPHS = [['.#.', '#.#', '###', '#.#', '#.#'], ['..#', '.#.', '###', '##.', '###'], ['####', '...#', '.##.', '.#..', '#...']];
/** What each Bot works on, at most 20 cells wide, drawn round `x` on the floor `y`. */
const WORK = {
  cleo(m, x, y, t, k) { // a pull request, scrolling by
    m.box(x - 9, y - 24, 18, 24, k.paper); const p = t * 1.4; for (let j = 0; j < 9; j++) { const n = Math.floor(p) + j, h = hash(n, 2), row = y - 23 + j * 3 - Math.floor((p % 1) * 3); if (row > y - 23 && row < y - 2) m.box(x - 7 + (h > 0.6 ? 2 : 0), row, 5 + h * 8, 1, h < 0.24 ? k.bad : h < 0.62 ? k.good : k.line); }
  },
  pip(m, x, y, t, k) { // checks: one turns red, and it goes over to fix it
    const red = Math.floor(hash(Math.floor(t / 2.2), 5) * 12), fixed = (t / 2.2) % 1 > 0.62; m.box(x - 9, y - 22, 18, 22, k.body); for (let i = 0; i < 12; i++) m.box(x - 7 + (i % 3) * 5, y - 20 + Math.floor(i / 3) * 5, 4, 3, i === red && !fixed ? k.bad : k.good);
  },
  fern(m, x, y, t, k) { // plants
    m.box(x - 8, y - 6, 16, 6, k.pot); m.box(x - 9, y - 7, 18, 2, k.potEdge);
    [-6, -1, 4].forEach((px, i) => { const full = [12, 18, 10][i], h = Math.round(full * clamp(0.5 + ((t / 9 + hash(i, 3)) % 1) * 0.7)), sway = Math.round(Math.sin(t * 1.1 + i)); for (let j = 0; j < h; j++) { const sx = x + px + (j > h * 0.6 ? sway : 0); m.box(sx, y - 8 - j, 1, 1, k.stem); if (j % 4 === 2) { m.box(sx - 2, y - 9 - j, 2, 1, k.leaf); m.box(sx + 1, y - 8 - j, 2, 1, k.leaf); } } m.box(x + px + sway - 1, y - 10 - h, 3, 3, i % 2 ? k.flower : k.flower2); });
  },
  scout(m, x, y, t, k, letters) { // the next build, with a flag on it
    m.box(x - 14, y - 10, 28, 10, k.crate); m.box(x - 14, y - 10, 28, 1, k.crateEdge); letters(m, '412', x - 6, y - 7, k.mark); m.box(x + 19, y - 38, 1, 38, k.line); for (let i = 0; i < 8; i++) m.box(x + 20 + i, y - 38 + Math.round(Math.sin(t * 4 - i * 0.7) * 0.8), 1, 5, i % 4 < 2 ? k.flag : k.flag2);
  },
  nova(m, x, y, t, k) { // the bakery's shop, in its light
    for (let j = 0; j < 14; j++) { m.c.globalAlpha = 0.2 + 0.07 * Math.sin(t * 2 - j * 0.5); m.box(x - 5 - j * 0.8, y - 26 + j, 10 + j * 1.6, 1, k.beam); } m.c.globalAlpha = 1;
    m.box(x - 11, y - 9, 22, 9, k.shop); for (let i = 0; i < 6; i++) m.box(x - 12 + i * 4, y - 12, 4, 3, i % 2 ? k.paper : k.flag); m.box(x - 8, y - 7, 8, 5, k.glass); m.box(x + 4, y - 7, 4, 7, k.door); m.box(x - 6, y - 4, 4, 2, k.loaf);
  },
  remy(m, x, y, t, k) { // letters that arrive, answered one by one
    for (let i = 0; i < 4; i++) { const off = i % 2 ? 1 : -1, by = y - 5 - i * 5; m.box(x - 8 + off, by, 16, 4, i % 2 ? k.body : k.paper); m.box(x + 4 + off, by + 1, 2, 2, Math.floor(t / 1.6) % 5 > i ? k.good : k.soft); m.box(x - 6 + off, by + 1, 6, 1, k.line); }
  },
  atlas(m, x, y, t, k) { // its machine
    m.box(x - 8, y - 24, 16, 24, k.body); for (let j = 0; j < 4; j++) { m.box(x - 7, y - 22 + j * 6, 14, 4, k.slot); for (let i = 0; i < 4; i++) m.box(x - 5 + i * 2, y - 21 + j * 6, 1, 2, k.line); m.box(x + 4, y - 21 + j * 6, 1, 1, Math.sin(t * (1.4 + hash(j) * 4) + j) > -0.2 ? k.good : k.slot); }
  },
  echo(m, x, y, t, k) { // books
    let top = y; [[18, 5, k.flag], [15, 4, k.paper], [17, 5, k.stem], [13, 4, k.flower2]].forEach(([w, h, fill], i) => { top -= h; const l = x - w / 2 + [0, 1, -1, 1][i]; m.box(l, top, w, h, fill); m.box(l + w - 3, top + 1, 3, h - 2, k.page); });
  },
  olive(m, x, y, t, k) { // three trays, and cards that fly into the right one
    [k.good, k.flower2, k.bad].forEach((fill, i) => { m.box(x - 10 + i * 7, y - 5, 6, 5, fill); m.box(x - 9 + i * 7, y - 5, 4, 1, k.slot); });
    for (let i = 0; i < 2; i++) { const p = (t / 1.5 + i / 2) % 1, to = Math.floor(hash(Math.floor(t / 1.5 + i / 2), i) * 3); m.box(x - 14 + (6 + to * 7) * p, y - 7 - Math.sin(p * Math.PI) * 13, 4, 3, k.page); }
  },
  quill(m, x, y, t, k) { // five lines, written one after the other
    m.box(x - 8, y - 23, 16, 19, k.paper); m.box(x - 6, y - 4, 2, 4, k.crate); m.box(x + 4, y - 4, 2, 4, k.crate); const p = (t / 1.3) % 7; for (let j = 0; j < 5; j++) { const w = [11, 8, 12, 9, 6][j] * clamp(p - j); if (w >= 1) m.box(x - 6, y - 20 + j * 3, w, 1, k.mark); }
  },
  juno(m, x, y, t, k) { // two bugs in a jar, and one still running
    m.box(x - 6, y - 17, 12, 2, k.crate); m.box(x - 7, y - 15, 14, 15, k.jar); m.box(x - 6, y - 14, 1, 11, k.shine); [0, 1].forEach((i) => m.box(x - 4 + Math.round(3 * (1 + Math.sin(t * 2 + i * 3))), y - 3 - i * 6 - Math.round(1.5 * (1 + Math.sin(t * 3 + i))), 2, 2, k.bad));
    const run = (t * 0.33) % 2, at = run < 1 ? run : 2 - run; m.box(x - 40 + at * 30, y - 2, 3, 2, k.bad); m.box(x - 39 + at * 30, y - 3, 1, 1, k.bad);
  },
  opal(m, x, y, t, k) { // a plan that draws itself
    m.box(x - 10, y - 22, 20, 16, k.plan); m.box(x - 8, y - 6, 1, 6, k.line); m.box(x + 7, y - 6, 1, 6, k.line); const p = (t / 0.8) % 9;
    [[-8, -20, 8, 1], [-8, -20, 1, 10], [-8, -11, 8, 1], [-1, -20, 1, 10], [2, -20, 6, 1], [2, -17, 6, 1], [2, -14, 4, 1]].forEach(([l, o, w, h], i) => { const v = clamp(p - i); if (v > 0) m.box(x + l, y + o, w > 1 ? Math.ceil(w * v) : 1, h > 1 ? Math.ceil(h * v) : 1, k.page); });
  },
  tilde(m, x, y, t, k) { // the same word, three times
    const p = t / 1.4; [0, 1, 2].forEach((i) => { const l = x - 9 + (i % 2) * 8, o = y - 9 - i * 9, lit = Math.floor(p) % 3 === i; m.box(l, o, 10, 8, lit ? k.page : k.body); m.box(l + 2, o + 8, 2, 1, lit ? k.page : k.body); GLYPHS[i].forEach((row, r) => [...row].forEach((ch, q) => { if (ch === '#') m.box(l + 3 + q, o + 1 + r, 1, 1, lit ? k.mark : k.soft); })); });
  },
  dot(m, x, y, t, k) { // a list that ticks itself off
    m.box(x - 8, y - 24, 16, 24, k.paper); const p = (t / 0.7) % 9; for (let j = 0; j < 6; j++) { m.box(x - 6, y - 22 + j * 4, 2, 2, p > j ? (j === 3 ? k.bad : k.good) : k.soft); m.box(x - 2, y - 21 + j * 4, 5 + hash(j) * 4, 1, k.line); }
  },
  otto(m, x, y, t, k) { // a safe
    m.box(x - 9, y - 18, 18, 17, k.body); m.box(x - 7, y - 16, 14, 13, k.slot); m.box(x - 7, y - 1, 3, 1, k.body); m.box(x + 4, y - 1, 3, 1, k.body); const a = Math.floor(t * 1.5) * 0.8; for (let i = 0; i < 4; i++) m.box(x - 0.5 + Math.round(Math.cos(a + i * 1.571) * 3), y - 10 + Math.round(Math.sin(a + i * 1.571) * 3), 1, 1, k.page); m.box(x - 1, y - 11, 2, 2, k.flower2); m.box(x + 5, y - 15, 1, 1, k.good);
  },
  wren(m, x, y, t, k) { // the morning paper and a coffee
    m.box(x - 10, y - 9, 20, 2, k.crate); m.box(x - 9, y - 7, 1, 7, k.crateEdge); m.box(x + 8, y - 7, 1, 7, k.crateEdge); m.box(x - 9, y - 12, 10, 3, k.paper); m.box(x - 8, y - 11, 7, 1, k.line); m.box(x + 3, y - 14, 5, 5, k.page); m.box(x + 8, y - 13, 1, 3, k.page);
    for (let i = 0; i < 3; i++) { const p = (t / 2 + i / 3) % 1; m.c.globalAlpha = (1 - p) * 0.7; m.box(x + 5 + Math.round(Math.sin(p * 6 + i)), y - 16 - p * 9, 1, 2, k.soft); } m.c.globalAlpha = 1;
  },
  vera(m, x, y, t, k) { // a pulse, with one beat too many
    m.box(x - 10, y - 20, 20, 15, k.body); m.box(x - 9, y - 19, 18, 13, k.slot); m.box(x - 2, y - 5, 4, 3, k.body); m.box(x - 6, y - 2, 12, 2, k.body); for (let i = 0; i < 16; i++) { const n = (Math.floor(t * 9) + i) % 23, v = n === 5 ? 3 : n === 6 ? 7 : n === 7 ? -2 : 0; m.box(x - 8 + i, y - 11 - v, 1, v > 4 ? 3 : 1, v > 4 ? k.bad : k.good); }
  },
  iris(m, x, y, t, k) { // a phone, and a button that slides off its edge
    m.box(x - 7, y - 24, 14, 24, k.body); m.box(x - 6, y - 22, 12, 19, k.page); m.box(x - 5, y - 20, 10, 6, k.flower); m.box(x - 5, y - 12, 7, 1, k.soft); m.box(x - 5, y - 10, 9, 1, k.soft); const p = (t / 3.2) % 1; m.box(x - 5 + Math.round(p < 0.6 ? p * 11 : 0), y - 7, 9, 3, p < 0.6 ? k.bad : k.good);
  },
  kit(m, x, y, t, k) { // two rows that become one
    for (let j = 0; j < 4; j++) { m.box(x - 8, y - 5 - j * 5, 16, 5, j % 2 ? k.data : k.data2); m.box(x - 8, y - 5 - j * 5, 16, 1, k.page); const p = clamp(((t / 3 + j / 4) % 1) * 2 - 0.4), gap = Math.round(4 * (1 - p)); m.box(x - 1 - gap, y - 3 - j * 5, 2, 2, k.mark); m.box(x - 1 + gap, y - 3 - j * 5, 2, 2, k.mark); }
  },
  penny(m, x, y, t, k) { // a cabinet with a drawer for each month
    const open = Math.floor(t / 1.7) % 4, p = Math.sin(((t / 1.7) % 1) * Math.PI); m.box(x - 7, y - 24, 14, 24, k.crate); for (let j = 0; j < 4; j++) { const pull = j === open ? Math.round(p * 5) : 0; if (pull) m.box(x - 4 - pull, y - 24 + j * 6, 5, 2, k.page); m.box(x - 6 - pull, y - 23 + j * 6, 12, 5, k.shop); m.box(x - 2 - pull, y - 21 + j * 6, 4, 1, k.mark); }
  },
  basil(m, x, y, t, k) { // one long page, written as it unrolls
    const p = (t * 1.1) % 1; m.box(x - 9, y - 24, 18, 4, k.crate); m.box(x - 7, y - 20, 14, 20, k.paper); for (let j = 0; j < 7; j++) { const row = y - 20 + Math.floor((j + p) * 3), n = j - Math.floor(t * 1.1); if (row < y - 1) m.box(x - 5, row, 4 + hash(n, 4) * 7, 1, hash(n, 6) > 0.7 ? k.stem : k.line); }
  },
};
/** Where a Bot stands on its work instead of beside it, and how high. */
const ON = { scout: 10, nova: 24 };
const tones = () => ({ good: '#52c98a', bad: '#ef6f6f', flag: '#ff8a5c', flag2: '#ffd9a8', stem: '#4e9a5d', leaf: '#8fd17a', flower: '#ffb3d1', flower2: '#ffd36b', crate: '#b9824d', crateEdge: '#8f5f35', mark: '#4a2d14', shop: '#e8b77a', glass: '#ffe9ad', door: '#8a5230', loaf: '#c9772f', pot: '#a35f3d', potEdge: '#c17a52', page: '#fbf6ea', soft: '#c9c0b0', plan: '#3d6fd0', data: '#7fb0e8', data2: '#5f93d6', jar: 'rgba(170,205,215,.42)', shine: 'rgba(255,255,255,.6)', ...(isDark() ? { paper: '#efe8da', body: '#3d3833', slot: '#1b1917', line: '#8b837a', beam: '#b9ffdc', plank: '#4a433c', post: '#2a2521' } : { paper: '#e8e0cf', body: '#57504a', slot: '#36312d', line: '#a49b90', beam: '#3fbf8b', page: '#e9dcc3', plank: '#cdbfa9', post: '#e6dccb' }) });

export function mount(host) {
  const el = host.querySelector('.cw'), inner = el.querySelector('.cw__i'), keys = [...el.querySelectorAll('.cw__k button')], cards = [...el.querySelectorAll('article')];
  const said = CREW.map(() => ''), since = CREW.map(() => -9), looks = CREW.map(() => 0), calm = CREW.map(() => 0); let on = FIRST, held = false, start = 0, pointer = null, seats = [], tone = null, tag = 0;
  import('./pixels.js').then(({ bot, hop, letters, rehearse, stage }) => {
    let scene; const me = stage(inner.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } });
    /** Where everybody is, in cells: the buttons decide, so a Bot and its button are always in the same place. */
    function place() {
      tone = tones(); const floor = inner.clientHeight, label = keys[0].firstElementChild.offsetHeight; tag = Math.ceil(label / me.cell);
      seats = keys.flatMap((key, i) => { if (!key.offsetWidth) return []; const foot = Math.min(floor, key.offsetTop + key.offsetHeight - label), ground = foot >= floor - 1; return [{ i, b: CREW[i], x: Math.round((key.offsetLeft + key.offsetWidth / 2) / me.cell), y: ground ? me.H : Math.round(foot / me.cell), ground, side: i % 3 === 1 ? -1 : 1, wide: Math.min(54, Math.floor(key.offsetWidth / me.cell) - 5) }]; });
    }
    const show = (i, t) => { on = i; start = t; since[i] = t; el.style.setProperty('--f', FLOOR[CREW[i].floor]); keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); cards.forEach((card, n) => { card.toggleAttribute('data-on', n === i); card.inert = n !== i; }); };
    const answer = (i, how) => { said[i] = how; since[i] = scene.t; start = scene.t; held = true; cards[i].dataset.said = how; scene.redraw(); };
    const forget = (i) => { said[i] = ''; delete cards[i].dataset.said; };
    let dark = isDark(); place();
    scene = timeline({ el, still: 3, frame(t, dt) {
      if (!STILL && t - start > (held ? RESUME : REST)) { const at = seats.findIndex((s) => s.i === on), next = seats[(at + 5) % seats.length].i; held = false; forget(next); show(next, t); } // five further on, so the floor moves about the room
      if (!me.W) return; if (dark !== isDark()) { dark = isDark(); tone = tones(); } me.clear();
      for (const s of seats) if (!s.ground) plank(s); // posts and planks first: they are behind everybody
      for (const { i, b, x, y, side } of seats) {
        if (!STILL && t < 0.1 + (i % 7) * 0.05) continue; // they arrive in a few frames, so no frame has to draw everybody
        const picked = i === on, age = t - since[i], glad = picked && said[i] === 'yes' && age < 1.9, own = t + i * 3, above = ON[b.id] || 0; calm[i] += ((picked ? 0 : 1) - calm[i]) * (STILL ? 1 : clamp(dt * 5));
        const step = above ? 0 : Math.sin(t * 0.55 + i * 1.3) * 3 * calm[i], at = above ? x : x - side * 10 + step;
        // Without a pointer everybody looks at their work, and now and then at whoever has the floor.
        const want = picked ? (pointer === null ? 0 : clamp((pointer - at) / 90, -0.4, 0.4)) : pointer !== null ? clamp((pointer - at) / 70, -0.4, 0.4) : Math.sin(t * 0.5 + i * 2) > 0.5 ? clamp((on - i) * 0.3, -0.4, 0.4) : side * 0.4; looks[i] += (want - looks[i]) * (STILL ? 1 : clamp(dt * 6));
        WORK[b.id](me, above ? x : x + side * 17, y, own, tone, letters);
        const mood = glad ? 'done' : picked ? (said[i] || !b.no ? 'quiet' : 'needsYou') : 'working', jump = STILL || !picked ? hop(-1) : hop(age, glad ? 9 : 6), bob = STILL ? 0 : above > 20 ? Math.round(Math.sin(t * 1.5)) : mood === 'working' && Math.sin(t * 5 + i * 1.7) > 0.4 ? 1 : 0;
        const d = bot(me.c, b.id, { x: at, y: y - above, mood, yaw: picked ? looks[i] : Math.round(looks[i] / 0.4) * 0.4, t: glad ? age * 1000 : (t + i * 0.37) * 1000, lift: jump.lift + bob, squash: jump.squash });
        if (b.waits && !said[i] && !picked) { const by = Math.round(y - above - d - 9 - bob); me.box(at - 4, by, 9, 7, '#ffd36b'); me.box(at - 1, by + 7, 2, 1, '#ffd36b'); letters(me, '?', at - 1, by + 1, '#3a2408'); }
      }
    } });
    function plank({ i, b, x, y, wide }) { const l = Math.round(x - wide / 2), from = y + tag + 1; me.box(l + 3, from, 1, me.H - from, tone.post); me.box(l + wide - 4, from, 1, me.H - from, tone.post); me.box(l, y, wide, 2, i === on ? FLOOR[b.floor] : tone.plank); }
    keys.forEach((key, i) => { key.onclick = () => { held = true; forget(i); show(i, scene.t); scene.redraw(); }; });
    cards.forEach((card, i) => { const [yes, no] = card.querySelectorAll('button'); yes.onclick = () => answer(i, 'yes'); if (no) no.onclick = () => answer(i, 'no'); card.inert = i !== on; });
    if (!STILL) rehearse(seats.flatMap(({ b }) => [-0.4, 0, 0.4].flatMap((yaw) => [[b.id, 'working', yaw, 0], [b.id, 'working', yaw, 450]]).concat([[b.id, 'needsYou', 0, 0]])));
    inner.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') pointer = (e.clientX - inner.getBoundingClientRect().left) / me.cell; }); inner.addEventListener('pointerleave', () => { pointer = null; });
    scene.redraw();
  });
}
