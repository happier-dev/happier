// The services Happier connects to, one list per kind of work, for every page that names or draws them: /integrations, the
// home tree, and the walls on Channels, PRs and Issues, Deployments and Databases. Agents live in ../agentRoster.ts,
// computers and sandboxes in machine-providers.js, models in model-providers.js. Add or rename a service here and every page
// follows; never copy these names into page data.
//
// `mark` is a key of engines/marks-r11.js MARKS. A name without a mark we may draw uses a dot `icon` instead.
// `does`: what it does in Happier, three to six words. `href`: the page that tells it.

const CHANNEL = '/features/channels';
const ISSUES = '/features/issues';
const REVIEWS = '/features/reviews';
const DEPLOY = '/features/deployments';
const DATA = '/features/databases';
const SIGN_IN = '/features/managed-sign-in';
const SECRETS = '/features/secrets';
const MONITOR = '/features/monitoring';
const ASSISTANT = '/features/connect-your-assistant';

/** Chats that carry a conversation both ways. */
export const CHANNELS = [
  { id: 'slack', name: 'Slack', mark: 'slack', does: 'Talk to sessions from a channel', href: CHANNEL },
  { id: 'discord', name: 'Discord', mark: 'discord', does: 'Talk to sessions from a room', href: CHANNEL },
  { id: 'telegram', name: 'Telegram', mark: 'telegram', does: 'Talk to sessions from a chat', href: CHANNEL },
  { id: 'email', name: 'Email', mark: 'email', does: 'Start and answer by mail', href: CHANNEL },
  { id: 'github', name: 'GitHub', mark: 'github', does: 'Answer in issue and PR comments', href: CHANNEL },
];
/** Places that only receive what Happier sends. */
export const ALERTS = [
  { id: 'microsoft-365', name: 'Microsoft 365', mark: 'outlook', does: 'Your company’s mail', href: CHANNEL },
  { id: 'teams', name: 'Microsoft Teams', mark: 'msteams', does: 'Sends alerts to a channel', href: MONITOR },
  { id: 'mattermost', name: 'Mattermost', mark: 'mattermost', does: 'Sends alerts to a channel', href: MONITOR },
  { id: 'ntfy', name: 'ntfy', mark: 'ntfy', does: 'Sends alerts to your phone', href: MONITOR },
  { id: 'gotify', name: 'Gotify', icon: 'bell', does: 'Sends alerts to your server', href: MONITOR },
  { id: 'pushover', name: 'Pushover', icon: 'bell', does: 'Sends alerts to your phone', href: MONITOR },
  { id: 'webhooks', name: 'Webhooks', icon: 'workflow', does: 'Sends events to any address', href: CHANNEL },
];

/** Git hosts and task trackers. `note`: what the PRs and Issues wall says under the name. */
export const CODE_HOSTS = [
  { id: 'github', name: 'GitHub', note: 'PRs · issues · security', mark: 'github', does: 'Pull requests, issues, security alerts', href: ISSUES },
  { id: 'gitlab', name: 'GitLab', note: 'Cloud & self-managed', mark: 'gitlab', does: 'Merge requests and issues', href: ISSUES },
  { id: 'bitbucket', name: 'Bitbucket', note: 'Cloud · PRs', mark: 'bitbucket', does: 'Pull requests', href: ISSUES },
  { id: 'azure-devops', name: 'Azure DevOps', note: 'Services & Server · PRs', mark: 'azure', does: 'Pull requests', href: ISSUES },
];
export const TRACKERS = [
  { id: 'linear', name: 'Linear', note: 'tasks', mark: 'linear', does: 'Turn a task into a session', href: ISSUES },
  { id: 'jira', name: 'Jira', note: 'Cloud · tasks', mark: 'jira', does: 'Turn a task into a session', href: ISSUES },
];
export const ERROR_SOURCES = [
  { id: 'sentry', name: 'Sentry', note: 'Cloud & self-hosted', mark: 'sentry', does: 'Turn an error into a session', href: ISSUES },
  { id: 'posthog', name: 'PostHog', mark: 'posthog', does: 'Read errors and product metrics', href: ISSUES },
];
export const CODE_TOOLS = [
  { id: 'git', name: 'Git', mark: 'git', does: 'Branches, worktrees and commits', href: '/features/files' },
  { id: 'sapling', name: 'Sapling', mark: 'sapling', does: 'Stacks, commits and changes', href: '/features/files' },
  { id: 'coderabbit', name: 'CodeRabbit', mark: 'coderabbit', does: 'Reviews your changes', href: REVIEWS },
  { id: 'deepsec', name: 'DeepSec', mark: 'deepsec', does: 'Reviews code for security', href: REVIEWS },
  { id: 'roborev', name: 'RoboRev', mark: 'roborev', does: 'A panel of reviewers', href: REVIEWS },
  { id: 'clawpatch', name: 'Clawpatch', mark: 'clawpatch', does: 'Hunts bugs across a repository', href: REVIEWS },
];

