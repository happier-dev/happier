import type { CSSProperties } from 'react';
import { ENTERPRISE_DEPLOY_URL, ENTERPRISE_DOCS_URL } from '../data/enterprise';
import { Island } from '../islands';
import { NAMED_AGENTS } from '../r11/agentRoster';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11Layout } from '../r11/components/R11Layout';
import { computeTopologyHTML } from '../r11/engines/compute-topology.js';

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

const CONTACT_HREF = 'mailto:hello@happier.dev?subject=Happier%20Enterprise%20%26%20Teams';

type Pillar = {
    icon: string;
    title: string;
    body: string;
    href: string;
};

const CORE_PILLARS: ReadonlyArray<Pillar> = [
    {
        icon: 'cloud',
        title: 'Shared sandboxes & team servers',
        body: 'Members start their own sandboxes on a shared team server or on Daytona, E2B, Vercel, Modal, Fly or Coder, from presets the Team approved, or keep working on their laptops.',
        href: '#compute',
    },
    {
        icon: 'team',
        title: 'SSO, directory sync & access control',
        body: 'Sign in through your OIDC provider (Okta, Entra ID, Auth0 and others), WorkOS or a GitHub organisation, sync a Team from your directory, and give access by Team, Group and role. Following a session is separate from access to it.',
        href: '#governance',
    },
    {
        icon: 'lock',
        title: 'End-to-end encryption & flexible hosting',
        body: 'End-to-end encrypted by default. Run on Happier Cloud, a single-command MIT self-hosted Home, or high-availability Kubernetes with Redis, Postgres, S3, and mTLS.',
        href: '#compute',
    },
    {
        icon: 'key',
        title: 'Brokered credentials & spend caps',
        body: 'Share Anthropic, OpenAI, Google, OpenRouter or your own gateway with a Team through Happier’s broker: members run models while the key stays on the machine that holds it. Set limits per credential, member or Group.',
        href: '#showcase-credentials',
    },
    {
        icon: 'check',
        title: 'Approval gates per action and machine',
        body: 'For each action and each machine, choose what agents run on their own, what asks a person first and what stays off, so production waits for an approval while staging moves on.',
        href: '#showcase-approvals',
    },
    {
        icon: 'apps',
        title: 'Managed desktops & private sources',
        body: 'Point managed desktops at your Account service and Home, and lock them there, with one policy file your MDM deploys. Add skills and plugins from your own private Git repositories.',
        href: '#governance',
    },
];

type DeploymentOption = {
    id: string;
    eyebrow: string;
    icon: string;
    title: string;
    summary: string;
    points: ReadonlyArray<string>;
    footerLabel: string;
    footerHref: string;
};

const DEPLOYMENT_OPTIONS: ReadonlyArray<DeploymentOption> = [
    {
        id: 'cloud-sandboxes',
        eyebrow: 'SHARED CLOUD SANDBOXES',
        icon: 'cloud',
        title: 'Ephemeral & team sandboxes on demand',
        summary: 'Give every engineer and coding agent an isolated, reproducible workspace they can hand off without fighting local setup.',
        points: [
            'Run on Daytona, E2B, Vercel, Modal, Fly, Coder or Docker sandboxes',
            'Members launch from Team presets; the provider token stays with its custodian',
            'Start a task from desktop, browser, or phone and keep it running while closed',
        ],
        footerLabel: 'Machines and sandboxes',
        footerHref: '/features/machines',
    },
    {
        id: 'team-servers',
        eyebrow: 'DEDICATED SERVERS & BYO MACHINES',
        icon: 'server',
        title: 'Shared build hosts or developer laptops',
        summary: 'Connect persistent team machines in your own cloud or VPC, or let engineers run sessions directly on their own workstations.',
        points: [
            'Provision, harden and watch servers on Hetzner or DigitalOcean, or add any server over SSH',
            'Mix shared team build boxes with developer laptops in one workspace',
            'Zero vendor lock-in: bring the agents, models, and hardware you already pay for',
        ],
        footerLabel: 'Teams & Groups',
        footerHref: '/features/teams',
    },
    {
        id: 'self-hosted-ha',
        eyebrow: 'SELF-HOSTED HOME',
        icon: 'lock',
        title: 'Your infrastructure, your keys, your policy',
        summary: 'Keep sessions, transcripts and account data inside your network with MIT-licensed self-hosting.',
        points: [
            'Start with one Docker container, then move to Kubernetes with Postgres and S3-compatible storage, adding Redis for several replicas',
            'Require device certificates from your MDM with mTLS at your proxy',
            'Turn features off for the whole Home, and lock managed desktops to it with a policy file',
        ],
        footerLabel: 'Self-hosting guide',
        footerHref: '/features/self-hosting',
    },
];

