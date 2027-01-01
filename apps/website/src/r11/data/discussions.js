import { FEATURE_ACTION_COUNTS } from '../generated/actions-catalog.js';
// Discussions: people and agents of different makers in one room, from a question to a decision that is kept. Live scenes
// (../scenes/discussions) open the chapters; the bakery Rye & Co. asks where its croissants belong, and later scenes come back to it.
// What the page may say: an agent answers only when addressed unless its policy says otherwise; Fresh opinions are answered
// independently; a draft is private to its reviewer; a decision keeps its reason, its approver and an optional end date
// (packages/protocol memory.decision.save); files from outside come in and never go back out.
import { icon as auiIcon, mark as auiMark } from '../engines/aui.js';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { facts } from '../scenes/markup.js';
import * as crew from '../scenes/discussions/crew.js';
import * as quiz from '../scenes/discussions/quiz.js';
import * as sauna from '../scenes/discussions/sauna.js';
import * as theatre from '../scenes/discussions/theatre.js';
import * as thumb from '../scenes/discussions/thumb.js';
import * as exam from '../scenes/discussions/exam.js';
import * as seesaw from '../scenes/discussions/seesaw.js';
import * as manuscript from '../scenes/discussions/manuscript.js';
import * as jars from '../scenes/discussions/jars.js';
import * as paella from '../scenes/discussions/paella.js';
import * as pigeons from '../scenes/discussions/pigeons.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { PARTICIPANTS_POLICY as POLICIES } from '../shared/discussionCaptures.js';

const SECOND_OPINION = { r11: 'discussions/second-opinion', size: [2880, 1880] };
const DOC_COMMENTS = { r11: 'discussions/doc-task-comments', size: [2880, 1880] };

const BRIDGE = { r11: 'discussions/discussion-bridge', size: [2880, 2360] };
const STORAGE = { r11: 'discussions/storage-view', size: [2880, 1880] };
const FILTERS = { r11: 'discussions/list-filters', size: [2880, 1880] };

const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintAll = (root) => {
  paintMarks(root, theme());
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
  });
};

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const PLAY = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.6v12.8a.9.9 0 0 0 1.37.77l10.2-6.4a.9.9 0 0 0 0-1.54L9.37 4.83A.9.9 0 0 0 8 5.6z"/></svg>';

const YOU = { ini: 'MP', c: 'linear-gradient(135deg,#f59e42,#e0577a)' };
const avatar = (p) => `<span class="dsr__av" style="--av:${p.c}" aria-hidden="true">${p.ini}</span>`;

/* ── Two moments of the room at the size the app has them, where a capture would have to be shrunk to fit: the check-in that pauses
   the agents, and messages picked to go on with. ── */
const line = (who, c, time, text, picked = false) => `<div class="drm__m"${picked ? ' data-on' : ''}><i${c.startsWith('#') ? ` style="--av:${c}"` : ''}>${c.startsWith('#') ? who.split(' ').map((w) => w[0]).join('') : auiMark(c, 15)}</i><p><b>${who}</b><small>${time}</small><span>${text}</span></p></div>`;
const composer = `<div class="drm__c"><span>Write to everyone here…</span><p><b>${auiIcon('play', 13)}Run…</b><small>Mention an agent to have it answer</small><i>${auiIcon('arrowUp', 15)}</i></p></div>`;
const room = (label, inner) => `<div class="aui drm" role="img" aria-label="${label}"><div class="drm__h"><b>Retry cap during deploys</b><small>4 people, 3 agents · Invited only</small></div>${inner}</div>`;
const CHECKIN = room('A Discussion paused after 10 turns, with Continue, +10 and Stop above the composer.', `${line('Claude Code', 'claude', '10:52', 'Agreed on the time limit. I’d still like a test for the slow case.')}${line('Codex', 'codex', '10:53', 'Then we need one more run on staging. Shall I?')}
  <div class="drm__p"><p><b>Pauses here after 10 turns</b><small>Agents paused at turn 10 so nothing runs unattended.</small></p><span><em>Stop</em><em data-fill>+10</em><em data-go>Continue</em></span></div>${composer}`);
const HANDOFF = room('Two selected messages in a Discussion with the action bar showing Copy, Make a task and more.', `${line('Ana Silva', '#8b6cf6', '10:31', 'Is 5 attempts enough if the relay restarts mid-deploy?', true)}${line('Claude Code', 'claude', '10:37', 'A restart takes at most 2.6 s, and the client keeps trying for 12.4 s. Keep 5, and add jitter.', true)}${line('Mei Kato', '#1fa39a', '10:44', 'Whatever we land on goes into PAY-212.')}
  <div class="drm__b"><small>2 messages selected</small><span><em>Copy</em><em data-go>Make a task</em><em>•••</em></span></div>${composer}`);

/** What Invite opens on: one list with crews, people and sessions, under one search. */
const card = (g, name, sub, on = false) => `<li${on ? ' data-on' : ''}><span class="dnv__g">${g}</span><b>${name}</b><small>${sub}</small></li>`;
const INVITE = `<div class="aui dnv" role="img" aria-label="Invite to Friday’s bread: one list with the Marketing crew, which comes along asleep, two people, two of your sessions and Add an agent, under one search with filters for Roles, Presets, Sessions and People.">
  <div class="dnv__h"><b>Invite to Friday’s bread</b><small>Who has access ${auiIcon('chevR', 12)}</small></div><p class="dnv__s">${auiIcon('search', 15)}Search people, sessions or models</p><p class="dnv__f"><b>All</b><span>Roles</span><span>Presets</span><span>Sessions</span><span>People</span></p>
  <p class="dnv__t">Crews</p><ul>${card(['claude', 'codex', 'antigravity', 'opencode'].map((id) => auiMark(id, 11)).join(''), 'Marketing crew', 'Comes along asleep. Starts when somebody asks', true)}</ul>
  <p class="dnv__t">People</p><ul>${card('<i style="--av:#5b6b7d">J</i>', 'Jonas', 'Invited')}${card('<i style="--av:#8d6bd1">P</i>', 'Priya', '@priya')}</ul>
  <p class="dnv__t">Your sessions</p><ul>${card(auiMark('claude', 18), 'Price list', 'Claude on MacBook Pro')}${card(auiMark('codex', 18), 'Order form', 'Codex on Studio PC')}</ul>
  <p class="dnv__a">${auiIcon('plus', 15)}Add an agent</p></div>`;

