import { DISCORD_INVITE_URL } from '../data/community';
import { LICENSE_URL } from '../data/downloads';
/**
 * Canonical navigation and route-locale classification for the Happier 0.3 website.
 *
 * Every internal link in the R11 nav, mega-menu, mobile drawer, and footer reads
 * from this single module so routes never drift and `scripts/assert-locale-links.mjs`
 * stays green across all localized and English-only routes.
 */

export type FeatureItem = {
    slug: string;
    href: string;
    icon: string;
    label: string;
    /** One short line: the menu column and the /features list show it. */
    hint: string;
    /**
     * `door`: the Features menu shows this page behind a right-column door that already links it instead of in its
     * group's column. The /features hub and the phone menu always list it in its group.
     */
    menu?: 'door';
};

export type FeatureGroup = {
    /** Also the group's anchor on /features (`/features#anywhere`) and in every feature page's crumb. */
    id: string;
    label: string;
    /** The group's job, one sentence (/features section head, short home). */
    say: string;
    items: FeatureItem[];
};

export type MegaDoor = {
    slug: string;
    href: string;
    icon: string;
    iconSize: number;
    label: string;
    body: string;
    tint?: string;
    isAll?: boolean;
};

/**
 * Routes that exist in all published locales (the 21 pre-0.3 localized routes).
 * Every other internal route is currently English-only (`locales: ['en']`) and
 * therefore renders with `hrefLang="en"` when linked from a non-English page.
 */
const LOCALIZED_PREFIXES = [
    '/',
    '/agents',
    '/enterprise',
    '/security',
    '/plans',
    '/open',
    '/features/terminal',
    '/features/usage-limits',
    '/vs/claude-code-remote-control',
    '/vs/codex-remote',
];

export function isLocalizedRoute(href: string): boolean {
    // The directory cards (#agent-<id>, agentRoster.ts) exist only on the English /agents page.
    if (href.startsWith('/agents#agent-')) return false;
    const bare = href.split('#')[0].split('?')[0] || '/';
    if (bare === '/') return true;
    if (bare.startsWith('/agents/')) return true;
    return LOCALIZED_PREFIXES.includes(bare);
}

/**
 * Resolve an internal link for the current locale.
 * - Localized routes get `localeHref(href)` so the reader stays in their language.
 * - English-only routes stay at their bare English URL with `hrefLang: 'en'`.
 */
