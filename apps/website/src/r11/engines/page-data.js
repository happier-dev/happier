// Round 6: every chapter, row, card and stop on the page, in one table. Swapping a capture or filling a slot when the
// capture lane lands it touches only this file. Copy comes from Atlas, Cast, Story and Round 5 (see lanes/design.md).
// A row, card or map entry's `slug` names the feature page it leads to (features-index.js; `store` is the Store), and a
// chapter's `group` or `page` is where its header leads. A `pic` is one of:
//   { real: stem, crop: [x, y, w, h] }  a crop of the app window, as shares of the window
//   { real: stem, phone: true }         a true phone capture
//   { slot: 'what to capture' }         a labelled gap, never a drawing of the app
//   { lab: 'dir/stem', size, crop }      an approved design-lab screen from assets/lab (MANIFEST.md), labelled, until the capture lands
//   { code: [[command, note], ...] }    real commands (not app UI)
//   { mark: icon, big, sub }            a statement with a dot icon, for facts that have no screen
// `phoneReal` swaps a wide crop for a phone capture on narrow screens.

// Captures still arriving. Fill one of these with its stem and every place that wants it swaps from a labelled gap to the real file.
// discussion.hero desktop: every export so far is rejected ("Looking for your sessions…"); its phone opaque variants are accepted.
// Pending stems: discussionDesk 'discussion.hero.glass-strong', triage 'triage.hero', channels 'channels.hero', computer 'computer.hero', credentials 'team.credential-usage', machineShare 'machine-share.hero'.
// r9 recapture: crossAgent is the phone screen of a Claude lead with two delegate agents (S accepted, GS rejected);
// subagentPopover is a delegate's picker open above the composer, phone (S/O/T accepted; G and GS rejected). A `-phone` stem renders
// through phone.js as the whole screen. null shows a labelled gap.
export const LANDED = { crossAgent: 'subagents.cross-agent-phone', subagentPopover: 'subagent-popover-phone', discussionDesk: 'discussion.hero', triage: 'triage.hero', channels: 'channels.hero', computer: 'computer.hero', credentials: 'team.credential-usage', machineShare: 'machine-share.hero' };

export const HUES = {
  gold:   { dark: '#ffb14a', light: '#a04d00', ink: { dark: '#ffc56e', light: '#a35200' } },
  ember:  { dark: '#f06337', light: '#b02a2a', ink: { dark: '#ff8d5e', light: '#b8391a' } },
  rose:   { dark: '#e8578f', light: '#a0269a', ink: { dark: '#f47ea6', light: '#b5246a' } },
  violet: { dark: '#8f6bff', light: '#4f48d8', ink: { dark: '#ab90ff', light: '#5a3fd0' } },
  azure:  { dark: '#6a93ff', light: '#1f6fc0', ink: { dark: '#8bb0ff', light: '#2559c8' } },
  teal:   { dark: '#3fc4a8', light: '#0f7f8f', ink: { dark: '#6fdcc0', light: '#0b7d66' } },
  lime:   { dark: '#9fcf5a', light: '#4f7a12', ink: { dark: '#b8e07e', light: '#4a7210' } },
};

