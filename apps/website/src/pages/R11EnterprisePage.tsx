import { ENTERPRISE_DEPLOY_URL, ENTERPRISE_DOCS_URL } from '../data/enterprise';
import { Island } from '../islands';
import { NAMED_AGENTS } from '../r11/agentRoster';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11Layout } from '../r11/components/R11Layout';
import { TEAM_PRICING_SUMMARY } from '../r11/data/cloudPlans';
import ENTERPRISE_DEMOS from '../r11/data/enterprise.js';
import { computeTopologyHTML } from '../r11/engines/compute-topology.js';
import { extrasListHTML, heroFigureHTML, spotlightsHTML, tabsBlockHTML } from '../r11/editorialRenderer';

const FAQ_PLUS_SVG = (
    <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
    >
        <path d="M12 5v14M5 12h14" />
    </svg>
);

const CONTACT_HREF = 'mailto:hello@happier.dev?subject=Happier%20for%20our%20company';
const CLOUD_HREF = 'https://cloud.happier.dev/';
const SELF_HOST_HREF = 'https://docs.happier.dev/self-hosting/self-host-runtime';
const IDENTITY_DOCS_HREF = 'https://docs.happier.dev/self-hosting/auth-enterprise-identity';

/** The page's sections carry the site's calm sky, as the page's layout mood does. */
const PAGE = { sky: 'calm', palette: 'daybreak' };

/** The hero's proof: a real Discussion where teammates and agents decide together, with the same Discussion on a phone (the
 *  Discussions page's own captures, through the shared hero figure). */
const HERO_FIG_HTML = heroFigureHTML(
    {
        desk: {
            r11: 'discussions/room-hero',
            size: [2880, 1880],
            crop: [0, 0, 2880, 1880],
            alt: 'A Happier Discussion: Ana, Ben and you decide a retry cap with Claude Code and GPT-6 Sol, while a Release Bot draft waits for you to post it.',
        },
        phone: {
            phone: 'discussion.hero-phone',
            alt: 'A Discussion on a phone: teammates and agents reply, and a Bot’s draft waits for you to post it.',
        },
        cap: 'Teammates, agents and a Bot decide in one Discussion; the Bot’s draft waits until you post it.',
    },
    PAGE,
);

/** #together: what a teammate can do in a shared session. */
const TOGETHER_POINTS = [
    {
        icon: 'sessions',
        title: 'See shared work first',
        text: 'Open Team Sessions to see which shared tasks are active and who is responsible, so two engineers do not fix the same bug twice. Each teammate picks their own follow level.',
    },
    {
        icon: 'lock',
        title: 'Choose what is shared',
        text: 'Set new Team sessions to Private, Shared or Always shared. Organize people into Groups and choose whether newcomers see earlier shared sessions or start from joining.',
    },
    {
        icon: 'check',
        title: 'Steer without handing over approvals',
        text: 'Grant Can view, Can steer or Admin per person, Group or Team. Steering lets a colleague guide the next turn; approving tool runs stays with you unless you delegate it.',
    },
    {
        icon: 'chat',
        title: 'Discuss beside the session',
        text: 'Open a Session Discussion with teammates and agents so implementation decisions stay attached to the work, or reply from Slack, email, Discord and Telegram.',
    },
];

/** #hosting: who can read a shared session, wherever the Home runs. */
const KEY_PATH = [
    { icon: 'team', who: 'You & authorized teammates', can: 'Decrypt', note: 'Your devices hold the keys', tone: 'yes' },
    { icon: 'homes', who: 'Happier Home', can: 'Encrypted Session content', note: 'Syncs ciphertext and runs membership and policy', tone: 'no' },
    { icon: 'machines', who: 'Execution machine', can: 'Sees what it runs', note: 'Reads what is sent to it to run the agent', tone: 'run' },
];
const WHERE = [
    {
        id: 'cloud',
        title: 'Happier Cloud',
        tag: 'Built in Switzerland · Happier Cloud hosted in the EU',
        text: 'Nothing to install or keep running: start a team, invite people and connect your machines.',
        href: CLOUD_HREF,
        label: 'Start a team',
    },
    {
        id: 'self',
        title: 'Your own servers',
        tag: 'Free · the same features',
        text: 'Run the Home inside your network on one Docker container with SQLite, or on Kubernetes with Postgres, S3 and Redis.',
        href: SELF_HOST_HREF,
        label: 'Self-host guide',
    },
];

/** #why, under the hero: what a company gains, one line each, each jumping to the section that shows it. The same feature
 *  list owner as every feature page (editorialRenderer `extrasListHTML`); titles and sentences are HTML. */
const WHY = [
    {
        icon: 'apps',
        title: 'Design, launch and deploys beside the code',
        text: 'Designers, marketers and operators work in the same project as the engineers and their agents, so context is not lost between tools.',
        href: '#workspace',
    },
    {
        icon: 'sessions',
        title: 'Nobody fixes the same bug twice',
        text: 'See who is responsible for each shared fix, and steer a teammate’s agent without taking over their laptop.',
        href: '#together',
    },
    {
        icon: 'agent',
        title: 'Any agent, any model, any machine',
        text: 'Claude Code, Codex, Cursor and the rest run on shared sandboxes, your servers or laptops, under the same rules.',
        href: '#compute',
    },
    {
        icon: 'lock',
        title: 'Encrypted on your devices',
        text: 'Encrypted Accounts protect supported Session content end to end. Your Home can read content stored in plaintext mode.',
        href: '#hosting',
    },
    {
        icon: 'check',
        title: 'Your sign-in, your rules',
        text: 'SSO and directory sync, approvals per action and machine, and managed computers configured with policy.json.',
        href: '#governance',
    },
    {
        icon: 'key',
        title: 'Model keys never handed out',
        text: 'Members run models through a shared account while the key stays on one machine, with limits per person.',
        href: '#credentials',
    },
];

/** The machines lane's compute map (one owner for this diagram), framed for an organisation: a shared team server with a
 *  sandbox per session, cloud sandboxes members start from presets, and developer laptops. Mounted by R11AgentsIsland.
 *  Capacity and lifetime are set per preset (managed machine presets), so the facts say that rather than a fixed rule. */
