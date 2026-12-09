// Round 11 · PRs & Issues v8 (copy: r11/copy/issues.md, the locked Copy Sheet, verbatim; accuracy and shapes:
// r11/briefs/issues-complete-inventory.md §3). Centred hero over the multi-source list → an open dotted wall of the 11
// sources (`#sources-wall`) → a 17-row feature index grouped by job (`#gets`) → the PRs & Issues window with a live session
// beside the selected entry (`#handoff`, custom) → what Explain this PR, Review and Choose evidence each produce
// (`#explain-evidence`, custom) → your own Actions run on many entries (`#custom-actions`, custom; triage Action fields:
// prompt invocation, launch profile, appliesTo, delivery) → bulk backlog triage (`#bulk`, custom) → merge readiness with a failed check reproduced locally
// (`#merge-readiness`, custom; plans forge-ci-and-pr-loop 06 and 08) → error to fix PR in five beats (`#error-to-fix`, walk) → three alternating
// spotlights (Tasks, confirmed writes, security findings) → a five-tab showcase (`#more`) → fourteen link-out tiles → a
// four-row ledger → ten FAQ → dusk. Custom section styles are scoped in /features/issues (.ho, .bk).
//
// Off the page until the Forge program verifies them: CI operations, deployment approvals and releases. Merge readiness and
// local `act` runs have their own block (`#merge-readiness`); PR watch (`#pr-watch`, custom) is shown as a Happier feature (owner final-state rule, 12-02)
// (docs code/pull-requests "PR watch integration"; triage prWatch/prGlance strings).
// Antigravity replaces Gemini CLI everywhere. No `contrast` strip.
//
// Truth sources: built-in Actions from packages/plugins/triage/src/settings/actions.ts (Ask: reference_only + compose; Fix:
// repository + compose; Review: pull_request + reviewStart; Explain this PR in chat: reference_only + send; Investigate:
// errorIssue/other, reference_only + send) and "Orchestrate this" (appliesTo issue, ui/detail/region.tsx); bulk strings
// from ui/list/BulkActionBar.tsx (One session for all · A session each · Attach to New Session, Preparing…, Starting
// {started} of {total}…, Try again, "None of your configured actions can run on the entries you selected.", the outcome-
// unknown sentence); Sentry confirmations from packages/plugins/sentry/src/accountActions.ts; webhook verifiers from the
// scm-github/gitlab/bitbucket manifests; CLI ids from the bundled Action CLI help (tasks.internal.create,
// happier.triage entries/list-v1).
// Frames: R11's own 2× exports in media/issues (2880×1800 desk, 780×1688 phone) of LAB:prs-and-issues c7-merged, c8-alert
// and t1-tasks, re-rendered with Antigravity in place of Gemini, no `leeroy`, no purple avatar or `new` badge; the two
// Sentry confirmation sheets carry the source's own confirmation text.
import { theme } from '../engines/runtime.ts';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { paintMarks } from '../engines/marks-r11.js';
import { AGENTS } from '../shared/triageActions.js';
import { customActionsHTML, mountCustomActions } from '../engines/custom-actions.js';
import { reserveHTML } from '../engines/reserve.js';

const DESK = [2880, 1800];
const PHONE = [780, 1688];
const LIST = { r11: 'issues/list', size: DESK };
const DETAIL = { r11: 'issues/detail-error', size: DESK };
const ACTIVITY = { r11: 'issues/activity-error', size: DESK };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => { const size = +c.dataset.size; paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 }); });
const paint = (root) => { paintMarks(root, theme()); paintIcons(root); };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';
const CHEV = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const WARN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.8 19.5h18.4L12 3.5z"/><path d="M12 10v4.2M12 17.2v.1"/></svg>';
const SEND = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M12 5l7 7-7 7"/></svg>';
/** Watch a section; `on(visible)` runs on each change. */
const watch = (el, on) => new IntersectionObserver(([e]) => on(e.isIntersecting), { threshold: 0.3 }).observe(el);
/** A local "more" link-out for an extras tile (agents.js pattern). */
const more = (href, title, text, icon) => ({ icon, href, title, text });

/* ── #handoff · the PRs & Issues window as the app draws it (lab prs-and-issues c7/c8 and triage plugin ui/list/rows,
   header/entryActionControls, detail/sessionCompanion): the list sorted by who acts next with each row's "why it's here",
   the selected entry's header with its one primary (a split button whose menu lists every Action offered on this entry,
   each saying what it does, and the agent it runs with) beside Ask, the Overview tab, and the entry's linked Session
   opening beside it with the evidence attached, working in place. Drafts wait for Send, Investigate and Explain send at
   once, Review prepares the PR head, Orchestrate this waits for Approve. */
const WS = { reference_only: 'Reference only · no checkout', repository: 'Repository', pull_request: 'PR worktree at head' };
const ACTIONS = {
  ask: { label: 'Ask', does: 'Drafts a question · no checkout', applies: ['pr', 'issue', 'error', 'security'], ws: 'reference_only', out: 'draft' },
  fix: { label: 'Fix', does: 'Drafts a fix · works in the repo', applies: ['pr', 'issue', 'error', 'security'], ws: 'repository', out: 'draft' },
  investigate: { label: 'Investigate', does: 'Sends now · finds the cause', applies: ['error', 'security'], ws: 'reference_only', out: 'sent', why: 'Investigate works on errors and other findings' },
  review: { label: 'Review', does: 'Checks out the PR head · read-only', applies: ['pr'], ws: 'pull_request', out: 'review', why: 'Review needs a pull request' },
  explain: { label: 'Explain this PR', does: 'Sends now · answers in chat', applies: ['pr'], ws: 'reference_only', out: 'sent', why: 'Explain this PR needs a pull request' },
  orchestrate: { label: 'Orchestrate this', does: 'Plans it · splits it across agents', applies: ['issue'], ws: 'repository', out: 'plan', why: 'Orchestrate this needs an issue' },
};
const ENTRIES = {
  pr: {
    tab: 'Pull request', kind: 'pull request', mark: 'github', title: 'Retry idempotent payment intents on 409 conflicts', where: 'tidewater/payments-api #2481', why: 'Review requested', tone: 'need', repo: 'payments-api',
    evidence: ['Diff +214 −37 in 9 files', 'mara/payment-retry → main', 'Checks passed', 'Description and 3 comments'],
    prompts: { ask: 'What could still double-charge a customer in #2481?', fix: 'Fix the open review comment on #2481: keep the original idempotency key on retry.' },
    steps: ['Read the diff · 9 files', 'Read src/stripe/retryPolicy.ts', 'Read 3 review comments'],
    replies: {
      explain: 'Stripe returns 409 when two confirms race on one payment intent. #2481 retries the confirm once with the original key and treats a matching succeeded intent as success. The change sits in three files; the rest are tests.',
      ask: 'One path still could: the legacy checkout route calls confirm directly and skips the retry policy. It is outside this diff, so the PR is safe on its own.',
      fix: 'The retry now reuses the original idempotency key, with a test that races two confirms. Ready for you to look at.',
    },
    plan: [],
  },
  issue: {
    tab: 'Issue', kind: 'issue', mark: 'github', title: 'Checkout button stays disabled after Apple Pay is cancelled', where: 'tidewater/checkout-web #903', why: 'Assigned to you', tone: 'need', repo: 'checkout-web',
    evidence: ['Report and 4 comments', 'Labels bug, payments, p1', 'Repo checkout-web', 'Branch main'],
    prompts: { ask: 'Which code path re-enables the checkout button after a wallet sheet closes?', fix: 'Fix #903: re-enable checkout when the Apple Pay sheet is cancelled, with a test.' },
    steps: ['Read #903 and 4 comments', 'Search “wallet sheet” · 6 matches', 'Read src/pay/ApplePayButton.tsx'],
    replies: {
      ask: 'onWalletSheetClose re-enables it, but a cancel arrives as onCancel, which only clears the spinner. That is why the button stays disabled.',
      fix: 'onCancel now restores the button too, with an e2e test for the Apple Pay cancel. Touch ID cancel shares the handler, so it is covered.',
    },
    plan: ['Reproduce the cancel path in Safari and iOS WebKit', 'Restore the button state in the wallet sheet handler', 'Cover Apple Pay and Touch ID cancel in e2e'],
  },
  error: {
    tab: 'Error', kind: 'error', mark: 'sentry', title: 'TypeError: Cannot read properties of undefined (reading ‘currency’)', where: 'checkout-web · CHECKOUT-WEB-4F2', why: 'Escalating', tone: 'bad', repo: 'checkout-web',
    evidence: ['Stack trace CartSummary.tsx:88', '1.2k events · 318 users', 'Release 4.12.0', 'Repo checkout-web'],
    prompts: { ask: 'Is CHECKOUT-WEB-4F2 limited to carts restored from the v1 cache?', fix: 'Fix CHECKOUT-WEB-4F2: formatTotal must not read currency from undefined.' },
    steps: ['Read the stack trace · CartSummary.tsx:88', 'Read src/cart/restoreCart.ts', 'Search “pricing.currency” · 9 matches'],
    replies: {
      investigate: 'Most likely cause: carts restored from the v1 cache have no pricing.currency, so formatTotal reads it from undefined. It started in 4.12.0. Smallest fix: default the currency when a v1 cart is restored. I will ask before changing anything.',
      ask: 'Yes. Every sampled event restores a v1 cart; carts created on 4.12.0 never hit this frame.',
      fix: 'restoreCart now defaults the currency for v1 carts, with a test that restores a v1 cart. The fix is ready for a PR.',
    },
    plan: [],
  },
  security: {
    tab: 'Security finding', kind: 'security finding', mark: 'github', title: 'path-to-regexp outputs backtracking regular expressions', where: 'tidewater/checkout-web · Dependabot alert #87', why: 'High severity', tone: 'bad', repo: 'checkout-web',
    evidence: ['Package path-to-regexp < 0.1.10', 'Manifest apps/web/package-lock.json', 'Transitive · runtime', 'Advisory quoted as evidence'],
    prompts: { ask: 'Does any route in checkout-web build a pattern from user input?', fix: 'Fix Dependabot alert #87: move path-to-regexp to 0.1.10 or later and run the routing tests.' },
    steps: ['Read apps/web/package-lock.json', 'Trace express → path-to-regexp', 'Search route patterns · 12 matches'],
    replies: {
      investigate: 'path-to-regexp arrives through express 4.19 and is used at runtime. Only the admin CLI builds routes from these patterns and it never takes user input, so exposure looks low. Smallest fix: update express so the lockfile resolves 0.1.10.',
      ask: 'No. Every route pattern is a literal. Only the admin CLI builds routes from a config file, never from user input.',
      fix: 'express is updated, so the lockfile resolves path-to-regexp 0.1.12. The routing tests pass.',
    },
    plan: [],
  },
};
const HO_ORDER = ['error', 'pr', 'issue', 'security'];
const HO_PLAY = { pr: ['explain', 'review'], issue: ['orchestrate', 'fix'], error: ['investigate', 'fix'], security: ['investigate', 'ask'] };