/* ── Discussion Workflows (#workflows) ──────────────────────────────────────────────────────────────────────────────────
   The composer's five built-in Run… patterns, with the app's own one-line descriptions (rounds-run frame; protocol
   workflows/builtins/catalog.ts): Fresh opinions, Answer + review, Panel, Debate and Review & converge. A run sits in the thread as the app draws it (rounds-debate frame): a run strip with
   its round count and Pause / Stop, round dividers, "Round N" tags, passes, a digest per round, and a closing synthesis
   with Another round and Save as pattern. Each agent answers from its own session; the stance chips are labels for
   this page. */
const A = {
  checkout: { name: 'Checkout UI retry states', mark: 'claude', tag: 'Opus 5.5' },
  sol: { name: 'GPT-6 Sol', mark: 'codex', tag: 'Model' },
  anti: { name: 'Antigravity', mark: 'antigravity', tag: 'Model' },
};
const WF = {
  fresh: {
    label: 'Fresh opinions', desc: 'Each answers on its own; a synthesis can close it', q: 'Is 5 attempts enough if the relay restarts mid-deploy?',
    steps: [
      { label: 'Answers', strip: 'answering on their own', rows: [
        { a: 'checkout', tag: 'Answer 1', chip: 'Enough', tone: 'live', text: 'Yes. A restart takes at most 2.6 s here, and 5 attempts with backoff cover about 12 s.' },
        { a: 'sol', tag: 'Answer 2', chip: 'Raise it', tone: 'sun', text: 'Not on slow networks. Staging drains in up to 7.9 s, so the last attempt can land mid-drain.' },
        { a: 'anti', tag: 'Answer 3', chip: 'Use a budget', tone: 'azure', text: 'Swap the count for a 15 s budget with jitter, so slow clients keep trying a little longer.' },
      ], digest: '3 answers · one says enough, two want more room' },
      { label: 'Synthesis', synth: { head: 'Keep 5 for now, add a time budget next.', text: '5 attempts ride through a normal restart; a 15 s budget covers slow networks during a long drain.', same: 'Same: restarts are short', diff: 'Differ: slow networks' } },
    ],
  },
  answer: {
    label: 'Answer + review', desc: 'One answers; another reviews that answer', q: 'Write the banner copy for a retry that takes longer than 5 s.',
    steps: [
      { label: 'Answer', strip: 'answering', rows: [
        { a: 'checkout', tag: 'Answer', chip: 'Draft', tone: 'azure', text: '“Still trying to reach the payment service. Your card has not been charged.”' },
      ], digest: 'One answer from Checkout UI retry states' },
      { label: 'Review', strip: 'reviewing the answer', rows: [
        { a: 'sol', tag: 'Review', chip: '1 change', tone: 'sun', text: 'Say what the person can do: add “You can keep this page open.” and drop “payment service”.' },
      ], digest: 'GPT-6 Sol suggests one change' },
      { label: 'Settled', synth: { head: 'Settled after one review.', text: '“Still trying. Your card has not been charged, and you can keep this page open.”', same: 'Kept: not charged', diff: 'Changed: plainer words' } },
    ],
  },
  panel: {
    label: 'Panel', desc: 'Several plan; a synthesis settles the plan', q: 'Plan the rollout of the 15 s retry budget.',
    steps: [
      { label: 'Plans', rows: [
        { a: 'checkout', chip: 'UI first', tone: 'azure', text: 'Ship the “Still trying…” banner behind a flag, then raise the budget once the copy is live.' },
        { a: 'sol', chip: 'Server first', tone: 'azure', text: 'Raise the budget on staging, measure the p95 drain for a day, then flip the clients.' },
        { a: 'anti', chip: 'Staged', tone: 'azure', text: 'Staging, then 10% of checkout traffic, with a rollback if errors pass 0.5%.' },
      ], digest: 'Three plans · all start on staging' },
      { label: 'Synthesis', synth: { head: 'One plan in three steps.', text: 'Measure on staging first, roll to 10% with a rollback guard, and ship the banner copy behind the same flag.', same: 'Same: staging first', diff: 'Differ: when clients change' } },
    ],
  },
  debate: {
    label: 'Debate', desc: 'Rounds you choose; ends when everyone passes', q: 'Fixed 5 attempts, or a 15 s time budget?',
    steps: [
      { label: 'Round 1', rows: [
        { a: 'checkout', chip: 'For a budget', tone: 'azure', text: 'Count-based retries give up too early on slow networks. A 15 s budget adapts.' },
        { a: 'sol', chip: 'For 5 attempts', tone: 'sun', text: 'Five attempts keep server load predictable while a deploy drains connections.' },
        { a: 'anti', chip: 'For a budget', tone: 'azure', text: 'A budget adapts to slow networks, and jitter keeps the load spread out.' },
      ], digest: 'Opus and Antigravity prefer a 15 s budget; GPT-6 Sol prefers 5 attempts for predictable load.' },
      { label: 'Round 2', rows: [
        { a: 'sol', chip: 'Moves', tone: 'live', text: 'Fair point on slow networks. A 15 s budget with at most 8 attempts keeps load bounded.' },
        { a: 'checkout', chip: 'Agrees', tone: 'live', text: 'Then the banner should say “Still trying” after 5 s, not count attempts.' },
        { a: 'anti', pass: 'nothing to add' },
      ], digest: 'GPT-6 Sol moves to a bounded budget; the banner copy follows the timer.' },
      { label: 'Round 3', note: 'GPT-6 Sol and Checkout UI retry states answered last round. Antigravity passed, so it sits this one out.', rows: [
        { a: 'sol', pass: 'agrees with round 2' },
        { a: 'checkout', pass: 'nothing to add' },
      ], digest: 'Everyone passed' },
      { label: 'Synthesis', synth: { head: 'Everyone passed, so the debate ended.', text: 'A 15 s budget with at most 8 attempts and jitter on. The banner says “Still trying” after 5 s.', same: 'Same: bounded load, jitter', diff: 'Settled: budget over count' } },
    ],
  },
  review: {
    label: 'Review & converge', desc: 'Review a session’s changes until nothing is left', q: 'Review the retry-budget change in checkout-web.',
    steps: [
      { label: 'Round 1', rows: [
        { a: 'checkout', chip: '2 findings', tone: 'sun', text: '<code>retryUntil()</code> ignores the abort signal, and the banner timer leaks on unmount.' },
        { a: 'sol', chip: '1 finding', tone: 'sun', text: 'Jitter is added after the cap, so the last wait can run past 15 s.' },
        { a: 'anti', pass: 'nothing beyond the other two' },
      ], digest: '3 findings · the session fixes them' },
      { label: 'Round 2', rows: [
        { a: 'checkout', chip: 'Nothing left', tone: 'live', text: 'Abort and unmount are both handled now.' },
        { a: 'sol', chip: '1 finding', tone: 'sun', text: 'The test still asserts 5 attempts. Update it to the 8-attempt bound.' },
        { a: 'anti', chip: 'Nothing left', tone: 'live', text: 'The capped jitter looks right.' },
      ], digest: '1 finding · the session fixes it' },
      { label: 'Round 3', rows: [
        { a: 'checkout', chip: 'Nothing left', tone: 'live', text: 'Clean.' },
        { a: 'sol', chip: 'Nothing left', tone: 'live', text: 'The test matches the bound now.' },
        { a: 'anti', chip: 'Nothing left', tone: 'live', text: 'Clean.' },
      ], digest: 'Nothing left' },
      { label: 'Converged', synth: { head: 'Converged after 3 rounds.', text: '4 findings fixed in the session; every reviewer reports nothing left.', same: '3 reviewers, 3 models', diff: 'Fixed in its own session' } },
    ],
  },
};
const wfAv = (a) => `<span class="dsr__av dsr__av--agent" aria-hidden="true">${dotMark(A[a].mark, 18)}</span>`;
const wfMarks = () => `<span class="dwf__marks" aria-hidden="true">${Object.keys(A).map((k) => dotMark(A[k].mark, 13)).join('')}</span>`;
function wfBody(kind, step) {
  const W = WF[kind], S = W.steps, rounds = S.filter((s) => !s.synth).length, done = !!S[step].synth;
  const roundNo = done ? rounds : step + 1;
  const strip = `<div class="dwf__strip${done ? ' is-done' : ''}"><span class="dwf__spin" aria-hidden="true">${done ? CHECK : ''}</span><p><b>${esc(W.label)}</b><span>${done ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'} · finished` : `${S[step].strip || (S[step].label === 'Plans' ? 'plans' : `round ${roundNo} of ${rounds}`)}`}</span>${wfMarks()}</p>${done ? '' : '<span class="dwf__ctl">Pause</span><span class="dwf__ctl">Stop</span>'}</div>`;
  const past = S.slice(Math.max(0, step - 1), step).map((s) => `<li class="dwf__past"><p class="dwf__div"><span>${esc(s.label)}</span></p><p class="dwf__digest"><b>Digest</b><span>${esc(s.digest)}</span></p></li>`).join('');
  const now = S[step];
  const curr = now.synth
    ? `<li class="dwf__synth"><p class="dwf__div"><span>${esc(now.label)}</span></p><div class="dwf__card">${wfAv('checkout')}<div><p class="dsr__mh"><b>Synthesis</b><span class="dsr__tag">Opus 5.5</span><span class="dsr__tag">${esc(W.label)}</span></p><p class="dsr__mb"><b>${esc(now.synth.head)}</b> ${esc(now.synth.text)}</p><p class="dwf__sd"><span>${CHECK}${esc(now.synth.same)}</span><span>${esc(now.synth.diff)}</span></p></div></div><p class="dwf__after"><span>${CHECK}${esc(W.label)} finished</span><span class="dwf__ctl">Another round</span><span class="dwf__ctl">Save as pattern</span></p></li>`
    : `<li class="dwf__now"><p class="dwf__div"><span>${esc(now.label)}${now.rows.filter((r) => !r.pass).length ? ` · ${now.rows.filter((r) => !r.pass).length} ${now.rows.filter((r) => !r.pass).length === 1 ? 'speaker' : 'speakers'}` : ''}</span></p>${now.note ? `<p class="dwf__note">${esc(now.note)}</p>` : ''}<ul class="dwf__rows">${now.rows.map((r, i) => r.pass
      ? `<li class="dsr__line" style="--i:${i}">${wfAv(r.a)}<span><b>${esc(A[r.a].name)}</b> passed · ${esc(r.pass)}</span></li>`
      : `<li class="dwf__row" style="--i:${i}">${wfAv(r.a)}<div><p class="dsr__mh"><b>${esc(A[r.a].name)}</b><span class="dsr__tag">${r.tag ? esc(r.tag) : S[step].label === 'Plans' ? `Plan ${i + 1}` : esc(now.label)}</span><span class="dwf__chip" data-tone="${r.tone}">${esc(r.chip)}</span></p><p class="dsr__mb">${r.text}</p></div></li>`).join('')}</ul></li>`;
  return `<p class="dwf__ask">${avatar(YOU)}<span><b>You</b> ${esc(W.q)}</span><small>${PLAY}You ran <b>${esc(W.label)}</b></small></p>${strip}<ol class="dwf__log">${past}${curr}</ol>`;
}
/** The round buttons under the room; the server HTML draws the first pattern's first round (what render() draws first). */
const dwfSteps = (kind, step) => WF[kind].steps.map((s, i) => `<button type="button" aria-current="${i === step ? 'step' : 'false'}" data-dwf-step="${i}"${i < step ? ' data-done' : ''}><i aria-hidden="true">${i < step ? CHECK : i + 1}</i><span>${esc(s.label)}</span></button>`).join('');
const DWF_FIRST = Object.keys(WF)[0];
const workflowsHTML = () => `
  <div class="dwf" data-dwf>
    <div class="dwf__top" data-quiet>
      <div class="dk dwf__kinds" role="radiogroup" aria-label="Pattern">
        ${Object.entries(WF).map(([id, w], i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-dwf-kind="${id}">${esc(w.label)}</button>`).join('')}
      </div>
      <p class="dwf__desc" data-dwf-desc>${esc(WF[DWF_FIRST].desc)}</p>
    </div>
    <div class="card dwf__win">
      <header class="dwf__hdr"><b>Retry cap during deploys</b><span>Answers post here as replies</span></header>
      <div class="dwf__body" data-dwf-body aria-live="polite">${wfBody(DWF_FIRST, 0)}</div>
      <nav class="dwf__steps" aria-label="Rounds" data-dwf-steps>${dwfSteps(DWF_FIRST, 0)}</nav>
    </div>
  </div>`;

function mountWorkflows(sec) {
  const root = sec.querySelector('[data-dwf]');
  if (!root) return;
  const body = root.querySelector('[data-dwf-body]'), steps = root.querySelector('[data-dwf-steps]'), desc = root.querySelector('[data-dwf-desc]');
  const kinds = [...root.querySelectorAll('[data-dwf-kind]')];
  let kind = Object.keys(WF)[0], step = 0, timer = 0, visible = false, touched = false;
  const render = () => {
    const W = WF[kind];
    kinds.forEach((b) => { const on = b.dataset.dwfKind === kind; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    desc.textContent = W.desc;
    steps.innerHTML = dwfSteps(kind, step);
    body.innerHTML = wfBody(kind, step);
    if (!reduced()) { body.classList.remove('is-in'); void body.offsetWidth; body.classList.add('is-in'); }
    paintAll(body);
  };
  const arm = (soon) => {
    clearTimeout(timer);
    if (touched || !visible || reduced()) return;
    timer = setTimeout(() => {
      const ids = Object.keys(WF);
      if (step < WF[kind].steps.length - 1) step += 1; else { kind = ids[(ids.indexOf(kind) + 1) % ids.length]; step = 0; }
      render(); arm();
    }, soon ? 500 : step === WF[kind].steps.length - 1 ? 4600 : 3000);
  };
  const touch = () => { touched = true; clearTimeout(timer); };
  kinds.forEach((b) => b.addEventListener('click', () => { touch(); kind = b.dataset.dwfKind; step = 0; render(); }));
  root.querySelector('.dwf__kinds').addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); touch();
    const ids = Object.keys(WF); kind = ids[(ids.indexOf(kind) + d + ids.length) % ids.length]; step = 0; render();
    root.querySelector(`[data-dwf-kind="${kind}"]`).focus();
  });
  steps.addEventListener('click', (e) => { const b = e.target.closest('[data-dwf-step]'); if (!b) return; touch(); step = +b.dataset.dwfStep; render(); steps.querySelector(`[data-dwf-step="${step}"]`)?.focus(); });
  render();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) arm(true); else clearTimeout(timer); }, { threshold: 0.4 }).observe(root.querySelector('.dwf__win'));
}