const COMPUTE_MAP_HTML = computeTopologyHTML({
    id: 'ent',
    initial: 'team',
    label: 'Where your team’s sessions run',
    detail: {
        team: {
            title: 'A shared team server, one sandbox per session',
            text: 'An admin connects one server and publishes a preset. Members start sessions from New Session, each session runs in its own Docker sandbox enrolled to that member, and the server’s keys stay with the admin.',
            facts: ['Members start sandboxes from presets the Team approved', 'Each preset sets how many sandboxes run at once and how long they live', 'Remove someone and their next launch is refused'],
            link: { href: '/features/teams#shared-compute', label: 'How Teams share compute' },
        },
        cloud: {
            title: 'Cloud sandboxes members start on demand',
            text: 'A Team preset can create a Vercel, Daytona or E2B sandbox for one session when a member presses Send. The provider token stays on the custodian’s machine; members only ever see their own sandbox.',
            facts: ['Created on Send; the preset decides when it is removed', 'Enrolled to the member who started it', 'No cloud token handed to members'],
            link: { href: '/features/machines#lazy-start', label: 'How a cloud sandbox starts' },
        },
    },
});

type Mark = { mark?: string; icon?: string };
const MarkCanvas = ({ mark, icon }: Mark) =>
    mark ? (
        <canvas data-mark={mark} data-size={16} aria-hidden="true" />
    ) : (
        <canvas data-dot-icon={icon} data-size={16} aria-hidden="true" />
    );

type SessionRow = Mark & { title: string; status: string; st: 'run' | 'wait' | 'boot' };

/** A session row in the compute map's own anatomy (compute-topology.css `.ctp-sess`): mark, title, status. */
const Session = ({ row }: { row: SessionRow }) => (
    <li className="ctp-sess" data-st={row.st}>
        <span className="ctp-sess__mark">
            <MarkCanvas mark={row.mark} icon={row.icon} />
        </span>
        <span className="ctp-sess__t">{row.title}</span>
        <span className="ctp-sess__st">{row.status}</span>
    </li>
);

const ON_DEMAND: ReadonlyArray<SessionRow> = [
    { mark: 'docker', title: 'Review the checkout PR', status: 'Running · Ana · Docker on acme-shared', st: 'run' },
    { mark: 'e2b', title: 'Fix the flaky upload test', status: 'Running · Ben · E2B sandbox', st: 'run' },
    { mark: 'vercel', title: 'Try the Postgres 17 migration', status: 'Starting · You · Vercel sandbox', st: 'boot' },
];

type Place = Mark & { name: string; sub: string; tag: string };
/** Shared hosts and personal laptops side by side, as the Machines list shows them. */
const PLACES: ReadonlyArray<Place> = [
    { mark: 'hetzner', name: 'hz-build', sub: 'Build host · Ana, Ben and 4 more', tag: 'Shared' },
    { mark: 'digitalocean', name: 'do-ci-2', sub: 'CI runner · Platform Team', tag: 'Shared' },
    { mark: 'apple', name: 'maya-mbp', sub: 'Maya’s laptop', tag: 'Personal' },
];

type Ownership = Mark & { label: string; value: string; code?: boolean };
const YOURS: ReadonlyArray<Ownership> = [
    { icon: 'server', label: 'Your infrastructure', value: 'happier.acme.internal · Kubernetes, Postgres, S3' },
    { icon: 'key', label: 'Your key', value: 'Made on your devices, never by the Home' },
    { icon: 'lock', label: 'Your policy', value: '"permissionCeiling": "acceptEdits"', code: true },
];

type Way = { id: string; title: string; text: string; href: string; label: string; fig: 'demand' | 'places' | 'yours'; alt: string };

/** Three ways to run, each shown as a small picture instead of a list: sandboxes per session, one host or a laptop, and
 *  the parts you own. */
const WAYS: ReadonlyArray<Way> = [
    {
        id: 'sandboxes-on-demand',
        fig: 'demand',
        title: 'Ephemeral and team sandboxes on demand',
        text: 'Each session gets its own sandbox from a Team preset, on a shared server or on Daytona, E2B, Vercel, Modal or Fly, and nobody is handed the provider token.',
        href: '/features/machines',
        label: 'Machines and sandboxes',
        alt: 'A Team preset running three sessions, each in its own sandbox: Docker on a shared server, E2B and Vercel.',
    },
    {
        id: 'hosts-or-laptops',
        fig: 'places',
        title: 'A shared build host or developer laptops',
        text: 'Connect Hetzner or DigitalOcean build servers in your cloud or VPC, open folders on Coder workspaces and SSH hosts, and keep engineers’ own laptops in the same workspace.',
        href: '/features/servers',
        label: 'Servers',
        alt: 'Machines in one workspace: a shared Hetzner build host, a shared DigitalOcean CI runner and Maya’s MacBook.',
    },
    {
        id: 'run-it-yourself',
        fig: 'yours',
        title: 'Your infrastructure, your key, your policy',
        text: 'Run the Home inside your network, keep encryption keys on your devices, and lock managed desktops to your rules with one policy file.',
        href: '/features/self-hosting',
        label: 'Self-hosting guide',
        alt: 'Your Home on your own Kubernetes cluster, encryption keys created on your devices, and a policy file that locks desktops to that Home.',
    },
];

function WayFigure({ way }: { way: Way }) {
    if (way.fig === 'demand') {
        return (
            <div className="ent-way__fig" role="img" aria-label={way.alt}>
                <p className="ent-way__bar">
                    <span>Preset · Team sandbox</span>
                    <span className="tnum">3 of 8 running</span>
                </p>
                <ul className="ent-way__rows">
                    {ON_DEMAND.map((row) => (
                        <Session key={row.title} row={row} />
                    ))}
                </ul>
            </div>
        );
    }
    if (way.fig === 'places') {
        return (
            <div className="ent-way__fig" role="img" aria-label={way.alt}>
                <ul className="ent-own">
                    {PLACES.map((place) => (
                        <li key={place.name}>
                            <MarkCanvas mark={place.mark} />
                            <b>{place.name}</b>
                            <span>{place.sub}</span>
                            <em data-tag={place.tag}>{place.tag}</em>
                        </li>
                    ))}
                </ul>
            </div>
        );
    }
    return (
        <div className="ent-way__fig" role="img" aria-label={way.alt}>
            <ul className="ent-own">
                {YOURS.map((row) => (
                    <li key={row.label}>
                        <MarkCanvas icon={row.icon} />
                        <b>{row.label}</b>
                        {row.code ? <code>{row.value}</code> : <span>{row.value}</span>}
                    </li>
                ))}
            </ul>
        </div>
    );
}

