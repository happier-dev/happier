// Round 11 · CLI, API, External MCP & SDK: every programmatic way into Happier on one page.
// Story order: four ways in → try each one (live switcher) → what scripts get (live sessions, CI workflows,
// one-job keys) → the rules every surface shares → questions.
// Grounding: apps/docs/content/docs/apps/cli.mdx, apps/cli-sessions.mdx, extending/sdk.mdx,
// extending/happier-as-mcp-server.mdx, extending/mcp-hosts.mdx, security/api-tokens.mdx, extras/workflows-ci.mdx.
// Every command, flag, method and JSON shape below is copied from those pages; nothing is invented.
// Images are `real:` captures only (both -dark/-light verified on disk), so no design-preview tags render.

import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn } from '../engines/aui.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;

// Verified pairs in public/r11/real/ (1600×1000 captures; crops are in the renderer's 2880×1800 space).
// Crops checked against the raw files: My work plus the open session; the whole run with its step states.
const SESSIONS_LIST = { real: 'sessions-list.hero', crop: [440, 225, 2130, 1380] };
const WORKFLOW_RUN = { real: 'workflow-run.hero', crop: [700, 320, 1490, 1280] };

const DOCS = 'https://docs.happier.dev';

/* Hero: the same session from a terminal and in the app. Commands are the documented ones (apps/cli-sessions.mdx);
   the app side is the shared .aui session recreation. */
const HERO_CMDS = `# Start a session from any shell or CI job
happier spawn "Fix the failing auth tests" --agent claude

# Steer it later and wait for the reply
happier send <session> "Cover the refresh path" --wait

# Or take it over in this terminal
happier attach <session>`;

/* API key detail, from Settings → API tokens (settingsApiTokens strings): shown once, narrow grants, Deploys mode. */
const KEY_SHEET = `<div class="aui cs-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'CI deploys',
    desc: 'Shown once when you created it. Happier keeps only this prefix.',
    rows: [auiRow({ g: 'key', title: 'hap_v1_7Q2c…', sub: 'Created by you · GitHub Actions', meta: 'Used 12 min ago' })],
  })}
  ${auiGroup({
    title: 'What it can do',
    rows: [
      auiRow({ title: 'Actions', sub: 'Deploy, and read its own result', meta: '2', chev: true }),
      auiRow({ title: 'Environments', sub: 'Deploys go only to Production web', meta: '1', chev: true }),
      auiRow({ title: 'Deploys', right: '<span class="ed-seg cs-sheet__seg"><span data-on>Automatic</span><span>Ask me each time</span></span>' }),
      auiRow({ title: 'Answer approvals', sub: 'Off: anything set to Ask first waits for you', right: auiToggle(false) }),
      auiRow({ title: 'Encryption access', sub: 'API access only', right: auiToggle(false) }),
    ],
  })}
  ${auiGroup({ rows: [auiRow({ title: 'Revoke token', sub: 'Its next request is refused', right: auiBtn('Revoke', 'danger') })] })}
</div></div>`;