/* ── Ledger code proof panels ────────────────────────────────────────────────────────────────────────────────────────── */
const CLI_CODE = {
  title: 'Terminal · happier discussions',
  copy: 'happier discussions create --title "Retry cap during deploys" --json',
  html: `<span class="c-dim"># Create a room, invite an agent with an answer policy, and post</span>
<span class="c-sun">$</span> happier discussions create --title "Retry cap during deploys" --json
<span class="c-sun">$</span> happier discussions invite disc_01J9 \\
    --participant codex:api-repo --answer-policy when_addressed
<span class="c-sun">$</span> happier discussions post disc_01J9 \\
    --idempotency-key msg_842 --body "@codex check the drain window"

<span class="c-dim"># Preview what a reviewer can read before asking</span>
<span class="c-sun">$</span> happier discussions second-opinion start \\
    --answer-id ans_41 --intent preview --json

<span class="c-dim"># Drive the open app’s Discussions list view from terminal</span>
<span class="c-sun">$</span> happier discussion list view set --filter needs_you`,
};

const E2EE_CODE = {
  title: 'Encryption & metadata boundary',
  html: `<span class="c-dim"># End-to-end encrypted under the Discussion’s own data key</span>
<span class="c-sun">encrypted</span>   titles, message bodies, attachments (≤ 512 MiB),
            and Task comments (wrapped per recipient)

<span class="c-dim"># Wire access grants</span>
<span class="c-sun">grants</span>      view | edit | admin + owner · Team &amp; Group grants

<span class="c-dim"># What the server can still see (routing &amp; sync metadata)</span>
<span class="c-sun">metadata</span>    room &amp; message IDs, ordering, timestamps,
            author &amp; mentioned Account IDs, archive state,
            read cursors, ciphertext size, check-in overrides`,
};