type Layer = Mark & { name: string; who: string; sets: ReadonlyArray<string>; href?: string };

/** Who decides what: each layer has one owner, from the device up to a single action. */
const LAYERS: ReadonlyArray<Layer> = [
    {
        icon: 'homes',
        name: 'Home',
        who: 'Home owner and admins',
        href: '/features/self-hosting',
        sets: ['Sign-in providers', 'Who may join', 'Who may create Teams', 'Encryption policy', 'Retention', 'Features on or off'],
    },
    {
        icon: 'team',
        name: 'Team',
        who: 'Team owners and admins',
        href: '/features/teams',
        sets: ['Roles and Groups', 'Directory sync', 'Default sharing', 'Sharing outside the Team', 'Shared credentials and limits'],
    },
    {
        icon: 'machines',
        name: 'Machine',
        who: 'Its owner',
        href: '/features/machines',
        sets: ['Who may use it, and at which role', 'Sandbox presets', 'Capacity and lifetime'],
    },
    {
        icon: 'devices',
        name: 'Device',
        who: 'Your MDM, with a policy file',
        sets: ['Locked to your Home', 'Allowed agents', 'Highest permission mode', 'Default settings for new sessions'],
    },
    {
        icon: 'check',
        name: 'Action',
        who: 'The approval policy',
        href: '/features/actions',
        sets: ['Off', 'Ask first', 'Allowed', 'Per agent, automation, voice and CLI', 'Per machine'],
    },
];

/** #governance controls: approvals, data access, sharing defaults and retention beside the account, device and token
 *  controls; each links to where it is explained. */
const CONTROLS = [
    {
        icon: 'check',
        title: 'Production asks first, staging moves on',
        text: 'Every action works from the app, agents, automations, voice, the CLI and MCP. Set each to Off, Ask first or Allowed per machine, and optionally enable the separate opt-in Approval reviewer for routine tool prompts.',
        href: '/features/actions',
    },
    {
        icon: 'database',
        title: 'Data access per database',
        text: 'Choose who may change data in each Environment and set agents to None, Read, or Read and write. Everyone else reads only, and agent writes ask first with the exact SQL.',
        href: '/features/databases',
    },
    {
        icon: 'team',
        title: 'Team sharing defaults',
        text: 'Set whether sessions start private, shared or always shared, who may share outside the Team and who sees Reviews. Archive a Team to stop its access and keep its history.',
        href: '/features/teams',
    },
    {
        icon: 'clock',
        title: 'Retention with a dry run',
        text: 'Set how long the Home keeps inactive sessions, usage records, automation runs and audit history, and count what each rule would delete before it runs.',
        href: '/features/self-hosting',
    },
    {
        icon: 'file',
        title: 'See every admin change',
        text: 'Home Activity records administration and confirmed Machine events with actor, resource, action and outcome, and never logs secret values.',
        href: '/features/self-hosting',
    },
    {
        icon: 'devices',
        title: 'Device sign-ins &amp; offboarding',
        text: 'See every device and terminal signed in to an account and sign them out, with its API tokens if you choose. Suspend an account, and directory sync removes people from Teams.',
        href: '/security',
    },
    {
        icon: 'key',
        title: 'Recovery key',
        text: 'A recovery key restores an encrypted account on a new device. The Home cannot do it for you, because it cannot read your sessions.',
        href: '/security',
    },
    {
        icon: 'terminal',
        title: 'Scoped API tokens',
        text: 'Account tokens carry only the access they were granted, expire when you choose and can be revoked. Team credentials issue their own broker keys.',
        href: '/features/cli-sdk',
    },
    {
        icon: 'lock',
        title: 'See who used each secret',
        text: 'Saved secrets and Team credentials show who used a value and who revealed it, as separate events.',
        href: '/features/secrets',
    },
];

/** #governance deep dives, after the map and the controls: how people sign in (with the directory), and how model keys are
 *  shared without handing them out. */
/** Home Activity: who did what to which resource, and how it ended, for Team, Home and Machine events. */
const ACTIVITY_SPOTS = {
    id: 'home-activity',
    label: 'Home Activity',
    items: [
        {
            id: 'activity',
            eyebrow: 'HOME ACTIVITY',
            title: 'See who changed what across the Home.',
            text: 'Activity records Team membership, Home administration and confirmed Machine events. Each entry names the person, the resource, the action and how it ended, including refusals.',
            points: [
                'Filter by Teams, Home or Machines',
                'Policy changes show beside the requests they allowed or refused',
                'The opt-in Approval reviewer is separate: it answers routine tool prompts, never Action requests',
            ],
            link: { href: '/features/actions#approvals', label: 'Set Action policies' },
            palette: 'indigo',
            disc: '0.3,0.3,0.9',
            pic: { html: ENTERPRISE_DEMOS.HOME_ACTIVITY, ar: 1.15, w: 480, alt: 'Activity for the Northstar Home: an invitation, public links turned off, a machine enrolled, and a refused Action policy change.' },
            cap: 'Four events today, each with its person, resource and outcome.',
        },
    ],
};

