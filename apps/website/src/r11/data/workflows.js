// Round 11 · Workflows v9. Copy: the locked Copy Sheet r11/copy/workflows.md, verbatim. Accuracy and structure:
// r11/briefs/workflows-complete-inventory.md §3. Composition: centred hero over one "Prepare a release" Run → the 48px
// dotted brand wall (#workflows-wall) → the 18-row `gets` index in five jobs (#gets) → the Plain-English Sentence builder
// with Live events (#sentence) → the approval-gated `loop` over one Run (#one-run) → three alternating spotlights with
// R11's own 2× exports (#describe, #action-checks, #automations-everywhere) → the ten built-in patterns, picked in place
// (#patterns) → starter and Session-habit recipe cards (#recipes) → four Ship & operate tabs, one whole visual or real
// JSON/CLI panel each (#more) → fifteen linked extras → the four-row ledger (#specs) → thirteen FAQs (JSON-LD synced by the
// renderer) → the close. R12: the headline story, "The multi-agent workflows people love in Claude, for every agent" (`custom`,
// #in-session), now leads the page right after the brand wall and plays the one-off journey in a Claude Code session:
// ask → approve the drafted four-stage plan → watch, steer or pause each step → one result back, or Save as Workflow. Truth: host Action workflow.run.start (inline definition, origin Session,
// per-step agentTarget, ordinary start approval) and the built-in Workflows skill ("reusable and one-off Workflows").
//
// Only DEV and PREVIEW capabilities appear, labelled 0.3. PLAN/PROP rows (inventory §3: D16, D26, D27, E8, E18, G12, G13,
// H13, H14, I6, J11) stay off the page. Before-Action checks "run before" an Action. Workflows are JSON.
// Inbound webhooks appear only as the developer-preview signed GitHub delivery (verify, rotate the secret, replay a dead
// letter; docs extras/automations "Setting up durable push"), worded the same as Software factory. No capacity, timeout or budget promises. Agent rows name Antigravity.
import { BUILTIN_WORKFLOW_COUNT, WORKFLOW_STARTERS } from '../generated/workflow-starters.js';
import { icon as auiIcon, mark as auiMark, spin as auiSpin, state as auiState, head as auiHead, you as auiYou, say as auiSay, ok as auiOk, tools as auiTools, composer as auiComposer, run as auiRun, row as auiRow, group as auiGroup, btn as auiBtn, notice as auiNotice } from '../engines/aui.js';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { stepRailHTML, armStepRail, stepTabIds } from '../engines/step-rail.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { reserveIn, reserveHTML } from '../engines/reserve.js';

const RUN = { lab: 'workflows/page-P1-read', size: [2880, 1880] };
const ACTIVITY = { lab: 'workflows/act-A1', size: [2880, 1880] };
const SENTENCE = { lab: 'workflows/sent-step1', size: [2880, 1880] };
const REVIEW = { lab: 'workflows/review-V1', size: [2880, 1880] };
// Round 11's own 2× exports (r11/media/workflows): the Flow-view editor (workflows `?c=flow&v=F2&s=edit`), the before-Action
// trigger and the Environment's Automations (workflow-events `?c=actrig|automations&v=v&s=before|env&vp=wide`), the failed
// Run (workflows/run.html `?c=run&v=R1&s=failed`) and the phone review sheet (`?c=rsheet&v=R4`, carrying the shipped
// "Generate result and continue" label). No personal names or internal hostnames; every crop keeps the lab's "new" pill out of frame.
const FLOW = { r11: 'workflows/flow-F2-edit', size: [2880, 1880] };
const BEFORE = { r11: 'workflows/actrig-before', size: [2880, 2160] };
const ENV = { r11: 'workflows/automations-env', size: [2880, 3142] };
const FAILED = { r11: 'workflows/run-R1-failed', size: [2880, 1880] };
const PHONE_REVIEW = { r11: 'workflows/rsheet-R4', size: [780, 1688] };

// The whole Run: header, Map | Steps | Activity, Step 1, the If → Step 2 repair, Step 3 waiting, "Review the result".
const WHOLE_RUN = [880, 28, 1628, 1468];
// Activity: header, tabs and all seven timeline rows (If, repair, three changelog lanes, review), ending on empty canvas.
const TIMELINE = [880, 28, 1628, 988];
// Sentence view: the title row with Edit with an agent and Run now, the trigger sentence and Step 1, ~50px all round.
const TRIGGER = [952, 140, 1624, 1036];
// Steps 1 and 2 with the If between them, stopping on the gap above Step 3.
const REPAIR = [880, 260, 1628, 872];
// R13: the review drawer alone (Step 2 · Changelog lane, Waiting for your review, the result's Version, Summary and
// Highlights, Use this result and Generate result and continue), so the controls the text names are readable.
const HELD = [1990, 40, 890, 1500];
// The Flow view: title row with Unsaved changes · Save and Run now, the graph with its If branch and review loop, and the
// Step inspector; the sidebar is cut away.
const GRAPH = [504, 0, 2376, 1880];
// The failed Run: Run again and Retry step, the failure sentence, the lanes, and What went wrong with its own Retry step.
const FAILURE = [496, 0, 2384, 1520];
// The Pre-deploy checks trigger card (Before an Action, Wait for its result, Refuse / Let a person approve) and Step 1.
const GUARD = [904, 80, 1736, 1736];
// The Production Environment's Automations section, through "Also runs here".
const ENV_AUTOMATIONS = [1024, 1812, 1468, 1000];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => { const size = +c.dataset.size; paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 }); });
const paintAll = (root) => { paintMarks(root, theme()); paintIcons(root); };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const more = (href, label) => `<a class="wf-more" href="${href}">${label}<span aria-hidden="true"> →</span></a>`;
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const PLUS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/* ── Say when. Say what. (#sentence) ────────────────────────────────────────────────────────────────────────────────────
   The 0.3 Sentence builder as an illustration: three pickers write "When ⟨event⟩ ⟨scope⟩, ⟨verb⟩", the step card under the
   sentence follows the verb, and the Live events rail turns something that just happened into the trigger (Add to this
   workflow). Save says what it saves: a one-step Workflow. It plays itself while on screen until the first press.
   Styles live in /features/workflows (.wfs). */
const tok = (k, v) => `<span class="wfs__tok">↵ ${k} · <b>${v}</b></span>`;
const TRIG = {
  pr: { label: 'A pull request opens', mark: 'github', when: 'When a pull request opens', one: 'in northstar/happier', any: 'in any repository you can see', ask: `Review ${tok('Event', 'Pull request')} and list what should change before it merges.`, cmd: 'pnpm lint && pnpm test' },
  checks: { label: 'Checks fail', mark: 'github', when: 'When checks fail', one: 'on northstar/happier', any: 'on any repository you can see', ask: `Find why ${tok('Event', 'Check')} failed on ${tok('Event', 'Branch')} and propose the smallest fix.`, cmd: 'pnpm test --changed' },
  health: { label: 'A health check fails', icon: 'pulse', when: 'When a health check fails', one: 'for api', any: 'for any health check you can see', ask: `${tok('Event', 'Check')} is failing. Read the service logs and find the cause.`, cmd: './scripts/collect-logs.sh' },
  turn: { label: 'This turn finishes', icon: 'sessions', when: 'When a turn finishes', one: 'in this session, Fix login', any: 'in any session you can see', ask: `Run the tests for the files changed in ${tok('Event', 'Turn')} and report what fails.`, cmd: 'pnpm test auth' },
  deploy: { label: 'Before a deploy', icon: 'rocket', when: 'Before a deploy', one: 'to Production', any: 'to any environment you can see', before: true, ask: `Run the release tests on ${tok('Action', 'Version')}. Pass only if every test passes; otherwise say which failed.`, cmd: 'pnpm test:release' },
  schedule: { label: 'Weekdays at 9:00', icon: 'clock', when: 'Every weekday at 9:00', noScope: true, ask: 'Summarize yesterday’s merged pull requests and the issues still open, then tell me what needs a decision.', cmd: './scripts/morning-report.sh' },
};
const VERB = {
  start: { label: 'Start a session', say: 'start a session' },
  command: { label: 'Run a command', say: 'run a command' },
  message: { label: 'Send a message', say: 'send a message to Fix login' },
  another: { label: 'Another step', say: 'then add another step' },
};
const EVENTS = [
  { trig: 'checks', mark: 'github', title: 'Checks failed', meta: 'northstar/happier · #1482 · 2 min ago' },
  { trig: 'health', icon: 'pulse', title: 'Health check down', meta: 'api · /health · 14:31' },
  { trig: 'turn', icon: 'sessions', title: 'Turn finished', meta: 'Fix login · just now' },
];
const seg = (name, label, opts, on) => `<div class="wfs__pk"><span class="wfs__pkl" id="wfs-${name}-l">${label}</span><div class="wfs__opts" role="radiogroup" aria-labelledby="wfs-${name}-l" data-wfs-group="${name}">${opts.map(([v, l]) => `<button type="button" role="radio" aria-checked="${v === on}" tabindex="${v === on ? 0 : -1}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
const wfsSentence = (st) => {
  const t = TRIG[st.trig], where = t.noScope ? '' : ` ${t[st.scope]}`;
  const verb = VERB[st.verb].say;
  return t.before ? `${t.when}${where}, wait for its result and ${verb}.` : `${t.when}${where}, ${verb}.`;
};
const wfsChip = (txt, cls = '') => `<span class="wfs__chip${cls}">${txt}</span>`;
/** The sentence and the step card for one choice of trigger, scope and verb (the builder renders them; the ghosts reserve them). */
const wfsSentenceHTML = (st) => {
  const t = TRIG[st.trig], chip = wfsChip;
  const lead = t.before ? 'Before a deploy' : t.when.replace(/^When /, '');
  return `${t.before ? '' : '<span class="wfs__w">When</span> '}${chip(`${t.mark ? dotMark(t.mark, 14) : dotIcon(t.icon, 14)}${esc(lead)}`, ' wfs__chip--trig')}${t.noScope ? '' : ` ${chip(esc(t[st.scope]), st.scope === 'any' ? ' wfs__chip--any' : '')}`}${t.before ? ' <span class="wfs__w">wait for its result and</span>' : ''} ${chip(esc(VERB[st.verb].label.toLowerCase()), ' wfs__chip--verb')}${st.verb === 'start' || st.verb === 'message' ? ' <span class="wfs__w">→ reports</span> ' + chip(st.verb === 'start' ? 'Start a session · Reply' : 'Fix login · Reply') : ''}`;
};
const wfsStepHTML = (st) => {
  const t = TRIG[st.trig];
  return st.verb === 'command'
      ? `<div class="wfs__sh">${dotIcon('terminal', 14)}<b>Run a command</b><small>on MacBook Pro</small></div><pre class="wfs__cmd">$ ${esc(t.cmd)}</pre><p class="wfs__sm">The event arrives as JSON on stdin. Its values never become command text.</p>`
      : st.verb === 'another'
        ? `<div class="wfs__sh">${dotIcon('plan', 14)}<b>Add another step</b><small>opens the editor</small></div><p class="wfs__ask">An Agent step, a command, Wait for you, Run a workflow, or any Happier Action.</p>`
        : `<div class="wfs__sh">${dotMark('claude', 14)}<b>${st.verb === 'message' ? 'Send a message to Fix login' : 'Claude'}</b><small>${st.verb === 'message' ? 'into the session you already have' : 'Opus 5.5 · new session'}</small></div><p class="wfs__ask">${t.ask}</p>`;
};
/* Every choice the builder can show: the sentence, the step card and the caption reserve the largest (engines/reserve.js),
   added on the client because there are dozens. */
const WFS_STATES = Object.keys(TRIG).flatMap((trig) => ['one', 'any'].flatMap((scope) => Object.keys(VERB).map((verb) => ({ trig, scope, verb }))));
const WFS_SAY = {
  edit: (st) => `${wfsSentence(st)} Press Save to keep it.`,
  added: (st, e) => `Added “${e.title}” as the trigger. ${wfsSentence(st)}`,
  saved: (st) => `Saved as a one-step Workflow: ${wfsSentence(st)} Open it in Steps or Flow any time.`,
  start: (st) => `${wfsSentence(st)} Change any part, or add a live event.`,
};
const wfsSays = () => WFS_STATES.flatMap((st) => [WFS_SAY.edit(st), WFS_SAY.saved(st), WFS_SAY.start(st), ...EVENTS.filter((e) => e.trig === st.trig && st.scope === 'one').map((e) => WFS_SAY.added(st, e))]);
// The server HTML is the builder's first state (WFS_START), with every state's sentence, step and caption reserved
// (engines/reserve.js), so the window has its final height before the script arrives and never moves as it plays.
const WFS_START = { trig: 'pr', scope: 'one', verb: 'start' };
const sentenceHTML = () => `<div class="wfs" data-wfs>
    <div class="wfs__top" data-quiet><button type="button" class="ed-bars__replay" data-wfs-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate wfs__stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="wfs__win" aria-label="The Sentence builder">
        <div class="wfs__bar">${dotIcon('workflow', 20)}<span class="wfs__ttl"><b>Automate…</b><small>A one-step Workflow · MacBook Pro · ~/code/happier</small></span></div>
        <p class="wfs__sentence ed-reserve" data-wfs-sent><span data-wfs-sentence>${wfsSentenceHTML(WFS_START)}</span>${reserveHTML(WFS_STATES.map(wfsSentenceHTML))}</p>
        <div class="wfs__step ed-reserve" data-wfs-stepbox><div data-wfs-step>${wfsStepHTML(WFS_START)}</div>${reserveHTML(WFS_STATES.map(wfsStepHTML), 'div')}</div>
        <div class="wfs__pickers">
          ${seg('trig', 'When', Object.entries(TRIG).map(([k, t]) => [k, t.label]), 'pr')}
          ${seg('scope', 'Where', [['one', 'This one'], ['any', 'Any you can see']], 'one')}
          ${seg('verb', 'Then', Object.entries(VERB).map(([k, v]) => [k, v.label]), 'start')}
        </div>
        <div class="wfs__foot"><span class="wfs__saves">Saves as a workflow</span><code data-wfs-sum>${esc(wfsSentence(WFS_START).replace(/\.$/, ''))}</code><button type="button" class="wfs__save" data-wfs-save>Save</button></div>
      </figure>
      <aside class="wfs__events" aria-label="Live events">
        <p class="wfs__h"><i></i>Live events</p>
        <ul>${EVENTS.map((e, i) => `<li class="wfs__ev">${e.mark ? dotMark(e.mark, 22) : dotIcon(e.icon, 22)}<span><b>${esc(e.title)}</b><small>${esc(e.meta)}</small></span><button type="button" class="wfs__add" data-wfs-add="${i}" aria-pressed="false" aria-label="Add ${esc(e.title)} to this workflow">${PLUS}<span>Add to this workflow</span></button></li>`).join('')}</ul>
      </aside>
    </div>
    <div class="wfs__foot2" data-quiet><p class="wfs__status ed-reserve" data-wfs-say><span aria-live="polite" data-wfs-status>${esc(WFS_SAY.start(WFS_START))}</span>${reserveHTML(wfsSays().map(esc))}</p><p class="wfs__note">Saved as a one-step Workflow. Open it in Steps or Flow any time.</p></div>
  </div>`;

