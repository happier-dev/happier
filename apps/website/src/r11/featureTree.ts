/**
 * The home tree: what Happier does as ten verbs (engines/home-tree-html.js renders it, engines/home-tree.js draws it).
 *
 * navigation.ts FEATURE_GROUPS stays the owner of a feature page: its route, label and icon. This file is the one map from
 * those pages to the tree's verbs, plus the short name and line the tree shows. An entry names a page (`page`, a catalog
 * slug) and, when the page tells several things, the section that tells this one (`at`). `to` is for a page outside the
 * catalog. featureTree.test.ts fails when a feature page is missing here or a section is gone.
 */
import { FEATURE_GROUPS } from './navigation';

type Target = { page: string; at?: string; to?: never } | { to: string; page?: never; at?: never };
type Entry = Target & {
    /** Defaults to the page's own label and icon. */
    name?: string;
    icon?: string;
    line: string;
    /** Drawn a step stronger: the ones to leave with, two or three per verb. */
    lead?: true;
};

export type TreeFeature = { name: string; icon: string; line: string; href: string; lead: boolean };
export type TreeVerb = { id: string; verb: string; hue: TreeHue; say: string; items: TreeFeature[] };

/** Ten hues around the wheel, [dark, light]. */
export const TREE_HUES = {
    gold: ['#ffc45e', '#a56300'],
    amber: ['#ff9d43', '#b04a00'],
    ember: ['#f06f42', '#b53a1c'],
    rose: ['#e8578f', '#a6247a'],
    violet: ['#9a77ff', '#5a3fd0'],
    azure: ['#6a93ff', '#2559c8'],
    sky: ['#55b9ea', '#12719c'],
    teal: ['#3fc4a8', '#0b7d66'],
    lime: ['#9fcf5a', '#4f7a12'],
    sand: ['#cdbb9c', '#7b6440'],
} as const;
export type TreeHue = keyof typeof TREE_HUES;

