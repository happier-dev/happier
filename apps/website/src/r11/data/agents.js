import { NAMED_AGENTS, REVIEW_ENGINES } from '../agentRoster';
import { NATIVE_HISTORY_AGENT_COUNT } from '../generated/bundled-plugins';
import { facts } from '../scenes/markup.js';
// Agents and subagents: every agent in one conversation, helpers from other makers, terminal and phone, undo, and accounts that take
// over from each other. A live scene opens each chapter (../scenes/agents); the demos, the real screenshots and the facts follow it.
// Hundreds of agents have a page of their own (agent-swarms.js).
//
// Truth sources: coding agents, review engines and Custom ACP from agentRoster.ts;
// permission modes from apps/docs/.../sessions/permissions.mdx (Read-only / Default / Auto /
// YOLO, plus Plan as a session mode); `$` opens skills and `/` slash commands and templates
// (apps/ui/.../useSessionComposerSuggestions.ts); agent switching from sessions/continue-with-another-agent.mdx; attach from
// apps/cli/src/cli/commands/attachHelp.ts ("press Ctrl-] to detach; the session keeps running"); session CLI from
// apps/cli/src/cli/firstClassSessionCommands.ts; Custom ACP launch kinds from packages/protocol/src/acp/catalog/settingsV1.ts
// (command, npm, uv, archive); the ACP Registry, what it checks, installs, updates and removal from agentAddTranslations.ts and
// settingsAgents.detailPage in apps/ui/.../translations; roles from packages/protocol/src/prompts/roles/builtInRolesV1.ts and agents/roles.mdx;
// an agent's own subagents from extending/subagents.mdx; sharing and responsibility from accounts/session-sharing.mdx; handoff from
// sessions/session-handoff.mdx; the approval reviewer from sessions/approval-reviewer.mdx; Session presets from
// sessions/start-a-session.mdx; providers from agents/provider-integrations.mdx. The live scenes are illustrations, not captures.
// Frames: R11's own 2× exports of the session-orchestration-1126 lab (media/agents, 2880×1840 and 780×1688, zero `leeroy`,
// zero `new` badges), r4 real captures, phone chrome from r10/phone.js. Spotlight and card frames are 2× agent-browser exports
// with names scrubbed (no `leeroy`, no Gemini, no `new` badges): app-surfaces abrowse B1 (local-history), walkthrough wt9 T1
// with its checkpoint menu open (checkpoints), notch ntconvo T (its open notch screen, cropped),
// bulk-compose results partial and compose perm, composer-references crpick P1, ideas-1118-picker r3
// many, walkthrough wt5 R1 (review). A crop ends in a gap of the app, so nothing in it is cut in half.
import { row as auiRow, group as auiGroup } from '../engines/aui.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { livePickerHTML, mountLivePicker } from '../engines/live-picker.js';
import { reserveHTML } from '../engines/reserve.js';
import * as add from '../scenes/agents/add.js';
import * as berg from '../scenes/agents/berg.js';
import * as build from '../scenes/agents/build.js';
import * as can from '../scenes/agents/can.js';
import * as cards from '../scenes/agents/cards.js';
import * as constellation from '../scenes/agents/constellation.js';
import * as desk from '../scenes/agents/desk.js';
import * as fold from '../scenes/agents/fold.js';
import * as hang from '../scenes/agents/hang.js';
import * as hooks from '../scenes/agents/hooks.js';
import * as knit from '../scenes/agents/knit.js';
import * as lake from '../scenes/agents/lake.js';
import * as mirror from '../scenes/agents/mirror.js';
import * as pouch from '../scenes/agents/pouch.js';
import * as river from '../scenes/agents/river.js';
import * as ropeway from '../scenes/agents/ropeway.js';
import * as scanner from '../scenes/agents/scanner.js';
import * as scrub from '../scenes/agents/scrub.js';
import * as snap from '../scenes/agents/snap.js';
import * as start from '../scenes/agents/start.js';
import * as tracks from '../scenes/agents/tracks.js';
import * as village from '../scenes/agents/village.js';
import { said } from '../shared/said.js';

const DESK = [2880, 1840], WINDOW = [2880, 1880];
const PHONE = [780, 1688];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CHEV = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const SHIELD = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/></svg>';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ── One thread, any agent: the demo of the comparison pages (/vs/*, why Happier) ────────────────────────────────────────
   A Claude Code session, mid-thread. The Agent chip in the composer opens the picker; choose Codex (or Antigravity, OpenCode)
   and the send button reads "Continue with Codex". Sending draws a transition divider with a recap chip, and the new agent
   answers in the same session: same id, transcript and permissions. "Switch back" resumes Claude's own native session. It
   plays itself while on screen; any press takes over. Styles live in /features/agents (.sw). */
const SW_AGENTS = {
  claude: { name: 'Claude Code', sub: 'Current agent' },
  codex: { name: 'Codex', sub: 'ChatGPT · pool of 3', runs: 'Runs through ChatGPT · pool of 3 · effort High', acct: 'ChatGPT pool, effort High' },
  antigravity: { name: 'Antigravity', sub: 'Google account', runs: 'Runs through your Google account · effort High', acct: 'Google account, effort High' },
  opencode: { name: 'OpenCode', sub: 'OpenRouter', runs: 'Runs through OpenRouter · effort High', acct: 'OpenRouter, effort High' },
};
const SW_ASK = 'Fix the auth redirect loop and run the auth tests.';
const SW_ASK2 = 'Now add a regression test for the loop.';
const swBy = (id) => `<p class="sw__by">${dotMark(id, 14)}<span>${esc(SW_AGENTS[id].name)}</span></p>`;
const swTool = (verb, code, tail = '') => `<p class="sw__tool"><b>${verb}</b><code>${esc(code)}</code>${tail}</p>`;
/** The transcript items each step adds; `to` is the agent picked in the picker. */
const swItems = (n, to) => [
  [
    `<p class="sw__you">${esc(SW_ASK)}</p>`,
    swBy('claude'),
    swTool('Edit', 'src/auth/guard.tsx', '<em><ins>+4</ins> <del>−2</del></em>'),
    swTool('Ran', 'yarn test auth', `<em class="sw__ok">${CHECK}12 passed</em>`),
    '<p class="sw__msg">The guard redirected before the session restored. It now waits for the restore, and the 12 auth tests pass.</p>',
  ],
  [],
  [],
  [
    `<p class="sw__you">${esc(SW_ASK2)}</p>`,
    `<div class="sw__div"><span>${dotMark(to, 14)}Continued this Session from Claude to ${esc(SW_AGENTS[to].name)}</span></div>`,
    `<p class="sw__recap"><b>Recap for ${esc(SW_AGENTS[to].name)}</b>The guard now waits for the session restore; 12 auth tests pass.</p>`,
    swBy(to),
    swTool('Edit', 'src/auth/guard.test.ts', '<em><ins>+22</ins></em>'),
    swTool('Ran', 'yarn test auth', `<em class="sw__ok">${CHECK}13 passed</em>`),
    '<p class="sw__msg">Added a regression test that reloads mid-restore. All 13 auth tests pass.</p>',
  ],
  [
    `<div class="sw__div sw__div--back"><span>${dotMark('claude', 14)}Back to Claude Code · its own session resumed</span></div>`,
    swBy('claude'),
    `<p class="sw__msg">Picked up where I left off. The new test from ${esc(SW_AGENTS[to].name)} covers the loop, so this is ready for review.</p>`,
  ],
][n];
const SW_STATUS = [
  () => 'A Claude Code session, mid-thread. Press the agent chip in the composer to continue with another agent.',
  () => 'The Agent picker lists every agent installed on this machine.',
  (to) => `${SW_AGENTS[to].name} is armed. It brings its own model and account: ${SW_AGENTS[to].runs.replace('Runs through ', '')}.`,
  (to) => `${SW_AGENTS[to].name} continues the same session: same id, transcript and permissions, plus a recap of what Claude did.`,
  () => 'Switched back: Claude Code resumes its own native session, not a copy.',
];

