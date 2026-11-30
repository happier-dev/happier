// Code Mode, the classic tool loop against one script. Shared by /features/agents (#code-mode) and /features/plugins
// (#code-mode), so both pages render this one component. Usage in a custom section:
//   html: codeModeHTML({ more: true }), mount: mountCodeMode     (`more` adds the link to /features/plugins#code-mode)
// The markup links its own stylesheet (/r11/styles/components/code-mode.css).
//
// One question that classically takes six model round trips (Sentry, GitHub, Happier), each pouring raw tool output into
// the context, becomes one script the agent writes and runs in a single step: the calls run on your machine, the script
// filters, and only the answer returns. Both lanes play side by side while on screen and share one context-meter scale.
// Truth: .project/plans/2026-11-26-code-mode (mcp.<server>.<tool>() and happier.<action>() inside scripts, secrets stay in
// the Session host, per-call approvals hold, Script card with nested calls), `happier tools run`
// (apps/cli/src/cli/commands/toolsRun.ts), native Code Mode for Claude and Codex in Settings → Agents. Figures are this
// example's, labelled on the page.
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const glyph = (it, size) =>
  it.mark ? dotMark(it.mark, size) : dotIcon(it.icon, size);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const AGAIN =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';

const ASK =
  'Checkout errors spiked today. Which open PR likely caused them, is its CI green, and how many machines can take a repro?';
const SENTRY = { mark: 'sentry', name: 'Sentry' };
const GITHUB = { mark: 'github', name: 'GitHub' };
const HAPPIER = { icon: 'machines', name: 'Happier' };
const LOOP = [
  { ...SENTRY, what: 'Search new issues', note: '212 issues', kb: 38 },
  {
    ...SENTRY,
    what: 'Read the top issue',
    note: 'with its stack trace',
    kb: 9,
  },
  { ...GITHUB, what: 'List open pull requests', note: '14 PRs', kb: 21 },
  { ...GITHUB, what: 'Read every PR’s changed files', note: '14 PRs', kb: 25 },
  { ...GITHUB, what: 'Check CI on the suspect PR', note: '#482', kb: 6 },
  { ...HAPPIER, what: 'List your machines', note: 'and who is free', kb: 4 },
];
const LOOP_KB = LOOP.reduce((n, r) => n + r.kb, 0);
const CALLS = [
  { ...SENTRY, n: 2 },
  { ...GITHUB, n: 16 },
  { ...HAPPIER, n: 1 },
];
const CALL_N = CALLS.reduce((n, c) => n + c.n, 0);
const ANSWER_KB = 0.1;
// The first and last lines of the script, as the agent writes it. Quiet ink, no editor chrome.
const SCRIPT = [
  'const issue = await mcp.sentry.search_issues(…)',
  'const prs = await mcp.github.list_pull_requests(…)',
  '…',
  'return { suspect, ci, machines }',
];
const ANSWER = [
  ['Suspect', '#482 Retry checkout on 409'],
  ['CI', 'failing'],
  ['Machines free', '3'],
];

const FACTS = [
  [
    'key',
    'Your keys stay with Happier',
    'The script never sees a token. Each call goes back through your session, where Happier signs in and redacts the result.',
  ],
  [
    'check',
    'Approvals still hold',
    'A tool set to Ask still asks, mid-script, on desktop or phone. Every inner call shows in one Script card.',
  ],
  [
    'file',
    'Only the answer comes back',
    'Raw tool output stays inside the script. The model reads what the script returns.',
  ],
];
const WHERE = [
  { mark: 'claude', label: 'Claude Code', how: 'Native' },
  { mark: 'codex', label: 'Codex', how: 'Native' },
  { mark: 'antigravity', label: 'Antigravity', how: 'happier tools run' },
  { mark: 'opencode', label: 'OpenCode', how: 'happier tools run' },
  { mark: 'cursor', label: 'Cursor', how: 'happier tools run' },
];

const meter = (kb, label) => `<footer class="cmx__ctx">
        <p><span>Raw tool output in context</span><b><span${label ? ` ${label}` : ''}>${kb}</span> KB</b></p>
        <span class="cmx__bar" aria-hidden="true"><i style="--w:${Math.max(kb / LOOP_KB, 0.006)}"${label ? ' data-cmx-bar' : ''}></i></span>
      </footer>`;