/** Where an app goes live. */
export const DEPLOY_TARGETS = [
  { id: 'docker', name: 'Docker', mark: 'docker', does: 'Deploy to servers you own', href: DEPLOY },
  { id: 'vercel', name: 'Vercel', mark: 'vercel', does: 'Previews and production', href: DEPLOY },
  { id: 'cloudflare', name: 'Cloudflare', mark: 'cloudflare', does: 'Workers and Pages', href: DEPLOY },
  { id: 'railway', name: 'Railway', mark: 'railway', does: 'Deploy and watch services', href: DEPLOY },
  { id: 'caddy', name: 'Caddy', mark: 'caddy', does: 'HTTPS for your domains', href: DEPLOY },
];
export const NETWORK = [
  { id: 'cloudflare-tunnel', name: 'Cloudflare Tunnel', mark: 'cloudflare', does: 'Go public without open ports', href: DEPLOY },
  { id: 'tailscale', name: 'Tailscale', mark: 'tailscale', does: 'Reach a private Home', href: '/features/self-hosting' },
  { id: 'route-53', name: 'Amazon Route 53', mark: 'route53', does: 'Sets your DNS records', href: DEPLOY },
];

/** Where your own Home runs, beside the computers and Docker. */
export const HOME_HOSTS = [
  { id: 'kubernetes', name: 'Kubernetes', icon: 'apps', does: 'Run your Home on a cluster', href: '/features/self-hosting' },
  { id: 'proxmox', name: 'Proxmox', icon: 'server', does: 'Your Home in one line', href: '/features/self-hosting' },
];

export const DATABASES = [
  { id: 'postgres', name: 'PostgreSQL', mark: 'postgres', does: 'Deploy, browse, tune, back up', href: DATA },
  { id: 'mysql', name: 'MySQL', mark: 'mysql', does: 'Deploy, browse, back up', href: DATA },
  { id: 'mariadb', name: 'MariaDB', mark: 'mariadb', does: 'Deploy, browse, back up', href: DATA },
  { id: 'mongodb', name: 'MongoDB', mark: 'mongodb', does: 'Deploy beside your app', href: DATA },
  { id: 'redis', name: 'Redis', mark: 'redis', does: 'Deploy beside your app', href: DATA },
  { id: 'neon', name: 'Neon', icon: 'database', does: 'A database branch per preview', href: DATA },
  { id: 'supabase', name: 'Supabase', mark: 'supabase', does: 'Link a hosted Postgres', href: DATA },
];
/** Read from the database workbench. */
export const DATA_SOURCES = [
  { id: 'railway-db', name: 'Railway', mark: 'railway', does: 'Link a hosted database', href: DATA },
  { id: 'sqlite', name: 'SQLite', mark: 'sqlite', does: 'Open a database file', href: DATA },
  { id: 'clickhouse', name: 'ClickHouse', mark: 'clickhouse', does: 'Ask questions, read only', href: DATA },
  { id: 'duckdb', name: 'DuckDB', mark: 'duckdb', does: 'Ask questions, read only', href: DATA },
  { id: 'bigquery', name: 'BigQuery', mark: 'bigquery', does: 'Ask questions, read only', href: DATA },
];
export const BACKUPS = [
  { id: 's3', name: 'S3 storage', mark: 's3', does: 'Keeps your database backups', href: DATA },
  { id: 'r2', name: 'Cloudflare R2', mark: 'cloudflare', does: 'Keeps your database backups', href: DATA },
  { id: 'b2', name: 'Backblaze B2', mark: 'backblaze', does: 'Keeps your database backups', href: DATA },
  { id: 'wasabi', name: 'Wasabi', mark: 'wasabi', does: 'Keeps your database backups', href: DATA },
  { id: 'hetzner-storage', name: 'Hetzner Object Storage', mark: 'hetzner', does: 'Keeps your database backups', href: DATA },
  { id: 'minio', name: 'MinIO', icon: 'server', does: 'Keeps your database backups', href: DATA },
  { id: 'sftp', name: 'SFTP', mark: 'ssh', does: 'Keeps your database backups', href: DATA },
];

