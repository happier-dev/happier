/**
 * The kinds of thing the Happier Store adds, in the app's order: the Store page's filters and the header's Store
 * menu both read this list.
 *
 * Product truth: the Protocol's registry kinds (REGISTRY_KINDS_V1 in packages/protocol/src/registries/
 * registrySourcesV1.ts) plus the kinds the app's Store adds on top of them, software, providers and Bot templates
 * (apps/ui/sources/components/store/catalog/storeKinds.ts STORE_KIND_ORDER, then StoreDiscoverPages' bot kind).
 * storeKinds.test.ts checks the ids against the Protocol export. Labels and descriptions are the app's own English
 * strings (storeKindCopy.ts); `hint` is the website's short line for one-line menus (the header's Store menu).
 *
 * `action` and `facts` are the Store page's own: what "Add to Happier" asks, and the heading of a listing's facts.
 * Where a kind's listings come from is the export manifest's (public/r11/data/store/index.json `sources`).
 * `inApp` is the empty state's line for a kind the public snapshot does not list yet, saying where the app finds them.
 */

export type StoreKind = {
  id: string;
  /** Plural label (app title). */
  label: string;
  /** Singular word (app kindWord). */
  one: string;
  /** The app's one-line description. */
  desc: string;
  /** A few words for one-line menus. */
  hint: string;
  /** engines/doticon.js icon key. */
  icon: string;
  action?: string;
  facts?: string;
  inApp?: string;
};

