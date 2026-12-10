import { NAMED_AGENTS, REVIEW_ENGINES } from '../agentRoster';
// Round 11 · Agents v8 (brief: r11/briefs/agents-complete-inventory.md §1 accuracy fixes + §3 upgrade proposal; playbook v5;
// COMPONENT-CATALOG §3 Agents). Centred hero over a clean 0.3 orchestration frame (session-orchestration-1126 W2, no Gemini)
// → the dotted wall (coding agents, review engines, and any ACP CLI) → an 18-row feature index (`gets`, every row a jump
// or a link-out) → "One thread, any agent" (`custom`, a live Agent-picker scene) → R10's living diagram → the terminal + phone
// mirror with a third `happier attach` tab (`custom`) → "Approve the plan first" (`loop`) → model providers into the
// Happier Router on dotted wires (`custom`) → four 50/50 spotlights (bring your sessions, checkpoints, desktop notch, screen
// capture) → MCP servers & Skills with "Found on your machines" (`custom`) → five session tools as one tabbed showcase
// (`tabs`) → account-pool rotation on dot bars → fifteen "everything else" tiles, most of them whole-tile links → a
// four-row technical ledger → thirteen FAQ → dusk. After R10's diagram, "Run Codex or Antigravity as a subagent inside
// Claude Code" (`custom`, #subagents-vs-sessions) plays a two-mode scene: native cross-engine subagents reporting back into
// the lead's thread, or a separate Session on another machine and branch (truth: extending/subagents.mdx,
// extending/happier-tools.mdx: execution runs hosted in the invoking session; session.spawn_new is a separate Session). It
// links to /features/workflows#in-session. Custom section styles are scoped in /features/agents.
// Copy: Locked Copy Sheet v2, r11/copy/agents.md, verbatim. Spotlights and tabs show lab captures only, never code panels.
// Gemini CLI is retired on this page: Antigravity takes its place everywhere.
//
// Truth sources: coding agents, review engines and Custom ACP from agentRoster.ts;
// permission modes from apps/docs/.../sessions/permissions.mdx (Read-only / Default / Auto /
// YOLO, plus Plan as a session mode); `$` opens skills and `/` slash commands and templates
// (apps/ui/.../useSessionComposerSuggestions.ts); agent switching from sessions/continue-with-another-agent.mdx; attach from
// apps/cli/src/cli/commands/attachHelp.ts ("press Ctrl-] to detach; the session keeps running"); session CLI from
// apps/cli/src/cli/firstClassSessionCommands.ts; Custom ACP launch kinds from packages/protocol/src/acp/catalog/settingsV1.ts
// (command, npm, uv, archive); sharing and responsibility from accounts/session-sharing.mdx; handoff from
// sessions/session-handoff.mdx. The terminal mirror and the agent switch are illustrations, not captures.
// Frames: R11's own 2× exports of the session-orchestration-1126 lab (media/agents, 2880×1840 and 780×1688, zero `leeroy`,
// zero `new` badges), r4 real captures, phone chrome from r10/phone.js. Spotlight and card frames are 2× agent-browser exports
// with names scrubbed (no `leeroy`, no Gemini, no `new` badges): app-surfaces abrowse B1 (local-history), walkthrough wt9 T1
// with its checkpoint and session menus open (checkpoints, fork-share), notch ntconvo T (its open notch screen, cropped),
// screen-capture an AN, bulk-compose results partial and compose perm, composer-references crpick P1, ideas-1118-picker r3
// many, walkthrough wt5 R1 (review).
import { icon as auiIcon, mark as auiMark, spin as auiSpin, state as auiState, head as auiHead, you as auiYou, say as auiSay, ok as auiOk, tools as auiTools, digest as auiDigest, composer as auiComposer, pop as auiPop, run as auiRun, tabs as auiTabs, step as auiStep, event as auiEvent, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, seg as auiSeg, field as auiField } from '../engines/aui.js';
import R10_AGENTS from '../engines/diagram/agents.data.js';
import { deviceHTML, screenOf } from '../engines/phone.js';
import { theme } from '../engines/runtime.ts';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { paintMarks } from '../engines/marks-r11.js';
import { pickerOrbitHTML } from '../engines/machine-picker.js';
import { workerPoolHTML, mountWorkerPool } from '../engines/worker-pool.js';
import { toolsHubHTML, mountToolsHub, wireStage, armTabKeys, srcColHTML, TOOLS_HUB_CSS } from '../engines/tools-hub.js';
import { codeModeHTML, mountCodeMode } from '../engines/code-mode.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { reserveHTML } from '../engines/reserve.js';

const DESK = [2880, 1840];
const PHONE = [780, 1688];


const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => { const size = +c.dataset.size; paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 }); });
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CHEV = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const SHIELD = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/></svg>';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ── One thread, any agent (#switch-agent) ──────────────────────────────────────────────────────────────────────────────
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
  const WAIT = [2200, 1500, 2000, 3800];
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

/* ── MCP servers & Skills, configured once (#tools-skills): engines/tools-hub.js, shared with /features/plugins. ──────── */

/* ── Model providers, connected once (#providers-hub) ──────────────────────────────────────────────────────────────────
   The #tools-skills stage and wires (.ts, wireStage, engines/tools-hub.js): four kinds of model provider on the left, the Happier Router in the
   middle, the agents that run through it on the right. Switching kind swaps the providers and sends a pulse down every
   wire. Copy: r11/copy/agents.md §8, verbatim. Providers with a dotted brand mark use it; the rest use a dot icon. */
const PH = {
  subs: { tab: 'Subscriptions', icon: 'team', items: [
    { mark: 'claude', name: 'Claude', meta: 'Personal & team plans' },
    { mark: 'codex', name: 'ChatGPT / Codex', meta: 'Account pools & auto-rotation' },
  ] },
  gateways: { tab: 'Gateways', icon: 'cloud', items: [
    { mark: 'vercel', name: 'Vercel AI Gateway', meta: 'Unified routing & spend visibility' },
    { icon: 'pulse', name: 'OpenRouter', meta: '300+ hosted models, one key' },
    { icon: 'server', name: 'CLIProxyAPI', meta: 'Local proxy & custom endpoints' },
  ] },
  direct: { tab: 'Direct APIs', icon: 'key', items: [
    { icon: 'key', name: 'DeepSeek', meta: 'Direct API' },
    { mark: 'grok', name: 'xAI / Grok', meta: 'Direct API' },
    { icon: 'key', name: 'MiniMax', meta: 'Direct API' },
    { icon: 'key', name: 'Z.AI', meta: 'Direct API' },
    { icon: 'cube', name: 'OpenAI-compatible', meta: 'Any custom base URL' },
  ] },
  local: { tab: 'Local models', icon: 'machines', items: [
    { icon: 'machines', name: 'Ollama', meta: 'Private models on your hardware' },
    { icon: 'devices', name: 'LM Studio', meta: 'Local desktop inference' },
  ] },
};
const PH_AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode']];
const phSourcesHTML = (k) => PH[k].items.map((it, i) => `<li class="ts__item" data-ts-src style="--i:${i}">${it.mark ? dotMark(it.mark, 22) : dotIcon(it.icon, 22)}<span><b>${esc(it.name)}</b><small>${esc(it.meta)}</small></span></li>`).join('');
const providersHTML = () => `${TOOLS_HUB_CSS}<div class="ts ph" data-ph data-tab="subs">
    <div class="ts__top" data-quiet>
      <div class="ed-seg ts__tabs" role="tablist" aria-label="Model providers">
        ${Object.entries(PH).map(([k, T], i) => `<button type="button" role="tab" id="ph-tab-${k}" aria-selected="${i === 0}" aria-controls="ph-panel"${i ? ' tabindex="-1"' : ''} data-ph-tab="${k}">${dotIcon(T.icon, 16)}${esc(T.tab)}</button>`).join('')}
      </div>
    </div>
    <div class="ed-plate ts__stage" id="ph-panel" role="tabpanel" aria-labelledby="ph-tab-subs" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <svg class="ts__wires" aria-hidden="true"></svg>
      ${srcColHTML(Object.keys(PH), 'subs', (k) => `<ul class="ts__list">${phSourcesHTML(k)}</ul>`)}
      <div class="ts__hub">${dotIcon('branch', 34)}<b>Happier Router</b><small><span>Encrypted keys ·</span> <span>Effort presets ·</span> <span>Per-session model</span></small></div>
      <div class="ts__col ts__dst"><ul class="ts__list">${PH_AGENTS.map(([m, name], i) => `<li class="ts__item ts__agent" data-ts-dst style="--i:${i}">${dotMark(m, 22)}<span><b>${name}</b></span></li>`).join('')}</ul></div>
    </div>
  </div>`;