/* ── Console: CLI / External MCP / SDK / API keys, each with copyable recipes ─────────────────────────────────────── */
const CONSOLE = [
  {
    id: 'cli',
    icon: 'terminal',
    label: 'CLI',
    sub: 'Terminal & CI',
    title: 'Start, steer and script sessions from any shell',
    text: 'Spawn a session on any of your machines, send it follow-ups, hand work to another agent, or run a saved workflow, then pick the same session up in the app or with <code>happier attach</code>.',
    points: [
      '<strong>One JSON envelope.</strong> <code>--json</code> for one record, <code>--follow --jsonl</code> for a stream.',
      '<strong>Exit codes you can trust.</strong> <code>0</code> success, <code>1</code> expected failure, <code>2</code> unexpected fault.',
      '<strong>Exact targets.</strong> <code>--machine-id</code> never falls back to another machine.',
      '<strong>Readiness check.</strong> <code>session preflight</code> reports Home sign-in, daemon health, Machine reachability, workspace access, and native Agent readiness before you spawn.',
      '<strong>Per-session launch options.</strong> Set standing instructions when you spawn a Session.',
    ],
    docs: `${DOCS}/apps/cli`,
    docsLabel: 'CLI reference',
    recipes: [
      {
        id: 'spawn',
        label: 'Start & stream',
        file: 'terminal',
        lang: 'shell',
        code: `# Start a session and stream its transcript as JSON Lines
happier spawn "Fix the failing auth tests" \\
  --path ~/code/api --agent claude \\
  --follow --jsonl

# Steer it later, and wait for the reply
happier send <session> "Also cover the refresh path" --wait --timeout 120

# Continue it in this terminal
happier attach <session>`,
        note: 'The first line is the session_create envelope with the session id; every line after it is one transcript update.',
      },
      {
        id: 'delegate',
        label: 'Delegate to another agent',
        file: 'terminal',
        lang: 'shell',
        code: `# Hand a slice of a Claude Code session to Codex
happier delegate <session> "Review the failing tests" --agent codex

# See the runs inside that session, then follow along
happier session run list <session>
happier history <session> --follow`,
        note: 'The delegated run lives inside the parent session, so it shows up in the app beside it.',
      },
      {
        id: 'script',
        label: 'Script it',
        file: 'nightly.sh',
        lang: 'shell',
        code: `set -o pipefail

SESSION_ID=$(happier spawn "Fix the failing tests" --json | jq -er '.data.session.id')
happier wait "$SESSION_ID" --timeout 600 --json | jq -e '.ok' > /dev/null
happier history "$SESSION_ID" --json > transcript.json`,
        note: 'jq -e turns a failed call or a missing field into a failed pipeline instead of empty output.',
      },
      {
        id: 'workflow',
        label: 'Run a workflow in CI',
        file: 'ci.sh',
        lang: 'shell',
        code: `# Run the workflow committed at .happier/workflows/ci.yaml on your machine
happier workflow run start \\
  --run-id "$RUN_ID" \\
  --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/ci.yaml"}' \\
  --machine-id "$MACHINE_ID" \\
  --project-directory "$PROJECT_DIR" \\
  --json

happier workflow run wait \\
  --run-id "$RUN_ID" \\
  --conditions-json '["terminal","attention","paused"]' \\
  --machine-id "$MACHINE_ID" \\
  --json`,
        note: 'Retrying with the same run id rejoins the same run instead of starting a second one.',
      },
    ],
  },
  {
    id: 'mcp',
    icon: 'agent',
    label: 'External MCP',
    sub: 'Local stdio or your Home’s address',
    title: 'Let your editor and your assistants talk to your sessions',
    text: 'Add Happier as an MCP server and your editor’s agent can list your sessions, message them and wait for the answer, start a review or a delegated run, decide approvals, or find and run any Action you’ve enabled.',
    points: [
      '<strong>Any stdio MCP client.</strong> Cursor, Claude Desktop, Claude Code, Codex, VS Code or your own agent.',
      '<strong>Connect an assistant.</strong> ChatGPT, Claude, Grok Bot or any other app that speaks MCP connects to your Home’s address with a sign-in or an API token. You choose its access and revoke it whenever you like. <a class="ed-inline-link" href="/features/connect-your-assistant">Connect your assistant →</a>',
      '<strong>You choose the tools.</strong> Expose an Action as a named tool, or keep it discoverable only.',
      '<strong>Same approvals.</strong> An Action set to Ask first still waits for you.',
      '<strong>Code Mode.</strong> Agents can run one short script across your MCP servers and Actions with <code>happier tools run</code>. <a class="ed-inline-link" href="/features/plugins#code-mode">How Code Mode works →</a>',
    ],
    docs: `${DOCS}/extending/happier-as-mcp-server`,
    docsLabel: 'MCP guide',
    recipes: [
      {
        id: 'config',
        label: 'Add to your editor',
        file: 'mcp.json',
        lang: 'json',
        code: `{
  "mcpServers": {
    "happier": {
      "command": "happier",
      "args": ["mcp", "serve"]
    }
  }
}`,
        note: 'Runs on a computer already signed in to Happier. Use an absolute path if your editor doesn’t share your shell’s PATH.',
      },
      {
        id: 'home',
        label: 'Pin one Home',
        file: 'mcp.json',
        lang: 'json',
        code: `{
  "mcpServers": {
    "happier": {
      "command": "happier",
      "args": ["--server", "company", "mcp", "serve"]
    }
  }
}`,
        note: 'One MCP process keeps one Home for its whole life; it never switches or fans out across Homes.',
      },
      {
        id: 'remote',
        label: 'Connect an assistant',
        file: 'terminal',
        lang: 'shell',
        code: `# Copy the address from API tokens → Connect an assistant
codex mcp add happier --url https://api.your-home.example/mcp
# If adding the server didn't start sign-in
codex mcp login happier`,
        note: 'Approve an OAuth sign-in in Happier and choose what the assistant can do. Assistants that run in the cloud need your Home to have a public HTTPS address.',
      },
      {
        id: 'send',
        label: 'Ask a session',
        file: 'session_message_send',
        lang: 'json',
        code: `// Tool call your editor's agent makes
{
  "sessionId": "sess_123",
  "message": "Summarize what changed since this morning",
  "reply": "wait",
  "timeoutSeconds": 60
}`,
        note: 'reply: "wait" returns the answer to this exact message, not just the next moment the session goes quiet.',
      },
      {
        id: 'discover',
        label: 'Find any Action',
        file: 'tools',
        lang: 'text',
        code: `# Ready from the first connection
action_spec_search    find an Action by what it does
action_spec_get       read its input and output schema
action_execute        run it with that input

session_list          your sessions, with their state
session_message_send  message a session, optionally wait for the reply`,
        note: 'Anything else you’ve enabled is reachable through search, or as its own tool once you make it direct.',
      },
    ],
  },
  {
    id: 'sdk',
    icon: 'cube',
    label: 'SDK & HTTP',
    sub: 'Node.js, any language',
    title: 'Build on the Actions the apps use',
    text: 'The typed SDK calls the same Actions, with the same schemas and approvals, as the desktop and mobile apps. Spawn sessions, follow transcripts, start runs, or call an Action a plugin added, and use plain HTTP from any other language.',
    points: [
      '<strong>Typed end to end.</strong> Inputs and results come from the Action catalog, not a hand-kept list.',
      '<strong>Explicit by design.</strong> You pass the endpoint and the key; nothing is read behind your back.',
      '<strong>Clean shutdown.</strong> Leaving a loop or calling <code>close()</code> releases every follow.',
    ],
    docs: `${DOCS}/extending/sdk`,
    docsLabel: 'SDK guide',
    recipes: [
      {
        id: 'spawn',
        label: 'Spawn & wait',
        file: 'triage.ts',
        lang: 'ts',
        code: `import { connect } from '@happier-dev/sdk';

const happier = connect({ endpoint, token });
try {
  const session = await happier.machine(machineId).sessions.spawn({
    directory: { kind: 'path', path: '/srv/api' },
    agent: 'codex',
    initialMessage: 'Inspect the failing tests.',
  });
  await session.waitForIdle();
  console.log(await session.history({ limit: 20 }));
} finally {
  await happier.close();
}`,
        note: 'At a server endpoint you pick the machine; the SDK and the server never choose one for you.',
      },
      {
        id: 'follow',
        label: 'Follow a transcript',
        file: 'follow.ts',
        lang: 'ts',
        code: `const session = happier.sessions.get(sessionId);

for await (const item of session.followTranscript({ cursor: 'tail' })) {
  console.log(item);
  if (shouldStop(item)) break; // leaving the loop releases the follow
}`,
        note: 'Pages are fetched only while you ask for the next item, with no polling timer and no second streaming protocol.',
      },
      {
        id: 'actions',
        label: 'Call any Action',
        file: 'actions.ts',
        lang: 'ts',
        code: `// A built-in Action, with an id you keep for your logs
await happier.actions.execute(
  'session.title.set',
  { sessionId, title: 'Nightly triage' },
  { requestId: 'nightly-title-1' },
);

// An Action a plugin added, by its qualified id
await happier.machine(machineId).actions.invoke(
  { pluginId: 'acme.notes', localId: 'save-note' },
  { note: 'Remember this' },
);`,
        note: 'Plugin Actions follow the same settings: if you set one to Off or Ask first, the SDK can’t skip it.',
      },
      {
        id: 'http',
        label: 'Plain HTTP',
        file: 'terminal',
        lang: 'shell',
        code: `curl --fail-with-body --request POST \\
  --header "Authorization: Bearer $HAPPIER_TOKEN" \\
  --header 'Content-Type: application/json' \\
  --data '{
    "v": 1,
    "target": { "kind": "session", "sessionId": "session-id" },
    "input": { "sessionId": "session-id", "live": false }
  }' \\
  "$HAPPIER_API_ENDPOINT/v1/actions/session.status.get"`,
        note: 'One route for every Action: POST /v1/actions/:actionId, on your Home or straight to a machine.',
      },
    ],
  },
  {
    id: 'api-keys',
    icon: 'key',
    label: 'API keys',
    sub: 'Scoped & revocable',
    title: 'Give automation a key that can do one job',
    text: 'Create a key in Settings, choose exactly which Actions, sessions and computers it may touch, and hand it to CI, a script or an external tool. Revoke it on its own, without signing anything else out.',
    points: [
      '<strong>Shown once.</strong> Happier keeps only a short, non-secret prefix afterwards.',
      '<strong>Narrow grants.</strong> Limit Actions, sessions, computers, models, permission modes and websites.',
      '<strong>No keys to your account.</strong> A key never carries your recovery or signing key.',
    ],
    docs: `${DOCS}/security/api-tokens`,
    docsLabel: 'API keys guide',
    recipes: [
      {
        id: 'use',
        label: 'Use in CI',
        file: 'terminal',
        lang: 'shell',
        code: `# For one command: nothing is saved to your profile
happier --api-token 'hap_v1_…' list

# For a CI job: inject it from your secret store
HAPPIER_TOKEN='hap_v1_…' happier list --json`,
        note: 'The flag wins over the environment variable. Neither one is ever written to disk by Happier.',
      },
      {
        id: 'grant',
        label: 'Scope to one job',
        file: 'grant.json',
        lang: 'json',
        code: `{
  "v": 1,
  "actions": { "families": [], "ids": ["workflow.trigger.run_now"] },
  "targets": { "sessions": [], "machines": ["machine-id"] },
  "automationIds": ["brief-automation-id"],
  "approve": false,
  "origins": [],
  "models": null,
  "permissionModes": null,
  "create": null
}`,
        note: 'This key can start one Automation on one machine. Any other Action or Automation is refused.',
      },
      {
        id: 'child',
        label: 'Hand a browser less',
        file: 'backend.ts',
        lang: 'ts',
        code: `// On your backend: mint a narrower, shorter-lived child key
const parentInfo = await parent.apiTokens.self();
const child = await parent.apiTokens.createChild({
  label: 'Lead chat',
  expiresAt,
  grant: {
    v: 1,
    actions: { families: [], ids: ['session.transcript.get', 'session.message.send'] },
    targets: { sessions: [sessionId], machines: [] },
    approve: false,
    origins: [dashboardOrigin],
    models: parentInfo.grant.models,
    permissionModes: parentInfo.grant.permissionModes,
    create: null,
  },
});
// Send child.token to that one page; keep the parent key on the server.`,
        note: 'A child can only be narrower than its parent, can’t outlive it, and can’t mint children of its own.',
      },
    ],
  },
];