type ShowcaseItem = {
    id: string;
    flip?: boolean;
    eyebrow: string;
    title: string;
    body: string;
    points: ReadonlyArray<string>;
    fact: string;
    link?: { href: string; label: string };
    palette: string;
    disc: string;
    darkSrc: string;
    lightSrc: string;
    width: number;
    height: number;
    /** Source-pixel crop [x, y, w, h]: show the sheet or menu the text is about, not the whole window. */
    crop?: readonly [number, number, number, number];
    alt: string;
    caption: string;
};

/** A cropped showcase frame keeps the crop's shape and never grows past the capture's 2x pixels. */
function shotFrame(item: ShowcaseItem): CSSProperties | undefined {
    if (!item.crop) return undefined;
    const [, , w, h] = item.crop;
    return { aspectRatio: `${w} / ${h}`, maxWidth: `${Math.round(w / 2)}px`, marginInline: 'auto' };
}
function shotImg(item: ShowcaseItem): CSSProperties | undefined {
    if (!item.crop) return undefined;
    const [x, y, w, h] = item.crop;
    return { position: 'absolute', maxWidth: 'none', width: `${(item.width / w) * 100}%`, left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%` };
}

const SHOWCASE_ITEMS: ReadonlyArray<ShowcaseItem> = [
    {
        id: 'showcase-workspaces',
        eyebrow: 'COMPUTE WITHOUT LOCK-IN',
        title: 'Shared cloud sandboxes and team machines in one place.',
        body: 'Launch isolated sandboxes on Daytona, E2B, Vercel or Docker, open folders on Coder workspaces and SSH hosts, connect Hetzner or DigitalOcean build servers, or attach developer machines, without splitting your team across separate tools.',
        points: [
            'Share a live session with teammates at Can view, Can steer or Admin, with tool approvals kept separate',
            'Following is separate from access: people follow only what they care about and keep the access their role gives them',
            'Works with Claude Code, Codex, OpenCode, Cursor, Antigravity, and any ACP agent',
        ],
        fact: 'Same session, transcript, and permission model whether work runs in a cloud sandbox, a VPC server, or a laptop.',
        link: { href: '/features/teams#shared-compute', label: 'How Teams share compute' },
        palette: 'daybreak',
        disc: '0.78,0.28,0.85',
        darkSrc: '/r11/assets/lab/remote-workspaces/add-menu-dark.webp',
        lightSrc: '/r11/assets/lab/remote-workspaces/add-menu-light.webp',
        width: 2880,
        height: 1880,
        crop: [40, 80, 1420, 1130],
        alt: 'Happier 0.3 workspace picker showing shared cloud sandboxes, remote servers, and container environments',
        caption: 'Open a folder on a Coder workspace or an SSH host straight from the Projects menu.',
    },
    {
        id: 'showcase-credentials',
        flip: true,
        eyebrow: 'BROKERED MODEL CREDENTIALS',
        title: 'Share model accounts without handing out keys.',
        body: 'Share a connected account or provider with a Team, a Group or chosen people through Happier’s broker: they run models with it while the key stays on the machine that holds it. When someone truly needs a value, give it as a saved secret, encrypted end to end.',
        points: [
            'Limits per credential, per member, per Group or per person, on requests, tokens or cost',
            'Request policy narrows models, request formats and reasoning effort',
            'Remove someone and their next brokered request stops',
        ],
        fact: 'Brokered by default. Giving someone the value directly is a separate choice, and the share sheet says so.',
        link: { href: '/features/teams#keys', label: 'How key sharing works' },
        palette: 'indigo',
        disc: '0.24,0.32,0.82',
        darkSrc: '/r11/media/teams/cred-share-dark.webp',
        lightSrc: '/r11/media/teams/cred-share-light.webp',
        width: 2880,
        height: 1880,
        crop: [880, 80, 1120, 800],
        alt: 'Share sheet for a connected model account: the owner, a friend and a Team at Can use it, with runs going through the owner’s machine',
        caption: 'Teammates use the account through your machine; the key never leaves it.',
    },
    {
        id: 'showcase-approvals',
        eyebrow: 'PRODUCTION GOVERNANCE',
        title: 'Production asks a person first. Staging moves on its own.',
        body: 'Let agents prepare releases, apply server setup and diagnose services. For every action, choose who may run it from the app, from agents, automations, voice or the CLI, and override it per machine.',
        points: [
            'Off, Ask first or Allowed, set separately for agents, automations, voice and the CLI',
            'Per machine: shop-prod asks first while a development server runs without asking',
            'Approve or deny from desktop, browser or phone, with the exact change shown',
        ],
        fact: 'Turn a capability off for the whole Home from server policy, and every app hides it instead of failing mid-run.',
        palette: 'aurora',
        disc: '0.76,0.68,0.86',
        darkSrc: '/r11/assets/lab/servers/approvals-setting-dark.webp',
        lightSrc: '/r11/assets/lab/servers/approvals-setting-light.webp',
        width: 2880,
        height: 2006,
        crop: [900, 100, 1700, 1440],
        alt: 'Approval settings for Apply Machine setup: agents, voice and the CLI set to Ask first, with shop-prod asking first and vps-1 allowed',
        caption: 'Apply Machine setup asks first for agents, and production asks even when a development server does not.',
    },
    {
        id: 'showcase-reviews',
        flip: true,
        eyebrow: 'REVIEWS WITH PEOPLE AND AGENTS',
        title: 'Teammates, agents and review engines on the same change.',
        body: 'Review a turn, a branch, a commit or a pull request with coding agents that each run on the model, key and machine you pick, a Bot, a teammate and a review engine such as CodeRabbit. Findings are verified, and the fixes you approve go back to the session that can make them.',
        points: [
            'Teammates leave line comments and a verdict in Happier, next to the agents’ findings',
            'Add a double-check step that verifies the first reviewers’ findings',
            'Round two shows what was fixed, what is still there and what is new',
        ],
        fact: 'Reviewers read the changes without editing them, and report back in one place.',
        link: { href: '/features/reviews', label: 'How Reviews work' },
        palette: 'daybreak',
        disc: '0.5,0.12,1.15',
        darkSrc: '/r11/assets/lab/reviews/start-sheet-dark.webp',
        lightSrc: '/r11/assets/lab/reviews/start-sheet-light.webp',
        width: 2880,
        height: 3640,
        crop: [840, 970, 1180, 1240],
        alt: 'Who reviews: Claude and Codex in new sessions with their own model and key, an existing session, the Release desk Bot, teammate Ari Novak and the CodeRabbit review engine',
        caption: 'Pick reviewers from sessions, Bots, people and engines in one list.',
    },
    {
        id: 'showcase-databases',
        eyebrow: 'DATA ACCESS',
        title: 'Decide who can change each database, and how far agents may go.',
        body: 'Turn on editing for an Environment, pick the people, Groups or Teams who may change data, and set agents to None, Read, or Read and write. Everyone else who can open the Environment reads only.',
        points: [
            'Agent writes ask first, with the exact SQL on the approval card',
            'Reads run through a read-only database role; credentials never reach a transcript',
            'Rows and SQL travel end to end encrypted from the machine to your device',
        ],
        fact: 'Parameter values are never stored on the server, not even in approval history.',
        palette: 'glacier',
        disc: '0.26,0.66,0.84',
        darkSrc: '/r11/assets/lab/databases/dbAccess-sheet-dark.webp',
        lightSrc: '/r11/assets/lab/databases/dbAccess-sheet-light.webp',
        width: 2880,
        height: 1880,
        crop: [1180, 170, 1220, 1560],
        alt: 'Access to billing-db: editing on, Mara Kim, the Platform Team and the Billing on-call group can edit, and agents set to Read',
        caption: 'Who can edit billing-db, and what agents can do, in one sheet.',
    },
];

type GovernanceLinkItem = {
    icon: string;
    title: string;
    body: string;
    href: string;
};

const GOVERNANCE_ITEMS: ReadonlyArray<GovernanceLinkItem> = [
    {
        icon: 'lock',
        title: 'End-to-end encryption & storage policy',
        body: 'End-to-end encrypted by default so the relay cannot read transcripts, with explicit storage-policy options and verifiable MIT-licensed cryptography.',
        href: '/security',
    },
    {
        icon: 'team',
        title: 'SSO, Directory Sync, Teams & sharing',
        body: 'OIDC, WorkOS and GitHub sign-in, directory sync for a Team, Groups and roles, and sharing where every session, machine and key is its own grant.',
        href: '/features/teams',
    },
    {
        icon: 'server',
        title: 'Self-hosted Home, Kubernetes & managed desktops',
        body: 'Run one Docker container or Kubernetes with Postgres and S3, device certificates through mTLS, retention you choose, and a policy file for managed desktops.',
        href: '/features/self-hosting',
    },
    {
        icon: 'key',
        title: 'Brokered credentials & limits',
        body: 'Share Anthropic, OpenAI, Google and your own gateway through the broker, with limits per credential, member or Group, and usage by person.',
        href: '/features/secrets',
    },
    {
        icon: 'cloud',
        title: 'Shared cloud sandboxes & build servers',
        body: 'Run sessions on Hetzner, DigitalOcean, Daytona, E2B, Vercel, Coder or Docker sandboxes alongside developer laptops.',
        href: '/features/machines',
    },
    {
        icon: 'gauge',
        title: 'Team & Enterprise plans',
        body: 'Transparent licensing across self-hosted open source, managed Happier Cloud, and dedicated enterprise support and SLAs.',
        href: '/plans',
    },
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
            'With Happier, agent processes run on your own cloud sandboxes, team servers, or developer machines and talk directly to your approved model endpoint. Traffic never routes through a third-party model proxy, and when you self-host the relay, session metadata stays inside your network as well.',
        ],
    },
    {
        q: 'How does end-to-end encryption work with retention and compliance policies?',
        a: [
            'Fresh Happier servers default to end-to-end encrypted storage only: transcripts and session payloads are encrypted on client devices before upload, and plaintext writes are rejected.',
            'Retention policies run on session metadata timestamps and activity state, so your server can automatically purge inactive sessions on the schedule you set without ever needing to decrypt a transcript. Organisations that manage encryption at the infrastructure layer and require server-side indexing can explicitly select that storage policy.',
        ],
    },
    {
        q: 'How are SSO, offboarding, and mTLS client certificates enforced?',
        a: [
            'Turn off anonymous signup and require OIDC, WorkOS or GitHub organisation sign-in. GitHub organisation membership is re-checked on the interval you set, and people who no longer qualify are refused. Directory sync keeps a Team’s membership in step with your directory; SSO alone does not remove people, so pair it with directory sync or removal.',
            'For device-level trust, terminate mTLS at your reverse proxy using client certificates issued by your MDM and forward the verified identity to Happier with issuer and domain allowlists.',
        ],
    },
    {
        q: 'How do brokered model credentials and per-Group spend caps protect our API keys?',
        a: [
            'Admins share Anthropic, OpenAI, Google or private gateway connections with a Team or Group through Happier’s broker, with limits on requests, tokens or cost. Bedrock and Vertex AI connect through launch profiles or Claude Code’s own settings.',
            'Brokered use runs through the machine that holds the key, so members never receive it. Each brokered request checks current access and limits, so removing someone stops their next request. Giving someone the value itself is a separate choice, made as an end-to-end encrypted saved secret.',
        ],
    },
    {
        q: 'Can we deploy on Kubernetes and manage desktop apps with MDM?',
        a: [
            'Yes. Start small with one MIT-licensed Docker container backed by SQLite, or use the Kubernetes recipe with external Postgres and S3-compatible storage behind your ingress. Add Redis when you run several API replicas.',
            'For managed macOS, Windows and Linux workstations, your MDM places one policy file that sets and can lock the Account service and Home, and can preselect defaults for new sessions. It configures the installed desktop app and CLI.',
        ],
    },
    {
        q: 'Is Happier open source, and can our security team audit the code?',
        a: [
            'Yes. The core client, CLI, protocol, and self-hosted server are MIT-licensed and inspectable in our public repository. We do not claim third-party certifications we do not hold; every security and access control on this page is backed by inspectable code and documentation.',
        ],
    },
];

/** The machines lane's compute map (one owner for this diagram), framed for an organisation: a shared team server with a
 *  sandbox per session, cloud sandboxes members start from presets, and developer laptops. Mounted by R11AgentsIsland. */
const COMPUTE_MAP_HTML = computeTopologyHTML({
    id: 'ent',
    initial: 'team',
    label: 'Where your team’s sessions run',
    detail: {
        team: {
            title: 'A shared team server, one sandbox per session',
            text: 'An admin connects one server and publishes a preset. Members start sessions from New Session, each session runs in its own Docker sandbox enrolled to that member, and the server’s keys stay with the admin.',
            facts: ['Members start sandboxes from presets the Team approved', 'The Team sets a cap per person and how long sandboxes live', 'Remove someone and their next launch is refused'],
            link: { href: '/features/teams#shared-compute', label: 'How Teams share compute' },
        },
        cloud: {
            title: 'Cloud sandboxes members start on demand',
            text: 'A Team preset can create a Vercel, Daytona or E2B sandbox for one session when a member presses Send. The provider token stays on the custodian’s machine; members only ever see their own sandbox.',
            facts: ['Created on Send, deleted on archive', 'Enrolled to the member who started it', 'No cloud token handed to members'],
            link: { href: '/features/machines#lazy-start', label: 'How a cloud sandbox starts' },
        },
    },
});

type MoreItem = { icon: string; title: string; body: string; href: string };

/** The rest of what a team gets, each a link to the feature page that shows it. */
const MORE_ITEMS: ReadonlyArray<MoreItem> = [
    { icon: 'factory', title: 'Software factory', body: 'Issues, alerts and tickets become reviewed pull requests, and people decide what merges.', href: '/features/software-factory' },
    { icon: 'workflow', title: 'Workflows & Bots', body: 'Repeatable multi-agent jobs on demand, on a schedule or on an event, with approval steps.', href: '/features/workflows' },
    { icon: 'chat', title: 'Discussions & Channels', body: 'People, Bots and agents in one room, linked to Slack, Discord, Telegram, GitHub and email.', href: '/features/channels' },
    { icon: 'lock', title: 'Actions & approvals', body: 'Every action works from the app, the CLI, MCP and automations, under one approval policy.', href: '/features/actions' },
    { icon: 'rocket', title: 'Deployments', body: 'From repository to production with previews, on servers and platforms you choose.', href: '/features/deployments' },
    { icon: 'server', title: 'Servers', body: 'Provision, harden, watch and update your own servers, with every change shown first.', href: '/features/servers' },
    { icon: 'database', title: 'Databases', body: 'Browse, tune and back up databases, with editing and agent access set per Environment.', href: '/features/databases' },
    { icon: 'pulse', title: 'Monitoring', body: 'Health checks and traces; a failing check becomes a session with the evidence attached.', href: '/features/monitoring' },
    { icon: 'gauge', title: 'Usage & cost', body: 'Spend and quotas per account, and account pools that switch before a limit stops work.', href: '/features/usage-limits' },
    { icon: 'apps', title: 'Plugins, MCP & Code Mode', body: 'MCP servers, skills and plugins set up once follow each person to every machine.', href: '/features/plugins' },
    { icon: 'terminal', title: 'CLI, API & SDK', body: 'Drive sessions, reviews and workflows from scripts and CI.', href: '/features/cli-sdk' },
    { icon: 'agent', title: 'Every coding agent', body: `Claude Code, Codex, Antigravity, OpenCode and ${NAMED_AGENTS.length - 4} more, under the same rules and approvals.`, href: '/agents' },
];

const ENTERPRISE_PAGE_CSS = `
  .ent-deploy-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 16px;
    align-items: stretch;
  }
  .ent-deploy-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    padding: clamp(24px, 2.4vw, 32px);
    text-align: left;
  }
  .ent-deploy-card__head {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .ent-deploy-card__head canvas {
    width: 24px;
    height: 24px;
    flex: none;
    margin-top: 2px;
  }
  .ent-deploy-card h3 {
    margin: 0;
    min-width: 0;
    font-size: clamp(20px, 1.7vw, 24px);
    line-height: 1.18;
    letter-spacing: -0.024em;
    color: var(--fg);
  }
  .ent-deploy-card__p {
    font-size: 15px;
    line-height: 1.55;
    color: var(--fg-2);
    text-wrap: pretty;
  }
  .ent-deploy-card__pts {
    list-style: none;
    margin: 4px 0 0;
    padding: 16px 0 0;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 11px;
    flex: 1;
  }
  .ent-deploy-card__pts li {
    position: relative;
    display: block;
    width: 100%;
    box-sizing: border-box;
    padding-left: 16px;
    font-size: 14.5px;
    line-height: 1.55;
    color: var(--fg-2);
    text-wrap: pretty;
  }
  .ent-deploy-card__pts li::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0.62em;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--sun) 70%, var(--fg-3));
  }
  .ent-deploy-card__foot {
    margin-top: auto;
    padding-top: 14px;
    border-top: 1px solid var(--line);
  }
  .ent-topo { margin: 0 0 clamp(28px, 3vw, 40px); }
  .ent-shot {
    position: relative;
    width: 100%;
    border-radius: 12px;
    overflow: hidden;
    box-shadow: var(--shadow-window);
    background: var(--bg-1);
  }
  .ent-shot::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 2;
    border-radius: inherit;
    pointer-events: none;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, .09) inset;
  }
  :root[data-theme="light"] .ent-shot::after {
    box-shadow: 0 0 0 1px rgba(0, 0, 0, .075) inset;
  }
  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) .ent-shot::after {
      box-shadow: 0 0 0 1px rgba(0, 0, 0, .075) inset;
    }
  }
  .ent-shot img {
    display: block;
    width: 100%;
    height: auto;
  }
  .ent-shot .t-light { display: none; }
  :root[data-theme="light"] .ent-shot .t-light { display: block; }
  :root[data-theme="light"] .ent-shot .t-dark { display: none; }
  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) .ent-shot .t-light { display: block; }
    :root:not([data-theme="dark"]) .ent-shot .t-dark { display: none; }
  }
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
    .ent-deploy-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  /* Phone: each place to run keeps its name, sentence and link; the bullets repeat the pillars above. */
  @media (max-width: 720px) {
    .ent-deploy-card__pts {
      display: none;
    }
  }