export const codeModeHTML = ({
  more = false,
} = {}) => `<link rel="stylesheet" href="/r11/styles/components/code-mode.css"><div class="cmx" data-cmx>
    <div class="cmx__top" data-quiet>
      <p class="cmx__ask"><span>You ask</span>${esc(ASK)}</p>
      <button type="button" class="ed-bars__replay" data-cmx-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate cmx__stage" data-palette="indigo" data-disc="0.5,0.24,1.0"><canvas class="art" aria-hidden="true"></canvas>
      <section class="cmx__lane cmx__lane--loop" aria-label="Without Code Mode: ${LOOP.length} model round trips, ${LOOP_KB} KB of raw tool output">
        <header class="cmx__lh"><span>Without Code Mode</span><p class="cmx__turns"><b data-cmx-n>${LOOP.length}</b> model turns</p></header>
        <ol class="cmx__trips">
          ${LOOP.map(
            (r, i) => `<li class="cmx__trip" data-at="${i + 1}">
            <span class="cmx__i">${i + 1}</span>${glyph(r, 18)}
            <span class="cmx__what"><b>${esc(r.what)}</b><small>${esc(r.name)} · ${esc(r.note)}</small></span>
            <em>+${r.kb} KB</em>
          </li>`,
          ).join('')}
          <li class="cmx__trip cmx__trip--end" data-at="${LOOP.length}"><span class="cmx__i">${LOOP.length + 1}</span><span class="cmx__what"><b>Reads all ${LOOP_KB} KB back, then answers</b></span></li>
        </ol>
        ${meter(LOOP_KB, 'data-cmx-kb')}
      </section>
      <section class="cmx__lane cmx__lane--code" aria-label="With Code Mode: one model turn, ${ANSWER_KB} KB back">
        <header class="cmx__lh"><span>With Code Mode</span><p class="cmx__turns"><b>1</b> model turn</p></header>
        <ol class="cmx__flow">
          <li class="cmx__step" style="--i:0"><b>Writes one short script</b>
            <pre class="cmx__code" aria-label="The first and last lines of the script"><code>${SCRIPT.map((l) => esc(l)).join('\n')}</code></pre></li>
          <li class="cmx__step" style="--i:1"><b>Runs every call on your machine</b>
            <p class="cmx__calls">${CALLS.map((c) => `<span>${glyph(c, 18)}${esc(c.name)}<small>×${c.n}</small></span>`).join('')}</p>
            <small class="cmx__sub">${CALL_N} calls, filtered inside the script</small></li>
          <li class="cmx__step" style="--i:2"><b>Only the answer comes back</b>
            <dl class="cmx__answer">${ANSWER.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></li>
        </ol>
        ${meter(ANSWER_KB, '')}
      </section>
    </div>
    <p class="cmx__note">Same ${CALL_N} tool calls either way. Figures from this example; savings depend on the tools and how much they return.</p>
    <div class="cmx__foot">
      <ul class="cmx__facts">${FACTS.map(([icon, t, d]) => `<li>${dotIcon(icon, 20)}<b>${t}</b><span>${d}</span></li>`).join('')}</ul>
      <div class="cmx__where">
        <p><b>Works with your agents.</b> Native for Claude Code and Codex: switch it on in Settings → Agents. Any agent with a shell runs the same scripts through <code>happier tools run</code>.</p>
        <ul>${WHERE.map((w) => `<li>${dotMark(w.mark, 20)}<span><b>${w.label}</b><small>${w.how}</small></span></li>`).join('')}</ul>
        ${more ? '<a class="cmx__more" href="/features/plugins#code-mode">On-demand MCP servers and Code Mode in depth<span aria-hidden="true"> →</span></a>' : ''}
      </div>
    </div>
  </div>`;

export function mountCodeMode(sec) {
  const root = sec.querySelector('[data-cmx]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const trips = [...root.querySelectorAll('.cmx__trip')];
  const stage = q('.cmx__stage'),
    bar = q('[data-cmx-bar]'),
    kb = q('[data-cmx-kb]'),
    n = q('[data-cmx-n]');
  const LAST = LOOP.length;
  let step = LAST,
    timer = 0,
    visible = false;
  // Without JS (and with reduced motion) the final state stands: six turns, 103 KB. Armed, the loop plays turn by turn
  // while the Code Mode lane lands in its one step.
  const render = () => {
    trips.forEach((t) => t.toggleAttribute('data-on', +t.dataset.at <= step));
    const used = LOOP.slice(0, step).reduce((s, r) => s + r.kb, 0);
    bar.style.setProperty('--w', String(Math.max(used / LOOP_KB, 0.006)));
    kb.textContent = String(used);
    n.textContent = String(step);
  };
  const tick = () => {
    clearTimeout(timer);
    if (!visible || step >= LAST) return;
    timer = setTimeout(
      () => {
        step += 1;
        render();
        tick();
      },
      step === 0 ? 700 : 950,
    );
  };
  const play = () => {
    clearTimeout(timer);
    if (reduced()) {
      step = LAST;
      render();
      return;
    }
    root.removeAttribute('data-play');
    void root.offsetWidth;
    root.setAttribute('data-play', '');
    step = 0;
    render();
    tick();
  };
  q('[data-cmx-replay]').addEventListener('click', play);
  if (reduced()) return;
  root.setAttribute('data-armed', '');
  step = 0;
  render();
  let started = false;
  new IntersectionObserver(
    ([e]) => {
      visible = e.isIntersecting;
      if (visible && !started) {
        started = true;
        play();
      } else if (visible) tick();
      else clearTimeout(timer);
    },
    { threshold: 0.3 },
  ).observe(stage);
}
