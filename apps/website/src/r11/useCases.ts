export type UseCaseMood = 'warm' | 'blue' | 'dawn' | 'calm' | 'ember';

export type UseCasePalette =
    | 'daybreak'
    | 'lagoon'
    | 'orchid'
    | 'indigo'
    | 'moss'
    | 'aurora'
    | 'glacier'
    | 'sand';

/** `crop` is [x, y, w, h] in source pixels: show the panel the step is about, not the whole window. */
export type UseCaseShot =
    | {
          kind: 'real';
          id: string;
          alt: string;
          crop?: [number, number, number, number];
          /** The phone framing (editorialRenderer shot `mcrop`). The journey defaults it to `crop`; the hero and spotlights keep
           *  their desktop crop without one. */
          mcrop?: [number, number, number, number];
      }
    | {
          kind: 'lab' | 'media';
          id: string;
          size: [number, number];
          alt: string;
          crop?: [number, number, number, number];
          mcrop?: [number, number, number, number];
          /** 1 for a 1x export, so the crop never renders past its pixels (default 2). */
          density?: number;
      }
    | {
          /** An HTML recreation from `useCaseDemos/` (no capture shows the feature yet). It draws with the classes of the
           *  feature pages it belongs to, so the record names their stylesheets in `styles`. `ar` and `w` size it like
           *  editorialRenderer `fitted({ html })`; `alt` is carried by the demo's own `role="img"` label. */
          kind: 'demo';
          id: string;
          ar: number;
          w: number;
          alt: string;
          crop?: undefined;
          mcrop?: undefined;
      };

export type UseCaseJourneyStep = {
    step: string;
    /** The stop's short name on the journey's step rail (engines/step-rail.js), and its dotted icon (DOT_ICONS key). */
    station: string;
    icon: string;
    time: string;
    title: string;
    detail: string;
    featureSlug: string;
    featureLabel: string;
    shot: UseCaseShot;
};

export type UseCaseSpotlight = {
    eyebrow: string;
    title: string;
    text: string;
    points: string[];
    fact?: string;
    caption: string;
    palette: UseCasePalette;
    disc?: string;
    shot: UseCaseShot;
    href: string;
    linkLabel: string;
};

/** A section after the walkthrough that shows how the workflow's pieces meet: a section head, one wide figure, and three
 *  short points under it. */
export type UseCaseConvergence = {
    eyebrow: string;
    title: string;
    lede: string;
    caption: string;
    palette: UseCasePalette;
    disc?: string;
    shot: UseCaseShot;
    points: [UseCaseConvergencePoint, UseCaseConvergencePoint, UseCaseConvergencePoint];
};

export type UseCaseConvergencePoint = {
    icon: string;
    title: string;
    detail: string;
};

export type UseCaseOutcome = {
    icon: string;
    title: string;
    detail: string;
    href: string;
};

export type UseCaseFeatureLink = {
    slug: string;
    label: string;
    why: string;
    icon: string;
};

export type UseCaseFaq = {
    q: string;
    a: string;
};

export type UseCaseRecord = {
    slug: string;
    label: string;
    hint: string;
    icon: string;
    mood: UseCaseMood;
    palette: UseCasePalette;
    eyebrow: string;
    title: string;
    lede: string;
    heroShot: UseCaseShot;
    heroCaption: string;
    walkEyebrow: string;
    walkTitle: string;
    walkLede: string;
    metaTitle: string;
    metaDescription: string;
    ogTitle: string;
    ogDescription: string;
    journeySteps: UseCaseJourneyStep[];
    convergence?: UseCaseConvergence;
    spotlights: [UseCaseSpotlight, UseCaseSpotlight];
    outcomes: [UseCaseOutcome, UseCaseOutcome, UseCaseOutcome];
    usedFeatures: UseCaseFeatureLink[];
    faq: UseCaseFaq[];
    /** Extra stylesheets under /r11/styles/ (without `.css`) that this page's demo figures draw with. */
    styles?: string[];
};

