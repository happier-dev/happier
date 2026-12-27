// Reviews: agents that didn't write the code check it, check each other, and you decide. Live scenes (../scenes/reviews) open the
// chapters; four working demos are the heart of the page: #build-a-review (choose who reads), #decide-fix (question a finding, send the
// fixes), #walkthrough-tour (a pull request as ordered stops) and #rounds (round 1 and round 2 on one record).
//
// What the page may say: only fresh reviewers are read-only; reproduction steps come only from Clawpatch; a Double-check suggests and
// you decide; Round 2 marks findings and you decide what is fixed; outside authors wait for approval; author-kind rules are GitHub's;
// the commands shown exist (session review start, reviews list, review get, review verdict submit).
// The demos reuse the app's own words (reviewWalkthroughTranslations, runPage translations). Styles: /features/reviews.
import { theme } from '../engines/runtime.ts';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { paintMarks } from '../engines/marks-r11.js';

import { REVIEW_FINDINGS as FINDINGS, REVIEW_FINDINGS_PHONE as FINDINGS_PHONE, FINDING_PHONE } from '../shared/reviewCaptures.js';
import { reserveHTML } from '../engines/reserve.js';
import * as hunt from '../scenes/reviews/hunt.js';
import * as lamps from '../scenes/reviews/lamps.js';
import { TOUR, TOUR_DELTA, TOUR_FILES } from '../scenes/reviews/pull-request.js';
import * as quiet from '../scenes/reviews/quiet.js';
import * as read from '../scenes/reviews/read.js';
import { who } from '../scenes/reviews/read.js';
import * as shelf from '../scenes/reviews/shelf.js';
import { head as auiHead, row as auiRow, group as auiGroup, btn as auiBtn, notice as auiNotice } from '../engines/aui.js';
const START = { lab: 'reviews/start-sheet', size: [2880, 3640] };
const ROUND2 = { lab: 'reviews/detail-round2', size: [2880, 3406] };
const FIXED = { lab: 'reviews/detail-fixed', size: [2880, 3006] };

// The verified blocker: the whole "Blockers 2" group, its closed border included, stopping above "Should fix".
const BLOCKER = [756, 1596, 2003, 1388];
// Step 1 of the start sheet through Step 2 · Double-check, ending on the divider above "Add a step".
const REVIEWERS = [788, 972, 1304, 1610];
// Round 2: the three Steps (engines, double-check, people) and the round filter, ending above "Blockers".
const ROUND_TWO = [756, 80, 2003, 1254];
// Publish to #2481, focused: review type, summary and the first chosen comment, readable at the spotlight's width.
const PUBLISH = [839, 118, 1202, 860];
// detail-round2: Step 1 (engines and Bots, each with its own result) and Step 2 (each agent's own double-check), cut on the
// whitespace right of the last result so no step count is clipped.
const PANELS = [813, 540, 1347, 290];
// session-finished: Claude's reply, the edit and test lines, and the "Review after each turn" offer.
const AFTER_TURN = [1060, 395, 1380, 375];
// session-card: the Review card in the session, "Needs decision" with its two blockers and Open review, cut on the
// whitespace around the card.
const INBOX = [1062, 686, 1388, 506];
// detail-findings, focused: the header, the three counts and the CodeRabbit rate-limit line with its Retry, through the tabs.
const COVERAGE = [790, 150, 1930, 680];
// detail-findings, the summary through the end of Codex's question, cut on the content column instead of the window edge.
const SUMMARY_TIGHT = [790, 150, 1930, 1450];
// detail-running: the reviewer cards and the four findings so far, cut on the content column with no empty pane below.
const RUNNING = [800, 280, 1480, 900];


const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => { const size = +c.dataset.size; paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 }); });
const paintAll = (root) => { paintIcons(root); paintMarks(root, theme()); };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const tick = '<i class="rv-tick">' + CHECK + '</i>';
/** A diff as HTML: lines starting with + or − become ins/del rows. */
const diffHTML = (lines) => lines.map((l) => (l[0] === '+' ? `<ins>${esc(l)}</ins>` : l[0] === '-' ? `<del>${esc('−' + l.slice(1))}</del>` : `<span>${esc(l)}</span>`)).join('');
const radio = (attr, value, label, on) => `<button type="button" role="radio" ${attr}="${value}" aria-checked="${on}">${label}</button>`;

/* ── Choose who reads it (#build-a-review) ──────────────────────────────────────────────────────────────────────────────
   The app's Start a review flow with room around it: what to review, everybody who can review it as a tile, an optional Double-check
   step, the options, who lands in the Review and the same review as a `happier session review start` command. The command is written
   only from flags that exist (--engines, --base-branch, --instructions, --json); what the command line can't carry is named as an app or
   --input-json choice. An engine that can't take the subject says why, in the product's own words. */
const SUBJECTS = {
  pending: { label: 'Pending changes', line: 'Pending changes · fix-settings-modal · 9 files' },
  staged: { label: 'Staged', name: 'Staged changes', line: 'Staged changes · fix-settings-modal · 4 files' },
  branch: { label: 'A branch', name: 'fix/settings-modal against main', line: 'fix/settings-modal · Compare with main · 12 files' },
  pr: { label: 'PR #2481', name: 'PR #2481 at its pinned head', line: 'PR #2481 · pinned head 4f2a91c · 7 files' },
  repo: { label: 'Whole repo', name: 'the whole repository', line: 'acme-web · the whole repository' },
};
const REVIEWERS_B = [
  { id: 'claude', kind: 'sessions', mark: 'claude', name: 'Claude Code', sub: 'Opus 5.5 · new, read-only', engine: 'claude', on: true },
  { id: 'codex', kind: 'sessions', mark: 'codex', name: 'Codex', sub: 'GPT-5.5 · new, read-only', engine: 'codex', on: true },
  { id: 'session', kind: 'sessions', icon: 'sessions', name: 'This session', sub: 'Keeps its context', app: true },
  { id: 'bot', kind: 'bots', icon: 'bot', name: 'PR Reviewer', sub: 'Bot', app: true },
  { id: 'maya', kind: 'people', person: 'maya', name: 'Maya Reyes', sub: 'Required · reviews in Happier', app: true, on: true },
  { id: 'ari', kind: 'people', person: 'ari', name: 'Ari Novak', sub: 'Optional · reviews in Happier', app: true },
  { id: 'coderabbit', kind: 'engines', mark: 'coderabbit', name: 'CodeRabbit', sub: 'Change review', engine: 'coderabbit', not: { repo: 'Reviews changes, not the whole repository.' } },
  { id: 'deepsec', kind: 'engines', mark: 'deepsec', name: 'DeepSec', sub: 'Security review', repoSub: 'Repository security audit', engine: 'deepsec' },
  { id: 'roborev', kind: 'engines', mark: 'roborev', name: 'RoboRev', sub: 'Panel: security-pair', engine: 'roborev' },
  { id: 'clawpatch', kind: 'engines', mark: 'clawpatch', name: 'Clawpatch', sub: 'Repository Hunt', engine: 'clawpatch', only: 'repo', onlyWhy: 'Start Clawpatch from a repository Hunt.' },
];
const FILTERS = [['all', 'All'], ['sessions', 'Sessions'], ['bots', 'Bots'], ['people', 'People'], ['engines', 'Engines']];

/* What the Start a review sheet shows for a state; the server HTML draws RB_START, so the sheet and the panel beside it have
   their final height before the script runs, and render() draws every later state with the same functions. */