export const CHAPTERS = [
  {
    id: 'together', group: 'build', lines: ['Agents that', 'work together'], icon: 'agent', hue: 'gold', palette: 'daybreak', sky: 'warm',
    head: 'Agents that work together.',
    lede: 'A session can hand work to subagents on other agents, or run a whole multi-agent workflow on the spot: Claude Code plans, Codex builds, Antigravity checks. Every answer comes back to one conversation with you.',
    rows: [
      { name: 'Subagents', slug: 'agents', claim: 'Let Claude Code hand the build to Codex and a second opinion to Antigravity. Every result comes back to the thread you started.',
        notes: [['Works with', 'Claude Code, Codex, Antigravity and more, each on its own account.'], ['Other machines', 'Start a session on another machine and hand it the work.'], ['You see', 'Every subagent, live, under the session that started it.']],
        long: 'A Codex session can hand the UI work to a delegate run on Claude while a Pi session digs through a stack trace, and you can steer any of them mid-run. Review, plan and delegate runs take a list of provider targets, not whichever provider you happen to be sitting in.',
        pic: { real: 'control-room.phone', phone: true, landed: 'subagentPopover' }, cap: 'The same team on a phone, mid run.', landedCap: 'A session’s subagents, open above the composer.' },
      { name: 'Sessions that talk', slug: 'agents', claim: 'One session can ask another for a review and get the answer back in its own thread. Each keeps its context while the results come together.',
        notes: [['How it works', 'Sessions send each other messages, and each one says where it came from.'], ['You see', 'Both sides, with the sender marked on every message.']],
        pic: { real: 'session-handoff.hero', crop: [0.372, 0.39, 0.6, 0.42], phoneReal: 'session-handoff.hero-phone' }, cap: 'Auth review receiving a request from Auth implementation.' },
      { name: 'One-off and saved workflows', slug: 'workflows', claim: 'The multi-agent workflows people love in Claude, for every agent. Ask for one in any session: subagents on different agents, reviews, Runs and Actions become stages you watch live. Save the ones worth repeating.',
        notes: [['One-off', 'Describe the job in your session; the agent drafts the stages and runs them with you watching. Nothing to set up.'], ['Saved', 'Each step names its agent and its instructions. A run keeps the version it started with.'], ['You see', 'Steps, a map and an activity log for every run.']],
        pic: { real: 'workflow-run.hero-phone', phone: true }, cap: 'A running workflow, step by step, on a phone.' },
      { name: 'Automations and triggers', slug: 'workflows', claim: 'Run work on a schedule or when something happens, watch pull requests or repeat any task, and follow each run in Happier.',
        notes: [['Starts from', 'A schedule, a button, or an event from a session.'], ['Runs on', 'Any machine you have connected.']],
        pic: { code: [['happier automation watch-pr --session <id> --workflow fix-ci --on ciFailed', 'Run a workflow when a pull request’s checks fail.'], ['happier automation list', 'Every schedule and trigger you own.'], ['happier automation run <automation-id>', 'Start one now, from any script.']], slot: 'Workflow trigger editor, with a schedule set', file: 'workflow-trigger.hero' }, cap: 'What starts a workflow: a schedule, an event or a script.' },
      { name: 'Reviews', slug: 'reviews', claim: 'Put people and agents on the same change, keep their findings together and check the fix before it merges. A teammate who reviews in Happier leaves a real review on the pull request.',
        notes: [['Reviewers', 'People, agents, Bots and review engines on one change, each finding kept with its line.'], ['Then', 'Send the findings back to a session and check the fix in a new round.']],
        pic: { real: 'review.detail', crop: [0.37, 0.12, 0.63, 0.6], phoneReal: 'review.detail-phone' }, cap: 'Reading what the agent changed, hunk by hunk, inside the session.' },
      { name: 'PRs and Issues', slug: 'issues', claim: 'Pull requests and issues from GitHub and Linear, and alerts from Sentry and PostHog, in one list. Start a session from any of them with the context attached.',
        notes: [['Brings in', 'Pull requests, issues and alerts from the services you connect.'], ['Starts', 'A session, a review or a Workflow, with the source linked.']],
        pic: { real: 'triage.hero', crop: [0, 0, 1, 0.5], phoneReal: 'triage.hero-phone' }, cap: 'What needs you across pull requests and issues.' },
      { name: 'Agents can drive it too', slug: 'actions', claim:'Spawn and manage sessions from the app, voice, the CLI and MCP. What you do in the app, an agent can do too, with your permissions and approvals.',
        notes: [['How it works', 'Each action, from creating a session to setting the model or starting a review, is defined once.'], ['You decide', 'Which surfaces can run it, and which have to ask you first.']],
        pic: { code: [['happier mcp serve', 'The same actions the app uses, for any agent.'], ['happier session list --json', ''], ['happier session send <id> "rerun the failing test"', 'From any script.']] }, cap: 'The CLI front door to the action catalog.' },
    ],
    cards: [
      { id: 'crew', slug: 'agents', t: 'Claude Code asks. Codex and Antigravity answer.', p: 'One session can run subagents on other agents, each with its own model and account. They work in the open under the session that started it, and their answers land back in your thread.', palette: 'aurora', disc: [0.5, 0.3, 0.9], landed: 'crossAgent', slot: 'A lead session with subagents running on other agents', file: 'subagents.cross-agent' },
      { id: 'engine', slug: 'agents', t: 'Start in Codex. Finish in Claude.', p: 'Change the agent mid-conversation and the same session keeps going. The new agent gets tools to read the rest, and switching back resumes its own thread with only what it missed.', palette: 'lagoon', disc: [0.82, 0.34, 0.95], marks: ['codex', 'claude'] },
      { id: 'queue', slug: 'sessions', t: 'Queue it. Steer it. Fork it.', p: 'Queue messages while the agent works, then reorder, edit or send them now. Steer a running turn without interrupting it, ask a quick side question with /btw while it keeps going, or roll back to any earlier message and take a different path.', palette: 'daybreak', disc: [0.18, 0.34, 0.95], phone: 'control-room.phone' },
    ],
    // Sections after the ledger that the map lists too: [name, anchor, claim].
    links: [
      ['Bots', 'bots', 'Bots with their own face, instructions and machine. Any session can use a real desktop, a Bot’s included.', 'bots'],
      ['CLI, API and SDK', 'together-7', 'Drive sessions from scripts, a terminal or any agent that speaks MCP, with keys scoped to what they may do.', 'cli-sdk'],
    ],
  },
  {
    id: 'production', page: 'software-factory', lines: ['From an idea', 'to production'], icon: 'rocket', hue: 'ember', palette: 'sand', sky: 'blue',
    head: 'From first idea to production.',
    lede: 'Discuss it, build it, review it, ship it, watch it and fix it in one app, with approvals wherever you want a human.',
    map: [
      ['Discuss and refine', 'stop-discuss', 'Start in a conversation. Shape the plan with people and agents before anyone writes code.', 'discussions'],
      ['Build', 'stop-build', 'Follow every step live, queue what comes next, and steer the turn without interrupting it.', 'agents'],
      ['Review, commit and pull request', 'stop-review', 'Read the diff, leave line notes, commit and push, then follow the pull request right here.', 'reviews'],
      ['Preview it', 'stop-try', 'Preview your app, browse alongside an agent, and share page context.', 'browser'],
      ['Deploy and monitor', 'stop-ship', 'Ship a project, follow its logs and health, and roll back from the same place.', 'deployments'],
      ['Triage', 'stop-watch', 'Pull in issues and errors from GitHub, Linear, Sentry and PostHog, then start a fix with the context attached.', 'issues'],
      ['Approvals, where you want them', 'card-attention', 'Decide where a person signs off. Everything else keeps moving, and what needs you rises to the top.', 'actions'],
    ],
    cards: [
      { id: 'attention', full: true, t: 'Always know what needs you.', p: 'Decide where a person signs off, from your phone, your desktop or the browser. Sessions waiting on a decision rise to “Needs attention” at the top of your list, and everything running gathers under “Working.” Run a dozen agents at once and never lose the thread.', palette: 'daybreak', disc: [0.5, 0.26, 0.86], crop: { real: 'sessions-list.hero', box: [0.045, 0.12, 0.27, 0.37] } },
      { id: 'notes', slug: 'reviews', t: 'Review the diff. Send notes to your agents.', p: 'Mark the exact lines you want to address. Happier saves the path, the line and a hash of its contents, so the note still finds its code after the file moves. Hand them back to the same session or a new one on a different agent.', palette: 'orchid', disc: [0.18, 0.34, 0.95], crop: { real: 'review.detail', box: [0.37, 0.2, 0.63, 0.65] } },
      { id: 'worktrees', slug: 'files', t: 'Git worktrees, when you want them.', p: 'Start a session in its own worktree: a real checkout on its own branch of the same repository. Happier creates it, suggests a name and offers to reuse an existing one. Or stay in the folder you’re in. It’s a choice per session, not a mode.', palette: 'moss', disc: [0.82, 0.34, 0.95], icon: 'branch' },
    ],
  },
  {
    id: 'everywhere', group: 'hands', lines: ['Every device,', 'all at once'], icon: 'devices', hue: 'rose', palette: 'orchid', sky: 'rose',
    head: 'The full desktop app, in your pocket.',
    lede: 'Sessions run on your machines. Follow and steer them from your phone, browser, desktop or terminal, all at the same time, with presence, approvals, voice and one inbox for all of it.',
    rows: [
      { name: 'On your phone and tablet', slug: 'mobile', claim: 'Sessions, reviews, approvals, workflows and deployments, on iOS, iPadOS and Android. Launch on your laptop, approve from your phone, without losing context.',
        notes: [['Built as', 'The same app, recomposed for one hand, and a real iPad layout.'], ['Also on', 'Mac, Windows, Linux and any browser.']],
        long: 'One inbox: every session, on every agent, on every computer you have connected, in one list, with one place to answer the permission prompts they are all waiting on.',
        pic: { real: 'sessions-list.hero-phone', phone: true }, cap: 'Every session on every machine, what needs you first, on a phone.' },
      { name: 'Desktop app, notch and tray', slug: 'desktop', claim: 'A native app for Mac, Windows and Linux. Around your MacBook’s camera, or floating on Windows and Linux, it shows which Bot needs you, so you can approve a command or reply without leaving the app you are in.',
        notes: [['At a glance', 'Your Bots on one side of the camera, one status word on the other.'], ['Show your agent', 'Capture a window with secrets blurred, or record the bug, and send it to the session.']],
        pic: { real: 'session-view.hero', crop: [0, 0, 1, 1] }, cap: 'The desktop app: tabs, your sessions and the open chat.' },
      { name: 'Stay in your terminal', slug: 'terminal', claim: 'Keep Claude Code, Codex or OpenCode running in their native TUI, or in Herdr, while the same session syncs everywhere. Switch back whenever you like.',
        notes: [['Pick it back up', 'Attach to a session again from any terminal on that machine.'], ['Works with', 'Claude Code, Codex and OpenCode native TUIs, tmux, zellij and Herdr.']],
        long: 'Start a session in the app from your phone, then run happier attach on that computer and you are in the same session in a shell, with the history already there. Or start it in the terminal and pick it up in the app. It reconnects to the session that exists rather than creating a second one, so nobody has to choose a side at the start of a task.',
        pic: { code: [['happier claude', ''], ['happier attach <session-id>', 'Take local control of a session on the machine that owns it.']], slot: 'Terminal and the same session side by side', file: 'terminal.hero' }, cap: 'One session, in a terminal and in the app.' },
      { name: 'Browser preview', slug: 'browser', claim: 'See your app running, browse beside the agent and send it what you are looking at.',
        notes: [['Good for', 'Checking a UI change without leaving the session.'], ['Share', 'Attach the page you see to your next message.']],
        pic: { real: 'browser.hero', crop: [0, 0, 1, 1] }, cap: 'A local preview, with Attach page one click away.' },
      { name: 'Files and editor', slug: 'files', claim: 'Open the files your agent changed, fix them yourself, and review or commit the result without leaving the session.',
        notes: [['Edit', 'Any file in the session’s project, with the agent’s changes marked.'], ['Git', 'Stage, commit and open a pull request from the same place.']],
        pic: { real: 'session-files-change', size: [2880, 1800], crop: [0.2083, 0.03, 0.55, 0.5] }, cap: 'An agent’s change in the session’s Files tab, diff by diff, with what you have reviewed.' },
      { name: 'Computer use', slug: 'computer-use', claim: 'See the real desktop of a VM or machine and take the controls, from your phone, desktop or browser.',
        notes: [['Watch', 'An agent using a real GUI, window by window.'], ['Take over', 'Real remote control, whenever you want it.']],
        pic: LANDED.computer ? { real: LANDED.computer, crop: [0, 0, 1, 1] } : { slot: 'Machine Computer view, window selected, on a phone and on desktop', file: 'computer.hero' }, cap: 'A machine’s real screen, under your hands.' },
      { name: 'A voice assistant', slug: 'voice', claim: 'The voice assistant watches every running session. Brainstorm the next change, approve a permission or send a message, all without picking up the phone.',
        notes: [['You can', 'Mute, interrupt or end at any point.'], ['Runs', 'With a local voice, or the provider you choose.']],
        pic: { real: 'voice.hero', crop: [0.385, 0.09, 0.6, 0.29] }, cap: 'Walking through an auth change out loud.' },
      { name: 'Search and command palette', slug: 'search', claim: 'One search for commands, sessions, code, commits, pull requests and your agents’ own histories. Press ⌘K, type a word, and act on it.',
        notes: [['Finds', 'Months of Claude Code, Codex, Antigravity, Cursor or OpenCode sessions, without vendor exports.'], ['Private', 'No central cloud index over your encrypted sessions.']],
        pic: { real: 'search-actions', crop: [0.2, 0.1, 0.62, 0.82] }, cap: '“deploy”: the actions, settings and pages that match, one key away.' },
    ],
    cards: [
      { id: 'existing', slug: 'terminal', t: 'Your existing sessions? Already there.', p: 'Open any Claude Code, Codex or OpenCode session running on your machine, live, from any device. Nothing to migrate, nothing to learn.', palette: 'orchid', disc: [0.82, 0.34, 0.95], marks: ['claude', 'codex', 'opencode'] },
      { id: 'tabs', slug: 'files', t: 'Editor. Git. Terminal. One tap away.', p: 'Chat, files, Git and a live terminal, each its own tab. Read or edit a file, review the diff, manage branches and open a pull request from your pocket.', palette: 'aurora', disc: [0.18, 0.34, 0.95], icon: 'file' },
      { id: 'swipe', t: 'Switch sessions with a swipe or Ctrl+Tab.', p: 'Swipe across the bottom bar to slide between sessions, each named as you pass it. At a keyboard, Alt+↑/↓ walks the list and Ctrl+Tab your recent sessions. Every shortcut is remappable.', palette: 'glacier', disc: [0.82, 0.34, 0.95], icon: 'phone' },
    ],
  },
  {
    id: 'team', group: 'together', lines: ['Your team,', 'in one room'], icon: 'team', hue: 'violet', palette: 'indigo', sky: 'warm',
    head: 'Bring your team into the room.',
    lede: 'People and agents on the same live work, with a clear say over who can view, steer or approve.',
    rows: [
      { name: 'Discussions', slug: 'discussions', claim: 'People, sessions and Bots in one thread. You choose when each agent answers.',
        notes: [['Reply rules', 'Per agent: answer when addressed, only read, draft for your approval, or watch and speak up.'], ['Open to', 'Any account can start one. No Team needed.']],
        pic: { real: 'discussion.hero-phone', phone: true }, cap: 'A Bot’s draft, waiting for a person to post it.' },
      { name: 'Live session sharing', slug: 'teams', claim: 'Share a running session. Choose who can view, steer or run it with you, and code together in real time.',
        notes: [['Live', 'They see the same transcript you do, as it happens.'], ['You decide', 'Change or remove access at any time.']],
        pic: { real: 'session-share.hero', crop: [0, 0.05, 1, 0.34], phoneReal: 'session-share.hero-phone' }, cap: 'Who is in this session, and what they can do.' },
      { name: 'Teams', slug: 'teams', claim: 'Bring your team’s sessions, machines and shared resources together, with roles that say who can do what.',
        notes: [['Roles', 'Owner, admin, member and guest.'], ['Scope', 'Sessions, machines and credentials can all belong to a Team.']],
        pic: { real: 'team-members', crop: [0.32, 0.011, 0.642, 0.723], phoneReal: 'team.hero-phone' }, cap: 'Who is in this Team and what each person can do.' },
      { name: 'Machine sharing', slug: 'teams', claim: 'Lend a machine to a colleague you trust, and see what is running on it.',
        notes: [['Good for', 'A shared build box, or the one machine that has the right GPU.'], ['Worth knowing', 'A shared machine is for people you trust. It is their shell too.']],
        pic: LANDED.machineShare ? { real: LANDED.machineShare, crop: [0, 0, 1, 1] } : { real: 'machines-settings.hero', crop: [0.13, 0.09, 0.74, 0.37] }, cap: 'Who can use a machine, and what each person may do.' },
      { name: 'Shared keys and subscriptions', slug: 'secrets', claim: 'Share a subscription or an API key with your Team, if you choose to, without handing it over. Members’ agents use it through your machine, and you see how each key is used.',
        notes: [['Safe to share', 'Members’ agents use the key through your machine. They never see it.'], ['See', 'Usage per credential, over time, and remove access at any time.']],
        pic: { real: 'credential-share', size: [2880, 1880], crop: [0.3, 0.08, 0.4, 0.42] }, cap: 'Sharing a ChatGPT Pro sign-in with a Team, without handing it over.' },
      { name: 'Artifacts', slug: 'artifacts', claim: 'Keep the spec, report or app an agent made as an Artifact. Comment on any passage, accept the edits an agent suggests, go back to any version, and share it with your Team or a read-only link.',
        notes: [['Versions', 'Compare any two, restore an old one.'], ['Share', 'Choose exactly who can open it.']],
        pic: { real: 'artifact-document', crop: [0.552, 0.04, 0.448, 0.6] }, cap: 'A root-cause write-up saved as an Artifact, with Edit, History and Share.' },
      { name: 'Email, Slack, Discord, Telegram', slug: 'channels', claim: 'Conversations flow into a session, Discussion or workflow, and replies go back to the thread they came from.',
        notes: [['Bring in', 'A customer email or a Slack thread, without copy and paste.'], ['Reply', 'From Happier or from where it started.']],
        pic: LANDED.channels ? { real: LANDED.channels, crop: [0, 0, 1, 1] } : { slot: 'Channel connection, and an external thread in a Discussion', file: 'channels.hero' }, cap: 'Slack, email, Discord and Telegram, each linked to a session.' },
    ],
  },
  {
    id: 'setup', group: 'anywhere', lines: ['Set up once,', 'every machine'], icon: 'plan', hue: 'azure', palette: 'glacier', sky: 'calm',
    head: 'Set it up once. Every\u00a0machine\u00a0has\u00a0it.',
    lede: 'MCP servers, skills, providers and accounts belong to you, not to a laptop. A new machine starts ready.',
    rows: [
      { name: 'MCP servers and skills', slug: 'plugins', claim: 'Define them once, then choose where they apply. Happier makes them available across every backend, even ones with no native MCP support, and on every machine you connect.',
        notes: [['Applies to', 'Everywhere, a single machine or a single project.'], ['Secrets', 'Stored with their own credentials, never pasted into a prompt.']],
        pic: { real: 'mcp-servers.hero', crop: [0, 0.46, 0.62, 0.44] }, cap: 'Servers running on your machines, and what they are for.' },
      { name: 'Accounts and pooling', slug: 'usage', claim: 'Group your subscriptions and watch usage and resets for each one. Before a limit hits, Happier swaps your running Claude Code or Codex session to a fresh account automatically.',
        notes: [['Your rule', 'Expiring first, in order, least limited or manual.'], ['Keeps going', 'The session stays put while the account changes underneath.']],
        long: 'Connect more than one profile per service, a personal Codex subscription and a work one, a Claude setup-token, an Anthropic API key, and choose which one a session runs on when you start it. Quota snapshots for Codex, Claude and Gemini show as badges in the picker. Nothing switches until you build a pool on purpose.',
        pic: { real: 'accounts.hero', crop: [0.13, 0.08, 0.74, 0.8], phoneReal: 'accounts.hero-phone' }, cap: 'A Codex pool: what is left, who is active, and how to choose the next.' },
      { name: 'Usage', slug: 'usage', claim: 'See what your Agents consumed, which work drove the cost, and which accounts still have room to run.',
        notes: [['Per', 'Session, Project, account and shared credential.'], ['Ahead', 'Resets and what is left, before a limit stops a run.']],
        pic: { real: 'team.credential-usage-phone', phone: true }, cap: 'What a shared credential has been used for.' },
      { name: 'Model providers', slug: 'providers', claim: 'Pick your agent and your model source separately: OpenRouter, AI gateways or models on your own machine.',
        notes: [['Local', 'Ollama and LM Studio, found on your machine.'], ['Hosted', 'OpenRouter and Vercel AI Gateway, with your own keys.']],
        pic: { real: 'providers.hero', crop: [0.13, 0.08, 0.74, 0.36], phoneReal: 'providers.hero-phone' }, cap: 'Connect a model source once, for every compatible agent.' },
      { name: 'Plugins and Store', slug: 'store', claim: 'Add agents, tools, skills and plugins from one Store, and see where each one is on.',
        notes: [['Install', 'From the Store, or your own.'], ['Plugins are', 'Trusted code that runs on your machine, like any tool you install.']],
        pic: { real: 'store.hero', crop: [0.13, 0.05, 0.74, 0.86], phoneReal: 'store.hero-phone' }, cap: 'Browse by job: test a web app, investigate an issue, choose your model.' },
      { name: 'Machines and cloud VMs', slug: 'machines', claim: 'Connect your own computer or start a cloud machine, then watch its health from here.',
        notes: [['Create', 'Pick a provider and a size, using your own cloud account.'], ['Guard', 'Clears idle work when memory runs short, and never touches sessions that are working.']],
        pic: { real: 'machines-settings.hero', crop: [0.13, 0.5, 0.74, 0.5] }, cap: 'Vitals and Guard for one machine.' },
      { name: 'Every computer you own', slug: 'machines', claim: 'Connect your laptop, your desktop, a VPS or a dev box, then pick which one runs each session. The picker marks which are online.',
        notes: [['Good for', 'Starting a Codex session on the VPS while you are on the laptop.'], ['Talk across', 'A session on one machine can message a session on another and wait for it.']],
        pic: { real: 'home.hero', crop: [0, 0, 1, 1] }, cap: 'Home, with a new session aimed at a MacBook Pro.' },
      { name: 'Remote workspaces', slug: 'remote-workspaces', claim: 'Open a Project where its files already live, then browse, run commands or start an Agent there from the same workspace.',
        notes: [['Reach', 'A server over SSH, a dev box or a cloud workspace.'], ['Then', 'Files, changes and a terminal, like any local Project.']],
        pic: { slot: 'Opening a folder on a server: the host, the path and the Project it becomes', file: 'remote-workspaces.hero' }, cap: 'A folder on a server, opened as a Project.' },
    ],
    // Sections after the ledger that the map lists too: [name, anchor, claim, slug].
    links: [
      ['Run anywhere, move it later', 'run-anywhere', 'Your laptop, a local sandbox, a server you rent, a cloud sandbox or a team server. Hand a running session to another machine and close the lid.', 'machines'],
      ['Extensibility and SDK', 'toolbox', 'Add your own agents, tools, views and widgets through the same plugin platform the built-ins use.', 'extensibility'],
    ],
    cards: [
      { id: 'subs', slug: 'providers', t: 'Use the subscriptions you already pay for.', p: 'Happier reuses the subscriptions and logins your CLIs already use: Claude, Codex, Cursor, Antigravity, OpenCode. No new bill. No double billing.', palette: 'sand', disc: [0.18, 0.34, 0.95], crop: { real: 'connected-services.hero', box: [0, 0.125, 0.5, 0.5] } },
      { id: 'configure', t: 'Configure (almost) everything.', p: 'Modes, models and permissions per session. Tool-timeline detail levels. Notification routing. Custom themes you can build, import and share. Tune Happier to exactly how you work.', palette: 'aurora', disc: [0.82, 0.34, 0.95], crop: { real: 'theme-profiles.hero', box: [0.2, 0.03, 0.62, 0.62] } },
    ],
  },
  {
    id: 'ship', group: 'ship', lines: ['Ship it,', 'keep it running'], icon: 'server', hue: 'lime', palette: 'moss', sky: 'calm',
    head: 'Ship it. Keep it running.',
    lede: 'Preview every change, deploy to servers you own, open the database behind your app, and hand an alert to an agent with the evidence attached.',
    rows: [
      { name: 'Deployments', slug: 'deployments', claim: 'Go from a repo or an app idea to a working preview, then ship to production and see exactly what went live.',
        notes: [['Targets', 'A machine you own, Vercel, Cloudflare or Railway.'], ['Previews', 'One per eligible pull request, with its own address, cleaned up after close.']],
        pic: { real: 'deployments.hero', crop: [0.2, 0.04, 0.62, 0.56], phoneReal: 'deployments.hero-phone' }, cap: 'Every environment across your projects: live, deploying, waiting.' },
      { name: 'Describe an app, ship it', slug: 'deployments', claim: 'Say what you want to build. Happier suggests up to three checked setups, from a static site on Vercel to an app with its database on your own server, and a session builds the one you pick.',
        notes: [['Each setup says', 'Where it starts from, where it runs and where its data lives.'], ['You approve', 'The plan before anything is created. Production waits for your OK by default.']],
        pic: { real: 'deploy-suggested-setups', crop: [0.07, 0.04, 0.9, 0.62] }, cap: 'A bakery site, three checked ways to build it.' },
      { name: 'Servers', slug: 'servers', claim: 'Set up a server you own, see what is running, and handle its logs, restarts and updates from Happier.',
        notes: [['Connect', 'Over SSH, then apply the setup and presets you trust.'], ['Run', 'Services, logs, restarts, updates and disk, per machine.']],
        pic: { real: 'machines-settings.spotlight', crop: [0, 0, 1, 1] }, cap: 'One machine: its vitals, and what it can clear when memory runs short.' },
      { name: 'Self-hosted apps', slug: 'deployments', claim: 'Pick a self-hostable app, review what it needs, and get it running on a server you control.',
        notes: [['From', 'The Store’s app catalogs, a Compose file or an image.'], ['Then', 'Its own Environment, with a domain and variables.']],
        pic: { real: 'store.install-result', crop: [0.13, 0.05, 0.74, 0.86], phoneReal: 'store.install-result-phone' }, cap: 'An app from the Store, installed and running.' },
      { name: 'Databases', slug: 'databases', claim: 'Open PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite behind your app, control Team editors and agent access, and hand slow queries to an agent to fix and verify.',
        notes: [['Opens', 'Worktree databases, .sqlite files from Files, deployed Environments, Neon, Supabase and Railway on desktop, web, iOS and Android.'], ['Controls', 'Team editors, Guest Link read with receipt history, Agent Read with typed write refusal, and Insights (Tables, Statements, Activity, N+1 capture).']],
        pic: { real: 'database-workbench', size: [2880, 1800], crop: [0.1632, 0.1722, 0.7222, 0.6111] }, cap: 'billing_dev at a glance: its size, who is connected and its biggest tables.' },
      { name: 'Monitoring and telemetry', slug: 'monitoring', claim: 'Watch uptime, Canary Key flow checks, OpenTelemetry traces and native exceptions in Triage, then hand an agent the evidence.',
        notes: [['Watches', 'Health checks, machines, Canary checks, OpenTelemetry on your own collector, exceptions (with Regressed tracking), and scheduled deploy regression comparisons.'], ['Then', 'Investigate from the alert or finding, with logs, traces and Stats attached.']],
        pic: { lab: 'monitoring/monB-b1', size: [2880, 2276], crop: [0.2, 0.05, 0.56, 0.42] }, cap: 'What is down, slow or short on memory, then every check.' },
    ],
  },
  { id: 'yours', page: 'why', lines: ['Yours to keep,', 'end to end'], icon: 'lock', hue: 'teal', palette: 'moss', sky: 'blue',
    map: [
      ['End-to-end encrypted', 'seat', 'What you type and what your agent replies is sealed on your device before it leaves.'],
      ['A request, end to end', 'how', 'Watch one permission request get sealed, carried, opened and answered.'],
      ['What the server can see', 'seal', 'Exactly what it can see, and what it cannot read.'],
      ['Open source', 'seat', 'All of it, MIT licensed, in the open on GitHub.'],
      ['Self-hosted', 'own', 'Start a private Home with one command and no open ports, or run it on Docker and Kubernetes for your whole company.', 'self-hosting'],
      ['How it stays free', 'funding', 'Sponsors and paid plans pay for the work. Your own subscriptions and keys stay yours.'],
    ] },
];

