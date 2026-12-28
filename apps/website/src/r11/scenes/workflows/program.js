// A real workflow, built and run in front of you. On one side the program: every step is a bar as wide as its place, bars split where work
// runs side by side, and the lowest one always runs. On the other side the step at work, with its code, its output or its question. Swap a
// step and the run goes on from there. Below, every night of it as one thin column, from edge to edge.
import { mark } from '../markup.js';
import { STILL, hash, press, run, set } from '../scene.js';
import { sign } from './signs.js';

/** The packages: who updates each one, from and to which version, and how many rounds its tests need. */
const OLD = [['stripe', 'claude', '17.2', '17.4', 1], ['react', 'codex', '18.3', '19.2', 2], ['zod', 'opencode', '3.22', '3.25', 1]], MOST = 3;
const names = (list) => list.map((i) => OLD[i][0]).join(' and ').replace(' and ', list.length > 2 ? ', ' : ' and ');
const CHOICES = { all: 'Ship all three', small: 'Only the small ones', none: 'Not tonight' };
/** What you can change: its key, its name and its two sides. `at` is the step the run goes on from. */
const SWAPS = [
  { key: 'busy', name: 'Tonight', at: 'list', sides: [[true, 'Three are old'], [false, 'Nothing to do']] }, { key: 'code', name: 'Who looks first', at: 'check', sides: [[true, 'Code'], [false, 'An agent']] },
  { key: 'lanes', name: 'The updates', at: 'each', sides: [[true, 'Side by side'], [false, 'One by one']] }, { key: 'ask', name: 'Before it goes live', at: 'ask', sides: [[true, 'Ask me'], [false, 'Go ahead']] }];
const START = { busy: true, code: true, lanes: true, ask: true };
const AUTO = 11, REST = 9; // seconds until the question is answered for you, seconds the end stays

const ships = (s) => (!s.busy ? [] : !s.ask || s.answer === 'all' ? [0, 1, 2] : s.answer === 'none' ? [] : [0, 2]), stays = (s) => (s.busy ? [0, 1, 2].filter((i) => !ships(s).includes(i)) : []);
/** When each round of a package starts and ends, in seconds after the updates begin. */
const rounds = (s, i) => (s.lanes ? [[[0.2, 3]], [[0.2, 2.7], [3, 5.6]], [[0.2, 4.1]]] : [[[0.2, 2]], [[2.2, 3.8], [4, 5.6]], [[5.8, 7.4]]])[i];
const q = (t) => `<i>'${t}'</i>`, value = (t) => `<mark>${t}</mark>`, off = (list) => list.map((l, i) => `<span${l[1] ? ` data-${l[1]}` : ''}>${l[0] || ' '}</span>`).join('');