const GOV_SPOTS = {
    id: 'governance-spots',
    label: 'Sign-in and model credentials',
    items: [
        {
            id: 'sign-in',
            eyebrow: 'SIGN-IN & DIRECTORY',
            title: 'Sign in the way your company does.',
            text: 'Connect OIDC (Okta, Entra ID, Auth0, Keycloak), WorkOS SSO including SAML through WorkOS, GitHub sign-in with organisation rules, or certificates your proxy verifies with mTLS, and test sign-in safely before changing access. Directory groups such as Release Engineering map to Happier Groups through WorkOS Directory Sync or GitHub organisations.',
            points: [
                'Require membership of any or all GitHub organisations, checked again on the interval you set',
                'Owner and Admin roles are granted by Team owners, never minted by the directory',
                'Decide whether Teams may use the Home’s providers; providers set by your deployment show as read-only',
                'Invite by link or email, or admit people from your directory',
            ],
            link: { href: IDENTITY_DOCS_HREF, label: 'Enterprise identity guide' },
            palette: 'indigo',
            disc: '0.3,0.4,0.9',
            pic: {
                r11: 'self-hosting/hcSignin-RA',
                size: [1440, 1500],
                density: 1,
                crop: [640, 150, 610, 680],
                mcrop: [650, 400, 430, 268],
                alt: 'Sign-in providers for a Home: GitHub sign-in ready, WorkOS needing a client ID, Okta tested, Entra ID needing a retest, Acme SSO set by the deployment, and a GitHub App verified on two organisations',
            },
            cap: 'GitHub, WorkOS and company sign-in for one Home.',
        },
        {
            id: 'credentials',
            eyebrow: 'BROKERED MODEL CREDENTIALS',
            title: 'Share models, not keys.',
            text: 'Share a connected account (Anthropic, OpenAI, Google, OpenRouter or your own gateway) with a Team, a Group or chosen people through Happier’s broker: they run models with it while the key stays on the machine that holds it. When someone truly needs a value, give it as a saved secret, encrypted end to end.',
            points: [
                'Limits per credential, member, Group or person, on requests, tokens or cost',
                'Request policy narrows models, request formats and reasoning effort',
                'Remove someone and their next brokered request stops',
                'Track shared-credential use by person, model or session',
            ],
            fact: 'Brokered by default. Giving someone the value directly is a separate choice, and the share sheet says so.',
            link: { href: '/features/teams#keys', label: 'How key sharing works' },
            palette: 'indigo',
            disc: '0.24,0.32,0.82',
            pic: {
                r11: 'teams/cred-share',
                size: [2880, 1880],
                crop: [880, 80, 1120, 800],
                alt: 'Share sheet for a connected model account: the owner, a friend and a Team at Can use it, with runs going through the owner’s machine',
            },
            cap: 'Teammates use the account through your machine; the key never leaves it.',
        },
    ],
};

type MoreItem = { icon: string; title: string; body: string; href: string };

/** The rest of what a team gets, each a link to the feature page that shows it. */
const MORE_ITEMS: ReadonlyArray<MoreItem> = [
    { icon: 'factory', title: 'Software factory', body: 'Issues, alerts and tickets become reviewed pull requests, and people decide what merges.', href: '/features/software-factory' },
    { icon: 'workflow', title: 'Workflows & Bots', body: 'Repeatable multi-agent jobs on demand, on a schedule or on an event, with approval steps.', href: '/features/workflows' },
    { icon: 'chat', title: 'Discussions & Channels', body: 'People, Bots and agents in one room, linked to Slack, Discord, Telegram, GitHub and email.', href: '/features/channels' },
    { icon: 'review', title: 'Reviews', body: 'Agents, Bots, teammates and engines such as CodeRabbit review a turn, branch or pull request; a double-check step verifies findings, and round two shows what was fixed.', href: '/features/reviews' },
    { icon: 'rocket', title: 'Deployments', body: 'From repository to production with previews, on servers and platforms you choose.', href: '/features/deployments' },
    { icon: 'server', title: 'Servers', body: 'Provision, harden, watch and update your own servers, with every change shown first.', href: '/features/servers' },
    { icon: 'database', title: 'Databases', body: 'Browse, tune and back up databases, with editing and agent access set per Environment.', href: '/features/databases' },
    { icon: 'pulse', title: 'Monitoring', body: 'Health checks and traces; a failing check becomes a session with the evidence attached.', href: '/features/monitoring' },
    { icon: 'gauge', title: 'Usage & cost', body: 'Spend and quotas per account, and account pools that switch when one reaches its limit.', href: '/features/usage-limits' },
    { icon: 'apps', title: 'Plugins, MCP & Code Mode', body: 'MCP servers, skills and plugins, including ones from your private Git repositories, follow each person to every machine.', href: '/features/plugins' },
    { icon: 'terminal', title: 'CLI, API & SDK', body: 'Drive sessions, reviews and workflows from scripts and CI with scoped API tokens.', href: '/features/cli-sdk' },
    { icon: 'agent', title: 'Every coding agent', body: `Claude Code, Codex, Antigravity, OpenCode and ${NAMED_AGENTS.length - 4} more, under the same rules and approvals.`, href: '/agents' },
];

type FaqItem = {
    q: string;
    a: ReadonlyArray<string>;
};

