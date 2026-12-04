// The feature map: one entry per feature page, in menu order. The Features menu (lab.js), the overview (/features)
// and every feature page's identity (icon, palette, sky, related doors) read this file, so a page's name lives once.
// A page's body lives in features/<slug>.js (feature.js loads it); a slug without that file renders a short page from
// this entry alone. Briefs: lanes/features-*.md. Groups and labels: lanes/PAGE-MAP.md (orchestrator-owned).
//
// palette: a bot colour from engines/face.js (daybreak lagoon orchid aurora indigo glacier moss sand), used for the
// plate art. sky: a mood from engines/moods.js (dawn blue warm rose calm ember), used for the page's sky.
import { featureHrefFor } from '../navigation';

// `lead`: the few pages the home page's capability groups name first (engines/home-long.js #map). A lead may sit in another
// group's list when it serves this job too (Voice: hands-free control from any device).
export const GROUPS = [
  { id: 'build', label: 'Build with agents', say: 'Agents, Bots and Workflows that plan, build and review the work.', items: ['agents', 'sessions', 'actions', 'bots', 'workflows', 'reviews', 'issues', 'design'], lead: ['sessions', 'design'] },
  { id: 'together', label: 'Work together', say: 'People, Bots and sessions in the same conversation, wherever it started.', items: ['discussions', 'boards', 'artifacts', 'channels', 'teams', 'voice', 'profiles'], lead: ['boards', 'teams'] },
  { id: 'hands', label: 'Hands on', say: 'See what the agent sees, and take over whenever you want.', items: ['computer-use', 'desktop', 'mobile', 'browser', 'terminal', 'files', 'search'], lead: ['mobile', 'voice'] },
  { id: 'anywhere', label: 'Run anywhere', say: 'Your machines, your models and your keys, set up once.', items: ['machines', 'remote-workspaces', 'always-on', 'providers', 'usage', 'secrets', 'plugins', 'extensibility', 'cli-sdk'], lead: ['always-on', 'machines'] },
  { id: 'ship', label: 'Ship and operate', say: 'Deploy what you built, see how people use it, and fix it when it breaks.', items: ['deployments', 'servers', 'databases', 'monitoring', 'telemetry', 'insights', 'growth', 'self-hosting'], lead: ['deployments', 'insights'] },
];

/** The two larger doors beside the groups. */
export const FEATURED = ['software-factory', 'why'];

const A = 'lanes/features-a-people-agents.md', B = 'lanes/features-b-machines-infra.md', C = 'lanes/features-c-ship-operate.md', D = 'lanes/features-d-hands-on.md';

