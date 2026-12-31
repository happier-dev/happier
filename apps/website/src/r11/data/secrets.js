import { FEATURE_ACTION_COUNTS } from '../generated/actions-catalog.js';
// Credentials & secrets: what agents may use and never reveal. Live scenes (../scenes/secrets) tell it with things everybody knows: a dragon on
// its hoard, opera singers, ducklings, a whisper, a sneeze, a dry cleaner, a glass slipper, a silent disco, oysters, toothbrushes, soup.
//
// What the page may say: 1Password, HashiCorp Vault and Infisical are the bundled external secret managers. Sharing a Saved Secret ("Give them
// the value") is not the Team broker ("Let them use it"). A pool is a failover chain, one account at a time; it never spreads the load. No
// autofill in native desktop apps. Server-sealed is never called end-to-end. No leak scanning and no expiry reminders: the app has neither.
// No internal type or variable names, no personal data. Styles: /features/secrets.
import { btn as auiBtn, group as auiGroup, row as auiRow } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as brushes from '../scenes/secrets/brushes.js';
import * as cleaner from '../scenes/secrets/cleaner.js';
import * as disco from '../scenes/secrets/disco.js';
import * as dragon from '../scenes/secrets/dragon.js';
import * as ducks from '../scenes/secrets/ducks.js';
import * as oysters from '../scenes/secrets/oysters.js';
import * as pen from '../scenes/secrets/pen.js';
import * as singers from '../scenes/secrets/singers.js';
import * as slipper from '../scenes/secrets/slipper.js';
import * as sneeze from '../scenes/secrets/sneeze.js';
import * as soup from '../scenes/secrets/soup.js';
import * as whisper from '../scenes/secrets/whisper.js';

/* App recreations built from the real components (Account → Devices, Account API tokens) where no capture shows the feature.
   Copy follows the app's own strings. */
const TOKENS_SHEET = `<div class="aui sec-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'API tokens',
    desc: 'Shown once when you create them. Only people can create these, never agents.',
    rows: [
      auiRow({ g: 'key', title: 'Release scripts', sub: 'Full access · end-to-end encrypted', meta: 'Used 3 h ago' }),
      auiRow({ g: 'key', title: 'Laptop CLI', sub: 'Full access', meta: 'Used recently' }),
    ],
  })}
  ${auiGroup({
    title: 'Narrower tokens',
    rows: [
      auiRow({ g: 'branch', title: 'CI deploys', sub: 'One environment · Production', meta: 'Used 12 min ago' }),
      auiRow({ g: 'globe', title: 'Embedded session', sub: 'Short-lived, issued by your backend', meta: 'Expires in 1 h' }),
    ],
  })}
</div></div>`;

const sheet = (title, sub, body) => `<div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>${body}</div></div>`;

/* Model sources and cloud accounts as the Credentials list draws them: identity mark, name, how it is held. */
const MODEL_SHEET = sheet('Model sources', 'Every compatible agent sees these in one model picker', `
  ${auiGroup({ title: 'Gateways', rows: [
    auiRow({ g: 'm:vercel', title: 'Vercel AI Gateway', sub: 'Signed in with Vercel · team credits', meta: 'No token to paste' }),
    auiRow({ g: 'm:cloudflare', title: 'Cloudflare AI Gateway', sub: 'Logging and caching off', meta: 'Saved secret' }),
    auiRow({ g: 'globe', title: 'OpenRouter', sub: 'Work connection', meta: 'From 1Password' }),
  ] })}
  ${auiGroup({ title: 'API keys', rows: [
    auiRow({ g: 'm:claude', title: 'Anthropic API', sub: 'Checked without spending tokens', right: auiBtn('Test connection') }),
    auiRow({ g: 'sparkle', title: 'DeepSeek', sub: 'API key', meta: 'Saved secret' }),
  ] })}
  ${auiGroup({ title: 'On your machines', rows: [auiRow({ g: 'monitor', title: 'Ollama on mac-studio', sub: 'No key needed', meta: 'This machine only' })] })}`);

