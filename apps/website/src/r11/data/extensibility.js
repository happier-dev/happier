// Round 19 · Build & Extend Happier: everything a person can add, from a form in Settings to a full plugin, and how a plugin is made.
// A live scene opens the chapters (../scenes/extensibility): the plug-in potato, the kitchen counter (#start), the wheel changed while the car
// drives (#dev), the shape sorter (#types), the sandbag that jumps first (#tests), the real app with your pieces in yellow (#surface-map),
// the pinball machine (#events), the shop counter with your agent behind it (#embed) and the market street (#publish). The drawn app windows, the code and the lists follow them.
// Domain owners keep the full walkthroughs (Plugins, CLI & SDK, Actions, Workflows, Machines, Deployments, Design, Store).
// Grounding: packages/protocol/src/plugins/contributions/{catalog,families,webhooks,events,ui/surfaceRegistry,ui/v2}.ts,
// packages/protocol/src/workflows/workflowV1.ts (action leaf), packages/protocol/src/registries/registrySourcesV1.ts
// (design-md sources), apps/ui strings for provider authoring (settingsProviders.authoring), registries (add a registry)
// and project setup layers; packages/plugin-sdk/examples and packages/plugins/* (declaration shapes).
// Images are `real:` captures only (both -dark/-light verified on disk); every other demo is an .aui app recreation.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { facts } from '../scenes/markup.js';
import { bar, esc, highlight } from '../scenes/cli-sdk/parts.js';
import * as canyon from '../scenes/extensibility/canyon.js';
import * as counter from '../scenes/extensibility/counter.js';
import * as kitchen from '../scenes/extensibility/kitchen.js';
import * as map from '../scenes/extensibility/map.js';
import * as pinball from '../scenes/extensibility/pinball.js';
import * as potato from '../scenes/extensibility/potato.js';
import * as sorter from '../scenes/extensibility/sorter.js';
import * as stalls from '../scenes/extensibility/stalls.js';
import * as wheel from '../scenes/extensibility/wheel.js';
import { theme } from '../engines/runtime.ts';
import {
  icon as aIcon,
  mark as aMark,
  head as aHead,
  you as aYou,
  say as aSay,
  tools as aTools,
  row as aRow,
  group as aGroup,
  toggle as aToggle,
  btn as aBtn,
  field as aField,
  state as aState,
} from '../engines/aui.js';

const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) =>
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
      size,
      theme: theme(),
      pitch: size < 32 ? 1.6 : 2.0,
      depth: 0.9,
      accent: 0.5,
    });
  });