function mountProviders(sec) {
  const root = sec.querySelector('[data-ph]');
  const stage = root.querySelector('.ts__stage'), set = root.querySelector('[data-ts-set]'), list = set.querySelector('.ts__list');
  const tabs = [...root.querySelectorAll('[data-ph-tab]')];
  const { draw, pulse } = wireStage(root);
  let tab = 'subs';
  const select = (k, focus = false) => {
    if (k === tab && !focus) return;
    tab = k;
    tabs.forEach((b) => { const on = b.dataset.phTab === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    stage.setAttribute('aria-labelledby', `ph-tab-${k}`);
    root.dataset.tab = k;
    set.dataset.k = k;
    list.innerHTML = phSourcesHTML(k);
    paintMarks(list, theme()); paintIcons(list);
    requestAnimationFrame(() => { draw(); pulse(); });
  };
  tabs.forEach((b) => b.addEventListener('click', () => select(b.dataset.phTab)));
  armTabKeys(tabs, (b) => select(b.dataset.phTab, true));
}

/* ── Terminal + phone mirror ─────────────────────────────────────────────────────────────────────────────────────────
   One scripted turn plays in the terminal and arrives on the phone step by step. It stops at a permission prompt; the
   phone's "Approve on phone" button (or an automatic tap after a pause while on screen) approves it, and both sides finish
   the turn. The third tab runs it the other way: the session starts on the phone, `happier attach` joins it from a
   terminal, and Ctrl-] detaches while the session keeps running. Reduced motion shows each state at once and never taps
   for you. */
const TOOL = {
  read: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7l5 5-5 5M12 18h7"/></svg>',
};
const CLAUDE_ASK = [['k', '╭ Bash command'], ['k', '│ yarn test auth'], ['k', '│ Do you want to proceed?'], ['k', '╰ ❯ 1. Yes   2. No'], ['d', '  …or answer from Happier on your phone']];
const ENGINES = {
  claude: { name: 'Claude Code', you: '>', dot: '●', ask: CLAUDE_ASK },
  codex: {
    name: 'Codex', you: '›', dot: '•',
    ask: [['k', '▌ Allow command?'], ['k', '▌ $ yarn test auth'], ['k', '▌ [y] Yes   [a] Always   [n] No'], ['d', '  …or answer from Happier on your phone']],
  },
  attach: { name: 'Claude Code', you: '>', dot: '●', ask: CLAUDE_ASK },
};
const ASK = 'Fix the auth redirect loop and run the auth tests.';
const EDIT_STEP = (e, ms) => ({ ms, t: [['a', `${e.dot} Edit src/auth/guard.tsx`], ['r', "  − if (!user) return redirect('/login')"], ['g', '  + await session.restored()'], ['g', "  + if (!session.user) return redirect('/login')"]], ph: { k: 'tool', icon: 'edit', verb: 'Edit', code: 'guard.tsx', diff: ['+4', '−2'] } });
const SAY_STEP = (e, ms) => ({ ms, t: [['', `${e.dot} The guard redirected before the session restored. It now waits for the restore first.`]], ph: { k: 'msg', text: 'The guard redirected before the session restored. It now waits for the restore first.' } });
const RAN_STEP = (e, ms) => ({ ms, t: [['a', `${e.dot} Bash yarn test auth`], ['d', '  ✓ 12 passed · 0 failed · 3.1s']], ph: { k: 'tool', icon: 'run', verb: 'Ran', code: 'yarn test auth', ok: '12 passed' } });
/** The turn: `t` lines for the terminal (`typed` types the first one), `ph` the matching item on the phone, `ms` the pause
    before the step, `dir` which way the sync pulse runs, `say` an optional status line. The step with `gate` waits for
    approval; the `end` step paints `prompt` (or the agent's own prompt) with a cursor and says `endSay`. */
const script = (e, cmd) => [
  { ms: 0, t: [['p', `$ happier ${cmd}`]] },
  { ms: 650, t: [['d', '◆ Happier · session synced to your devices']], ph: { k: 'sys', text: 'Started in your terminal · mac-studio' } },
  { ms: 700, typed: true, t: [['u', `${e.you} ${ASK}`]], ph: { k: 'you', text: ASK } },
  { ms: 800, t: [['a', `${e.dot} Read src/auth/guard.tsx`]], ph: { k: 'tool', icon: 'read', verb: 'Read', code: 'src/auth/guard.tsx' } },
  EDIT_STEP(e, 900),
  SAY_STEP(e, 1000),
  { ms: 900, gate: true, t: e.ask, ph: { k: 'ask', name: e.name, code: 'yarn test auth' } },
  { ms: 0, dir: 'l', t: [['ok', '  ✓ Approved from Happier on iPhone']] },
  RAN_STEP(e, 700),
  { ms: 1000, t: [['', `${e.dot} Done. The redirect loop is fixed and all 12 auth tests pass.`]], ph: { k: 'msg', text: 'Done. The redirect loop is fixed and all 12 auth tests pass.' } },
  { ms: 600, end: true, ph: { k: 'end', text: 'Turn finished · ready for your next message' } },
];
/* The status line's words for each moment; the line reserves the longest of them (engines/reserve.js). */
const TM_SAY = {
  idle: 'Your terminal session, mirrored to your phone as it runs.',
  start: (eng) => (eng === 'attach' ? 'The session is already running from your phone. Watch a terminal attach to it.' : `${ENGINES[eng].name} is working in your terminal. Every step arrives on your phone as it happens.`),
  gate: (e) => `${e.name} is waiting to run yarn test auth. Approve it on the phone and the terminal carries on.`,
  approved: (e) => `Approved on the phone. ${e.name} carries on in your terminal.`,
  done: (e) => `Approved on the phone. ${e.name} finished the turn in your terminal and on your phone.`,
};
const tmSays = () =>
  [TM_SAY.idle, ...Object.keys(ENGINES).flatMap((k) => {
    const e = ENGINES[k];
    const steps = k === 'attach' ? attachScript(e) : script(e, k);
    return [TM_SAY.start(k), TM_SAY.gate(e), TM_SAY.approved(e), TM_SAY.done(e), ...steps.flatMap((st) => [st.say, st.endSay]).filter(Boolean)];
  })].map(esc);
const attachScript = (e) => [
  { ms: 0, t: [['d', '# The session started on your phone.']] },
  { ms: 500, dir: 'l', ph: { k: 'sys', text: 'Started on this phone · runs on mac-studio' }, say: 'You started the session from your phone. It runs on mac-studio.' },
  { ms: 700, dir: 'l', ph: { k: 'you', text: ASK } },
  { ms: 800, dir: 'l', ph: { k: 'tool', icon: 'read', verb: 'Read', code: 'src/auth/guard.tsx' } },
  { ms: 1000, typed: true, t: [['p', '$ happier attach 8f2c']], say: 'At your desk, happier attach joins the running session from any terminal on mac-studio.' },
  { ms: 450, dir: 'l', t: [['d', '◆ Attached to “Auth redirect fix” · Claude Code'], ['u', `> ${ASK}`], ['a', '● Read src/auth/guard.tsx']] },
  EDIT_STEP(e, 900),
  SAY_STEP(e, 1000),
  { ms: 900, gate: true, t: e.ask, ph: { k: 'ask', name: e.name, code: 'yarn test auth' } },
  { ms: 0, dir: 'l', t: [['ok', '  ✓ Approved from Happier on iPhone']] },
  RAN_STEP(e, 700),
  { ms: 1000, t: [['d', '^]'], ['d', '◆ Detached. The session keeps running.']], ph: { k: 'sys', text: 'Terminal detached · session still running' }, say: 'Ctrl-] detaches the terminal. The session keeps running on mac-studio.' },
  { ms: 1100, dir: 'l', ph: { k: 'msg', text: 'Done. The redirect loop is fixed and all 12 auth tests pass.' } },
  { ms: 600, end: true, prompt: '$ ', ph: { k: 'end', text: 'Turn finished · ready for your next message' }, endSay: 'You detached with Ctrl-]. The session kept running and finished on your phone.' },
];

const phoneItem = (p) => {
  if (p.k === 'sys' || p.k === 'end') return `<p class="tmp__sys${p.k === 'end' ? ' tmp__sys--end' : ''}">${p.k === 'end' ? CHECK : '<i></i>'}${esc(p.text)}</p>`;
  if (p.k === 'you') return `<p class="tmp__you">${esc(p.text)}</p>`;
  if (p.k === 'msg') return `<p class="tmp__msg">${esc(p.text)}</p>`;
  if (p.k === 'tool') return `<p class="tmp__tool"><span class="tmp__ti">${TOOL[p.icon]}</span><b>${esc(p.verb)}</b><code>${esc(p.code)}</code>${p.diff ? `<em><ins>${p.diff[0]}</ins> <del>${p.diff[1]}</del></em>` : ''}${p.ok ? `<em class="tmp__okv">${CHECK}${esc(p.ok)}</em>` : ''}</p>`;
  // The permission card: the one thing on the phone you can press.
  return `<div class="tmp__ask" data-tm-card><p class="tmp__askh"><i></i>Needs you · ${esc(p.name)} wants to run</p><code>${esc(p.code)}</code>
    <button type="button" class="tmp__ok" data-tm-approve>Approve on phone</button><p class="tmp__done">${CHECK}Approved on this phone</p></div>`;
};

const mirrorHTML = () => {
  const phoneInner = `<div class="tmp">
    <div class="tmp__head"><span class="tmp__back" aria-hidden="true">‹</span><div class="tmp__ttl"><b>Auth redirect fix</b><small><canvas data-mark="claude" data-size="14" data-tm-only="claude" aria-hidden="true"></canvas><canvas data-mark="codex" data-size="14" data-tm-only="codex" aria-hidden="true"></canvas><span data-tm-agent>Claude Code</span> · mac-studio</small></div><span class="tmp__live"><i></i>Live</span></div>
    <div class="tmp__feed" role="log" aria-label="The same session on your phone"><div class="tmp__items" data-tm-feed></div></div>
    <div class="tmp__compose" aria-hidden="true"><span>Message <span data-tm-agent>Claude Code</span>…</span><i>↑</i></div>
  </div>`;
  return `<div class="tm" data-tm data-engine="claude">
    <div class="tm__top" data-quiet>
      <div class="seg tm__eng" role="radiogroup" aria-label="How the terminal joins the session">
        <button type="button" role="radio" aria-checked="true" data-tm-eng="claude"><canvas data-mark="claude" data-size="16" aria-hidden="true"></canvas>happier claude</button>
        <button type="button" role="radio" aria-checked="false" data-tm-eng="codex"><canvas data-mark="codex" data-size="16" aria-hidden="true"></canvas>happier codex</button>
        <button type="button" role="radio" aria-checked="false" data-tm-eng="attach">${dotIcon('terminal', 16)}happier attach</button>
      </div>
      <button type="button" class="ed-bars__replay tm__replay" data-tm-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate tm__stage" data-palette="aurora" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="tm__term" aria-label="Your terminal running happier claude (illustration)" data-tm-termfig>
        <div class="tm__bar"><i></i><i></i><i></i><span data-tm-title>~/acme-web · happier claude</span></div>
        <div class="tm__body"><pre data-tm-term aria-hidden="true"></pre></div>
      </figure>
      <div class="tm__link" aria-hidden="true"><span class="tm__wire"><i data-tm-pulse></i></span><small>Synced live<br>end-to-end encrypted</small></div>
      <div class="tm__phone">${deviceHTML(screenOf('tm-mirror'), phoneInner)}</div>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve" tabindex="-1"><span aria-live="polite" data-tm-status>${TM_SAY.idle}</span>${reserveHTML(tmSays())}</p></div>
  </div>`;
};

function mountMirror(sec) {
  const root = sec.querySelector('[data-tm]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const term = q('[data-tm-term]'), feed = q('[data-tm-feed]'), status = q('[data-tm-status]'), pulse = q('[data-tm-pulse]');
  let eng = 'claude', steps = [], i = 0, lines = [], timers = [], autoT = 0, gated = false, visible = false, started = false, run = 0;
  const line = ([c, s]) => `<span class="c-${c || 'n'}">${esc(s)}</span>\n`;
  const cursor = '<span class="tm__cur"></span>';
  const paintTerm = (extra = '') => { term.innerHTML = lines.join('') + extra; };
  const say = (t) => { status.textContent = t; };
  const later = (fn, ms) => { const id = setTimeout(fn, ms); timers.push(id); return id; };
  const stop = () => { timers.forEach(clearTimeout); timers = []; clearTimeout(autoT); autoT = 0; };
  const sync = (dir = 'r') => { if (reduced()) return; pulse.removeAttribute('data-dir'); void pulse.offsetWidth; pulse.dataset.dir = dir; };
  const addPhone = (p) => {
    if (!p) return;
    feed.insertAdjacentHTML('beforeend', phoneItem(p));
    const el = feed.lastElementChild;
    if (!reduced()) { el.classList.add('is-new'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-new'))); }
    const b = el.querySelector('[data-tm-approve]');
    if (b) b.addEventListener('click', () => approve());
  };
  const E = () => ENGINES[eng];
  const cmd = () => (eng === 'attach' ? 'attach' : eng);

  // One step: its terminal lines (typed or printed), then its phone item; a gate stops and waits for the approval.
  const show = (s, token) => {
    const finish = () => {
      if (token !== run) return;
      if (s.t && !s.typed) lines.push(...s.t.map(line));
      paintTerm(s.end ? line(['p', s.prompt || `${E().you} `]).replace(/\n$/, '') + cursor : '');
      if (s.ph) { addPhone(s.ph); sync(s.dir || 'r'); } else if (s.dir) sync(s.dir);
      if (s.say) say(s.say);
      if (s.gate) { gated = true; say(TM_SAY.gate(E())); armAuto(); return; }
      if (s.end) { say(s.endSay || TM_SAY.done(E())); root.dataset.state = 'done'; return; }
      next(token);
    };
    if (s.typed && !reduced()) {
      const [c, text] = s.t[0]; let j = 0;
      const type = () => {
        if (token !== run) return;
        j = Math.min(text.length, j + 2);
        paintTerm(`<span class="c-${c}">${esc(text.slice(0, j))}</span>${cursor}`);
        if (j < text.length) later(type, 26); else { lines.push(line(s.t[0])); later(finish, 240); }
      };
      type();
    } else {
      if (s.typed) lines.push(line(s.t[0]));
      finish();
    }
  };
  function next(token) {
    if (token !== run || i >= steps.length) return;
    const s = steps[i++];
    if (reduced()) show(s, token); else later(() => show(s, token), s.ms);
  }
  function armAuto() {
    clearTimeout(autoT); autoT = 0;
    if (!gated || reduced() || !visible) return;
    // A gentle demo: if nobody presses, the phone taps itself after a pause.
    autoT = setTimeout(() => { const b = q('[data-tm-approve]'); if (!b) return; b.classList.add('is-press'); autoT = setTimeout(() => approve(), 380); }, 4800);
  }
  function approve() {
    if (!gated) return;
    gated = false; clearTimeout(autoT); autoT = 0;
    const card = q('[data-tm-card]'); if (card) card.dataset.done = '';
    const b = q('[data-tm-approve]');
    if (b && document.activeElement === b) status.parentElement.focus();
    say(TM_SAY.approved(E()));
    root.dataset.state = 'running';
    next(run);
  }
  const reset = () => {
    stop(); run++; gated = false; i = 0; lines = []; feed.innerHTML = ''; root.dataset.state = 'idle';
    steps = eng === 'attach' ? attachScript(E()) : script(E(), eng);
    root.dataset.engine = eng;
    q('[data-tm-title]').textContent = `~/acme-web · happier ${cmd()}`;
    q('[data-tm-termfig]').setAttribute('aria-label', `Your terminal running happier ${cmd()} (illustration)`);
    qa('[data-tm-agent]').forEach((n) => { n.textContent = E().name; });
    paintTerm(`${line(steps[0].t[0]).replace(/\n$/, '')}${cursor}`);
  };
  const play = () => {
    reset(); started = true; root.dataset.state = 'running';
    say(TM_SAY.start(eng));
    i = 1; lines = [line(steps[0].t[0])]; paintTerm(cursor);
    next(run);
  };

  qa('[data-tm-eng]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tmEng === eng) return;
    eng = b.dataset.tmEng;
    qa('[data-tm-eng]').forEach((o) => o.setAttribute('aria-checked', String(o === b)));
    if (started) play(); else reset();
  }));
  q('[data-tm-replay]').addEventListener('click', play);
  reset();
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !started) play();
    else if (visible && gated) armAuto();
    else if (!visible) { clearTimeout(autoT); autoT = 0; q('[data-tm-approve]')?.classList.remove('is-press'); }
  }, { threshold: 0.35 }).observe(q('.tm__stage'));
}