function mountSentence(sec) {
  const root = sec.querySelector('[data-wfs]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const st = { ...WFS_START };
  let saved = false, auto = 0, press = 0, autoplay = true, visible = false, beat = 0;
  const sentence = () => wfsSentence(st);
  const render = () => {
    const t = TRIG[st.trig];
    q('[data-wfs-sentence]').innerHTML = wfsSentenceHTML(st);
    q('[data-wfs-step]').innerHTML = wfsStepHTML(st);
    q('[data-wfs-sum]').textContent = sentence().replace(/\.$/, '');
    qa('[data-wfs-group]').forEach((g) => g.querySelectorAll('button').forEach((b) => { const on = b.dataset.v === st[g.dataset.wfsGroup]; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }));
    const scope = q('[data-wfs-group="scope"]'); scope.toggleAttribute('data-off', !!t.noScope); scope.querySelectorAll('button').forEach((b) => { b.disabled = !!t.noScope; });
    const save = q('[data-wfs-save]'); save.toggleAttribute('data-done', saved); save.innerHTML = saved ? `${CHECK}<span>Saved</span>` : 'Save';
    paintAll(root);
  };
  const say = (t) => { q('[data-wfs-status]').textContent = t; };
  const flash = () => { const s = q('[data-wfs-sent]'); s.classList.remove('is-flash'); void s.offsetWidth; s.classList.add('is-flash'); };
  const set = (k, v) => { st[k] = v; saved = false; render(); flash(); say(WFS_SAY.edit(st)); };
  const add = (i) => {
    const e = EVENTS[i]; st.trig = e.trig; st.scope = 'one'; saved = false;
    qa('[data-wfs-add]').forEach((b, k) => { b.setAttribute('aria-pressed', String(k === i)); b.querySelector('span').textContent = k === i ? 'Added' : 'Add to this workflow'; });
    render(); flash(); say(WFS_SAY.added(st, e));
  };
  const doSave = () => { saved = true; render(); say(WFS_SAY.saved(st)); };
  const take = () => { autoplay = false; clearTimeout(auto); clearTimeout(press); qa('.is-press').forEach((b) => b.classList.remove('is-press')); };

  qa('[data-wfs-group]').forEach((g) => {
    g.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b || b.disabled) return; take(); set(g.dataset.wfsGroup, b.dataset.v); });
    g.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
      e.preventDefault(); const bs = [...g.querySelectorAll('button:not(:disabled)')], i = bs.findIndex((b) => b.getAttribute('aria-checked') === 'true');
      const n = bs[(i + d + bs.length) % bs.length]; take(); set(g.dataset.wfsGroup, n.dataset.v); g.querySelector(`[data-v="${n.dataset.v}"]`).focus();
    });
  });
  qa('[data-wfs-add]').forEach((b) => b.addEventListener('click', () => { take(); add(+b.dataset.wfsAdd); }));
  q('[data-wfs-save]').addEventListener('click', () => { take(); doSave(); });

  // The self-playing demo: press the control, then take the step. Any real press stops it; Replay starts it again.
  const SCRIPT = [
    [() => q('[data-wfs-add="0"]'), () => add(0)],
    [() => q('[data-wfs-group="verb"] [data-v="command"]'), () => set('verb', 'command')],
    [() => q('[data-wfs-add="1"]'), () => add(1)],
    [() => q('[data-wfs-group="verb"] [data-v="start"]'), () => set('verb', 'start')],
    [() => q('[data-wfs-group="scope"] [data-v="any"]'), () => set('scope', 'any')],
    [() => q('[data-wfs-save]'), doSave],
  ];
  const tick = () => {
    clearTimeout(auto); clearTimeout(press);
    if (!autoplay || !visible || reduced() || beat >= SCRIPT.length) return;
    auto = setTimeout(() => {
      const [btn, act] = SCRIPT[beat], b = btn(); b.classList.add('is-press');
      press = setTimeout(() => { b.classList.remove('is-press'); act(); beat += 1; tick(); }, 380);
    }, beat ? 2400 : 1600);
  };
  const reset = () => {
    Object.assign(st, WFS_START); saved = false; beat = 0;
    qa('[data-wfs-add]').forEach((b) => { b.setAttribute('aria-pressed', 'false'); b.querySelector('span').textContent = 'Add to this workflow'; });
    render(); say(WFS_SAY.start(st));
  };
  q('[data-wfs-replay]').addEventListener('click', () => { autoplay = true; reset(); tick(); });
  reset();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) tick(); else { clearTimeout(auto); clearTimeout(press); } }, { threshold: 0.35 }).observe(q('.wfs__stage'));
}

/* ── Patterns in one click (#patterns) ────────────────────────────────────────────────────────────────────────────────
   The built-in Workflows as a picker: each tile carries a dotted shape of the pattern (who works, in what order, where
   you come in), and the panel under the grid explains the one you pick. Styles live in /features/workflows (.wfp). */
// Shapes on a 100×36 board: nodes [x, y, kind] (kind 'y' = you or the judge, drawn in sun) and dotted edges [a, b, bend].
const SHAPES = {
  loop: { n: [[12, 22], [42, 22], [70, 22, 'y'], [92, 22]], e: [[0, 1], [1, 2], [2, 1, -16], [2, 3]] },
  converge: { n: [[10, 8], [10, 18], [10, 28], [42, 18], [70, 18, 'y'], [92, 18]], e: [[0, 3], [1, 3], [2, 3], [3, 4], [4, 3, -14], [4, 5]] },
  panel: { n: [[10, 6], [10, 18], [10, 30], [52, 18], [90, 18, 'y']], e: [[0, 3], [1, 3], [2, 3], [3, 4]] },
  pr: { n: [[10, 18], [36, 18], [62, 18, 'y'], [90, 18]], e: [[0, 1], [1, 2], [2, 3]] },
  fresh: { n: [[12, 18], [50, 6], [50, 18], [50, 30], [90, 18, 'y']], e: [[0, 1], [0, 2], [0, 3], [1, 4, 6], [2, 4], [3, 4, -6]] },
  parallel: { n: [[8, 18], [34, 6], [34, 18], [34, 30], [62, 6], [62, 18], [62, 30], [90, 18, 'y']], e: [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 7], [5, 7], [6, 7]] },
  answer: { n: [[14, 18], [50, 18], [86, 18, 'y']], e: [[0, 1], [1, 2]] },
  debate: { n: [[22, 18], [66, 18], [92, 18, 'y']], e: [[0, 1, -14], [1, 0, -14], [1, 2]] },
  hunt: { n: [[8, 8], [24, 8], [40, 8], [8, 28], [24, 28], [40, 28], [70, 18], [92, 18, 'y']], e: [[2, 6], [5, 6], [6, 7]] },
  prreview: { n: [[10, 18], [46, 8], [46, 28], [90, 18, 'y']], e: [[0, 1], [0, 2], [1, 3], [2, 3]] },
};
const shapeSVG = (k) => {
  const s = SHAPES[k];
  const path = ([a, b, bend = 0]) => {
    const [x1, y1] = s.n[a], [x2, y2] = s.n[b];
    if (!bend) return `M${x1} ${y1}L${x2} ${y2}`;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 + bend * (x2 > x1 ? 1 : -1);
    return `M${x1} ${y1}Q${mx} ${my} ${x2} ${y2}`;
  };
  // Centre every pattern on its frame at one shared scale: shift the 100×36 board so the drawing's own bounds (its nodes
  // and the peak of each bent edge, a quadratic's midpoint) sit in the middle, instead of wherever the board put them.
  const xs = s.n.map(([x]) => x), ys = s.n.map(([, y]) => y);
  s.e.forEach(([a, b, bend = 0]) => {
    if (!bend) return;
    const [x1, y1] = s.n[a], [x2, y2] = s.n[b];
    ys.push((y1 + y2) / 4 + ((y1 + y2) / 2 + bend * (x2 > x1 ? 1 : -1)) / 2);
  });
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  return `<svg class="wfp__shape" viewBox="${(cx - 50).toFixed(1)} ${(cy - 18).toFixed(1)} 100 36" aria-hidden="true">${s.e.map((e) => `<path d="${path(e)}"/>`).join('')}${s.n.map(([x, y, k2]) => `<circle cx="${x}" cy="${y}" r="3.4"${k2 === 'y' ? ' class="y"' : ''}/>`).join('')}</svg>`;
};
const PATTERNS = [
  { id: 'keep-going', shape: 'loop', name: 'Keep going until done', line: 'Rounds until a judge says it’s done', text: 'The agent works in rounds. After each one a judge decides whether the goal is met, the work should continue, or it is stuck, so the Run ends on a real outcome instead of the first reply.', pts: ['Start it from the Goal control in a session', 'Each round ends on done, continue or stuck','An optional second opinion before it finishes'], link: more('/features/agents', 'Agents') },
  { id: 'converge', shape: 'converge', name: 'Review & converge', line: 'Reviewers, verification, then Fix', text: 'Reviewers look for problems, each finding is verified, and you choose what to Fix. Rounds repeat until the changes converge.', pts: ['Several reviewers in one round', 'Findings are checked before they reach you', 'Fix is an explicit choice, never automatic'], link: more('/features/reviews', 'Reviews') },
  { id: 'panel', shape: 'panel', name: 'Plan with a panel', line: 'Several plans, one synthesis', text: 'Several agents plan the same job on their own and one agent combines the best parts into a single plan for you to judge.', pts: ['Use this plan', 'Run it as a workflow', 'Edit the workflow first'] },
  { id: 'open-pr', shape: 'pr', name: 'Open a pull request', line: 'A second opinion, your yes, then the PR', text: 'The work gets a second opinion, then the Run waits for you with Continue or Stop before it opens the pull request.', pts: ['A Wait for you step before anything leaves your Machine', 'Stop ends it cleanly', 'The PR links back to the Run'] },
  { id: 'fresh', shape: 'fresh', name: 'Fresh opinions', line: 'Ask several agents, compare the answers', text: 'Ask Claude, Codex, Antigravity or any other agent the same question in fresh conversations, then compare their answers side by side.', pts: ['Start it with Run… in a Session or Discussion', 'Each agent answers without seeing the others', 'Another round asks again with the same participants'] },
  { id: 'parallel', shape: 'parallel', name: 'Parallel implementations', line: 'Three branches, three worktrees, one comparison', text: 'Three agents build the same change on three editable branches, each in its own Git worktree. A read-only comparison then waits for your review.', pts: ['Every attempt keeps its own branch and worktree', 'Worktrees are never deleted for you', 'Pick the winner, or keep parts of each'] },
  { id: 'answer', shape: 'answer', name: 'Answer + review', line: 'One agent answers, another checks it', text: 'One agent answers and a second agent reviews that answer before it reaches you, so a mistake has a chance to be caught.', pts: ['Pick both agents per Run', 'The review sits beside the answer', 'Save as pattern keeps your pairing'] },
  { id: 'debate', shape: 'debate', name: 'Debate', line: 'Two agents argue it out', text: 'Two agents take opposing positions and answer each other, then you decide. Another round continues the debate without losing earlier turns.', pts: ['Runs inline in a Discussion with Pause, Resume and Stop', 'Earlier rounds stay visible', 'Save the exchange as a pattern'] },
  { id: 'hunt', shape: 'hunt', name: 'Repository review', line: 'Hunt for problems across a repo', text: 'Agents sweep a whole repository for bugs and risks, not just the latest diff, and bring back findings you can act on.', pts: ['Runs on your Machine and checkout', 'Findings land as a review', 'Pairs with Review & converge'], link: more('/features/reviews', 'Reviews') },
  { id: 'pr-review', shape: 'prreview', name: 'Review a pull request', line: 'Every PR reviewed by your rules', text: 'Review a pull request with the reviewers your rules name. Rules live in .happier/review-rules.json beside your code.', pts: ['Rules decide which reviewers run', 'Versioned with the repository', 'Results return to the pull request review'], link: more('/features/reviews', 'Reviews') },
];
const patternsHTML = () => `<div class="wfp" data-wfp>
    <div class="wfp__grid" role="radiogroup" aria-label="Built-in patterns">${PATTERNS.map((p) => `<button type="button" role="radio" class="wfp__tile" data-p="${p.id}" aria-checked="${p.id === 'parallel'}" tabindex="${p.id === 'parallel' ? 0 : -1}"><span class="wfp__frame">${shapeSVG(p.shape)}</span><b>${esc(p.name)}</b><small>${esc(p.line)}</small></button>`).join('')}</div>
    <div class="ed-plate wfp__panel" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      ${PATTERNS.map((p) => `<div class="wfp__say" data-ps="${p.id}"${p.id === 'parallel' ? ' data-on' : ''}><div class="wfp__big">${shapeSVG(p.shape)}</div><div class="wfp__txt"><h3>${esc(p.name)}</h3><p>${esc(p.text)}</p><ul>${p.pts.map((t) => `<li>${CHECK}<span>${esc(t)}</span></li>`).join('')}</ul><p class="wfp__start">Start from <b>Run…</b> in any Session or Discussion. ${p.link || ''}</p></div></div>`).join('')}
    </div>
    <p class="wfp__foot" data-quiet>Save any good Discussion as a pattern.</p>
  </div>`;