const CLOUD_SHEET = sheet('Cloud and deploy accounts', 'Used by the Action that needs them, never pasted into chat', `
  ${auiGroup({ title: 'Machines', rows: [
    auiRow({ g: 'm:hetzner', title: 'Hetzner Cloud', sub: 'Creates cloud machines', meta: 'Connected' }),
    auiRow({ g: 'm:digitalocean', title: 'DigitalOcean', sub: 'Creates cloud machines', meta: 'Connected' }),
  ] })}
  ${auiGroup({ title: 'Deploys', rows: [
    auiRow({ g: 'm:vercel', title: 'Vercel', sub: 'Deploys previews and production', meta: 'Connected' }),
    auiRow({ g: 'm:cloudflare', title: 'Cloudflare', sub: 'Deploys and domains', meta: 'Connected' }),
  ] })}
  ${auiGroup({ title: 'Code', rows: [auiRow({ g: 'm:github', title: 'GitHub', sub: 'Uses this machine’s own GitHub sign-in', meta: 'Nothing stored' })] })}`);

// Verified 2x lab assets already in r11/assets/lab/
// The secret's own page: hidden value, what uses it, who has it.
const SECRET_DETAIL = { lab: 'secrets/secret-detail-ok', size: [2880, 3000], crop: [1350, 60, 1330, 1580] };
const SHARE_SECRET = { lab: 'secrets/share-token-ok', size: [2880, 1880], crop: [890, 145, 1100, 1036] };

// Round 11's own 2x WebP exports in r11/media/
const D6_SECRETS = { r11: 'secrets/d6-secrets', size: [2880, 1880], crop: [1370, 270, 1370, 1190], mcrop: [1396, 655, 772, 790] };
const DETAIL_RECIP = { r11: 'secrets/crDetail-recip-ok', size: [2880, 1880], crop: [1330, 50, 1370, 810] };
const TEAM_USAGE = { real: 'team.credential-usage', crop: [806, 425, 1268, 1083] };
const ACCOUNT_VIEW = { r11: 'providers/account', size: [2880, 1880], crop: [1310, 50, 1390, 930] };

const { secrets, sharedSecrets, teamCredentials, apiTokens } = FEATURE_ACTION_COUNTS;