/** Every step: sign, name, kind, seconds, what it hands on, and what it looks like inside while it runs (`t` seconds in). */
const STEPS = [
  { id: 'start', sign: 'clock', name: 'Every night at 2:00', kind: 'An automation', takes: () => 1.3, out: () => 'starts it', look: () => `<p class="en__big">Every night at 2:00</p><p>The automation says when. Everything below it is the workflow: the same steps, in the same order, every time.</p>` },
  { id: 'list', sign: 'command', name: 'List what is old', kind: 'Command', takes: () => 2.4, out: (s) => (s.busy ? '3 packages' : 'an empty list'), look: (s, t) => `<pre>${off([['<b>$</b> pnpm outdated --json || true'], ...(t < 0.9 ? [] : s.busy ? [['{'], ...OLD.map(([n, , from, to], i) => [`  "${n}": { "current": "${from}", "latest": "${to}" }${i < 2 ? ',' : ''}`]), ['}']] : [['{}']])])}</pre><p>A plain command on your machine. Its output is the next step’s input.</p>` },
  { id: 'check', sign: 'code', name: 'Anything to do?', kind: (s) => (s.code ? 'Code' : 'Agent'), takes: (s) => (s.code ? 4.4 : 3), out: (s) => (s.busy ? 'packages: 3' : 'no_work'), look: (s, t) => (s.code
    ? `<pre>${off([['<u>const</u> old = JSON.parse(steps.list.stdout);', t < 1 && 'on'], ['<u>const</u> packages = Object.keys(old);', t >= 1 && t < 1.8 && 'on'], [''], [`<u>if</u> (packages.length === 0) <u>return</u> { outcome: ${q('no_work')} };`, t >= 1.8 && (t < 2.6 || !s.busy) && 'on'], [`<u>return</u> { outcome: ${q('continue')}, packages };`, t >= 2.6 && s.busy && 'on']])}</pre><pre class="en__ret"${t < 2.6 ? ' data-wait' : ''}>${off([['<b>returned</b>'], [`${s.busy ? `{ outcome: ${q('continue')}, packages: [${OLD.map(([n]) => q(n)).join(', ')}] }` : `{ outcome: ${q('no_work')} }`}`]])}</pre><p>JavaScript you can read, on your machine. No agent is awake.</p>`
    : `<p class="en__ask">${mark('claude')}<span>Read this list. Is anything worth updating? Answer with the names only.</span></p><pre class="en__ret"${t < 1.6 ? ' data-wait' : ''}>${off([[s.busy ? OLD.map(([n]) => n).join(', ') : 'Nothing is old. Nothing to do.']])}</pre><p>That works too. It costs one agent turn every night, also on the nights when nothing is old.</p>`) },
  { id: 'quiet', sign: 'fork', name: 'Nothing? Finish here.', kind: 'If', takes: () => 1.8, out: (s) => (s.busy ? 'go on' : 'finish'), look: (s) => `<p class="en__big">Is ${value('Anything to do?')} ${s.code ? 'no_work' : 'empty'}?</p><ul class="en__two"><li${s.busy ? '' : ' data-on'}><b>Yes</b>Finish quietly. Nobody is woken and nothing is sent.</li><li${s.busy ? ' data-on' : ''}><b>No</b>Go on, and take the three names along.</li></ul>` },
  { id: 'each', sign: 'again', name: 'For every package', kind: 'Repeat', takes: (s) => (s.lanes ? 6 : 7.8), out: () => '3 of 3 passed', look: (s, t) => `<ul class="en__pk">${OLD.map(([n, by, from, to, need], i) => { const r = rounds(s, i), begun = r.filter(([a]) => t >= a).length, ended = r.filter(([, b]) => t >= b).length; return `<li${ended === need ? ' data-ok' : begun ? ' data-on' : ''}>${mark(by)}<b>${n}</b><span>${from} → ${to}</span><em>${!begun ? 'waits' : ended === need ? `passed in round ${need}` : ended === 1 ? 'one test fails, again' : begun > ended ? 'an agent works' : ''}</em><i>${Array.from({ length: MOST }, (_, k) => `<s${k < ended ? (k === need - 1 ? ' data-ok' : ' data-no') : k < begun ? ' data-on' : ''}></s>`).join('')}</i></li>`; }).join('')}</ul><p>One agent for each name on the list, each in its own copy of the code. Repeat until the tests pass, three rounds at most.</p>` },
  { id: 'try', sign: 'flow', name: 'Try the shop', kind: 'Workflow', takes: () => 3.2, out: () => 'passed: true', look: (s, t) => `<ol class="en__in">${['Start a copy of Rye & Co.', 'Buy a loaf as a visitor', 'Compare the totals'].map((n, i) => `<li${t > 0.95 * (i + 1) ? ' data-ok' : t > 0.95 * i ? ' data-on' : ''}>${n}</li>`).join('')}</ol><p>Another workflow as one step. It has its own steps, and gives back one answer.</p>` },
  { id: 'ask', sign: 'you', name: 'Which may go live?', kind: 'Wait for you', takes: () => 0, out: (s) => ({ all: 'all three', small: 'the small ones', none: 'not tonight' }[s.answer] || 'waits for you'), look: (s) => `<p class="en__big">All three pass. Which may go live?</p><p>${value('stripe')} and ${value('zod')} are small. ${value('react')} is a new major version and needed two rounds.</p><p class="en__ch">${Object.entries(CHOICES).map(([k, n]) => `<button type="button" data-a="${k}"${s.answer === k ? ' data-on' : ''}${s.answer ? ' disabled' : ''}>${n}</button>`).join('')}</p><p>Your own choices, on your desk and on your phone. Nothing runs while it waits.</p>` },
  { id: 'task', sign: 'task', name: 'Anything left? Make a Task.', kind: 'If + Action', takes: () => 1.8, skip: (s) => !stays(s).length, out: (s) => `Task: ${stays(s).length === 3 ? 'all three' : names(stays(s))}`, look: (s) => `<p class="en__big">${stays(s).length ? `Update ${stays(s).length === 3 ? 'all three' : names(stays(s))} by hand` : 'Nothing was left out'}</p><p>${stays(s).length ? `Happier creates the Task, with what the agent found out about ${value(names(stays(s)))} attached.` : 'The condition is false, so this step is skipped.'}</p>` },
  { id: 'live', sign: 'live', name: 'Put it live', kind: 'Deploy', takes: () => 3.4, skip: (s) => !ships(s).length, out: (s) => `${ships(s).length} live`, look: (s, t) => `<ul class="en__try"><li data-no><b>Try 1</b>${t < 1.3 ? 'Deploying…' : 'The server didn’t answer'}</li><li${t < 1.7 ? ' data-off' : t < 2.9 ? '' : ' data-ok'}><b>Try 2</b>${t < 2.9 ? 'Deploying…' : 'rye.example.com is live and healthy'}</li><li data-off><b>Try 3</b>Not needed</li></ul><p>${value(names(ships(s)) || 'nothing')} to Production. If it fails, try again, three times at most.</p>` },
  { id: 'tell', sign: 'say', name: 'Tell the team', kind: 'Message', takes: () => 2, out: () => 'sent', look: (s) => `<p class="en__msg"><b>#shop</b>${ships(s).length ? `${value(names(ships(s)))} ${ships(s).length > 1 ? 'are' : 'is'} updated and live.` : 'Nothing went live tonight.'}${stays(s).length ? ` ${value(names(stays(s)))} ${stays(s).length > 1 ? 'wait' : 'waits'} in a Task.` : ''}</p><p>The marked words come from the steps above. They are filled in when the message is sent.</p>` },
  { id: 'always', sign: 'sweep', name: 'Stop the test shop', kind: 'Always', takes: () => 2, out: () => 'cleaned up', look: () => `<pre>${off([['<b>$</b> docker compose down'], ['Container rye-test  Removed']])}</pre><p>The cleanup runs however the workflow ends: finished, failed or stopped by you.</p>` },
];
const at = (id) => STEPS.findIndex((x) => x.id === id), END = STEPS.length, kindOf = (step, s) => (typeof step.kind === 'function' ? step.kind(s) : step.kind);
const row = (step, i) => `<li data-r="${step.id}" data-s="done"${step.id === 'each' ? ' data-lanes' : ''}><button type="button" aria-label="Look inside: ${step.name}"><span>${sign(step.sign)}</span><b>${step.name}</b><small>${kindOf(step, START)}</small><em>${step.out({ ...START, answer: 'small' })}</em></button>${step.id === 'each' ? `<div class="en__l" aria-hidden="true">${OLD.map(([n, by]) => `<span data-k="ok">${mark(by)}<b>${n}</b><small>passed</small></span>`).join('')}</div>` : ''}</li>`;
const inside = (step, s, t) => `<header><span>${sign(step.id === 'check' && !s.code ? 'agent' : step.sign)}</span><b>${step.name}</b><small>${kindOf(step, s)}</small></header>${step.look(s, t)}`;
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SETTLED = { ...START, answer: 'small' };