// Every chapter name is a two-line phrase; `name` is the same words on one line (the pill, labels).
CHAPTERS.forEach((c) => { c.name = c.lines.join(' '); });

// The example day: one idea, one thread, once. `st` is the station on the horizon. The people, the project and the bug are made up; every screen is real.
export const STATIONS = [['discuss', 'Discuss'], ['build', 'Build'], ['review', 'Review'], ['ship', 'Ship'], ['watch', 'Watch'], ['fix', 'Fix']];
export const STOPS = [
  { id: 'discuss', st: 'discuss', time: '12:40 PM', kind: 'duo', side: 'r', palette: 'sand', t: 0.03,
    h: 'It starts on the walk back from lunch.',
    p: 'People lose their cart when they sign in. You tell your phone before you forget.',
    phone: 'home.phone-phone' },
  { id: 'talk', st: 'discuss', time: '1:05 PM', kind: LANDED.discussionDesk ? 'wide' : 'duo', side: 'l', align: 'end', palette: 'sand', t: 0.09,
    h: 'You talk it over with Leo and a Bot.',
    p: 'Leo answers from Slack. The Bot answers when you ask, already knows the code, and waits for your OK before it posts. Nothing gets retyped into a ticket.',
    note: ['chat', 'Leo could just as well be on email, Discord or Telegram. The replies land in the same thread.'],
    win: LANDED.discussionDesk, phone: 'discussion.hero-phone' },
  { id: 'build', st: 'build', time: '1:40 PM', kind: 'wide', side: 'r', align: 'start', palette: 'daybreak', t: 0.18,
    h: 'By two, agents are on it.',
    p: 'The Bot opens the session itself, because whatever you can do in Happier, an agent can do too. Two more agents take a piece each and report back while you sit in a meeting.',
    note: ['terminal', 'Prefer your terminal? Stay there. Claude, Codex and OpenCode sessions keep running in it, or in Herdr, and stay in sync here.'],
    win: 'delegated-work.hero.glass-strong', phone: 'control-room.phone' },
  { id: 'routine', st: 'build', time: '3:02 PM', kind: 'wide', side: 'l', align: 'end', palette: 'daybreak', t: 0.28,
    h: 'The repetitive part runs itself.',
    p: 'A workflow prepares the change, a different agent reviews it and a preview goes up. Next time, a schedule or an event can start it for you.',
    note: ['agent', 'Any model fits a step: your subscription, OpenRouter, an AI gateway or one running on your own machine.'],
    win: 'workflow-run.hero.glass-strong', phone: 'workflow-run.hero-phone', inset: { real: 'providers.hero', box: [0.13, 0.085, 0.74, 0.35] } },
  { id: 'review', st: 'review', time: '3:40 PM', kind: 'wide', side: 'r', align: 'start', palette: 'orchid', t: 0.38,
    h: 'Then you read it yourself.',
    p: 'Jules joins the same live session. You leave notes on the lines you care about, they go back into the loop, and the commit and pull request follow from there.',
    win: 'review.detail.glass-strong', phone: 'review.detail-phone', inset: { real: 'session-share.hero', box: [0, 0.05, 1, 0.34], side: 'start' },
    want: ['pr-section.hero', 'the commit composer and the pull request open'] },
  { id: 'try', st: 'review', time: '4:05 PM', kind: 'wide', side: 'l', align: 'end', palette: 'orchid', t: 0.46,
    h: 'You try it before anyone else does.',
    p: 'The preview opens right in the session, bag and all, and one press hands the page to an agent. Need the real machine? Its actual screen is a tap away, from any device, with the controls in your hands.',
    win: 'browser.hero.glass-strong', phone: 'browser.session-phone',
    want: LANDED.computer ? null : ['computer.hero', 'a machine’s real screen, a window chosen, control taken back'] },
  { id: 'ship', st: 'ship', time: '4:36 PM', kind: 'wide', big: true, keep: true, side: 'r', align: 'start', palette: 'indigo', t: 0.56,
    h: 'It ships.',
    p: 'Deploy from the same place, watch the logs and the health, and roll back if you ever need to.',
    win: 'deployments.hero.glass-strong', phone: 'deployments.hero-phone', inset: { real: 'action-approval-next-time', box: [0.238, 0.376, 0.56, 0.294] } },
  { id: 'watch', st: 'watch', time: '5:52 PM', kind: 'alarm', needs: true, side: 'l', palette: 'aurora', t: 0.68,
    h: 'On your way out, a Sentry alert fires.',
    p: 'Some carts still empty on a slow connection. It lands next to your GitHub issues, Linear tasks and PostHog errors, because you added those from the Store once.',
    phone: LANDED.triage ? `${LANDED.triage}-phone` : null,
    crop: LANDED.triage ? { real: LANDED.triage, box: [0, 0, 0.62, 0.36] } : { real: 'sessions-list.hero', box: [0, 0, 0.372, 0.5] },
    want: LANDED.triage ? null : ['triage.hero', 'the Sentry issue in triage, Start pressed'] },
  { id: 'fix', st: 'fix', time: '5:58 PM', kind: 'wide', needs: true, face: 'scout', side: 'l', align: 'end', palette: 'lagoon', t: 0.78,
    h: 'The Bot has already read the trace.',
    p: 'It started from the alert, found the redirect and wrote the fix. Then it stopped, because you asked for a human on anything that ships.',
    win: 'session-handoff.hero.glass-strong', phone: 'session-handoff.hero-phone' },
  { id: 'train', st: 'fix', time: '6:14 PM', kind: 'duo', needs: true, side: 'r', palette: 'lagoon', t: 0.9,
    h: 'You approve it from the train.',
    p: 'Read what the agents found, say go, and the fix is on its way before the next stop.',
    phone: 'subagents.cross-agent-phone',
    want: ['approval.phone', 'an approval card on the phone, with the fix’s diff'] },
];

