// Round 11 · Model Providers & Routing v1. Copy: the locked Neon Copy Sheet r11/copy/providers.md, verbatim.
// Accuracy: r11/briefs/providers-complete-inventory.md. Zero Gemini CLI (always Antigravity), zero Without/With strips,
// zero span:6 screenshot grids, zero leeroy PII, zero token resale claims.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { PROVIDER_WALL_GROUPS, PROVIDER_COUNT, SUBSCRIPTION_COUNT } from '../engines/model-providers.js';
import { head as auiHead, you as auiYou, say as auiSay, composer as auiComposer, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn } from '../engines/aui.js';

// Verified 2x lab assets already in r11/assets/lab/
const PROV_HOME = { lab: 'providers/crProv-home', size: [2880, 2600] };
// Focused crops of the same captures: the list and pane the text talks about, not the whole settings window.
const PROV_HOME_FOCUS = { ...PROV_HOME, crop: [593, 0, 2287, 1400] };
const PROV_LOCAL = { ...PROV_HOME, crop: [1300, 230, 1480, 980] };
const PROV_ADD = { ...PROV_HOME, crop: [1300, 1530, 1480, 830] };
const CONNECT_PROV = { lab: 'providers/crConnect-provider', size: [2880, 1880], crop: [1300, 280, 1400, 980] };
const MG_GW = { lab: 'providers/mgGw-fold', size: [2880, 2200], crop: [1340, 50, 1380, 1050] };
const SECRET_DETAIL = { lab: 'secrets/secret-detail', size: [2880, 3000] };

