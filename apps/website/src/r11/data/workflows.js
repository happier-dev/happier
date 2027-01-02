// Workflows, told as one thing: an automation is a workflow that starts by itself, and one step is enough. When it starts, what it does,
// what it did. A live scene opens each chapter (../scenes/workflows); real screens and details follow, reference closes.
// Accuracy: "a trigger is a setting on a Workflow" is the docs' own rule (apps/docs/content/docs/extras/automations.mdx). Step kinds and
// what holds them together follow packages/protocol/src/workflows/workflowV1.ts; a Code step is JavaScript with `steps`, `input` and
// `trigger` (apps/cli/src/codeMode/runWorkflowCodeStep.ts, 30 s unless set). The one-off journey (#in-session) follows the host Action
// workflow.run.start (inline definition, origin Session, per-step agentTarget, ordinary start approval) and the built-in Workflows skill.
// Before-Action checks "run before" an Action. Inbound webhooks are signed GitHub deliveries or a webhook Event source; a conversation
// starts a Run through its binding. No capacity, timeout or budget promises.
import { WORKFLOW_STARTERS } from '../generated/workflow-starters.js';
import { icon as auiIcon, mark as auiMark } from '../engines/aui.js';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { facts } from '../scenes/markup.js';
import * as anywhere from '../scenes/workflows/anywhere.js';
import * as approvals from '../scenes/workflows/approvals.js';
import * as between from '../scenes/workflows/between.js';
import * as checks from '../scenes/workflows/checks.js';
import * as compare from '../scenes/workflows/compare.js';
import * as garden from '../scenes/workflows/garden.js';
import * as gate from '../scenes/workflows/gate.js';
import * as lanes from '../scenes/workflows/lanes.js';
import * as grow from '../scenes/workflows/grow.js';
import * as marathon from '../scenes/workflows/marathon.js';
import * as program from '../scenes/workflows/program.js';
import * as sentence from '../scenes/workflows/sentence.js';
import * as session from '../scenes/workflows/session.js';
import { STILL, timeline } from '../scenes/scene.js';
import * as sheet from '../scenes/workflows/sheet.js';
import * as snow from '../scenes/workflows/snow.js';
import * as spoken from '../scenes/workflows/spoken.js';
import * as ten from '../scenes/workflows/ten.js';
import * as wall from '../scenes/workflows/wall.js';
import * as week from '../scenes/workflows/week.js';

const RUN = { lab: 'workflows/page-P1-read', size: [2880, 1880] };
const ACTIVITY = { lab: 'workflows/act-A1', size: [2880, 1880] };
const SENTENCE = { lab: 'workflows/sent-step1', size: [2880, 1880] };
const REVIEW = { lab: 'workflows/review-V1', size: [2880, 1880] };
// Round 11's own 2× exports (r11/media/workflows): the Flow-view editor (workflows `?c=flow&v=F2&s=edit`), the before-Action
// trigger and the Environment's Automations (workflow-events `?c=actrig|automations&v=v&s=before|env&vp=wide`), the failed
// Run (workflows/run.html `?c=run&v=R1&s=failed`) and the phone review sheet (`?c=rsheet&v=R4`, carrying the shipped
// "Generate result and continue" label). No personal names or internal hostnames; every crop keeps the lab's "new" pill out of frame.
const BEFORE = { r11: 'workflows/actrig-before', size: [2880, 2160] };
const ENV = { r11: 'workflows/automations-env', size: [2880, 3142] };
const FAILED = { r11: 'workflows/run-R1-failed', size: [2880, 1880] };
const PHONE_REVIEW = { r11: 'workflows/rsheet-R4', size: [780, 1688] };

// The whole Run: header, Map | Steps | Activity, Step 1, the If → Step 2 repair, Step 3 waiting, "Review the result".
const WHOLE_RUN = [880, 28, 1628, 1468];
// Activity: header, tabs and all seven timeline rows (If, repair, three changelog lanes, review).
const TIMELINE = [890, 28, 1600, 960];
// Sentence view: the GitHub trigger, the first step and the two parallel checks, up to the gap above the step card.
const TRIGGER = [640, 200, 990, 610];
// Steps 1 and 2 with the If between them, from below the tabs to the gap above Step 3.
const REPAIR = [890, 278, 1600, 830];
// The lower half of the review drawer, from a divider: Highlights, Use this result, Generate result and continue.
const HELD = [2004, 818, 850, 704];
// The failed step's own panel: what went wrong, Retry step, its conversation and workspace.
const FAILURE = [2004, 116, 852, 1074];
// The trigger card alone: Before an Action, Wait for its result, Refuse or Let a person approve.
const GUARD = [968, 384, 1580, 852];
// The Production Environment's Automations section, through "Also runs here", with the page around it.
const ENV_AUTOMATIONS = [1018, 1812, 1480, 1014];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => { const size = +c.dataset.size; paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 }); });

/* ── Code panels ─────────────────────────────────────────────────────────────────────────────────────────────────────── */
const CLI_COPY = `happier workflow run start \\
  --run-id "$HAPPIER_RUN_ID" \\
  --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/ci.yaml"}' \\
  --machine-id "$HAPPIER_MACHINE_ID" \\
  --project-directory "$HAPPIER_PROJECT_DIRECTORY" \\
  --json`;