const FAQ_ITEMS: ReadonlyArray<FaqItem> = [
    {
        q: 'Does Happier work with Zero Data Retention (ZDR), Bedrock, Vertex AI, or our private LLM gateway?',
        a: [
            'Yes. Organisations with Zero Data Retention contracts, Amazon Bedrock, Google Cloud Vertex AI, Microsoft Foundry, or an internal LLM gateway often cannot enable vendor-hosted remote-control features because those require storing transcripts on the model vendor’s servers.',
            'With Happier, agent processes run on your own cloud sandboxes, team servers, or developer machines and call the model endpoint you configure. Happier adds no model proxy of its own; a Team’s brokered credentials run through the machine that holds the key. When you self-host the Home, session metadata stays inside your network too. Whether a setup qualifies for ZDR depends on your provider contract and where you run the Home.',
        ],
    },
    {
        q: 'How does end-to-end encryption work with retention and storage policies?',
        a: [
            'Fresh standalone Happier servers default to end-to-end encrypted storage. Clients encrypt supported Session content before upload and the server rejects plaintext writes. The people and machines you give a Session to can read the content you send them.',
            'Retention policies run on session metadata timestamps and activity state, so your server can automatically purge inactive sessions on the schedule you set without ever needing to decrypt a transcript. A dry run counts what each rule would delete first, and changes apply from the next clean-up. Organisations that manage encryption at the infrastructure layer and require server-side indexing can explicitly select that storage policy; on a plaintext session the server can read the transcript.',
        ],
    },
    {
        q: 'How are SSO, offboarding, and mTLS client certificates enforced?',
        a: [
            'Turn off anonymous signup and require OIDC, WorkOS or GitHub organisation sign-in. GitHub organisation membership is checked again on the interval you set, and people who no longer qualify are refused. Directory sync keeps a Team’s membership in step with your directory; SSO alone does not remove people, so pair it with directory sync or removal.',
            'Home admins can suspend an account and sign it out of every device. For device-level trust, terminate mTLS at your reverse proxy using client certificates issued by your MDM and forward the verified identity to Happier with issuer and domain allowlists.',
        ],
    },
    {
        q: 'Do we need a cloud account to use Happier?',
        a: [
            'No. Agents run on machines you already have: your people’s computers and the machines you share with your Team. Connecting your company’s cloud for sandboxes is optional, and that provider bills you directly.',
            'Happier Cloud charges for always-on connections, managed servers, hosted voice, analytics and retention. Metered features stop at your limit. Happier never bills past your plan.',
        ],
    },
    {
        q: 'Can admins read our conversations?',
        a: [
            'Supported Session content is end-to-end encrypted on encrypted Accounts. A Team or Home admin role alone does not grant access to encrypted conversations. The Machine that runs a Session can read what is sent to it.',
            'A self-hosted server can choose plaintext storage instead, if you want server-side indexing; that choice is explicit and stated in the server’s policy.',
        ],
    },
    {
        q: 'What changes in the 0.3 encryption preview?',
        a: [
            'In the 0.3 preview, Happier uses X-Wing (X25519 with ML-KEM-768) key wrapping for verified, eligible recipients and ML-DSA-65 proofs for enrolled Accounts. Messages added to an existing Session after an ordinary upgrade use that Session’s existing key. Copies of a key sealed with X25519 alone keep that protection.',
            'Happier Voice, Always-On inbound payloads and the external model API are processed in transit, and any machine you choose to run a session on sees what is sent to it.',
        ],
    },
    {
        q: 'Is there an audit log?',
        a: [
            'Yes. Home Activity lists admitted Team, administration and confirmed Machine events with actor, resource, action and outcome where available. Secret values never enter those events. Saved secret owners can also see when a hosted worker used a secret, including its service and purpose. Database Workbench records each write.',
            'Audit records follow the Home’s retention rules, which you can preview with a dry run before anything is deleted.',
        ],
    },
    {
        q: 'How far can agents go in our databases?',
        a: [
            'Turn on editing for an Environment and pick the people, Groups or Teams who may change data; everyone else who can open it reads only. Agents are set to None, Read, or Read and write, and every agent write asks first with the exact SQL on the approval card.',
            'Reads run through a read-only database role, and credentials never reach a transcript. Rows and SQL travel end to end encrypted from the machine to your device, and parameter values are never stored on the server, not even in approval history.',
        ],
    },
    {
        q: 'How do brokered model credentials and usage limits protect our API keys?',
        a: [
            'Admins share Anthropic, OpenAI, Google or private gateway connections with a Team or Group through Happier’s broker, with limits on requests, tokens or cost. Bedrock and Vertex AI connect through launch profiles or Claude Code’s own settings.',
            'Brokered use runs through the machine that holds the key, so members never receive it. Each brokered request checks current access and the use recorded so far, so removing someone stops their next request; requests already running at the same moment can take a limit slightly over. Giving someone the value itself is a separate choice, made as an end-to-end encrypted saved secret.',
        ],
    },
    {
        q: 'Can we deploy on Kubernetes and manage desktop apps with MDM?',
        a: [
            'Yes. Start small with one Docker container backed by SQLite, or use the Kubernetes recipe with external Postgres and S3-compatible storage behind your ingress. Add Redis when you run several API replicas.',
            'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup to set or lock the Account service and Home, preselect defaults, list allowed agents, set the highest permission mode, and turn features off.',
        ],
    },
    {
        q: 'Is Happier open source, and can our security team audit the code?',
        a: [
            'Yes. The client, CLI and protocol are MIT-licensed, the self-hosted server is source-available (FSL), and all of it is inspectable in our public repository. We do not claim third-party certifications we do not hold; every security and access control on this page is backed by inspectable code and documentation.',
        ],
    },
];

