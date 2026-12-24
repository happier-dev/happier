import { FEATURE_ACTION_COUNTS } from '../generated/actions-catalog.js';
// Round 11 · Credentials, Secrets & Connected Services.
// Antigravity everywhere (zero Gemini CLI), 1Password, HashiCorp Vault and Infisical are the bundled external secret managers in 0.3,
// Saved Secret sharing ("Give them the value") strictly distinct from Team Credential broker ("Let them use it"),
// account pools are failover chains (one account at a time, switch at the limit) and never "spread load",
// zero native desktop autofill marketing (deferred beyond 0.3), zero server-sealed/E2EE conflation,
// zero internal type or env-var names as public copy, zero leeroy PII.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { head as auiHead, say as auiSay, ok as auiOk, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, masked as auiMasked, seg as auiSeg, icon as auiIcon } from '../engines/aui.js';
import { keyShareHTML } from '../engines/key-share.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';

/* App recreations built from the real components (ConfidentialSecretApproval, Account → Devices, Account API tokens) where
   no capture shows the feature. Copy follows the app's own strings. */
const CREDENTIAL_SHEET = `<div class="aui sec-cred">
  ${auiHead({ mark: 'm:claude', title: 'Ship the billing fix', sub: 'happier · main', pill: { tone: 'needs', text: 'Needs you' } })}
  <div class="sec-cred__feed">${auiSay('Deploying to staging. The deploy needs the Stripe secret key, so I have asked you for it.')}</div>
  <div class="sec-cred__sheet">
    <p class="sec-cred__t">Credential</p>
    <p class="sec-cred__d">Type it for this exact field, or use a Saved Secret. The model never has to read or store this credential.</p>
    <ul class="aui-group__sheet">
      ${auiRow({ title: 'Target', sub: 'Staging deploy · Stripe secret key' })}
      ${auiRow({ title: 'Value', right: auiMasked(14) })}
      ${auiRow({ g: 'key', title: 'Use a Saved Secret', sub: 'Stripe test key', chev: true })}
      ${auiRow({ title: 'Save for next time', right: auiToggle(false) })}
    </ul>
    <div class="aui-acts">${auiBtn('Cancel', 'text')}${auiBtn('Approve and enter', 'primary')}</div>
  </div>
  <div class="sec-cred__feed sec-cred__feed--after">${auiSay(`${auiOk('Credential entered')} Deploy continues on staging.`)}</div>
</div>`;

const DEVICES_SHEET = `<div class="aui sec-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Devices',
    desc: 'Every device signed in to your account. Signing one out refuses its next request.',
    rows: [
      auiRow({ g: 'laptop', title: 'MacBook Pro', sub: 'This device · password', meta: 'Just now' }),
      auiRow({ g: 'phone', title: 'Pixel 9', sub: 'Approved with a QR code', meta: '2 h ago', right: auiBtn('Sign out') }),
      auiRow({ g: 'terminal', title: 'build-box', sub: 'Terminal pairing', meta: 'Yesterday', right: auiBtn('Sign out') }),
    ],
  })}
  ${auiGroup({
    title: 'New sign-in',
    rows: [auiRow({ g: 'terminal', title: 'Linux terminal signed in', sub: '09:41 · also sent to your phone', right: auiBtn('Sign out', 'danger') })],
  })}
</div></div>`;

const ONEPASSWORD_SHEET = `<div class="aui sec-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'OpenRouter key',
    desc: 'Linked from 1Password. Happier keeps where it lives and reads it when something uses it.',
    rows: [
      auiRow({ g: 'lock', title: '1Password', sub: 'Engineering vault · OpenRouter', meta: 'Linked' }),
      auiRow({ g: 'key', title: 'Value', right: auiMasked(12) }),
      auiRow({ title: 'Copy kept in Happier', meta: 'None' }),
    ],
  })}
  ${auiGroup({
    title: 'Opened with',
    rows: [
      auiRow({ g: 'laptop', title: 'MacBook Pro', sub: 'Touch ID when you are there', meta: 'Active' }),
      auiRow({ g: 'terminal', title: 'build-box', sub: 'Service account, no one at the keyboard', meta: '2 h ago' }),
    ],
  })}
</div></div>`;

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