/** Assistants and apps that connect in, over Happier's own MCP address. Each has its own steps under Connect an assistant. */
export const ASSISTANTS = [
  { id: 'chatgpt', name: 'ChatGPT', mark: 'openai', does: 'Ask about and steer sessions', href: ASSISTANT },
  { id: 'claude', name: 'Claude', mark: 'claude', does: 'Ask about and steer sessions', href: ASSISTANT },
  { id: 'grok-bot', name: 'Grok Bot', mark: 'grok', does: 'Ask about and steer sessions', href: ASSISTANT },
  { id: 'cursor', name: 'Cursor', mark: 'cursor', does: 'Reach other sessions while coding', href: ASSISTANT },
  { id: 'codex-cli', name: 'Codex CLI', mark: 'codex', does: 'Reach other sessions while coding', href: ASSISTANT },
  { id: 'claude-code', name: 'Claude Code', mark: 'claude', does: 'Reach other sessions while coding', href: ASSISTANT },
];
export const ANY_ASSISTANT = { id: 'any-mcp', name: 'Any MCP app', mark: 'mcp', does: 'Your own assistant, bot or script', href: ASSISTANT };

export const SIGN_IN_PROVIDERS = [
  { id: 'github-sign-in', name: 'GitHub', mark: 'github', does: 'Sign in, sync your organization', href: SIGN_IN },
  { id: 'workos', name: 'WorkOS', mark: 'workos', does: 'Company sign-in and directory', href: SIGN_IN },
  { id: 'okta', name: 'Okta', mark: 'okta', does: 'Company sign-in', href: SIGN_IN },
  { id: 'entra', name: 'Microsoft Entra ID', mark: 'azure', does: 'Company sign-in', href: SIGN_IN },
  { id: 'auth0', name: 'Auth0', mark: 'auth0', does: 'Company sign-in', href: SIGN_IN },
  { id: 'keycloak', name: 'Keycloak', mark: 'keycloak', does: 'Company sign-in', href: SIGN_IN },
  { id: 'oidc', name: 'Any OpenID Connect', mark: 'openid', does: 'Company sign-in', href: SIGN_IN },
  { id: 'client-certificates', name: 'Client certificates', icon: 'lock', does: 'For the devices you manage', href: SIGN_IN },
];
export const VAULTS = [
  { id: 'onepassword', name: '1Password', mark: 'onepassword', does: 'Uses secrets from your vault', href: SECRETS },
  { id: 'vault', name: 'HashiCorp Vault', mark: 'vault', does: 'Uses secrets from your vault', href: SECRETS },
  { id: 'infisical', name: 'Infisical', icon: 'key', does: 'Uses secrets from your vault', href: SECRETS },
];

export const MONITORING = [
  { id: 'opentelemetry', name: 'OpenTelemetry', mark: 'opentelemetry', does: 'Traces, logs and metrics', href: '/features/telemetry' },
  { id: 'uptime-kuma', name: 'Uptime Kuma', mark: 'uptimekuma', does: 'An alert opens an investigation', href: MONITOR },
  { id: 'gatus', name: 'Gatus', icon: 'target', does: 'An alert opens an investigation', href: MONITOR },
  { id: 'search-console', name: 'Google Search Console', mark: 'searchconsole', does: 'Search traffic after a deploy', href: '/features/growth' },
  { id: 'bing-webmaster', name: 'Bing Webmaster', icon: 'search', does: 'Search terms, clicks and impressions', href: '/features/growth' },
  { id: 'dataforseo', name: 'DataForSEO', icon: 'search', does: 'Rankings and search data', href: '/features/growth' },
];