function mountPatterns(sec) {
  const root = sec.querySelector('[data-wfp]'), tiles = [...root.querySelectorAll('.wfp__tile')], says = [...root.querySelectorAll('[data-ps]')];
  const pick = (id, focus) => {
    tiles.forEach((t) => { const on = t.dataset.p === id; t.setAttribute('aria-checked', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); });
    says.forEach((s) => s.toggleAttribute('data-on', s.dataset.ps === id));
  };
  tiles.forEach((t, i) => {
    t.addEventListener('click', () => pick(t.dataset.p));
    t.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); pick(tiles[(i + d + tiles.length) % tiles.length].dataset.p, true); });
  });
}

/* ── Code panels ─────────────────────────────────────────────────────────────────────────────────────────────────────── */
const CLI_COPY = `happier workflow run start \\
  --run-id "$HAPPIER_RUN_ID" \\
  --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/ci.yaml"}' \\
  --machine-id "$HAPPIER_MACHINE_ID" \\
  --project-directory "$HAPPIER_PROJECT_DIRECTORY" \\
  --json`;

/* ── What you can do (#gets): the 18-row index in five jobs, two hairline columns of 36px dot icons (the `gets` row markup,
   grouped). Every row jumps to the section that shows it. ─────────────────────────────────────────────────────────────── */
const GETS = [
  ['Build', [
    ['agent', '#describe', 'Describe it, an agent builds it', 'Create or edit a Workflow with an agent; nothing saves until you do.'],
    ['workflow', '#sentence', 'Sentence, Steps and Flow views', 'Read a Workflow as one sentence, or edit it step by step.'],
    ['check', '#describe', 'Test run before you schedule', 'Run the saved version in place and watch each step’s output.'],
    ['subagents', '#patterns', `${BUILTIN_WORKFLOW_COUNT} built-ins and ${WORKFLOW_STARTERS.length} starters`, 'Multi-agent patterns from Run…, and starters with editable triggers.'],
  ]],
  ['Start', [
    ['clock', '#workflows-wall', 'Schedules, GitHub, MCP events and more', 'Cron in your timezone, PRs and checks, supported MCP events, new errors, plugin events.'],
    ['sessions', '#recipes', 'After a turn, in the Session', 'When this turn finishes, keep going until done, watch a PR.'],
    ['lock', '#action-checks', 'Before or after any Action', 'A check before a deploy; a review after a commit.'],
    ['server', '#automations-everywhere', 'Any Machine, database or health check', 'Automate this one, or any of that kind you can see.'],
    ['chat', '#more', 'From chat or CI', 'A Discord, Telegram, Slack or Email message, or a CI job, starts a Run.'],
  ]],
  ['Run', [
    ['subagents', '#in-session', 'One-off Workflows inside a session', 'Your agent drafts the stages; watch, steer or pause each one live.'],
    ['terminal', '#one-run', 'Agents, commands, webhooks and Actions', 'Mix Claude, Codex, Antigravity, shell commands and Happier Actions.'],
    ['branch', '#one-run', 'If, Repeat and Side by side', 'Branch on typed results, repeat until done, fan lanes out.'],
    ['folder', '#one-run', 'A worktree for any step', 'Any step can work in its own new Git worktree.'],
    ['team', '#one-run', 'Roles for this run', 'Swap the agent behind a role for one Run without editing it.'],
  ]],
  ['Control', [
    ['lock', '#approvals', 'Approvals where you mark them', 'Before it starts, Wait for you, held results, checks before a deploy.'],
    ['review', '#one-run', 'Pause for review', 'Hold any step; later steps get exactly what you approve.'],
    ['bell', '#runs', 'Every Run in one place', 'Needs you first, live slots per Machine, then each Workflow’s history.'],
    ['pulse', '#more', 'Retry, investigate, run again', 'Retry one step, ask why it failed, or try another agent.'],
    ['key', '#approvals', 'Shared approval profiles', 'One approval policy for people, Teams and Groups.'],
  ]],
  ['Ship', [
    ['file', '#more', 'Version in Git, start from CI', 'Commit a Workflow as JSON and start it from any CI job.'],
    ['homes', '#specs', 'Private on your Machines', 'Runs execute on your Machines; E2EE Accounts keep them encrypted.'],
  ]],
];
const getsHTML = () => `<div class="wfg" data-quiet>${GETS.map(([job, rows]) => `<section class="wfg__job" aria-labelledby="wfg-${job.toLowerCase()}"><h3 class="wfg__h" id="wfg-${job.toLowerCase()}">${job}</h3><ol class="ed-gets__list wfg__list">${rows.map(([ic, href, t, x]) => `<li><a class="ed-gets__row" href="${href}">${dotIcon(ic, 36)}<b>${esc(t)}<i class="ed-gets__jump" aria-hidden="true">↓</i></b><span>${esc(x)}</span></a></li>`).join('')}</ol></section>`).join('')}</div>`;
// Rows into #more or #recipes open the tab they name.
function mountGets(sec) {
  paintAll(sec);
  const TAB = { 'After a turn, in the Session': 'wfr-tab-habits', 'From chat or CI': 'more-t-ci', 'Retry, investigate, run again': 'more-t-failures', 'Version in Git, start from CI': 'more-t-repo-file' };
  sec.addEventListener('click', (e) => {
    const a = e.target.closest('a[href="#more"], a[href="#recipes"]'); if (!a) return;
    const id = TAB[a.querySelector('b').firstChild.textContent]; if (id) document.getElementById(id)?.click();
  });
}

/* ── Ship & operate (#more) panels ────────────────────────────────────────────────────────────────────────────────────── */
const REPO_CODE = {
  title: '.happier/workflows/ci.json',
  copy: 'happier workflow definition export <definition-id> .happier/workflows/ci.json',
  html: `<span class="c-dim"># Export a saved Workflow into the repository</span>
<span class="c-sun">$</span> happier workflow definition export \\
    wf_ci .happier/workflows/ci.json

<span class="c-dim"># One canonical JSON wrapper, reviewed in a pull request</span>
{
  <span class="c-sun">"kind"</span>: "happier.workflow",
  <span class="c-sun">"version"</span>: 1,
  <span class="c-sun">"definition"</span>: {
    <span class="c-sun">"name"</span>: "Prepare a release",
    <span class="c-sun">"steps"</span>: [ … ]
  }
}

<span class="c-dim"># No YAML. Machine placement and credentials stay out.</span>`,
};
const CI_CODE = {
  title: 'Terminal · CI job',
  copy: CLI_COPY,
  html: `<span class="c-dim"># 1. Start it on your Machine (same --run-id rejoins the Run)</span>
<span class="c-sun">$</span> happier workflow run start \\
    --run-id "$HAPPIER_RUN_ID" \\
    --source-json '{"kind":"repo",
      "workflow":"repo:.happier/workflows/ci.yaml"}' \\
    --machine-id "$HAPPIER_MACHINE_ID" \\
    --project-directory "$HAPPIER_PROJECT_DIRECTORY" --json

<span class="c-dim"># 2. Wait for a structured JSON result</span>
<span class="c-sun">$</span> happier workflow run wait \\
    --run-id "$HAPPIER_RUN_ID" \\
    --conditions-json '["terminal","attention","paused"]' \\
    --machine-id "$HAPPIER_MACHINE_ID" --json`,
};

/* ── Starters & Session habits (#recipes) ───────────────────────────────────────────────────────────────────────────────
   Every built-in starter as a small flow graph, generated from the app's own catalog (src/r11/generated/workflow-starters.js,
   written by scripts/generate-workflow-starters.mjs from packages/protocol/src/workflows/builtins/examples.ts and the
   app's English example copy): the trigger on top, then each step on one rail, drawn by kind (an agent step is a dot, a
   Happier Action a square, If a diamond, a loop a ring, side-by-side lanes a fork, a wait for you a sun dot), with nested
   steps hanging off their parent. The tabs only group them for browsing; session habits are the examples the app binds to
   one Session. Styles live in /features/workflows (.wfr). */
const WFR_GROUP = {
  servers: ['deploy-on-push', 'check-for-drift', 'run-a-job-on-a-schedule', 'backup-verify', 'nightly-backups', 'deployment-move', 'deployment-data-move', 'restore-drill', 'daily-health-digest', 'restart-when-needed'],
};
const wfrGroupOf = (s) => (s.session ? 'habits' : WFR_GROUP.servers.includes(s.key) ? 'servers' : 'code');
const WFR_TABS = [
  ['code', 'plan', 'Code and reviews'],
  ['servers', 'server', 'Servers and data'],
  ['habits', 'sessions', 'Session habits'],
];
const WFR_TRIG = { clock: 'clock', sessions: 'chat', pointer: 'play', tag: 'tag', 'm:github': 'm:github', 'm:sentry': 'm:sentry' };
const WFR_MAX = 5;
const wfrTrig = (t) => { const g = WFR_TRIG[t.g] || 'play'; return g.startsWith('m:') ? auiMark(g.slice(2), 14) : auiIcon(g, 14); };
const wfrSum = (nodes) => {
  const n = (k) => nodes.filter((x) => x.k === k).length, parts = [];
  const a = n('agent'), x = n('action'), y = n('you');
  if (a) parts.push(`${a} agent${a > 1 ? 's' : ''}`);
  if (x) parts.push(`${x} Action${x > 1 ? 's' : ''}`);
  if (y) parts.push('you approve');
  return parts.join(' · ') || 'Steps you choose';
};
const wfrCard = (s) => {
  const shown = s.nodes.slice(0, WFR_MAX), more = s.nodes.length - shown.length;
  return `<article class="wfr__card">
      <header class="wfr__ch"><b>${esc(s.title)}</b><small>${esc(s.text)}</small></header>
      <div class="wfr__graph">
        <p class="wfr__trig">${wfrTrig(s.trigger)}<b>${esc(s.trigger.label)}</b>${s.trigger.note ? `<small>${esc(s.trigger.note)}</small>` : ''}</p>
        <ol class="wfr__nodes">${shown.map((n) => `<li class="wfr__n" data-k="${n.k}" data-d="${Math.min(n.depth, 2)}"><i class="wfr__shape" aria-hidden="true"></i><span><b>${esc(n.label)}</b>${n.note ? `<small>${esc(n.note)}</small>` : ''}</span></li>`).join('')}${more > 0 ? `<li class="wfr__n wfr__n--more" data-d="0"><i class="wfr__shape" aria-hidden="true"></i><span><small>+${more} more step${more > 1 ? 's' : ''}</small></span></li>` : ''}</ol>
      </div>
      <footer class="wfr__cf"><span>${wfrSum(s.nodes)}</span><span>${s.session ? 'Habit for one session' : 'Opens as a draft'}</span></footer>
    </article>`;
};
const recipesHTML = () => {
  const by = Object.fromEntries(WFR_TABS.map(([k]) => [k, WORKFLOW_STARTERS.filter((s) => wfrGroupOf(s) === k)]));
  return `<div class="wfr" data-wfr>
    <div class="wfr__top" data-quiet>
      <div class="wfr__tabs" role="tablist" aria-label="Starters by kind">
        ${WFR_TABS.map(([k, ic, label], i) => `<button type="button" role="tab" id="wfr-tab-${k}" aria-selected="${i === 0}" aria-controls="wfr-p-${k}"${i ? ' tabindex="-1"' : ''} data-wfr-tab="${k}">${dotIcon(ic, 16)}${label}<span class="wfr__count">${by[k].length}</span></button>`).join('')}
      </div>
      <p class="wfr__hint">The same ${WORKFLOW_STARTERS.length} starters the app offers. Each opens as an editable draft; nothing runs until you save it.</p>
    </div>
    <div class="ed-plate wfr__stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      ${WFR_TABS.map(([k], i) => `<div class="wfr__panel" role="tabpanel" id="wfr-p-${k}" aria-labelledby="wfr-tab-${k}"${i ? ' hidden' : ' data-on'}>
        <div class="wfr__grid">${by[k].map(wfrCard).join('')}</div>
        ${k === 'habits' ? `<p class="wfr__cli"><span>Watch a pull request from any shell, too</span><code><i>$</i> happier automation watch-pr --on ciFailed --once --by 2026-12-04T18:00Z</code></p>` : ''}
      </div>`).join('')}
    </div>
  </div>`;
};
function mountRecipes(sec) {
  const root = sec.querySelector('[data-wfr]');
  const tabs = [...root.querySelectorAll('[data-wfr-tab]')], panels = [...root.querySelectorAll('.wfr__panel')];
  const pick = (b, focus) => {
    tabs.forEach((t) => { const on = t === b; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; });
    panels.forEach((p) => { const on = p.id === b.getAttribute('aria-controls'); p.hidden = !on; p.toggleAttribute('data-on', on); });
    if (focus) b.focus();
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault(); pick(tabs[(j + tabs.length) % tabs.length], true);
    });
  });
}
const SAFETY_CODE = {
  title: 'What a trigger, token or agent can’t do',
  html: `<span class="c-dim">✕</span> put event text into a command
  <span class="c-sun">→</span> JSON on stdin, declared HAPPIER_* env
<span class="c-dim">✕</span> skip an Ask first approval
  <span class="c-sun">→</span> a person still answers
<span class="c-dim">✕</span> arm or run a trigger silently
  <span class="c-sun">→</span> adding, changing or running asks first
<span class="c-dim">✕</span> go past the agent’s own permissions
  <span class="c-sun">→</span> the Run’s permission ceiling
<span class="c-dim">✕</span> run a teammate’s check unasked
  <span class="c-sun">→</span> review its steps, then Allow
<span class="c-dim">✕</span> re-trigger itself from its own Run
  <span class="c-sun">→</span> loops are stopped at admission`,
};
const PLACEMENT_CODE = {
  title: 'Run 41 · Prepare a release',
  html: `<span class="c-sun">admitted</span>   snapshot frozen: definition,
           roles, permission ceiling
<span class="c-sun">queued</span>     waits for a free start slot
           on MacBook Pro (Run settings)
<span class="c-sun">claimed</span>    MacBook Pro’s daemon runs it
           with its agents and credentials
<span class="c-sun">retried</span>    same --run-id rejoins Run 41

<span class="c-dim"># after a restart:</span>
interrupted       <span class="c-dim">→ Resume or Retry step</span>
outcome uncertain <span class="c-dim">→ check before retrying</span>`,
};