const VERBS: { id: string; verb: string; hue: TreeHue; say: string; items: Entry[] }[] = [
    { id: 'reach', verb: 'Reach', hue: 'gold', say: 'Your work, from whatever is in your hand.', items: [
        { page: 'mobile', name: 'Phone and tablet', lead: true, line: 'Start, steer and approve from an iPhone, iPad or Android phone.' },
        { page: 'desktop', name: 'Desktop app', line: 'Mac, Windows and Linux, with a notch that shows which session needs you.' },
        { page: 'sessions', name: 'Any browser', icon: 'globe', line: 'Sign in anywhere and pick up the session where you left it.' },
        { page: 'terminal', line: 'Start an agent from the command line and keep the same session on every device.' },
        { page: 'voice', lead: true, line: 'It sees what you see. Talk, and it shows you how or does it for you.' },
        { page: 'channels', name: 'Chat apps', line: 'Work from a Slack thread, a Discord channel, Telegram or your email.' },
        { page: 'connect-your-assistant', name: 'Other assistants', icon: 'spark', line: 'ChatGPT, Claude or any app that speaks MCP can start, check and steer your sessions.' },
    ] },
    { id: 'lead', verb: 'Lead', hue: 'amber', say: 'Say what you want. A lead session plans it and hands it out.', items: [
        { page: 'sessions', icon: 'sessions', line: 'Queue the next message, steer a running turn, fork any point.' },
        { page: 'goals', name: 'Goals', line: 'Say what should be true, also as a number. Agents climb until it is.' },
        { page: 'tasks', line: 'A hundred tasks on one page: what can start, what waits, and what waits for you.' },
        { page: 'agent-swarms', lead: true, line: 'One lead, many agents on one job. They split it, work side by side and report back up.' },
        { page: 'orchestration', lead: true, line: 'It works out how many agents a job takes and who does what. You can change every part of it.' },
        { page: 'agent-communication', lead: true, line: 'Agents ask each other and their lead, go on working meanwhile, and bring you only the big questions.' },
        { page: 'notifications', lead: true, line: 'Ask something, go on with your day, and get pinged with exactly the message that answers you.' },
        { page: 'agent-swarms', at: 'crew-shape', name: 'Crews', icon: 'team', lead: true, line: 'Save the team that works well. A crew can have crews of its own, each with its own lead.' },
        { page: 'agents', name: 'Subagents', line: 'Let Claude Code hand a job to Codex, and follow both.' },
        { page: 'decisions', line: 'Every open question in one place, with a recommendation and what it unblocks.' },
        { page: 'bots', line: 'A teammate with its own memory, instructions and computer.' },
    ] },
    { id: 'make', verb: 'Make', hue: 'ember', say: 'Everything an agent makes, open beside the conversation.', items: [
        { page: 'files', line: 'Read, edit, diff and commit without leaving the session.' },
        { page: 'git', line: 'Commit, pull, merge and undo from any device. What could cost you work asks first.' },
        { page: 'office-files', line: 'Point at a cell, a paragraph or a slide and say what should be there.' },
        { page: 'design', name: 'Design studio', lead: true, line: 'Draw pages with your brand kit at every width, then hand one to a coding session.' },
        { page: 'browser', name: 'Browser', lead: true, line: 'Watch the agent open the page it built, and mark what to change.' },
        { page: 'computer-use', line: 'See and drive a real desktop, from your phone too.' },
        { page: 'simulators', line: 'iPhone and Android simulators on your computer, used from anywhere, by you and your agent.' },
        { page: 'voice-control', line: 'Say it and watch it happen in your own apps, or have it show you how.' },
        { page: 'artifacts', line: 'Plans, reports and docs with versions, comments and a link you control.' },
        { page: 'search', name: 'Search', line: 'Find any session, file, command or old agent history.' },
    ] },
    { id: 'check', verb: 'Check', hue: 'rose', say: 'Nothing lands on trust alone.', items: [
        { page: 'reviews', lead: true, line: 'Several agents read the same diff. You pick which findings go back.' },
        { page: 'built-as-designed', line: 'The agent holds what it built up against your design, and repairs what you would notice.' },
        { page: 'app-testing', lead: true, line: 'Agents use your app like a person would, record every step, and rerun it as a test.' },
        { page: 'app-map', line: 'Every feature of your app as a picture, with the way in, its tests, and what nobody tests.' },
        { page: 'issues', name: 'PRs and issues', icon: 'branch', line: 'Turn an issue or an alert into a session, and land it as a pull request.' },
        { page: 'ci-releases', line: 'Open the red run, hand it to an agent, and publish the release.' },
        { page: 'actions', name: 'Approvals', icon: 'shield', line: 'Decide once what agents may do, and what always asks you first.' },
        { page: 'goals', at: 'experiments', name: 'Experiments', icon: 'flask', line: 'Try several ways, measure each one, and keep the best that holds up.' },
    ] },
    { id: 'ship', verb: 'Ship', hue: 'violet', say: 'From repository to a live address.', items: [
        { page: 'deployments', lead: true, line: 'A preview for each pull request, then production after your yes.' },
        { page: 'servers', line: 'Set up, harden and patch your own servers.' },
        { page: 'databases', line: 'Deploy, browse, tune and back up.' },
        { page: 'deployments', at: 'domains', name: 'Domains', icon: 'link', line: 'DNS records and certificates set up for you.' },
        { page: 'growth', icon: 'megaphone', line: 'Search checks after a deploy, and posts that wait for your approval.' },
        { page: 'feature-flags', name: 'Live changes', line: 'Fix a headline or show a feature to some people first, without a release.' },
    ] },
    { id: 'watch', verb: 'Watch', hue: 'azure', say: 'See how it runs, and who it helps.', items: [
        { page: 'monitoring', lead: true, line: 'Health checks that open an investigation when something breaks.' },
        { page: 'telemetry', name: 'Traces and logs', line: 'What your app did, line by line, ready for an agent to read.' },
        { page: 'insights', name: 'Product insights', lead: true, line: 'Funnels and retention tied to the deploy that changed them.' },
        { page: 'ab-testing', line: 'Show two versions to real visitors and keep the better one.' },
        { page: 'tell-me-when', line: 'Hear when a number drops or a message waits, and let an agent look into it.' },
        { page: 'data-views', name: 'Dashboards', line: 'Check a number once, then your boards, reports and agents all read it.' },
        { page: 'usage', line: 'Spend and limits for every agent and account.' },
    ] },
    { id: 'repeat', verb: 'Repeat', hue: 'sky', say: 'Do it once, then let it run.', items: [
        { page: 'workflows', line: 'Save a whole job as steps, share it, and run it from anywhere.' },
        { page: 'workflows', at: 'sentence', name: 'Automations', icon: 'clock', line: 'Workflows that start by themselves: on a schedule, a webhook or something that happens in your repository.' },
        { page: 'always-on', icon: 'moon', lead: true, line: 'Keeps answering while your laptop sleeps, each job in a fresh sandbox.' },
        { page: 'workflows', at: 'everything-else', name: 'Ongoing work', icon: 'repeat', line: 'Run last month’s report again with this month’s data, or keep it as a Bot.' },
        { to: '/features/software-factory', name: 'Software factory', icon: 'factory', lead: true, line: 'Issues in, reviewed pull requests with live previews out.' },
    ] },
    { id: 'run', verb: 'Run', hue: 'teal', say: 'On any computer you choose.', items: [
        { page: 'machines', name: 'Your computers', line: 'Laptops, desktops and servers you connect once.' },
        { page: 'machines', at: 'isolation', name: 'Sandboxes', icon: 'cube', line: 'A container or VM on your own hardware, away from your files.' },
        { page: 'machines', at: 'lazy-start', name: 'Cloud computers', icon: 'cloud', lead: true, line: 'A fresh one starts when you press Send, even from your phone.' },
        { page: 'machines', at: 'machine-pools', name: 'Machine pools', icon: 'layers', lead: true, line: 'Shows live load and places each session on the least busy computer.' },
        { page: 'parallel-agents', line: 'One folder for all, a worktree or a sandbox each, and the heavy commands elsewhere.' },
        { page: 'remote-workspaces', name: 'Remote folders', line: 'Open a folder over SSH or Coder as if it were here.' },
        { page: 'projects', name: 'Projects', line: 'Everything about one piece of work in one place: code, sessions, what runs, what is live and what you decided.' },
    ] },
    { id: 'share', verb: 'Share', hue: 'lime', say: 'People, Bots and agents in the same room.', items: [
        { page: 'teams', name: 'Teams', icon: 'person', line: 'Share a session, a computer or a key, and take it back when you like.' },
        { page: 'shared-access', line: 'Your models, deployments and computers for the team, and nobody gets a key.' },
        { page: 'managed-sign-in', line: 'Let people in with their work account or a certificate on the device you gave them.' },
        { page: 'discussions', lead: true, line: 'One room for people, Bots and agents, encrypted end to end.' },
        { page: 'boards', name: 'Boards', icon: 'plan', line: 'Tasks, widgets and live status on one page.' },
        { page: 'agents', at: 'launch-profiles', name: 'Presets', icon: 'sliders', line: 'Set up a way of working once and let the whole team start from it.' },
        { page: 'profiles', name: 'Profiles', icon: 'heart', line: 'A public page and README badges for what you ship.' },
    ] },
    { id: 'own', verb: 'Own', hue: 'sand', say: 'Your models, your keys, your server.', items: [
        { page: 'providers', name: 'Any model', icon: 'chip', lead: true, line: 'Your subscriptions, any API, or a model on your own computer.' },
        { page: 'plugins', name: 'Plugins and MCP', icon: 'plug', line: 'Set up a tool once and choose which sessions get it.' },
        { page: 'store', name: 'Store', line: 'Take what works for others, publish what works for you.' },
        { page: 'moving-in', line: 'Your chats, tools and plans come along, and you can take them with you again.' },
        { page: 'cli-sdk', name: 'SDK and CLI', icon: 'code', line: 'Drive Happier from scripts, CI and your own code.' },
        { page: 'extensibility', name: 'Custom plugins', icon: 'blocks', line: 'Build your own agents, screens and tools on the same base.' },
        { page: 'your-home', name: 'Your Home', line: 'Your cards, your order, your sky, on every device.' },
        { page: 'little-things', line: 'Your own sky, a pet, twelve sounds and an agent that is percolating.' },
        { page: 'secrets', name: 'Secrets', line: 'Agents use a key without ever reading it.' },
        { page: 'self-hosting', name: 'Your own server', line: 'Host all of it yourself with one command.' },
        { to: '/security', name: 'Encryption', icon: 'lock', lead: true, line: 'End to end, and post-quantum ready.' },
    ] },
];

const PAGES = new Map(FEATURE_GROUPS.flatMap((group) => group.items.map((item) => [item.slug, item] as const)));

/** The verbs with every entry's name, icon and link settled from the catalog. */
export const FEATURE_TREE: TreeVerb[] = VERBS.map(({ items, ...verb }) => ({
    ...verb,
    items: items.map((entry) => {
        const page = entry.page === undefined ? undefined : PAGES.get(entry.page);
        const name = entry.name ?? page?.label;
        const icon = entry.icon ?? page?.icon;
        const href = entry.to ?? page?.href;
        if (!name || !icon || !href) throw new Error(`featureTree: "${entry.name ?? entry.page}" names no feature page`);
        return { name, icon, line: entry.line, href: entry.at ? `${href}#${entry.at}` : href, lead: entry.lead === true };
    }),
}));
