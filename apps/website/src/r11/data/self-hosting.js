// Self-hosting: your own Happier Home, on your own machine. Live scenes (../scenes/self-hosting) tell it with a small house on two legs, a
// jelly and its mould, wardrobes, a jumper, changing cabins, a whistle and an old tree. Styles: /features/self-hosting.css.
//
// What the page may say: Personal Home data is unencrypted at rest so local search works, and so is its backup archive; Home ownership
// governs and never decrypts; prebuilt images carry SQLite and Postgres (MySQL builds from source); unlinking changes future sign-ins only.
// No environment names or release tags in the story. Who signs in, and how, belongs to /features/managed-sign-in.
import * as A from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as cabins from '../scenes/self-hosting/cabins.js';
import * as jelly from '../scenes/self-hosting/jelly.js';
import * as jumper from '../scenes/self-hosting/jumper.js';
import * as stones from '../scenes/self-hosting/stones.js';
import * as tree from '../scenes/self-hosting/tree.js';
import * as walk from '../scenes/self-hosting/walk.js';
import * as wardrobes from '../scenes/self-hosting/wardrobes.js';
import * as whistle from '../scenes/self-hosting/whistle.js';
import { said } from '../shared/said.js';

// 1x exports of a 1440 window. Each crop ends where the app has a gap; none shows a person's or a computer's real name.
const pane = (id, h, y = 70, rest = {}) => ({ r11: `self-hosting/${id}`, size: [1440, 940], density: 1, crop: [630, y, 630, h], ...rest });
const HC_SERVER = pane('hcServer-A', 522);
const HC_SIGNIN = pane('hcSignin-RA', 612, 70, { size: [1440, 1500] });
const HC_DATA = pane('hcData-D', 460);
const HC_FEATURES = pane('hcFeatures-A', 481);
const HC_OVERVIEW = pane('hcOverview-top', 376, 70, { size: [1440, 450] });
const HC_PEOPLE = { r11: 'self-hosting/hcPeople-PD', size: [390, 844] };

/** Home administration, Policies: who may create an account and how data is stored, in the app's own words. */
const POLICIES = A.sheet('Policies', 'Who can sign in, who can join, and how data is stored', `
  ${A.group({ title: 'New accounts', rows: [
    A.row({ g: 'user', title: 'Who can create an account', right: A.seg(['Anyone', 'Invitation only', 'Nobody'], 1) }),
    A.row({ g: 'key', title: 'Anonymous sign-up', sub: 'An account with only a recovery key and no email', right: A.toggle(false) }),
  ] })}
  ${A.group({ title: 'Encryption', rows: [
    A.row({ g: 'lock', title: 'Storage policy', sub: 'Applies after restart', right: A.seg(['Required E2EE', 'Optional', 'Plaintext only'], 0) }),
  ] })}`);
const HOME_CLI = {
  title: 'Your Home from the terminal',
  copy: 'happier home status',
  html: `<span class="c-sun">$</span> happier home create
<span class="c-sun">$</span> happier home status --json
<span class="c-sun">$</span> happier home backup
<span class="c-sun">$</span> happier home verify-backup &lt;archive&gt;
<span class="c-sun">$</span> happier home restore &lt;archive&gt;
<span class="c-sun">$</span> happier home relocate --target user@my-vps`,
};
const POLICY_FILE = {
  title: 'policy.json',
  copy: '{\n  "schemaVersion": 1,\n  "organization": "Northstar Studio",\n  "supportUrl": "https://it.northstar.example",\n  "home": {\n    "url": "https://home.northstar.example",\n    "locked": true\n  }\n}',
  html: `{
  <span class="c-sun">"schemaVersion"</span>: 1,
  <span class="c-sun">"organization"</span>: "Northstar Studio",
  <span class="c-sun">"supportUrl"</span>: "https://it.northstar.example",
  <span class="c-sun">"home"</span>: {
    "url": "https://home.northstar.example",
    "locked": true
  }
}`,
};
/** Quiet links under a scene: [where to, what it says]. */
const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span class="arrow" aria-hidden="true">→</span></a>`).join('')}</p>`;

