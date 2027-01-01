// Teams: who is in, what each of them can see, steer and use, and what stays private. Live scenes (../scenes/teams) tell it with things
// everybody knows: a table, a fridge, dust sheets, a piano, cats, an aquarium, bags, hats, a magnifying glass, a camp, an ice cream van, a photo.
//
// Two chapters are the App itself, quiet between strong ones: Team Sessions and the Team’s cloud computers.
//
// What the page may say: a key is shown both ways it is shared, brokered (it stays on the custodian's Machine) and direct (a Saved Secret,
// end to end encrypted for its recipient); external API traffic is not end-to-end encrypted; limits stop the next request, not the current
// one; an outage of the directory removes nobody. No seat prices (they are on /plans). Signing in, certificates and managed devices belong
// to /features/managed-sign-in, a newcomer's first day step by step to /use-cases/onboard-an-engineering-team. Styles: /features/teams.
import * as A from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as aquarium from '../scenes/teams/aquarium.js';
import * as bags from '../scenes/teams/bags.js';
import * as camp from '../scenes/teams/camp.js';
import * as cats from '../scenes/teams/cats.js';
import * as clouds from '../scenes/teams/clouds.js';
import * as dj from '../scenes/teams/dj.js';
import * as fridge from '../scenes/teams/fridge.js';
import * as hats from '../scenes/teams/hats.js';
import * as lens from '../scenes/teams/lens.js';
import * as photo from '../scenes/teams/photo.js';
import * as piano from '../scenes/teams/piano.js';
import * as sheets from '../scenes/teams/sheets.js';
import * as table from '../scenes/teams/table.js';
import { mountTeamSessions, teamSessionsHTML } from '../scenes/teams/team-sessions.js';
import * as van from '../scenes/teams/van.js';

// 2x WebP exports in r11/media/teams/ (sanitized: zero personal names, zero hdev, zero purple 'new' pills).
const INVITES       = { r11: 'teams/invites',           size: [2880, 1880], crop: [1298, 150, 1208, 1220] };
const MEMBERS       = { r11: 'teams/members-roster',    size: [2880, 1880], crop: [1320, 250, 1222, 1360] };
const TEAM_SETTINGS = { r11: 'teams/team-settings',     size: [2880, 1880], crop: [1290, 850, 1224, 640] };
const TEAM_DEFAULTS = { r11: 'teams/team-defaults',     size: [2880, 1880], crop: [884, 300, 1722, 1090] };
const HOME_ADMIN    = { r11: 'teams/home-admin',        size: [2880, 1880], crop: [1290, 330, 1240, 1170] };

/** Quiet links under a scene: [where to, what it says]. */
const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span class="arrow" aria-hidden="true">→</span></a>`).join('')}</p>`;

// What the app shows for a Team model account used outside Happier, in its own words (teamsTranslations externalApi).
const { sheet } = A;

const EXTERNAL_API_SHEET = sheet('Anthropic Team account', 'Shared credential · Northstar Studio', `
  ${A.group({ title: 'External API access', desc: 'Use this provider from compatible tools outside Happier.', rows: [
    A.row({ g: 'm:claude', title: 'Happier sessions', sub: 'Private through Happier' }),
  ] })}
  ${A.group({ title: 'API keys', rows: [
    A.row({ g: 'key', title: 'Release scripts', sub: 'Assigned to Jules · expires 12 Feb 2027', meta: 'Last used 3 h ago' }),
    A.row({ g: 'key', title: 'Ben’s editor', sub: 'Needs Ben’s Team sign-in first', right: A.btn('Authorize key') }),
    A.row({ g: 'key', title: 'Nightly CI', sub: 'Assigned to Release captain · no expiry', meta: 'Never used' }),
  ] })}
  <div class="aui-key"><b>Save this key now</b><small>It will not be shown again.</small><span class="aui-chip">${A.masked(22)}</span></div>
  <p class="aui-note">Requests from outside tools pass through your Home, so they are not end-to-end encrypted. Happier records how many requests each key makes.</p>
  <div class="aui-acts">${A.btn('Revoke every key', 'danger')}${A.btn('Create key', 'primary')}</div>`);

