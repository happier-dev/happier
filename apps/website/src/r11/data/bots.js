// Round 11 · Bots v9 (copy: r11/copy/bots.md, the locked Copy Sheet, used verbatim; accuracy: r11/briefs/
// bots-complete-inventory.md §1 fixes + §3). Centred hero over the Work tab → a 48px dotted wall (agents, five Channels, MCP
// tools, two balanced rows) → an 18-row feature index (`gets`, every row a jump link) → R10's living diagram (corrected copy
// and frames) → "Wake on schedules…" (`custom`, a trigger picker over a four-row admission timeline) → three alternating
// spotlights with real 2x frames (wakes, memory, workers) → "Steer and approve…" (`custom`, a neutral chat thread per
// Channel) → a five-tab showcase (`tabs`, one large frame each) → the empty-seat E2EE line-up (`seat`) → fifteen linked
// "everything else" tiles → a four-row technical ledger → ten FAQ → dusk. Custom section styles are scoped in /features/bots.
//
// Truth rules (inventory §3 Principles): only GA / DEV / EXP / PREVIEW capabilities are sold. PLAN and PROP items stay off
// the page: the inline memory diff card, a Slack custom bot identity, a first-party template set, labelled self-wakes,
// just-in-time Connect cards, @mentions, group rooms. Pause, one Send and pass-up are labelled 0.3 preview (composed checks
// still failing). Antigravity is the Google agent named on this page (owner ruling, same as the Agents page).
// Copy sources for the interactive blocks: one-time schedule copy from apps/ui/.../workflowTriggersTranslations.shared.ts
// ("Once at …", "Missed on …"); PR watch modes from packages/plugins/channels/src/sessionPullRequestWatchPolicy.ts (Off,
// Notify, Analyse, Address, Auto-fix; fix attempts default 3); chat commands from packages/plugins/channels/src/commands.ts
// (`/allow <id> [request|session]`, `/deny`, `/answer`, `/stop`, `/new`, `/resume`); binding support from apps/docs/.../
// extending/channels.mdx § Binding support and § Receipt and working feedback (Slack only); template fields from
// packages/protocol/src/bots/templates/botTemplateV1.ts; `pausedAt` (epoch ms, Bots only) from sessions/identity/sessionBotV1.ts.
// Frames: r11/media/bots (2x exports: session-orchestration-1126 work/auto frames; bot-templates r2 What's new and Make my own,
// coordination-v3 K2 Memory and T2 Participants, re-rendered with neutral names), r11/assets/lab, r11/media/agents/notch.
// Crops exclude unshipped UI: auto-A1-rc ends below the lab's per-Bot Pause switch, make-A ends above the "asks you to
// connect when it first needs it" line, living-A shows only its Habits pane (no memory diff card).
import R10_BOTS from '../engines/diagram/bots.data.js';
import { theme, onTheme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, icon as auiIcon } from '../engines/aui.js';
import { PARTICIPANTS_POLICY, POLICY_POPOVER } from '../shared/discussionCaptures.js';
import { reserveHTML } from '../engines/reserve.js';

const DESK = [2880, 1840];
const LAB = [2880, 1880];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const DASH = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M7 12h10"/></svg>';
const HOLD = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="6" width="3.4" height="12" rx="1"/><rect x="13.6" y="6" width="3.4" height="12" rx="1"/></svg>';
/** A quiet arrow link-out inside an `extras` line (the renderers take HTML). */
const more = (href, label) => `<a class="bt-more" href="${href}">${label}<span aria-hidden="true"> →</span></a>`;

/* ── The living diagram keeps r10's actors, links and flows; the words and the frames are Round 11's, corrected. ────── */
const STEPS = {
  identity: {
    label: 'Playbook', title: 'Start with rules, memory and skills',
    say: 'A Bot begins with standing instructions, a memory document you can read and reusable skills, so every run starts from your team’s standards instead of a blank prompt.',
    shot: { cap: 'bot-template', crop: [1050, 305, 1480, 880], mcrop: [1885, 690, 645, 445], alt: 'Release captain as a Bot template: its instructions, the rules from its memory and the three skills a copy gets.' },
    cap: 'Release captain’s instructions, memory rules and skills.',
  },
  machine: {
    label: 'Machine', title: 'Run where your code already lives',
    say: 'Choose the Machine and Agent that fit the job. Scout runs Claude Code on your MacBook Pro, right beside your repositories, tools and display.',
    shot: { lab: 'bots/make-A', size: LAB, crop: [962, 512, 958, 612], mcrop: [962, 555, 740, 510], alt: 'Making a Bot: it runs on a MacBook Pro with Claude Code.' },
    cap: 'Pick the Machine and the Agent, then Create.',
  },
  job: {
    label: 'Work', title: 'Delegate once, and teach as you go',
    say: 'Kick off a task yourself or wake Scout from a schedule, a pull request or a failing check. When you correct it, the rule is saved to a memory document you can read and edit.',
    shot: { lab: 'bots/living-A', size: LAB, crop: [2045, 252, 790, 880], mcrop: [2045, 252, 790, 545], alt: 'What wakes Release captain: a release-branch trigger that is on, and three suggestions from its template that stay off until you turn them on.' },
    cap: 'What wakes it: one trigger on, template suggestions off until you say so.',
  },
  away: {
    label: 'Away', title: 'Finishes routine work while you’re away',
    say: 'Scout works through the checklist and coordinates worker sessions on your machine. When it wraps up, a concise summary is waiting on your phone.',
    shot: { r11: 'bots/work-W1-top', size: DESK, crop: [1900, 186, 874, 404], mcrop: [1900, 120, 874, 603], alt: 'The Bot’s goal for the day, three of five steps done.' },
    cap: 'Its goal for the day, three of five steps done.',
    ask: {
      title: 'Pauses before anything risky ships',
      say: 'Because sending a build to testers is set to Ask first, Scout stops right there. The decision lands on your phone, and one tap lets it finish.',
      shot: { lab: 'bots/roster-A', size: LAB, crop: [86, 164, 860, 720], mcrop: [86, 230, 860, 593], alt: 'Needs you: send rc.2 to the 38 TestFlight testers, with Send to testers and Not yet.' },
      cap: 'The decision you kept for yourself, answerable in place.',
    },
  },
  reach: {
    label: 'Team', title: 'Answers in Discussions and Slack',
    say: 'Bring Scout into a team Discussion or link it to #releases. Teammates get answers backed by the same memory, within your sender and approval rules.',
    shot: { cap: 'discussion.hero', crop: [300, 592, 1512, 802], mcrop: [400, 760, 900, 620], alt: 'A Discussion where a Bot’s draft waits for you: only you see it until you press Post or Decline.' },
    cap: 'A Bot’s draft in a Discussion waits for you.',
  },
  copy: {
    label: 'Template', title: 'Hand teammates a clean copy',
    say: 'Jules makes a copy of Scout’s setup on their own Machine and connects their own accounts. Your credentials, private history and personal facts stay with you.',
    shot: { phone: 'bots.hero-phone', mcrop: [0, 820, 1179, 813], alt: 'Scout as a template on a phone: what a copy carries, with Share and Publish.' },
    cap: 'What a copy carries, and what stays yours.',
  },
};
const model = {
  ...R10_BOTS.model,
  actors: { ...R10_BOTS.model.actors, jules: { ...R10_BOTS.model.actors.jules, sub: 'their own Machine' } },
  steps: R10_BOTS.model.steps.map((st) => {
    const o = STEPS[st.id] || {};
    return { ...st, ...o, shot: o.shot || st.shot, ...(st.ask ? { ask: { ...st.ask, ...o.ask } } : {}) };
  }),
};

/* ── What wakes a Bot (#wake-sim) ──────────────────────────────────────────────────────────────────────────────────────
   Five triggers around Scout, flowing into it. Picking one plays a four-row timeline: the trigger fires, admission checks the Bot and
   its Machine, the work runs (and holds at an Ask first step when it has one), and the result lands. "Pause Scout"
   replays the same trigger as skipped (`bot_paused`, never replayed on Resume); "Machine offline" turns a scheduled run into
   "Missed", never run later. The PR trigger carries the real watch modes. Styles live in /features/bots (.bwk). */
const PR_MODES = {
  notify: { label: 'Notify', desc: 'You’re notified; the agent isn’t woken.', work: ['Agent not woken', 'You decide what happens next'], land: ['Notification on your phone', '#212 · CI failed on test:e2e'], hold: false },
  analyse: { label: 'Analyse', desc: 'The agent investigates and reports in the session, read-only.', work: ['Investigates the failure, read-only', 'Reads the logs and the diff of #212'], land: ['Report in Scout’s session', 'Flaky retry in checkout.spec.ts, with a proposed fix'], hold: false },
  address: { label: 'Address', desc: 'The agent fixes; you approve pushes and replies.', work: ['Fixes the test, then waits for you', 'Ask first: push to the branch of #212'], land: ['Needs you', 'Push the fix and reply on #212?'], hold: true },
  autoFix: { label: 'Auto-fix', desc: 'The agent fixes, pushes the PR’s branch and replies. Design questions still come to you.', work: ['Fixes, pushes and replies', 'Fix attempt 1 of 3 on #212'], land: ['CI green on #212', 'A reply on the PR explains the fix'], hold: false },
};
/* Five ways to wake Scout, laid out as a hub: the triggers sit around the Bot and flow into it. Webhook means your CI or
   backend calling the Action API with a scoped token (docs: extending/sdk § backend quickstart; secrets page "Scoped API
   tokens and webhooks for CI"); an error alert is an alert email or Slack post landing in a Channel linked to the Bot, so
   it is an ordinary allowed-sender message, not a separate monitoring integration. */