export function resolveSiteLink(
    href: string,
    locale: string,
    localeHref: (path: string) => string,
): { href: string; hrefLang?: string } {
    if (/^(https?:|mailto:|#)/.test(href)) {
        return { href };
    }
    if (isLocalizedRoute(href)) {
        return { href: localeHref(href) };
    }
    return locale === 'en' ? { href } : { href, hrefLang: 'en' };
}

/** Canonical mapping from R11 feature slug to its live website URL. */
export function featureHrefFor(slug: string): string {
    if (slug === 'usage') return '/features/usage-limits';
    return `/features/${slug}`;
}

/**
 * The feature catalog: five groups, each feature in exactly one. This is the one owner of a feature's group, name, short
 * line and icon. The Features menu and phone menu (R11Nav), the /features hub, the home tree (featureTree.ts, which places every page under a verb), the
 * short home and every feature page's crumb (engines/features-index.js derives GROUPS and FEATURES from it) read it.
 */
export const FEATURE_GROUPS: FeatureGroup[] = [
    {
        id: 'build',
        label: 'Build with agents',
        say: 'Agents, Bots and Workflows that plan, build and review the work.',
        items: [
            { slug: 'agents', href: '/features/agents', icon: 'agent', label: 'Agents and subagents', hint: '40+ coding agents, and their helpers' },
            { slug: 'agent-swarms', href: '/features/agent-swarms', icon: 'subagents', label: 'Agent swarms', hint: 'A lead, crews below it, one report back' },
            { slug: 'orchestration', href: '/features/orchestration', icon: 'sliders', label: 'Orchestration', hint: 'How many, who does what, when to stop' },
            { slug: 'agent-communication', href: '/features/agent-communication', icon: 'chat', label: 'Agents that ask', hint: 'Each other first, then their lead, then you' },
            { slug: 'notifications', href: '/features/notifications', icon: 'bell', label: 'Notifications', hint: 'Pinged with the answer, and only what matters' },
            { slug: 'goals', href: '/features/goals', icon: 'target', label: 'Goals and experiments', hint: 'Twice as fast? Let agents hill climb' },
            { slug: 'tasks', href: '/features/tasks', icon: 'plan', label: 'Plans and tasks', hint: 'A hundred tasks on one page' },
            { slug: 'sessions', href: '/features/sessions', icon: 'chat', label: 'Sessions', hint: 'Queue, steer, fork & organize' },
            { slug: 'decisions', href: '/features/decisions', icon: 'inbox', label: 'Decisions inbox', hint: 'See who waits, answer them together' },
            { slug: 'actions', href: '/features/actions', icon: 'lock', label: 'Actions & approvals', hint: 'Decide what agents may do' },
            { slug: 'bots', href: '/features/bots', icon: 'bot', label: 'Bots', hint: 'Teammates on schedules & in chat' },
            { slug: 'workflows', href: '/features/workflows', icon: 'workflow', label: 'Workflows', hint: 'Repeat a job on demand or trigger' },
            { slug: 'software-factory', href: '/features/software-factory', icon: 'factory', label: 'Software factory', hint: 'From an issue to a live preview' },
            { slug: 'reviews', href: '/features/reviews', icon: 'review', label: 'Reviews', hint: 'People and agents on the same diff' },
            { slug: 'issues', href: '/features/issues', icon: 'issue', label: 'PRs and Issues', hint: 'Turn issues & alerts into sessions' },
            { slug: 'design', href: '/features/design', icon: 'palette', label: 'Design', hint: 'Interfaces that follow your brand rules' },
        ],
    },
    {
        id: 'together',
        label: 'Work together',
        say: 'People, Bots and sessions in the same conversation, wherever it started.',
        items: [
            { slug: 'discussions', href: '/features/discussions', icon: 'chat', label: 'Discussions', hint: 'People, Bots & agents in one room' },
            { slug: 'boards', href: '/features/boards', icon: 'apps', label: 'Boards & widgets', hint: 'Kanban, dashboards & custom HTML' },
            { slug: 'store', href: '/features/store', icon: 'store', label: 'The Store', hint: 'Take what works, publish your own' },
            { slug: 'artifacts', href: '/features/artifacts', icon: 'bookmark', label: 'Artifacts', hint: 'Versioned docs, comments & sharing' },
            { slug: 'channels', href: '/features/channels', icon: 'channels', label: 'Channels', hint: 'Slack, Discord, Telegram & more' },
            { slug: 'teams', href: '/features/teams', icon: 'team', label: 'Teams and sharing', hint: 'Share sessions, machines & keys' },
            { slug: 'shared-access', href: '/features/shared-access', icon: 'lock', label: 'Shared access', hint: 'Let them in, keep the key' },
            { slug: 'managed-sign-in', href: '/features/managed-sign-in', icon: 'shield', label: 'Company sign-in', hint: 'SSO, certificates & work devices' },
            { slug: 'profiles', href: '/features/profiles', icon: 'team', label: 'Public profiles', hint: 'Activity cards & README badges' },
        ],
    },
    {
        id: 'hands',
        label: 'Hands on',
        say: 'See what the agent sees, and take over whenever you want.',
        items: [
            { slug: 'computer-use', href: '/features/computer-use', icon: 'pointer', label: 'Computer use', hint: 'See and drive any real desktop' },
            { slug: 'desktop', href: '/features/desktop', icon: 'apps', label: 'Desktop notch & tray', hint: 'Notch HUD, menu bar & capture' },
            { slug: 'mobile', href: '/features/mobile', icon: 'phone', label: 'Mobile & tablet', hint: 'iPhone, iPad & Android apps' },
            { slug: 'voice', href: '/features/voice', icon: 'voice', label: 'Voice', hint: 'Talk it through, hands free' },
            { slug: 'voice-control', href: '/features/voice-control', icon: 'target', label: 'Voice control', hint: 'It sees, shows you how & does it' },
            { slug: 'browser', href: '/features/browser', icon: 'browser', label: 'Browser preview', hint: 'Watch it test the page it built' },
            { slug: 'simulators', href: '/features/simulators', icon: 'phone', label: 'Simulators', hint: 'iPhone and Android, from anywhere' },
            { slug: 'terminal', href: '/features/terminal', icon: 'terminal', label: 'Terminal', hint: 'Tabs, splits and phone D-pad' },
            { slug: 'files', href: '/features/files', icon: 'file', label: 'Files and editor', hint: 'Read, edit, diff and commit' },
            { slug: 'git', href: '/features/git', icon: 'branch', label: 'Git', hint: 'Commit, merge and undo, anywhere' },
            { slug: 'office-files', href: '/features/office-files', icon: 'file', label: 'Office files', hint: 'Word, Excel & PowerPoint, by pointing' },
            { slug: 'search', href: '/features/search', icon: 'search', label: 'Search & command palette', hint: 'Find any session, file or command' },
            { slug: 'your-home', href: '/features/your-home', icon: 'homes', label: 'Your Home page', hint: 'Your first screen, card by card' },
            { slug: 'little-things', href: '/features/little-things', icon: 'heart', label: 'Little things', hint: 'Skies, pets, sounds & working words' },
        ],
    },
    {
        id: 'anywhere',
        label: 'Run anywhere',
        say: 'Your machines, your models and your keys, set up once.',
        items: [
            { slug: 'machines', href: '/features/machines', icon: 'machines', label: 'Machines and sandboxes', hint: 'VMs, containers & cloud sandboxes' },
            { slug: 'moving-in', href: '/features/moving-in', icon: 'homes', label: 'Moving in', hint: 'Bring your chats, tools and plans' },
            { slug: 'projects', href: '/features/projects', icon: 'folder', label: 'Projects', hint: 'Code, sessions and what’s live, together' },
            { slug: 'parallel-agents', href: '/features/parallel-agents', icon: 'layers', label: 'Parallel agents', hint: 'One folder or many, heavy work elsewhere' },
            { slug: 'remote-workspaces', href: '/features/remote-workspaces', icon: 'folder', label: 'Remote workspaces', hint: 'Open remote folders over SSH' },
            { slug: 'always-on', href: '/features/always-on', icon: 'clock', label: 'Always-On', hint: 'Answers while your laptop sleeps' },
            { slug: 'providers', href: '/features/providers', icon: 'cube', label: 'Model providers', hint: 'Gateways, APIs & local models' },
            { slug: 'usage', href: '/features/usage-limits', icon: 'gauge', label: 'Usage and cost', hint: 'Spend, quotas & account pools' },
            { slug: 'secrets', href: '/features/secrets', icon: 'key', label: 'Credentials and secrets', hint: 'Services, pools & sealed secrets' },
            { slug: 'plugins', href: '/features/plugins', icon: 'cube', label: 'Plugins, MCP & Code Mode', hint: 'MCP servers, skills & Code Mode' },
            { slug: 'extensibility', href: '/features/extensibility', icon: 'apps', label: 'Extensibility & Plugin SDK', hint: 'Build agents, UI and plugins' },
            { slug: 'connect-your-assistant', href: '/features/connect-your-assistant', icon: 'plug', label: 'Connect your assistant', hint: 'ChatGPT, Claude or any MCP app' },
            { slug: 'cli-sdk', href: '/features/cli-sdk', icon: 'terminal', label: 'CLI, API & SDK', hint: 'Drive Happier from scripts' },
        ],
    },
    {
        id: 'ship',
        label: 'Ship and operate',
        say: 'Deploy what you built, see how people use it, and fix it when it breaks.',
        items: [
            { slug: 'deployments', href: '/features/deployments', icon: 'rocket', label: 'Deployments', hint: 'Repo to production, with previews' },
            { slug: 'feature-flags', href: '/features/feature-flags', icon: 'sliders', label: 'Live changes & flags', hint: 'Change the page without a release' },
            { slug: 'built-as-designed', href: '/features/built-as-designed', icon: 'image', label: 'Built as designed', hint: 'It looks like what you drew' },
            { slug: 'app-testing', href: '/features/app-testing', icon: 'check', label: 'App testing', hint: 'An agent tries it, then it’s a test' },
            { slug: 'app-map', href: '/features/app-map', icon: 'target', label: 'App map', hint: 'What your app can do, and what nobody tests' },
            { slug: 'ci-releases', href: '/features/ci-releases', icon: 'repeat', label: 'CI and releases', hint: 'GitHub Actions runs, logs & release notes' },
            { slug: 'ab-testing', href: '/features/ab-testing', icon: 'flask', label: 'A/B testing', hint: 'Let your visitors decide' },
            { slug: 'servers', href: '/features/servers', icon: 'server', label: 'Servers', hint: 'Provision & harden your own VPS' },
            { slug: 'databases', href: '/features/databases', icon: 'database', label: 'Databases', hint: 'Deploy, inspect, tune & back up' },
            { slug: 'monitoring', href: '/features/monitoring', icon: 'pulse', label: 'Monitoring', hint: 'Health checks, alerts & triage' },
            { slug: 'telemetry', href: '/features/telemetry', icon: 'capture', label: 'Telemetry', hint: 'Traces, logs & queries from your apps' },
            { slug: 'insights', href: '/features/insights', icon: 'chart', label: 'Insights', hint: 'Product analytics tied to every deploy' },
            { slug: 'data-views', href: '/features/data-views', icon: 'board', label: 'Shared data', hint: 'One checked number for people & agents' },
            { slug: 'tell-me-when', href: '/features/tell-me-when', icon: 'bell', label: 'Tell me when', hint: 'Hear when a number or list changes' },
            { slug: 'growth', href: '/features/growth', icon: 'target', label: 'Growth', hint: 'SEO checks after deploys & approved posts' },
            { slug: 'self-hosting', href: '/features/self-hosting', icon: 'homes', label: 'Self-hosting & Homes', hint: 'Run your own Home, one command', menu: 'door' },
        ],
    },
];

/** How many feature pages the menu lists: every count on the site reads this, never a literal. */
export const FEATURE_COUNT = FEATURE_GROUPS.reduce((n, group) => n + group.items.length, 0);

export const r11MegaDoors = (plusPrice: string | null): MegaDoor[] => [
    {
        slug: 'features',
        href: '/features',
        icon: 'apps',
        iconSize: 24,
        label: `All ${FEATURE_COUNT} features`,
        body: 'Every capability on one page',
        isAll: true,
    },
    {
        slug: 'security',
        href: '/security',
        icon: 'lock',
        iconSize: 24,
        label: 'Security & E2EE',
        body: 'What the relay can and cannot see',
        tint: '#7a7cf0',
    },
    {
        slug: 'studies',
        href: '/studies',
        icon: 'flask',
        iconSize: 26,
        label: 'What studies say',
        body: 'One agent or a thousand? Ask or guess?',
        tint: '#f2a35a',
    },
    {
        slug: 'why',
        href: '/why',
        icon: 'heart',
        iconSize: 26,
        label: 'Why Happier',
        body: 'Reasons people switch and stay',
        tint: '#d9a46c',
    },
    {
        slug: 'self-hosting',
        href: '/features/self-hosting',
        icon: 'homes',
        iconSize: 26,
        label: 'Self-hosting & plans',
        body: plusPrice === null ? 'Self-host free, or explore Happier Cloud plans' : `Self-host free, or Cloud Plus at ${plusPrice}/mo`,
        tint: '#58c99a',
    },
];

export const R11_TOP_LINKS = [
    { id: 'agents', label: 'Agents', href: '/agents' },
    { id: 'store', label: 'Store', href: '/store' },
    { id: 'enterprise', label: 'Enterprise', href: '/enterprise' },
    { id: 'open', label: 'Philosophy', href: '/open' },
    { id: 'plans', label: 'Plans', href: '/plans' },
    { id: 'docs', label: 'Docs', href: 'https://docs.happier.dev', external: true },
] as const;

export const R11_FOOTER_COLUMNS = [
    {
        id: 'product',
        title: 'Product',
        links: [
            { label: 'Why Happier', href: '/why' },
            { label: `All ${FEATURE_COUNT} features`, href: '/features' },
            { label: 'Software factory', href: '/features/software-factory' },
            { label: 'Studies', href: '/studies' },
            { label: 'Agents', href: '/agents' },
            { label: 'Integrations', href: '/integrations' },
            { label: 'Store', href: '/store' },
            { label: 'Plans', href: '/plans' },
            { label: 'Download', href: '/download' },
        ],
    },
    {
        id: 'trust',
        title: 'Trust & scale',
        links: [
            { label: 'Enterprise', href: '/enterprise' },
            { label: 'Security & encryption', href: '/security' },
            { label: 'Self-hosting', href: '/features/self-hosting' },
            { label: 'How Happier stays free', href: '/open' },
            { label: 'Supporters', href: '/supporters' },
            { label: 'Contributors', href: '/contributors' },
            { label: 'Badges', href: '/badges' },
        ],
    },
    {
        id: 'resources',
        title: 'Resources',
        links: [
            { label: 'Changelog', href: '/changelog' },
            { label: 'Status', href: '/status' },
            { label: 'Documentation', href: 'https://docs.happier.dev', external: true },
            { label: 'Guides', href: 'https://guides.happier.dev', external: true },
            { label: 'Free SEO & GEO tools', href: '/tools' },
            { label: 'GitHub', href: 'https://github.com/happier-dev/happier', external: true },
            { label: 'Community', href: '/community' },
            { label: 'Discord', href: DISCORD_INVITE_URL, external: true },
            { label: 'Licensing', href: LICENSE_URL, external: true },
        ],
    },
] as const;

/** The legal pages, in the footer's base row on every page (the 0.2 site's FOOTER_LEGAL_LINKS). */
export const R11_FOOTER_LEGAL_LINKS = [
    { label: 'Privacy', href: 'https://docs.happier.dev/legal/privacy' },
    { label: 'Terms of service', href: 'https://docs.happier.dev/legal/terms' },
    { label: 'Terms of sale', href: 'https://docs.happier.dev/legal/terms-of-sale' },
    { label: 'Refunds', href: 'https://docs.happier.dev/legal/refunds' },
    { label: 'Acceptable use', href: 'https://docs.happier.dev/legal/acceptable-use' },
    { label: 'DPA', href: 'https://docs.happier.dev/legal/dpa' },
    { label: 'Subprocessors', href: 'https://docs.happier.dev/legal/subprocessors' },
    { label: 'Security policy', href: 'https://docs.happier.dev/legal/security' },
    { label: 'Imprint', href: 'https://docs.happier.dev/legal/imprint' },
] as const;