/* Tiny, safe highlighter: text is escaped first, then only comments, strings, flags and leading
   commands are wrapped. The copy button always copies the raw text, never the markup. */
const hlLine = (line, lang) => {
  const commentAt = (() => {
    if (lang === 'shell' || lang === 'text') {
      const m = line.match(/(^|\s)#/);
      return m ? m.index + m[1].length : -1;
    }
    if (lang === 'ts' || lang === 'json') {
      const i = line.indexOf('//');
      return i >= 0 && !/['"][^'"]*$/.test(line.slice(0, i)) ? i : -1;
    }
    return -1;
  })();
  const body = commentAt >= 0 ? line.slice(0, commentAt) : line;
  const tail = commentAt >= 0 ? line.slice(commentAt) : '';
  let html = '';
  if (lang === 'text') {
    const m = body.match(/^(\S+)(\s+)(.*)$/);
    html = m
      ? `<span class="cs-k">${esc(m[1])}</span>${m[2]}<span class="cs-d">${esc(m[3])}</span>`
      : esc(body);
  } else {
    const parts = body.split(/('[^']*'|"[^"]*")/g);
    html = parts
      .map((p, i) => {
        if (i % 2 === 1) return `<span class="cs-s">${esc(p)}</span>`;
        let t = esc(p);
        if (lang === 'shell') {
          t = t.replace(
            /(^|\s)(--?[a-z][\w-]*)/g,
            '$1<span class="cs-f">$2</span>',
          );
          t = t.replace(
            /^(\s*)(happier|curl|jq|set)\b/,
            '$1<span class="cs-k">$2</span>',
          );
          t = t.replace(/(\|\s*)(jq)\b/g, '$1<span class="cs-k">$2</span>');
          t = t.replace(
            /(\$\(\s*)(happier)\b/g,
            '$1<span class="cs-k">$2</span>',
          );
        }
        if (lang === 'ts') {
          t = t.replace(
            /\b(import|from|const|await|for|of|if|break|try|finally)\b/g,
            '<span class="cs-k">$1</span>',
          );
        }
        return t;
      })
      .join('');
  }
  return html + (tail ? `<span class="cs-c">${esc(tail)}</span>` : '');
};
const highlight = (code, lang) =>
  code
    .split('\n')
    .map((l) => hlLine(l, lang))
    .join('\n');

const heroStageHTML = () => `<div class="cs-hero">
  <div class="cs__win cs-hero__term">
    <div class="cs__bar"><span class="cs__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="cs__file">terminal</span></div>
    <div class="cs__code" data-on><pre aria-label="Starting and steering a session from the Happier CLI"><code>${highlight(HERO_CMDS, 'shell')}</code></pre></div>
  </div>
  <p class="cs-hero__link"><span>Same session, every device</span></p>
  <div class="aui cs-hero__app" aria-hidden="true">
    ${auiHead({ mark: 'm:claude', title: 'Fix the failing auth tests', sub: 'api · MacBook Pro', pill: { tone: 'work', text: 'Working' } })}
    <div class="aui-feed"><div class="aui-feed__in">
      ${auiSay('The token refresh test fails because the clock is not frozen. Fixing the setup first.')}
      ${auiTools([{ g: 'pencil', name: 'Edit', detail: 'auth/refresh.test.ts' }, { g: 'terminal', name: 'Run', detail: 'pnpm test auth' }], { status: '' })}
      ${auiYou('Cover the refresh path')}
      ${auiSay('Adding a refresh path test next to the others.')}
    </div></div>
    ${auiComposer({ placeholder: 'Reply from your phone or desktop…', chips: [{ g: 'm:claude', label: 'Claude Code' }, { g: 'monitor', label: 'MacBook Pro' }], send: 'stop' })}
  </div>
</div>`;

const tabId = (t) => `cs-tab-${t.id}`;
const panelId = (t) => `cs-panel-${t.id}`;

const consoleHTML = () => {
  const tabs = CONSOLE.map(
    (t, i) =>
      `<button type="button" class="cs__tab" role="tab" id="${tabId(t)}" aria-controls="${panelId(t)}" aria-selected="${i === 0}" tabindex="${
        i === 0 ? 0 : -1
      }" data-cs-tab="${t.id}">${dotIcon(t.icon, 22)}<span class="cs__tabtext"><b>${esc(t.label)}</b><small>${esc(t.sub)}</small></span></button>`,
  ).join('');
  const panels = CONSOLE.map((t, i) => {
    const chips = t.recipes
      .map(
        (r, j) =>
          `<button type="button" class="cs__chip" aria-pressed="${j === 0}" data-cs-recipe="${r.id}">${esc(r.label)}</button>`,
      )
      .join('');
    const codes = t.recipes
      .map(
        (r, j) =>
          `<div class="cs__code"${j === 0 ? ' data-on' : ''} data-cs-code="${r.id}" data-file="${esc(r.file)}" data-lang="${esc(r.lang)}"><pre tabindex="0" aria-label="${esc(
            `${t.label} example: ${r.label}`,
          )}"><code>${highlight(r.code, r.lang)}</code></pre><p class="cs__note">${esc(r.note)}</p><textarea hidden aria-hidden="true" tabindex="-1" data-cs-raw>${esc(
            r.code,
          )}</textarea></div>`,
      )
      .join('');
    const first = t.recipes[0];
    return `<div class="cs__panel" role="tabpanel" id="${panelId(t)}" aria-labelledby="${tabId(t)}"${i === 0 ? ' data-on' : ' hidden'} data-cs-panel="${t.id}">
    <div class="cs__info" data-quiet>
      <h3>${t.title}</h3>
      <p>${t.text}</p>
      <ul class="cs__pts">${t.points.map((p) => `<li>${p}</li>`).join('')}</ul>
      <a class="cs__docs" href="${esc(t.docs)}">${esc(t.docsLabel)}<span aria-hidden="true">→</span></a>
    </div>
    <div class="cs__work">
      <div class="cs__chips" role="group" aria-label="${esc(t.label)} examples">${chips}</div>
      <div class="cs__win">
        <div class="cs__bar"><span class="cs__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="cs__file" data-cs-file>${esc(
          first.file,
        )}</span><button type="button" class="cs__copy" data-cs-copy aria-label="Copy this example"><span data-cs-copy-label>Copy</span></button></div>
        ${codes}
      </div>
    </div>
  </div>`;
  }).join('');
  return `<div class="cs" data-cs>
  <div class="cs__tabs" role="tablist" aria-label="Ways to run Happier programmatically">${tabs}</div>
  ${panels}
  <p class="cs__status" aria-live="polite" data-cs-status></p>
</div>`;
};

const mountConsole = (sec) => {
  const root = sec.querySelector('[data-cs]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-cs-tab]')];
  const panels = [...root.querySelectorAll('[data-cs-panel]')];
  const status = root.querySelector('[data-cs-status]');

  const select = (id, { focus = false } = {}) => {
    const tab = tabs.find((t) => t.dataset.csTab === id);
    if (!tab) return false;
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p) => {
      const on = p.dataset.csPanel === id;
      p.hidden = !on;
      p.toggleAttribute('data-on', on);
    });
    if (focus) tab.focus();
    return true;
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab.dataset.csTab));
    tab.addEventListener('keydown', (e) => {
      const keys = {
        ArrowRight: i + 1,
        ArrowDown: i + 1,
        ArrowLeft: i - 1,
        ArrowUp: i - 1,
        Home: 0,
        End: tabs.length - 1,
      };
      if (!(e.key in keys)) return;
      e.preventDefault();
      const next = tabs[(keys[e.key] + tabs.length) % tabs.length];
      select(next.dataset.csTab, { focus: true });
    });
  });

  panels.forEach((panel) => {
    const chips = [...panel.querySelectorAll('[data-cs-recipe]')];
    const codes = [...panel.querySelectorAll('[data-cs-code]')];
    const file = panel.querySelector('[data-cs-file]');
    const copy = panel.querySelector('[data-cs-copy]');
    const copyLabel = panel.querySelector('[data-cs-copy-label]');
    let reset = 0;

    chips.forEach((chip) =>
      chip.addEventListener('click', () => {
        const id = chip.dataset.csRecipe;
        chips.forEach((c) =>
          c.setAttribute('aria-pressed', String(c === chip)),
        );
        codes.forEach((c) => {
          const on = c.dataset.csCode === id;
          c.toggleAttribute('data-on', on);
          if (on && file) file.textContent = c.dataset.file || '';
        });
      }),
    );

    copy?.addEventListener('click', () => {
      const active = codes.find((c) => c.hasAttribute('data-on'));
      const raw = active?.querySelector('[data-cs-raw]')?.value || '';
      const done = (ok) => {
        copy.toggleAttribute('data-done', ok);
        if (copyLabel) copyLabel.textContent = ok ? 'Copied' : 'Copy failed';
        if (status)
          status.textContent = ok
            ? 'Example copied to the clipboard.'
            : 'Could not copy. Select the text and copy it instead.';
        window.clearTimeout(reset);
        reset = window.setTimeout(() => {
          copy.toggleAttribute('data-done', false);
          if (copyLabel) copyLabel.textContent = 'Copy';
        }, 1600);
      };
      if (!navigator.clipboard?.writeText) return done(false);
      navigator.clipboard.writeText(raw).then(
        () => done(true),
        () => done(false),
      );
    });
  });

  // Jump links (#cli, #mcp, #sdk, #api-keys) select their tab; the page's own jump handler scrolls.
  const fromHash = (hash) =>
    select(
      String(hash || '')
        .replace(/^#/, '')
        .replace(/^cs-tab-/, ''),
    );
  document.addEventListener('click', (e) => {
    if (!root.isConnected) return;
    const a =
      e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
    if (a) fromHash(a.getAttribute('href'));
  });
  window.addEventListener(
    'hashchange',
    () => root.isConnected && fromHash(location.hash),
  );
  if (location.hash) fromHash(location.hash);
};