const WAKES = {
  schedule: {
    label: 'Schedule', hint: 'Fridays 16:00', icon: 'clock', pos: [50, 19], above: true, title: 'Release readiness', sub: 'Fridays 16:00 · checks CI, versions and blockers', timed: true,
    fire: ['Fri 16:00 · cron schedule', 'Release readiness starts on its own'],
    work: ['Checks CI, versions and blockers', 'Ask first: send rc.2 to 38 testers'], hold: true,
    land: ['Needs you on your phone', 'Send to testers · Not yet'],
    say: 'Fridays at 16:00 Scout checks the release, then stops at the step you kept for yourself.',
  },
  pr: {
    label: 'Pull request', hint: 'CI failed on #212', marks: ['github'], pos: [86, 40], title: 'Watch pull request #212', sub: 'Wakes on a CI failure or a PR comment, no polling', pr: true,
    fire: ['CI failed on #212', 'A watched pull request changed'],
    say: 'A watched pull request wakes the Bot only when CI fails or someone comments. The mode decides how far it goes.',
  },
  message: {
    label: 'Team message', hint: 'Slack or Discord', icon: 'chat', pos: [72, 86], title: 'Message in #releases', sub: 'A linked Slack or Discord thread starts a Workflow run',
    fire: ['Mara in #releases: “cut rc.3”', 'A Slack thread linked to Scout'],
    admit: ['Admitted', 'Bot active · sender on the allowlist'],
    work: ['Runs the Release readiness workflow', 'Same rules, same memory'], hold: false,
    land: ['Result posted back to #releases', 'In the same thread'],
    say: 'A message from an allowed sender starts a Workflow run, and its final result goes back to the conversation.',
  },
  webhook: {
    label: 'Webhook', hint: 'From your CI', icon: 'terminal', pos: [28, 86], title: 'Deploy finished', sub: 'Your pipeline calls the Action API with a scoped token',
    fire: ['POST from CI · deploy finished', 'Your pipeline calls Happier’s Action API'],
    admit: ['Admitted', 'Scoped token · not your full account'],
    work: ['Runs the post-deploy smoke test', 'iPhone 15 and Pixel 8, in parallel'], hold: false,
    land: ['Summary in Scout’s Work tab', '7 of 9 checks pass · 2 need a look'],
    say: 'A step in your CI calls the Action API with a token scoped to this job, and Scout picks up from there.',
  },
  alert: {
    label: 'Error alert', hint: 'Sentry email', icon: 'mail', pos: [14, 40], title: 'Alert in alerts@northstar.dev', sub: 'An alert email lands in a mailbox linked to Scout',
    fire: ['Sentry: TypeError spike in checkout', 'Alert email in a linked mailbox'],
    admit: ['Admitted', 'Bot active · sender allowed'],
    work: ['Investigates read-only', 'Matches the stack trace to today’s deploy'], hold: false,
    land: ['Report in Scout’s session', 'Likely cause, with a one-line fix to approve'],
    say: 'An alert that reaches a linked Channel is just another allowed message: Scout investigates and reports back.',
  },
};
const WK_ROWS = ['Trigger', 'Admission', 'Work', 'Result'];
const WK_SVG = (d) => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const WK_GLYPH = {
  clock: WK_SVG('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  terminal: WK_SVG('<path d="M9.5 6.5a3.5 3.5 0 1 1 5.2 3.06L17.5 15"/><path d="M6.6 11.8a3.5 3.5 0 1 0 4 5.2H16"/><circle cx="17.5" cy="16.5" r="2.4"/>'),
  chat: WK_SVG('<path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4.5 3.5v-3.5H4.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/><path d="M8 10h8M8 13h5"/>'),
  mail: WK_SVG('<rect x="3.5" y="6" width="17" height="12.5" rx="2.5"/><path d="m4.5 7.5 7.5 5.5 7.5-5.5"/>'),
};
// A straight wire from a trigger at (x, y) towards Scout at the centre, in a 100×100 box stretched over the hub. It starts
// clear of the trigger's disc and stops short of the face.
const wkPath = ([x, y]) => { const at = (t) => `${(x + (50 - x) * t).toFixed(2)} ${(y + (50 - y) * t).toFixed(2)}`; return `M${at(y < 30 ? 0.3 : 0.24)} L${at(y < 30 ? 0.5 : 0.66)}`; };
const wkIcon = (w, size = 22) => (w.marks ? `<span class="bwk__marks">${w.marks.map((m) => dotMark(m, w.marks.length > 1 ? size - 4 : size)).join('')}</span>` : WK_GLYPH[w.icon]);
const wakeHTML = () => `<div class="bwk" data-wk data-trig="schedule" data-mode="autoFix" data-bot="idle">
    <div class="ed-plate bwk__stage" data-palette="sand" data-disc="0.5,0.64,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="bwk__hub">
        <svg class="bwk__wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          ${Object.entries(WAKES).map(([id, w]) => `<path class="bwk__wire" data-wk-wire="${id}" d="${wkPath(w.pos)}" pathLength="100"/><path class="bwk__pulse" data-wk-pulse="${id}" d="${wkPath(w.pos)}" pathLength="100"/>`).join('')}
        </svg>
        <div class="bwk__core" aria-live="off">
          <span class="bwk__halo" aria-hidden="true"></span>
          <canvas class="bwk__face" data-wk-face aria-hidden="true"></canvas>
          <p class="bwk__name"><b>Scout</b><small>MacBook Pro · Claude Code</small></p>
          <p class="bwk__state" data-wk-state><i aria-hidden="true"></i><span>Listening</span></p>
        </div>
        <div class="bwk__trigs" role="radiogroup" aria-label="What wakes Scout">
          ${Object.entries(WAKES).map(([id, w], i) => `<button type="button" role="radio" class="bwk__node${w.above ? ' bwk__node--above' : ''}" style="--x:${w.pos[0]}%;--y:${w.pos[1]}%" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-wk-trig="${id}"><span class="bwk__glyph">${wkIcon(w)}</span><b>${esc(w.label)}</b><small>${esc(w.hint)}</small></button>`).join('')}
        </div>
      </div>
      <div class="bwk__dock">
        <div class="bwk__card" aria-label="The trigger you picked">
          <p class="bwk__trig"><span class="bwk__glyph bwk__glyph--sm" data-wk-glyph></span><span><b data-wk-title></b><small data-wk-sub></small></span></p>
          <div class="bwk__modes" data-wk-modes hidden>
            <p class="bwk__ml" id="wk-ml">When this pull request changes</p>
            <div class="bwk__mseg" role="radiogroup" aria-labelledby="wk-ml">${Object.entries(PR_MODES).map(([id, m]) => `<button type="button" role="radio" aria-checked="${id === 'autoFix'}" data-wk-mode="${id}">${m.label}</button>`).join('')}</div>
            <p class="bwk__mdesc" data-wk-mdesc></p>
          </div>
          <div class="bwk__sws">
            <label class="ed-sw bwk__sw"><input type="checkbox" data-wk-pause><span class="ed-sw__track" aria-hidden="true"></span><span>Pause Scout</span></label>
            <label class="ed-sw bwk__sw" data-wk-offwrap><input type="checkbox" data-wk-off><span class="ed-sw__track" aria-hidden="true"></span><span>Machine offline</span></label>
          </div>
          <button type="button" class="ed-bars__replay bwk__replay" data-wk-replay>${AGAIN}<span>Replay</span></button>
        </div>
        <section class="bwk__run" aria-label="What happens">
          <p class="bwk__runh"><b>This run</b><small data-wk-runsub></small></p>
          <ol class="bwk__line">
            ${WK_ROWS.map((r, i) => `<li class="bwk__row" data-wk-row="${i}" data-st="idle"><i class="bwk__dot" aria-hidden="true"></i><span><small>${r}</small>${wkRowCells(i)}</span></li>`).join('')}
          </ol>
        </section>
      </div>
    </div>
    <div class="tm__foot bwk__foot" data-quiet><p class="tm__status ed-reserve" tabindex="-1"><span aria-live="polite" data-wk-status></span>${reserveHTML(wkSays())}</p><p class="tm__note">Pausing a Bot is in preview.</p></div>
  </div>`;

const WK_SKIP_SAY = 'Skipped while Scout is paused. Work already running finishes, and this run is never replayed when you resume.';
const WK_MISS_SAY = 'This run was missed because its machine was offline at the scheduled time. It never runs late on its own: reschedule it or choose Run now.';
/* Every caption the wake demo can show; the status line reserves the longest (engines/reserve.js), so it never resizes. */
const wkSays = () => [...Object.values(WAKES).map((w) => w.say), ...Object.values(PR_MODES).map((p) => `${p.label}: ${p.desc}`), WK_SKIP_SAY, WK_MISS_SAY].filter(Boolean).map(esc);
// One run of the timeline: four rows [state, line, detail], where it ends, and the caption.
function wkPlan(trig, mode, paused, offline) {
  const w = WAKES[trig], p = w.pr ? PR_MODES[mode] : null;
  const work = p ? p.work : w.work, land = p ? p.land : w.land, hold = p ? p.hold : w.hold;
  if (paused) return { end: 'skip', rows: [['ok', ...w.fire], ['skip', 'Skipped · Bot paused', 'Scout is paused'], ['off', 'Not run', 'Running work finishes'], ['off', 'Not replayed on Resume', 'Nothing piles up']],
    say: WK_SKIP_SAY };
  if (w.timed && offline) return { end: 'miss', rows: [['ok', ...w.fire], ['skip', 'Machine offline', 'MacBook Pro was asleep at the scheduled time'], ['off', 'Not run', 'Never run later'], ['hold', 'Missed', 'Reschedule it or choose Run now']],
    say: WK_MISS_SAY };
  return { end: hold ? 'wait' : 'done', rows: [['ok', ...w.fire], ['ok', ...(w.admit || ['Admitted', 'Bot active · Machine online'])], [hold ? 'hold' : 'ok', ...work], [hold ? 'wait' : 'ok', ...land]],
    say: p ? `${p.label}: ${p.desc}` : w.say };
}
/* Each row's line and detail keep their height in the run that plays on its own (engines/reserve.js), so the page never
   moves while it plays. Every trigger's longest lines would add about 30 px on phones; a trigger you pick may move it. */
const WK_FIRST = { trig: 'schedule', mode: 'autoFix' };
const wkRowCells = (i) => {
  const row = wkPlan(WK_FIRST.trig, WK_FIRST.mode, false, false).rows[i];
  return `<b class="ed-reserve"><span data-wk-b></span>${reserveHTML([esc(row[1])])}</b><em class="ed-reserve"><span data-wk-em></span>${reserveHTML([esc(row[2])])}</em>`;
};
const WK_STATE = { idle: 'Listening', wake: 'Waking', run: 'Working', wait: 'Waiting for you', done: 'Done', skip: 'Skipped · paused', miss: 'Missed · Machine offline' };
function mountWake(sec) {
  const root = sec.querySelector('[data-wk]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const rows = qa('[data-wk-row]'), status = q('[data-wk-status]'), pause = q('[data-wk-pause]'), off = q('[data-wk-off]');
  let { trig, mode } = WK_FIRST, timers = [], started = false;
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  const setBot = (st) => { root.dataset.bot = st; q('[data-wk-state] span').textContent = WK_STATE[st]; };
  const plan = () => wkPlan(trig, mode, pause.checked, off.checked);
  const paintRow = (el, [st, b, em]) => { el.dataset.st = st; el.querySelector('[data-wk-b]').textContent = b; el.querySelector('[data-wk-em]').textContent = em; const d = el.querySelector('.bwk__dot'); d.innerHTML = st === 'ok' ? CHECK : st === 'skip' || st === 'off' ? DASH : st === 'hold' ? HOLD : ''; };
  // Replaying restarts the pulse on the picked wire: drop the class, force a style flush, add it back.
  const fire = () => { const p = q(`[data-wk-pulse="${trig}"]`); qa('[data-wk-pulse]').forEach((x) => x.classList.remove('is-go')); void p.getBoundingClientRect(); p.classList.add('is-go'); };
  const play = (anim = true) => {
    stop(); started = true;
    const P = plan();
    rows.forEach((r) => { r.dataset.st = 'idle'; });
    status.textContent = '';
    if (!anim || reduced()) { rows.forEach((r, i) => paintRow(r, P.rows[i])); setBot(P.end); status.textContent = P.say; return; }
    fire(); setBot('wake');
    const T0 = 900;
    P.rows.forEach((row, i) => {
      timers.push(setTimeout(() => { rows[i].dataset.st = 'run'; rows[i].querySelector('[data-wk-b]').textContent = row[1]; rows[i].querySelector('[data-wk-em]').textContent = ''; if (i === 2 && P.end !== 'skip' && P.end !== 'miss') setBot('run'); }, T0 + i * 760));
      timers.push(setTimeout(() => paintRow(rows[i], row), T0 + i * 760 + 520));
    });
    timers.push(setTimeout(() => { status.textContent = P.say; setBot(P.end); }, T0 + P.rows.length * 760));
  };
  const sync = () => {
    const w = WAKES[trig];
    root.dataset.trig = trig;
    q('[data-wk-title]').textContent = w.title; q('[data-wk-sub]').textContent = w.sub; q('[data-wk-runsub]').textContent = w.label;
    const g = q('[data-wk-glyph]'); g.innerHTML = wkIcon(w, 20); paintMarks(g, theme());
    q('[data-wk-modes]').hidden = !w.pr;
    q('[data-wk-mdesc]').textContent = PR_MODES[mode].desc;
    q('[data-wk-offwrap]').hidden = !w.timed;
    qa('[data-wk-trig]').forEach((b) => { const on = b.dataset.wkTrig === trig; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    qa('[data-wk-wire]').forEach((p) => p.classList.toggle('is-on', p.dataset.wkWire === trig));
    qa('[data-wk-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.wkMode === mode)));
  };
  qa('[data-wk-trig]').forEach((b) => b.addEventListener('click', () => { trig = b.dataset.wkTrig; sync(); play(); }));
  qa('[data-wk-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.wkMode; sync(); play(); }));
  q('.bwk__trigs').addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!k) return; e.preventDefault();
    const ids = Object.keys(WAKES); trig = ids[(ids.indexOf(trig) + k + ids.length) % ids.length]; sync(); play();
    q(`[data-wk-trig="${trig}"]`).focus();
  });
  pause.addEventListener('change', () => play());
  off.addEventListener('change', () => play());
  q('[data-wk-replay]').addEventListener('click', () => play());
  // Scout's real face (the app's BotFace raster) and the trigger marks repaint with the theme.
  const face = q('[data-wk-face]');
  const paint = (t) => { paintMarks(root, t); import('../engines/cast.js').then(({ paintBot }) => paintBot(face, 'scout', { size: matchMedia('(max-width: 760px)').matches ? 72 : 104, theme: t })); };
  paint(theme()); onTheme(paint);
  sync(); status.textContent = WAKES[trig].say;
  // Under reduced motion the timeline is shown whole from the start; otherwise it plays when it scrolls into view.
  if (reduced()) play(false);
  new IntersectionObserver(([e]) => { if (e.isIntersecting && !started) play(); }, { threshold: 0.35 }).observe(q('.bwk__stage'));
}

/* ── Run it from the chat (#chat-control) ──────────────────────────────────────────────────────────────────────────────
   One neutral chat thread (no vendor chrome) per Channel: a teammate asks, Slack shows its content-free status message, the
   Bot asks for approval and an allowed person answers with `/allow 3f2a` (owner opt-in; Email and GitHub approve in
   Happier), then the reply lands. Beside it, what each link supports, from channels.mdx § Binding support. There is no
   custom bot identity: replies come from your Channel bot. Styles live in /features/bots (.bcc). */
const CC = {
  slack: { name: 'Slack', where: '#releases', kind: 'Channel thread', who: 'Mara', status: true, chat: true,
    caps: { files: true, perThread: true, start: false, status: true } },
  discord: { name: 'Discord', where: '#release-0-3', kind: 'Channel', who: 'Mara', status: false, chat: true,
    caps: { files: true, perThread: true, start: true, status: false } },
  telegram: { name: 'Telegram', where: 'Ops on-call', kind: 'Forum topic', who: 'Mara', status: false, chat: true,
    caps: { files: true, perThread: true, start: true, status: false } },
  email: { name: 'Email', where: 'releases@northstar.dev', kind: 'Mailbox', who: 'Mara', status: false, chat: false,
    caps: { files: true, perThread: true, start: true, status: false } },
  github: { name: 'GitHub', where: 'northstar/app · PR #212', kind: 'Pull request', who: 'Mara', status: false, chat: false, poll: true,
    caps: { files: false, perThread: false, start: false, status: false } },
};
const CC_CAPS = [
  ['files', 'Files in', 'Text only'],
  ['perThread', 'A session per thread', 'One session for the link'],
  ['start', 'The Bot starts new threads', 'Replies in existing threads'],
  ['status', 'Live status message', 'Ordinary replies'],
];
const ccLabel = (p) => `${p.name} · ${p.where}`;
/* The chat-control captions; the status line reserves the longest (engines/reserve.js), so it never resizes. */
const CC_SAY = {
  idle: 'Link a conversation to a Bot and run it from there.',
  ask: (P) => `${ccLabel(P)}: a teammate asks Scout without opening Happier.`,
  wait: (P) => (P.chat ? 'Scout waits. An allowed person answers in the thread with /allow; approvals from the chat are opt-in, one request or the whole session.' : `Scout waits. ${P.name} approvals happen in Happier, on any device.`),
  done: (P) => (P.chat ? `Approved from ${P.name} with /allow. Scout finished, and the reply landed in the same thread.` : `Approved in Happier. Scout finished, and the reply landed back in ${P.name}.`),
};
const ccSays = () => [CC_SAY.idle, ...Object.values(CC).flatMap((P) => [CC_SAY.ask(P), CC_SAY.wait(P), CC_SAY.done(P)])].map(esc);
const ccSteps = (id) => {
  const p = CC[id];
  const ask = id === 'github' ? '@scout why did CI fail on this PR?' : id === 'email' ? 'Is the rc.2 build healthy? Can it go to testers?' : '@Scout is the rc.2 build healthy?';
  const out = [{ k: 'you', text: ask }];
  if (p.status) out.push({ k: 'status', steps: ['Received', 'Working', 'Waiting for approval'] });
  out.push({ k: 'bot', text: id === 'github' ? 'test:e2e failed on a flaky retry in checkout.spec.ts. I have a one-line fix ready.' : 'Smoke tests pass on the iPhone 15 and Pixel 8. rc.2 is ready for the 38 testers.' });
  out.push(p.chat
    ? { k: 'ask', text: id === 'github' ? 'Push the fix to this branch?' : 'Send rc.2 to the 38 TestFlight testers?', cmd: '/allow 3f2a' }
    : { k: 'askapp', text: id === 'github' ? 'Push the fix to this branch?' : 'Send rc.2 to the 38 TestFlight testers?' });
  return out;
};
const ccDone = (id) => (id === 'github' ? 'Pushed the fix. CI is green on #212.' : 'Sent. rc.2 is on TestFlight for 38 testers.');
const ccItem = (s) => {
  if (s.k === 'you') return `<div class="bcc__msg"><span class="bcc__av" aria-hidden="true">M</span><p><b>Mara</b><span>${esc(s.text)}</span></p></div>`;
  if (s.k === 'status') return `<p class="bcc__status" data-cc-status><i></i><span>${s.steps[0]}</span><small>no message content is shown</small></p>`;
  if (s.k === 'bot') return `<div class="bcc__msg bcc__msg--bot"><span class="bcc__av" aria-hidden="true"><canvas data-dot-icon="bot" data-size="18"></canvas></span><p><b>Scout <em>Bot</em></b><span>${esc(s.text)}</span></p></div>`;
  if (s.k === 'ask') return `<div class="bcc__ask" data-cc-ask><p class="bcc__askh"><i></i>Needs approval · ${esc(s.text)}</p><p class="bcc__askc">Reply <code>/allow 3f2a</code> or <code>/deny 3f2a</code></p></div><button type="button" class="bcc__you" data-cc-allow><span class="bcc__av" aria-hidden="true">Y</span><code>${esc(s.cmd)}</code><small>Send</small></button>`;
  return `<div class="bcc__ask" data-cc-ask><p class="bcc__askh"><i></i>Needs approval · ${esc(s.text)}</p><p class="bcc__askc">Waits in Needs you, in Happier and on your phone</p></div><button type="button" class="bcc__you bcc__you--app" data-cc-allow><span class="bcc__av" aria-hidden="true">Y</span><span>Approve in Happier</span></button>`;
};
/* What sync() draws for a channel, shared by the server HTML (Slack, before the walkthrough) and the mount, so the window
   and its side list have their final height before the script arrives. */
const ccCmds = (P) => (P.chat
  ? `<span>In this thread</span>${['/allow', '/deny', '/answer', '/stop', '/new', '/resume'].map((c) => `<code>${c}</code>`).join('')}`
  : `<span>Approvals and answers</span>wait in Needs you, in Happier and on your phone`);
const ccCap = (id, k) => {
  const P = CC[id];
  const [, yes, no] = CC_CAPS.find((c) => c[0] === k);
  const on = P.caps[k];
  const small = k === 'files' && !on ? (P.poll ? 'polling, no webhook' : '') : k === 'status' && on ? 'received · working · finished' : k === 'start' && on ? (id === 'email' ? 'a new email thread' : id === 'telegram' ? 'a forum topic' : 'a public thread') : '';
  return { on, icon: on ? CHECK : DASH, b: on ? yes : no, small };
};
const ccCapHTML = (id, k) => { const c = ccCap(id, k); return `<li data-cc-cap="${k}"${c.on ? ' data-on' : ''}><i>${c.icon}</i><span><b>${esc(c.b)}</b><small>${esc(c.small)}</small></span></li>`; };
const chatHTML = () => `<div class="bcc" data-cc data-p="slack">
    <div class="tm__top" data-quiet>
      <div class="seg bcc__segs" role="radiogroup" aria-label="Channel">
        ${Object.entries(CC).map(([id, p], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-cc-p="${id}">${dotMark(id, 16)}${p.name}</button>`).join('')}
      </div>
      <button type="button" class="ed-bars__replay" data-cc-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate bcc__stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="bcc__win" aria-label="A linked conversation with a Bot">
        <div class="bcc__bar"><span data-cc-mark>${dotMark('slack', 20)}</span><span class="bcc__ttl"><b data-cc-where>#releases</b><small data-cc-kind>Slack · Channel thread · linked to Scout</small></span></div>
        <div class="bcc__feed" role="log" aria-label="The conversation"><div class="bcc__items" data-cc-feed></div></div>
        <p class="bcc__cmds" data-cc-cmds>${ccCmds(CC.slack)}</p>
      </figure>
      <aside class="bcc__side" aria-label="What this link supports">
        <p class="ts__h" data-cc-cap-h>Slack link supports</p>
        <ul class="bcc__caps">${CC_CAPS.map(([k]) => ccCapHTML('slack', k)).join('')}</ul>
        <p class="ts__h">Every link has</p>
        <ul class="bcc__ctl">
          <li><b>Who can talk to it</b><small>an allowlist of people</small></li>
          <li><b>Permission ceiling</b><small>per conversation</small></li>
          <li><b>Replies only or Mirror Session</b><small>what goes back</small></li>
          <li><b>Pause</b><small>nothing is deleted</small></li>
        </ul>
      </aside>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve" tabindex="-1"><span aria-live="polite" data-cc-say>${esc(CC_SAY.idle)}</span>${reserveHTML(ccSays())}</p><p class="tm__note">Approving from the chat is off until you turn it on.</p></div>
  </div>`;

function mountChat(sec) {
  const root = sec.querySelector('[data-cc]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const feed = q('[data-cc-feed]'), say = q('[data-cc-say]');
  let p = 'slack', timers = [], visible = false, started = false, waiting = false, auto = 0;
  const paint = (el) => { paintMarks(el, theme()); import('../engines/doticon.js').then(({ paintDotIcon, DOT_ICONS }) => el.querySelectorAll('canvas[data-dot-icon]').forEach((c) => paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size: +c.dataset.size, theme: theme(), pitch: 1.8, depth: 0.9, accent: 0.5 }))); };
  const stop = () => { timers.forEach(clearTimeout); timers = []; clearTimeout(auto); };
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const add = (html) => {
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    [...tmp.children].forEach((el) => { if (!reduced()) { el.classList.add('is-new'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-new'))); } feed.appendChild(el); });
    paint(feed);
  };
  const setStatus = (t) => { const s = q('[data-cc-status] span'); if (s) s.textContent = t; };
  const approve = () => {
    if (!waiting) return; waiting = false; clearTimeout(auto);
    const btn = q('[data-cc-allow]'), card = q('[data-cc-ask]');
    if (btn) { btn.disabled = true; btn.dataset.sent = ''; }
    if (card) card.dataset.done = '';
    if (document.activeElement === btn) say.parentElement.focus();
    setStatus('Finished'); q('[data-cc-status]')?.setAttribute('data-done', '');
    add(`<div class="bcc__msg bcc__msg--bot"><span class="bcc__av" aria-hidden="true"><canvas data-dot-icon="bot" data-size="18"></canvas></span><p><b>Scout <em>Bot</em></b><span>${esc(ccDone(p))}</span></p></div>`);
    say.textContent = CC_SAY.done(CC[p]);
  };
  const sync = () => {
    const P = CC[p];
    root.dataset.p = p;
    qa('[data-cc-p]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ccP === p)));
    const m = q('[data-cc-mark]'); m.innerHTML = dotMark(p, 20); paint(m);
    q('[data-cc-where]').textContent = P.where; q('[data-cc-kind]').textContent = `${P.name} · ${P.kind} · linked to Scout`;
    q('[data-cc-cap-h]').textContent = `${P.name} link supports`;
    q('[data-cc-cmds]').innerHTML = ccCmds(P);
    qa("[data-cc-cap]").forEach((li) => {
      const c = ccCap(p, li.dataset.ccCap);
      li.toggleAttribute('data-on', c.on); li.querySelector('i').innerHTML = c.icon;
      li.querySelector('b').textContent = c.b;
      li.querySelector('small').textContent = c.small;
    });
  };
  const play = () => {
    stop(); started = true; waiting = false; feed.innerHTML = '';
    const steps = ccSteps(p), P = CC[p];
    say.textContent = CC_SAY.ask(P);
    if (reduced()) {
      steps.forEach((s) => add(ccItem(s))); if (P.status) setStatus('Waiting for approval');
      waiting = true; armAsk(); return;
    }
    let t = 400;
    steps.forEach((s) => {
      later(() => {
        add(ccItem(s));
        if (s.k === 'status') { later(() => setStatus('Working'), 700); later(() => setStatus('Waiting for approval'), 1900); }
        if (s.k === 'ask' || s.k === 'askapp') { waiting = true; armAsk(); say.textContent = CC_SAY.wait(P); }
      }, t);
      t += s.k === 'status' ? 2400 : 1100;
    });
  };
  function armAsk() {
    const b = q('[data-cc-allow]'); if (b && !b.dataset.armed) { b.dataset.armed = ''; b.addEventListener('click', approve); }
    clearTimeout(auto);
    if (reduced() || !visible) return;
    auto = setTimeout(() => { const btn = q('[data-cc-allow]'); if (!btn || !waiting) return; btn.classList.add('is-press'); auto = setTimeout(approve, 380); }, 4200);
  }
  qa('[data-cc-p]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.ccP === p) return; p = b.dataset.ccP; sync(); play(); }));
  q('.bcc__segs').addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!k) return; e.preventDefault();
    const ids = Object.keys(CC); p = ids[(ids.indexOf(p) + k + ids.length) % ids.length]; sync(); play(); q(`[data-cc-p="${p}"]`).focus();
  });
  q('[data-cc-replay]').addEventListener('click', play);
  sync(); say.textContent = CC_SAY.idle;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !started) play(); else if (visible && waiting) armAsk(); else if (!visible) clearTimeout(auto); }, { threshold: 0.35 }).observe(q('.bcc__stage'));
}


/* ── Memory receipts with Undo (#memory-receipts) ───────────────────────────────────────────────────────────────────────
   The plan's C6 journey with the app's own strings (memoryContext.memory, questions): an answered question marked
   "Applies from now on" offers Remember this → the Save as decision sheet, seeded with the question, the chosen answer and
   its source → a similar saved fact asks Update it / Replace it / Keep both, and the main button names the effect → the
   question card says Saved and the decision lands in the Memory document, approved by you → Forget leaves a
   "Forgot 1 fact · Undo" notice, and Undo puts the row back in place. Styles live in /features/bots (.bmr). */
const MR_OLD = { text: 'Builds go to all 38 testers on Fridays', reason: 'Testers expect a build every week', who: 'approved by Ana', when: 'Mar 3' };
const MR_NEW = { text: 'Only the internal team gets a build until the smoke test passes', reason: 'Check 7 clears the app’s data', who: 'approved by you', when: 'Just now' };
const MR_KEEP = { text: 'Retry cap: 5 attempts, backoff from 800 ms, jitter', reason: 'Deploys drain for up to 8 s', who: 'approved by you', when: 'Oct 18' };
const MR_CHOICES = {
  update: { label: 'Update it', hint: 'Corrects the saved fact. Its source and approval stay.', cta: 'Update decision' },
  replace: { label: 'Replace it', hint: 'The saved fact moves to history. Agents only see the new one.', cta: 'Replace decision' },
  both: { label: 'Keep both', hint: 'Saves the new fact next to the saved one.', cta: 'Keep both' },
};
// The app's own glyphs for these surfaces (Phosphor names in apps/ui): seal-check, dots-three, pencil, trash, quotes, archive.
const MR_SVG = (d, s = 16, w = 1.7) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MR_SEAL = MR_SVG('<path d="M12 3.2l2.2 1.6 2.7-.1.8 2.6 2.2 1.6-.9 2.6.9 2.6-2.2 1.6-.8 2.6-2.7-.1L12 20.8l-2.2-1.6-2.7.1-.8-2.6-2.2-1.6.9-2.6-.9-2.6 2.2-1.6.8-2.6 2.7.1z"/><path d="m8.8 12.2 2.2 2.2 4.2-4.4"/>');
const MR_DOTS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';
const MR_PEN = MR_SVG('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>', 15);
const MR_TRASH = MR_SVG('<path d="M4.5 6.5h15M9.5 6.5V4.5h5v2M6.5 6.5l1 13h9l1-13"/>', 15);
const MR_QUOTE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10 6H5.5A1.5 1.5 0 0 0 4 7.5V12a1.5 1.5 0 0 0 1.5 1.5H8.5c0 2.2-1.2 3.6-3.5 4.2l.6 1.6C9 18.5 10 16 10 12.5zM20 6h-4.5A1.5 1.5 0 0 0 14 7.5V12a1.5 1.5 0 0 0 1.5 1.5h3c0 2.2-1.2 3.6-3.5 4.2l.6 1.6c3.4-.8 4.4-3.3 4.4-6.8z"/></svg>';
const MR_NOTE = MR_SVG('<path d="M6.5 3.5h7l4 4v13h-11z"/><path d="M13.5 3.5v4h4M9 12.5h6M9 16h6"/>', 15);
const MR_ARCHIVE = MR_SVG('<rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>', 15);
// What the line under the window says at each step; it keeps the longest one's height (engines/reserve.js).
const MR_SAY = {
  ask: 'Release captain asked, you answered, and the answer applies from now on. Remember this turns it into a decision you can read.',
  sheet: 'The sheet arrives filled in from the question, your answer and its source. A similar decision is already saved, so you choose what happens to it.',
  replace: 'Saved as a decision. The Friday rule moved to history, so agents only load the new line.',
  update: 'Updated in place. The decision keeps Ana’s original source and approval.',
  both: 'Saved next to the Friday rule. Both lines load, so keep both only when both are true.',
  forget: 'Forgotten facts go to the archive, never deleted. Undo puts it back where it was.',
  undo: 'Back in place, with its reason, source and approver unchanged.',
};
/* The demo is one desktop Session window, drawn from the app's own components: the transcript with the answered
   question card (AskUserQuestionView: "Answered by you", the answer, "Applies from now on" and a small secondary Remember
   this button), the Save as decision sheet anchored to that button (SaveMemoryDecisionSheet + MemoryDuplicateChoice), and
   the Work › Memory pane on the right (SessionMemorySection → MemoryDocumentBody rows: seal, fact, reason · approval,
   time, "⋯" with Edit and Forget). Forget raises the app's notice "Forgot 1 fact · Undo". */
const memoryHTML = () => `<div class="bmr" data-mr data-st="ask">
    <div class="tm__top" data-quiet>
      <p class="bmr__steps" aria-hidden="true"><span data-s="ask"><i>1</i>Answer</span><span data-s="sheet"><i>2</i>Save</span><span data-s="saved"><i>3</i>In memory</span><span data-s="undo"><i>4</i>Forget · Undo</span></p>
      <button type="button" class="ed-bars__replay" data-mr-replay>${AGAIN}<span>Start over</span></button>
    </div>
    <div class="ed-plate bmr__stage" data-palette="sand" data-disc="0.5,0.62,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="aui aui--split bmr__app" aria-label="Release captain, a Bot, with its memory open beside the session">
        <div class="aui__main bmr__main">
          ${auiHead({ title: 'Release captain', sub: 'MacBook Pro · Claude Code' })}
          <div class="aui-feed bmr__feed"><div class="aui-feed__in">
            ${auiYou('Run the smoke tests on rc.2, then get build 412 onto TestFlight.')}
            ${auiTools([{ g: 'terminal', name: 'Bash', detail: 'Smoke test on iPhone 15' }, { g: 'terminal', name: 'Bash', detail: 'Smoke test on Pixel 8' }])}
            ${auiSay('Smoke tests pass on the iPhone 15 and Pixel 8. One question before I upload build 412.')}
            <div class="bmr__tool" role="group" aria-label="An answered question">
              <p class="bmr__sh">${auiIcon('check', 15)}<b>Answered by you</b></p>
              <p class="bmr__qa"><small>Who gets rc.2 on TestFlight?</small><b>Internal team only. External testers wait for rc.3.</b></p>
              <p class="bmr__tf"><span>Applies from now on</span><button type="button" class="aui-btn bmr__btn" data-mr-remember>Remember this</button></p>
            </div>
            ${auiSay('Uploading build 412 for the internal team.')}
          </div></div>
          ${auiComposer({ placeholder: 'Message Release captain', chips: [{ g: 'm:claude', label: 'Claude Code' }] })}
          <section class="bmr__sheet" data-mr-sheet aria-label="Save as decision" hidden>
            <p class="bmr__sheeth">${MR_SEAL}<span><b>Save as decision</b><small>Saves to this session’s memory</small></span></p>
            <div class="bmr__sheetb">
              <div class="bmr__dup">
                <p class="bmr__duph">This memory already has something similar</p>
                <p class="bmr__dupf"><span>Similar</span><b>${MR_OLD.text}</b><small>${MR_OLD.who} · ${MR_OLD.when}</small></p>
                <p class="bmr__lbl">With the saved fact</p>
                <div class="bmr__seg" role="radiogroup" aria-label="With the saved fact">
                  ${Object.entries(MR_CHOICES).map(([id, c]) => `<button type="button" role="radio" aria-checked="${id === 'replace'}" tabindex="${id === 'replace' ? 0 : -1}" data-mr-choice="${id}">${c.label}</button>`).join('')}
                </div>
                <p class="bmr__hint" data-mr-hint></p>
              </div>
              <p class="bmr__field"><span>Decision</span><b>${MR_NEW.text}</b></p>
              <p class="bmr__field"><span>Reason</span><b>${MR_NEW.reason}, so testers wait for a passing build.</b></p>
              <p class="bmr__src">${MR_QUOTE}<span><small>Source · this answer</small>Who gets rc.2 on TestFlight? Internal team only.</span></p>
              <p class="bmr__exp"><span>Expires</span><span class="bmr__seg bmr__seg--sm" aria-hidden="true"><i data-on>Never</i><i>On a date</i></span></p>
            </div>
            <p class="bmr__foot"><small>Approved by you, now</small><button type="button" class="aui-btn aui-btn--text" data-mr-cancel>Cancel</button><button type="button" class="aui-btn aui-btn--primary" data-mr-save>Replace decision</button></p>
          </section>
        </div>
        <aside class="aui__side bmr__side" data-mr-doc aria-label="Release captain’s memory">
          <p class="bmr__sideh"><b>Memory</b><small data-mr-count></small></p>
          <p class="bmr__group">Decisions <span data-mr-n></span></p>
          <ul class="bmr__rows" data-mr-rows></ul>
          <p class="bmr__group">Notes <span>1</span></p>
          <ul class="bmr__rows"><li class="bmr__row">${MR_NOTE}<span><b>Pixel 8 smoke tests run on build-vps</b><small>From Smoke test on Pixel 8 · Oct 12</small></span></li></ul>
          <p class="bmr__arch" data-mr-arch hidden>${MR_ARCHIVE}<span><b>Archive</b><small>Replaced and forgotten facts. Searchable, never loaded.</small></span></p>
        </aside>
        <div class="bmr__toast" data-mr-notice role="status" hidden><span>Forgot 1 fact</span><button type="button" data-mr-undo>Undo</button></div>
      </figure>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve" aria-live="polite" tabindex="-1" data-mr-say><span data-mr-say-t></span>${reserveHTML(Object.values(MR_SAY).map(esc))}</p><p class="tm__note">A Bot’s own memory edits wait for your approval, like any Ask first action.</p></div>
  </div>`;

function mountMemory(sec) {
  const root = sec.querySelector('[data-mr]');
  if (!root) return;
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const say = q('[data-mr-say]'), sayT = q('[data-mr-say-t]'), rowsEl = q('[data-mr-rows]'), sheet = q('[data-mr-sheet]'), notice = q('[data-mr-notice]'), arch = q('[data-mr-arch]');
  const remember = q('[data-mr-remember]'), save = q('[data-mr-save]');
  let choice = 'replace', rows = [], history = 0, forgotten = null, undone = false, auto = 0, glow = 0, touched = false, started = false, menuAt = -1;

  const rowHTML = (r, i) => `<li class="bmr__row${r.fresh ? ' is-fresh' : ''}" data-i="${i}">${MR_SEAL}<span><b>${esc(r.text)}</b><small>${esc(r.who)} · ${esc(r.when)}</small></span><button type="button" class="bmr__more" data-mr-more="${i}" aria-haspopup="menu" aria-expanded="${menuAt === i}" aria-label="More for: ${esc(r.text)}">${MR_DOTS}</button>${menuAt === i ? `<span class="aui-pop bmr__menu" role="menu"><button type="button" role="menuitem" class="aui-pop__it" data-mr-edit>${MR_PEN}<span>Edit</span></button><button type="button" role="menuitem" class="aui-pop__it is-danger" data-mr-forget="${i}">${MR_TRASH}<span>Forget</span></button></span>` : ''}</li>`;
  const paintRows = () => {
    rowsEl.innerHTML = rows.map(rowHTML).join('');
    q('[data-mr-n]').textContent = rows.length;
    q('[data-mr-count]').textContent = `Always remembered: ${rows.length} ${rows.length === 1 ? 'fact' : 'facts'}`;
    arch.hidden = !(history || forgotten);
    rowsEl.querySelectorAll('[data-mr-more]').forEach((b) => b.addEventListener('click', () => { touch(); openMenu(+b.dataset.mrMore); }));
    rowsEl.querySelectorAll('[data-mr-forget]').forEach((b) => b.addEventListener('click', () => { touch(); forget(+b.dataset.mrForget); }));
    rowsEl.querySelectorAll('[data-mr-edit]').forEach((b) => b.addEventListener('click', () => { touch(); menuAt = -1; paintRows(); }));
    // A new or restored row arrives with a soft wash that fades, like the app's MemoryFactArrival.
    rows.forEach((r) => { r.fresh = false; });
    clearTimeout(glow); glow = setTimeout(() => rowsEl.querySelectorAll('.is-fresh').forEach((li) => li.classList.remove('is-fresh')), 1800);
  };
  const openMenu = (i) => { menuAt = menuAt === i ? -1 : i; paintRows(); };
  const setStage = (st) => { root.dataset.st = st; sheet.hidden = st !== 'sheet'; };
  const reset = () => {
    clearTimeout(auto); choice = 'replace'; history = 0; forgotten = null; undone = false; menuAt = -1;
    rows = [{ ...MR_OLD }, { ...MR_KEEP }];
    paintRows(); notice.hidden = true; setStage('ask');
    remember.disabled = false; remember.textContent = 'Remember this'; delete remember.dataset.done;
    syncChoice();
    sayT.textContent = MR_SAY.ask;
    arm();
  };
  const syncChoice = () => {
    qa('[data-mr-choice]').forEach((b) => { const on = b.dataset.mrChoice === choice; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    q('[data-mr-hint]').textContent = MR_CHOICES[choice].hint;
    save.textContent = MR_CHOICES[choice].cta;
  };
  const openSheet = () => {
    setStage('sheet'); remember.disabled = true;
    sayT.textContent = MR_SAY.sheet;
    arm();
  };
  const closeSheet = () => { setStage('ask'); remember.disabled = false; remember.focus(); };
  const doSave = () => {
    const fresh = { ...MR_NEW, fresh: true };
    if (choice === 'replace') { rows = [fresh, { ...MR_KEEP }]; history = 1; }
    else if (choice === 'update') { rows = [{ ...MR_NEW, who: 'approved by Ana', when: 'Mar 3', fresh: true }, { ...MR_KEEP }]; }
    else rows = [fresh, { ...MR_OLD }, { ...MR_KEEP }];
    menuAt = -1; paintRows(); setStage('saved');
    remember.disabled = true; remember.textContent = 'Saved'; remember.dataset.done = '';
    sayT.textContent = MR_SAY[choice];
    if (document.activeElement === save) say.focus();
    arm();
  };
  const forget = (i) => {
    if (forgotten) return;
    const li = rowsEl.querySelector(`[data-i="${i}"]`);
    forgotten = { row: rows[i], i }; menuAt = -1;
    const done = () => { rows = rows.filter((_, k) => k !== i); paintRows(); };
    if (li && !reduced()) { li.classList.add('is-leaving'); li.querySelector('.bmr__menu')?.remove(); setTimeout(done, 320); } else done();
    notice.hidden = false; setStage('undo');
    sayT.textContent = MR_SAY.forget;
    arm();
  };
  const undo = () => {
    if (!forgotten) return;
    rows = [...rows.slice(0, forgotten.i), { ...forgotten.row, fresh: true }, ...rows.slice(forgotten.i)];
    forgotten = null; undone = true; paintRows(); notice.hidden = true; setStage('saved');
    sayT.textContent = MR_SAY.undo;
    say.focus();
    clearTimeout(auto);
  };
  // A light self-run when nobody touches it: each step presses the next control after a pause.
  function arm() {
    clearTimeout(auto);
    if (touched || reduced() || !started) return;
    const st = root.dataset.st, last = rows.length - 1;
    const press = (btn, next, wait = 3400) => { auto = setTimeout(() => { btn?.classList.add('is-press'); auto = setTimeout(() => { btn?.classList.remove('is-press'); next(); }, 380); }, wait); };
    if (st === 'ask') press(remember, openSheet);
    else if (st === 'sheet') press(save, doSave);
    else if (st === 'saved' && !undone && menuAt < 0) press(rowsEl.querySelector(`[data-mr-more="${last}"]`), () => { openMenu(last); arm(); });
    else if (st === 'saved' && !undone) press(rowsEl.querySelector(`[data-mr-forget="${menuAt}"]`), () => forget(menuAt), 1100);
    else if (st === 'undo') press(q('[data-mr-undo]'), undo);
  }
  const touch = () => { touched = true; clearTimeout(auto); };
  remember.addEventListener('click', () => { touch(); openSheet(); });
  save.addEventListener('click', () => { touch(); doSave(); });
  q('[data-mr-cancel]').addEventListener('click', () => { touch(); closeSheet(); });
  q('[data-mr-undo]').addEventListener('click', () => { touch(); undo(); });
  qa('[data-mr-choice]').forEach((b) => b.addEventListener('click', () => { touch(); choice = b.dataset.mrChoice; syncChoice(); }));
  q('.bmr__seg[role="radiogroup"]').addEventListener('keydown', (e) => {
    const k = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!k) return; e.preventDefault(); touch();
    const ids = Object.keys(MR_CHOICES); choice = ids[(ids.indexOf(choice) + k + ids.length) % ids.length]; syncChoice(); q(`[data-mr-choice="${choice}"]`).focus();
  });
  root.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (menuAt >= 0) { menuAt = -1; paintRows(); } else if (root.dataset.st === 'sheet') closeSheet(); });
  q('[data-mr-replay]').addEventListener('click', () => { touched = false; reset(); });
  const face = document.createElement('canvas'); face.setAttribute('aria-hidden', 'true'); q('.aui-head__mark').append(face);
  const paintFace = (t) => import('../engines/cast.js').then(({ paintBot }) => paintBot(face, 'scout', { size: 28, theme: t }));
  paintFace(theme()); onTheme(paintFace);
  reset();
  new IntersectionObserver(([e]) => { const was = started; started = e.isIntersecting; if (started && !was) arm(); else if (!started) clearTimeout(auto); }, { threshold: 0.35 }).observe(q('.bmr__stage'));
}

/* ── A name, a face and a place in your sidebar (#identity) ─────────────────────────────────────────────────────────────
   Left: the app's "Choose a face" picker (BotFacePicker: Body tiles, the note "Seeded from this Bot; only its face changes.")
   above the Bot it dresses, with the Bot motion setting (Settings › Appearance: Lively | Reactions only | Still). Faces are the
   real BotFace rasters (cast.js paintBot). Right: the Bots group at the top of My work (lab list-B, cropped to the rail). */
const ID_FACES = [['scout', 'Crab'], ['pip', 'Squid'], ['cleo', 'Cat'], ['atlas', 'Robot'], ['fern', 'Bean'], ['nova', 'UFO'], ['echo', 'Ghost'], ['remy', 'Pup']];
const ID_MOTION = [['lively', 'Lively'], ['reactions', 'Reactions only'], ['still', 'Still']];
/** A crop of a 2880×1880 lab frame as plain markup: margins in % of the box width keep it fluid at any size. */
const labCrop = (name, [x, y, w, h], alt) => {
  const img = (t) => `<img class="t-${t}" src="/r11/assets/lab/${name}-${t}.webp" alt="" loading="lazy" decoding="async" style="width:${(2880 / w * 100).toFixed(3)}%;margin-left:${(-x / w * 100).toFixed(3)}%;margin-top:${(-y / w * 100).toFixed(3)}%">`;
  return `<div class="bt-crop" role="img" aria-label="${esc(alt)}" style="aspect-ratio:${w}/${h}">${img('dark')}${img('light')}</div>`;
};
const identityHTML = () => `<div class="bid" data-bid data-motion="lively">
  <div class="bid__win aui">
    <div class="bid__who">
      <span class="bid__face" data-bid-face aria-hidden="true"></span>
      <span class="bid__name"><b>Release captain</b><small>Gets each release out the door: notes, checks, builds and the go/no-go call with you.</small></span>
    </div>
    <div class="bid__pick">
      <p class="bid__t">Choose a face</p>
      <div class="bid__bodies" role="radiogroup" aria-label="Body">${ID_FACES.map(([id, label], i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-bid-body="${id}"><span data-bid-tile="${id}" aria-hidden="true"></span><small>${label}</small></button>`).join('')}</div>
      <p class="bid__note">Seeded from this Bot; only its face changes. Or ask it to draw its own: “make yourself a cat”.</p>
    </div>
    <div class="bid__motion">
      <p class="bid__t">Bot motion</p>
      <span class="ed-seg" role="radiogroup" aria-label="Bot motion">${ID_MOTION.map(([id, label], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-bid-motion="${id}">${label}</button>`).join('')}</span>
    </div>
  </div>
  <figure class="bid__roster">
    ${labCrop('bots/list-B', [124, 272, 520, 1036], 'The Bots group at the top of My work: Release captain with two workers running, Support desk waiting on a refund reply, Dependency gardener blocked on a GitHub sign-in, PR reviewer with two workers, CI fixer idle, Docs keeper and Machine caretaker.')}
    <figcaption>Bot faces show what’s happening at the top of My work. Choose a scrolling row or a grid, or hide the faces in the View menu.</figcaption>
  </figure>
</div>`;

function mountIdentity(root) {
  const bid = root.querySelector('[data-bid]'); if (!bid) return;
  const big = document.createElement('canvas'); big.setAttribute('aria-hidden', 'true'); bid.querySelector('[data-bid-face]').append(big);
  const tiles = [...bid.querySelectorAll('[data-bid-tile]')].map((el) => { const c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); el.append(c); return [el.dataset.bidTile, c]; });
  let body = 'scout';
  const small = () => matchMedia('(max-width: 760px)').matches;
  const paint = (t) => import('../engines/cast.js').then(({ paintBot }) => {
    paintBot(big, body, { size: small() ? 76 : 96, theme: t });
    tiles.forEach(([id, c]) => paintBot(c, id, { size: small() ? 30 : 36, theme: t }));
  });
  const radios = [...bid.querySelectorAll('[data-bid-body]')];
  const pick = (id, focus) => {
    body = id;
    radios.forEach((r) => { const on = r.dataset.bidBody === id; r.setAttribute('aria-checked', String(on)); r.tabIndex = on ? 0 : -1; if (on && focus) r.focus(); });
    import('../engines/cast.js').then(({ paintBot }) => paintBot(big, body, { size: small() ? 76 : 96, theme: theme() }));
    if (bid.dataset.motion !== 'still' && !reduced()) { bid.classList.remove('is-hop'); void bid.offsetWidth; bid.classList.add('is-hop'); }
  };
  radios.forEach((r) => r.addEventListener('click', () => pick(r.dataset.bidBody)));
  bid.querySelector('.bid__bodies').addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!k) return; e.preventDefault();
    const i = ID_FACES.findIndex(([id]) => id === body); pick(ID_FACES[(i + k + ID_FACES.length) % ID_FACES.length][0], true);
  });
  bid.querySelectorAll('[data-bid-motion]').forEach((b) => b.addEventListener('click', () => {
    bid.dataset.motion = b.dataset.bidMotion;
    bid.querySelectorAll('[data-bid-motion]').forEach((o) => o.setAttribute('aria-checked', String(o === b)));
  }));
  paint(theme()); onTheme(paint);
}

/* ── Page ────────────────────────────────────────────────────────────────────────────────────────────────────────────── */
export default {

  hero: {
    layout: 'center',
    title: 'Proactive AI teammates that work on their&nbsp;own.',
    lede: 'Give a Bot a standing job, your team’s rules, and a machine to run on. It wakes on schedules, pull requests, and chat messages, remembers what you decide, and asks before anything risky.',
    desk: { r11: 'bots/work-W1-top', size: DESK, crop: [700, 64, 2100, 1776], alt: 'Release captain, a Happier Bot, running a scheduled release check across four worker sessions and pausing for your TestFlight decision.' },
    narrow: { r11: 'bots/work-W1-390', size: [780, 1688], crop: [0, 100, 780, 652], alt: 'Release captain’s Work tab on a phone: the release goal, three of five steps done.' },
    cap: 'A Bot running a scheduled check, coordinating parallel workers, and holding only the real decisions for your tap.',
    disc: '0.42,0.1,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'bots-wall',
      label: 'Any coding agent · five Channels · your MCP servers · any machine',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'copilot', label: 'GitHub Copilot' },
        { mark: 'slack', label: 'Slack', note: 'Channels' },
        { mark: 'discord', label: 'Discord', note: 'Channels' },
        { mark: 'telegram', label: 'Telegram', note: 'Channels' },
        { mark: 'email', label: 'Email', note: 'Channels' },
        { mark: 'github', label: 'GitHub', note: 'Channels' },
        { mark: 'linear', label: 'Linear', note: 'via MCP' },
        { mark: 'sentry', label: 'Sentry', note: 'via MCP' },
        { icon: 'cube', label: 'MCP servers' },
        { icon: 'pointer', label: 'Computer use' },
        { icon: 'machines', label: 'Any machine' },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'WHAT YOU CAN DO',
      title: 'Everything a Bot takes off your&nbsp;plate.',
      items: [
        // Delegate
        { icon: 'agent', href: '#how-it-works', title: 'Give a Bot a standing job', text: 'Any session becomes a Bot with its own instructions, memory, skills, Machine and agent.' },
        { icon: 'palette', href: '#identity', title: 'A name and a face you recognise', text: 'Pick a body, let it draw its own, and choose how lively it is.' },
        { icon: 'subagents', href: '#workers', title: 'Lead parallel workers on any agent', text: 'One Bot splits a goal across worker sessions and Machines.' },
        { icon: 'sessions', href: '#workers', title: 'Put any session under a Bot', text: '“Report to…” hands ongoing work to a Bot’s Work tab.' },
        // Wake
        { icon: 'clock', href: '#wake-sim', title: 'Wake on schedules and one-time follow-ups', text: 'Cron, intervals or “Once at 14:00”; missed runs never pile up.' },
        { icon: 'review', href: '#wake-sim', title: 'Watch a pull request until it’s green', text: 'Notify, analyse, address or auto-fix CI failures.' },
        { icon: 'gauge', href: '#wake-sim', title: 'Pause one Bot or all of them', text: 'Running work finishes; skipped runs are never replayed.' },
        // Teach
        { icon: 'bookmark', href: '#memory-receipts', title: 'Memory you can read and correct', text: 'Save an answer as a decision, settle duplicates, and Undo a forget.' },
        { icon: 'file', href: '#memory', title: 'Instructions it proposes, you approve', text: 'Standing rules from your Prompt Library, private to you.' },
        { icon: 'check', href: '#memory', title: 'Skills it writes for itself', text: 'New skills stay on for that Bot until you widen them.' },
        // Reach
        { icon: 'channels', href: '#chat-control', title: 'Slack, Discord, Telegram, email and GitHub', text: 'Link a thread to a Bot; replies come back to it.' },
        { icon: 'lock', href: '#chat-control', title: 'Approve and answer from the chat', text: '<code>/allow</code>, <code>/answer</code> and <code>/stop</code>, under a per-room permission ceiling.' },
        { icon: 'chat', href: '#chat-control', title: 'Daily briefs into a thread', text: 'A schedule posts the summary where your team reads it.' },
        { icon: 'team', href: '#more-t-discussions', title: 'Discussions with reply policies', text: 'Answers when addressed, reads only, drafts for approval, or watches.' },
        // Share
        { icon: 'bot', href: '#templates', title: 'Ready-made Bots and shareable templates', text: 'Start from a ready-made Bot or the Store, or give a teammate a copy of yours. Everyone connects their own accounts and Machine.' },
        { icon: 'review', href: '#templates-t-updates', title: 'Updates you review line by line', text: 'Keep mine, take theirs or both; learned memory stays.' },
        // Where it runs
        { icon: 'cloud', href: '/features/machines', title: 'Local machines, local sandboxes, or the cloud', text: 'Run Bots on your laptop, inside local Docker/Lima sandboxes, on a VPS, or in on-demand cloud sandboxes.' },
        { icon: 'folder', href: '/features/remote-workspaces', title: 'Synced workspaces & worker pools', text: 'Keep repos synced across machines and offload heavy tests, typechecks, and builds to a pool of worker machines.' },
        // Control
        { icon: 'lock', href: '#e2ee', title: 'Ask first on any action', text: 'Deploys, tags and outside messages wait for your tap.' },
        { icon: 'key', href: '#e2ee', title: 'Encrypted to your devices', text: 'Transcripts, instructions and memory; your Home only relays encrypted data.' },
        { icon: 'pointer', href: '#more-t-computer', title: 'Computer use, browser and MCP', text: 'Watch it drive real apps and take over from your phone.' },
      ],
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      eyebrow: 'HOW A BOT WORKS',
      title: 'From a standing job to a shareable team&nbsp;playbook.',
      lede: 'Step through how a Bot runs on your machine or sandbox, wakes on triggers, remembers decisions, and turns into a reusable template your whole team can copy.',
      model,
    },

    {
      type: 'custom',
      id: 'identity',
      eyebrow: 'A FACE YOU RECOGNISE',
      title: 'Give each Bot a name, a face and its own&nbsp;job.',
      lede: 'A Bot is a Session with a personality: its own name, instructions and face, so you can tell Release captain from CI fixer at a glance. Pick a body, ask the Bot to draw its own, and choose how lively it is.',
      html: identityHTML(),
      mount: mountIdentity,
    },

    {
      type: 'custom',
      id: 'wake-sim',
      eyebrow: 'PROACTIVE TRIGGERS',
      title: 'Wake on schedules, pull requests, or team&nbsp;messages.',
      lede: 'Schedules, pull requests, chat threads, CI webhooks and alerts all flow into one Bot. Pick a trigger to see it admitted, run, pause at a risky step, or skip cleanly when paused or offline.',
      html: wakeHTML(),
      mount: mountWake,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Schedules, memory and parallel workers',
      items: [
        {
          id: 'proactive',
          eyebrow: 'SCHEDULES & PR WATCH',
          title: 'Wakes on your calendar and your repo.',
          text: 'Attach cron schedules, intervals, one-time follow-ups, or pull-request CI watches with auto-fix. Pause one Bot or all of them anytime, and skipped runs never pile up.',
          points: [
            'Attach cron schedules, intervals, or one-time follow-ups like “Once at 14:00”',
            'Watch pull requests in Notify, Analyse, Address, or Auto-fix mode (up to 3 fix attempts by default)',
            'Pause one Bot or all of them anytime: running work finishes and skipped or offline runs never pile up',
          ],
          pic: { r11: 'bots/auto-A1-rc', size: DESK, crop: [1908, 583, 864, 780], alt: 'Release captain’s Automations: a one-time App Store check at 14:00, Fridays 16:00 release readiness, a release-branch trigger, a nightly smoke test that failed while the Pixel 8 was offline, and a suggested changelog tidy that is off.' },
          cap: 'Recurring schedules and event triggers attached directly to a Bot.',
        },
        {
          id: 'memory',
          eyebrow: 'READABLE MEMORY',
          title: 'Memory you can read, edit, and roll back.',
          text: 'Every rule and decision lives in a readable document with its reason, source, and approver, never in opaque vectors. Approve the instructions and Skills a Bot proposes, and take back a forgotten fact with Undo.',
          points: [
            'Inspect every fact and decision with its reason, source, approver, scope, and expiry',
            'Review and approve standing instruction updates or new Skills a Bot writes for itself',
            'Replaced and forgotten facts move to history, searchable but never loaded',
          ],
          pic: { r11: 'bots/memory-K2', size: LAB, crop: [1530, 300, 1336, 1240], alt: 'A decision in a Memory document: its reason, where it was decided, who approved it, what it applies to, when it expires, what agents see, and its history.' },
          cap: 'Readable memory and decisions you can inspect, edit, or undo anytime.',
        },
        {
          id: 'workers',
          eyebrow: 'PARALLEL WORKERS',
          title: 'One goal, many workers, only real decisions.',
          text: 'Let one Bot split a goal across worker sessions on any agent or machine, attach ongoing sessions with Report to…, and answer only the decisions that land in Needs you.',
          points: [
            'Split one goal across parallel worker sessions on any installed agent or connected machine',
            'Attach existing sessions to a Bot’s Work tab with “Report to…”',
            'Answer batched permissions and questions in Needs you with Allow once or Deny',
          ],
          pic: { r11: 'bots/work-W1-top', size: DESK, crop: [1904, 572, 872, 1003], alt: 'Needs you in Release captain’s Work tab: the Smoke test on Pixel 8 worker asks one permission and one question, answerable in place with Allow once or Deny.' },
          cap: 'Parallel workers reporting progress and surfacing only real decisions in Needs you.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'memory-receipts',
      eyebrow: 'MEMORY YOU CAN READ',
      title: 'Answer a question once, and it stays&nbsp;answered.',
      lede: 'Save any answer as a decision with its reason and source. Settle look-alikes in one tap, and take back anything with Undo.',
      html: memoryHTML(),
      mount: mountMemory,
    },

    {
      type: 'custom',
      id: 'chat-control',
      eyebrow: 'REACHABLE EVERYWHERE',
      title: 'Steer and approve your Bot right from&nbsp;chat.',
      lede: 'Link a Slack, Discord, Telegram, Email, or GitHub thread to a Bot. Send instructions, reply with <code>/allow</code> or <code>/answer</code>, and set per-room sender and permission ceilings.',
      html: chatHTML(),
      mount: mountChat,
    },

    {
      type: 'tabs',
      id: 'templates',
      eyebrow: 'TEMPLATES & STORE',
      title: 'Start from a ready-made Bot, or hand yours to the&nbsp;team.',
      lede: 'Happier ships ready-made Bots for reviews, CI, releases, support and standups, the Store carries more, and any Bot you have taught becomes a template in a few taps. Every copy runs on its own owner’s Machine, with its owner’s accounts.',
      items: [
        { id: 'ready', label: 'Ready-made Bots', icon: 'bot', title: 'Pick a ready-made Bot and make it yours.',
          text: 'PR reviewer, CI fixer, Release captain, Support desk, Standup writer and more come with Happier. Read what each one does first and a sample of how it talks before you press Make my own.',
          points: [
            'See what it does first, the skills it comes with and the accounts it will ask for',
            'Anything it would do on a schedule starts off until you turn it on',
            'Or start a blank Bot, or describe the job and Happier drafts it with you',
          ],
          pic: { lab: 'bots/gallery-B', size: LAB, crop: [478, 566, 724, 1046], alt: 'Ready-made Bots, each with its face and one line on its job: PR reviewer, Bug investigator, Dependency gardener, CI fixer, Release captain, Deploy watcher, Support desk and Issue sorter.' } },
        { id: 'store', label: 'From the Store', icon: 'apps', title: 'Find more Bots in the Store.',
          text: 'Templates published to the Store sit beside pets, themes, skills, MCP servers and plugins. Each listing shows what the Bot does first and everything it comes with, so nothing arrives as a surprise.',
          points: [
            'Skills, triggers, connections and its face, listed before you start',
            'Triggers start off until you turn them on',
            'Store templates are open to every Happier Account, including unencrypted ones',
          ],
          pic: { lab: 'bots/gallery-T', size: LAB, crop: [1030, 140, 1450, 1540], alt: 'PR reviewer in the Store: a sample comment on pull request #2481, what it does first, and what it comes with: two skills, a Review when you are asked trigger that is off, GitHub not connected yet, and Milo as its face.' } },
        { id: 'make', label: 'Make my own', icon: 'machines', title: 'Your copy runs on your Machine, with your accounts.',
          text: 'Name your copy, pick the Machine and Agent it runs on, install or skip any missing software, and connect your own sign-ins. The author’s memory, conversations, Machines and sign-ins never come with it.',
          points: [
            'Found tools are used as they are; missing ones install only if you say so',
            'Connected accounts are yours, through your own Credentials',
            'The finished copy is an ordinary Bot you can change freely',
          ],
          pic: { r11: 'bots/tpl-setup', size: LAB, crop: [870, 110, 1850, 1755], alt: 'Making your own Release captain from a teammate’s template: choose the Machine and Agent, install or skip missing software, and connect your own GitHub account before Create Release captain.' } },
        { id: 'give', label: 'Give a copy', icon: 'team', title: 'Turn a Bot you have taught into a template.',
          text: 'Open a Bot’s ⋯ and choose Give a copy. Pick which instructions, memory rules, skills and automations travel, then share it with people, a Team, a signed-in link, or publish it to the Store.',
          points: [
            'Choose memory rules one by one; facts about you stay out by default',
            'Automations travel switched off, so a copy never runs before its owner says so',
            'A template has no field for credentials at all',
          ],
          pic: { real: 'bot-template', crop: [1030, 300, 1515, 1310], mcrop: [1050, 860, 810, 750], alt: 'The Bot template page for Release captain: its instructions, the memory rules you choose one by one, what a copy gets and what is left out, with Publish and Share.' } },
        { id: 'updates', label: 'Template updates', icon: 'review', title: 'Review every update line by line before it lands.',
          text: 'When the author ships a new version, you read their note and each changed line. Keep yours, take theirs or both, add or skip new skills, or skip the version. What your Bot has learned stays untouched.',
          points: [
            'Keep mine, Take theirs or Both, per change',
            'New skills and newly required accounts are listed before you update',
            'Skip a version, or stop following updates and keep an independent copy',
          ],
          pic: { r11: 'bots/tpl-update', size: LAB, crop: [1000, 110, 1580, 1760], alt: 'What’s new in Release captain v1.3: the author’s note, one instruction line with Keep mine, Take Jules’s or Both, a new skill to add or skip, a newly required account, and Update to v1.3 or Skip this version.' } },
      ],
    },

    {
      type: 'tabs',
      id: 'more',
      eyebrow: 'TEAMWORK & REACH',
      title: 'Join team rooms, drive real apps, and stay one tap&nbsp;away.',
      lede: 'Bring a Bot into a Discussion with your teammates, let it work in real apps and browsers, and answer it from your desktop notch or your phone.',
      items: [
        { id: 'discussions', label: 'Discussions', icon: 'team', title: 'Join multi-person Discussions with clear reply policies.', text: 'Choose whether a Bot replies when addressed, reads quietly, or queues drafts for your approval before teammates see them.',
          points: [
            'Pick per-Discussion reply policies: Answers when addressed, Reads only, Drafts for approval, or Watches and speaks up',
            'Keep drafts private to you until you press Post or Decline',
            'Bring teammates and multiple Bots into one room backed by shared rules and memory',
          ],
          pic: { ...PARTICIPANTS_POLICY, crop: POLICY_POPOVER, alt: 'A Discussion’s Participants with the answer menu open: Answers when addressed, Reads only, Drafts for approval and Watches and speaks up.' } },
        { id: 'computer', label: 'Computer use & MCP', icon: 'pointer', title: 'Drive real apps, browsers, and MCP servers.', text: 'Give a Bot access to your MCP servers, browser preview, or a managed Linux desktop, and take over control live from your phone anytime.',
          points: [
            'Connect your MCP servers, browser preview, or a managed Linux desktop to any Bot',
            'Watch each desktop step live beside the app window as the Bot works',
            'Take over control directly from your desk or phone anytime',
          ],
          pic: { lab: 'computer-use/take-control', size: LAB, crop: [1040, 80, 1800, 1760], alt: 'Claude signing in to a web app in Safari on a MacBook Pro, its steps listed beside the window, while you take control.' } },
        { id: 'reach', label: 'Notch & mobile bar', icon: 'devices', title: 'Keep every active Bot one tap away.', text: 'Pin favorite Bots to the sidebar rail, approve prompts from your macOS desktop notch, or check in from your phone’s quick bar.',
          points: [
            'Pin favorite Bots to the sidebar rail for instant access',
            'Approve tool prompts with Allow once, Always allow, or Deny right from your macOS desktop notch',
            'Reply inline or check active progress from your phone’s quick bar',
          ],
          pic: { r11: 'agents/notch', size: [1328, 1040], alt: 'The desktop notch open over a code editor: a session needs you to allow a file edit, with Always allow, Deny, Allow once and a reply field.' } },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee',
      eyebrow: 'END-TO-END ENCRYPTED',
      title: 'Your Bot’s memory and transcripts stay on your&nbsp;devices.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You' },
        { kind: 'person', id: 'jules@northstar', label: 'Jules', sub: 'Can copy your template' },
        { kind: 'bot', id: 'scout', label: 'Scout', sub: 'your Bot' },
        { kind: 'bot', id: 'atlas', label: 'Atlas', sub: 'Jules’s copy' },
        { kind: 'empty', label: 'Happier', sub: 'relays encrypted data only' },
      ],
      vows: [
        { title: 'Encrypted on your devices.', text: 'Transcripts, instructions, memory and template drafts.' },
        { title: 'Copies carry no keys.', text: 'A template has no field for credentials; each person connects their own.' },
        { title: 'Known edges.', text: 'Messages you send through Slack, Discord, Telegram or email are read by those services; a Bot’s marker, face and pause time are visible to your Home.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'EVEN MORE BUILT IN',
      title: 'Everything else connected to your&nbsp;Bots.',
      items: [
        { icon: 'devices', href: '/features/agents#steer', title: 'Bots in your sidebar, desktop notch, and phone bar', text: 'Pin Bots beside your sessions, reply from the notch, or check in from your phone’s quick bar.' },
        { icon: 'cloud', href: '/features/machines', title: 'Run Bots in local or cloud sandboxes', text: 'Isolate unattended Bots in local Docker/Lima sandboxes or spin them up on cloud machines.' },
        { icon: 'voice', href: '/features/voice', title: 'Talk to a Bot by voice, in its own persona', text: 'Voice uses the Bot’s own instructions as its persona.' },
        { icon: 'palette', href: '#identity', title: 'Faces, pets and Bot motion', text: 'Pick a face, ask the Bot to draw its own, or turn its motion down to Reactions only or Still.' },
        { icon: 'bot', href: '#how-it-works', title: 'Keep a Session as a Bot', text: 'Keep an existing Session and its history as a standing assistant, finish only any setup step that did not complete, and choose memory upkeep and scheduling separately.' },
        { icon: 'pulse', href: '/features/workflows', title: 'Memory upkeep you control', text: 'Review the inherited schedule, model and possible writes when keeping a Bot, skip upkeep for just that Bot, or review, edit and approve private note drafts separately.' },
        { icon: 'gauge', title: 'Spend & scoped pause controls', text: 'Choose what an eligible Bot may start, see who pays and review usage or a paused start, and hold a job, pause its Bot or disable one trigger independently.' },
        { icon: 'bell', title: 'Check first & private briefs', text: 'Try a scoped observation, see the evidence behind a suggestion before starting, snoozing or dismissing it, and get private briefs from selected leads with quiet rules.' },
        { icon: 'search', href: '/features/search', title: 'Memory search across past work', text: 'Find a decision across memory documents and past sessions.' },
        { icon: 'bell', href: '/features/agents#orchestrate', title: 'Worker results arrive as tidy cards', text: 'Results arrive as cards, and nothing says finished while workers still run.' },
        { icon: 'issue', href: '/features/software-factory', title: 'Tasks a Bot can take and hand back', text: 'Claimable work with the result linked back.' },
        { icon: 'team', href: '/features/discussions', title: 'Second opinions in a Discussion', text: 'Ask other Bots or people to check any answer.' },
        { icon: 'file', href: '/features/channels', title: 'Inbound files and new threads from the Bot', text: 'Send a screenshot or a log from the chat; the Bot can start an email thread, a topic or a Discord thread.' },
        { icon: 'check', href: '/features/channels', title: 'Retry a blocked reply without sending it twice', text: 'Blocked messages can be retried, and replies are never sent twice.' },
        { icon: 'machines', href: '/features/servers', title: 'Linux bot desktop for headless servers', text: 'GUI apps on a headless server, and guests get their own.' },
        { icon: 'key', href: '/features/secrets', title: 'Scoped API tokens and webhooks for CI', text: 'Let CI start a Bot’s workflow without your full account.' },
        { icon: 'terminal', href: '#inside', title: 'Every control as a CLI command or Action', text: 'Each Bot control is also an Action for agents, voice, MCP and the happier CLI.' },
      ],
    },

    {
      type: 'ledger',
      id: 'inside',
      eyebrow: 'UNDER THE HOOD',
      title: 'Open templates. Clear boundaries. Full CLI&nbsp;control.',
      rows: [
        {
          title: 'Shareable Bot templates & line-by-line updates',
          claim: 'Package instructions, skills, triggers, and tool needs. Each person connects their own accounts.',
          body: 'Instructions, chosen memory rules, skills, needs and paused automations travel. Versions and release notes live on the release, not in the content.',
          specs: [
            ['Sharing', 'Can copy people, Teams, a signed-in link, the Store'],
            ['Never copied', 'Credentials (no field exists), transcripts, personal facts (off by default)'],
            ['Updates', 'Keep mine / Take theirs / Both; memory untouched'],
            ['Plain Accounts', 'Copy from the Store'],
          ],
          code: {
            title: 'template.json · what travels (no field exists for credentials)',
            html: `{
  <span class="c-sun">"identity"</span>: {
    "name": "Release captain",
    "description": "Gets each release out the door"
  },
  <span class="c-sun">"instructions"</span>: { "markdown": <span class="c-dim">"general copy"</span> },
  <span class="c-sun">"memoryRules"</span>: [{
    "key": "ask-before-testflight",
    "text": "Ask before sending builds to TestFlight"
  }],
  <span class="c-sun">"skills"</span>: [
    { "key": "release-notes" }, { "key": "release-readiness" }
  ],
  <span class="c-sun">"needs"</span>: {
    "software": [],
    "connectedAccounts": [{ "key": "github", "serviceId": "github" }],
    "mcpServers": [{ "key": "sentry" }],
    "channels": [{ "key": "releases", "providerKinds": ["slack"] }]
  },
  <span class="c-sun">"pausedWorkflows"</span>: [
    { "kind": "inline", "title": "Release readiness", "trigger": "Fri 16:00" }
  ],
  <span class="c-sun">"workedExample"</span>: {
    "request": "Is rc.2 ready?", "reply": "3 of 5 checks pass…"
  },
  <span class="c-sun">"firstTask"</span>: "Check today’s release branch"
}`,
          },
          cap: 'The real template fields, values shortened. Versions and notes live on the release.',
        },
        {
          title: 'Wakes, pause and skipped runs',
          claim: 'A paused Bot or an offline Machine never queues work for later.',
          body: 'A paused Bot holds new triggers, channel messages and new child sessions while running work finishes. Skipped runs are logged and never replayed.',
          specs: [
            ['Pause', 'A paused Bot skips new triggers and logs each as skipped'],
            ['Missed', 'A one-time run whose Machine was offline is marked Missed, never run late'],
            ['PR watch', 'One wake on a CI failure, a comment or a deadline; no polling turn'],
            ['Fleet', 'Pause all / Resume in Automations › Runs › Now'],
          ],
          code: {
            title: 'happier · pause and wake',
            html: `<span class="c-sun">happier</span> session bot set &lt;id&gt; \\
  --input-json '{"bot":{"kind":"bot"},"pausedAt":1764230400000}'
<span class="c-dim"># intake paused · running work finishes · skips are not replayed</span>

<span class="c-sun">happier</span> automation watch-pr --session &lt;id&gt; --workflow fix-ci \\
  --on ciFailed --once --by 2026-12-01T09:00Z
<span class="c-dim"># runs once for the PR event or the deadline, whichever comes first</span>`,
          },
          cap: 'Pause and wake rules, from the command line.',
        },
        {
          title: 'End-to-end encryption and shared-Bot confirmation',
          claim: 'Encrypted to your devices, with a human gate before anything external.',
          body: 'Transcripts, instructions, memory and template drafts are end-to-end encrypted. Deploys, tags and outside replies wait for the person who asked.',
          specs: [
            ['Encrypted', 'Transcripts, instructions, memory, template drafts'],
            ['Approvals', 'Ask first or Allowed per Action, on any device'],
            ['Shared Bots', 'The teammate who asked confirms outward writes; requests show who asked and who answered'],
            ['Known edges', 'Slack, Discord, Telegram and email read what you send there; a Bot’s marker, face and pause time are visible to your Home'],
          ],
          pic: { real: 'discussion.hero', crop: [300, 592, 1512, 802], alt: 'A Discussion where a Bot’s draft waits for you: only you see it until you press Post or Decline.' },
          cap: 'Drafts for approval in a Discussion: only you see a Bot’s reply until you post it.',
        },
        {
          title: 'Happier CLI and Actions',
          claim: 'Every Bot control is an Action for the app, agents, voice, MCP and the CLI.',
          body: 'Mark a Bot, pause its intake, watch a pull request, save a decision, release a template or invite a Bot to a Discussion from a script. Bots run on Machines you control, on Happier Cloud or your own Home.',
          specs: [
            ['Bots', '<code>session bot set</code> · <code>session bot face set</code> · <code>send &lt;bot&gt;</code>'],
            ['Wakes', '<code>automation watch-pr</code> · <code>workflow trigger add</code>'],
            ['Memory', '<code>memory remember</code> · <code>memory decision save</code>'],
            ['Templates', '<code>template release</code> · <code>template updates diff|apply|skip</code> · <code>template follow stop</code>'],
          ],
          code: {
            title: 'happier · Bots from the command line',
            html: `<span class="c-sun">happier</span> session bot set &lt;id&gt; \\
  --input-json '{"bot":{"kind":"bot"}}'
<span class="c-sun">happier</span> automation watch-pr --session &lt;id&gt; \\
  --workflow fix-ci --on ciFailed --once --by &lt;date&gt;
<span class="c-sun">happier</span> workflow trigger add …  <span class="c-dim"># schedules, after-turn, events</span>
<span class="c-sun">happier</span> memory decision save … <span class="c-dim"># reason, source, approver</span>
<span class="c-sun">happier</span> template release …
<span class="c-sun">happier</span> template updates diff|apply|skip
<span class="c-sun">happier</span> template follow stop
<span class="c-sun">happier</span> discussions invite …
<span class="c-sun">happier</span> send &lt;bot&gt; "Is rc.2 ready?"`,
          },
          cap: 'The same Actions the app uses, from any shell.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about Bots',
      items: [
        ['How is a Bot different from a normal agent session or a custom GPT?', 'A Bot is a persistent coding agent on a machine you control. It keeps your instructions, memory and skills, wakes on schedules, pull requests and chat messages, and works with your real repos and tools.'],
        ['Which coding agents can power a Bot?', 'Claude Code, Codex, Antigravity, OpenCode, Cursor, GitHub Copilot and the other agents Happier supports, plus any ACP agent. Each Bot can use a different agent, model and account, and its memory stays when you switch.'],
        ['Can a Bot work while I’m away without doing anything risky?', 'Yes. Routine checks and tests run on their own; deploys, tags and outside messages wait for your tap on your phone. You can pause one Bot, disable one trigger, or hold a job independently: running work finishes and skipped runs are never replayed.'],
        ['Can a Bot fix a failing pull request by itself?', 'Yes, if you let it. A watched pull request wakes the Bot on a CI failure or a comment. Choose Notify, Analyse, Address (it fixes, you approve the push) or Auto-fix (it fixes, pushes and replies), with a limit on fix attempts.'],
        ['Can I run a Bot from Slack without opening Happier?', 'Yes. Link a Slack, Discord or Telegram conversation to a Bot. Allowed people ask in the thread, and can approve with /allow, answer with /answer or stop with /stop once you turn on approvals from the chat. Slack also shows a live status message.'],
        ['Do Bots run in your cloud or on my computers?', 'On machines you control: your laptop, a Linux server, Docker or a VM. Happier only relays end-to-end encrypted traffic, and you can self-host the Home.'],
        ['What happens to my keys and history when I share a template?', 'They stay with you. A template carries instructions, chosen memory rules, skills, needs and paused automations. It has no field for credentials, so teammates connect their own accounts and Machines.'],
        ['How does Bot memory work, and how do I stop it drifting?', 'Memory is a document you can read and edit. Decisions carry a reason, a source, an approver and an expiry; a matching fact asks you to update, replace or keep both; and forgetting a fact has Undo. New Bots also get a weekly memory-upkeep Automation.'],
        ['What happens when a teammate asks my shared Bot to do something?', 'If the request writes somewhere outside, such as a PR comment or a push, the teammate who asked confirms it, and only they can. Requests show who asked and who answered.'],
        ['Can my team reach a Bot in Slack or Discord, and is it free?', 'Yes. Link Slack, Discord, Telegram, email or GitHub to a Bot and choose who may instruct it. Every Bot feature is free, hosted or self-hosted.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/organize/session-organization',
    title: 'Put your recurring work on a&nbsp;Bot.',
    text: 'Join the 0.3 alpha list for early access to Bots, templates and Channels, plus an invite to #0-3-alpha on Discord.',
    gaTitle: 'Put your recurring work on a&nbsp;Bot.',
    gaText: 'Open-source app, running Claude Code, Codex, Antigravity and every agent you use on machines you control.',
  },
};