export default {
  look: 'scenes',
  styles: ['scenes', 'said'],
  docs: 'https://docs.happier.dev/self-hosting',

  hero: {
    layout: 'center',
    title: 'Run your own Home.<br>Keep every byte.',
    lede: 'Start a private Home with one command and no open ports, on your laptop, a server or the little box under the stairs. Or run it on Docker and Kubernetes for your whole company.',
    scene: walk.html,
    mount: walk.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Runs on the infrastructure you already trust',
      items: [
        { mark: 'docker', label: 'Docker & Compose' },
        { mark: 'postgres', label: 'PostgreSQL' },
        { mark: 'linux', label: 'Linux & Proxmox' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'cloudflare', label: 'Cloudflare Tunnel' },
        { mark: 'github', label: 'GitHub sign-in' },
      ],
    },

    {
      type: 'custom',
      id: 'personal-home',
      title: 'Back up your Home.<br>Then let the cat in.',
      lede: 'One command keeps a verified copy, another puts it back. If your Home ever lands on the floor, you make the same one again.',
      html: `<article id="personal-home-lifecycle">${jelly.html}</article>${facts([
        ['A Home in one command', 'Run <code>happier home create</code> on your laptop, or add <code>--ssh</code> to set one up on any VPS. There are no ports to open and no certificates to manage.'],
        ['Back it up', '<code>happier home backup</code> writes a verified archive of everything in it. Anyone who has the archive can read it, so keep it somewhere you trust.'],
        ['Put it back', '<code>happier home restore</code> checks the archive first, and rolls back if anything fails.'],
        ['Move house', '<code>happier home relocate</code> moves it to a new server whenever you like.'],
      ])}${said('selfhost', { cls: 'said--by' })}`,
      mount: jelly.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'go-back',
      title: 'The update went wrong?<br>Step back.',
      lede: 'The version you had stays where it is until the new one has answered. So on update day, nobody has to hold their breath.',
      html: `${stones.html}${facts([
        ['It never started?', 'If an update fails before the new version was started, the one you had comes back by itself, and Happier tells you why.'],
        ['It started, and hangs?', 'If the new version started and doesn’t answer, press Go back. Happier says from when the copy of your data is and what would be lost, and asks first.'],
        ['Nothing is thrown away early', 'Your present data is kept until the version before answers again. If going back fails, you have lost nothing.'],
        ['From a terminal, too', '<code>happier relay host install --go-back</code> does the same. Once the new version has answered, the update is finished and there is no way back. A Home on PGlite keeps no such copy: there you try the update again.'],
      ])}`,
      mount: stones.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'home-administration',
      label: 'Home administration',
      items: [
        {
          id: 'home-console',
          wide: true,
          title: 'Run your Home from the app,<br>not from config files',
          text: 'Open Home administration on desktop, web, or phone. The Overview shows only what needs attention, and every setting tells you whether it applies right away or after a restart. Manage people, sign-in, and settings right there.',
          points: [
            'Claim ownership with a one-time code, with no first-signup race',
            'You can’t accidentally lock out the last owner',
            'Settings fixed by your deployment stay locked and clearly marked',
          ],
          pic: {
            ...HC_SERVER,
            crop: [352, 62, 966, 818],
            mcrop: [630, 70, 630, 522],
            alt: 'Server settings in Home administration, marking which apply live and which are fixed by the deployment.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'reach',
      title: 'No open ports.<br>You still get in.',
      lede: 'Your phone and laptop reach your Home from anywhere, through an encrypted tunnel. From the street, it’s a house without a front door.',
      html: `${wardrobes.html}${facts([
        ['An encrypted tunnel by default', 'Your devices and your Home find each other. You don’t need a domain, a TLS certificate or a rule in your router.'],
        ['Prefer your own setup?', 'Use Tailscale, a Cloudflare Tunnel, or plain HTTPS. Reachability shows which way a new device takes.'],
        ['See your work in progress', 'Open a dev server from your machine on your phone, through your own Home.'],
      ])}`,
      mount: wardrobes.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'topology-sim',
      title: 'Start on one container.<br>Scale to a cluster.',
      lede: 'It’s the same Happier in every size. Three common setups, each with the command that starts it.',
      html: jumper.html,
      mount: jumper.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'privacy-seat',
      title: 'You run the Home.<br>What people write stays theirs.',
      lede: 'Choose how your Home stores data. It never quietly changes: every Home declares one storage policy up front. By default, owning the Home lets you govern it, never read what people wrote.',
      html: `${cabins.html}${facts([
        ['End-to-end encrypted, the default', 'Your Home stores only ciphertext. It can’t read transcripts, diffs, or secrets, and neither can its owner.'],
        ['Each account chooses', 'Accounts choose encrypted or plain mode when the operator enables opt-out. Changing mode applies to new sessions without rewriting older ones.'],
        ['Plain and searchable', 'Optional local or server plaintext where you manage encryption at the infrastructure layer. Credentials and sensitive settings stay sealed at rest.'],
      ])}${more(['/security', 'How the encryption works'], ['/security#post-quantum', 'Post-quantum-ready encryption'])}`,
      mount: cabins.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'linked-homes',
      title: 'Got a new phone?<br>Your Homes come running.',
      lede: 'Sign in on a new phone or laptop and choose <b>Find your Homes</b>. Every Home you linked to your Happier sign-in appears in the list, ready to open and approve.',
      html: `<article id="find-homes">${whistle.html}</article><article id="unlink-sign-in">${facts([
        ['Only the ones you linked', 'A Home asks you to sign in before it shows anything. Opening one connects this device the same way as adding it by hand.'],
        ['Or add one yourself', 'Choose Add a Home from your account menu: connect with a pairing link or QR code, enter its address, or set one up on a server over SSH.'],
        ['Unlink delegated sign-in', 'Stop signing in to a Home through your Happier account. The next sign-in uses the Home’s own sign-in.'],
        ['Only future sign-ins change', 'Devices already signed in keep working until they sign out.'],
      ])}</article>`,
      mount: whistle.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'retention',
      title: 'See what would go.<br>Then let it go.',
      lede: 'Keep everything forever, or clean up on a schedule. A dry run shows exactly what would go before anything does.',
      html: `${tree.html}${facts([
        ['A rule for each kind of data', 'Set retention for sessions, subagent transcripts, usage events and runs separately. Each one is kept forever or deleted after the days you choose.'],
        ['Pinned stays', 'Pinned sessions are always kept, however old they are.'],
        ['Count first', 'Run a dry run whenever you like. The results show how much of each kind would be deleted, and nothing is.'],
      ])}`,
      mount: tree.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      title: 'People, sign-in and policies, all from the app',
      railLabel: 'Home administration views',
      items: [
        {
          id: 'overview',
          label: 'Overview',
          icon: 'pulse',
          title: 'Only what needs you',
          text: 'Email that isn’t set up, an update for your Home, a setting fixed by your deployment: the Overview lists what needs attention and takes you to the page that solves it.',
          pic: { ...HC_OVERVIEW, alt: 'Home administration Overview, showing only what needs attention.' },
        },
        {
          id: 'people',
          label: 'People & roles',
          icon: 'team',
          title: 'Bring people in safely. Offboard them cleanly.',
          text: 'Hand out admin roles, sign a device out or sign out everywhere, withdraw delegated sign-in for future sign-ins, or disable an account. Ownership transfers are checked first.',
          pic: {
            ...HC_PEOPLE,
            alt: 'Account detail sheet on a phone with Sign out everywhere, Disable, and Delete.',
          },
        },
        {
          id: 'signin',
          label: 'Sign-in providers',
          icon: 'key',
          title: 'Add a sign-in provider, test it, then turn it on',
          text: 'Connect your identity provider in the app, with no redeploy. <a href="/features/managed-sign-in">See company sign-in</a>, with certificates and managed devices.',
          marks: [
            { mark: 'okta', label: 'Okta' },
            { mark: 'azure', label: 'Entra ID' },
            { mark: 'github', label: 'GitHub' },
            { mark: 'workos', label: 'WorkOS' },
          ],
          pic: {
            ...HC_SIGNIN,
            alt: 'Sign-in provider setup in Home administration with Test sign-in.',
          },
        },
        {
          id: 'features',
          label: 'Features & activity',
          icon: 'gauge',
          title: 'Switch features on or off, and see who changed what',
          text: 'Every feature and limit lives in one list, with a clear reason when something is unavailable. Home Activity records admitted Team and operator events with actor, resource, action and outcome.',
          pic: {
            ...HC_FEATURES,
            alt: 'Feature switches in Home administration.',
          },
        },
        {
          id: 'policies',
          label: 'Policies & laptops',
          icon: 'lock',
          title: 'Set who can join, and lock down company laptops',
          text: 'Policies decide who joins and how data is stored, and ask before letting just anyone in. One policy file pins company laptops to your Home.',
          pic: { html: POLICIES, ar: 1.5, w: 600, alt: 'Home Policies: new accounts by invitation only, and the storage policy set to Required E2EE.' },
        },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Your server, your data, your rules',
      items: [
        {
          icon: 'server',
          href: '#personal-home',
          title: 'A Home in one command',
          text: 'On your laptop or any VPS, with no ports to open.',
        },
        {
          icon: 'devices',
          href: '#home-console',
          title: 'Run it from the app',
          text: 'People, sign-in, and settings without editing config files.',
        },
        {
          icon: 'lock',
          href: '#privacy-seat',
          title: 'Owners govern, never decrypt',
          text: 'Running the Home never hands you anyone’s keys.',
        },
        {
          icon: 'key',
          href: '/features/managed-sign-in',
          title: 'Company sign-in',
          text: 'Your identity provider, or a certificate on each work device.',
        },
        {
          icon: 'database',
          href: '#topology-sim',
          title: 'Grows with you',
          text: 'From one container to a Kubernetes cluster.',
        },
        {
          icon: 'pulse',
          href: '#ops-tabs',
          title: 'Ready for operators',
          text: 'Dashboards, alerts, retention, and laptop policies.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'The operational details, already handled',
      items: [
        {
          icon: 'pulse',
          title: 'Prometheus &amp; Grafana',
          text: 'Ready-made dashboards and alert rules ship with the server.',
        },
        {
          icon: 'server',
          title: 'Proxmox in one line',
          text: 'A helper script sets up a container that starts on boot.',
        },
        {
          icon: 'gauge',
          title: 'Tunable rate limits',
          text: 'Per-account and per-IP limits you can fit to your traffic.',
        },
        {
          icon: 'browser',
          title: 'Local previews on your phone',
          text: 'Open a dev server from your machine, through your own Home.',
        },
        {
          icon: 'phone',
          title: 'iOS Live Activities',
          text: 'Lock Screen updates with your own push key or Happier’s push relay.',
        },
        {
          icon: 'apps',
          title: 'Run the pieces your way',
          text: 'Host the web app on its own, or the server under systemd.',
        },
        {
          icon: 'lock',
          title: 'Company certificates',
          text: 'Trust your own certificate authority; private links stay out of logs.',
          href: '/features/managed-sign-in#certificates',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'Manage your Home from the CLI',
          text: 'Point the CLI and SDK at your own Home to sign in, pair Machines, and script the same actions as the app.',
        },
        {
          icon: 'sessions',
          href: '/features/sessions',
          title: 'Sessions stay on your Home',
          text: 'Start, resume, and steer Sessions from any device, with your Home as the meeting point.',
        },
        {
          icon: 'rocket',
          href: '/features/servers',
          title: 'Set up the server too',
          text: 'Provision and harden the VPS itself with Servers.',
        },
        { icon: 'machines', href: '/features/machines#handoff', title: 'Move a session to another machine', text: 'Hand a running session to a different computer and keep going where you left off.' },
        { icon: 'gauge', href: '/features/usage-limits', title: 'Automatic account failover', text: 'When an account hits its limit, the session carries on with the next account in your pool.' },
        { icon: 'team', href: '/features/teams', title: 'Teams on your own Home', text: 'Invite people, share sessions, machines and model accounts, and sync a Team from your directory.' },
        { icon: 'lock', href: '/security', title: 'How the encryption works', text: 'What your Home can and cannot read, and how keys reach a new device.' },
        { icon: 'factory', href: '/enterprise', title: 'Rolling out to an organisation', text: 'Shared sandboxes, managed desktops, approval gates and brokered keys for many teams.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'The details operators ask about',
      rows: [
        {
          title: 'Home & relay CLI',
          claim:
            'Every Home command takes a lock and can stream JSON for your scripts.',
          body: 'Every Home command takes a lock and can stream JSON for your scripts.',
          specs: [
            [
              'Home',
              '<code>happier home create · backup · restore · relocate · erase</code>',
            ],
            [
              'Relay host',
              '<code>happier relay host install · status · uninstall</code>',
            ],
            ['Remote access', '<code>happier relay access configure</code>'],
          ],
          pic: { code: HOME_CLI },
          cap: 'Create, back up, restore, and move a Home from the CLI.',
        },
        {
          title: 'Docker & Kubernetes',
          claim:
            'Non-root images on Docker Hub and GHCR, plus plain Kubernetes manifests.',
          body: 'Non-root images on Docker Hub and GHCR, plus plain Kubernetes manifests.',
          specs: [
            ['Image', '<code>happierdev/relay-server</code>'],
            ['Databases', 'SQLite and PostgreSQL built in; MySQL from source'],
            ['Migrations', 'Their own job, run before deploy'],
            ['Storage on AWS', 'IAM roles for S3, no static keys'],
          ],
          pic: {
            ...HC_SERVER,
            alt: 'Server settings with values fixed by the deployment.',
          },
          cap: 'Non-root images and plain manifests.',
        },
        {
          title: 'Scaling & observability',
          claim: 'API and worker replicas share live traffic through Redis.',
          body: 'Add API and worker replicas as you grow; a measured setup of two of each serves 6,000 machines.',
          specs: [
            ['Measured', '6,000 machines on 2 API + 2 workers'],
            ['Redis', '6.2 or newer, with a minimal ACL'],
            ['Dashboards', '4 Grafana dashboards, 8 alert rules'],
            ['Logs', 'Structured JSON'],
          ],
          pic: {
            ...HC_DATA,
            alt: 'Data and observability controls in Home administration.',
          },
          cap: 'Redis-backed replicas and ready-made dashboards.',
        },
        {
          title: 'Laptop policy file',
          claim:
            'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; a broken file fails closed.',
          body: 'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; a broken file fails closed.',
          specs: [
            [
              'macOS',
              '<code>/Library/Application Support/Happier/policy.json</code>',
            ],
            ['Linux', '<code>/etc/happier/policy.json</code>'],
            ['Windows', '<code>Program Files\\Happier\\policy.json</code>'],
            ['Not covered', 'Browser and phone apps'],
          ],
          pic: { code: POLICY_FILE },
          cap: 'One policy file for macOS, Linux, and Windows.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Straight answers',
      items: [
        [
          'What’s the difference between a Personal Home and a Team Server?',
          'A Personal Home runs on one machine with SQLite and local files. A Team Server uses PostgreSQL and S3-compatible storage, and can scale out across replicas.',
        ],
        [
          'Do I need a domain, a TLS certificate, or open ports?',
          'No. <code>happier home create</code> keeps the server private and connects your devices through an encrypted tunnel. Tailscale works too if you prefer private HTTPS.',
        ],
        [
          'Can the Home owner read my encrypted sessions?',
          'No. Owners and admins manage people, policies, and sign-in. With end-to-end encryption, keys stay on your devices and the Home stores only ciphertext.',
        ],
        [
          'How do backups and moving to a new server work?',
          '<code>happier home backup</code> writes a verified archive, <code>happier home restore</code> rolls back if anything fails, and <code>happier home relocate</code> moves your Home to a new server. Personal Home local data can stay unencrypted on disk for local search; for encrypted off-site backups with customer-held recovery material, see <a href="/plans#addons">Backup Vault</a>.',
        ],
        [
          'Can I move a light stack to the full server?',
          'The hstack migration copies chat data from a PGlite light stack to PostgreSQL. It preserves Session IDs and refuses Team-linked Sessions. Follow the <a href="https://docs.happier.dev/hstack/server-flavors#migrating-between-flavors-light--full">migration guide</a> and back up the matching keys with the database so you can <a href="https://docs.happier.dev/self-hosting/encryption">restore encrypted data</a>.',
        ],
        [
          'Where can I see what my Home costs to run?',
          'On a Home with paid plans enabled, the owner can open Economics in the Home console to review revenue and costs, including fixed costs and metered usage, and to see how many subscriptions started, ended and still pay each month. Use Plans to manage what the Home offers.',
        ],
        [
          'Which sign-in providers work?',
          'Any OpenID Connect provider, such as Okta, Entra ID, Auth0 or Keycloak, plus GitHub, WorkOS for SAML, and certificates your gateway checks. <a href="/features/managed-sign-in">See how company sign-in works</a>.',
        ],
        [
          'How does it scale across servers?',
          'Run API and worker replicas behind a load balancer with sticky sessions, connected through Redis. Our reference setup handles 6,000 connected machines on two API and two worker replicas.',
        ],
        [
          'Can I lock company laptops to our Home?',
          'Yes. Install <code>policy.json</code> on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup to pin your Home, block personal Homes, turn off features, and set defaults. <a href="/features/managed-sign-in#devices">Work phones can follow it too</a>.',
        ],
        [
          'What license is the server under?',
          'The server source is public under the Functional Source License (FSL) and free to self-host for your team or business. The Happier apps, CLI, daemon and core Voice use the MIT license; screen guidance and Voice computer control are included in builds with the separate source-available visual feature.',
        ],
      ],
    },
  ],

  close: {
    title: 'Own your Home. Keep the workflow.',
    text: 'Start with one command on a single machine, or run plain Kubernetes manifests for your whole team.',
    gaTitle: 'Own your Home. Keep the workflow.',
    gaText:
      'Start with one command on a single machine, or run plain Kubernetes manifests for your whole team.',
  },
};