const HO_SV = (d) => `<svg class="rp-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const HO_I = {
  pr: HO_SV('<circle cx="6.5" cy="5.5" r="2"/><circle cx="6.5" cy="18.5" r="2"/><circle cx="17.5" cy="18.5" r="2"/><path d="M6.5 7.5v9M17.5 16.5V9.5a3 3 0 0 0-3-3H11M13 4l-2 2.5L13 9"/>'),
  issue: HO_SV('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>'),
  error: HO_SV('<path d="M8.5 8.5V7a3.5 3.5 0 0 1 7 0v1.5"/><rect x="7" y="8.5" width="10" height="11" rx="5"/><path d="M12 12v7.5M3.5 13H7M17 13h3.5M4.5 8.5 7 10M19.5 8.5 17 10M4.5 18.5 7.2 17M19.5 18.5l-2.7-1.5"/>'),
  security: HO_SV('<path d="M12 3.5 19 6v5.5c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
  read: HO_SV('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  search: HO_SV('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  edit: HO_SV('<path d="M4.5 19.5l1-4L15.8 5.2a2 2 0 0 1 2.9 0l.1.1a2 2 0 0 1 0 2.9L8.5 18.5z"/>'),
  run: HO_SV('<path d="M5 7l5 5-5 5M12.5 17.5h6.5"/>'),
  tools: HO_SV('<path d="M12 3.5 21 8l-9 4.5L3 8z"/><path d="M3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5"/>'),
  spark: HO_SV('<path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M6 6l2.6 2.6M15.4 15.4 18 18M18 6l-2.6 2.6M8.6 15.4 6 18"/>'),
  pin: HO_SV('<path d="M9.5 3.5h5l-.8 5.2 3.3 3.3v1.5H7V12l3.3-3.3zM12 13.5v7"/>'),
  open: HO_SV('<path d="M13.5 4.5h6v6M19.5 4.5 11 13M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10"/>'),
  close: HO_SV('<path d="M6 6l12 12M18 6 6 18"/>'),
  plus: HO_SV('<path d="M12 5v14M5 12h14"/>'),
  shield: HO_SV('<path d="M12 3.5 19 6v5.5c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6z"/>'),
  up: HO_SV('<path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/>'),
  chev: HO_SV('<path d="M7 10l5 5 5-5"/>'),
  list: HO_SV('<path d="M10.5 6.5h9M10.5 12h9M10.5 17.5h9M4.5 6.5h1M4.5 12h1M4.5 17.5h1"/>'),
  chat: HO_SV('<path d="M5.2 5h13.6c.7 0 1.2.5 1.2 1.2v9.3c0 .7-.5 1.2-1.2 1.2H9.5L5 20.2V6.2C5 5.5 5.5 5 6.2 5z"/>'),
};
const HO_META = {
  error: { short: 'CHECKOUT-WEB-4F2', crumb: ['sentry', 'Sentry · checkout-web', 'CHECKOUT-WEB-4F2'], sub: 'CartSummary.tsx in formatTotal', age: '2h', who: '', primary: 'investigate', tabs: [['Overview'], ['Activity'], ['Files', 2], ['Checks', 6], ['Session']] },
  pr: { short: '#2481', crumb: ['github', 'GitHub · tidewater/payments-api', '#2481'], sub: 'mara/payment-retry → main · +214 −37', age: '18m', who: 'Mara Okafor', primary: 'review', tabs: [['Overview'], ['Activity'], ['Files', 9], ['Checks', 6], ['Session']] },
  issue: { short: '#903', crumb: ['github', 'GitHub · tidewater/checkout-web', '#903'], sub: 'bug · payments · p1', age: '3h', who: 'Priya Raman', primary: 'fix', tabs: [['Overview'], ['Activity', 4], ['Session']] },
  security: { short: 'alert #87', crumb: ['github', 'Dependabot · checkout-web', 'Alert #87'], sub: 'path-to-regexp < 0.1.10 · runtime', age: '1d', who: '', primary: 'investigate', tabs: [['Overview'], ['Activity'], ['Session']] },
};
const HO_SPARK = '<svg class="tr-spark" viewBox="0 0 160 44" preserveAspectRatio="none" aria-hidden="true"><path d="M0 40 L20 39 L40 40 L60 38 L80 36 L95 31 L110 26 L125 18 L140 14 L150 9 L160 6 L160 44 L0 44 Z" fill="currentColor" opacity=".16"/><path d="M0 40 L20 39 L40 40 L60 38 L80 36 L95 31 L110 26 L125 18 L140 14 L150 9 L160 6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const HO_OVERVIEW = {
  error: () => `<section class="tr-sec"><p class="tr-sec__h"><i>1</i><b>What happened</b><small>first seen 2h ago</small></p><div class="tr-trace"><p><em>TypeError</em>: Cannot read properties of undefined (reading 'currency')</p><p>at formatTotal · src/cart/CartSummary.tsx:88</p></div></section>
    <section class="tr-sec"><p class="tr-sec__h"><i>2</i><b>Spread</b><small>last 24 h</small></p><div class="tr-stats"><p><b>1.2k</b><small>Events, 24h</small></p><p><b>318</b><small>Users affected</small></p><p><b>4.12.0</b><small>First seen in</small></p>${HO_SPARK}</div></section>`,
  pr: () => `<section class="tr-sec"><p class="tr-sec__h"><i>1</i><b>What changed</b><small>9 files · +214 −37</small></p><ul class="tr-files">${[['src/stripe/retryPolicy.ts', '+48 −4'], ['src/stripe/confirmIntent.ts', '+31 −12'], ['src/api/checkout.ts', '+14 −9'], ['6 more, including tests', '']].map(([f, d]) => `<li><code>${f}</code><small>${d}</small></li>`).join('')}</ul></section>
    <section class="tr-sec"><p class="tr-sec__h"><i>2</i><b>Checks</b><small>on 4c1e9a2</small></p><p class="tr-ok">${CHECK}<span>All 6 passed</span></p></section>`,
  issue: () => `<section class="tr-sec"><p class="tr-sec__h"><i>1</i><b>Report</b><small>Priya Raman · 3h ago</small></p><p class="tr-quote">After cancelling the Apple Pay sheet, the checkout button stays disabled until the page reloads. Safari 18 and iOS 18.1. Touch ID cancel does the same on desktop.</p><p class="tr-labels"><span>bug</span><span>payments</span><span>p1</span></p></section>
    <section class="tr-sec"><p class="tr-sec__h"><i>2</i><b>Latest comment</b><small>4 comments</small></p><p class="tr-quote">Reproduced on staging. Reloading is the only way out; customers abandon the cart.</p></section>`,
  security: () => `<section class="tr-sec"><p class="tr-sec__h"><i>1</i><b>Advisory</b><small>High · quoted as evidence</small></p><p class="tr-quote">path-to-regexp before 0.1.10 can build backtracking regular expressions from some route patterns.</p></section>
    <section class="tr-sec"><p class="tr-sec__h"><i>2</i><b>Where it comes from</b><small>apps/web/package-lock.json</small></p><p class="tr-chain"><code>checkout-web</code><span>→</span><code>express 4.19</code><span>→</span><code>path-to-regexp 0.1.7</code></p></section>`,
};
const HO_SESS_TITLE = { ask: 'Ask about', fix: 'Fix', investigate: 'Investigate', review: 'Review', explain: 'Explain', orchestrate: 'Orchestrate' };
const toolRow = (s) => { const [v, ...rest] = s.split(' '); const ic = /^Search/.test(s) ? 'search' : /^Edit/.test(s) ? 'edit' : /^Run|^Worktree|reviewing/.test(s) ? 'run' : 'read'; return [HO_I[ic], v, rest.join(' ')]; };
/* What setEntry and header draw for an entry, shared by the server HTML (the first state: the error entry, no session yet,
   Claude Code) and the mount, so the window has its final height before the script arrives. */
const hoShort = (n) => n.split(' ')[0];
const hoCrumb = (k) => { const m = HO_META[k]; return `${dotMark(m.crumb[0], 13)}<span>${esc(m.crumb[1])}</span><i aria-hidden="true">›</i><span>${esc(m.crumb[2])}</span>`; };
const hoTabs = (k) => HO_META[k].tabs.map(([t, n], i) => `<span class="tr-tab"${i === 0 ? ' data-on' : ''}>${t}${n ? ` <small>${n}</small>` : ''}</span>`).join('');
const hoActs = (k) => Object.entries(ACTIONS).filter(([, a]) => a.applies.includes(k)).map(([id, a]) => `<button type="button" role="menuitem" data-ho-act="${id}"><span><b>${esc(a.label)}</b><small>${esc(a.does)}</small></span></button>`).join('');
const hoWhyNot = (k) => { const no = Object.entries(ACTIONS).filter(([, a]) => !a.applies.includes(k)); return no.length ? `Not offered here: ${no.map(([, a]) => a.label).join(', ')}` : ''; };
const hoGoLabel = (k) => `${HO_I.spark}${esc(ACTIONS[HO_META[k].primary].label)}`;
const hoGoWith = (agent) => `with ${hoShort(AGENTS[agent])}`;
const hoCAgent = (agent) => `${dotMark(agent, 13)}<span>${esc(hoShort(AGENTS[agent]))}</span>`;
const hoIdleFeed = (k) => `<div class="tr-idle"><p><b>No session yet</b></p><p>Press ${esc(ACTIONS[HO_META[k].primary].label)} or Ask. A session opens here with this ${esc(ENTRIES[k].kind)}’s evidence attached, and you watch it work.</p></div>`;
const hoEntrySays = (k) => `${ENTRIES[k].tab}: ${ACTIONS[HO_META[k].primary].label} is the primary here. The menu beside it lists every Action offered on this ${ENTRIES[k].kind}.`;
const hoAttach = (k) => { const e = ENTRIES[k]; return `<span class="tr-att">${dotMark(e.mark, 12)}${esc(e.where)}</span>${e.evidence.slice(0, 3).map((t) => `<span class="tr-att">${CHECK}${esc(t)}</span>`).join('')}`; };
const hoDraft = (k, id) => `<div class="tr-comp__att">${hoAttach(k)}</div><p>${esc(ENTRIES[k].prompts[id])}</p>`;
// The composer keeps the height of its fullest draft, and on a narrow phone the primary Action and Ask row keeps the height
// of the widest pair the walkthrough plays (engines/reserve.js), so neither drafting nor changing entry moves the window.
// Picking another agent yourself can still change the row, like any other choice you make.
const hoCompGhosts = () => reserveHTML(Object.keys(ENTRIES).flatMap((k) => Object.keys(ENTRIES[k].prompts || {}).map((id) => `<div class="tr-comp__in">${hoDraft(k, id)}</div>`)), 'div');
const hoGoGhosts = (agent) => reserveHTML([...new Set(HO_ORDER.map((k) => ACTIONS[HO_META[k].primary].label))].map((label) =>
  `<span class="rp-menu tr-split"><span class="tr-split__go"><span>${HO_I.spark}${esc(label)}</span><small>with ${esc(hoShort(AGENTS[agent]))}</small></span><span class="tr-split__more">${HO_I.chev}</span></span><span class="rp-btn tr-ask">Ask</span>`), 'div');

const handoffHTML = () => `<div class="ho rp" data-ho data-entry="error" data-agent="claude">
    <div class="ho__top" data-quiet><p class="ho__hint">Pick an entry, then press its Action. The agent’s session opens beside it with the evidence attached.</p><button type="button" class="ed-bars__replay" data-ho-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate ho__stage" data-palette="sand" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rp-win tr-win" aria-label="PRs &amp; Issues with an agent session working beside the selected entry">
        <div class="rp-tb"><span class="rp-tb__lights" aria-hidden="true"><i></i><i></i><i></i></span><span class="rp-tb__tab" data-on>${HO_I.list}PRs &amp; Issues</span><span class="rp-tb__tab" data-ho-tab hidden>${HO_I.chat}<span data-ho-tabt></span></span></div>
        <div class="tr-body">
          <aside class="tr-list" aria-label="Entries">
            <p class="tr-list__h"><b>Needs you</b><small>4</small><span>You act next</span></p>
            <div role="radiogroup" aria-label="Entries">${HO_ORDER.map((k) => { const e = ENTRIES[k], m = HO_META[k]; return `<button type="button" role="radio" class="tr-row" aria-checked="${k === 'error'}" data-ho-entry="${k}"><span class="tr-row__k">${HO_I[k]}</span><span class="tr-row__t"><b>${esc(e.title)}</b><time>${m.age}</time></span><span class="tr-row__w">${dotMark(e.mark, 12)}<span>${esc(e.where.split(' · ')[0])}${m.who ? ` · ${esc(m.who)}` : ''}</span></span><em class="tr-why" data-tone="${e.tone}">${esc(e.why)}</em></button>`; }).join('')}</div>
            <p class="tr-list__h tr-list__h--q"><b>With an agent</b><small data-ho-withn>0</small></p>
          </aside>
          <section class="tr-detail" aria-label="Selected entry">
            <p class="tr-crumb"><span data-ho-crumb>${hoCrumb('error')}</span><span class="tr-crumb__ic" aria-hidden="true">${HO_I.pin}${HO_I.open}${HO_I.close}</span></p>
            <h4 class="tr-title" data-ho-title>${esc(ENTRIES.error.title)}</h4>
            <p class="tr-sub" data-ho-sub>${esc(HO_META.error.sub)}</p>
            <div class="tr-acts">
              <div class="tr-acts__go ed-reserve"><div class="tr-acts__row"><div class="rp-menu tr-split"><button type="button" class="tr-split__go" data-ho-go><span data-ho-gol>${hoGoLabel('error')}</span><small data-ho-gow>${hoGoWith('claude')}</small></button><button type="button" class="tr-split__more" data-ho-more aria-haspopup="menu" aria-expanded="false" aria-label="More actions">${HO_I.chev}</button>
                <div class="rp-pop tr-pop" role="menu" data-ho-pop hidden><p class="tr-pop__h">Actions on this <span data-ho-kind>${esc(ENTRIES.error.kind)}</span></p><div data-ho-acts>${hoActs('error')}</div><p class="tr-pop__no" data-ho-whynot>${esc(hoWhyNot('error'))}</p><p class="tr-pop__h">Runs with</p><div class="tr-pop__agents">${Object.entries(AGENTS).map(([id, n]) => `<button type="button" role="menuitemradio" aria-checked="${id === 'claude'}" data-ho-agent="${id}">${dotMark(id, 14)}<span>${esc(n)}</span></button>`).join('')}</div></div></div>
              <button type="button" class="rp-btn tr-ask" data-ho-ask>Ask</button></div>${hoGoGhosts('claude')}</div>
              <em class="tr-why tr-why--lg" data-ho-why data-tone="${ENTRIES.error.tone}">${esc(ENTRIES.error.why)}</em>
            </div>
            <nav class="tr-tabs" aria-label="Entry sections" data-ho-tabs>${hoTabs('error')}</nav>
            <div class="tr-over" data-ho-over>${HO_OVERVIEW.error()}</div>
          </section>
          <section class="tr-sess" aria-label="Agent session" data-ho-sess data-s="idle">
            <header class="tr-sess__h"><span class="tr-sess__mk" data-ho-sm>${dotMark('claude', 18)}</span><span class="tr-sess__t"><b data-ho-sname>No session yet</b><small data-ho-sws>Opens here when you press an Action</small></span><em class="tr-state" data-ho-state></em></header>
            <div class="tr-feed" data-ho-feed aria-live="polite">${hoIdleFeed('error')}</div>
            <div class="tr-comp" data-ho-comp><div class="tr-comp__in ed-reserve" data-ho-compbox><div class="tr-comp__in" data-ho-compin><span class="tr-comp__ph">Message the session…</span></div>${hoCompGhosts()}</div><div class="tr-comp__bar"><span class="tr-comp__plus">${HO_I.plus}</span><span class="tr-comp__agent" data-ho-cagent>${hoCAgent('claude')}</span><span class="tr-comp__plus">${HO_I.shield}</span><button type="button" class="tr-comp__send" data-ho-send disabled aria-label="Send">${HO_I.up}</button></div></div>
          </section>
        </div>
      </figure>
    </div>
    <div class="ho__foot" data-quiet><p class="ho__status" aria-live="polite" data-ho-status>${esc(hoEntrySays('error'))}</p></div>
  </div>`;

function mountHandoff(sec) {
  const root = sec.querySelector('[data-ho]');
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  let entry = 'error', act = null, agent = 'claude', timers = [], auto = 0, autoplay = true, visible = false, playStep = 0, draft = false;
  const started = new Set();
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const status = (t) => { $('[data-ho-status]').textContent = t; };
  const feed = $('[data-ho-feed]');
  const who = () => AGENTS[agent];
  const STATE = { idle: '', open: 'Opening', draft: 'Draft · not sent', work: 'Working', ready: 'Waiting for you', done: 'Answered' };
  const state = (s, text) => { const el = $('[data-ho-state]'); $('[data-ho-sess]').dataset.s = s; el.dataset.s = s; el.textContent = text || STATE[s]; };
  const append = (html) => { const d = document.createElement('div'); d.innerHTML = html; const n = d.firstElementChild; feed.append(n); paint(n); feed.scrollTop = feed.scrollHeight; return n; };
  const closePop = () => { $('[data-ho-pop]').hidden = true; $('[data-ho-more]').setAttribute('aria-expanded', 'false'); };

  const header = () => {
    const a = act && ACTIONS[act], e = ENTRIES[entry], m = HO_META[entry];
    $('[data-ho-sm]').innerHTML = dotMark(agent, 18);
    $('[data-ho-sname]').textContent = a ? `${HO_SESS_TITLE[act]} ${m.short}` : 'No session yet';
    $('[data-ho-sws]').textContent = a ? `${e.repo} · build-vps · ${a.ws === 'repository' ? 'Repository' : WS[a.ws].split(' · ')[0]}` : 'Opens here when you press an Action';
    $('[data-ho-cagent]').innerHTML = hoCAgent(agent);
    const tab = $('[data-ho-tab]'); tab.hidden = !a; $('[data-ho-tabt]').textContent = a ? `${HO_SESS_TITLE[act]} ${m.short}` : '';
    paint($('[data-ho-sm]')); paint($('[data-ho-cagent]'));
  };
  const renderActs = () => {
    $('[data-ho-acts]').innerHTML = hoActs(entry);
    $('[data-ho-kind]').textContent = ENTRIES[entry].kind;
    $('[data-ho-whynot]').textContent = hoWhyNot(entry);
    $('[data-ho-gol]').innerHTML = hoGoLabel(entry);
    $('[data-ho-gow]').textContent = hoGoWith(agent);
    $$('[data-ho-agent]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.hoAgent === agent)));
    paint($('[data-ho-pop]'));
  };
  const setEntry = (k) => {
    entry = k; act = null; draft = false; clear(); closePop(); root.dataset.entry = k;
    const e = ENTRIES[k], m = HO_META[k];
    $$('[data-ho-entry]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.hoEntry === k)));
    $('[data-ho-crumb]').innerHTML = hoCrumb(k);
    $('[data-ho-title]').textContent = e.title; $('[data-ho-sub]').textContent = m.sub;
    const why = $('[data-ho-why]'); why.textContent = e.why; why.dataset.tone = e.tone;
    $('[data-ho-tabs]').innerHTML = hoTabs(k);
    $('[data-ho-over]').innerHTML = HO_OVERVIEW[k]();
    renderActs(); header(); state('idle');
    feed.innerHTML = hoIdleFeed(k);
    $('[data-ho-compin]').innerHTML = '<span class="tr-comp__ph">Message the session…</span>'; $('[data-ho-send]').disabled = true;
    status(hoEntrySays(k));
    paint(root);
  };
  const youMsg = (text) => `<div class="tr-you rp-in"><div class="tr-you__att">${hoAttach(entry)}</div><p>${esc(text)}</p></div>`;
  /** Tool calls stream in, each one finishing as the next starts, then the agent's answer lands under them. */
  const work = (steps, reply, doneState, after) => {
    state('work');
    const grp = append(`<div class="tr-tools rp-in"><p class="tr-tools__h">${HO_I.tools}<span>Tool calls · <i data-n>0</i></span></p><ul></ul></div>`);
    const list = grp.querySelector('ul');
    steps.forEach((s, i) => later(450 + i * 620, () => {
      list.querySelectorAll('li[data-run]').forEach((li) => li.removeAttribute('data-run'));
      const [ic, v, arg] = toolRow(s);
      const li = document.createElement('li'); li.dataset.run = ''; li.innerHTML = `${ic}<b>${esc(v)}</b><span>${esc(arg)}</span><i class="rp-spin" aria-hidden="true"></i>`; list.append(li);
      grp.querySelector('[data-n]').textContent = i + 1; feed.scrollTop = feed.scrollHeight;
    }));
    later(450 + steps.length * 620 + 300, () => {
      list.querySelectorAll('li[data-run]').forEach((li) => li.removeAttribute('data-run'));
      append(`<div class="tr-reply rp-in"><p>${esc(reply)}</p></div>`);
      if (after) append(after);
      state(doneState[0], doneState[1]); status(doneState[2]);
      started.add(entry); $('[data-ho-withn]').textContent = started.size;
    });
  };
  /** Send a draft, start a prepared review or approve a plan. */
  const confirm = () => {
    const a = ACTIONS[act], e = ENTRIES[entry];
    if (a.out === 'draft') {
      draft = false; $('[data-ho-send]').disabled = true;
      const text = e.prompts[act];
      $('[data-ho-compin]').innerHTML = '<span class="tr-comp__ph">Message the session…</span>';
      append(youMsg(text));
      work([...e.steps, ...(act === 'fix' ? ['Edit 2 files', 'Run the tests · passed'] : [])], e.replies[act], ['done', act === 'fix' ? 'Ready for your review' : 'Answered', `${who()} answered in the session beside the ${e.kind}. The ${e.kind} and the session link to each other.`],
        act === 'fix' ? `<p class="tr-next rp-in"><a href="/features/reviews#decide-fix">Review these changes →</a></p>` : '');
      return;
    }
    feed.querySelector('[data-ho-confirm]')?.replaceWith(Object.assign(document.createElement('span'), { className: 'tr-okline', innerHTML: `${CHECK}${a.out === 'review' ? 'Review started' : 'Plan approved'}` }));
    if (a.out === 'review') {
      work(['Worktree ready at the PR head · 4c1e9a2', `${who()} reviewing · read-only`, 'CodeRabbit reviewing'], '2 findings so far, 1 verified blocker. Nothing is posted to the PR until you publish.', ['done', 'Review running', 'Review started on the exact head. Findings land in Reviews as they arrive.'], '<p class="tr-next rp-in"><a href="/features/reviews#decide-fix">Open the Review →</a></p>');
    } else {
      work(e.plan.map((t, i) => `Worker ${i + 1} · ${t}`), 'Approved. Each worker runs in its own worktree; their results come back to this plan for you to review together.', ['done', '3 workers running', 'Approved: the Coordinator started each worker in its own worktree.'], '<p class="tr-next rp-in"><a href="/features/workflows">How multi-agent runs work →</a></p>');
    }
  };
  const press = (id) => {
    const a = ACTIONS[id], e = ENTRIES[entry];
    act = id; clear(); closePop(); draft = false;
    header(); state('open'); feed.innerHTML = '';
    status(`${a.label}: attaching ${e.evidence.length + 1} pieces of evidence…`);
    later(700, () => {
      if (a.out === 'draft') {
        feed.innerHTML = `<div class="tr-idle"><p><b>Draft ready below</b></p><p>Nothing is sent until you press Send. Edit it first if you like.</p></div>`;
        $('[data-ho-compin]').innerHTML = hoDraft(entry, id); paint($('[data-ho-compin]'));
        $('[data-ho-send]').disabled = false; draft = true;
        state('draft'); status(`${a.label} drafted in the session’s composer with the evidence attached. Press Send when it reads right.`);
        if (autoplay && !reduced()) later(1900, confirm);
      } else if (a.out === 'sent') {
        append(youMsg(`${a.label} · ${e.where}`));
        work(e.steps, e.replies[id], ['done', 'Answered', `${a.label} sent right away. ${who()} answered in a new session; nothing changed in your repo.`]);
      } else if (a.out === 'review') {
        append(`<div class="tr-card rp-in"><p class="tr-card__h">Review the exact head · <code>4c1e9a2</code></p><ul>${[[agent, `${who()}`, 'read-only'], ['coderabbit', 'CodeRabbit', 'engine']].map(([m, n, s]) => `<li>${dotMark(m, 14)}<b>${esc(n)}</b><small>${s}</small></li>`).join('')}</ul><div class="tr-card__row"><small>Its own worktree at the pull request’s head.</small><button type="button" class="rp-primary" data-ho-confirm>Start review</button></div></div>`);
        state('ready'); status('Review prepares a worktree at the pull request’s exact head; the reviewers are set, then you start.');
        if (autoplay && !reduced()) later(1900, confirm);
      } else {
        append(`<div class="tr-card rp-in"><p class="tr-card__h">Coordinator plan · ${esc(who())} leads</p><ol>${e.plan.map((t) => `<li>${esc(t)}</li>`).join('')}</ol><div class="tr-card__row"><small>Nothing runs until you approve.</small><button type="button" class="rp-primary" data-ho-confirm>Approve and start</button></div></div>`);
        state('ready', 'Plan ready'); status('Orchestrate this planned the issue. Approve to split it across agents.');
        if (autoplay && !reduced()) later(2100, confirm);
      }
    });
  };
  const stopAuto = () => { autoplay = false; clearTimeout(auto); };
  const tick = () => {
    clearTimeout(auto);
    if (!autoplay || !visible || reduced()) return;
    auto = setTimeout(() => {
      const seq = HO_PLAY[entry];
      if (playStep < seq.length) { press(seq[playStep++]); tick(); return; }
      playStep = 0; setEntry(HO_ORDER[(HO_ORDER.indexOf(entry) + 1) % HO_ORDER.length]); tick();
    }, playStep === 0 ? 1400 : 7800);
  };

  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const en = t.closest('[data-ho-entry]'), ac = t.closest('[data-ho-act]'), ag = t.closest('[data-ho-agent]'), go = t.closest('[data-ho-go]'), more = t.closest('[data-ho-more]'), ask = t.closest('[data-ho-ask]'), sd = t.closest('[data-ho-send]'), cf = t.closest('[data-ho-confirm]');
    if (en || ac || ag || go || more || ask || sd || cf) stopAuto();
    if (!t.closest('.tr-split')) closePop();
    if (en) { setEntry(en.dataset.hoEntry); return; }
    if (more) { const p = $('[data-ho-pop]'); p.hidden = !p.hidden; more.setAttribute('aria-expanded', String(!p.hidden)); if (!p.hidden) status(`Every Action offered on this ${ENTRIES[entry].kind}, each saying what it does. Your own Actions appear here too.`); return; }
    if (ac) { press(ac.dataset.hoAct); return; }
    if (go) { press(HO_META[entry].primary); return; }
    if (ask) { press('ask'); return; }
    if (ag) {
      agent = ag.dataset.hoAgent; root.dataset.agent = agent; renderActs(); header();
      status(`${who()} runs this entry’s Actions, from your launch profile.`); return;
    }
    if (sd && draft) { clear(); confirm(); return; }
    if (cf) { clear(); confirm(); }
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { closePop(); return; }
    const g = ev.target.closest('[role="radiogroup"]'); if (!g) return;
    const d = { ArrowDown: 1, ArrowUp: -1 }[ev.key]; if (!d) return;
    ev.preventDefault(); const bs = [...g.querySelectorAll('[role="radio"]')], i = bs.indexOf(ev.target.closest('[role="radio"]'));
    const n = bs[(i + d + bs.length) % bs.length]; n.focus(); n.click();
  });
  $('[data-ho-replay]').addEventListener('click', () => { autoplay = true; playStep = 0; started.clear(); $('[data-ho-withn]').textContent = 0; setEntry('error'); tick(); });
  setEntry('error');
  if (reduced()) { autoplay = false; press('investigate'); }
  watch(sec, (v) => { visible = v; if (v) tick(); else clearTimeout(auto); });
}

/* ── #explain-evidence · what three presses actually produce, on the app's own surfaces. Left: the entry as PRs & Issues
   draws it, with the Action where it lives (the split button) or, for an error, the occurrence and fields you hand off.
   Right: the concrete result. Explain this PR answers in a session with no checkout; Review checks out the exact head
   read-only and the Review card lands in the session (the real capture); Choose evidence shows exactly the draft the agent
   receives, user details left out until you confirm showing them for this send. */
const EX_MODES = [['explain', 'Explain this PR'], ['review', 'Review this PR'], ['evidence', 'Choose evidence']];
const EX_FACTS = {
  explain: ['Reads the diff, description and comments', 'No checkout: nothing touches your Machine’s files', 'Sends at once; the answer lands in a new session'],
  review: ['Checks out the PR’s exact head in its own worktree', 'Reviewers run read-only; findings wait for your decision', 'Nothing is posted to the PR until you publish'],
};
const EX_OCC = [['latest', 'Latest', '2 min ago · iOS Safari'], ['o3', 'Occurrence 3 of 1.2k', 'Restored v1 cart · 4.12.0'], ['first', 'First seen', '2 h ago · release 4.12.0']];
/* What "Add selected occurrence to message" attaches (packages/plugins/triage definition.ts, insert confirmation): a fixed set,
   never user fields, frame locals or raw request data. "Show event user details" reveals them on your screen only. */
const EX_FIELDS = [['Title', 'TypeError in formatTotal'], ['Stack frames', 'formatTotal · CartSummary.tsx:88'], ['Source context', 'The lines around each frame'], ['Breadcrumbs', '14 steps before the crash'], ['Allowed tags', 'release 4.12.0 · Safari 18']];
const EX_OUT = 'User fields, frame local variables and raw request data';
/** The real Review card a review start leaves in the session (lab capture reviews/session-card), cropped to the card. */
const EX_CARD = (() => {
  const [SW, SH] = [2880, 1880], [x, y, w, h] = [1062, 686, 1388, 506];
  const img = (t) => `<img class="t-${t}" src="/r11/assets/lab/reviews/session-card-${t}.webp" alt="" decoding="async" loading="lazy" width="${SW}" height="${SH}">`;
  return `<div class="ex__card"><div class="cap win ed-shot" data-cap="lab" data-armed role="img" aria-label="The Review card in the session: Needs decision, 2 blockers found and verified, with Open review." style="--ar:${(w / h).toFixed(4)};--cw:${(w / SW).toFixed(5)};--ch:${(h / SH).toFixed(5)};--cx:${(x / SW).toFixed(5)};--cy:${(y / SH).toFixed(5)}">${img('dark')}${img('light')}</div></div>`;
})();

/* The pull request side as render() draws it for Explain and Review; the server HTML is the Explain state, so the window
   has its final height before the script arrives. */
const exPrLeft = (mode) => `<div class="tr-acts"><div class="tr-split"><button type="button" class="tr-split__go" data-ex-go><span>${HO_I.spark}${mode === 'explain' ? 'Explain this PR' : 'Review'}</span><small>with Claude</small></button><span class="tr-split__more" aria-hidden="true">${HO_I.chev}</span></div><span class="rp-btn tr-ask" aria-hidden="true">Ask</span></div>
    <ul class="ex__facts2">${EX_FACTS[mode].map((t) => `<li>${CHECK}<span>${esc(t)}</span></li>`).join('')}</ul>`;
const exPrIdle = (mode) => `<div class="tr-idle"><p><b>Nothing started yet</b></p><p>${mode === 'explain' ? 'Explain this PR opens a session with the answer; your files stay as they are.' : 'Review prepares a worktree at the PR’s head and starts your reviewers read-only.'}</p></div>`;
/* Choose evidence: the event user line in both states (the pane keeps the taller one, engines/reserve.js), and the draft
   side before Add, which lists exactly what the message will carry. Both confirmations open as sheets over the entry pane,
   as the app's confirm dialogs do, so neither pushes the pane. */
const exUserV = (shown) => (shown
  ? '<p class="ex__userv"><span>Priya R. · priya@tidewater.shop · 81.2.69.142</span><small>Shown to you. Still never sent to the agent.</small></p>'
  : '<p class="ex__userv"><span>Hidden</span><small>Names, emails and IP addresses stay hidden until you show them.</small></p>');
const exEvidenceIdle = () => `<div class="ex__send"><p class="ex__h">Sent with your message</p><ul class="ex__fields2 ex__fixed">${EX_FIELDS.map(([l, s]) => `<li>${CHECK}<span><b>${l}</b><small>${s}</small></span></li>`).join('')}
    <li class="ex__red2"><span><b>Never sent</b><small>${EX_OUT}</small></span></li></ul><p class="ex__sendf">Press Add selected occurrence to message. It lands in this draft, and nothing is sent until you press Send.</p></div>`;
const EX_SAY = {
  explainDone: 'Done: a plain-English answer in a new session, and nothing on your Machine changed.',
  reviewDone: 'Done: the Review card lands in the session. One verified blocker waits for your decision; nothing is posted to the PR until you publish.',
  evidence: 'Choose evidence: pick the occurrence; the same safe set of fields travels with it, and personal data never does.',
  occ: (k) => `The agent gets ${EX_OCC.find((x) => x[0] === k)[1].toLowerCase()}, not whichever event came last.`,
  hidden: 'User details hidden again.',
  notShown: 'Nothing shown.',
  shown: 'Shown to you on this screen. The agent still never receives them.',
  notAdded: 'Nothing added.',
  added: 'Added to your draft. It travels only when you press Send, and personal data stays out.',
};
const exPrSays = (mode) => (mode === 'explain' ? 'Explain this PR answers in a session. It never checks out the branch.' : 'Review checks out the PR’s exact head and runs your reviewers read-only.');
const explainHTML = () => `<div class="ex rp" data-ex data-mode="explain">
    <div class="ho__top" data-quiet><div class="ho__seg" role="radiogroup" aria-label="What to show">${EX_MODES.map(([k, l], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-ex-mode="${k}"><span>${l}</span></button>`).join('')}</div><p class="ho__hint" data-ex-hint>Press the Action on the left to see what you get.</p></div>
    <div class="ed-plate ex__stage" data-palette="sand" data-disc="0.54,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rp-win ex__win2" aria-label="An entry in PRs &amp; Issues and what its Action produces">
        <div class="rp-tb"><span class="rp-tb__lights" aria-hidden="true"><i></i><i></i><i></i></span><span class="rp-tb__tab" data-on>${HO_I.list}PRs &amp; Issues</span><span class="rp-tb__tab" data-ex-tab hidden>${HO_I.chat}<span data-ex-tabt></span></span></div>
        <div class="ex__body">
          <section class="tr-detail ex__left" aria-label="The entry">
            <p class="tr-crumb"><span data-ex-crumb>${hoCrumb('pr')}</span></p>
            <h4 class="tr-title" data-ex-title>${esc(ENTRIES.pr.title)}</h4>
            <p class="tr-sub" data-ex-sub>${esc(HO_META.pr.sub)}</p>
            <div data-ex-left>${exPrLeft('explain')}</div>
          </section>
          <section class="tr-sess ex__right" aria-label="What you get" data-ex-sess data-s="idle">
            <header class="tr-sess__h"><span class="tr-sess__mk" data-ex-sm>${dotMark('claude', 18)}</span><span class="tr-sess__t"><b data-ex-sname>No session yet</b><small data-ex-sws>Opens here when you press the Action</small></span><em class="tr-state" data-ex-state></em></header>
            <div class="tr-feed ex__feed" data-ex-out aria-live="polite">${exPrIdle('explain')}</div>
          </section>
        </div>
      </figure>
    </div>
    <div class="ho__foot" data-quiet><p class="ho__status ed-reserve"><span aria-live="polite" data-ex-status>${esc(exPrSays('explain'))}</span>${reserveHTML([exPrSays('explain'), exPrSays('review'), ...Object.values(EX_SAY).flatMap((v) => (typeof v === 'function' ? EX_OCC.map(([k]) => v(k)) : [v]))].map(esc))}</p></div>
  </div>`;

function mountExplain(sec) {
  const root = sec.querySelector('[data-ex]');
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  let mode = 'explain', occ = 'o3', reveal = false, added = false, timers = [], played = false;
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const status = (t) => { $('[data-ex-status]').textContent = t; };
  const out = $('[data-ex-out]');
  const pr = ENTRIES.pr, err = ENTRIES.error;
  const sess = (s, title, ws, st) => {
    $('[data-ex-sess]').dataset.s = s; const e = $('[data-ex-state]'); e.dataset.s = s; e.textContent = st || '';
    $('[data-ex-sm]').innerHTML = dotMark('claude', 18); $('[data-ex-sname]').textContent = title; $('[data-ex-sws]').textContent = ws;
    const tab = $('[data-ex-tab]'); tab.hidden = s === 'idle'; $('[data-ex-tabt]').textContent = title; paint($('[data-ex-sm]'));
  };
  const evidenceLeft = () => `<p class="ex__lead">Pick the occurrence the agent should look at. Its evidence is added to your message; personal data stays out.</p>
    <p class="ex__h">Occurrence</p><div class="ex__occ2" role="radiogroup" aria-label="Occurrence">${EX_OCC.map(([k, l, s]) => `<button type="button" role="radio" aria-checked="${k === occ}" data-ex-occ="${k}"><i aria-hidden="true"></i><span><b>${l}</b><small>${s}</small></span></button>`).join('')}</div>
    <div class="ex__user"><p class="ex__h">Event user</p><div class="ed-reserve">${exUserV(reveal)}${reserveHTML([exUserV(false), exUserV(true)], 'div')}</div><button type="button" class="rp-btn" data-ex-reveal>${reveal ? 'Hide' : 'Show event user details'}</button></div>
    <div class="ex__confirm2" data-ex-confirm hidden><p><b>Show event user details?</b><small>Event user details may include names, email addresses and IP addresses.</small></p><div class="ho__row"><button type="button" class="rp-btn" data-ex-no>Cancel</button><button type="button" class="rp-primary" data-ex-yes>Show</button></div></div>
    <div class="tr-acts ex__add"><button type="button" class="rp-primary" data-ex-add>Add selected occurrence to message</button></div>
    <div class="ex__confirm2" data-ex-addc hidden><p><b>Add selected occurrence to message</b><small>The selected occurrence will be attached to this message. Its title, stack frames, source context, breadcrumbs and allowed tags may be sent to the agent when you send the message. User fields, frame local variables and raw request data are excluded.</small></p><div class="ho__row"><button type="button" class="rp-btn" data-ex-addno>Cancel</button><button type="button" class="rp-primary" data-ex-addyes>Add</button></div></div>`;
  const renderEvidenceOut = () => {
    const o = EX_OCC.find((x) => x[0] === occ);
    if (!added) { out.innerHTML = exEvidenceIdle(); return; }
    const chips = [`<span class="tr-att">${dotMark('sentry', 12)}CHECKOUT-WEB-4F2 · ${esc(o[1])}</span>`, ...EX_FIELDS.map((f) => `<span class="tr-att">${CHECK}${esc(f[0])}</span>`)];
    out.innerHTML = `<p class="ex__note"><b>Left out:</b> ${EX_OUT.toLowerCase()}${reveal ? ', even though you are viewing the user details' : ''}.</p>
      <div class="tr-comp ex__comp2 rp-in"><div class="tr-comp__in"><div class="tr-comp__att">${chips.join('')}</div><p>Why do carts restored from the v1 cache crash in formatTotal?</p></div><div class="tr-comp__bar"><span class="tr-comp__plus">${HO_I.plus}</span><span class="tr-comp__agent">${dotMark('claude', 13)}<span>Claude</span></span><span class="tr-comp__send" aria-hidden="true">${HO_I.up}</span></div></div>`;
    paint(out);
  };
  const render = () => {
    clear(); root.dataset.mode = mode;
    $$('[data-ex-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.exMode === mode)));
    const e = mode === 'evidence' ? err : pr, m = HO_META[mode === 'evidence' ? 'error' : 'pr'];
    $('[data-ex-crumb]').innerHTML = hoCrumb(mode === 'evidence' ? 'error' : 'pr');
    $('[data-ex-title]').textContent = e.title; $('[data-ex-sub]').textContent = m.sub;
    if (mode === 'evidence') {
      $('[data-ex-left]').innerHTML = evidenceLeft(); $('[data-ex-hint]').textContent = 'Pick an occurrence, then add it to your message.';
      sess('draft', 'Investigate CHECKOUT-WEB-4F2', 'checkout-web · build-vps · Reference only', added ? 'Draft' : '');
      renderEvidenceOut();
      status(EX_SAY.evidence);
    } else {
      $('[data-ex-left]').innerHTML = exPrLeft(mode); $('[data-ex-hint]').textContent = `Press ${mode === 'explain' ? 'Explain this PR' : 'Review'} on the left to see what you get.`;
      sess('idle', 'No session yet', 'Opens here when you press the Action');
      out.innerHTML = exPrIdle(mode);
      status(exPrSays(mode));
    }
    paint(root);
  };
  const go = () => {
    clear();
    $('[data-ex-go]')?.setAttribute('data-pressed', '');
    if (mode === 'explain') {
      sess('work', 'Explain #2481', 'payments-api · build-vps · Reference only', 'Working');
      out.innerHTML = `<div class="tr-you rp-in"><div class="tr-you__att"><span class="tr-att">${dotMark('github', 12)}tidewater/payments-api #2481</span></div><p>Explain this PR · #2481</p></div><div class="tr-tools rp-in"><p class="tr-tools__h">${HO_I.tools}<span>Tool calls · 2</span></p><ul><li>${HO_I.read}<b>Read</b><span>the diff · 9 files</span></li><li>${HO_I.read}<b>Read</b><span>the description and 3 comments</span></li></ul></div>`;
      paint(out);
      later(1300, () => {
        out.insertAdjacentHTML('beforeend', `<div class="tr-reply rp-in"><p>${esc(pr.replies.explain)}</p></div><p class="tr-okline rp-in">${CHECK}No checkout · your working tree is untouched</p>`);
        sess('done', 'Explain #2481', 'payments-api · build-vps · Reference only', 'Answered');
        status(EX_SAY.explainDone);
      });
    } else {
      sess('work', 'Review · PR #2481', 'payments-api · build-vps · PR worktree at 4c1e9a2', 'Reviewing');
      out.innerHTML = `<div class="tr-tools rp-in"><p class="tr-tools__h">${HO_I.tools}<span>Review · PR #2481 at <code>4c1e9a2</code></span></p><ul><li>${HO_I.run}<b>Worktree</b><span>ready at the PR head</span></li><li>${dotMark('claude', 13)}<b>Claude Code</b><span>reviewing · read-only</span></li><li>${dotMark('coderabbit', 13)}<b>CodeRabbit</b><span>reviewing</span></li></ul></div>`;
      paint(out);
      later(1600, () => {
        out.insertAdjacentHTML('beforeend', `${EX_CARD}<p class="tr-next rp-in"><a href="/features/reviews#decide-fix">Open the Review →</a></p>`);
        sess('ready', 'Review · PR #2481', 'payments-api · build-vps · PR worktree at 4c1e9a2', 'Needs decision');
        status(EX_SAY.reviewDone);
      });
    }
  };

  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const m = t.closest('[data-ex-mode]'); if (m) { played = true; mode = m.dataset.exMode; render(); return; }
    if (t.closest('[data-ex-go]')) { played = true; go(); return; }
    const o = t.closest('[data-ex-occ]');
    if (o) { occ = o.dataset.exOcc; $$('[data-ex-occ]').forEach((b) => b.setAttribute('aria-checked', String(b === o))); renderEvidenceOut(); status(EX_SAY.occ(occ)); return; }
    const relist = () => { $('[data-ex-left]').innerHTML = evidenceLeft(); renderEvidenceOut(); };
    if (t.closest('[data-ex-reveal]')) { if (reveal) { reveal = false; relist(); status(EX_SAY.hidden); } else { $('[data-ex-confirm]').hidden = false; $('[data-ex-yes]').focus(); } return; }
    if (t.closest('[data-ex-no]')) { $('[data-ex-confirm]').hidden = true; status(EX_SAY.notShown); return; }
    if (t.closest('[data-ex-yes]')) { reveal = true; relist(); status(EX_SAY.shown); return; }
    if (t.closest('[data-ex-add]')) { $('[data-ex-addc]').hidden = false; $('[data-ex-addyes]').focus(); return; }
    if (t.closest('[data-ex-addno]')) { $('[data-ex-addc]').hidden = true; status(EX_SAY.notAdded); return; }
    if (t.closest('[data-ex-addyes]')) { added = true; relist(); sess('draft', 'Investigate CHECKOUT-WEB-4F2', 'checkout-web · build-vps · Reference only', 'Draft'); status(EX_SAY.added); }
  });
  root.addEventListener('keydown', (ev) => {
    const g = ev.target.closest('[role="radiogroup"]'); if (!g) return;
    const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key]; if (!k) return;
    ev.preventDefault(); const bs = [...g.querySelectorAll('[role="radio"]')], i = bs.indexOf(ev.target.closest('[role="radio"]'));
    const n = bs[(i + k + bs.length) % bs.length]; n.focus(); n.click();
  });
  render();
  // On first view, press Explain this PR once so the result is visible without a click.
  watch(sec, (v) => { if (v && !played) { played = true; later(900, go); } });
}

/* ── #bulk · BulkActionBar: select rows, pick an Action and a destination, watch it start. ──────────────────────────── */
const BK_ROWS = [
  { id: 'e1', kind: 'error', mark: 'sentry', title: 'TypeError: Cannot read properties of undefined (reading ‘currency’)', meta: 'checkout-web · 318 users · Escalating' },
  { id: 'e2', kind: 'error', mark: 'sentry', title: 'PaymentIntentConflict: 409 on confirm', meta: 'payments-api · 41 users' },
  { id: 'e3', kind: 'error', mark: 'posthog', title: 'Unhandled promise rejection in onboarding step 3', meta: 'tidewater-app · 57 users' },
  { id: 'i1', kind: 'issue', mark: 'github', title: 'Checkout button stays disabled after Apple Pay is cancelled', meta: 'checkout-web #903 · Assigned to you' },
  { id: 'i2', kind: 'issue', mark: 'github', title: 'Dark mode: date picker text unreadable on Android 14', meta: 'mobile #912' },
  { id: 'i3', kind: 'issue', mark: 'linear', title: 'Touch ID cancel leaves Safari desktop checkout disabled', meta: 'Checkout CHK-221 · Todo' },
];
const BK_ACTIONS = { investigate: { label: 'Investigate', kinds: ['error'] }, fix: { label: 'Fix', kinds: ['error', 'issue'] } };
const BK_DEST = [['all', 'One session for all'], ['each', 'A session each'], ['attach', 'Attach to New Session']];
const BK_NONE = 'None of your configured actions can run on the entries you selected.';
const BK_UNKNOWN = 'Happier could not confirm this action’s outcome. Check your Sessions for any work already started.';
const BK_STOPPED = 'Stopped. Entries that had not started were left alone.';
const bkStarted = (started, unknown) => `${started} started${unknown ? `, 1 outcome unknown. ${BK_UNKNOWN}` : '.'}`;

const bulkHTML = () => `<div class="bk" data-bk>
    <div class="ho__top" data-quiet><span></span><button type="button" class="ed-bars__replay" data-bk-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate bk__stage" data-palette="sand" data-disc="0.42,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="bk__win" aria-label="Bulk actions on PRs &amp; Issues entries (illustration)">
        <div class="bk__head"><b>Needs you</b><small>6 entries · Sentry, PostHog, GitHub, Linear</small></div>
        <ul class="bk__rows" data-bk-rows>${BK_ROWS.map((r) => `<li class="bk__r" data-bk-row="${r.id}">
          <label class="bk__pick"><input type="checkbox" data-bk-check="${r.id}" aria-label="Select ${esc(r.title)}"><i>${CHECK}</i></label>
          <span class="bk__src">${dotMark(r.mark, 18)}</span>
          <span class="bk__t"><b>${esc(r.title)}</b><small>${esc(r.meta)}</small></span>
          <span class="bk__st" data-bk-st></span>
        </li>`).join('')}</ul>
        <div class="bk__dock"><div class="bk__draft" data-bk-draft hidden></div></div>
        <div class="bk__bar" data-bk-bar aria-label="Bulk actions" role="group" hidden>
          <span class="bk__n" data-bk-n></span>
          <div class="bk__menu"><button type="button" class="bk__btn" data-bk-actbtn aria-haspopup="menu" aria-expanded="false"><span data-bk-actlbl>Action</span>${CHEV}</button>
            <div class="bk__pop" role="menu" data-bk-pop hidden>${Object.entries(BK_ACTIONS).map(([id, a]) => `<button type="button" role="menuitemradio" aria-checked="false" data-bk-act="${id}">${esc(a.label)}</button>`).join('')}</div></div>
          <div class="ho__seg bk__dest" role="radiogroup" aria-label="Where it starts">${BK_DEST.map(([id, l]) => `<button type="button" role="radio" aria-checked="${id === 'each'}" data-bk-dest="${id}"><span>${esc(l)}</span></button>`).join('')}</div>
          <button type="button" class="ho__send bk__go" data-bk-go disabled>Start</button>
        </div>
        <div class="bk__run" data-bk-run hidden><span class="bk__prog"><i data-bk-bar-fill></i></span><span data-bk-runt></span><button type="button" class="bk__btn" data-bk-stop>Stop</button></div>
        <p class="bk__msg ed-reserve"><span data-bk-msg aria-live="polite"></span>${reserveHTML([BK_NONE, BK_STOPPED, bkStarted(5, true)].map(esc))}</p>
      </figure>
    </div>
  </div>`;

function mountBulk(sec) {
  const root = sec.querySelector('[data-bk]');
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  let action = null, dest = 'each', timers = [], running = false, autoplay = true, played = false;
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const selected = () => $$('[data-bk-check]').filter((c) => c.checked).map((c) => BK_ROWS.find((r) => r.id === c.dataset.bkCheck));
  const rowEl = (id) => $(`[data-bk-row="${id}"]`);
  const setSt = (id, html, tone = '') => { const s = rowEl(id).querySelector('[data-bk-st]'); s.innerHTML = html; s.dataset.tone = tone; };
  const resetOutcome = () => { BK_ROWS.forEach((r) => setSt(r.id, '')); $('[data-bk-msg]').textContent = ''; $('[data-bk-draft]').hidden = true; $('[data-bk-run]').hidden = true; };

  const sync = () => {
    const sel = selected();
    $$('[data-bk-row]').forEach((li) => li.toggleAttribute('data-on', !!sel.find((r) => r.id === li.dataset.bkRow)));
    $('[data-bk-bar]').hidden = sel.length === 0;
    $('[data-bk-n]').textContent = `${sel.length} selected`;
    const offered = Object.entries(BK_ACTIONS).filter(([, a]) => sel.some((r) => a.kinds.includes(r.kind)));
    $$('[data-bk-act]').forEach((b) => { b.hidden = !offered.find(([id]) => id === b.dataset.bkAct); b.setAttribute('aria-checked', String(b.dataset.bkAct === action)); });
    if (action && !offered.find(([id]) => id === action)) action = null;
    $('[data-bk-actlbl]').textContent = action ? `Action · ${BK_ACTIONS[action].label}` : 'Action';
    $('[data-bk-go]').disabled = !action || running;
    $('[data-bk-go]').textContent = dest === 'attach' ? 'Attach' : 'Start';
    if (!running) $('[data-bk-msg]').textContent = sel.length && !offered.length ? BK_NONE : '';
  };
  const run = () => {
    const sel = selected(), runs = sel.filter((r) => BK_ACTIONS[action].kinds.includes(r.kind)), skip = sel.filter((r) => !runs.includes(r));
    clear(); resetOutcome(); running = true; sync();
    skip.forEach((r) => setSt(r.id, 'Not offered here', 'quiet'));
    if (dest === 'attach') {
      const d = $('[data-bk-draft]');
      d.innerHTML = `<p class="ho__lbl"><i></i>New Session · draft</p><div class="bk__chips">${runs.map((r) => `<span class="ho__att">${dotMark(r.mark, 13)}${esc(r.meta.split(' · ')[0])}</span>`).join('')}</div><p class="bk__dmsg">${esc(BK_ACTIONS[action].label)} these ${runs.length} entries.</p><div class="ho__row"><small>Nothing sent yet.</small><button type="button" class="ho__send" data-bk-dsend>Send${SEND}</button></div>`;
      d.hidden = false; paint(d); running = false; sync();
      $('[data-bk-msg]').textContent = `${runs.length} entries attached to one draft. Nothing was sent.`;
      return;
    }
    const total = dest === 'all' ? 1 : runs.length;
    const fill = $('[data-bk-bar-fill]'), t = $('[data-bk-runt]');
    $('[data-bk-run]').hidden = false; t.textContent = 'Preparing…'; fill.style.width = '6%';
    runs.forEach((r) => setSt(r.id, '<span class="bk__spin"></span>Waiting', 'quiet'));
    let k = 0;
    const step = () => {
      if (k >= total) {
        $('[data-bk-run]').hidden = true; running = false; sync();
        const unknown = dest === 'each' && runs.length > 1 ? runs[Math.min(2, runs.length - 1)] : null;
        if (dest === 'all') runs.forEach((r) => setSt(r.id, `${CHECK}In one session`, 'live'));
        else runs.forEach((r) => setSt(r.id, r === unknown ? `${WARN}Outcome unknown <button type="button" class="bk__retry" data-bk-retry="${r.id}">Try again</button>` : `${CHECK}Started`, r === unknown ? 'warn' : 'live'));
        const started = dest === 'all' ? 1 : runs.length - (unknown ? 1 : 0);
        $('[data-bk-msg]').textContent = dest === 'all' ? `One session started with ${runs.length} entries.` : bkStarted(started, !!unknown);
        return;
      }
      k += 1; t.textContent = `Starting ${k} of ${total}…`; fill.style.width = `${Math.round((k / total) * 100)}%`;
      if (dest === 'each') setSt(runs[k - 1].id, '<span class="bk__spin"></span>Starting', 'quiet');
      later(760, step);
    };
    later(900, step);
  };
  const stopAuto = () => { autoplay = false; clear(); };
  const playScene = () => {
    clear(); running = false; action = null; dest = 'each';
    $$('[data-bk-check]').forEach((c) => { c.checked = false; });
    $$('[data-bk-dest]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.bkDest === dest)));
    resetOutcome(); sync();
    if (reduced()) { ['e1', 'e2', 'e3', 'i1', 'i3'].forEach((id) => { $(`[data-bk-check="${id}"]`).checked = true; }); action = 'fix'; sync(); return; }
    ['e1', 'e2', 'e3', 'i1', 'i3'].forEach((id, i) => later(500 + i * 380, () => { if (!autoplay) return; $(`[data-bk-check="${id}"]`).checked = true; sync(); }));
    later(2700, () => { if (!autoplay) return; action = 'fix'; sync(); });
    later(3500, () => { if (autoplay) run(); });
  };

  root.addEventListener('change', (ev) => { if (ev.target.matches('[data-bk-check]')) { stopAuto(); if (!running) resetOutcome(); sync(); } });
  root.addEventListener('click', (ev) => {
    const t = ev.target, pop = $('[data-bk-pop]'), btn = $('[data-bk-actbtn]');
    if (t.closest('[data-bk-actbtn]')) { stopAuto(); const open = pop.hidden; pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); return; }
    const a = t.closest('[data-bk-act]');
    if (a) { action = a.dataset.bkAct; pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); sync(); btn.focus(); return; }
    if (!t.closest('[data-bk-pop]')) { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    const d = t.closest('[data-bk-dest]');
    if (d) { stopAuto(); dest = d.dataset.bkDest; $$('[data-bk-dest]').forEach((b) => b.setAttribute('aria-checked', String(b === d))); sync(); }
    if (t.closest('[data-bk-go]')) { stopAuto(); run(); }
    if (t.closest('[data-bk-stop]')) {
      clear(); running = false; $('[data-bk-run]').hidden = true;
      $$('[data-bk-st]').forEach((s) => { if (s.textContent.includes('Waiting') || s.textContent.includes('Starting')) { s.innerHTML = 'Not started'; s.dataset.tone = 'quiet'; } });
      sync(); $('[data-bk-msg]').textContent = BK_STOPPED;
    }
    const r = t.closest('[data-bk-retry]');
    if (r) { const id = r.dataset.bkRetry; setSt(id, '<span class="bk__spin"></span>Starting', 'quiet'); later(800, () => { setSt(id, `${CHECK}Started`, 'live'); $('[data-bk-msg]').textContent = `${selected().filter((x) => BK_ACTIONS[action]?.kinds.includes(x.kind)).length} started.`; }); }
    const ds = t.closest('[data-bk-dsend]');
    if (ds) { ds.replaceWith(Object.assign(document.createElement('span'), { className: 'ho__ok', innerHTML: `${CHECK}Sent` })); $('[data-bk-msg]').textContent = 'Sent as one new session with every entry attached.'; }
  });
  $('[data-bk-replay]').addEventListener('click', () => { autoplay = true; playScene(); });
  sync(); paint(root);
  watch(sec, (v) => { if (v && !played) { played = true; playScene(); } });
}

/* ── #merge-readiness · why Merge is blocked, beside Merge, and a failed required check reproduced locally ─────────────
   Plan 06: one quiet reason beside a disabled Merge; required checks, review and conflicts each named; an optional failure
   stays visible but never counts as a blocker. Plan 08: "Reproduce locally" runs the job's workflow with act on the Machine
   that owns the checkout, in the existing terminal; "Local command failed (exit …)" / "Passed locally"; a local pass never
   clears CI, so Merge turns ready only after the pushed fix passes on GitHub. */
const MR_X = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';
const MR_ACT = 'act pull_request -W .github/workflows/ci.yml -j test --rm=true --reuse=false';
const MR_FAIL = [
  ['dim', '[CI/test] Start image=catthehacker/ubuntu:act-22.04'],
  ['ok', '[CI/test]   Success - Main actions/checkout@v4'],
  ['ok', '[CI/test]   Success - Main Setup Node 22'],
  ['', '[CI/test] Run Main pnpm test'],
  ['', '| FAIL  src/stripe/confirmIntent.test.ts'],
  ['', '|   › retries a 409 with the original idempotency key'],
  ['bad', '|   expected "key_7Hq2" but received "key_9Xa4"'],
  ['bad', '[CI/test]   Failure - Main pnpm test'],
  ['bad', '[CI/test] Job failed'],
];
const MR_PASS = [
  ['dim', '[CI/test] Start image=catthehacker/ubuntu:act-22.04'],
  ['ok', '[CI/test]   Success - Main actions/checkout@v4'],
  ['ok', '[CI/test]   Success - Main Setup Node 22'],
  ['', '[CI/test] Run Main pnpm test'],
  ['', '| ✓ src/stripe/confirmIntent.test.ts (6 tests)'],
  ['', '| Test Files  14 passed (14)'],
  ['ok', '[CI/test]   Success - Main pnpm test'],
  ['ok', '[CI/test] Job succeeded'],
];
const MR_STEPS = {
  blocked: { btn: null, status: 'Merge is blocked by one required check. Press Reproduce locally to run that job on your Machine.' },
  failed: { btn: 'Fix in a session', status: 'Local command failed (exit 1), the same test GitHub reported. Hand the output to an agent.' },
  fixed: { btn: 'Run again', status: 'The agent changed one line. Run the job again locally before you push.' },
  passed: { btn: 'Push the fix', status: 'Passed locally. That is a hint, not proof: Merge still waits for GitHub.' },
  hosted: { btn: null, status: 'Pushed 9c41e07. GitHub is running ci / test on the new head.' },
  ready: { btn: null, status: 'ci / test passed on GitHub. Every requirement is met, so Merge is ready.' },
  merged: { btn: null, status: 'Merged into main.' },
};

// The failed check's line and the status under the window keep their longest state (engines/reserve.js), so the
// walkthrough never moves what follows when a line wraps on phones.
const MR_CHECK = { fail: 'Required · failed after 2m 14s', run: 'Required · reproducing locally…', hosted: 'Required · running on GitHub…', ok: 'Required · passed on GitHub' };
const mergeHTML = () => `<div class="mr" data-mr>
    <div class="ho__top" data-quiet><p class="mr__hint">Press <b>Reproduce locally</b> on the failed check, or watch it play.</p><button type="button" class="ed-bars__replay" data-mr-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate mr__stage" data-palette="sand" data-disc="0.58,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="mr__win" aria-label="A pull request's merge status with a failed check reproduced locally (illustration)">
        <div class="mr__head">
          <span class="ho__src">${dotMark('github', 22)}</span>
          <span class="ho__ttl"><b>Retry idempotent payment intents on 409 conflicts</b><small>tidewater/payments-api #2481 · mara/payment-retry → main</small></span>
        </div>
        <div class="mr__gate" data-mr-gate>
          <p class="mr__why" data-mr-why><i aria-hidden="true"></i><span data-mr-why-t>Blocked · 1 required check failed</span></p>
          <button type="button" class="mr__merge" data-mr-merge disabled>Merge</button>
        </div>
        <ul class="mr__reqs" aria-label="Merge requirements">
          <li data-state="ok"><span class="mr__ic">${CHECK}</span><span class="mr__t"><b>Approved by Maya</b><small>Required review</small></span></li>
          <li data-state="ok"><span class="mr__ic">${CHECK}</span><span class="mr__t"><b>No conflicts with main</b><small>Branch is up to date</small></span></li>
          <li data-state="fail" data-mr-check><span class="mr__ic" data-mr-ic>${MR_X}</span><span class="mr__t"><b>ci / test</b><small class="ed-reserve"><span data-mr-check-t>${MR_CHECK.fail}</span>${reserveHTML(Object.values(MR_CHECK))}</small></span><button type="button" class="bk__btn mr__repro" data-mr-repro>Reproduce locally</button></li>
          <li data-state="opt"><span class="mr__ic">${WARN}</span><span class="mr__t"><b>docs / preview</b><small>Optional · failed, not blocking Merge</small></span></li>
        </ul>
        <div class="mr__term" data-mr-term hidden>
          <div class="mr__tbar"><span class="mr__tname"><i aria-hidden="true"></i>Run on build-vps</span><small>Runs your current checkout; it may differ from commit 4f2a91c.</small></div>
          <pre class="mr__out" data-mr-out aria-label="Local run output"></pre>
        </div>
        <div class="mr__sess" data-mr-sess hidden>
          <p class="ho__by">${dotMark('claude', 14)}Claude Code · Fix in a session</p>
          <span class="ho__att">${dotIcon('terminal', 13)}Local output · 9 lines</span>
          <p class="mr__reply">The retry built a fresh idempotency key. <code>confirmIntent</code> now reuses the original one, so Stripe sees the same request.</p>
          <pre class="mr__diff"><span>  const res = await stripe.confirm(intent.id, {</span><del>−   idempotencyKey: newKey(),</del><ins>+   idempotencyKey: intent.idempotencyKey,</ins><span>  });</span></pre>
        </div>
        <div class="mr__foot" data-mr-foot hidden>
          <span class="mr__res" data-mr-res></span>
          <button type="button" class="ho__send" data-mr-next></button>
        </div>
      </figure>
    </div>
    <div class="mr__below" data-quiet><p class="mr__status ed-reserve"><span aria-live="polite" data-mr-status></span>${reserveHTML(Object.values(MR_STEPS).map((st) => esc(st.status)))}</p><p class="mr__note">A local run is a hint, not proof. It runs in a Linux container on your Machine, not on GitHub’s runner, and a local pass never clears CI.</p></div>
  </div>`;

function mountMerge(sec) {
  const root = sec.querySelector('[data-mr]');
  const $ = (s) => root.querySelector(s);
  // Run timers drive a stream or the hosted re-run and always finish; autoplay timers only press the next button.
  let step = 'blocked', runT = [], autoT = [], autoplay = false, played = false, busy = false;
  const later = (ms, fn) => runT.push(setTimeout(fn, reduced() ? 0 : ms));
  const clearAuto = () => { autoT.forEach(clearTimeout); autoT = []; };
  const clear = () => { runT.forEach(clearTimeout); runT = []; clearAuto(); busy = false; };
  const PRESS_AFTER = { blocked: 1100, failed: 1500, fixed: 1700, passed: 1600 };
  const settled = () => { if (autoplay && !busy && PRESS_AFTER[step]) autoT.push(setTimeout(() => { if (autoplay && !busy) advance(); }, PRESS_AFTER[step])); };
  const out = $('[data-mr-out]'), next = $('[data-mr-next]'), res = $('[data-mr-res]');
  const line = (tone, text) => { const s = document.createElement('span'); s.textContent = text; if (tone) s.dataset.tone = tone; out.append(s); out.scrollTop = out.scrollHeight; };
  const setCheck = (state, text, icon) => { const li = $('[data-mr-check]'); li.dataset.state = state; $('[data-mr-check-t]').textContent = text; $('[data-mr-ic]').innerHTML = icon; };
  const setWhy = (tone, text) => { $('[data-mr-why]').dataset.tone = tone; $('[data-mr-why-t]').textContent = text; };

  const render = () => {
    const s = MR_STEPS[step];
    root.dataset.step = step;
    $('[data-mr-status]').textContent = s.status;
    $('[data-mr-foot]').hidden = !s.btn && !res.textContent;
    next.hidden = !s.btn || busy;
    if (s.btn) next.textContent = s.btn;
    $('[data-mr-repro]').disabled = step !== 'blocked' || busy;
    const merge = $('[data-mr-merge]');
    merge.disabled = step !== 'ready';
    merge.innerHTML = step === 'merged' ? `${CHECK}Merged` : 'Merge';
  };
  const stream = (lines, done) => {
    busy = true; out.textContent = ''; res.textContent = ''; res.dataset.tone = ''; render();
    line('cmd', `$ ${MR_ACT}`);
    lines.forEach(([tone, text], i) => later(380 + i * 260, () => line(tone, text)));
    later(380 + lines.length * 260 + 200, () => { busy = false; done(); render(); settled(); });
  };
  const advance = () => {
    if (busy) return;
    if (step === 'blocked') {
      $('[data-mr-term]').hidden = false;
      setCheck('run', MR_CHECK.run, '<span class="bk__spin"></span>');
      stream(MR_FAIL, () => { step = 'failed'; setCheck('fail', MR_CHECK.fail, MR_X); res.textContent = 'Local command failed (exit 1)'; res.dataset.tone = 'bad'; });
    } else if (step === 'failed') {
      const sess = $('[data-mr-sess]'); sess.hidden = false; paint(sess);
      step = 'fixed'; res.textContent = ''; render(); settled();
    } else if (step === 'fixed') {
      stream(MR_PASS, () => { step = 'passed'; res.textContent = 'Passed locally'; res.dataset.tone = 'live'; });
    } else if (step === 'passed') {
      step = 'hosted'; res.textContent = ''; busy = true;
      setCheck('run', MR_CHECK.hosted, '<span class="bk__spin"></span>');
      setWhy('', 'Waiting · 1 required check running'); render();
      later(1800, () => { busy = false; step = 'ready'; setCheck('ok', MR_CHECK.ok, CHECK); setWhy('live', 'Ready to merge'); render(); });
    }
  };
  /** Back to the blocked PR; with `auto`, each step presses the next button once the previous one settles. */
  const play = (auto) => {
    clear(); step = 'blocked'; autoplay = auto && !reduced();
    out.textContent = ''; res.textContent = ''; res.dataset.tone = '';
    $('[data-mr-term]').hidden = true; $('[data-mr-sess]').hidden = true;
    setCheck('fail', MR_CHECK.fail, MR_X); setWhy('bad', 'Blocked · 1 required check failed');
    render(); settled();
  };
  // A press of your own ends autoplay; a run already streaming still finishes.
  const stopAuto = () => { autoplay = false; clearAuto(); };

  root.addEventListener('click', (ev) => {
    const t = ev.target;
    if (t.closest('[data-mr-repro]') || t.closest('[data-mr-next]')) { stopAuto(); advance(); }
    if (t.closest('[data-mr-merge]') && step === 'ready') { stopAuto(); step = 'merged'; setWhy('live', 'Merged into main'); render(); }
  });
  $('[data-mr-replay]').addEventListener('click', () => play(true));
  paint(root); play(false);
  watch(sec, (v) => { if (v && !played) { played = true; play(true); } });
}

/* ── #pr-watch · a session's pull request, watched. One radio ladder (the app's Watch menu: Off, Notify, Analyse, Address,
   Auto-fix, each with what the agent may do and its ceiling), and the session beside it: the watch offer after the PR opens,
   then a CI failure arriving as a PR update and the agent acting within the chosen mode. Product truth: triage
   prWatch/prGlance strings (packages/plugins/triage sessions/pullRequestGlance, PullRequestWatchOffer.tsx), docs
   code/pull-requests "PR watch integration" (Account default Notify, three fixing rounds, Never stop, no force-push or
   merge), lab forge-ci c2/c3. Shown as a Happier feature (owner final-state rule, 12-02). */
const PW_MODES = [
  { k: 'off', n: 'Off', cap: 'Link only', d: 'Stays linked. Nothing is watched.' },
  { k: 'notify', n: 'Notify', cap: 'Not woken', d: 'You’re notified. Claude Code isn’t woken.' },
  { k: 'analyse', n: 'Analyse', cap: 'Read-only', d: 'Claude Code investigates and reports here, read-only.' },
  { k: 'address', n: 'Address', cap: 'Asks before pushing', d: 'Claude Code fixes; you approve pushes and replies.' },
  { k: 'autoFix', n: 'Auto-fix', cap: 'Pushes to this branch', d: 'Claude Code fixes, pushes this branch and replies on the PR.' },
];
const PW_M = Object.fromEntries(PW_MODES.map((m) => [m.k, m]));
const PW_SV = (d) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const PW_I = {
  eye: PW_SV('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  push: PW_SV('<path d="M12 19.5V6M6.5 11 12 5.5l5.5 5.5"/><path d="M5 19.5h14"/>'),
  chat: PW_SV('<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17H10l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/>'),
  bell: PW_SV('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  x: PW_SV('<circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6"/>'),
  run: PW_SV('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  desk: PW_SV('<rect x="3.5" y="4.5" width="17" height="11.5" rx="1.5"/><path d="M8.5 20h7M12 16v4"/>'),
};
const PW_TOOLS = {
  read: ['Read the job log · ci / test', 'Read src/stripe/confirmIntent.ts'],
  fix: ['Pull mara/payment-retry · fast-forward only', 'Edit src/stripe/confirmIntent.ts · +1 −1', 'Run yarn test stripe · 38 passed'],
};
const PW_REPLY = 'Fixed the failing retry test: the retry built a fresh idempotency key, so Stripe treated it as a new payment. It now reuses the original key. Checks are re-running.';

const prWatchHTML = () => `<div class="pw rp" data-pw>
    <div class="ho__top" data-quiet><p class="ho__hint">Choose how the session watches its pull request, then see what happens when CI fails.</p><button type="button" class="ed-bars__replay" data-pw-replay>${AGAIN}<span>Replay</span></button></div>
    <div class="ed-plate pw__stage" data-palette="sand" data-disc="0.42,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="rp-win pw__win" aria-label="A session watching its pull request, with the Watch menu beside it (illustration)">
        <div class="rp-tb"><span class="rp-tb__lights" aria-hidden="true"><i></i><i></i><i></i></span><span class="rp-tb__tab" data-on>${HO_I.chat}Retry payment intents on 409</span></div>
        <div class="pw__body">
          <section class="tr-sess pw__sess" aria-label="The session" data-s="work">
            <header class="tr-sess__h"><span class="tr-sess__mk" data-pw-mk></span><span class="tr-sess__t"><b>Retry payment intents on 409</b><small>build-vps · ~/code/payments-api</small></span><em class="tr-state" data-pw-state></em></header>
            <p class="pw__line"><span class="pw__pr">${HO_I.pr}<b>#2481</b></span><span class="pw__ck" data-pw-ck></span><span class="pw__wm" data-pw-wm></span></p>
            <div class="tr-feed pw__feed" data-pw-feed aria-live="polite"></div>
          </section>
          <aside class="pw__menu" aria-label="Watch">
            <p class="pw__lbl"><b>Watch</b><span>For this session</span></p>
            <div class="pw__ladder" role="radiogroup" aria-label="Watch mode">${PW_MODES.map((m) => `<button type="button" role="radio" aria-checked="false" data-pw-mode="${m.k}"${m.k === 'autoFix' ? ' data-ink' : ''}><i aria-hidden="true"></i><span><b>${m.n}</b><small>${esc(m.d)}</small></span><em>${m.cap}</em></button>`).join('')}</div>
            <div class="pw__sub">
              <p class="pw__row"><span><b>Fix rounds</b><small>Then it stops and asks you</small></span><em>3</em></p>
              <p class="pw__row"><span><b>When the PR merges</b><small>Watching stops; the link stays</small></span></p>
              <label class="pw__row pw__sw"><span><b>Archive the session too</b><small>Only when it’s idle and nothing is waiting on you</small></span><input type="checkbox" data-pw-arch><i aria-hidden="true"></i></label>
            </div>
            <p class="pw__foot">${PW_I.desk}<span>Watching from build-vps</span><small>Checked 40 s ago</small></p>
          </aside>
        </div>
      </figure>
    </div>
    <div class="ho__foot" data-quiet><p class="ho__status" aria-live="polite" data-pw-status></p><p class="pw__note">Watching runs on the Machine that holds the checkout, never force-pushes or merges, and every push and reply shows in the session.</p></div>
  </div>`;

function mountPrWatch(sec) {
  const root = sec.querySelector('[data-pw]');
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  const feed = $('[data-pw-feed]');
  let mode = 'notify', timers = [], played = false, autoplay = true;
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const status = (t) => { $('[data-pw-status]').textContent = t; };
  const append = (html) => { const d = document.createElement('div'); d.innerHTML = html; const el = d.firstElementChild; feed.append(el); feed.scrollTop = feed.scrollHeight; paint(el); return el; };
  const state = (s, t) => { const e = $('[data-pw-state]'); e.dataset.s = s; e.textContent = t || ''; };
  const checks = (s) => { const c = $('[data-pw-ck]'); c.dataset.s = s; c.innerHTML = s === 'fail' ? `${PW_I.x}Checks failing` : s === 'run' ? `${PW_I.run}Checks running` : `${CHECK}6 passed`; };
  const wm = (txt) => { $('[data-pw-wm]').innerHTML = mode === 'off' ? '<span>Not watching</span>' : `${PW_I.eye}<span>${txt || PW_M[mode].n}</span>`; };
  const ladder = () => $$('[data-pw-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.pwMode === mode)));
  const tools = (steps, extra = []) => {
    const grp = append(`<div class="tr-tools rp-in"><p class="tr-tools__h">${HO_I.tools}<span>Tool calls · <i data-n>0</i></span></p><ul></ul></div>`);
    const list = grp.querySelector('ul'), all = [...steps, ...extra];
    all.forEach((s, i) => later(i * 520, () => {
      list.querySelectorAll('li[data-run]').forEach((li) => li.removeAttribute('data-run'));
      const [v, ...rest] = s.split(' ');
      const ic = /^Push/.test(s) ? PW_I.push : /^Comment/.test(s) ? PW_I.chat : /^Edit/.test(s) ? HO_I.edit : /^Run|^Pull/.test(s) ? HO_I.run : HO_I.read;
      const li = document.createElement('li'); li.dataset.run = ''; li.innerHTML = `${ic}<b>${esc(v)}</b><span>${esc(rest.join(' '))}</span><i class="rp-spin" aria-hidden="true"></i>`; list.append(li);
      grp.querySelector('[data-n]').textContent = i + 1; feed.scrollTop = feed.scrollHeight;
    }));
    later(all.length * 520 + 200, () => list.querySelectorAll('li[data-run]').forEach((li) => li.removeAttribute('data-run')));
    return all.length * 520 + 300;
  };
  const delivery = () => append(`<div class="pw__dlv rp-in"><p class="pw__dh">${HO_I.pr}<b>PR update</b><span>#2481</span><small>${mode === 'off' ? '' : `${PW_I.eye}${PW_M[mode].n} · `}14:39</small></p>
      <div class="pw__ev"><span class="pw__g" data-s="fail">${PW_I.x}</span><div><p class="pw__hl"><b>ci / test</b> failed at <b>Run unit tests</b><small>on 4f2a91c · 2m 14s</small></p>
      <pre class="pw__log"><span data-bad>FAIL src/stripe/retry.test.ts</span>
  retries a 409 with the same idempotency key
<span data-bad>  Expected: "idem_7Hq2"</span>
<span data-bad>  Received: "idem_Kx91"</span>
Tests: <span data-bad>1 failed</span>, 37 passed</pre></div></div></div>`);
  const post = () => append(`<div class="pw__post rp-in"><p>${esc(PW_REPLY)}</p><small>${HO_I.spark}Labelled as a reply from Claude Code</small></div>`);

  const respond = () => {
    if (mode === 'off') {
      later(500, () => { checks('fail'); state('', ''); append(`<p class="pw__quiet rp-in">Nothing was delivered. The PR stays linked, and its checks show in the line above.</p>`); status('Off: the pull request stays linked to the session, and nothing is watched.'); });
      return;
    }
    later(400, () => { checks('fail'); delivery(); });
    if (mode === 'notify') {
      later(1300, () => { append(`<p class="tr-okline pw__ok rp-in">${PW_I.bell}You were notified · Claude Code wasn’t woken</p>`); state('', 'Idle'); status('Notify, the Account default: the failure reaches you, and the agent stays asleep until you decide.'); });
      return;
    }
    if (mode === 'analyse') {
      later(1200, () => { state('work', 'Analysing'); const t = tools(PW_TOOLS.read);
        later(t, () => { append(`<div class="tr-reply rp-in"><p><b>Why it fails:</b> the retry builds a fresh idempotency key, so Stripe sees a second payment instead of the same one.</p><p><b>Suggested fix</b>, not applied because Analyse is read-only: reuse <code>intent.idempotencyKey</code> in <code>confirmIntent.ts:41</code>.</p></div>`);
          append(`<p class="pw__acts rp-in"><span class="rp-btn">Apply this fix</span><span class="rp-btn" data-quiet>Switch to Address</span></p>`); state('done', 'Reported'); status('Analyse: the agent reads the failure and reports in the session. Nothing on the branch changes.'); }); });
      return;
    }
    if (mode === 'address') {
      later(1200, () => { state('work', 'Fixing · round 1 of 3'); wm('Address · fixing'); const t = tools(PW_TOOLS.fix);
        later(t, () => {
          const card = append(`<div class="pw__ask rp-in"><p class="pw__askh">${PW_I.push}<span><b>Push 1 commit and reply on the PR?</b><small>Pushes to <code>mara/payment-retry</code> and answers on #2481.</small></span><time>14:42</time></p>
            <div class="pw__post"><p>${esc(PW_REPLY)}</p><small>${HO_I.spark}Will be labelled as a reply from Claude Code</small></div>
            <p class="pw__acts"><button type="button" class="rp-primary" data-pw-push>Push and reply</button><span class="rp-btn">Push only</span><span class="rp-btn" data-quiet>Don’t push</span></p></div>`);
          state('ready', 'Needs you'); status('Address: the fix is ready, and nothing leaves your Machine until you approve the push and the reply.');
          const go = () => { clear(); card.querySelector('.pw__acts').replaceWith(Object.assign(document.createElement('p'), { className: 'tr-okline', innerHTML: `${CHECK}Approved` }));
            state('work', 'Pushing'); const t2 = tools([], ['Pushed mara/payment-retry · 1 commit · fix round 1 of 3', 'Commented on #2481']);
            later(t2, () => { checks('run'); wm(); state('done', 'Pushed'); status('Pushed after your approval. The reply on the PR is labelled as coming from the agent, and checks re-run on GitHub.'); }); };
          card.querySelector('[data-pw-push]').addEventListener('click', () => { autoplay = false; go(); });
          if (autoplay && !reduced()) later(2200, go);
        }); });
      return;
    }
    later(1200, () => { state('work', 'Fixing · round 1 of 3'); wm('Auto-fix · fixing'); const t = tools(PW_TOOLS.fix, ['Pushed mara/payment-retry · 1 commit · fix round 1 of 3', 'Commented on #2481']);
      later(t, () => { post(); checks('run'); wm(); state('done', 'Pushed'); status('Auto-fix: the agent fixes, pushes this branch and replies on the PR. After three fix rounds it stops and asks you.'); }); });
  };

  const start = (m, withOffer) => {
    clear(); mode = m; ladder(); feed.innerHTML = ''; checks('ok'); state('', '');
    $('[data-pw-mk]').innerHTML = dotMark('claude', 18); paint($('[data-pw-mk]'));
    append(`<div class="tr-tools"><p class="tr-tools__h">${HO_I.tools}<span>Tool calls · <i>1</i></span></p><ul><li>${HO_I.pr}<b>Opened</b><span>pull request #2481 · Retry idempotent payment intents on 409 conflicts</span></li></ul></div>`);
    if (withOffer) {
      $('[data-pw-wm]').innerHTML = '<span>Not watching</span>';
      const offer = append(`<div class="pw__offer rp-in"><p><b>Watch this PR?</b><small>Claude Code can follow up on CI failures and review comments here, in this session.</small></p><p class="pw__acts"><button type="button" class="rp-primary" data-pw-watch>${PW_I.eye}Watch · Notify</button><span class="rp-btn">Other mode</span><span class="rp-btn" data-quiet>Not now</span></p></div>`);
      status('The session opened a pull request. Happier asks once whether to watch it, with your default mode on the button.');
      offer.querySelector('[data-pw-watch]').addEventListener('click', () => { autoplay = false; start('notify', false); });
      if (autoplay && !reduced()) later(2400, () => { mode = 'address'; ladder(); status('Address picked from Other mode: the agent may fix, and asks before it pushes or replies.'); later(1200, () => start('address', false)); });
      return;
    }
    append(`<p class="pw__evt rp-in">${mode === 'off' ? `${HO_I.pr}<span>Linked <b>#2481</b> · not watched</span>` : `${PW_I.eye}<span>Watching <b>#2481</b> · ${PW_M[mode].n}</span>`}</p>`);
    wm(); status(`${PW_M[mode].n}: ${PW_M[mode].d}`);
    later(900, respond);
  };

  root.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pw-mode]'); if (b) { played = true; autoplay = false; start(b.dataset.pwMode, false); } });
  $('[data-pw-replay]').addEventListener('click', () => { played = true; autoplay = true; start('notify', true); });
  start('notify', true);
  watch(sec, (v) => { if (v && !played) { played = true; autoplay = true; start('notify', true); } });
}

/* ── Extras link-outs (agents.js `more()` shape) ────────────────────────────────────────────────────────────────────── */
const EXTRAS = [
  more('/features/agents#everything-else', 'Search and Cmd-K', 'Find any entry from the page or Universal Search.', 'search'),
  more('#more', 'Home widgets', '“New for you” and “My tasks” on Home.', 'apps'),
  more('/features/servers', 'Investigate deploys and runs', '“Fix this deploy” and “Investigate this Run” from the Inbox.', 'rocket'),
  more('/features/reviews', 'Review requests in Inbox', 'Who asked, cleared when the PR closes.', 'bell'),
  more('/features/reviews', 'Reviews and published summaries', 'Preview, then publish to GitHub or GitLab.', 'review'),
  more('/features/workflows', 'Automations on repo events', 'Issue labelled, PR opened, Sentry issue.', 'workflow'),
  more('/features/software-factory', 'Ready lists and agent queues', 'Take, Ready for review, complete on merge.', 'factory'),
  more('/features/channels', 'Talk through GitHub comments', 'Steer an agent from the issue thread.', 'channels'),
  more('/features/agents#orchestrate', 'Orchestrator sessions', 'Plan with a panel, then Approve and start.', 'subagents'),
  more('/features/agents#session-tools', 'PRs from your sessions', 'Create, check out and link PRs.', 'branch'),
  more('/features/files', 'GitHub PR files and Viewed marks', 'Review long PRs in Happier.', 'file'),
  more('#sources-wall', 'Write your own source', 'A plugin adds any tracker.', 'cube'),
  more('/features/teams', 'Shared Happier tasks', 'Share a task to view or edit, end-to-end encrypted.', 'team'),
  more('#pr-watch', 'CI, releases and PR watch', 'See why Merge is blocked and let the session that opened a PR see it through CI.', 'clock'),
];

export default {
  styles: ['triage-actions', 'custom-actions'],
  docs: 'https://docs.happier.dev/code/prs-and-issues',

  hero: {
    layout: 'center',
    title: 'Turn PRs, tickets, and errors into agent&nbsp;sessions.',
    lede: 'Pull requests, Linear and Jira tickets, and production errors land in one inbox that tells you why each needs you. Hand any of them to Claude Code, Codex, or Antigravity with the evidence already&nbsp;attached.',
    desk: { ...LIST, crop: [508, 0, 2372, 1088], alt: 'Happier PRs & Issues list: GitHub pull requests with review requested and checks passed, a live Claude Code review of #2481, Codex waiting on #2476, an escalating Sentry TypeError affecting 318 users that Antigravity has ready for review, a GitLab merge request, and an issue an agent is already working on.' },
    narrow: { r11: 'issues/listp', size: PHONE, crop: [0, 0, 780, 1420], alt: 'PRs & Issues on a phone: entries that need you, each with its reason, from Review requested to Escalating and Mentioned.' },
    cap: 'One unified inbox across GitHub, GitLab, Linear, Jira, Sentry, PostHog, and built-in exceptions.',
    disc: '0.3,0.1,1.25',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'sources-wall',
      label: '4 Git forges · 2 issue trackers · 3 error sources · your own plugins',
      items: [
        { mark: 'github', label: 'GitHub', note: 'PRs · issues · security' },
        { mark: 'gitlab', label: 'GitLab', note: 'Cloud & self-managed' },
        { mark: 'bitbucket', label: 'Bitbucket', note: 'Cloud · PRs' },
        { mark: 'azure', label: 'Azure DevOps', note: 'Services & Server · PRs' },
        { mark: 'linear', label: 'Linear', note: 'tasks' },
        { mark: 'jira', label: 'Jira', note: 'Cloud · tasks' },
        { mark: 'sentry', label: 'Sentry', note: 'Cloud & self-hosted' },
        { mark: 'posthog', label: 'PostHog' },
        { icon: 'pulse', label: 'Happier exceptions', note: 'built in' },
        { icon: 'check', label: 'Happier tasks', note: 'built in' },
        { icon: 'cube', label: 'Your own source', note: 'plugin SDK' },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'WHAT YOU CAN DO',
      title: 'Everything you need to triage issues, PRs, and production&nbsp;errors.',
      items: [
        // See
        { icon: 'issue', href: '#sources-wall', title: 'Every forge, tracker and error tool', text: 'GitHub, GitLab, Bitbucket, Azure DevOps, Linear, Jira, Sentry, PostHog and your own exceptions.' },
        { icon: 'bell', href: '#more', title: 'Sorted by who acts next', text: 'Needs you, With an agent, and In review, with each row saying why.' },
        { icon: 'bookmark', href: '#more', title: 'Views, pins and Board', text: 'Saved filters and pins on every device, as a list or a board.' },
        { icon: 'pulse', href: '#under-hood', title: 'Errors without a SaaS bill', text: 'Your apps’ exceptions, redacted at intake and grouped as issues.' },
        // Hand off
        { icon: 'agent', href: '#handoff', title: 'One press to the right agent', text: 'Ask, Fix, Investigate, Review or Explain, with the evidence attached.' },
        { icon: 'subagents', href: '#bulk', title: 'Many entries at once', text: 'One session for all, a session each, or one draft with all of them.' },
        { icon: 'plan', href: '#handoff', title: 'Orchestrate a big issue', text: 'An Orchestrator plans it and splits it across agents.' },
        { icon: 'target', href: '#explain-evidence', title: 'Choose the evidence', text: 'Add the occurrence you pick; personal data never reaches the agent.' },
        { icon: 'workflow', href: '#custom-actions', title: 'Your own Actions', text: 'Saved prompts on your agent and profile, run on many entries at once.' },
        // Decide
        { icon: 'chat', href: '#handoff', title: 'Drafts before sends', text: 'Ask and Fix draft in your composer until you press Send.' },
        { icon: 'review', href: '#explain-evidence', title: 'Explain or review a PR', text: 'Understand it without a checkout, or review the exact head.' },
        { icon: 'lock', href: '#security-findings', title: 'Security findings', text: 'Dependabot and code scanning, dismissed or fixed honestly.' },
        // Act
        { icon: 'check', href: '#tasks', title: 'Tickets without the tracker', text: 'Create, edit, move and comment on Linear, Jira and GitHub issues.' },
        { icon: 'pointer', href: '#source-writes', title: 'Resolve at the source', text: 'Resolve, archive, suppress or assign, each write confirmed.' },
        { icon: 'branch', href: '#error-to-fix', title: 'Fix PR linked to the alert', text: 'The fix and its checks stay on the error that started it.' },
        // Automate and trust
        { icon: 'terminal', href: '#under-hood', title: 'Every operation is an Action', text: 'Agents, MCP and the CLI use the same operations you do.' },
        { icon: 'key', href: '#under-hood', title: 'Read live, sync encrypted', text: 'Provider data stays at its source; your setup syncs end-to-end encrypted.' },
      ],
    },

    {
      type: 'custom',
      id: 'handoff',
      eyebrow: 'ONE-CLICK HANDOFF',
      title: 'Pick an entry. Hand it to the right agent with full&nbsp;evidence.',
      lede: 'Select a pull request, issue, error, or security finding, then an Action. Each one says what it does, and the agent session opens right beside the entry with its evidence attached, so you watch it work.',
      html: handoffHTML(),
      mount: mountHandoff,
    },

    {
      type: 'custom',
      id: 'explain-evidence',
      eyebrow: 'WHAT EACH PRESS DOES',
      title: 'Understand a pull request, review it, or choose what the agent&nbsp;sees.',
      lede: 'Explain this PR answers in a new session without a checkout. Review checks out the exact head and drops a Review card into the session. Choose evidence adds the occurrence you pick to your message, with its stack and breadcrumbs, while names, emails and IP addresses never reach the agent.',
      html: explainHTML(),
      mount: mountExplain,
    },

    {
      type: 'custom',
      id: 'custom-actions',
      eyebrow: 'CUSTOM PROMPTS & ACTIONS',
      title: 'Define how issues get fixed once, then run it on a whole&nbsp;backlog.',
      lede: 'Save your prompt as an Action with its own agent, launch profile and the entries it is offered on. It sits next to Ask and Fix on each of them, and pressing it opens a session with the entry attached. Select several and run it as a session each or one session for all; with <a href="/features/reviews#cards-p-habits">Review after each turn</a> on, every turn is reviewed before fixes come back to you. Or label GitHub issues <code>agent-ok</code> and your <a href="/features/software-factory">software factory</a> Workflow takes each one to a pull request.',
      html: customActionsHTML(),
      mount: mountCustomActions,
    },

    {
      type: 'custom',
      id: 'bulk',
      eyebrow: 'BULK TRIAGE',
      title: 'Clear a backlog of errors and tickets in one&nbsp;move.',
      lede: 'Select multiple Sentry alerts, GitHub issues, and Linear tickets at once, then investigate them in one combined session, launch a session per item, or attach them all to a single draft.',
      html: bulkHTML(),
      mount: mountBulk,
    },

    {
      type: 'custom',
      id: 'merge-readiness',
      eyebrow: 'MERGE READINESS',
      title: 'See why Merge is blocked. Reproduce the failure on your own&nbsp;machine.',
      lede: 'Every requirement sits beside Merge with its reason. When a required check fails, run that exact GitHub Actions job locally, hand the output to an agent, and push the fix once it passes.',
      html: mergeHTML(),
      mount: mountMerge,
    },

    {
      type: 'custom',
      id: 'pr-watch',
      eyebrow: 'PR WATCH',
      title: 'Let the session that opened a pull request see it through&nbsp;CI.',
      lede: 'When a session opens a pull request, watch it from that session. Failed checks and review comments arrive there, and you choose how far the agent goes: just tell you, investigate read-only, fix and ask before pushing, or fix and push on its own. It stops after three fix rounds and asks you.',
      html: prWatchHTML(),
      mount: mountPrWatch,
    },

    {
      type: 'walk',
      id: 'error-to-fix',
      eyebrow: 'ERROR TO FIX PR',
      title: 'From production alert to confirmed resolution in five&nbsp;steps.',
      lede: 'Watch a production error escalate into your inbox, hand off to an agent with stack traces attached, link its fix PR, and confirm resolution back in Sentry.',
      beats: [
        { time: '14:10', station: 'Escalates', title: 'One Inbox item when it escalates', text: 'The Sentry TypeError lands once in Needs you, marked Escalating, with 318 users affected beside it.', pic: { ...LIST, crop: [504, 140, 2376, 860], alt: 'Needs you in PRs & Issues: the escalating Sentry TypeError with 318 users, beside pull requests that want a review.' } },
        { time: '14:12', station: 'Investigate', title: 'Investigate sends the evidence', text: 'Investigate starts a session with the stack trace, spread and release attached, on the agent your launch profile names.', pic: { ...DETAIL, crop: [1396, 120, 1484, 1080], alt: 'The TypeError in checkout-web with Investigate and Ask, the failing frame in CartSummary.tsx, and its spread: 1.2k events, 318 users, first seen in 4.12.0.' } },
        { time: '14:29', station: 'Root cause', title: 'The root cause on the timeline', text: 'Antigravity reports the cause on the error’s Activity: carts restored from the v1 cache have no currency.', pic: { ...ACTIVITY, crop: [1396, 510, 1484, 1050], alt: 'Activity for the TypeError: first seen in 4.12.0, escalated, Antigravity investigating on build-vps, the root cause found, and #2491 opened.' } },
        { time: '14:48', station: 'Linked Fix PR', title: 'The fix PR stays on the error', text: 'Fix #2491 is linked to the alert that started it, with its checks passed on the fix.', pic: { ...DETAIL, crop: [1396, 930, 1484, 870], alt: 'The error’s spread over 24 hours, then Fix #2491, Default cart currency for restored v1 carts, opened by Antigravity with all 6 checks passed, and Antigravity’s root cause.' } },
        { time: '15:02', station: 'Confirmed Sentry Resolve', title: 'Resolve in Sentry, confirmed', text: 'Once the fix ships, Resolve asks first, then changes the issue to Resolved in Sentry.', pic: { r11: 'issues/resolve-error', size: DESK, crop: [1396, 380, 1484, 1010], alt: 'Resolve this Sentry issue? Changes this issue to Resolved in Sentry. Requires event:write. Cancel and Resolve, over the error’s Activity.' } },
      ],
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Tickets, confirmed writes and security findings',
      items: [
        {
          id: 'tasks',
          eyebrow: 'UNIFIED TICKETS',
          title: 'Create and update Linear, Jira, and GitHub tickets in&nbsp;place.',
          text: 'Manage Linear, Jira, GitHub issues, and built-in Happier tasks right beside your pull requests. Create linked tickets from any error, transition statuses, and confirm every write first.',
          points: [
            'View and manage Linear, Jira Cloud, GitHub issues, and built-in Happier tasks in one place',
            'Create linked tickets straight from a production error or review finding',
            'Edit fields, transition statuses, and post comments with explicit confirmation first',
          ],
          pic: { r11: 'issues/tasks-create', size: DESK, crop: [1627, 80, 1160, 1480], alt: 'Tasks with New task open: where does it belong, with Checkout in Linear last used, Personal tasks in Happier, GitHub repositories, Linear teams and Jira projects, beside tasks from Linear, Jira, GitHub and Happier.' },
          cap: 'Create, edit, and transition tracker tickets without switching tabs.',
          disc: '0.42,0.2,1.05',
        },
        {
          id: 'source-writes',
          eyebrow: 'CONFIRMED WRITES',
          title: 'Resolve, assign, and close at the source, always&nbsp;confirmed.',
          text: 'Resolve or archive Sentry issues, suppress PostHog errors, and label or comment on GitHub; every outward write shows a confirmation sheet first and reports outcomes honestly.',
          points: [
            'Resolve or archive Sentry issues, suppress PostHog errors, and label or comment on GitHub',
            'Review the exact target scope and required permission on a confirmation sheet before every write',
            'Report write outcomes honestly, never assuming success when a remote call is uncertain',
          ],
          pic: { r11: 'issues/archive-error', size: DESK, crop: [1396, 120, 1484, 1200], alt: 'Archive this Sentry issue forever? Sets this issue to Archived forever in Sentry. This does not discard incoming events. Requires event:write. Cancel and Archive.' },
          cap: 'Every outward write to Sentry, PostHog, Linear, Jira, or GitHub confirms first.',
          disc: '0.58,0.2,1.05',
        },
        {
          id: 'security-findings',
          eyebrow: 'SECURITY TRIAGE',
          title: 'Triage Dependabot and code-scanning alerts&nbsp;honestly.',
          text: 'Turn on opt-in GitHub security alerts to inspect native open, fixed, and dismissed states, jump straight to existing Dependabot PRs, or hand a vulnerability to your agent to fix.',
          points: [
            'Enable opt-in GitHub Dependabot and code-scanning alerts with native open, fixed, and dismissed states',
            'Jump straight to existing Dependabot PRs or dispatch an agent to fix and test the upgrade',
            'Dismiss alerts on GitHub with an explicit reason and comment, clearly separated from real fixes',
          ],
          pic: { r11: 'issues/alert-dismiss', size: DESK, crop: [1400, 150, 1480, 1200], alt: 'Dependabot alert #87, path-to-regexp outputs backtracking regular expressions, High severity, with Fix, Ask and Dismiss on GitHub open: five reasons, an optional comment shown on GitHub, and Dismiss alert.' },
          cap: 'Inspect vulnerability details, dismiss with a reason, or dispatch a fix session.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'more',
      eyebrow: 'BUILT FOR DAILY TRIAGE',
      title: 'Mobile triage, linked sessions, and custom&nbsp;views.',
      lede: 'Explore how Happier works on your phone, links sessions both ways, and organizes large backlogs.',
      items: [
        { id: 'phone', label: 'Triage on phone', icon: 'phone', title: 'Inspect alerts and dispatch agents from your phone.', text: 'Review incoming production errors, read full stack traces, and kick off an investigation session from anywhere.',
          points: [
            'Read escalating Sentry, PostHog, and native exception stack traces from iOS or Android',
            'Start an investigation on your desktop or VPS directly from the mobile detail view',
            'Follow linked fix PRs, check statuses, and root-cause summaries on the go',
          ],
          pic: { r11: 'issues/detailp-error', size: PHONE, alt: 'The Sentry TypeError on a phone: Escalating, the failing frame, 1.2k events and 318 users affected, Fix #2491 with all 6 checks passed, and Investigate with Claude.' } },
        { id: 'linked', label: 'Linked both ways', icon: 'sessions', title: 'Drag entries into sessions and see live status everywhere.', text: 'Drop any issue or alert onto a session; see linked tickets in the session sidebar and live agent progress right back on the ticket.',
          points: [
            'Drag any PR, ticket, or error straight into an active coding session',
            'See linked issues in the session sidebar and live agent progress right on the entry',
            'Approve tool prompts like Allow once or Always for this session from the entry’s Session tab',
          ],
          pic: { r11: 'issues/session-pr', size: DESK, crop: [1400, 150, 1480, 1500], alt: 'Pull request #2476 with its Session tab: Fix failing checks on #2476, Codex’s findings and edits, and its request to run the WebKit e2e tests, with Allow once, Always for this session and Deny.' } },
        { id: 'views', label: 'Views, Board & Actions', icon: 'bookmark', title: 'Save custom views, switch to Board, and tailor Actions.', text: 'Filter across all connected forges and trackers, switch between List and Board, and customize each Action’s prompt, profile, and draft-vs-send behavior.',
          points: [
            'Save custom filters and pins that sync end-to-end encrypted across every device',
            'Switch between List and Board views grouped by Needs you, With an agent, and In review',
            'Customize each Action’s prompt, launch profile, and draft-in-composer vs send behavior',
          ],
          pic: { r11: 'issues/board', size: DESK, crop: [504, 0, 2376, 1800], alt: 'PRs & Issues as a Board: Needs you, With an agent, In review and Everything else, with GitHub, GitLab, Sentry, PostHog and Azure DevOps cards and the machines they run on.' } },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'WORKS ACROSS HAPPIER',
      title: 'Everything else connected to PRs &amp;&nbsp;Issues.',
      items: EXTRAS,
    },

    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'UNDER THE HOOD',
      title: 'Live source sync. Encrypted setup. Every operation is an&nbsp;Action.',
      rows: [
        {
          title: 'Sources and sync model',
          claim: 'Entries are read live from each source; nothing is mirrored into a Happier database.',
          body: 'Your reachable daemon reads PRs, issues and errors from their source on refresh, and each list says which sources are complete.',
          specs: [
            ['Forges', 'GitHub (github.com), GitLab Cloud &amp; self-managed, Bitbucket Cloud (PRs), Azure DevOps Services &amp; Server (PRs)'],
            ['Trackers', 'Linear and Jira Cloud: read, create, edit, transition, comment; GitHub issues; Happier tasks'],
            ['Stored in your Account (E2EE)', 'Native exceptions, Happier tasks, watch checkpoints'],
          ],
          pic: { ...DETAIL, crop: [507, 122, 877, 946], alt: 'The compact PRs & Issues list: 12 loaded, newest first, with GitHub pull requests, a Sentry error and a GitLab merge request, each with its reason to act.' },
          cap: 'GitHub, Sentry, and GitLab rows read live on refresh, each with its own reason to act.',
        },
        {
          title: 'Error intake',
          claim: 'Your apps’ exceptions and watched alerts arrive once, redacted at intake.',
          body: 'Native exceptions are redacted once at OTLP intake and grouped by message shape; watched Sentry and PostHog alerts reuse one Inbox item.',
          specs: [
            ['Intake', 'OTLP exceptions from your apps, secrets redacted once before storage or grouping'],
            ['Watches', 'Sentry &amp; PostHog every 300 s by default, one Inbox item per source + issue'],
            ['Regressions', 'Native exceptions return as <code>Regressed</code> in a new release'],
            ['Ownership', 'Assign native exceptions and link them to an existing tracker ticket'],
          ],
          code: {
            title: 'Error intake',
            html: `<span class="c-dim"># Your app → Happier, no external error tracker</span>
app ──OTLP──▶ Happier collector
  <span class="c-sun">redact</span>   secrets, once, before storage
  <span class="c-sun">group</span>    by message shape, not values

<span class="c-dim"># Watched Sentry / PostHog alert (default 300 s)</span>
  one Inbox item per source + issue
  waits for you unless an Action you configured starts it`,
          },
          cap: 'Redaction happens at intake, so no reader ever sees the raw secret.',
        },
        {
          title: 'Actions, CLI & webhooks',
          claim: 'Every triage operation is an Action for the app, agents, MCP and CLI.',
          body: 'Agents, MCP clients and scripts call the same Actions as the app; verified webhooks raise attention, and only your configured Actions auto-start work.',
          specs: [
            ['CLI', '<code>happier actions invoke happier.triage/actions/entries/list-v1</code> · <code>happier tasks internal create</code>'],
            ['Webhooks', 'Signed GitHub, GitLab, Bitbucket, and Azure DevOps webhooks'],
            ['Auto-start', 'Only through an Action you configured'],
          ],
          code: {
            title: 'happier · triage Actions',
            html: `<span class="c-sun">happier</span> actions invoke happier.triage/actions/entries/list-v1

<span class="c-sun">happier</span> tasks internal create \\
  --title "Default cart currency for v1 carts"

<span class="c-dim"># Same Actions as the app, agents and MCP</span>`,
          },
          cap: 'The operations you press in the app, callable from agents, MCP and the CLI.',
        },
        {
          title: 'Trust boundaries',
          claim: 'Settings sync end-to-end encrypted; provider tokens and content stay where they belong.',
          body: 'Sources, Views, pins, Session links and Actions sync encrypted; provider content stays at its source and CLI logins stay on the machine.',
          specs: [
            ['Synced (E2EE)', 'Configured sources, saved Views, pins, Session links, Action catalog'],
            ['Never stored', 'Provider PRs, issues and error bodies, read live'],
            ['Untrusted text', 'Titles, logs, advisories and comments quoted as evidence, never instructions'],
            ['Writes', 'Every outward write confirms first; agents need approval by default'],
          ],
          code: {
            title: 'Where each thing lives',
            html: `<span class="c-sun">Synced, end-to-end encrypted</span>
  configured sources · saved Views · pins
  Session links · Action catalog

<span class="c-sun">Stays at the source, read live</span>
  PRs · issues · error bodies

<span class="c-sun">Stays on the executing machine</span>
  gh CLI login`,
          },
          cap: 'The server relays encrypted settings and never holds provider content.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about PRs &amp; Issues',
      items: [
        ['Which forges, trackers and error monitors work with Happier PRs &amp; Issues?', 'Happier 0.3 ships sources for <strong>GitHub</strong> (github.com: PRs, issues, and opt-in Dependabot and code-scanning alerts), <strong>GitLab</strong> (Cloud and self-managed), <strong>Bitbucket Cloud</strong> (pull requests only), <strong>Azure DevOps</strong> (Services and Server, pull requests only), <strong>Linear</strong>, <strong>Jira Cloud</strong>, <strong>Sentry</strong> (Cloud and self-hosted), <strong>PostHog</strong>, native <strong>Happier exceptions</strong> and built-in Happier tasks. Plugins can add more sources.'],
        ['How does an entry become an agent session?', 'Press an Action on any entry. <strong>Ask</strong> and <strong>Fix</strong> draft a prompt in your composer until you press Send; <strong>Investigate</strong> and <strong>Explain this PR</strong> send right away; <strong>Review</strong> prepares the pull request’s exact head; <strong>Orchestrate this</strong> plans a large issue. The evidence comes attached, and the session runs on any agent you use, such as Claude Code, Codex or Antigravity.'],
        ['Can errors be investigated automatically?', 'Yes, when you opt in. Watched Sentry and PostHog alerts check every 5 minutes by default and reuse one Inbox item per source and issue. They wait in your Inbox unless you configure an Action that starts a session on your chosen Machine and agent.'],
        ['Does Happier copy my GitHub, Linear, Jira or Sentry data?', 'No. Entries are read live from their source through your own machine running the Happier daemon. Only configured sources, pins, saved Views, Session links and Actions sync, end-to-end encrypted. Native exceptions and Happier tasks are stored in your Account, end-to-end encrypted.'],
        ['Can I act on many entries at once?', 'Yes. Select several entries and pick an Action, then choose <strong>One session for all</strong>, <strong>A session each</strong>, or <strong>Attach to New Session</strong> to put them all in one draft. Progress shows as each one starts, you can stop it, and any start Happier could not confirm offers Try again.'],
        ['Can I create and update Linear, Jira or GitHub issues from Happier?', 'Yes. Tasks lists Linear, Jira, GitHub issues and Happier tasks beside your pull requests. Create a task where it belongs, edit, transition and comment from its detail, or make one from an error, linked to its origin. Every write confirms first.'],
        ['Does Happier handle GitHub security alerts?', 'Yes, when you turn them on. Dependabot and code-scanning alerts show GitHub’s own open, fixed and dismissed state with their history. Dismiss with a reason or reopen, open the existing Dependabot PR, or hand the alert to your agent to fix. Dismissing hides a finding; it doesn’t fix it.'],
        ['Do I need Sentry or PostHog?', 'No. Happier collects OTLP exceptions from your apps, redacts secrets at intake, and groups them as native Happier exceptions with stack traces, occurrences and release versions. A resolved exception returns as <strong>Regressed</strong> when it recurs in a new release.'],
        ['Can I triage from my phone?', 'Yes. The iOS and Android apps show the full PRs &amp; Issues inbox, saved Views, pins and stack traces. Read an alert, start an investigation on your desktop or VPS, and read the root cause when it comes back.'],
        ['Can my agent or scripts use PRs &amp; Issues?', 'Yes. Every triage operation is an Action, so agents, MCP clients and the <code>happier</code> CLI list entries, create tasks and start the same Actions you press in the app, with the same confirmations.'],
      ],
    },
  ],

  close: {
    title: 'Turn every alert and ticket into shipped&nbsp;code.',
    text: 'Join the 0.3 alpha by email or with Discord for early access and <span style="white-space:nowrap">#0-3-alpha</span> on Discord.',
    gaTitle: 'Turn every alert and ticket into shipped&nbsp;code.',
    gaText: 'Open source, MIT-licensed. Connect GitHub with your existing gh login and hand your first issue to an agent in seconds.',
  },
};