// Round 11's own 2x WebP exports in r11/media/providers/
const ACCOUNT_VIEW = { r11: 'providers/s2svc-account', size: [2880, 1880] };
const PICKER_VIEW = { r11: 'providers/rpicker-MP1', size: [1440, 940], crop: [455, 24, 784, 900] };
const TEAMS_PROV = { r11: 'providers/crProv-teams', size: [2880, 2600] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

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
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── 3. Interactive Bespoke Block (#runs-through — Runs Through, Effort & Child Inheritance) ─────────────────────────── */
const ROUTE_SCENARIOS = [
  {
    id: 'pool',
    label: 'ChatGPT pool',
    mark: 'codex',
    agentMark: 'codex',
    agent: 'Codex',
    model: 'gpt-6',
    session: 'Pairing retry loop',
    project: 'happier · main',
    ask: 'Tighten the pairing retry loop and add a test for the timeout path.',
    reply: 'Reading the pairing client and its tests first, then I will add the timeout case.',
    routeShort: 'ChatGPT · Work pool',
    machine: 'MacBook Pro',
    chip: 'Codex · gpt-6 · Reasoning High · Runs through ChatGPT Work pool · 5h 62% left',
    details: 'Subagents, plans and reviews started from this session use the same pool. When an account runs low, the next turn moves to another account in the pool without restarting.',
    routeSource: 'ChatGPT Work pool',
    routeMeter: '5h 62% left · Expiring first',
    effort: 'Reasoning High',
    inheritance: 'Subagents, plans and reviews use the same pool',
    fallback: 'Moves to another pool account, or waits for the reset',
    statusTone: 'live',
  },
  {
    id: 'vercel',
    label: 'Vercel AI Gateway',
    mark: 'vercel',
    agentMark: 'claude',
    agent: 'Claude Code',
    model: 'Sonnet 5.5',
    session: 'Plans table copy',
    project: 'website',
    ask: 'Rewrite the plans table so the yearly price reads first.',
    reply: 'Drafting two versions of the table. The first leads with the yearly price per month.',
    routeShort: 'Vercel AI Gateway · Acme Team',
    machine: 'MacBook Pro',
    chip: 'Claude Code · Runs through Vercel AI Gateway (Acme Team) · $41.80 credits',
    details: 'One Vercel sign-in serves Claude Code, Codex and OpenCode, scoped to your team, with your live credit balance. Pick a different source and it applies from the next turn.',
    routeSource: 'Vercel AI Gateway (Acme Team)',
    routeMeter: '$41.80 credits left',
    effort: 'Reasoning Standard',
    inheritance: 'Subagents use the Acme Team gateway too',
    fallback: 'Stops and tells you why if the gateway is down',
    statusTone: 'live',
  },
  {
    id: 'ollama',
    label: 'Ollama on mac-studio',
    mark: 'opencode',
    agentMark: 'opencode',
    agent: 'OpenCode',
    model: 'qwen2.5-coder',
    session: 'Offline docs search',
    project: 'docs',
    ask: 'Index the docs folder and answer from it. No network.',
    reply: 'Indexed 214 pages on mac-studio. Ask away.',
    routeShort: 'Ollama · mac-studio',
    machine: 'mac-studio',
    chip: 'OpenCode · qwen2.5-coder · Runs through Ollama on mac-studio · $0',
    details: 'Found automatically on mac-studio, with tool calling and thinking detected. The local server is confirmed once for that machine, and if mac-studio sleeps the session stops and says so instead of switching to a paid API.',
    routeSource: 'Local Ollama on mac-studio',
    routeMeter: '$0 · confirmed for this machine',
    effort: 'Thinking and tool calling detected',
    inheritance: 'Stays on mac-studio, never another machine',
    fallback: 'Stops and tells you why if mac-studio sleeps',
    statusTone: 'local',
  },
];

const runsThroughHTML = () => {
  const tabs = ROUTE_SCENARIOS.map((sc, i) => `
    <li role="presentation">
      <button type="button" class="rt-tab" role="tab" id="rt-tab-${sc.id}" aria-controls="rt-panel-${sc.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-rt-tab="${i}">
        ${dotMark(sc.mark, 18)}
        <span>${esc(sc.label)}</span>
      </button>
    </li>`).join('');

  const panels = ROUTE_SCENARIOS.map((sc, i) => `
    <div class="rt-panel" role="tabpanel" id="rt-panel-${sc.id}" aria-labelledby="rt-tab-${sc.id}" data-rt-panel="${i}"${i === 0 ? ' data-on' : ' hidden'}>
      <div class="rt-win aui">
        ${auiHead({ mark: `m:${sc.agentMark}`, title: sc.session, sub: sc.project, pill: { tone: 'work', text: 'Working' } })}
        <div class="aui-feed"><div class="aui-feed__in">${auiYou(esc(sc.ask))}${auiSay(esc(sc.reply))}</div></div>
        ${auiComposer({
          placeholder: 'Message this session…',
          chips: [
            { g: `m:${sc.agentMark}`, label: esc(`${sc.agent} · ${sc.model}`), attrs: 'data-hot' },
            { g: 'steer', label: esc(`Runs through ${sc.routeShort}`) },
            { g: 'monitor', label: esc(sc.machine) },
          ],
        })}
      </div>
      <div class="rt-facts">
      <p class="rt-details">${esc(sc.details)}</p>

      <dl class="rt-grid">
        <div class="rt-cell">
          <dt>Active source</dt>
          <dd><b>${esc(sc.routeSource)}</b><span>${esc(sc.routeMeter)}</span></dd>
        </div>
        <div class="rt-cell">
          <dt>Reasoning effort</dt>
          <dd><b>${esc(sc.effort)}</b><span>Applied to current turn</span></dd>
        </div>
        <div class="rt-cell">
          <dt>Subagents</dt>
          <dd><b>Same source</b><span>${esc(sc.inheritance)}</span></dd>
        </div>
        <div class="rt-cell rt-cell--guard">
          <dt>If it fails</dt>
          <dd><b>Never bills your own login</b><span>${esc(sc.fallback)}</span></dd>
        </div>
      </dl>
      </div>
    </div>`).join('');

  return `<div class="rt-stage" data-rt>
    <ol class="rt-rail" role="tablist" aria-label="Session routing scenarios">${tabs}</ol>
    <div class="rt-body">${panels}</div>
  </div>`;
};

function mountRunsThrough(sec) {
  paintMarks(sec, theme());
  const tabs = [...sec.querySelectorAll('[data-rt-tab]')];
  const panels = [...sec.querySelectorAll('[data-rt-panel]')];
  let cur = 0;

  const select = (idx, focus = false) => {
    cur = (idx + tabs.length) % tabs.length;
    tabs.forEach((t, i) => {
      t.setAttribute('aria-selected', String(i === cur));
      t.tabIndex = i === cur ? 0 : -1;
    });
    panels.forEach((p, i) => {
      const on = i === cur;
      p.toggleAttribute('data-on', on);
      p.hidden = !on;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (e) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next !== undefined) {
        e.preventDefault();
        select(next, true);
      }
    });
  });
}

