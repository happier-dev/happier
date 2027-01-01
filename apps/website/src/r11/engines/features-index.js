// Every feature page's identity: its catalog entry (group, name, short line, icon) from navigation.ts FEATURE_GROUPS,
// plus the page's art (palette, sky), its brief and its related doors. The short home and every feature page
// read this file. A page's body lives in data/<slug>.js; a slug without one renders a short page from this entry alone.
//
// palette: a bot colour from engines/face.js (daybreak lagoon orchid aurora indigo glacier moss sand), used for the
// plate art. sky: a mood from engines/moods.js (dawn blue warm rose calm ember), used for the page's sky.
import { FEATURE_GROUPS, featureHrefFor } from '../navigation';

// The groups, their membership and each page's name, short line and icon come from the catalog owner, navigation.ts
// FEATURE_GROUPS. GROUPS is its slug view: { id, label, say, items: [slug] }.
export const GROUPS = FEATURE_GROUPS.map(({ id, label, say, items }) => ({ id, label, say, items: items.map((item) => item.slug) }));
const ITEM = Object.fromEntries(FEATURE_GROUPS.flatMap((g) => g.items.map(({ slug, label, hint, icon }) => [slug, { label, hint, icon }])));

/** The two larger doors beside the groups. */
export const FEATURED = ['software-factory', 'why'];

const A = 'lanes/features-a-people-agents.md', B = 'lanes/features-b-machines-infra.md', C = 'lanes/features-c-ship-operate.md', D = 'lanes/features-d-hands-on.md';