export const switchHTML = () => `<div class="sw" data-sw data-step="0" data-to="codex">
    <div class="tm__top" data-quiet>
      <p class="sw__hint">Press the agent chip, pick an agent and send, or let it play.</p>
      <button type="button" class="ed-bars__replay" data-sw-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate sw__stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="sw__win" aria-label="One Happier session continuing with another agent and switching back (illustration)">
        <div class="sw__bar">
          <span class="sw__who" data-sw-who>${dotMark('claude', 20)}</span>
          <span class="sw__ttl"><b>Auth redirect fix</b><small>acme-web · mac-studio</small></span>
          <span class="sw__ids"><code>sess_8f2c</code><em>${SHIELD}Default</em></span>
        </div>
        <div class="sw__feed" role="log" aria-label="The session transcript"><div class="sw__items" data-sw-feed>${swItems(0, 'codex').join('')}</div></div>
        <div class="sw__compose">
          <div class="sw__pick" data-sw-pick role="menu" aria-label="Continue with another agent" hidden>
            <p>Continue this session with</p>
            ${Object.entries(SW_AGENTS).map(([id, a]) => `<button type="button" role="menuitemradio" aria-checked="${id === 'claude'}" data-sw-opt="${id}"${id === 'claude' ? ' aria-disabled="true"' : ''}>${dotMark(id, 18)}<span><b>${esc(a.name)}</b><small>${esc(a.sub)}</small></span>${id === 'claude' ? `<i>${CHECK}</i>` : ''}</button>`).join('')}
          </div>
          <p class="sw__runs" data-sw-runs style="visibility:hidden" aria-hidden="true"><i></i><span data-sw-runs-t>${esc(SW_AGENTS.codex.runs)}</span></p>
          <div class="sw__row">
            <button type="button" class="sw__agent" data-sw-agent aria-haspopup="menu" aria-expanded="false" aria-label="Agent: Claude Code. Change agent"><span data-sw-chipmark>${dotMark('claude', 16)}</span><span data-sw-chipname>Claude Code</span>${CHEV}</button>
            <span class="sw__ph" data-sw-ph>Reply to Auth redirect fix…</span>
            <button type="button" class="sw__send" data-sw-send hidden>Continue with Codex</button>
            <button type="button" class="sw__back" data-sw-back hidden>Switch back to Claude Code</button>
          </div>
        </div>
      </figure>
      <aside class="sw__keeps" aria-label="What carries over">
        <p class="ts__h">What carries over</p>
        <ul>
          <li data-k="0"><i>${CHECK}</i><span><b>Same session id</b><small>sess_8f2c, one transcript</small></span></li>
          <li data-k="1"><i>${CHECK}</i><span><b>Same permissions</b><small>Default: asks before edits and shell</small></span></li>
          <li data-k="2"><i>${CHECK}</i><span><b>A recap for the new agent</b><small>so it starts with the context</small></span></li>
          <li data-k="3"><i>${CHECK}</i><span><b>Its own model and account</b><small data-sw-acct>${SW_AGENTS.codex.acct}</small></span></li>
          <li data-k="4"><i>${CHECK}</i><span><b>Switch back resumes Claude</b><small>its own native session</small></span></li>
        </ul>
      </aside>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve" tabindex="-1"><span aria-live="polite" data-sw-status>${esc(SW_STATUS[0]())}</span>${reserveHTML(SW_STATUS.flatMap((f) => Object.keys(SW_AGENTS).filter((id) => SW_AGENTS[id].runs).map((id) => esc(f(id)))))}</p></div>
  </div>`;

export function mountSwitch(sec) {
  const root = sec.querySelector('[data-sw]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const feed = q('[data-sw-feed]'), pick = q('[data-sw-pick]'), chip = q('[data-sw-agent]'), send = q('[data-sw-send]'), back = q('[data-sw-back]');
  const runs = q('[data-sw-runs]'), ph = q('[data-sw-ph]'), status = q('[data-sw-status]');
  let step = 0, to = 'codex', auto = 0, press = 0, autoplay = true, visible = false;
  const paint = (el) => paintMarks(el, theme());
  const setMark = (sel, id, size) => { const el = q(sel); el.innerHTML = dotMark(id, size); paint(el); };

  const go = (n, { anim = true, focus = null } = {}) => {
    if (n <= step || n === 0) { feed.innerHTML = ''; for (let k = 0; k <= n; k++) feed.insertAdjacentHTML('beforeend', swItems(k, to).join('')); }
    else for (let k = step + 1; k <= n; k++) {
      const html = swItems(k, to); if (!html.length) continue;
      const tmp = document.createElement('div'); tmp.innerHTML = html.join('');
      [...tmp.children].forEach((el, j) => {
        if (anim && !reduced()) { el.classList.add('is-new'); el.style.transitionDelay = `${j * 120}ms`; requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-new'))); }
        feed.appendChild(el);
      });
    }
    paint(feed);
    step = n; root.dataset.step = String(n); root.dataset.to = to;
    const A = SW_AGENTS[to], live = n === 2 || n === 3 ? to : 'claude';
    pick.hidden = n !== 1; chip.setAttribute('aria-expanded', String(n === 1));
    setMark('[data-sw-chipmark]', live, 16); q('[data-sw-chipname]').textContent = SW_AGENTS[live].name;
    chip.setAttribute('aria-label', `Agent: ${SW_AGENTS[live].name}. Change agent`);
    setMark('[data-sw-who]', n === 3 ? to : 'claude', 20);
    // The account line keeps its place while it is not shown, so the composer never changes height.
    runs.style.visibility = n === 2 || n === 3 ? '' : 'hidden'; runs.setAttribute('aria-hidden', String(!(n === 2 || n === 3))); q('[data-sw-runs-t]').textContent = A.runs;
    send.hidden = n !== 2; send.textContent = `Continue with ${A.name}`;
    back.hidden = n !== 3; ph.hidden = n === 2 || n === 3;
    q('[data-sw-acct]').textContent = A.acct;
    qa('[data-sw-opt]').forEach((b) => { if (b.dataset.swOpt !== 'claude') b.setAttribute('aria-checked', String(n >= 2 && b.dataset.swOpt === to)); });
    qa('[data-k]').forEach((li) => li.toggleAttribute('data-on', n >= 3 && (+li.dataset.k < 4 || n >= 4)));
    status.textContent = SW_STATUS[n](to);
    if (focus) focus.focus();
    tick();
  };

  // The self-playing demo: press the next control, then take the step. Any real press stops it; Replay starts it again.
  const NEXT = [() => chip, () => q('[data-sw-opt="codex"]'), () => send, () => back];
  const WAIT = [450, 1500, 2000, 3800];
  function tick() {
    clearTimeout(auto); clearTimeout(press);
    if (!autoplay || !visible || reduced() || step >= 4) return;
    auto = setTimeout(() => {
      const b = NEXT[step](); b.classList.add('is-press');
      press = setTimeout(() => { b.classList.remove('is-press'); go(step + 1); }, 380);
    }, WAIT[step]);
  }
  const take = () => { autoplay = false; clearTimeout(auto); clearTimeout(press); qa('.is-press').forEach((b) => b.classList.remove('is-press')); };

  chip.addEventListener('click', () => {
    take();
    if (step === 1) go(0, { focus: chip });
    else if (step === 0 || step === 4) { if (step === 4) go(0, { anim: false }); go(1, { focus: q('[data-sw-opt]:not([aria-disabled])') }); }
    else go(1, { focus: q('[data-sw-opt]:not([aria-disabled])') });
  });
  qa('[data-sw-opt]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.swOpt === 'claude') return;
    take(); to = b.dataset.swOpt; go(2, { focus: send });
  }));
  pick.addEventListener('keydown', (e) => {
    const opts = qa('[data-sw-opt]:not([aria-disabled])'), i = opts.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); take(); go(0, { focus: chip }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length].focus(); }
  });
  send.addEventListener('click', () => { take(); go(3, { focus: back }); });
  back.addEventListener('click', () => { take(); go(4, { focus: status.parentElement }); });
  q('[data-sw-replay]').addEventListener('click', () => { autoplay = true; to = 'codex'; go(0, { anim: false }); });
  go(0, { anim: false });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) tick(); else { clearTimeout(auto); clearTimeout(press); } }, { threshold: 0.35 }).observe(q('.sw__stage'));
}