/* ── Ship & operate (#more) panels ────────────────────────────────────────────────────────────────────────────────────── */
const REPO_CODE = {
  title: '.happier/workflows/ci.yaml',
  copy: `mkdir -p .happier/workflows
happier workflow definition export "$HAPPIER_WORKFLOW_DEFINITION_ID" .happier/workflows/ci.yaml`,
  html: `<span class="c-dim"># Run in the Project checkout with a saved Workflow ID</span>
<span class="c-sun">$</span> mkdir -p .happier/workflows
<span class="c-sun">$</span> happier workflow definition export \\
    "$HAPPIER_WORKFLOW_DEFINITION_ID" .happier/workflows/ci.yaml

<span class="c-dim"># The exported JSON document is valid YAML.</span>
<span class="c-dim"># Commit the file and review changes in your pull request.</span>`,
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

/* Starter summaries are prerendered; opening one loads the same map the public Workflow viewer uses. */
const WFR_GROUP = {
  servers: ['deploy-on-push', 'check-for-drift', 'run-a-job-on-a-schedule', 'backup-verify', 'nightly-backups', 'deployment-move', 'deployment-data-move', 'restore-drill', 'daily-health-digest', 'restart-when-needed'],
};
const wfrGroupOf = (s) => (s.session ? 'habits' : WFR_GROUP.servers.includes(s.key) ? 'servers' : 'code');
const WFR_TABS = [
  ['code', 'plan', 'Code and reviews'],
  ['servers', 'server', 'Servers and data'],
  ['habits', 'sessions', 'Session Automations'],
];
const WFR_TRIG = { clock: 'clock', sessions: 'chat', pointer: 'play', tag: 'tag', 'm:github': 'm:github', 'm:sentry': 'm:sentry' };
const wfrTrig = (t) => { const g = WFR_TRIG[t.g] || 'play'; return g.startsWith('m:') ? auiMark(g.slice(2), 14) : auiIcon(g, 14); };
const wfrSum = ({ agentSteps, actions, waitsForYou }) => {
  const parts = [];
  if (agentSteps) parts.push(`${agentSteps} agent${agentSteps > 1 ? 's' : ''}`);
  if (actions) parts.push(`${actions} Action${actions > 1 ? 's' : ''}`);
  if (waitsForYou) parts.push('you approve');
  return parts.join(' · ') || 'Steps you choose';
};
const wfrCard = (s) => `<article class="wfr__card">
    <header class="wfr__ch"><b>${esc(s.title)}</b><small>${esc(s.text)}</small></header>
    <p class="wfr__trig">${wfrTrig(s.trigger)}<b>${esc(s.trigger.label)}</b>${s.trigger.note ? `<small>${esc(s.trigger.note)}</small>` : ''}</p>
    <details class="wfr__detail" name="workflow-starter-maps" data-wfr-map="${esc(s.key)}">
      <summary>View steps<span class="wfr__sr"> for ${esc(s.title)}</span></summary>
      <div class="wfr__map" data-wfr-map-body aria-live="polite"></div>
    </details>
    <footer class="wfr__cf"><span>${wfrSum(s)}</span><span>${s.session ? 'Automation for one session' : 'Opens as a draft'}</span></footer>
  </article>`;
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
    panels.forEach((p) => {
      const on = p.id === b.getAttribute('aria-controls');
      p.hidden = !on;
      p.toggleAttribute('data-on', on);
      if (!on) p.querySelector('[data-wfr-map][open]')?.removeAttribute('open');
    });
    if (focus) b.focus();
  };
  root.querySelectorAll('[data-wfr-map]').forEach((details) => {
    const body = details.querySelector('[data-wfr-map-body]');
    let dispose;
    details.addEventListener('toggle', async () => {
      if (!details.open) {
        dispose?.();
        dispose = undefined;
        return;
      }
      body.textContent = 'Loading steps…';
      try {
        const { mountWorkflowStarterMap } = await import('../../islands/workflowStarterMap.js');
        if (details.open && details.isConnected && !dispose) {
          body.replaceChildren();
          dispose = mountWorkflowStarterMap(body, details.dataset.wfrMap);
        }
      } catch {
        if (details.open) body.textContent = 'Steps are unavailable. Reload the page to try again.';
      }
    });
  });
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

/* ── R21 · Public Workflow map (#public-map): what a signed-out partner sees ───────────────────────────────────────────
   Product truth: packages/protocol/src/workflows/workMapProjectionV1.ts#projectWorkMapV1 (a read-only map of triggers,
   branches and approval points; no run access, no Machine credentials). Owner ruling 2026-12-07: clients comment on a
   shared Workflow without signing up. One idea: a partner reads the release map and leaves one note on its approval
   step, and pressing another step moves the note there. */
const WFM_NODES = [
  { id: 'trigger', g: 'tag', k: 'Trigger', t: 'Tag pushed', d: 'v* on main', say: 'Does a hotfix tag start this too?' },
  { id: 'tests', g: 'terminal', k: 'Step', t: 'Run checkout tests', d: 'Agent · CI checks', wide: true, say: 'Do these tests cover paying with a voucher?' },
  { id: 'approve', g: 'user', k: 'Approval', t: 'Approve release', d: 'A person decides', gate: true, say: 'Who approves when the release goes out on a weekend?' },
  { id: 'deploy', g: 'workflow', k: 'Step', t: 'Deploy to production', d: 'After approval', say: 'Can we get a message when this is done?' },
];
const wfmNode = (n) =>
  `<li class="wfm__node${n.gate ? ' wfm__node--gate' : ''}${n.wide ? ' wfm__node--wide' : ''}" data-n="${n.id}"><button type="button" aria-pressed="${!!n.gate}"><span class="wfm__g">${auiIcon(n.g, 15)}</span><span class="wfm__t"><small>${n.k}</small><b>${n.t}</b><span>${n.d}</span></span><span class="wfm__pin" aria-hidden="true">P</span></button></li>`;
const publicMapHTML = () => `<div class="aui wfm" role="group" aria-label="A read-only map of the Release Workflow in a browser, opened without an account: Tag pushed, Run checkout tests, Approve release where a person decides, then Deploy to production. Press a step to move the client’s comment to it.">
  <div class="wfm__url"><span>${auiIcon('globe', 14)}</span><code>happier.dev/w/release-map</code><span class="wfm__ro">${auiIcon('eye', 13)}Read-only</span></div>
  <div class="wfm__head"><b>Release</b><small>Shared by Northwind · no account needed</small></div>
  <ol class="wfm__map">${WFM_NODES.map(wfmNode).join('')}</ol>
  <p class="wfm__branch">${auiIcon('branch', 14)}<span>If the release is not approved, the Run stops and nothing deploys.</span></p>
  <div class="wfm__cmt">
    <p class="wfm__who"><i>P</i><b>Priya</b><small>Client · on <span data-wfm-on>Approve release</span></small></p>
    <p class="wfm__say" data-wfm-say aria-live="polite">Who approves when the release goes out on a weekend?</p>
  </div>
</div>`;

function mountPublicMap(sec) {
  const nodes = [...sec.querySelectorAll('.wfm__node button')], on = sec.querySelector('[data-wfm-on]'), say = sec.querySelector('[data-wfm-say]');
  const show = (i) => { nodes.forEach((n, k) => n.setAttribute('aria-pressed', String(k === i))); on.textContent = WFM_NODES[i].t; say.textContent = WFM_NODES[i].say; };
  // It walks through the steps by itself, until somebody presses one.
  let used = STILL || innerWidth < 820, /* on a phone the words differ in height, so there it waits for a press */ at = nodes.findIndex((n) => n.getAttribute('aria-pressed') === 'true'), due = 0.4; if (!STILL) say.setAttribute('aria-live', 'off');
  nodes.forEach((b, i) => { b.onclick = () => { used = true; say.setAttribute('aria-live', 'polite'); show(i); }; });
  if (nodes.length) timeline({ el: nodes[0].closest('.wfm'), frame(t) { if (used || t < due) return; show(at = (at + 1) % nodes.length); due = t + 3.4; } });
}

/* ── Runs (#runs): the real Runs surfaces as focused crops: Runs › Now (Needs you first, then the Automation slots on
   every Machine), one Workflow's Runs table, and a single Run's Steps. */