export const FEATURES = {
  agents:              { label: 'Agents and subagents', hint: 'Every coding agent, working together', icon: 'subagents', palette: 'aurora', sky: 'warm', brief: 'r9 page-data.js chapter "together"', related: ['sessions', 'bots', 'workflows'] },
  sessions:            { label: 'Sessions', hint: 'Queue, steer, fork, navigate & organize', icon: 'chat', palette: 'glacier', sky: 'warm', brief: 'R11 Sessions', related: ['agents', 'actions', 'boards'] },
  actions:             { label: 'Actions & approvals', hint: 'Full Action catalog, approval profiles & shortcuts', icon: 'bolt', palette: 'daybreak', sky: 'warm', brief: 'R11 Actions & Approvals', related: ['workflows', 'cli-sdk', 'teams'] },
  bots:                { label: 'Bots', hint: 'A face, a job and a machine of their own', icon: 'bot', palette: 'daybreak', sky: 'warm', brief: `${A} § Bots`, related: ['discussions', 'channels', 'workflows'] },
  workflows:           { label: 'Workflows', hint: 'Repeat a job on demand or on a trigger', icon: 'workflow', palette: 'glacier', sky: 'blue', brief: `${A} § Workflows and automations`, related: ['software-factory', 'reviews', 'bots'] },
  reviews:             { label: 'Reviews', hint: 'People and agents on the same change', icon: 'review', palette: 'indigo', sky: 'blue', brief: `${C} § 6. Reviews`, related: ['issues', 'workflows', 'files'] },
  issues:              { label: 'PRs and Issues', hint: 'Issues and alerts become sessions', icon: 'issue', palette: 'sand', sky: 'ember', brief: `${C} cross-cutting + docs code/prs-and-issues.mdx`, related: ['reviews', 'monitoring', 'software-factory'] },
  design:              { label: 'Design', hint: 'Interfaces on your real tokens', icon: 'palette', palette: 'sand', sky: 'warm', brief: 'R19 copy deck § 1 (.project/plans/2026-12-01-happier-design)', related: ['artifacts', 'browser', 'agents'] },
  discussions:         { label: 'Discussions', hint: 'People, bots and sessions in one conversation', icon: 'chat', palette: 'daybreak', sky: 'warm', brief: `${A} § Discussions`, related: ['bots', 'channels', 'teams'] },
  boards:              { label: 'Boards & widgets', hint: 'Kanban, freeform dashboards & custom HTML', icon: 'apps', palette: 'daybreak', sky: 'warm', brief: 'R11 Boards & widgets', related: ['artifacts', 'sessions', 'software-factory'] },
  artifacts:           { label: 'Artifacts', hint: 'Versioned docs, comments & share links', icon: 'bookmark', palette: 'glacier', sky: 'calm', brief: 'R12 Artifacts', related: ['boards', 'files', 'teams'] },
  channels:            { label: 'Channels', hint: 'Slack, email, Discord, Telegram', icon: 'channels', palette: 'lagoon', sky: 'dawn', brief: `${A} § Channels`, related: ['discussions', 'bots', 'workflows'] },
  teams:               { label: 'Teams and sharing', hint: 'Sessions, machines and credentials, shared', icon: 'team', palette: 'indigo', sky: 'warm', brief: `${A} § Teams and sharing`, related: ['secrets', 'machines', 'discussions'] },
  voice:               { label: 'Voice', hint: 'Talk it through, hands free', icon: 'voice', palette: 'lagoon', sky: 'dawn', brief: `${A} § Voice`, related: ['discussions', 'computer-use', 'bots'] },
  'computer-use':      { label: 'Computer use', hint: 'See and drive a real desktop', icon: 'pointer', palette: 'lagoon', sky: 'dawn', brief: `${D} § 1 (+ § 6 Screen capture)`, related: ['desktop', 'browser', 'terminal'] },
  desktop:             { label: 'Desktop notch & tray', hint: 'Notch HUD, menu bar & native capture', icon: 'apps', palette: 'daybreak', sky: 'warm', brief: 'R11 Desktop Companion', related: ['mobile', 'computer-use', 'voice'] },
  mobile:              { label: 'Mobile & tablet', hint: 'iOS, iPadOS, Android & lock-screen approvals', icon: 'phone', palette: 'lagoon', sky: 'dawn', brief: 'R11 Mobile Companion', related: ['desktop', 'voice', 'terminal'] },
  browser:             { label: 'Browser preview', hint: 'Watch it test the page it built', icon: 'browser', palette: 'aurora', sky: 'blue', brief: `${D} § 2 (+ § 4 Browser extensions)`, related: ['computer-use', 'files', 'deployments'] },
  terminal:            { label: 'Terminal', hint: 'Your shell, from anywhere', icon: 'terminal', palette: 'moss', sky: 'calm', brief: `${D} § 3`, related: ['files', 'computer-use', 'machines'] },
  files:               { label: 'Files and editor', hint: 'Read, fix and commit the change', icon: 'file', palette: 'glacier', sky: 'calm', brief: `${D} § 7`, related: ['reviews', 'terminal', 'browser'] },
  search:              { label: 'Search & command palette', hint: 'Find sessions, files, symbols & actions fast', icon: 'search', palette: 'glacier', sky: 'calm', brief: 'R11 Search', related: ['files', 'terminal', 'agents'] },
  machines:            { label: 'Machines and sandboxes', hint: 'Your computers, containers, VMs and clouds', icon: 'machines', palette: 'moss', sky: 'blue', brief: `${B} § 1`, related: ['remote-workspaces', 'servers', 'computer-use'] },
  'always-on':         { label: 'Always-On', hint: 'Answers while your laptop sleeps', icon: 'clock', palette: 'indigo', sky: 'calm', brief: 'R19 copy deck § 5 (.project/plans/2026-12-02-always-on-vertical-slice)', related: ['channels', 'workflows', 'monitoring'] },
  'remote-workspaces': { label: 'Remote workspaces', hint: 'Open a folder where it already lives', icon: 'folder', palette: 'glacier', sky: 'dawn', brief: `${B} § 2`, related: ['machines', 'files', 'terminal'] },
  providers:           { label: 'Model providers', hint: 'Connect model sources once', icon: 'cube', palette: 'aurora', sky: 'warm', brief: `${B} § 4`, related: ['usage', 'agents', 'secrets'] },
  usage:               { label: 'Usage', hint: 'What ran, what it cost, what is left', icon: 'gauge', palette: 'sand', sky: 'warm', brief: `${B} § 5`, related: ['providers', 'teams', 'agents'] },
  secrets:             { label: 'Credentials and secrets', hint: 'Connected services, pools & sealed secrets', icon: 'key', palette: 'indigo', sky: 'calm', brief: `${D} § 5`, related: ['teams', 'providers', 'usage'] },
  plugins:             { label: 'Plugins, MCP & Skills', hint: 'Code Mode, MCP servers & verified plugins', icon: 'cube', palette: 'orchid', sky: 'dawn', brief: 'R11 Plugins & Store', related: ['extensibility', 'cli-sdk', 'agents'] },
  extensibility:       { label: 'Extensibility & SDK', hint: '51 contribution families & custom UI surfaces', icon: 'apps', palette: 'orchid', sky: 'dawn', brief: 'R11 Extensibility', related: ['plugins', 'cli-sdk', 'boards'] },
  'cli-sdk':           { label: 'CLI, API & SDK', hint: 'CLI, External MCP server, SDK & scoped API keys', icon: 'terminal', palette: 'aurora', sky: 'calm', brief: 'R11 CLI & SDK', related: ['plugins', 'workflows', 'agents'] },
  profiles:            { label: 'Public profiles', hint: 'Opt-in activity cards, agent mix & README badges', icon: 'team', palette: 'sand', sky: 'warm', brief: 'R11 Public Profiles', related: ['usage', 'boards', 'teams'] },
  deployments:         { label: 'Deployments', hint: 'From a repo to production', icon: 'rocket', palette: 'sand', sky: 'ember', brief: `${C} § 1 (+ § 3 App installation)`, related: ['servers', 'databases', 'monitoring'] },
  servers:             { label: 'Servers', hint: 'Set up and run the servers you own', icon: 'server', palette: 'moss', sky: 'blue', brief: `${C} § 2 + ${B} § 3`, related: ['machines', 'deployments', 'monitoring'] },
  databases:           { label: 'Databases', hint: 'The database behind your app', icon: 'database', palette: 'lagoon', sky: 'calm', brief: `${C} § 4`, related: ['deployments', 'monitoring', 'secrets'] },
  monitoring:          { label: 'Monitoring', hint: 'Know when it breaks, hand over the evidence', icon: 'pulse', palette: 'daybreak', sky: 'ember', brief: `${C} § 5`, related: ['issues', 'telemetry', 'servers'] },
  insights:            { label: 'Insights', hint: 'Product analytics tied to every deploy', icon: 'chart', palette: 'indigo', sky: 'blue', brief: 'R19 copy deck § 3 (.project/plans/2026-12-02-native-analytics)', related: ['telemetry', 'deployments', 'monitoring'] },
  growth:              { label: 'Growth', hint: 'SEO checks after deploys and approved posts', icon: 'target', palette: 'moss', sky: 'warm', brief: 'R19 copy deck § 4 (.project/plans/2026-12-02-growth-pack)', related: ['deployments', 'insights', 'monitoring'] },
  telemetry:           { label: 'Telemetry', hint: 'Traces, logs and queries from your apps', icon: 'capture', palette: 'lagoon', sky: 'calm', brief: 'R13 Telemetry (packages/plugins/telemetry)', related: ['monitoring', 'databases', 'deployments'] },
  'self-hosting':      { label: 'Self-hosting & Homes', hint: 'Run a Personal Home or company cluster on your own infra', icon: 'server', palette: 'moss', sky: 'calm', brief: 'R11 Self-hosting', related: ['servers', 'teams', 'secrets'] },
  // Featured doors
  'software-factory':  { label: 'Software factory', hint: 'From an issue to production, with a say at every step', icon: 'factory', palette: 'daybreak', sky: 'dawn', brief: `${A} § Software factory`, related: ['issues', 'workflows', 'reviews', 'deployments'] },
  why:                 { label: 'Why Happier', hint: 'Ten reasons people switch, and stay', icon: 'heart', palette: 'sand', sky: 'warm', href: '/why' },
};

/** One mid tone per palette, for small tints only (a door's glow, a card's dot); plate art uses the real stops from face.js. */
export const TINT = { daybreak: '#f2a35a', lagoon: '#3fb8c4', orchid: '#c46ee6', aurora: '#58c99a', indigo: '#7a7cf0', glacier: '#7ab8f0', moss: '#93b85a', sand: '#d9a46c' };

/** Where a feature lives: the live route from the canonical navigation owner (the lab's feature.html is not a site route). */
export const featureHref = (slug) => FEATURES[slug]?.href || featureHrefFor(slug);
/** The group a feature belongs to (featured doors have none). */
export const groupOf = (slug) => GROUPS.find((g) => g.items.includes(slug)) || null;
