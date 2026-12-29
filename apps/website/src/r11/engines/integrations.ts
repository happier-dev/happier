/**
 * The /integrations directory: every roster on the site, grouped by what it is for. Names and marks come from their owners
 * (agentRoster.ts, machine-providers.js, model-providers.js, works-with.js); this file only orders them and says what an
 * agent, a model or a computer does. The group ids are anchors other pages link to (`/integrations#chat`).
 */
import { AGENT_ROSTER, agentHref } from '../agentRoster';
import { OWN_COMPUTERS, PROVIDERS as PLACES } from './machine-providers.js';
import { ALSO_MODELS, CUSTOM, PROVIDERS as MODEL_SOURCES, SUBSCRIPTIONS } from './model-providers.js';
import {
    ALERTS,
    ANY_ASSISTANT,
    ANY_SPEECH,
    ASSISTANTS,
    BACKUPS,
    BROWSERS,
    CHANNELS,
    CODE_HOSTS,
    CODE_TOOLS,
    DATABASES,
    DATA_SOURCES,
    DEPLOY_TARGETS,
    ERROR_SOURCES,
    HOME_HOSTS,
    HOME_MONITORING,
    MONITORING,
    NETWORK,
    PICTURES,
    SIGN_IN_PROVIDERS,
    SOCIAL,
    TERMINALS,
    TRACKERS,
    VAULTS,
    VOICES,
} from './works-with.js';

export type Integration = { id: string; name: string; mark?: string; icon?: string; does: string; href: string };
export type IntegrationGroup = { id: string; name: string; icon: string; say: string; more: { href: string; label: string }; items: Integration[] };

type Place = (typeof PLACES)[number];
const MACHINES = '/features/machines';
const PROVIDERS_PAGE = '/features/providers';

const MODEL_DOES: Record<string, string> = {
    frontier: 'Models with your own key',
    aggregator: 'Many models, one gateway',
    local: 'Models on your own computer',
};
const PLACE_DOES: Record<string, string> = {
    ssh: 'Any Linux computer you reach',
    coder: 'Your Coder workspaces',
    hetzner: 'Servers in your account',
    digitalocean: 'Servers in your account',
    devcontainer: 'A container on your computer',
    'docker-sandboxes': 'An isolated sandbox at home',
    lima: 'Linux machines on your Mac',
    lume: 'macOS machines on your Mac',
    cua: 'Desktops for computer use',
};
const places = (pred: (p: Place) => boolean): Integration[] =>
    PLACES.filter(pred).map((p: Place) => ({
        id: p.id,
        name: p.name,
        mark: p.mark,
        does: PLACE_DOES[p.id] ?? (p.where === 'local' ? 'An isolated sandbox at home' : 'A cloud computer per session'),
        href: MACHINES,
    }));