export const USE_CASES: UseCaseRecord[] = [
    {
        slug: 'solo-builders',
        label: 'Solo builders & indie hackers',
        hint: '4+ parallel agents, Boards, zero lock-in, ship to your VPS',
        icon: 'rocket',
        mood: 'warm',
        palette: 'daybreak',
        eyebrow: 'USE CASE · SOLO BUILDERS & INDIE HACKERS',
        title: 'Run four coding agents at once, keep every subscription you already pay for.',
        lede: 'Orchestrate Claude Code, Codex, OpenCode, and Antigravity in parallel across your laptop and phone, track every branch on Boards, ride out rate limits automatically, and ship straight to your own VPS.',
        heroShot: {
            kind: 'media',
            id: 'agents/work-W2-top',
            size: [2880, 1840],
            mcrop: [740, 700, 1120, 880],
            alt: 'A Happier session showing the progress of four delegated tasks.',
        },
        heroCaption: 'Track the progress of parallel tasks from the session that started them.',
        walkEyebrow: 'A MORNING IN HAPPIER',
        walkTitle: 'From three parallel ideas at 9:10 AM to a live VPS deploy before lunch.',
        walkLede: 'Click any step to see the exact Happier screen behind each moment of a solo builder’s morning.',
        metaTitle: 'Happier for Solo Builders · Parallel Coding Agents',
        metaDescription:
            'Run 4+ coding agents in parallel across laptop and phone with zero lock-in, Kanban boards, workflows, and one-click deploys to your own VPS.',
        ogTitle: 'Happier for Solo Builders & Indie Hackers',
        ogDescription:
            'Parallel Claude Code, Codex, and OpenCode sessions with Boards, Workflows, usage-limit failover, and direct VPS deployments.',
        journeySteps: [
            {
                step: '01',
                station: 'Start agents',
                icon: 'subagents',
                time: '09:10 AM',
                title: 'Kick off 3 agents on parallel branches',
                detail: 'Put Claude Code on the Stripe webhook refactor, Codex on the onboarding polish, and Antigravity on integration tests, each in its own isolated branch using your existing subscriptions.',
                featureSlug: '/features/agents',
                featureLabel: 'Agents & subagents',
                shot: {
                    kind: 'real',
                    id: 'delegated-work.hero',
            crop: [1140, 222, 1422, 1250],
                    mcrop: [1152, 450, 1368, 900],
                    alt: 'Happier session delegating work to several coding agents running side by side.',
                },
            },
            {
                step: '02',
                station: 'Board',
                icon: 'apps',
                time: '09:35 AM',
                title: 'See every thread at a glance instead of hunting tabs',
                detail: 'No more guessing which terminal tab finished or stalled. One live session list and Board shows what is running, what needs your approval, and what is ready to review.',
                featureSlug: '/features/boards',
                featureLabel: 'Boards & widgets',
                shot: {
                    kind: 'real',
                    id: 'sessions-list.hero',
            crop: [329, 300, 1399, 1060],
                    mcrop: [420, 610, 620, 740],
                    alt: 'Happier sessions list showing active, waiting, and completed coding agent runs.',
                },
            },
            {
                step: '03',
                station: 'Pools',
                icon: 'gauge',
                time: '10:18 AM',
                title: 'Never hit a usage limit mid-refactor',
                detail: 'Before your main Claude account runs out, the session moves to a fresh account in your pool without stopping the turn. If every account is out, it picks up again on its own when a limit resets.',
                featureSlug: '/features/usage-limits',
                featureLabel: 'Usage limits & pools',
                shot: {
                    kind: 'lab',
                    id: 'usage/d2src-A',
                    mcrop: [1430, 620, 1220, 1220],
                    size: [2880, 2160],
                    alt: 'Happier usage limits and connected account pool showing live quota headroom.',
                },
            },
            {
                step: '04',
                station: 'Review',
                icon: 'review',
                time: '11:05 AM',
                title: 'Read the diff & drop inline comments before coffee cools',
                detail: 'Open a clean side-by-side diff, let a second model flag two edge cases in the webhook signature check, and apply the fix in one click from desktop or phone.',
                featureSlug: '/features/reviews',
                featureLabel: 'Code reviews',
                shot: {
                    kind: 'real',
                    id: 'review.detail',
            crop: [1140, 222, 1422, 1250],
                    alt: 'Happier side-by-side diff review with structured agent findings and inline comments.',
                },
            },
            {
                step: '05',
                station: 'Ship',
                icon: 'rocket',
                time: '11:40 AM',
                title: 'Ship straight to your own VPS and watch health checks pass',
                detail: 'Promote the verified build to your Hetzner or DigitalOcean box with encrypted runtime env secrets, live rollout logs, and one-click rollback if anything looks off.',
                featureSlug: '/features/deployments',
                featureLabel: 'Deployments',
                shot: {
                    kind: 'lab',
                    id: 'deployments/agent-live-noid',
                    mcrop: [960, 800, 1040, 1060],
                    size: [2880, 1880],
                    alt: 'Happier deployment screen showing a live verified release on a personal server.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'ZERO LOCK-IN WORKSPACE',
                title: 'Switch agents and models mid-thread without starting over.',
                text: 'Every session keeps one shared transcript, file tree, diff view, and approval boundary. Start a feature in Claude Code, hand a stubborn TypeScript error to Codex, and keep the entire context intact.',
                points: [
                    'Bring the Claude, ChatGPT/Codex, OpenCode, Cursor, or Antigravity subscriptions you already pay for.',
                    'Spawn parallel subagents for tests, docs, or migrations without leaving the conversation.',
                    'Pick up the exact same session on iPhone or iPad when you step away from your desk.',
                ],
                fact: 'No markup on tokens and no cloud seats: agents run on your own machines.',
                caption: 'Pick the agent, the model and how hard it thinks, right from the composer.',
                palette: 'daybreak',
                disc: '0.78,0.22,0.95',
                shot: {
                    kind: 'media',
                    id: 'providers/rpicker-MP1',
                    size: [1440, 940],
                    density: 1,
                    crop: [455, 24, 784, 900],
                    mcrop: [470, 105, 520, 275],
                    alt: 'Agent and model choices above the composer, with Sonnet running through OpenRouter.',
                },
                href: '/features/agents',
                linkLabel: 'Explore Agents & subagents',
            },
            {
                eyebrow: 'FLAT INFRASTRUCTURE BILLS',
                title: 'Deploy to the VPS you already own.',
                text: 'Keep your monthly bill predictable. Run repeatable release workflows that build, verify previews, inject encrypted secrets at runtime, and roll out cleanly to Hetzner, DigitalOcean, Fly.io, or your own bare-metal host.',
                points: [
                    'Preview every branch before promoting to production with one human confirmation.',
                    'Keep API keys and database URLs inside your encrypted vault instead of scattered environment files.',
                    'Roll back to any previous healthy release straight from deployment history.',
                ],
                caption: 'Manage preview URLs, production rollouts, and environment history right next to your code.',
                palette: 'sand',
                disc: '0.24,0.26,0.92',
                shot: {
                    kind: 'real',
                    id: 'deployments.hero',
            crop: [820, 330, 1260, 920],
                    mcrop: [840, 350, 1100, 650],
                    alt: 'Happier deployments overview showing live environments, release status, and rollback controls.',
                },
                href: '/features/deployments',
                linkLabel: 'Explore Deployments',
            },
        ],
        outcomes: [
            {
                icon: 'subagents',
                title: '4+ parallel agents, zero lock-in',
                detail: 'Mix Claude Code, Codex, OpenCode, Cursor, and Antigravity in one workspace, and switch agents mid-thread without losing history.',
                href: '/features/agents',
            },
            {
                icon: 'apps',
                title: 'Boards & repeatable Workflows',
                detail: 'Turn ad-hoc prompts into visual Kanban boards and reusable multi-step workflows that run the same checks before every release.',
                href: '/features/workflows',
            },
            {
                icon: 'rocket',
                title: 'Ship to your own VPS',
                detail: 'Keep infrastructure bills flat: deploy apps, run migrations, and watch logs on your own servers without per-seat cloud markups.',
                href: '/features/deployments',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/agents',
                label: 'Agents & subagents',
                why: 'Run Claude Code, Codex, OpenCode, and Antigravity side by side and switch models mid-thread.',
                icon: 'subagents',
            },
            {
                slug: '/features/boards',
                label: 'Boards & widgets',
                why: 'Organize parallel branches on Kanban or freeform boards with live status cards and shared widget filters.',
                icon: 'apps',
            },
            {
                slug: '/features/workflows',
                label: 'Workflows',
                why: 'Chain build, test, review, and release steps into one-click or scheduled pipelines.',
                icon: 'workflow',
            },
            {
                slug: '/features/usage-limits',
                label: 'Usage limits & pools',
                why: 'Sessions can move to a fresh account when quota runs low. Multi-provider pools can continue the session with a mapped model on another provider.',
                icon: 'gauge',
            },
            {
                slug: '/features/mobile',
                label: 'Mobile & tablet',
                why: 'Approve permissions and steer long-running sessions from iOS or Android. Decline a request with written guidance and keep long logs as editable attachments in the composer.',
                icon: 'phone',
            },
            {
                slug: '/features/deployments',
                label: 'Deployments',
                why: 'Push verified builds straight to your own VPS with zero-downtime rollouts.',
                icon: 'rocket',
            },
        ],
        faq: [
            {
                q: 'Do I have to buy tokens through Happier?',
                a: 'No. Happier runs the coding agents directly on your computer or VPS using the subscriptions and API keys you already pay for, with no markup on tokens.',
            },
            {
                q: 'Can I switch from Claude Code to Codex in the middle of a task?',
                a: 'Yes. Every session keeps one transcript, diff view, and permission boundary, so you can hand off a stuck turn to another model without starting over.',
            },
            {
                q: 'Does it work if I only have one laptop and a cheap VPS?',
                a: 'Yes. Run heavy sessions on your laptop during the day, or offload overnight builds and deploys to a $5 VPS over SSH with zero cloud lock-in.',
            },
        ],
    },
    {
        slug: 'engineering-teams',
        label: 'Engineering teams & code review',
        hint: 'Shared sessions, multi-model Reviews, Discussions, Channels',
        icon: 'team',
        mood: 'blue',
        palette: 'indigo',
        eyebrow: 'USE CASE · ENGINEERING TEAMS & CODE REVIEW',
        title: 'Turn solo agent sessions into shared team engineering.',
        lede: 'Share live sessions across teammates, run multi-model code reviews before humans spend a minute, hold threaded Discussions on architecture, and wire Slack, Discord, and GitHub Channels into scoped Team workspaces.',
        heroShot: {
            kind: 'real',
            id: 'team-members',
            mcrop: [1060, 340, 1100, 880],
            alt: 'A Team’s members in Happier’s Settings: Maya Park the owner, Alex Rivera an admin, Jules Chen a member and Sam Taylor a guest.',
        },
        heroCaption: 'Shared sessions, role-scoped permissions, and end-to-end encrypted collaboration across your engineering team.',
        walkEyebrow: 'HOW A TEAM SHIPS TOGETHER',
        walkTitle: 'From a Slack thread at 9:15 AM to a clean, reviewed PR with zero leaked keys.',
        walkLede: 'Walk through how engineers, Bots, and multiple models collaborate on the same change without copying context across tools.',
        metaTitle: 'Happier for Engineering Teams · Shared Agent Sessions',
        metaDescription:
            'Collaborate with shared agent sessions, multi-model code reviews, discussions, Slack/Discord/GitHub channels, and team-scoped encrypted secrets.',
        ogTitle: 'Happier for Engineering Teams & Code Review',
        ogDescription:
            'Shared sessions, multi-model Reviews, threaded Discussions, Slack/Discord/GitHub Channels, and role-scoped encrypted Secrets.',
        journeySteps: [
            {
                step: '01',
                station: 'From Slack',
                icon: 'channels',
                time: '09:15 AM',
                title: 'Start a scoped task straight from Slack or Discord',
                detail: 'A product engineer mentions your Happier Bot in #backend about a flaky billing retry. Happier opens a scoped session linked right back to the thread with clear reply rules.',
                featureSlug: '/features/channels',
                featureLabel: 'Channels',
                shot: {
                    kind: 'lab',
                    id: 'channels/session-S1',
                    mcrop: [1900, 80, 960, 900],
                    size: [2880, 1880],
                    alt: 'Happier session linked directly to a team chat channel with scoped reply controls.',
                },
            },
            {
                step: '02',
                station: 'Pair',
                icon: 'team',
                time: '09:48 AM',
                title: 'Pair inside the same live session',
                detail: 'Two engineers watch the live transcript, test output, and file diffs together in real time: one steers the edge case while the other inspects the SQL query plan.',
                featureSlug: '/features/teams',
                featureLabel: 'Teams & sharing',
                shot: {
                    kind: 'real',
                    id: 'session-share.hero',
            crop: [329, 296, 2232, 480],
                    mcrop: [329, 296, 1000, 480],
                    alt: 'Happier shared session screen showing teammate access controls and live collaboration.',
                },
            },
            {
                step: '03',
                station: 'Cross-check',
                icon: 'review',
                time: '10:30 AM',
                title: 'Let two models cross-check the diff before human review',
                detail: 'Before asking a staff engineer to review, Claude Code and Codex run an independent pass over the diff, catching an idempotency bug and leaving crisp inline suggestions.',
                featureSlug: '/features/reviews',
                featureLabel: 'Code reviews',
                shot: {
                    kind: 'real',
                    id: 'review.detail',
            crop: [1140, 222, 1422, 1250],
                    alt: 'Happier code review interface with multi-model findings and inline diff comments.',
                },
            },
            {
                step: '04',
                station: 'Discuss',
                icon: 'chat',
                time: '11:10 AM',
                title: 'Settle the architecture tradeoff in a Discussion',
                detail: 'Bring teammates and a Bot into one threaded Discussion to compare two retry strategies, so the decision stays linked to the repo and resulting commits instead of vanishing in chat.',
                featureSlug: '/features/discussions',
                featureLabel: 'Discussions',
                shot: {
                    kind: 'lab',
                    id: 'discussions/opinion-T3-A',
                    mcrop: [1900, 60, 960, 1300],
                    size: [2880, 1880],
                    alt: 'Happier team Discussion thread comparing architectural options with people and agents.',
                },
            },
            {
                step: '05',
                station: 'Credentials',
                icon: 'key',
                time: '11:45 AM',
                title: 'Grant staging credentials without pasting a single key',
                detail: 'Approve scoped runtime access to the staging Stripe test key from your E2EE vault or 1Password. The test suite runs cleanly while secrets stay masked in every log and transcript.',
                featureSlug: '/features/secrets',
                featureLabel: 'Encrypted secrets',
                shot: {
                    kind: 'lab',
                    id: 'secrets/share-secret',
                    size: [2880, 1880],
                    crop: [880, 130, 1120, 1000],
                    alt: 'Happier encrypted secret sharing dialog with role-scoped access and runtime masking.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'MEET YOUR TEAM WHERE THEY TALK',
                title: 'Slack, Discord, Telegram, and GitHub wired straight into sessions.',
                text: 'Stop copy-pasting terminal snippets into chat. Happier Channels bridge your team’s existing rooms directly to Bots and sessions with clear mention policies, compact status updates, and per-channel permissions.',
                points: [
                    'Trigger bug investigations or PR summaries straight from a Slack thread or GitHub comment.',
                    'Control exactly who can steer a Bot or approve commands in every channel.',
                    'Keep long noisy tool logs in Happier while posting crisp summaries back to chat.',
                ],
                caption: 'Configure Slack, Discord, Telegram, Email, and GitHub bridges from one Channels screen.',
                palette: 'indigo',
                disc: '0.76,0.2,0.95',
                shot: {
                    kind: 'real',
                    id: 'channels.hero',
            crop: [329, 370, 2222, 1160],
                    mcrop: [342, 369, 918, 891],
                    alt: 'Happier Channels configuration screen connecting Slack, Discord, and GitHub.',
                },
                href: '/features/channels',
                linkLabel: 'Explore Channels',
            },
            {
                eyebrow: 'SCOPED TEAM CREDENTIALS',
                title: 'Scoped credentials with full visibility and instant revocation.',
                text: 'Teammates and Bots can run integration tests against staging without anyone copying plaintext API keys into local environment files. Every credential grant is encrypted end to end, auditable, and revocable in one click.',
                points: [
                    'Connect 1Password or Happier’s E2EE vault once and scope secrets per team or project.',
                    'See exactly which teammate or Bot used a credential and when.',
                    'Revoke access immediately when a contractor rolls off or a token rotates.',
                ],
                fact: 'Secrets are injected only into approved command environments and redacted from transcripts.',
                caption: 'Team credential usage log showing scoped access without exposing plaintext values.',
                palette: 'lagoon',
                disc: '0.26,0.22,0.95',
                shot: {
                    kind: 'real',
                    id: 'team.credential-usage',
                    mcrop: [846, 342, 1206, 1026],
                    alt: 'Happier team credential usage audit view showing scoped secret access history.',
                },
                href: '/features/secrets',
                linkLabel: 'Explore Encrypted secrets',
            },
        ],
        outcomes: [
            {
                icon: 'review',
                title: 'Multi-model code reviews',
                detail: 'Catch subtle bugs before human review by pairing independent models on every diff with inline comments and one-click fixes.',
                href: '/features/reviews',
            },
            {
                icon: 'channels',
                title: 'Native Slack, Discord & GitHub Channels',
                detail: 'Trigger sessions, approve permissions, and post compact review summaries directly where your engineering team already talks.',
                href: '/features/channels',
            },
            {
                icon: 'team',
                title: 'Teams & scoped encrypted Secrets',
                detail: 'Share sessions and workspaces with role-based permissions while keeping API keys and staging credentials end-to-end encrypted.',
                href: '/features/teams',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/teams',
                label: 'Teams & sharing',
                why: 'Share live sessions, boards, and workspaces across engineers with clear roles.',
                icon: 'team',
            },
            {
                slug: '/features/reviews',
                label: 'Code reviews',
                why: 'Combine human inline comments with multi-model automated diff reviews.',
                icon: 'review',
            },
            {
                slug: '/features/discussions',
                label: 'Discussions',
                why: 'Debate specs and agent proposals in persistent threads linked to code.',
                icon: 'chat',
            },
            {
                slug: '/features/channels',
                label: 'Channels',
                why: 'Bridge Slack, Discord, and GitHub events directly into Happier sessions.',
                icon: 'channels',
            },
            {
                slug: '/features/secrets',
                label: 'Encrypted secrets',
                why: 'Scope 1Password and E2EE vault secrets per team and project with masked logs.',
                icon: 'key',
            },
            {
                slug: '/features/bots',
                label: 'Bots & schedules',
                why: 'Automate PR triage, CI failure fixes, and nightly dependency checks.',
                icon: 'bot',
            },
        ],
        faq: [
            {
                q: 'Can two engineers watch or steer the same agent session?',
                a: 'Yes. Shared sessions stream the live transcript, diffs, and terminal output to every authorized teammate, with explicit permission controls over who can approve or send turns.',
            },
            {
                q: 'How do team Secrets stay out of model prompts and transcripts?',
                a: 'Secrets are stored in your E2EE vault or 1Password and injected only into the runtime environment of approved commands, with automatic redaction across transcripts and logs.',
            },
            {
                q: 'Does Happier replace GitHub PRs?',
                a: 'No, it complements them. Happier syncs diffs, review comments, and status checks with GitHub while giving your team a much faster multi-model pre-review loop.',
            },
        ],
    },
    {
        slug: 'software-factory',
        label: 'Autonomous software factory',
        hint: 'Issues → Ready queue → Parallel worktrees → Review → Deploy',
        icon: 'factory',
        mood: 'ember',
        palette: 'daybreak',
        eyebrow: 'USE CASE · AUTONOMOUS SOFTWARE FACTORY',
        title: 'From labeled issue to preview deploy, with humans at the exact gates that matter.',
        lede: 'Label an issue agent-ok and let Happier move it through the Ready queue, isolated git worktrees, an Approval Reviewer, multi-model code review, preview deployments, and live monitoring triage.',
        heroShot: {
            kind: 'real',
            id: 'workflow-run.hero',
            mcrop: [792, 360, 1386, 1224],
            alt: 'Happier workflow run showing staged implementation, independent code review, and preview deployment.',
        },
        heroCaption: 'Deterministic multi-stage runs on your own machines. Every merge and production release still waits for you.',
        walkEyebrow: 'THE FACTORY FLOOR, STEP BY STEP',
        walkTitle: 'Five stages from a labeled backlog ticket to closed-loop production monitoring.',
        walkLede: 'Click through each stage to see how Happier keeps autonomous work isolated, verifiable, and human-gated.',
        metaTitle: 'Autonomous Software Factory · End-to-End Agents | Happier',
        metaDescription:
            'Turn agent-ok issues into parallel worktrees, automated approval gates, multi-model reviews, preview deploys, and live monitoring triage.',
        ogTitle: 'Happier Autonomous Software Factory',
        ogDescription:
            'Issues (agent-ok) → Ready queue → Parallel worktrees → Approval Reviewer → Multi-model Review → Preview Deploy → Monitoring triage.',
        journeySteps: [
            {
                step: '01',
                station: 'Label',
                icon: 'issue',
                time: '08:30 AM',
                title: 'Label three backlog bugs agent-ok into the Ready queue',
                detail: 'Triage GitHub, Linear, or native Happier Issues with clear acceptance criteria. The moment a ticket gets the agent-ok label, it enters the prioritized Ready queue with collision-free claiming. A configured Linear assignment or comment @mention can also start a Workflow for allowed senders.',
                featureSlug: '/features/issues',
                featureLabel: 'Issues & triage',
                shot: {
                    kind: 'lab',
                    id: 'issues/list',
                    mcrop: [520, 150, 1300, 1150],
                    size: [2880, 1800],
                    alt: 'Happier Issues list showing triaged tickets ready for agent pickup.',
                },
            },
            {
                step: '02',
                station: 'Fan out',
                icon: 'branch',
                time: '08:42 AM',
                title: 'Fan out into isolated git worktrees automatically',
                detail: 'A repeatable Workflow assigns each claimed issue to its own git worktree and machine slot, so three agents write code and run tests in parallel without touching your main checkout.',
                featureSlug: '/features/workflows',
                featureLabel: 'Workflows',
                shot: {
                    kind: 'lab',
                    id: 'workflows/editor-F1',
                    mcrop: [880, 80, 1420, 1400],
                    size: [2880, 1880],
                    alt: 'Happier workflow editor configuring parallel worktree stages and triggers.',
                },
            },
            {
                step: '03',
                station: 'Approve',
                icon: 'check',
                time: '09:15 AM',
                title: 'Pause only at the gate that touches production data',
                detail: 'Unit tests, linting, and local edits flow uninterrupted. When a task proposes a schema migration or touches a protected secret, the run stops and waits for a person to approve it.',
                featureSlug: '/features/software-factory',
                featureLabel: 'Software factory',
                shot: {
                    kind: 'lab',
                    id: 'workflows/review-V1',
                    mcrop: [1860, 40, 1000, 1250],
                    size: [2880, 1880],
                    alt: 'Happier workflow approval gate waiting for human verification before proceeding.',
                },
            },
            {
                step: '04',
                station: 'Preview',
                icon: 'browser',
                time: '09:50 AM',
                title: 'Cross-check the diff & spin up a live PR preview',
                detail: 'An independent model reviews the patch against the issue spec, then Happier boots an isolated preview environment for the pull request so you can click through the live fix before merging.',
                featureSlug: '/features/deployments',
                featureLabel: 'Deployments',
                shot: {
                    kind: 'lab',
                    id: 'deployments/d5d-pr',
                    mcrop: [1100, 250, 1500, 1000],
                    size: [2880, 1880],
                    alt: 'Happier PR preview deployment ready for verification alongside pull request checks.',
                },
            },
            {
                step: '05',
                station: 'Triage',
                icon: 'pulse',
                time: '02:14 PM',
                title: 'Catch a production spike and open a triage session',
                detail: 'Hours after merge, Monitoring flags an elevated 500 rate on a checkout route. Happier links the trace straight into an investigation session and prepares a rollback or fix PR.',
                featureSlug: '/features/monitoring',
                featureLabel: 'Monitoring',
                shot: {
                    kind: 'lab',
                    id: 'monitoring/inbox-item',
                    mcrop: [1760, 150, 1100, 1100],
                    size: [2880, 1880],
                    alt: 'Happier monitoring inbox showing a live production alert ready for agent investigation.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'PARALLEL WORKERS, ZERO MERGE CHAOS',
                title: 'Approve the plan once; let parallel workers build in isolated worktrees.',
                text: 'A lead agent breaks a scoped milestone into clean subtasks, dispatches parallel workers into separate git worktrees, and collects test results and pull requests, while you stay in control of every gate.',
                points: [
                    'Per-rule concurrency caps protect your laptops and build boxes from overload.',
                    'Version-checked Task claims guarantee two agents never overwrite each other’s branch.',
                    'Pause every scheduled Bot and trigger across the fleet with one tap.',
                ],
                caption: 'Delegated worker runs tracked cleanly from plan to verified pull request.',
                palette: 'daybreak',
                disc: '0.78,0.22,0.95',
                shot: {
                    kind: 'real',
                    id: 'delegated-work.hero',
            crop: [1140, 222, 1422, 1250],
                    mcrop: [1152, 450, 1368, 900],
                    alt: 'Happier delegated work view showing parallel subagent workers and status.',
                },
                href: '/features/software-factory',
                linkLabel: 'Explore Software factory',
            },
            {
                eyebrow: 'CLOSED-LOOP OPERATIONS',
                title: 'Detect regressions in production and roll back in one step.',
                text: 'Shipping faster only works when recovery is even faster. Happier watches uptime checks and live telemetry, investigates spikes automatically, and lets you roll back any environment straight from incident triage.',
                points: [
                    'Correlate errors directly to the deployment and commit that introduced them.',
                    'Hand failing alerts straight to a read-first diagnostic session before touching production.',
                    'Trigger a verified rollback and open a follow-up fix PR from the same timeline.',
                ],
                fact: 'Production rollbacks and merges always stay explicit human decisions.',
                caption: 'Incident investigation timeline showing an alert diagnosed and safely rolled back.',
                palette: 'orchid',
                disc: '0.24,0.24,0.92',
                shot: {
                    kind: 'lab',
                    id: 'monitoring/inv-rolled',
                    size: [2880, 1880],
                    mcrop: [1020, 940, 1430, 780],
                    alt: 'Happier monitoring investigation screen confirming a safe rollback after an alert.',
                },
                href: '/features/monitoring',
                linkLabel: 'Explore Monitoring',
            },
        ],
        outcomes: [
            {
                icon: 'factory',
                title: 'End-to-end issue-to-deploy pipeline',
                detail: 'Connect Issues, Boards, Workflows, and Bots into one deterministic pipeline where every stage leaves an auditable trail.',
                href: '/features/software-factory',
            },
            {
                icon: 'branch',
                title: 'Parallel worktrees without merge chaos',
                detail: 'Every queued task runs in its own git worktree and isolated environment, keeping your main checkout clean at all times.',
                href: '/features/workflows',
            },
            {
                icon: 'pulse',
                title: 'Preview deploys & live Monitoring triage',
                detail: 'Verify every change on a live preview URL before merge and route production alerts back into automated triage sessions.',
                href: '/features/monitoring',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/software-factory',
                label: 'Software factory',
                why: 'Orchestrate queues, approval gates, and autonomous delivery loops end to end.',
                icon: 'factory',
            },
            {
                slug: '/features/issues',
                label: 'Issues & triage',
                why: 'Feed agent-ok tasks directly from GitHub or Happier Issues into the Ready queue.',
                icon: 'issue',
            },
            {
                slug: '/features/workflows',
                label: 'Workflows',
                why: 'Run parallel worktrees, test matrices, and staged approval pipelines reliably.',
                icon: 'workflow',
            },
            {
                slug: '/features/reviews',
                label: 'Code reviews',
                why: 'Require independent multi-model review sign-off before any PR ships.',
                icon: 'review',
            },
            {
                slug: '/features/deployments',
                label: 'Deployments',
                why: 'Spin up isolated preview environments for every agent-authored pull request.',
                icon: 'rocket',
            },
            {
                slug: '/features/monitoring',
                label: 'Monitoring',
                why: 'Detect post-deploy regressions and feed incidents back into agent triage.',
                icon: 'pulse',
            },
        ],
        faq: [
            {
                q: 'How do we prevent autonomous agents from shipping unsafe changes?',
                a: 'Every stage has explicit approval gates. You decide which actions auto-approve (like running unit tests) and which always require an Approval Reviewer or human sign-off (like migrations or production deploys).',
            },
            {
                q: 'Can different models handle implementation and review?',
                a: 'Yes. A common factory pattern uses one model to write the patch in a worktree and a different model family to perform the adversarial code review.',
            },
            {
                q: 'Do we need a new issue tracker to use the Ready queue?',
                a: 'No. You can sync directly with GitHub Issues using labels like agent-ok, or manage tasks natively on Happier Issues and Boards.',
            },
        ],
    },
    {
        slug: 'remote-dev',
        label: 'Remote, GPU & VPS development',
        hint: 'Zero-install SSH/Coder, worker pools, encrypted direct tunnel',
        icon: 'machines',
        mood: 'calm',
        palette: 'glacier',
        eyebrow: 'USE CASE · REMOTE, GPU & VPS DEVELOPMENT',
        title: 'Keep the heavy compute on your GPU box or VPS, and steer it from any screen.',
        lede: 'Attach to remote Linux hosts and Coder workspaces with zero-install SSH, offload builds and agent runs to a worker pool, and inspect live diffs and terminals from a laptop or iPad over an encrypted direct tunnel.',
        heroShot: {
            kind: 'lab',
            id: 'remote-workspaces/project-ok',
            size: [2880, 1880],
            mcrop: [760, 90, 1240, 980],
            alt: 'Happier connected to a remote SSH workspace with live repository health and agent controls.',
        },
        heroCaption: 'Zero-install remote workspace attached over SSH. Your laptop stays cool while heavy compute runs remotely.',
        walkEyebrow: 'REMOTE COMPUTE WITHOUT FRICTION',
        walkTitle: 'From attaching an SSH GPU box to driving it live from a browser over an encrypted direct tunnel.',
        walkLede: 'See how Happier connects your local editor habits to beefy remote hardware with zero inbound firewall ports.',
        metaTitle: 'Remote, GPU & VPS Development · SSH & Coder | Happier',
        metaDescription:
            'Code on GPU boxes, VPSs, and Coder workspaces with zero-install SSH, worker-pool offloading, live diffs, and an encrypted direct tunnel from any device.',
        ogTitle: 'Happier for Remote, GPU & VPS Development',
        ogDescription:
            'Zero-install SSH and Coder workspaces, worker-pool offloading, live diffs and terminals on iPad or laptop, and an encrypted direct tunnel.',
        journeySteps: [
            {
                step: '01',
                station: 'Attach',
                icon: 'server',
                time: '09:05 AM',
                title: 'Attach any SSH host or Coder workspace in seconds',
                detail: 'Pick your 8-GPU training box, Hetzner dev server, or Coder template from the workspace menu. Zero fragile remote IDE daemons to pre-install or babysit.',
                featureSlug: '/features/remote-workspaces',
                featureLabel: 'Remote workspaces',
                shot: {
                    kind: 'lab',
                    id: 'remote-workspaces/add-menu',
                    size: [2880, 1880],
            crop: [40, 80, 1420, 1130],
                    alt: 'Happier add remote workspace menu with SSH and Coder options.',
                },
            },
            {
                step: '02',
                station: 'Offload',
                icon: 'machines',
                time: '09:20 AM',
                title: 'Offload heavy builds & sandboxes to a worker pool',
                detail: 'Send Rust builds, monorepo test suites, and isolated Docker or Lima agent sandboxes to your remote Machines while your ultrabook stays quiet on battery.',
                featureSlug: '/features/machines',
                featureLabel: 'Machines & sandboxes',
                shot: {
                    kind: 'lab',
                    id: 'machines/isolation-page',
                    mcrop: [700, 420, 1300, 1100],
                    size: [2880, 1892],
                    alt: 'Happier machine isolation settings showing Docker, VM, and remote sandbox tiers.',
                },
            },
            {
                step: '03',
                station: 'Terminal',
                icon: 'terminal',
                time: '10:05 AM',
                title: 'Drive responsive remote terminals right beside the agent',
                detail: 'Inspect GPU utilization, tail server logs, or run interactive shells in persistent terminal tabs next to the transcript, with no broken tmux scrollback or dropped SSH pipes.',
                featureSlug: '/features/terminal',
                featureLabel: 'Terminal & shells',
                shot: {
                    kind: 'lab',
                    id: 'terminal/agent-terminal',
                    mcrop: [640, 600, 1260, 1240],
                    size: [2882, 1880],
                    alt: 'Happier terminal running side by side with an active coding agent session.',
                },
            },
            {
                step: '04',
                station: 'Browser',
                icon: 'browser',
                time: '11:30 AM',
                title: 'Connect directly from any browser over an encrypted tunnel',
                detail: 'Open Happier on an iPad or locked-down browser and talk straight to your remote dev box over an end-to-end encrypted direct tunnel with zero port forwarding.',
                featureSlug: '/features/browser',
                featureLabel: 'Browser & direct tunnel',
                shot: {
                    kind: 'lab',
                    id: 'remote-workspaces/browse-tree',
                    mcrop: [800, 160, 1300, 1160],
                    size: [2880, 1880],
                    alt: 'Happier browsing the file tree of a remote workspace.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'ONE FLEET, ONE PICKER',
                title: 'Mix your MacBook, Linux VPSs, and GPU boxes in one workspace.',
                text: 'Keep lightweight edits local and dispatch heavy compilation, model evaluation, or parallel agent sessions to remote Machines, all visible in one unified Machines view with live health and online status.',
                points: [
                    'No inbound firewall rules required: outbound encrypted relays and direct tunnels work behind NAT and private VPCs.',
                    'Close your laptop lid mid-build; remote sessions keep running and sync immediately when you return.',
                    'Isolate risky agent runs inside Docker containers or Lima VMs on any host.',
                ],
                caption: 'Manage local and remote Machines, health status, and worker pools in one place.',
                palette: 'glacier',
                disc: '0.76,0.22,0.95',
                shot: {
                    kind: 'real',
                    id: 'machines-settings.hero',
                    mcrop: [621, 351, 1539, 1143],
                    alt: 'Happier Machines settings showing connected local and remote compute hosts.',
                },
                href: '/features/machines',
                linkLabel: 'Explore Machines & sandboxes',
            },
            {
                eyebrow: 'REMOTE LOCALHOST, ZERO TUNNELS',
                title: 'Inspect remote web apps right inside Happier’s browser preview.',
                text: 'When an agent boots a dev server or Storybook on a remote host, you do not need to juggle SSH port forwards. Open the live preview beside the transcript and watch the agent verify UI changes in real time.',
                points: [
                    'View remote localhost services directly with console logs and DOM inspection.',
                    'Mark up visual bugs right on the preview and send annotated feedback straight to the agent.',
                    'Take manual control of the browser session in one click whenever you want to test an edge case.',
                ],
                fact: 'Works across desktop, iPad, and web browsers without opening public ports on your dev box.',
                caption: 'Live remote service preview embedded right beside the coding session.',
                palette: 'lagoon',
                disc: '0.24,0.24,0.92',
                shot: {
                    kind: 'lab',
                    id: 'browser/local-services',
                    size: [2882, 1880],
                    mcrop: [2120, 20, 640, 660],
                    alt: 'Happier built-in browser preview connected to remote local services.',
                },
                href: '/features/browser',
                linkLabel: 'Explore Browser & direct tunnel',
            },
        ],
        outcomes: [
            {
                icon: 'folder',
                title: 'Zero-install SSH & Coder workspaces',
                detail: 'Attach to existing SSH hosts, cloud VMs, and Coder templates in seconds without maintaining fragile remote IDE daemons.',
                href: '/features/remote-workspaces',
            },
            {
                icon: 'machines',
                title: 'Worker-pool offloading',
                detail: 'Keep your laptop battery intact by dispatching builds, test runs, and multi-agent sessions across your pool of remote Machines.',
                href: '/features/machines',
            },
            {
                icon: 'browser',
                title: 'Encrypted direct tunnel from any device',
                detail: 'Review diffs and drive remote terminals from an iPad or locked-down browser over end-to-end encrypted peer-to-peer connections.',
                href: '/features/browser',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/remote-workspaces',
                label: 'Remote workspaces',
                why: 'Attach to SSH servers, GPU instances, and Coder workspaces with zero remote setup.',
                icon: 'folder',
            },
            {
                slug: '/features/machines',
                label: 'Machines & sandboxes',
                why: 'Manage local laptops, Docker/Lima sandboxes, and remote worker pools in one list.',
                icon: 'machines',
            },
            {
                slug: '/features/terminal',
                label: 'Terminal & shells',
                why: 'Run persistent, responsive remote shells alongside every agent session.',
                icon: 'terminal',
            },
            {
                slug: '/features/files',
                label: 'Files & diffs',
                why: 'Browse remote trees and inspect clean syntax-highlighted diffs instantaneously.',
                icon: 'file',
            },
            {
                slug: '/features/search',
                label: 'Code search',
                why: 'Search massive remote repositories quickly without syncing gigabytes locally.',
                icon: 'search',
            },
            {
                slug: '/features/browser',
                label: 'Browser & direct tunnel',
                why: 'Access your remote dev boxes from any browser or iPad over an encrypted direct tunnel.',
                icon: 'browser',
            },
        ],
        faq: [
            {
                q: 'Do I have to open inbound firewall ports on my GPU box or VPS?',
                a: 'No. Happier connects over outbound encrypted relays or an encrypted direct tunnel, so your remote machine can stay behind NAT or a private VPC.',
            },
            {
                q: 'What happens if my laptop lid closes or Wi-Fi drops?',
                a: 'Your agent session and terminal keep running on the remote host. When you reconnect from your laptop, browser, or iPad, the full transcript and diff state catch up immediately.',
            },
            {
                q: 'Can I mix local and remote machines in the same workspace?',
                a: 'Yes. Run lightweight sessions locally while sending heavy GPU training, Rust builds, or monorepo tests to remote worker pools from the same UI.',
            },
        ],
    },
    {
        slug: 'on-the-go',
        label: 'Code from anywhere (mobile & notch)',
        hint: 'MacBook notch, iPhone push approvals, iPad terminal, Voice',
        icon: 'voice',
        mood: 'dawn',
        palette: 'aurora',
        eyebrow: 'USE CASE · CODE FROM ANYWHERE',
        title: 'Stay in flow from the MacBook notch to iPhone lock-screen approvals.',
        lede: 'Glance at live agent activity in your MacBook notch or menu bar, approve risky tool calls from an iPhone lock-screen notification, dock a real terminal on iPad, and steer complex refactors hands-free with Voice.',
        heroShot: {
            kind: 'real',
            id: 'voice.hero',
            alt: 'Happier live Voice steering and multi-device session control.',
        },
        heroCaption: 'Stay connected to running agents without window switching, at your desk, on a walk, or from a cafe.',
        walkEyebrow: 'FLOW WITHOUT BEING CHAINED TO A DESK',
        walkTitle: 'From a two-second notch glance at 9:25 AM to an iPad terminal check at 11:15 AM.',
        walkLede: 'Follow one session as it moves across MacBook notch, iPhone, Voice, and iPad.',
        metaTitle: 'Code from Anywhere · Notch, Mobile & Voice | Happier',
        metaDescription:
            'Steer coding agents from the MacBook notch, menu bar, iPhone lock-screen push approvals, iPad docked terminal, and live Voice.',
        ogTitle: 'Code from Anywhere with Happier',
        ogDescription:
            'MacBook notch & menu-bar mode, iPhone lock-screen push approvals, iPad docked terminal, and Voice steering.',
        journeySteps: [
            {
                step: '01',
                station: 'Notch',
                icon: 'devices',
                time: '09:25 AM',
                title: 'Keep agents alive in the MacBook notch while you stay in your editor',
                detail: 'Collapse Happier around your MacBook camera notch (or a floating pill on Windows and Linux). Hover for two seconds to check progress or answer a question without losing window focus.',
                featureSlug: '/features/desktop',
                featureLabel: 'Desktop & notch',
                shot: {
                    kind: 'lab',
                    id: 'voice/island',
                    mcrop: [1900, 200, 980, 1500],
                    size: [2880, 1880],
                    alt: 'Happier ambient notch and island overlay showing live agent progress.',
                },
            },
            {
                step: '02',
                station: 'Lock screen',
                icon: 'phone',
                time: '10:12 AM',
                title: 'Approve a staging migration from your iPhone lock screen',
                detail: 'Step away to grab coffee while the test suite runs. When the agent asks to run a database migration, a push notification reaches your iPhone lock screen. Read the command, then tap Approve or Deny.',
                featureSlug: '/features/mobile',
                featureLabel: 'Mobile & tablet',
                shot: {
                    kind: 'real',
                    id: 'session-handoff.hero',
            crop: [1140, 222, 1422, 1250],
                    alt: 'Happier handing a running session over to another device.',
                },
            },
            {
                step: '03',
                station: 'Voice',
                icon: 'voice',
                time: '10:40 AM',
                title: 'Get a spoken brief and steer the next turn hands-free',
                detail: 'Ask Happier to summarize what changed while you walk. Dictate a quick course correction and Happier transcribes and delivers crisp instructions straight into the active session.',
                featureSlug: '/features/voice',
                featureLabel: 'Voice steering',
                shot: {
                    kind: 'lab',
                    id: 'voice/brief-me',
                    mcrop: [1000, 80, 1880, 1450],
                    size: [2882, 1880],
                    alt: 'Happier Voice brief summarizing completed agent work and next steps.',
                },
            },
            {
                step: '04',
                station: 'iPad',
                icon: 'terminal',
                time: '11:15 AM',
                title: 'Dock a terminal beside your session on iPad',
                detail: 'Open your iPad at a cafe, inspect the diff, or drop into a terminal tab for one quick command.',
                featureSlug: '/features/terminal',
                featureLabel: 'Terminal',
                shot: {
                    kind: 'lab',
                    id: 'terminal/tabs',
                    mcrop: [660, 900, 1300, 950],
                    size: [2880, 1880],
                    alt: 'Happier terminal tabs open beside a coding session.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'Device handoff',
                title: 'Start in your terminal, continue on your phone, finish on iPad.',
                text: 'Every Happier session syncs end to end across macOS, Windows, Linux, web, iOS, and Android. Hand a live session between your local terminal and mobile companion without dropping a single tool call.',
                points: [
                    'One-scan E2EE QR pairing connects your phone or tablet in seconds.',
                    'Lock-screen notifications show the command and let you Approve or Deny.',
                    'iPad unlocks a multi-pane workspace with a docked interactive terminal beside the diff.',
                ],
                caption: 'Instant session handoff across terminal, desktop, web, and mobile.',
                palette: 'aurora',
                disc: '0.78,0.2,0.95',
                shot: {
                    kind: 'real',
                    id: 'session-handoff.hero',
            crop: [1140, 222, 1422, 1250],
                    mcrop: [1170, 810, 1368, 612],
                    alt: 'Happier session handoff interface transferring live control across devices.',
                },
                href: '/features/mobile',
                linkLabel: 'Explore Mobile & tablet',
            },
            {
                eyebrow: 'VOICE BUILT FOR CODE',
                title: 'Talk naturally. Happier turns speech into clear instructions for your agent.',
                text: 'Voice in Happier is wired directly into your live session layer, not a disconnected dictation box. Reference files, ask what failed in CI, or steer Claude Code, Codex, and OpenCode the exact same way.',
                points: [
                    'Works identically across every coding agent you run inside Happier.',
                    'Full searchable transcript keeps spoken directions alongside tool calls and diffs.',
                    'Push-to-talk or hands-free conversation modes on desktop and mobile.',
                ],
                fact: 'Every voice turn stays inside the same end-to-end encrypted session transcript.',
                caption: 'Voice transcript paired directly with live session actions and file edits.',
                palette: 'daybreak',
                disc: '0.24,0.24,0.92',
                shot: {
                    kind: 'lab',
                    id: 'voice/transcript',
                    size: [2880, 1880],
                    mcrop: [1060, 220, 1320, 880],
                    alt: 'Happier Voice transcript showing spoken instructions translated into live session turns.',
                },
                href: '/features/voice',
                linkLabel: 'Explore Voice steering',
            },
        ],
        outcomes: [
            {
                icon: 'devices',
                title: 'MacBook notch & menu-bar presence',
                detail: 'See what your agents are doing without opening a window: expand the notch to check progress or respond to an agent in two seconds.',
                href: '/features/desktop',
            },
            {
                icon: 'phone',
                title: 'iPhone push approvals & iPad dock',
                detail: 'Approve or deny tool calls from a lock-screen notification, or switch to a docked terminal and diff review on iPad.',
                href: '/features/mobile',
            },
            {
                icon: 'voice',
                title: 'Natural Voice steering',
                detail: 'Dictate follow-ups, review feedback, and new tasks hands-free, grounded in your live repo context and active session.',
                href: '/features/voice',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/desktop',
                label: 'Desktop & notch',
                why: 'Run in MacBook notch or menu-bar mode for zero-friction ambient monitoring.',
                icon: 'devices',
            },
            {
                slug: '/features/mobile',
                label: 'Mobile & tablet',
                why: 'Approve permissions from an iPhone notification and review with a docked layout on iPad.',
                icon: 'phone',
            },
            {
                slug: '/features/voice',
                label: 'Voice steering',
                why: 'Speak follow-ups and course corrections directly into active agent sessions.',
                icon: 'voice',
            },
            {
                slug: '/features/terminal',
                label: 'Terminal & shells',
                why: 'Drop into a live docked shell on iPad or desktop whenever you want manual control.',
                icon: 'terminal',
            },
            {
                slug: '/features/reviews',
                label: 'Code reviews',
                why: 'Read mobile-friendly diffs and leave inline comments from anywhere.',
                icon: 'review',
            },
            {
                slug: '/features/computer-use',
                label: 'Computer use',
                why: 'Watch live visual verification when agents test your desktop or web UI remotely.',
                icon: 'pointer',
            },
        ],
        faq: [
            {
                q: 'Are lock-screen approvals secure if someone picks up my phone?',
                a: 'Yes. Approvals arrive as push notifications with Approve and Deny actions, and the session content stays end-to-end encrypted.',
            },
            {
                q: 'Does Voice steering work with any coding agent?',
                a: 'Yes. Voice feeds directly into Happier’s unified session layer, so you can steer Claude Code, Codex, OpenCode, or Antigravity the same way.',
            },
            {
                q: 'Can I start a session on my MacBook and finish reviewing it on an iPad?',
                a: 'Yes. Every session syncs in real time across macOS, Windows, Linux, web, iOS, and Android with the same transcript, files, and terminal.',
            },
        ],
    },
    {
        slug: 'self-hosted',
        label: 'Self-hosted & regulated teams',
        hint: '1-command MIT Home to Kubernetes, E2EE, SSO/mTLS, audit trails',
        icon: 'cloud',
        mood: 'calm',
        palette: 'moss',
        eyebrow: 'USE CASE · SELF-HOSTED & REGULATED TEAMS',
        title: 'End-to-end encrypted by default, from one command to Kubernetes.',
        lede: 'Run the entire Happier control plane on your own infrastructure in one command or scale out on Kubernetes. Keep transcripts and code end-to-end encrypted with SSO/mTLS, masked credentials, and verifiable audit trails.',
        heroShot: {
            kind: 'real',
            id: 'relay-settings.hero',
            mcrop: [800, 300, 1300, 540],
            alt: 'Happier self-hosted relay configuration showing private server profiles and encryption status.',
        },
        heroCaption: 'Point every device to your own MIT-licensed relay, with end-to-end encryption on by default.',
        walkEyebrow: 'DAY ONE IN A REGULATED ENVIRONMENT',
        walkTitle: 'From a private relay deploy at 9:00 AM to SSO, private models, and audited approvals.',
        walkLede: 'Walk through how security and platform teams roll out coding agents without surrendering data sovereignty.',
        metaTitle: 'Self-Hosted & Regulated Teams · E2EE & SSO | Happier',
        metaDescription:
            'Deploy Happier from a 1-command MIT Home server to Kubernetes with end-to-end encryption, SSO/mTLS, masked credentials, and audit trails.',
        ogTitle: 'Happier for Self-Hosted & Regulated Teams',
        ogDescription:
            '1-command MIT Home to Kubernetes, end-to-end encrypted relay, SSO/mTLS, masked credentials, and enterprise audit trails.',
        journeySteps: [
            {
                step: '01',
                station: 'Deploy',
                icon: 'server',
                time: '09:00 AM',
                title: 'Deploy the MIT Home server or Kubernetes cluster',
                detail: 'Start with a single-command MIT-licensed server on a private VPS or Mac mini using SQLite, or roll out multi-node Postgres and Redis on Kubernetes inside your VPC.',
                featureSlug: '/features/self-hosting',
                featureLabel: 'Self-hosting',
                shot: {
                    kind: 'lab',
                    id: 'servers/add-ready',
                    mcrop: [930, 100, 1500, 1150],
                    size: [2880, 1880],
                    alt: 'Happier server onboarding screen showing a ready self-hosted instance.',
                },
            },
            {
                step: '02',
                station: 'Encrypt',
                icon: 'lock',
                time: '09:30 AM',
                title: 'Keep every transcript and diff end-to-end encrypted',
                detail: 'Devices encrypt session transcripts, file diffs, and tool outputs locally before anything reaches the relay, so even the host running the relay sees only opaque ciphertext.',
                featureSlug: '/security',
                featureLabel: 'Security & E2EE',
                shot: {
                    kind: 'lab',
                    id: 'secrets/share-secret',
                    size: [2880, 1880],
                    crop: [880, 130, 1120, 1000],
                    alt: 'Happier credentials sheet sharing an end-to-end encrypted secret with a team.',
                },
            },
            {
                step: '03',
                station: 'Gateways',
                icon: 'cloud',
                time: '10:15 AM',
                title: 'Route agents strictly through approved private model gateways',
                detail: 'Point your org at your internal model gateway, Azure OpenAI or Vertex AI through launch profiles, while binding user access to corporate OIDC/SAML SSO and mutual TLS.',
                featureSlug: '/features/providers',
                featureLabel: 'Private providers',
                shot: {
                    kind: 'lab',
                    id: 'providers/mgGw-fold',
                    size: [2880, 2200],
            crop: [1340, 50, 1380, 1050],
                    alt: 'Happier private model gateway configuration showing approved enterprise endpoints.',
                },
            },
            {
                step: '04',
                station: 'Policies',
                icon: 'key',
                time: '11:00 AM',
                title: 'Enforce approval policies & masked vault credentials',
                detail: 'Lock down which commands require explicit approval, inject runtime secrets from 1Password or your E2EE vault without prompt leakage, and keep tamper-evident audit logs.',
                featureSlug: '/features/secrets',
                featureLabel: 'Encrypted secrets',
                shot: {
                    kind: 'lab',
                    id: 'servers/approvals-setting',
                    size: [2880, 2006],
            crop: [880, 120, 1820, 1300],
                    alt: 'Happier server approval policy settings governing command execution guardrails.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'APPROVED MODELS ONLY',
                title: 'Connect approved models once, for every agent.',
                text: 'Regulated teams rarely want engineers pasting personal keys into ten different CLI tools. Configure approved cloud or on-prem model endpoints in one place and reuse them across every coding agent.',
                points: [
                    'OpenRouter, internal OpenAI- or Anthropic-compatible gateways and local Ollama, plus Azure OpenAI and Vertex AI through launch profiles.',
                    'Switch between personal, staging, and air-gapped corporate server profiles cleanly.',
                    'Keep token traffic inside your VPC peering boundary with zero third-party proxy hops.',
                ],
                caption: 'Unified provider configuration for cloud, gateway, and local model endpoints.',
                palette: 'moss',
                disc: '0.78,0.22,0.95',
                shot: {
                    kind: 'lab',
                    id: 'providers/crProv-home',
                    size: [2880, 2600],
                    crop: [593, 0, 2287, 1400],
                    mcrop: [590, 380, 600, 600],
                    alt: 'Providers: OpenRouter, DeepSeek, a custom internal gateway and Ollama on a machine, plus a gateway and a team provider.',
                },
                href: '/features/providers',
                linkLabel: 'Explore Private providers',
            },
            {
                eyebrow: 'DEFENSE IN DEPTH FOR SECRETS',
                title: 'Runtime-only secrets that never appear in prompts or logs.',
                text: 'Store credentials in your E2EE vault or 1Password and grant scoped runtime access only when an approved step needs them. Plaintext values stay out of model context windows and are scrubbed from transcripts.',
                points: [
                    'Role-scoped secret sharing with instant revocation and structured audit trails.',
                    'Require company sign-in through OIDC, WorkOS or client certificates (mTLS), and trust your own certificate authority.',
                    'MIT-licensed core server means your security team can audit every line before deploying.',
                ],
                fact: 'Zero feature paywalls on encryption: E2EE is on by default from Home to Enterprise.',
                caption: 'Scoped secret grants with masked approvals and zero plaintext exposure.',
                palette: 'glacier',
                disc: '0.24,0.24,0.92',
                shot: {
                    kind: 'lab',
                    id: 'secrets/share-secret',
                    size: [2880, 1880],
                    crop: [880, 130, 1120, 1000],
                    alt: 'Happier encrypted secret sharing screen with masked runtime injection controls.',
                },
                href: '/enterprise',
                linkLabel: 'Explore Enterprise',
            },
        ],
        outcomes: [
            {
                icon: 'cloud',
                title: '1-command MIT Home to Kubernetes',
                detail: 'Own your data plane from day one: lightweight SQLite for a solo server, Postgres and Redis on Kubernetes for global engineering orgs.',
                href: '/features/self-hosting',
            },
            {
                icon: 'lock',
                title: 'End-to-end encrypted relay',
                detail: 'Even if you host the relay in a shared VPC, end-to-end encryption ensures only authorized client devices can decrypt session contents.',
                href: '/security',
            },
            {
                icon: 'key',
                title: 'SSO/mTLS, masked secrets & audit trails',
                detail: 'Meet strict security reviews with corporate SSO, mutual TLS, runtime-only secret injection, and structured compliance audit logs.',
                href: '/enterprise',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/self-hosting',
                label: 'Self-hosting',
                why: 'Run the MIT-licensed server locally, on a single VPS, or across Kubernetes.',
                icon: 'cloud',
            },
            {
                slug: '/security',
                label: 'Security & E2EE',
                why: 'End-to-end encryption across transcripts, diffs, and relays.',
                icon: 'lock',
            },
            {
                slug: '/enterprise',
                label: 'Enterprise',
                why: 'Enforce SSO/OIDC, mTLS, policy controls, and compliance audit trails.',
                icon: 'server',
            },
            {
                slug: '/features/secrets',
                label: 'Encrypted secrets',
                why: 'Inject masked credentials from E2EE vaults or 1Password without prompt leakage.',
                icon: 'key',
            },
            {
                slug: '/features/providers',
                label: 'Private providers',
                why: 'Point agents at your approved internal gateways, local models and launch profiles.',
                icon: 'cube',
            },
            {
                slug: '/features/servers',
                label: 'Multi-server profiles',
                why: 'Switch cleanly between personal, staging, and air-gapped corporate servers.',
                icon: 'database',
            },
        ],
        faq: [
            {
                q: 'Can Happier run in an air-gapped or private-VPC environment?',
                a: 'Yes. Self-host the Happier server inside your private network, enforce mTLS and SSO, and point your coding agents exclusively to internal or VPC-peered model providers.',
            },
            {
                q: 'Is the self-hosted server open source?',
                a: 'Yes. The core Happier Home server is MIT-licensed and deploys in one command, with a clean upgrade path to multi-node Kubernetes and enterprise governance.',
            },
            {
                q: 'What can the Happier relay server actually see?',
                a: 'With E2EE enabled (the default), the relay sees only opaque encrypted envelopes and minimal routing metadata, never your source code, prompts, or tool outputs.',
            },
        ],
    },
    {
        slug: 'it-support',
        label: 'IT & remote support',
        hint: 'Temporary computers & Happier Runner',
        icon: 'pointer',
        mood: 'calm',
        palette: 'glacier',
        eyebrow: 'USE CASE · IT & REMOTE SUPPORT',
        title: 'Fix a computer that isn’t yours, with your own agents, after its owner says yes.',
        lede: 'Send one verified Happier Runner package to a customer or colleague. They read the request and choose Allow, your agent works from your own Happier, and access ends when the session stops.',
        heroShot: {
            kind: 'real',
            id: 'sessions-list.hero',
            mcrop: [420, 610, 620, 740],
            alt: 'Happier sessions list showing active, waiting, and finished agent sessions side by side.',
        },
        heroCaption: 'A computer you are helping shows up as an ordinary session in your list, right beside your own work.',
        walkEyebrow: 'ONE SUPPORT CALL, START TO FINISH',
        walkTitle: 'From “my laptop won’t build” at 2:00 PM to a fixed machine and closed access by 2:40.',
        walkLede: 'Step through how a support engineer helps on a colleague’s laptop without installing Happier there or asking for a password.',
        metaTitle: 'Happier for IT & Remote Support · Temporary Computers',
        metaDescription:
            'Send one verified Happier Runner package. They review and approve, your own agents diagnose their computer, and access ends when the session stops.',
        ogTitle: 'Happier for IT & Remote Support',
        ogDescription:
            'Help on a customer’s, colleague’s, or friend’s computer with one approved Happier Runner package and your own coding agents.',
        journeySteps: [
            {
                step: '01',
                station: 'Prepare',
                icon: 'cube',
                time: '02:04 PM',
                title: 'Prepare one package for their computer',
                detail: 'In New Session, choose Temporary computer. Review the agent, model, prompt, and permissions, then pick their platform and whether they choose the starting folder when the package connects. Opening a prompt link also lets you review it alongside an existing draft before sending.',
                featureSlug: '/features/machines',
                featureLabel: 'Machines',
                shot: {
                    kind: 'lab',
                    id: 'machines/picker-open',
                    mcrop: [1080, 560, 1020, 1500],
                    size: [2880, 2080],
                    alt: 'Happier New Session machine picker listing your machines, shared machines, and ways to connect another computer.',
                },
            },
            {
                step: '02',
                station: 'Allow',
                icon: 'check',
                time: '02:09 PM',
                title: 'They read the exact request, then choose Allow',
                detail: 'Your colleague runs the file. Happier Runner shows the whole request in plain terms: who is asking, the agent and model, the folder, permissions, the prompt, and any files. Secret values appear only as a name marked “(value sealed)”. Nothing runs until they choose Allow, and Decline creates nothing.',
                featureSlug: '/features/agents',
                featureLabel: 'Agents & subagents',
                shot: {
                    kind: 'real',
                    id: 'session-view.hero',
            crop: [1039, 300, 1502, 1300],
                    alt: 'Happier live session view showing the agent transcript and its tool activity.',
                },
            },
            {
                step: '03',
                station: 'Diagnose',
                icon: 'terminal',
                time: '02:15 PM',
                title: 'Let your agent diagnose it on their machine',
                detail: 'Ask the agent why the build fails. It reads logs, runs commands, and proposes a fix on their computer while you steer from your desk or phone and answer anything your permission settings ask about.',
                featureSlug: '/features/terminal',
                featureLabel: 'Terminal',
                shot: {
                    kind: 'lab',
                    id: 'terminal/agent-terminal',
                    mcrop: [640, 600, 1260, 1240],
                    size: [2882, 1880],
                    alt: 'Happier session with the agent’s terminal open, asking before it runs a test command.',
                },
            },
            {
                step: '04',
                station: 'Screen',
                icon: 'pointer',
                time: '02:24 PM',
                title: 'See their screen only if they agree to that too',
                detail: 'Some problems live in a window, not a log. Watching or using the desktop is a separate permission from the request they allowed, with its own consent and the computer’s own screen permissions.',
                featureSlug: '/features/computer-use',
                featureLabel: 'Computer use',
                shot: {
                    kind: 'lab',
                    id: 'computer-use/watching',
                    mcrop: [1560, 60, 1260, 1800],
                    size: [2880, 1880],
                    alt: 'Happier showing a shared Safari window while the agent signs in, with a Take control button.',
                },
            },
            {
                step: '05',
                station: 'Verify',
                icon: 'review',
                time: '02:38 PM',
                title: 'Check the fix, then stop the session',
                detail: 'Review what the agent changed, then end it. Either side can: on their computer, Stop Session ends the session and revokes the Runner’s access, and it stays on screen for the whole run.',
                featureSlug: '/features/reviews',
                featureLabel: 'Code reviews',
                shot: {
                    kind: 'lab',
                    id: 'reviews/session-finished',
                    mcrop: [1060, 100, 1100, 800],
                    size: [2880, 1880],
                    alt: 'Finished Happier session summarising edited files and passing tests, with an offer to review the changes.',
                },
            },
        ],
        spotlights: [
            {
                eyebrow: 'YOUR ACCOUNT STAYS YOURS',
                title: 'Bring your agents and keys without handing them over.',
                text: 'The session runs with the agent, model, profile, and AI access you set up in your own Happier. Their computer never gets your sign-in, and the review they see lists each secret by name only, marked “(value sealed)”.',
                points: [
                    'Pick the same agents and models you already use on your own machines.',
                    'Using a shared Team credential? Decide whether this exact computer may use your sign-in for restricted Team operations.',
                    'Each package is a single verified executable from a published Happier Runner release, built for the platform you pick.',
                ],
                fact: 'One computer can claim a package. After that, it can’t be sent again.',
                caption: 'Credentials live in your Happier, end-to-end encrypted, with sharing you control.',
                palette: 'glacier',
                disc: '0.7,0.2,0.96',
                shot: {
                    kind: 'lab',
                    id: 'secrets/share-secret',
                    size: [2880, 1880],
                    crop: [880, 130, 1120, 1000],
                    alt: 'Happier credentials settings sharing an end-to-end encrypted token with a team.',
                },
                href: '/features/secrets',
                linkLabel: 'Explore Secrets',
            },
            {
                eyebrow: 'THEY STAY IN CHARGE',
                title: 'Nothing runs until they say yes, and they can stop it at any time.',
                text: 'The person at the computer sees the whole request before anything happens, including a warning Happier doesn’t soften: the agent runs with their OS user’s permissions, and the chosen folder is not a sandbox. Stop Session stays available for the whole run.',
                points: [
                    'Allow or Decline the exact request. Declining creates nothing.',
                    'Watching or controlling the desktop needs its own, separate consent.',
                    'Stopping ends the session on their computer and revokes the Runner’s access.',
                ],
                fact: 'Packages can wait until claimed, expire in 24 hours or 7 days, or expire at a time you choose.',
                caption: 'With separate screen consent, the agent can use an app on the other computer while you watch and can take control.',
                palette: 'aurora',
                disc: '0.26,0.24,0.9',
                shot: {
                    kind: 'real',
                    id: 'computer.hero',
            crop: [1140, 222, 1422, 1250],
                    mcrop: [774, 486, 1314, 1080],
                    alt: 'Happier remote screen view of a checkout page on a MacBook Pro, with Claude allowed to use the app and a Take control button.',
                },
                href: '/features/computer-use',
                linkLabel: 'Explore Computer use',
            },
        ],
        outcomes: [
            {
                icon: 'devices',
                title: 'No install, no shared password',
                detail: 'They run one verified package and approve it. Happier isn’t installed there, and your account never signs in on their machine.',
                href: '/features/machines',
            },
            {
                icon: 'check',
                title: 'An approval they can read',
                detail: 'A plain-language review lists who is asking, what will run, where, and with which permissions before they choose Allow.',
                href: '/features/computer-use',
            },
            {
                icon: 'lock',
                title: 'Access that ends cleanly',
                detail: 'Stop Session ends the session and revokes the Runner’s access. A declined, cancelled, or expired request creates nothing.',
                href: '/security',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/computer-use',
                label: 'Computer use',
                why: 'Send a Happier Runner package to a temporary computer, and watch its desktop with separate consent.',
                icon: 'pointer',
            },
            {
                slug: '/features/machines',
                label: 'Machines',
                why: 'Start sessions on your own machines, or on a temporary one when the computer isn’t yours.',
                icon: 'machines',
            },
            {
                slug: '/features/agents',
                label: 'Agents & subagents',
                why: 'Use the same coding agents and models on their computer that you use on yours.',
                icon: 'subagents',
            },
            {
                slug: '/features/terminal',
                label: 'Terminal',
                why: 'Follow and answer the agent’s commands while it diagnoses the problem.',
                icon: 'terminal',
            },
            {
                slug: '/features/secrets',
                label: 'Secrets',
                why: 'Keep keys in your encrypted vault. The review on their computer shows them by name only.',
                icon: 'key',
            },
            {
                slug: '/features/teams',
                label: 'Teams & sharing',
                why: 'Let a support team use shared Team credentials, with an explicit choice for restricted access.',
                icon: 'team',
            },
        ],
        faq: [
            {
                q: 'Does the person I’m helping need Happier or an account?',
                a: 'No. They run the package you send. It opens Happier Runner, which connects to your Home and asks them to approve your request. Happier isn’t installed there, and nobody signs in to Happier on that computer.',
            },
            {
                q: 'What can the agent reach on their computer?',
                a: 'Whatever that computer’s OS user can reach. The folder they pick is where the agent starts, not a sandbox, and the review says so plainly before they choose Allow.',
            },
            {
                q: 'How does access end?',
                a: 'When the session stops. Either side can end it, and Stop Session on their computer ends the session and revokes the Runner’s access. A request that was declined, cancelled, or expired never creates a session.',
            },
            {
                q: 'Which computers can run a package?',
                a: 'Windows on x64, macOS on Apple silicon or Intel, and Linux on x64 or ARM64. Each package is one verified executable for the platform you pick.',
            },
            {
                q: 'Can an automation start one on its own?',
                a: 'No. A temporary computer always needs a person at that computer to approve the exact request.',
            },
        ],
    },    {
        slug: 'marketing',
        label: 'Marketing',
        hint: 'Design, ship, crawl, post and measure a launch',
        icon: 'target',
        mood: 'ember',
        palette: 'sand',
        eyebrow: 'USE CASE · MARKETING',
        title: 'Design it, ship it, grow it.',
        lede: 'Design the landing page and campaign visuals on your real tokens, hand the chosen layout straight to a coding agent, catch SEO mistakes right after the deploy, approve and schedule social posts, and let live signup funnels guide the next change.',
        heroShot: {
            kind: 'demo',
            id: 'marketing/hero',
            ar: 1.6,
            w: 1060,
            alt: 'Happier Design Studio with a winter launch page open at desktop and phone widths and a comment pinned to the phone layout.',
        },
        heroCaption: 'Northwind’s winter launch page in Studio, at desktop and phone width, on the project’s own tokens.',
        walkEyebrow: 'ONE LAUNCH, START TO FINISH',
        walkTitle: 'From three landing page directions on Monday to the next change on Friday.',
        walkLede: 'Step through one launch for Northwind, a coffee roaster: the page and its tokens, the release, the crawl, the posts, the numbers, search, and the change they asked for.',
        metaTitle: 'Happier for Marketing · Design, Ship and Grow a Launch',
        metaDescription:
            'Design a landing page on your real tokens, ship it with a coding agent, catch SEO mistakes after the deploy, approve posts and watch the signup funnel.',
        ogTitle: 'Happier for Marketing',
        ogDescription:
            'Design, ship and grow a launch in one place, with Happier Design, Growth and Insights. Every post and every fix waits for your approval.',
        journeySteps: [
            {
                step: '01',
                station: 'Design',
                icon: 'palette',
                time: 'Mon 10:00 AM',
                title: 'Design the landing page and campaign visuals on your real tokens',
                detail: 'Pull your design tokens from your repository, live site, or brand screenshots once, so every teammate and agent works inside the same visual system. Run a design panel to compare landing page and campaign visual variants side by side at desktop and phone widths, then blend the strongest parts into one layout.',
                featureSlug: '/features/design',
                featureLabel: 'Design',
                shot: {
                    kind: 'demo',
                    id: 'marketing/design',
                    ar: 1.9,
                    w: 960,
                    alt: 'Three directions for a launch page, each with its social card, and a comment pinned to the chosen one.',
                },
            },
            {
                step: '02',
                station: 'Canvas',
                icon: 'pointer',
                time: 'Mon 2:30 PM',
                title: 'Refine the chosen layout on the canvas',
                detail: 'Open the chosen direction in Studio. Select any layer and the inspector shows its values as your tokens. Change one and every layer that uses it follows, in both frames and at every width. Then press Implement.',
                featureSlug: '/features/design',
                featureLabel: 'Design',
                shot: {
                    kind: 'demo',
                    id: 'marketing/canvas',
                    ar: 1.75,
                    w: 940,
                    alt: 'The chosen layout in Studio with the Regular card selected at both widths and its values shown as tokens.',
                },
            },
            {
                step: '03',
                station: 'Ship',
                icon: 'rocket',
                time: 'Tue 2:10 PM',
                title: 'Hand the approved layout to a coding agent and ship',
                detail: 'Hand the approved frame to Claude Code, Codex, or Antigravity. The agent receives the exact tokens, layout, and responsive targets, builds the page in your codebase, and opens a pull request with a live preview to check in the browser panel. Approve it and ship through Deployments, with rollback ready.',
                featureSlug: '/features/deployments',
                featureLabel: 'Deployments',
                shot: {
                    kind: 'demo',
                    id: 'marketing/ship',
                    ar: 1.25,
                    w: 700,
                    alt: 'The approved frame sent to Claude Code, a pull request with a preview, and the release live in Production.',
                },
            },
            {
                step: '04',
                station: 'Crawl',
                icon: 'search',
                time: 'Tue 3:34 PM',
                title: 'Catch SEO regressions right after the deploy',
                detail: 'The moment the launch deploy succeeds, Growth crawls your site and diffs it against your last healthy release: status codes, noindex tags, canonicals, titles, Open Graph cards, JSON-LD, and robots.txt. Tap Fix with agent to open a session with the pages and the deploy commit attached, and review a draft pull request.',
                featureSlug: '/features/growth',
                featureLabel: 'Growth',
                shot: {
                    kind: 'demo',
                    id: 'marketing/crawl',
                    ar: 1.6,
                    w: 700,
                    alt: 'A crawl after the deploy flagging a missing social card on /launch and a noindex tag on /pricing.',
                },
            },
            {
                step: '05',
                station: 'Posts',
                icon: 'chat',
                time: 'Tue 4:20 PM',
                title: 'Approve and schedule agent-drafted social posts',
                detail: 'Ask an agent to turn your release notes and campaign visuals into posts for Bluesky, X, or LinkedIn. It checks each platform’s character limits, media rules, and thread support first, then shows the exact text, image, alt text, and character count. Nothing publishes without your approval.',
                featureSlug: '/features/growth',
                featureLabel: 'Growth',
                shot: {
                    kind: 'demo',
                    id: 'marketing/post',
                    ar: 1.05,
                    w: 560,
                    alt: 'A two-part Bluesky thread with its campaign visual and alt text, waiting for approval.',
                },
            },
            {
                step: '06',
                station: 'Measure',
                icon: 'chart',
                time: 'Wed 9:40 AM',
                title: 'Compare the signup funnel with the last release',
                detail: 'Open Insights after the posts go out to watch cookieless pageviews, referrers, and UTM campaigns on a live 30-minute graph. Every deploy is marked, so the signup funnel compares the days since v1.5.0 with the release before it, step by step.',
                featureSlug: '/features/insights',
                featureLabel: 'Insights',
                shot: {
                    kind: 'demo',
                    id: 'marketing/measure',
                    ar: 1.6,
                    w: 900,
                    alt: 'Live visitors by source next to the signup funnel since the launch release, against the release before it.',
                },
            },
            {
                step: '07',
                station: 'Search',
                icon: 'target',
                time: 'Fri 9:00 AM',
                title: 'Follow the launch in Search Console history',
                detail: 'Growth keeps your Search Console history with every deploy marked. Tap v1.5.0 to compare page impressions before and after the launch, and see which pages get many impressions but few clicks.',
                featureSlug: '/features/growth',
                featureLabel: 'Growth',
                shot: {
                    kind: 'demo',
                    id: 'marketing/search',
                    ar: 1.75,
                    w: 960,
                    alt: 'Search Console history with the launch deploy marked, the pages it changed, and /launch flagged for few clicks.',
                },
            },
            {
                step: '08',
                station: 'Next change',
                icon: 'agent',
                time: 'Fri 10:15 AM',
                title: 'Let real numbers drive the next change',
                detail: 'When Insights shows visitors stalling on /pricing, or Growth highlights a page with many impressions and few clicks, open a session straight from that finding. The agent sees the event shifts, errors, and commits together, and proposes the next variant in Design or opens a draft pull request for your review.',
                featureSlug: '/features/design',
                featureLabel: 'Design',
                shot: {
                    kind: 'demo',
                    id: 'marketing/next',
                    ar: 1.35,
                    w: 700,
                    alt: 'A drop at the plan step after the release, and an agent’s proposed plan card beside the current one.',
                },
            },
        ],
        convergence: {
            eyebrow: 'WHERE IT ALL MEETS',
            title: 'Code, deploys, analytics, search, social, and design in one place.',
            lede: 'The whole launch lives in one Project: its design, pull requests, releases, funnel, crawl, Search Console history, and posts, all marked against the same deploys. An agent can read every part of it through the same Actions you use, and nothing ships, merges, or publishes until a person says so.',
            caption: 'One question, six sources, and two results that wait for you.',
            palette: 'indigo',
            disc: '0.5,0.2,1.05',
            shot: {
                kind: 'demo',
                id: 'marketing/together',
                ar: 2.05,
                w: 1180,
                alt: 'An agent session that reads Design, Git, Deployments, Insights, Growth, and Social, answers how the launch went, and leaves a draft pull request and a thread waiting for approval.',
            },
            points: [
                {
                    icon: 'apps',
                    title: 'One Project holds the launch',
                    detail: 'Design revisions, pull requests, releases, analytics, search history, and posts sit side by side, linked by the deploy they belong to.',
                },
                {
                    icon: 'agent',
                    title: 'Agents read all of it',
                    detail: 'Claude Code, Codex, or Antigravity read the same funnel, crawl, and history you see, so a question comes back with an answer and its sources.',
                },
                {
                    icon: 'check',
                    title: 'You decide what goes out',
                    detail: 'Code changes open as draft pull requests and posts wait for approval, showing the exact text, account, and time.',
                },
            ],
        },
        spotlights: [
            {
                eyebrow: 'TEAM AND CLIENT REVIEW',
                title: 'Share a frozen preview and collect comments on the exact element.',
                text: 'Invite collaborators to pin comments directly onto specific elements, or publish a frozen preview link so a client reviews the layout without creating a Happier account. It works the same for a small product team signing off on a launch and for a design studio reviewing a campaign with a client.',
                points: [
                    'The public link shows one revision; later edits and private comments stay in the project.',
                    'Each client gets its own project, design system, Environment, and Growth site.',
                    'A comment can ask an agent for a change that you accept or reject.',
                ],
                caption: 'Share the launch with your Team, a client, or anyone through a frozen public preview.',
                palette: 'sand',
                disc: '0.72,0.24,0.95',
                shot: {
                    kind: 'demo',
                    id: 'marketing/review',
                    ar: 1.2,
                    w: 600,
                    alt: 'A share sheet with a frozen public preview beside the phone layout and two pinned comments.',
                },
                href: '/features/design',
                linkLabel: 'Explore Design',
            },
            {
                eyebrow: 'YOUR MACHINES',
                title: 'Run the whole loop on your own machines.',
                text: 'Design, Insights, and Growth are MIT-licensed and run on your own machines at no cost, with Insights and Growth history stored in local SQLite by default. Run schedules and crawls on your own always-on computer or server.',
                points: [
                    'Scheduled posts and Search Console sync can run from Home for a Cloud-placed site when you opt in, or from your chosen machine.',
                    'Search Console and DataForSEO use your own credentials.',
                    'Happier’s PostHog and Sentry integrations stay right beside Insights.',
                ],
                caption: 'Approved posts run from the Machine or Cloud placement you choose.',
                palette: 'moss',
                disc: '0.26,0.24,0.92',
                shot: {
                    kind: 'demo',
                    id: 'marketing/runs',
                    ar: 1,
                    w: 520,
                    alt: 'The social queue with three approved posts and the machine they run on.',
                },
                href: '/features/always-on',
                linkLabel: 'Explore Always-On',
            },
        ],
        outcomes: [
            {
                icon: 'palette',
                title: 'Designs that reach code intact',
                detail: 'The agent builds from the exact tokens, layout, and widths you approved, and opens a pull request with a preview.',
                href: '/features/design',
            },
            {
                icon: 'search',
                title: 'SEO mistakes caught after every deploy',
                detail: 'Every release is crawled and compared with the last healthy one, and a fix starts as a draft pull request.',
                href: '/features/growth',
            },
            {
                icon: 'chart',
                title: 'Numbers tied to each release',
                detail: 'Traffic, sources, and the signup funnel share one timeline with your deploys, so you see what a launch changed.',
                href: '/features/insights',
            },
        ],
        usedFeatures: [
            {
                slug: '/features/design',
                label: 'Design',
                why: 'Explore landing pages and campaign visuals on your project’s tokens, then hand the chosen frame to a coding agent.',
                icon: 'palette',
            },
            {
                slug: '/features/deployments',
                label: 'Deployments',
                why: 'Ship the approved preview to production with rollback ready.',
                icon: 'rocket',
            },
            {
                slug: '/features/growth',
                label: 'Growth',
                why: 'Crawl after every deploy, follow Search Console history, and approve every social post.',
                icon: 'target',
            },
            {
                slug: '/features/insights',
                label: 'Insights',
                why: 'Cookieless pageviews, sources, and funnels, compared before and after each release.',
                icon: 'chart',
            },
            {
                slug: '/features/browser',
                label: 'Browser',
                why: 'Check the pull request preview in the browser panel beside the session.',
                icon: 'browser',
            },
            {
                slug: '/features/always-on',
                label: 'Always-On',
                why: 'Scheduled posts and crawls go out on time when you would rather not keep a laptop awake.',
                icon: 'cloud',
            },
        ],
        faq: [
            {
                q: 'Can an agent publish social posts or merge SEO fixes without our approval?',
                a: 'No. Every social post, reply, and scheduled publish requires your explicit approval showing the exact account, text, media, and time. Code and SEO fixes open as draft pull requests or visual proposals in Design, so a person always decides what ships.',
            },
            {
                q: 'Does this loop work for a design studio or agency running launches for clients?',
                a: 'Yes. Each client lives in its own project with its own attached design system, breakpoints, deployment Environment, and Growth site. You can publish frozen public preview links so clients review layouts without creating a Happier account, while keeping internal drafts and comments private.',
            },
            {
                q: 'Do we need Happier Cloud to run the whole marketing loop?',
                a: 'No. Design, Insights, and Growth are MIT-licensed and run on your own machines at no cost, with Insights and Growth history stored in local SQLite by default. You can run schedules and collectors on your own always-on computer or server.',
            },
            {
                q: 'Can an agent read our analytics, search data, and posts?',
                a: 'Yes. Design, Growth, Insights, and Deployments each offer Actions, so an agent in a session reads the same funnels, crawls, Search Console history, posts, and releases you see. Reading never publishes anything: posts, merges, and deploys still wait for a person.',
            },
            {
                q: 'Which social platforms and search tools are supported?',
                a: 'Growth connects to Bluesky (using an app password), and X and LinkedIn (using your own developer app credentials), plus Google Search Console through your own service account and optional DataForSEO credentials. Insights tracks cookieless pageviews and funnels natively, and Happier’s PostHog and Sentry integrations stay first-class right beside it.',
            },
            {
                q: 'Can we use this with an existing website or Figma files?',
                a: 'Yes. Import supported .fig files or Figma REST JSON into Happier Design with clear import diagnostics for any unsupported elements, and attach any live website URL to Growth crawls, Search Console sync, and Insights even if you deploy outside Happier.',
            },
        ],
        styles: ['features/design', 'features/growth', 'features/insights', 'use-cases/marketing'],
    },
];