const ENTERPRISE_PAGE_CSS = `
  /* A quiet line under a call to action. */
  .ent-note {
    margin: 14px 0 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--fg-3);
  }
  .ent-cta-box .ent-note { max-width: 60ch; margin: 0; font-size: 14px; }
  /* The sentence and link that close a section. */
  .ent-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px 28px;
    margin: clamp(22px, 2.4vw, 30px) 0 0;
    font-size: 15px;
    line-height: 1.5;
    color: var(--fg-3);
  }
  .ent-foot > span { max-width: 72ch; text-wrap: pretty; }
  /* #why: the band's label sits as a quiet eyebrow over the six outcomes. */
  .ed .ent-why__h { margin-bottom: clamp(18px, 2vw, 24px); }
  /* #together: the Teams page's shared-session demo, then the four things a teammate can do. */
  .ent-tog { margin-bottom: clamp(28px, 3vw, 44px); }
  .ent-tog-pts + .ent-foot { margin-top: clamp(26px, 2.8vw, 36px); }
  /* #hosting: who can read a shared session, then where the Home runs. */
  .ent-keys { margin: 0; }
  .ent-keys__path {
    list-style: none;
    margin: 0;
    padding: clamp(18px, 2vw, 26px);
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0;
  }
  .ent-keys__path li {
    position: relative;
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr);
    column-gap: 14px;
    row-gap: 3px;
    align-content: start;
    padding: 6px clamp(14px, 2vw, 28px);
  }
  .ent-keys__path li + li { border-left: 1px dashed var(--line-2, var(--line)); }
  .ent-keys__path canvas { grid-row: 1 / span 3; display: block; width: 32px; height: 32px; }
  .ent-keys__path b { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; color: var(--fg); }
  .ent-keys__path em {
    justify-self: start;
    font-style: normal;
    font-size: 12.5px;
    font-weight: 500;
    padding: 2px 9px;
    border-radius: 999px;
    color: var(--fg-2);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .ent-keys__path [data-tone="yes"] em { color: var(--live); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--live) 45%, transparent); }
  .ent-keys__path span { font-size: 13.5px; line-height: 1.45; color: var(--fg-3); text-wrap: pretty; }
  .ent-keys__cap { margin-top: 14px; font-size: 14px; line-height: 1.45; color: var(--fg-3); text-wrap: pretty; }
  .ent-keys__cap b { font-weight: 500; color: var(--fg-2); }
  .ent-where {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    margin-top: clamp(24px, 2.6vw, 36px);
  }
  .ent-where__card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: clamp(20px, 2.2vw, 28px);
    text-align: left;
  }
  .ent-where__tag { margin: 0; font-size: 13px; font-weight: 500; color: var(--fg-3); }
  .ent-where__card h3 { margin: 0; font-size: clamp(20px, 1.7vw, 24px); line-height: 1.2; letter-spacing: -0.022em; color: var(--fg); }
  .ent-where__card > p:not(.ent-where__tag) { margin: 0; font-size: 15px; line-height: 1.55; color: var(--fg-2); text-wrap: pretty; }
  .ent-where__card > a { margin-top: auto; padding-top: 6px; }
  /* Three ways to run: a picture first, then a title, a sentence and a link. */
  .ent-ways {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 16px;
    margin-top: clamp(28px, 3vw, 40px);
  }
  .ent-way {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    padding: 14px 14px clamp(20px, 2vw, 26px);
    text-align: left;
  }
  .ent-way__fig {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    min-height: 232px;
    margin-bottom: 8px;
    padding: 16px;
    border-radius: calc(var(--r-3) - 6px);
    background: var(--fill);
    box-shadow: inset 0 0 0 1px var(--line);
    overflow: hidden;
  }
  .ent-way h3 {
    margin: 0 6px;
    font-size: clamp(19px, 1.6vw, 22px);
    line-height: 1.2;
    letter-spacing: -0.022em;
    color: var(--fg);
    text-wrap: pretty;
  }
  .ent-way > p {
    margin: 0 6px;
    font-size: 15px;
    line-height: 1.55;
    color: var(--fg-2);
    text-wrap: pretty;
  }
  .ent-way > a {
    margin: auto 6px 0;
    padding-top: 6px;
  }
  .ent-way__bar {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    font-weight: 500;
    color: var(--fg-3);
  }
  .ent-way__rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  .ent-way__rows .ctp-sess {
    background: var(--card-fill);
  }
  .ent-own canvas {
    display: block;
    width: 16px;
    height: 16px;
  }
  .ent-own {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  .ent-own li {
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr) auto;
    column-gap: 10px;
    row-gap: 2px;
    align-items: center;
    padding: 8px 10px;
    border-radius: 9px;
    background: var(--card-fill);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .ent-own b {
    font-size: 13px;
    font-weight: 600;
    color: var(--fg);
  }
  .ent-own span,
  .ent-own code {
    grid-column: 2;
    min-width: 0;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--fg-3);
    overflow-wrap: anywhere;
  }
  .ent-own em {
    grid-row: 1 / span 2;
    grid-column: 3;
    font-style: normal;
    font-size: 11px;
    font-weight: 500;
    padding: 2px 8px;
    border-radius: 999px;
    color: var(--fg-3);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .ent-own em[data-tag="Shared"] {
    color: var(--sun-ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--sun) 45%, transparent);
  }
  .ent-own code {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--fg-2);
  }
  .ent-topo { margin: 0; }

  /* Who decides what: one row per layer, its owner, and what that owner sets. */
  .ent-layers {
    list-style: none;
    margin: 0;
    padding: clamp(8px, 1vw, 12px) clamp(20px, 2.4vw, 32px);
  }
  .ent-layers li {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 15rem) minmax(0, 1fr);
    column-gap: clamp(20px, 3vw, 48px);
    align-items: center;
    padding: 16px 0;
  }
  .ent-layers li + li { border-top: 1px solid var(--line); }
  .ent-layers__who {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    column-gap: 12px;
    row-gap: 1px;
    align-items: center;
  }
  .ent-layers__who canvas {
    grid-row: 1 / span 2;
    display: block;
    width: 24px;
    height: 24px;
  }
  .ent-layers__who b {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--fg);
  }
  .ent-layers__who small {
    font-size: 13px;
    color: var(--fg-3);
  }
  .ent-layers__sets {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .ent-layers__sets li {
    display: inline-flex;
    align-items: center;
    height: 28px;
    padding: 0 11px;
    border-radius: 999px;
    font-size: 13px;
    color: var(--fg-2);
    background: var(--fill);
    box-shadow: inset 0 0 0 1px var(--line);
    white-space: nowrap;
  }
  .ent-layers__sets li + li { border-top: 0; }
  .ent-layers-fig { margin: 0; }
  .ent-layers-foot {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 10px 24px;
    margin-top: 14px;
    font-size: 14px;
    line-height: 1.45;
    color: var(--fg-3);
  }
  .ent-controls { margin-top: clamp(36px, 4vw, 56px); }
  /* A layer's name links to the page that explains it. */
  .ent-layers__who a { color: inherit; text-decoration: none; }
  .ent-layers__who a .arrow { color: var(--fg-3); transition: color .2s; }
  .ent-layers__who a:hover .arrow, .ent-layers__who a:focus-visible .arrow { color: var(--sun-ink); }

  .ent-cta-box {
    padding: clamp(40px, 5vw, 68px) clamp(24px, 4vw, 56px);
    border-radius: var(--r-4);
    background: var(--sheet);
    border: 1px solid var(--sheet-edge);
    text-align: center;
    display: grid;
    justify-items: center;
    gap: 16px;
  }
  .ent-cta-box h2 {
    max-width: min(22ch, 760px);
    font-size: var(--fs-h2);
    line-height: 1.05;
    letter-spacing: -0.038em;
  }
  .ent-cta-box p {
    max-width: 54ch;
    font-size: var(--fs-lede);
    line-height: 1.5;
    color: var(--fg-2);
    text-wrap: pretty;
  }
  .ent-cta-links {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 14px 26px;
    margin-top: 8px;
    padding-top: 20px;
    border-top: 1px solid var(--line);
    width: 100%;
    max-width: 680px;
  }
  @media (max-width: 960px) {
    .ent-ways {
      grid-template-columns: minmax(0, 1fr);
    }
    .ent-way__fig { height: auto; }
  }
  /* Phone: each way keeps its picture, title and link; each layer puts what it sets under its name. */
  @media (max-width: 720px) {
    .ent-foot { font-size: 14px; }
    .ent-keys__path { grid-template-columns: minmax(0, 1fr); padding: 8px 16px; }
    .ent-keys__path li { padding: 12px 0; }
    .ent-keys__path li + li { border-left: 0; border-top: 1px dashed var(--line-2, var(--line)); }
    .ent-where { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .ent-where__card > p:not(.ent-where__tag) { font-size: 14.5px; }
    .ent-way > p { display: none; }
    .ent-layers { padding: 4px 16px; }
    .ent-layers li { grid-template-columns: minmax(0, 1fr); row-gap: 10px; padding: 14px 0; }
    .ent-layers__sets li { height: 26px; padding: 0 9px; font-size: 12.5px; }
    /* The first three things each owner sets carry the idea; the rest are on the feature pages. */
    .ent-layers__sets li:nth-child(n + 4) { display: none; }
  }
`;