const PAGES = {
  agents:              { palette: 'aurora', sky: 'warm', brief: 'r9 page-data.js chapter "together"', related: ['sessions', 'bots', 'workflows'] },
  'agent-swarms':      { palette: 'indigo', sky: 'dawn', brief: 'Swarms and crews (.project/plans/2026-12-20-goal-directed-work COORDINATION.md, 2026-12-11-presets-and-crews)', related: ['agents', 'software-factory', 'decisions'] },
  'orchestration':     { palette: 'glacier', sky: 'dawn', brief: 'Orchestration (.project/plans/2026-12-27-agents-at-work CONTRACT section 3, 01, 07, 16)', related: ['agent-swarms', 'agent-communication', 'workflows'] },
  'agent-communication': { palette: 'daybreak', sky: 'blue', brief: 'Agents that ask (.project/plans/2026-12-27-agents-at-work/01, 02 U6h, 09)', related: ['agent-swarms', 'decisions', 'discussions'] },
  notifications: { palette: 'glacier', sky: 'dawn', brief: 'Being told (.project/plans/2026-12-27-agents-at-work/09 U9, 16 U2; docs organize/attention-surfaces)', related: ['decisions', 'tell-me-when', 'mobile'] },
  sessions:            { palette: 'glacier', sky: 'warm', brief: 'R11 Sessions', related: ['agents', 'actions', 'boards'] },
  decisions:           { palette: 'orchid', sky: 'dawn', brief: 'Decisions and Inbox (.project/plans/2026-12-24-decisions-inbox)', related: ['sessions', 'actions', 'mobile'] },
  actions:             { palette: 'daybreak', sky: 'warm', brief: 'R11 Actions & Approvals', related: ['workflows', 'cli-sdk', 'teams'] },
  bots:                { palette: 'daybreak', sky: 'warm', brief: `${A} § Bots`, related: ['discussions', 'channels', 'workflows'] },
  workflows:           { palette: 'glacier', sky: 'blue', brief: `${A} § Workflows and automations`, related: ['software-factory', 'reviews', 'bots'] },
  reviews:             { palette: 'indigo', sky: 'blue', brief: `${C} § 6. Reviews`, related: ['issues', 'workflows', 'files'] },
  issues:              { palette: 'sand', sky: 'ember', brief: `${C} cross-cutting + docs code/prs-and-issues.mdx`, related: ['reviews', 'monitoring', 'software-factory'] },
  design:              { palette: 'sand', sky: 'warm', brief: 'R19 copy deck § 1 (.project/plans/2026-12-01-happier-design)', related: ['artifacts', 'browser', 'agents'] },
  discussions:         { palette: 'daybreak', sky: 'warm', brief: `${A} § Discussions`, related: ['bots', 'channels', 'teams'] },
  boards:              { palette: 'daybreak', sky: 'warm', brief: 'R11 Boards & widgets', related: ['artifacts', 'sessions', 'software-factory'] },
  artifacts:           { palette: 'glacier', sky: 'calm', brief: 'R12 Artifacts', related: ['boards', 'files', 'teams'] },
  channels:            { palette: 'lagoon', sky: 'dawn', brief: `${A} § Channels`, related: ['discussions', 'bots', 'workflows'] },
  teams:               { palette: 'indigo', sky: 'warm', brief: `${A} § Teams and sharing`, related: ['secrets', 'machines', 'discussions'] },
  'managed-sign-in':   { palette: 'indigo', sky: 'calm', brief: 'Certificate sign-in and managed onboarding (.project/plans/2026-12-17-certificate-sign-in-and-managed-onboarding.md)', related: ['teams', 'self-hosting', 'secrets'] },
  voice:               { palette: 'lagoon', sky: 'dawn', brief: `${A} § Voice`, related: ['voice-control', 'discussions', 'bots'] },
  'voice-control':     { palette: 'lagoon', sky: 'dawn', brief: 'Voice visual assistance and control (.project/plans/2026-12-16-voice-visual-assistance-and-control)', related: ['voice', 'computer-use', 'mobile'] },
  'computer-use':      { palette: 'lagoon', sky: 'dawn', brief: `${D} § 1 (+ § 6 Screen capture)`, related: ['desktop', 'browser', 'terminal'] },
  desktop:             { palette: 'daybreak', sky: 'warm', brief: 'R11 Desktop Companion', related: ['mobile', 'computer-use', 'voice'] },
  mobile:              { palette: 'lagoon', sky: 'dawn', brief: 'R11 Mobile Companion', related: ['desktop', 'voice', 'terminal'] },
  browser:             { palette: 'aurora', sky: 'blue', brief: `${D} § 2 (+ § 4 Browser extensions)`, related: ['computer-use', 'files', 'deployments'] },
  simulators:          { palette: 'sand', sky: 'dawn', brief: 'Simulators, from anywhere (devices.simulator.* Actions)', related: ['app-testing', 'computer-use', 'mobile'] },
  terminal:            { palette: 'moss', sky: 'calm', brief: `${D} § 3`, related: ['files', 'computer-use', 'machines'] },
  files:               { palette: 'glacier', sky: 'calm', brief: `${D} § 7`, related: ['reviews', 'terminal', 'browser'] },
  search:              { palette: 'glacier', sky: 'calm', brief: 'R11 Search', related: ['files', 'terminal', 'agents'] },
  machines:            { palette: 'moss', sky: 'blue', brief: `${B} § 1`, related: ['remote-workspaces', 'servers', 'computer-use'] },
  'always-on':         { palette: 'indigo', sky: 'calm', brief: 'R19 copy deck § 5 (.project/plans/2026-12-02-always-on-vertical-slice)', related: ['channels', 'workflows', 'monitoring'] },
  'remote-workspaces': { palette: 'glacier', sky: 'dawn', brief: `${B} § 2`, related: ['machines', 'files', 'terminal'] },
  providers:           { palette: 'aurora', sky: 'warm', brief: `${B} § 4`, related: ['usage', 'agents', 'secrets'] },
  usage:               { palette: 'sand', sky: 'warm', brief: `${B} § 5`, related: ['providers', 'teams', 'agents'] },
  'shared-access':     { palette: 'aurora', sky: 'warm', brief: 'Shared credentials, who may deploy, a Team’s own cloud account (.project/tmp/website-personas-1209/next-1230/A.md)', related: ['teams', 'providers', 'secrets'] },
  secrets:             { palette: 'indigo', sky: 'calm', brief: `${D} § 5`, related: ['teams', 'providers', 'usage'] },
  plugins:             { palette: 'orchid', sky: 'dawn', brief: 'R11 Plugins & Store', related: ['extensibility', 'cli-sdk', 'agents'] },
  extensibility:       { palette: 'orchid', sky: 'dawn', brief: 'R11 Extensibility', related: ['plugins', 'cli-sdk', 'boards'] },
  'connect-your-assistant': { palette: 'glacier', sky: 'blue', brief: 'Connect an assistant (.project/plans/2026-12-12-mcp-assistant-connect)', related: ['cli-sdk', 'plugins', 'sessions'] },
  'cli-sdk':           { palette: 'aurora', sky: 'calm', brief: 'R11 CLI & SDK', related: ['plugins', 'workflows', 'agents'] },
  'moving-in':         { palette: 'sand', sky: 'dawn', brief: 'Bring what you have (apps/docs/content/docs/sessions/browse-and-import-sessions.mdx)', related: ['agents', 'plugins', 'machines'] },
  git:                 { palette: 'glacier', sky: 'calm', brief: 'Git (apps/docs/content/docs/code/git.mdx)', related: ['files', 'reviews', 'projects'] },
  profiles:            { palette: 'sand', sky: 'warm', brief: 'R11 Public Profiles', related: ['usage', 'boards', 'teams'] },
  deployments:         { palette: 'sand', sky: 'ember', brief: `${C} § 1 (+ § 3 App installation)`, related: ['servers', 'databases', 'monitoring'] },
  'app-testing':       { palette: 'aurora', sky: 'blue', brief: 'Application QA (.project/plans/2026-12-20-application-qa)', related: ['reviews', 'browser', 'workflows'] },
  'app-map':           { palette: 'sand', sky: 'dawn', brief: 'What your app can do (.project/plans/2026-12-20-application-qa/PROPOSAL-APP-MAP.md)', related: ['app-testing', 'reviews', 'browser'] },
  servers:             { palette: 'moss', sky: 'blue', brief: `${C} § 2 + ${B} § 3`, related: ['machines', 'deployments', 'monitoring'] },
  databases:           { palette: 'lagoon', sky: 'calm', brief: `${C} § 4`, related: ['deployments', 'monitoring', 'secrets'] },
  monitoring:          { palette: 'daybreak', sky: 'ember', brief: `${C} § 5`, related: ['issues', 'telemetry', 'servers'] },
  insights:            { palette: 'indigo', sky: 'blue', brief: 'R19 copy deck § 3 (.project/plans/2026-12-02-native-analytics)', related: ['telemetry', 'deployments', 'monitoring'] },
  'data-views':        { palette: 'glacier', sky: 'blue', brief: 'Verified queries and shared views (.project/plans/2026-12-06-agent-native-bi)', related: ['databases', 'insights', 'boards'] },
  growth:              { palette: 'moss', sky: 'warm', brief: 'R19 copy deck § 4 (.project/plans/2026-12-02-growth-pack)', related: ['deployments', 'insights', 'monitoring'] },
  telemetry:           { palette: 'lagoon', sky: 'calm', brief: 'R13 Telemetry (packages/plugins/telemetry)', related: ['monitoring', 'databases', 'deployments'] },
  'self-hosting':      { palette: 'moss', sky: 'calm', brief: 'R11 Self-hosting', related: ['servers', 'teams', 'secrets'] },
  'parallel-agents':    { palette: 'glacier', sky: 'blue', brief: 'Start with the right setup, project workers (.project/plans/2026-12-27-agents-at-work/07, teams-lane-12/30 and 31)', related: ['agent-swarms', 'machines', 'projects'] },
  'office-files':       { palette: 'sand', sky: 'warm', brief: 'Office documents (.project/plans/2026-12-27-agents-at-work/13)', related: ['files', 'artifacts', 'design'] },
  'built-as-designed':  { palette: 'daybreak', sky: 'dawn', brief: 'Built as designed (.project/plans/2026-12-27-agents-at-work/17)', related: ['design', 'browser', 'app-testing'] },
  'ab-testing':         { palette: 'orchid', sky: 'dawn', brief: 'Try it with visitors (.project/plans/2026-12-27-agents-at-work/14)', related: ['insights', 'feature-flags', 'design'] },
  'feature-flags':      { palette: 'aurora', sky: 'blue', brief: 'Feature flags and live changes (.project/plans/2026-12-27-agents-at-work/15 and 14 U2)', related: ['deployments', 'ab-testing', 'monitoring'] },
  'tell-me-when':       { palette: 'lagoon', sky: 'calm', brief: 'Checks (.project/plans/2026-12-27-agents-at-work/11)', related: ['data-views', 'monitoring', 'goals'] },
  'goals':              { palette: 'daybreak', sky: 'dawn', brief: 'Goals and experiments (.project/plans/2026-12-27-agents-at-work/08)', related: ['software-factory', 'agent-swarms', 'tell-me-when'] },
  'tasks':              { palette: 'indigo', sky: 'blue', brief: 'Plans and saved tasks (.project/plans/2026-12-27-agents-at-work/04 and 05)', related: ['agent-swarms', 'boards', 'issues'] },
  'ci-releases':        { palette: 'glacier', sky: 'blue', brief: 'GitHub Actions and Releases (packages/plugins/scm-github)', related: ['issues', 'deployments', 'reviews'] },
  projects:             { palette: 'moss', sky: 'warm', brief: 'Projects and worktrees (apps/docs/content/docs/organize/projects-and-worktrees.mdx)', related: ['sessions', 'files', 'machines'] },
  store:                { palette: 'ember', sky: 'warm', brief: 'The Store, both ways (docs extending/registries.mdx, .project/tmp/website-personas-1209/next-1230/P.md)', related: ['workflows', 'design', 'extensibility'] },
  'your-home':          { palette: 'daybreak', sky: 'dawn', brief: 'The first screen (docs organize/customize-home.mdx)', related: ['boards', 'little-things', 'mobile'] },
  'little-things':      { palette: 'orchid', sky: 'warm', brief: 'Small pleasures of the App (all-features-1229/SOURCE.md)', related: ['desktop', 'mobile', 'sessions'] },
  // Featured doors
  'software-factory':  { label: 'Software factory', hint: 'From an issue to production, with a say at every step', icon: 'factory', palette: 'daybreak', sky: 'dawn', brief: `${A} § Software factory`, related: ['issues', 'workflows', 'reviews', 'deployments'] },
  community:           { label: 'Community', hint: 'Bring what you made, take what you need', icon: 'team', palette: 'daybreak', sky: 'warm', href: '/community' },
  studies:             { label: 'What studies say', hint: 'One agent or a thousand? Ask or guess?', icon: 'flask', palette: 'glacier', sky: 'dawn', href: '/studies' },
  why:                 { label: 'Why Happier', hint: 'Reasons people switch and stay', icon: 'heart', palette: 'sand', sky: 'warm', href: '/why' },
};

/** Every page's identity: its catalog entry (label, hint, icon) plus its art and briefs. Featured doors carry their own. */
export const FEATURES = Object.fromEntries(Object.entries(PAGES).map(([slug, page]) => [slug, { ...ITEM[slug], ...page }]));

/** One mid tone per palette, for small tints only (a door's glow, a card's dot); plate art uses the real stops from face.js. */
export const TINT = { daybreak: '#f2a35a', lagoon: '#3fb8c4', orchid: '#c46ee6', aurora: '#58c99a', indigo: '#7a7cf0', glacier: '#7ab8f0', moss: '#93b85a', sand: '#d9a46c' };

/** Where a feature lives: the live route from the canonical navigation owner (the lab's feature.html is not a site route). */
export const featureHref = (slug) => FEATURES[slug]?.href || featureHrefFor(slug);
/** The group a feature belongs to (featured doors have none). */
export const groupOf = (slug) => GROUPS.find((g) => g.items.includes(slug)) || null;