`;

export function R11EnterprisePage() {
    return (
        <R11Layout activeSlug="enterprise" mood="calm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <style dangerouslySetInnerHTML={{ __html: ENTERPRISE_PAGE_CSS }} />

            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    Happier 0.3 · Enterprise &amp; Teams
                                </span>
                            </p>
                            <h1>Built for engineering teams that need real control.</h1>
                            <p className="ed-hero__lede">
                                Run coding agents across shared cloud sandboxes, dedicated team servers, or developer
                                laptops, with SSO, directory sync, end-to-end encryption, shared model access without handing out keys, and approval
                                gates before anything touches production.
                            </p>
                            <div className="ed-acts">
                                <button
                                    type="button"
                                    className="btn btn--solid"
                                    data-open-waitlist="enterprise-hero"
                                >
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href={CONTACT_HREF}>
                                    <span>Evaluating for your org?</span> Talk to us{' '}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </div>
                        </div>
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" id="pillars" aria-labelledby="pillars-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ENTERPRISE CAPABILITIES</p>
                            <h2 id="pillars-h">One governed workspace for every agent, machine, and team.</h2>
                            <p className="ed-lede">
                                Designed for security-conscious engineering organisations scaling from ten developers to
                                hundreds, without forcing everyone onto a single vendor cloud.
                            </p>
                        </div>
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as CSSProperties} data-quiet="">
                            {CORE_PILLARS.map((pillar) => (
                                <li key={pillar.title} className="ed-bn__item ed-bn__item--link">
                                    <a className="ed-bn__link" href={pillar.href}>
                                        <div className="ed-bn__head">
                                            <canvas data-dot-icon={pillar.icon} data-size={22} aria-hidden="true" />
                                            <h3>{pillar.title}</h3>
                                        </div>
                                        <p>{pillar.body}</p>
                                        <span className="ed-bn__jump" aria-hidden="true">→</span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="compute" aria-labelledby="compute-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">DEPLOYMENT &amp; COMPUTE</p>
                            <h2 id="compute-h">Run on shared sandboxes, your own servers or developer laptops.</h2>
                            <p className="ed-lede">
                                Give every member an isolated sandbox on a team server or in the cloud without handing out a
                                cloud token, keep developer laptops in the mix, and host the Home yourself when you need to.
                                Pick a computer to see what runs there.
                            </p>
                        </div>
                        <div className="ent-topo" data-quiet="" dangerouslySetInnerHTML={{ __html: COMPUTE_MAP_HTML }} />
                        <div className="ent-deploy-grid" data-quiet="">
                            {DEPLOYMENT_OPTIONS.map((opt) => (
                                <article key={opt.id} className="ent-deploy-card ed-glass">
                                    <p className="ed-eyebrow">{opt.eyebrow}</p>
                                    <div className="ent-deploy-card__head">
                                        <canvas data-dot-icon={opt.icon} data-size={24} aria-hidden="true" />
                                        <h3>{opt.title}</h3>
                                    </div>
                                    <p className="ent-deploy-card__p">{opt.summary}</p>
                                    <ul className="ent-deploy-card__pts">
                                        {opt.points.map((pt) => (
                                            <li key={pt}>{pt}</li>
                                        ))}
                                    </ul>
                                    <div className="ent-deploy-card__foot">
                                        <a className="ed-quiet" href={opt.footerHref}>
                                            <span>Explore</span> {opt.footerLabel}{' '}
                                            <span className="arrow" aria-hidden="true">→</span>
                                        </a>
                                    </div>
                                </article>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="showcase" aria-labelledby="showcase-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">INSIDE HAPPIER 0.3</p>
                            <h2 id="showcase-h">Built for shared work, scoped secrets, and production safety.</h2>
                            <p className="ed-lede">
                                Every control is part of the daily workspace, so engineers move fast while security and
                                platform teams keep clear boundaries.
                            </p>
                        </div>

                        <div className="ed-spots">
                            {SHOWCASE_ITEMS.map((item) => (
                                <article
                                    key={item.id}
                                    id={item.id}
                                    className={`ed-spot${item.flip ? ' ed-spot--flip' : ''}`}
                                    data-quiet=""
                                >
                                    <div className="ed-spot__text">
                                        <p className="ed-eyebrow">{item.eyebrow}</p>
                                        <h3>{item.title}</h3>
                                        <p>{item.body}</p>
                                        <ul className="ed-spot__pts">
                                            {item.points.map((pt) => (
                                                <li key={pt}>{pt}</li>
                                            ))}
                                        </ul>
                                        <p className="ed-spot__fact">{item.fact}</p>
                                        {item.link ? (
                                            <a className="ed-quiet" href={item.link.href}>
                                                {item.link.label}
                                            </a>
                                        ) : null}
                                    </div>

                                    <figure className="ed-spot__fig">
                                        <div
                                            className="ed-plate ed-spot__stage"
                                            data-palette={item.palette}
                                            data-disc={item.disc}
                                        >
                                            <canvas className="art" aria-hidden="true" />
                                            <div className="ed-spot__pic">
                                                <div className="ent-shot" style={shotFrame(item)}>
                                                    <img
                                                        className="t-dark"
                                                        src={item.darkSrc}
                                                        alt={item.alt}
                                                        width={item.width}
                                                        height={item.height}
                                                        style={shotImg(item)}
                                                        loading="lazy"
                                                        decoding="async"
                                                    />
                                                    <img
                                                        className="t-light"
                                                        src={item.lightSrc}
                                                        alt={item.alt}
                                                        width={item.width}
                                                        height={item.height}
                                                        style={shotImg(item)}
                                                        loading="lazy"
                                                        decoding="async"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                        <figcaption className="ed-cap">
                                            <span>{item.caption}</span>
                                        </figcaption>
                                    </figure>
                                </article>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="more" aria-labelledby="more-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">EVERYTHING ELSE YOUR TEAMS GET</p>
                            <h2 id="more-h">From the first issue to production, in one workspace.</h2>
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
                <section className="ed-sec" id="governance" aria-labelledby="governance-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">SECURITY &amp; GOVERNANCE CHECKLIST</p>
                            <h2 id="governance-h">Verify every layer before you roll out to your team.</h2>
                            <p className="ed-lede">
                                Inspect the architecture, team permissions, credential brokering, self-hosting topology,
                                and licensing in detail.
                            </p>
                        </div>

                        <ul className="ed-gets__list" data-quiet="">
                            {GOVERNANCE_ITEMS.map((item) => (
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
                                    No hand-waving. If a control is configurable, we say how it behaves; if a
                                    certification is not in place, we say so plainly.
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
                            <h2 id="ent-cta-h">Bring Happier 0.3 to your engineering organisation.</h2>
                            <p>
                                Join the 0.3 Alpha for early access to shared sandboxes, Teams &amp; Groups, and
                                brokered credentials, or talk directly with us about self-hosting, SSO, and MDM rollout.
                            </p>
                            <div className="ed-acts" style={{ justifyContent: 'center', marginTop: 8 }}>
                                <button
                                    type="button"
                                    className="btn btn--solid"
                                    data-open-waitlist="enterprise-close"
                                >
                                    Join 0.3 Alpha
                                </button>
                                <a className="btn btn--ghost" href={CONTACT_HREF}>
                                    Contact enterprise team
                                </a>
                            </div>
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