const TRUST_CODE = {
  title: 'Privilege & approval rules',
  html: `<span class="c-dim"># Attribution</span>
<span class="c-sun">author</span>      Via Agent markers, never impersonates the human

<span class="c-dim"># Present-user operations (API tokens blocked)</span>
<span class="c-sun">human only</span>  create, rename, archive, leave,
            owner transfer, file removal

<span class="c-dim"># Agent writes</span>
<span class="c-sun">approval</span>    human approval on create, post, reply, invite

<span class="c-dim"># Authority</span>
<span class="c-sun">fail closed</span> re-checked on every Action;
            source Session links grant nothing`,
};

const ACTIONS_CODE = {
  title: `${FEATURE_ACTION_COUNTS.discussions} typed discussion.* Host Actions`,
  html: `<span class="c-dim"># ${FEATURE_ACTION_COUNTS.discussions} Actions in the Discussion catalog</span>
<span class="c-sun">rooms</span>       discussion.create · list · show · read · archive · restore
<span class="c-sun">messages</span>    discussion.post · reply · pass · decision.save
<span class="c-sun">members</span>     discussion.invite · participants.policy.set · remove · leave
<span class="c-sun">opinions</span>    discussion.second_opinion.start (preview | ask)
<span class="c-sun">rounds</span>      workflow.discussion.run · pause · resume · stop
<span class="c-sun">storage</span>     discussion.attachment.upload · list · remove

<span class="c-dim"># Read cursors stay private per account; API reads never mark read.</span>`,
};

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Get everybody in one room.<br>Agents, too.',
    lede: 'Ask a question, and your team thinks it through with Bots and agents like Claude Code, Codex and Antigravity: end-to-end encrypted, in one place, until you decide together.',
    scene: sauna.html,
    mount: sauna.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Invite your agents, Bots<br>and outside threads.',
      lede: 'One encrypted room with teammates, live Sessions, Bots and fresh models, each keeping its own machine and approvals.',
      groups: [
        { label: 'Agents and Bots', items: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }, { icon: 'bot', label: 'Bots' }] },
        { label: 'Threads from outside', items: [{ mark: 'slack', label: 'Slack' }, { mark: 'discord', label: 'Discord' }, { mark: 'telegram', label: 'Telegram' }, { mark: 'email', label: 'Email' }] },
        { label: 'The work itself', items: [{ mark: 'github', label: 'GitHub' }, { mark: 'linear', label: 'Linear' }, { icon: 'workflow', label: 'Workflows' }] },
      ],
    },

    {
      type: 'custom',
      id: 'ask-by-name',
      title: 'Say a name.<br>The others stay quiet.',
      lede: 'Mention an agent and it answers right in the room, from its own session. Write to people, and no agent wakes up.',
      html: quiz.html + facts([
        ['Every outcome is honest', 'You see when an agent answered, passed, couldn’t answer, or stopped mid-reply. A reply to its answer asks it again, too.'],
        ['A name you didn’t pick', 'Type @antigravity without choosing it from the list, and the message is held: send it as text, or ask Antigravity.'],
        ['Its own machine', 'Each agent answers in its own session, with its own machine and approvals. A mention never grants permission.'],
        ['No mention, no turn', 'A message to people only reaches people. No agent wakes, and none is billed.'],
      ]),
      mount: quiz.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'bring-a-crew',
      title: 'Bring the whole crew.<br>Let it sleep until you ask.',
      lede: 'Invite a crew you saved, all of it or only the members you want. It waits behind the message field, and one press wakes it for your message.',
      html: crew.html + facts([
        ['Nobody starts by accident', 'A crew comes along asleep and starts when somebody asks. In a hurry? Choose “Start now” when you invite it.'],
        ['You say who talks', 'For each member you choose whether it answers or only reads along. When you wake the crew, “To” shows who will answer.'],
        ['One look is enough', 'You see whether your crew is asleep, at work, or its computer is off. Only the person who invited it sees the faces.'],
        ['Still their own', 'Every member keeps its own session, computer and approvals. <a href="/features/agent-swarms#crew-shape">How to put a crew together</a>.'],
      ]),
      mount: crew.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Core Discussion capabilities',
      items: [
        {
          id: 'policies',
          title: 'You decide how each one takes part.',
          text: 'Every invited agent keeps its own Session, machine, sign-in, and approvals, and follows one of four room policies that managers can change at any time. A mention never grants permission to touch a machine or run a tool.',
          points: [
            '<b>When addressed (default) or Reads only</b>. Stay quiet until mentioned or replied to, or read along for context without ever answering. “Reads only” then stands beside the name, and if your message asks nobody else, you see “nobody will answer” before you send it.',
            '<b>Watches and speaks up</b>. Reads every message and chimes in when helpful, with a clear note that it uses turns even when it stays quiet.',
            '<b>Follow levels &amp; Mute</b>. New participants start Quiet, so plain messages don’t wake them. Raise an agent to Important or Everything, or mute it without removing it from the room.',
          ],
          pic: {
            ...POLICIES,
            crop: [1848, 288, 960, 1486],
            // Phones: the four answers with their hints, at reading size.
            mcrop: [2182, 1076, 592, 382],
            alt: 'Participants popover in a Discussion showing people, invited agents, and the four answer policies menu with Drafts for approval selected.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'drafts',
      title: 'Read it before<br>anybody else does.',
      lede: 'Set one of your agents or Bots to Drafts for approval. Its reply waits behind the curtain, and only you can see it.',
      html: theatre.html + facts([
        ['Private until you press Post', 'Other people in the room never see the draft text until you explicitly approve it.'],
        ['It never impersonates you', 'Approved replies keep the agent as author, recheck current access, and stay gated even if you turn off ordinary Action confirmations.'],
        ['Post, Decline or Review', 'The private approval card waits in the room, in your Inbox and on your phone. One tap on Post unblocks your release Bot or coding agent on the go; Decline discards the draft.'],
        ['It wasn’t meant for them', 'If more people can read it than when you wrote it, nothing goes out. You see who can read it now, and your text stays. If you lost access meanwhile, you can still copy your words.'],
      ]),
      mount: theatre.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'second-opinion',
      title: 'Ask somebody who<br>hasn’t heard the rest.',
      lede: 'Get a second opinion on any agent’s answer from another Session, Bot or model. Ask two or more, and each writes its own.',
      html: exam.html + facts([
        ['Each on its own', 'Fresh opinions run in parallel: every reviewer gets the question and answers without the others, so you can compare independent takes side by side.'],
        ['A synthesis, if you like', 'One agent reads every answer and says what is the same and where they differ.'],
      ]),
      mount: exam.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'access',
      label: 'What a reviewer can read',
      items: [
        {
          id: 'what-they-read',
          title: 'See what they can read. Before you ask.',
          text: 'Click Second opinion on any committed agent answer to pick another Session, Bot, or fresh model like Antigravity or Codex. Before anything is sent, Happier shows exactly what the reviewer can read, and nothing is shared until you choose to.',
          points: [
            '<b>Explicit access preview</b>. Choose "Share and ask" to let the reviewer read the Session until you revoke it. Nothing is shared silently.',
            '<b>Pick two or more for Fresh opinions</b>. Select multiple reviewers and the button switches to Ask N · Fresh opinions to compare independent takes side by side.',
            '<b>Safe retries &amp; send back</b>. Send the verdict back to your original Session as a draft, ask another reviewer, or retry without creating duplicate rooms.',
          ],
          pic: {
            ...SECOND_OPINION,
            crop: [1860, 80, 920, 1110],
            alt: 'Get a second opinion details pane beside a Session answer with GPT-6 Sol and Antigravity selected, showing What they can read and Ask 2 · Fresh opinions.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'workflows',
      title: 'Pick how they think.',
      lede: 'Choose Run… in the composer: fresh opinions, a panel, a debate or a review. Each agent answers from its own session, on its own model, and a synthesis pulls the answers together.',
      html: workflowsHTML(),
      mount: mountWorkflows,
    },

    {
      type: 'custom',
      id: 'rounds',
      title: 'Let them argue<br>until nobody has a “but”.',
      lede: 'A debate runs in rounds inside the Discussion, as many as you choose. It ends when everybody passes, or when you say so.',
      html: seesaw.html + facts([
        ['Models answer in parallel', 'Each selected Session or fresh model reads the thread up to the question and responds independently.'],
        ['A summary in the thread', 'See who spoke and who passed at a glance, like “Fresh opinions · 3 answers and a synthesis”.'],
        ['Another round, pause, or stop', 'Steer the group with Another round, pause at the round boundary, resume, or stop cleanly.'],
        ['Save as pattern', 'Liked how that round worked? Save it straight into the Workflow editor to reuse on future rooms. <a href="/features/workflows">Workflows</a>'],
      ]),
      mount: seesaw.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'item-comments',
      title: 'Argue in the margin,<br>right beside the line.',
      lede: 'Highlight a passage in a Doc and talk about it there. Agents read it, look things up and propose edits.',
      html: manuscript.html + facts([
        ['Every Task has a thread', 'Encrypted Task comments inherit the Task’s own key and grants. Mention a non-member, and Happier asks “Share first?”.'],
        ['Private, even on a public issue', 'Turn on Internal for a GitHub or Linear item, and @agent replies stay with you. Posting comments back is blocked for that turn, so nothing goes public.'],
        ['Checked before it lands', 'You click Review and accept or decline, with a revision check: an edit made for an older version doesn’t overwrite a newer one.'],
      ]),
      mount: manuscript.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'docs',
      label: 'A Doc with its comments',
      items: [
        {
          id: 'doc-comments',
          wide: true,
          title: 'Highlight a passage. Ask about it.',
          text: 'Highlight any passage in a Doc to start a thread, and @mention an agent in it. It reads the thread, changes one sentence, shows it in the text, and waits for your Accept.',
          pic: {
            ...DOC_COMMENTS,
            crop: [368, 436, 2180, 1230],
            mcrop: [1860, 960, 680, 700],
            alt: 'A Doc passage comment thread showing an agent-proposed edit diff with Accept and Decline controls.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'reactions',
      title: 'A thumbs-up<br>is an answer.',
      lede: 'React to a message, even to one from this morning. In a session your agent hears it, together with the words you meant, and comes back to&nbsp;them.',
      html: thumb.html + facts([
        ['In a Discussion, everybody sees it', 'Who reacted, and with what. No agent is woken up by it there.'],
        ['Only from people who may write', 'If you can only read a session, your reaction stays on the message, and the agent isn’t told.'],
        ['Stickers and your own emoji', 'Install a pack, or make one of your own. They work in Discussions, in sessions and in comments on a design.'],
        ['GIFs, if you like them', 'Search and post family-friendly GIFs from Klipy. Have Happier ask before it loads one, or remove them altogether.'],
      ]),
      mount: thumb.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'decisions',
      title: 'Decide it once.<br>Keep the reason.',
      lede: 'Save a message as a decision: what was decided, why, who approved it, and when it ends. Keep it with a project, and every session there sees it.',
      html: jars.html + facts([
        ['Then hand over the work', 'Select messages and choose Send to Session. They’re added to that Session’s draft, never sent by themselves. Or choose Copy or Ask Agent.'],
        ['Or start a Workflow', 'Bring in a Crew or a specialist, agree on what to do, and start it from the room. The result comes back to the same Discussion.'],
        ['Never edited in silence', 'Messages aren’t rewritten and rooms aren’t deleted: Discussions use archive and restore, so you can always read how you got there.'],
        ['Questions that wait for you', 'When an agent needs one answer to go on, it lands in your <a href="/features/decisions">Decisions inbox</a>.'],
      ]),
      mount: jars.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'to-work',
      title: 'You talked about it.<br>Now it gets done.',
      lede: 'Pick the messages that matter and make them a task. An agent does it, and you taste the result before anybody else gets a&nbsp;plate.',
      html: paella.html + facts([
        ['Only what you picked', 'The task quotes those messages, with who said them. What you leave out isn’t passed on.'],
        ['You see it first', 'What came back stands in the conversation as a draft for you alone. Post it, or decline it.'],
        ['Anybody can do it', 'An agent, a Crew or a teammate. <a href="/features/tasks">More on Tasks</a>'],
        ['It finds its way back', 'The task remembers where it came from. The answer appears there, small, with room to reply.'],
      ]),
      mount: paella.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'sync',
      title: 'They write where they are.<br>The answer flies home.',
      lede: 'Bring Slack, GitHub, Discord, Telegram and email conversations into one Discussion. Replies go back to the same thread.',
      html: pigeons.html + facts([
        ['Checked at the window', 'Happier checks who sent each message, adds it to the room, notifies the people who opted in, and wakes the agents that should answer.'],
        ['One thread stays one thread', 'Each outside thread becomes a root message. Reply to an imported message to send text back; the rest of the room stays inside.'],
        ['You can read it first', 'With publication approval on, a reply waits for your yes before it leaves the room.'],
        ['Files come in', 'They arrive from Slack, Discord, Telegram and email. GitHub is text only, and files are never sent back out. <a href="/features/channels">All about Channels</a>'],
      ]),
      mount: pigeons.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'room-tools',
      title: 'Keep the room in order.',
      lede: 'Pause agents, bridge channels, hand off ownership, and see what is stored: the tools for running a room every day.',
      railLabel: 'Daily room tools',
      items: [
        {
          id: 'checkin',
          label: 'Check-in',
          icon: 'clock',
          title: 'Keep agents going, or pause',
          text: 'Set a per-room check-in ("Pauses here after N turns") so agents never burn turns unattended. When paused, a banner lets you tap Continue, +10, or Stop.',
          pic: {
            html: CHECKIN, ar: 1.42, w: 560,
            alt: 'Discussion check-in banner paused after 10 turns with Continue, +10, and Stop controls above the composer.',
          },
        },
        {
          id: 'bridge',
          label: 'Channels',
          icon: 'channels',
          title: 'Bridge outside channels',
          text: 'Point Slack, Discord, Telegram, Email, or GitHub at a Discussion. Each outside thread becomes a root message; reply to an imported message to send text back (with optional publication approval). Files arrive from chat and email; GitHub is text only, and files are never sent back out.',
          pic: {
            ...BRIDGE,
            crop: [1060, 122, 1420, 964],
            alt: 'A linked Discord channel, #happier-dev: what it listens to, who can talk to it, what it sends back, and approvals one request at a time.',
          },
        },
        {
          id: 'handoff',
          label: 'Talk into work',
          icon: 'sessions',
          title: 'Turn talk into work',
          text: 'Select a few messages and choose Make a task. They go along as quotes, and when an agent has finished, the result waits here as a draft that only you see until you post it. The same menu asks an agent, adds the messages to a Session’s draft, or saves a decision.',
          pic: {
            html: HANDOFF, ar: 1.3, w: 560,
            alt: 'Two selected messages in a Discussion with the action bar showing Copy, Make a task and more.',
          },
        },
        {
          id: 'lifecycle',
          label: 'Invite & hand off',
          icon: 'team',
          title: 'Invite a crew, a person or an agent from one list',
          text: 'One list, one search: your crews, people, your Sessions and Bots, or a fresh agent. Each agent joins with its answer policy, and nothing runs until someone asks it. Who may read and write stands one step further, under “Who has access”. Remove an agent later and its Session keeps running; when an owner leaves, Happier asks them to hand the room to someone else or archive it.',
          pic: {
            html: INVITE, ar: 0.72, w: 440,
            alt: 'Invite to Friday’s bread: one list with the Marketing crew, people, your sessions and Add an agent, under one search with filters.',
          },
        },
        {
          id: 'storage',
          label: 'Files & Storage',
          icon: 'file',
          title: 'Encrypted files & Storage',
          text: 'Attach files and folders up to 512 MiB under the room’s encryption key. Open Details › Storage to sort largest first, jump to the message, download, or remove a file while keeping the message history.',
          pic: {
            ...STORAGE,
            crop: [1880, 260, 940, 760],
            alt: 'Details › Storage popover sorting encrypted room attachments largest first with Jump, Download, and Remove actions.',
          },
        },
        {
          id: 'filters',
          label: 'Search & filters',
          icon: 'search',
          title: 'Search, filters & Spaces',
          text: 'Filter by Needs you (draft waiting, then approval pending, then mentioned), Unread, Comments on items, or Archived. Search by title, participant, or source label, and organize rooms into Spaces.',
          pic: {
            ...FILTERS,
            crop: [110, 220, 1240, 1110],
            alt: 'Discussions list with search bar, Needs you / Unread / Comments on items / Archived filters, and Spaces grouping.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'follow-levels',
      title: 'Everybody hears the room<br>at their own level.',
      lede: 'A busy room shouldn’t buzz every phone or wake every agent. Raise or lower anyone’s level without changing who can read the room.',
      html: facts([
        ['Everything', 'Hears about everything that happens. A plain message waits in a person’s Inbox; a Bot that reads along takes it on its next turn.'],
        ['Important', 'Interrupts only when something needs attention: a push and an Inbox entry when a reply stops half-way or somebody has to decide.'],
        ['Quiet', 'Where every agent starts. Nothing interrupts it, and a plain message doesn’t reach it.'],
        ['A name reaches any level', 'Ask @Claude Code, and it answers, even on Quiet. Mute silences an agent without removing it.'],
      ]) + '<p class="ed-more"><a href="/features/teams#follow">Try the levels on five cats, in Teams →</a></p>',
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything inside a Discussion.',
      lede: 'Encrypted rooms built for people and agents working side by side. Pick anything to jump to how it works.',
      items: [
        { icon: 'lock', href: '#room-tools', title: 'Independent encrypted rooms', text: 'Each Discussion has its own owner, access grants, and encryption key, so it outlives any Session.' },
        { icon: 'team', href: '#room-tools-t-lifecycle', title: 'Invite people, crews, Sessions & Bots', text: 'Mix teammates, whole crews, repo-aware Sessions, persistent Bots, and fresh models in one thread.' },
        { icon: 'chat', href: '#ask-by-name', title: 'Ask by @mention or Send to', text: 'Agents stay quiet unless addressed; set default Send to recipients for rapid back-and-forth.' },
        { icon: 'agent', href: '#ask-by-name', title: 'Somebody who usually answers', text: 'Set one agent as the one who answers in a room, or choose Nobody for one message. Ask a crew something it has already answered, and it points there and offers to look again.' },
        { icon: 'check', href: '#ask-by-name', title: 'Honest per-agent outcomes', text: 'See clearly when an agent answered, Passed, couldn’t answer, or stopped mid-reply.' },
        { icon: 'gauge', href: '#policies', title: 'Four answer policies per agent', text: 'Choose When addressed, Reads only, Drafts for approval, or Watches and speaks up.' },
        { icon: 'review', href: '#drafts', title: 'Private drafts before posting', text: 'Review your agent’s or Bot’s reply privately, then tap Post or Decline from desktop or phone.' },
        { icon: 'subagents', href: '#access', title: 'Second opinion with access preview', text: 'Check any answer with another Session, Bot, or model, and see what it can read before you ask.' },
        { icon: 'agent', href: '#second-opinion', title: 'Fresh opinions from multiple models', text: 'Pick two or more reviewers in the Second opinion sheet to run independent views in parallel.' },
        { icon: 'workflow', href: '#workflows', title: 'Multi-agent rounds from the composer', text: 'Launch Fresh opinions, Answer + review, Panel, Debate, or Review &amp; converge right from the composer.' },
        { icon: 'bookmark', href: '#rounds', title: 'Save a good exchange as a pattern', text: 'Turn a multi-agent round into a reusable Workflow in the editor.' },
        { icon: 'markdown', href: '#docs', title: 'Doc comments & proposed edits', text: 'Highlight a Doc passage, discuss it with agents, and accept or decline their proposed edits.' },
        { icon: 'issue', href: '#item-comments', title: 'Task & Internal issue comments', text: 'Discuss Tasks in encrypted threads, or flip Internal on GitHub and Linear items so agent replies stay private.' },
        { icon: 'clock', href: '#room-tools', title: 'Keep agents going, or pause', text: 'Set a turn check-in ("Pauses here after N turns") with Continue, +10, or Stop when it pauses.' },
        { icon: 'sessions', href: '#decisions', title: 'Turn messages into work', text: 'Select messages to Send to Session draft, Ask Agent, or Save as decision.' },
        { icon: 'channels', href: '#sync', title: 'Bridge Slack, Discord, Email & GitHub', text: 'Import outside threads into your Discussion and reply back with optional publication approval.' },
        { icon: 'bell', href: '#follow-levels', title: 'Follow levels & Mute', text: 'People and agents each hear the room at Everything, Important or Quiet; mute a chatty agent anytime.' },
        { icon: 'file', href: '#room-tools', title: 'Encrypted files & Storage view', text: 'Attach files up to 512 MiB, see the largest files first, and download or remove a file from Storage.' },
        { icon: 'terminal', href: '#under-the-hood', title: `CLI & ${FEATURE_ACTION_COUNTS.discussions} typed Actions`, text: 'Script invites, policies, grants, second opinions, and live list views from terminal, MCP, or Voice.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And everything around it.',
      items: [
        { icon: 'chat', href: '/features/agents', title: 'Start from any Session answer', text: 'Click Discuss on any committed answer; the Discussion outlives the source Session.' },
        { icon: 'file', title: 'Files-only messages up to 512 MiB', text: 'Drop a log bundle or screenshot without writing a word; encrypted under the room key.' },
        { icon: 'chat', title: 'Emoji, stickers and reactions', text: 'Use shortcodes or the expression picker to post emoji and stickers. React to a message with an emoji.' },
        { icon: 'workflow', href: '/features/workflows', title: 'From Discussion to Workflow', text: 'Bring in a Crew or a specialist, agree on what to do, and start it from the room. The result comes back to the same Discussion.' },
        { icon: 'image', title: 'Agents attach files they created', text: 'Agents can attach generated reports, diffs, or diagrams directly to their replies.' },
        { icon: 'issue', href: '/features/issues', title: 'Attach Tasks from Triage', text: 'Reference exact GitHub, Linear, or Happier Task entries right inside the composer.' },
        { icon: 'machines', title: 'Sleeping machines stay asleep', text: 'Opening a room never wakes a sleeping machine or resumes a stopped Session by surprise.' },
        { icon: 'sessions', href: '/features/agents', title: 'Post to a Discussion from any Session', text: 'Post directly into a linked Discussion without leaving your active coding Session.' },
        { icon: 'phone', title: 'Clean phone navigation', text: 'Switch cleanly between Chat, Participants, Agents, and Details on a phone screen.' },
        { icon: 'key', title: 'Clear billing ownership', text: 'Any fresh model you invite runs on your own credentials and billing, never a teammate’s.' },
        { icon: 'folder', title: 'Archive & restore cleanly', text: 'Archiving stops new posts and withdraws pending answers while keeping full readable history.' },
        { icon: 'team', href: '/features/teams', title: 'Team shared Discussions list', text: 'Find every Discussion shared with a Team or Group right inside Team settings.' },
        { icon: 'voice', href: '/features/voice', title: 'Voice control for rooms', text: 'Ask Voice to read a waiting draft, summarize a thread, or post an approved reply.' },
        { icon: 'cube', href: '/features/channels', title: 'Plugin comment threads', text: 'Plugins embed anchored Discussion threads and composer tools through public APIs.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Its own key.<br>Honest about the rest.',
      lede: `Independent keys, clear privacy boundaries, and ${FEATURE_ACTION_COUNTS.discussions} typed Actions.`,
      rows: [
        {
          title: 'Full CLI parity',
          claim: 'Create, read, post, reply with idempotency IDs, invite participants, set policies, preview second opinions, and drive the open app list from your terminal.',
          body: 'Create, read, post, reply with idempotency IDs, invite participants, set policies, preview second opinions, and drive the open app list from your terminal.',
          specs: [
            ['Rooms', '<code>happier discussions list | show | read | create | post | reply</code>'],
            ['Participants', '<code>invite --answer-policy</code> · <code>participants policy set | remove</code>'],
            ['Opinions', '<code>second-opinion start --intent preview | ask</code> · <code>pass</code>'],
            ['App control', '<code>happier discussion list view get | set | reset</code>'],
          ],
          code: CLI_CODE,
          cap: 'Drive every Discussion operation from your terminal or CI with full parity.',
        },
        {
          title: 'Independent E2EE data keys',
          claim: 'Every Discussion has its own data key wrapped per recipient, never reusing a Session key. Missing or changed keys fail closed.',
          body: 'Every Discussion has its own data key wrapped per recipient, never reusing a Session key. Missing or changed keys fail closed.',
          specs: [
            ['Access grants', 'Access levels <code>view / edit / admin</code> + owner; Team &amp; Group grants'],
            ['Attachments', 'Size-bounded encrypted uploads up to 512 MiB'],
            ['What the server sees', 'IDs, timestamps, authors, mentioned IDs, read cursors, ciphertext size'],
            ['Encrypted', 'Titles, message bodies, attachments, and Task comments'],
          ],
          code: E2EE_CODE,
          cap: 'Clear cryptographic separation between encrypted content and structural delivery metadata.',
        },
        {
          title: 'Zero privilege mixing',
          claim: 'Inviting an agent never grants Session, machine, or approval rights. Sensitive room changes require you live (blocking API tokens). Agent writes follow your approval settings.',
          body: 'Inviting an agent never grants Session, machine, or approval rights. Sensitive room changes require you live (blocking API tokens). Agent writes follow your approval settings.',
          specs: [
            ['Attribution', 'Via Agent markers, agents never post as the person who asked'],
            ['Human-only ops', 'Create, rename, archive, leave, owner transfer, file removal'],
            ['Agent writes', 'Approval follows your settings. Completed answers to directly addressed questions from people post automatically by default.'],
            ['Authority', 'Re-checked on every Action; source links grant nothing'],
          ],
          code: TRUST_CODE,
          cap: 'Each agent keeps its own machine, credentials, and approval boundary.',
        },
        {
          title: `${FEATURE_ACTION_COUNTS.discussions} typed Discussion Actions`,
          claim: `UI, CLI, Voice, agents, MCP, and Workflows draw from the same Discussion Action catalog.`,
          body: `UI, CLI, Voice, agents, MCP, and Workflows draw from the same <code>discussion.*</code> Host Action catalog.`,
          specs: [
            ['Count', `${FEATURE_ACTION_COUNTS.discussions} typed <code>discussion.*</code> Actions + <code>workflow.discussion.*</code>`],
            ['Read state', 'Private per-account cursor; API reads never mark read'],
            ['Lifecycle', 'Archive &amp; restore (no silent message editing or deletion)'],
            ['Storage', 'Counted against Discussion owner; visible in Account Storage'],
          ],
          code: ACTIONS_CODE,
          cap: 'One typed Host Action contract across desktop, phone, CLI, Voice, MCP, and Workflows.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Discussions',
      items: [
        ['What happens if I archive or delete the Session a Discussion started from?', 'The Discussion stays completely intact. Every room is an independent resource with its own owner, grants, and encryption key, and access to a Discussion never grants access to its source Session.'],
        ['If I invite someone\'s agent into a Discussion, can others run tools on their machine?', 'No. Each agent keeps its own Session, machine, sign-in, and approval rules. A mention only asks it to reply in the thread; any tool approval still goes straight to the agent’s owner.'],
        ['Can several agents answer at once?', 'Yes. Pick two or more reviewers in the Second opinion sheet for Fresh opinions, or type Run… in the composer to launch Fresh opinions, Answer + review, Panel, Debate or Review &amp; converge.'],
        ['How does Drafts for approval work?', 'When you set one of your own agents or Bots to Drafts for approval, its reply lands as a private card that only you can see until you tap Post or Decline. Even if you turn off ordinary Action confirmations, draft review stays active.'],
        ['If I choose "Share and ask" on a Second opinion, how long can the reviewer read my Session?', 'Granting Session read access stays active until you revoke it.'],
        ['Will agents keep spending turns in a room nobody is watching?', 'No. By default, agents only answer when addressed. For active rooms, use "Keep agents going here" to pause automatically after N turns, and for "Watches and speaks up", Happier clearly notes that it uses turns even when it stays quiet.'],
        ['Can we comment on Docs and Tasks inside Happier?', 'Yes. Highlight any passage in a Doc to start a thread where agents can propose edits that only a person can accept. Every Task also gets its own encrypted comment thread scoped to the Task’s grants.'],
        ['Can I ask an agent about a public GitHub or Linear issue without posting there?', 'Yes. Flip the Internal switch on an external item’s comment thread. Agent replies stay private to your account, and posting comments back to GitHub or Linear is blocked for that turn so nothing goes public.'],
        ['Can a Discussion connect to Slack, Discord, Telegram, Email, or GitHub?', 'Yes. Point any Channels binding at a Discussion. Outside threads become root messages, replies can go back out with optional publication approval, and inbound files arrive from Slack, Discord, Telegram, and Email (GitHub is text only, and files are never sent back out).'],
        ['What can the server still see when a Discussion is end-to-end encrypted?', 'Titles, message bodies, attachments, and Task comments are end-to-end encrypted. The server still sees structural metadata needed to deliver messages: room and message IDs, ordering, author and mentioned Account IDs, timestamps, archive state, read cursors, encrypted message size, and pause-after-N-turns settings.'],
        ['Can messages or Discussions be edited or deleted?', 'Discussions use archive and restore rather than silent message edits or room deletion, so team decisions remain auditable. Individual attachments can be removed by the author or room owner, and a Task’s own comment thread is deleted only if the Task itself is deleted.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/organize/discussions',
    title: 'Who would you put<br>in the room?',
    text: 'Join the 0.3 alpha to start an encrypted Discussion, invite a teammate and Antigravity, and ask your next question by name.',
    gaTitle: 'Bring your teammates and agents into one room',
    gaText: 'Join the 0.3 alpha to start an encrypted Discussion, invite a teammate and Antigravity, and ask your next question by name.',
  },
};