export const html = `<div class="en"><div class="en__m"><div><ol class="en__p">${STEPS.map(row).join('')}</ol><i class="en__v" aria-hidden="true"></i></div>
  <div class="en__r"><div class="en__s" aria-live="off">${inside(STEPS[2], SETTLED, 99)}</div>
    <div class="en__k">${SWAPS.map((x) => `<div role="group" aria-label="${x.name}"><span>${x.name}</span>${x.sides.map(([, n], i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div>`).join('')}</div>
    <p class="en__e"><b class="tnum">4 agent turns</b><span aria-live="polite">Two updates are live, one waits in a Task.</span><button type="button">Stop this run</button></p></div></div>
  <div class="en__n"><canvas aria-hidden="true"></canvas><p><span>Every column is one night. <b>The short ones woke no agent.</b></span><span><i style="--c:#f0a07c"></i>An agent’s turn</span><span><i style="--c:#ffc35c"></i>A question for you</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.en'), canvas = el.querySelector('canvas'), rows = [...el.querySelectorAll('.en__p > li')], stage = el.querySelector('.en__s'), groups = [...el.querySelectorAll('.en__k > div')].map((g) => [...g.querySelectorAll('button')]), [turnsNode, saysNode, stop] = el.querySelector('.en__e').children, chip = el.querySelector('.en__v'), woke = el.querySelector('.en__n b'), cells = [...rows[at('each')].querySelectorAll('.en__l > span')];
  let s = STILL ? { ...SETTLED } : { ...START, answer: '' }, clock = STILL ? 1e4 : 0, answeredAt = STILL ? 0 : -1, stopped = -1, pinned = STILL ? 2 : -1, starts = [], shown = '', was = 0, W = 0, H = 0, past, drawn = '';
  const skips = (i) => { const x = STEPS[i]; return x.id !== 'always' && ((!s.busy && i > at('quiet')) || (x.id === 'ask' && !s.ask) || (stopped >= 0 && i > stopped) || !!x.skip?.(s)); };
  /** When each step starts, and at the end of the list when the run is over. A question lasts until somebody answers. */
  function plan(from = 0) {
    let t = 0; starts = STEPS.map((x, i) => { const begin = t; if (!skips(i)) t += x.id === 'ask' ? (answeredAt >= 0 ? Math.max(0.1, answeredAt - begin + 0.9) : Infinity) : i === stopped ? Math.max(0.1, stoppedAt - begin) : x.takes(s); return begin; }); starts.push(t);
    if (from) clock = STILL ? 1e4 : starts[from];
  }
  let stoppedAt = 0;
  const again = () => { answeredAt = STILL ? 0 : -1; s.answer = STILL ? 'small' : ''; stopped = -1; if (!STILL) pinned = -1; };
  const nowAt = () => { let i = 0; while (i < END && clock >= starts[i + 1]) i++; return i; };
  const turns = () => (s.code || clock < starts[2] ? 0 : 1) + (skips(4) ? 0 : OLD.reduce((n, _, i) => n + rounds(s, i).filter(([a]) => clock - starts[4] >= a).length, 0));

  const scene = {
    el, canvas, threshold: 0.12, still: 1,
    layout(w, h) { W = w; H = h; drawn = ''; plan(); },
    frame(c, _, dt) {
      const live = starts[END] + REST; clock += dt;
      if (!STILL && s.ask && answeredAt < 0 && s.busy && clock > starts[at('ask')] + AUTO) answer('small');
      if (!STILL && clock > live) { again(); clock = 0; plan(); }
      const now = nowAt(), over = now === END, look = pinned >= 0 ? pinned : now;
      rows.forEach((node, i) => {
        const x = STEPS[i], gone = skips(i), state = over || i < now ? (gone ? 'skip' : 'done') : i === now ? (x.id === 'ask' && !s.answer ? 'you' : 'run') : 'next', [button] = node.children;
        if (node.dataset.s !== state) node.dataset.s = state; node.toggleAttribute('data-off', x.id === 'ask' && !s.ask); node.toggleAttribute('data-look', pinned === i); button.inert = x.id === 'ask' && !s.ask;
        set(button.children[2], kindOf(x, s)); set(button.children[3], state === 'done' ? x.out(s) : state === 'you' ? 'waits for you' : state === 'skip' ? 'skipped' : '');
      });
      // What a step returned travels on to the next one.
      if (now !== was) { if (!STILL && now > was && now < END) hop(rows.findLastIndex((_, i) => i < now && !skips(i)), now); was = now; }
      const into = clock - starts[4]; rows[4].toggleAttribute('data-lanes', s.lanes); cells.forEach((cell, i) => { const r = rounds(s, i), k = rows[4].dataset.s === 'skip' ? '' : r.every(([, b]) => into >= b) ? 'ok' : r.some(([a, b]) => into >= a && into < b) ? 'on' : ''; if (cell.dataset.k !== k) cell.dataset.k = k; const begun = r.filter(([a]) => into >= a).length; set(cell.lastElementChild, k === 'ok' ? 'passed' : k === 'on' ? `round ${begun}` : begun ? 'again' : ''); });
      const html2 = look === END ? ending() : inside(STEPS[look], s, pinned >= 0 && pinned !== now ? 99 : clock - starts[look]);
      if (html2 !== shown) { shown = html2; stage.innerHTML = html2; }
      const n = turns(); set(turnsNode, count(n, 'agent turn')); set(saysNode, over ? endLine() : stopped >= 0 ? 'Stopped. The cleanup still runs.' : now >= at('ask') && s.ask && !s.answer && s.busy ? 'It waits for your answer.' : `Step ${Math.max(1, now)} of ${STEPS.length - 1 - (s.ask ? 0 : 1)}`); stop.inert = over || stopped >= 0 || now === 0;
      nights(c, over ? END : now, n);
    },
  };
  const hop = (from, to) => { if (from < 0) return; chip.textContent = STEPS[from].out(s); const y = (n) => `translateY(${rows[n].offsetTop + 8}px)`; chip.animate([{ transform: y(from), opacity: 1 }, { transform: y(to), opacity: 1, offset: 0.7 }, { transform: y(to), opacity: 0 }], { duration: 760, easing: 'cubic-bezier(.4, 0, .2, 1)' }); };
  const endLine = () => (stopped >= 0 ? 'Stopped by you, and cleaned up.' : !s.busy ? (s.code ? 'Nothing to do. Nobody was woken.' : 'Nothing to do. An agent was woken to say so.') : ['Nothing went live. All three wait in a Task.', '', 'Two updates are live, one waits in a Task.', 'All three updates are live.'][ships(s).length]);
  const ending = () => `<header><span>${sign('finish')}</span><b>The end of the night</b><small>${s.busy ? 'Finished' : 'Skipped'}</small></header><p class="en__big">${endLine()}</p><ul class="en__two"><li data-on><b>${count(turns(), 'agent turn')}</b>${turns() ? 'Agents worked only where the workflow asked for one.' : 'No agent was awake tonight.'}</li><li data-on><b>${s.answer ? 'One question' : 'No question'}</b>${s.answer ? `You said: ${CHOICES[s.answer].toLowerCase()}.` : 'Nobody was disturbed.'}</li></ul><p>${s.busy ? 'History keeps every step, what it read and what it handed on. Press a step to look inside.' : s.code ? 'The code looked, the workflow ended, and History keeps the reason. A quiet night costs 0 agent turns.' : 'Put code first and see what the same night costs.'}</p>`;

  /** One column a night: its height is how many steps ran. Tonight is the last one, and grows while it runs. */
  function nights(c, done, n) {
    const key = `${W}|${s.code}`; if (drawn !== key) {
      drawn = key; past = document.createElement('canvas'); const d = canvas.width / W || 1, p = past.getContext('2d'); past.width = canvas.width; past.height = canvas.height; p.scale(d, d);
      for (let i = 1, x = W - 24 - 11; x > -10; i++, x -= 11) { const busy = hash(i, 4) > 0.8, asked = hash(i, 9) > 0.35; column(p, x, busy ? [0, 0, s.code ? 0 : 1, 0, 1, 1, 1, ...(hash(i, 6) > 0.5 ? [1] : []), 0, ...(asked ? [2] : []), 0, 0, 0] : [0, 0, s.code ? 0 : 1, 0], 0.5); }
    }
    c.drawImage(past, 0, 0, W, H); column(c, W - 24, [...Array(Math.min(done, END))].flatMap((_, i) => (skips(i) ? [] : i === 2 && !s.code ? [1] : i === 4 ? Array(Math.max(1, n - (s.code ? 0 : 1))).fill(1) : STEPS[i].id === 'ask' ? [2] : [0])), 1);
  }
  const column = (c, x, blocks, a) => blocks.forEach((kind, i) => { c.globalAlpha = kind ? Math.min(1, a * 1.7) : a * 0.62; c.fillStyle = ['#c9d2ff', '#f0a07c', '#ffc35c'][kind]; c.fillRect(x, H - 6 - i * 7, 7, 5); });

  const answer = (what) => { s.answer = what; answeredAt = STILL ? 0 : clock; plan(); };
  stage.onclick = (e) => { const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; pinned = -1; if (STILL) pinned = at('tell'); answer(b.dataset.a); scene.redraw(); };
  rows.forEach((node, i) => { node.firstElementChild.onclick = () => { pinned = pinned === i && !STILL ? -1 : i; scene.redraw(); }; });
  SWAPS.forEach((x, g) => groups[g].forEach((b, i) => { b.onclick = () => { again(); s[x.key] = x.sides[i][0]; press(groups[g], i); set(woke, s.code ? 'The short ones woke no agent.' : 'Every single one woke an agent.'); pinned = STILL ? at(x.at) : -1; const from = x.key === 'ask' && s.ask === false ? at('live') : at(x.at); plan(s.busy || from <= at('quiet') ? from : at('list')); scene.redraw(); }; }));
  stop.onclick = () => { stoppedAt = clock; stopped = nowAt(); pinned = -1; plan(); scene.redraw(); };
  plan(); return run(scene);
}
