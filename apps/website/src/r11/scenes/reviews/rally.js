// Reviews that run by themselves, as a game of table tennis that never stops. Every turn your agent ends goes over the net, and a fresh reviewer plays
// it back. A risky change goes to a whole row of specialists, each with its own answer. What comes back lands in one list, and two
// lines in it need you. Switch the reviews off and nobody returns the ball.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, ink, lerp, press, run, set } from '../scene.js';
import { who } from './read.js';

const BOT = '<i class="mk"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" d="M5 9.5a7 7 0 0 1 14 0v6.5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM9.2 12.6h.01M14.8 12.6h.01M9.8 16.2c1.3.9 3.1.9 4.4 0"/></svg></i>';
const NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }, PLAYERS = Object.keys(NAME);
/** Turn by turn: what the agent did, who read it, what came back. The third turn repairs what the second one broke. */
const TURNS = [
  { did: 'Faster search', files: 4, by: 'codex', says: 'Nothing wrong' },
  { did: 'Save while you type', files: 3, by: 'antigravity', says: 'The focus jumps after saving', bad: true },
  { did: 'The focus stays put', files: 1, by: 'claude', says: 'Fixed, nothing else' },
  { did: 'Bigger order button', files: 2, by: 'codex', says: 'Nothing wrong' },
];
const PANEL = [
  { mark: who('coderabbit'), name: 'CodeRabbit', says: 'Nothing wrong', hue: '--coderabbit' }, { mark: who('deepsec'), name: 'DeepSec', says: '2 findings', bad: true, hue: '--deepsec' },
  { mark: who('roborev'), name: 'RoboRev', says: '1 of 3 members fails it', bad: true }, { mark: BOT, name: 'PR Reviewer', says: '1 finding', bad: true }, { mark: who('codex'), name: 'Codex', says: 'Hit its rate limit', then: 'Nothing wrong', late: true },
];
/** [what, where it came from, what it needs from you, in your own space] */
const LIST = [
  ['Refund from the orders page', 'After a turn', '1 blocker', 1], ['#2512 Redis session store', 'Pull request', '1 question'], ['Faster search', 'After a turn', '', 1], ['Opening hours for the holidays', 'You started it'],
  ['#2498 Dark checkout', 'Pull request'], ['Save while you type', 'After a turn'], ['Gift cards', 'You started it', '', 1], ['Smaller images', 'After a turn'],
  ['Weekly report by email', 'After a turn'], ['#2503 New icons', 'Pull request'], ['Allergens on every product', 'After a turn', '', 1], ['Bread of the week', 'After a turn'],
];
const SHOW = [['Everything', () => true], ['Needs your decision', (r) => !!r[2]], ['Release week', (r) => !!r[3]]];
const TABS = [
  { id: 'habits', label: 'After every turn', title: 'Every turn, checked as it ends.', text: 'A fresh, read-only reviewer reads the change the moment your coding agent stops, while the session still knows why it wrote it that way.',
    points: ['Starts by itself after every turn that edits files, or after every commit', 'Finds regressions while they are still easy to fix', 'Turn it on for all your presets or for one you choose, or press <b>Review them</b> on a finished turn'] },
  { id: 'panels', label: 'Specialist panels', title: 'Send in the specialists.', text: 'For sign-in, billing, infrastructure or anything else that worries you, add engines that each look for one kind of problem. Every one gives its own answer.',
    points: ['CodeRabbit, DeepSec, RoboRev panels, Bots and fresh read-only agents on one diff', 'You see what each one said, beside a read-only Double-check', 'If one hits a rate limit or a timeout, that gap has a name and its own Retry'] },
  { id: 'inbox', label: 'Needs your decision', title: 'No news is good news.', text: 'Every review, manual or automatic, is in one list you can search. Only blockers and open questions show up under Needs your decision.',
    points: ['Reviews you started, reviews after a turn and pull request reviews, together', 'A clean result stays quiet', 'Sort them into your own private spaces, smart or manual, on every device'] },
];
/** Seconds: one turn, and how long each part plays before the next one takes over. */
const TURN = 3.5, PLAY = [TURN * 4, 9, 9], THERE = 0.95, BACK = 1.75, HOME = 2.7;