const langOf = (title, text) => (/^[\[{"]/.test(text) ? 'json' : title.endsWith('.md') ? 'text' : 'ts');
const codeBox = (title, text, lang = langOf(title, text)) =>
  `<div class="xs-term">${bar(esc(title))}<pre tabindex="0"><code>${lang === 'text' ? esc(text) : highlight(text, lang)}</code></pre></div>`;
const go = (href, label) =>
  `<a class="xx-go" href="${href}"${href.startsWith('http') ? ' rel="noopener"' : ''}>${esc(label)}<span aria-hidden="true"> →</span></a>`;

const DOCS = 'https://docs.happier.dev';

// Verified pairs in public/r11/real/ (2880×1800 captures; crops are in that space).
const THEMES = { real: 'theme-profiles.hero', crop: [824, 400, 1236, 1096] };

/* One choice among panels (tabs, rails, segmented toggles): buttons carry data-<k>t="i", panels data-<k>p="i".
   Arrow keys walk the buttons; the chosen panel gets data-on and the others `hidden` unless `keep` (then CSS decides,
   so a desktop layout can show every panel while a phone shows the chosen one). */
function choose(root, k, { keep = false, onPick } = {}) {
  const tabs = [...root.querySelectorAll(`[data-${k}t]`)];
  const panels = [...root.querySelectorAll(`[data-${k}p]`)];
  const pick = (i, focus = false) => {
    tabs.forEach((t, j) => {
      const on = j === i;
      t.setAttribute(t.getAttribute('role') === 'radio' ? 'aria-checked' : 'aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      t.toggleAttribute('data-on', on);
    });
    panels.forEach((p, j) => {
      p.toggleAttribute('data-on', j === i);
      if (!keep) p.hidden = j !== i;
    });
    if (focus) tabs[i].focus({ preventScroll: true });
    onPick?.(i);
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(i));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      pick((to + tabs.length) % tabs.length, true);
    });
  });
  return pick;
}

/* ── 1. Start with what you want to add (#start): the ladder ─────────────────────────────────────────────────────── */
// Rung 0 is the app's own provider form (CustomProviderAuthoringView; strings from settingsProviders.authoring), and one
// press turns it into the model picker that results. Rungs 1–4 are the R11 spectrum's samples.
const MODELS = [
  ['qwen3-coder-480b', 'Fetched from /v1/models'],
  ['llama-3.3-70b', 'Fetched from /v1/models'],
  ['deepseek-v3.1', 'Fetched from /v1/models'],
];
const providerForm = () => `<div class="xl__try" data-xl-try>
  <div class="aui aui--sheet xl__form" data-xl-view="form">
    <div class="aui-body">
      <div class="aui-sheet__h"><b>New provider</b><small>Any OpenAI- or Anthropic-compatible endpoint.</small></div>
      ${aGroup({
        title: 'Provider details',
        rows: [
          aRow({ title: 'Name', right: aField('Company gateway', { input: true }) }),
          aRow({ title: 'API compatibility', right: aField('OpenAI compatible') }),
          aRow({ title: 'Base URL', right: aField('https://gateway.example.com/v1', { input: true }) }),
          aRow({ title: 'Fetch models automatically', sub: 'Use the provider model-list endpoint', right: aToggle(true) }),
        ],
      })}
      <div class="aui-acts"><button type="button" class="aui-btn aui-btn--primary xl__connect" data-xl-connect>Connect provider</button></div>
    </div>
  </div>
  <div class="aui aui--sheet xl__picked" data-xl-view="picker" aria-hidden="true">
    <div class="aui-body">
      <div class="aui-sheet__h"><b>Company gateway</b><small>3 models, offered to every Agent that accepts them.</small></div>
      ${aGroup({
        title: 'Model',
        rows: MODELS.map(([m, sub], i) =>
          aRow({ title: m, sub, right: i === 0 ? `<span class="xl__check">${aIcon('check', 15)}</span>` : '', attrs: i === 0 ? 'data-on' : '' }),
        ),
      })}
      <div class="aui-acts"><button type="button" class="aui-btn aui-btn--text" data-xl-back tabindex="-1">Edit the provider</button></div>
    </div>
  </div>
</div>`;

const RUNGS = [
  {
    id: 'settings',
    name: 'In Settings',
    effort: 'Minutes · no code',
    text: 'Many additions are a form. Connect your own model endpoint, register an ACP agent, save a preset, turn a prompt into an Action or give it a key.',
    demo: providerForm,
    links: [
      ['/features/providers', 'Your own models'],
      ['/features/agents', 'An ACP agent'],
      ['/features/actions', 'Prompt Actions and shortcuts'],
      ['/features/machines', 'Machine presets'],
    ],
  },
  {
    id: 'skill',
    name: 'A Skill',
    effort: 'Minutes · a Markdown file',
    text: 'Write instructions once and call them with <code>$release-notes</code> in any agent. Add scripts when you need them.',
    code: {
      title: 'skills/release-notes/SKILL.md',
      text: `---
name: release-notes
description: Draft release notes from merged PRs.
---
List the pull requests merged since the last tag.
Group them by area, one line each, in plain words.
Never publish; leave the draft for review.`,
    },
    links: [['/features/plugins', 'The Skills library']],
  },
  {
    id: 'bot',
    name: 'A Bot template',
    effort: 'An afternoon · one JSON release',
    text: 'Package a whole Bot, with its identity, instructions, the rules and skills you choose, and the software, sign-ins and MCP servers it needs. Everyone who uses it gets their own copy.',
    code: {
      title: 'templates/release-captain.json',
      text: `{
  "v": 1,
  "version": "1.2.0",
  "releasedAtMs": 1764288000000,
  "changelog": "Adds the prerelease check.",
  "content": { … }
}`,
    },
    links: [['/features/bots', 'Bots']],
  },
  {
    id: 'agent',
    name: 'A declared agent',
    effort: 'A day · data, no runtime code',
    text: 'Bring any ACP coding agent in a plugin. Name its binary and options; Happier opens the Session, approvals and transcript.',
    code: {
      title: 'definePlugin · an ACP agent',
      text: `agents: {
  acme: { declaration: {
    title: 'Acme Agent',
    primary: 'sessions',
    runtime: {
      kind: 'acp',
      transport: { kind: 'stdio',
        executable: { kind: 'systemTool', id: 'acme' },
        args: ['acp'] },
      definition: { mcp: { policy: 'pass_through' } },
    },
  } },
},`,
    },
    links: [[`${DOCS}/plugins/agent-runtimes/acp`, 'ACP agents in the SDK']],
  },
  {
    id: 'plugin',
    name: 'A full plugin',
    effort: 'Your product · TypeScript',
    text: 'Agent runtimes, typed Actions, native pages and widgets, background services: the same SDK every built-in plugin uses.',
    code: {
      title: 'src/index.ts',
      text: `export const { manifest, activate } = definePlugin({
  id: 'com.acme.release',
  version: '1.0.0',
  entrypoints: { daemon: './dist/index.js' },
  agents: { release: releaseAgent },
  actions: { 'cut-release': cutRelease },
  skills: { notes: { directory: 'skills/release-notes' } },
  ui: { views: [releasesPage, openPrsWidget], renderers },
});`,
    },
    links: [[`${DOCS}/plugins/quickstart`, 'Plugin quickstart']],
  },
];

const ladderHTML = () => `${kitchen.html(RUNGS.map((r) => [r.id, esc(r.name), esc(r.effort)]))}<div class="xs-wrap xl">${RUNGS.map(
  (r, i) => `<div class="xl__panel" role="tabpanel" id="xl-p-${r.id}" aria-labelledby="xl-t-${r.id}"${i === 0 ? ' data-on' : ''} data-xlp="${i}">
    <div class="xl__w"><h3>${esc(r.name)}</h3><p>${r.text}</p><p class="xs-links">${r.links.map(([h, l]) => go(h, l)).join('')}</p></div>
    <div class="xl__demo">${r.demo ? r.demo() : codeBox(r.code.title, r.code.text)}</div>
  </div>`,
).join('')}</div>`;

function mountLadder(sec) {
  // Every panel shares one grid cell and keeps the tallest one's height, so picking a dish moves nothing.
  choose(sec, 'xl', { keep: true });
  kitchen.mount(sec);
  const tryEl = sec.querySelector('[data-xl-try]');
  const set = (picked) => {
    tryEl.toggleAttribute('data-picked', picked);
    tryEl.querySelector('[data-xl-view="form"]').setAttribute('aria-hidden', String(picked));
    tryEl.querySelector('[data-xl-view="picker"]').setAttribute('aria-hidden', String(!picked));
    tryEl.querySelector('[data-xl-connect]').tabIndex = picked ? -1 : 0;
    tryEl.querySelector('[data-xl-back]').tabIndex = picked ? 0 : -1;
  };
  tryEl.querySelector('[data-xl-connect]').addEventListener('click', () => set(true));
  tryEl.querySelector('[data-xl-back]').addEventListener('click', () => set(false));
}

/* ── 2. Add a tool, then decide who can call it (#tools) ─────────────────────────────────────────────────────────── */
// In: an MCP server from the Store (store kind mcpServer: "Happier asks which Agents get it"), its tools asking first.
// Out: Cursor on `happier mcp serve` finding and running a plugin Action (cli-sdk FAQ, the plugins page's editor demo),
// and the same Action from the CLI path it declares and the SDK (cli-sdk #console's plugin Action form).
const TOOL_IN = `<div class="aui xt__win" aria-hidden="true">
  ${aHead({ mark: 'm:linear', title: 'Linear', sub: 'MCP server · added from the Store', more: true })}
  <div class="aui-body">
    ${aGroup({
      rows: [
        aRow({ title: 'Agents', sub: 'Who gets its tools', right: aField('Claude Code, Codex') }),
        aRow({ title: 'Tools', sub: 'How its tools ask', right: '<span class="ed-seg aui-seg" aria-hidden="true"><span data-on>Ask first</span><span>Allowed</span></span>' }),
      ],
    })}
    <div class="xt__feed">
      ${aTools([{ g: 'm:linear', name: 'list_issues', detail: 'payments-api · open · label: billing' }], { status: '<span class="ed-chip ed-chip--needs xt__ask"><i></i>Asked first</span>' })}
      ${aSay('Three open billing issues. #412 is the retry bug from yesterday’s incident.')}
    </div>
  </div>
</div>`;
const TOOL_OUT = `<div class="aui xt__win" aria-hidden="true">
  ${aHead({ mark: 'm:cursor', title: 'Cursor', sub: 'Happier MCP server connected', more: false })}
  <div class="aui-feed"><div class="aui-feed__in">
    ${aYou('Cut the 2.4.0 release')}
    ${aTools([
      { g: 'search', name: 'action_spec_search', detail: '“cut a release”' },
      { g: 'workflow', name: 'action_execute', detail: 'Cut a release · version 2.4.0' },
    ], { status: '' })}
    ${aSay('Cut a release is set to Ask first, so it is waiting for you in your Happier Inbox.')}
  </div></div>
</div>`;
const TOOL_CODE = `# The CLI path the Action declares
$ happier release cut --version 2.4.0

// The SDK, by the plugin's id
await happier.machine(machineId).actions.invoke(
  { pluginId: 'com.acme.release', localId: 'cut-release' },
  { version: '2.4.0' },
);`;

const toolsHTML = () => `<div class="xt" data-xt>
  <div class="ed-seg xt__seg" role="tablist" aria-label="Direction">
    <button type="button" role="tab" aria-selected="true" data-on data-xtt="0" aria-controls="xt-in">Into your agents</button>
    <button type="button" role="tab" aria-selected="false" tabindex="-1" data-xtt="1" aria-controls="xt-out">Out to your tools</button>
  </div>
  <div class="xt__pair">
    <figure class="xt__card" id="xt-in" role="tabpanel" data-on data-xtp="0" aria-label="An MCP server reaching your agents">
      <figcaption class="xt__cap"><b>Into your agents</b><span>A server from the Store, a plugin or your own setup. You choose which Agents get it and how its tools ask.</span></figcaption>
      <div class="xt__stage">${TOOL_IN}</div>
    </figure>
    <figure class="xt__card" id="xt-out" role="tabpanel" data-xtp="1" aria-label="Your editor running a Happier Action">
      <figcaption class="xt__cap"><b>Out to your tools</b><span>Your editor runs Happier’s Actions over MCP. Anything set to Ask first still waits for you.</span></figcaption>
      <div class="xt__stage">${TOOL_OUT}</div>
    </figure>
  </div>
  <div class="xt__code">${codeBox('The same Action from a script', TOOL_CODE)}</div>
  ${facts([
    ['From a plugin', `<code>mcp.servers</code> brings hosted or managed servers, and <code>mcp.discoverySources</code> finds more while Happier runs. Inline MCP Apps use the Session’s tool permissions. <a href="/features/plugins">MCP servers and the Store</a>`],
    ['From your editor', '<code>happier mcp serve</code> lists the Actions you enable in Settings → Actions. Your approval rules stay as they are. <a href="/features/cli-sdk">CLI, API and SDK</a>'],
    ['From your own app', `Call <code>POST /v1/actions/:actionId</code> with a scoped API key, or embed a scoped Conversation on an allowed origin with its authorized controls. <a href="#embed">See it on a website</a>, or read <a href="${DOCS}/extending/embed" rel="noopener">Embed a Session</a>`],
  ])}
</div>`;

const mountTools = (sec) => {
  const root = sec.querySelector('[data-xt]');
  if (root) choose(root, 'xt', { keep: true });
};

/* ── 3. Turn an event into a Workflow step (#events) ─────────────────────────────────────────────────────────────── */
// webhooks.ts (verifier github_hmac_sha256_v1, handlerAction), events.ts (kind 'event' + payloadSchema), subjectKinds,
// actions (the Action specimen), workflowV1.ts WorkflowActionLeafV1 (kind 'action', input bindings, pauseForReview).
const EV_STEPS = [
  {
    id: 'delivery',
    short: 'Signature',
    t: 'A delivery arrives',
    s: 'GitHub sends a pull request. Happier checks its signature before anything runs.',
    keys: ['webhooks'],
    view: `<div class="aui xe__win" aria-hidden="true">
      ${aHead({ mark: 'm:github', title: 'GitHub', sub: 'Webhook · Acme Release', more: false, pill: { tone: 'ok', text: 'Signature checked' } })}
      <div class="aui-body">${aGroup({
        title: 'Latest delivery',
        rows: [
          aRow({ g: 'm:github', title: 'pull_request · opened', sub: 'payments-api #482 · Add idempotency keys', meta: '12:04' }),
          aRow({ g: 'workflow', title: 'Handed to an Action', sub: 'Receive a pull request', meta: '12:04' }),
        ],
      })}</div>
    </div>`,
  },
  {
    id: 'rule',
    short: 'Rule',
    t: 'A rule matches it',
    s: 'The plugin names the event. People pick the repository it watches from a list the plugin fills in.',
    keys: ['events', 'subjectKinds'],
    view: `<div class="aui xe__win" aria-hidden="true">
      ${aHead({ mark: 'workflow', title: 'Release check', sub: 'Workflow · payments-api', more: true, pill: { tone: 'ok', text: 'On' } })}
      <div class="aui-body">
        <p class="xe__rule">When <b>a pull request opens</b> in <b>payments-api</b>, run <b>Release check</b>.</p>
        ${aGroup({
          title: 'Trigger',
          rows: [
            aRow({ title: 'Event', right: aField('Pull request opened') }),
            aRow({ title: 'Repository', right: aField('payments-api') }),
          ],
        })}
      </div>
    </div>`,
  },
  {
    id: 'action',
    short: 'Action',
    t: 'A typed Action runs as a step',
    s: 'Any Action can be a Workflow step. Its inputs bind to the event, so the step gets a real version and repository.',
    keys: ['actions', 'inputTypes'],
    code: {
      title: 'definePlugin · the Action behind the step',
      text: `actions: {
  'release-check': {
    title: 'Check a release',
    execution: { target: 'daemon' },
    surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'],
    dangerLevel: 'safe',
    inputSchema,   // { repo, pullRequest }
    resultSchema,  // { ready, needsWork }
    run: async (input) => checkRelease(input),
  },
},`,
    },
  },
  {
    id: 'result',
    short: 'Run',
    t: 'Its result lands in the Run',
    s: 'The Run shows what the step found, and the next step can read it. You can pause there to review.',
    keys: ['workflows'],
    view: `<div class="aui xe__win" aria-hidden="true">
      ${aHead({ mark: 'workflow', title: 'Release check', sub: 'Run · started by payments-api #482', more: false, pill: { tone: 'needs', text: 'Waiting for you' } })}
      <div class="aui-body">${aGroup({
        title: 'Steps',
        rows: [
          aRow({ g: 'circleCheck', title: 'Check the release', sub: '3 packages ready · 1 needs a changelog', meta: '18 s' }),
          aRow({ g: 'pause', title: 'Review before tagging', sub: 'Paused for your review', right: aBtn('Continue', 'primary') }),
          aRow({ g: 'chat', title: 'Draft the changelog', sub: 'Claude Code · reads the step above', meta: 'Next' }),
        ],
      })}</div>
    </div>`,
  },
];

const eventsHTML = () => `${pinball.html(EV_STEPS.map((s) => [s.id, esc(s.short)]))}<div class="xs-wrap xl">${EV_STEPS.map(
  (s, i) => `<div class="xl__panel" role="tabpanel" id="xe-p-${s.id}" aria-labelledby="xe-t-${s.id}"${i === 0 ? ' data-on' : ''} data-xep="${i}">
    <div class="xl__w"><h3>${esc(s.t)}</h3><p>${esc(s.s)}</p><p class="xs-keys">${s.keys.map((k) => `<code>${esc(k)}</code>`).join('')}</p></div>
    <div class="xl__demo">${s.view || codeBox(s.code.title, s.code.text)}</div>
  </div>`,
).join('')}</div>
<p class="xs-links xs-links--mid">${go('/features/workflows', 'Build the Workflow')}${go('/features/actions', 'Every Action, and who can run it')}${go(`${DOCS}/plugins/guides/webhooks`, 'Webhooks in the SDK')}</p>`;

const mountEvents = (sec) => {
  pinball.mount(sec, choose(sec, 'xe', { keep: true }));
};

/* ── 4. Interactive UI Surface Extension Map (#surface-map) ───────────────────────────────────────────────────────── */
// Each region is a real host placement (ui/surfaceRegistry.ts containers); `keys` are the manifest names it declares.
const REGIONS = [
  {
    id: 'sidebar',
    name: 'Sidebar & custom pages',
    short: 'Pages',
    summary:
      'Give your plugin a full page in the sidebar, for the whole app, one Project, one Machine or one deploy Environment.',
    adds: [
      'A full page with its own location, filters and Back / Forward history',
      'Pages scoped to a Project, a Machine or a deployment Environment',
      'Filter fields and a row mark on supported built-in lists',
      'Open another of your views in place, or in its own desktop window',
    ],
    keys: ['ui.views', "container: 'appPage'", 'ui.listExtensions'],
    code: {
      title: 'definePlugin · a page in the sidebar',
      text: `ui: {
  views: [{
    id: 'releases',
    title: 'Releases',
    container: 'appPage',
    target: { kind: 'app' }, // or project, machine
    renderer: 'releases-native',
  }],
},`,
    },
    doc: '/plugins/ui',
  },
  {
    id: 'palette',
    name: 'Command palette & Actions',
    short: 'Actions',
    summary:
      'Write one typed Action. People find it in the command palette, agents call it as a tool, scripts run it from the CLI.',
    adds: [
      'An entry in the command palette, with your title and input form',
      'The same Action as an agent tool, a CLI command, over MCP and the SDK',
      'A confirmation step and Ask first / Allow settings, handled by Happier',
      'Row actions and buttons on your own pages, wired to the same Action',
    ],
    keys: ['actions', "placementBindings: ['commandPalette']", 'cli.path'],
    code: {
      title: 'definePlugin · one Action, every surface',
      text: `actions: {
  'cut-release': {
    title: 'Cut a release',
    cli: { path: ['release', 'cut'] },
    execution: { target: 'daemon' },
    placementBindings: ['commandPalette'],
    dangerLevel: 'safe',
    inputSchema, resultSchema,
    run: async (input) => cutRelease(input),
  },
},`,
    },
    doc: '/plugins/api/actions-tools-commands',
  },
  {
    id: 'session',
    name: 'Transcript & Session header',
    short: 'Transcript',
    summary:
      'Sit inside the conversation: typed activity in the transcript, buttons in the header, and your view in the slots Happier keeps for reviews and subagents.',
    adds: [
      'Typed activity rows in the transcript, drawn from your data',
      'Buttons in the Session header that open your view or run an Action',
      'Your view in host slots: review findings, PR content, subagent launch and details',
      'A section in the Session’s Work tab and in Agent settings',
    ],
    keys: ['transcriptActivities', 'sessionHeaderActions', "container: 'reviewFinding'"],
    code: {
      title: 'definePlugin · a header button',
      text: `sessionHeaderActions: {
  'open-deploy': {
    title: 'Open deploy status',
    command: { kind: 'openSurface', destination: 'deploy-status' },
  },
},`,
    },
    doc: '/plugins/ui',
  },
  {
    id: 'panels',
    name: 'Side panels & details',
    short: 'Panels',
    summary:
      'Sit beside the work: a tab in the Session sidebar, a live section in its details, and panels in the Browser and Services.',
    adds: [
      'A tab in the Session sidebar, with an optional count badge',
      'A live section in Session details, fed by your Resource',
      'A panel in the Browser, or beside running Services',
      'Desktop panes beside or below the transcript',
    ],
    keys: ["container: 'rightSidebarTab'", 'sessionInfoSections', "container: 'browserPanel'"],
    code: {
      title: 'definePlugin · a tab beside the Session',
      text: `ui: {
  views: [{
    id: 'deploy-status',
    title: 'Deploy',
    container: 'rightSidebarTab',
    target: { kind: 'session' },
    renderer: 'deploy-native',
  }],
},`,
    },
    doc: '/plugins/ui',
  },
  {
    id: 'composer',
    name: 'Composer chips & attachments',
    short: 'Composer',
    summary:
      'Let people pull your data straight into a prompt, as an inline chip, a structured attachment or a toolbar control.',
    adds: [
      'Inline reference chips people search and insert as they type',
      'Structured attachments that ride along in the draft’s tray',
      'Toolbar controls, pinned or tucked into the + menu',
      'A region above or below the composer, or a badge in its status strip',
    ],
    keys: ['composerReferences', 'composerAttachments', 'composerControls', 'composerRegions'],
    code: {
      title: 'definePlugin · ticket chips in the composer',
      text: `composer: {
  references: {
    tickets: defineComposerReference({
      title: 'Tickets', icon: 'search', ...ticketSearch,
    }),
  },
  attachments: {
    ticket: defineComposerAttachment({
      title: 'Ticket', icon: 'file', cardinality: 'many',
      value: defineProtocolObject(
        { key: defineProtocolString() }, { policy: 'closed' },
      ),
    }),
  },
},`,
    },
    doc: '/plugins/guides/composer',
  },
  {
    id: 'widgets',
    name: 'Board & Home widgets',
    short: 'Widgets',
    summary:
      'Ship a live widget people can drop on Home, a Work Board or beside a session, and resize to fit.',
    adds: [
      'Widgets on Home, personal Work Boards, a session’s Widgets and its Overview',
      'Typed inputs, so two copies of one widget can show different things',
      'Small, medium and wide sizes that people step through',
      'Live updates pushed from your Resource, with no polling clock',
    ],
    keys: ["container: 'widget'", 'sizeDeclaration', 'resources'],
    code: {
      title: 'definePlugin · a resizable widget',
      text: `ui: {
  views: [{
    id: 'open-prs',
    title: 'Open PRs',
    container: 'widget',
    target: { kind: 'app' },
    renderer: 'open-prs-native',
    sizeDeclaration: {
      sizes: ['small', 'medium', 'wide'],
      defaultSize: 'medium',
    },
  }],
},`,
    },
    doc: '/plugins/ui#embedded-session-widgets',
  },
  {
    id: 'notch',
    name: 'Desktop notch & Overview',
    short: 'Notch',
    summary:
      'Reach people on the desktop without a window in the way: widgets in a session’s Overview, compact cards built for the notch.',
    adds: [
      'Your widgets placed directly in the person’s Overview',
      'Compact approval cards sized for the notch and popover rows',
      'Any of your views opened in its own desktop window',
      'Actions that open, pin or move the notch for the person',
    ],
    keys: ['ApprovalPrompt chrome="compact"', "presentation: 'window'", 'desktop.notch.set'],
    code: {
      title: 'plugin-ui · built for the notch',
      text: `// Open your page in its own desktop window
await hostApi.openSurface('releases', undefined, {
  presentation: 'window',
});

// A compact approval card that fits the notch
<ApprovalPrompt chrome="compact" tone="attention"
  title="Publish v2.4.0"
  footer={<DecisionButtons />} />`,
    },
    doc: '/plugins/ui/react-native',
  },
  {
    id: 'settings',
    name: 'Settings & admin panels',
    short: 'Settings',
    summary:
      'Typed settings with a form Happier draws for you: toggles, selects, secrets, status and buttons, no UI bundle required.',
    adds: [
      'A settings page Happier renders from your descriptors, accessible by default',
      'Account-wide settings with typed fields and defaults your handlers read',
      'Secret fields, status readouts and action buttons in the same form',
      'Your fields in an existing settings group, or a settings view of your own',
    ],
    keys: ['settings', 'ui.settingsPages', 'ui.settingsGroups'],
    code: {
      title: 'plugin.json · a host-rendered settings page',
      text: `"settings": [{ "id": "preferences", "title": "Deploy defaults",
  "target": { "kind": "plugin" }, "scope": "account",
  "fields": [{ "id": "region", "title": "Region",
    "schema": { "type": "string" }, "default": "eu-west" }] }],
"ui": { "settingsPages": [{ "id": "settings", "title": "Deploy",
  "group": { "kind": "plugin", "localId": "deploy" },
  "renderer": "settings-form" }] }`,
    },
    doc: '/plugins/ui/settings-ui',
  },
];

const panelHTML = (r, i) => `<div class="xm__panel" role="tabpanel" id="xm-p-${r.id}" aria-labelledby="xm-t-${r.id}"${i === 0 ? ' data-on' : ''} data-xp="${r.id}">
  <div class="xl__w"><h3>${esc(r.name)}</h3><p>${esc(r.summary)}</p><ul class="xm__adds">${r.adds.map((a) => `<li>${esc(a)}</li>`).join('')}</ul><p class="xs-links">${go(`${DOCS}${r.doc}`, 'Read the guide')}</p></div>
  <div class="xl__demo">${codeBox(r.code.title, r.code.text)}<p class="xs-keys" aria-label="Manifest keys">${r.keys.map((k) => `<code>${esc(k)}</code>`).join('')}</p></div>
</div>`;

const surfaceMapHTML = () => `<div class="xm" data-xm>${map.html(REGIONS)}
  <div class="xs-wrap"><div class="xm__tabs" role="tablist" aria-label="Regions of the Happier app">${REGIONS.map((r, i) => `<button type="button" class="xm__chip" role="tab" id="xm-t-${r.id}" aria-controls="xm-p-${r.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-xt="${r.id}">${esc(r.short)}</button>`).join('')}</div>
  <div class="xm__panels">${REGIONS.map(panelHTML).join('')}</div>
  <p class="xm__hint">Every region reads live data the same way: your plugin’s Resources push updates to its pages, widgets and panels.</p></div>
</div>`;

function mountSurfaceMap(sec) {
  const root = sec.querySelector('[data-xm]'), ids = REGIONS.map((r) => r.id);
  const tabs = [...root.querySelectorAll('[data-xt]')], panels = [...root.querySelectorAll('[data-xp]')], hots = [...root.querySelectorAll('[data-xr]')];
  const centre = map.mount(root);
  const show = (id, focus = false) => {
    hots.forEach((h) => h.toggleAttribute('data-on', h.dataset.xr === id));
    tabs.forEach((t) => { const on = t.dataset.xt === id; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus({ preventScroll: true }); });
    panels.forEach((p) => p.toggleAttribute('data-on', p.dataset.xp === id));
    centre(id);
  };
  hots.forEach((h) => h.addEventListener('click', () => show(h.dataset.xr)));
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.xt));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      show(ids[(to + ids.length) % ids.length], true);
    });
  });
  show(ids[0]);
}

/* ── 5. Start projects from templates (#templates) ───────────────────────────────────────────────────────────────── */
// Starters (registryStarterV1, StoreStarterListing "Start a project"), project setup layers (projectSetupLayers.ts:
// the repository's file, a named shared setup, "just for you"), plugin project adapters, app templates (Store Apps).
const TPL = [
  {
    n: 1,
    t: 'Pick a starter',
    s: 'Starters come from the catalogs you add.',
    body: aGroup({
      title: 'Acme templates',
      rows: [
        aRow({ g: 'm:nextjs', title: 'Next.js + Postgres', sub: 'Web app with auth and a database', attrs: 'data-on' }),
        aRow({ g: 'phone', title: 'Expo app', sub: 'iOS, Android and web' }),
        aRow({ g: 'terminal', title: 'Go API', sub: 'HTTP service with migrations' }),
      ],
    }) + `<div class="aui-acts">${aBtn('Start a project', 'primary')}</div>`,
  },
  {
    n: 2,
    t: 'Review the setup',
    s: 'Each line says where it came from.',
    body: aGroup({
      title: 'Scripts and services',
      rows: [
        aRow({ g: 'terminal', title: 'dev', sub: 'pnpm dev', meta: 'Repository' }),
        aRow({ g: 'table', title: 'db', sub: 'Postgres 16', meta: 'Acme web' }),
        aRow({ g: 'sliders', title: 'Port 3001', sub: 'Instead of 3000', meta: 'Just for you' }),
        aRow({ g: 'wrench', title: 'Bun toolchain', sub: 'Found by a plugin adapter', meta: 'Plugin' }),
      ],
    }),
  },
  {
    n: 3,
    t: 'Open the project',
    s: 'Its services run on the Machine you chose.',
    body: aGroup({
      title: 'northwind-web · studio-mac',
      rows: [
        aRow({ g: 'globe', title: 'web', sub: 'localhost:3001', right: '<span class="ed-chip ed-chip--live"><i></i>Running</span>' }),
        aRow({ g: 'table', title: 'db', sub: 'Postgres 16', right: '<span class="ed-chip ed-chip--live"><i></i>Running</span>' }),
      ],
    }) + `<div class="aui-acts">${aBtn('Deploy as an app')}${aBtn('New session', 'primary')}</div>`,
  },
];

const templatesHTML = () => `<div class="xp" data-quiet>
  <ol class="xp__cards">${TPL.map(
    (c) => `<li class="xp__card">
      <p class="xp__h"><span class="xp__n tnum" aria-hidden="true">${c.n}</span><b>${esc(c.t)}</b><small>${esc(c.s)}</small></p>
      <div class="aui aui--sheet xp__win" aria-hidden="true"><div class="aui-body">${c.body}</div></div>
    </li>`,
  ).join('')}</ol>
  ${facts([
    ['Starters', 'Publish a catalog of maintained repository templates. People start a project from one in the Store. <a href="/store#kind-starter">Starters in the Store</a>'],
    ['Project setup', 'Scripts, services and toolchains come from the repository’s files, a shared setup and personal choices. <code>projectNativeAdapters</code> reads a toolchain Happier does not know. <a href="/features/machines">Machines and setup</a>'],
    ['App templates', 'Package services, setup and secrets as an app. Happier asks which Machine to deploy it on and shows every service it will start. <a href="/features/deployments">Deployments</a>'],
  ])}
</div>`;

/* ── A chat with your agent on your own site (#embed) ─────────────────────────────────────────────────────────────── */
// Words and choices from the app's Settings › Embeds (embedSettingsTranslations); the code is packages/embed (React) and embed.createCredential of the SDK.
const EMBED_SHEET = `<div class="aui aui--sheet" aria-hidden="true"><div class="aui-body">
  <div class="aui-sheet__h"><b>Ask the bakery</b><small>Let other apps show Happier chats, with only the access you choose.</small></div>
  ${aGroup({ title: 'Where it can appear', rows: [aRow({ g: 'globe', title: 'https://rye.example.com' })] })}
  ${aGroup({
    title: 'What people can do',
    rows: [
      aRow({ title: 'Send messages', sub: 'Includes stopping the agent and attaching files.', right: aToggle(true) }),
      aRow({ title: 'Approve', sub: 'Off: approvals come to you.', right: aToggle(false) }),
      aRow({ title: 'Visitors may start this computer', sub: 'When off, messages wait until you start it.', right: aToggle(false) }),
      aRow({ title: 'Models', right: aField('1 model') }),
    ],
  })}
  ${aGroup({ title: 'Appearance', rows: [aRow({ title: 'Corners', right: '<span class="ed-seg aui-seg"><span>Sharp</span><span>Soft</span><span data-on>Round</span></span>' }), aRow({ title: 'Font family', right: aField('Georgia', { input: true }) })] })}
</div></div>`;
const EMBED_CODE = `// On your page
<HappierSession
  happierUrl="https://happier.example.com"
  sessionId={order.sessionId}
  title="Ask the bakery"
  getCredential={getCredential}
/>

// On your server, once you know who is asking
await happier.embed.createCredential({
  sessionId, embedPublicKey, expiresInSeconds: 600,
});`;
const embedHTML = () => `${counter.html}${facts([
  ['The real conversation', 'The messages, tool cards and approvals you know from Happier, in a frame on your page. Colours, fonts, text size and corners are yours.'],
  ['You set the limits', 'Which sites may show it, which models are allowed, and whether visitors may write, start chats or approve. Anything else is refused, not just hidden.'],
  ['A visitor isn’t you', 'A visitor’s message has at most the rights of somebody you shared the session with. Your settings, documents and other sessions stay out of reach.'],
  ['Your computer is off?', 'The chat says so, and the message waits. If you allow it, a message starts your cloud computer.'],
])}<div class="xs-wrap xe"><div class="xl__w"><h3>One page of choices, a few lines of code.</h3><p>Pick the sites, the limits and the look in the app, next to a live preview. It hands you the lines for your page and your server. The key stays on your server; browsers get one that opens only this chat, and only for a short time.</p>${codeBox('Your app', EMBED_CODE)}<p class="xs-links">${go(`${DOCS}/extending/embed`, 'Embed a session, step by step')}${go('/features/cli-sdk', 'The SDK')}</p></div><div class="xl__demo">${EMBED_SHEET}</div></div>`;

/* ── 6. Your look and your design system (#look) ─────────────────────────────────────────────────────────────────── */
// A DESIGN.md design system read into tokens (packages/plugins/design: registry design systems → evidence → blend),
// drawn as a token specimen with the app's own swatch / type / spacing vocabulary.
const SWATCHES = [
  ['#1f6feb', 'Accent'],
  ['#0f172a', 'Ink'],
  ['#f6f4ef', 'Paper'],
  ['#e5484d', 'Danger'],
  ['#30a46c', 'Success'],
];
const SPECIMEN = `<div class="aui aui--sheet xd" aria-hidden="true"><div class="aui-body">
  <div class="aui-sheet__h"><b>Northwind</b><small>DESIGN.md · from Open Design</small></div>
  <div class="xd__block"><p class="xd__k">Color</p><ul class="xd__sw">${SWATCHES.map(([c, n]) => `<li><i style="background:${c}"></i><span>${n}</span><code>${c}</code></li>`).join('')}</ul></div>
  <div class="xd__block"><p class="xd__k">Type</p><ul class="xd__type">
    <li><span class="xd__t1">Display</span><code>Inter 40 / 600</code></li>
    <li><span class="xd__t2">Heading</span><code>Inter 22 / 600</code></li>
    <li><span class="xd__t3">Body text for reading</span><code>Inter 15 / 450</code></li>
  </ul></div>
  <div class="xd__block"><p class="xd__k">Spacing</p><ul class="xd__sp">${[4, 8, 12, 16, 24, 32].map((v) => `<li><i style="--v:${v}"></i><code>${v}</code></li>`).join('')}</ul></div>
  <div class="xd__modes"><span class="ed-seg aui-seg"><span data-on>Light</span><span>Dark</span></span><small>Style modes kept from Figma</small></div>
</div></div>`;

/* ── 7. Publish what you build (#publish) ────────────────────────────────────────────────────────────────────────── */
// Left: the app's "Add a registry" sheet (registriesTranslations add.*). Right: a plugin's own Store kind
// (storeKinds: StoreKindSurface browse and detail with its Actions), next to the built-in kinds.
const ADD_REGISTRY = `<div class="aui aui--sheet xu__win" aria-hidden="true"><div class="aui-body">
  <div class="aui-sheet__h"><b>Add a registry</b><small>A place to browse skills from. Happier only reads it; nothing in it runs.</small></div>
  ${aGroup({
    rows: [
      aRow({ title: 'Link', right: aField('github.com/acme/release-skills', { input: true }) }),
      aRow({ title: 'Found', sub: 'A Git repository', right: `<span class="ed-chip ed-chip--live">${aIcon('check', 12)}12 skills</span>` }),
      aRow({ title: 'Name', right: aField('Acme release skills', { input: true }) }),
    ],
  })}
  <div class="aui-acts">${aBtn('Cancel', 'text')}${aBtn('Add registry', 'primary')}</div>
</div></div>`;
const STORE_KIND = `<div class="aui xu__win" aria-hidden="true">
  <div class="xu__tabs"><span>Skills</span><span>Plugins</span><span data-on>Release trains</span></div>
  <div class="aui-body">
    ${aGroup({
      title: 'Release trains',
      desc: 'Added by Acme Release',
      rows: [
        aRow({ g: 'clock', title: 'Payments 2.4', sub: 'Freezes Thursday · 14 changes', right: aBtn('Join train') }),
        aRow({ g: 'clock', title: 'Web 1.18', sub: 'Freezes Friday · 9 changes', right: aBtn('Join train') }),
        aRow({ g: 'clock', title: 'iOS 5.2', sub: 'In review · 22 changes', right: aBtn('Open') }),
      ],
    })}
  </div>
</div>`;

const WAYS = [
  { id: 'a', name: 'Add a registry', text: 'Paste a link to a Git repository, a Happier catalog, a Claude marketplace, an MCP or ACP registry, or a DESIGN.md catalog. Its items show up in the Store.', key: '<code>registrySources</code> lets a plugin add a source in one of these formats.', view: ADD_REGISTRY },
  { id: 'b', name: 'Add a Store kind', text: 'A plugin can add a kind of its own, with a browse view, a detail page and its own Actions, beside the built-in kinds.', key: '<code>storeKinds</code> declares the kind, its view and the Actions on each item.', view: STORE_KIND },
];
const publishHTML = () => `${stalls.html(WAYS.map((w) => [w.id, w.name]))}<div class="xs-wrap xl">${WAYS.map(
  (w, i) => `<div class="xl__panel" role="tabpanel" id="xu-${w.id}" aria-labelledby="xu-t-${w.id}"${i === 0 ? ' data-on' : ''} data-xup="${i}">
    <div class="xl__w"><h3>${w.name}</h3><p>${w.text}</p><p>${w.key}</p></div><div class="xl__demo">${w.view}</div>
  </div>`,
).join('')}</div>
${facts([
  ['Pack it', '<code>happier plugins pack</code> writes one <code>.tgz</code> with its SHA-256 beside it. The manifest in it can be read before any code runs.'],
  ['Share it', `Send the file, put it on npm, or list it in a registry your team adds. <a href="${DOCS}/extending/registries" rel="noopener">Registries in the docs</a>`],
  ['Plugins are trusted code', 'Whoever installs yours sees who published it and what it can access, and says yes once. <a href="/features/plugins">Install, trust and update</a>'],
  ['Everybody’s Store', 'Yours stands beside the built-in kinds, in the same list. <a href="/store">Browse the Store</a>, or see <a href="/features/store#give">how to publish without code</a>.'],
])}`;

const mountPublish = (sec) => {
  choose(sec, 'xu', { keep: true });
  stalls.mount(sec);
};

/* ── 8. Every contribution family (#catalog) ─────────────────────────────────────────────────────────────────────── */
// Named by what the person adds; keys are the literal manifest families (contributions/families.ts) or, for ui.* and
// mcp.*, the container's child key. Host-private families (devicePools) are SDK-internal and left out.
const GROUPS = [
  {
    id: 'agents',
    icon: 'agent',
    name: 'Agents & models',
    line: 'Bring a coding agent, a model source or a voice engine to every Session.',
    doc: '/plugins/agent-runtimes',
    items: [
      ['Coding agents', ['agents'], 'Declare an ACP agent, or register a runtime with its launch, controls and external sessions.'],
      ['Model providers', ['providers'], 'Model catalogs and routing for every compatible agent.'],
      ['Service sign-ins', ['connectedAccountDescriptors'], 'Sign-in, configuration and credentials for a service people connect once.'],
      ['Voice engines', ['voiceProviders'], 'A realtime voice engine, or a Hear, Think or Speak stage.'],
      ['Model packs', ['modelPacks'], 'Local model files for built-in inference runtimes.'],
      ['Run profiles', ['executionRunProfiles'], 'Profiles people pick when they start an execution run.'],
      ['Roles', ['roles'], 'Reusable agent role definitions for Workflows and Sessions.'],
    ],
  },
  {
    id: 'tools',
    icon: 'bot',
    name: 'Tools & knowledge',
    line: 'Give agents commands, data, instructions and context.',
    doc: '/plugins/api/actions-tools-commands',
    items: [
      ['Actions', ['actions'], 'Typed commands for people, agents, the CLI, MCP and the SDK.'],
      ['Resources', ['resources'], 'Packaged or live data behind pages, widgets and watches.'],
      ['Skills', ['skills'], 'Instructions and scripts in the Skills library, called with $name.'],
      ['Bot templates', ['botTemplates'], 'A reusable Bot with the rules and skills you choose.'],
      ['MCP servers', ['mcp.servers', 'mcp.discoverySources'], 'Static or dynamic servers, and endpoints found while Happier runs.'],
      ['Prompt context', ['promptAssets'], 'Context added to the prompts agents receive.'],
      ['Search', ['searchProviders'], 'Your results in Happier’s Search.'],
      ['Language servers', ['languageServers'], 'Editor diagnostics and navigation for another language.'],
      ['Tools and dependencies', ['systemTools', 'managedDependencies'], 'Declare a system tool, or have Happier install and update an executable.'],
    ],
  },
  {
    id: 'ui',
    icon: 'apps',
    name: 'Pages, panels & UI',
    line: 'Draw inside the app, from a settings form to a full native page.',
    doc: '/plugins/ui',
    items: [
      ['Pages and panes', ['ui.views'], 'Pages for the app, a Project, a Machine or an Environment; sidebar, detail and bottom panes; Browser and Services panels.'],
      ['Widgets', ['ui.views'], 'Live widgets for Home, Boards and a session’s Overview.'],
      ['Host slots', ['ui.views'], 'Review findings and options, PR content, subagent launch and details, Agent settings and Session work.'],
      ['Renderers', ['ui.renderers'], 'Declarative, React Native or hosted web views.'],
      ['Translations', ['ui.translations'], 'Localized strings for your views.'],
      ['List filters and row marks', ['ui.listExtensions'], 'Filter fields and a row mark on supported built-in lists.'],
      ['Settings', ['settings', 'ui.settingsPages', 'ui.settingsGroups'], 'Typed values in host-drawn settings, or a settings view of your own.'],
      ['Composer', ['composerReferences', 'composerAttachments', 'composerControls', 'composerRegions'], 'Reference chips, staged context, controls and regions.'],
      ['Session', ['transcriptActivities', 'sessionInfoSections', 'sessionHeaderActions'], 'Typed activity in the transcript, live details and header commands.'],
      ['Browser', ['browserTargets', 'browserActions'], 'Browser target choices, and Actions in the browser’s UI.'],
      ['Drag and drop', ['dragSources', 'dropTargets'], 'Things people drag, and the places they can drop them.'],
      ['Content viewers', ['openableContentViewers'], 'Open a supported file type or link in your viewer.'],
    ],
  },
  {
    id: 'automation',
    icon: 'workflow',
    name: 'Workflows & events',
    line: 'Start work from the outside world and ship ready-made Workflows.',
    doc: '/plugins/guides/webhooks',
    items: [
      ['Workflows', ['workflows'], 'Ready-made Workflows people find under From plugins.'],
      ['Webhooks', ['webhooks'], 'Verified deliveries from GitHub, GitLab, Bitbucket or Sentry, or a private link, handed to an Action.'],
      ['Events', ['events'], 'Event producers and subscriptions that can start a Workflow.'],
      ['Subjects and inputs', ['subjectKinds', 'inputTypes'], 'Pickers for your things inside a Workflow, and typed input fields with options from your Resources.'],
      ['Hooks', ['hooks'], 'Code at the lifecycle and event hooks you declare.'],
      ['Work sources', ['workItems'], 'A source of work for Boards.'],
    ],
  },
  {
    id: 'machines',
    icon: 'machines',
    name: 'Machines & projects',
    line: 'Provision, reach and set up the computers and projects agents work in.',
    doc: '/plugins/manifest/contributions',
    items: [
      ['Machine provisioners', ['machineProvisioners'], 'Create Machines and agent sandboxes through the managed flow.'],
      ['Access', ['accessProviders'], 'A way for Happier to reach a Machine on your network.'],
      ['Machine roles', ['machineRoles'], 'A capability owners switch on per Machine, with the services it binds.'],
      ['Recipes and presets', ['machineRecipes', 'machineSetupPresets'], 'Install and setup steps, and reusable setups applied in one step.'],
      ['Project adapters', ['projectNativeAdapters'], 'A project’s native commands and toolchains.'],
      ['Launch environments', ['serviceLaunchEnvironments'], 'Environment inputs for the services a project launches.'],
      ['Source control', ['scmHostingProviders', 'scmBackends'], 'A forge with pull requests, reviews and checks, or a local backend for working trees.'],
    ],
  },
  {
    id: 'ship',
    icon: 'rocket',
    name: 'Deploy, data & ops',
    line: 'Plug in where code ships, where data lives and how it is watched.',
    doc: '/plugins/guides/background-services',
    items: [
      ['Deployment targets', ['deploymentTargets'], 'Places to deploy apps, and hosted databases opened in the Database Workbench.'],
      ['Database engines', ['databaseEngines'], 'Another engine for the Database Workbench.'],
      ['Plugin data', ['daemonDatabases'], 'Your own daemon data, with migrations and retention.'],
      ['Health checks', ['healthCheckKinds'], 'Typed checks whose Action returns one result Happier can show and alert on.'],
      ['Background services', ['backgroundServices'], 'Daemon services that start and stop with their Machine.'],
      ['Capture sources', ['captureSources'], 'Live streams Happier can capture.'],
      ['Secret sources', ['secretSources'], 'Read, list and store Saved Secrets in an external vault.'],
      ['Backup destinations', ['backupDestinations'], 'Another place for backups to land.'],
      ['Request interceptors', ['requestInterceptors'], 'Change requests on their way out through the plugin host.'],
    ],
  },
  {
    id: 'channels',
    icon: 'channels',
    name: 'Channels & delivery',
    line: 'Carry conversations and alerts to wherever your team already talks.',
    doc: '/plugins/guides/cross-plugin-contributions',
    items: [
      ['Notifications', ['notifications', 'notificationChannels'], 'Notification categories, and new places to deliver them.'],
      ['Contribution points', ['pluginContributionPoints', 'targetedPluginContributions'], 'Open your plugin to others, or add to another plugin’s point: a Channels provider, an Email transport or a Workbench source.'],
    ],
  },
  {
    id: 'store',
    icon: 'cube',
    name: 'Store & records',
    line: 'Feed the Store and keep your plugin’s records with the Account.',
    doc: '/extending/registries',
    items: [
      ['Store kinds', ['storeKinds'], 'A kind of your own in the Store, with its browse view, detail and Actions.'],
      ['Registry sources', ['registrySources'], 'A source in one of the existing registry formats.'],
      ['Account collections', ['accountCollections'], 'Typed plugin records that follow the Account to every device.'],
    ],
  },
  {
    id: 'look',
    icon: 'palette',
    name: 'Look & sound',
    line: 'Change how Happier looks and sounds with data alone.',
    doc: '/plugins/manifest/contributions',
    items: [
      ['Themes', ['themes'], 'Light and dark themes, listed in the theme library with your plugin’s name.'],
      ['Sounds', ['sounds'], 'Sounds for Happier’s moments.'],
      ['Atmosphere pictures', ['atmospherePictures'], 'Pictures behind the app’s glass surfaces.'],
    ],
  },
];

const FAMILY_TOTAL = new Set(GROUPS.flatMap((g) => g.items.flatMap(([, keys]) => keys))).size;

const familiesHTML = () => `<div class="xf" data-xf>
  <div class="xf__rail" role="tablist" aria-label="Contribution family groups">
    ${GROUPS.map(
      (g, i) => `<button type="button" class="xf__tab" role="tab" id="xf-t-${g.id}" aria-controls="xf-p-${g.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-xfi="${i}">
      ${dotIcon(g.icon, 20)}<span class="xf__tab-txt"><b>${esc(g.name)}</b><i class="tnum">${g.items.length}</i></span>
    </button>`,
    ).join('')}
  </div>
  <div class="xf__stage">
    ${GROUPS.map(
      (g, i) => `<div class="xf__panel" role="tabpanel" id="xf-p-${g.id}" aria-labelledby="xf-t-${g.id}"${i === 0 ? ' data-on' : ' hidden'} data-xfp="${i}">
      <p class="xf__line">${esc(g.line)}</p>
      <ul class="xf__list">${g.items
        .map(
          ([name, keys, text]) =>
            `<li class="xf__row"><h3>${esc(name)}</h3><p>${esc(text)}</p><span class="xf__keys">${keys.map((k) => `<code>${esc(k)}</code>`).join('')}</span></li>`,
        )
        .join('')}</ul>
      ${go(`${DOCS}${g.doc}`, `${g.name} in the SDK reference`)}
    </div>`,
    ).join('')}
  </div>
</div>`;

function mountFamilies(sec) {
  paintIcons(sec);
  const tabs = [...sec.querySelectorAll('[data-xfi]')];
  const panels = [...sec.querySelectorAll('[data-xfp]')];
  const select = (idx, focus = false) => {
    const cur = (idx + tabs.length) % tabs.length;
    tabs.forEach((t, k) => {
      t.setAttribute('aria-selected', String(k === cur));
      t.tabIndex = k === cur ? 0 : -1;
    });
    panels.forEach((p, k) => {
      p.toggleAttribute('data-on', k === cur);
      p.hidden = k !== cur;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        select(to, true);
      }
    });
  });
}

export default {
  docs: `${DOCS}/plugins`,

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Make Happier yours.<br>Plug something in.',
    lede: 'Your own model, a new tool, a page in the sidebar, a step in a Workflow. Start with a form in Settings or a 10-line Skill, and grow into a plugin on the SDK behind every built-in one.',
    scene: potato.html,
    mount: potato.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'start',
      title: 'Three minutes,<br>or a wedding cake.',
      lede: 'Start in Settings and grow into a plugin. Each step reaches further into Happier, and none asks you to throw the last one away.',
      html: ladderHTML(),
      mount: mountLadder,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'surface-map',
      title: 'Everything yellow<br>is yours.',
      lede: 'Eight regions of the app take plugin contributions. Press one to see what you can add there, and the few lines that put it there.',
      html: surfaceMapHTML(),
      mount: mountSurfaceMap,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'dev',
      title: 'Change the wheel.<br>Keep driving.',
      lede: 'Save a file, and your plugin reloads on your daemon while everything else goes on. Try a mistake, too.',
      html: `${wheel.html}${facts([
        ['One command to begin', `<code>happier plugins create</code> scaffolds a plugin with a page, an Action and a test, <code>dev</code> reloads it on your daemon while you work, and <code>pack</code> packages it to share. <a href="${DOCS}/plugins/quickstart" rel="noopener">Plugin quickstart</a>`],
        ['One file is enough', 'A single <code>.ts</code> file is a plugin already. Point <code>happier plugins dev</code> at it, without a <code>package.json</code>.'],
        ['A mistake stays yours', 'If a save doesn’t build, the version before it keeps running until you fix the file.'],
        ['Your agent can write it', 'Every new plugin comes with a guide for the coding agent you write it with.'],
      ])}`,
      mount: wheel.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'types',
      title: 'The wrong piece<br>doesn’t go in.',
      lede: 'You say once what an Action takes and what it gives back. Everything that calls it is held to that, people, agents and scripts alike.',
      html: `${sorter.html}${facts([
        ['One schema, every door', 'The same input shape is the form people fill in, the tool agents see, the CLI’s flags and what the SDK sends.'],
        ['Checked before it runs', 'Input is checked against your schema first. Your handler gets what it was promised.'],
        ['Your editor knows, too', 'Types come from <code>@happier-dev/plugin-sdk</code>, and <code>happier plugins dev typecheck .</code> reads the whole plugin.'],
      ])}`,
      mount: sorter.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'tests',
      title: 'The sandbag<br>jumps first.',
      lede: 'Every new plugin comes with a test that runs. Find out there, not from the people who use it.',
      html: `${canyon.html}${facts([
        ['No daemon needed', '<code>happier plugins test .</code> loads your plugin and calls its Action, without touching what you have installed.'],
        ['The whole jump', 'With <code>--packed</code> it packs the plugin, installs it in a throwaway home, restarts the daemon there and calls it again.'],
        ['Nothing is left behind', 'The throwaway home is removed afterwards. Your own is never read or changed.'],
      ])}`,
      mount: canyon.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'tools',
      title: 'Add a tool.<br>Decide who may call it.',
      lede: 'An MCP server reaches the Agents you choose. The other way round, your editor and scripts call Happier’s Actions. Every way in keeps your Ask first rules.',
      html: toolsHTML(),
      mount: mountTools,
    },

    {
      type: 'custom',
      id: 'events',
      title: 'Something happens.<br>Your code is in play.',
      lede: 'Turn an event into a Workflow step: a plugin verifies the delivery, names the event and exposes a typed Action, and its result lands in the Run.',
      html: eventsHTML(),
      mount: mountEvents,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'templates',
      title: 'Start projects from<br>your own templates.',
      lede: 'A starter creates the repository, the project’s setup says what it runs, and an app template deploys it. Each one comes from a catalog you or a plugin adds.',
      html: templatesHTML(),
    },

    {
      type: 'custom',
      id: 'embed',
      title: 'Your agent,<br>on your own website.',
      lede: 'Put a real chat with your agent into your shop, your support page or your team’s dashboard. It wears your colours, and what matters still waits for your&nbsp;yes.',
      html: embedHTML(),
      mount: counter.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'look',
      label: 'Your look and your design system',
      items: [
        {
          id: 'spot-themes',
          flip: false,
          title: 'Restyle the whole app with data alone',
          text: 'A theme pack is a plugin with no code at all. Its themes appear in the library labelled with your plugin, and anyone can duplicate one and make it their own.',
          points: [
            'Import a VS Code theme, then edit and share the profile',
            'Pets from a catalog, a pet package or a Codex pet, as your companion or a Bot’s face',
            'Sounds and atmosphere pictures as data, beside <code>themes</code>',
          ],
          pic: {
            ...THEMES,
            alt: 'Theme library with light and dark mode choices such as Crisp, Paper, GitHub, Catppuccin and Tokyo Night.',
          },
          cap: 'The theme library, where plugin theme packs sit beside the built-ins.',
        },
        {
          id: 'spot-design',
          flip: true,
          title: 'Hand your agents a design system',
          text: 'Pick a DESIGN.md system from a catalog such as Open Design or Awesome Design MD, or import Figma data with its style modes. Happier Design reads its colors, type and spacing, and agents in the project follow your brand rules. Export your design system as DESIGN.md or CSS variables. <a class="ed-inline-link" href="/features/design">Happier Design →</a>',
          points: [
            'Browse design systems in the Store, under their own kind',
            'Add another DESIGN.md catalog as a registry',
            'Export your design system as <code>DESIGN.md</code> or CSS variables (<code>tokens.css</code>)',
          ],
          pic: { html: SPECIMEN, ar: 1.08, w: 520, alt: 'A design system read from DESIGN.md: five colors, three type styles, a spacing ramp and light and dark modes.' },
          cap: 'A DESIGN.md system, read into the design system your agents build with.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'publish',
      title: 'Open a stall<br>in the Store.',
      lede: 'Publish what you build. Point Happier at a registry, and its skills, plugins, agents or design systems show up in your Store.',
      html: publishHTML(),
      mount: mountPublish,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'catalog',
      title: 'Everything a plugin<br>can declare.',
      lede: `${FAMILY_TOTAL} manifest keys, grouped by what you add. A plugin declares only the ones it needs, and Happier reads the manifest before any code runs. Happier’s own agents, model providers and channels use the same ones.`,
      html: familiesHTML(),
      mount: mountFamilies,
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>building on Happier',
      items: [
        [
          'Do I need a plugin to extend Happier?',
          'No. Many additions are a form in Settings, a <code>$</code> Skill is a Markdown file, and a Bot template is one JSON release. Reach for a plugin when you want an agent runtime, typed Actions, your own pages and widgets, or a new provider.',
        ],
        [
          'Is this the same SDK the built-in plugins use?',
          'Yes. Built-in agents, model providers, channels, Database Workbench, Telemetry and cloud provisioners are all written with <code>definePlugin(...)</code> on <code>@happier-dev/plugin-sdk</code>. Installed plugins get the same host capabilities.',
        ],
        [
          'Which UI technology do I write?',
          'Pick the lightest that fits: forms Happier draws from your descriptors, native React components from <code>@happier-dev/plugin-ui</code>, or a packaged web page in its own frame.',
        ],
        [
          'Are plugins sandboxed?',
          'No. Plugins are trusted code. Happier reads the manifest before anything runs, shows who published it and what it can access, and asks again when an update widens that access. See <a href="/features/plugins">Plugins, MCP &amp; Skills</a> for how installing works.',
        ],
        [
          'Can I drive Happier from my own app instead?',
          'Yes. That is the outside view of the same Actions. The CLI, the HTTP API and <code>@happier-dev/sdk</code> are covered on <a href="/features/cli-sdk">CLI, API &amp; SDK</a>.',
        ],
        [
          'Can I put a Happier session inside my own app?',
          'Yes. Embed a scoped Conversation on an allowed origin, with the controls authorized for that view. Your backend issues a short-lived token for it, and you choose which origins may frame it. See <a href="https://docs.happier.dev/extending/embed">Embed a scoped Conversation</a>.',
        ],
        [
          'What can visitors of my site read and do in an embedded chat?',
          'They read that one conversation, with its title, status and approval prompts, and they write in it if you allow that. The folder on your computer and the computer’s name are left out of what they see, though the conversation itself can mention them. The agent can work in that session for them, but it can’t change your settings, read your other sessions or commit in your name. Approving is a separate switch: set an Action to Ask first, and a visitor reads “Waiting for the owner” until you have said yes in Happier.',
        ],
        [
          'Does an embedded chat work with end-to-end encryption?',
          'Yes. Your server gets the keys of just the sessions you allow for the embed, never your account’s key, and hands each one on sealed for the frame it belongs to. Your server and the code on your page can therefore open those sessions: allow only the ones you would trust them with. Your server can list the sessions the embed can currently read when it already holds their keys.',
        ],
        [
          'How do I start a plugin?',
          'Scaffold one with <code>happier plugins create</code>, run it on your daemon with <code>happier plugins dev</code> while you work, and package it with <code>happier plugins pack</code> to share with your team. Each installed SDK lists the parts it supports, so check that list before you rely on a newer one.',
        ],
      ],
    },
  ],

  close: {
    title: 'Build the Happier you want.',
    text: 'Start with a form in Settings or a Skill this afternoon. Ship a full plugin when you’re ready, on the same SDK as everything built in.',
    gaTitle: 'Build the Happier you want.',
    gaText:
      'Start with a form in Settings or a Skill this afternoon. Ship a full plugin when you’re ready, on the same SDK as everything built in.',
  },
};