/* ── Attention & Approval Routing (#attention-routing) ─────────────────────────────────────────────────────────────────
   Three scenarios over one crisp 3-step pipeline: incoming agent action → policy / AI reviewer decision → where it lands.
   Styles live in /features/agents (.ar). */
const ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const AR = {
  routine: {
    tab: 'Routine edit and test',
    icon: 'check',
    inKicker: 'The agent asks',
    inIcon: 'terminal',
    inTitle: 'Edit a test file and run the suite',
    inCode: 'Edit src/auth/guard.test.ts · yarn test auth',
    inDesc: 'Inside the workspace, no network, nothing destructive.',
    inPill: 'Routine request',
    inTone: 'calm',
    midKicker: 'Approval reviewer',
    midIcon: 'review',
    midTitle: 'Allowed once',
    midDesc: 'A reviewer with no tools reads a redacted copy of the request and answers allow once or escalate. It never grants anything permanent.',
    midPill: 'Allow once · this request only',
    midTone: 'ok',
    outKicker: 'You',
    outIcon: 'bell',
    outTitle: 'The work keeps going',
    outSurfaceHead: 'In the transcript',
    outSurfaceTone: 'ok',
    outSurfaceBody: 'The decision is recorded with the reviewer as the one who allowed it, so you can see every step it cleared.',
    outNote: 'You can still answer first: the first valid answer wins.',
    status: 'Turn on Approval reviewer in Settings → Subagents to answer routine permission prompts while you are away, never beyond the session’s permissions.',
  },
  risky: {
    tab: 'Push or deploy',
    icon: 'lock',
    inKicker: 'The agent asks',
    inIcon: 'rocket',
    inTitle: 'Push to main and deploy',
    inCode: 'git push origin main',
    inDesc: 'Pushes, network calls, credentials, destructive commands and writes outside the workspace never go to the reviewer.',
    inPill: 'Always yours to decide',
    inTone: 'warn',
    midKicker: 'Ask first',
    midIcon: 'lock',
    midTitle: 'Waits for you in Needs you',
    midDesc: 'The agent pauses before the command runs, and the request reaches your desktop notch, Live Activity and phone.',
    midPill: 'Needs you',
    midTone: 'warn',
    outKicker: 'Notch, Live Activity and phone',
    outIcon: 'devices',
    outTitle: 'Decide in one tap, from anywhere',
    outSurfaceHead: 'Needs you · Claude Code wants to run a command',
    outSurfaceTone: 'warn',
    outSurfaceBody: 'See the exact command, then answer without switching windows.',
    actions: [
      { id: 'once', label: 'Allow once', primary: true, reply: 'Allowed once. The push runs, and the next one asks again.' },
      { id: 'always', label: 'Always allow', reply: 'Always allowed in this session. Matching commands run without asking again.' },
      { id: 'deny', label: 'Deny', deny: true, reply: 'Denied. The command does not run and the agent is told to take another approach.' },
    ],
    outNote: 'Allow once, Always allow or Deny from the notch, a Live Activity or your phone.',
    status: 'Consequential actions such as pushes always wait for a person, in Needs you on every device.',
  },
  quiet: {
    tab: 'Many agents at once',
    icon: 'bell',
    inKicker: 'Running in parallel',
    inIcon: 'subagents',
    inTitle: 'A lead session and four workers',
    inCode: 'Following: Auth overhaul · 4 workers in worktrees',
    inDesc: 'Workers build, test and open draft pull requests while you do something else.',
    inPill: '4 working',
    inTone: 'calm',
    midKicker: 'Following',
    midIcon: 'bell',
    midTitle: 'Hear from the work you follow',
    midDesc: 'Follow a session as Important or Quiet. Workers report back to their lead once, when they finish, instead of pinging you one by one.',
    midPill: 'One Finished notification',
    midTone: 'calm',
    outKicker: 'Needs you',
    outIcon: 'sessions',
    outTitle: 'One place for what is waiting',
    outSurfaceHead: '4 workers finished · 1 question waiting',
    outSurfaceTone: 'calm',
    outSurfaceBody: 'Open the lead to read the reports, or press <span class="ar__kbd">Cmd-Shift-J</span> to jump straight to the next session that needs you.',
    outNote: 'Cmd-Shift-J jumps to the next session that needs you.',
    status: 'Follow levels decide which sessions may notify you; workers report once when they finish, and questions collect in Needs you.',
  },
};

const arPanelHTML = (k) => {
  const S = AR[k];
  const actionsHTML = S.actions
    ? `<div class="ar__actions" role="group" aria-label="Approval response">${S.actions.map((a) => `<button type="button" class="ar__btn${a.primary ? ' ar__btn--primary' : ''}${a.deny ? ' ar__btn--deny' : ''}" data-ar-act="${a.id}" aria-pressed="false">${esc(a.label)}</button>`).join('')}</div>`
    : '';
  return `<div class="ar__set">
    <div class="ar__card ar__card--in">
      <span class="ar__kicker">${dotIcon(S.inIcon, 14)}${esc(S.inKicker)}</span>
      <h4>${esc(S.inTitle)}</h4>
      <code class="ar__code">${esc(S.inCode)}</code>
      <p>${esc(S.inDesc)}</p>
      <span class="ar__pill ar__pill--${S.inTone}"><i></i>${esc(S.inPill)}</span>
    </div>
    <div class="ar__arrow" aria-hidden="true">${ARROW}</div>
    <div class="ar__card ar__card--mid">
      <span class="ar__kicker">${dotIcon(S.midIcon, 14)}${esc(S.midKicker)}</span>
      <h4>${esc(S.midTitle)}</h4>
      <p>${esc(S.midDesc)}</p>
      <span class="ar__pill ar__pill--${S.midTone}"><i></i>${esc(S.midPill)}</span>
    </div>
    <div class="ar__arrow" aria-hidden="true">${ARROW}</div>
    <div class="ar__card ar__card--out">
      <span class="ar__kicker">${dotIcon(S.outIcon, 14)}${esc(S.outKicker)}</span>
      <h4>${esc(S.outTitle)}</h4>
      <div class="ar__surface">
        <div class="ar__surface-head" data-tone="${S.outSurfaceTone}"><span><i></i>${esc(S.outSurfaceHead)}</span></div>
        <p>${S.outSurfaceBody}</p>
        ${actionsHTML}
      </div>
      <span class="ar__note ed-reserve"><span data-ar-note>${esc(S.outNote)}</span>${reserveHTML((S.actions || []).map((a) => esc(a.reply)))}</span>
    </div></div>`;
};
// Every status line the demo can show (each scenario's, then each answer's), reserved under the live one.
const AR_SAYS = Object.values(AR).flatMap((S) => [S.status, ...(S.actions || []).map((a) => a.reply)]).map(esc);

const attentionRoutingHTML = () => `<div class="ar" data-ar data-tab="routine">
    <div class="ar__top" data-quiet>
      <div class="seg ar__tabs" role="tablist" aria-label="Attention and approval routing scenarios">
        ${Object.entries(AR).map(([k, S], i) => `<button type="button" role="tab" id="ar-tab-${k}" aria-selected="${i === 0}" aria-controls="ar-panel"${i ? ' tabindex="-1"' : ''} data-ar-tab="${k}">${dotIcon(S.icon, 16)}${esc(S.tab)}</button>`).join('')}
      </div>
    </div>
    <div class="ed-plate ar__stage" id="ar-panel" role="tabpanel" aria-labelledby="ar-tab-routine" data-palette="aurora" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas><div class="ar__live" data-ar-live>${arPanelHTML('routine')}</div>${reserveHTML(Object.keys(AR).map(arPanelHTML), 'div')}</div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve"><span aria-live="polite" data-ar-status>${esc(AR.routine.status)}</span>${reserveHTML(AR_SAYS)}</p></div>
  </div>`;