const player = (marks, name, note) => `<div class="ry__p"><i class="ry__m">${marks}</i><b>${name}</b><span>${note}</span></div>`;
/** What is written on the table: the change on one half, the answer on the other. */
const chalk = (small, big) => `<p class="ry__w"><span>${small}</span><b>${big}</b></p>`;
const files = (n) => (n === 1 ? '1 file' : `${n} files`);
export const html = `<div class="ry" data-part="0"><div class="ry__k" role="group" aria-label="Reviews that run by themselves">${TABS.map((t, i) => `<button type="button" aria-pressed="${!i}" aria-controls="${t.id}">${t.label}</button>`).join('')}</div>
  <div class="ry__s"><svg class="ry__b" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M4 0H96L100 94H0z"/><path d="M0 94H100V100H0z"/><path d="M4.6 3H95.4L99.1 90H.9z"/><path d="M50 -22V94"/></svg><canvas aria-hidden="true"></canvas>
    <div class="ry__a">${player(who('claude'), 'Claude', 'Your coding agent')}${player(PLAYERS.map(who).join(''), NAME[TURNS[1].by], 'New, read-only')}${chalk(files(TURNS[1].files), TURNS[1].did)}${chalk('The answer', TURNS[1].says)}<p class="ry__c"><button type="button" role="switch" aria-checked="true"><i></i>Review after each turn</button><span class="ed-reserve"><span>Every turn has been read.</span>${reserveHTML(['Every turn has been read.', '88 turns nobody read.'])}</span></p></div>
    <div class="ry__a" data-away>${player(who('claude'), 'Claude', 'Your coding agent')}${chalk('Sign-in, 7 files', 'A new way to sign in')}<ul>${PANEL.map((p) => `<li${p.bad ? ' data-bad' : ''}>${player(p.mark, p.name, p.then || p.says)}${p.late ? '<button type="button">Retry</button>' : ''}</li>`).join('')}</ul><p class="ry__c">${who('claude')}<span>Double-check, read-only: three findings hold up, one doesn’t.</span></p></div>
    <div class="ry__a" data-away><div class="ry__f" role="group" aria-label="Show">${SHOW.map(([name, of], i) => `<button type="button" aria-pressed="${!i}">${name} <span>${LIST.filter(of).length}</span></button>`).join('')}</div><ul class="ry__l">${LIST.map(([what, from, need]) => `<li${need ? ' data-need' : ''}><i></i><b>${what}</b><span>${need || from}</span></li>`).join('')}</ul></div>
  </div>
  <div class="ry__t">${TABS.map((t, i) => `<article id="${t.id}"${i ? ' data-away' : ''}><div><h3>${t.title}</h3><p>${t.text}</p></div><ul class="ed-spot__pts">${t.points.map((p) => `<li>${p}</li>`).join('')}</ul></article>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.ry'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.ry__k button')], parts = [...el.querySelectorAll('.ry__a')], texts = [...el.querySelectorAll('article')];
  const [left, right] = [...parts[0].querySelectorAll('.ry__p')], [did, answer] = [...parts[0].querySelectorAll('.ry__w')], table = el.querySelector('.ry__b'), every = parts[0].querySelector('[role=switch]'), count = parts[0].querySelector('.ry__c > span > span'), fresh = [...right.querySelectorAll('.mk')];
  const team = [...parts[1].querySelectorAll('li')], sender = parts[1].querySelector('.ry__p'), retry = parts[1].querySelector('li button'), check = parts[1].querySelector('.ry__c'), shows = [...parts[2].querySelectorAll('.ry__f button')], rows = [...parts[2].querySelectorAll('li')];
  let part = 0, start = 0, held = false, on = true, served = -1, again = -1, at = {}, H, floor, live, warn, css;
  const write = (p, small, big) => { set(p.firstElementChild, small); set(p.lastElementChild, big); }, note = (p, text) => set(p.lastElementChild, text), away = (list, i) => list.forEach((n, k) => { n.toggleAttribute('data-away', k !== i); n.inert = k !== i; });
  const go = (i) => { part = i; el.dataset.part = i; press(keys, i); away(parts, i); away(texts, i); again = -1; };
  /** Where a player holds the ball. */
  const spot = (p, box) => { const r = p.querySelector('.ry__m').getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top - 14]; };
  /** Over the net and one bounce on the other side. */
  function path(a, b, k) {
    const m = lerp(a[0], b[0], 0.76), up = Math.min(a[1], b[1]) - H * 0.3, arc = (x0, y0, x1, y1, top, u) => [lerp(x0, x1, u), (1 - u) * (1 - u) * y0 + 2 * u * (1 - u) * top + u * u * y1];
    return k < 0.7 ? arc(a[0], a[1], m, floor, up * 1.2 - 20, k / 0.7) : arc(m, floor, b[0], b[1], Math.min(b[1], floor) - H * 0.17, (k - 0.7) / 0.3);
  }
  /** The ball's shadow, while it is over the table. */
  const shade = (c, x, y) => { if (x < at.t0 || x > at.t1) return; const near = clamp(1 - (floor - y) / 190, 0.15); c.globalAlpha = 0.4 * near; c.fillStyle = '#0a1230'; c.beginPath(); c.ellipse(x, floor + 6, 9 + (1 - near) * 9, 3.5, 0, 0, TAU); c.fill(); };
  function ball(c, a, b, k, hue, size = 7) {
    for (let i = 14; i > 0; i--) { const q = k - i * 0.022; if (q <= 0) continue; const [x, y] = path(a, b, q); c.globalAlpha = 0.34 * (1 - i / 15); c.fillStyle = hue; c.beginPath(); c.arc(x, y, size * (1 - i / 22), 0, TAU); c.fill(); }
    const [x, y] = path(a, b, k); shade(c, x, y); c.globalAlpha = 1; c.fillStyle = hue; c.beginPath(); c.arc(x, y, size, 0, TAU); c.fill();
  }
  const rest = (c, [x, y], hue, size = 7) => { c.globalAlpha = 1; c.fillStyle = hue; c.beginPath(); c.arc(x, y, size, 0, TAU); c.fill(); };
  const PLAYS = [
    (c, t) => {
      const n = Math.floor(t / TURN), u = STILL ? HOME + 0.3 : t % TURN, turn = TURNS[(STILL ? 1 : n) % TURNS.length], { l, r } = at, back = on && u > BACK, hue = turn.bad && back ? warn : back ? live : '#fff';
      if (n !== served) { served = n; write(did, files(turn.files), turn.did); fresh.forEach((m, i) => { m.hidden = PLAYERS[i] !== turn.by; }); set(right.querySelector('b'), NAME[turn.by]); }
      const says = !on ? 'Nobody read it' : back ? turn.says : ''; if (says) write(answer, on ? 'The answer' : 'No review', says); answer.style.opacity = !on ? ease((u - THERE) / 0.4) : ease((u - BACK) / 0.35);
      note(right, !on ? 'Not asked' : u > THERE && u < BACK ? 'Reading' : 'New, read-only'); right.dataset.s = !on ? 'off' : u > THERE && u < BACK ? 'busy' : ''; answer.toggleAttribute('data-bad', !on || (back && !!turn.bad));
      if (u < THERE) ball(c, l, r, u / THERE, hue); else if (!on) { const k = (u - THERE) / 0.7; if (k < 1) { const x = lerp(r[0], at.w + 40, k); rest(c, [x, r[1] + 190 * k * k - 60 * k], ink(0.5)); } } else if (u < BACK) rest(c, r, ink(0.95), 6); else if (u < HOME) ball(c, r, l, (u - BACK) / (HOME - BACK), hue); else rest(c, l, hue);
      const unread = n + (u > THERE ? 1 : 0); set(count, on ? 'Every turn has been read.' : `${unread === 1 ? 'One turn' : `${unread} turns`} nobody read.`);
    },
    (c, t) => {
      const u = STILL ? 7 : t, { s, team: spots } = at;
      team.forEach((li, i) => {
        const p = PANEL[i], lag = i * 0.12, reads = 1.3 + lag, says = 2.1 + i * 0.55, hue = p.hue ? css.getPropertyValue(p.hue).trim() : ink(0.9), tired = p.late && (again < 0 || u < again + 1.9), done = u > says;
        note(li.querySelector('.ry__p'), u < reads ? 'Waiting' : !done ? 'Reading' : tired ? (again >= 0 ? 'Reading again' : p.says) : p.then || p.says);
        li.dataset.s = u < reads ? 'wait' : done && tired && again < 0 ? 'gap' : done && p.bad ? 'bad' : done ? 'done' : 'busy';
        if (u > lag && u < reads) ball(c, s, spots[i], (u - lag) / (reads - lag), hue, 6); else if (u >= reads) { rest(c, spots[i], done ? (tired && again < 0 ? ink(0.25) : p.bad ? warn : live) : hue, 6); }
        if (p.late) { retry.style.opacity = done && again < 0 ? 1 : 0; retry.inert = !(done && again < 0); if (!held && !STILL && again < 0 && u > 6) again = u; }
      });
      check.style.opacity = ease((u - 5.4) / 0.5);
    },
    (c, t) => {
      rows.forEach((row, i) => {
        const from = 0.2 + i * 0.28, k = STILL ? 1 : clamp((t - from) / 0.7), here = k >= 1, need = !!LIST[i][2]; row.toggleAttribute('data-in', here);
        if (k > 0 && !here) { const [x, y] = at.rows[i], a = [-30, H * 0.5], u = ease(k); c.globalAlpha = 1; c.fillStyle = need ? warn : live; c.beginPath(); c.arc(lerp(a[0], x, u), lerp(a[1], y, u) - Math.sin(u * Math.PI) * 90, 5, 0, TAU); c.fill(); }
      });
      if (!held && !STILL) { const i = t < 5 ? 0 : 1; if (picked !== i) pick(i); }
    },
  ];
  let picked = 0; const pick = (i) => { picked = i; press(shows, i); rows.forEach((row, k) => row.toggleAttribute('data-off', !SHOW[i][1](LIST[k]))); };
  const scene = { el: canvas.parentElement, canvas, still: 0,
    layout(w, h) {
      H = h; css = getComputedStyle(el); live = css.getPropertyValue('--live').trim(); warn = css.getPropertyValue('--warn').trim(); const box = canvas.getBoundingClientRect(), dot = (row) => { const r = row.firstElementChild.getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2]; };
      at = { w, l: spot(left, box), r: spot(right, box), s: spot(sender, box), team: team.map((li) => spot(li, box)), rows: rows.map(dot) }; const b = table.getBoundingClientRect(); at.t0 = b.left - box.left; at.t1 = at.t0 + b.width; floor = b.top - box.top + b.height * 0.36; served = -1;
    },
    frame(c, t) {
      if (!STILL && !held && t - start > PLAY[part]) { go((part + 1) % 3); start = t; if (part === 2) pick(0); }
      if (!STILL && held && part === 1 && t - start > 12 && again >= 0) { start = t; again = -1; }
      PLAYS[part](c, t - start); c.globalAlpha = 1; scene.now = t;
    } };
  keys.forEach((key, i) => { key.onclick = () => { held = true; go(i); start = scene.now || 0; if (i === 2) pick(0); scene.redraw(); }; });
  every.onclick = () => { held = true; on = !on; every.setAttribute('aria-checked', String(on)); start = scene.now || 0; served = -1; scene.redraw(); };
  retry.onclick = () => { held = true; again = STILL ? 0 : scene.now - start; scene.redraw(); };
  shows.forEach((b, i) => { b.onclick = () => { held = true; pick(i); }; });
  go(Math.max(0, TABS.findIndex((x) => `#${x.id}` === location.hash))); held = part > 0;
  return run(scene);
}