/* ── One prompt, a multi-agent Workflow live in your session (#in-session) ──────────────────────────────────────────────
   The one-off Workflow journey, beat by beat: you ask in a normal Claude Code session → Claude drafts a four-stage plan and
   you approve the start → Research, two Implement lanes in parallel, Codex and Antigravity reviewing side by side, then
   Verify, each running live (pause the Run, steer one step from its own conversation) → one result back in your thread,
   with Save as Workflow to keep it. The Save tab replays the same graph as a saved Run started by a pull request. Every
   step is a button: the inspector shows its typed result and follows the Run until you pick a step. The four beats under
   the stage jump to that moment. Truth: host Action workflow.run.start (inline definition, origin Session, per-step
   agentTarget, ordinary start approval), the built-in Workflows skill ("reusable and one-off Workflows"), Pause and Resume
   on a Run, and each step's own conversation. Every item renders once; `data-at` reveals it at a step and `data-for` keeps
   it to one mode, so marks are painted once by the page. Styles live in /features/workflows (.wfi). */
const WFI_LAST = 7;
const WFI_STEER_AT = 4;
const WFI = {
  research: { n: '1', mark: 'claude', name: 'Research', agent: 'Claude Code', run: 2, done: 3, wait: 'Starts once you approve the plan.', waitSave: 'Starts when the pull request opens.',
    res: [['cause', 'cart.reset() races the retry'], ['callers', '3'], ['files', 'checkout.ts · cart.ts']] },
  race: { n: '2a', mark: 'claude', name: 'Fix the race', agent: 'Claude Code', run: 3, done: 5, wait: 'Starts when Research returns its result.',
    res: [['changed', 'checkout.ts · +22 −9'], ['tests', '18 passed']] },
  test: { n: '2b', mark: 'claude', name: 'Add a test', agent: 'Claude Code', run: 3, done: 5, wait: 'Starts beside Fix the race.', steer: 'Also cover a 409 response.',
    res: [['added', 'retry.test.ts · 4 cases'], ['your steer', 'the 409 response is covered']] },
  codex: { n: '3a', mark: 'codex', name: 'Review', agent: 'Codex', run: 5, done: 6, wait: 'Starts when both Implement lanes finish.', verdict: ['ok', 'No issues'],
    res: [['verdict', 'No issues'], ['checked', 'the diff + 3 callers']] },
  antigravity: { n: '3b', mark: 'antigravity', name: 'Edge cases', agent: 'Antigravity', run: 5, done: 6, wait: 'Starts beside Codex.', verdict: ['warn', '1 edge case'],
    res: [['verdict', '1 edge case'], ['finding', 'An empty cart on retry is not covered']] },
  verify: { n: '4', mark: 'claude', name: 'Verify', agent: 'Claude Code', run: 6, done: 7, wait: 'Starts when both reviews are in.',
    res: { once: [['fixed', 'the edge case + a new test'], ['tests', '19 passed'], ['returned to', 'this session']], save: [['fixed', 'the edge case + a new test'], ['tests', '19 passed'], ['posted to', 'PR #2519 + the session']] } },
};
const WFI_AUTO = ['research', 'research', 'research', 'race', 'test', 'codex', 'antigravity', 'verify'];
const WFI_STATUS = {
  once: [
    'You ask in a normal Claude Code session. No builder, no setup.',
    'Claude drafts a four-stage plan and picks an engine for each step. You approve the start.',
    'Research runs first and hands back a typed result, not pasted prose.',
    'Two Implement lanes start in parallel, each reading Research’s result.',
    'You steer Add a test from its own conversation. It takes the note and keeps going.',
    'Codex and Antigravity review side by side, each on its own engine.',
    'Antigravity found an edge case. Verify fixes it and runs the tests again.',
    'One clean result lands in your thread. Nothing was saved: press Save as Workflow to keep it.',
  ],
  save: [
    'Saved as a Workflow. It now starts on every pull request to main, and weekdays at 9:00.',
    'A pull request opens, and the saved Workflow starts on your Machine.',
    'Research runs first and hands back a typed result, not pasted prose.',
    'Two Implement lanes run in parallel, each reading Research’s result.',
    'Every stage stays visible from the session. Open any step’s conversation to steer it.',
    'Codex and Antigravity review side by side, each on its own engine.',
    'Antigravity found an edge case. Verify fixes it and runs the tests again.',
    'Results post to the pull request and the session, on every PR from now on.',
  ],
};
// The four beats under the stage, on the shared step rail; each one jumps the Run to its first step. The label follows the
// mode (Run once / Save it); the rail's note carries the beat's short line.
const WFI_PAUSED_SAY = 'Run paused. Nothing new starts until you press Resume.';
const WFI_BEATS = [
  { from: 0, to: 0, icon: 'chat', once: ['Ask', 'in any session'], save: ['Save it', 'one sentence in the thread'] },
  { from: 1, to: 1, icon: 'plan', once: ['Approve the plan', 'Claude drafts the stages'], save: ['A pull request opens', 'the trigger starts a Run'] },
  { from: 2, to: 6, icon: 'subagents', once: ['Watch, steer, pause', 'every subagent, live'], save: ['Runs on your Machine', 'the same stages, every time'] },
  { from: 7, to: 7, icon: 'check', once: ['One result back', 'or Save as Workflow'], save: ['Posted to the PR', 'and to the session'] },
];
const PAUSE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const PLAY = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const wfiAt = (n, html, mode) => html.replace(/^<(\w+)/, `<$1 data-at="${n}"${mode ? ` data-for="${mode}"` : ''}`);
const wfiBy = () => `<p class="wfi__by">${dotMark('claude', 14)}<span>Claude Code</span></p>`;
const WFI_ST = '<em class="wfi__st"><i></i><span data-l="idle">Queued</span><span data-l="run">Running</span><span data-l="paused">Paused</span><span data-l="done">Done</span></em>';
const wfiNode = (k, extra = '') => {
  const s = WFI[k];
  return `<button type="button" class="wfi__node${extra}" data-wfi-node="${k}" data-run="${s.run}" data-done="${s.done}" data-state="idle" aria-pressed="false">
      <span class="wfi__nh"><span class="wfi__n">${s.n}</span>${WFI_ST}</span>
      <span class="wfi__nb">${dotMark(s.mark, 20)}<span><b>${esc(s.name)}</b><small>${esc(s.agent)}</small></span></span>
      ${s.verdict ? `<span class="wfi__v wfi__v--${s.verdict[0]}">${s.verdict[0] === 'ok' ? CHECK : '<i>!</i>'}${esc(s.verdict[1])}</span>` : ''}
      ${s.steer ? wfiAt(WFI_STEER_AT, '<span class="wfi__steer">↳ Steered by you</span>', 'once') : ''}
    </button>`;
};
const wfiWire = (lit) => `<span class="wfi__w" data-lit="${lit}" aria-hidden="true"></span>`;
const wfiFan = (label, a, b, lit) => `<div class="wfi__fan" data-in="${lit[0]}" data-out="${lit[1]}"><p class="wfi__fanh">${label}</p>${wfiNode(a, ' wfi__node--sm')}${wfiNode(b, ' wfi__node--sm')}</div>`;
const wfiInspect = (k, step, mode, paused) => {
  const s = WFI[k], state = step >= s.done ? 'done' : step >= s.run ? 'run' : 'idle';
  const res = Array.isArray(s.res) ? s.res : s.res[mode];
  const steered = s.steer && mode === 'once' && step >= WFI_STEER_AT ? `<p class="wfi__steered"><b>You, in its conversation</b>${esc(s.steer)}</p>` : '';
  const body = state === 'done'
    ? `<dl class="wfi__res">${res.map(([key, v]) => `<div><dt>${esc(key)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
    : state === 'run'
      ? `<p class="wfi__wait"><i class="wfi__scan"></i>${paused ? 'Paused with the Run. Nothing new starts until you resume.' : 'Running. Its typed result lands here.'}</p>${steered}<p class="wfi__hint">Open its conversation to steer it, or pause the whole Run.</p>`
      : `<p class="wfi__wait">${esc(mode === 'save' && s.waitSave ? s.waitSave : s.wait)}</p>`;
  return `<div class="wfi__ih" data-state="${state}">${dotMark(s.mark, 18)}<span><b>Step ${s.n} · ${esc(s.name)}</b><small>${esc(s.agent)} · Agent step</small></span>${WFI_ST}</div>${body}`;
};

// What people love about it, above the stage: every claim is shown in the Run below or in #one-run.
const WFI_LOVE = [
  { marks: ['claude', 'codex', 'antigravity', 'opencode'], t: 'Any agent on any step', d: 'Claude Code, Codex, Antigravity, OpenCode and more' },
  { icon: 'subagents', t: 'Cross-engine reviews', d: 'Subagents on a second engine check before you merge' },
  { icon: 'branch', t: 'Parallel lanes that join', d: 'Fan out, then join on typed results' },
  { icon: 'rocket', t: 'Runs and Actions as steps', d: 'Commands, webhooks, deploys, any Happier Action' },
  { icon: 'workflow', t: 'Save it to run again', d: 'On every PR, on a schedule, or in one click' },
];
// The beat labels follow the mode; each keeps the room of its longer wording in both modes (engines/reserve.js), so a phone's
// rail never rewraps when you switch to Saved. The ghosts are space-separated, so the rail's fit() still reads whole words.
const wfiRailHTML = () => WFI_BEATS.reduce(
  (html, b) => html.replace(`<b>${esc(b.once[0])}</b>`, `<b class="ed-reserve"><span data-wfi-bl>${esc(b.once[0])}</span> ${reserveHTML([esc(b.once[0]), esc(b.save[0])]).replace(/></g, '> <')}</b>`),
  stepRailHTML({ id: 'wfi', label: 'The journey, step by step', panel: 'wfi-panel', stops: WFI_BEATS.map((b) => ({ label: b.once[0], icon: b.icon })) }),
);
const inSessionHTML = () => `<div class="wfi" data-wfi data-mode="once" data-step="0">
    <ul class="wfi__love" aria-label="What a session Workflow can combine" data-quiet>${WFI_LOVE.map((l) => `<li><span class="wfi__lic">${l.marks ? `<span class="wfi__marks">${l.marks.map((m) => dotMark(m, 18)).join('')}</span>` : dotIcon(l.icon, 22)}</span><span class="wfi__lt"><b>${esc(l.t)}</b><small>${esc(l.d)}</small></span></li>`).join('')}</ul>
    <div class="wfi__top" data-quiet>
      <div class="wfi__modes" role="tablist" aria-label="Keep it or not">
        <button type="button" role="tab" id="wfi-tab-once" aria-selected="true" aria-controls="wfi-panel" data-wfi-mode="once">${dotIcon('sessions', 16)}One-off in your session</button>
        <button type="button" role="tab" id="wfi-tab-save" aria-selected="false" aria-controls="wfi-panel" tabindex="-1" data-wfi-mode="save">${dotIcon('workflow', 16)}Saved as a Workflow</button>
      </div>
      <button type="button" class="ed-bars__replay" data-wfi-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate wfi__stage" id="wfi-panel" role="tabpanel" aria-labelledby="wfi-tab-once" data-palette="daybreak" data-disc="0.5,0.24,1.08"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="aui wfi__sess" aria-label="The Claude Code session the Workflow starts from and reports back to (illustration)">
        ${auiHead({ mark: 'm:claude', title: 'Fix checkout', sub: 'Claude Code · acme-web · mac-studio' })}
        <div class="aui-feed" role="log" aria-label="The session transcript"><div class="aui-feed__in">
          ${wfiAt(0, auiYou('Why does the checkout test keep failing on CI?'), 'once')}
          ${wfiAt(0, auiTools([{ g: 'terminal', name: 'Bash', detail: 'yarn test checkout --repeat 20' }, { g: 'eye', name: 'Read File', detail: 'src/checkout/retry.ts' }], { status: auiIcon('circleCheck', 15) }), 'once')}
          ${wfiAt(0, auiSay('It fails about one run in seven: the cart resets while a payment retry is still in flight.'), 'once')}
          ${wfiAt(0, auiYou('Fix the flaky checkout test. Research it, implement in parallel, and have Codex and Antigravity review before you finish.'), 'once')}
          ${wfiAt(1, auiSay('Four stages, each on its own engine. It starts once you approve.'), 'once')}
          ${wfiAt(1, auiTools([{ g: 'workflow', name: 'Workflow', detail: 'Fix checkout · 4 stages', body: `<ol class="wfi__plan"><li><b>Research</b><span>Claude Code</span></li><li><b>Implement</b><span>2 lanes in parallel</span></li><li><b>Review</b><span>Codex + Antigravity</span></li><li><b>Verify</b><span>Claude Code</span></li></ol><p class="wfi__planf">${CHECK}Started by you</p>` }], { count: 1, status: auiIcon('chevR', 14) }), 'once')}
          ${wfiAt(WFI_STEER_AT, auiYou(esc(WFI.test.steer), 'To Add a test · Steer'), 'once')}
          ${wfiAt(7, auiSay(`Done. Both reviews are in; the edge case is fixed and covered by a new test. ${auiOk('19 passed')}`), 'once')}
          ${wfiAt(7, '<p class="wfi__acts"><button type="button" class="wfi__save" data-wfi-save>Save as Workflow</button><span>Run it on every PR</span></p>', 'once')}
          ${wfiAt(0, auiYou('Save that as a Workflow for every PR to main.'), 'save')}
          ${wfiAt(0, auiTools([{ g: 'workflow', name: 'Saved', detail: 'Fix &amp; cross-review · shared with your Team' }], { count: 1, status: auiIcon('circleCheck', 15) }), 'save')}
          ${wfiAt(1, auiTools([{ g: 'm:github', name: 'Pull request', detail: '#2519 opened · Run 58 started' }], { count: 1, status: auiIcon('circleCheck', 15) }), 'save')}
          ${wfiAt(7, auiSay(`Run 58 on PR #2519: reviewed by Codex and Antigravity, edge case fixed. ${auiOk('19 passed')}`), 'save')}
        </div></div>
        ${auiComposer({ chips: [{ g: 'm:claude', label: 'Opus 5.5' }, { g: 'shield', label: 'Default' }] })}
      </figure>
      <div class="wfi__link" aria-hidden="true"><span class="wfi__wire"><i></i></span><small data-at="1" data-for="once">Plans 4 stages</small><small data-at="1" data-for="save">PR opened</small><small data-at="7">Result back</small></div>
      <div class="wfi__flow">
        <div class="wfi__head">
          <p class="wfi__trig" data-for="once">${dotMark('claude', 16)}<b>Drafted from your prompt</b><span class="wfi__tag">One-off · not saved</span></p>
          <p class="wfi__trig" data-for="save">${dotMark('github', 16)}<b>Pull request opens · main</b><span class="wfi__or">or</span>${dotIcon('clock', 16)}<b>Weekdays 9:00</b><span class="wfi__tag wfi__tag--on">Saved · Team</span></p>
          <button type="button" class="wfi__pause" data-wfi-pause aria-pressed="false" disabled><span data-l="pause">${PAUSE}Pause run</span><span data-l="resume">${PLAY}Resume</span></button>
        </div>
        <div class="wfi__graph" role="group" aria-label="The Workflow’s steps. Pick one to inspect it.">
          ${wfiNode('research')}${wfiWire(3)}
          ${wfiFan('In parallel', 'race', 'test', [3, 5])}
          ${wfiWire(5)}
          ${wfiFan('Cross-engine review', 'codex', 'antigravity', [5, 6])}
          ${wfiWire(6)}${wfiNode('verify')}
        </div>
        <div class="wfi__insp" data-wfi-inspbox><div aria-live="polite" data-wfi-insp>${wfiInspect('research', 0, 'once', false)}</div></div>
      </div>
    </div>
    <div class="wfi__foot" data-quiet>
      ${wfiRailHTML()}
      <p class="wfi__status ed-reserve"><span aria-live="polite" data-wfi-status>${WFI_STATUS.once[0]}</span>${reserveHTML([...WFI_STATUS.once, ...WFI_STATUS.save, WFI_PAUSED_SAY])}</p>
    </div>
  </div>`;

function mountInSession(sec) {
  const root = sec.querySelector('[data-wfi]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const tabs = qa('[data-wfi-mode]'), nodes = qa('[data-wfi-node]'), fans = qa('.wfi__fan');
  const beatLabels = qa('[data-step-rail] [data-wfi-bl]');
  const insp = q('[data-wfi-insp]'), status = q('[data-wfi-status]'), panel = q('#wfi-panel'), pause = q('[data-wfi-pause]');
  const WAIT = [2000, 2400, 2000, 2200, 2500, 2300, 2300];
  let mode = 'once', step = 0, sel = null, timer = 0, visible = false, paused = false;
  const live = () => step >= 2 && step < WFI_LAST;
  const rail = armStepRail(q('[data-step-rail]'), { onPick: (i) => go(WFI_BEATS[i].from) });
  // The inspector keeps the height of its fullest card: every step's card in both modes is reserved (engines/reserve.js).
  reserveIn(q('[data-wfi-inspbox]'), [...new Set(Object.keys(WFI).flatMap((k) => ['once', 'save'].flatMap((m) => [...Array(WFI_LAST + 1).keys()].flatMap((n) => [false, true].map((p) => wfiInspect(k, n, m, p))))))], 'div');

  const render = () => {
    if (!live()) paused = false;
    root.dataset.mode = mode; root.dataset.step = String(step); root.toggleAttribute('data-paused', paused);
    qa('[data-at]').forEach((el) => el.toggleAttribute('data-on', +el.dataset.at <= step));
    nodes.forEach((b) => { b.dataset.state = step >= +b.dataset.done ? 'done' : step >= +b.dataset.run ? 'run' : 'idle'; });
    qa('[data-lit]').forEach((w) => w.toggleAttribute('data-hot', step >= +w.dataset.lit));
    fans.forEach((f) => { f.toggleAttribute('data-hot-in', step >= +f.dataset.in); f.toggleAttribute('data-hot-out', step >= +f.dataset.out); });
    const beat = Math.max(0, WFI_BEATS.findIndex((b) => step >= b.from && step <= b.to));
    beatLabels.forEach((el, i) => { el.textContent = WFI_BEATS[i][mode][0]; });
    rail.select(beat);
    rail.walk(beat);
    const k = sel || WFI_AUTO[step];
    nodes.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.wfiNode === k)));
    insp.innerHTML = wfiInspect(k, step, mode, paused); paintAll(insp);
    pause.disabled = !live(); pause.setAttribute('aria-pressed', String(paused));
    status.textContent = paused ? WFI_PAUSED_SAY : WFI_STATUS[mode][step];
  };
  const tick = () => {
    clearTimeout(timer);
    if (!visible || paused || reduced() || step >= WFI_LAST) return;
    timer = setTimeout(() => { step += 1; render(); tick(); }, WAIT[step]);
  };
  const go = (n) => { clearTimeout(timer); sel = null; paused = false; step = n; render(); tick(); };
  const play = () => go(reduced() ? WFI_LAST : 0);
  const pick = (b, focus) => {
    mode = b.dataset.wfiMode;
    tabs.forEach((t) => { const on = t === b; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; });
    panel.setAttribute('aria-labelledby', b.id);
    if (focus) b.focus();
    play();
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault(); pick(tabs[(j + tabs.length) % tabs.length], true);
    });
  });
  nodes.forEach((b) => b.addEventListener('click', () => { sel = b.dataset.wfiNode; render(); }));
  pause.addEventListener('click', () => { if (!live()) return; paused = !paused; render(); tick(); });
  q('[data-wfi-save]').addEventListener('click', () => pick(tabs[1], true));
  q('[data-wfi-replay]').addEventListener('click', play);
  if (reduced()) step = WFI_LAST;
  render();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) tick(); else clearTimeout(timer); }, { threshold: 0.35 }).observe(panel);
}

/* ── Approvals in a Workflow (#approvals) ────────────────────────────────────────────────────────────────────────────────
   One release Run on the site's step rail (engines/step-rail.js): the stops where a person decides wait for you (amber);
   the others run on their own. The current stop opens one panel under the rail: what happens there in one sentence and,
   at a waiting stop, the real controls the app shows (Allow once · Deny on a start; Continue · Stop on Wait for you; Use
   this result · Edit · Discuss on a held result; the before-deploy check and Ask first on the deploy). The rail walks on
   its own while idle; Pause holds it, and picking a stop takes over. Truth: workflow.run.start's start approval, the
   Wait for you step, Pause for review, before-Action triggers, approval policy (Ask first; tokens never skip it). */
const wfaBtn = (l, k = '') => `<span class="wfa__btn${k ? ` wfa__btn--${k}` : ''}">${esc(l)}</span>`;
const wfaCard = (head, body) => `<div class="aui aui--sheet wfa__ui" aria-hidden="true"><div class="aui-body">${head}${body}</div></div>`;
const WFA_STOPS = [
  { id: 'plan', label: 'Your agent drafts the plan', icon: 'plan', gate: true, t: 'It starts only when you allow it',
    d: 'Your agent drafts the release Workflow. Nothing runs until you allow it, and adding or changing a trigger asks first too.',
    href: '#in-session', go: 'See it in a session',
    ui: wfaCard('<p class="wfa__q"><b>Start “Prepare the 0.3 release”?</b><small>6 steps · Claude Code · on MacBook Pro</small></p>', `<p class="wfa__row wfa__row--end">${wfaBtn('Deny')}${wfaBtn('Allow once', 'primary')}</p>`) },
  { id: 'build', label: 'Check the build', icon: 'terminal', t: 'Runs on its own',
    d: 'An Agent step runs the release checks and hands Passed, Failures and Version to the next steps. Nobody needs to watch it.' },
  { id: 'version', label: 'Ask for the version', icon: 'keyboard', gate: true, t: 'It asks you for the version',
    d: 'A Wait for you step holds later steps that need your answer. It can offer named choices, require a reason and link to a preview or pull request. Open it from Inbox, the Run, or its Session.',
    href: '#patterns', go: 'Open a pull request pattern',
    ui: wfaCard('<p class="wfa__q"><b>Which version ships?</b><small>Wait for you · Prepare the 0.3 release</small></p>', `<p class="wfa__row"><span class="wfa__field">0.3.0</span>${wfaBtn('Stop')}${wfaBtn('Continue', 'primary')}</p>`) },
  { id: 'notes', label: 'Write the release notes', icon: 'review', gate: true, t: 'It holds the notes for your review',
    d: 'Pause for review holds the step’s result. Later steps get exactly the version you approve, and a teammate with access can answer too.',
    href: '#one-run', go: 'Review a held result',
    ui: wfaCard('<p class="wfa__q"><b>Write the release notes</b><small><i class="wfa__dot"></i>Waiting for your review</small></p>', `<p class="wfa__row">${wfaBtn('Use this result', 'primary')}${wfaBtn('Edit')}${wfaBtn('Discuss')}</p>`) },
  { id: 'deploy', label: 'Deploy to Production', icon: 'rocket', gate: true, t: 'The deploy is checked, then asks first',
    d: 'A check Workflow runs before the Production deploy and refuses it with the reason if it fails. Then the deploy asks first, and agents and API tokens never skip that.',
    href: '#action-checks', go: 'Checks before an Action',
    ui: wfaCard('<p class="wfa__q"><b>Deploy an app</b><small>Production · from this Run</small></p>', `<p class="wfa__check">${auiIcon('circleCheck', 15)}Check before the deploy passed</p><p class="wfa__row"><span class="ed-chip ed-chip--needs"><i></i>Ask first</span><span class="wfa__sp"></span>${wfaBtn('Deny')}${wfaBtn('Allow once', 'primary')}</p>`) },
  { id: 'result', label: 'Result in the thread', icon: 'chat', t: 'The result comes back to you',
    d: 'The Run posts the notes and the deploy back to the Session that started it, so the answer lands where you asked.' },
];
const PAUSE_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5.5" width="3.2" height="13" rx="1" fill="currentColor"/><rect x="13.8" y="5.5" width="3.2" height="13" rx="1" fill="currentColor"/></svg>';
const PLAY_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>';
const approvalsHTML = () => `<div class="wfa" data-wfa>
    ${stepRailHTML({ id: 'wfa', label: 'One release Run and the points where it waits for you', stops: WFA_STOPS })}
    <div class="wfa__stage">${WFA_STOPS.map((x, i) => {
      const ids = stepTabIds('wfa', x, i);
      return `<div class="wfa__panel${x.ui ? '' : ' wfa__panel--quiet'}" role="tabpanel" id="${ids.panel}" aria-labelledby="${ids.tab}"${i ? ' inert' : ' data-on'} data-wfa-p="${i}">
        <div class="wfa__copy"><h3>${esc(x.t)}</h3><p>${esc(x.d)}</p>${x.href ? `<a class="wf-more" href="${x.href}">${esc(x.go)}<span aria-hidden="true"> →</span></a>` : ''}</div>
        ${x.ui || ''}
      </div>`;
    }).join('')}</div>
    <p class="wfa__foot" data-quiet><button type="button" class="wfa__pause" data-wfa-pause aria-pressed="false">${PAUSE_ICO}<span>Pause</span></button><span>Every waiting step also lands in Inbox and on your phone. Each Action in a Run follows <a href="/features/actions">your approval rules</a>, and a Team can share <a href="/features/teams">one approval profile</a>.</span></p>
  </div>`;
const WFA_DWELL = { gate: 5200, quiet: 2600 };
function mountApprovals(sec) {
  const root = sec.querySelector('[data-wfa]');
  if (!root) return;
  const panels = [...root.querySelectorAll('[data-wfa-p]')];
  const pause = root.querySelector('[data-wfa-pause]');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cur = 0, timer = 0, held = still, visible = false;
  const show = (i) => {
    cur = i;
    rail.select(i);
    rail.walk(i);
    panels.forEach((p, k) => { p.toggleAttribute('data-on', k === i); p.inert = k !== i; });
    schedule();
  };
  const schedule = () => {
    clearTimeout(timer);
    if (held || !visible) return;
    timer = setTimeout(() => show((cur + 1) % WFA_STOPS.length), WFA_STOPS[cur].gate ? WFA_DWELL.gate : WFA_DWELL.quiet);
  };
  const hold = (on) => {
    held = on;
    pause.setAttribute('aria-pressed', String(on));
    pause.innerHTML = `${on ? PLAY_ICO : PAUSE_ICO}<span>${on ? 'Play' : 'Pause'}</span>`;
    schedule();
  };
  const rail = armStepRail(root.querySelector('[data-step-rail]'), { onPick: (i) => { hold(true); show(i); } });
  pause.addEventListener('click', () => hold(!held));
  if (still) hold(true);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; schedule(); }, { threshold: 0.35 }).observe(root);
  show(0);
}

/* ── R21 · Public Workflow map (#public-map): what a signed-out partner sees ───────────────────────────────────────────
   Product truth: packages/protocol/src/workflows/workMapProjectionV1.ts#projectWorkMapV1 (a read-only map of triggers,
   branches and approval points; no run access, no Machine credentials). Owner ruling 2026-12-07: clients comment on a
   shared Workflow without signing up. One idea: a partner reads the release map and leaves one note on its approval
   step. Static. */
const WFM_NODES = [
  { id: 'trigger', g: 'tag', k: 'Trigger', t: 'Tag pushed', d: 'v* on main' },
  { id: 'tests', g: 'terminal', k: 'Step', t: 'Run checkout tests', d: 'Agent · CI checks', wide: true },
  { id: 'approve', g: 'user', k: 'Approval', t: 'Approve release', d: 'A person decides', gate: true },
  { id: 'deploy', g: 'workflow', k: 'Step', t: 'Deploy to production', d: 'After approval' },
];
const wfmNode = (n) =>
  `<li class="wfm__node${n.gate ? ' wfm__node--gate' : ''}${n.wide ? ' wfm__node--wide' : ''}" data-n="${n.id}"><span class="wfm__g">${auiIcon(n.g, 15)}</span><span class="wfm__t"><small>${n.k}</small><b>${n.t}</b><span>${n.d}</span></span>${n.gate ? '<span class="wfm__pin" aria-hidden="true">P</span>' : ''}</li>`;
const publicMapHTML = () => `<div class="aui wfm" role="img" aria-label="A read-only map of the Release Workflow in a browser, opened without an account: Tag pushed, Run checkout tests, Approve release where a person decides, then Deploy to production, with a client comment pinned to the approval step.">
  <div class="wfm__url"><span>${auiIcon('globe', 14)}</span><code>happier.dev/w/release-map</code><span class="wfm__ro">${auiIcon('eye', 13)}Read-only</span></div>
  <div class="wfm__head"><b>Release</b><small>Shared by Northwind · no account needed</small></div>
  <ol class="wfm__map">${WFM_NODES.map(wfmNode).join('')}</ol>
  <p class="wfm__branch">${auiIcon('branch', 14)}<span>If the release is not approved, the Run stops and nothing deploys.</span></p>
  <div class="wfm__cmt">
    <p class="wfm__who"><i>P</i><b>Priya</b><small>Client · on Approve release</small></p>
    <p class="wfm__say">Who approves when the release goes out on a weekend?</p>
  </div>
</div>`;

/* ── Runs (#runs): the real Runs surfaces as focused crops: Runs › Now (Needs you first, then the Automation slots on
   every Machine), one Workflow's Runs table, and a single Run's Steps. */
const RUNS_NOW = { r11: 'software-factory/runs-now', size: [2880, 1392] };
const RUNS_LIST = { r11: 'software-factory/runs-list', size: [2880, 1520] };

/* ── PR checks and check-first Runs (#pr-checks-and-check-first): a failing check on a watched PR head opens an
   investigation Run; a check-first Run with nothing to do settles as Skipped with zero agent turns. Truth: the Investigate a
   failing PR check starter and GitHub check outcomes (packages/protocol/src/workflows/builtins), Code steps
   (apps/cli/src/daemon/workflows/coordinator.ts runWorkflowCodeStep). App recreations on the shared .aui primitives until
   captures exist. Static; the tabs switch. */
const PRC_FAIL = `<div class="aui wfc" role="img" aria-label="Investigate a failing PR check: test (ubuntu) failed on the head of pull request 2481; the Run is investigating on build-1 with the failing job log.">
  ${auiRun({ m: 'm:github', title: 'Investigate a failing PR check', sub: '#2481 · test (ubuntu) failed on 9f3b2c1', st: auiState({ fixed: 'run', run: 'Investigating' }) })}
  <div class="aui-body">
    ${auiGroup({ rows: [
      auiRow({ g: 'activity', title: 'Trigger', meta: 'Check failed' }),
      auiRow({ g: 'monitor', title: 'Runs on', meta: 'build-1' }),
      auiRow({ g: 'list', title: 'Evidence', meta: 'Failing job log' }),
    ] })}
    <div class="aui-acts">${auiBtn('Hand to a session')}${auiBtn('Open Run', 'primary')}</div>
  </div>
</div>`;
const PRC_QUIET = `<div class="aui wfc" role="img" aria-label="Nightly dependency check, Skipped: the script found no outdated packages, so the agent step never started and the Run used zero agent turns.">
  ${auiRun({ m: 'clock', title: 'Nightly dependency check', sub: 'Scheduled · 02:00 on build-1', st: auiState({ fixed: 'done', done: 'Skipped' }) })}
  <div class="aui-body">
    ${auiGroup({ rows: [
      auiRow({ g: 'terminal', title: 'Check packages', sub: 'Script on build-1', meta: 'All current' }),
      auiRow({ g: 'sparkle', title: 'Open an update PR', sub: 'Agent step', meta: 'Not started' }),
    ] })}
    ${auiNotice({ tone: 'quiet', title: 'Skipped · 0 agent turns', text: 'Every package is current, so the agent step never started. History keeps this note.' })}
  </div>
</div>`;

/* ── What a Run used (#run-used): one finished Run with the frozen Agent, Machine, inputs and the result fields the
   Workflow requires. Shared .aui run header + ItemGroup rows. ── */
const runUsedHTML = `<div class="aui aui--sheet" role="img" aria-label="Run 218 of Weekly dependency bump, finished: it used Codex with high reasoning on build-01 at revision 14, with its two inputs, and returned both required result fields.">
  ${auiRun({ m: 'm:codex', title: 'Weekly dependency bump · Run 218', sub: 'Schedule · Mon 06:00 · rev 14', st: auiState({ fixed: 'done', done: 'Finished in 12 min' }) })}
  <div class="aui-body">
    ${auiGroup({ title: 'Used', rows: [
      auiRow({ g: 'm:codex', title: 'Codex', sub: 'High reasoning' }),
      auiRow({ g: 'monitor', title: 'build-01', sub: 'Fresh worktree' }),
      auiRow({ g: 'list', title: 'Inputs', sub: 'repo storefront · scope minor', meta: '2' }),
    ] })}
    ${auiGroup({ title: 'Required result', rows: [
      auiRow({ g: 'check', title: 'Pull request', sub: '#2290 · checks passed' }),
      auiRow({ g: 'check', title: 'Packages updated', meta: '7' }),
    ] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/extras/automations',

  hero: {
    layout: 'center',
    title: 'Turn repeatable engineering work into approval&#8209;gated workflows.',
    lede: 'Save a multi-step Workflow that runs on schedules, repo events, Actions, or CI, or let the agent in any session spin one up on the fly. Every Run executes on your own machines and pauses for your approval wherever it&nbsp;matters.',
    desk: { ...RUN, crop: WHOLE_RUN, alt: 'Prepare a release running in Happier Workflows: Step 1 Check the build finished in 33 seconds, an If branch ran Step 2 Fix the failures in 5 minutes 12 seconds, and Step 3 Write the release notes is Waiting for your review.' },
    narrow: { lab: 'workflows/page-P3-read', size: [780, 1688], crop: [0, 96, 780, 1284], alt: 'Prepare a release on a phone: Check the build, an If branch that ran Fix the failures, and Write the release notes waiting for your review.' },
    cap: 'One Workflow run coordinating parallel agent steps, repair branches, and a human review gate.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'workflows-wall',
      label: 'Starts from your triggers · runs with any agent · reports where your team works',
      items: [
        // Starts from
        { icon: 'clock', label: 'Schedules' },
        { mark: 'github', label: 'GitHub', note: 'PRs · checks · issues' },
        { mark: 'sentry', label: 'Sentry' },
        { mark: 'posthog', label: 'PostHog' },
        { icon: 'sessions', label: 'After a turn' },
        { icon: 'lock', label: 'Before & after Actions' },
        { icon: 'pulse', label: 'Health checks & deploys' },
        { mark: 'postgres', label: 'Databases' },
        { icon: 'terminal', label: 'CI & CLI' },
        // Runs with
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'custom-acp', label: 'Any agent', note: 'per step' },
        // Reports to
        { mark: 'discord', label: 'Discord' },
        { mark: 'telegram', label: 'Telegram' },
        { mark: 'slack', label: 'Slack', note: 'with integration' },
        { mark: 'email', label: 'Email' },
      ],
    },

    {
      type: 'custom',
      id: 'in-session',
      eyebrow: 'ONE-OFF WORKFLOWS IN ANY SESSION',
      title: 'The multi&#8209;agent workflows people love in Claude, for every&nbsp;agent.',
      lede: 'Ask any session for a multi-part job: your agent drafts the stages and you approve, then subagents on any engine, cross-engine reviews, parallel lanes, Runs and Happier Actions work together live in your thread. Steer or pause any step, get one result back, and save it as a reusable Workflow whenever you want to run it again.',
      html: inSessionHTML(),
      mount: mountInSession,
    },

    {
      type: 'custom',
      id: 'gets',
      eyebrow: 'WHAT YOU CAN DO',
      title: 'Automate multi-step agent work without losing&nbsp;control.',
      html: getsHTML(),
      mount: mountGets,
    },

    {
      type: 'custom',
      id: 'sentence',
      eyebrow: 'PLAIN-ENGLISH AUTOMATIONS',
      title: 'Say when it starts. Say what it&nbsp;does.',
      lede: 'Build an automation in one readable sentence, or click a live event from your repo or servers to wire it up in seconds. Open it in Steps or Flow view anytime, select any step, and use Side Chat to revise the draft in place before you save.',
      html: sentenceHTML(),
      mount: mountSentence,
    },

    {
      type: 'loop',
      id: 'one-run',
      eyebrow: 'ONE WORKFLOW RUN',
      title: 'Branch, repair, run in parallel, and pause where you&nbsp;want.',
      lede: 'Toggle Pause for review on any step. Independent lanes keep moving while risky actions wait for your tap.',
      gateLabel: 'Pause for review',
      stops: [
        { id: 'trigger', label: 'Trigger', icon: 'branch', marks: [{ mark: 'github', label: 'GitHub' }], title: 'Trigger', text: 'A pull request opens and the saved version of the Workflow starts on your Machine. A schedule, a CI job or Run now starts the same Run.', pic: { ...SENTENCE, crop: TRIGGER, alt: 'A Workflow in Sentence view: When a pull request opens in northstar/happier if base is main, on MacBook Pro in ~/code/happier, find the cause then check the fix then tell me, with Edit with an agent and Run now.' } },
        { id: 'check', label: 'Check the build', icon: 'terminal', marks: [{ mark: 'claude', label: 'Claude Code' }], title: 'Check the build', text: 'An Agent step runs the release checks and returns a typed result: Passed, Failures and Version. Later steps read those fields, never pasted prose.' },
        { id: 'fix', label: 'If it failed: fix it', icon: 'branch', title: 'If it failed: fix it', text: 'An If step reads Check the build · Passed. When it is No, Fix the failures gets the exact list of failures and repairs them.', pic: { ...RUN, crop: REPAIR, alt: 'Check the build returns passed, failures and version; the If step reads Check the build · Passed and Fix the failures reads Check the build · Failures.' } },
        { id: 'lanes', label: 'Side by side', icon: 'subagents', marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }], title: 'Side by side', text: 'Three changelog lanes run in parallel, each with its own agent and, if you like, its own Git worktree. Roles for this run swaps the agent behind a role for one Run.', pic: { ...ACTIVITY, crop: TIMELINE, alt: 'Prepare a release Activity: Check the build, If Passed is No then ran, Fix the failures in 5 minutes 12 seconds, three Update the changelog lanes for server, mobile and desktop, and Write the release notes waiting for your review.' } },
        { id: 'review', label: 'Review the notes', icon: 'review', gateDefault: true, title: 'Review the notes', text: 'Use this result, Edit result, Discuss, or Generate result and continue. Later steps get exactly the version you approve, from your desk or your phone.', pic: { ...REVIEW, crop: HELD, alt: 'Prepare the 0.3 release running, with Write changelog waiting for your review: the result drawer shows Version, Summary and Highlights, with Use this result and Generate result and continue.' } },
        { id: 'result', label: 'Result', icon: 'check', title: 'Result', text: 'Posted back to the Session and to #releases. A Notify me step can ping you when there is news.' },
      ],
    },

    {
      type: 'custom',
      id: 'approvals',
      eyebrow: 'APPROVALS IN WORKFLOWS',
      title: 'A person decides exactly where it&nbsp;matters.',
      lede: 'One release Run, start to finish. It runs on its own and stops only at the amber steps, where you answer from your desk or your phone.',
      html: approvalsHTML(),
      mount: mountApprovals,
    },

    {
      type: 'custom',
      id: 'public-map',
      label: 'Share a Workflow map',
      html: `<div class="ed-spot wfm-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">SHARE A WORKFLOW</p><h3 id="public-map-h">Share a Workflow as a read&#8209;only map</h3><p>Send an unlisted link. Clients and partners inspect its steps and branches in a browser and comment when you allow it. Nobody can run it from the link, the same as <a class="ed-inline-link" href="/features/artifacts#public-link">Artifact links</a>.</p><ul class="ed-spot__pts"><li>Visitors open a read-only map showing triggers, branches, and approval gates without signing up, without permission to run the Workflow, and without seeing your machine credentials. Run history has its own authorization.</li><li>When enabled on the link, reviewers can leave comments and reactions without signing up. Review their notes inside Happier, revise the Workflow in the editor or Side Chat, and revoke or expire the link when done.</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage wfm-stage" data-palette="glacier" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${publicMapHTML()}</div></figure></div>`,
    },

    {
      type: 'spotlights',
      id: 'run-used',
      label: 'What a Run used',
      items: [
        {
          flip: true,
          eyebrow: 'RUN RECORD',
          title: 'See what a Run actually&nbsp;used',
          text: 'Each Run keeps the Agent, Machine, inputs and Workflow revision it started with, and the result fields the Workflow requires. Edits you make later apply to the next Run, never to this record.',
          points: [
            '<b>Required fields, checked.</b> A Run that misses one is marked Flawed instead of Finished.',
            '<b>Compare two Runs.</b> See which input, revision or Machine changed between them.',
          ],
          pic: { html: runUsedHTML, ar: 1, w: 460 },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'runs',
      eyebrow: 'RUNS',
      title: 'Every Run in one place: what needs you, what’s running, what&nbsp;finished.',
      lede: 'Runs gathers every automated and manual Run across your Machines and sandboxes. Questions and reviews come first, then live work on each Machine, then the history of every Workflow.',
      railLabel: 'Runs',
      items: [
        { id: 'now', label: 'Needs you first', icon: 'bell', title: 'Questions, reviews and sign-ins at the top.', text: 'Runs › Now opens on what is waiting for you: an agent’s question, a fix ready in Reviews, a Team sign-in an unattended Run needs. Answer it in place.',
          points: ['Each item opens straight to its question, review or sign-in', 'A parked Run gives its Machine slot back while it waits', 'The same items wait in Inbox and on your phone'],
          pic: { ...RUNS_NOW, crop: [760, 270, 1600, 600], alt: 'Runs, Needs you with 3 waiting: a question on #1502 Export CSV drops emoji, a TypeError fix whose review is ready in Reviews, and a Team sign-in an unattended run needs before it can rotate a secret.' } },
        { id: 'slots', label: 'Live on every Machine', icon: 'machines', title: 'See what runs on each Machine and sandbox.', text: 'Automation slots show each laptop, server and cloud sandbox with the Runs it holds and its free slots. Pause all stops new starts while active Runs finish.',
          points: ['Slots per Machine come from its Run settings', 'Offline Machines queue Runs until they are back', 'Pause all skips new triggers; it never replays them later'],
          pic: { ...RUNS_NOW, crop: [740, 880, 1520, 490], alt: 'Automation slots: build-1 with one parked run, build-2 full with two runs, a Daytona sandbox with one run, and build-3 offline.' } },
        { id: 'history', label: 'Every Run of a Workflow', icon: 'clock', title: 'Every Run of a Workflow, filtered by state.', text: 'Each Workflow keeps its own Runs: who or what started each one, when, how long it took, and where it is now. Filter to Working, Waiting, Finished or Flawed. <a class="ed-inline-link" href="#run-used">See what a Run used ↑</a>',
          points: ['Started by a label, a schedule, a person or CI', 'Step 2 of 3 tells you where a Run is without opening it', 'Keep history forever, or clear it'],
          pic: { ...RUNS_LIST, crop: [760, 830, 1990, 660], alt: 'Work the agent-ok queue, All runs filtered to the last 7 days: Working runs started by Issue labelled and Task ready, at Step 2 of 3 making the change and Step 3 of 3 watching CI.' } },
        { id: 'run', label: 'One Run, step by step', icon: 'workflow', title: 'Open any Run to see each step and its agent.', text: 'A Run shows its steps in Map, Steps or Activity, with the agent behind each one and its own conversation. A Run keeps the version it started with; your edits apply to the next one.',
          points: ['Open any step’s conversation to steer it', 'Retry one step, or run it again with another agent', 'The same Run on desktop, web and phone'],
          pic: { real: 'workflow-run.hero', crop: [700, 300, 1520, 1260], alt: 'Ship the checkout update, Running on MacBook Pro: Prepare changes with Claude completed, Review changes with Codex completed, and Deploy preview with Claude running, each with Open conversation.' } },
      ],
    },


    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Build, guard and automate',
      items: [
        {
          id: 'describe',
          eyebrow: 'NO-CODE BUILDER',
          title: 'Describe a workflow and test-run it in&nbsp;place.',
          text: 'Explain what you want in plain English and let an agent draft the steps. Switch freely between Sentence, Steps, and Flow views, test-run safely, and save explicitly with Undo.',
          points: [
            'Describe a multi-step job in plain English and let an agent draft the steps for you',
            'Switch between Sentence, Steps, and Flow views with branching and parallel lanes',
            'Test-run safely in place with explicit Save and Undo; nothing overwrites live triggers silently',
          ],
          pic: { ...FLOW, crop: GRAPH, alt: 'Prepare a release in the Flow view: Unsaved changes with Save and Run now; Manual start, Check the build, an If the build fails branch to Fix the failures, Review until it converges with Start review and Resolve the disputes, and Write the release notes; the Step inspector shows the prompt and its returns.' },
          cap: 'Visual workflow graph with parallel lanes, branches, and explicit save controls.',
        },
        {
          id: 'action-checks',
          eyebrow: 'ACTION HOOKS',
          title: 'Run checks before or after eligible Happier&nbsp;Actions.',
          text: 'Attach a workflow before a production deploy or after every commit. Wait for the check’s verdict, refuse with a clear reason, or pause for a human to approve.',
          points: [
            'Run automated checks before a Production deploy or after a commit or an eligible Happier Action',
            'Wait for a structured pass/fail verdict, refuse with a clear reason, or let a person approve',
            'Run on the acting person’s machine, and ask again if a shared check’s steps ever change',
          ],
          pic: { ...BEFORE, crop: GUARD, alt: 'Pre-deploy checks: Before a deploy to Production, wait for this workflow. When Before an Action, Action Deploy an app, Environment This environment · Production, While it runs Wait for its result or Just notify, If it fails Refuse or Let a person approve, then Run the release tests with Claude.' },
          cap: 'Checks run on the acting person’s machine before an Action proceeds.',
        },
        {
          id: 'automations-everywhere',
          eyebrow: 'AUTOMATIONS EVERYWHERE',
          title: 'Attach automations to supported servers, databases, and health&nbsp;checks.',
          text: 'Every Machine, Environment, Database, Health check, and Backup has its own Automations section, so a failed deploy or down service immediately starts a deduplicated investigation.',
          points: [
            'Open the Automations tab on any Machine, Environment, Database, Health check, or Backup',
            'Wire failed deploys, down services, or backup failures straight into deduplicated investigations',
            'Scope triggers to one specific resource or any matching resource you can see',
            'Send a notification when a Data View metric moves outside its recent normal range',
          ],
          marks: [{ mark: 'postgres', label: 'Postgres' }, { mark: 'github', label: 'GitHub' }, { mark: 'sentry', label: 'Sentry' }],
          pic: { ...ENV, crop: ENV_AUTOMATIONS, alt: 'The Production environment’s Automations section: Pre-deploy checks before each deploy, Tell #releases after each deploy, Diagnose a failed deploy, Nightly smoke tests, Free space when a backup fails, and Release freeze under Also runs here, allowed by you.' },
          cap: 'Environment automations reacting directly to failed deploys and health checks.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'patterns',
      eyebrow: 'BUILT-IN PATTERNS',
      title: 'Ten proven multi-agent patterns, ready in one&nbsp;click.',
      lede: 'Start from parallel implementations across worktrees, review-and-converge loops, specialist panels, or debates, and save any great Discussion as a reusable pattern.',
      html: patternsHTML(),
      mount: mountPatterns,
    },

    {
      type: 'custom',
      id: 'recipes',
      eyebrow: 'STARTERS & SESSION HABITS',
      title: 'Start from a recipe, or give any session a&nbsp;habit.',
      lede: `${WORKFLOW_STARTERS.length} editable starters come pre-wired with a trigger you can change, and Test run checks the saved copy in place. Inside a session, habits keep the work moving after every turn.`,
      html: recipesHTML(),
      mount: mountRecipes,
    },

    {
      type: 'tabs',
      id: 'pr-checks-and-check-first',
      eyebrow: 'PR CHECKS & CHECK FIRST',
      title: 'Investigate failing PR checks, and skip agent turns when nothing is&nbsp;wrong.',
      lede: 'React when CI turns red on a watched pull request, and put a fast script ahead of an agent so quiet checks finish with zero model turns. <a href="/features/software-factory">See the full Software Factory →</a>',
      railLabel: 'PR checks and check-first runs',
      items: [
        { id: 'pr-check', label: 'Failing PR check', icon: 'issue', title: 'Open an investigation when a check fails.',
          text: 'Bind the <b>Investigate a failing PR check</b> starter to GitHub check outcomes. When a check fails on a watched PR head, Happier opens an investigation Run on your chosen machine or sandbox with the failing check evidence, so you can inspect the cause or hand a fix to a session.',
          points: ['Reacts to check outcomes on the pull requests you watch', 'The Run starts with the failing job’s log and annotations', 'Run triggers on your own online machine at no platform cost, or let Happier Cloud receive webhooks and <a href="/features/always-on">wake a configured target when your laptop is closed</a>'],
          pic: { html: PRC_FAIL, ar: 1.25, w: 520 } },
        { id: 'check-first', label: 'Check first', icon: 'clock', title: 'Run a deterministic check before starting an agent turn.',
          text: 'Start a scheduled or event-driven Workflow with a deterministic script or bounded Code step on your machine or sandbox. When the check finds no work, the Run settles as <b>Skipped</b> with its reason in History and zero agent turns.',
          points: ['Start from a schedule, a supported MCP event, or any repo or server trigger', 'A deterministic script or bounded Code step runs first, on your machine or sandbox', 'No work found settles with the reason and zero agent turns'],
          pic: { html: PRC_QUIET, ar: 1.25, w: 520 } },
      ],
    },

    {
      type: 'tabs',
      id: 'more',
      eyebrow: 'SHIP & OPERATE',
      title: 'Version in Git, run from CI, and steer from your&nbsp;phone.',
      lede: 'See how Workflows fit into your repo, CI pipelines, mobile approvals and failure recovery.',
      railLabel: 'Ship and operate',
      items: [
        { id: 'repo-file', label: 'Version in Git', icon: 'file', title: 'Commit workflows as clean JSON files in your repository.', text: 'Review workflow changes in pull requests alongside your code, with no brittle YAML, and exports automatically omit machine placement and credentials.',
          points: [
            'Export any saved Workflow into one canonical JSON file with happier workflow definition export',
            'Review workflow changes in pull requests alongside code, with no brittle YAML',
            'Leave machine placement and credentials out automatically; Runs freeze the committed HEAD',
          ],
          pic: { code: REPO_CODE } },
        { id: 'ci', label: 'Run from CI', icon: 'terminal', title: 'Trigger and wait for workflows straight from CI or the CLI.', text: 'Validate workflows in CI, start runs with idempotency keys, and wait for structured JSON results from GitHub Actions or any script.',
          points: [
            'Validate committed workflow JSON in CI with happier workflow validate --json',
            'Start runs with a scoped API token and rejoin safely on retries using the same run ID',
            'Wait for terminal, attention, or paused states with structured JSON output',
          ],
          pic: { code: CI_CODE } },
        { id: 'phone', label: 'Phone approvals', icon: 'devices', title: 'Approve, pause, or stop running workflows from your phone.', text: 'Review generated notes, inspect step outputs, and tap Approve without opening your laptop.',
          points: [
            'Inspect generated release notes, diffs, and step outputs right on iOS or Android',
            'Choose Use this result, Edit, Discuss, or Generate result and continue from your phone',
            'Pause or stop active runs anytime without opening your laptop',
          ],
          pic: { ...PHONE_REVIEW, alt: 'Write the release notes on a phone, Waiting for your review: the published headline, what changed and breaking changes, with Use this result, Edit, Discuss and Generate result and continue.' } },
        { id: 'failures', label: 'Failure recovery', icon: 'pulse', title: 'Investigate, retry a step, or re-run with another agent.', text: 'When a step fails, inspect the exact error, retry cleanly, or hand the failed step to a different coding agent with clear status reporting.',
          points: [
            'Pinpoint the exact failing lane, missing typed field, or command error in one view',
            'Retry just the failed step, run again, or hand it to a different coding agent',
            'Open the failed run in the editor, fix the step, and re-run from it while earlier steps keep their results',
            'Distinguish clearly between interrupted runs and uncertain outcomes after a restart',
          ],
          pic: { ...FAILED, crop: FAILURE, alt: 'Prepare the 0.3 release Failed: Run test suite ended without a valid result. The Tests lane shows the failure, the inspector explains the missing Passed field, with Retry step, Run again, Conversation, Workspace and Technical details.' } },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'EVEN MORE BUILT IN',
      title: 'Everything else connected to your&nbsp;Workflows.',
      items: [
        { icon: 'plan', href: '#one-run', title: 'Wait for you and Run a workflow', text: 'Ask a person mid-Run for a yes or a value, or run another Workflow as one step.' },
        { icon: 'bell', href: '/features/channels', title: 'Notify me, only when there’s news', text: 'A Notify me step can stay quiet unless the agent reported something.' },
        { icon: 'pointer', href: '#one-run', title: 'Call a webhook', text: 'A step that posts JSON to any service, keeps the response and fails on an error status.' },
        { icon: 'gauge', href: '/features/machines', title: 'Run settings per Machine', text: 'Choose how many Runs may start at once on each Machine; extra Runs wait their turn.' },
        { icon: 'clock', href: '#specs', title: 'History you control', text: 'Each trigger’s History shows what fired and who edited it. Keep run history forever, or clear it.' },
        { icon: 'issue', href: '/features/discussions', title: 'Inbox and Boards', text: 'Repeated failures group as “Failed 3×”; held reviews wait in Needs you; Boards show Runs at a glance.' },
        { icon: 'key', href: '/features/teams', title: 'Shared approval profiles', text: 'Share a profile with people, Teams or Groups; Team and Project defaults only tighten.' },
        { icon: 'team', href: '/features/teams', title: 'Team-visible Runs', text: 'Share Workflows with Can use or Can edit; teammates can answer a held review.' },
        { icon: 'machines', href: '/features/teams', title: 'Run on a teammate’s Machine', text: 'With Can use, Runs execute on a shared Machine with your own account; the owner can stop them.' },
        { icon: 'cloud', href: '/features/servers', title: 'Environment jobs and deploy on push', text: 'Run a job on a schedule, or deploy on push or merge, automatically or after you ask.' },
        { icon: 'database', href: '/features/servers', title: 'Backups, restore drills and updates', text: 'Nightly backups, restore drills and Machine updates run as Workflows you can watch.' },
        { icon: 'factory', href: '/features/software-factory', title: 'Work a labelled queue', text: 'Label an issue agent-ok and a Workflow turns it into a reviewed pull request.' },
        { icon: 'review', href: '/features/reviews', title: 'PR review rules', text: 'Repository review and Review a pull request follow .happier/review-rules.json.' },
        { icon: 'voice', href: '/features/agents', title: 'Your agent and your voice', text: 'Ask a session agent or Voice to start, watch or pause a Workflow; reviews stay with you.' },
        { icon: 'search', href: '#sentence', title: 'Test this trigger', text: 'Check whether a recent event would have matched, without replaying it.' },
        { icon: 'subagents', href: '#patterns', title: 'Save a discussion as a Workflow', text: 'Capture a collaboration that worked, review it in the editor and save it to run again with a new question.' },
        { icon: 'sessions', href: '#recipes', title: 'Runs that continue a session', text: 'A saved Workflow can write into an existing conversation instead of starting another agent.' },
        { icon: 'pointer', href: '#sentence', title: 'Signed webhook triggers', text: 'Start Runs from signed GitHub deliveries, rotate the secret and replay a dead letter, or choose Poll for changes when no event may be missed.' },
      ],
    },

    {
      type: 'ledger',
      id: 'specs',
      eyebrow: 'UNDER THE HOOD',
      title: 'JSON workflows. Explicit consent. Full CLI &amp;&nbsp;SDK.',
      rows: [
        {
          title: 'happier CLI & SDK',
          claim: 'Validate, start, wait on and trigger Runs from any shell.',
          body: 'CI calls the same Actions as Run now, with a scoped API token; a token can be limited to the Workflows it may run.',
          specs: [
            ['Runs', '<code>workflow run start · wait · get</code>'],
            ['Triggers', '<code>trigger add · run_now · test</code>'],
            ['Automations', '<code>automation run --idempotency-key</code> · <code>watch-pr</code>'],
            ['SDK', '<code>client.actions.workflow.*</code>'],
          ],
          code: {
            title: 'Terminal · CI & repo Workflows',
            copy: CLI_COPY,
            html: `<span class="c-dim"># 1. Start the repo Workflow on your Machine</span>
<span class="c-sun">$</span> happier workflow run start \\
  --run-id "$HAPPIER_RUN_ID" \\
  --source-json '{"kind":"repo",
    "workflow":"repo:.happier/workflows/ci.yaml"}' \\
  --machine-id "$HAPPIER_MACHINE_ID" \\
  --project-directory \\
    "$HAPPIER_PROJECT_DIRECTORY" --json

<span class="c-dim"># 2. Watch a pull request once</span>
<span class="c-sun">$</span> happier automation watch-pr \\
  --on ciFailed --once --by 2026-12-04T18:00Z`,
          },
          cap: 'Version definitions in Git, start Runs from CI, and follow the same Run in Happier.',
        },
        {
          title: 'Repository workflow files',
          claim: 'Digest-reviewed YAML in .happier/workflows/, frozen per Run.',
          body: 'New or changed file content asks for a one-time person review per Project; each Run freezes the accepted definition and records its digest.',
          specs: [
            ['Location', '<code>.happier/workflows/*.yaml</code> or <code>.yml</code>'],
            ['Source', '<code>kind: "repo"</code>, <code>workflow: "repo:&lt;path&gt;"</code>'],
            ['Review', 'New or changed digests require person approval'],
            ['Retries', 'Same <code>--run-id</code> rejoins the admitted Run'],
          ],
          code: {
            title: 'source',
            copy: '{"kind":"repo","workflow":"repo:.happier/workflows/ci.yaml"}',
            html: `<span class="c-dim">// --source-json</span>
{
  <span class="c-sun">"kind"</span>: "repo",
  <span class="c-sun">"workflow"</span>: "repo:.happier/workflows/ci.yaml"
}`,
          },
          cap: 'Keep Machine placement and credentials out of repository definitions; review approves each digest.',
        },
        {
          title: 'Safety boundary',
          claim: 'Commands stay literal, and approvals stay with people.',
          body: 'On E2EE Accounts, definitions, trigger filters, snapshots, progress and results are end-to-end encrypted; steps pass typed references.',
          specs: [
            ['Commands', 'Literal text; event data arrives on stdin and declared env vars'],
            ['Triggers', 'Adding, changing or running one asks first'],
            ['Agents', 'Can’t exceed their own permissions through a Workflow'],
            ['Shared checks', 'Re-asks when steps change; no loops'],
          ],
          code: SAFETY_CODE,
          cap: 'Event values and results never become shell text, and tokens never skip Ask first.',
        },
        {
          title: 'Where Runs execute',
          claim: 'Your CI runner only asks; your own Machine does the work.',
          body: 'The Machine’s daemon claims the Run; a sleeping Machine queues it. The runner needs only the CLI.',
          specs: [
            ['Executor', 'Your Machine, its agents and credentials'],
            ['Start slots', 'Per Machine in <b>Run settings</b>, default 4'],
            ['Snapshot', 'Each Run keeps the version it started with'],
            ['Recovery', '<i>interrupted</i> vs <i>outcome uncertain</i>'],
          ],
          code: PLACEMENT_CODE,
          cap: 'One Run from admission to recovery, on the Machine that owns the work.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Workflows',
      items: [
        ['How are Happier Workflows different from GitHub Actions or cron scripts?', 'Cron jobs and CI steps run fixed shell commands on throwaway runners. They can’t reason through a failing test, continue a coding session, or pause for you to edit a draft. Happier Workflows run on your own Machines, mix Claude, Codex, Antigravity and other agents with Actions and shell commands, and pass typed results between steps. CI can start and follow the same Run with <code>happier workflow run start</code>.'],
        ['Can an agent start a Workflow from inside my session?', 'Yes. The agent in any live session can write a one-off Workflow and run it on the spot: research with Claude Code, implement, have Codex and Antigravity review side by side, then verify. The Run starts under your usual approval rules, and its results come back to the session.'],
        ['What’s the difference between a saved Workflow and a one-off Workflow?', 'A saved Workflow is one you keep: it runs on schedules, repo events, Actions, chat or CI, and you can share it or version it in Git. A one-off Workflow is written by an agent for the job in front of it and runs inside the session. Both use the same steps, approvals and Machines.'],
        ['Can I pause a Workflow for approval before it deploys or opens a PR?', 'Yes. Turn on <b>Pause for review</b> for a step, and later steps wait until you choose <b>Use this result</b>, <b>Edit result</b>, <b>Discuss</b>, or <b>Generate result and continue</b>. Add a <b>Wait for you</b> step to ask for a yes or a value mid-Run. Or attach a Workflow <b>before an Action</b> such as a Production deploy, so a failing check refuses it with its reason or asks a person to approve. Actions inside a Run still follow your approval rules, so anything set to <b>Ask first</b> asks you.'],
        ['Where do I see every Run and what needs me?', 'Open <b>Runs</b>. <b>Now</b> lists what is waiting for you first (questions, results held for review, sign-ins), then the live Automation slots on each Machine and sandbox. Each Workflow also keeps its own Runs, which you can filter by Working, Waiting, Finished or Flawed, and any Run opens to its steps, agents and conversations.'],
        ['How do I read a hosted Data View result?', 'Open the successful Run and choose <b>View Data View result</b>. SQL results show the returned rows and columns, and scheduled or threshold-triggered Workflows can freeze and deliver an HTML/chart digest from eligible opted-in sources. Start a side chat from the result to ask about that Run, or choose <b>Renew Cloud access</b> on a failed Run when Cloud refresh needs approval after a View edit or database login change.'],
        ['Can I start from a template?', `Yes. Ten built-in multi-agent patterns, such as Keep going until done, Plan with a panel and Parallel implementations, start from <b>Run…</b> in any session or Discussion. ${WORKFLOW_STARTERS.length} starters, such as Investigate a failing PR check and Nightly backups, come with an editable trigger. <b>Save as pattern</b> turns a good Discussion exchange into your own Workflow.`],
        ['Can a check stop a deploy?', 'Yes. A Workflow that runs before a deploy can wait for its result and, if it fails, refuse the deploy with the reason shown to you and the agent, or let a person approve. An agent can’t approve its own refused Action. A person can still approve, so checks are guardrails, not tamper-proof Team enforcement.'],
        ['Can I version Workflows in Git and trigger them from CI?', 'Yes. <code>happier workflow definition export</code> writes a <code>{ "kind": "happier.workflow", "version": 1, "definition": … }</code> JSON file you commit at any path, such as <code>.happier/workflows/ci.json</code>. CI authenticates with a scoped API Token and runs <code>happier workflow run start</code> with a <code>repo_file</code> source, then <code>run wait</code> and <code>run get</code>. Happier reads the file from the Machine’s committed HEAD and freezes it for that Run.'],
        ['Can a Workflow continue an existing Session?', 'Yes. Each step can start a fresh session, continue the session that started the Run, write into another existing session with the context it already has, or run as a Background run outside your transcript. Your own messages in that session always take priority.'],
        ['Can I start a Workflow from Slack, Discord or email?', 'Yes, through a conversation binding. A message in Discord, Telegram, Slack, GitHub or Email starts the Run, and the final result comes back to that thread. Chat input is text only, and Slack needs an installed, working integration.'],
        ['What if my Machine is asleep or offline?', 'The Run waits in the queue until the Machine is back, then its daemon claims it. A schedule that couldn’t run shows as Missed in History and isn’t caught up later, so nothing runs twice by surprise. To keep triggers and schedules answered while every laptop sleeps, use <a href="/features/always-on">Always-On</a>: it wakes a cloud machine or starts a sandbox for the Run.'],
        ['What happens if I edit a Workflow while a Run is in progress?', 'Nothing breaks. Every Run keeps the exact definition and role choices it started with. Your edits apply to future Runs only.'],
        ['How does Happier keep shell commands and shared Team checks safe?', 'Event values and step outputs are never pasted into shell commands; commands receive JSON on stdin and declared environment variables. A shared check runs on your Machine only after you review its steps and choose <b>Allow</b>, and again whenever its steps change. API Tokens never skip <b>Ask first</b> approvals, and an agent can’t arm a trigger without asking.'],
        ['Are Workflows free, self-hostable and end-to-end encrypted?', 'Yes. Workflows, triggers, built-in patterns and CI runs are open source and MIT-licensed on Happier Cloud or your own Home. Steps run on your Machines with your existing agent subscriptions or keys, and definitions, trigger filters and Runs stay end-to-end encrypted on E2EE Accounts.'],
      ],
    },
  ],

  close: {
    title: 'Put your repeatable engineering work on&nbsp;rails.',
    text: 'Join the 0.3 alpha by email or with Discord for early access and #0-3-alpha on Discord.',
    gaTitle: 'Put your repeatable engineering work on&nbsp;rails.',
    gaText: 'Open source, MIT-licensed, and running repeatable agent workflows on the machines you already own.',
  },
};