export function R11EnterprisePage() {
    return (
        <R11Layout activeSlug="enterprise" mood="calm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/diagram.css" />
            {/* #together embeds the Teams page's shared-session demo, styled by its own feature sheet (scoped to .ed--teams). */}
            <link rel="stylesheet" href="/r11/styles/features/teams.css" />
            <style dangerouslySetInnerHTML={{ __html: ENTERPRISE_PAGE_CSS }} />

            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    Happier for companies
                                </span>
                            </p>
                            <h1>
                                One workspace for your team and its agents.{' '}
                                <span className="soft">Hosted by us or by you.</span>
                            </h1>
                            <p className="ed-hero__lede">
                                Engineers, designers, marketers and operators work beside their agents on the same
                                projects. Share sessions and machines, sign in with your identity provider and keep every
                                conversation end-to-end encrypted.
                            </p>
                            <div className="ed-acts">
                                <a className="btn btn--solid" href={CLOUD_HREF}>
                                    Start a team
                                </a>
                                <a className="ed-quiet" href={CONTACT_HREF}>
                                    Talk to us <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </div>
                            <p className="ent-note">Export or self-host anytime.</p>
                        </div>
                        <div dangerouslySetInnerHTML={{ __html: HERO_FIG_HTML }} />
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" id="why" aria-labelledby="why-h">
                    <div className="wrap">
                        <h2 className="ed-eyebrow ent-why__h" id="why-h" data-quiet="">
                            Why teams pick Happier
                        </h2>
                        <div dangerouslySetInnerHTML={{ __html: extrasListHTML(WHY) }} />
                    </div>
                </section>

                <section className="ed-sec" id="workspace" aria-labelledby="workspace-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ONE WORKSPACE</p>
                            <h2 id="workspace-h">The whole team, beside the code.</h2>
                            <p className="ed-lede">
                                Teams stop losing context between chat threads, design links and deploy logs. Keep the tools
                                you already rely on, and turn off any built-in plugin your team does not use.
                            </p>
                        </div>
                        <div dangerouslySetInnerHTML={{ __html: tabsBlockHTML(ENTERPRISE_DEMOS.workspaceRoles, PAGE) }} />
                        <p className="ent-foot" data-quiet="">
                            <span>
                                Nothing locks you in: connect Sentry, PostHog or your own internal tools, turn off built-in
                                plugins (Design, Growth, SEO, Social) and uninstall any added plugin.
                            </span>
                            <a className="ed-quiet" href="/features/teams">
                                See how Teams work <span className="arrow" aria-hidden="true">→</span>
                            </a>
                        </p>
                    </div>
                </section>

                <section className="ed-sec" id="together" aria-labelledby="together-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">LIVE SESSIONS, SHARED</p>
                            <h2 id="together-h">Together, not over screenshots.</h2>
                            <p className="ed-lede">
                                See what teammates are already building, join a running session at the permission level you
                                grant, and keep decisions beside the work.
                            </p>
                        </div>
                        <div className="ed ed--teams ent-tog" dangerouslySetInnerHTML={{ __html: ENTERPRISE_DEMOS.togetherHTML() }} />
                        <div
                            className="ent-tog-pts"
                            dangerouslySetInnerHTML={{ __html: extrasListHTML(TOGETHER_POINTS, { cols: 2 }) }}
                        />
                        <p className="ent-foot" data-quiet="">
                            <span>Sharing never signs anyone up for notifications, and following never changes access.</span>
                            <a className="ed-quiet" href="/features/teams">
                                Explore Teams &amp; Sharing <span className="arrow" aria-hidden="true">→</span>
                            </a>
                        </p>
                    </div>
                </section>

                <section className="ed-sec" id="compute" aria-labelledby="compute-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">COMPUTE WITHOUT LOCK-IN</p>
                            <h2 id="compute-h">Any agent, on any machine.</h2>
                            <p className="ed-lede">
                                Give every member an isolated sandbox on a team server or in the cloud without handing out a
                                cloud token, and keep developer laptops in the mix. Pick a computer to see what runs there.
                            </p>
                        </div>
                        <div className="ent-topo" data-quiet="" dangerouslySetInnerHTML={{ __html: COMPUTE_MAP_HTML }} />
                        <div className="ent-ways" data-quiet="">
                            {WAYS.map((way) => (
                                <article key={way.id} id={way.id} className="ent-way ed-glass">
                                    <WayFigure way={way} />
                                    <h3>{way.title}</h3>
                                    <p>{way.text}</p>
                                    <a className="ed-quiet" href={way.href}>
                                        {way.label} <span className="arrow" aria-hidden="true">→</span>
                                    </a>
                                </article>
                            ))}
                        </div>
                        <p className="ent-foot" data-quiet="">
                            <span>
                                Claude Code, Codex, OpenCode, Cursor, Antigravity and any ACP agent keep the same session,
                                transcript and permission model in a cloud sandbox, a VPC server or a laptop.
                            </span>
                            <a className="ed-quiet" href="/agents">
                                See every agent <span className="arrow" aria-hidden="true">→</span>
                            </a>
                        </p>
                    </div>
                </section>

                <section className="ed-sec" id="hosting" aria-labelledby="hosting-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ENCRYPTION &amp; HOSTING</p>
                            <h2 id="hosting-h">Encryption and storage</h2>
                        </div>
                        <figure className="ent-keys" data-quiet="">
                            <ol className="ent-keys__path ed-glass" aria-label="Who can read an end-to-end encrypted Session">
                                {KEY_PATH.map((k) => (
                                    <li key={k.who} data-tone={k.tone}>
                                        <canvas data-dot-icon={k.icon} data-size={32} aria-hidden="true" />
                                        <b>{k.who}</b>
                                        <em>{k.can}</em>
                                        <span>{k.note}</span>
                                    </li>
                                ))}
                            </ol>
                            <figcaption className="ent-keys__cap">
                                <b>End-to-end encrypted Session sync.</b>{' '}
                                The Machine running a Session sees what is sent to it. Hosted services you turn on, including Happier Voice
                                and Always-On, can process the data they receive.
                            </figcaption>
                        </figure>
                        <div className="ent-where" data-quiet="">
                            {WHERE.map((w) => (
                                <article key={w.id} className="ent-where__card ed-glass">
                                    <p className="ent-where__tag">{w.tag}</p>
                                    <h3>{w.title}</h3>
                                    <p>{w.text}</p>
                                    <a className="ed-quiet" href={w.href}>
                                        {w.label} <span className="arrow" aria-hidden="true">→</span>
                                    </a>
                                </article>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="governance" aria-labelledby="governance-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">GOVERNANCE</p>
                            <h2 id="governance-h">Every layer has an owner.</h2>
                            <p className="ed-lede">
                                For organisations growing from ten developers to hundreds, without one vendor cloud. The
                                Home owner decides who gets in and what is kept, Team admins what is shared, your MDM what
                                each desktop runs, and approvals guard each action.
                            </p>
                        </div>
                        <figure className="ent-layers-fig" data-quiet="">
                            <ul className="ent-layers ed-glass" aria-label="Who decides what">
                                {LAYERS.map((layer) => (
                                    <li key={layer.name}>
                                        <p className="ent-layers__who">
                                            <canvas data-dot-icon={layer.icon} data-size={24} aria-hidden="true" />
                                            <b>
                                                {layer.href ? (
                                                    <a href={layer.href}>
                                                        {layer.name} <span className="arrow" aria-hidden="true">→</span>
                                                    </a>
                                                ) : (
                                                    layer.name
                                                )}
                                            </b>
                                            <small>{layer.who}</small>
                                        </p>
                                        <ul className="ent-layers__sets">
                                            {layer.sets.map((s) => (
                                                <li key={s}>{s}</li>
                                            ))}
                                        </ul>
                                    </li>
                                ))}
                            </ul>
                            <figcaption className="ent-layers-foot">
                                <span>
                                    Each layer is set by its owner, and every change to Home settings is recorded in
                                    Activity. A feature turned off for the Home is hidden in every app instead of failing
                                    mid-run.
                                </span>
                                <a className="ed-quiet" href="/security">
                                    How the encryption works <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </figcaption>
                        </figure>
                        <div className="ent-controls" dangerouslySetInnerHTML={{ __html: extrasListHTML(CONTROLS) }} />
                    </div>
                </section>

                <div dangerouslySetInnerHTML={{ __html: spotlightsHTML(GOV_SPOTS, PAGE) }} />
                <div dangerouslySetInnerHTML={{ __html: spotlightsHTML(ACTIVITY_SPOTS, PAGE) }} />

                <section className="ed-sec" id="more" aria-labelledby="more-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">EVERYTHING ELSE YOUR TEAMS GET</p>
                            <h2 id="more-h">From first issue to production.</h2>
                            <p className="ed-lede">
                                The same Teams, approvals and encryption cover the rest of the product, so engineers do not
                                juggle separate tools for reviews, automation, servers and data.
                            </p>
                        </div>
                        <ul className="ed-gets__list" data-quiet="">
                            {MORE_ITEMS.map((item) => (
                                <li key={item.href}>
                                    <a className="ed-gets__row" href={item.href}>
                                        <canvas data-dot-icon={item.icon} data-size={36} aria-hidden="true" />
                                        <b>
                                            {item.title}
                                            <span className="ed-gets__jump" aria-hidden="true">→</span>
                                        </b>
                                        <span>{item.body}</span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="faq" aria-labelledby="faq-h">
                    <div className="wrap">
                        <div className="ed-faq">
                            <div className="ed-faq__head" data-quiet="">
                                <p className="ed-eyebrow">COMMON QUESTIONS</p>
                                <h2 id="faq-h">Straight answers for security &amp; platform teams.</h2>
                                <p className="ed-lede">
                                    If a control is configurable, we say how it behaves; if a certification is not in
                                    place, we say so plainly.
                                </p>
                            </div>
                            <div className="ed-faq__list">
                                {FAQ_ITEMS.map((item) => (
                                    <details key={item.q} className="ed-qa">
                                        <summary>
                                            <span>{item.q}</span>
                                            {FAQ_PLUS_SVG}
                                        </summary>
                                        <div className="ed-qa__a">
                                            {item.a.map((para) => (
                                                <p key={para}>{para}</p>
                                            ))}
                                        </div>
                                    </details>
                                ))}
                            </div>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" style={{ paddingBottom: 96 }} aria-labelledby="ent-cta-h">
                    <div className="wrap">
                        <div className="ent-cta-box" data-quiet="">
                            <p className="ed-eyebrow">GET STARTED</p>
                            <h2 id="ent-cta-h">Bring Happier to your company.</h2>
                            <p>
                                Run the Home on your own infrastructure for free, or let Happier Cloud run it
                                for you. Talk to us about SSO, MDM rollout and self-hosting.
                            </p>
                            {TEAM_PRICING_SUMMARY && <p>{TEAM_PRICING_SUMMARY}</p>}
                            <div className="ed-acts" style={{ justifyContent: 'center', marginTop: 8 }}>
                                <a className="btn btn--solid" href={CLOUD_HREF}>
                                    Start a team
                                </a>
                                <a className="btn btn--ghost" href={CONTACT_HREF}>
                                    Talk to us
                                </a>
                            </div>
                            <p className="ent-note">
                                Export or self-host anytime. Metered features stop at your limit; you are never billed past
                                your plan.{' '}
                                {TEAM_PRICING_SUMMARY && <a className="ed-quiet" href="/plans#teams">
                                    Estimate your Team seats <span className="arrow" aria-hidden="true">→</span>
                                </a>}
                            </p>
                            <div className="ent-cta-links">
                                <a className="ed-quiet" href="/plans">
                                    Plans &amp; pricing <span className="arrow" aria-hidden="true">→</span>
                                </a>
                                <a className="ed-quiet" href="/security">
                                    Security architecture <span className="arrow" aria-hidden="true">→</span>
                                </a>
                                <a className="ed-quiet" href={ENTERPRISE_DOCS_URL} target="_blank" rel="noreferrer">
                                    Server auth docs <span className="arrow" aria-hidden="true">→</span>
                                </a>
                                <a className="ed-quiet" href={ENTERPRISE_DEPLOY_URL} target="_blank" rel="noreferrer">
                                    Docker deployment docs <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