function mountAttentionRouting(sec) {
  const root = sec.querySelector('[data-ar]');
  const stage = root.querySelector('.ar__stage');
  const live = root.querySelector('[data-ar-live]');
  const status = root.querySelector('[data-ar-status]');
  const tabs = [...root.querySelectorAll('[data-ar-tab]')];
  let tab = 'routine';

  const select = (k, focus = false) => {
    if (k === tab && !focus) return;
    tab = k;
    const S = AR[k];
    tabs.forEach((b) => {
      const on = b.dataset.arTab === k;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    stage.setAttribute('aria-labelledby', `ar-tab-${k}`);
    root.dataset.tab = k;
    live.innerHTML = arPanelHTML(k);
    paintIcons(live);
    status.textContent = S.status;
  };

  live.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ar-act]');
    if (!btn) return;
    const S = AR[tab];
    const act = S.actions?.find((a) => a.id === btn.dataset.arAct);
    if (!act) return;
    live.querySelectorAll('[data-ar-act]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    const note = live.querySelector('[data-ar-note]');
    if (note) note.textContent = act.reply;
    status.textContent = act.reply;
  });

  tabs.forEach((b) => b.addEventListener('click', () => select(b.dataset.arTab)));
  armTabKeys(tabs, (b) => select(b.dataset.arTab, true));
}

/* ── Cross-engine subagents (#subagents-vs-sessions) ───────────────────────────────────────────────────────────────────
   Three ways one Claude Code session brings in other engines, over one warm plate, each told as a five-step journey whose
   rail is always readable (and clickable) above the scene:
   - "Subagents in this thread": you ask (or press + in Work and pick Review, Plan, Delegate or Second opinion); Claude
     Code starts a Codex Review and an Antigravity Second opinion as Happier subagents; each runs on its own engine, model,
     effort and account; you steer, stop or open one from the Work panel; their structured results land back in the thread.
     Truth: extending/subagents.mdx (Review/Plan/Delegate presets, steer + stop + transcript, results report back to the
     invoking session, never above its permissions), sessions/work.mdx (+ offers delegate, workflow, Review, Plan, Second
     opinion; Working/Recent; run rows open details and controls) and agents/roles.mdx (engine = Agent + model + effort).
   - "Multi-stage workflow": one prompt becomes a one-off in-session Workflow, Plan → Delegate → Review, each stage on its
     own agent, typed results back in the thread (truth: workflows.js #in-session, host Action workflow.run.start).
   - "Separate Session": session.spawn_new on another machine and branch; its own transcript; it messages the lead back.
   Every item renders once; `data-at` reveals it from a step, `data-until` hides it after one, and `data-run`/`data-done`
   drive a row's Running → Done state, so the page paints marks once. Step 0 already shows the ask, so a still frame is
   never empty. It plays while on screen; a rail step jumps there and holds; Replay restarts. Styles: agents.css (.sx). */
const SX_LAST = 4;
const SX_MODES = [
  { id: 'sub', icon: 'subagents', label: 'Subagents in this thread' },
  { id: 'wf', icon: 'workflow', label: 'Multi-stage workflow' },
  { id: 'ses', icon: 'sessions', label: 'Separate Session' },
];
// Each mode's steps on the site's one step rail (engines/step-rail.js); the caption under the stage says what each step means.
const SX_RAIL = {
  sub: [['You ask', 'chat'], ['Two runs start', 'subagents'], ['Watch one work', 'sessions'], ['Steer it', 'pointer'], ['Results land', 'check']],
  wf: [['You ask once', 'chat'], ['Plan', 'plan'], ['Build', 'terminal'], ['Review', 'review'], ['Result lands', 'check']],
  ses: [['You ask', 'chat'], ['New Session', 'branch'], ['Own transcript', 'file'], ['Messages back', 'bell'], ['Two Sessions', 'sessions']],
};
const SX_STATUS = {
  sub: [
    'Ask in the thread, or press + in the Work pane and pick Review, Plan, Delegate or Second opinion.',
    'Claude Code starts two Happier subagents from this thread: a Codex review and an Antigravity second opinion. Each shows as a tool call that says what it is doing.',
    'Each run is its own engine, model and account, on this session’s machine. Open one from Work to watch its own tool calls.',
    'To steer one, pick it in the composer’s To: menu and type. The note goes to that run only, never above this session’s permissions.',
    'Each finished run leaves a Review digest under its tool call, and Claude Code acts on both. One thread, three engines.',
  ],
  wf: [
    'One prompt asks for a plan, a build and two reviews. That is a few steps, not one subagent.',
    'Claude Code drafts a one-off workflow in the thread. Step 1, Plan, runs on Claude Code.',
    'Plan hands its result to step 2, where Codex builds the change.',
    'Step 3 runs Antigravity and Codex side by side on the diff.',
    'The result comes back to this thread. Save it as a Workflow if you will want it again.',
  ],
  ses: [
    'This time the work deserves its own conversation, on another machine.',
    'A new Session starts on studio-mac, in its own worktree on feat/auth, with Codex.',
    'It works in its own transcript. Your thread stays on the redirect fix.',
    'It messages the lead back, marked with who sent it and from where.',
    'Two Sessions, two transcripts, both in your session list.',
  ],
};
const sxAt = (n, html, until) => html.replace(/^<(\w+)/, `<$1 data-at="${n}"${until === undefined ? '' : ` data-until="${until}"`}`);
const sxState = (run, done) => `data-run="${run}" data-done="${done}" data-state="idle"`;
// The three scenes draw the real session UI through engines/aui.js: the parent thread with its "Tool calls" rows (one per
// run, each Running → Done, a Review digest under it when it finishes), the Work pane with its runs and the selected run's
// own view, and the Composer whose "To:" target picker steers one run. Truth: a Happier subagent (an execution run) can be
// any Agent engine and runs on the parent session's machine, reporting back into the thread; a separate Session is its own
// top-level conversation that messages back (marked "From …", as the app shows a message another session sent).
const SX_SUBS = [
  { id: 'codex', name: 'Codex Review Agent', run: 'redirect review', title: 'Codex · redirect review', meta: 'Review · GPT-5.5 · High', at: [1, 4],
    digest: ['No blocking issues', 'Rename restored() to whenRestored()', 'Logout path also checked'] },
  { id: 'antigravity', name: 'Antigravity Review Agent', run: 'edge cases', title: 'Antigravity · edge cases', meta: 'Second opinion · Gemini · High', at: [1, 3],
    digest: ['Token can expire during the restore', 'Loop gone in 6 of 6 reloads'] },
];
const sxPillWork = (n) => `<span class="aui-pill aui-pill--work">${auiSpin}${n} running</span>`;
const sxPillOk = '<span class="aui-pill aui-pill--ok"><i></i>Ready</span>';
const sxToolRow = (s) => ({ g: `m:${s.id}`, name: s.name, detail: s.run, attrs: sxState(...s.at), tail: auiState({ done: 'Done' }), body: auiDigest('Review digest', s.digest.map(esc)) });
const SX_TARGETS = [{ label: 'This session' }, { label: 'Antigravity · edge cases' }, { label: 'Codex · redirect review', on: true }];
// The finished turn above the ask, so the first frame already shows the session's own work (Edit + Bash, as the app draws them).
const sxDone = auiIcon('circleCheck', 15);
const SX_AUTH_PRIOR = `${auiYou('After a refresh, sign-in sends me straight back to the sign-in page. Can you fix it?')}
              ${auiSay('The guard decides before the session has restored, so it sees no user and redirects.')}
              ${auiTools([{ g: 'eye', name: 'Read File', detail: 'src/auth/guard.tsx' }, { g: 'pencil', name: 'Edit', detail: 'src/auth/guard.tsx <ins>+14</ins> <del>−6</del>' }, { g: 'terminal', name: 'Bash', detail: 'yarn test auth', tail: auiOk('12 passed') }], { status: sxDone })}
              ${auiSay('Fixed: the guard now waits for the restore before it decides where to send you.')}`;
const SX_PLUS = [{ g: 'chat', label: 'Start a conversation' }, { g: 'send', label: 'Delegate' }, { g: 'workflow', label: 'Run a workflow' }, { g: 'eye', label: 'Review', on: true }, { g: 'list', label: 'Plan' }, { g: 'sparkle', label: 'Second opinion' }];
const SX_STAGES = [
  { n: '1', title: 'Plan the fix', m: 'claude', agent: 'Claude Code', prompt: 'Plan a per-channel rate limit for the Discord bridge, in small ordered tasks.', at: [1, 2] },
  { n: '2', title: 'Build it', m: 'codex', agent: 'Codex', prompt: 'Implement the plan from step 1 on a new branch and run the tests.', at: [2, 3] },
  { n: '3', title: 'Review side by side', m: 'antigravity', agent: 'Antigravity', prompt: 'Review the diff from step 2 for limits, retries and edge cases.', at: [3, 4] },
];