export default {
  docs: `${DOCS}/apps/cli`,

  hero: {
    layout: 'center',
    title: 'Run Happier from your terminal, your editor, and your code',
    lede: 'A CLI for shells and CI, an MCP server for Cursor and Claude Desktop, and a typed SDK and HTTP API, all calling the same Actions as the desktop and mobile apps, with approval settings for each surface. Scoped API keys let automation in without handing over your account.',
    stage: heroStageHTML(),
    cap: 'A session started from a script is an ordinary session: it shows up in the app, asks you for approvals, and takes replies from any device.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      style: 'wall',
      label: 'Drive your agents from the tools you already use',
      items: [
        { mark: 'claude', label: 'Claude Code', note: 'Agent' },
        { mark: 'codex', label: 'Codex', note: 'Agent' },
        { mark: 'antigravity', label: 'Antigravity', note: 'Agent' },
        { mark: 'cursor', label: 'Cursor', note: 'MCP client' },
        { mark: 'github', label: 'GitHub', note: 'CI runners' },
        { mark: 'docker', label: 'Docker', note: 'Containers' },
      ],
    },

    {
      type: 'benefits',
      id: 'ways-in',
      items: [
        {
          icon: 'terminal',
          title: 'Happier CLI',
          text: 'Start, steer, delegate and script sessions and workflows from any shell or CI job.',
          href: '#cs-tab-cli',
        },
        {
          icon: 'agent',
          title: 'External MCP server',
          text: 'Connect your editor, any assistant that speaks MCP or your own agent to your sessions and Actions.',
          href: '#cs-tab-mcp',
        },
        {
          icon: 'cube',
          title: 'SDK & HTTP API',
          text: 'Build tools and services on the typed Actions the apps use.',
          href: '#cs-tab-sdk',
        },
        {
          icon: 'key',
          title: 'Scoped API keys',
          text: 'Let CI and scripts in with a revocable key that can do one job.',
          href: '#cs-tab-api-keys',
        },
      ],
    },

    {
      type: 'custom',
      id: 'console',
      eyebrow: 'Try it',
      title: 'One set of Actions, four ways to reach it',
      lede: 'Pick a way in, then an example. Every snippet is real and ready to copy.',
      html: consoleHTML(),
      mount: mountConsole,
    },

    {
      type: 'spotlights',
      id: 'what-you-get',
      label: 'What your scripts and tools get',
      items: [
        {
          id: 'same-sessions',
          eyebrow: 'Sessions',
          title: 'Start it from a script, finish it from your phone',
          text: 'A session your script spawns is an ordinary Happier session. It appears in My work on every device, it can ask you for approval, and you can reply, steer or take it over from the app, or attach to it from another terminal.',
          points: [
            '<span><strong>No second-class sessions.</strong> Same transcript, same approvals, same history.</span>',
            '<span><strong>Pick it up anywhere.</strong> <code>happier attach</code> or <code>happier resume</code> by id, prefix or tag.</span>',
            '<span><strong>Cross-agent by default.</strong> Delegate to Codex, Claude Code and more from one command.</span>',
          ],
          pic: {
            ...SESSIONS_LIST,
            alt: 'My work grouped into Needs you, Working and Sessions, beside an open session with a queued follow-up message.',
          },
        },
        {
          id: 'ci-workflows',
          eyebrow: 'Workflows in CI',
          title: 'Workflows that start in CI and run on your machine',
          text: 'Commit a workflow to your repository, then start it from any CI job with one command. It runs on the machine you name, step by step with the agents you chose, and CI only goes green when the run really succeeded.',
          points: [
            '<span><strong>Retry-safe.</strong> The same run id rejoins the same run after a dropped connection.</span>',
            '<span><strong>Clear waiting.</strong> Needs-attention, paused and failed never count as passed.</span>',
            '<span><strong>Watch it live.</strong> Every step and its conversation open in Workflows.</span>',
          ],
          pic: {
            ...WORKFLOW_RUN,
            alt: 'A running workflow, “Ship the checkout update”: Prepare changes with Claude and Review changes with Codex completed, Deploy preview running.',
          },
        },
        {
          id: 'one-job-keys',
          eyebrow: 'API keys',
          title: 'Keys that can only do what you wrote down',
          text: 'Scope an API key to the Action and session or machine it needs. A guest uses their own key within their existing access. Approval access is a separate choice.',
          points: [
            '<span><strong>Choose when a key asks.</strong> An Action named on a limited key can run without asking again. Choose Ask first on the key to review it.</span>',
            '<span><strong>Quick revocation.</strong> The next request is refused; a machine’s local cache holds at most 60 seconds.</span>',
            '<span><strong>Encryption stays opt-in.</strong> Reading encrypted content is a separate choice per key.</span>',
          ],
          pic: { html: KEY_SHEET, ar: 0.95, w: 520, alt: 'API token detail: a CI deploys key that can deploy to Production web and read its result, cannot answer approvals, and can be revoked.' },
        },
      ],
    },

    {
      type: 'benefits',
      id: 'same-rules',
      eyebrow: 'Same rules everywhere',
      title: 'Built for things that run while you’re away',
      items: [
        {
          icon: 'check',
          title: 'One catalog of Actions',
          text: 'The app, CLI, MCP, SDK, HTTP and plugins all call the same Actions with the same schemas.',
        },
        {
          icon: 'lock',
          title: 'Your settings, per surface',
          text: 'Allowed, Ask first or Off, set separately for the API, MCP and plugins, and enforced on your machine.',
        },
        {
          icon: 'target',
          title: 'Never the wrong machine',
          text: 'An exact machine target either reaches that machine or fails with a clear error.',
        },
        {
          icon: 'pulse',
          title: 'No guessing after a failure',
          text: 'Request ids, retry-safe message ids and typed errors, so nothing is ever silently replayed.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Common questions',
      items: [
        [
          'Do I need the desktop app to use the CLI?',
          'No. Install the CLI with one line and sign in with <code>happier auth login</code>, using a password or recovery key to work with eligible encrypted shared Machines (pairing grants terminal access, and upgrade prompts explain when to sign in again). Sessions you start from the terminal still show up in the app on your phone and desktop, because they belong to the same account.',
        ],
        [
          'Which MCP clients can connect?',
          'Any client that can launch a stdio MCP server: Cursor, Claude Desktop, Claude Code, Codex, VS Code or your own agent. Point it at <code>happier mcp serve</code> on a computer that’s signed in to Happier. Any assistant that adds an MCP server by its address, such as ChatGPT, Claude or Grok Bot, <a href="/features/connect-your-assistant">connects to your Home instead</a>, with a sign-in or an API token.',
        ],
        [
          'What can my editor do through MCP?',
          'List and message your sessions, wait for replies, start review, plan or delegated runs, decide approvals, and find and run any Action you’ve enabled. In Settings → Actions you choose which Actions appear as their own tools; approval rules don’t change.',
        ],
        [
          'Which languages does the SDK support?',
          'The typed SDK publishes as a preview with the first 0.3 Alpha and runs on Node.js 18.17 or newer as an ES module. From any other language, send JSON to <code>POST /v1/actions/:actionId</code> with your API key; it’s the same Action API the SDK uses.',
        ],
        [
          'What can’t an API key do?',
          'It can’t change your security settings, your account-level keys or plugin trust. A full key follows your Action approval settings. For a limited key, choose Ask first on the Actions you want to review. Team approval requirements still apply. Answering approvals requires separate access, and keys never carry your recovery or signing key.',
        ],
        [
          'Does an API key weaken end-to-end encryption?',
          'With an ordinary key, your Home can read requests while it relays them to your machine, or you can call your machine directly. For full protection, create the key with Encryption access: the SDK then encrypts each whole request and result before it leaves your code.',
        ],
        [
          'Can a script end up running on the wrong machine?',
          'No. When you name a machine, Happier uses exactly that machine or returns a typed error. Through your Home, if you don’t name one, you get a clear “target required” error instead of a guess.',
        ],
      ],
    },
  ],

  close: {
    title: 'Put your agents in your scripts',
    text: 'Join the 0.3 alpha to drive Happier from your terminal, your editor and your own code, and tell us what you build in #0-3-alpha on Discord.',
    gaTitle: 'Put your agents in your scripts',
    gaText:
      'Install the CLI, connect your editor over MCP, and start your first session from a script.',
  },
};
