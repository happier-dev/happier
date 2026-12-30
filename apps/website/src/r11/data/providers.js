// Round 11 · Model Providers & Routing v1. Copy: the locked Neon Copy Sheet r11/copy/providers.md, verbatim.
// Accuracy: r11/briefs/providers-complete-inventory.md. Zero Gemini CLI (always Antigravity), zero Without/With strips,
// zero span:6 screenshot grids, zero leeroy PII, zero token resale claims.
import { PROVIDER_WALL_GROUPS, PROVIDER_COUNT, SUBSCRIPTION_COUNT } from '../engines/model-providers.js';
import { row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as bill from '../scenes/providers/bill.js';
import * as hide from '../scenes/providers/hide.js';
import * as jukebox from '../scenes/providers/jukebox.js';
import * as picker from '../scenes/providers/picker.js';
import * as pumps from '../scenes/providers/pumps.js';
import * as straws from '../scenes/providers/straws.js';

// Verified 2x lab assets already in r11/assets/lab/
const PROV_HOME = { lab: 'providers/crProv-home', size: [2880, 2600] };
// Focused crops of the same captures: the list and pane the text talks about, not the whole settings window.
const PROV_HOME_FOCUS = { ...PROV_HOME, crop: [593, 0, 2287, 1400] };
const PROV_ADD = { ...PROV_HOME, crop: [1300, 1530, 1480, 830] };
const CONNECT_PROV = { lab: 'providers/crConnect-provider-ok', size: [2880, 1880], crop: [1300, 280, 1400, 980] };
const MG_GW = { lab: 'providers/gateway', size: [2880, 2200], crop: [1340, 50, 1380, 1050] };
const SECRET_DETAIL = { lab: 'secrets/secret-detail-ok', size: [2880, 3000] };

// Round 11's own 2x WebP exports in r11/media/providers/
const ACCOUNT_VIEW = { r11: 'providers/account', size: [2880, 1880] };

/* Vercel account after Sign in with Vercel (.project/plans/2026-11-18-vercel-signin F1/F2/F5/F6): one account, the
   granted team, an optional project for Sandboxes, Reconnect, and the Gateway balance. Sample team and figures. */
const VERCEL_SHEET = `<div class="aui pv-sheet"><div class="aui-body">
  <div class="pv-sheet__head"><span class="pv-sheet__id"><b>Vercel</b><small>Signed in with Vercel · Acme Team · Pro</small></span>${auiBtn('Reconnect')}</div>
  ${auiGroup({
    title: 'Where it connects',
    rows: [
      auiRow({ title: 'Team', sub: 'The team you granted when you signed in', meta: 'Acme Team', chev: true }),
      auiRow({ title: 'Project for Sandboxes', sub: 'Optional. Sandboxes start in it', meta: 'storefront', chev: true }),
    ],
  })}
  ${auiGroup({
    title: 'Used for',
    rows: [
      auiRow({ g: 'm:vercel', title: 'AI Gateway', sub: 'Claude Code, Codex and OpenCode models', meta: '$41.80 left', chev: true }),
      auiRow({ g: 'globe', title: 'Deployments', sub: 'storefront · Production' }),
      auiRow({ g: 'monitor', title: 'Sandboxes', sub: 'Cloud machines for sessions' }),
    ],
  })}
</div></div>`;

/* Codex pool detail (Settings → Connected services → Pools) with sample accounts. */
const meter = (v, tone = '') => `<span class="pv-meter${tone ? ` pv-meter--${tone}` : ''}" aria-hidden="true"><i style="width:${v}%"></i></span>`;
const POOL_SHEET = `<div class="aui pv-sheet"><div class="aui-body">
  <div class="pv-sheet__head"><span class="pv-sheet__id"><b>Codex pool</b><small>Codex moves to a fresh account before one runs out.</small><small>ChatGPT · 3 accounts · Shared with Acme Devs</small></span>${auiBtn('Switch now')}</div>
  ${auiGroup({
    title: 'Accounts',
    desc: 'In order. Drag to change who goes first.',
    rows: [
      auiRow({ title: 'Work', sub: 'sam@acme.dev', right: `<span class="pv-acct"><span class="aui-pill aui-pill--ok"><i></i>Active</span><span class="pv-acct__q">${meter(91, 'live')}<small>5 h · 91%</small></span></span>` }),
      auiRow({ title: 'Personal', sub: 'sam.rivera@hey.com', right: `<span class="pv-acct"><span class="pv-acct__q">${meter(33)}<small>5 h · 33%</small></span></span>` }),
      auiRow({ title: 'Northwind client', sub: 'Signed out 21 Oct · skipped', right: `<span class="pv-acct"><small class="pv-acct__warn">Sign in</small></span>` }),
    ],
  })}
  ${auiGroup({
    title: 'Behavior',
    rows: [
      auiRow({ title: 'Switch to', sub: 'Which account Codex moves to next', meta: 'The one with most left', chev: true }),
      auiRow({ title: 'Switch before it runs out', sub: 'Moves on when an account has 15% left', right: auiToggle(true) }),
    ],
  })}
  ${auiGroup({
    title: 'Used by',
    rows: [
      auiRow({ g: 'm:codex', title: 'Agents', sub: 'Codex uses this pool by default' }),
      auiRow({ g: 'steer', title: 'Main gateway', sub: 'Lets OpenCode use this pool', chev: true }),
    ],
  })}
</div></div>`;
export default {
  docs: 'https://docs.happier.dev/models/providers',
  look: 'scenes',
  styles: ['scenes', 'shared-access'],

  hero: {
    layout: 'center',
    title: 'All your models.<br>Ready for every agent.',
    lede: 'Your plans, API keys, gateways and local models, set up once. Choose a model and where it runs, in the agent you already use.',
    scene: pumps.html,
    mount: pumps.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'provider-wall',
      aria: 'Every model source Happier connects',
      groups: PROVIDER_WALL_GROUPS,
    },

    {
      type: 'custom',
      id: 'runs-through',
      title: 'Who pays?<br>It’s on the bill.',
      lede: 'Every session says which account pays. Switch in the middle of it, and the next round goes to somebody else.',
      html: `${bill.html}${facts([
        ['Your own login stays shut', 'If a source fails, the session stops and says why. It never quietly falls back to billing your own login.'],
        ['The next one takes over', 'When an account in a pool runs low, the next turn moves to another account without restarting.'],
        ['One Vercel sign-in', 'Use it for compatible agents. Attached Happier Sessions can inherit the Acme route unless you choose another; built-in workers follow their agent’s rules.'],
        ['Local stays local', 'A local server is found automatically and confirmed once for that machine. If mac-studio sleeps, the session stops instead of switching to a paid API.'],
      ])}`,
      mount: bill.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'one-for-all',
      title: 'One account pays.<br>Everybody&nbsp;picks.',
      lede: 'Put the whole team on one Vercel AI Gateway or OpenRouter key, or on a plan. They choose the model, you see who chose what, and the key stays with&nbsp;you.',
      html: `${jukebox.html}${facts([
        ['No key to pass around', 'The computer that holds the key sends the requests. Your teammates find its models in their own picker, with your name beside them.'],
        ['You say what is on it', 'Allow every model or a few, up to the effort you want. Give one group the big ones and everybody the fast ones.'],
        ['A limit for each of them', 'Requests, tokens or cost, by day, week or month. At the limit their next request waits, and yours don’t.'],
        ['A plan works, too', 'If its provider allows sharing it. Some sign-ins only work for the person they belong to, and the app says so. <a href="/features/shared-access">Everything about shared access</a>'],
      ])}`,
      mount: jukebox.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'picker',
      title: 'Your favorites,<br>one key away.',
      lede: 'Agent models and provider models stand in one picker, each with its source. Save a model, a source and an effort together, and one key brings them back.',
      html: `${picker.html}${facts([
        ['Big catalogs stay folded', 'You see your favorites and your agent’s own models first. Open a source only when you want all of it.'],
        ['Also by name', 'Press <kbd>⌘1–9</kbd> in the picker, or type a model in the command palette.'],
        ['Mid-session, too', 'What you pick applies from your next message, and the chip under it says where that runs through.'],
      ])}`,
      mount: picker.mount,
    },

    {
      type: 'custom',
      id: 'managed-gateway',
      title: 'One plan.<br>A straw for every agent.',
      lede: 'Bring your ChatGPT or Claude account to a compatible agent. A subscription gateway lets OpenCode, Pi and others drink from the plan you already pay for.',
      html: `${straws.html}${facts([
        ['It speaks their language', 'The gateway speaks each agent’s API for it. Pick the agent, and Happier matches it to an API it speaks and the models that work through it.'],
        ['One account or a whole pool', 'Add ChatGPT, Claude, Muse, Antigravity, Kimi Code, xAI or Gemini accounts, and test whether each works with your agent.'],
        ['The glass stays yours', 'Guest sessions get short-lived access, never your sign-in tokens.'],
        ['Nothing to keep running', 'It starts only when a session needs it, on that session’s machine or on one machine you choose.'],
      ])}`,
      mount: straws.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Gateways and account pools in the app',
      items: [
        {
          id: 'gateway-in-the-app',
          flip: true,
          title: 'Which agent uses which account',
          text: 'One screen shows the accounts that answer and the agents that use them. Link an account or a whole pool, press Test, and switch it on.',
          pic: {
            ...MG_GW,
            alt: 'Main gateway in Credentials: Claude and ChatGPT accounts answer requests, OpenCode and Pi use it.',
          },
        },
        {
          id: 'account-pools',
          flip: false,
          title: 'Switch before the limit, pick up when it resets',
          text: 'Put accounts from one vendor in a pool and choose which goes next: <a class="ed-inline-link" href="/features/usage-limits#soonest-first">the one whose window resets soonest</a>, the one with most left, a fixed order, or your pick. A new pool switches by itself at 15% quota left, and you can change that. If every account is out, sessions set to wait can continue when a known limit resets. <a class="ed-inline-link" href="/features/usage-limits">How usage limits work →</a>',
          points: [
            'Codex and Claude switch mid-turn without restarting; Antigravity switches between turns',
            'Busy provider servers are retried for you, at the pace the provider asks',
            'Quota left shows in the composer and the model picker',
            'Include a Connected Account shared with you in a pool. Anyone you share the pool with needs their own access to the borrowed account.',
            '<a class="ed-inline-link" href="https://docs.happier.dev/accounts/connected-services#multi-provider-pools-in-03-development">Multi-provider pools</a> can move a session to a mapped model when a provider runs out of quota',
          ],
          pic: { html: POOL_SHEET, ar: 0.9, w: 540, alt: 'Codex pool: three accounts in order with quota bars, the first active, and Switch before it runs out turned on.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'local-models',
      title: 'Local models?<br>Found them all.',
      lede: 'Ollama and LM Studio show up on their own, from any of your machines. No address to type, no config file.',
      html: `${hide.html}${facts([
        ['You see what each can do', 'Happier tells you which models can call tools or think, and leaves out embedding-only models.'],
        ['Load them from your phone', 'Check and load LM Studio models from anywhere, and unload one specific instance in the Models view.'],
        ['Confirmed once per machine', 'A local server is never reached from another machine, and cloud metadata addresses are always blocked.'],
        ['Start Ollama from the app', 'Also on a remote dev box, without opening a terminal there.'],
      ])}`,
      mount: hide.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'provider-tabs',
      title: 'For you alone,<br>or for your team',
      railLabel: 'Gateways, Connected Accounts, and Team Credentials',
      items: [
        {
          id: 'gateways',
          label: 'AI gateways',
          icon: 'cloud',
          title: 'One sign-in for Vercel',
          text: 'Sign in with Vercel, pick the team you granted and, if you like, a project. That one account then serves AI Gateway models, deployments and sandboxes, and shows your credit balance. It asks you to reconnect only when Vercel needs new permissions, and an API key still works too.',
          points: [
            '<b>Cloudflare, private by default</b>. AI Gateway connects with request logging and caching switched off until you turn them on. Browse Cloudflare account Chat models, set your preferred upstream providers or use Auto Router in OpenCode with model and provider filters.',
            '<b>OpenRouter, in batches</b>. On a direct connection, submit asynchronous batches, check their status, and read the results.',
            '<b>Kilo through OpenRouter</b>, with separate Saved Secrets.',
          ],
          pic: { html: VERCEL_SHEET, ar: 1.05, w: 520, alt: 'Vercel account signed in for Acme Team: team and Sandboxes project, used for AI Gateway with $41.80 left, deployments and sandboxes, and a Reconnect button.' },
        },
        {
          id: 'accounts',
          label: 'Agent sign-in',
          icon: 'agent',
          title: 'Bring the login you have',
          text: 'Sign in the way each vendor allows: through the browser, a device code, a setup token or an API key, or import the sign-in your CLI already has. Claude, Codex, Antigravity and Muse keep each account’s sign-in separate, and can share session history and project instructions between accounts when you want.',
          pic: {
            ...ACCOUNT_VIEW,
            crop: [1330, 236, 1360, 740],
            alt: 'A connected ChatGPT account: its 5-hour and weekly limits, its plan, and the agents and the pool that use it.',
          },
        },
        {
          id: 'teams',
          label: 'Team sharing',
          icon: 'team',
          title: 'Share the access, keep the key',
          text: 'Share an account, pool, provider or saved secret with a team or group. With Through Happier, a provider credential stays on the machine making the request. Choose the models and effort levels allowed and set daily, weekly or monthly limits, or issue a scoped key so your own OpenAI- or Anthropic-compatible tools outside Happier can use it. <a class="ed-inline-link" href="/features/teams">Explore Teams &amp; Sharing →</a>',
          pic: {
            ...SECRET_DETAIL,
            crop: [1330, 460, 1360, 810],
            alt: 'What uses a shared secret, and who it is shared with: a Team of 6 people and one teammate.',
          },
        },
        {
          id: 'secrets',
          label: 'Keys and balances',
          icon: 'key',
          title: 'Live balances, encrypted keys',
          text: 'Check OpenRouter, Vercel, DeepSeek and Moonshot balances, and see when your OpenCode Go allowances reset. Keys stay end-to-end encrypted in Happier or in 1Password, and are never written into your agents’ own config files. <a class="ed-inline-link" href="/features/secrets">Explore Credentials &amp; Secrets →</a>',
          pic: {
            ...SECRET_DETAIL,
            crop: [1330, 60, 1360, 760],
            alt: 'A saved, end-to-end encrypted token: its hidden value, and the deploy and the profile that use it.',
          },
        },
      ],
    },

    {
      type: 'extras',
      id: 'gets',
      title: 'Set up once. No more keys in six config files.',
      items: [
        { icon: 'cube', href: '#provider-wall', title: `${PROVIDER_COUNT} providers built in, plus your own`, text: 'Set up OpenRouter, Vercel or Cloudflare AI Gateway, DeepSeek, MiniMax, Z.AI or any OpenAI- or Anthropic-compatible endpoint once.' },
        { icon: 'target', href: '#runs-through', title: 'One model picker that shows who pays', text: 'Agent and provider models side by side, each labelled with where it runs through. Switch source mid-session and pin favorites to <kbd>⌘1–9</kbd>.' },
        { icon: 'workflow', href: '#managed-gateway', title: 'Your ChatGPT or Claude plan, in other agents', text: 'Lend ChatGPT, Claude, Muse, Antigravity, Kimi Code, xAI or Gemini accounts to OpenCode, Pi and other agents through one gateway.' },
        { icon: 'machines', href: '#local-models', title: 'Local models, found for you', text: 'Ollama and LM Studio on any of your machines show up on their own.' },
        { icon: 'gauge', href: '#account-pools', title: 'Work keeps going before a limit hits', text: 'Pool accounts from one vendor. Codex and Claude sessions can move to a fresh account mid-turn. Sessions set to wait can continue when a known limit resets.' },
        { icon: 'team', href: '#provider-tabs', title: 'Share access, keep the keys', text: 'Share accounts or providers with your team under spend limits, or let your other tools use them with one scoped key.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'The small things, on desktop, phone and CLI',
      items: [
        {
          icon: 'phone',
          title: 'Set up from your phone',
          text: 'Add providers, link keys and add models from your phone, even while every machine is asleep.',
        },
        {
          icon: 'check',
          title: 'Know what works with what',
          text: 'Every agent and provider pair is marked as working, experimental or not supported, and a pair that can’t work isn’t offered.',
        },
        {
          icon: 'apps',
          title: 'Multiple connections per vendor',
          text: 'Keep work, personal and client OpenRouter connections, or MiniMax Global and China, side by side.',
        },
        {
          icon: 'cloud',
          href: '/features/machines#handoff',
          title: 'Hand off a session, keep its account',
          text: 'Move a session to another machine and the account it was using is set up there for you.',
        },
        {
          icon: 'gauge',
          href: '/features/usage-limits',
          title: 'See what you spend and what your plan is worth',
          text: 'Track exact spend, override model prices, and compare subscription value against API-equivalent cost.',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'Script it from the CLI and SDK',
          text: 'Connect accounts, pick a provider for a session and read usage from your own scripts.',
        },
        {
          icon: 'sessions',
          href: '/features/sessions',
          title: 'Pick the source per session',
          text: 'Choose the model source and reasoning effort for each session, and see which one is active as you work.',
        },
        {
          icon: 'voice',
          href: '/features/voice',
          title: 'Voice providers too',
          text: 'Connect OpenAI, OpenAI-compatible, ElevenLabs, Google, and xAI voice engines through the same secret model.',
        },
        { icon: 'key', href: '/features/secrets#connected', title: 'Every account in one encrypted place', text: 'Keep every subscription and key together, and use each of them in every compatible agent.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'What a security review asks',
      rows: [
        {
          title: 'How an agent reaches a model',
          claim: 'Each agent talks to its provider in the API it already speaks. Translation happens inside a subscription gateway you set up, nowhere else.',
          body: 'Providers that speak the agent’s API (OpenAI Chat, OpenAI Responses, Anthropic, Ollama) connect directly, with nothing in between.',
          specs: [
            ['Providers', `${PROVIDER_COUNT} built in, plus any compatible endpoint`],
            ['Gateway', `${SUBSCRIPTION_COUNT} subscription families`],
            ['Binding', 'Each agent uses exactly the connection you choose'],
            ['Fallback', 'Never falls back to your own login'],
          ],
          pic: {
            ...MG_GW,
            alt: 'Main gateway: which accounts answer and which agents use it.',
          },
          cap: 'A gateway lists the accounts that answer and the agents that use it.',
        },
        {
          title: 'Where your keys are opened',
          claim: 'On an end-to-end encrypted account, saved keys are opened on authorized devices.',
          body: 'If a team turns on access for tools outside Happier, that one path is encrypted in transit rather than end to end, and the app says so.',
          specs: [
            ['Network', 'Cloud metadata addresses always blocked'],
            ['Local servers', 'Confirmed once per machine'],
            ['Gateway', 'Uses the machine and access you choose'],
            ['Billing', 'No markup, no resale'],
          ],
          pic: {
            ...CONNECT_PROV,
            alt: 'Choosing a saved DeepSeek key for the DeepSeek provider instead of pasting it again.',
          },
          cap: 'Add a key once, then pick it wherever a provider needs one.',
        },
        {
          title: 'Bedrock, Vertex AI and Azure',
          claim: 'Not in the built-in provider list. Reach them through presets or a custom endpoint.',
          body: 'Azure OpenAI and Gemini on Vertex AI come as presets, and Claude Code keeps its own Bedrock, Vertex and Foundry support. Fireworks, Groq, Together, Mistral, Perplexity, vLLM and llama.cpp connect as a custom provider or through a gateway.',
          specs: [
            ['Custom APIs', 'Any OpenAI- or Anthropic-compatible address, with your headers'],
            ['Presets', 'Azure OpenAI, Gemini on Vertex AI'],
            ['Claude Code', 'Its own Bedrock, Vertex and Foundry settings'],
          ],
          pic: {
            ...PROV_ADD,
            alt: 'Add a provider list with an All providers option.',
          },
          cap: 'Built-in providers, plus any compatible endpoint you add.',
        },
        {
          title: 'From the CLI and as Actions',
          claim: 'Every provider task can be scripted.',
          body: 'Adding a provider, linking a key, adding a model, testing a connection and managing LM Studio model instances all run as Actions your agents can call.',
          specs: [
            ['Add &amp; bind', '<code>happier providers add --custom</code> · <code>happier providers bind-secret</code>'],
            ['Probe &amp; load', '<code>happier providers probe</code> · <code>happier providers load-model</code>'],
            ['Accounts', '<code>happier connect --import --device --token</code>'],
          ],
          pic: {
            ...PROV_HOME_FOCUS,
            alt: 'Providers screen: every row here can also be set from the CLI.',
          },
          cap: 'Everything on this screen can also be done from the CLI.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about billing, gateways, local models and security',
      items: [
        [
          'Does Happier resell tokens or add any markup?',
          'No. Your agents call your own subscriptions, API keys, gateways or local model servers directly, and you pay your providers their normal rates with nothing added.',
        ],
        [
          'What is the difference between a Provider, a Connected Account, a Pool, and a subscription gateway?',
          'A provider is an API or local model source, like OpenRouter, Vercel AI Gateway or Ollama. A connected account is a vendor sign-in or subscription, like ChatGPT, Claude or Antigravity. A pool groups accounts from one vendor so work moves between them, and a gateway lends those accounts to other agents.',
        ],
        [
          'Can I use my ChatGPT or Claude subscription inside another agent like OpenCode or Pi?',
          'Yes, through a subscription gateway. It speaks each agent’s API for it, starts when a session needs it on that machine or one you choose, and never hands your sign-in tokens to the session.',
        ],
        [
          'Can Claude Code and Codex use the same OpenRouter connection?',
          'Both agents can use compatible OpenRouter models with the same saved connection key. You can connect OpenRouter with a sign-in in your browser, without copying a key. Or paste one to use with a managed gateway. Pick your agent, then choose its OpenRouter model in the session picker.',
        ],
        [
          'What happens if a provider, local server, or team broker goes offline mid-session?',
          'Happier never quietly switches to billing your own login. The session stops and tells you why, such as a deleted connection or a team source that is offline, so you can fix it or pick another source.',
        ],
        [
          'How do I connect AWS Bedrock, Vertex AI, Groq, Fireworks, or a local vLLM server?',
          'Groq, Fireworks, Together, Mistral, Perplexity, vLLM, llama.cpp and LiteLLM connect as a custom provider (local servers are confirmed once per machine) or through OpenRouter, Vercel or Cloudflare AI Gateway. Azure OpenAI and Vertex AI come as presets, and Claude Code keeps its own Bedrock, Vertex and Foundry support.',
        ],
        [
          'Can I run completely local models with Ollama or LM Studio?',
          'Yes. Happier auto-discovers running Ollama and LM Studio servers on your connected Machines, detects tool-calling and thinking support, shows loaded versus unloaded weights on LM Studio, and lets you load models or cancel a pending load from your phone. Use the instance’s menu in Models to unload it, or run the Unload Action.',
        ],
        [
          'Are my API keys and prompts end-to-end encrypted?',
          'End-to-end encryption protects your saved keys and session content. When you share a provider credential through Happier, it stays on the machine making the provider request. Access for external team tools uses encryption in transit.',
        ],
        [
          'Does Happier support per-request cost tracking across all providers?',
          'The exact cost per request is recorded for OpenRouter when it runs through a team share. Everywhere else Happier estimates the API price from token counts and an up-to-date price list you can override, and shows vendor balances separately.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep your agents. Route every model.',
    text: 'Set up your providers, local servers and subscription pools once, and every compatible agent can use them. You always see who pays, and nothing is added to the price.',
    gaTitle: 'Keep your agents. Route every model.',
    gaText: 'Set up your providers, local servers and subscription pools once, and every compatible agent can use them. You always see who pays, and nothing is added to the price.',
  },
};