export default {
  look: 'scenes',
  styles: ['scenes', 'shared-access'],
  docs: 'https://docs.happier.dev/security/secrets',

  hero: {
    layout: 'center',
    title: 'Agents may use your keys.<br>You keep the&nbsp;treasure.',
    lede: 'Connect your agent, model and cloud accounts once. An agent uses what you grant it, and no token ever lands in a transcript.',
    scene: dragon.html,
    mount: dragon.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Agent, model, cloud and deploy accounts, connected once and kept out of transcripts',
      groups: [
        {
          label: 'Accounts, connected once',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'openrouter', label: 'OpenRouter' },
            { mark: 'github', label: 'GitHub' },
            { mark: 'vercel', label: 'Vercel' },
            { mark: 'cloudflare', label: 'Cloudflare' },
            { mark: 'hetzner', label: 'Hetzner' },
            { mark: 'digitalocean', label: 'DigitalOcean' },
            { mark: 'docker', label: 'Docker Registries' },
          ],
        },
        {
          label: 'Where the secrets live',
          items: [
            { icon: 'lock', label: 'Saved Secrets', note: 'end-to-end encrypted' },
            { mark: 'onepassword', label: '1Password', note: 'Touch ID or service account' },
            { icon: 'cube', label: 'Your own vault', note: 'Plugin SDK' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'connected',
      title: 'An account hits its limit.<br>The next one takes&nbsp;over.',
      lede: 'Connect every account once and pool your agent accounts. A usage limit hands the session to the next account instead of stopping it.',
      html: `${singers.html}${facts([
        ['One at a time', 'Group Claude, ChatGPT (for Codex), Antigravity, Grok, Kimi Code or Muse accounts into a pool, each service in its own. A pool never splits your work between them. At the 15% line, the default, the request in flight finishes on the first one and the next request goes to the other.'],
        ['You pick who goes next', 'Expiring first is the default: Personal Max’s allowance resets sooner than Team Backup’s. <a href="/features/usage-limits#soonest-first">What that saves</a>. Or choose Least limited, In order, or Manual.'],
        ['The turn keeps going', 'Claude and Codex switch mid-turn without a restart; Antigravity switches at the end of the turn. New pools switch on their own.'],
        ['No account left?', 'The session waits for the reset, never silently switching to a login you did not choose. A plain rate limit waits for its reset instead of burning through your other accounts. <a href="/features/usage-limits">See live quotas and pool strategies</a>'],
      ])}`,
      mount: singers.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'connected-more',
      label: 'Model sources, cloud and deploy accounts',
      items: [
        {
          id: 'models',
          flip: false,
          title: 'Add a model source once. Every compatible agent can use it.',
          text: 'Connect OpenRouter, Vercel or Cloudflare AI Gateway, DeepSeek, Anthropic and OpenAI API keys, or any OpenAI- or Anthropic-compatible endpoint. The model picker shows which source each session runs through, and Happier never resells tokens.',
          points: [
            'Keep the key as a Saved Secret or link it from 1Password. Vercel AI Gateway signs in with OAuth, with no static token to paste',
            'Test connection checks a key without spending inference tokens',
            'Local Ollama and LM Studio need no key and stay bound to their Machine',
          ],
          link: { href: '/features/providers', label: 'Explore Providers & routing →' },
          pic: { html: MODEL_SHEET, ar: 0.92, w: 480, alt: 'Model sources: Vercel AI Gateway signed in without a token, Cloudflare AI Gateway, OpenRouter from 1Password, Anthropic and DeepSeek keys, and Ollama on one machine without a key.' },
        },
        {
          id: 'cloud',
          flip: true,
          title: 'Connect the accounts your agents build, deploy and ship with.',
          text: 'Link Hetzner, DigitalOcean, Fly.io, or Railway to create Machines; Vercel, Cloudflare, or Railway to deploy; and GitHub for pull requests and publishing. The Happier Action that needs an account uses it, so an agent can ask for a new Machine or a deploy without the token ever appearing in the chat.',
          points: [
            'Each account is stored once, and checked with a read-only test when you connect it',
            "GitHub can also use the Machine's own <code>gh</code> login, with nothing stored in Happier",
            'Share an account with a Team through the broker instead of handing out the token',
          ],
          link: { href: '/features/deployments', label: 'See Deployments →' },
          pic: { html: CLOUD_SHEET, ar: 1.02, w: 480, alt: 'Cloud and deploy accounts: Hetzner Cloud and DigitalOcean for machines, Vercel and Cloudflare for deploys, and GitHub through this machine’s own sign-in.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'saved-secrets',
      title: 'Change the key once.<br>Everything follows.',
      lede: 'Happier keeps your keys itself, encrypted, and you need nothing else for it. Save one once: presets, deploys and model sources all read the same saved secret.',
      html: `${ducks.html}${facts([
        ['The next run picks it up', 'Replace a value once and the next launch or deploy uses it. Production API reads it as <code>STRIPE_SECRET_KEY</code>, the web · staging preset as <code>STRIPE_KEY</code>, and a credential prompt offers it when an agent asks for a Stripe key.'],
        ['Bound where it’s needed', 'Bind the saved credential to the Project runtime or Environment that uses it. Deploy bindings are sealed to the exact Machine installation; shared Team model accounts run through the broker.'],
        ['End-to-end encrypted by default', 'On E2EE Accounts, saved secrets are stored as encrypted Account records. Choose Home-managed when a server must read one without you.'],
        ['Not even its length', 'Hidden values always show the same number of dots, so even the length stays private. Revealing asks first.'],
      ])}`,
      mount: ducks.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'masked-approvals',
      title: 'Hand over the key.<br>Keep it out of the chat.',
      lede: 'When something needs a secret, you answer in a masked field on your phone or computer. Type it once, or pick a saved secret.',
      html: `${whisper.html}${facts([
        ['A private place to answer', 'Enter the requested secret in the private approval tray, or choose a saved secret or 1Password. The Session gets a reference its commands can use.'],
        ['Never as a typed argument', 'The CLI only takes secrets from a hidden prompt or a pipe, so nothing lands in command arguments.'],
        ['In the browser, too', 'Happier fills browser sign-ins in the browser it runs for your agents.'],
      ])}`,
      mount: whisper.mount,
    },

    {
      type: 'custom',
      id: 'echo',
      title: 'If a key slips out,<br>it gets blanked out.',
      lede: 'An agent that repeats a secret by accident says [redacted] instead: in text, tool output, runs and voice.',
      html: sneeze.html,
      mount: sneeze.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'onepassword',
      title: 'Already use 1Password?<br>Leave your keys there.',
      lede: 'You don’t need it to save keys in Happier. But if yours already live in 1Password, HashiCorp Vault or Infisical, link them: Happier keeps only the ticket, and reads the key when something uses it.',
      html: `${cleaner.html}${facts([
        ['Touch ID, or nobody there', 'The 1Password plugin uses the 1Password app on your machine: Touch ID when you are there, a service account on servers, with no one at the keyboard.'],
        ['Link a whole vault at once', 'Browse vaults without opening values. Save new keys straight into 1Password, or move existing ones there while every provider and deploy keeps working.'],
        ['Share the link, not the value', 'Sharing a 1Password item shares where it lives; each teammate opens it with their own 1Password.'],
        ['It says what is missing', 'Test the linked vault connection on the selected machine from Saved Secrets. If 1Password needs installing or unlocking, Happier says so and how to fix it.'],
      ])}`,
      mount: cleaner.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'env-secrets',
      title: 'Each deploy key<br>fits one server.',
      lede: 'A key for your app is encrypted for the exact server install that uses it. Try it on the others.',
      html: `${slipper.html}${facts([
        ['Not for the running app', 'Build-time keys are used for the build and never reach the running app.'],
        ['An agent can ask, you choose', 'An agent can ask for a key while you choose the real one. Agents and connected tools can never read a deploy key.'],
        ['Look before you change it', 'Before you rotate or delete a secret, see everything that uses it.'],
        ['Take it back', 'Removing a secret applies on the next launch, or right away with Stop now.'],
      ])}`,
      mount: slipper.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Secrets and variables of a deployment',
      items: [
        {
          id: 'deploy-variables',
          wide: true,
          title: 'See where every value<br>comes from.',
          text: 'Use saved secrets for build and runtime variables, registry sign-in, backup storage, domain certificates and read-only database access. <a class="sec-inline-link" href="/features/deployments">See deployments →</a>',
          points: [
            '<b>Build or run time.</b> Each variable says when it is used.',
            '<b>Saved secret or plain value.</b> A secret stays hidden, and shows which saved secret it is.',
            '<b>One Environment at a time.</b> Production API keeps its own set.',
          ],
          pic: {
            ...D6_SECRETS,
            alt: 'Production API secrets and variables: each value shows where it comes from and whether it is used at build or run time.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'use-it-here',
      title: 'They write with it.<br>It’s on a&nbsp;chain.',
      lede: 'An account can be used without being handed over: like the pen at the bank. Teammates and their agents get what it does, and not what opens&nbsp;it.',
      html: `${pen.html}${facts([
        ['Accounts work like this', 'Models, deployments, a new cloud computer, a pull request: the Action runs where the account is, and only its result comes back.'],
        ['Agents never had it', 'They ask for “the Vercel account”, by name. There is nothing in the chat to copy.'],
        ['A secret is different', 'A saved secret is a value. Whoever you share it with can read and copy it, and the sheet says so before you press.'],
        ['One page for all of it', 'Who may use what, with which limit, and what happens when somebody leaves. <a href="/features/shared-access">Shared access</a>'],
      ])}`,
      mount: pen.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'boundaries',
      title: 'Stop sharing.<br>Who keeps dancing?',
      lede: 'Know who holds the key, and what removing access does. Every way of sharing says so before you confirm.',
      html: `${disco.html}${facts([
        ['Let them use it', 'For connected accounts, pools and model sources. Your Claude Max sign-in stays on your machine and the Happier broker passes model replies only. Allowed models, effort and limits per person are checked on every request. Inside Happier sessions it is end-to-end encrypted.'],
        ['Give them the value', 'For saved secrets someone must paste or run. Your Home keeps copies sealed for each person and cannot open them; they can see, copy and use <code>sk_live_••••9f2a</code> on their devices. Every reveal and copy lands in reveal history, and only you can change or delete it.'],
        ['Share a 1Password link', 'They open it with their own 1Password: Touch ID, read at the moment of use, no copy of the value stored in Happier. Your vault permissions still decide who can read it. Revoke the link in Happier or the access in 1Password.'],
        ['Two more routes', 'Placing a key directly on a teammate’s machine, and API keys for outside tools, are each spelled out before you confirm. <a href="/features/teams#external-api">See outside tools</a>'],
      ])}`,
      mount: disco.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'reveal',
      title: 'Take a look.<br>It closes by itself.',
      lede: 'Revealing a value asks you first and hides it again when you look away. Who looked, when and on which device is written down.',
      html: `${oysters.html}${facts([
        ['Copied counts, too', 'The history also records whether a value was copied.'],
        ['Only people reveal', 'Agents can list names and use what they are granted. They can never reveal a value.'],
        ['Same number of dots', 'Hidden values always show the same number of dots, so even the length stays private.'],
      ])}`,
      mount: oysters.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'devices',
      title: 'One toothbrush too many?<br>Out it goes.',
      lede: 'See every device that is signed in to your account. A new sign-in alerts your phone, and one tap signs a device out.',
      html: `${brushes.html}${facts([
        ['Its next request is refused', 'Signing out stops a device reaching your Home; it does not take back what the device already has.'],
        ['Everything, everywhere', 'Sign out everywhere signs out your devices while leaving API tokens running unless you revoke them too.'],
        ['This one comes first', 'The list starts with the device in your hand, and says when each was last seen.'],
      ])}`,
      mount: brushes.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'secrets-tabs',
      title: 'People see everything. Automation gets only what it needs.',
      railLabel: 'Reveal, sharing and tokens',
      items: [
        {
          id: 'reveal-history',
          label: 'Reveal and history',
          icon: 'lock',
          title: 'One page for each secret',
          text: 'A saved secret shows what uses it, who has it and every time it was revealed: who showed it, when, on which device and whether it was copied.',
          pic: { ...SECRET_DETAIL, alt: 'A saved registry token: hidden value, what uses it, who it is shared with and who revealed it.' },
        },
        {
          id: 'e2ee-switch',
          label: 'What you were given',
          icon: 'devices',
          title: 'Stop using a shared secret in one tap',
          text: 'When someone shares a secret with you, you see what of yours uses it and can stop at any time. The owner sees whether each person is ready, and can fix a share that is not, without breaking anything that uses it.',
          pic: { ...DETAIL_RECIP, alt: 'A secret someone shared with you, the things of yours that use it, and Stop using it.' },
        },
        {
          id: 'share-sheet',
          label: 'Share sheet',
          icon: 'team',
          title: 'Share with people, teams or groups',
          text: 'See exactly what they get. Giving someone a saved secret tells you up front that they can see and copy it. Share a Team account or pool through Happier to keep the credential on the machine making the provider request.',
          pic: { ...SHARE_SECRET, alt: 'Share sheet for a registry token: Let them use it, or Give them the value.' },
        },
        {
          id: 'team-broker',
          label: 'Team accounts',
          icon: 'cube',
          title: 'Run shared AI accounts with limits',
          text: 'In Happier and beyond: share accounts, pools and providers with a team, set rules and daily, weekly or monthly limits, and export usage. Or give tools outside Happier a scoped key. <a class="sec-inline-link" href="/features/teams">See Teams &amp; Sharing →</a>',
          pic: { ...TEAM_USAGE, alt: 'Usage of an account shared with a team: requests, tokens and cost by day.' },
        },
        {
          id: 'api-tokens',
          label: 'API tokens',
          icon: 'key',
          title: 'A token for each script, deploy or embed',
          text: 'Only people can create full-access tokens, each shown once and never stored readable, with an end-to-end encrypted kind for encrypted accounts. CI deploys to one environment with its own token, and your backend can issue short-lived tokens for embedded sessions. Assistants you connect sign in through Happier and appear in the same list, with the access you chose. <a class="sec-inline-link" href="/features/cli-sdk">Use them from the CLI and SDK →</a>',
          pic: { html: TOKENS_SHEET, ar: 1.1, w: 520, alt: 'API tokens: two full-access tokens, a CI token for Production and a short-lived embedded-session token.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'e2ee-seat',
      title: 'On an encrypted Account,<br>the server holds ciphertext.',
      lede: 'End-to-end encryption is the default. Your devices hold the keys; on an encrypted Account, your secrets are alphabet soup to the server. If you share one, the people you share it with can use it. If you let your Home use one while your computers are off, your Home can open it. <a class="sec-inline-link" href="/security#post-quantum">How Happier gets ready for quantum computers</a>.',
      html: `${soup.html}${facts([
        ['Require it on each device', 'Each device can refuse a switch to plaintext, so even a compromised server cannot quietly turn encryption off. If anything tries, your other key-holding devices pause until you confirm Keep keys and continue.'],
        ['Server-sealed is never called end-to-end', 'Accounts without end-to-end encryption still have sensitive data encrypted at rest on the server, which protects backups, and Happier never calls that end to end.'],
        ['Your recovery secret stays with you', 'It never leaves your device.'],
        ['On a shared Machine', 'When you start an end-to-end encrypted Session there, your Home vouches for the Machine’s identity by its pinned install keys. Your device sends the keys needed for that Session.'],
      ])}`,
      mount: soup.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Keep every secret out of prompts, logs and command arguments.',
      lede: 'Pick one to jump to it.',
      items: [
        { icon: 'gauge', href: '#connected', title: 'Every account, connected once', text: 'Store agent, model, cloud, and deploy accounts once, reuse them across agents, sessions and your Machines, and pool agent accounts so the next one takes over at the limit.' },
        { icon: 'key', href: '#saved-secrets', title: 'Save a key once, use it everywhere', text: 'Presets, deploys and model sources read the same saved secret, and a replaced value reaches each of them on its next run.' },
        { icon: 'lock', href: '#masked-approvals', title: 'Answer a secret in a masked field', text: 'Type it once, pick a saved secret or use 1Password. The agent only learns that it worked.' },
        { icon: 'chat', href: '#echo', title: 'Accidents, blanked out', text: 'A value echoed by accident is blanked out in text, tool output, runs and voice. At launch the daemon writes only the auth a backend needs, never into the transcript.' },
        { icon: 'key', href: '#onepassword', title: 'Your 1Password, if you use it', text: 'Link the keys you already have there instead of saving them twice. Browse your vaults, link many items at once, save new keys straight to 1Password, or move existing ones there without breaking anything.' },
        { icon: 'server', href: '#env-secrets', title: 'Deploy keys locked to one server', text: 'Each deploy key is encrypted for the one server install that uses it, and build-time keys never reach the running app.' },
        { icon: 'team', href: '#boundaries', title: 'Share use, or share the value', text: 'Let teammates use an account or a pool through the broker without holding it, or give them the value itself. The app always says which one you are doing.' },
        { icon: 'lock', href: '#reveal', title: 'Only people reveal, every reveal logged', text: 'Revealing a value asks first and is logged with who, when and on which device. Agents can never reveal one.' },
        { icon: 'devices', href: '#devices', title: 'See every signed-in device', text: 'Each phone, laptop and terminal is listed with when it was last seen. A new sign-in alerts your phone, and one tap signs a device out.' },
        { icon: 'rocket', href: '#secrets-tabs', title: 'Tokens for one job', text: 'CI gets tokens scoped to one job, and your backend can issue short-lived ones.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And in browsers,<br>SSH hosts and plugins.',
      items: [
        {
          icon: 'browser',
          href: '/features/browser',
          title: 'Bring browser logins and passkeys',
          text: 'Copy chosen site logins into the browser Happier runs for your agents, and keep passkeys with your saved secrets.',
        },
        {
          icon: 'terminal',
          href: '/features/remote-workspaces',
          title: 'SSH hosts you can trust',
          text: 'Each SSH host is remembered by its fingerprint, and Happier asks you before connecting if it ever changes.',
        },
        {
          icon: 'devices',
          title: 'Sign-in alerts on your phone',
          text: 'List every signed-in device, sign any one out (removing a Machine signs that computer out too), and get an Inbox item plus a phone push for each new sign-in.',
        },
        {
          icon: 'rocket',
          title: 'Missing keys caught before launch',
          text: 'Before a preset starts, Happier checks the machine has the values it needs and offers a saved secret in one tap.',
        },
        {
          icon: 'file',
          title: 'Uses your project’s env files',
          text: 'Project setup reads the variables your project declares from its local env files, and only the names from the example file, never its sample values.',
        },
        {
          icon: 'lock',
          title: 'Secrets never follow a redirect',
          text: 'A plugin request that gets redirected to another site does not carry its secret along.',
        },
        {
          icon: 'terminal',
          href: '/features/terminal',
          title: 'Restricted per-Machine terminal grants',
          text: 'Grant terminal access per Machine rather than account-wide, so a restricted Machine cannot open shells elsewhere.',
        },
        {
          icon: 'machines',
          href: '/features/machines',
          title: 'Sandboxes start with no keys',
          text: 'A new sandbox gets no shared accounts, no folders from the host and no Git tokens until you allow them.',
        },
        { icon: 'gauge', href: '/features/usage-limits', title: 'Automatic account failover', text: 'When an account hits its limit, the session carries on with the next account in your pool.' },
        { icon: 'machines', href: '/features/machines#handoff', title: 'Move a session to another machine', text: 'Hand a running session to a different computer and keep going where you left off.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Cryptography, account custody, Actions and plugins.',
      rows: [
        {
          title: 'Cryptography & installation sealing',
          claim:
            'HMAC-SHA512 key derivation, a data key for each Session, and X-Wing sealing for each Machine installation.',
          body: 'On an encrypted Account, keys are derived hierarchically, and each Session has a data key of its own. For you it is wrapped with a symmetric key, and for somebody you share with in an X-Wing box, once their Account has an X-Wing key. Deployment bindings are sealed to one Machine installation only after its installation key checks out, and every stored value says explicitly whether it is plain or encrypted; Happier never guesses.',
          specs: [
            ['Derivation', 'Hierarchical HMAC-SHA512'],
            ['Envelopes', 'Symmetric for your own Account · X-Wing for others whose Account has the key'],
            ['Sealing', 'X-Wing (X25519 with ML-KEM-768) per Machine installation'],
            ['Redaction', 'Exact-value, scoped to each Session and Run'],
          ],
          code: {
            title: 'How a stored value declares itself',
            html: `<span class="c-dim"># E2EE Account: only your devices hold the key</span>
{ <span class="c-sun">"t"</span>: "encrypted", <span class="c-sun">"c"</span>: "&lt;ciphertext&gt;" }

<span class="c-dim"># Plaintext Account: server-sealed at rest, never called E2EE</span>
{ <span class="c-sun">"t"</span>: "plain", <span class="c-sun">"v"</span>: … }`,
          },
          cap: 'Hierarchical key derivation, a data key for each Session, and an explicit plain-or-encrypted envelope on every value.',
        },
        {
          title: 'Connected account custody',
          claim:
            'Your computer signs in to ChatGPT and Claude directly; the daemon opens only what one session needs.',
          body: 'When you connect a ChatGPT or Claude subscription, your computer completes the sign-in with the provider itself. For Google Search Console, your Home completes it. On an E2EE Account the stored record is ciphertext only your devices can open. When a session starts, the daemon decrypts the chosen account locally and writes only the auth that backend needs.',
          specs: [
            [
              'Sign-in',
              'On your computer for ChatGPT and Claude · on your Home for Google Search Console',
            ],
            [
              'Storage',
              'Ciphertext on E2EE Accounts · server-sealed at rest on plaintext Accounts',
            ],
            ['Launch', "Daemon materializes only that backend's auth"],
            [
              'Pools',
              'Expiring first (default) · Least limited · In order · Manual',
            ],
          ],
          pic: {
            ...ACCOUNT_VIEW,
            alt: 'Connected Account details showing sign-in method, isolated auth, and the pools and agents that use it.',
          },
          cap: 'Connected Accounts are sealed to your devices and opened only by the daemon that launches the session.',
        },
        {
          title: `${secrets + sharedSecrets + teamCredentials + apiTokens} Actions for secrets and credentials`,
          claim:
            'One Action surface for the app, CLI, and MCP, with Reveal and root token creation kept human-only.',
          body: 'Every Saved Secret, shared secret, Team credential, and API-token operation is a canonical Action, so the app, the CLI, and MCP agree. Agents can list names and use what they are granted; they can never reveal a value or mint a root token.',
          specs: [
            [
              'Saved Secrets',
              `${secrets} <code>secrets.*</code> · ${sharedSecrets} <code>secrets.shared.*</code>`,
            ],
            ['Team Broker', `${teamCredentials} <code>teams.credentials.*</code>`],
            [
              'API Tokens',
              `${apiTokens} <code>account.apiTokens.*</code> (root token human-only)`,
            ],
            ['Browser', 'Confidential fill · login import'],
          ],
          code: {
            title: 'Same Actions from the CLI',
            copy: 'happier connect status',
            html: `<span class="c-sun">$</span> happier connect status      <span class="c-dim"># connected agent accounts</span>
<span class="c-sun">$</span> happier secrets --help      <span class="c-dim"># shared Saved Secrets</span>
<span class="c-sun">$</span> happier credentials --help  <span class="c-dim"># Team credentials & usage</span>`,
          },
          cap: `${secrets + sharedSecrets + teamCredentials + apiTokens} canonical Actions, with Reveal and root token creation kept human-only.`,
        },
        {
          title: 'Plugin Secrets SDK & external vaults',
          claim:
            '1Password, HashiCorp Vault and Infisical ship bundled; any other vault plugs in through one secret-source contract.',
          body: 'A third-party vault registers a secret source with a required <code>acquire</code> and optional <code>list</code> and <code>store</code>. Plugins save values through the Secrets service with revision checks (never returning bytes to the agent) and read them back with automatic redaction.',
          specs: [
            [
              'Contract',
              '<code>acquire</code> required · <code>list</code>, <code>store</code> optional',
            ],
            ['Writes', 'Revision-checked, never returned to the agent'],
            ['Reads', 'Automatically redacted'],
            ['HTTP guard', 'Refuses cross-origin 307/308 redirects'],
          ],
          code: {
            title: 'Register a vault as a secret source',
            html: `definePlugin({
  <span class="c-sun">secretSources</span>: {
    myVault: {
      declaration: { title: <span class="c-sun">'My Vault'</span> },
      runtime: { acquire, list, store }, <span class="c-dim">// list and store are optional</span>
    },
  },
});`,
          },
          cap: '1Password, HashiCorp Vault and Infisical ship bundled; other vaults plug in through the public Plugin SDK.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Straight answers on accounts, vaults and E2EE.',
      items: [
        [
          'Does an account pool spread my work across accounts?',
          'No. A pool is a failover chain: one account carries the session at a time. Happier moves to the next eligible account only when the current one drops below your early-switch threshold or reports its own usage limit, mid-turn for Claude and Codex and at the end of the turn for Antigravity. A plain rate limit waits for its reset instead. <a class="sec-inline-link" href="/features/usage-limits">See Usage &amp; limits →</a>',
        ],
        [
          'Which accounts can I connect besides agent subscriptions?',
          'Model sources such as OpenRouter, Vercel and Cloudflare AI Gateway, DeepSeek, and Anthropic or OpenAI API keys; cloud accounts such as Hetzner, DigitalOcean, Fly.io, and Railway for Machines; Vercel, Cloudflare, and Railway for deploys; and GitHub for pull requests. Each is stored once and follows your Account\'s encryption mode. <a class="sec-inline-link" href="/features/providers">See Providers →</a>',
        ],
        [
          'Can coding agents read my Saved Secrets or call Reveal?',
          'No. Agents see only secret names, metadata, and action outcomes. Reveal is strictly human-only in the trusted app, never returns values to agents or MCP, and any secret accidentally echoed in tool output is redacted to <code>[redacted]</code> before storage.',
        ],
        [
          'What is the difference between sharing a Saved Secret and sharing a Team credential?',
          'Team credentials for Connected Accounts, Pools, and Providers default to the Happier broker ("Let them use it") so teammates use them under spend limits without holding the key. Sharing a Saved Secret explicitly gives recipients the value ("Give them the value"). Removing access stops future retrieval, but cannot recall copies already disclosed.',
        ],
        [
          'Which external secret managers are bundled?',
          '1Password, HashiCorp Vault and Infisical ship bundled. Values are read on demand with no local copy. Bitwarden, AWS/GCP Secrets Manager, and Doppler are not bundled; they can be added as third-party plugins through the public Plugin SDK.',
        ],
        [
          'Do I need 1Password or another password manager?',
          'No. Happier saves your keys itself: end-to-end encrypted by default, on all your devices, ready for presets, deploys and model sources. 1Password, HashiCorp Vault and Infisical are there for people who already keep their keys in one of them. You can also mix: some keys saved in Happier, others linked.',
        ],
        [
          'Do my 1Password secrets get copied into Happier?',
          'No. Linking stores where the item lives in 1Password and reads it on demand on the Machine that uses it. You can also save new keys straight into 1Password or move existing Happier secrets there with Move to 1Password while keeping every connection working.',
        ],
        [
          'Can agents autofill passwords in native desktop apps?',
          'No. Native desktop autofill is not supported because desktop field verification is not available. Use managed Browser confidential fill for web logins, or take direct control of the desktop window yourself.',
        ],
        [
          'How does CI deploy to an E2EE account without exposing secrets to the server?',
          'Create a single-environment API token with encryption access on a trusted device. The SDK uses its wrapped Account content key to protect requests and results end to end, and the token is scoped strictly to deploying that one environment.',
        ],
        [
          'Does "Sign out everywhere" revoke my API tokens?',
          'Sign out everywhere signs out your devices. To stop scripts and integrations that use API tokens too, select “Also revoke all API tokens” before confirming.',
        ],
        [
          'Can a compromised server silently switch my account to plaintext?',
          'No. Enable Require end-to-end encryption for a device-local pin, and any cross-device switch to plaintext pauses your other key-holding devices until you explicitly confirm with Keep keys and continue.',
        ],
      ],
    },
  ],

  close: {
    title: 'Give the next task its key, not your chat.',
    text: 'Connect every account once, pool agent accounts so a usage limit hands off to the next one, answer secrets in masked fields, save your keys in Happier or link the vault you already use, and share with your team knowing who holds what.',
    gaTitle: 'Give the next task its key, not your chat.',
    gaText:
      'Connect every account once, pool agent accounts for failover, approve secrets in masked fields, save keys in Happier or link the vault you already use, and share team credentials with clear boundaries.',
  },
};
