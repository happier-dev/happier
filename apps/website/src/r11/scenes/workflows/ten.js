// Ten ready-made patterns, all of them moving. Press one and it plays large, with what it is good for beside it.
import { STILL, run } from '../scene.js';
import { PLAYS, logos, play } from './patterns.js';

const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const more = (href, label) => `<a class="wf-more" href="${href}">${label}<span aria-hidden="true"> →</span></a>`;
const PATTERNS = [
  { id: 'keep-going', name: 'Keep going until done', line: 'Rounds until a judge says it’s done', text: 'The agent works in rounds. After each one a judge decides whether the goal is met, the work should continue, or it is stuck, so the Run ends on a real outcome instead of the first reply.', pts: ['Start it from the Goal control in a session', 'Each round ends on done, continue or stuck', 'An optional second opinion before it finishes'], link: more('/features/agents', 'Agents') },
  { id: 'converge', name: 'Review & converge', line: 'Reviewers, a Double-check, then Fix', text: 'Reviewers look for problems, a Double-check looks at their findings again if you add one, and you choose what to Fix. Rounds repeat until the changes converge.', pts: ['Several reviewers in one round', 'Add a Double-check before you decide', 'Fix is an explicit choice, never automatic'], link: more('/features/reviews', 'Reviews') },
  { id: 'panel', name: 'Plan with a panel', line: 'Several plans, one synthesis', text: 'Several agents plan the same job on their own and one agent combines the best parts into a single plan for you to judge.', pts: ['Use this plan', 'Run it as a workflow', 'Edit the workflow first'] },
  { id: 'open-pr', name: 'Open a pull request', line: 'A second opinion, your yes, then the PR', text: 'The work gets a second opinion, then the Run waits for you with Continue or Stop before it opens the pull request.', pts: ['A Wait for you step before anything leaves your Machine', 'Stop ends it cleanly', 'The PR links back to the Run'] },
  { id: 'fresh', name: 'Fresh opinions', line: 'Ask several agents, compare the answers', text: 'Ask Claude, Codex, Antigravity or any other agent the same question in fresh conversations, then compare their answers side by side.', pts: ['Start it with Run… in a Session or Discussion', 'Each agent answers without seeing the others', 'Another round asks again with the same participants'] },
  { id: 'parallel', name: 'Parallel implementations', line: 'Three branches, three worktrees, one comparison', text: 'Three agents build the same change on three editable branches, each in its own Git worktree. A read-only comparison then waits for your review.', pts: ['Every attempt keeps its own branch and worktree', 'Worktrees are never deleted for you', 'Pick the winner, or keep parts of each'] },
  { id: 'answer', name: 'Answer + review', line: 'One agent answers, another checks it', text: 'One agent answers and a second agent reviews that answer before it reaches you, so a mistake has a chance to be caught.', pts: ['Pick both agents per Run', 'The review sits beside the answer', 'Save as pattern keeps your pairing'] },
  { id: 'debate', name: 'Debate', line: 'Two agents argue it out', text: 'Two agents take opposing positions and answer each other, then you decide. Another round continues the debate without losing earlier turns.', pts: ['Runs inline in a Discussion with Pause, Resume and Stop', 'Earlier rounds stay visible', 'Save the exchange as a pattern'] },
  { id: 'hunt', name: 'Repository review', line: 'Hunt for problems across a repo', text: 'Agents sweep a whole repository for bugs and risks, not just the latest diff, and bring back findings you can act on.', pts: ['Runs on your Machine and checkout', 'Findings land as a review', 'Pairs with Review & converge'], link: more('/features/reviews', 'Reviews') },
  { id: 'pr-review', name: 'Review a pull request', line: 'Review new pull requests by your rules', text: 'When a matching pull request opens, start a review with the reviewers your rules name. Rules live in .happier/review-rules.json beside your code.', pts: ['Rules decide which reviewers run', 'Versioned with the repository', 'Findings appear in your private Reviews'], link: more('/features/reviews', 'Reviews') },
];
const FIRST = PATTERNS.findIndex((p) => p.id === 'converge'), esc = (s) => s.replace(/&/g, '&amp;');

export const html = `<div class="tn"><div class="tn__s"><canvas class="tn__c" aria-hidden="true"></canvas><div class="tn__w">${PATTERNS.map((p, i) => `<div id="pattern-${p.id}"${i === FIRST ? ' data-on' : ''}><h3>${esc(p.name)}</h3><p>${esc(p.text)}</p><ul>${p.pts.map((x) => `<li>${CHECK}<span>${esc(x)}</span></li>`).join('')}</ul><p class="tn__f">Start from <b>Run…</b> in any Session or Discussion. ${p.link || ''}</p></div>`).join('')}</div></div>
  <div class="tn__t" role="radiogroup" aria-label="Built-in patterns">${PATTERNS.map((p, i) => `<button type="button" role="radio" aria-checked="${i === FIRST}" tabindex="${i === FIRST ? 0 : -1}"><canvas aria-hidden="true"></canvas><b>${esc(p.name)}</b><small>${esc(p.line)}</small><i></i></button>`).join('')}</div>
  <p class="tn__n">Save any good Discussion as a pattern.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.tn'), canvas = el.querySelector('.tn__c'), words = [...el.querySelector('.tn__w').children], tiles = [...el.querySelectorAll('.tn__t button')], minis = tiles.map((b) => b.querySelector('canvas'));
  let now = FIRST, held = false, box, small = [], images, font, tick = 0;
  const pick = (i, focus) => { now = i; tiles.forEach((b, k) => { b.setAttribute('aria-checked', String(k === i)); b.tabIndex = k === i ? 0 : -1; }); words.forEach((w, k) => { w.toggleAttribute('data-on', k === i); w.inert = k !== i; }); if (focus) tiles[i].focus(); if (!STILL) scene.restart(); scene.redraw?.(); };
  const settled = (id) => PLAYS[id].len * 0.8;
  const paint = (t) => minis.forEach((m, i) => { const { c, w, h, dpr } = small[i], { id } = PATTERNS[i], len = PLAYS[id].len; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); play(c, id, STILL ? settled(id) : (t + i * 1.7) % len, { w, h }, true, images, font); });
  const scene = {
    el, canvas, threshold: 0.15, still: 0,
    async layout(w, h, phone, dpr) {
      box = { w, h }; font = getComputedStyle(el).fontFamily; images = await logos();
      small = minis.map((m) => { const r = m.getBoundingClientRect(); m.width = Math.round(r.width * dpr); m.height = Math.round(r.height * dpr); return { c: m.getContext('2d'), w: r.width, h: r.height, dpr }; });
      paint(0);
    },
    frame(c, t, dt) {
      const { id } = PATTERNS[now], { len } = PLAYS[id]; if (!held && !STILL && t > len) { pick((now + 1) % PATTERNS.length); return; }
      const at = t % len, edge = STILL ? 1 : Math.min(1, at / 0.4, (len - at) / 0.4); c.globalAlpha = Math.max(0, edge); play(c, id, STILL ? settled(id) : at, box, false, images, font); c.globalAlpha = 1;
      tiles[now].lastElementChild.style.setProperty('--k', STILL ? 1 : (at / len).toFixed(3));
      // The ten small ones share the frames between them: every other frame is enough for them.
      wall += dt; if (dt && tick++ % 2) paint(wall);
    },
  };
  let wall = 0;
  tiles.forEach((b, i) => { b.onclick = () => { held = true; pick(i); }; b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); held = true; pick((i + d + tiles.length) % tiles.length, true); } }; });
  words.forEach((w, k) => { w.inert = k !== FIRST; });
  return run(scene);
}