const subagentsHTML = () => `<div class="sx" data-sx data-mode="sub" data-step="0">
    <div class="sx__top" data-quiet>
      <div class="sx__modes" role="tablist" aria-label="How the other agents join">
        ${SX_MODES.map((m, i) => `<button type="button" role="tab" id="sx-tab-${m.id}" aria-selected="${i === 0}" aria-controls="sx-panel"${i ? ' tabindex="-1"' : ''} data-sx-mode="${m.id}">${dotIcon(m.icon, 16)}${m.label}</button>`).join('')}
      </div>
      <button type="button" class="ed-bars__replay" data-sx-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="sx__rails">${Object.entries(SX_RAIL).map(([mode, steps]) => `<div class="sx__rail" data-for="${mode}">${stepRailHTML({ id: `sx-${mode}`, label: 'The journey, step by step', panel: 'sx-panel', stops: steps.map(([label, icon]) => ({ label, icon })) })}</div>`).join('')}</div>
    <div class="ed-plate sx__stage" id="sx-panel" role="tabpanel" aria-labelledby="sx-tab-sub" data-palette="sand" data-disc="0.5,0.22,1.08"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="sx__scene sx__scene--sub" data-sx-scene="sub" aria-label="A Claude Code session running a Codex review and an Antigravity second opinion as subagents on the same machine, one of them steered from the composer's To menu, with both results back in the thread (illustration)">
        <div class="aui aui--split sx__app">
          <div class="aui__main">
            ${auiHead({ mark: 'm:claude', title: 'Auth redirect fix', sub: 'Claude Code · acme-web · mac-studio', extra: `${sxAt(1, sxPillWork(2), 2)}${sxAt(3, sxPillWork(1), 3)}${sxAt(4, sxPillOk)}` })}
            <div class="aui-feed" role="log" aria-label="The session transcript"><div class="aui-feed__in">
              ${SX_AUTH_PRIOR}
              ${auiYou('Before I merge: have Codex review the fix, and get a second opinion from Antigravity on edge cases.')}
              ${sxAt(1, auiSay('Starting both on this machine. I’ll keep checking the logout path meanwhile.'))}
              ${sxAt(1, auiTools(SX_SUBS.map(sxToolRow)))}
              ${sxAt(4, auiSay(`Both reviews are in. I fixed the token expiry case and took the rename. ${auiOk('13 passed')}`))}
            </div></div>
            ${auiComposer({ chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }, { g: 'send', label: 'To: This session' }] })}
          </div>
          <aside class="aui__side sx__side" aria-label="The session’s Work pane">
            <div class="sx__wh"><b>Work</b>${auiTabs([['list', 'List'], ['map', 'Map']], 'List')}<span class="sx__plus" aria-hidden="true">${auiIcon('plus', 16)}</span></div>
            ${sxAt(0, `<div class="sx__plusmenu">${auiPop(SX_PLUS)}<small>or just ask in the thread</small></div>`, 0)}
            ${sxAt(0, `<div class="sx__recent"><p class="sx__wsec"><span>Recent</span><b>1</b></p><ul class="sx__runs"><li class="sx__runrow" data-state="done">${auiMark('claude', 16)}<span><b>Claude · redirect plan</b><small>Plan · Opus 5.5 · High</small></span>${auiState({ done: 'Done' })}</li></ul></div>`, 0)}
            ${sxAt(1, `<p class="sx__wsec"><span data-at="1" data-until="3">Working</span><span data-at="4">Recent</span><b>2</b></p>`)}
            ${sxAt(1, `<ul class="sx__runs">${SX_SUBS.map((s, i) => `<li class="sx__runrow"${i === 0 ? ' data-sel' : ''} ${sxState(...s.at)}>${auiMark(s.id, 16)}<span><b>${s.title}</b><small>${s.meta}</small></span>${auiState({ done: 'Done' })}</li>`).join('')}</ul>`)}
            ${sxAt(2, `<div class="sx__peek">
              <div ${sxState(1, 4)}>${auiRun({ m: 'm:codex', title: 'Codex · redirect review', sub: 'Review · GPT-5.5 · mac-studio' })}</div>
              <div class="aui-feed sx__pfeed"><div class="aui-feed__in">
                ${auiSay('I’m tracing the sign-in return path, including refresh and reconnect. I’ll flag any place that drops the redirect.')}
                ${auiTools([{ g: 'eye', name: 'Read File', detail: 'src/auth/guard.tsx' }, { g: 'search', name: 'Grep', detail: 'restored(' }])}
                ${auiSay('Refresh and reconnect keep the redirect. Checking the signed-out return path next.')}
                ${sxAt(3, auiYou('Also check the logout path.'))}
                ${sxAt(4, auiDigest('Review digest', SX_SUBS[0].digest.map(esc)))}
              </div></div>
              <div class="sx__pcomp">
                ${sxAt(3, auiPop(SX_TARGETS, 'data-sx-pick'), 3)}
                ${auiComposer({ chips: [{ g: 'send', label: 'To: Codex · redirect review', attrs: 'data-sx-to' }, { g: 'sliders', label: 'Delivery: Prompt' }] })}
              </div>
            </div>`)}
          </aside>
        </div>
      </figure>
      <figure class="sx__scene sx__scene--wf" data-sx-scene="wf" aria-label="A Claude Code session running a one-off three-step workflow, Plan on Claude Code, Build on Codex and Review on Antigravity and Codex, shown in the run's Steps view, with the result back in the thread (illustration)">
        <div class="aui aui--split sx__app">
          <div class="aui__main">
            ${auiHead({ mark: 'm:claude', title: 'Rate limits for Discord', sub: 'Claude Code · acme-web · mac-studio', extra: `${sxAt(1, sxPillWork(1), 3)}${sxAt(4, sxPillOk)}` })}
            <div class="aui-feed" role="log" aria-label="The session transcript"><div class="aui-feed__in">
              ${auiYou('The Discord bridge keeps getting 429s when a channel gets busy. What is going on?')}
              ${auiTools([{ g: 'search', name: 'Grep', detail: 'sendMessage( in src/bridges/discord' }, { g: 'eye', name: 'Read File', detail: 'src/bridges/discord/send.ts' }], { status: sxDone })}
              ${auiSay('Every channel shares one send queue, so a burst on one channel trips Discord’s limit for all of them.')}
              ${auiYou('Plan the Discord rate-limit fix, have Codex build it, then get Antigravity and Codex to review it. Report back here.')}
              ${sxAt(1, auiSay('That is three steps on three engines, so I drafted a one-off workflow. Nothing is saved unless you ask.'))}
              ${sxAt(1, auiTools([{ g: 'workflow', name: 'Workflow', detail: 'Rate limits for Discord · 3 steps', attrs: sxState(1, 4), tail: auiState({ done: 'Done' }) }], { count: 1 }))}
              ${sxAt(4, auiSay(`All three steps are back. PR #2493 is open with the review nit fixed. ${auiOk('64 passed')}`))}
            </div></div>
            ${auiComposer({ chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }] })}
          </div>
          <aside class="aui__side sx__side sx__side--run" aria-label="The workflow run">
            <div ${sxState(1, 4)}>${auiRun({ m: 'workflow', title: 'Rate limits for Discord', sub: 'mac-studio · one-off, started from this session', st: auiState({ idle: 'Waiting for your go', done: 'Completed' }) })}</div>
            <div class="sx__rtabs">${auiTabs([['map', 'Map'], ['list', 'Steps'], ['activity', 'Activity']], 'Steps')}</div>
            <div class="sx__steps">${SX_STAGES.map((st) => auiStep({ ...st, attrs: sxState(...st.at), m: `m:${st.m}`, st: auiState({ idle: 'Waiting', done: 'Completed' }), extra: st.n === '3' ? `<span class="sx__lanes">${auiMark('codex', 13)}Codex reviews beside it, as a second lane</span>` : '' })).join('')}</div>
          </aside>
        </div>
      </figure>
      <figure class="sx__scene sx__scene--ses" data-sx-scene="ses" aria-label="A Claude Code session starting a separate Codex session on another machine and branch, which messages it back (illustration)">
        <div class="aui sx__win--lead">
          ${auiHead({ mark: 'm:claude', title: 'Auth redirect fix', sub: 'Claude Code · mac-studio · main' })}
          <div class="aui-feed" role="log" aria-label="The lead session’s transcript"><div class="aui-feed__in">
            ${SX_AUTH_PRIOR}
            ${auiYou('Start a separate session for the OAuth refactor on the studio Mac, with Codex.')}
            ${sxAt(1, auiTools([{ g: 'm:codex', name: 'New session', detail: 'OAuth refactor · studio-mac' }], { count: 1 }))}
            ${sxAt(3, auiYou('PR #2511 is open. 41 OAuth tests pass.', 'From OAuth refactor'))}
            ${sxAt(4, auiSay('Got it. I’ll rebase onto PR #2511 once the redirect fix lands.'))}
          </div></div>
          ${auiComposer({ chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }] })}
        </div>
        <div class="sx__link" aria-hidden="true"><span class="sx__wire"><i></i></span><small data-at="1" data-until="2">New session</small><small data-at="3">Message</small></div>
        <div class="aui sx__win--kid" data-at="1">
          ${auiHead({ mark: 'm:codex', title: 'OAuth refactor', sub: 'Codex · studio-mac · feat/auth', pill: { tone: 'quiet', text: 'Own worktree' } })}
          <div class="aui-feed" role="log" aria-label="The new session’s own transcript"><div class="aui-feed__in">
            ${sxAt(1, '<p class="sx__sys">Started by Auth redirect fix · its own transcript</p>')}
            ${sxAt(2, auiTools([{ g: 'pencil', name: 'Edit', detail: 'src/auth/oauth.ts <ins>+86</ins> <del>−41</del>' }, { g: 'terminal', name: 'Bash', detail: 'yarn test oauth', tail: `<span class="aui-ok">${CHECK}41 passed</span>` }]))}
            ${sxAt(3, auiSay('Refactor done and PR #2511 opened. Sent the summary to Auth redirect fix.'))}
          </div></div>
          ${auiComposer({ chips: [{ g: 'm:codex', label: 'GPT-5.5' }, { g: 'shield', label: 'Default' }] })}
        </div>
      </figure>
      <ul class="sx__facts" aria-label="What this mode gives you">
        <li data-for="sub"><i>${CHECK}</i>Same thread</li><li data-for="sub"><i>${CHECK}</i>Any engine as the subagent</li><li data-for="sub"><i>${CHECK}</i>Runs on this session’s machine</li><li data-for="sub"><i>${CHECK}</i>Steer or stop it live</li><li data-for="sub"><i>${CHECK}</i>Never above your permissions</li>
        <li data-for="wf"><i>${CHECK}</i>One prompt, several steps</li><li data-for="wf"><i>${CHECK}</i>Each step picks its engine</li><li data-for="wf"><i>${CHECK}</i>Typed results back in the thread</li><li data-for="wf"><i>${CHECK}</i>Save it as a Workflow if you want it again</li>
        <li data-for="ses"><i>${CHECK}</i>Its own transcript</li><li data-for="ses"><i>${CHECK}</i>Its own machine and worktree</li><li data-for="ses"><i>${CHECK}</i>Replies marked with the sender</li>
      </ul>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve"><span aria-live="polite" data-sx-status>${SX_STATUS.sub[0]}</span>${reserveHTML(Object.values(SX_STATUS).flat())}</p><a class="sx__out" href="/features/workflows#in-session">More on one-off workflows<span aria-hidden="true"> →</span></a></div>
  </div>`;

function mountSubagents(sec) {
  const root = sec.querySelector('[data-sx]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const tabs = qa('[data-sx-mode]'), status = q('[data-sx-status]'), panel = q('#sx-panel');
  const WAIT = [2000, 2300, 2500, 2600];
  let mode = 'sub', step = 0, timer = 0, visible = false, held = false;
  // One state drives the rail, the scene and the caption: picking a stop holds the walk there.
  const rails = Object.fromEntries(qa('.sx__rail').map((r) => [r.dataset.for, armStepRail(r.querySelector('[data-step-rail]'), { onPick: (i) => { clearTimeout(timer); held = true; step = i; render(); } })]));

  const render = () => {
    root.dataset.mode = mode; root.dataset.step = String(step);
    qa(`[data-sx-scene="${mode}"] [data-at]`).forEach((el) => {
      const until = el.dataset.until === undefined ? Infinity : +el.dataset.until;
      el.toggleAttribute('data-on', +el.dataset.at <= step && step <= until);
    });
    qa(`[data-sx-scene="${mode}"] [data-run]`).forEach((el) => {
      el.dataset.state = step >= +el.dataset.done ? 'done' : step >= +el.dataset.run ? 'run' : 'idle';
    });
    rails[mode].select(step);
    rails[mode].walk(step);
    status.textContent = SX_STATUS[mode][step];
  };
  const tick = () => {
    clearTimeout(timer);
    if (!visible || held || step >= SX_LAST) return;
    timer = setTimeout(() => { step += 1; render(); tick(); }, WAIT[step]);
  };
  const play = () => {
    clearTimeout(timer); held = false;
    if (reduced()) { step = SX_LAST; render(); return; }
    step = 0; render(); tick();
  };
  const pick = (b, focus) => {
    mode = b.dataset.sxMode;
    tabs.forEach((t) => { const on = t === b; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; });
    panel.setAttribute('aria-labelledby', b.id);
    if (focus) b.focus();
    play();
  };
  tabs.forEach((b) => b.addEventListener('click', () => pick(b)));
  armTabKeys(tabs, (b) => pick(b, true));
  q('[data-sx-replay]').addEventListener('click', play);
  render();
  if (reduced()) { step = SX_LAST; render(); }
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) tick(); else clearTimeout(timer); }, { threshold: 0.35 }).observe(panel);
}

/* ── Code Mode for agents (#code-mode): engines/code-mode.js, shared with /features/plugins. ───────────────────────────── */

/* ── Questions up the chain, inside #orchestrate ──────────────────────────────────────────────────────────────────────
   Two stops of the orchestrate loop that no capture shows yet: the lead answering a worker from the brief, and your reply
   landing in the worker that asked (the pass-up itself is the real Needs you capture between them). App recreations on the
   shared .aui primitives, on the loop's Ship Channels v2 fixture. Truth: Orchestrator role
   (sessions/work/roles/SessionRolesSection.tsx), Put under (sessions/work/putSessionUnderLead.ts), manager answers and
   pass-up (cli agent/permissions/BasePermissionHandler.ts handleManagerQuestionResponse), question contract (protocol
   sessions/permissions/questionV1.ts). */
const QC_LEAD = { mark: 'm:claude', title: 'Ship Channels v2', sub: 'Orchestrator · Claude Code' };
const qcCard = (h, body, label) => `<div class="aui qc" role="img" aria-label="${esc(label)}">${auiHead({ ...h, more: false })}<div class="aui-body">${body}</div></div>`;
const QC = {
  answer: qcCard(
    QC_LEAD,
    `${auiYou('Should the rate-limit test replay the recorded 429 responses or call Discord?', 'From Discord rate limits')}
     ${auiSay('Replay the recorded responses in <code>fixtures/discord-429.json</code>. The brief keeps tests offline.')}
     ${auiEvent({ text: 'Answered from the brief', detail: 'Nothing reached you.' })}`,
    'The Discord rate limits worker asks the lead Ship Channels v2 which responses its test should use; the lead answers from the brief and nothing reaches you.',
  ),
  reply: qcCard(
    { mark: 'm:codex', title: 'Slack thread replies', sub: 'Worker of Ship Channels v2', pill: { tone: 'work', text: 'Working' } },
    `${auiYou('Keep channel replies for existing bindings. Only new bindings reply in threads.', 'From you · answered on your phone')}
     ${auiSay('Got it. Existing bindings keep channel replies and new ones reply in threads. Adding a test for both.')}`,
    'Your answer lands in the Slack thread replies worker, which keeps working: existing bindings keep channel replies, new ones reply in threads.',
  ),
};

/* ── Orchestration setup (#orchestration-setup): Make coordinator and Put under on an existing session, then a saved Launch
   Profile and a reusable Role with a per-session override. Shared .aui sheet rows (ItemGroup + Item, segmented, switch, field). ── */
const coordinatorHTML = `<div class="aui aui--sheet" role="img" aria-label="Make coordinator on the release-train session: Project scope, it answers routine worker questions, and two existing sessions are put under it.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Make coordinator</b><small>release-train · Claude Code</small></div>
    ${auiGroup({ rows: [
      auiRow({ title: 'Scope', right: auiSeg(['Project', 'Home'], 0) }),
      auiRow({ title: 'Answer worker questions', sub: 'Routine ones. Your decisions still come to you.', right: auiToggle(true) }),
    ] })}
    ${auiGroup({ title: 'Put under release-train', rows: [
      auiRow({ g: 'm:codex', title: 'api-rate-limits', sub: 'Keeps its machine and transcript', meta: 'Working' }),
      auiRow({ g: 'm:claude', title: 'changelog-draft', sub: 'Keeps its machine and transcript', meta: 'Idle' }),
    ] })}
    <div class="aui-acts">${auiBtn('Cancel')}${auiBtn('Make coordinator', 'primary')}</div>
  </div>