export const INTEGRATION_GROUPS: IntegrationGroup[] = [
    {
        id: 'agents',
        name: 'Coding agents',
        icon: 'agent',
        say: 'The agents that do the work, each in its own session.',
        more: { href: '/agents', label: 'Compare the agents' },
        items: AGENT_ROSTER.map((a) => ({ id: a.id, name: a.name, mark: a.mark, does: a.hint, href: agentHref(a) })),
    },
    {
        id: 'models',
        name: 'Models',
        icon: 'cube',
        say: 'Your subscriptions, your keys, a gateway or a model at home.',
        more: { href: PROVIDERS_PAGE, label: 'How models connect' },
        items: [
            ...SUBSCRIPTIONS.map((s) => ({ ...s, does: 'Your subscription, in other agents', href: PROVIDERS_PAGE })),
            ...MODEL_SOURCES.map((p) => ({ id: p.id, name: p.name, mark: p.mark, does: MODEL_DOES[p.kind], href: PROVIDERS_PAGE })),
            ...ALSO_MODELS.map((m) => ({ ...m, href: PROVIDERS_PAGE })),
            { ...CUSTOM, does: 'OpenAI or Anthropic compatible', href: PROVIDERS_PAGE },
        ],
    },
    {
        id: 'computers',
        name: 'Computers',
        icon: 'machines',
        say: 'Run agents on what you own, and steer them from what you carry.',
        more: { href: MACHINES, label: 'More on machines' },
        items: [
            ...OWN_COMPUTERS.map((c) => ({ ...c, does: 'Run agents and the app', href: MACHINES })),
            { id: 'ios', name: 'iPhone and iPad', mark: 'apple', does: 'Start, steer and approve', href: '/features/mobile' },
            { id: 'android', name: 'Android', mark: 'android', does: 'Start, steer and approve', href: '/features/mobile' },
            ...places((p) => p.where === 'server'),
        ],
    },
    {
        id: 'sandboxes',
        name: 'Sandboxes',
        icon: 'cloud',
        say: 'A separate place per session, at home or in the cloud.',
        more: { href: `${MACHINES}#picker`, label: 'Pick a place to run' },
        items: places((p) => p.where !== 'server'),
    },
    {
        id: 'chat',
        name: 'Chat and email',
        icon: 'chat',
        say: 'Work from the conversation you’re already in, and hear when something needs you.',
        more: { href: '/features/channels', label: 'More on Channels' },
        items: [...CHANNELS, ...ALERTS],
    },
    {
        id: 'code',
        name: 'Code and tasks',
        icon: 'branch',
        say: 'Turn an issue into a session, and a session into a pull request.',
        more: { href: '/features/issues', label: 'More on PRs and issues' },
        items: [...CODE_HOSTS, ...TRACKERS, ...CODE_TOOLS],
    },
    {
        id: 'deploys',
        name: 'Hosting',
        icon: 'rocket',
        say: 'Put it online, on your own server or a platform.',
        more: { href: '/features/deployments', label: 'More on deployments' },
        items: [...DEPLOY_TARGETS, ...HOME_HOSTS, ...NETWORK],
    },
    {
        id: 'data',
        name: 'Data',
        icon: 'database',
        say: 'Databases you deploy, browse, question and back up.',
        more: { href: '/features/databases', label: 'More on databases' },
        items: [...DATABASES, ...DATA_SOURCES, ...BACKUPS],
    },
    {
        id: 'assistants',
        name: 'Assistants',
        icon: 'inbox',
        say: 'Bring the one you already talk to. Any app that speaks MCP can see and steer your sessions.',
        more: { href: '/features/connect-your-assistant', label: 'Connect your assistant' },
        items: [...ASSISTANTS, ANY_ASSISTANT, { id: 'vscode', name: 'VS Code', mark: 'vscode', does: 'Reach sessions from your editor', href: '/features/cli-sdk' }],
    },
    {
        id: 'access',
        name: 'Sign-in and secrets',
        icon: 'key',
        say: 'Your company’s sign-in, and the vault your keys already live in.',
        more: { href: '/features/secrets', label: 'More on credentials and secrets' },
        items: [...SIGN_IN_PROVIDERS, ...VAULTS],
    },
    {
        id: 'monitoring',
        name: 'Monitoring',
        icon: 'pulse',
        say: 'What your app is doing, ready for an agent to look into.',
        more: { href: '/features/monitoring', label: 'More on monitoring' },
        items: [...ERROR_SOURCES, ...MONITORING, ...HOME_MONITORING],
    },
    {
        id: 'voices',
        name: 'Voice and speech',
        icon: 'voice',
        say: 'Talk to your agents with a cloud voice, or keep it on your device.',
        more: { href: '/features/voice', label: 'More on Voice' },
        items: [...VOICES, ANY_SPEECH],
    },
    {
        id: 'browsers',
        name: 'Browsers and tests',
        icon: 'browser',
        say: 'Where agents open, click and check what they built.',
        more: { href: '/features/browser', label: 'More on the browser' },
        items: BROWSERS,
    },
    {
        id: 'terminals',
        name: 'Terminals',
        icon: 'terminal',
        say: 'The agent’s own terminal keeps running where you like it.',
        more: { href: '/features/terminal', label: 'More on the terminal' },
        items: TERMINALS,
    },
    {
        id: 'pictures',
        name: 'Photos and GIFs',
        icon: 'capture',
        say: 'For a design, and for the answer that needs no words.',
        more: { href: '/features/design', label: 'More on Design' },
        items: PICTURES,
    },
    {
        id: 'social',
        name: 'Social networks',
        icon: 'target',
        say: 'Drafts from your releases, posted once you say yes.',
        more: { href: '/features/growth', label: 'More on Growth' },
        items: SOCIAL,
    },
];

/** Each name once: GitHub is a code host, a channel and a way to sign in. */
export const INTEGRATION_COUNT = new Set(INTEGRATION_GROUPS.flatMap((g) => g.items.map((i) => i.name))).size;