/** What watches a Home you host (apps/server/observability). */
export const HOME_MONITORING = [
  { id: 'prometheus', name: 'Prometheus', icon: 'gauge', does: 'Metrics from a Home you host', href: MONITOR },
  { id: 'grafana', name: 'Grafana', icon: 'chart', does: 'Dashboards for a Home you host', href: MONITOR },
];

/** Where an agent's own terminal keeps running, and what can draw it on a phone. */
export const TERMINALS = [
  { id: 'tmux', name: 'tmux', does: 'Holds an agent’s live terminal' },
  { id: 'zellij', name: 'zellij', does: 'Holds it too, and comes along' },
  { id: 'herdr', name: 'Herdr', does: 'Holds an agent’s live terminal' },
  { id: 'ghostty', name: 'Ghostty', does: 'Optional terminal view on iPhone' },
  { id: 'termux', name: 'Termux', does: 'Optional terminal view on Android' },
].map((t) => ({ ...t, icon: 'terminal', href: '/features/terminal' }));

export const PICTURES = [
  { id: 'unsplash', name: 'Unsplash', icon: 'capture', does: 'Photos for a design, with credit', href: '/features/design' },
  { id: 'klipy', name: 'KLIPY', icon: 'heart', does: 'GIFs in your Discussions', href: '/features/discussions' },
];

export const ANY_SPEECH = { id: 'any-speech', name: 'Any compatible speech server', icon: 'server', does: 'Listens or reads aloud', href: '/features/voice' };

export const VOICES = [
  { id: 'openai-realtime', name: 'OpenAI Realtime', mark: 'openai', does: 'Live conversation' },
  { id: 'elevenlabs', name: 'ElevenLabs', mark: 'elevenlabs', does: 'Live conversation' },
  { id: 'xai-voice', name: 'xAI Grok', mark: 'grok', does: 'Live conversation' },
  { id: 'codex-live', name: 'Codex Live', mark: 'codex', does: 'Live conversation' },
  { id: 'google-speech', name: 'Google speech', mark: 'googlecloud', does: 'Listens and reads aloud' },
  { id: 'kokoro', name: 'Kokoro', icon: 'voice', does: 'Reads aloud on your device' },
  { id: 'parakeet', name: 'Parakeet', icon: 'voice', does: 'Listens on your device' },
  { id: 'whisper', name: 'Whisper', icon: 'server', does: 'Listens on your own server' },
  { id: 'piper', name: 'Piper', icon: 'server', does: 'Reads aloud from your server' },
].map((v) => ({ ...v, href: '/features/voice' }));

export const BROWSERS = [
  { id: 'chrome', name: 'Chrome', mark: 'chrome', does: 'The browser agents test in', href: '/features/browser' },
  { id: 'firefox', name: 'Firefox', mark: 'firefox', does: 'Bring your signed-in sites', href: '/features/browser' },
  { id: 'edge', name: 'Microsoft Edge', mark: 'edge', does: 'Bring your signed-in sites', href: '/features/browser' },
  { id: 'brave', name: 'Brave', mark: 'brave', does: 'Bring your signed-in sites', href: '/features/browser' },
  { id: 'chrome-web-store', name: 'Chrome Web Store', mark: 'chromewebstore', does: 'Add extensions to a profile', href: '/features/browser' },
  { id: 'playwright', name: 'Playwright', mark: 'playwright', does: 'Runs the tests you have', href: '/features/app-testing' },
];

export const SOCIAL = [
  { id: 'x', name: 'X', mark: 'x' },
  { id: 'linkedin', name: 'LinkedIn', mark: 'linkedin' },
  { id: 'bluesky', name: 'Bluesky', mark: 'bluesky' },
  { id: 'mastodon', name: 'Mastodon', mark: 'mastodon' },
  { id: 'devto', name: 'DEV', mark: 'devto' },
  { id: 'instagram', name: 'Instagram', mark: 'instagram' },
  { id: 'facebook', name: 'Facebook Pages', mark: 'facebook' },
  { id: 'threads', name: 'Threads', mark: 'threads' },
].map((s) => ({ ...s, does: 'Posts after you approve', href: '/features/growth' }));

/** A roster as `ecosystem` wall items (editorialRenderer), with the notes a page chooses to show. */
export const wallOf = (list, { notes = false } = {}) =>
  list.map(({ name, note, mark, icon }) => ({ label: name, mark, icon, ...(notes && note ? { note } : {}) }));