/* A saved secret and everything that uses it (Credentials → a Saved Secret's detail: Value, Used by, storage mode). */
const SAVED_SHEET = sheet('Stripe live key', 'Saved secret · end-to-end encrypted', `
  ${auiGroup({ title: 'Value', rows: [auiRow({ g: 'key', title: auiMasked(14), sub: 'Hidden · revealing asks first', right: auiBtn('Replace') })] })}
  ${auiGroup({ title: 'Used by', desc: 'The next launch or deploy picks up a replaced value.', rows: [
    auiRow({ g: 'globe', title: 'Production API', sub: 'Deploy · as STRIPE_SECRET_KEY', chev: true }),
    auiRow({ g: 'sliders', title: 'web · staging', sub: 'Preset · as STRIPE_KEY', chev: true }),
    auiRow({ g: 'lock', title: 'Credential prompts', sub: 'Offered when an agent asks for a Stripe key', chev: true }),
  ] })}
  ${auiGroup({ title: 'Stored', rows: [auiRow({ title: 'Where it is kept', right: auiSeg(['End-to-end encrypted', 'Home-managed'], 0) })] })}`);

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
const SECRET_DETAIL = {
  lab: 'secrets/secret-detail',
  size: [2880, 3000],
  crop: [590, 0, 2200, 1640],
};
const SHARE_SECRET = { lab: 'secrets/share-secret', size: [2880, 1880] };
const AGENT_BROWSING = { lab: 'browser/agent-browsing', size: [2880, 1880] };