export const STORE_KINDS: ReadonlyArray<StoreKind> = [
  {
    id: 'app',
    label: 'Apps',
    one: 'App',
    hint: 'Deploy to your Machines or a platform',
    icon: 'rocket',
    desc: 'Apps you can deploy to your Machines or a platform.',
    action:
      'Happier asks which Machine to deploy it on and shows every service it will start.',
    facts: 'What it deploys',
  },
  {
    id: 'theme',
    label: 'Themes',
    one: 'Theme',
    hint: 'New looks for Happier',
    icon: 'palette',
    desc: 'Looks for Happier from the Happier catalog, Open VSX and your plugins. Try one before you install it.',
    inApp:
      'Themes come from the Happier catalog, Open VSX and your plugins. In the app you try one on before you install it.',
  },
  {
    id: 'pet',
    label: 'Pets',
    one: 'Pet',
    hint: 'Companions and Bot faces',
    icon: 'heart',
    desc: 'Companions and Bot faces for your sessions. Add one to your pets, or create your own.',
    inApp:
      'Built-in pets ship with Happier, so they are always in your pets. More come from pet catalogs in the Store, or describe one and Codex draws it in a new Session.',
  },
  {
    id: 'software',
    label: 'Software',
    one: 'Software',
    hint: 'Programs for your Machines',
    icon: 'devices',
    desc: 'Programs Happier installs on your Machines. You see every change first, on one Machine or several.',
    action:
      'Happier asks which Machine to install it on and shows each step before it starts.',
    facts: 'What it installs',
  },
  {
    id: 'designSystem',
    label: 'Design systems',
    one: 'Design system',
    hint: 'DESIGN.md systems for Happier Design',
    icon: 'markdown',
    desc: 'Browse design systems from your registries.',
    inApp:
      'Design systems come from DESIGN.md catalogs such as Open Design and Awesome Design MD, or any you add. Pick one and Happier Design reads its colors, type and spacing for your project.',
  },
  {
    id: 'starter',
    label: 'Starters',
    one: 'Starter',
    hint: 'Start from a repository template',
    icon: 'folder',
    desc: 'Start a project from a maintained repository template.',
    inApp:
      'Starters come from the catalogs your account adds. Pick one and Happier starts a project from its repository template.',
  },
  {
    id: 'browserExtension',
    label: 'Browser extensions',
    one: 'Browser extension',
    hint: 'For your managed browser profiles',
    icon: 'browser',
    desc: 'Extensions for your managed browser profiles.',
    inApp:
      'Choose a Machine and the app browses the Chrome Web Store for it, then adds the extension to your managed browser profiles.',
  },
  {
    id: 'mcpServer',
    label: 'MCP servers',
    one: 'MCP server',
    hint: 'Trackers, databases, browsers & docs',
    icon: 'server',
    desc: 'Tools and data your agents can reach: trackers, databases, browsers and docs.',
    action:
      'Happier asks which Agents get it. A hosted server asks you to sign in the first time it is used.',
    facts: 'What it reaches',
  },
  {
    id: 'skill',
    label: 'Skills',
    one: 'Skill',
    hint: 'Instructions your agents load',
    icon: 'bookmark',
    desc: 'Instructions and scripts your agents load when a task calls for them.',
    action:
      'Happier shows the files it adds and lets you choose which Sessions see it.',
    facts: 'What it adds',
  },
  {
    id: 'agent',
    label: 'Agents',
    one: 'Agent',
    hint: 'Coding agents for your Machines',
    icon: 'agent',
    desc: 'Coding agents Happier can run on your Machines, built in or from a registry.',
    action: 'Happier asks which Machine to install it on before anything runs.',
    facts: 'What it runs',
  },
  {
    id: 'provider',
    label: 'Providers',
    one: 'Provider',
    hint: 'Where your models come from',
    icon: 'cube',
    desc: 'Where your agents’ models come from, hosted or on your own Machines.',
    action:
      'Happier asks for its key or address, then offers it to the Agents that accept it.',
    facts: 'What it connects',
  },
  {
    id: 'plugin',
    label: 'Plugins',
    one: 'Plugin',
    hint: 'Pages, sources and Actions',
    icon: 'apps',
    desc: 'New pages, sources and Actions for Happier. Plugins run as trusted code on the Machine you choose.',
    facts: 'What it adds',
  },
  {
    id: 'bot',
    label: 'Bots',
    one: 'Bot template',
    hint: 'Start a Bot from a template',
    icon: 'bot',
    desc: 'Start your own Bot from a template. Its memory, sign-ins and Machine stay yours.',
    inApp:
      'Bot templates are published as plugins, and Happier ships a few of its own. Each one starts a Bot of your own.',
  },
  {
    id: 'botTemplate',
    label: 'Bot templates',
    one: 'Bot template',
    hint: 'Reusable Bot definitions',
    icon: 'bot',
    desc: 'Reusable Bot definitions you can adopt into your own workspace.',
  },
  {
    id: 'prompt',
    label: 'Prompts',
    one: 'Prompt',
    hint: 'Reusable instructions and briefs',
    icon: 'markdown',
    desc: 'Reusable prompt documents you can copy and adapt.',
  },
  {
    id: 'promptBundle',
    label: 'Prompt bundles',
    one: 'Prompt bundle',
    hint: 'Collections of linked prompts',
    icon: 'folder',
    desc: 'Collections of prompts packaged together for reuse.',
  },
  {
    id: 'role',
    label: 'Roles',
    one: 'Role',
    hint: 'Agent roles and specialties',
    icon: 'agent',
    desc: 'Reusable agent roles you can assign across sessions and workflows.',
  },
  {
    id: 'launchProfile',
    label: 'Launch profiles',
    one: 'Launch profile',
    hint: 'Saved session launch configurations',
    icon: 'rocket',
    desc: 'Reusable session launch configurations without local secrets.',
  },
  {
    id: 'board',
    label: 'Boards',
    one: 'Board',
    hint: 'Structured work board layouts',
    icon: 'palette',
    desc: 'Reusable work board structures for organizing tasks and runs.',
  },
  {
    id: 'widget',
    label: 'Widgets',
    one: 'Widget',
    hint: 'Custom dashboard widgets',
    icon: 'apps',
    desc: 'Reusable widget definitions you can add to your workspace.',
  },
  {
    id: 'approvalProfile',
    label: 'Approval profiles',
    one: 'Approval profile',
    hint: 'Scoped action approval rules',
    icon: 'bookmark',
    desc: 'Reusable action approval profiles you review before applying.',
  },
  {
    id: 'projectSetup',
    label: 'Project setups',
    one: 'Project setup',
    hint: 'Reusable project setup templates',
    icon: 'folder',
    desc: 'Reusable project setup templates for onboarding repositories.',
  },
];

/** A kind's short line for one-line menus. */
export function storeKindHint(kind: Pick<StoreKind, 'hint'>): string {
  return kind.hint;
}

/** Fragment shared by Store links, the filter control, and hash routing. */
export function storeKindAnchor(id: string): string {
  return `kind-${id}`;
}

export function storeKindHref(id: string): string {
  return `/store#${storeKindAnchor(id)}`;
}