export default {
  docs: 'https://docs.happier.dev/models/providers',

  hero: {
    layout: 'center',
    title: 'Any model, from any source, in the agent you already use.',
    lede: 'Connect OpenRouter, Vercel or Cloudflare AI Gateway, Ollama, LM Studio or your own subscriptions once, and every compatible agent can use them at your provider’s own price. Pool accounts so work keeps going before a limit, use your ChatGPT or Claude plan in other agents, and share access with your team without handing out keys.',
    desk: {
      ...PROV_HOME_FOCUS,
      alt: 'Providers overview in Happier 0.3 showing OpenRouter, DeepSeek, custom gateway, and local Ollama.',
    },
    // Phones get the real phone Providers page: the desktop overview shrinks its rows below reading size at 390px.
    narrow: {
      real: 'providers.hero-phone',
      size: [1179, 2556],
      density: 3,
      crop: [0, 430, 1179, 1330],
      alt: 'Providers on a phone: Add provider, with Ollama, OpenRouter and Vercel AI Gateway ready to add.',
    },
    cap: 'Providers: the model sources you connected and the ones you can add.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'provider-wall',
      aria: 'Every model source Happier connects',
      groups: PROVIDER_WALL_GROUPS,
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'One model layer',
      title: 'Stop pasting API keys into six different agent configs',
      items: [
        {
          icon: 'cube',
          href: '#gateways',
          title: `${PROVIDER_COUNT} providers built in, plus your own`,
          text: 'Set up OpenRouter, Vercel or Cloudflare AI Gateway, DeepSeek, MiniMax, Z.AI or any OpenAI- or Anthropic-compatible endpoint once.',
        },
        {
          icon: 'target',
          href: '#runs-through',
          title: 'One model picker that shows who pays',
          text: 'Agent and provider models side by side, each labelled with where it runs through. Switch source mid-session and pin favorites to <kbd>⌘1–9</kbd>.',
        },
        {
          icon: 'workflow',
          href: '#managed-gateway',
          title: 'Your ChatGPT or Claude plan, in other agents',
          text: 'Lend ChatGPT, Claude, Muse, Antigravity, Kimi Code, xAI or Gemini accounts to OpenCode, Pi and other agents through one gateway.',
        },
        {
          icon: 'machines',
          href: '#local-models',
          title: 'Local models, found for you',
          text: 'Ollama and LM Studio on any of your machines show up on their own. Check and load LM Studio models from your phone. The Models view lets you unload a specific instance.',
        },
        {
          icon: 'gauge',
          href: '#account-pools',
          title: 'Work keeps going before a limit hits',
          text: 'Pool accounts from one vendor. Codex and Claude sessions move to a fresh account mid-turn, and stalled runs pick up again when a limit resets.',
        },
        {
          icon: 'team',
          href: '#provider-tabs',
          title: 'Share access, keep the keys',
          text: 'Share accounts or providers with your team under spend limits, or let your other tools use them with one scoped key.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'runs-through',
      eyebrow: 'Know who pays',
      title: 'See which account pays, and switch mid-session',
      lede: 'Three sessions, three sources. Each one shows where the model runs through, how hard it thinks and what its subagents use, and none of them quietly falls back to billing your own login.',
      html: runsThroughHTML(),
      mount: mountRunsThrough,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      eyebrow: 'Gateways and local models',
      title: 'Your subscriptions and your local models, in every agent',
      items: [
        {
          id: 'managed-gateway',
          flip: false,
          eyebrow: 'Subscription gateway',
          title: 'Use your ChatGPT and Claude plans in any agent',
          text: 'Add ChatGPT, Claude, Muse, Antigravity, Kimi Code, xAI or Gemini accounts, or whole pools, to a gateway, and OpenCode, Pi and other agents can use them. The gateway speaks each agent’s API for it and starts only when a session needs it, on that session’s machine or on one machine you choose.',
          points: [
            'Pick the agent, and Happier matches it to an API it speaks and the models that work through it',
            'Link an account or a whole pool and test it; each pairing is marked working, experimental or not supported',
            'Guest sessions get short-lived access, never your sign-in tokens',
            'Nothing to keep running in the background',
          ],
          pic: {
            ...MG_GW,
            alt: 'Main gateway in Credentials: Claude and ChatGPT accounts answer requests, OpenCode and Pi use it.',
          },
        },
        {
          id: 'local-models',
          flip: true,
          eyebrow: 'Local models',
          title: 'Ollama and LM Studio show up on their own. Load models from your phone.',
          text: 'Happier finds Ollama and LM Studio running on any of your machines, leaves out embedding-only models, and tells you which models can call tools or think. With LM Studio you can load models and unload individual instances from your phone.',
          points: [
            'Start Ollama on a remote dev box from the app',
            'A local server is confirmed once per machine, and never reached from another',
            'Cloud metadata addresses are always blocked',
          ],
          pic: {
            ...PROV_LOCAL,
            alt: 'Your providers: Ollama on mac-studio with 6 models, beside OpenRouter, DeepSeek and a custom gateway.',
          },
        },
        {
          id: 'account-pools',
          flip: false,
          eyebrow: 'Account pools',
          title: 'Switch accounts before the limit, pick up again when it resets',
          text: 'Put accounts from one vendor in a pool and choose which goes next: the one whose window resets soonest, the one with most left, a fixed order, or your pick. A new pool switches automatically when the active account has 15% left; change how early, and if every account is out, stalled runs continue on their own once a limit resets. <a class="ed-inline-link" href="/features/usage-limits">How usage limits work →</a> <a class="ed-inline-link" href="https://docs.happier.dev/accounts/connected-services#multi-provider-pools-in-03-development">Multi-provider pools</a> can move a session to a mapped model when a provider runs out of quota.',
          points: [
            'Codex and Claude switch mid-turn without restarting; Antigravity switches between turns',
            'Busy provider servers are retried for you, at the pace the provider asks',
            'Quota left shows in the composer and the model picker',
            'Include a Connected Account shared with you in a pool. Anyone you share the pool with needs their own access to the borrowed account.',
          ],
          pic: { html: POOL_SHEET, ar: 0.9, w: 540, alt: 'Codex pool: three accounts in order with quota bars, the first active, and Switch before it runs out turned on.' },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'provider-tabs',
      eyebrow: 'Solo and team',
      title: 'Built for solo power users and security-conscious teams',
      railLabel: 'Gateways, Connected Accounts, and Team Credentials',
      items: [
        {
          id: 'gateways',
          label: 'AI gateways',
          icon: 'cloud',
          title: 'Vercel in one sign-in, Cloudflare private by default',
          text: 'Sign in with Vercel, pick the team you granted and, if you like, a project. That one account then serves AI Gateway models, deployments and sandboxes, shows your credit balance, and asks you to reconnect only when Vercel needs new permissions. An API key still works too. On a direct OpenRouter connection in 0.3, submit asynchronous batches, check their status, and read the results. Cloudflare AI Gateway connects with request logging and caching switched off until you turn them on. Browse Cloudflare account Chat models, set your preferred upstream providers or use Auto Router in OpenCode with model and provider filters. You can also route Kilo to OpenRouter using separate Saved Secrets.',
          pic: { html: VERCEL_SHEET, ar: 1.05, w: 520, alt: 'Vercel account signed in for Acme Team: team and Sandboxes project, used for AI Gateway with $41.80 left, deployments and sandboxes, and a Reconnect button.' },
        },
        {
          id: 'picker',
          label: 'Model picker',
          icon: 'target',
          title: 'Every model in one picker, with effort and favorites',
          text: 'Agent models and provider models sit together, each tagged with its source, and big catalogs stay folded until you open them. Save a model, source and effort combination to <kbd>⌘1–9</kbd> or the command palette.',
          pic: {
            ...PICKER_VIEW,
            alt: 'Model picker over the composer: Claude models, Sonnet via OpenRouter, thinking effort set to High, and the Runs through chip below.',
          },
        },
        {
          id: 'accounts',
          label: 'Agent sign-in',
          icon: 'agent',
          title: 'Sign in the way each vendor allows, or bring the sign-in you have',
          text: 'Sign in through the browser, a device code, a setup token or an API key, or import the sign-in your CLI already has. Claude, Codex, Antigravity and Muse keep each account’s sign-in separate, and can share session history and project instructions between accounts when you want.',
          pic: {
            ...ACCOUNT_VIEW,
            alt: 'Connected Account details showing isolated auth, sign-in methods, and shared-state home options.',
          },
        },
        {
          id: 'teams',
          label: 'Team sharing',
          icon: 'team',
          title: 'Share team keys with spend limits, or use them from your own tools',
          text: 'Share an account, pool, provider or saved secret with a team or group without anyone seeing the key. Choose the models and effort levels allowed and set daily, weekly or monthly limits, or issue a scoped key so OpenAI- or Anthropic-compatible tools outside Happier can use it. <a class="ed-inline-link" href="/features/teams">Explore Teams &amp; Sharing →</a>',
          pic: {
            ...TEAMS_PROV,
            alt: 'Team shared provider credentials and broker spend limits in Happier 0.3.',
          },
        },
        {
          id: 'secrets',
          label: 'Keys and balances',
          icon: 'key',
          title: 'Live balances, end-to-end encrypted keys',
          text: 'Check OpenRouter, Vercel, DeepSeek and Moonshot balances, and see when your OpenCode Go allowances reset. Keys stay end-to-end encrypted in Happier or in 1Password, and are never written into your agents’ own config files. <a class="ed-inline-link" href="/features/secrets">Explore Credentials &amp; Secrets →</a>',
          pic: {
            ...SECRET_DETAIL,
            crop: [600, 0, 2280, 1500],
            alt: 'A saved secret linked from 1Password, with who can use it.',
          },
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More routing details',
      title: 'The small details, on desktop, phone, and CLI',
      items: [
        {
          icon: 'phone',
          title: 'Set up from your phone',
          text: 'Add providers, link keys and add models from your phone, even while every machine is asleep.',
        },
        {
          icon: 'check',
          title: 'Know what works with what',
          text: 'Every agent and provider pair is marked as working, experimental (asks you first) or not supported.',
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
        { icon: 'key', href: '/features/secrets#connected', title: 'Every account in one encrypted place', text: 'Keep every subscription and key together, and move to the next account when one runs out.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'Under the hood',
      title: 'The details security reviewers ask about',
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
          claim: 'Personal accounts and saved keys are decrypted on your own machine, never on the server.',
          body: 'If a team turns on access for tools outside Happier, that one path is encrypted in transit rather than end to end, and the app says so.',
          specs: [
            ['Network', 'Cloud metadata addresses always blocked'],
            ['Local servers', 'Confirmed once per machine'],
            ['Gateway', 'Accepts requests only from your own machines'],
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
          claim: 'Not in the provider list yet. Reach them through launch profiles or a custom endpoint.',
          body: 'Azure OpenAI and Gemini on Vertex AI come as launch profiles, and Claude Code keeps its own Bedrock, Vertex and Foundry support. Fireworks, Groq, Together, Mistral, Perplexity, vLLM and llama.cpp connect as a custom provider or through a gateway.',
          specs: [
            ['Custom APIs', 'Any OpenAI- or Anthropic-compatible address, with your headers'],
            ['Launch profiles', 'Azure OpenAI, Gemini on Vertex AI'],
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
      eyebrow: 'Questions',
      title: 'Straight answers on billing, gateways, local models, and security',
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
          'Yes, in 0.3, through a subscription gateway. It speaks each agent’s API for it, starts when a session needs it on that machine or one you choose, and never hands your sign-in tokens to the session.',
        ],
        [
          'Can Claude Code and Codex use the same OpenRouter connection?',
          'In 0.3, both agents can use compatible OpenRouter models with the same saved connection key. Pick your agent, then choose its OpenRouter model in the session picker.',
        ],
        [
          'What happens if a provider, local server, or team broker goes offline mid-session?',
          'Happier never quietly switches to billing your own login. The session stops and tells you why, such as a deleted connection or a team source that is offline, so you can fix it or pick another source.',
        ],
        [
          'How do I connect AWS Bedrock, Vertex AI, Groq, Fireworks, or a local vLLM server?',
          'Groq, Fireworks, Together, Mistral, Perplexity, vLLM, llama.cpp and LiteLLM connect as a custom provider (local servers are confirmed once per machine) or through OpenRouter, Vercel or Cloudflare AI Gateway. Azure OpenAI and Vertex AI come as launch profiles, and Claude Code keeps its own Bedrock, Vertex and Foundry support.',
        ],
        [
          'Can I run completely local models with Ollama or LM Studio?',
          'Yes. Happier auto-discovers running Ollama and LM Studio servers on your connected Machines, detects tool-calling and thinking support, shows loaded versus unloaded weights on LM Studio, and lets you load models or cancel a pending load from your phone. Use the instance’s menu in Models to unload it, or run the Unload Action.',
        ],
        [
          'Are my API keys and prompts end-to-end encrypted?',
          'On end-to-end encrypted accounts, your connected accounts, saved keys and sessions are decrypted only on your own machines. If a team turns on access for tools outside Happier, that path is encrypted in transit rather than end to end.',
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