// The pair: the same surface on a computer and a phone. One line of choices; picking swaps only the picture. Round 5's control room, screens block and tools, as one.
export const TOOLS = [
  { id: 'sessions', label: 'Follow sessions', win: 'sessions-list.hero.glass-strong', phone: 'sessions-list.hero-phone', p: 'Sessions that need you rise to the top; everything running gathers under Working.' },
  { id: 'chat', label: 'Read the chat', win: 'session-view.hero.glass-strong', phone: 'session-view.phone-phone', p: 'The whole transcript, with every tool call the agent made and the composer ready for your reply.' },
  { id: 'home', label: 'Start a session', win: 'home.hero.glass-strong', phone: 'home.phone-phone', p: 'Say what you want done and pick the computer that runs it.' },
  { id: 'workflow', label: 'Follow a workflow', win: 'workflow-run.hero.glass-strong', phone: 'workflow-run.hero-phone', p: 'See completed work and the step running now in one place.' },
  { id: 'review', label: 'Review a diff', win: 'review.detail.glass-strong', phone: 'review.detail-phone', p: 'Read what the agent changed and leave notes on the exact lines.' },
  { id: 'git', label: 'Set commit rules', win: 'source-control.hero.glass-strong', p: 'Choose a commit strategy, generate messages with an agent and write the rules they follow.' },
  { id: 'deploy', label: 'Track a deploy', win: 'deployments.hero.glass-strong', phone: 'deployments.hero-phone', p: 'See deployments across your projects and the machines running them.' },
  { id: 'machines', label: 'See machines', win: 'machines-settings.hero.glass-strong', p: 'What each machine is doing, with its CPU, memory and disk.' },
  { id: 'mcp', label: 'Share MCP', win: 'mcp-servers.hero.glass-strong', p: 'Manage MCP servers centrally, and choose where they apply.' },
  { id: 'voice', label: 'Talk to it', win: 'voice.hero.glass-strong', p: 'Your voice goes to the session you pick. Mute, interrupt or end at any point.' },
];