</div>`;

const launchProfileHTML = `<div class="aui aui--sheet" role="img" aria-label="New session from the saved Launch Profile Review on build-01: Codex on build-01, read-only, with the reusable Reviewer role adjusted for this session.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>New session</b><small>Payments API</small></div>
    ${auiGroup({ rows: [
      auiRow({ title: 'Launch profile', right: auiField('Review on build-01') }),
      auiRow({ g: 'm:codex', title: 'Codex', sub: 'High reasoning', meta: 'From profile' }),
      auiRow({ g: 'server', title: 'build-01', sub: 'Read-only', meta: 'From profile' }),
    ] })}
    ${auiGroup({ rows: [
      auiRow({ g: 'user', title: 'Reviewer role', sub: 'Plus: check the migrations', meta: 'This session' }),
    ] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/agents',

  hero: {
    layout: 'center',
    title: 'Run all your coding agents from one app, on any&nbsp;device.',
    lede: `Drive Claude Code, Codex, Antigravity, and ${NAMED_AGENTS.length - 3} other coding agents on your own machines. Switch agents mid-thread, launch native subagents on any other agent from inside a session, and approve changes from your desk or phone.`,
    desk: { r11: 'agents/work-W2-top', size: DESK, crop: [700, 64, 2100, 1776], alt: 'Ship Channels v2, a Claude Code lead session, running four worker sessions on Claude Code and Codex. Its Work panel shows the goal at 2 of 4 and one question waiting in Needs you.' },
    narrow: { r11: 'agents/work-W2-390', size: PHONE, crop: [0, 200, 780, 1160], alt: 'The Ship Channels v2 Work tab on a phone: the goal at 2 of 4 and one question from the Slack worker, answerable in place.' },
    cap: 'One session coordinating parallel workers, tracking the goal, and surfacing only what needs your decision.',
    disc: '0.42,0.1,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'agents-wall',
      label: `${NAMED_AGENTS.length} coding agents · ${REVIEW_ENGINES.length} review engines · any ACP-compatible CLI`,
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'copilot', label: 'GitHub Copilot' },
        { mark: 'grok', label: 'Grok' },
        { mark: 'devin', label: 'Devin' },
        { mark: 'droid', label: 'Factory Droid' },
        { mark: 'auggie', label: 'Auggie' },
        { mark: 'qwen', label: 'Qwen Code' },
        { mark: 'kimi', label: 'Kimi' },
        { mark: 'kiro', label: 'Kiro' },
        { mark: 'kilo', label: 'Kilo' },
        { mark: 'codebuddy', label: 'CodeBuddy' },
        { mark: 'fx', label: 'FX' },
        { mark: 'pi', label: 'Pi' },
        { mark: 'ohMyPi', label: 'Oh My Pi' },
        { mark: 'muse', label: 'Muse' },
        { mark: 'coderabbit', label: 'CodeRabbit', note: 'review' },
        { mark: 'deepsec', label: 'DeepSec', note: 'review' },
        { mark: 'roborev', label: 'RoboRev', note: 'review' },
        { mark: 'clawpatch', label: 'Clawpatch', note: 'review' },
        { mark: 'custom-acp', label: 'Custom ACP', note: 'any ACP CLI' },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'WHAT YOU CAN DO',
      title: 'Everything Happier gives your coding&nbsp;agents.',
      items: [
        // Run
        { icon: 'agent', href: '#agents-wall', title: `${NAMED_AGENTS.length} coding agents, plus any ACP CLI`, text: 'Claude Code, Codex, Antigravity, OpenCode, Cursor, Copilot and more, on your own machines.' },
        { icon: 'cloud', href: '#where-sessions-run', title: 'Local machines, local sandboxes, or the cloud', text: 'Run sessions on your laptop, inside local Docker/Lima sandboxes, on cloud VPSs, or in on-demand cloud sandboxes.' },
        { icon: 'sessions', href: '#switch-agent', title: 'Switch agents mid-thread', text: 'Hand the next step to another agent and switch back, in the same session.' },
        { icon: 'folder', href: '#bring-sessions', title: 'Bring your existing sessions', text: 'Open or import the Claude, Codex and OpenCode sessions you started elsewhere.' },
        { icon: 'terminal', href: '#terminal-mirror', title: 'Start in the terminal, steer from your phone', text: 'Run happier claude or happier codex, or attach to a running session.' },
        // Delegate
        { icon: 'subagents', href: '#subagents-vs-sessions', title: 'Cross-engine subagents', text: 'Claude Code runs a Codex, Antigravity or OpenCode subagent inside the same session.' },
        { icon: 'terminal', href: '#code-mode', title: 'Code Mode', text: 'Your agent chains MCP tools and Happier Actions in one script instead of many round-trips.' },
        { icon: 'machines', href: '#sync-and-workers', title: 'Workspace sync & remote command pools', text: 'Sync your repo across machines and offload heavy tests, typechecks, builds, and searches to a pool of worker machines.' },
        { icon: 'plan', href: '#orchestrate', title: 'Approve the plan first', text: 'Nothing runs until you approve the task list.' },
        { icon: 'chat', href: '#session-tools', title: 'Message many sessions at once', text: 'Send one follow-up to dozens of sessions and retry any that failed.' },
        { icon: 'target', href: '/features/sessions#side-questions', title: 'Side questions with /btw', text: 'Ask about the work while the agent keeps going; the answer stays out of the main chat.' },
        // Context
        { icon: 'capture', href: '#capture', title: 'Capture and annotate your screen', text: 'Mark up a window and send it straight to the agent.' },
        { icon: 'bookmark', href: '#session-tools', title: 'Attach files, Skills and templates', text: 'Type @, $ or / in the composer to add exactly the context you need.' },
        { icon: 'server', href: '#tools-skills', title: 'MCP servers and Skills, set up once', text: 'Set up MCP tools once. Choose where they run, which compatible sessions get them, and what each tool may do.' },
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
        { icon: 'voice', href: '#everything-else', title: 'Voice, search and sharing', text: 'Talk to your agents, find any past session and invite a teammate.' },
      ],
    },

    {
      type: 'custom',
      id: 'switch-agent',
      eyebrow: 'NO LOCK-IN',
      title: 'Switch coding agents in the middle of a&nbsp;thread.',
      lede: 'Start in Claude Code, hand the next step to Codex or Antigravity, and switch back anytime. Your session ID, transcript, and permissions stay intact.',
      html: switchHTML(),
      mount: mountSwitch,
    },

    {
      type: 'diagram',
      id: 'how-agents-work',
      eyebrow: 'MULTI-AGENT COORDINATION',
      title: 'Coordinate multiple agents across your machines in one&nbsp;thread.',
      lede: 'Delegate sub-tasks to other agents or remote machines, steer them while they work, and review every result in the same conversation.',
      model: R10_AGENTS.model,
    },

    {
      type: 'custom',
      id: 'subagents-vs-sessions',
      eyebrow: 'CROSS-ENGINE SUBAGENTS',
      title: 'Run Codex or Antigravity as a subagent inside Claude&nbsp;Code.',
      lede: 'Ask in your thread or press + in Work to run any engine as a subagent on the same machine, with its own model and account. Watch and steer it live while its result lands back in the thread, or start a separate Session that messages you back.',
      html: subagentsHTML(),
      mount: mountSubagents,
    },

    {
      type: 'custom',
      id: 'code-mode',
      eyebrow: 'CODE MODE',
      title: 'Six tool round-trips become one script your agent&nbsp;writes.',
      lede: 'With Code Mode, your coding agent chains MCP tools and Happier Actions in one short script and reads back only the answer. Fewer model turns, far less raw JSON in context, and the same approvals.',
      html: codeModeHTML({ more: true }),
      mount: mountCodeMode,
    },

    {
      type: 'custom',
      id: 'terminal-mirror',
      eyebrow: 'TERMINAL & PHONE IN SYNC',
      title: 'Start in your terminal. Steer and approve from your&nbsp;phone.',
      lede: 'Run <code>happier claude</code>, <code>happier codex</code>, or attach to a running session with <code>happier attach</code>. Every turn streams live to your phone, and detaching never stops the work.',
      html: mirrorHTML(),
      mount: mountMirror,
    },

    {
      type: 'loop',
      id: 'orchestrate',
      eyebrow: 'ORCHESTRATOR SESSIONS',
      title: 'Approve the plan first. Let subagents build in&nbsp;parallel.',
      lede: 'Give one session the Orchestrator role and split independent tracks across separate Git worktrees. The lead delegates with workspace writes off by default, answers routine worker questions itself, and passes up only the decisions that belong to you. <a href="/features/sessions#agent-questions">See blocking and async questions →</a>',
      gateLabel: 'Wait for me at this step',
      stops: [
        { id: 'plan', label: 'Plan', icon: 'plan', title: 'The lead proposes a plan', text: 'It reads the code and issues, then splits the work into ordered tasks, each with an agent and a worktree. Nothing starts yet.', pic: { r11: 'agents/plan-P1-open', size: DESK, crop: [748, 536, 1114, 690], alt: 'A plan of four tasks for Channels v2: Discord and Slack start now, Telegram after Discord, docs last.' } },
        { id: 'approve', label: 'Approve & start', icon: 'check', gateDefault: true, title: 'You approve and start', text: 'Approve and start, request changes or reject. Hands-off by default: the lead waits here until you decide.' },
        { id: 'workers', label: 'Workers', icon: 'subagents', marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }], title: 'Parallel workers in worktrees', text: 'Each task runs as its own session on Claude Code, Codex or Antigravity, in its own git worktree, never above the lead’s permissions. <b>Make coordinator</b> and <b>Put under</b> organize existing sessions into one work tree. <a href="/use-cases/orchestration">See the orchestration walkthrough →</a>', pic: { r11: 'agents/work-W2-top', size: DESK, crop: [740, 820, 1130, 580], alt: 'Four worker sessions under the lead: Slack thread replies, Discord rate limits, Telegram media uploads and Email threading.' } },
        { id: 'answers', label: 'Lead answers', icon: 'chat', title: 'The lead answers what it can', text: 'When a worker asks something the brief or the code settles, the lead answers it and the worker keeps moving. Nothing reaches you.', html: QC.answer },
        { id: 'questions', label: 'Needs you', icon: 'bell', title: 'Your decisions pass up to you', text: 'A choice that belongs to you, or one the lead cannot answer, passes up to the next lead or to you. It waits in Needs you: answer in the Work tab, the Inbox or on your phone.', pic: { r11: 'agents/work-W2-top', size: DESK, crop: [1916, 444, 844, 856], alt: 'Needs you in the Work tab: the Slack worker asks whether existing bindings keep channel replies or move to threads.' } },
        { id: 'reply', label: 'You reply', icon: 'phone', title: 'Your answer goes back to the worker', text: 'Your reply lands in the worker that asked, with its context intact, and it carries on.', html: QC.reply },
        { id: 'report', label: 'Report', icon: 'file', title: 'A report, then your review', text: 'Each worker hands back checks run, the PR, screenshots, a preview link and any deviation from the plan. When all are done, the lead marks the work ready for your review. <a href="/features/software-factory">Automate the loop in Software Factory →</a>', pic: { r11: 'agents/report-R1-lead', size: DESK, crop: [1072, 224, 1348, 1030], alt: 'Discord rate limits finished: 64 tests passed, PR #2493 with checks passed, two screenshots, a preview link and one deviation from the plan.' } },
      ],
    },

    {
      type: 'spotlights',
      id: 'orchestration-setup',
      label: 'Coordinators, launch profiles and roles',
      items: [
        {
          id: 'make-coordinator',
          flip: false,
          eyebrow: 'MAKE COORDINATOR',
          title: 'Turn a session you already have into the&nbsp;lead',
          text: 'Choose <b>Make coordinator</b> on any session, pick Project or Home scope, then <b>Put under</b> the sessions it should run. They keep their machine and transcript.',
          points: [
            '<b>Routine answers stay with the lead.</b> It replies to questions the brief settles; your decisions still reach you.',
            '<b>One work tree.</b> Every worker shows under its lead in Work, on desktop and phone.',
          ],
          link: { href: '/use-cases/orchestration', label: 'Follow the orchestration walkthrough →' },
          pic: { html: coordinatorHTML, ar: 1.05, w: 460 },
          cap: 'Two running sessions put under a new coordinator.',
        },
        {
          id: 'launch-profiles',
          flip: true,
          eyebrow: 'LAUNCH PROFILES & ROLES',
          title: 'Start from a saved profile and a reusable&nbsp;role',
          text: 'A Launch Profile fills in the agent, machine and permissions in New Session. A Role from Settings brings its instructions, and you can adjust it for one session without changing the saved one.',
          points: [
            '<b>Review before you send.</b> New Session shows every setting the profile filled in.',
            '<b>Update a role once.</b> Apply the change to the workers under a lead in one step.',
          ],
          pic: { html: launchProfileHTML, ar: 1.12, w: 460 },
          cap: 'A saved profile and the Reviewer role, edited for this session.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'providers-hub',
      eyebrow: 'MODEL PROVIDERS',
      title: 'Connect subscriptions, gateways, and local models&nbsp;once.',
      lede: 'Route any agent session through your Claude or ChatGPT subscriptions, Vercel AI Gateway, OpenRouter, direct APIs, or local Ollama and LM Studio models, with saved reasoning-effort presets.',
      html: providersHTML(),
      mount: mountProviders,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Sessions, undo, notifications and screen capture',
      items: [
        {
          id: 'bring-sessions',
          eyebrow: 'ZERO MIGRATION',
          title: 'Continue sessions you started outside&nbsp;Happier.',
          text: 'Browse local Claude, Codex, and OpenCode sessions already on your machine, open them directly, or import them in one click.',
          points: [
            'Browse external Claude Code, Codex, and OpenCode sessions grouped by project folder',
            'Open a session directly, import it to stay in sync, or take over one running in a terminal',
            'Filter across machines and agents, or start a new Happier session from any Resume ID',
          ],
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'opencode', label: 'OpenCode' }],
          pic: { r11: 'agents/local-history', size: DESK, crop: [560, 160, 1760, 1400], alt: 'External sessions on a MacBook Pro: Claude Code sessions grouped by folder, one working, one already in Happier and one imported, with search and machine and agent filters.' },
          cap: 'Browse, search, and resume local sessions started outside Happier.',
        },
        {
          id: 'undo',
          eyebrow: 'SAFE UNDO',
          title: 'Roll back code changes in one&nbsp;click.',
          text: 'Every edit is protected by checkpoints. Rewind a Claude turn, roll Codex back to an earlier prompt as an editable draft, or discard any hunk safely.',
          points: [
            'Roll code changes back to any turn’s checkpoint without losing your conversation thread',
            'Rewind a Claude turn, roll Codex back to an editable draft, or fork from any message',
            'Discard a single unwanted hunk while keeping the rest of the edit',
          ],
          pic: { r11: 'agents/checkpoints', size: DESK, crop: [960, 160, 1680, 1400], alt: 'A finished turn that edited 4 files, with its checkpoint menu open: roll back code to this checkpoint, rewind the conversation, fork from this turn, or discard one hunk.' },
          cap: 'Checkpoint rollback restores files cleanly without losing your thread.',
        },
        {
          id: 'steer',
          eyebrow: 'STAY IN FLOW',
          title: 'Approve and reply from your desktop&nbsp;notch.',
          text: 'See running sessions and pending approvals right in your macOS notch or iOS Live Activities, or jump to the next waiting session with Cmd-Shift-J.',
          points: [
            'Approve file edits and commands inline with Allow once, Always allow, or Deny',
            'Track active sessions and waiting prompts in your macOS notch or iOS Live Activities',
            'Jump straight to the next waiting session from anywhere with Cmd-Shift-J',
          ],
          pic: { r11: 'agents/notch', size: [1328, 1040], alt: 'The desktop notch open over a code editor: Flake hunter needs you to allow a file edit, with Always allow, Deny, Allow once and a reply field.' },
          cap: 'Inline approval and quick reply right from the desktop notch.',
        },
        {
          id: 'capture',
          eyebrow: 'VISUAL CONTEXT',
          title: 'Capture a window, mark it up, send&nbsp;it.',
          text: 'Press Shift-Cmd-2 to capture any region, blur secrets, draw arrows on bugs, or record a clip with keyframes and drop it straight into your session.',
          points: [
            'Capture any window or region with Shift-Cmd-2 and blur sensitive details before sending',
            'Draw numbered arrows, boxes, and notes directly onto UI bugs',
            'Record a clip with keyframes and drop the visual context straight into your active session',
          ],
          pic: { r11: 'agents/screen-capture', size: DESK, alt: 'A captured checkout page being annotated: numbered arrows and a box point at the cut-off total, with a note and Send to the Fix checkout total clipping session.' },
          cap: 'Annotated window capture sent directly into the active session.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'where-sessions-run',
      eyebrow: 'LOCAL, SANDBOXED OR IN THE CLOUD',
      title: 'Run sessions on your desk, in local sandboxes or on cloud&nbsp;machines.',
      lede: 'Every new session opens the same machine picker: straight on your computer, in a Docker container or Lima VM on it, on your own Hetzner, DigitalOcean or SSH server, or in a cloud sandbox that starts when you press Send and is removed when you archive. <a href="/features/machines#topology">See every place a session can run →</a>',
      html: pickerOrbitHTML({ plate: true, crop: 'presets', label: 'Machine providers in the picker' }),
    },

    {
      type: 'custom',
      id: 'sync-and-workers',
      eyebrow: 'SYNC & COMPUTE POOL',
      title: 'Keep your repo in sync across machines, and send heavy commands to a&nbsp;pool.',
      lede: 'You and your agent keep editing on your laptop while Happier keeps the same repo in sync on your other machines. Tests, typechecks, builds and searches run on whichever worker is free, and every result comes straight back, so your laptop stays cool and quiet. <a href="/features/remote-workspaces#worker-pool">Set up a worker pool →</a>',
      html: workerPoolHTML({ id: 'agents-pool' }),
      mount: mountWorkerPool,
    },

    {
      type: 'custom',
      id: 'attention-routing',
      eyebrow: 'STEP AWAY · ONLY HEAR WHEN IT MATTERS',
      title: 'Step away. Only hear about the decisions that are&nbsp;yours.',
      lede: 'Turn on the optional Approval reviewer to handle eligible routine permission prompts inside your configured ceiling. Pushes, deploys, credential requests, destructive commands, and user questions still wait for you in Needs you, on your desktop notch, iOS Live Activities, and phone.',
      html: attentionRoutingHTML(),
      mount: mountAttentionRouting,
    },

    {
      type: 'custom',
      id: 'tools-skills',
      eyebrow: 'CONFIGURE ONCE, USE EVERYWHERE',
      title: 'Set up MCP tools once. Choose which sessions get&nbsp;them.',
      lede: 'Set up MCP tools once. Choose where they run, which compatible sessions get them, and what each tool may do, or adopt what\'s already on your machines.',
      html: toolsHubHTML(),
      mount: mountToolsHub,
    },

    {
      type: 'tabs',
      id: 'session-tools',
      eyebrow: 'INSIDE EVERY SESSION',
      title: 'Everything you need from first prompt to merged&nbsp;PR.',
      lede: 'Pick a capability below to inspect how Happier handles diffs, attachments, bulk actions, permissions, and session sharing.',
      items: [
        { id: 'review-changes', label: 'Diffs & PRs', icon: 'review', pic: { r11: 'agents/review', size: DESK, crop: [1230, 220, 1560, 1480], alt: 'A walkthrough of a session’s changes: a diff of SettingsSheet.tsx, a Codex finding with Accept, Defer and Reject, and a draft line comment for the agent.' }, title: 'Review diffs, comment on lines, and open PRs.', text: 'Inspect changes by turn or session, leave line comments for your agent to fix, and open pull requests on GitHub, GitLab, Bitbucket, or Azure DevOps.',
          points: [
            'Inspect diffs by turn or across the full session with side-by-side findings',
            'Leave line comments for your agent to fix in place',
            'Create, check out, and link pull requests on GitHub, GitLab, Bitbucket, or Azure DevOps',
          ] },
        { id: 'context-prompts', label: 'Attachments & prompts', icon: 'bookmark', pic: { r11: 'agents/composer-refs', size: DESK, crop: [960, 700, 1600, 1160], alt: 'The composer’s @ picker listing recent sessions, files, a failed workflow run and a pull request, above a message with two attached images.' }, title: 'Attach files, issues, errors, and prompt templates.', text: 'Type @ for files, $ for reusable Skills, and / for saved prompt templates, or drop GitHub issues, Sentry errors, and logs straight into the composer.',
          points: [
            'Type @ for files, recent sessions, or PRs, $ for Skills, and / for saved prompt templates',
            'Drop screenshots, logs, GitHub issues, and Sentry errors directly into the composer',
            'Reuse the same Skills and prompt templates across every installed agent',
          ] },
        { id: 'bulk-compose', label: 'Bulk compose', icon: 'chat', pic: { r11: 'agents/bulk-compose', size: DESK, crop: [940, 100, 1760, 1360], alt: 'One message sent to six sessions: two not sent with Retry, one waiting for approval, one restarting, two sent and one skipped, with Retry failed.' }, title: 'Message and update dozens of sessions at once.', text: 'Select multiple sessions across different agents, send one follow-up or switch models and permissions in bulk, and retry any failed row individually.',
          points: [
            'Select dozens of sessions across different agents and machines at once',
            'Send one follow-up or update models and permission modes in a single pass',
            'Track per-row status and retry any failed or skipped session individually',
          ] },
        { id: 'permission-modes', label: 'Permissions', icon: 'lock', pic: { r11: 'agents/perm-modes', size: DESK, crop: [960, 360, 1600, 1120], alt: 'The permission mode menu: Default asks before editing files or running commands, Read only, Auto edits without asking, and YOLO runs everything without asking.' }, title: 'Control every tool with permission modes and an AI reviewer.', text: 'Switch between Read-only, Default, Auto, YOLO, and Plan modes, or let an AI approval reviewer handle routine prompts and escalate only risky actions.',
          points: [
            'Switch per session between Read-only, Default, Auto, YOLO, and Plan modes',
            'Let an AI approval reviewer clear routine prompts while escalating risky actions',
            'Keep subagents strictly within their lead session’s permission ceiling',
          ] },
        { id: 'fork-move-share', label: 'Fork, move & share', icon: 'branch', pic: { r11: 'agents/fork-share', size: DESK, crop: [1480, 110, 1380, 680], alt: 'A session’s menu: Fork, Move to another machine, Share with a teammate who can steer, and Run on a teammate’s computer.' }, title: 'Fork turns, move across machines, or share live.', text: 'Fork any conversation to test a second approach, move a live session to your VPS, share with Can view or Can steer, or run one session on a teammate\'s Temporary Computer.',
          points: [
            'Fork from any turn to explore an alternate approach without touching the original thread',
            'Move a live session onto another machine or VPS without losing its transcript',
            'Share live with Can view or Can steer, or run one session on a teammate’s Temporary Computer',
          ] },
      ],
    },

    {
      type: 'bars',
      id: 'rotation',
      eyebrow: 'UNINTERRUPTED RUNS',
      title: 'Switch accounts before hitting a usage&nbsp;limit.',
      lede: 'New Claude Code and Codex pools switch accounts automatically, early at 15% remaining by default, to the next account in the pool that still has quota. The request in flight finishes, then the turn continues on that account without a restart. Live quota gauges stay in the composer.',
      status: 'Your Codex session is on maya@mayapark.dev.',
      switchAt: 85, // the pool's default: move at 15% remaining, before the limit
      items: [
        { name: 'maya@mayapark.dev', plan: 'ChatGPT · Personal', pct: 74, state: 'active', reset: '2 h 10 min' },
        { name: 'maya@northstar.studio', plan: 'ChatGPT · Work', pct: 31, reset: '4 h 40 min' },
        { name: 'oncall@northstar.studio', plan: 'ChatGPT · On-call', pct: 12, reset: '6 days' },
      ],
      note: 'Expiring first: the pool spends the quota that resets soonest. Composer gauges show what’s left, and if every account runs out, the session can wait and pick up again at the first reset.',
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'EVEN MORE BUILT IN',
      title: 'Everything else you need when running agents all&nbsp;day.',
      items: [
        { icon: 'review', href: '/features/reviews', title: 'Reviews and second opinions', text: 'Ask for a read-only second opinion, or run CodeRabbit, DeepSec, RoboRev and your own agents in rounds.' },
        { icon: 'workflow', href: '/features/workflows#in-session', title: 'Workflows, saved or one-off', text: 'Save Workflows for schedules and events, or let an agent run one on the fly inside the session.' },
        { icon: 'sessions', href: '/features/sessions', title: 'Queue, steer and side questions', text: 'Keep talking while the agent works, ask on the side with /btw, and move a session to another machine.' },
        { icon: 'plan', href: '/features/boards', title: 'Session Board and Companion', text: 'Charts, notes and live widgets an agent posts, pinned beside the chat.' },
        { icon: 'key', href: '/features/machines#places', title: 'Temporary computer', text: 'Run one session on a teammate’s computer after they approve it; it stops when the session ends.' },
        { icon: 'agent', href: '/features/bots', title: 'Bots', text: 'Long-running agents that keep working on a queue or a schedule.' },
        { icon: 'issue', href: '/features/issues', title: 'Issues and PRs to agents', text: 'Hand an issue or an error to an agent and get a pull request back.' },
        { icon: 'cloud', href: '/features/machines', title: 'Local & cloud sandboxes', text: 'Run sessions on your laptop, local VMs/containers, cloud servers, or on-demand cloud sandboxes.' },
        { icon: 'folder', href: '/features/remote-workspaces', title: 'Remote workspaces & sync', text: 'Open supported Linux SSH or Coder folders as Projects with a temporary helper, sync repos, and offload heavy commands to worker pools.' },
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
      eyebrow: 'UNDER THE HOOD',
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
        ['Which coding agents work with Happier?', `Happier bundles ${NAMED_AGENTS.length} coding agents: Claude Code, Codex, Antigravity, OpenCode, Cursor CLI, GitHub Copilot, Grok, Devin, Factory Droid, Auggie, Qwen Code, Kimi, Kiro, Kilo, CodeBuddy, FX, Pi, Oh My Pi and Muse among them, plus ${REVIEW_ENGINES.length} review engines: CodeRabbit, DeepSec, RoboRev and Clawpatch. Custom ACP adds any other ACP-compatible CLI.`],
        ['Do I pay Happier for model tokens?', 'No. Happier does not resell tokens or proxy your model requests. Each agent runs on your machine with the subscription, sign-in or API key you already have, or with a provider you connect such as OpenRouter, Ollama or LM Studio.'],
        ['Can I ask the agent something without interrupting it?', 'Yes. Type /btw and your question. The answer appears in a small panel above the composer while the main turn keeps running, and nothing is added to the main chat. With the session’s own agent it forks the conversation, so it knows the work so far; it uses read-only tools by default. Continue it as a side chat or add the answer to your next message. <a href="/features/sessions#side-questions">See side questions</a>.'],
        ['Can I switch from Claude Code to Codex mid-conversation?', 'Yes. Pick another agent in the Agent picker and send your next message. The session keeps its id, transcript and permissions, the new agent gets a recap, and switching back resumes the original agent’s own session.'],
        ['Can I bring my existing Claude Code or Codex sessions?', 'Yes. Happier lists the Claude Code, Codex and OpenCode sessions you started outside it. Open one directly, import it to keep it in sync, take over one still running in a terminal, or start a new Happier session from any Resume ID.'],
        ['Can I undo what an agent changed?', 'Yes. Roll code back to a checkpoint, roll a Codex conversation back to an earlier message (it returns as an editable draft), use Claude’s own /checkpoints and /rewind, fork at any message, or discard a single change.'],
        ['Can Claude Code delegate work to Codex or Antigravity?', 'Yes. Any session can launch Happier native subagents on any installed agent: Review, Plan, Delegate or Second opinion, each with its own model and account. A Claude Code session can run a Codex, Antigravity, OpenCode or another Claude subagent, and its result comes back into the same thread.'],
        ['What’s the difference between a subagent and a separate session?', 'A separate Session is a full conversation of its own, with its own transcript and worktree, on any of your machines. Sessions can message each other, and an Orchestrator session runs its workers this way. A Happier native subagent lives inside the session that launched it: it runs beside the lead, stays within its permissions, and reports back to the lead’s thread without opening another conversation.'],
        ['Can an agent run a whole multi-step job with several agents?', 'Yes. An agent in any session can start a one-off Workflow on the fly: research with Claude Code, implement, then have Codex and Antigravity review side by side and verify the fix. It starts under your usual approval rules, and the results come back to the session. <a href="/features/workflows#in-session">See one-off Workflows</a>.'],
        ['Does it use the MCP servers and skills I already have?', 'Yes. Happier finds the MCP servers and skills already configured for your agents on each machine. Adopt one, choose where it runs and which compatible sessions get it, and set per-tool Off, Ask or Allow.'],
        ['What happens when my Claude or Codex account hits its usage limit?', 'New pools switch accounts automatically before the active account hits its limit, at 15% remaining by default, as long as another account in the pool still has quota. The request in flight finishes, and the next request continues the same turn on that account without a restart. A plain rate limit waits for its reset instead of switching, and if every account runs out, the session can wait for a reset.'],
        ['Will I get notified when an agent needs me?', 'Yes. Happier sends a notification when an agent finishes, asks a question or needs approval, and collects open questions in Needs you. Answer from the iOS, Android, web or desktop app, or inline from the desktop notch.'],
        ['Can an agent run on a teammate’s computer?', 'Yes, with a temporary computer. Your teammate reviews and approves a verified Happier Runner, and one session runs on their machine. When it ends, the Runner stops with it.'],
        ['Is it safe to let agents spawn subagents?', 'Subagents never exceed their lead’s permission ceiling, agent-started work is depth-capped, and anything set to ask first waits for your approval. Agents run on your own machines and transcripts are end-to-end encrypted.'],
      ],
    },
  ],

  close: {
    title: 'Bring every coding agent into one&nbsp;workspace.',
    text: `Join the 0.3 alpha list for agent switching, orchestrator sessions and ${NAMED_AGENTS.length} bundled coding agents, plus an invite to #0-3-alpha on Discord.`,
    gaTitle: 'Bring every coding agent into one&nbsp;workspace.',
    gaText: 'Open source, MIT-licensed, running Claude Code, Codex, Antigravity, OpenCode, Cursor and any ACP agent on machines you control.',
  },
};