const RUNS_NOW = { r11: 'software-factory/runs-now', size: [2880, 1392] };
const RUNS_LIST = { r11: 'software-factory/runs-list-ok', size: [2880, 1520] };

export default {
  docs: 'https://docs.happier.dev/extras/automations',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Say it once.<br>It runs every time.',
    lede: 'An automation in Happier is a workflow that starts by itself: at a time, every 30 minutes, or when something happens. One step is enough. It can have fifty: agents, your own code, commands, and a stop exactly where you want to be asked.',
    scene: spoken.html,
    mount: (host) => spoken.mount(host, paintIcons),
  },

  sections: [
    {
      type: 'custom',
      id: 'workflows-wall',
      title: 'One workflow.<br>As long as you like.',
      lede: 'An automation in Happier is a workflow that starts by itself. A trigger and one step are enough. When you need more, make the same one longer.',
      html: grow.html,
      mount: (sec) => grow.mount(sec, paintIcons),
      bleed: true,
    },

    {
      type: 'custom',
      id: 'anywhere',
      eyebrow: 'When it starts',
      title: 'Clip a trigger<br>on almost anything.',
      lede: 'A time, an interval or an event, on anything you run and inside any session. When its moment comes, the work starts by itself.',
      html: anywhere.html,
      mount: (sec) => anywhere.mount(sec),
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'automations-more',
      label: 'Triggers on everything you run',
      items: [
        {
          id: 'automations-everywhere',
          flip: true,
          title: 'Everything you run can start one.',
          text: 'Attach automations, which are workflows with a trigger, to supported servers, databases, and health checks. Every Machine, Environment, Database, Health check, and Backup has its own Automations section, so a failed deploy or down service immediately starts a deduplicated investigation.',
          points: [
            'Open the Automations tab on any Machine, Environment, Database, Health check, or Backup',
            'Wire failed deploys, down services, or backup failures straight into deduplicated investigations',
            'Scope triggers to one specific resource or any matching resource you can see',
            'Hear about it when <a href="/features/data-views#hear-about-it">a shared number</a> leaves its usual range, and <a href="/features/tell-me-when">let an agent look into it</a>',
            '<b>When a session goes wrong</b>: a turn’s tests fail, it costs more than you said, its context fills up, or it waits with a question or a plan',
            '<b>When another tool speaks up</b>: pick an event of an MCP server you connected',
          ],
          marks: [{ mark: 'postgres', label: 'Postgres' }, { mark: 'github', label: 'GitHub' }, { mark: 'sentry', label: 'Sentry' }],
          pic: { ...ENV, crop: ENV_AUTOMATIONS, mcrop: [1024, 1812, 940, 1000], alt: 'The Production environment’s Automations section: Pre-deploy checks before each deploy, Tell #releases after each deploy, Diagnose a failed deploy, Nightly smoke tests, Free space when a backup fails, and Release freeze under Also runs here, allowed by you.' },
          cap: 'Environment automations reacting directly to failed deploys and health checks.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'week',
      eyebrow: 'When it starts',
      title: 'Choose when.<br>The week fills itself.',
      lede: 'A time, a push, a red check, a message or a webhook: pick what can start a workflow, and the runs happen without you.',
      html: week.html,
      mount: week.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'sentence',
      eyebrow: 'When it starts',
      title: 'Say when it starts.<br>Say what it does.',
      lede: 'Automations in plain English: one readable sentence is the whole workflow. Turn a wheel, or start from something that just happened.',
      html: sentence.html,
      mount: sentence.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'pr-checks-and-check-first',
      eyebrow: 'When it starts',
      title: 'Red check? Already on it.<br>All green? Not a word.',
      lede: 'Investigate failing PR checks the moment CI turns red, and skip agent turns when nothing is wrong: a fast script looks first, so quiet checks finish with zero model turns. <a href="/features/software-factory">See the full Software Factory →</a>',
      html: checks.html,
      mount: checks.mount,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Checks around an Action',
      items: [
        {
          id: 'action-checks',
          flip: false,
          title: 'A check before the deploy. Another one after.',
          text: 'Run checks before or after eligible Happier&nbsp;Actions. Attach a workflow before a production deploy or after every commit. Wait for the check’s verdict, refuse with a clear reason, or pause for a human to approve.',
          points: [
            'Run automated checks before a Production deploy or after a commit or an eligible Happier Action',
            'Wait for a structured pass/fail verdict, refuse with a clear reason, or let a person approve',
            'Run on the acting person’s machine, and ask again if a shared check’s steps ever change',
          ],
          pic: { ...BEFORE, crop: GUARD, mcrop: [960, 384, 1124, 730], alt: 'Pre-deploy checks: Before a deploy to Production, wait for this workflow. When Before an Action, Action Deploy an app, Environment This environment · Production, While it runs Wait for its result or Just notify, If it fails Refuse or Let a person approve.' },
          cap: 'Checks run on the acting person’s machine before an Action proceeds.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'program',
      eyebrow: 'What it does',
      title: 'Agents, code and you.<br>One real workflow.',
      lede: 'A step can be anything, and hands exact values to the next. This one keeps a small shop up to date. Press a step to look inside.',
      html: program.html,
      mount: program.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'between',
      eyebrow: 'What it does',
      title: 'Put anything<br>in between.',
      lede: 'Sixteen parts, in any order and as deep as you like: a repeat inside a lane, a question inside a repeat, a workflow inside a workflow.',
      html: between.html,
      mount: between.mount,
    },

    {
      type: 'custom',
      id: 'code-step',
      eyebrow: 'What it does',
      title: 'Code looks first.<br>Agents sleep in.',
      lede: 'A step can be a few lines of your own code. Let it look whether there is anything to do, and wake an agent only then.',
      html: `${snow.html}${facts([
        ['“Nothing to do”', 'That is what a quiet run says in the history, with 0 agent turns beside it. Your phone stays silent.'],
        ['Between agents, too', 'Code can sort, count, compare or fetch. It gets what earlier steps found and hands exact values to the next one.'],
        ['Try one step again', 'Test a single step with the same input. Pin a result, and the slow steps before it needn’t run again.'],
        ['Move steps by hand', 'See the workflow as a map, on your phone as well. Drag a step, or put another one in between.'],
      ])}`,
      mount: snow.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'follow',
      label: 'Follow every step',
      items: [
        {
          id: 'follow-a-run',
          wide: true,
          title: 'Follow every step as it happens.',
          text: 'This is one approval-gated workflow preparing a release. Claude checked the build, a branch repaired what failed, and the release notes are held for a person to review. Every Run executes on your own machines and pauses for your approval wherever it matters.',
          points: [
            '<strong>One Run, several agents</strong>: parallel steps, repair branches and a review by a person, in one place.',
            '<strong>Results, not prose</strong>: a step hands exact fields to the next one, such as Passed, Failures and Version.',
            '<strong>Open any step</strong>: read what the agent did, step by step, and steer it from its own conversation.',
          ],
          pic: { ...RUN, crop: WHOLE_RUN, mcrop: [880, 28, 1000, 1240], alt: 'Prepare a release running in Happier Workflows: Step 1 Check the build finished in 33 seconds, an If branch ran Step 2 Fix the failures in 5 minutes 12 seconds, and Step 3 Write the release notes is Waiting for your review.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'change-steps',
      title: 'Change your mind<br>in the middle.',
      lede: '240 pages are being translated, and you’d like a second look after all. Add the step while it runs. It counts for every page that hasn’t got there yet.',
      html: `${marathon.html}${facts([
        ['You know before you press', '<b>Change steps in this Run</b> says beside each step for how many pieces the change still comes in time.'],
        ['What’s done stays done', 'A step that is under way or finished stays as it was, also when you try that piece again.'],
        ['Every piece has its row of steps', 'Read, Repair, Test, Second look, You decide. Leave one out, move one, or let it count only for payments.'],
        ['It turned out well?', 'Repeat it with its last steps. Or with its first ones, if you’d rather.'],
      ])}`,
      mount: marathon.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'many-pieces',
      label: 'A Run over many things',
      items: [
        {
          id: 'every-piece',
          wide: true,
          title: '“Are the photos done?”<br>181 of 240.',
          text: 'When a step goes over many things, the Run shows all of them in one picture and on a board: which step each one is at, who is on it, and what holds it up.',
          points: [
            '<strong>One cause, one card</strong>: twelve pieces wait for the same sign-in. You sign in once, and all twelve go on.',
            '<strong>Press a piece to open it</strong>: what came in, what each agent made of it, and which step failed.',
            '<strong>Close what you don’t need</strong>: a group of steps folds into one box that says “Checks · 181 of 240”.',
          ],
          pic: { r11: 'workflows/many-items', size: [2880, 1916], crop: [654, 500, 2184, 1402], mcrop: [664, 604, 560, 1000], alt: 'The Run “Translate the shop”, open on Items: 240 cups, bowls, plates, vases and jugs in six rows, most of them in colour because they are done. Below, a board with one card that needs you: a picture folder wants a new sign-in, and twelve pieces wait for it.' },
        },
        {
          id: 'steps-of-a-run',
          flip: true,
          title: 'One more step,<br>for 122 of 240',
          text: 'The steps every piece goes through stand beside the work. Add one between two others, leave one out, or say when it counts. A step your Project asks for can’t be left out, and says why.',
          points: ['Choose the agent and the model for each step', 'Pieces that already passed the place stay as they are', 'The same steps open as a Workflow, and you can keep them for next time'],
          link: { href: '#keep-how', label: 'It worked? Keep how →' },
          pic: { r11: 'workflows/many-steps', size: [2880, 2136], crop: [1960, 912, 840, 824], alt: 'The steps of a running job: Words, then the new step Compare the price with the English page, for 122 of 240, then Pictures, Check and You decide. “A change counts for pieces that haven’t got there yet. What is done stays.”' },
        },
      ],
    },

    {
      type: 'loop',
      id: 'one-run',
      eyebrow: 'What it does',
      title: 'In the app,<br>every step opens.',
      lede: 'The same Run, stop by stop. Toggle Pause for review on any step: independent lanes keep moving while risky actions wait for your tap.',
      gateLabel: 'Pause for review',
      stops: [
        { id: 'trigger', label: 'Trigger', icon: 'branch', marks: [{ mark: 'github', label: 'GitHub' }], title: 'Trigger', text: 'A pull request opens and the saved version of the Workflow starts on your Machine. A schedule, a CI job or Run now starts the same Run.', pic: { ...SENTENCE, crop: TRIGGER, alt: 'Workflow Sentence view showing a GitHub pull request trigger, a first review step and two parallel checks.' } },
        { id: 'check', label: 'Check the build', icon: 'terminal', marks: [{ mark: 'claude', label: 'Claude Code' }], title: 'Check the build', text: 'An Agent step runs the release checks and returns a typed result: Passed, Failures and Version. Later steps read those fields, never pasted prose.' },
        { id: 'fix', label: 'If it failed: fix it', icon: 'branch', title: 'If it failed: fix it', text: 'An If step reads Check the build · Passed. When it is No, Fix the failures gets the exact list of failures and repairs them.', pic: { ...RUN, crop: REPAIR, mcrop: [880, 278, 1000, 830], alt: 'Check the build returns passed, failures and version; the If step reads Check the build · Passed and Fix the failures reads Check the build · Failures.' } },
        { id: 'lanes', label: 'Side by side', icon: 'subagents', marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }], title: 'Side by side', text: 'Three changelog lanes run in parallel, each with its own agent and, if you like, its own Git worktree. Roles for this run swaps the agent behind a role for one Run.', pic: { ...ACTIVITY, crop: TIMELINE, mcrop: [880, 28, 1000, 988], alt: 'Prepare a release Activity: Check the build, If Passed is No then ran, Fix the failures in 5 minutes 12 seconds, three Update the changelog lanes for server, mobile and desktop, and Write the release notes waiting for your review.' } },
        { id: 'review', label: 'Review the notes', icon: 'review', gateDefault: true, title: 'Review the notes', text: 'Use this result, Edit result, Discuss, or Generate result and continue. Later steps get exactly the version you approve, from your desk or your phone.', pic: { ...REVIEW, crop: HELD, alt: 'Prepare the 0.3 release running, with Write changelog waiting for your review: the result drawer shows the Highlights, with Show full result, Use this result and Generate result and continue.' } },
        { id: 'result', label: 'Result', icon: 'check', title: 'Result', text: 'Posted back to the Session and to #releases. A Notify me step can ping you when there is news.' },
      ],
    },

    {
      type: 'custom',
      id: 'side-by-side',
      eyebrow: 'What it does',
      title: 'Many agents.<br>One finish line.',
      lede: 'Give each part of a big job to its own agent. They work side by side, each in its own copy of the code. Another agent checks what arrives, and sends back what isn’t right.',
      html: lanes.html,
      mount: lanes.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'in-session',
      eyebrow: 'What it does',
      title: 'One big job?<br>Your agent starts one itself.',
      lede: 'The multi&#8209;agent workflows people love in Claude, for every&nbsp;agent. Ask any session for a multi-part job. Your agent drafts the stages, you approve, and one result comes back to your thread.',
      html: session.html,
      mount: session.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'gate',
      eyebrow: 'What it does',
      title: 'Everything stops here.<br>Until you say go.',
      lede: 'You choose the step that needs a person. The workflow stops exactly there, on your desk and on your phone, and carries on once you answer.',
      html: gate.html,
      mount: gate.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'approvals',
      eyebrow: 'What it does',
      title: 'A person decides<br>exactly where it matters.',
      lede: 'One release Run, start to finish. It runs on its own and stops only where it needs your stamp, on your desk or on your phone.',
      html: approvals.html,
      mount: approvals.mount,
    },

    {
      type: 'custom',
      id: 'patterns',
      eyebrow: 'What it does',
      title: 'Ten ways agents<br>work as a team.',
      lede: 'Ten proven multi-agent patterns, ready in one click. Start from parallel implementations across worktrees, review-and-converge loops, specialist panels, or debates, and save any great Discussion as a reusable pattern.',
      html: ten.html,
      mount: ten.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'recipes',
      eyebrow: 'What it does',
      title: 'Start from a recipe.',
      lede: `${WORKFLOW_STARTERS.length} editable starters come pre-wired with a trigger you can change, and you can test the current draft or the saved copy in place. Give one to a session, and it keeps the work moving after every turn.`,
      html: recipesHTML(),
      mount: mountRecipes,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'every-run',
      eyebrow: 'What it did',
      title: 'What needs you<br>comes first.',
      lede: 'Every run in one place, sized by how much it wants from you. Questions are large. Work in progress is calm. What’s finished steps aside.',
      html: wall.html,
      mount: wall.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'runs',
      eyebrow: 'What it did',
      title: 'Open any run.<br>See who did what.',
      lede: 'Runs gathers every one across your Machines and sandboxes, whether a trigger started it or you did. Questions come first, then live work, then the history.',
      railLabel: 'Runs',
      items: [
        { id: 'now', label: 'Needs you first', icon: 'bell', title: 'Questions, reviews and sign-ins at the top.', text: 'Runs › Now opens on what is waiting for you: an agent’s question, a fix ready in Reviews, a Team sign-in an unattended Run needs. Answer it in place.',
          points: ['Each item opens straight to its question, review or sign-in', 'A parked Run gives its Machine slot back while it waits', 'The same items wait in Inbox and on your phone'],
          pic: { ...RUNS_NOW, crop: [752, 262, 1504, 594], mcrop: [760, 262, 940, 590], alt: 'Runs, Needs you with 3 waiting: a question on #1502 Export CSV drops emoji, a TypeError fix whose review is ready in Reviews, and a Team sign-in an unattended run needs before it can rotate a secret.' } },
        { id: 'slots', label: 'Live on every Machine', icon: 'machines', title: 'See what runs on each Machine and sandbox.', text: 'Automation slots show each laptop, server and cloud sandbox with the Runs it holds and its free slots. Pause all stops new starts while active Runs finish.',
          points: ['Slots per Machine come from its Run settings', 'Offline Machines queue Runs until they are back', 'Pause all skips new triggers; it never replays them later'],
          pic: { ...RUNS_NOW, crop: [752, 862, 1536, 510], mcrop: [740, 880, 940, 490], alt: 'Automation slots: build-1 with one parked run, build-2 full with two runs, a Daytona sandbox with one run, and build-3 offline.' } },
        { id: 'history', label: 'Every Run of a Workflow', icon: 'clock', title: 'Every Run of a Workflow, filtered by state.', text: 'Each Workflow keeps its own Runs: who or what started each one, when, how long it took, and where it is now. Filter to Working, Waiting, Finished or Flawed. <a class="ed-inline-link" href="#run-used">See what a Run used ↑</a>',
          points: ['Started by a label, a schedule, a person or CI', 'Step 2 of 3 tells you where a Run is without opening it', 'Keep history forever, or clear it'],
          pic: { ...RUNS_LIST, crop: [752, 826, 1408, 574], mcrop: [752, 826, 940, 574], alt: 'Work the agent-ok queue, All runs filtered to the last 7 days: two Working runs, Sidebar flickers on resize started by Issue labelled and Add retry to the webhook sender started by Task ready, with when they started and how long they took.' } },
        { id: 'run', label: 'One Run, step by step', icon: 'workflow', title: 'Open any Run to see each step and its agent.', text: 'A Run shows its steps in Map, Steps or Activity, with the agent behind each one and its own conversation. When you replay from a failed step, the Map marks visible completed prerequisites as Reused. A Run keeps the version it started with, unless you change it in the Run itself.',
          points: ['Open any step’s conversation to steer it', 'Retry one step, or run it again with another agent', 'The same Run on desktop, web and phone'],
          pic: { real: 'workflow-run.hero', crop: [700, 290, 1520, 1290], mcrop: [700, 290, 1000, 1290], alt: 'Ship the checkout update, Running on MacBook Pro: Prepare changes with Claude completed, Review changes with Codex completed, and Deploy preview with Claude running, each with Open conversation.' } },
      ],
    },

    {
      type: 'custom',
      id: 'why-it-ran',
      eyebrow: 'What it did',
      title: 'Why did it run?<br>And why didn’t it?',
      lede: 'Every trigger keeps a history: what came by, what your filter said, and which run it started. You never have to guess.',
      html: `${garden.html}${facts([
        ['Nothing came, or nothing arrived?', 'Two different things, and the history says which. When GitHub or your own server couldn’t be reached, you read that, too.'],
        ['Would it have run?', 'Test a trigger on something that happened last night. Nothing is started again.'],
        ['Turn it into a workflow', 'Something came by that you want handled next time? Choose <b>Automate this event</b>, check the draft and switch it on.'],
        ['Mend it there', 'Put in what was missing, send again only what didn’t arrive, or pause the trigger until a date.'],
      ])}`,
      mount: garden.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'run-used',
      label: 'What a Run used',
      html: compare.html,
      mount: compare.mount,
    },

    {
      type: 'custom',
      id: 'keep-how',
      title: 'It worked.<br>Keep how.',
      lede: 'Something went smoothly for once. Press <b>Use again</b> before anybody forgets: the setup, the team, the steps or the know-how, for the next time and the next person.',
      html: `${sheet.html}${facts([
        ['You choose what comes along', 'The setup, the same team, the steps as a Workflow, or how it was done as a Skill. It opens first, and nothing is saved before you say so.'],
        ['What stays out', 'Chats, private folders, keys and permissions from last time. A Skill keeps the words you pick, without keys. What the next person has to bring is named. Names and numbers written into the steps do come along, so read them before you share.'],
        ['With their own folder and keys', 'A colleague starts it like anything else, on their own computer and with their own accounts.'],
        ['Or simply for another month', 'New dates, new files, the same steps. <a href="/use-cases/repeat-a-report">A report that comes back every month</a>'],
      ])}`,
      mount: sheet.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'more',
      title: 'In your repo, in CI,<br>on your phone.',
      lede: 'Version in Git, run from CI, and steer from your phone. See how Workflows fit into your repo, CI pipelines, mobile approvals and failure recovery.',
      railLabel: 'Ship and operate',
      items: [
        { id: 'repo-file', label: 'Version in Git', icon: 'file', title: 'Version Workflows alongside your code.', text: 'Keep portable Workflow definitions in your Project checkout and review changes in pull requests.',
          points: [
            'Export a saved Workflow with its title and description to a .yaml or .yml file under .happier/workflows/',
            'Browse .happier/workflows in the Library and edit definitions as steps or YAML',
            'Approve new or changed file content once per Project; each Run freezes its accepted definition',
          ],
          pic: { code: REPO_CODE } },
        { id: 'ci', label: 'Run from CI', icon: 'terminal', title: 'Trigger and wait for workflows straight from CI or the CLI.', text: 'Validate workflows in CI, start runs with idempotency keys, and wait for structured JSON results from <a class="ed-inline-link" href="/features/ci-releases">GitHub Actions</a> or any script.',
          points: [
            'Validate a repository Workflow with happier workflow validate --workflow and its repo: reference',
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
            'Pass the failed step’s error code or typed cause into its recovery steps',
            'Retry just the failed step, run again, or hand it to a different coding agent',
            'Open the failed run in the editor, fix the step, and re-run from it while earlier steps keep their results',
            'Inspect a selected Run’s captured Event fields and step outputs, then pin an output for Test step',
            'Choose a step result for the Run Report and copy the recorded value',
            'Distinguish clearly between interrupted runs and uncertain outcomes after a restart',
          ],
          pic: { ...FAILED, crop: FAILURE, alt: 'Prepare the 0.3 release: Run test suite Failed with Codex. What went wrong explains the missing Passed field, with Retry step, Conversation, Workspace and Technical details.' } },
      ],
    },

    {
      type: 'custom',
      id: 'public-map',
      label: 'Share a Workflow map',
      html: `<div class="ed-spot wfm-split"><div class="ed-spot__text" data-quiet><h3 id="public-map-h">Show how it works, without an account.</h3><p>Share a Workflow as a read&#8209;only map. Send an unlisted link. Clients and partners inspect its steps and branches in a browser and comment when you allow it. Nobody can run it from the link, the same as <a class="ed-inline-link" href="/features/artifacts#public-link">Artifact links</a>.</p><ul class="ed-spot__pts"><li>Visitors open a read-only map showing triggers, branches, and approval gates without signing up, without permission to run the Workflow, and without seeing your machine credentials. Run history has its own authorization.</li><li>When enabled on the link, reviewers can leave comments and reactions without signing up. Review their notes inside Happier, revise the Workflow in the editor or Side Chat, and revoke or expire the link when done.</li></ul></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage wfm-stage" data-palette="glacier" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${publicMapHTML()}</div></figure></div>`,
      mount: mountPublicMap,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Workflows.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'plan', href: '#workflows-wall', title: 'One step or fifty', text: 'A trigger and one step make a whole workflow. Add steps, branches and lanes to the same one later.' },
        { icon: 'clock', href: '#anywhere', title: 'Automations anywhere', text: 'Put a trigger on a session, a machine, a database, a Bot and more, and the workflow starts by itself.' },
        { icon: 'blocks', href: '#between', title: 'Any kind of step', text: 'Agents, code, commands, Actions, conditions, repeats, retries, waits and cleanup in one Run.' },
        { icon: 'workflow', href: '#side-by-side', title: 'Agents side by side', text: 'Each part of the job gets its own agent and, if you like, its own Git worktree. A check joins them again.' },
        { icon: 'branch', href: '#one-run', title: 'Branches and repairs', text: 'An If step reads the result before it, and sends the exact failures to the agent that fixes them.' },
        { icon: 'agent', href: '#in-session', title: 'One-off workflows', text: 'Ask in any session. Your agent drafts the stages, you approve, and one result comes back.' },
        { icon: 'clock', href: '#week', title: 'Schedules and events', text: 'A time, a pull request, a failed check, a message, a webhook, a finished turn or a deploy starts it.' },
        { icon: 'keyboard', href: '#sentence', title: 'Written as a sentence', text: 'Say when it starts and what it does, or press a live event and build on it.' },
        { icon: 'issue', href: '#pr-checks-and-check-first', title: 'Failing checks, investigated', text: 'A red check on a pull request opens an investigation with the job’s log attached.' },
        { icon: 'gauge', href: '#pr-checks-and-check-first', title: 'Check first', text: 'A quick script looks before an agent wakes, so a quiet day costs no agent turns.' },
        { icon: 'server', href: '#automations-everywhere', title: 'Workflows on what you run', text: 'Machines, environments, databases, health checks and backups each list the ones that start there.' },
        { icon: 'lock', href: '#approvals', title: 'Approvals where you want them', text: 'Wait for you, Pause for review and Ask first, answered from your desk or your phone.' },
        { icon: 'check', href: '#action-checks', title: 'Checks around an Action', text: 'Hold a deploy until a workflow says yes, or start one after every commit.' },
        { icon: 'branch', href: '#change-steps', title: 'Change it while it runs', text: 'Add a step, leave one out or move it. It counts for every piece that hasn’t got there yet.' },
        { icon: 'board', href: '#many-pieces', title: 'Every piece in one picture', text: 'All 240 of them: which step each one is at, who is on it, and what holds it up.' },
        { icon: 'bookmark', href: '#keep-how', title: 'Use what worked again', text: 'Keep the setup, the team or the steps of something that went well.' },
        { icon: 'subagents', href: '#patterns', title: 'Ten team patterns', text: 'Debates, panels, parallel attempts and reviews that repeat until nothing is left to find.' },
        { icon: 'flask', href: '/features/goals', title: 'Until it’s really true', text: 'No steps to plan? Give an agent a goal, and it goes on until every condition is checked.' },
        { icon: 'file', href: '#recipes', title: 'Ready-made recipes', text: 'Editable starters for code, servers and sessions, each with a trigger you can change.' },
        { icon: 'inbox', href: '#runs', title: 'Every run in one place', text: 'What needs you, what is running on each machine, and everything that finished.' },
        { icon: 'terminal', href: '#run-used', title: 'A record of every run', text: 'The agent, machine, inputs and version it used, and the result it owed you.' },
        { icon: 'target', href: '#more', title: 'Git, CI and recovery', text: 'Keep workflows beside your code, start them from CI, and retry just the step that failed.' },
        { icon: 'store', href: '/features/store', title: 'Take one, give one', text: 'Start from a workflow somebody else published, and put yours in the Store when it works.' },
        { icon: 'globe', href: '#public-map', title: 'A map you can share', text: 'Clients read how a workflow runs, and comment if you let them. Nobody can start it from the link.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things that add up.',
      items: [
        { icon: 'gauge', href: '/features/machines', title: 'Run settings per Machine', text: 'Choose how many Runs may start at once on each Machine; extra Runs wait their turn.' },
        { icon: 'clock', href: '#specs', title: 'History you control', text: 'Each trigger’s History shows what fired and who edited it. Keep run history forever, or clear it.' },
        { icon: 'inbox', href: '/features/decisions', title: 'Questions in one inbox', text: 'A Run that waits for you shows up beside your agents’ questions, on every device.' },
        { icon: 'key', href: '/features/teams', title: 'Shared approval profiles', text: 'Share a profile with people, Teams or Groups; Team and Project defaults only tighten.' },
        { icon: 'team', href: '/features/teams', title: 'Team-visible Runs', text: 'Share Workflows with Can use or Can edit; teammates can answer a held review.' },
        { icon: 'machines', href: '/features/teams', title: 'Run on a teammate’s Machine', text: 'With Can use and Restricted access, you can start a Workflow on a teammate’s computer with the API key you picked. Your Happier sign-in stays with you.' },
        { icon: 'cloud', href: '/features/servers', title: 'Environment jobs and deploy on push', text: 'Run a job on a schedule, or deploy on push or merge, automatically or after you ask.' },
        { icon: 'database', href: '/features/servers', title: 'Backups, restore drills and updates', text: 'Nightly backups, restore drills and Machine updates run as Workflows you can watch.' },
        { icon: 'factory', href: '/features/software-factory', title: 'Work a labelled queue', text: 'Label an issue agent-ok and a Workflow turns it into a reviewed pull request. Turn on Also work on these to include Tasks already labelled agent-ok.' },
        { icon: 'review', href: '/features/reviews', title: 'PR review rules', text: 'Repository review and Review a pull request follow .happier/review-rules.json.' },
        { icon: 'check', href: '/features/app-testing', title: 'App tests as a step', text: 'Run a suite that uses your app before a deploy, on a pull request or every night.' },
        { icon: 'search', href: '#sentence', title: 'Test this trigger', text: 'Check whether a recent event would have matched, without replaying it.' },
        { icon: 'store', href: '/features/store#give', title: 'Share it with everybody, too', text: 'With one person, your team or everybody. The copy in the Store comes without your keys, and people make it their own.' },
        { icon: 'subagents', href: '#patterns', title: 'Save or share a method', text: 'When a job goes well, keep how it was done: the setup as a Preset, the people as a Crew, the steps as a Workflow, the know-how as a Skill.' },
        { icon: 'clock', href: '/use-cases/repeat-a-report', title: 'Run again & compare', text: 'Last month’s report, this month’s data. Check what carries over, run it again, and read both results side by side.' },
        { icon: 'sessions', href: '#recipes', title: 'Runs that continue a session', text: 'A saved Workflow can write into an existing conversation instead of starting another agent.' },
        { icon: 'pointer', href: '#sentence', title: 'Signed webhook triggers', text: 'Start Runs from signed GitHub deliveries, rotate the secret and replay a dead letter, or choose Poll for changes when no event may be missed.' },
      ],
    },

    {
      type: 'ledger',
      id: 'specs',
      title: 'Portable Workflows. Explicit consent. Full CLI and SDK.',
      rows: [
        {
          title: 'happier CLI & SDK',
          claim: 'Validate, start, wait on and trigger Runs from any shell.',
          body: 'CI calls the same Actions as Run now, with a scoped API token; a token can be limited to the Workflows it may run.',
          specs: [
            ['Runs', '<code>workflow run start · wait · get</code>'],
            ['Triggers', '<code>trigger add · run_now · test</code>'],
            ['Started by a script', '<code>automation run --idempotency-key</code> · <code>watch-pr</code>'],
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
            ['Snapshot', 'Each Run keeps the version it started with, unless you change it in the Run itself'],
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
        ['What is the difference between an automation and a workflow?', 'There is only one thing: a Workflow. Give it a trigger, such as a time, an interval or an event, and it starts by itself; that is what people call an automation. It can have one step or many, and the trigger is a setting you can add, change or switch off at any time. Without a trigger you start the same Workflow with <b>Run now</b>.'],
        ['How are Happier Workflows different from GitHub Actions or cron scripts?', 'Cron jobs and CI steps run fixed shell commands on throwaway runners. They can’t reason through a failing test, continue a coding session, or pause for you to edit a draft. Happier Workflows run on your own Machines, mix Claude, Codex, Antigravity and other agents with Actions and shell commands, and pass typed results between steps. CI can start and follow the same Run with <code>happier workflow run start</code>.'],
        ['Can an agent start a Workflow from inside my session?', 'Yes. The agent in any live session can write a one-off Workflow and run it on the spot: research with Claude Code, implement, have Codex and Antigravity review side by side, then verify. The Run starts under your usual approval rules, and its results come back to the session.'],
        ['What’s the difference between a saved Workflow and a one-off Workflow?', 'A saved Workflow is one you keep: it runs on schedules, repo events, Actions, chat or CI, and you can share it or version it in Git. A one-off Workflow is written by an agent for the job in front of it and runs inside the session. Both use the same steps, approvals and Machines.'],
        ['Can I choose the Agent each time I run a Workflow?', 'Add an Agent input and select it in the step’s Agent picker. A participant input can also use an existing Session or start a fresh model. Use For each to run a step for every participant in a list.'],
        ['Can a Workflow route work without giving the model tools?', 'Set an Agent step’s output to a yes/no decision, a choice, or a score. A later branch uses that typed result to decide what runs next.'],
        ['Can I start a Workflow from an event I already received?', 'Open a retained plugin Event and choose <b>Automate this event</b>. When its checkpointed or live source configuration is available, Happier opens a draft with the Machine that observed it. A Webhook draft carries the selected source into endpoint setup before you can save. A Folder Watch draft also opens in the watched directory. While a file is arriving, Events shows its folder, current size, and last write for up to 20 files per Machine, with a count of the rest. You can automate the completed Event after the file settles. To configure a new watch, choose <b>Watch a folder</b> in an empty Events feed or under Services on the Machine that holds the files. Try the edited filter against the retained Event and review the steps before saving. Choose <b>History</b> next to the saved Event trigger to see its History. Use <b>Turn on</b> and save when you’re ready to enable it.'],
        ['How do I see what happened to a trigger?', 'Open History on the saved trigger to see linked Runs, rejecting filter rules, observation gaps, the next scheduled cause, time zone, payer and quiet rules. Pause until a date, repair a missing input, or retry only a failed delivery. Triggers support schedules, one-offs, GitHub, eligible Session attention changes and MCP events—using a connected Machine when an encrypted event stays local. Use <b>Test with sample</b> where available to check a saved filter without starting a Run.'],
        ['What can a webhook-started Session do automatically?', 'It follows your own approval settings, like the work you start yourself. A push, a failed check or a colleague’s comment runs by itself. When an event can carry text from strangers, such as an issue in a public repository, you choose once: <b>Run by itself</b> or <b>Ask me before it changes something</b>. Neither is selected for you. A profile you set on the step, the Workflow or the trigger applies too.'],
        ['Can I pause a Workflow for approval before it deploys or opens a PR?', 'Yes. Turn on <b>Pause for review</b> for a step, and later steps wait until you choose <b>Use this result</b>, <b>Edit result</b>, <b>Discuss</b>, or <b>Generate result and continue</b>. Add a <b>Wait for you</b> step to ask for a yes or a value mid-Run. Or attach a Workflow <b>before an Action</b> such as a Production deploy, so a failing check refuses it with its reason or asks a person to approve. Actions inside a Run still follow your approval rules, so anything set to <b>Ask first</b> asks you.'],
        ['Where do I see every Run and what needs me?', 'Open <b>Runs</b>. <b>Now</b> lists what is waiting for you first (questions, results held for review, sign-ins), then the live Automation slots on each Machine and sandbox. Each Workflow also keeps its own Runs, which you can filter by Working, Waiting, Finished or Flawed, and any Run opens to its steps, agents and conversations.'],
        ['Can a Workflow watch a number or send it as a report?', 'Yes. Start one from <a href="/features/data-views#hear-about-it">a number your team shares</a>: it runs on a schedule or when the number moves, and sends the values with their charts. Each Run keeps the result it read, and you can open a side chat on it to ask why it changed.'],
        ['Can I start from a template?', `Yes. Ten built-in multi-agent patterns, such as Keep going until done, Plan with a panel and Parallel implementations, start from <b>Run…</b> in any session or Discussion. ${WORKFLOW_STARTERS.length} starters, such as Investigate a failing PR check and Nightly backups, come with an editable trigger. <b>Save as pattern</b> turns a good Discussion exchange into your own Workflow.`],
        ['Can I come back to an unfinished Workflow?', 'Reopen the editor on the same device to pick up your draft. Choose <b>Save</b> when you’re ready to update the Workflow and its triggers. When an Agent saves an edit, choose <b>Compare</b> beside the save status to inspect the two saved versions. Use <b>Compare</b> during Plan review to see an Agent’s proposal against the current saved Workflow.'],
        ['Can a check stop a deploy?', 'Yes. A Workflow that runs before a deploy can wait for its result and, if it fails, refuse the deploy with the reason shown to you and the agent, or let a person approve. An agent can’t approve its own refused Action. A person can still approve, so checks are guardrails, not tamper-proof Team enforcement.'],
        ['Can I version Workflows in Git and trigger them from CI?', 'Yes. Commit a Workflow under <code>.happier/workflows/</code> with a <code>.yaml</code> or <code>.yml</code> extension. CI uses a scoped API Token and <code>happier workflow run start</code> with a <code>repo</code> source and a reference such as <code>repo:.happier/workflows/ci.yaml</code>. Happier reads the selected Machine’s Project checkout, asks a person to approve new or changed file content, and freezes the accepted definition for that Run.'],
        ['Can a Workflow continue an existing Session?', 'Yes. Each step can start a fresh session, continue the session that started the Run, write into another existing session with the context it already has, or run as a Background run outside your transcript. Your own messages in that session always take priority.'],
        ['Can I start a Workflow from Slack, Discord or email?', 'Yes, through a conversation binding. A message in Discord, Telegram, Slack, GitHub or Email starts the Run, and the final result comes back to that thread. Chat input is text only, and Slack needs an installed, working integration.'],
        ['Can I run last month’s report again for this month?', 'Yes. Choose a new period, and the method stays while everything that belongs to the old month is left out: its figures, its approvals and the people who got it. You decide who gets the new one. <b>Repeat exactly</b> is the other choice: the same month again, and before it starts you see who would receive it again. If the steps changed while it ran, you choose instead: repeat it with its first steps, or with its last ones. If a month’s file is missing, the run names it and waits for you, and you repair just that month. <a href="/use-cases/repeat-a-report">See a report that comes back every month</a>'],
        ['Can a Workflow start when an agent gets stuck or a turn goes wrong?', 'Yes. Start one when a turn’s tests fail, when a session has cost more than an amount you choose, when its context is filling up, or when the agent asks something or proposes a plan. A second agent can then look at the failing test while you are away.'],
        ['What if my Machine is asleep or offline?', 'The Run waits in the queue until the Machine is back, then its daemon claims it. A repeated schedule waits, too: a daily run starts once when the computer is back, and a monthly report is made for each month that was missed. You can also run it somewhere else or skip it. Only a one-time start can be missed, and History says so. To keep triggers and schedules answered while every laptop sleeps, use <a href="/features/always-on">Always-On</a>: it wakes a cloud machine or starts a sandbox for the Run.'],
        ['Can every Run start on a fresh computer?', 'Yes. Choose a new cloud computer as the Workflow’s Machine, and each Run makes its own. Before you start, you see its size, who pays and, where the provider reports one, the price per hour. When the Run ends, also when it fails, the computer is deleted. You can have it stopped or kept on instead. Files that weren’t pushed are deleted with it. If a computer doesn’t start, the failed Run names it and lets you end it right there.'],
        ['What happens to cleanup after I stop a Run?', 'Put related steps in a Group and add cleanup under Always. If the Run is stopped and its Machine is offline, the Run shows that Happier could not run cleanup.'],
        ['What happens if I edit a Workflow while a Run is in progress?', 'Nothing breaks. Saving the Workflow changes only later Runs. To change the one that is running, choose <b>Change steps in this Run</b>: it says for how many pieces the change still comes in time. What is under way or done stays as it was. <a href="#change-steps">See it happen</a>'],
        ['How does Happier keep shell commands and shared Team checks safe?', 'Event values and step outputs are never pasted into shell commands; commands receive JSON on stdin and declared environment variables. A shared check runs on your Machine only after you review its steps and choose <b>Allow</b>, and again whenever its steps change. API Tokens never skip <b>Ask first</b> approvals, and an agent can’t arm a trigger without asking.'],
        ['Are Workflows free, self-hostable and end-to-end encrypted?', 'Yes. Workflows, triggers, built-in patterns and CI runs are free on Happier Cloud or your own Home. Steps run on your Machines with your existing agent subscriptions or keys, and definitions, trigger filters and Runs stay end-to-end encrypted on E2EE Accounts.'],
      ],
    },
  ],

  close: {
    title: 'Your repeatable work.<br>On rails.',
    text: 'Join the 0.3 alpha by email, or on Discord in #0-3-alpha.',
    gaTitle: 'Your repeatable work.<br>On rails.',
    gaText: 'An open-source app, running repeatable agent workflows on the machines you already own.',
  },
};