export const SEAL = {
  can: { title: 'The server can see', icon: 'search', rows: [
    ['Sealed messages', 'Ciphertext, and a key envelope it cannot open.'],
    ['Identifiers and shape', 'Ids, sequence numbers, timestamps and sizes.'],
    ['Which side spoke', 'User or agent, filed by your client.'],
    ['A small activity state', 'Unread, waiting on you, thinking. Never a word of what was said.'],
  ] },
  cannot: { title: 'The server cannot read', icon: 'lock', rows: [
    ['What you and the agent said', 'The transcript is the ciphertext. No second copy, no index.'],
    ['Where a session runs', 'Project path, hostname and home directory are sealed too.'],
    ['Your provider sign-ins', 'Sealed on your device before upload.'],
    ['Your repository', 'Never synced. It stays on the machine that runs the agent.'],
  ] },
  note: 'For an end-to-end encrypted account, the default. Plaintext is a self-host choice. Cloud agents and connected services still receive what you send them.',
};

export const DEPTHS = [
  { id: 'skim', label: '30 sec', name: 'Skim: thirty seconds', says: 'Headlines and one big picture per section.' },
  { id: 'read', label: '3 min', name: 'Read: three minutes', says: 'One line and one picture for each feature.' },
  { id: 'study', label: '10 min', name: 'Study: ten minutes', says: 'Everything open, with the notes that answer the next question.' },
];