const RB_FOCUS = 'Check state lifecycle and regressions.';
const RB_START = { subj: 'pending', on: new Set(REVIEWERS_B.filter((r) => r.on).map((r) => r.id)), dc: false, accept: false, then: 'report', filt: 'all', transcript: false, walk: false };
const rbUsable = (r, S) => !(r.only && r.only !== S.subj) && !r.not?.[S.subj];
const rbWhy = (r, S) => (r.only && r.only !== S.subj ? r.onlyWhy : r.not?.[S.subj]);
const rbSub = (r, S) => (rbUsable(r, S) ? (S.subj === 'repo' && r.repoSub ? r.repoSub : r.sub) : rbWhy(r, S));
const rbCommand = (S, focusText) => {
  const sel = REVIEWERS_B.filter((r) => S.on.has(r.id) && rbUsable(r, S));
  const engines = sel.filter((r) => r.engine).map((r) => r.engine);
  const focus = focusText.trim().replace(/"/g, '\\"');
  const appOnly = sel.some((r) => r.app) || S.dc || S.transcript || S.walk || S.then === 'fix';
  const L = [];
  if (S.subj === 'pr') {
    L.push('<span class="c-dim"># PR #2481 is reviewed at its pinned head.</span>', '<span class="c-dim"># Start it from the PR, or let your PR rules start it.</span>', '', '<span class="c-dim"># Then follow it from the shell:</span>', '<span class="c-sun">$</span> happier reviews list --needs-decision --json');
    return { html: L.join('\n'), copy: 'happier reviews list --needs-decision --json' };
  }
  if (S.subj === 'repo') {
    L.push('<span class="c-dim"># The whole repository runs as a Hunt:</span>', '<span class="c-dim"># a saved Repository review workflow.</span>', '<span class="c-dim"># Save it, then run it now or on a schedule.</span>', '', '<span class="c-sun">$</span> happier reviews list --needs-decision --json');
    return { html: L.join('\n'), copy: 'happier reviews list --needs-decision --json' };
  }
  const subjName = SUBJECTS[S.subj].name || SUBJECTS[S.subj].label;
  L.push(`<span class="c-dim"># ${esc(subjName)}</span>`, '<span class="c-sun">$</span> happier session review start fix-settings-modal \\');
  if (engines.length) L.push(`    --engines ${engines.join(',')} \\`);
  if (S.subj === 'branch') L.push('    --base-branch main \\');
  if (focus) L.push(`    --instructions "${esc(focus)}" \\`);
  L.push('    --json');
  if (appOnly) L.push('', '<span class="c-dim"># Bots, people, extra steps and options:</span>', '<span class="c-dim"># set them in the app or with --input-json.</span>');
  const copy = ['happier session review start fix-settings-modal', engines.length ? `--engines ${engines.join(',')}` : '', S.subj === 'branch' ? '--base-branch main' : '', focus ? `--instructions "${focus}"` : '', '--json'].filter(Boolean).join(' ');
  return { html: L.join('\n'), copy };
};
const RB_KIND = { sessions: 'Agent', bots: 'Bot', people: 'Teammate', engines: 'Engine' };
const RB_GIVES = { sessions: 'Findings', bots: 'Findings', people: 'Line comments and a verdict', engines: 'Its own result' };
const rbSel = (S) => REVIEWERS_B.filter((r) => S.on.has(r.id) && rbUsable(r, S));
const rbConvHTML = (S) => rbSel(S).map((r) => `<li class="rp-in">${r.person ? rpAv(r.person, 22) : r.mark ? who(r.mark) : dotIcon(r.icon, 22)}<span><b>${esc(r.name)}</b><small>${RB_KIND[r.kind]} · ${RB_GIVES[r.kind]}</small></span></li>`).join('')
  + (S.dc ? `<li class="rp-in">${who('claude')}<span><b>Double-check</b><small>Step 2 · re-checks every finding, read-only</small></span></li>` : '');
const rbConvN = (S) => { const n = rbSel(S).length; return `${n} reviewer${n === 1 ? '' : 's'}${S.dc ? ' + double-check' : ''}`; };
const rbSay = (S) => {
  const sel = rbSel(S), deep = S.on.has('deepsec'), subjName = SUBJECTS[S.subj].name || SUBJECTS[S.subj].label;
  let say = sel.length ? `${sel.length} reviewer${sel.length === 1 ? '' : 's'} on ${subjName}${S.dc ? ', then a read-only Double-check of their findings' : ''}.` : 'Pick at least one reviewer.';
  if (deep && !S.accept) say += ' DeepSec waits for you to acknowledge its paid run before starting.';
  if (S.subj === 'repo' && S.on.has('coderabbit')) say += ' CodeRabbit reviews changes, not the whole repository, so it sits this one out.';
  if (S.subj !== 'repo' && S.on.has('clawpatch')) say += ' Clawpatch runs from a repository Hunt.';
  return say;
};
const RB_SAVED = 'Saved as a workflow: the same roster, steps and options are one press away next time, or on a trigger in Workflows.';
/* Every line the builder can say, as ghosts (engines/reserve.js): the longest roster per subject, each refusal, the save. */
const RB_SAYS = [
  ...Object.keys(SUBJECTS).map((subj) => rbSay({ ...RB_START, subj, on: new Set(REVIEWERS_B.map((r) => r.id)), dc: true })),
  ...Object.keys(SUBJECTS).flatMap((subj) => REVIEWERS_B.filter((r) => !rbUsable(r, { subj })).map((r) => `${r.name}: ${rbWhy(r, { subj })}`)),
  RB_SAVED,
];

const buildHTML = () => `<div class="rv rv-b" data-rb>
    <div class="rv-b__top">
      <div class="rv-seg" role="radiogroup" aria-label="What to review">${Object.entries(SUBJECTS).map(([k, s], i) => radio('data-rb-subj', k, s.label, i === 0)).join('')}</div>
      <p class="rv-hint ed-reserve"><span data-rb-line>${SUBJECTS.pending.line}</span>${reserveHTML(Object.values(SUBJECTS).map((s) => s.line))}</p>
    </div>
    <section aria-label="Step 1: who reviews">
      <div class="rv-filt" role="group" aria-label="Show reviewers">${FILTERS.map(([k, l], i) => `<button type="button" data-rb-filt="${k}" aria-pressed="${i === 0}">${l}</button>`).join('')}</div>
      <ul class="rv-who">${REVIEWERS_B.map((r) => `<li data-kind="${r.kind}"><button type="button" class="rv-chip" data-rb-r="${r.id}" aria-pressed="${!!r.on}">${r.person ? rpAv(r.person, 38) : r.mark ? who(r.mark) : dotIcon(r.icon, 38)}<b>${esc(r.name)}</b><small data-rb-sub>${esc(rbSub(r, RB_START))}</small>${tick}</button></li>`).join('')}</ul>
      <div class="rv-b__note"><p class="rv-ready" data-rb-ready>2 more agents aren’t set up on mac-studio.</p>
        <label class="rv-opt rv-cost" data-rb-cost data-away><input type="checkbox" data-rb-accept><span class="rv-opt__t" aria-hidden="true"></span><span><b>Acknowledge paid DeepSec run</b><small>Billed to your own account, not to Happier. Happier does not calculate an estimate or save consent; asked on every paid start.</small></span></label></div>
    </section>
    <div class="rv-b__more">
      <section class="rv-b__opts" aria-label="Steps and options">
        <div class="rv-b__step">
          <button type="button" class="rv-btn" data-rb-add><b>+ Add a step</b><small>Double-check what they find</small></button>
          <div class="rv-dc" data-rb-dc data-away role="group" aria-label="Step 2: Double-check">${who('claude')}<span><b>Step 2 · Double-check</b><small>Claude Code · Opus 5.5 · checks the findings from step 1, can’t edit code</small></span><button type="button" class="rv-btn rv-btn--ghost" data-rb-rm>Remove</button></div>
        </div>
        <label class="rv-opt"><input type="checkbox" data-rb-opt="transcript"><span class="rv-opt__t" aria-hidden="true"></span><span><b>Include the session’s transcript</b><small>Reviewers read the conversation as well as the code</small></span></label>
        <label class="rv-opt"><input type="checkbox" data-rb-opt="walk"><span class="rv-opt__t" aria-hidden="true"></span><span><b>Walk me through it</b><small>One narrator writes a walkthrough from all the findings</small></span></label>
        <div class="rv-then"><b id="rb-then">Then</b><div class="rv-seg" role="radiogroup" aria-labelledby="rb-then">${radio('data-rb-then', 'report', 'Report only', true)}${radio('data-rb-then', 'fix', 'Fix in this session', false)}</div></div>
        <label class="rv-focus"><b>Focus</b><input type="text" data-rb-focus value="${RB_FOCUS}" maxlength="80" aria-label="Anything the reviewers should look at first"></label>
      </section>
      <section class="rv-b__conv" aria-label="Everyone lands in one Review"><header><b>One Review, one round</b><small data-rb-conv-n>${rbConvN(RB_START)}</small></header><ul data-rb-conv>${rbConvHTML(RB_START)}</ul><p>Agents and engines bring findings. People get the request in their Inbox, read the change in Happier, and bring line comments and a verdict: Approve, Request changes or Comment. Everything lands on one record.</p></section>
      <aside class="rv-b__cli" aria-label="The same review from a terminal"><div class="ed-code"><div class="ed-code__bar"><span>Terminal · the same review</span><button type="button" data-rb-copy aria-label="Copy the command"><span class="label">Copy</span></button></div><pre><code data-rb-cmd>${rbCommand(RB_START, RB_FOCUS).html}</code></pre></div>
        <button type="button" class="rv-btn" data-rb-save aria-pressed="false">Save as workflow</button></aside>
    </div>
    <p class="rv-status ed-reserve"><span aria-live="polite" data-rb-status>${esc(rbSay(RB_START))}</span>${reserveHTML(RB_SAYS.map(esc))}</p>
  </div>`;

function mountBuild(sec) {
  const root = sec.querySelector('[data-rb]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const S = { ...RB_START, on: new Set(RB_START.on) };
  let lastCopy = '';
  const usable = (r) => rbUsable(r, S);
  const why = (r) => rbWhy(r, S);
  /** Two things share one place, so choosing never moves the page. */
  const swap = (a, b, on) => { a.toggleAttribute('data-away', !on); a.inert = !on; b.toggleAttribute('data-away', on); b.inert = on; };
  const command = () => rbCommand(S, q('[data-rb-focus]').value);
  const render = () => {
    root.dataset.subj = S.subj;
    q('[data-rb-line]').textContent = SUBJECTS[S.subj].line;
    qa('[data-rb-subj]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rbSubj === S.subj)));
    qa('[data-rb-filt]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.rbFilt === S.filt)));
    qa('.rv-who li').forEach((li) => { const off = S.filt !== 'all' && li.dataset.kind !== S.filt; li.toggleAttribute('data-off', off); li.inert = off; });
    REVIEWERS_B.forEach((r) => {
      const b = q(`[data-rb-r="${r.id}"]`), ok = usable(r);
      b.setAttribute('aria-pressed', String(ok && S.on.has(r.id)));
      if (ok) b.removeAttribute('aria-disabled'); else b.setAttribute('aria-disabled', 'true');
      b.querySelector('[data-rb-sub]').textContent = rbSub(r, S);
    });
    const deep = S.on.has('deepsec');
    swap(q('[data-rb-cost]'), q('[data-rb-ready]'), deep);
    q('[data-rb-accept]').checked = S.accept;
    swap(q('[data-rb-dc]'), q('[data-rb-add]'), S.dc);
    qa('[data-rb-then]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rbThen === S.then)));
    const cmd = command(); lastCopy = cmd.copy;
    q('[data-rb-cmd]').innerHTML = cmd.html;
    q('[data-rb-conv]').innerHTML = rbConvHTML(S);
    q('[data-rb-conv-n]').textContent = rbConvN(S);
    paintAll(q('[data-rb-conv]'));
    q('[data-rb-status]').textContent = rbSay(S);
  };
  const changed = () => { const s = q('[data-rb-save]'); s.setAttribute('aria-pressed', 'false'); s.removeAttribute('data-done'); s.textContent = 'Save as workflow'; render(); };

  qa('[data-rb-subj]').forEach((b) => b.addEventListener('click', () => { S.subj = b.dataset.rbSubj; changed(); }));
  qa('[data-rb-filt]').forEach((b) => b.addEventListener('click', () => { S.filt = b.dataset.rbFilt; render(); }));
  qa('[data-rb-r]').forEach((b) => b.addEventListener('click', () => {
    const r = REVIEWERS_B.find((x) => x.id === b.dataset.rbR);
    if (!usable(r)) { q('[data-rb-status]').textContent = `${r.name}: ${why(r)}`; return; }
    if (S.on.has(r.id)) S.on.delete(r.id); else S.on.add(r.id);
    if (r.id === 'deepsec' && !S.on.has('deepsec')) S.accept = false;
    changed();
  }));
  q('[data-rb-accept]').addEventListener('change', (e) => { S.accept = e.target.checked; changed(); });
  q('[data-rb-add]').addEventListener('click', () => { S.dc = true; changed(); q('[data-rb-rm]').focus(); });
  q('[data-rb-rm]').addEventListener('click', () => { S.dc = false; changed(); q('[data-rb-add]').focus(); });
  qa('[data-rb-opt]').forEach((c) => c.addEventListener('change', () => { S[c.dataset.rbOpt] = c.checked; changed(); }));
  qa('[data-rb-then]').forEach((b) => b.addEventListener('click', () => { S.then = b.dataset.rbThen; changed(); }));
  q('[data-rb-focus]').addEventListener('input', changed);
  q('[data-rb-save]').addEventListener('click', (e) => {
    const b = e.currentTarget; b.setAttribute('aria-pressed', 'true'); b.setAttribute('data-done', ''); b.textContent = '✓ Saved as a workflow';
    q('[data-rb-status]').textContent = RB_SAVED;
  });
  q('[data-rb-copy]').addEventListener('click', (e) => {
    const b = e.currentTarget;
    try { navigator.clipboard?.writeText(lastCopy).catch(() => {}); } catch { /* clipboard unavailable: the label still confirms */ }
    b.setAttribute('data-done', ''); b.querySelector('.label').textContent = 'Copied';
    setTimeout(() => { b.removeAttribute('data-done'); b.querySelector('.label').textContent = 'Copy'; }, 1600);
  });
  render();
  paintAll(root);
}

/* ── The real Review page (#decide-fix, #rounds) ─────────────────────────────────────────────────────────────────────
   Drawn from the app's own anatomy (apps/ui ReviewDetailView, ReviewFindingsList, ReviewFindingRow, ReviewQuestions,
   ReviewSubmitPanel, ReviewActivityFeed) and its copy (reviewWalkthrough + runPage review strings): the header with its
   facts and Submit review, one glance sentence, the round's steps where agents, engines and people each say what they did,
   the plain tabs, decision pills with the only counts, severity sections of finding rows, and the opened finding's
   Where / Double-check / Conversation. A teammate is a reviewer like any agent: her line comment is a finding in the
   same round, she is asked again on round 2, and her verdict is a real verdict. */
const SV = (d, w = 1.7) => `<svg class="rp-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const RI = {
  circle: SV('<circle cx="12" cy="12" r="8.5"/>'),
  accept: SV('<circle cx="12" cy="12" r="8.5"/><path d="M8.4 12.3l2.5 2.5 4.8-5.1"/>'),
  ignore: SV('<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/>'),
  later: SV('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6V12l2.9 1.9"/>'),
  chat: SV('<path d="M5.2 5h13.6c.7 0 1.2.5 1.2 1.2v9.3c0 .7-.5 1.2-1.2 1.2H9.5L5 20.2V6.2C5 5.5 5.5 5 6.2 5z"/>'),
  flask: SV('<path d="M9.4 3.6h5.2M10.4 3.6v5.9l-5.2 8.8a1.4 1.4 0 0 0 1.2 2.1h11.2a1.4 1.4 0 0 0 1.2-2.1l-5.2-8.8V3.6M7.5 14.5h9"/>'),
  file: SV('<path d="M13.6 3.6H7.2c-.7 0-1.2.5-1.2 1.2v14.4c0 .7.5 1.2 1.2 1.2h9.6c.7 0 1.2-.5 1.2-1.2V8z"/><path d="M13.6 3.6V8H18"/>'),
  copy: SV('<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.2c0-.9-.7-1.7-1.7-1.7H6.2c-.9 0-1.7.8-1.7 1.7v7.6c0 .9.8 1.7 1.7 1.7h2.3"/>'),
  dots: '<svg class="rp-ic" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>',
  chev: SV('<path d="M7 10l5 5 5-5"/>', 2),
  up: SV('<path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/>', 2.2),
  tick: SV('<path d="M5.5 12.5l4.2 4.2L18.5 7.5"/>', 2.6),
  list: SV('<path d="M10.5 6.5h9M10.5 12h9M10.5 17.5h9M4.2 6.6l1.3 1.3 2.4-2.6M4.2 12.1l1.3 1.3 2.4-2.6M4.2 17.6l1.3 1.3 2.4-2.6"/>'),
  history: SV('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3.7h3.7M12 8v4.2l2.8 1.8"/>'),
  hidden: SV('<path d="M4 4l16 16M10.6 6.1A9 9 0 0 1 12 6c4.6 0 7.6 4.4 8.4 6a13 13 0 0 1-2.3 3.1M6.6 7.7C4.9 9 3.9 10.8 3.6 12c.8 1.6 3.8 6 8.4 6 1.4 0 2.6-.4 3.7-1"/>'),
  warn: SV('<path d="M12 4 3 19.5h18z"/><path d="M12 10v4.2M12 17v.1"/>'),
  send: SV('<path d="M4.5 12h13M12.5 6l6 6-6 6"/>', 2),
};
const PERSON_SVG = '<svg viewBox="0 0 24 24" width="62%" height="62%" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="9" r="3.6"/><path d="M5.5 19.5c1.3-3 3.6-4.4 6.5-4.4s5.2 1.4 6.5 4.4"/></svg>';
const PEOPLE = { maya: { name: 'Maya Reyes', short: 'Maya', init: 'MR', cls: '' }, ari: { name: 'Ari Novak', short: 'Ari', init: 'AN', cls: ' rp-av--ari' }, you: { name: 'You', short: 'You', init: '', cls: ' rp-av--you' } };
const rpAv = (id, size = 18) => { const p = PEOPLE[id]; return `<span class="rp-av${p.cls}" style="--av:${size}px" aria-hidden="true">${id === 'you' ? PERSON_SVG : p.init}</span>`; };
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', coderabbit: 'CodeRabbit' };
/** A participant's mark: an agent or engine mark, or a person's avatar. */
const rpMark = (id, size = 14) => (PEOPLE[id] ? rpAv(id, size + 4) : dotMark(id, size));
const rpBy = (ids) => ids.map((id) => rpMark(id, 13)).join('');
const rpWho = (ids) => (ids.length === 1 ? (PEOPLE[ids[0]]?.name || AGENT_NAME[ids[0]]) : `${AGENT_NAME[ids[0]].split(' ')[0]} and ${AGENT_NAME[ids[1]].split(' ')[0]}`);
const rpCode = (file, lines, { fix = true, note = null } = {}) => `<div class="rp-code"><div class="rp-code__bar">${RI.file}<span>${esc(file)}</span>${fix ? `<small>Suggested fix</small><button type="button" data-rp-copy>${RI.copy}Copy</button>` : ''}</div><pre>${lines
  .map(([n, d, t]) => `<span data-d="${d}"><i>${n}</i><em>${d === ' ' ? '' : d === '-' ? '−' : '+'}</em>${esc(t)}</span>${note && note.after === n ? `<div class="rp-lc">${rpAv(note.who, 22)}<div><p><b>${esc(PEOPLE[note.who].name)}</b><small>Line comment · 14:10</small></p><p>${esc(note.text)}</p></div></div>` : ''}`)
  .join('')}</pre></div>`;
/** One round step: its status, title and qualifier, its state on the right, and every participant with what they did. */
const rpStep = (s, i) => `<div class="rp-step"><span class="rp-step__ic" data-s="${s.st}">${s.st === 'done' ? RI.tick : s.st === 'wait' ? i + 1 : ''}</span><p class="rp-step__t"><b>Step ${i + 1} · ${esc(s.t)}</b><small>${esc(s.q)}</small></p><p class="rp-step__aside"${s.tone ? ` data-tone="${s.tone}"` : ''}>${s.aside}</p>
  <ul class="rp-parts">${s.parts.map((p) => `<li>${rpMark(p.id, 14)}<b>${esc(p.n || PEOPLE[p.id]?.name || AGENT_NAME[p.id])}</b>${p.s.map(([t, tone]) => `<span${tone ? ` data-tone="${tone}"` : ''}>${t}</span>`).join('<span aria-hidden="true">·</span>')}</li>`).join('')}</ul></div>`;
const DEC_LABEL = { pending: 'Pending', accept: 'Implement fix', ignore: 'Ignore', later: 'Decide later' };
const DEC_ICON = { pending: 'circle', accept: 'accept', ignore: 'ignore', later: 'later', fixing: 'accept', fixed: 'accept', sent: 'accept', drafted: 'accept' };
const SEV_GROUP = { Blocker: 'Blockers', High: 'Should fix', Medium: 'Should fix', Nit: 'Nits' };

/* Round 1 of one Review: three agents, a double-check, and the people step with a teammate's line comment. */
const RD_FIND = [
  { t: 'Settings modal remounts on every tab switch', sev: 'Blocker', loc: 'SettingsModal.tsx:142', by: ['claude', 'codex'], d: 'accept',
    sum: ['Switching tabs throws away the scroll position and any unsaved edits.', 'The sheet’s key includes the active tab, so React unmounts the whole sheet on every tab change.'],
    file: 'components/settings/SettingsModal.tsx', code: [[140, ' ', '<RetainedModalFrame placement={placement}>'], [141, ' ', '  <SettingsSheet'], [142, '-', '    key={`${route}-${activeTab}`}'], [142, '+', '    key={route}'], [143, ' ', '    tab={activeTab}']],
    how: 'Codex suggests fixing this. The key on line 142 changes with the active tab, so React throws the sheet away on every switch.',
    found: [['claude', 'Claude found it'], ['codex', 'Codex agrees']], thread: [['codex', '14:09', 'The phone sheet presentation has the same key, so it remounts there too.']],
    ask: 'Would memoizing the sheet fix this instead?', ansBy: 'claude', ans: 'No. The remount comes from the key on line 142, not from re-rendering. A memo keeps the props, but React still discards the tree when the key changes.' },
  { t: 'Unsaved draft is lost when the modal closes during save', sev: 'Blocker', loc: 'useSettingsDraft.ts:58', by: ['claude'], d: 'pending',
    sum: ['Closing the modal while it saves loses what you typed.', 'The close handler clears the draft before the save resolves.'],
    file: 'components/settings/useSettingsDraft.ts', code: [[57, ' ', 'if (closing) {'], [58, '-', '  setDraft(null);'], [58, '+', '  await pendingSave; setDraft(null);'], [59, ' ', '}']],
    how: 'Claude Code suggests fixing this. The close handler clears the draft before the pending save resolves.',
    found: [['claude', 'Claude found it']], thread: [], ask: 'Does this happen on the phone too?', ansBy: 'claude', ans: 'Yes. The phone sheet calls the same close(), so it clears the draft there too.' },
  { t: 'Effect re-subscribes to the settings store on every render', sev: 'High', loc: 'SettingsTabs.tsx:31', by: ['codex'], d: 'pending',
    sum: ['The store subscription may be torn down and rebuilt on every render.', 'The effect has no dependency list, so it runs after each render.'],
    file: 'components/settings/SettingsTabs.tsx', code: [[30, ' ', 'const onChange = useSettingsChange();'], [31, '-', 'useEffect(() => store.subscribe(onChange));'], [31, '+', 'useEffect(() => store.subscribe(onChange), [onChange]);']],
    how: 'Claude Code suggests ignoring this. onChange looks stable in this file, so the effect may not re-subscribe.',
    found: [['codex', 'Codex found it']], thread: [], ask: 'Where does onChange come from?', ansBy: 'codex', ans: 'From a useCallback in SettingsSheet with no dependencies, so it is stable. Decide later is reasonable.' },
  { t: 'Keep the tab id stable so focus doesn’t jump', sev: 'Medium', loc: 'SettingsTabs.tsx:44', by: ['maya'], person: 'maya', d: 'pending',
    sum: ['The focus ring jumps back to the first tab after every switch.', 'A teammate’s line comment, anchored to line 44. It sits in the same round as the agents’ findings.'],
    file: 'components/settings/SettingsTabs.tsx', code: [[43, ' ', '{TABS.map((tab) => ('], [44, '-', '  <Tab id={`tab-${activeTab}`} value={tab}>'], [44, '+', '  <Tab id={`tab-${tab}`} value={tab}>']],
    note: { after: 43, who: 'maya', text: 'This id follows the active tab, so focus jumps back to the first tab after every switch. Can we key it by the tab itself?' },
    how: 'Maya reviewed the change in Happier and left this comment on line 44. It stays anchored when lines shift, and her verdict counts like any reviewer’s.',
    found: [['maya', 'Maya Reyes · Required reviewer']], thread: [], ask: 'Agreed, I’ll fold it into the same fix.', ansBy: 'maya', ans: 'Thanks. I’ll look again when round 2 asks me.', reply: true },
  { t: 'Prefer a named export for SettingsModal', sev: 'Nit', loc: 'SettingsModal.tsx:1', by: ['codex'], d: 'ignore', mine: true,
    sum: ['A style note.', 'Named exports keep imports greppable; nothing to verify.'],
    file: 'components/settings/SettingsModal.tsx', code: [[1, '-', 'export default function SettingsModal() {'], [1, '+', 'export function SettingsModal() {']],
    found: [['codex', 'Codex found it']], thread: [] },
];
const RD_STEPS = [
  { st: 'done', t: 'Agents and engines review', q: 'in parallel', aside: '4 findings', parts: [{ id: 'claude', s: [['2 findings']] }, { id: 'codex', s: [['2 findings']] }, { id: 'antigravity', s: [['Agrees on 1']] }] },
  { st: 'done', t: 'Agents double-check findings', q: 'read-only', aside: '3 suggestions', parts: [{ id: 'claude', s: [['2 suggestions']] }, { id: 'codex', s: [['1 suggestion']] }] },
  { st: 'wait', t: 'People review', q: 'required people decide', aside: 'Waiting for you', tone: 'warn', parts: [{ id: 'maya', s: [['Required'], ['Changes requested', 'warn'], ['1 line comment']] }, { id: 'you', s: [['Required'], ['Waiting for you', 'warn']] }, { id: 'ari', s: [['Optional'], ['Not yet']] }] },
];
const RD_DEST = [['this', 'Fix in this session'], ['other', 'Fix in another session'], ['draft', 'Open a new session draft']];
const RD_Q = [['modal', 'Only closing the modal', 'Keep the draft in memory for this window'], ['app', 'Closing the app too', 'Persist the draft on this device'], ['none', 'Neither', 'Discard drafts when the sheet closes']];
const RD_VERDICT = [['approve', 'Approve'], ['changes', 'Request changes'], ['comment', 'Comment']];

/* What the mount's reset() draws: every finding at its default decision, the first one open, all findings shown. Shared by
   the server HTML and the mount, so the window has its final height before the script arrives. */
const RD_PILL = [['all', 'All'], ['pending', 'Pending'], ['accept', 'Implement fix'], ['fixing', 'Fixing'], ['fixed', 'Fixed'], ['ignore', 'Ignore'], ['later', 'Decide later']];
const rdFilterOf = (f) => (f.state === 'fixing' || f.state === 'sent' || f.state === 'drafted' ? 'fixing' : f.state === 'fixed' ? 'fixed' : f.state);
const rdDecHTML = (f, i, open) => {
  if (f.state === 'fixing') return '<span class="rp-spin" aria-hidden="true"></span>Fixing in session';
  if (f.state === 'fixed') return `${RI.accept}Fixed in <code style="font:400 11.5px/1 var(--mono)">${f.sha}</code>`;
  if (f.state === 'sent') return `${RI.accept}Sent to another session`;
  if (f.state === 'drafted') return `${RI.accept}In a new session draft`;
  if (open === i) return `<span class="rp-dec" role="radiogroup" aria-label="What to do with this finding">${['accept', 'ignore', 'later'].map((k) => `<button type="button" role="radio" aria-checked="${f.state === k}" data-rd-d="${k}">${DEC_LABEL[k]}</button>`).join('')}</span><span class="rp-menu"><button type="button" class="rp-icon" data-rd-row-more aria-haspopup="menu" aria-expanded="false" aria-label="More for this finding">${RI.dots}</button><span class="rp-pop" role="menu" hidden data-rd-row-pop><button type="button" role="menuitem" data-rd-task>Create task</button></span></span>`;
  return `${f.mine && f.state !== 'pending' ? rpAv('you', 16) : ''}${DEC_LABEL[f.state]}`;
};
const rdDecTone = (f) => (f.state === 'fixed' || f.state === 'sent' || f.state === 'drafted' ? 'ok' : '');
const rdThreadHTML = (f) => f.thread.map(([m, at, t]) => `<div class="rp-msg">${rpMark(m, 14)}<div><p><b>${esc(AGENT_NAME[m] || PEOPLE[m].name)}</b><small>${at}</small></p><p>${esc(t)}</p></div></div>`).join('');
const rdPillsHTML = (F, filter) => {
  const counts = {}; F.forEach((f) => { const k = rdFilterOf(f); counts[k] = (counts[k] || 0) + 1; });
  return RD_PILL.filter(([k]) => k === 'all' || k === 'pending' || counts[k]).map(([k, l]) => `<button type="button" role="radio" class="rp-pill" aria-checked="${filter === k}" data-rd-pill="${k}">${l}${(k === 'all' ? F.length : counts[k]) ? ` <small>${k === 'all' ? F.length : counts[k]}</small>` : ''}</button>`).join('');
};
const rdFixesLine = (n) => (!n ? ['Nothing chosen', 'Implement fixes'] : [n === 1 ? '1 fix to implement' : `${n} fixes to implement`, n === 1 ? 'Implement 1 fix' : `Implement ${n} fixes`]);
const rdGlance = (F, sent, answered) => {
  const fixed = F.filter((f) => f.state === 'fixed').length, blockers = F.filter((f) => f.sev === 'Blocker').length;
  return { calm: fixed > 0 && F.filter((f) => f.sev === 'Blocker' && f.state !== 'fixed').length === 0, text: `${blockers} blockers found · ${fixed ? `${fixed} fixed` : sent ? 'fixes in progress' : answered ? '3 pending' : 'Codex has a question'}` };
};
const RD_SAY_START = 'Three agents, a double-check and two teammates reviewed the same change. One blocker is already marked Implement fix.';
const RD_SAY_FIXED = 'Fixed and linked to its commit. Start round 2 when you want the reviewers to look again; nothing loops on its own.';
const RD_SAY_EXPLAIN = 'An explanation of the findings, labelled “not a verdict”: you still decide each one.';
const RD_SAY_VERDICT = 'Your verdict belongs to this round. Required people are asked again on the next one.';
const rdSayDecided = (f) => `${f.t}: ${DEC_LABEL[f.state]}. You make every call; nothing is decided for you.`;
const rdSayTask = (f) => `Created a task in PRs & Issues from “${f?.t}”, with a link back to this Review.`;
const rdSaySubmitted = (l) => `You submitted “${l}” for round 1. Verdicts come from people, never from an agent.`;
/* The status line's longest lines, as ghosts (engines/reserve.js), so a press never changes the caption's height. */
const RD_SAYS = [RD_SAY_START, RD_SAY_FIXED, RD_SAY_EXPLAIN, RD_SAY_VERDICT, ...RD_VERDICT.map(([, l]) => rdSaySubmitted(l)),
  ...RD_FIND.flatMap((f) => [rdSayTask(f), ...Object.keys(DEC_LABEL).map((state) => rdSayDecided({ ...f, state }))]),
  ...Object.values(PEOPLE).map((p) => `Your reply went to ${p.short}. People and agents share one thread per finding.`)];
const RD_START = RD_FIND.map((f) => ({ ...f, state: f.d }));
const rdRow = (f, i) => `<li class="rp-f" data-f="${i}" data-sev="${f.sev}" data-state="${RD_START[i].state}">
    <div class="rp-f__row"><button type="button" class="rp-f__head" aria-expanded="${i === 0}" aria-controls="rd-b${i}"><span class="rp-f__gl" data-rd-gl>${RI[DEC_ICON[RD_START[i].state]]}</span><span class="rp-f__tx"><b>${esc(f.t)}</b><span class="rp-f__meta"><span>${f.sev}</span><code>${esc(f.loc)}</code><span class="rp-by">${rpBy(f.by)}${esc(f.person ? `${PEOPLE[f.person].name} · line comment` : rpWho(f.by))}</span></span></span></button>
      <div class="rp-f__dec" data-rd-dec data-tone="${rdDecTone(RD_START[i])}">${rdDecHTML(RD_START[i], i, 0)}</div></div>
    <div class="rp-f__body" id="rd-b${i}"${i === 0 ? '' : ' hidden'}>
      <p class="rp-f__sum"><b>${esc(f.sum[0])}</b>${esc(f.sum[1])}</p>
      <h6>Where</h6>${rpCode(f.file, f.code, { note: f.note || null })}
      ${f.how ? `<h6>${f.person ? 'Who left it' : 'Double-check'}</h6><p class="rp-f__ver">${f.person ? RI.chat : RI.flask}<span>${esc(f.how)}</span></p>` : ''}
      <h6>Conversation</h6><p class="rp-f__who">${f.found.map(([m, t]) => `<span>${rpMark(m, 13)}${esc(t)}</span>`).join('')}</p>
      <div data-rd-thread>${rdThreadHTML(f)}</div>
      ${f.ask ? `<form class="rp-ask" data-rd-ask>${RI.chat}<input type="text" aria-label="${f.reply ? `Reply to ${PEOPLE[f.person].short}` : 'Ask for clarification'}" placeholder="${f.reply ? `Reply to ${PEOPLE[f.person].short}…` : 'Ask for clarification…'}"><button type="submit" aria-label="Send" disabled>${RI.up}</button></form>
      <div class="rp-sugg" data-rd-sugg><button type="button" data-rd-sug>${esc(f.ask)}</button></div>` : ''}
    </div>
  </li>`;

const decideHTML = () => `<div class="rv rp" data-rd>
    <div class="rv-top" data-quiet><p class="rv-hint">Open a finding, ask the reviewer, decide, then implement the fixes you chose.</p><button type="button" class="ed-bars__replay" data-rd-reset>${AGAIN}<span>Reset</span></button></div>
    <div class="ed-plate rv-stage" data-palette="indigo" data-disc="0.42,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rp-win" aria-label="A Review in Happier: three agents, a double-check and two teammates in one round">
        <div class="rp-page">
          <header class="rp-h"><span class="rp-h__mk">${RI.chat}</span><div><h4>Fix settings modal remount</h4><p class="rp-h__meta"><span>${RI.chat}This session</span><i>·</i><span>9 files, +118 −21</span><i>·</i><code>4f2a91c</code><i>·</i><span>${dotMark('claude', 13)}${dotMark('codex', 13)}${dotMark('antigravity', 13)}${rpAv('maya', 16)}</span></p></div>
            <div class="rp-h__acts"><div class="rp-menu"><button type="button" class="rp-icon" data-rd-more aria-haspopup="menu" aria-expanded="false" aria-label="More">${RI.dots}</button><div class="rp-pop" role="menu" data-rd-more-pop hidden><button type="button" role="menuitem" data-rd-explain>Explain the findings</button><button type="button" role="menuitem" data-rd-link>Copy link</button></div></div><button type="button" class="rp-primary" data-rd-submit-open>Submit review</button><div class="rp-explain" data-rd-explain-p tabindex="-1" hidden><small>Explanation · not a verdict</small><b>Both blockers come from one change:</b> the sheet is keyed by the active tab, so every switch remounts it and drops an unsaved draft with it. Maya’s line comment is the same pattern one file over. The High finding is unconfirmed, and the nit is style only.</div><div class="rp-sheet rp-submit" data-rd-submit hidden><p class="rp-submit__t">Submit your review · round 1</p><div class="rp-submit__row"><div class="rp-seg" role="radiogroup" aria-label="Your verdict">${RD_VERDICT.map(([k, l], i) => `<button type="button" role="radio" aria-checked="${i === 1}" data-rd-v="${k}">${l}</button>`).join('')}</div><textarea rows="1" aria-label="Summary" placeholder="Add a summary (optional)"></textarea><button type="button" class="rp-primary" data-rd-submit-go>Submit review</button></div></div></div></header>
          <div class="rd-line"><p class="rp-glance" data-rd-glance${rdGlance(RD_START, false, false).calm ? ' data-calm' : ''}><i></i><span>${rdGlance(RD_START, false, false).text}</span></p><p class="rp-notice" data-rd-notice hidden></p></div>
          <div class="rp-sheet rp-steps">${RD_STEPS.map(rpStep).join('')}</div>
          <div class="rd-bar"><nav class="rp-tabs" aria-label="Review sections"><span class="rp-tab" data-on>Findings <small data-rd-count>5</small></span><span class="rp-tab">Changes <small>9</small></span><span class="rp-tab rp-tab--wide">Walkthrough</span><span class="rp-tab">Runs <small>4</small></span><span class="rp-tab rp-tab--wide">Activity</span></nav><div class="rp-pills" role="radiogroup" aria-label="Findings" data-rd-pills>${rdPillsHTML(RD_START, 'all')}</div></div>
          <div class="rd-split"><div data-rd-groups>${['Blockers', 'Should fix', 'Nits'].map((g) => { const n = RD_FIND.filter((f) => SEV_GROUP[f.sev] === g).length; return `<section data-rd-group="${g}"${n ? '' : ' hidden'}><h5 class="rp-gt">${g} <small data-rd-gn>${n}</small></h5><ul class="rp-sheet">${RD_FIND.map((f, i) => (SEV_GROUP[f.sev] === g ? rdRow(f, i) : '')).join('')}</ul></section>`; }).join('')}</div></div>
          <div data-rd-qwrap><h5 class="rp-gt">Questions from reviewer <small>1</small></h5>
            <div class="rp-sheet" data-rd-q><div class="rp-q"><p class="rp-q__who">${dotMark('codex', 13)}<b>Codex asks</b><span>· choose one</span></p><p class="rp-q__t">Should drafts survive closing the app, or only closing the modal?</p>
              <div class="rp-q__opts" role="radiogroup" aria-label="Your answer">${RD_Q.map(([k, l, s], i) => `<button type="button" role="radio" class="rp-q__opt" aria-checked="${i === 0}" data-rd-qa="${k}"><i aria-hidden="true"></i><b>${l}</b><small>${s}</small></button>`).join('')}</div>
              <div class="rp-q__foot"><span>Answering continues the review.</span><button type="button" class="rp-btn" data-rd-answer>Answer</button></div></div></div></div>
          <div class="rp-dock" data-rd-dock><p class="rp-dock__t"><b data-rd-dock-n>${rdFixesLine(RD_START.filter((f) => f.state === 'accept').length)[0]}</b><small>Only the findings you select are sent</small></p>
            <div class="rp-menu"><button type="button" class="rp-btn" data-rd-dest-btn aria-haspopup="menu" aria-expanded="false"><span data-rd-dest-l>Fix in this session</span>${RI.chev}</button><div class="rp-pop rp-pop--up" role="menu" data-rd-dest-pop hidden>${RD_DEST.map(([k, l], i) => `<button type="button" role="menuitemradio" aria-checked="${i === 0}" data-rd-dest="${k}">${l}</button>`).join('')}</div></div>
            <button type="button" class="rp-btn" data-rd-copy>Copy fix prompt</button><button type="button" class="rp-primary" data-rd-impl>${rdFixesLine(RD_START.filter((f) => f.state === 'accept').length)[1]}</button></div>
        </div>
      </figure>
    </div>
    <div class="rv-foot" data-quiet><p class="rv-status ed-reserve"><span aria-live="polite" data-rd-status>${RD_SAY_START}</span>${reserveHTML(RD_SAYS.map(esc))}</p></div>
  </div>`;

function mountDecide(sec) {
  const root = sec.querySelector('[data-rd]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  let F, dest, open, filter, answered, sent, timers = [];
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const say = (t) => { q('[data-rd-status]').textContent = t; };
  const chosen = () => F.filter((f) => f.state === 'accept');
  const decOf = (f) => (['fixing', 'fixed', 'sent', 'drafted'].includes(f.state) ? 'accept' : f.state);
  const paintRow = (i) => {
    const li = q(`[data-f="${i}"]`), f = F[i], dec = li.querySelector('[data-rd-dec]');
    li.dataset.state = f.state;
    li.querySelector('[data-rd-gl]').innerHTML = RI[DEC_ICON[f.state]];
    dec.innerHTML = rdDecHTML(f, i, open);
    dec.dataset.tone = rdDecTone(f);
    paintAll(dec);
  };
  const paintList = () => {
    q('[data-rd-pills]').innerHTML = rdPillsHTML(F, filter);
    qa('[data-rd-group]').forEach((g) => {
      let n = 0;
      g.querySelectorAll('[data-f]').forEach((li) => { const show = filter === 'all' || rdFilterOf(F[+li.dataset.f]) === filter; li.hidden = !show; if (show) n += 1; });
      g.hidden = !n; g.querySelector('[data-rd-gn]').textContent = n;
    });
    const n = chosen().length;
    q('[data-rd-dock]').querySelectorAll('button').forEach((b) => { b.disabled = !n; });
    [q('[data-rd-dock-n]').textContent, q('[data-rd-impl]').textContent] = rdFixesLine(n);
    const g = q('[data-rd-glance]'), gl = rdGlance(F, sent, answered);
    g.toggleAttribute('data-calm', gl.calm);
    g.querySelector('span').textContent = gl.text;
  };
  /** Beside the list, one finding is always open; under its row (narrow screens) it can close again. */
  const beside = matchMedia('(min-width: 1080px)');
  const setOpen = (i) => {
    const prev = open; open = open === i && !beside.matches ? -1 : i;
    qa('.rp-f').forEach((li) => { const k = +li.dataset.f, on = k === open; li.querySelector('.rp-f__head').setAttribute('aria-expanded', String(on)); li.querySelector('.rp-f__body').hidden = !on; });
    if (prev >= 0) paintRow(prev); if (open >= 0) paintRow(open);
  };
  const closePops = (except) => qa('.rp-pop').forEach((p) => { if (p !== except) { p.hidden = true; p.previousElementSibling?.setAttribute('aria-expanded', 'false'); } });
  /** The verdict and the explanation open over the page, one at a time. */
  const panels = ['[data-rd-submit]', '[data-rd-explain-p]'];
  const showPanel = (sel) => { panels.forEach((x) => { q(x).hidden = x !== sel || !q(x).hidden; }); const open = !!sel && !q(sel).hidden; if (open) (q(`${sel} [aria-checked="true"]`) || q(sel)).focus({ preventScroll: true }); return open; };
  const reset = () => {
    timers.forEach(clearTimeout); timers = [];
    F = RD_FIND.map((f) => ({ ...f, state: f.d })); dest = 'this'; open = -1; filter = 'all'; answered = false; sent = false;
    RD_FIND.forEach((f, i) => {
      const li = q(`[data-f="${i}"]`);
      li.querySelector('[data-rd-thread]').innerHTML = rdThreadHTML(f);
      const sg = li.querySelector('[data-rd-sugg]'); if (sg) sg.hidden = false;
      const inp = li.querySelector('[data-rd-ask] input'); if (inp) inp.value = '';
      paintRow(i);
    });
    q('[data-rd-qwrap]').innerHTML = q('[data-rd-qwrap]').dataset.html; q('[data-rd-q]').hidden = false;
    q('[data-rd-notice]').hidden = true; q('[data-rd-explain-p]').hidden = true; q('[data-rd-submit]').hidden = true;
    qa('[data-rd-dest]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rdDest === 'this'))); q('[data-rd-dest-l]').textContent = RD_DEST[0][1];
    closePops(); setOpen(0); paintList();
    say(RD_SAY_START);
    paintAll(root);
  };
  /** Ask (or reply) in the finding's own thread; the reviewer answers there with the review's context. */
  const ask = (li, text) => {
    const i = +li.dataset.f, f = F[i], th = li.querySelector('[data-rd-thread]');
    li.querySelector('[data-rd-sugg]').hidden = true; li.querySelector('[data-rd-ask] input').value = '';
    th.insertAdjacentHTML('beforeend', `<div class="rp-msg rp-in" data-me>${rpAv('you', 18)}<div><p><b>You</b><small>now</small></p><p>${esc(text)}</p></div></div><div class="rp-msg rp-in" data-rd-wait>${rpMark(f.ansBy, 14)}<div><p><b>${esc(AGENT_NAME[f.ansBy] || PEOPLE[f.ansBy].name)}</b><small>${f.reply ? 'gets it in her Inbox' : 'answering'}</small></p><p><span class="rp-typing" aria-label="Answering"><i></i><i></i><i></i></span></p></div></div>`);
    paintAll(th); const body = li.querySelector('.rp-f__body'); body.scrollTop = body.scrollHeight;
    say(f.reply ? `Your reply went to ${PEOPLE[f.person].short}. People and agents share one thread per finding.` : `Asked ${AGENT_NAME[f.ansBy]} in this finding’s own thread.`);
    later(f.reply ? 1600 : 1100, () => {
      const w = th.querySelector('[data-rd-wait]'); if (!w) return;
      w.removeAttribute('data-rd-wait');
      w.querySelector('small').textContent = 'now';
      w.querySelector('p:last-child').textContent = f.ans; w.classList.remove('rp-in'); void w.offsetWidth; w.classList.add('rp-in'); body.scrollTop = body.scrollHeight;
      say(f.reply ? `${PEOPLE[f.person].short} replied in the same thread.` : `${AGENT_NAME[f.ansBy]} answered with the review’s context. You still decide.`);
    });
  };
  const implement = () => {
    const picked = chosen(); if (!picked.length) return;
    const idx = picked.map((f) => F.indexOf(f)); sent = true;
    const n = picked.length, word = n === 1 ? '1 fix' : `${n} fixes`;
    const notice = q('[data-rd-notice]'); notice.hidden = false; notice.classList.remove('rp-in'); void notice.offsetWidth; notice.classList.add('rp-in');
    if (dest === 'draft') {
      idx.forEach((i) => { F[i].state = 'drafted'; paintRow(i); });
      notice.innerHTML = `${RI.chat}<span>Opened a new session draft with ${word}. Nothing runs until you send it.</span>`;
      say(`A new session draft holds ${word}, each linked to its finding.`); paintList(); return;
    }
    if (dest === 'other') {
      idx.forEach((i) => { F[i].state = 'sent'; paintRow(i); });
      notice.innerHTML = `${RI.chat}<span>Sent ${word} to <b>Settings polish</b> at 14:18. That session checks each fix against its finding. <button type="button" class="rp-link" data-rd-open>Open session</button></span>`;
      say(`Sent ${word} once to another session. Nothing re-reviews on its own.`); paintList(); return;
    }
    idx.forEach((i) => { F[i].state = 'fixing'; paintRow(i); });
    notice.innerHTML = `${RI.chat}<span>Sent ${word} to <b>Fix settings modal remount</b> at 14:18. The session checks each fix against its finding and marks it Fixed with the commit. <button type="button" class="rp-link" data-rd-open>Open session</button></span>`;
    say(`Sent ${word} to this session. Your other findings stay in the Review.`); paintList();
    idx.forEach((i, k) => later(1500 + k * 900, () => {
      F[i].state = 'fixed'; F[i].sha = ['a5c09e2', 'c71d0b4', '9e3f2a1'][k] || 'a5c09e2'; paintRow(i); paintList();
      if (k === idx.length - 1) say(RD_SAY_FIXED);
    }));
  };

  q('[data-rd-qwrap]').dataset.html = q('[data-rd-qwrap]').innerHTML;
  root.addEventListener('click', (e) => {
    const t = e.target;
    if (!t.closest('.rp-menu')) closePops();
    if (!t.closest(`.rp-menu, [data-rd-submit-open], ${panels}`)) showPanel('');
    const head = t.closest('.rp-f__head'); if (head) { setOpen(+head.closest('[data-f]').dataset.f); return; }
    const d = t.closest('[data-rd-d]');
    if (d) { const i = +d.closest('[data-f]').dataset.f; F[i].state = d.dataset.rdD; paintRow(i); paintList(); say(rdSayDecided(F[i])); return; }
    const sg = t.closest('[data-rd-sug]'); if (sg) { ask(sg.closest('[data-f]'), sg.textContent); return; }
    const pill = t.closest('[data-rd-pill]'); if (pill) { filter = pill.dataset.rdPill; paintList(); const first = root.querySelector('.rp-f:not([hidden])'); if (beside.matches && first && q(`[data-f="${open}"]`)?.hidden) setOpen(+first.dataset.f); return; }
    const qa1 = t.closest('[data-rd-qa]'); if (qa1) { qa('[data-rd-qa]').forEach((b) => b.setAttribute('aria-checked', String(b === qa1))); return; }
    if (t.closest('[data-rd-answer]')) {
      const a = q('[data-rd-qa][aria-checked="true"] b').textContent; answered = true; const ask = q('[data-rd-q]'); ask.style.minHeight = `${ask.offsetHeight}px`;
      ask.innerHTML = `<p class="rp-q__done rp-in">${RI.tick}<span>You answered “${esc(a)}”. Codex continues the review with your answer.</span></p>`; paintList();
      say('Answered. The reviewer carries on with your answer instead of guessing.'); return;
    }
    const pop = (btnSel, popSel) => { const b = t.closest(btnSel); if (!b) return false; const p = b.parentElement.querySelector(popSel); const show = p.hidden; closePops(p); p.hidden = !show; b.setAttribute('aria-expanded', String(show)); return true; };
    if (pop('[data-rd-more]', '[data-rd-more-pop]') || pop('[data-rd-dest-btn]', '[data-rd-dest-pop]') || pop('[data-rd-row-more]', '[data-rd-row-pop]')) return;
    if (t.closest('[data-rd-explain]')) { closePops(); if (showPanel('[data-rd-explain-p]')) say(RD_SAY_EXPLAIN); return; }
    if (t.closest('[data-rd-link]')) { closePops(); say('Copied a link to this Review. Anyone it is shared with opens the same record.'); return; }
    if (t.closest('[data-rd-task]')) { closePops(); say(rdSayTask(F[open])); return; }
    const ds = t.closest('[data-rd-dest]');
    if (ds) { dest = ds.dataset.rdDest; qa('[data-rd-dest]').forEach((b) => b.setAttribute('aria-checked', String(b === ds))); q('[data-rd-dest-l]').textContent = ds.textContent; closePops(); say(`Fixes will go to ${{ this: 'this session', other: 'another session you pick', draft: 'a new session draft' }[dest]}.`); return; }
    if (t.closest('[data-rd-copy]')) { try { navigator.clipboard?.writeText(chosen().map((f) => `Fix: ${f.t} (${f.loc})`).join('\n')).catch(() => {}); } catch { /* clipboard unavailable */ } say('Copied a fix prompt for the chosen findings: paste it into any tool.'); return; }
    if (t.closest('[data-rp-copy]')) { say('Copied the suggested fix.'); return; }
    if (t.closest('[data-rd-impl]')) { implement(); return; }
    if (t.closest('[data-rd-open]')) { say('The session opens in its own tab, beside this Review.'); return; }
    if (t.closest('[data-rd-submit-open]')) { if (showPanel('[data-rd-submit]')) say(RD_SAY_VERDICT); return; }
    const v = t.closest('[data-rd-v]'); if (v) { qa('[data-rd-v]').forEach((b) => b.setAttribute('aria-checked', String(b === v))); return; }
    if (t.closest('[data-rd-submit-go]')) {
      const l = q('[data-rd-v][aria-checked="true"]').textContent; q('[data-rd-submit]').hidden = true;
      const you = root.querySelector('.rp-step:last-child .rp-parts li:nth-child(2)');
      if (you) { you.innerHTML = `${rpAv('you', 18)}<b>You</b><span>Required</span><span aria-hidden="true">·</span><span data-tone="${l === 'Approve' ? 'ok' : 'warn'}">${l === 'Approve' ? 'Approved' : l === 'Comment' ? 'Commented' : 'Changes requested'}</span>`; }
      say(rdSaySubmitted(l)); return;
    }
    if (t.closest('[data-rd-reset]')) reset();
  });
  root.addEventListener('submit', (e) => { e.preventDefault(); const f = e.target.closest('[data-rd-ask]'); const v = f?.querySelector('input').value.trim(); if (v) ask(f.closest('[data-f]'), v); });
  root.addEventListener('input', (e) => { const f = e.target.closest('[data-rd-ask]'); if (f) f.querySelector('button').disabled = !e.target.value.trim(); });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePops(); showPanel(''); } });
  reset();
}

/* ── Every round on one record (#rounds) ─────────────────────────────────────────────────────────────────────────────
   Round 1 / Round 2 of the same Review, chosen in the steps' title. Round 2 matches each finding exactly against round 1
   (Not found in round 2, Still there, New in round 2), agents continue their sessions while engines start fresh, required
   people are asked again, the verdicts are people's, and the Activity tab keeps every step as the app's events log. */
const RR_ROWS = [
  { t: 'Settings modal remounts on every tab switch', sev: 'Blocker', loc: 'SettingsModal.tsx:142', by: ['claude', 'codex'], r1: 'accept', r2: ['gone', 'fixed'] },
  { t: 'Unsaved draft is lost when the modal closes during save', sev: 'Blocker', loc: 'useSettingsDraft.ts:58', by: ['claude'], r1: 'accept', r2: ['gone', 'fixed'] },
  { t: 'Effect re-subscribes to the settings store on every render', sev: 'High', loc: 'SettingsTabs.tsx:31', by: ['codex'], r1: 'later', r2: ['still', 'later'] },
  { t: 'Keep the tab id stable so focus doesn’t jump', sev: 'Medium', loc: 'SettingsTabs.tsx:44', by: ['maya'], person: 'maya', r1: 'accept', r2: ['gone', 'fixed'] },
  { t: 'Arrow keys skip the last tab after a switch', sev: 'Medium', loc: 'SettingsTabs.tsx:61', by: ['claude'], r1: null, r2: ['new', 'pending'] },
];
const RR_MARK = { gone: ['Not found in round 2', ''], still: ['Still there · round 2', ''], new: ['New in round 2', 'warn'] };
const rrSteps = (round, S) => round === 1 ? [
  { st: 'done', t: 'Agents and engines review', q: 'in parallel', aside: S.retried ? '5 of 5 finished' : '4 of 5 finished', tone: S.retried ? '' : 'warn', parts: [{ id: 'claude', s: [['2 findings']] }, { id: 'codex', s: [['2 findings']] }, { id: 'antigravity', s: [['Agrees on 1']] }, { id: 'coderabbit', s: [S.retried ? ['Finished on retry'] : ['Hit its rate limit', 'bad']] }] },
  { st: 'done', t: 'Agents double-check findings', q: 'read-only', aside: '4 suggestions', parts: [{ id: 'claude', s: [['3 suggestions']] }, { id: 'codex', s: [['1 suggestion']] }] },
  { st: 'done', t: 'People review', q: 'required people decide', aside: 'Changes requested', tone: 'warn', parts: [{ id: 'maya', s: [['Required'], ['Changes requested', 'warn'], ['1 line comment']] }, { id: 'you', s: [['Required'], ['Commented']] }, { id: 'ari', s: [['Optional'], ['Commented']] }] },
] : [
  { st: 'done', t: 'Agents and engines review', q: 'same reviewers, updated code', aside: '5 of 5 finished', parts: [{ id: 'claude', s: [['Continued its session'], ['1 finding']] }, { id: 'codex', s: [['Continued its session']] }, { id: 'antigravity', s: [['Continued its session']] }, { id: 'coderabbit', s: [['Started fresh']] }] },
  { st: 'done', t: 'Agents double-check findings', q: 'read-only', aside: '1 suggestion', parts: [{ id: 'claude', s: [['1 suggestion']] }] },
  { st: S.maya && S.verdict ? 'done' : 'wait', t: 'People review', q: 'required people decide', aside: S.maya && S.verdict ? 'Approved' : S.maya ? 'Waiting for you' : 'Waiting for 2 people', tone: S.maya && S.verdict ? '' : 'warn',
    parts: [{ id: 'maya', s: S.maya ? [['Required'], ['Approved', 'ok']] : [['Required'], ['Asked again', 'warn'], ['Round 1: Changes requested']] }, { id: 'you', s: S.verdict ? [['Required'], [S.verdict, S.verdict === 'Approved' ? 'ok' : 'warn']] : [['Required'], ['Asked again', 'warn'], ['Round 1: Commented']] }, { id: 'ari', s: [['Optional'], ['Round 1: Commented']] }] },
];
// Activity rows: [time, who, sentence html, tone]. `who` is an agent mark, a person id, or 'sys' for the Review itself.
const rrLog = (S) => {
  const r1 = [['14:05', 'sys', 'Round 1 started'], ['14:09', 'claude', '<b>Claude Code</b> finished with 2 findings'], ['14:10', 'codex', '<b>Codex</b> finished with 2 findings'], ['14:10', 'maya', '<b>Maya Reyes</b> left a line comment on <code>SettingsTabs.tsx:44</code>'],
    S.retried ? ['14:15', 'coderabbit', '<b>CodeRabbit</b> finished on retry'] : ['14:11', 'coderabbit', '<b>CodeRabbit</b> <em>didn’t finish</em> · rate limit', 'warn'],
    ['14:12', 'sys', S.retried ? 'Round 1 finished' : 'Round 1 finished without every reviewer'], ['14:13', 'maya', '<b>Maya Reyes</b> <em>requested changes</em>', 'warn'],
    ['14:16', 'you', '<b>You</b> chose Implement fix for “Settings modal remounts on every tab switch”'], ['14:24', 'claude', '<b>Fix settings modal remount</b> marked “Unsaved draft is lost…” fixed']];
  const r2 = [['14:31', 'sys', 'Round 2 started'], ['14:31', 'maya', '<b>Maya Reyes</b> asked again'], ['14:36', 'claude', '<b>Claude Code</b> finished with 1 finding'], ['14:38', 'sys', 'Round 2 finished']];
  if (S.maya) r2.push(['14:40', 'maya', '<b>Maya Reyes</b> <em>approved the changes</em>', 'ok']);
  if (S.verdict) r2.push(['14:41', 'you', `<b>You</b> <em>${S.verdict === 'Approved' ? 'approved the changes' : S.verdict === 'Commented' ? 'commented' : 'requested changes'}</em>`, S.verdict === 'Approved' ? 'ok' : 'warn']);
  return [['Round 1', r1], ...(S.round === 2 ? [['Round 2', r2]] : [])];
};
const rrGlyph = (who) => (who === 'sys' ? '<span><i></i></span>' : `<span>${rpMark(who, 14)}</span>`);
// What the line under the window says after each move. The line and the steps keep their tallest state (engines/reserve.js),
// so the walkthrough reaching round 2, Maya's verdict or yours never moves what follows.
const RR_VERDICTS = ['Approved', 'Changes requested', 'Commented'];
const RR_GLANCE = { 1: '2 blockers found · 3 fixes chosen', 2: '1 new finding · 3 not found in round 2' };
const RR_SAY = {
  r1: 'Round 1: two blockers and Maya’s line comment chosen to fix, one finding to decide later.',
  r2: 'Round 2 on the fix commit: three findings not found again, one still there, one new. Maya and you are asked again.',
  maya: 'Maya reviewed round 2 in Happier and approved. Her verdict counts like any reviewer’s.',
  activity: 'Activity: every round, person and agent on one record, newest at the bottom.',
  retry: 'Retried CodeRabbit alone. The other reviewers kept their results.',
  verdict: (v) => `You submitted ${v.toLowerCase()} for round 2. It is drawn inside the round it was given in.`,
};
const rrNotice = (S) => S.round === 1 && !S.retried
  ? { warn: true, html: `${RI.warn}<span>4 of 5 reviewers finished. CodeRabbit hit its rate limit. <button type="button" class="rp-link" data-rr-retry>Retry CodeRabbit</button></span>` }
  : S.round === 1
    ? { warn: false, html: `${RI.tick}<span>CodeRabbit finished on retry. The other reviewers kept their results.</span>` }
    : { warn: false, html: `${RI.history}<span>Round 2 read <code style="font:400 12px/1 var(--mono)">a5c09e2</code>. Findings are matched against round 1: new, still there or not found. You decide what is fixed.</span>` };
const RR_STEP_STATES = [{ round: 1 }, { round: 1, retried: true }, ...[false, true].flatMap((maya) => [null, ...RR_VERDICTS].map((verdict) => ({ round: 2, maya, verdict })))];

// The steps sheet: the Round switch over the round's steps. Its ghosts carry the same switch without the live hooks.
const rrStepsSheet = (live, steps) => `<div class="rp-sheet rp-steps"><div class="rp-steps__head"><div class="rp-seg"${live ? ' role="radiogroup" aria-label="Round"' : ''}>${[1, 2].map((n) => `<button type="button"${live ? ` role="radio" aria-checked="${n === 1}" data-rr-round="${n}"` : ''}>Round ${n}</button>`).join('')}</div></div><div${live ? ' data-rr-steps' : ''}>${steps}</div></div>`;

/* The findings list for a Review state, as render() leaves it: the server HTML draws round 1, and both rounds' lists sit
   invisibly in the same cell (engines/reserve.js), so the list has its final height before the script and never moves. */
const RR_START = { round: 1, retried: false, maya: false, verdict: null, tab: 'findings' };
const rrRow = (r, S) => {
  const absent = S.round === 1 && !r.r1;
  if (absent) return { absent };
  const dec = S.round === 1 ? r.r1 : r.r2[1];
  const m = S.round === 2 ? RR_MARK[r.r2[0]] : null;
  return { absent, dec, m, tone: dec === 'fixed' ? 'ok' : '', html: dec === 'fixed' ? `${RI.accept}Fixed in <code style="font:400 11.5px/1 var(--mono)">a5c09e2</code>` : `${r.r1 && S.round === 1 ? rpAv('you', 16) : ''}${DEC_LABEL[dec]}` };
};
const rrCounts = (S) => {
  let shown = 0; const gn = {};
  RR_ROWS.forEach((r) => { if (rrRow(r, S).absent) return; shown += 1; gn[SEV_GROUP[r.sev]] = (gn[SEV_GROUP[r.sev]] || 0) + 1; });
  return { shown, gn };
};
const rrFindingsHTML = (S) => { const { gn } = rrCounts(S); return `<div data-rr-findings>${['Blockers', 'Should fix'].map((g) => `<section><h5 class="rp-gt">${g} <small data-rr-gn="${g}">${gn[g] || 0}</small></h5><ul class="rp-sheet">${RR_ROWS.map((r, i) => { if (SEV_GROUP[r.sev] !== g) return ''; const x = rrRow(r, S); return `<li class="rp-f" data-rr-row="${i}"${x.absent ? ' hidden' : ` data-state="${x.dec}"`}><div class="rp-f__row"><div class="rp-f__head"><span class="rp-f__gl" data-rr-gl>${x.absent ? '' : RI[DEC_ICON[x.dec]]}</span><span class="rp-f__tx"><b>${esc(r.t)}</b><span class="rp-f__meta"><span>${r.sev}</span><code>${esc(r.loc)}</code><span class="rp-by">${rpBy(r.by)}${esc(r.person ? `${PEOPLE[r.person].name} · line comment` : rpWho(r.by))}</span><span data-rr-mark${x.m ? ` data-tone="${x.m[1]}"` : ' hidden'}>${x.m ? x.m[0] : ''}</span></span></span></div><div class="rp-f__dec" data-rr-dec${x.tone ? ` data-tone="${x.tone}"` : ''}>${x.absent ? '' : x.html}</div></div></li>`; }).join('')}</ul></section>`).join('')}
<div class="rp-foot-lines"><p>${RI.history}<span>1 finding was already on main before these changes. <button type="button" class="rp-link" data-rr-before>Show</button></span></p><p data-rr-before-row hidden>${RI.later}<span><b style="font-weight:500;color:var(--fg)">Settings import skips schema validation</b> · Seen before · also in Security sweep, 3 days ago</span></p></div></div>`; };
const rrFindingsGhost = (S) => rrFindingsHTML(S).replace('<p data-rr-before-row hidden>', '<p>').replace(/ data-rr-(?!row)[a-z-]+(="[^"]*")?/g, '');
const RR_NOTICE0 = rrNotice(RR_START);
const RR_SUBMIT = `<div class="rp-sheet rp-submit rr-submit" data-rr-submit hidden><p class="rp-submit__t">Submit your review · round 2</p><div class="rp-submit__row"><div class="rp-seg" role="radiogroup" aria-label="Your verdict">${RD_VERDICT.map(([k, l], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-rr-v="${k}">${l}</button>`).join('')}</div><textarea rows="1" aria-label="Summary" placeholder="Add a summary (optional)"></textarea><button type="button" class="rp-primary" data-rr-submit-go>Submit review</button></div></div>`;
const roundsHTML = () => `<div class="rv rp" data-rr>
    <div class="rv-top" data-quiet><p class="rv-hint">Switch rounds in the steps, then open Activity to see every step on one record.</p></div>
    <div class="ed-plate rv-stage" data-rr-stage data-palette="indigo" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rp-win" aria-label="One Review across two rounds, with its Activity">
        <div class="rp-page">
          <header class="rp-h"><span class="rp-h__mk">${RI.chat}</span><div><h4>Fix settings modal remount</h4><p class="rp-h__meta"><span>${RI.chat}This session</span><i>·</i><code data-rr-sha>4f2a91c</code><i>·</i><span data-rr-sub>Round 1 · 3 steps</span></p></div>
            <div class="rp-h__acts rr-acts"><button type="button" class="rp-primary" data-rr-submit-open hidden>Submit review</button>${RR_SUBMIT}</div></header>
          <p class="rp-glance" data-rr-glance><i></i><span class="ed-reserve"><span data-rr-glance-t>${RR_GLANCE[1]}</span>${reserveHTML(Object.values(RR_GLANCE))}</span></p>
          <div class="ed-reserve"><p class="rp-notice" data-rr-notice${RR_NOTICE0.warn ? ' data-warn' : ''}>${RR_NOTICE0.html}</p>${reserveHTML(RR_STEP_STATES.slice(0, 3).map((st) => { const nt = rrNotice(st); return `<p class="rp-notice"${nt.warn ? ' data-warn' : ''}>${nt.html.replace(' data-rr-retry', '')}</p>`; }), 'div')}</div>
          <div class="ed-reserve rr-steps">${rrStepsSheet(true, rrSteps(1, RR_START).map(rpStep).join(''))}${reserveHTML(RR_STEP_STATES.map((st) => rrStepsSheet(false, rrSteps(st.round, st).map(rpStep).join(''))), 'div')}</div>
          <div class="rp-tabs" role="tablist" aria-label="Review sections"><button type="button" role="tab" class="rp-tab" aria-selected="true" data-rr-tab="findings">Findings <small data-rr-n>${rrCounts(RR_START).shown}</small></button><span class="rp-tab">Changes <small>9</small></span><span class="rp-tab rp-tab--wide">Runs <small>8</small></span><button type="button" role="tab" class="rp-tab" aria-selected="false" data-rr-tab="activity">Activity</button></div>
          <div class="rr-body ed-reserve">${rrFindingsHTML(RR_START)}
          <ol class="rp-log" data-rr-log hidden aria-label="Activity"></ol>${reserveHTML([rrFindingsGhost({ ...RR_START, round: 1 }), rrFindingsGhost({ ...RR_START, round: 2 })], 'div')}</div>
        </div>
      </figure>
    </div>
    <div class="rv-foot" data-quiet><p class="rv-status ed-reserve"><span aria-live="polite" data-rr-status>${esc(RR_SAY.r1)}</span>${reserveHTML([RR_SAY.r1, RR_SAY.r2, RR_SAY.maya, RR_SAY.activity, RR_SAY.retry, ...RR_VERDICTS.map(RR_SAY.verdict)].map(esc))}</p></div>
  </div>`;

function mountRounds(sec) {
  const root = sec.querySelector('[data-rr]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const S = { ...RR_START };
  let touched = false, timers = [];
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const say = (t) => { q('[data-rr-status]').textContent = t; };
  const render = (anim) => {
    qa('[data-rr-round]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.rrRound === S.round)));
    q('[data-rr-sha]').textContent = S.round === 1 ? '4f2a91c' : 'a5c09e2';
    q('[data-rr-sub]').textContent = `Round ${S.round} · 3 steps`;
    q('[data-rr-steps]').innerHTML = rrSteps(S.round, S).map(rpStep).join('');
    const g = q('[data-rr-glance]');
    g.toggleAttribute('data-calm', S.round === 2 && !!S.maya && !!S.verdict);
    g.querySelector('[data-rr-glance-t]').textContent = RR_GLANCE[S.round];
    const n = q('[data-rr-notice]'), nt = rrNotice(S);
    n.toggleAttribute('data-warn', nt.warn); n.innerHTML = nt.html;
    q('[data-rr-submit-open]').hidden = S.round !== 2 || !!S.verdict;
    const { shown, gn } = rrCounts(S);
    RR_ROWS.forEach((r, i) => {
      const li = q(`[data-rr-row="${i}"]`), x = rrRow(r, S); li.hidden = x.absent;
      if (x.absent) return;
      li.dataset.state = x.dec;
      li.querySelector('[data-rr-gl]').innerHTML = RI[DEC_ICON[x.dec]];
      const mk = li.querySelector('[data-rr-mark]');
      mk.textContent = x.m ? x.m[0] : ''; mk.dataset.tone = x.m ? x.m[1] : ''; mk.hidden = !x.m;
      const d = li.querySelector('[data-rr-dec]');
      d.innerHTML = x.html;
      d.dataset.tone = x.tone;
      if (anim) { li.classList.remove('rp-in'); void li.offsetWidth; li.classList.add('rp-in'); }
    });
    q('[data-rr-n]').textContent = shown;
    qa('[data-rr-gn]').forEach((s) => { s.textContent = gn[s.dataset.rrGn] || 0; });
    qa('[data-rr-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.rrTab === S.tab)));
    q('[data-rr-findings]').hidden = S.tab !== 'findings'; q('[data-rr-log]').hidden = S.tab !== 'activity';
    q('[data-rr-log]').innerHTML = rrLog(S).map(([label, rows]) => `<li data-round><span></span><span>${label}</span><span></span></li>${rows.map(([t, who, h, tone]) => `<li${tone ? ` data-tone="${tone}"` : ''}>${rrGlyph(who)}<span>${h}</span><time>${t}</time></li>`).join('')}`).join('');
    paintAll(root);
  };
  const setRound = (n) => {
    S.round = n; render(true);
    say(n === 1 ? RR_SAY.r1 : RR_SAY.r2);
    if (n === 2 && !S.maya) later(2600, () => { if (S.round !== 2) return; S.maya = true; render(false); say(RR_SAY.maya); });
  };
  root.addEventListener('click', (e) => {
    const t = e.target;
    const r = t.closest('[data-rr-round]'); if (r) { touched = true; setRound(+r.dataset.rrRound); return; }
    const tab = t.closest('[data-rr-tab]'); if (tab) { touched = true; S.tab = tab.dataset.rrTab; render(false); if (S.tab === 'activity') { const lg = q('[data-rr-log]'); lg.scrollTop = lg.scrollHeight; say(RR_SAY.activity); } return; }
    if (t.closest('[data-rr-retry]')) { touched = true; S.retried = true; render(false); say(RR_SAY.retry); return; }
    if (t.closest('[data-rr-before]')) { const p = q('[data-rr-before-row]'); p.hidden = !p.hidden; return; }
    if (t.closest('[data-rr-submit-open]')) { touched = true; const p = q('[data-rr-submit]'); p.hidden = !p.hidden; return; }
    const v = t.closest('[data-rr-v]'); if (v) { qa('[data-rr-v]').forEach((b) => b.setAttribute('aria-checked', String(b === v))); return; }
    if (t.closest('[data-rr-submit-go]')) {
      const k = q('[data-rr-v][aria-checked="true"]').dataset.rrV; S.verdict = { approve: 'Approved', changes: 'Changes requested', comment: 'Commented' }[k];
      q('[data-rr-submit]').hidden = true; render(false); say(RR_SAY.verdict(S.verdict));
    }
  });
  render(false);
  say(RR_SAY.r1);
  let armed = false;
  new IntersectionObserver(([e]) => {
    if (!e.isIntersecting || armed || reduced()) return; armed = true;
    setTimeout(() => { if (!touched) setRound(2); }, 2400);
  }, { threshold: 0.45 }).observe(q('[data-rr-stage]'));
}

/* ── A guided tour of a pull request (#walkthrough-tour) ─────────────────────────────────────────────────────────────
   Changes walkthrough plan: Files and Walkthrough are two views of one comparison. Files lists every changed file A–Z;
   Walkthrough reads the same change as ordered stops, prose beside the exact hunk, with Previous/Next (J/K) and the
   lockfile kept as labelled evidence under Other changes. AI prose carries "Generated · <agent>". Each file in Files
   names the stop it belongs to, so the jump from alphabetical to logical order is visible. */
/** Each file's own diff, so picking a file in Files opens that file right there instead of leaving the Files view. */
const FILE_DIFF = {
  'src/stripe/errors.ts': TOUR[0].diff,
  'src/stripe/client.ts': [' export const stripe = new Stripe(key, {', '-  maxNetworkRetries: 2,', '+  maxNetworkRetries: 0, // retries live in retryPolicy.ts', '   timeout: 20_000,', ' });'],
  'src/stripe/retryPolicy.ts': ['+export async function confirmWithRetry(intent: Intent) {', '+  try {', '+    return await confirm(intent.id, { idempotencyKey: intent.idempotencyKey });', '+  } catch (err) {', '+    if (classify(err) !== \'conflict\') throw err;', '+    return retryOnce(intent);', '+  }', '+}'],
  'src/stripe/confirmIntent.ts': TOUR[1].diff,
  'src/api/checkout.ts': TOUR[2].diff,
  'src/stripe/confirmIntent.test.ts': TOUR[3].diff,
  'src/stripe/retry.test.ts': ['+it(\'retries a 409 once with the original key\', async () => {', '+  conflictOnce();', '+  await confirmWithRetry(intent);', '+  expect(keys()).toEqual([intent.idempotencyKey, intent.idempotencyKey]);', '+});'],
  '.github/workflows/ci.yml': ['   strategy:', '     matrix:', '-      node: [18, 20]', '+      node: [20, 22]'],
  'pnpm-lock.yaml': ['   /stripe@14.18.0:', '-    resolution: {integrity: sha512-xD3…}', '+  /stripe@14.21.0:', '+    resolution: {integrity: sha512-Qe9…}', ' … 10 more lockfile lines'],
};

/* The tour's captions; the status line reserves the longest of the ones autoplay shows (engines/reserve.js). */
const RT_SAY = {
  stop: (i) => `Stop ${TOUR[i].k} of ${TOUR.length}: ${TOUR[i].t.replace(/:/, ',').toLowerCase()}.`,
  files: 'Files A–Z: the letters show which stop each file belongs to. Pick a file to read its diff.',
};
const tourHTML = () => `<div class="rv rv-t" data-rt data-view="tour">
    <div class="rv-top" data-quiet><p class="rv-hint">Step through with Previous and Next, or press J and K. Switch to Files to see every file in alphabetical order.</p><button type="button" class="ed-bars__replay" data-rt-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate rv-stage" data-palette="indigo" data-disc="0.42,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rv-win rv-t__win" aria-label="A pull request read as a guided walkthrough (illustration)" tabindex="-1" data-rt-win>
        <div class="rv-win__bar">${dotMark('github', 16)}<b>PR #2481 · Retry payment intents on 409</b><small>9 files · +214 −37</small>
          <span class="rv-seg rv-seg--sm rv-push" role="radiogroup" aria-label="View">${radio('data-rt-view', 'files', 'Files', false)}${radio('data-rt-view', 'tour', 'Walkthrough', true)}</span></div>
        <div class="rv-t__body">
          <div class="rv-t__side">
            <ol class="rv-t__route" aria-label="Stops in reading order" data-rt-route>${TOUR.map((s, i) => `<li><button type="button" data-rt-stop="${i}"${i === 0 ? ' aria-current="step"' : ''}><i class="rv-t__k">${s.k}</i><span><b>${esc(s.t)}</b><small>${s.files.length} file${s.files.length > 1 ? 's' : ''}</small></span></button></li>`).join('')}
              <li class="rv-t__other"><span><i class="rv-t__k">+</i><span><b>Other changes</b><small>pnpm-lock.yaml · Lockfile</small></span></span></li></ol>
            <ul class="rv-t__files" aria-label="Changed files, A to Z" data-rt-files data-away>${TOUR_FILES.map((x) => `<li><button type="button" data-rt-file="${esc(x.f)}"${x.k ? '' : ' data-lock'}><span class="rv-t__fn">${esc(x.f)}</span><small>${TOUR_DELTA[x.f]}</small>${x.k ? `<i class="rv-t__k" title="Stop ${x.k}">${x.k}</i>` : '<em class="rv-pill rv-pill--mute">Lockfile</em>'}</button></li>`).join('')}</ul>
          </div>
          <div class="rv-t__main" data-rt-main>${TOUR.map((s, i) => `<section class="rv-t__stop" data-rt-p="${i}"${i ? ' data-away' : ''} aria-label="Stop ${s.k}">
              <p class="rv-t__n"><span>Stop ${s.k} of ${TOUR.length}</span><em class="rv-pill rv-pill--sun">Generated · Claude Code</em></p>
              <h3>${esc(s.t)}</h3>
              <p class="rv-t__say">${esc(s.say)}</p>
              <p class="rv-t__file">${dotIcon('file', 14)}${s.files.map(esc).join(' · ')}</p>
              <pre class="rv-diff">${diffHTML(s.diff)}</pre>
              ${i < TOUR.length - 1 ? `<p class="rv-t__up">Next · <b>${TOUR[i + 1].k}</b> ${esc(TOUR[i + 1].t)}</p>` : '<p class="rv-t__up">Then · Other changes: the lockfile, collapsed and labelled.</p>'}
            </section>`).join('')}
            <section class="rv-t__az" data-rt-az data-away aria-label="Files view">
              <p class="rv-t__n"><span>Files · alphabetical</span></p>
              <h3>The same 9 files, in the order a file tree gives you.</h3>
              <p class="rv-t__say">It opens on the CI config and the lockfile, puts the caller before its cause, and mixes tests in between. The letters show where each file falls in the walkthrough; pick a file to read its diff here.</p>
              <p class="rv-t__seq" aria-hidden="true">${TOUR_FILES.map((x) => `<i class="rv-t__k"${x.k ? '' : ' data-lock'}>${x.k || '·'}</i>`).join('')}</p>
            </section>
            <section class="rv-t__fp" data-rt-fp data-away aria-label="File preview" aria-live="polite">
              <p class="rv-t__n"><span data-rt-fp-n></span><span class="rv-t__fpd" data-rt-fp-d></span></p>
              <h3 class="rv-t__fph" data-rt-fp-h></h3>
              <pre class="rv-diff" data-rt-fp-diff></pre>
              <p class="rv-t__fpx" data-rt-fp-x></p>
            </section>
          </div>
        </div>
        <div class="rv-t__nav"><span class="rv-t__dots" aria-hidden="true">${TOUR.map((s, i) => `<i data-rt-dot="${i}"${i === 0 ? ' data-on' : ''}></i>`).join('')}</span><button type="button" class="rv-btn rv-btn--ghost" data-rt-go="-1" disabled>Previous</button><button type="button" class="rv-btn" data-rt-go="1">Next</button></div>
      </figure>
    </div>
    <div class="rv-foot" data-quiet><p class="rv-status ed-reserve"><span aria-live="polite" data-rt-status>${esc(RT_SAY.stop(0))}</span>${reserveHTML([RT_SAY.files, ...TOUR.map((_, i) => RT_SAY.stop(i))].map(esc))}</p><p class="rv-note">Every file stays one click away; the walkthrough only changes the reading order.</p></div>
  </div>`;

function mountTour(sec) {
  const root = sec.querySelector('[data-rt]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  let cur = 0, played = false, timer = 0, file = null;
  const say = (t) => { q('[data-rt-status]').textContent = t; };
  /** Out of sight, but its place stays: the window never changes height. */
  const away = (sel, on) => q(sel).toggleAttribute('data-away', on);
  const setView = (v) => {
    root.dataset.view = v;
    qa('[data-rt-view]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rtView === v)));
    away('[data-rt-route]', v !== 'tour'); away('[data-rt-files]', v !== 'files');
    away('[data-rt-az]', v !== 'files' || !!file);
    away('[data-rt-fp]', v !== 'files' || !file);
    qa('[data-rt-file]').forEach((b) => { if (v === 'files' && b.dataset.rtFile === file) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    qa('[data-rt-p]').forEach((p, k) => { p.toggleAttribute('data-away', v !== 'tour' || k !== cur); });
    // Files view keeps the walkthrough's Previous/Next line in place (invisible, inert), so the window never changes height.
    const nav = q('.rv-t__nav'); nav.style.visibility = v === 'tour' ? '' : 'hidden'; nav.inert = v !== 'tour';
  };
  /** Files view: open one file's diff in place. The Files view stays selected; the walkthrough is one explicit press away. */
  const openFile = (name) => {
    file = name;
    const k = TOUR.findIndex((x) => x.files.includes(name));
    q('[data-rt-fp-n]').textContent = k < 0 ? 'Other changes · Lockfile' : `Part of Stop ${TOUR[k].k} · ${TOUR[k].t}`;
    q('[data-rt-fp-d]').textContent = TOUR_DELTA[name];
    q('[data-rt-fp-h]').textContent = name;
    q('[data-rt-fp-diff]').innerHTML = diffHTML(FILE_DIFF[name]);
    q('[data-rt-fp-x]').innerHTML = k < 0
      ? 'Kept as evidence under Other changes: collapsed and labelled, never mixed into a stop.'
      : `<button type="button" class="rv-btn rv-btn--ghost" data-rt-jump="${k}">Read it in the walkthrough · Stop ${TOUR[k].k} →</button>`;
    setView('files');
    const p = q('[data-rt-fp]'); p.classList.remove('rv-in'); void p.offsetWidth; p.classList.add('rv-in');
    say(k < 0 ? 'pnpm-lock.yaml: a lockfile, shown here and kept as labelled evidence.' : `${name}: its own diff, right here in Files. It belongs to Stop ${TOUR[k].k}.`);
  };
  const go = (i) => {
    cur = Math.max(0, Math.min(TOUR.length - 1, i));
    setView('tour');
    qa('[data-rt-stop]').forEach((b, k) => { if (k === cur) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); b.toggleAttribute('data-past', k < cur); });
    qa('[data-rt-dot]').forEach((d, k) => d.toggleAttribute('data-on', k <= cur));
    const p = q(`[data-rt-p="${cur}"]`); p.classList.remove('rv-in'); void p.offsetWidth; p.classList.add('rv-in');
    q('[data-rt-go="-1"]').disabled = cur === 0; q('[data-rt-go="1"]').disabled = cur === TOUR.length - 1;
    say(RT_SAY.stop(cur));
  };
  const files = () => { file = null; setView('files'); say(RT_SAY.files); };
  const stop = () => clearTimeout(timer);

  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const v = t.closest('[data-rt-view]'); if (v) { stop(); if (v.dataset.rtView === 'files') files(); else go(cur); return; }
    const s = t.closest('[data-rt-stop]'); if (s) { stop(); go(+s.dataset.rtStop); return; }
    const g = t.closest('[data-rt-go]'); if (g) { stop(); go(cur + +g.dataset.rtGo); return; }
    const f = t.closest('[data-rt-file]');
    if (f) { stop(); openFile(f.dataset.rtFile); return; }
    const j = t.closest('[data-rt-jump]');
    if (j) { stop(); const k = +j.dataset.rtJump; go(k); q(`[data-rt-stop="${k}"]`).focus(); }
  });
  // J/K and the arrow keys step through stops while the walkthrough has focus; typing elsewhere is never intercepted.
  root.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || root.dataset.view !== 'tour' || ev.target.closest('[role="radiogroup"]')) return;
    const d = { j: 1, J: 1, ArrowDown: 1, k: -1, K: -1, ArrowUp: -1 }[ev.key];
    if (!d) return;
    ev.preventDefault(); stop(); go(cur + d);
  });
  // First view: open on Files A–Z, then let the walkthrough take over at Stop A.
  const intro = () => { stop(); if (reduced()) { go(0); return; } files(); timer = setTimeout(() => go(0), 1900); };
  q('[data-rt-replay]').addEventListener('click', intro);
  paintAll(root);
  new IntersectionObserver(([e]) => { if (e.isIntersecting && !played) { played = true; intro(); } }, { threshold: 0.35 }).observe(sec);
}

/* ── Incoming pull requests (#incoming-pr): one newly opened PR from an outside author, its captured head, and setup held
   until you approve. The Workflow trigger admission holds the captured head, and the Review starter picks the Quick or
   Standard composition with .happier/review-rules.json filters. An app recreation on the shared .aui
   primitives until a capture of an incoming card exists. Static. */
const INCOMING_PR = `<div class="aui rv-in" role="img" aria-label="An incoming pull request, #2512 Add Redis session store from an outside contributor: captured head 4e1c9a2, a Quick review ready to run, and setup waiting for your approval.">
  ${auiHead({ mark: 'm:github', title: 'Add Redis session store', sub: '#2512 · outside contributor', more: false })}
  <div class="aui-body">
    ${auiGroup({ rows: [
      auiRow({ g: 'branch', title: 'Captured head', meta: '<code>4e1c9a2</code>' }),
      auiRow({ g: 'search', title: 'Review', meta: 'Quick' }),
    ] })}
    ${auiNotice({ title: 'Setup waits for you', text: 'An outside author opened this pull request. No workspace is prepared until you approve.', acts: `${auiBtn('Approve setup', 'primary')}${auiBtn('Not now')}` })}
    <p class="rv-in__note">Findings stay private in Reviews until you publish.</p>
  </div>
</div>`;

/* ── Second opinion (#second-opinion): one read-only question to the Second opinion role from Work, and its result with
   the verdict, the evidence it read and what it could not check. Shared .aui sheet (ItemGroup + Item, notice). ── */
const secondOpinionHTML = `<div class="aui aui--sheet" role="img" aria-label="A read-only second opinion from Codex: the retry in charge() is not safe yet, two pieces of evidence, and one thing it could not check.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Is the retry in charge() safe to run twice?</b><small>Second opinion · Codex · read-only</small></div>
    ${auiNotice({ tone: 'quiet', title: 'Not safe yet', text: 'A timeout after the provider accepts the first call can lead to a second charge.' })}
    ${auiGroup({ title: 'Evidence', rows: [
      auiRow({ g: 'search', title: 'payments/charge.ts:88', sub: 'Retries without an idempotency key' }),
      auiRow({ g: 'search', title: 'providerClient.ts:41', sub: 'Times out after the request is sent' }),
      auiRow({ g: 'hourglass', title: 'Not checked', sub: 'Whether the provider dedupes by order id' }),
    ] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/code/reviews',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Checked by agents.<br>Decided by you.',
    lede: 'Several agents review the same code before you push, then check each other’s findings. You choose what gets fixed, and your agent fixes it.',
    scene: read.html,
    mount: read.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'reviews-wall',
      title: 'Agents, specialists and people.',
      lede: 'Review with the coding agents you already use, with tools that look for one kind of problem, and with your team. Publish to the Git host your code lives on.',
      groups: [
        {
          label: 'Agents and people',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
            { icon: 'bot', label: 'Bots' },
            { icon: 'team', label: 'Teammates' },
          ],
        },
        {
          label: 'Specialist review engines',
          items: [
            { mark: 'coderabbit', label: 'CodeRabbit', note: 'every change' },
            { mark: 'deepsec', label: 'DeepSec', note: 'security' },
            { mark: 'roborev', label: 'RoboRev', note: 'panels' },
            { mark: 'clawpatch', label: 'Clawpatch', note: 'codebase scans' },
          ],
        },
        {
          label: 'Git hosts',
          items: [
            { mark: 'github', label: 'GitHub' },
            { mark: 'gitlab', label: 'GitLab' },
            { mark: 'bitbucket', label: 'Bitbucket' },
            { mark: 'azure', label: 'Azure DevOps' },
          ],
        },
      ],
    },

    {
      type: 'walk',
      id: 'loop',
      title: 'From a change nobody read<br>to a fix you trust.',
      lede: 'One review, from start to finish. Everything stays private on your machine until you send a fix or publish it to a pull request.',
      beats: [
        {
          time: '14:04', station: 'Not reviewed',
          title: 'All tests pass. Nobody read it.',
          text: 'Claude changed 9 files and all 48 tests are green. Happier tells you nobody has looked at the change, and one press starts a review.',
          pic: { lab: 'reviews/session-finished', size: [2880, 1880], crop: [1020, 84, 1468, 726], alt: 'A finished session: 9 files edited, 48 tests passed, and an offer to review the 9 changed files or review after each turn.' },
        },
        {
          time: '14:05', station: 'Reviewers',
          title: 'Several read it at once.',
          text: 'Fresh Claude and Codex sessions read on their own, so they don’t copy each other. You can add a session you already have, a Bot, a teammate or an engine like CodeRabbit.',
          pic: { ...START, crop: REVIEWERS, alt: 'Start a review: Claude and Codex as new read-only sessions, an existing session, a Bot, a teammate and CodeRabbit, then a Step 2 Double-check.' },
        },
        {
          time: '14:12', station: 'Double-check',
          title: 'Then they check each other.',
          text: 'In the Double-check, another agent looks at every finding and says what it would do, and why. The finding stays open until you decide. If a reviewer hit a rate limit, you see that too, with Retry.',
          pic: { ...FINDINGS, crop: SUMMARY_TIGHT, mcrop: FINDING_PHONE, alt: 'The review summary: 2 blockers, 4 of 6 verified by the double-check, CodeRabbit’s rate limit reported with a retry, and Codex asking a question mid-run.' },
        },
        {
          time: '14:18', station: 'Fixes sent',
          title: 'You choose. Your agent fixes.',
          text: 'Mark what matters with Implement fix and ignore the rest. The fixes go to this session, another one or a new draft, and each one links to its commit.',
          pic: { ...FIXED, crop: [756, 80, 2003, 1572], alt: 'Two fixes sent to the coding session: 1 of 2 fixed and checked by the session, which marks each finding Fixed with its commit.' },
        },
        {
          time: '14:31', station: 'Round 2',
          title: 'Everybody looks again.',
          text: 'Round 2 marks each finding New, Still there or Not found, in the same Review. You decide what’s fixed.',
          pic: { ...ROUND2, crop: ROUND_TWO, alt: 'Round 2: 2 findings not found in round 2, 1 new finding, and three steps: engines and Bots, the agents’ double-check, and required people.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'build-a-review',
      title: 'Choose who reads it.',
      lede: 'Pick what to review, then press everybody you want. Asking a teammate works the same way as adding an agent.',
      html: buildHTML(),
      mount: mountBuild,
    },

    {
      type: 'spotlights',
      id: 'second-opinion',
      label: 'A second opinion, without a full review',
      items: [
        {
          flip: false,
          title: 'Not sure? Ask another agent.',
          text: 'Get a second opinion on one question, about a change or a plan, without starting a full review. From Work, the agent you ask reads your files, answers, and shows what the answer is based on.',
          points: [
            '<b>It only reads.</b> The Second opinion role can open files and run read-only commands. It never edits.',
            '<b>It says what it doesn’t know.</b> Whatever it could not check is listed apart from what it did.',
          ],
          link: { href: '/features/agents#orchestrate', label: 'Roles and Work in Agents →' },
          pic: { html: secondOpinionHTML, ar: 1, w: 460 },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'proof',
      label: 'See what’s wrong, and why',
      items: [
        {
          id: 'finding',
          wide: true,
          title: 'See what’s wrong, and why.',
          text: 'What happens to the person using it, the line that causes it, who found it, how it was checked, and a fix you can take or leave. All on one screen.',
          points: [
            '<b>Found twice, shown once.</b> When two reviewers find the same bug, it becomes one finding: “Claude found it · Codex agrees”.',
            '<b>Agents ask, too.</b> A reviewer that isn’t sure asks you a question while it reads, and goes on with your answer.',
            '<b>Not everything is your fault.</b> A problem that was there before your change says so, when the evidence shows it.',
          ],
          pic: { ...FINDINGS, crop: BLOCKER, mcrop: FINDING_PHONE, alt: 'A verified blocker in Happier Reviews: the settings modal remounts on every tab switch, found by Claude with Codex agreeing, with its suggested fix and how it was verified.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'decide-fix',
      title: 'Ask why.<br>Then choose what gets fixed.',
      lede: 'Question the agent that found it, reply to a teammate, answer what a reviewer wants to know. Your agent only gets the fixes you picked.',
      html: decideHTML(),
      mount: mountDecide,
    },

    {
      type: 'spotlights',
      id: 'line-comments',
      label: 'Comment on a line, from your phone',
      items: [
        {
          id: 'fixes',
          title: 'Comment on a line, from your phone.',
          text: 'Tap any line of a diff to leave a note, like you would on a pull request. When you’re done, your coding agent gets all of them at once.',
          points: [
            '<b>Wherever you are.</b> It works the same on iOS, Android and desktop.',
            '<b>Notes stay with their line</b>, even when the code around it moves.',
            '<b>Long change?</b> Mark files as Viewed and carry on later.',
          ],
          pic: { phone: 'review.detail-phone', alt: 'Happier mobile Review diff view showing SessionMobileHeader.tsx with two line-anchored draft comments ready to send to the coding session.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'reading-order',
      title: 'Nobody reads a book<br>from A to Z.',
      lede: 'So why read a pull request that way? Happier puts the files in the order that makes sense: the cause, the fix, then the tests.',
      html: shelf.html,
      mount: shelf.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'walkthrough-tour',
      title: 'A guided tour of the change.',
      lede: 'Start at Stop A and press Next. Every stop says what the code does, right beside it. Mark stops as reviewed on your desk or phone, and see one quality score from all reviewers.',
      html: tourHTML(),
      mount: mountTour,
    },

    {
      type: 'custom',
      id: 'after-the-fix',
      title: 'Nothing marks itself fixed.',
      lede: 'After the fixes, everybody reads the code again. A warning only goes out when nobody can find the problem any more.',
      html: lamps.html,
      mount: lamps.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'rounds',
      title: 'Every round, in one place.',
      lede: 'Each finding is matched with the round before: not found, still there or new. Agents continue their sessions, engines start fresh, and teammates are asked again. Activity keeps every step.',
      html: roundsHTML(),
      mount: mountRounds,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Reviews and pull requests',
      items: [
        {
          id: 'publish',
          flip: true,
          title: 'Nobody sees it until you publish.',
          text: 'AI reviews stay private inside Happier, so no bot fills your team’s pull requests with comments. When something is worth sharing, you choose the exact findings and see every comment before it is posted.',
          points: [
            '<b>As yourself.</b> Edit the summary, then pick Comment, Approve or Request changes.',
            '<b>On your Git host.</b> Publish to GitHub, GitLab, Bitbucket or Azure DevOps.',
            '<b>Only when you press Publish.</b> Until then, nothing is posted.',
          ],
          pic: { lab: 'reviews/pr-publish', size: [2880, 1880], crop: PUBLISH, alt: 'Publish to #2481 preview modal: choose Comment, Approve, or Request changes, edit the summary, and pick which findings to publish.' },
        },
        {
          id: 'incoming-pr',
          flip: false,
          title: 'Pull requests, reviewed on arrival.',
          text: 'Connect a GitHub repository to the built-in Pull Request Review starter. When a matching pull request opens, your Quick or Standard reviewers check the exact commit it arrived with, and the findings wait in your private Reviews list.',
          points: [
            '<b>Your rules decide which ones.</b> Filter by base branch, draft state, kind of author and ignored paths in <code>.happier/review-rules.json</code>. Skipped one you care about? Press <b>Review anyway</b>.',
            '<b>Strangers wait at the door.</b> Forks and pull requests from outside or unknown authors need your approval before a workspace is set up. A new commit needs its own approval.',
            '<b>Your account, your verdict.</b> What you publish comes from your own connected GitHub account.',
          ],
          link: { href: '/features/always-on', label: 'Review them while your laptop sleeps →' },
          pic: { html: INCOMING_PR, ar: 1.05, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'quiet',
      title: 'A clean review<br>never interrupts you.',
      lede: 'Let Happier review every change as your agents finish it. You hear about the one that needs you.',
      html: quiet.html,
      mount: quiet.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'cards',
      title: 'It runs by itself.',
      lede: 'Review after every turn, bring in specialists for the risky changes, and keep everything in one list.',
      railLabel: 'Reviews that run by themselves',
      items: [
        {
          id: 'habits', icon: 'clock', label: 'After every turn',
          title: 'Every turn, checked as it ends.',
          text: 'A fresh, read-only reviewer reads the change the moment your coding agent stops, while the session still knows why it wrote it that way.',
          points: [
            'Starts by itself after every turn that edits files',
            'Finds regressions while they are still easy to fix',
            'Turn it on for all your presets or for one you choose, or press <b>Review them</b> on a finished turn',
          ],
          pic: { lab: 'reviews/session-finished', size: [2880, 1880], crop: AFTER_TURN, alt: 'A finished turn: 9 changed files haven’t been reviewed, with Review them and Review after each turn.' },
        },
        {
          id: 'panels', icon: 'team', label: 'Specialist panels',
          title: 'Send in the specialists.',
          text: 'For sign-in, billing, infrastructure or anything else that worries you, add engines that each look for one kind of problem. Every one gives its own answer.',
          points: [
            'CodeRabbit, DeepSec, RoboRev panels, Bots and fresh read-only agents on one diff',
            'You see what each one said, beside a read-only Double-check',
            'If one hits a rate limit or a timeout, that gap has a name and its own Retry',
          ],
          pic: { ...ROUND2, crop: PANELS, alt: 'Review steps: CodeRabbit didn’t finish, DeepSec found 2 findings and a Bot found 1, then Claude, Codex and the session each report their own double-check results.' },
        },
        {
          id: 'inbox', icon: 'bell', label: 'Needs your decision',
          title: 'No news is good news.',
          text: 'Every review, manual or automatic, is in one list you can search. Only blockers and open questions show up under Needs your decision.',
          points: [
            'Reviews you started, reviews after a turn and pull request reviews, together',
            'A clean result stays quiet',
            'Sort them into your own private spaces, smart or manual, on every device',
          ],
          pic: { lab: 'reviews/session-card', size: [2880, 1880], crop: INBOX, alt: 'A Review card in the session marked Needs decision: 2 blockers found, both verified, with 4 more findings and 1 question behind Show and an Open review link.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'whole-codebase',
      title: 'Your change is three files.<br>What about the rest?',
      lede: 'A Hunt goes through your whole codebase, slice by slice, and looks for bugs, security problems and missing tests. Run one whenever you like, or every Sunday night.',
      html: hunt.html,
      mount: hunt.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'hunts',
      label: 'Scan your whole codebase',
      items: [
        {
          id: 'codebase-scans',
          flip: false,
          title: 'Too big for one prompt? No problem.',
          text: 'Codebase scans with Clawpatch and DeepSec work through repositories that no agent could read in one go. You follow along, and stop or retry whenever you like.',
          points: [
            '<b>Bugs and missing tests.</b> Clawpatch shows how to reproduce what it finds, and where a test is missing.',
            '<b>Security.</b> DeepSec audits the repository or one folder. It asks you to accept the cost each time, and an interrupted scan can be retried.',
            '<b>Known problems stay known.</b> A finding from an earlier sweep is linked with “Seen before”, on a schedule or on demand.',
          ],
          pic: { r11: 'reviews/hunts-running', size: [2880, 1880], crop: [800, 670, 1340, 650], alt: 'A whole-repository Security sweep running DeepSec and Claude: 5 findings so far, 2 verified, with Seen before links to prior sweeps.' },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Reviews.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'agent', href: '#build-a-review', title: 'Several reviewers on one diff', text: 'Agents, sessions, Bots, teammates and engines read the same change.' },
        { icon: 'check', href: '#loop', title: 'A Double-check of every finding', text: 'Another agent reads each finding again and suggests what to do. It can’t edit code.' },
        { icon: 'chat', href: '#decide-fix', title: 'Ask the reviewer', text: 'Every finding has its own conversation, with agents and with people.' },
        { icon: 'rocket', href: '#decide-fix', title: 'Send the fixes you picked', text: 'To this session, another one, a new draft, or as a prompt you copy.' },
        { icon: 'phone', href: '#fixes', title: 'Line comments from your phone', text: 'Leave notes on exact lines and send them to your agent together.' },
        { icon: 'file', href: '#walkthrough-tour', title: 'Guided walkthroughs', text: 'Read a pull request as ordered stops, with one line beside every hunk.' },
        { icon: 'clock', href: '#rounds', title: 'Rounds', text: 'Review again after the fixes and see what is gone, still there or new.' },
        { icon: 'search', href: '#second-opinion', title: 'A second opinion', text: 'One question, one answer, with its evidence and what it could not check.' },
        { icon: 'review', href: '#publish', title: 'Publish to a pull request', text: 'Preview every comment, choose which ones to post, and give your verdict.' },
        { icon: 'branch', href: '#incoming-pr', title: 'Reviews for incoming pull requests', text: 'Rules in your repository decide which ones are reviewed.' },
        { icon: 'workflow', href: '#cards', title: 'A review after every turn', text: 'A fresh read-only reviewer starts when your coding agent stops.' },
        { icon: 'bell', href: '#cards', title: 'Only what needs you', text: 'Clean reviews stay quiet. Blockers and questions wait at the top of the list.' },
        { icon: 'folder', href: '#codebase-scans', title: 'Hunts through the whole codebase', text: 'Look for bugs, security problems and missing tests, once or on a schedule.' },
        { icon: 'terminal', href: '#trust', title: 'Reviews from the command line', text: 'Start one, list what needs you and read the result in your shell.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'And everything around it.',
      items: [
        { icon: 'agent', href: '/features/agents', title: 'Any coding agent can review', text: 'Claude Code, Codex, Antigravity, OpenCode and every other agent you have installed.' },
        { icon: 'issue', href: '/features/issues', title: 'PRs and issues in one inbox', text: 'From GitHub, GitLab, Bitbucket and Azure DevOps, ready to give to an agent.' },
        { icon: 'workflow', href: '/features/workflows', title: 'A review in any workflow', text: 'Add a review as a step, or save a review you like as a workflow and run it again.' },
        { icon: 'bot', href: '/features/bots', title: 'Your Bot can review too', text: 'A PR Reviewer Bot joins the others like any agent.' },
        { icon: 'machines', href: '/features/servers', title: 'Specialists on your own server', text: 'Install CodeRabbit, DeepSec, RoboRev and Clawpatch on a VPS from your phone. No Node needed.' },
        { icon: 'markdown', href: '/features/files', title: 'Every change in one sentence', text: 'Explain adds a gist beside every hunk in Files, with Read in Walkthrough.' },
        { icon: 'chat', href: '/features/discussions', title: 'Talk it through together', text: 'Discuss a change with your team and your agents in one room. An agent answers when you address it.' },
        { icon: 'team', href: '/features/teams', title: 'Share it with your team', text: 'Give View, Edit or Admin access, or set a Team policy that shares Reviews by default.' },
        { icon: 'check', href: '/features/app-testing', title: 'Let an agent try it out', text: 'Add a tester to the Review. Its app checks and recording open beside the findings for the same commit.' },
        { icon: 'folder', title: 'Your own order', text: 'Sort reviews into smart or manual spaces that only you see.' },
        { icon: 'clock', title: 'Before your change, or in it', text: 'A problem that was already there says so. If the evidence doesn’t tell, it stays unknown.' },
        { icon: 'search', title: 'Start from anywhere', text: 'From the composer, the session menu, the command palette, by typing <code>/review</code>, or by voice.' },
        { icon: 'branch', title: 'Open a pull request safely', text: 'Check out a PR or MR in its own worktree. Your branch stays as it is.' },
        { icon: 'check', href: '/features/issues#merge-readiness', title: 'Get it ready to merge', text: 'See what blocks a merge, reproduce a failed CI check on your Machine, and let an agent investigate and fix it in a Run or a session you watch.' },
        { icon: 'cube', href: 'https://docs.happier.dev/code/reviews', title: 'Bring your own tool', text: 'Build a review engine or a publisher for another forge with the Plugin SDK.' },
      ],
    },

    {
      type: 'ledger',
      id: 'trust',
      title: 'Read-only by design.',
      lede: 'Ready for your CLI and CI. A fresh reviewer can read your code, but it can’t change it.',
      rows: [
        {
          title: 'Read-only isolation',
          claim: 'Every fresh reviewer gets its own context and no write access to your tree.',
          body: 'Fresh model reviewers require read-only workspace access so they cannot edit your files. An existing session keeps its current workspace permissions when added as a reviewer, and DeepSec and RoboRev panels need a write-capable background role you choose explicitly.',
          specs: [
            ['Reviewers', 'Agents, sessions, Bots, people'],
            ['Engines', 'CodeRabbit, DeepSec, RoboRev, Clawpatch'],
            ['Scope', 'A turn, session, branch, commit, PR or repo'],
            ['Accounts', 'Runner, model and account per engine; a missing account fails visibly'],
          ],
          pic: { lab: 'reviews/detail-running', size: [2880, 1880], crop: RUNNING, alt: 'A review in progress: independent reviewers running read-only, with the verifier waiting on their findings.' },
          cap: 'Fresh agent reviewers run read-only; existing sessions keep their current permissions and engines follow their own scope rules.',
        },
        {
          title: 'Honest coverage',
          claim: 'A reviewer that times out or hits a rate limit never turns a review green.',
          body: 'Zero findings counts as clean only when every reviewer finished. Any gap is named with its reason, with a retry for just that reviewer.',
          specs: [
            ['Surfaced', 'Couldn’t start, stopped early, result unreadable'],
            ['Recovery', 'Retry one reviewer, keep the rest'],
            ['Scope', 'The captured comparison, never the live checkout'],
            ['DeepSec', 'Cost confirmed on every paid start'],
          ],
          pic: { ...FINDINGS, crop: COVERAGE, narrow: { ...FINDINGS_PHONE, crop: [16, 180, 748, 470], alt: 'The review on a phone: 2 blockers found, 3 pending, 2 chosen to fix, 4 of 6 verified, and CodeRabbit didn’t finish with Retry CodeRabbit.' }, alt: 'A review summary noting that CodeRabbit hit its rate limit, with a Retry CodeRabbit action.' },
          cap: 'CodeRabbit hit a rate limit; the review says so and lets you retry it.',
        },
        {
          title: 'CLI and Actions',
          claim: 'Start reviews and read their records from your shell.',
          body: 'The app, the <code>happier</code> CLI, agents over MCP and voice all use the same review Actions. Verdicts stay person-only.',
          specs: [
            ['Session', '<code>happier session review start</code>'],
            ['Records', '<code>reviews list</code> · <code>review get</code> · <code>review verdict submit</code>'],
            ['Agents', 'The same Actions over MCP'],
            ['Triggers', 'Each turn, PR rules, Hunt schedules'],
          ],
          code: {
            title: 'Terminal · Happier CLI',
            copy: 'happier session review start fix-settings-modal --engines claude,codex,coderabbit --base-branch main --instructions "Check state lifecycle and regressions." --json',
            html: `<span class="c-dim"># Claude, Codex and CodeRabbit on a session's changes</span>
<span class="c-sun">$</span> happier session review start fix-settings-modal \\
    --engines claude,codex,coderabbit \\
    --base-branch main \\
    --instructions "Check state lifecycle and regressions." \\
    --json

<span class="c-dim"># What needs your decision?</span>
<span class="c-sun">$</span> happier reviews list --needs-decision --json
<span class="c-sun">$</span> happier review get &lt;review-id&gt; --json`,
          },
          cap: 'Start a multi-reviewer review, then read what needs your decision.',
        },
        {
          title: 'Record and sharing',
          claim: 'Rounds, fix commits and verdicts stay on one encrypted record.',
          body: 'See why any change merged. Share a Review without sharing the Machine or the session behind it.',
          specs: [
            ['History', 'Every round, commit link and decision'],
            ['Access', 'View, Edit or Admin'],
            ['Team policy', 'Private, shared by default, or always shared'],
            ['Encryption', 'End-to-end, including people who join later'],
            ['Retention', 'Kept independent of run expiry'],
          ],
          pic: { ...ROUND2, crop: ROUND_TWO, alt: 'Round 2 on the same review, with engine, agent and people steps together.' },
          cap: 'Round 2 on the same record, with engines, the Double-check and required people.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Reviews',
      items: [
        ['How is Happier Reviews different from a PR bot like CodeRabbit or Copilot?', 'PR bots usually comment after you push. Happier puts Claude Code, Codex, CodeRabbit, DeepSec and teammates on the same diff before you push, re-checks every finding with a read-only Double-check, and keeps everything private until you choose to publish.'],
        ['Can a reviewer agent edit my code or push to my branch?', 'No. Fresh reviewers run read-only, and the Double-check step can’t edit code. Only the session you send fixes to makes edits, and each fix links to its commit. DeepSec and RoboRev panels are the exception: they run only with a write-capable background role you choose. Verdicts (<code>Approve</code>, <code>Request changes</code>, <code>Comment</code>) come only from people.'],
        ['Can a review automatically fix accepted findings or run another round?', 'Yes. Choose what happens after a review: Report findings, Fix accepted findings, or Fix confirmed issues and review again. You see every decision, loop progress and outcome, can reopen the Review anytime, and can save your preferred default.'],
        ['What happens when reviewers find the same bug, or disagree?', 'Duplicates merge into one finding that shows who found it and who agrees, such as “Claude found it · Codex agrees”. In a RoboRev panel each member’s pass or fail stays visible, and a reviewer that fails or hits a rate limit is reported as a coverage gap, never as clean.'],
        ['Can I leave line comments and decide on fixes from my phone?', 'Yes. The iOS and Android apps show the full diff, Viewed marks and line comments that stay anchored when lines shift. Decide on findings, send fixes and read Round 2 right from your phone.'],
        ['Can reviewers see the conversation, not just the code?', 'Yes, if you turn on Include the session’s transcript (it is off by default). Reviewers then read what the agent said as well as what it changed, which catches claims like “all tests pass” that the code doesn’t back up.'],
        ['What is a Hunt?', 'A Hunt is a saved Repository review workflow that runs on demand or on a schedule, with Test, Stop, Retry and history. Clawpatch reviews new, changed and failed slices by default. Scope it to a folder or changes since a Git ref, or ask it to review all slices again. DeepSec audits the repository or a selected folder and asks you to accept its cost on every paid start.'],
        ['Does Reviews work with GitLab, Bitbucket and Azure DevOps?', 'Yes. You can publish a review to GitHub, GitLab, Bitbucket and Azure DevOps. A committed <code>.happier/review-rules.json</code> decides which pull requests get an automated review; author-kind rules work on GitHub only. PRs from authors outside your team wait for your approval before any workspace is set up.'],
        ['Where do my reviews live, and who gets notified?', 'Every review, manual or automatic, is on the Reviews page, with Needs your decision at the top and a glance on Home. Happier adds an Inbox item only when a Review needs you; clean Reviews never notify. You can sort reviews into your own spaces.'],
        ['Can my team share and approve a Review?', 'Yes. Share a Review with View, Edit or Admin access, or set a Team policy so Reviews are shared by default. Required people are asked again on every new round, verdicts come only from people, and records stay end-to-end encrypted. Sharing a Review never shares your Machine.'],
        ['Does Reviews cost extra, or lock me into a hosted cloud?', 'No. Reviews, Hunts and PR rules are part of Happier 0.3, free, on Happier Cloud or your own Home. Reviewers run on your Machines with your existing subscriptions, and paid engines bill your own account.'],
      ],
    },
  ],

  close: {
    title: 'Find the bug before<br>anybody else does.',
    text: 'Join the 0.3 alpha by email, or on Discord in #0-3-alpha.',
    gaTitle: 'Find the bug before anybody else does.',
    gaText: 'An open-source app, running on the agents and machines you already use.',
  },
};