// Round 11's own 2x WebP exports in r11/media/
const D6_SECRETS = { r11: 'secrets/d6-secrets', size: [2880, 1880], crop: [1370, 270, 1370, 1190] };
const DETAIL_REVEALED = {
  r11: 'secrets/crDetail-revealed',
  size: [2880, 1880],
  crop: [1360, 850, 1320, 790],
};
const DETAIL_RECIP = { r11: 'secrets/crDetail-recip', size: [2880, 1880], crop: [1150, 20, 1700, 1300] };
const PROV_TEAMS = {
  r11: 'secrets/crProv-teams',
  size: [2880, 2600],
  crop: [0, 0, 2880, 1880],
};
const ACCOUNT_VIEW = { r11: 'providers/s2svc-account', size: [2880, 1880] };

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* Roving-tab behaviour for the bespoke tab block on this page (#connected). */
function mountTabRail(sec, onSelect) {
  const tabs = [...sec.querySelectorAll('[data-rail] [role="tab"]')];
  const panels = [...sec.querySelectorAll('[data-rail-panel]')];
  const rail = sec.querySelector('[data-rail]');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const go = (i, focus = false) => {
    const cur = (i + tabs.length) % tabs.length;
    tabs.forEach((t, k) => {
      t.setAttribute('aria-selected', String(k === cur));
      t.tabIndex = k === cur ? 0 : -1;
    });
    panels.forEach((p, k) => {
      p.toggleAttribute('data-on', k === cur);
      p.inert = k !== cur;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
    if (rail && rail.scrollWidth > rail.clientWidth) {
      rail.scrollTo({
        left: tabs[cur].parentElement.offsetLeft - 20,
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
    if (onSelect) onSelect(cur);
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => go(i));
    t.addEventListener('keydown', (e) => {
      const to = {
        ArrowRight: i + 1,
        ArrowLeft: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        go(to, true);
      }
    });
  });
}

const railHTML = (
  prefix,
  label,
  items,
) => `<ol class="ed-tabs__rail sec-rail" role="tablist" aria-label="${esc(label)}" data-rail>
    ${items.map((m, i) => `<li role="presentation"><button type="button" class="ed-tabs__tab" role="tab" id="${prefix}-t-${m.id}" aria-controls="${prefix}-p-${m.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${m.mark ? dotMark(m.mark, 18) : ''}<span>${esc(m.label)}</span></button></li>`).join('')}
  </ol>`;

const panelOpen = (prefix, m, i, cls) =>
  `<div class="${cls}" role="tabpanel" id="${prefix}-p-${m.id}" aria-labelledby="${prefix}-t-${m.id}" data-rail-panel${i === 0 ? ' data-on' : ' inert'}>`;

/* ── 2. Connected Services & Agent Account Pools (#connected) ─────────────────────────────────────────────────────────
   Pools are failover chains: one account carries the session; Happier moves to the next eligible account when the
   current one drops below the early-switch threshold or reports its own usage limit (docs: accounts/connected-services,
   "Choosing accounts on a swap"). Claude/Codex switch mid-turn; Antigravity at the turn boundary. A plain rate limit
   waits for its reset. Expiring first picks the eligible account whose allowance resets sooner. */
const POOL_ACCOUNTS = [
  { name: 'Work Max', plan: 'Work' },
  { name: 'Personal Max', plan: 'Personal' },
  { name: 'Team Backup', plan: 'Team' },
];

const POOL_STEPS = [
  {
    id: 'working',
    label: 'Working',
    log: 'Work Max carries the session. The other accounts wait on standby; a pool never splits your work between them.',
    accs: [
      {
        state: 'active',
        pct: 46,
        badge: 'Carrying the session',
        note: 'resets Thu 09:00',
      },
      { state: 'standby', pct: 71, badge: 'Standby', note: 'resets Fri 14:00' },
      { state: 'standby', pct: 88, badge: 'Standby', note: 'resets Sat 08:00' },
    ],
  },
  {
    id: 'early',
    label: 'Early switch',
    log: 'Work Max drops below the 15% line. The request in flight finishes on it, and the next request goes to Personal Max, whose allowance resets sooner than Team Backup. The turn keeps going with no restart.',
    accs: [
      {
        state: 'waiting',
        pct: 9,
        badge: 'Below 15% · waits for reset',
        note: 'resets Thu 09:00',
      },
      {
        state: 'active',
        pct: 71,
        badge: 'Carrying the session',
        note: 'resets Fri 14:00',
      },
      { state: 'standby', pct: 88, badge: 'Standby', note: 'resets Sat 08:00' },
    ],
  },
  {
    id: 'limit',
    label: 'Limit reached',
    log: 'Personal Max reports its own usage limit mid-task. Happier moves the session to Team Backup and the work keeps going.',
    accs: [
      {
        state: 'waiting',
        pct: 9,
        badge: 'Below 15% · waits for reset',
        note: 'resets Thu 09:00',
      },
      {
        state: 'limited',
        pct: 0,
        badge: 'Limit reached',
        note: 'resets Fri 14:00',
      },
      {
        state: 'active',
        pct: 88,
        badge: 'Carrying the session',
        note: 'resets Sat 08:00',
      },
    ],
  },
];

const poolRowHTML = (acc, i) => {
  const st = POOL_STEPS[0].accs[i];
  return `<li class="sec-pool__acc" data-acc="${i}" data-state="${st.state}">
      <div class="sec-pool__top">
        <span class="sec-pool__id"><i class="tnum">#${i + 1}</i><b>${esc(acc.name)}</b><small>${esc(acc.plan)}</small></span>
        <span class="sec-pool__badge" data-badge>${esc(st.badge)}</span>
      </div>
      <div class="sec-pool__meter" role="meter" aria-label="${esc(acc.name)} quota left" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${st.pct}" data-meter>
        <span class="sec-pool__fill" style="--pct:${st.pct}%" data-fill></span>
        <span class="sec-pool__mark" aria-hidden="true"></span>
      </div>
      <div class="sec-pool__meta"><span class="tnum" data-pct>${st.pct}% left</span><span data-note>${esc(st.note)}</span></div>
    </li>`;
};

const poolDemoHTML = () => `<div class="sec-cs__card sec-pool" data-pool-demo>
    <header class="sec-pool__head">
      <span class="sec-pool__brand">${dotMark('claude', 22)}<b>Claude pool</b></span>
      <span class="sec-pool__strat">Switches automatically · Expiring first · at 15% left</span>
    </header>
    ${stepRailHTML({ id: 'sec-pool', label: 'Play the failover', panel: 'sec-pool-accs', stops: POOL_STEPS.map((x) => ({ id: x.id, label: x.label })) })}
    <ol class="sec-pool__accs" id="sec-pool-accs" role="tabpanel">${POOL_ACCOUNTS.map(poolRowHTML).join('')}</ol>
    <p class="sec-pool__log" aria-live="polite" data-log>${esc(POOL_STEPS[0].log)}</p>
  </div>`;

const CONNECTED_TABS = [
  {
    id: 'agents',
    label: 'Agent accounts & failover pools',
    mark: 'claude',
    title:
      'Pool your agent accounts. When one hits its limit, the next takes over.',
    text: 'Connect Claude, ChatGPT (for Codex), Antigravity, Grok, Kimi Code, or Muse accounts once and group accounts of the same service into a pool. New pools switch on their own: one account carries the session, and before it runs dry (15% left by default) or when it reports its usage limit, the next account takes over. Claude and Codex switch mid-turn without a restart; Antigravity switches at the end of the turn.',
    points: [
      'Four ways to pick who goes next: Expiring first (default), Least limited, In order, or Manual',
      'A plain rate limit waits for its reset instead of burning through your other accounts',
      'No account left? The session waits for the reset, never silently switching to a login you did not choose',
    ],
    link: ['/features/usage-limits', 'See live quotas and pool strategies'],
    visual: poolDemoHTML,
  },
  {
    id: 'models',
    label: 'Model & gateway keys',
    mark: 'vercel',
    title: 'Add a model source once. Every compatible agent can use it.',
    text: 'Connect OpenRouter, Vercel or Cloudflare AI Gateway, DeepSeek, Anthropic and OpenAI API keys, or any OpenAI- or Anthropic-compatible endpoint. Keep the key as a Saved Secret or link it from 1Password; the model picker shows which source each session runs through, and Happier never resells tokens.',
    points: [
      'Vercel AI Gateway signs in with OAuth, with no static token to paste',
      'Test connection checks a key without spending inference tokens',
      'Local Ollama and LM Studio need no key and stay bound to their Machine',
    ],
    link: ['/features/providers', 'Explore Providers & routing'],
    visual: () => MODEL_SHEET,
  },
  {
    id: 'cloud',
    label: 'Cloud, server & deploy accounts',
    mark: 'hetzner',
    title: 'Connect the accounts your agents build, deploy, and ship with.',
    text: 'Link Hetzner, DigitalOcean, Fly.io, or Railway to create Machines; Vercel, Cloudflare, or Railway to deploy; and GitHub for pull requests and publishing. Each account is stored once and used by the Happier Action that needs it, so an agent can ask for a new Machine or a deploy without the token ever appearing in the chat.',
    points: [
      'Each account is checked with a read-only test when you connect it',
      "GitHub can also use the Machine's own <code>gh</code> login, with nothing stored in Happier",
      'Share an account with a Team through the broker instead of handing out the token',
    ],
    link: ['/features/deployments', 'See Deployments'],
    visual: () => CLOUD_SHEET,
  },
];

const CONNECTED_VOWS = [
  [
    'Stored once',
    'Connect an account one time and reuse it across agents, sessions, and your Machines.',
  ],
  [
    'Encrypted end to end',
    'On E2EE Accounts (the default) the stored credential is ciphertext only your devices can open.',
  ],
  [
    'Never in the chat',
    'At launch the daemon writes only the auth a backend needs, never into the transcript.',
  ],
  [
    'Shared without handing over',
    'Teammates use a shared account or pool through the broker without holding it.',
  ],
];

const connectedHTML = () => `<div class="sec-cs" data-connected>
  ${railHTML('connected', 'Connected services', CONNECTED_TABS)}
  <div class="sec-cs__stage">
    ${CONNECTED_TABS.map(
      (m, i) => `${panelOpen('connected', m, i, 'sec-cs__panel')}
      <div class="sec-cs__copy">
        <h3>${esc(m.title)}</h3>
        <p>${m.text}</p>
        <ul class="ed-spot__pts sec-cs__pts">${m.points.map((t) => `<li>${t}</li>`).join('')}</ul>
        <a class="sec-inline-link sec-cs__link" href="${m.link[0]}">${esc(m.link[1])} →</a>
      </div>
      <div class="sec-cs__visual">${m.visual()}</div>
    </div>`,
    ).join('')}
  </div>
  <ul class="sec-cs__vows" data-quiet>
    ${CONNECTED_VOWS.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}
  </ul>
</div>`;

function mountPoolDemo(root) {
  const demo = root.querySelector('[data-pool-demo]');
  if (!demo) return;
  const rows = [...demo.querySelectorAll('[data-acc]')];
  const log = demo.querySelector('[data-log]');
  const show = (i) => {
    const step = POOL_STEPS[i];
    rail.select(i);
    rail.walk(i);
    rows.forEach((row, k) => {
      const st = step.accs[k];
      row.dataset.state = st.state;
      row.querySelector('[data-badge]').textContent = st.badge;
      row.querySelector('[data-fill]').style.setProperty('--pct', `${st.pct}%`);
      row
        .querySelector('[data-meter]')
        .setAttribute('aria-valuenow', String(st.pct));
      row.querySelector('[data-pct]').textContent = `${st.pct}% left`;
      row.querySelector('[data-note]').textContent = st.note;
    });
    log.textContent = step.log;
  };
  const rail = armStepRail(demo.querySelector('[data-step-rail]'), { onPick: show });
}

/* ── 4. Who holds the key (#boundaries): the three ways to share one, drawn by the shared key-share flows (the same
   picture Teams uses). Docs: team-credentials (brokered default, direct disclosure), security/secrets (Saved Secret
   sharing gives the value; reveal history), 1Password plugin (references, no copy kept). ─────────────────────────── */
const boundariesHTML = () =>
  keyShareHTML({
    modes: [
      { id: 'brokered', tag: 'Let them use it · the Team default', title: 'They use it, never see it', sub: 'Connected accounts, pools and model sources',
        flow: [
          { fig: auiIcon('monitor', 18), title: 'Your machine', sub: 'Claude Max · the sign-in lives here', val: 'Stays here', valHTML: auiIcon('lock', 12) },
          { link: 'requests in · answers out' },
          { fig: auiIcon('sliders', 18), title: 'Happier broker', sub: 'Allowed models · effort · limits per person', hub: true },
          { link: 'model replies only' },
          { fig: auiIcon('user', 18), title: 'A teammate’s session', sub: 'Runs on your account', val: '•••• never shown', valKind: 'hidden' },
        ],
        facts: ['Allowed models and limits are checked on every request', 'Remove someone and their next request stops', 'End-to-end encrypted inside Happier sessions'] },
      { id: 'direct', tag: 'Give them the value', title: 'They get their own copy', sub: 'Saved secrets someone must paste or run',
        flow: [
          { fig: auiIcon('key', 18), title: 'Saved secret', sub: 'Encrypted on your device', val: 'E2EE' },
          { link: 'sealed for each person' },
          { fig: auiIcon('globe', 18), title: 'Your Home', sub: 'Keeps sealed copies · cannot open them', hub: true },
          { link: 'opened on their devices' },
          { fig: auiIcon('laptop', 18), title: 'Their laptop', sub: 'Can see, copy and use it', val: 'sk_live_••••9f2a', valKind: 'shown' },
        ],
        facts: ['Every reveal and copy lands in reveal history', 'Stopping blocks new copies; one already made stays theirs', 'Only you can change or delete it'] },
      { id: 'vault', tag: 'Share a 1Password link', title: 'They open it with their own 1Password', sub: 'Nothing copied into Happier',
        flow: [
          { fig: auiIcon('lock', 18), title: '1Password', sub: 'Engineering vault · OpenRouter', val: 'The value' },
          { link: 'where it lives, not the value' },
          { fig: auiIcon('globe', 18), title: 'Happier', sub: 'Keeps the link · no copy of the value', hub: true },
          { link: 'read at the moment of use' },
          { fig: auiIcon('laptop', 18), title: 'Their MacBook', sub: 'Touch ID with their own 1Password access', val: 'Their vault' },
        ],
        facts: ['Your vault permissions still decide who can read it', 'Revoke the link in Happier or the access in 1Password', 'No copy of the value is stored in Happier'] },
    ],
    rule: `${auiIcon('shield', 14)}<span>Two more routes, each spelled out before you confirm: placing a key directly on a teammate’s machine, and API keys for outside tools. <a class="sec-inline-link" href="/features/teams#external-api">See outside tools →</a></span>`,
  });

const { secrets, sharedSecrets, teamCredentials, apiTokens } = FEATURE_ACTION_COUNTS;

export default {
  docs: 'https://docs.happier.dev/security/secrets',

  hero: {
    layout: 'center',
    title: 'Hand over the key. Keep it out of the chat.',
    lede: 'Connect your agent, model and cloud accounts once. Pool agent accounts so a usage limit hands the work to the next account, answer a missing secret in a masked field, keep keys in 1Password, and lock deploy keys to the exact server that needs them. No token ever lands in a transcript.',
    desk: {
      ...SECRET_DETAIL,
      alt: 'A saved registry token: hidden value, what uses it, who it is shared with and who revealed it.',
    },
    // Phones drop the credentials list and keep the secret's own page, so its rows stay readable at 390px.
    narrow: {
      ...SECRET_DETAIL,
      crop: [1350, 60, 1330, 1580],
      alt: 'A saved registry token: hidden value, what uses it, who it is shared with and who revealed it.',
    },
    cap: 'A saved secret shows what uses it, who has it and every time it was revealed.',
    disc: '0.5,0.12,1.15',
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
      type: 'gets',
      id: 'gets',
      eyebrow: 'Security you can check',
      title: 'Keep every secret out of prompts, logs, and command arguments',
      items: [
        {
          icon: 'gauge',
          href: '#connected',
          title: 'Every account, connected once',
          text: 'Store agent, model, cloud, and deploy accounts once, and pool agent accounts so the next one takes over at the limit.',
        },
        {
          icon: 'lock',
          href: '#masked-approvals',
          title: 'Answer a secret in a masked field',
          text: 'Type it once, pick a saved secret or use 1Password. The agent only learns that it worked, and a value echoed by accident is blanked out.',
        },
        {
          icon: 'key',
          href: '#onepassword',
          title: '1Password without copying',
          text: 'Browse your vaults, link many items at once, save new keys straight to 1Password, or move existing ones there without breaking anything.',
        },
        {
          icon: 'server',
          href: '#env-secrets',
          title: 'Deploy keys locked to one server',
          text: 'Each deploy key is encrypted for the one server install that uses it, and build-time keys never reach the running app.',
        },
        {
          icon: 'team',
          href: '#boundaries',
          title: 'Share use, or share the value',
          text: 'Let teammates use an account without seeing it, or give them the value itself. The app always says which one you are doing.',
        },
        {
          icon: 'key',
          href: '#saved-secrets',
          title: 'Save a key once, use it everywhere',
          text: 'Presets, deploys and model sources read the same saved secret, and a replaced value reaches each of them on its next run.',
        },
        {
          icon: 'devices',
          href: '#secrets-tabs',
          title: 'See every signed-in device',
          text: 'Each phone, laptop and terminal is listed with when it was last seen. A new sign-in alerts your phone, and one tap signs a device out.',
        },
        {
          icon: 'lock',
          href: '#secrets-tabs',
          title: 'Only people reveal, every reveal logged',
          text: 'Revealing a value asks first and is logged with who, when and on which device. Agents can never reveal one, and CI gets tokens scoped to one job.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'connected',
      eyebrow: 'Connected services',
      title:
        'Connect every account once: agents, models and the clouds you ship to',
      lede: 'Keep agent subscriptions, model keys, and cloud and deploy accounts in one encrypted place. Pool agent accounts so a usage limit hands the session to the next account instead of stopping it.',
      html: connectedHTML(),
      mount(sec) {
        paintMarks(sec, theme());
        mountTabRail(sec);
        mountPoolDemo(sec);
      },
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Saved secrets, masked prompts, 1Password and deploy keys',
      items: [
        {
          id: 'saved-secrets',
          flip: false,
          eyebrow: 'Saved secrets',
          title: 'Save a key once and use it wherever it is needed',
          text: 'Bind the saved credential to the Project runtime or Environment that uses it. Saved secrets are stored as encrypted Account records on E2EE Accounts, while deploy bindings are sealed to the exact Machine installation and shared Team model accounts run through the broker. Replace a value once and the next launch or deploy uses it.',
          points: [
            'End-to-end encrypted by default, or Home-managed when a server must read it without you',
            'Hidden values always show the same number of dots, so even the length stays private',
            'Share it with a teammate only when they truly need the value',
          ],
          pic: { html: SAVED_SHEET, ar: 0.98, w: 480, alt: 'A saved Stripe live key: the hidden value with Replace, used by the Production API deploy, the web staging preset and credential prompts, and stored end to end encrypted.' },
        },
        {
          id: 'masked-approvals',
          flip: true,
          eyebrow: 'Masked approvals',
          title:
            'Answer a missing secret in a masked field. The agent only hears it worked.',
          text: 'When a deploy, an Action or a browser sign-in needs a token or password, Happier pauses and asks you in a masked field. Type it for this one time, pick a saved secret, or save it for next time. When the request is for Session commands, the composer and Inbox show which variable the commands can read before you confirm private delivery.',
          points: [
            'A value echoed by accident is blanked out in text, tool output, runs and voice',
            'The CLI only takes secrets from a hidden prompt or a pipe, never as a typed argument',
            'Fills browser sign-ins in the browser Happier runs for your agents',
          ],
          pic: {
            html: CREDENTIAL_SHEET,
            ar: 0.82,
            w: 470,
            alt: 'An agent asks for the Stripe secret key; the Credential sheet takes it in a masked field, and the agent continues.',
          },
        },
        {
          id: 'onepassword',
          flip: false,
          eyebrow: '1Password',
          title:
            'Keep keys in 1Password. Happier reads them when they are used.',
          text: 'The 1Password plugin uses the 1Password app on your machine: Touch ID when you are there, a service account on servers. Browse vaults without opening values, link a whole vault at once, save new keys straight into 1Password, or move existing ones there while every provider and deploy keeps working.',
          points: [
            'Nothing is cached: the value is read at the moment something uses it',
            'Sharing a 1Password item shares where it lives; each teammate opens it with their own 1Password',
            'Test the linked vault connection on the selected machine from Saved Secrets',
            'If 1Password needs installing or unlocking, Happier says so and how to fix it',
          ],
          pic: { html: ONEPASSWORD_SHEET, ar: 1.15, w: 520, alt: 'An OpenRouter key linked from 1Password: no copy kept in Happier, opened with Touch ID on a Mac and a service account on a build box.' },
        },
        {
          id: 'env-secrets',
          flip: true,
          eyebrow: 'Deployment secrets',
          title:
            'Lock each deploy key to the one server that runs your app',
          text: 'Use saved secrets for build and runtime variables, registry sign-in, backup storage, domain certificates and read-only database access. Each one is encrypted for the exact server install that uses it, build keys never reach the running app, and an agent can ask for a key while you choose the real one. <a class="sec-inline-link" href="/features/deployments">See deployments →</a>',
          points: [
            'Before you rotate or delete a secret, see everything that uses it',
            'Removing a secret applies on the next launch, or right away with Stop now',
            'Agents and connected tools can never read a deploy key',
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
      id: 'boundaries',
      eyebrow: 'Who can see what',
      title: 'Know who holds the key, and what removing access does',
      lede: 'Every way of sharing says who ends up with the key and what stopping it takes back, before you confirm. Here are the three you will use most, side by side.',
      html: boundariesHTML(),
    },

    {
      type: 'tabs',
      id: 'secrets-tabs',
      eyebrow: 'Reveal, audit and tokens',
      title: 'People see everything. Automation gets only what it needs.',
      railLabel: 'Reveal, sharing, devices and tokens',
      items: [
        {
          id: 'reveal-history',
          label: 'Reveal and history',
          icon: 'lock',
          title:
            'Confirm before revealing, hide it again on its own, log every view',
          text: 'Hidden values always show the same number of dots, so even the length stays private. Revealing asks you first, hides again when you look away, and records who, when, on which device and whether it was copied. Agents can never reveal a value.',
          pic: {
            ...DETAIL_REVEALED,
            alt: 'A shared registry token: who has the value, and its reveal history with who showed it, when and on which device.',
          },
        },
        {
          id: 'e2ee-switch',
          label: 'What you were given',
          icon: 'devices',
          title:
            'See what a shared secret is used for, and stop using it in one tap',
          text: 'When someone shares a secret with you, you see what of yours uses it and can stop at any time. The owner sees whether each person is ready, and can fix a share that is not, without breaking anything that uses it.',
          pic: {
            ...DETAIL_RECIP,
            alt: 'A secret someone shared with you, the things of yours that use it, and Stop using it.',
          },
        },
        {
          id: 'share-sheet',
          label: 'Share sheet',
          icon: 'team',
          title:
            'Share with people, teams or groups, and see exactly what they get',
          text: 'Giving someone a saved secret tells you up front that they can see and copy it. Team accounts and pools are shared for use instead, so teammates work with them without ever holding the key.',
          pic: {
            ...SHARE_SECRET,
            alt: 'Share sheet for a registry token: Let them use it, or Give them the value.',
          },
        },
        {
          id: 'team-broker',
          label: 'Team accounts',
          icon: 'cube',
          title: 'Run shared AI accounts with limits, in Happier and beyond',
          text: 'Share accounts, pools and providers with a team, set rules and daily, weekly or monthly limits, and export usage. Or give tools outside Happier a scoped key. <a class="sec-inline-link" href="/features/teams">See Teams &amp; Sharing →</a>',
          pic: {
            ...PROV_TEAMS,
            alt: 'Providers shared with your teams, with the team each one comes from.',
          },
        },
        {
          id: 'device-security',
          label: 'Device security',
          icon: 'devices',
          title: 'See every signed-in device and cut one off',
          text: 'Your account lists every device signed in, this one first, with when it was last seen. Sign one out and its next request is refused. Sign out everywhere signs out your devices while leaving API tokens running unless you revoke them too. Every new sign-in lands in your Inbox and on your phone with a Sign out button. Signing out stops a device reaching your Home; it does not take back what the device already has.',
          pic: { html: DEVICES_SHEET, ar: 1.15, w: 520, alt: 'Devices: this MacBook, a Pixel 9 and a build box, each with Sign out, and a new sign-in alert.' },
        },
        {
          id: 'api-tokens',
          label: 'API tokens',
          icon: 'key',
          title:
            'Tokens for scripts, CI deploys to one environment, and embedded sessions',
          text: 'Only people can create full-access tokens, each shown once and never stored readable, with an end-to-end encrypted kind for encrypted accounts. CI gets tokens that deploy to one environment, and your backend can issue short-lived tokens for embedded sessions. Assistants you connect sign in through Happier and appear in the same list, with the access you chose. <a class="sec-inline-link" href="/features/cli-sdk">Use them from the CLI and SDK →</a>',
          pic: { html: TOKENS_SHEET, ar: 1.1, w: 520, alt: 'API tokens: two full-access tokens, a CI token for Production and a short-lived embedded-session token.' },
        },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee-seat',
      eyebrow: 'End-to-end encryption',
      title: 'The server holds ciphertext, never your keys',
      lede: 'End-to-end encryption is the default. Your devices hold the keys, and each device can refuse a switch to plaintext, so even a compromised server cannot quietly turn encryption off.',
      people: [
        {
          kind: 'person',
          id: 'you@happier',
          label: 'You',
          sub: 'Holds recovery secret',
        },
        {
          kind: 'person',
          id: 'ari@northstar',
          label: 'Your devices',
          sub: 'E2EE required',
        },
        {
          kind: 'bot',
          id: 'scout',
          label: 'Your Machines',
          sub: 'Pinned install keys',
        },
        {
          kind: 'empty',
          id: 'happier',
          label: 'Happier Home',
          sub: 'Ciphertext only',
        },
      ],
      vows: [
        {
          title: 'Require end-to-end encryption on each device',
          text: 'Require E2EE on a device. If anything tries to switch your Account to plaintext, your other key-holding devices pause until you confirm Keep keys and continue.',
        },
        {
          title: 'Server-sealed is never called end-to-end',
          text: 'Accounts without end-to-end encryption still have sensitive data encrypted at rest on the server, which protects backups, and Happier never calls that end to end.',
        },
        {
          title: 'Spot a new device, sign out the old one',
          text: 'A device list with per-device sign-out and an Inbox alert on every new sign-in mean a lost laptop or an unexpected login is one tap from cut off.',
        },
        {
          title: 'Recovery secret never leaves your device',
          text: 'When you start an end-to-end encrypted Session on a shared Machine, your Home vouches for the Machine’s identity. Your device sends the keys needed for that Session.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More protections',
      title: 'Protections across browsers, SSH hosts and plugins',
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
      eyebrow: 'Under the hood',
      title:
        'Cryptography, account custody, Action parity, and plugin contracts',
      rows: [
        {
          title: 'Cryptography & installation sealing',
          claim:
            'HMAC-SHA512 key derivation, NaCl envelopes, and Ed25519-to-box sealing per Machine installation.',
          body: 'Each Account derives its keys hierarchically, and content travels in TweetNaCl box/secretbox envelopes with its own data key per Session. Deployment bindings are sealed to one Machine installation only after its installation key checks out, and every stored value says explicitly whether it is plain or encrypted; Happier never guesses.',
          specs: [
            ['Derivation', 'Hierarchical HMAC-SHA512'],
            ['Envelopes', 'NaCl box/secretbox · one data key per Session'],
            ['Sealing', 'Ed25519-to-box per Machine installation'],
            ['Redaction', 'Exact-value, scoped to each Session and Run'],
          ],
          code: {
            title: 'How a stored value declares itself',
            html: `<span class="c-dim"># E2EE Account: only your devices hold the key</span>
{ <span class="c-sun">"t"</span>: "encrypted", <span class="c-sun">"c"</span>: "&lt;ciphertext&gt;" }

<span class="c-dim"># Plaintext Account: server-sealed at rest, never called E2EE</span>
{ <span class="c-sun">"t"</span>: "plain", <span class="c-sun">"v"</span>: … }`,
          },
          cap: 'Hierarchical key derivation, NaCl envelopes, and an explicit plain-or-encrypted envelope on every value.',
        },
        {
          title: 'Connected account custody',
          claim:
            'The Home exchanges OAuth codes and returns the result sealed to your device; the daemon opens only what one session needs.',
          body: 'Happier clients never trade a provider code for tokens themselves: the Home exchanges it and returns an encrypted bundle sealed to your client key. On an E2EE Account the stored record is ciphertext only your devices can open. When a session starts, the daemon decrypts the chosen account locally and writes only the auth that backend needs.',
          specs: [
            [
              'Sign-in',
              'Home-side OAuth exchange, sealed back to your client key',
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
      eyebrow: 'Questions',
      title:
        'Straight answers on accounts, vaults, redaction, sharing, and E2EE',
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
          'No. Sign out everywhere invalidates interactive user sessions while leaving automation API tokens running so CI does not break unexpectedly. Revoke individual tokens or use Revoke all API tokens separately.',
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
    text: 'Connect every account once, pool agent accounts so a usage limit hands off to the next one, answer secrets in masked fields, keep your vault in 1Password, and share with your team knowing who holds what.',
    gaTitle: 'Give the next task its key, not your chat.',
    gaText:
      'Connect every account once, pool agent accounts for failover, approve secrets in masked fields, keep your vault in 1Password, and share team credentials with clear boundaries.',
  },
};