// The technical ledger (#under-the-hood) keeps the raw routes for builders.
const EXTERNAL_API_CODE = {
  title: 'External broker API · /api/provider-broker/v1',
  copy: 'curl https://home.example.com/api/provider-broker/v1/chat/completions -H "Authorization: Bearer $HAPPIER_TEAM_KEY" -H "Content-Type: application/json" -d \'{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"Summarize this diff"}]}\'',
  html: `<span class="c-dim"># OpenAI- &amp; Anthropic-compatible endpoints via Bearer or x-api-key</span>
<span class="c-sun">$</span> curl https://home.example.com/api/provider-broker/v1/chat/completions \\
    -H <span class="c-sun">"Authorization: Bearer $HAPPIER_TEAM_KEY"</span> \\
    -H "Content-Type: application/json" \\
    -d '{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"Review diff"}]}'

<span class="c-dim"># Supported routes</span>
POST /api/provider-broker/v1/responses
POST /api/provider-broker/v1/chat/completions
POST /api/provider-broker/v1/messages
POST /api/provider-broker/v1/messages/count_tokens
GET  /api/provider-broker/v1/models

<span class="c-dim"># Honest scope: Not end-to-end encrypted. Request counts only.</span>`,
};

const LEDGER_CLI_CODE = {
  title: 'Happier CLI · Teams, Credentials & Governance',
  copy: 'happier teams list --json',
  html: `<span class="c-sun">$</span> happier teams members list --team northstar --json
<span class="c-sun">$</span> happier session access grant set --session fix-checkout-retries --user jules --level steer
<span class="c-sun">$</span> happier session public-link create --session fix-checkout-retries --expires 7d --max-uses 50
<span class="c-sun">$</span> happier credentials limits set --credential anthropic-team --scope member --daily-requests 250
<span class="c-sun">$</span> happier secrets shared list --team northstar --json
<span class="c-sun">$</span> happier machines presets list --team northstar --json
<span class="c-sun">$</span> happier home audit list --limit 25 --json`,
};

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Bring everyone to the table.<br>Keep your own keys.',
    lede: 'Share sessions, machines, credentials and setups with your team, securely and on your terms. Steer the same live session together, lend machines, and have <a href="/use-cases/onboard-an-engineering-team">a new engineer working on day one</a>.',
    scene: table.html,
    mount: table.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Signs in with your identity provider · shares your agents, models, and compute',
      items: [
        { icon: 'lock', label: 'OIDC' },
        { mark: 'azure', label: 'Microsoft Entra' },
        { icon: 'key', label: 'WorkOS SSO' },
        { mark: 'github', label: 'GitHub' },
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'anthropic', label: 'Anthropic' },
        { mark: 'openai', label: 'OpenAI' },
        { mark: 'hetzner', label: 'Hetzner' },
        { mark: 'digitalocean', label: 'DigitalOcean' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'onepassword', label: '1Password' },
      ],
    },

    {
      type: 'custom',
      id: 'share',
      title: 'Share almost everything.<br>Just put a label on it.',
      lede: 'You can share sessions, discussions, boards, machines, sandbox presets, model accounts, secrets, workflows and project setups. Press one and read its note.',
      html: `${fridge.html}${facts([
        ['With whom you like', 'A person, a Group, the whole Team or a friend, at the level you pick. Search people, groups, or teams, and add them.'],
        ['Steering isn’t approving', '“Jules can approve permission requests” is its own switch. It is separate from Can steer, and off until you turn it on. <a href="/use-cases/two-weeks-off">Somebody who says yes while you’re away</a>.'],
        ['Take it back', 'Change a level or remove somebody in the same place. It counts from their next request.'],
        ['More readers than you thought?', 'If a room has grown since you wrote your message, it isn’t posted. You see who can read it now, and then you decide.'],
      ])}`,
      mount: fridge.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'grants',
      title: 'What you didn’t share<br>stays covered.',
      lede: 'See exactly who can see, steer and use each thing. Sharing a session never shares the machine it runs on, and lending a machine never shares your keys.',
      html: sheets.html,
      mount: sheets.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'together',
      title: 'Run agents together.<br>Approvals stay yours.',
      lede: 'Everyone in a shared session works at their own level, on the same agent, at the same moment. When it needs a yes, it waits for you.',
      html: `${piano.html}${facts([
        ['Can view', 'Reads along live, nothing more. Ben sees every turn arrive, and asks Maya for Can steer to write too.'],
        ['Can steer', 'Sends prompts, queues follow-ups, stops Runs and cancels responses in the Session. Its approvals still go to whoever started the session.'],
        ['Admin', 'Also manages who has access.'],
        ['Approving, person by person', 'Allow once, Always allow or Deny stays with you unless you hand that over. While it waits, everyone keeps reading, and Jules can queue a follow-up.'],
      ])}`,
      mount: piano.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'follow',
      title: 'Share a session.<br>Wake nobody.',
      lede: 'Everyone on the Team can open it. Who hears about it, and how much, is up to each of them.',
      html: `${cats.html}${facts([
        ['Four follow levels', 'Everything interrupts whenever something happens. Important, only when something needs attention, fails or stalls. Quiet waits in the Inbox. Not following hears nothing.'],
        ['Sharing signs nobody up', 'Shared sessions start at Not following. Following never changes who can open the session.'],
        ['Post one update', 'Next to Send and Ask, Post update tells everyone following, each at their own level. <a href="/use-cases/across-time-zones">Lisbon stops, Singapore goes on</a>.'],
        ['Sessions follow, too', 'A lead session in the same Home can follow another and gets its updates on the next turn, without inheriting extra access or keys. <a href="/features/agents#orchestrate">See orchestrator sessions</a>'],
      ])}`,
      mount: cats.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'team-sessions',
      title: 'See what your team works on<br>before you do it twice.',
      lede: 'Open Team Sessions to scan active shared work, see who is responsible, open a linked Discussion or step in when a teammate hands the session over.',
      html: teamSessionsHTML(),
      mount: mountTeamSessions,
    },

    {
      type: 'custom',
      id: 'public-links',
      title: 'Let a client look in.<br>Through the glass.',
      lede: 'Show a session to a client or an outside reviewer with a read-only link that expires. They read along, even without signing in, and can’t touch a thing.',
      html: `${aquarium.html}${facts([
        ['How long, how often', 'Choose 7 days, 30 days, or never, and 10, 50, or unlimited opens. Regenerate or delete the link at any time, and it is over for everyone.'],
        ['They agree first', 'With consent on, viewers see who shared it and choose Accept and view. Their IP address and browser are then recorded for 90 days. With consent off, Happier notes only when the link was opened, and by which account if they are signed in.'],
        ['Looking is all it does', 'Public links are read-only. Viewers can’t approve anything and never borrow your credentials. Embedded visuals load without reaching the network.'],
        ['Team policy holds', 'Your Team’s external-sharing rule gates creating or widening links.'],
      ])}`,
      mount: aquarium.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'team-setup',
      title: 'Their first day?<br>The bag is packed.',
      lede: 'A new teammate gets the tools, access and defaults you chose for their role, in one click. No .env files, no setup wiki.',
      html: `${bags.html}${facts([
        ['They see it first', 'Everything the Team shares with them, what applies to their account, and what still needs setting up on their machine. Every default shows where it came from, and they can change it unless the Team fixed it.'],
        ['It stops only for them', 'For a sudo password, answered privately, or a GitHub code. If a step fails, Retry picks up from that step. The finished setup becomes their defaults in New Session.'],
        ['No keys passed around', 'Keys arrive as broker access or references. A missing key names the repo that needs it, nothing is guessed. Find existing clones keeps their local changes.'],
        ['Set once by an admin', 'Under <b>What new members get</b>. <b>Preview as a member</b> shows it the way they will see it.'],
      ])}`,
      mount: bags.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'day-one',
      label: 'A new teammate’s first day',
      items: [
        {
          id: 'invite',
          flip: true,
          title: 'Prepare it once. Everyone after starts&nbsp;ready.',
          text: 'Invite someone by link, email or QR code. They get the tools, repositories and defaults you chose, and a first task to send, on their own computer.',
          points: [
            '<b>You choose what they get</b> and see it the way they will, before you invite anyone.',
            '<b>Their own work stays put.</b> A checkout they already have is kept as it is.',
          ],
          link: { href: '/use-cases/onboard-an-engineering-team', label: 'Follow a new engineer’s first day →' },
          pic: { ...INVITES, alt: 'Team invitations: two sent by email and one link, each with its role and expiry, and finished ones below.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'team-context',
      title: 'Every Team session starts<br>with the same context.',
      lede: 'Attach documents to a Team Project and every session there starts with them.',
      html: `${facts([
        ['Attaching never grants access', 'Each person gets document access separately. In Northwind web, a Team Project of Kestrel Labs, teammates can read the brand voice guide, and only Maya can open the client contract.'],
        ['Three kinds of permission', 'Collaborators can steer, clients get a read-only link, and runtime approvals stay with two people, Maya and Dana. A client link never approves a tool.'],
        ['Changes apply at the next request', 'Removing someone takes effect the next time they open or start work.'],
      ])}${more(['/features/sessions#project-context', 'How Project Context works'])}`,
    },

    {
      type: 'custom',
      id: 'settings-levels',
      title: 'Set it where it belongs.<br>See whose choice counts.',
      lede: 'Choose how your agents work for yourself, a Team, a project, a preset or just one step. The closest choice counts, and the screen says whose it is.',
      html: `${hats.html}${facts([
        ['Take yours back', 'Remove your choice and the next one counts again. What somebody else set stays as it was.'],
        ['A Group is nearer than the Team', 'On-call can have a choice of its own. If you’re in two Groups that don’t agree, neither counts, and the Team’s does.'],
        ['Fixed means fixed', 'A Team can suggest a value or fix it. When it is fixed, everybody can read who set it and whom to ask. If your company fixes one too, the company’s counts.'],
        ['Say it in the chat', '“In this project, always show me the plan first” is kept for that project, with Undo. “Show me the plan first” counts once.'],
        ['Work that runs keeps its settings', 'A change counts from the next start. Look, language, keyboard and your own notifications are always yours.'],
        ['From the company to one project', 'A company can suggest or require something for all its computers, and a project can have rules of its own. <a href="/enterprise#who-decides">The whole company</a>. <a href="/features/projects#own-rules">One project</a>'],
      ])}`,
      mount: hats.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'collaboration',
      label: 'Team defaults and Groups',
      items: [
        {
          id: 'session-policy',
          flip: false,
          title: 'Decide what new Sessions do on day&nbsp;one',
          text: 'Set Team-wide defaults so new Sessions start Private, Shared, or Always shared at Can steer, choose whether newcomers see history From joining or Earlier too, and organize people into flat Groups like "On-call" or "Mobile" synced straight from your directory.<span id="defaults"></span>',
          points: [
            '<b>Team &amp; Group managed defaults.</b> Preselect model, Machine placement, connected service, permission mode, and approval profile, always showing where each choice came from.',
            '<b>Defaults guide. Fixed ones hold.</b> Managed defaults preselect without locking, so everybody can still change them. What must hold, <a href="#settings-levels">the Team fixes</a>. Shared approval profiles only tighten.',
            '<b>External sharing rules.</b> Set external sharing to Allowed, Team admins only, or Disabled, with a preview whenever a Session’s Primary Team changes.',
            '<b>Groups &amp; history horizon.</b> Put a newcomer in the Release Group with history set to From joining so they see new Team shares without retroactive access to older grants.',
          ],
          pic: { ...TEAM_SETTINGS, alt: 'Team Settings, Sharing: New sessions set to Private, Shared, or Always shared, Sharing outside the Team, and New members see From joining or Earlier too.' },
          cap: 'New-session sharing, external sharing, and history for newcomers, set once per Team.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'encryption',
      title: 'The Home runs the Team.<br>Encrypted Session content stays private.',
      lede: 'Home admins manage membership, identity and policies. For end-to-end encrypted Sessions, decryption keys stay with the people and Machines granted access. The Home can read content stored in plaintext mode.',
      html: `${lens.html}${facts([
        ['Prepare encrypted access', 'An authorized online keyholder prepares encrypted Team access after the invite is accepted, showing Ready, Needs preparing, or Setup required.'],
        ['Encrypted labels too', 'Group names, shared credentials, API keys, and Machine Pools stay encrypted and re-key automatically when members join.'],
        ['Never falls back to plaintext', 'Encrypted Session sharing stays locked until recipient envelopes are ready, never silently downgrading to plaintext.'],
        ['Protected Session content', 'On encrypted Accounts, Happier encrypts supported Session content end to end. A Home admin role alone does not grant access to it.'],
      ])}`,
      mount: lens.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'shared-compute',
      title: 'A computer for everyone.<br>The token stays yours.',
      lede: 'Publish a few presets once. Members launch their own sandboxes from New Session, on your team server or in the cloud, and nobody needs a cloud token.',
      html: `${camp.html}${facts([
        ['A shared team server', 'A Team admin connects one Hetzner server and publishes a preset. Each session runs in its own Docker sandbox, enrolled to the member who started it; they can delete what they created. Each preset sets how many sandboxes run at once and how long they live. <a href="/features/machines#topology">See every place a session can run</a>'],
        ['Cloud sandboxes on demand', 'A preset can create a Vercel, Daytona or E2B sandbox when a member presses Send, and decides when it is removed. Members only ever see their own sandbox. It starts with the credential broker off. <a href="/features/machines#lazy-start">See how a cloud sandbox starts</a>'],
        ['A whole server, for people you trust', 'Can use runs sessions, Can manage administers. Each guest gets a separate Linux user, and the commits of their turns carry their own Git name. The owner sees a work summary and can stop any job. For isolation, members launch their own sandbox. <a href="#share">What else you can share</a>'],
        ['Tokens stay with the custodian', 'Hetzner, Vercel and Daytona tokens never leave the custodian’s machine. Members launch; nobody copies a token. Remove someone and their next launch is refused; work already running finishes.'],
      ])}`,
      mount: camp.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'team-clouds',
      title: 'Every cloud computer.<br>One list.',
      lede: 'Connect the cloud account your Team already pays. Members start computers there without seeing the key, and you see each of them: whose it is and how long it has run.',
      html: `${clouds.html}${facts([
        ['You say how much', 'How many hours each member gets a month, how many computers run at once and in which size, and the most the Team spends in a day and in a month. A single member can have other hours.'],
        ['Pause a provider', 'New computers start at the next one in your order. What already runs there goes on.'],
        ['Somebody forgot one?', 'Stop or delete it from any device, your phone included.'],
        ['Hours, never words', 'You see hours and estimated cost. What a private session says stays private.'],
      ])}`,
      mount: clouds.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'forgotten',
      title: 'Forgotten, and still running?<br>Happier finds it.',
      lede: 'What you rent by the hour is easily left on. Once an hour, Happier looks for cloud computers it started that belong to nobody any more.',
      html: `${dj.html}${facts([
        ['It asks the provider', 'Happier compares the provider’s own list with what it knows. What nobody here knows any more stands under No Happier record, with its age and what it costs.'],
        ['You hear about it once', 'One notice in the Inbox, for the people who look after the Team’s cloud account.'],
        ['Exactly this one', 'Delete asks first, then removes that one computer and the files still on it. Nobody else’s is touched. <a href="/use-cases/cut-the-cloud-bill">How one was found</a>.'],
        ['Where it works', 'With E2B and Boat. At every other provider, you stop and delete computers in the list above.'],
      ])}`,
      mount: dj.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'keys',
      title: 'Share the account.<br>Keep the key.',
      lede: 'Teammates run models on your account while the key stays on your machine. Share a key only if you want to, and pick how.',
      html: `${van.html}${facts([
        ['Brokered, the default', 'For model accounts and API keys. The key never leaves the machine that holds it, here Maya’s Mac: requests in, answers out. Jules runs Claude Sonnet on the Team account, and sk-ant-•••• is never shown.'],
        ['Checked on every request', 'Allowed models, reasoning effort and per-person limits. Remove someone and their next request stops.'],
        ['Direct encrypted share', 'When someone truly needs the value. You choose it per share; nothing turns direct on its own. A Saved Secret is sealed for each person and opened on their devices; your Home keeps the sealed copy and never reads it. A copy someone already made can’t be recalled, so the sheet says so.'],
        ['No key at all', 'Teammates can sign in with their own accounts; every sharing choice is optional. <a href="/features/shared-access">Models, deployments, databases and computers without the key</a>, or <a href="/features/secrets#boundaries">compare every way to share a key</a>'],
      ])}`,
      mount: van.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'brokered-credentials',
      label: 'Brokered model credentials and External broker API',
      items: [
        {
          id: 'credentials',
          wide: true,
          title: 'You decide what it serves.',
          text: 'Decide what a shared model account serves, and who uses it. Share a connected account, a pool of accounts or a model source with the whole Team or selected members, then decide which models, how much reasoning effort and which sessions can use it. The usage view shows who used how much, by day.',
          points: [
            '<b>Pick what it serves.</b> Choose the allowed models and reasoning effort; models Happier has not checked yet are labeled as such.',
            '<b>Pick where it works.</b> Any session you allow, only sessions in this Team, or sessions this Team can see.',
            '<b>Test it first, keep it up.</b> Test a shared credential before members rely on it, and run the broker on one machine or across a pool.',
          ],
          pic: { real: 'team.credential-usage', crop: [806, 425, 1268, 1083], alt: 'Shared credential usage and broker policy controls.' },
          cap: 'Brokered credentials keep raw keys on the custodian’s Machine while enforcing policy.',
        },
        {
          id: 'external-api',
          flip: true,
          title: 'Use your Team’s models from scripts, editors and CI',
          text: 'Give a script, an editor or a CI job its own API key for a Team model account. External API traffic passes through your Home (not end-to-end encrypted) and enforces request-count limits only. Each key is shown once, can expire after 30 days, 90 days or a year, and changes apply at the next request or admission. When your Team requires company sign-in, the person a key is assigned to authorizes it first.<span id="usage-activity"></span>',
          points: [
            '<b>Works with what you use.</b> OpenAI Responses and Chat Completions, Anthropic Messages, token counting and the model list.',
            '<b>Clear about encryption.</b> Outside tools are not end-to-end encrypted: their requests pass through your Home, and limits count requests.',
            '<b>Usage, CSV &amp; Activity audit.</b> Track brokered usage by person, key, model, Session, and Machine; export formula-safe CSV; and audit every admin change in Activity without logging prompts or secrets.',
          ],
          pic: { html: EXTERNAL_API_SHEET, ar: 0.9, w: 500, alt: 'External API access for the Anthropic Team account: Happier sessions stay private, three API keys (one waiting for its member to authorize), a new key shown once, and Revoke every key.' },
          cap: 'Each outside tool gets its own key, and the model account’s key never leaves Maya’s machine.',
        },
      ],
    },

    {
      type: 'contrast',
      id: 'limits',
      title: 'Limits that hold.',
      lede: 'Set them per credential, per member, per Group, or per person. These limits can apply at the same time. When a limit is reached, the next brokered or external API request is blocked. Calls already in progress finish. Direct delivery bypasses limits. A cost limit requires a price for every allowed model, and unknown spend is marked incomplete.',
      columns: [
        { label: 'Monthly', items: ['Reported cost for the whole credential'] },
        { label: 'Daily', items: ['Requests for each member'] },
        { label: 'Weekly', items: ['Tokens for the Mobile Group'] },
      ],
    },

    {
      type: 'custom',
      id: 'company-directory',
      title: 'People join and leave<br>with your directory.',
      lede: 'Connect WorkOS or your GitHub organization and its groups become Groups in your Team. Or let people join by invitation, or when they first sign in.',
      html: `<article id="directory-sync">${photo.html}${facts([
        ['Roles stay yours', 'Only a Team owner makes someone an owner or admin.'],
        ['An outage removes nobody', 'Access ends only when your directory says so.'],
        ['Ask for company sign-in', 'Before anyone starts, moves or shares Team work.'],
      ])}${more(['/features/managed-sign-in', 'Set up company sign-in'])}</article>`,
      mount: photo.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'governance',
      title: 'Decide how work starts,<br>and who runs the&nbsp;Home.',
      lede: 'Set defaults once, look after members over time, and run the Home itself from the app. Settings for work laptops and phones are part of <a href="/features/managed-sign-in#devices">Company sign-in</a>.',
      railLabel: 'Defaults and administration',
      items: [
        {
          id: 'precedence',
          label: 'Clear default precedence',
          icon: 'plan',
          title: 'Clear default precedence',
          text: 'Locked policy always wins: what your company or your Team has fixed. Otherwise the closest choice counts: this request → the step or Workflow → the Bot → the preset → your own for the project (personal project) → the project → you (member) → Group (skipped if Groups disagree) → Team → Home → unlocked policy.',
          pic: { ...TEAM_DEFAULTS, alt: 'Session defaults for the Acme team showing Machine, Agent, permission mode, model, and the credential each runs through.' },
          cap: 'Every default shows where the choice came from.',
        },
        {
          id: 'lifecycle',
          label: 'Member lifecycle & invitations',
          icon: 'team',
          title: 'Member lifecycle & invitations',
          text: 'Suspend and reactivate members without losing Group assignments, remove cleanly while preserving authorship, transfer Managed by to a directory, or archive and restore Teams.',
          pic: { ...MEMBERS, alt: 'A member of the Team: role, Groups, session history, encrypted access that needs preparing, and Suspend or Remove.' },
          cap: 'Suspend, reactivate, remove, or archive cleanly while preserving authorship.',
        },
        {
          id: 'home-admin',
          label: 'Home administration & audit',
          icon: 'homes',
          title: 'Home administration & audit',
          text: 'Claim Home ownership with a 15-minute code, set Who can join (Self-service / Invitation only / Closed) and Team creation (Anyone / Admins / Nobody), Sign out everywhere, Disable accounts, and inspect Home Activity.',
          pic: { ...HOME_ADMIN, alt: 'Home Policies: the sign-in methods, and who can create an account (Anyone, Invitation only, Nobody).' },
          cap: 'Full Home governance for self-hosted operators and organization admins.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And the small things a growing team needs.',
      items: [
        { icon: 'team', title: 'Friends & @username sharing', text: 'Share directly with accepted friends outside your Teams via @username search.' },
        { icon: 'browser', title: 'Share deep links', text: 'Paste a link in chat to jump teammates straight to the right Session and sheet.' },
        { icon: 'target', title: 'Assigned-to-me follows', text: 'Sessions where you are Responsible automatically follow at Important.' },
        { icon: 'chat', title: 'Encrypted Discussions', text: 'Bring teammates and agents into shared rooms with their own audience.', href: '/features/discussions' },
        { icon: 'bot', title: 'Shared Bot attribution', text: 'See asked by, answered by, and using, with requester confirmation on outward writes.', href: '/features/bots' },
        { icon: 'review', title: 'Share Reviews, Tasks & Artifacts', text: 'Share Reviews, Artifacts (Can read / Can use / Can edit / Admin), Project Context documents (with separate document access), Tasks, and collections.', href: '/features/reviews' },
        { icon: 'machines', title: 'A running session on a colleague’s computer', text: 'Move it there with its files, and take it back later. What can’t come along is said before you press.', href: '/features/machines#handoff' },
        { icon: 'homes', title: 'Teams across multiple Homes', text: 'Work across company and personal Homes; unreachable Homes show last known data. Find linked Homes on a new device.', href: '/features/self-hosting#linked-homes' },
        { icon: 'server', title: 'Per-worktree ports & services', text: 'Run parallel checkouts per project without port collisions across teammates.', href: '/features/servers' },
        { mark: 'muse', title: 'Muse is brokered-only', text: 'Share Muse accounts with your Team through the broker with zero key exposure.' },
        { icon: 'gauge', title: 'Effort mismatch guidance', text: 'If an agent cannot use an allowed reasoning effort, Happier shows both sets clearly.' },
        { icon: 'lock', title: 'Sandboxes start broker-off', text: 'Sandbox guests launch with the credential broker off by default to prevent leaks.', href: '/features/servers' },
        { mark: 'hetzner', title: 'Hetzner, DigitalOcean, Fly & Docker', text: 'Back Team Machine presets with your own cloud accounts or Docker hosts.', href: '/features/servers' },
        { icon: 'workflow', title: 'Unattended Team CI tokens', text: 'Renew Team API tokens cleanly for CI pipelines without manual rotation.', href: '/features/workflows' },
        { icon: 'subagents', title: 'Shared Task contributions', text: 'Work on a shared Task from your own Session or Crew. You choose whether the lead sees the work or only your report.' },
        { icon: 'apps', title: 'Team-owned reusable setup', text: 'Give the Team its own Roles, Presets and Workflows. Everyone starts from the same setup, and it stays when someone leaves.' },
        { icon: 'clock', title: 'Usage & access-log retention', text: 'Usage history stays until the Home sets an age. Public-link access logs are kept for 90 days by default.' },
        { icon: 'check', title: 'Cloud hours in every seat', text: 'Each paid seat includes 30 standard cloud computer hours a month (preview, may change). Admins see hours and cost, never what a private Session says.', href: '/plans' },
        { icon: 'server', title: 'Your Team’s own cloud account', text: 'Connect the provider your Team already pays. Members start cloud computers there without seeing the key, you set the hours for each member, and one list shows every computer with its hours and cost.', href: '/features/machines' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Everything here has a command, too.',
      rows: [
        {
          title: 'Typed Actions & CLI',
          claim: 'Full CLI parity across app, CLI, and MCP',
          body: 'Every Team, member, Group, credential, secret, Machine preset, and Home governance operation is a typed Action across app, CLI, and MCP.',
          specs: [
            ['CLI', 'happier teams · credentials · secrets · session access · machines presets · home audit'],
            ['Bearer custody', 'Invite links show only on the approving person’s screen, never to agents'],
            ['Approval', 'Destructive and membership mutations require human confirmation'],
            ['Machine summary', 'Shows all active jobs on a shared Machine to its custodian'],
          ],
          code: LEDGER_CLI_CODE,
          cap: 'Typed Actions across app, CLI, and MCP with human confirmation on mutations.',
        },
        {
          title: 'Credential broker & external API',
          claim: 'Brokered by default, honest limits',
          body: 'Raw keys stay on the custodian’s Machine by default, with optional disclosed direct delivery and OpenAI/Anthropic-compatible external endpoints.',
          specs: [
            ['Delivery', 'Brokered (default) · Direct (disclosed)'],
            ['External API', '/api/provider-broker/v1 (/responses, /chat/completions, /messages, /models)'],
            ['Limits', 'Enforced on next brokered request; external API tracks request counts only'],
            ['Exports', 'Formula-safe CSV generated on the keyholding client'],
          ],
          code: EXTERNAL_API_CODE,
          cap: 'Brokered delivery keeps raw keys local; external API tracks request counts only.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Common questions about Teams & Sharing',
      items: [
        [
          'Can a Home admin or Team owner read our encrypted Sessions?',
          'No. On end-to-end encrypted accounts, Home admins govern membership, identity, and policies, not your Session keys. Recipient key envelopes are prepared directly on keyholding members’ devices.',
        ],
        [
          'If I give a teammate Can steer on my Session, can they approve bash commands on my laptop?',
          'No. Runtime permission approval is a separate per-person switch ("Can approve runtime permission requests"). Without it, teammates can send prompts and queue follow-ups, while every tool approval still comes to you. Requests you type yourself in a shared Session can still use your own private Sessions, Discussions and documents, while guest turns cannot.',
        ],
        [
          'Can I share a Session with someone outside my Team?',
          'Yes, if your Team’s external-sharing policy allows it. You can share directly with accepted Friends (@username) or create a read-only public link with expiry, max uses, consent logging, and a no-network view.',
        ],
        [
          'Can I share a connected account with a friend?',
          'Open Share on a connected account you own and pick an accepted friend alongside Teams. Choose Let them use it or, when supported, Give them the value. The account appears in their catalog with Shared by and your name. The share stays active after unfriending. Remove the person in the same Share sheet to stop new requests and delivery through Happier. They can still read a copy they already received.',
        ],
        [
          'What does a new Team member see from before they joined?',
          'Your Team’s history policy decides whether new members see Sessions From joining or Earlier too. An authorized online keyholder prepares encrypted Team access after the invite is accepted.',
        ],
        [
          'What happens when someone leaves our company or is suspended?',
          'Suspending a member stops future access while keeping their Group assignments intact if you reactivate them. Changes apply at the next request or admission. Removing a member cascades Group memberships and membership-lifetime grants, blocks new Machine preset creations, and preserves prior authorship.',
        ],
        [
          'Can our developers use Team model credentials from other editors or scripts?',
          'Yes. Create an External API key to call /api/provider-broker/v1 (OpenAI Responses, Chat Completions, and Anthropic Messages). Note that External API traffic is not end-to-end encrypted, enforces request-count limits only, and does not record cost.',
        ],
        [
          'Can our Team pay for cloud computers with its own provider account?',
          'Yes. An owner or admin connects one or more providers with the Team’s key and puts them in order. Members pick the Team in New Session, and the entry says that the Team pays its own provider. You set how many hours each member gets a month and the most the Team spends in a day and in a month, see every running and stopped computer with its hours and estimated cost, and stop or delete one from any device. Usage keeps these hours apart from those of your plan.',
        ],
        [
          'Whose name is on the commits when I work on a colleague’s computer?',
          'Yours. When you ask an agent for something in a colleague’s session, the commits of that turn carry the Git name and email from your own Settings, never the owner’s. They travel sealed to the computer that runs the session. If you haven’t set a name, Git refuses the commit instead of using somebody else’s.',
        ],
        [
          'Can a Team decide a setting so that nobody changes it?',
          'Yes. A Team can suggest a value, which everybody may change, or fix it. A fixed value counts before every other choice, and people can read who set it and where to ask for a change. Work that is already running keeps the choices it started with. Your look, language, keyboard and own notifications can’t be fixed by anybody.',
        ],
        [
          'Is a shared Machine a security sandbox?',
          'No. Shared Machines are for people you trust. Happier offers separate Linux users per guest and gives the custodian a full work summary with stop controls, while Can manage never lets an admin attach to another person’s terminal.',
        ],
        [
          'What if somebody leaves with the only key to a shared result?',
          'Before the last person who can open it leaves the Team, Happier names the result and asks them to pass the key on. A leaked key can be replaced first. If the Team’s last key is lost for good, the person who had it can start a new one, after a warning that says how many Team items stay locked.',
        ],
        [
          'Can I turn Teams off on my self-hosted Home?',
          'Yes. Teams, shared credentials, external API, session sharing, public links, Machine Pools, and Friends each have explicit server feature switches.',
        ],
        [
          'How are Team seats priced?',
          'Self-hosted Teams are free for any size. Visit our Plans page for Happier Cloud Team details.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/accounts/teams',
    title: 'Bring your team into one Home',
    text: 'Start a Team on Happier Cloud or self-host your own Home. Share live Sessions, Machines and brokered model credentials on your terms.',
    gaTitle: 'Bring your team into one Home',
    gaText: 'Install Happier and share live Sessions, Machines, and brokered model credentials with your team.',
  },
};