// A session's own menu. Drawn, because the capture cannot be cut without cutting the conversation behind the menu.
const sessionMenuHTML = `<div class="aui aui--sheet" role="img" aria-label="A session’s menu: Fork, Move to another machine, Share with a teammate who can steer, and Run on a teammate’s computer.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Fix settings modal remount</b><small>happier · MacBook Pro</small></div>
    ${auiGroup({ rows: [
      auiRow({ g: 'branch', title: 'Fork…', sub: 'From any turn · native, replay or configure' }),
      auiRow({ g: 'laptop', title: 'Move to another machine…', sub: 'vps-fra · keeps the id, history and worktree' }),
      auiRow({ g: 'send', title: 'Share…', sub: 'Jules can steer · Northstar Studio can view' }),
      auiRow({ g: 'user', title: 'Run on a teammate’s computer…', sub: 'Temporary Computer · they approve the Runner' }),
    ] })}
    ${auiGroup({ rows: [auiRow({ g: 'copy', title: 'Copy resume command', sub: 'happier resume sess_8f2c' })] })}
  </div>
</div>`;

const AGENT_WALL = [
  ['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['cursor', 'Cursor'], ['copilot', 'GitHub Copilot'], ['grok', 'Grok'], ['devin', 'Devin'], ['droid', 'Factory Droid'], ['auggie', 'Auggie'],
  ['qwen', 'Qwen Code'], ['kimi', 'Kimi'], ['kiro', 'Kiro'], ['kilo', 'Kilo'], ['codebuddy', 'CodeBuddy'], ['fx', 'FX'], ['pi', 'Pi'], ['ohMyPi', 'Oh My Pi'], ['muse', 'Muse'],
].map(([mark, label]) => ({ mark, label }));
const REVIEW_WALL = [...[['coderabbit', 'CodeRabbit'], ['deepsec', 'DeepSec'], ['roborev', 'RoboRev'], ['clawpatch', 'Clawpatch']].map(([mark, label]) => ({ mark, label, note: 'review' })), { mark: 'custom-acp', label: 'Custom ACP', note: 'any ACP CLI' }];

export default {
  docs: 'https://docs.happier.dev/agents',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes', 'said'],

  hero: {
    layout: 'center',
    title: 'Every coding agent.<br>One conversation.',
    lede: `Run Claude Code, Codex, Antigravity and ${NAMED_AGENTS.length - 3} other coding agents on your own machines, and dozens more from the public ACP Registry. Change agents mid-thread, let one lead the others, and approve changes from your desk or phone.`,
    scene: constellation.html,
    mount: constellation.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'switch-agent',
      title: 'Change the agent.<br>Keep the thread.',
      lede: 'Pick another agent in the composer, in the middle of a thread, and switch back anytime. Your session ID, transcript and permissions stay intact, so there’s no lock-in.',
      html: `${knit.html}${facts([
        ['One session all the way', 'The same session ID, one transcript and the same permissions, whoever is working in it.'],
        ['A recap for the new agent', 'Codex starts with what Claude Code did, so you don’t explain it twice.'],
        ['Its own model and account', 'Codex runs on your ChatGPT pool, Antigravity on your Google account, OpenCode through OpenRouter, each with its own effort.'],
        ['Switch back anytime', 'Claude Code resumes its own native session, not a copy.'],
      ])}${said('k394switch', { cls: 'said--by' })}`,
      mount: knit.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Bring the sessions you already have',
      items: [
        {
          id: 'bring-sessions',
          flip: false,
          title: 'Started it somewhere else? Bring it along.',
          text: `Continue sessions you started outside Happier, with zero migration. Browse what ${NATIVE_HISTORY_AGENT_COUNT} agents have kept on your machines, open a session directly, or import it in one click.`,
          points: [
            '<strong>Find it fast</strong>: browse and search the sessions of Claude Code, Codex, OpenCode and the others, grouped by project folder.',
            '<strong>Three ways in</strong>: open a session and read along, import a copy, or take over once it has stopped in your terminal.',
            '<strong>From anywhere</strong>: filter across machines and agents, or start a new Happier session from any Resume ID.',
          ],
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'opencode', label: 'OpenCode' }],
          pic: { r11: 'agents/local-history', size: WINDOW, crop: [682, 242, 1514, 1000], alt: 'External sessions on a MacBook Pro: Claude Code sessions grouped by folder, one working, one already in Happier and one imported, with search and machine and agent filters.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'any-agent',
      title: 'Your agent isn’t here?<br>Add it with one&nbsp;press.',
      lede: `Happier comes with ${NAMED_AGENTS.length}. With the public ACP Registry it’s more than 40: goose, Amp, Cline, Mistral Vibe and many others. Or start your own with a&nbsp;command.`,
      html: `${hooks.html}${facts([
        ['An agent like the others', 'It stands in the same picker, with the same thread, permissions and approvals. It can lead a session or lend a hand in one.'],
        ['Your own command', 'Give it a name, a command and its environment, as often as you like: one for work, one for home, one for the version you’re testing.'],
        ['Or ask an agent to do it', 'Say which one you want. An agent checks that the command runs on your computer and saves it for you.'],
        ['Already on board?', 'If Happier ships it, you’re told so, and nothing is added twice. The registry’s version can still stand beside it, with a sign-in of its own.'],
      ])}`,
      mount: hooks.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'add-it',
      title: 'Read what it is.<br>Then let it&nbsp;in.',
      lede: 'You see who makes it, what it downloads and what the registry has checked. Your computers fetch nothing before you say&nbsp;so.',
      html: `${add.html}${facts([
        ['What the registry checks', 'That an agent starts and offers a sign-in. Not what it does: it runs as a program on your computer, with your access. <a href="/features/machines#isolation">Keep it in a sandbox</a>'],
        ['Now, or on first use', 'Let your computers download it straight away, or each one when a session first needs it. One that is off catches up later.'],
        ['Updates are up to you', 'Happier tells you when the registry has a newer version, and never installs it by itself. If an agent is no longer listed, yours keeps working.'],
        ['And out again', 'Remove it once, and it goes from your account and from every computer Happier put it on.'],
      ])}`,
      mount: add.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'helpers',
      title: 'One agent leads.<br>The others lend a hand.',
      lede: 'Delegate a review or a second opinion to a Happier Subagent that uses another Agent or model. It works beside your thread and brings back an answer.',
      html: `${river.html}<p class="ed-more"><a href="/features/agent-swarms">Need hundreds? See Agent swarms <span aria-hidden="true">→</span></a></p>`,
      mount: river.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'subagents-vs-sessions',
      title: 'Codex as a subagent inside Claude&nbsp;Code.',
      lede: 'Or Antigravity, or any other engine. Ask in your thread or press + in Work, and it does one job inside your session and brings back the answer.',
      html: `${pouch.html}${facts([
        ['Its own model and account', 'It runs on this session’s machine with its own engine, model and effort. Ask for a Review, a Plan, a Second opinion, or Delegate the work.'],
        ['Watch it, steer it, stop it', 'Open a run from Work to see its tool calls, or send it a note from the composer’s To: menu. It never goes above this session’s permissions.'],
        ['Several steps from one prompt', 'Plan with Claude Code, build with Codex, let Antigravity and Codex review side by side. Save it as a Workflow if you want it again. <a href="/features/workflows#in-session">More on one-off workflows</a>'],
        ['Or a separate Session', 'It gets a transcript of its own, on its own machine and worktree, and messages you back, marked with who sent it.'],
      ])}`,
      mount: pouch.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'own-helpers',
      title: 'Your agent calls in helpers.<br>You see every&nbsp;one.',
      lede: 'Claude Code, Codex and others start subagents of their own. In Happier they aren’t hidden in the thread: each has its place in Work, with what it was asked and what it’s&nbsp;doing.',
      html: `${berg.html}${facts([
        ['Nothing to set up', 'Your agent starts its own subagents as it always did, on its own account. Happier shows them under the session they belong to.'],
        ['Open one and read along', 'Every helper has its own transcript and its model, if the agent names it. Open it from Work or from the place in the thread where it began.'],
        ['Also after the answer', 'If helpers work on when the main answer is there, you still see them. A question of theirs reaches you, too.'],
        ['A crew you choose yourself?', 'Your agent’s own helpers use its account and its models. For other agents, accounts and computers, <a href="/features/agent-swarms">put together a swarm</a>.'],
      ])}`,
      mount: berg.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'roles',
      title: 'Builder, scout, reviewer.<br>Give your agent a&nbsp;role.',
      lede: 'A role is what you would otherwise explain every time: what to do, what to leave alone, which agent and which model. Choose it at the start or in the middle of a&nbsp;session.',
      html: `${village.html}${facts([
        ['Hands off', 'A role can be kept from changing files. The lead, the scout and the reviewer that come with Happier are, and only you can loosen it.'],
        ['Write your own', 'Change one that is there or begin a new one: its instructions, its agent, model and effort, and whether it runs as a session or in the background.'],
        ['The right one for each job', 'Say once that reviews go to Codex and searches to a small, quick model. Whoever leads hands the work out that way.'],
        ['One for everybody', 'Share a role with your Team or let a preset start with it. <a href="#launch-profiles">Start from a preset</a>'],
      ])}`,
      mount: village.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'parallel',
      title: 'You approve the plan.<br>They build it side by side.',
      lede: 'Give one session the Orchestrator role and a job that splits. The lead hands out the work, and each worker reports back to it.',
      html: `${build.html}${facts([
        ['The order is part of the plan', 'What can start, starts at once. What builds on something else waits for it.'],
        ['Nobody gets in the way', 'Every worker can have <a href="/features/projects#worktrees">a branch and a Git worktree of its own</a>. Or they share one folder: <a href="/features/parallel-agents#choose">you choose</a>.'],
        ['Nothing starts before you say so', 'Ask for changes or reject the plan, and the lead comes back with another.'],
        ['The lead keeps it together', 'Workers ask the lead and report to it. When all are back, it marks the work ready for your review.'],
      ])}`,
      mount: build.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'work-panel-more',
      label: 'The lead and its workers on one screen',
      items: [
        {
          id: 'work-panel',
          wide: true,
          title: 'Everyone’s work, and the one thing they need from you.',
          text: 'One session coordinates the parallel workers, tracks the goal and surfaces only what needs your decision. Watch the workers and steer them live, or answer in place, at your desk or on your phone.',
          points: [
            '<strong>The goal, counted</strong>: the lead keeps track of what is done and what is still open.',
            '<strong>Questions on top</strong>: what waits for you comes first, and you answer it right there.',
            '<strong>Every worker, one press away</strong>: see who is working on what, on which agent, and open any of them.',
          ],
          pic: {
            r11: 'agents/work-W2-top',
            size: DESK,
            crop: [710, 84, 2066, 1308],
            alt: 'Ship Channels v2, a Claude Code lead session, running four worker sessions on Claude Code and Codex. Its Work panel shows the goal at 2 of 4 and one question waiting in Needs you.',
            narrow: { r11: 'agents/work-W2-390', size: PHONE, crop: [0, 200, 780, 1160], alt: 'The Ship Channels v2 Work tab on a phone: the goal at 2 of 4 and one question from the Slack worker, answerable in place.' },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'orchestrate',
      title: 'From a plan to a report, in&nbsp;five&nbsp;steps.',
      lede: 'Orchestrator sessions work the way you would: approve the plan first, let subagents build in parallel, then review the result. For crews inside crews, see <a href="/features/agent-swarms">Agent swarms →</a>',
      html: `${fold.html}${facts([
        ['It waits where you want', 'Set any step to wait for you, and nothing goes on before you say so.'],
        ['Worktrees, or one folder', 'Independent changes get their own Git worktrees, or let workers share a folder.'],
        ['With sessions you already have', 'Make coordinator and Put under organize existing sessions into one work tree. <a href="/use-cases/orchestration">See the orchestration walkthrough</a>'],
      ])}`,
      mount: fold.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'orchestration-setup',
      title: 'Turn a session you already have into the&nbsp;lead.',
      lede: 'Choose <b>Make coordinator</b> on any session, pick Project or Home scope, then <b>Put under</b> the sessions it should run. They keep their machine and transcript.',
      html: `<article id="make-coordinator">${hang.html}${facts([
        ['Routine answers stay with the lead', 'Turn on Answer worker questions, and it replies to what the brief settles. Your decisions still come to you.'],
        ['One tree', 'Open <b>Work</b> to see every worker under its lead, as a list, a board or a map, on desktop and phone.'],
        ['Reuse a Crew', 'Save the lead and everyone under it, and start them together next time. <a href="/features/agent-swarms#crew-shape">See how crews nest</a>.'],
        ['Consult a specialist', 'Ask a specialist for a second opinion, inspect what they used, and save the useful method or role instructions for later.'],
      ])}<p class="ed-more"><a href="/use-cases/orchestration">Follow the orchestration walkthrough →</a></p></article>`,
      mount: hang.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'launch-profiles',
      title: 'Set it up once. Start from it every&nbsp;time.',
      lede: 'A Session preset saves your agent, machine and permissions. One press fills in the composer, and you are ready to send.',
      html: `${start.html}${facts([
        ['Review before you send', 'New Session shows every setting the Session preset filled in. Adjust a Role for one session without changing the saved one.'],
        ['Your agents, your roles', 'Pick a built-in or custom Agent and an eligible, reusable Role right from the composer, on a personal or Team account.'],
        ['Update a role once', 'Apply the change to the workers under a lead in one step.'],
        ['Only the controls you use', 'Show, group or hide them, while essential status stays visible.'],
      ])}`,
      mount: start.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'terminal-mirror',
      title: 'Start in your terminal.<br>Carry on from your phone.',
      lede: 'Run <code>happier claude</code>, <code>happier codex</code>, or attach to a running session with <code>happier attach</code>. Every turn streams live to your phone, and detaching never stops the work.',
      html: mirror.html,
      mount: mirror.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'where-sessions-run',
      title: 'On your desk, in a sandbox or in the&nbsp;cloud.',
      lede: 'Every new session opens the same machine picker. <a href="/features/machines#topology">See every place a session can run →</a>',
      html: `${livePickerHTML()}${facts([
        ['On your computer', 'Run sessions straight on it, or in a Docker container or Lima VM on it.'],
        ['On your own server', 'Hetzner, DigitalOcean or any machine you reach over SSH.'],
        ['In a cloud sandbox', 'It starts when you press Send and is removed when you archive the session.'],
        ['Several agents, one machine', 'Several sessions can share a cloud machine or a sandbox you keep, and work in it at the same time.'],
      ])}`,
      mount: mountLivePicker,
    },

    {
      type: 'custom',
      id: 'maker-clouds',
      title: 'In their maker’s cloud.<br>In your list.',
      lede: 'Start Codex, Cursor, Devin, Factory Droid or Kilo on their maker’s own computers, from your desk or your phone, and go on in the same&nbsp;thread.',
      html: `${lake.html}<div class="lke-f">${facts([
        ['No computer needed', 'Cursor, Devin and Factory Droid start through your Home with the account you connected, even when all your computers are off. Codex and Kilo start through one of yours.'],
        ['The maker reads along', 'It runs there, so its maker can read what you send. If it starts through your Home, your Home can read it too: you’re asked before the first one, and the session says it isn’t end-to-end encrypted.'],
        ['Yours is offered first', 'If one of your own computers can start it, Happier suggests that one. Happier’s copy of the conversation then stays encrypted.'],
        ['One thread, two places', 'Your next message goes to the same agent. Open the session at its maker’s whenever you like, for instance to answer a question it asks there.'],
      ])}</div>`,
      mount: lake.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'how-agents-work',
      title: 'Many machines.<br>Still one thread.',
      lede: 'Delegate sub-tasks to agents on your other machines, steer them while they work, and review every result in the same conversation.',
      html: `${ropeway.html}${facts([
        ['Ask once', 'Your session brings in the right agents by itself. Or have it ask you first: then starting them waits for your Allow on your phone.'],
        ['Steer any of them', 'Choose who gets your next message: the lead, one of its agents or everyone. The others carry on.'],
        ['Another machine?', 'Message a session there, or start one. It works in its own thread, and its reply comes back marked with its sender.'],
        ['One thread to follow', 'The lead reads the results and combines them. Multi-agent coordination for you is one conversation, also on your phone.'],
      ])}`,
      mount: ropeway.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'rewind',
      title: 'Go back to when<br>everything worked.',
      lede: 'Every edit is protected by checkpoints. Drag back through the work, and roll the code back to the turn you liked.',
      html: scrub.html,
      mount: scrub.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'undo-more',
      label: 'Undo as much or as little as you want',
      items: [
        {
          id: 'undo',
          flip: true,
          title: 'Undo a day, a turn or a single line.',
          text: 'Roll back code changes in one click. A checkpoint restores your files cleanly without losing your conversation thread.',
          points: [
            '<strong>Back to any turn</strong>: roll code changes back to any turn’s checkpoint, and the thread stays.',
            '<strong>Try another way</strong>: rewind a Claude turn, roll Codex back to an earlier prompt as an editable draft, or fork from any message.',
            '<strong>Keep the good part</strong>: safely discard a single unwanted hunk while keeping the rest of the edit.',
          ],
          pic: { r11: 'agents/checkpoints', size: WINDOW, crop: [1052, 692, 1434, 778], mcrop: [1116, 922, 768, 540], alt: 'A finished turn that edited 4 files, with its checkpoint menu open: roll back code to this checkpoint, rewind the conversation, fork from this turn, or discard one hunk.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'step-away',
      title: 'Step away.<br>The thread goes on.',
      lede: 'Your agents keep working at an empty desk. You only hear about it when a decision is yours.',
      html: desk.html,
      mount: desk.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'attention-routing',
      title: 'Only the decisions that are&nbsp;yours.',
      lede: 'An optional Approval reviewer handles eligible routine permission prompts. Anything with consequences comes to you.',
      html: `${scanner.html}${facts([
        ['Always yours', 'Pushes, deploys, network calls, credential requests, destructive commands, writes outside the workspace and user questions wait in Needs you: on your desktop notch, in iOS Live Activities and on your phone.'],
        ['It looks, it can’t touch', 'The reviewer has no tools. It reads a redacted copy of the request and answers allow once or escalate, never anything permanent.'],
        ['Off until you turn it on', 'Find Approval reviewer in Settings → Subagents (<a href="/features/actions#approval-reviewer">what it does all day</a>). It stays inside your configured ceiling, every decision is recorded in the transcript, and you can still answer first.'],
        ['One place for what is waiting', 'Follow a session as Important or Quiet. Workers report to their lead once, when they finish, and Cmd-Shift-J jumps to the next session that needs you.'],
      ])}`,
      mount: scanner.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'steer-more',
      label: 'Answer from the notch',
      items: [
        {
          id: 'steer',
          flip: false,
          title: 'Answer from the notch. Stay in&nbsp;flow.',
          text: 'Approve and reply right from your desktop notch. Your macOS notch and iOS Live Activities show the running sessions and pending approvals, wherever you are.',
          points: [
            '<strong>Right there</strong>: approve file edits and commands inline with Allow once, Always allow, or Deny, or send a quick reply.',
            '<strong>Always in sight</strong>: track active sessions and waiting prompts without switching windows.',
            '<strong>Next, please</strong>: jump straight to the next waiting session from anywhere with Cmd-Shift-J.',
          ],
          pic: { r11: 'agents/notch', size: [1328, 1040], crop: [0, 0, 1328, 720], mcrop: [172, 0, 984, 660], alt: 'The desktop notch open over a code editor: Flake hunter needs you to allow a file edit, with Always allow, Deny, Allow once and a reply field.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'rotation',
      title: 'Three accounts.<br>One uninterrupted run.',
      lede: 'Claude Code and Codex pools switch accounts before hitting a usage limit. The request in flight finishes, then the turn continues on the next account without a restart.',
      html: `${tracks.html}${facts([
        ['Automatic', 'The pool moves to the next account that still has quota, early at 15% remaining by default.'],
        ['Expiring first', 'When it changes, it takes the account whose quota resets soonest, so as little as possible is lost. <a href="/features/usage-limits#soonest-first">See what that saves</a>'],
        ['Always in view', 'Live quota gauges in the composer show what’s left.'],
        ['All used up?', 'The session can wait and pick up again at the first reset.'],
      ])}`,
      mount: tracks.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'providers-hub',
      title: 'Use the subscriptions you already&nbsp;have.',
      lede: 'Connect subscriptions, gateways, direct APIs and local models once. Then route any agent session through the one you choose.',
      html: `${cards.html}${facts([
        ['Connected once', 'The Happier Router keeps your keys encrypted and offers each connection to Claude Code, Codex, Antigravity, OpenCode and every other compatible agent.'],
        ['Model and effort per session', 'Pick the exact model for each session, with saved reasoning-effort presets.'],
        ['Nothing resold', 'You pay your provider, on the plan you have. Happier doesn’t resell tokens.'],
        ['Local models too', 'Ollama and LM Studio run on your own machine and show up like any other provider.'],
      ])}`,
      mount: cards.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'session-tools',
      title: 'From first prompt to merged&nbsp;PR.',
      lede: 'What every session brings along, whichever agent is in it: diffs, attachments, bulk actions, permissions and session sharing.',
      items: [
        { id: 'review-changes', label: 'Diffs & PRs', icon: 'review', pic: { r11: 'agents/review', size: WINDOW, crop: [1216, 572, 1590, 1148], alt: 'A walkthrough of a session’s changes: a diff of SettingsSheet.tsx, a Codex finding with Accept, Defer and Reject, and a draft line comment for the agent.' }, title: 'Review diffs, comment on lines, and open PRs.', text: 'Inspect changes by turn or session, leave line comments for your agent to fix, and open pull requests on GitHub, GitLab, Bitbucket, or Azure DevOps.',
          points: [
            'Inspect diffs by turn or across the full session with side-by-side findings',
            'Leave line comments for your agent to fix in place',
            'Create, check out, and link pull requests on GitHub, GitLab, Bitbucket, or Azure DevOps',
          ] },
        { id: 'context-prompts', label: 'Attachments & prompts', icon: 'bookmark', pic: { r11: 'agents/composer-refs', size: WINDOW, crop: [1008, 770, 1432, 1096], mcrop: [1406, 780, 970, 866], alt: 'The composer’s @ picker listing recent sessions, files, a failed workflow run and a pull request, above a message with two attached images.' }, title: 'Attach files, issues, errors, and prompt templates.', text: 'Type @ for files, $ for reusable Skills, and / for saved prompt templates, or drop GitHub issues, Sentry errors, and logs straight into the composer.',
          points: [
            'Type @ for files, recent sessions, or PRs, $ for Skills, and / for saved prompt templates',
            'Drop screenshots, logs, GitHub issues, and Sentry errors directly into the composer',
            'Reuse the same Skills and prompt templates across every installed agent',
          ] },
        { id: 'bulk-compose', label: 'Bulk compose', icon: 'chat', pic: { r11: 'agents/bulk-compose-ok', size: WINDOW, crop: [990, 140, 1596, 1340], alt: 'One message sent to six sessions: two not sent with Retry, one waiting for approval, one restarting, two sent and one skipped, with Retry failed.' }, title: 'Message and update dozens of sessions at once.', text: 'Select multiple sessions across different agents, send one follow-up or switch models and permissions in bulk, and retry any failed row individually.',
          points: [
            'Select dozens of sessions across different agents and machines at once',
            'Send one follow-up or update models and permission modes in a single pass',
            'Track per-row status and retry any failed or skipped session individually',
          ] },
        { id: 'permission-modes', label: 'Permissions', icon: 'lock', pic: { r11: 'agents/perm-modes', size: WINDOW, crop: [1030, 490, 1436, 900], mcrop: [1258, 810, 894, 572], alt: 'The permission mode menu: Default asks before editing files or running commands, Read only, Auto edits without asking, and YOLO runs everything without asking.' }, title: 'Control every tool with permission modes and an AI reviewer.', text: 'Switch between Read-only, Default, Auto, YOLO, and Plan modes, or let an AI approval reviewer handle routine prompts and escalate only risky actions.',
          points: [
            'Switch per session between Read-only, Default, Auto, YOLO, and Plan modes',
            'In Auto, Codex’s own reviewer looks at risky steps first, and you are asked when it can’t. In Read-only and Plan, writing is refused without a question',
            'Let an AI approval reviewer clear routine prompts while escalating risky actions',
            'Keep subagents strictly within their lead session’s permission ceiling',
          ] },
        { id: 'fork-move-share', label: 'Fork, move & share', icon: 'branch', pic: { html: sessionMenuHTML, ar: 1.12, w: 480 }, title: 'Fork turns, move across machines, or share live.', text: 'Fork any conversation to test a second approach, move a live session to your VPS, share with Can view or Can steer, or run one session on a teammate\'s Temporary Computer.',
          points: [
            'Fork from any turn to explore an alternate approach without touching the original thread',
            'Move a live session onto another machine or VPS without losing its transcript',
            'Share live with Can view or Can steer, or run one session on a teammate’s Temporary Computer',
          ] },
      ],
    },

    {
      type: 'custom',
      id: 'capture-more',
      title: 'Don’t describe it.<br>Show&nbsp;it.',
      lede: 'Press Shift-Cmd-2 to capture a window, mark it up and send it. Your agent gets the visual context straight in the active session.',
      html: `<article id="capture">${snap.html}</article>${facts([
        ['Any window or region', 'Capture it with Shift-Cmd-2, and blur secrets and sensitive details before sending.'],
        ['Point at the bug', 'Draw numbered arrows, boxes and notes directly onto it.'],
        ['When it moves', 'Record a clip with keyframes and drop it straight into your session.'],
      ])}`,
      mount: snap.mount,
      bleed: true,
    },

    {
      type: 'ecosystem',
      id: 'agents-wall',
      title: 'The one you use is here.',
      lede: 'All of them run in the same app, with the same thread, the same controls and your own sign-in. <a href="#any-agent">Dozens more are one press away</a>.',
      groups: [
        { label: `${NAMED_AGENTS.length} coding agents`, items: AGENT_WALL },
        { label: `${REVIEW_ENGINES.length} review engines, and any ACP-compatible CLI`, items: REVIEW_WALL },
      ],
    },

    {
      type: 'custom',
      id: 'which-agent',
      title: 'Which agent can do&nbsp;what.',
      lede: 'They differ, and Happier shows you what the one you picked can do. No tick isn’t always a no: your message then waits for the next turn, and a fork starts from a replay of the conversation.',
      html: `${can.html}<p class="can__n">All ${NAMED_AGENTS.length} can lead a session of their own or lend a hand in somebody else’s. Some need a recent version of the agent.</p>`,
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything Happier gives your coding&nbsp;agents.',
      items: [
        // Run
        { icon: 'agent', href: '#agents-wall', title: `${NAMED_AGENTS.length} coding agents, 40+ with the ACP Registry`, text: 'Claude Code, Codex, Antigravity, OpenCode, Cursor, Copilot and more, plus any ACP CLI of your own, on your own machines.' },
        { icon: 'devices', href: '#add-it', title: 'Installed on all your computers', text: 'Add an agent once. Each computer downloads it, checks it and says when it’s ready.' },
        { icon: 'cloud', href: '#where-sessions-run', title: 'Local machines, local sandboxes, or the cloud', text: 'Run sessions on your laptop, inside local Docker/Lima sandboxes, on cloud VPSs, or in on-demand cloud sandboxes.' },
        { icon: 'sessions', href: '#switch-agent', title: 'Switch agents mid-thread', text: 'Hand the next step to another agent and switch back, in the same session.' },
        { icon: 'folder', href: '#bring-sessions', title: 'Bring your existing sessions', text: `Open or import the sessions you started elsewhere, from ${NATIVE_HISTORY_AGENT_COUNT} agents.` },
        { icon: 'terminal', href: '#terminal-mirror', title: 'Start in the terminal, steer from your phone', text: 'Run happier claude or happier codex, or attach to a running session.' },
        // Delegate
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Agent swarms', text: 'One lead with crews below it, across agents, accounts and computers, and one report back.' },
        { icon: 'branch', href: '#subagents-vs-sessions', title: 'Cross-engine subagents', text: 'Claude Code runs a Codex, Antigravity or OpenCode subagent inside the same session.' },
        { icon: 'subagents', href: '#own-helpers', title: 'Your agent’s own subagents', text: 'See each one with its job, its transcript and what it’s doing.' },
        { icon: 'person', href: '#roles', title: 'Roles', text: 'Builder, Scout, Reviewer, Orchestrator or your own: instructions, an agent and a model, used again.' },
        { icon: 'terminal', href: '/features/plugins#code-mode', title: 'Code Mode', text: 'Your agent chains MCP tools and Happier Actions in one script instead of many round-trips.' },
        { icon: 'machines', href: '/features/remote-workspaces#worker-pool', title: 'Workspace sync & remote command pools', text: 'Sync your repo across machines and offload heavy tests, typechecks, builds, and searches to a pool of worker machines.' },
        { icon: 'plan', href: '#orchestrate', title: 'Approve the plan first', text: 'Nothing runs until you approve the task list.' },
        { icon: 'chat', href: '#session-tools', title: 'Message many sessions at once', text: 'Send one follow-up to dozens of sessions and retry any that failed.' },
        { icon: 'target', href: '/features/sessions#side-questions', title: 'Side questions with /btw', text: 'Ask about the work while the agent keeps going; the answer stays out of the main chat.' },
        // Context
        { icon: 'capture', href: '#capture', title: 'Capture and annotate your screen', text: 'Mark up a window and send it straight to the agent.' },
        { icon: 'bookmark', href: '#session-tools', title: 'Attach files, Skills and templates', text: 'Type @, $ or / in the composer to add exactly the context you need.' },
        { icon: 'server', href: '/features/plugins#configure-once', title: 'MCP servers and Skills, set up once', text: 'Set up MCP tools once. Choose where they run, which compatible sessions get them, and what each tool may do.' },
        // Control
        { icon: 'lock', href: '#session-tools', title: 'Permission modes', text: 'Choose how much an agent may do without asking you.' },
        { icon: 'clock', href: '#undo', title: 'Checkpoints and rollback', text: 'Undo code changes or rewind a turn in one click.' },
        { icon: 'review', href: '#session-tools', title: 'Review diffs and open PRs', text: 'Comment on a line for the agent to fix, then open the pull request.' },
        // Models
        { icon: 'key', href: '#providers-hub', title: 'Model, effort and provider', text: 'Pick the exact model and reasoning effort for each session.' },
        { icon: 'gauge', href: '#rotation', title: 'Switch accounts before a usage limit', text: 'Pooled Claude Code and Codex sessions move to another account with quota left before a limit hits, and the turn keeps going.' },
        // Reach
        { icon: 'bell', href: '#attention-routing', title: 'Notifications when you’re needed', text: 'Hear from an agent only when it finishes, asks or needs approval.' },
        { icon: 'devices', href: '#steer', title: 'Desktop notch and Live Activities', text: 'Approve and reply without switching windows.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'The rest of Happier, one page&nbsp;away.',
      items: [
        { icon: 'review', href: '/features/reviews', title: 'Reviews and second opinions', text: 'Ask for a read-only second opinion, or run CodeRabbit, DeepSec, RoboRev and your own agents in rounds.' },
        { icon: 'workflow', href: '/features/workflows#in-session', title: 'Workflows, saved or one-off', text: 'Save Workflows for schedules and events, or let an agent run one on the fly inside the session.' },
        { icon: 'plan', href: '/features/boards', title: 'Session Widgets and Overview', text: 'Charts, notes and live widgets an agent posts, pinned beside the chat.' },
        { icon: 'key', href: '/features/machines#places', title: 'Temporary computer', text: 'Run one session on a teammate’s computer after they approve it; it stops when the session ends.' },
        { icon: 'agent', href: '/features/bots', title: 'Bots', text: 'Long-running agents that keep working on a queue or a schedule.' },
        { icon: 'issue', href: '/features/issues', title: 'Issues and PRs to agents', text: 'Hand an issue or an error to an agent and get a pull request back.' },
        { icon: 'voice', href: '/features/voice', title: 'Voice and Brief me', text: 'Hold to talk, hear a spoken brief of what changed, answer Needs you aloud.' },
        { icon: 'chat', href: '/features/channels', title: 'Channels', text: 'Talk to your sessions from Slack, Discord, Telegram or email.' },
        { icon: 'team', href: '/features/teams', title: 'Teams and live sharing', text: 'Can view, Can steer or Admin for teammates, and read-only links for anyone.' },
        { icon: 'terminal', href: '/features/terminal', title: 'Embedded terminal', text: 'Tabs and splits beside the chat, including the agent’s own terminal, even on a phone.' },
        { icon: 'browser', href: '/features/browser', title: 'Browser preview', text: 'Watch the agent open and test the page it just built.' },
        { icon: 'devices', href: '/features/computer-use', title: 'Computer use', text: 'Let an agent operate a desktop app while you watch.' },
        { icon: 'file', href: '/features/files', title: 'Files and editor', text: 'Browse, search, edit and blame project files, then fix the one-liner yourself.' },
        { icon: 'gauge', href: '/features/usage-limits', title: 'Usage and cost per session', text: 'Token use, context left and cost per session, project or PR.' },
        { icon: 'search', href: '/features/search', title: 'Search and Find everywhere', text: 'Cmd-K across sessions, messages and files; Cmd-F in transcripts, diffs and terminals.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Open protocol. Local execution. Full CLI&nbsp;control.',
      rows: [
        {
          title: 'happier CLI',
          claim: 'Start, attach, script and install agents from any shell.',
          body: 'Session commands reach any connected machine; agent installs are binary-safe, need no Node or package manager, and wait for your approval.',
          specs: [
            ['Sessions', '<code>spawn</code> · <code>send</code> · <code>history</code> · <code>wait</code> · <code>delegate</code>'],
            ['Attach', '<code>attach &lt;id&gt;</code> · <code>resume &lt;id&gt;</code> · <code>Ctrl-]</code> detaches'],
            ['Launch', '<code>--launch-profile</code> · <code>--reasoning-effort</code>'],
            ['Agents', '<code>agents list</code> · <code>install</code> · <code>update</code> · <code>probe</code>'],
          ],
          code: {
            title: 'happier · sessions and agents',
            copy: 'happier attach',
            html: `<span class="c-sun">happier</span> spawn --title "Auth fix" --prompt "…"
<span class="c-sun">happier</span> attach 8f2c   <span class="c-dim"># Ctrl-] detaches</span>
<span class="c-sun">happier</span> resume sess_8f2c
<span class="c-sun">happier</span> delegate 8f2c "review" --agent codex
<span class="c-sun">happier</span> agents install codex --dry-run
<span class="c-dim"># installs and removals wait for approval</span>`,
          },
          cap: 'The happier CLI: start, attach, delegate and install from any shell.',
        },
        {
          title: 'Custom ACP, MCP and Actions',
          claim: 'Custom ACP adds any agent; one Action contract drives the app, agents and CLI.',
          body: 'Define a Custom ACP agent once, even several profiles of one binary, installed on first use. Choose a configured compatible Custom ACP Agent or supported native login on the selected Machine; admission is per Agent and login. Editors can drive Happier as an MCP server, and subagents and roles start through the same Actions.',
          specs: [
            ['Launch', '<code>command</code> · <code>npm</code> · <code>uv</code> · <code>archive</code>'],
            ['Registry', '<code>agents.acp.backends.installFromRegistry</code>'],
            ['Per agent', 'Models, modes and env per definition'],
            ['MCP server', '<code>happier mcp serve</code>'],
            ['Delegate', '<code>subagents.delegate.start</code>'],
          ],
          code: {
            title: 'happier · ACP, MCP and Actions',
            html: `<span class="c-sun">happier</span> mcp serve --session sess_8f2c

<span class="c-sun">happier</span> actions invoke subagents.delegate.start \\
  --input-json '{"backend":"codex","intent":"review"}'

<span class="c-sun">happier</span> actions invoke session.role.set \\
  --input-json '{"sessionId":"sess_auth","roleId":"orchestrator"}'`,
          },
          cap: 'The same Actions the app uses, callable from agents, editors and the CLI.',
        },
        {
          title: 'Local execution and end-to-end encryption',
          claim: 'Agents run on your hardware; your Home relays only encrypted traffic.',
          body: 'Transcripts, diffs, plans and stored credentials sync end-to-end encrypted to your devices. The Processes view shows what Happier started on each machine.',
          specs: [
            ['Runs on', 'macOS, Linux, Windows, containers, sandboxes'],
            ['Encrypted', 'Transcripts, diffs, plans, credentials'],
            ['Ceiling', 'Subagents inherit the lead’s limits'],
            ['Depth', 'Agent-started work capped (default 4)'],
            ['Processes', 'See and stop what Happier started'],
          ],
          code: {
            title: 'Trust boundary · where each part lives',
            html: `<span class="c-sun">machine</span>    agent CLIs, repos, worktrees
<span class="c-sun">accounts</span>   your sign-ins and API keys
<span class="c-sun">devices</span>    decrypt transcripts and diffs
<span class="c-sun">Home</span>       relays ciphertext only

<span class="c-sun">subagent</span>   ≤ its lead’s permissions
<span class="c-sun">Default</span>    asks before edits and shell`,
          },
          cap: 'Agents execute where your code lives; the server only relays end-to-end encrypted traffic.',
        },
        {
          title: 'Model and provider routing',
          claim: 'Subscriptions, API keys, pools or your own model providers.',
          body: 'Choose per agent which account or pool signs in; pair compatible agents with OpenRouter, Ollama, LM Studio or a gateway.',
          specs: [
            ['Accounts', 'Claude, ChatGPT, Google subscriptions and keys'],
            ['Pools', 'Automatic switch, Expiring first'],
            ['Providers', 'OpenRouter, DeepSeek, Ollama, LM Studio, MiniMax, Z.AI, CLIProxyAPI'],
            ['Gateways', 'Vercel AI Gateway, Cloudflare AI Gateway'],
            ['Home', 'Happier Cloud or self-hosted'],
          ],
          pic: { lab: 'providers/crProv-home', size: [2880, 2600], crop: [1320, 226, 1390, 712], alt: 'Your providers: OpenRouter with 14 models, DeepSeek, an internal gateway, and Ollama on mac-studio with 6 models.' },
          cap: 'Model providers you connect once and use across compatible agents.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about agents',
      items: [
        ['Which coding agents work with Happier?', `Happier bundles ${NAMED_AGENTS.length} coding agents: Claude Code, Codex, Antigravity, OpenCode, Cursor CLI, GitHub Copilot, Grok, Devin, Factory Droid, Auggie, Qwen Code, Kimi, Kiro, Kilo, CodeBuddy, FX, Pi, Oh My Pi and Muse among them, plus ${REVIEW_ENGINES.length} review engines: CodeRabbit, DeepSec, RoboRev and Clawpatch. Dozens more, such as goose, Amp, Cline and Mistral Vibe, are one press away in the public ACP Registry, and Custom ACP adds any other ACP-compatible CLI. <a href="#any-agent">How to add one</a>.`],
        ['Is an agent from the ACP Registry safe?', 'The registry checks that it starts and offers a sign-in, not what it does. It runs as a program on your computer with your access, like any other command-line tool, so add the ones you trust. Where the registry publishes a checksum, every download is checked against it. Nothing is downloaded before you add an agent, and nothing runs before you start a session with it. For more distance, <a href="/features/machines#isolation">run it in a sandbox</a>.'],
        ['Do I see the subagents my agent starts by itself?', 'Yes. Subagents of Claude Code, Codex and others appear in Work under their session, each with its job, its own transcript and, if the agent names it, its model. How far you can steer one depends on the agent; you can always read along.'],
        ['Can I run vendor cloud agents like Codex Cloud, Cursor Cloud, Devin or Droid?', 'Yes. Pick an agent environment, start and follow up in the same cloud thread with supported controls, or open the vendor view. Codex and Kilo run through your connected machine, while supported Cursor, Devin and Droid cloud sessions can run through your Home directly, and eligible Grok or Auggie accounts work where supported. Encrypted Accounts are offered an online computer of their own first, or can consent once per connected account to run unencrypted through the Home and vendor. <a href="#maker-clouds">See them in one list</a>.'],
        ['Do I pay Happier for model tokens?', 'No. Happier does not resell tokens or proxy your model requests. Each agent runs on your machine with the subscription, sign-in or API key you already have, or with a provider you connect such as OpenRouter, Ollama or LM Studio.'],
        ['Can I ask the agent something without interrupting it?', 'Yes. Type /btw and your question. The answer appears in a small panel above the composer while the main turn keeps running, and nothing is added to the main chat. With the session’s own agent it forks the conversation, so it knows the work so far; it uses read-only tools by default. Continue it as a side chat or add the answer to your next message. <a href="/features/sessions#side-questions">See side questions</a>.'],
        ['Can I switch from Claude Code to Codex mid-conversation?', 'Yes. Pick another agent in the Agent picker and send your next message. The session keeps its id, transcript and permissions, the new agent gets a recap, and switching back resumes the original agent’s own session.'],
        ['Can I bring my existing Claude Code or Codex sessions?', `Yes, and those of the other agents too: Happier reads the local history of ${NATIVE_HISTORY_AGENT_COUNT}. Open a session directly, import a copy, or start a new Happier session from any Resume ID. With Claude Code, Codex, OpenCode, Pi and Oh My Pi you can also take it over, once it has stopped where it runs. <a href="/features/moving-in">Moving in with your sessions</a>.`],
        ['Can I undo what an agent changed?', 'Yes. Roll code back to a checkpoint, roll a Codex conversation back to an earlier message (it returns as an editable draft), use Claude’s own /checkpoints and /rewind, fork at any message, or discard a single change.'],
        ['Can Claude Code delegate work to Codex or Antigravity?', 'Yes. Open Work in the session and use + to Review, Plan, Delegate or get a Second opinion with a compatible agent on a reachable machine. Open the work row to follow its progress and results.'],
        ['What’s the difference between a subagent and a separate session?', 'A Session is a full conversation of its own that you open and steer, on any of your machines. A Happier Subagent takes one task, with another agent, model or account if you like, and reports its result back; follow it in Agents. Your agent’s own subagents need no setup: they run inside its conversation and show up under it. <a href="/features/agent-swarms">Put them together in a swarm</a>.'],
        ['Can an agent run a whole multi-step job with several agents?', 'Yes. An agent in any session can start a one-off Workflow on the fly: research with Claude Code, implement, then have Codex and Antigravity review side by side and verify the fix. It starts under your usual approval rules, and the results come back to the session. <a href="/features/workflows#in-session">See one-off Workflows</a>.'],
        ['Does it use the MCP servers and skills I already have?', 'Yes. Happier finds the MCP servers and skills already configured for your agents on each machine. Adopt one, choose where it runs and which compatible sessions get it, and set per-tool Off, Ask or Allow.'],
        ['What happens when my Claude or Codex account hits its usage limit?', 'New pools switch accounts automatically before the active account hits its limit, at 15% remaining by default, as long as another account in the pool still has quota. The request in flight finishes, and the next request continues the same turn on that account without a restart. A plain rate limit waits for its reset instead of switching, and if every account runs out, the session can wait for a reset.'],
        ['Will I get notified when an agent needs me?', 'Yes. Happier sends a notification when an agent finishes, asks a question or needs approval, and collects open questions in Needs you. Answer from the iOS, Android, web or desktop app, or inline from the desktop notch.'],
        ['Can an agent run on a teammate’s computer?', 'Yes. Your teammate can join with their own session or crew, share a machine with you, or approve a temporary Runner for one session of yours. When that session ends, the Runner stops with it.'],
        ['Is it safe to let agents spawn subagents?', 'Subagents never exceed their lead’s permission ceiling, anything set to ask first waits for your approval, and you can set how deep they may hand work on. Agents run on your own machines and transcripts are end-to-end encrypted.'],
      ],
    },
  ],

  close: {
    title: 'Bring every coding agent into one&nbsp;workspace.',
    text: `Join the 0.3 alpha list for agent switching, orchestrator sessions and ${NAMED_AGENTS.length} bundled coding agents, plus an invite to #0-3-alpha on Discord.`,
    gaTitle: 'Bring every coding agent into one&nbsp;workspace.',
    gaText: 'Open-source app, running Claude Code, Codex, Antigravity, OpenCode, Cursor, 40+ agents with the ACP Registry and any ACP CLI on machines you control.',
  },
};

