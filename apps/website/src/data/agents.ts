import { NAMED_AGENTS } from '../r11/agentRoster';
/**
 * The per-agent public record: one entry per coding agent happier.dev markets.
 *
 * WHAT THESE PAGES ARE NOW, AND WHAT THEY DELIBERATELY STOPPED BEING
 * ------------------------------------------------------------------
 * They used to be a capability reference: nine columns per agent — resume,
 * session listing, forking, rewind, handoff, tool delivery, attach, steering —
 * asserted against the agent registry in packages/agents.
 *
 * That job is deleted, for two reasons.
 *
 * 1. The registry this repository builds against is ahead of the released
 *    build. On 2026-08-11 the two disagreed about Grok on five cells:
 *    remote-dev/packages/agents/src/manifest.ts:479-491 declares
 *    `vendorResume: 'experimental'`, `sessionFork: unsupported/unsupported`,
 *    `sessionRollback: unsupported` and `localControl.supported: true`, while
 *    this repository's generated definition declares resume, both forks and
 *    rollback SUPPORTED and localControl absent. The shipped answer is also the
 *    one in our own documentation (apps/docs/.../providers/grok.mdx:68:
 *    "Session listing, fork, rollback, output media, and vendor-state handoff
 *    are not currently supported"). A page generated from the unreleased
 *    registry publishes four capabilities the product does not have.
 * 2. Every superlative the audit found — "the only agent that…", "the strongest
 *    …of any agent", "seven of the nine columns" — existed only because the
 *    pages were trying to rank thirteen vendors against each other. Nobody
 *    arriving from "remote claude code app" wants a ranking. They want to know
 *    whether this runs their agent, on their computer, from their phone.
 *
 * WHAT IS AUTHORED VS WHAT IS ASSERTED
 * ------------------------------------
 *   asserted against the registry   binary, vendorDocs, vendorSetupGuide,
 *                                   installKind, managedSource, and that
 *                                   `happier <id>` is a real subcommand
 *   asserted against the docs repo  happierDocsPath resolves to a real .mdx
 *   authored, shape-checked only    h1, standfirst, whatItDoes, faq
 *
 * The asserted set is deliberately small and deliberately boring: an install
 * command and a setup link do not rot between releases, and both were checked
 * to be byte-identical in the released build
 * (remote-dev/packages/agents/src/providers/providerCliRuntime.ts:84-345) and
 * in this one. Nothing on an agent page claims a session capability, because a
 * session capability is exactly the kind of fact that moves under a page.
 *
 * NO COMPARATIVES. agents.test.ts fails the build on a superlative or a
 * cross-agent ranking in any authored string here. If a sentence is only
 * interesting because it beats another vendor, it is the wrong sentence.
 *
 * ON THE COUNT, AND ON WHICH REGISTRY DECIDES IT
 * ----------------------------------------------
 * The shipped registry is SHIPPED_AGENT_IDS in ./availability.ts, transcribed
 * from the released tree and cross-checked against it by availability.test.ts.
 * It is NOT this repository's generated agentIds, which is what the old guard
 * read and why four unreleased agents ended up published as though they ran.
 *
 * Every shipped id is either one of the thirteen with a page, or an entry in
 * UNLISTED_AGENTS with the reason it has none. Every id that exists only in
 * this repository is an entry in UPCOMING_AGENTS, which renders behind the
 * not-yet-available label and is counted in nothing.
 *
 * WHAT MAKES THESE THIRTEEN PAGES DIFFERENT FROM EACH OTHER
 * ---------------------------------------------------------
 * Thirteen pages carrying the same argument with the nouns swapped is the
 * doorway pattern, and rewording them would make it worse rather than better —
 * spun copy is still duplicate copy. So the difference is carried by facts that
 * genuinely vary per agent, each read off the shipped manifest and each
 * changing what the reader can actually do:
 *
 *   localControl      whether a vendor TUI exists to hand the session to at
 *                     all. manifest.ts declares a usable attach strategy for
 *                     three of the thirteen — claude, codex, opencode — and for
 *                     the other ten the answer is no, which is a fact about the
 *                     vendor rather than a shortfall of ours.
 *   connectedServices which credential the agent runs on. Five agents can run
 *                     on a profile you connected once; eight run on whatever
 *                     that computer is signed in with.
 *   terminalPromptInjection
 *                     whether a prompt can be typed into a live vendor terminal
 *                     rather than handed to a runner. `runtimeInput` in the
 *                     shipped manifest declares it for claude alone (:57-60),
 *                     and pi declares the inverse pair (:412-415), which is
 *                     already what pi's lead is about. It is the fact under the
 *                     Claude Unified section on /agents/claude-code.
 *   toolsDelivery     native MCP or the `happier tools` shell bridge.
 *
 * TWO AXES WERE TRIED AND ARE REJECTED
 *
 *   installKind       every agent here can be installed through Happier or
 *                     found on your PATH, so which of the four shapes it takes
 *                     changes a paragraph, not a page. Still asserted against
 *                     the registry; just not an identity.
 *   topology          `exclusive` vs `shared` is a detail INSIDE local control,
 *                     and leading a page with it was misleading. Claude's
 *                     manifest topology is `exclusive`, but that describes the
 *                     default runtime only: under the unified terminal runtime
 *                     the same agent publishes `shared` with the app writable
 *                     (remote-dev/apps/cli/src/backends/claude/localControl/
 *                     buildClaudeAgentState.ts:31-48). A page-level claim built
 *                     on it would be true of a setting, not of an agent.
 *
 * ACP is not an axis either. Most backends in the shipped tree carry an ACP
 * runtime path — auggie, copilot, cursor, kilo, kimi, qwen, opencode and grok
 * all have one — so "ACP or native" would split thirteen pages on something
 * nearly every entry has. Where it is genuinely load-bearing (kiro, launched as
 * `kiro-cli acp` from the built-in ACP catalog at
 * remote-dev/packages/agents/src/acp.ts:36-47) it is an authored quirk in that
 * page's lead, which is the right weight for it.
 *
 * `lead` is the authored consequence of those facts — the first thing the page
 * says, written to be true of one agent and not of the other twelve.
 *
 * THE FOUR AXES ADDED WHEN THE LEADS GREW, AND THE COLLAPSE THAT DID NOT HAPPEN
 * -----------------------------------------------------------------------------
 * The four structural axes above are binary, and thirteen entries divided by a
 * handful of binaries leaves collisions: six pages — cursor, kimi,
 * github-copilot, kilo, qwen, auggie — branch identically on all of them, and
 * they were measured at 29-34% rendered similarity, the top of the table.
 *
 * When the leads had to get longer, that was the trap. Padding those six with
 * more of the shared argument would have pushed them together, and the honest
 * response to that would have been to collapse some into rows on /agents.
 *
 * The padding came from four new axes instead, none of them binary and none of
 * them shared by any two agents:
 *
 *   the launch          what Happier passes the binary. `qwen --acp
 *                       --approval-mode <mode>`, `kimi acp`,
 *                       `auggie --acp` plus a `--permission <tool>:<policy>`
 *                       pair per published tool, `kilo acp` with a
 *                       KILO_PERMISSION object in the environment,
 *                       `copilot --acp`, `cursor-agent acp`, and for grok an
 *                       update-safe stdio mode. Read from
 *                       remote-dev/apps/cli/src/backends/<id>/acp/backend.ts.
 *   the permission mode how Read-only, Safe YOLO and YOLO are expressed to THAT
 *                       agent — a vendor approval-mode flag for qwen, one
 *                       of Kimi's own ACP modes (Read only gets the asking
 *                       one), per-tool rules for auggie, a JSON policy
 *                       object for kilo. Six agents, six mechanisms.
 *   the sign-in flow    AGENT_LOCAL_CLI_CONFIG (packages/agents/src/localCli.ts)
 *                       gives each one its own: `codex login`, `opencode auth
 *                       login`, `kiro-cli login`, a `/login`,
 *                       `/auth`, `/setup` or `/connect` typed into the running
 *                       CLI, grok's device-code variant, and for pi nothing at
 *                       all, because pi exposes no interactive login.
 *   the vendor's words  what the vendor says the CLI is for, quoted from the
 *                       vendor's own documentation rather than paraphrased.
 *
 * Measured after: rendered similarity fell from 26.4% mean / 34.0% max to
 * 21.4% / 26.8%, every pair among the six dropped 7-8 points, and each page now
 * carries 230-356 words of lead of which 94-98% of the five-word runs appear on
 * no other agent page. So nothing collapsed, and the reason it did not is a
 * measurement rather than an opinion. agents.test.ts holds both numbers as
 * ceilings and a floor, so the next agent has to earn its URL the same way.
 */

/** How the agent's CLI gets onto your computer, read from its definition. */
export type InstallKind =
    /** Happier can install an npm package into its own directory. */
    | 'happier-managed-package'
    /** Happier can download a GitHub release binary into its own directory. */
    | 'happier-managed-release'
    /** The vendor ships an install script. Happier will not run it unattended. */
    | 'vendor-script'
    /** No install path inside Happier at all; you install it, Happier finds it. */
    | 'you-install-it';

export type AgentFaqItem = {
    q: string;
    a: string;
};

/**
 * Whether a session can move between your terminal and the app, read from
 * `localControl` in this repository's own Agent definitions.
 *
 * Three entries declare an attach strategy that exists — Claude Code over tmux,
 * Codex over its App Server socket, and OpenCode over its own attach. Three more
 * (kiro, cursor, grok) declare
 * `localControl.supported` with `attachStrategy: 'unsupported'`, which is not a
 * hand-off anyone can perform, and the remaining seven declare nothing at all.
 * Both of those collapse to 'none' here, because a page that distinguished them
 * would be publishing a difference the reader cannot use.
 *
 * `topology` is transcribed and asserted, but it is a detail of this record and
 * not a page-level differentiator: it describes the DEFAULT runtime for that
 * agent, and for Claude Code the unified terminal runtime publishes a different
 * one. See the rejected-axes note at the top of this file.
 */
export type LocalControl =
    /** `happier attach` hands you the vendor TUI inside tmux; the app queues meanwhile. */
    | { kind: 'tmux'; topology: 'exclusive' }
    /** The vendor's own attach; terminal and app both stay writable. */
    | { kind: 'provider-attach'; topology: 'shared' }
    /** No hand-off to the vendor's interface. Happier draws the session itself. */
    | { kind: 'none' };

/**
 * How Happier-managed MCP tools reach the agent.
 *
 * Shipped: apps/docs/content/docs/features/happier-tools.mdx:41-72 names the
 * two delivery modes and which providers are on each.
 */
export type ToolsDelivery = 'native-mcp' | 'shell-bridge';

/**
 * Connected-service ids the agent can consume, from `connectedServices
 * .supportedServiceIds` in the shipped manifest and the compatibility table at
 * apps/docs/content/docs/features/connected-services.mdx:140-152.
 *
 * A connected service is a CREDENTIAL, not an agent — which is why this is a
 * list and why two of these agents can run on an account you connected for a
 * different one.
 *
 * The protocol declares six ids
 * (remote-dev/packages/protocol/src/connect/connectedServiceBindings.ts:3-10):
 * the five below plus `github`. No agent with a page consumes `github` in the
 * released manifest, so it is not in this union — a label for a credential no
 * page can offer is a label that would eventually be rendered by accident.
 */
export type ConnectedServiceId =
    | 'openai-codex'
    | 'openai'
    | 'claude-subscription'
    | 'anthropic'
    | 'gemini';

export type AgentRuntimeFacts = {
    localControl: LocalControl;
    toolsDelivery: ToolsDelivery;
    /** Empty where the agent runs only on that computer's own login. */
    connectedServices: ReadonlyArray<ConnectedServiceId>;
    /**
     * Whether a prompt can be typed into a live vendor terminal running this
     * agent, from `runtimeInput.terminalPromptInjectionSupported` in the shipped
     * manifest. True for claude and for nothing else; pi declares it false
     * beside `inFlightSteerSupported: true`, which is the pair its lead names.
     *
     * agents.test.ts uses this to gate the Claude Unified copy: a page may only
     * describe typing into the vendor's own terminal if its own record says the
     * release supports it.
     */
    terminalPromptInjection: boolean;
};

export type AgentRecord = {
    /**
     * Every record on this list is in the released build. The literal type is
     * the point: an unreleased agent cannot be added here without changing the
     * type, and UPCOMING_AGENTS is where it goes instead.
     */
    availability: 'shipped';
    /** Canonical id in packages/agents — also the CLI subcommand. */
    id: string;
    /** URL slug under /agents/. Kebab-case, brand-shaped, never the raw id. */
    slug: string;
    /** How people write the product's name. */
    name: string;
    vendor: string;
    /** Binary Happier looks for on PATH. Asserted against the registry. */
    binary: string;
    /** `install.docsUrl` from the definition. Often a product homepage. */
    vendorDocs: string | null;
    /** `install.guideUrl` from the definition — the real setup page when it exists. */
    vendorSetupGuide: string | null;
    /** Path under docs.happier.dev, or null where no page exists yet. */
    happierDocsPath: string | null;
    /** Asserted against `install.managed` / `install.manual.kind`. */
    installKind: InstallKind;
    /** npm package or GitHub repo Happier installs, when it installs one. */
    managedSource: string | null;
    /** Shipped-manifest facts that make this page different from the other twelve. */
    runtime: AgentRuntimeFacts;
    /** The H1. Varied per agent on purpose — see AGENT_META. */
    h1: string;
    /** The line under the H1. */
    standfirst: string;
    /**
     * The opening section: what is different about running THIS agent through
     * Happier. Written from `runtime` and from the quirks of having implemented
     * it, and true of one agent only — agents.test.ts checks the leads share no
     * sentence and that each names something the record actually declares.
     *
     * THREE PARAGRAPHS, NOT ONE, AND WHY THE LENGTH IS THE POINT
     * ----------------------------------------------------------
     * This was a single 55-120 word paragraph. What changed it is that the
     * pages had stopped saying enough to be worth arriving at: one paragraph of
     * difference, then five sections of shared product argument.
     *
     * The obvious way to make it longer is the wrong one. Padding thirteen
     * pages with reworded versions of the same argument is the doorway pattern,
     * and the previous pass had measured six of them — cursor, kimi,
     * github-copilot, kilo, qwen, auggie — branching identically on every
     * structural axis and rendering 29-34% alike, the top of the table.
     *
     * So the extra words come from the four places those six genuinely differ,
     * each read off the released tree:
     *
     *   the launch          what Happier actually passes that binary.
     *                       `qwen --acp --approval-mode <mode>`,
     *                       `kimi acp`, `auggie --acp` plus
     *                       a `--permission tool:policy` pair per tool,
     *                       `kilo acp` with a KILO_PERMISSION env object,
     *                       `copilot --acp`, `cursor-agent acp`.
     *   the permission mode how read-only, plan and yolo are expressed to THAT
     *                       agent, which is a different mechanism on all six.
     *   the sign-in flow    AGENT_LOCAL_CLI_CONFIG in packages/agents/src/
     *                       localCli.ts gives every agent its own: a subcommand
     *                       for some, a slash command typed into the running
     *                       CLI for others, and nothing at all for Pi.
     *   the vendor's words  what the vendor says the CLI is for, quoted from
     *                       the vendor's own documentation.
     *
     * All four are checkable, none of them is shared, and each changes what the
     * reader does. The result went the right way — see the note on the rendered
     * similarity gate in agents.test.ts for the before and after.
     */
    lead: ReadonlyArray<string>;
    /** The "What <agent> does, and what Happier adds" section. */
    whatItDoes: string[];
    /** Four to six questions someone actually asks about this agent. */
    faq: ReadonlyArray<AgentFaqItem>;
};

/**
 * The vendor page to send someone to for install and sign-in.
 *
 * `install.guideUrl` is the setup page; `install.docsUrl` is frequently just the
 * product homepage — claude.ai, x.ai, augmentcode.com. The old page rendered
 * docsUrl and sent people to a marketing site when a setup guide existed one
 * field away.
 */
export function setupLinkFor(agent: AgentRecord): string | null {
    return agent.vendorSetupGuide ?? agent.vendorDocs;
}

/**
 * SHIPPED ids that deliberately have no marketing page, and why.
 *
 * agents.test.ts fails if a shipped id appears in neither this map nor AGENTS.
 * That is the anti-rot gate: a fifteenth coding agent cannot ship without
 * someone deciding, in this file, whether it gets a page.
 *
 * This used to hold four ids that are not in the released build at all. They
 * moved to UPCOMING_AGENTS. `customAcp` — which IS in the released build and
 * was in neither list — took their place.
 */
export const UNLISTED_AGENTS: Record<string, string> = {
    gemini: 'Happier features Google’s coding agent through Antigravity, which has its own card in the agent directory.',
    devin:
        'The Happier docs cover Devin CLI and Devin Cloud Sessions. A Devin Cloud Session can run through your Home without a computer of your own.',
    customAcp:
        'Custom ACP is not a vendor integration, it is the door for the ones we have not built: any CLI that speaks the Agent Client Protocol can be added as a backend of your own. There is no page because what it can do is whatever your CLI implements, and a page about that would be a page about your code. The Happier docs cover the configuration.',
    agy:
        'Antigravity is available experimentally through happier agy. The Happier docs explain its separate ACP-server login and the interactive CLI; this site does not have a dedicated marketing page for it yet.',
    fx:
        'FX CLI is available experimentally through happier fx. Its Happier docs guide covers installation, authentication, ACP sessions, and current limits; this site does not have a dedicated marketing page for it yet.',
    droid:
        'The Happier docs cover Factory Droid ACP and Factory Cloud Sessions. A Factory Cloud Session can run through your Home without a computer of your own.',
    codebuddy:
        'CodeBuddy Code is available experimentally through happier codebuddy. The Happier docs explain its ACP session, models and permission modes; this site does not have a dedicated marketing page for it yet.',
    goose:
        'goose runs in Happier 0.2 as an experimental agent through happier goose. In v0.3 you add it from the ACP Registry, and the permission level you choose in Happier sets the approval mode goose itself uses.',
};

/**
 * Agents that exist in the unreleased tree and NOT in the released build.
 *
 * They are named because pretending they are not being worked on would be its
 * own small dishonesty. They are labelled because a reader who installs today
 * gets none of them. Everything renders behind UPCOMING_LABEL, and
 * availability.test.ts fails the build if one of them turns up in AGENTS, in
 * AGENT_META, in the route table, or in any of the counted sets.
 *
 * Each `note` is written in the future tense on purpose. If you find yourself
 * writing "Happier runs X" about an entry here, it belongs in AGENTS instead —
 * which means it belongs in a release first.
 */
export type UpcomingAgent = {
    availability: 'upcoming';
    /** Id in this repository's registry. Verified absent from the shipped set. */
    id: string;
    name: string;
    vendor: string;
    /** Binary the unreleased definition declares. */
    binary: string;
    note: string;
};

export const UPCOMING_AGENTS: ReadonlyArray<UpcomingAgent> = [
    {
        availability: 'upcoming',
        id: 'antigravity',
        name: 'Antigravity CLI',
        vendor: 'Google',
        binary: 'agy',
        // Coming in the next version, and the anchor for that is the registry
        // in THIS repository rather than the released one: the definition sits
        // in packages/agents/src/generated/agentIds and declares the `agy`
        // binary on a Gemini credential. It is absent from the released
        // AGENT_IDS (see SHIPPED_AGENT_IDS in ./availability.ts), which is what
        // makes it upcoming rather than shipped.
        // The trailing clause here used to read "and we would rather say that
        // than let a search result imply otherwise" — our editorial reasoning,
        // addressed to the reader. The fact stands on its own.
        note: 'Happier 0.2 already has experimental Antigravity support under the agy command. The separate v0.3 integration adds support for Google Cloud Application Default Credentials and Gemini service accounts. See the Happier docs for setup by version.',
    },
    {
        availability: 'upcoming',
        id: 'ohMyPi',
        name: 'oh-my-pi CLI',
        vendor: 'can1357',
        binary: 'omp',
        // Its own registry entry, not a flavour alias of `pi`: the definition
        // in this repository carries the `omp` binary and its own install
        // source, and `pi` in the released manifest declares flavorAliases
        // ['pi-coding-agent'] with no mention of it
        // (remote-dev/packages/agents/src/manifest.ts:370-374).
        note: 'oh-my-pi is a separate CLI from Pi, with its own binary and its own release repository. It arrives in the next version as an agent in its own right. Until that ships, the Pi page is about the pi binary, and nothing on this site runs omp.',
    },
    {
        availability: 'upcoming',
        id: 'coderabbit',
        name: 'CodeRabbit',
        vendor: 'CodeRabbit',
        binary: 'coderabbit',
        // Dropped: "That is why it would not get a page like the thirteen
        // above." — our URL-minting policy, which is not the reader's question.
        note: 'CodeRabbit is a review tool rather than a conversational coding agent, so even when it lands there is no session to open on your phone — it would be a tool run inside one.',
    },
    {
        availability: 'upcoming',
        id: 'deepsec',
        name: 'DeepSec',
        vendor: 'DeepSec',
        binary: 'deepsec',
        note: 'DeepSec is a security-scanning tool run, on the same footing as CodeRabbit: no conversation, no session to carry between your devices. Named here for completeness, not as something you can use.',
    },
];

/**
 * The thirteen.
 *
 * Ordering is by how many people arrive looking for them, not alphabetical and
 * not by how much we like the integration.
 */
export const AGENTS: ReadonlyArray<AgentRecord> = [
    {
        availability: 'shipped',
        id: 'claude',
        slug: 'claude-code',
        name: 'Claude Code',
        vendor: 'Anthropic',
        binary: 'claude',
        vendorDocs: 'https://claude.ai',
        vendorSetupGuide: 'https://code.claude.com/docs/en/setup',
        happierDocsPath: '/agents/claude',
        installKind: 'vendor-script',
        managedSource: null,
        runtime: {
            localControl: { kind: 'tmux', topology: 'exclusive' },
            toolsDelivery: 'native-mcp',
            connectedServices: ['claude-subscription', 'anthropic'],
            terminalPromptInjection: true,
        },
        h1: 'Open-source app for Claude Code',
        standfirst:
            'Claude Code keeps running on your own computer, signed in with your own Anthropic account. Happier gives it a phone, a browser tab and a desktop window.',
        lead: [
            'Claude Code is the agent Happier can run inside its own terminal interface rather than in front of it. Turn on the unified terminal runtime and Happier starts the real `claude` TUI in a shared terminal host, streams that session to your devices, and types what you send from the app straight into it — so a correction can land in the turn that is already running instead of waiting for the end of it. Anthropic’s own terminal is the thing accepting the correction, and Happier is holding the keyboard for you; that is a different arrangement from talking to a runner about a session, and it is the reason this page exists.',
            'The default runtime is the Agent SDK one, and for most sessions it is the right one. It resumes a conversation, it lists the Claude Code sessions on that computer, it can carry vendor state to a second computer, and when a usage limit stops you Happier can wait for the reset and carry on by itself instead of leaving you to guess.',
            'Signing in stays Anthropic’s flow, started from wherever you happen to be. The Claude Code page under Settings → Agents runs `claude` on the computer you picked and sends it `/login`, so the browser step happens on the computer that will hold the credential rather than on the phone in your hand. Happier looks for the binary where Anthropic’s installer puts it — `~/.local/bin`, the versioned directory under `~/.local/share/claude`, a Homebrew prefix, `~/.claude/local/cli.js` — before it offers to show you an install command, because on most computers it is already there.',
        ],
        whatItDoes: [
            'Claude Code is Anthropic’s terminal coding agent: you run `claude` in a repository and it reads files, edits them and runs commands. Happier does not change any of that. `happier claude` starts the same binary, in the same directory, under the same login, and mirrors the conversation to every device you are signed in on.',
            'What it buys you is the walk away. Start a refactor at your desk, read the diff on your phone on the way to lunch, answer the permission request it stopped on, and pick the session back up in your terminal when you sit down again. The repository stays on the computer it was already on.',
            'Change the model or reasoning effort while the session is working in the Agent SDK and in unified terminal sessions with a supported Claude Code version.',
            'It is one Claude Code process either way. In unified mode the terminal and the app are both live at once — you can be typing in the TUI on the computer while the session is answered from a phone, and neither of you is locked out. That is what “unified” means here: one process, one transcript, two places you can type into it.',
        ],
        faq: [
            {
                q: 'Do I need Claude Code installed first?',
                a: 'Yes. Happier runs the `claude` already on your PATH and prefers that copy over anything else. Anthropic distributes it with an install script; Happier can show you that command, and it will not execute a vendor install script on its own — vendor recipes are disabled unless you explicitly allow them.',
            },
            {
                q: 'Which Anthropic account gets billed?',
                a: 'The one `claude` is signed in with on that computer. Happier launches the CLI as a subprocess and does not sit between it and Anthropic, so your subscription or API key is used exactly as it is when you run `claude` yourself.',
            },
            {
                q: 'How do I turn the unified terminal runtime on?',
                a: 'In the app, open Settings → Agents → Claude Code and switch on “Use unified terminal mode”. It is off until you do, because the Agent SDK runtime is the default, and it counts for the next session you start. It needs a terminal host to put the TUI in: on macOS and Linux that is tmux if you have it, otherwise the zellij Happier bundles; on Windows it runs natively in a console host, and only tmux needs WSL2. In tmux or zellij, `happier attach <session-id>` puts you back at that session in a terminal, and going to your phone afterwards does not start a second one.',
            },
            {
                q: 'What happens if I send a message while Claude is working?',
                a: 'The Agent SDK runtime can queue your message or interrupt the turn. When your remote Session offers Steer now, choose it to move a running command or helper to the background so Claude can read your message immediately. An ordinary message added to the turn reaches Claude at the next tool boundary. Claude reports when the task finishes. In a unified terminal session, Happier types your message into Claude’s composer and holds it if a dialog or an unfinished draft is in the way.',
            },
            {
                q: 'Does my CLAUDE.md still apply?',
                a: 'Claude Code is reading your repository from the same working directory it always was, so `CLAUDE.md`, your project settings and your hooks apply unchanged. MCP servers you define once in Happier are handed to it in addition to the ones it already has.',
            },
            {
                q: 'What does Happier cost?',
                a: 'Nothing. The CLI, the mobile apps, the desktop app, the web app and the server are free. The apps are open source. You keep paying Anthropic for Claude Code exactly as you do now.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'codex',
        slug: 'codex',
        name: 'Codex CLI',
        vendor: 'OpenAI',
        binary: 'codex',
        vendorDocs: 'https://github.com/openai/codex',
        vendorSetupGuide: null,
        happierDocsPath: '/agents/codex',
        installKind: 'happier-managed-release',
        managedSource: 'openai/codex',
        runtime: {
            localControl: { kind: 'provider-attach', topology: 'shared' },
            toolsDelivery: 'native-mcp',
            connectedServices: ['openai-codex', 'openai'],
            terminalPromptInjection: false,
        },
        h1: 'Codex on your phone, from an open-source app',
        standfirst:
            'The openai/codex CLI runs on hardware you own, under your own ChatGPT subscription or API key. Happier is the window onto it from wherever you happen to be.',
        lead: [
            'Codex is the agent Happier launches in App Server mode by default, and the useful consequence is a refusal: if that mode is unavailable for a new session the launch fails instead of dropping quietly to something weaker, so ACP or MCP are choices you make on purpose rather than fallbacks that happen to you behind a session that then behaves differently from the last one.',
            'What is at stake in that choice is written down rather than felt. On the default runtime a Codex conversation can be forked, rolled back to an earlier point, and asked whether a usage limit has cleared yet; pick the MCP or ACP runtime instead and all three are gone, which is exactly why a quiet downgrade would be the wrong kindness. With Codex CLI 0.131.0 or later on macOS and Linux, `happier attach` opens the Codex terminal on the running App Server session. You can still send messages and approve requests from the app. New messages wait for the active turn to finish. In Auto, Codex’s own reviewer looks at risky steps first, and you are asked when it can’t. In Default, those questions come to you. In Read-only and Plan, writing to the workspace is refused without a question.',
            'Its account can change in the middle of a turn, too. Connect your Codex subscriptions once and put them in a pool, and a session that is close to the limit of one of them carries on with the next: the request in flight finishes, and the one after it uses the other account. By default, Happier prefers the usable account whose long quota window resets first or whose non-renewing subscription ends first. The sign-in itself stays the vendor’s: the Codex page under Settings → Agents runs `codex login` on the computer you chose, and the credential it writes stays there.',
        ],
        whatItDoes: [
            'Codex CLI is OpenAI’s terminal coding agent, shipped as a release binary from the openai/codex repository. `happier codex` starts that binary in the repository you point it at — same approval prompts, same working directory, same account as running it yourself.',
            'What changes is where you can read it from. The transcript, the file diffs and the approval requests appear in the Happier app on a phone, in a browser tab, or in the desktop app, end-to-end encrypted before they leave your computer.',
        ],
        faq: [
            {
                q: 'Do I have to install Codex myself?',
                a: 'Only if you want to. If `codex` is on your PATH, Happier uses it. If it is not, Happier can fetch the release binary from openai/codex and keep it under `~/.happier/tools/providers/codex/` — a copy you installed yourself always takes priority.',
            },
            {
                q: 'Is this the Codex inside the ChatGPT app?',
                a: `No, and it is worth being precise: OpenAI put Codex into the ChatGPT mobile app, which is OpenAI’s own remote for it. Happier is a separate open-source app that runs the \`codex\` CLI on your computer and shows it to you alongside the other ${NAMED_AGENTS.length - 1} agents in the same session list.`,
            },
            {
                q: 'Which account does it use?',
                a: 'Use the ChatGPT subscription or API key already signed in on your computer. You can also select a connected Codex workspace access token from an eligible ChatGPT Enterprise workspace when starting a local Session.',
            },
            {
                q: 'Can I run Codex and another agent at the same time?',
                a: 'Yes. Each agent is its own process; Happier lists their sessions side by side, collects their permission requests in one inbox, and routes a notification tap to the session that raised it.',
            },
            {
                q: 'Where do I configure it?',
                a: 'Codex’s own configuration stays where Codex keeps it. Everything Happier adds — engine and mode selection, permission defaults, MCP servers, connected services — is documented on the Codex page in the Happier docs.',
            },
            {
                q: 'Can I start a session in Codex Cloud?',
                a: 'Yes. Choose `In Codex Cloud` under `Where`. A paired machine with an eligible ChatGPT sign-in relays messages and progress. Choose a GitHub.com checkout for the default environment or enter a saved environment ID. On macOS and Linux machines, Stop asks Codex to interrupt the turn. Use `Open in Codex` for approvals, to check an unknown outcome, or to stop a turn from Windows.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'opencode',
        slug: 'opencode',
        name: 'OpenCode',
        vendor: 'SST',
        binary: 'opencode',
        vendorDocs: 'https://opencode.ai',
        vendorSetupGuide: 'https://dev.opencode.ai/v2/docs/',
        happierDocsPath: '/agents/opencode',
        installKind: 'happier-managed-package',
        managedSource: '@opencode/cli',
        runtime: {
            localControl: { kind: 'provider-attach', topology: 'shared' },
            toolsDelivery: 'native-mcp',
            connectedServices: ['openai-codex', 'openai', 'claude-subscription', 'anthropic'],
            terminalPromptInjection: false,
        },
        h1: 'Open-source app for OpenCode',
        standfirst:
            'OpenCode is open source. Happier is an open-source app, and self-hostable. Neither of them needs a server you do not control.',
        lead: [
            'OpenCode reaches its own interface through its own attach flow, with no multiplexer in the picture and nothing to enable first — the session Happier started is the session `opencode` reattaches to, and the app keeps taking messages while a terminal is sitting on it.',
            'The other half of the story is credentials: OpenCode brings a provider layer of its own, so Codex, OpenAI, Claude-subscription and Anthropic profiles you connected once are all selectable at session start, and a pool assembled for a different agent turns out to be useful here. The Claude subscription entry accepts both shapes Happier brokers — a browser login and a setup token — while the Anthropic one stays an API key, and which of them you are running under is chosen when the session starts rather than inherited from whatever that computer was last signed into.',
            'Forking is where this one has room. An OpenCode conversation can be forked whole, and it can be forked from a particular message — the difference between “try that again differently” and “go back to before the third tool call, then try that again differently”. Skills and slash commands you keep in `.opencode/skills` and `.opencode/commands`, or under `~/.config/opencode`, are read as prompt assets and travel with the session, so what you taught the CLI at your desk is still there when the session is being answered from a phone.',
        ],
        whatItDoes: [
            'OpenCode is SST’s terminal coding agent, and it brings its own provider layer: you point it at a model you already have access to and it drives that model against your repository. `happier opencode` runs the same binary with the same `opencode auth` credentials, in the same directory.',
            'Happier supplies the devices. A session you started in a terminal in one room is readable and answerable from a phone in another, and the transcript is encrypted on your computer before it goes anywhere.',
        ],
        faq: [
            {
                q: 'Do I need OpenCode installed already?',
                a: 'Not necessarily. Happier prefers the `opencode` on your PATH, and can install the `@opencode/cli` package into its own directory if there is not one. Your own install is never replaced or upgraded behind your back.',
            },
            {
                q: 'Does Happier change which provider OpenCode talks to?',
                a: 'No. OpenCode keeps its own provider configuration and its own credentials; Happier starts it and reads the conversation. If you have several providers set up in `opencode auth`, that is still what decides where the request goes.',
            },
            {
                q: 'Can I self-host the part that carries my sessions?',
                a: 'Yes. The server is in the same public repository and ships as a Docker image with PostgreSQL, SQLite or MySQL behind it. Point your clients at your own server and no traffic touches ours.',
            },
            {
                q: 'Does my code get uploaded anywhere?',
                a: 'No. OpenCode runs on your computer and reads your working directory there. What crosses the network is the session transcript, encrypted on your device before it leaves — the relay stores ciphertext it cannot read.',
            },
            {
                q: 'Which devices can open a session?',
                a: 'iOS, Android, the desktop app on macOS, Windows and Linux, and cloud.happier.dev in a browser. They all sign in to the same account and see the same session list.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'cursor',
        slug: 'cursor',
        name: 'Cursor Agent CLI',
        vendor: 'Anysphere',
        binary: 'cursor-agent',
        vendorDocs: 'https://cursor.com/docs/cli',
        vendorSetupGuide: 'https://cursor.com/docs/cli/installation',
        happierDocsPath: '/agents/cursor',
        installKind: 'vendor-script',
        managedSource: null,
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Run Cursor Agent CLI from your phone',
        standfirst:
            'Cursor ships a headless agent that does not need the editor window. Happier runs it on your computer and puts the conversation on your phone.',
        lead: [
            'The thing to know about Cursor before anything else is that the binary is not the one you installed for the editor. Happier looks for `cursor-agent`, the headless CLI, and deliberately never for `cursor`, which on most computers launches an editor window — no use on a computer nobody is sitting at. Cursor’s own CLI documentation writes the command as `agent`, so Happier will take a binary by that name too, but only after asking it `about --format json` and reading a Cursor version back: a stray `agent` on your PATH does not get to become your coding agent by accident.',
            'Anysphere describes the CLI as a way to “interact with AI agents directly from your terminal to write, review, and modify code”, and puts an interactive interface and print automation for scripts and CI pipelines on the same footing. That second half is the reason this page exists — the thing runs perfectly well with nobody watching it, which makes the question of where you read it from a real question. Happier can also answer whether Cursor is signed in on that computer rather than shrugging: the same `about` call reports the account, and a `CURSOR_API_KEY` in the environment is honoured if that is how the box is set up.',
            'Two Cursor behaviours needed work of their own on the Happier side. It generates images, and they arrive in the transcript as session media instead of a file path you have to go and find. And it asks structured questions — with choices, multiple selection and a freeform box — which the app draws as a question rather than as a wall of text you have to answer in prose; its plan step comes through as a plan you approve or send back. Model choice is read off your own CLI, and a model that advertises variants arrives as one entry with a reasoning-effort control and a fast toggle. Resume is the one place Happier is deliberately pessimistic: it checks it against the binary you have before offering it, and a resume that fails fails, rather than quietly opening a fresh conversation under the old title.',
        ],
        whatItDoes: [
            'Cursor’s command-line agent is a separate binary from the editor: `cursor-agent`, which drives a repository from a terminal and therefore runs perfectly well on a box with no GUI. `happier cursor` starts it under your own Cursor account.',
            'If the reason you are here is "I pay for Cursor and I am not at my desk", that is the whole feature. The agent runs where your repository is; you read it, approve it and steer it from whichever device you are holding.',
            'Open External Sessions and select a Cursor API-key Connected Account to find and read the cloud conversations that account can access.',
            'Start a Cursor Cloud Session with a Cursor API-key Connected Account and a saved Cursor environment. It can run through your Home, even when none of your own computers is on; what you send there isn’t end-to-end encrypted. Choose a Cloud model available to that key and choose Plan to draft a plan before editing code. Send follow-ups, stop its active run in Happier, and reopen the same Cursor Agent.',
        ],
        faq: [
            {
                q: 'Why is the binary called something else?',
                a: 'Because it is a different program. Happier looks for `cursor-agent`, not `cursor` — on most computers `cursor` is the editor launcher, and starting that on a machine nobody is sitting at opens a window into the void. You still type `happier cursor`, because that is what people call it.',
            },
            {
                q: 'Do I need the Cursor editor installed?',
                a: 'No. The CLI installs on its own with Cursor’s install script, which is also what you would run on a server. Happier can show you that command and will not run a vendor install script unattended.',
            },
            {
                q: 'Does it use my Cursor subscription?',
                a: 'It uses whatever `cursor-agent` is signed in with on that computer, or the Cursor key you connected in Happier and picked for the session. Happier starts the process and reads its output; it does not route your model requests through anything of ours.',
            },
            {
                q: 'Is there a Happier docs page for Cursor?',
                a: 'Yes. The Cursor guide covers CLI setup, browsing conversations, and running Cursor Cloud Sessions.',
            },
            {
                q: 'Can I use Cursor and Claude Code from the same app?',
                a: 'Yes. They are separate processes on your computer and separate sessions in Happier, in one list, with one set of keyboard shortcuts and one inbox for their permission requests.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'copilot',
        slug: 'github-copilot',
        name: 'GitHub Copilot CLI',
        vendor: 'GitHub',
        binary: 'copilot',
        vendorDocs: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
        vendorSetupGuide: null,
        happierDocsPath: '/agents/copilot',
        installKind: 'happier-managed-package',
        managedSource: '@github/copilot',
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'GitHub Copilot CLI, driven from your phone',
        standfirst:
            'The Copilot command-line agent, running on your own computer or your own build box, with the session in your pocket.',
        lead: [
            'Copilot can use the GitHub login on its machine or a GitHub Connected Account you select in Happier. You can also select your own model Provider and keep that GitHub account for features such as code search and the GitHub MCP server.',
            'Machine-local sign-in follows the CLI on the computer running the Session. The CLI checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN` before falling back to a stored login or the GitHub CLI. Check the chosen machine when you use its local login.',
            'Enable account status for your selected GitHub account to see its Copilot allowance during a running Session. That account supplies GitHub access. If you also select a model from your own Provider, requests for that model use the Provider’s credentials while GitHub features keep using the selected GitHub account.',
            'Copilot uses the skills in `.github/skills` in your repository and `~/.copilot/skills` on the computer running the session. When you select MCP servers for a session, Happier passes those settings to Copilot in a temporary launch file. A server you select for the session takes precedence over a global server with the same name. The global settings stay as they were, so you can keep a different setup in your own shell.',
        ],
        whatItDoes: [
            'GitHub ships a Copilot agent for the command line that works against a repository the way the other CLIs here do, on the Copilot entitlement you already have. `happier copilot` runs that binary under your GitHub identity.',
            'With Copilot CLI 1.0.106 or newer, use Native fork on a saved, completed reply. The new session keeps the conversation through that reply and leaves the original session intact.',
            'Because it is a terminal program, the computer it runs on does not have to be the one you are looking at. Happier keeps the session readable and answerable from a phone, a browser tab or the desktop app while the repository stays put.',
        ],
        faq: [
            {
                q: 'Does Happier install Copilot CLI for me?',
                a: 'It can. If `copilot` is not on your PATH, Happier installs the `@github/copilot` package into its own directory under `~/.happier/`. If it is on your PATH, that copy wins and Happier leaves it alone.',
            },
            {
                q: 'Which GitHub identity does it act as?',
                a: 'In a Happier Session you can select a GitHub Connected Account. With machine-local sign-in, Copilot uses the GitHub identity its CLI resolves on the machine running the Session.',
            },
            {
                q: 'Can I run it on a server and use it from my laptop?',
                a: 'Yes. Install the Happier CLI on the computer that holds the repository, start the session there, and open it from any signed-in device. Nothing needs a GUI on the remote end.',
            },
            {
                q: 'Do I need the mobile app?',
                a: 'No. cloud.happier.dev is a full client in a browser, and the desktop app covers macOS, Windows and Linux. The mobile apps are for when the browser is not the thing in your hand.',
            },
            {
                q: 'Is Happier a GitHub product?',
                a: 'No. Happier is an independent open-source app that runs GitHub’s CLI as a subprocess on your computer. It is not affiliated with GitHub and does not resell Copilot.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'qwen',
        slug: 'qwen',
        name: 'Qwen Code',
        vendor: 'Alibaba',
        binary: 'qwen',
        vendorDocs: null,
        vendorSetupGuide: 'https://qwenlm.github.io/qwen-code-docs/',
        happierDocsPath: '/agents/qwen',
        installKind: 'happier-managed-package',
        managedSource: '@qwen-code/qwen-code',
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Open-source app for Qwen Code',
        standfirst:
            'Qwen Code on your own computer, with the session on your phone. Both halves are open source and neither needs an account with us to be useful.',
        lead: [
            'Qwen Code is an open-source coding agent for the terminal. It has its own authentication and model configuration, and Happier starts it with the environment on your machine.',
            'Qwen carries a single approval mode of its own, and Happier translates into it at launch rather than layering a policy of its own on top. The command is `qwen --acp --approval-mode`, and the value is `plan` when you chose Read-only or a plan mode, `auto-edit` for Safe YOLO, `yolo` when you have decided you do not want to be asked, and the mode from your own Qwen settings the rest of the time. Change the setting in the app and that flag is what changes, so what the CLI enforces and what the app shows you cannot drift apart.',
            'Sign-in is the same shape: Qwen keeps its authentication behind a slash command, so the Qwen Code page under Settings → Agents starts `qwen` on the computer you picked and types `/auth` into it for you. What Happier will not do is go rummaging afterwards to work out whether it took — some of these commands print credentials to a terminal, so the status probe is left off and the page says Unknown rather than reading something it should not. Happier passes your configured MCP servers to Qwen Code when the session starts.',
        ],
        whatItDoes: [
            'Qwen Code is Alibaba’s terminal coding agent, distributed as an npm package. `happier qwen` starts it in your repository with the credentials the CLI already has, and does not put a model of its own in the path.',
            'If you are on Qwen because of where your models are hosted rather than because of an editor preference, the useful part here is that nothing about that changes. The agent runs where your code is; Happier only makes the conversation portable.',
            'Use Native fork on a completed reply with Qwen Code 0.22.0 or newer to try a different direction in a new session. The branch carries the conversation through that reply and leaves the original session intact.',
            'With Qwen Code 0.21.0 or newer, you can stop an active foreground child agent while the parent session and other children continue.',
        ],
        faq: [
            {
                q: 'How does Qwen Code get installed?',
                a: 'From the `@qwen-code/qwen-code` package. Happier can install it into `~/.happier/tools/providers/qwen/` if you do not already have `qwen` on your PATH, and will use your own copy first when you do.',
            },
            {
                q: 'Where is the official documentation?',
                a: 'Alibaba publishes the Qwen Code docs itself and the link is above; Happier does not mirror them, because a copy of someone else’s install instructions is a copy that goes stale. The Happier-side settings are documented separately.',
            },
            {
                q: 'Does Happier see my prompts?',
                a: 'The transcript is encrypted on your device before it is sent, and the relay stores what it cannot read. If that is still one server too many, the relay is in the same repository and you can run it yourself.',
            },
            {
                q: 'Can I start a session from my phone?',
                a: 'Yes, as long as the Happier CLI is running on the computer that holds the repository. You pick the machine, the directory and the agent from the app, and the process starts over there.',
            },
            {
                q: 'What happens to a session if I close the app?',
                a: 'It keeps going. The agent is a process on your computer, not something the app is hosting — closing the phone app is closing a window onto it, and reopening it puts you back where the session got to.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'kimi',
        slug: 'kimi',
        name: 'Kimi CLI',
        vendor: 'Moonshot AI',
        binary: 'kimi',
        vendorDocs: 'https://moonshotai.github.io/kimi-code/en/',
        vendorSetupGuide: 'https://moonshotai.github.io/kimi-code/en/guides/getting-started',
        happierDocsPath: '/agents/kimi',
        installKind: 'vendor-script',
        managedSource: null,
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Kimi CLI from your phone, browser or desktop',
        standfirst:
            'Moonshot’s terminal agent stays on your computer. The conversation goes wherever you go, encrypted on the way.',
        lead: [
            'Kimi is the one Happier will not upgrade for you, and that is worth knowing on day one rather than on the day a release goes out. Moonshot distributes it with an install script rather than a package, so there is no managed copy under `~/.happier/` for Happier to bump — the version on your PATH is the version you last installed, and getting a newer one means running Moonshot’s installer again yourself.',
            'The second thing that is particular to this one is what the permission choices turn into. Happier starts it as `kimi acp` and picks one of Kimi’s own modes. Kimi has no read-only mode there, so Read only opens the same mode as Default, the one that asks before it acts. That makes it a good way to say you want reading and planning, but not a lock: Kimi still asks before an edit or a command, and goes ahead if you approve. The other names are easy to mix up. Auto in Happier uses the mode Kimi calls YOLO, which still asks about sensitive actions. YOLO in Happier uses the mode Kimi calls Auto, meant for work you leave unattended.',
            'Signing in is one command: the Kimi page under Settings → Agents runs `kimi login` on the computer you picked. Afterwards Happier does not go looking for confirmation — some of these status commands print tokens to a terminal, so the probe is left off and the page shows Unknown rather than reading something it has no business reading. If the session does hit an authentication error, that is where you find out: a 401 on the way out of the CLI is turned into a plain instruction to run `kimi login` and try again, instead of a stack trace in a log you were not watching.',
        ],
        whatItDoes: [
            'Kimi CLI is Moonshot AI’s terminal coding agent, driving Kimi models against your repository. `happier kimi` runs the binary you already installed, in the directory you point it at, with your own Kimi account.',
            'The part Happier adds is unglamorous and is the whole reason people install it: the session does not end when you leave the desk. Read it on a phone, answer a permission request, send the next instruction, and let it keep working on the computer that has the code.',
        ],
        faq: [
            {
                q: 'How do I install Kimi CLI?',
                a: 'Moonshot distributes it with an install script rather than through a package manager, so the version you have is the version you last installed. Happier detects the binary on your PATH and will not run a vendor install script on its own.',
            },
            {
                q: 'Will Happier update it for me?',
                a: 'No. There is no Happier-managed package for Kimi, so upgrades are re-running Moonshot’s installer when you want a newer build. Happier does not pin a version or shim one in front of yours.',
            },
            {
                q: 'Does the session survive my laptop restarting?',
                a: 'Happier can resume sessions after a restart when the agent supports it, and archives the ones it cannot. What it will not do is pretend the process kept running — if the computer went away, the session was not running while it was gone.',
            },
            {
                q: 'Can I add my own MCP servers?',
                a: 'Yes. MCP servers are defined once in Happier and reused across agents, machines and sessions, with a preview of the effective tool surface before a session starts.',
            },
            {
                q: 'Is any of this behind a paywall?',
                a: 'You can use the Happier apps and run your own Home for free. Happier Cloud has optional paid plans. Moonshot handles Kimi access and bills your Kimi usage separately.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'kilo',
        slug: 'kilo',
        name: 'Kilo CLI',
        vendor: 'Kilo',
        binary: 'kilo',
        vendorDocs: 'https://kilo.ai/docs/cli',
        vendorSetupGuide: null,
        happierDocsPath: '/agents/kilo',
        installKind: 'happier-managed-package',
        managedSource: '@kilocode/cli',
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Kilo CLI on your phone, laptop and browser',
        standfirst:
            `One open-source app for Kilo and ${NAMED_AGENTS.length - 1} other command-line coding agents.`,
        // "Experimental" is the shipped PRODUCT's own word for this provider,
        // not a docs page's: the backend picker renders the row as "Kilo CLI
        // (experimental)" (remote-dev/apps/ui/sources/text/translations/
        // en.ts:9816, used by apps/ui/sources/agents/providers/kilo/core.ts),
        // and the released manifest declares `tools: { delivery:
        // 'shell_bridge', support: 'experimental' }`
        // (remote-dev/packages/agents/src/manifest.ts:317).
        lead: [
            'Kilo asks for very little before it starts. The install is an ordinary npm package, the session is an ordinary subprocess, and the parts people install Happier for — transcript, diffs, approvals on every device — are the ordinary ones. Kilo’s free models work without a sign-in, so it is ready as soon as it is installed; an account is something you connect when you want one. Its page is under Settings → Agents, and Kilo is a switch you turn on there rather than a row that is already in the list.',
            'Kilo’s own pitch is orchestration — “plan, debug, and code fast with keyboard-first navigation on the command line”, with Plan, Ask, Debug and Orchestrator modes and its own gateway to a large model catalogue. Happier does not put a model in front of any of that; what it does is speak the same permission dialect Kilo already understands. Approvals arrive as a `KILO_PERMISSION` object in the environment of the process, in the shape the OpenCode family reads, so a Read-only or Auto choice made on a phone is enforced by the CLI’s own policy rather than by something guessing on its behalf.',
            'One approval detail is worth knowing before it surprises you. When you allow a Kilo tool call, Happier picks the “allow for this session” option rather than “allow once”, because the once-only choice was observed to leave the tool call hanging. The other thing to expect is the first start: Kilo can install plugins and fetch model metadata the first time it comes up over the protocol, so the launch is given ninety seconds before it is called a failure, and if the plugin step is what failed you are told to run `kilo` once in a terminal instead of being shown its stderr. Its login is a slash command — the settings page opens Kilo and sends `/connect`.',
        ],
        whatItDoes: [
            'Kilo CLI is a terminal coding agent installed as an npm package. `happier kilo` runs it in your repository under your own Kilo account, as a plain subprocess on your computer.',
            'Kilo Cloud takes a GitHub repository and branch. Where shows whether the selected controller’s Kilo profile bills the personal account or a Kilo organization.',
            'For Local Sessions, transcripts, diffs and approval requests are on every signed-in device, and code stays on the computer running the agent.',
        ],
        faq: [
            {
                q: 'How does Kilo get onto my computer?',
                a: 'From the `@kilocode/cli` package. If `kilo` is already on your PATH, Happier runs that; if it is not, Happier can install the package into `~/.happier/tools/providers/kilo/` and keep it out of your global npm prefix.',
            },
            {
                q: 'Does Happier replace Kilo’s own settings?',
                a: 'No. Kilo keeps its configuration where Kilo keeps it. What Happier owns is the session layer around it — permission defaults, MCP servers, engine selection — and those are documented on the Kilo page in the Happier docs.',
            },
            {
                q: 'Can I use Kilo from a browser?',
                a: 'Yes. cloud.happier.dev is a full client, including the file browser and the diff view, so a locked-down laptop with nothing installed on it can still read and steer a session running elsewhere.',
            },
            {
                q: 'How is this different from SSH into a tmux session?',
                a: 'It is not trying to replace it. tmux over SSH is fine when you have SSH and a keyboard. This is for the times you have a phone and a five-minute gap: a touch UI for approvals, diffs and follow-up instructions rather than a terminal you pinch to zoom.',
            },
            {
                q: 'Who can see my sessions?',
                a: 'You, on your own signed-in devices, plus anyone you deliberately share a session with. The transcript is end-to-end encrypted, so the server carrying it — ours or your own — is holding ciphertext.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'kiro',
        slug: 'kiro',
        name: 'Kiro CLI',
        vendor: 'AWS',
        binary: 'kiro-cli',
        vendorDocs: 'https://kiro.dev/docs/cli/acp/',
        // The released registry carries no `installGuideUrl` for kiro, and the
        // `docsUrl` it does carry is the ACP protocol page — the right page for
        // how Happier talks to it, the wrong one for a reader who has to install
        // it. Kiro is the ONE agent with installKind 'you-install-it', so this
        // link is the only install instruction the page gives. AWS's own
        // installation page is where the CLI install lives: `curl -fsSL
        // https://cli.kiro.dev/install | bash`, the CLI platform list ("macOS,
        // Windows 11 (PowerShell), or Linux (glibc 2.34+ or musl variant)"),
        // then `kiro-cli login` and `kiro-cli doctor`. Verified August 2026 —
        // kiro.dev/docs/cli/installation/ redirects here, and kiro.dev/docs/cli/
        // setup/ links here for the install step.
        vendorSetupGuide: 'https://kiro.dev/docs/getting-started/installation/',
        happierDocsPath: '/agents/kiro',
        installKind: 'you-install-it',
        managedSource: null,
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Run Kiro CLI from anywhere you are',
        standfirst:
            'AWS’s agentic CLI, running under your own AWS identity on your own computer, with an app in front of it.',
        lead: [
            'Kiro is the one agent on this list Happier has no install path for at all. There is no managed package, no release binary and no vendor recipe it can offer to run — you install `kiro-cli` the way AWS documents and Happier picks it up from your PATH afterwards.',
            'It is also a built-in Agent Client Protocol provider, launched as `kiro-cli acp` on a transport profile written for it. That distinction matters more than it sounds: Happier has a generic door for any CLI that speaks the protocol, and Kiro does not go through it. The built-in entry declares up front that this CLI can load an existing session, that it advertises real modes and models, and that it will take images in a prompt — so the app renders those controls because the integration says they exist, not because it hopes. Kiro turns up in the ACP backends screen for the same reason, and you can safely leave it alone there; the Kiro page under Settings → Agents is the one to use.',
            'Happier launches Kiro CLI on your Machine with its native sign-in. You can also import the current sign-in from a Linux Machine in Connected Accounts and select that account when starting a Kiro Session. Kiro CLI keeps the refresh grant. MCP servers you define in Happier reach Kiro as native tools, and you can resume its Sessions.',
        ],
        whatItDoes: [
            'Kiro is AWS’s agentic development CLI, and its documentation is explicitly about the Agent Client Protocol — convenient, because that is the protocol Happier speaks to it over. `happier kiro` runs the `kiro-cli` binary in the repository you point it at.',
            'Everything about your AWS identity stays where it already was. Happier starts the process on your own computer, carries the conversation to your other devices encrypted, and gets out of the way. There is no gateway between the CLI and AWS, and nothing about your account is copied anywhere.',
            'The computer running it does not have to be the one in front of you. A development box, an EC2 instance or a machine in a cupboard is fine — install the Happier CLI there, start the session, and read it from a phone.',
            'Use device-code sign-in from Kiro settings when the machine running Kiro has no browser.',
            'Open External Sessions to browse and import saved Kiro CLI conversations from the Machine that ran them.',
        ],
        faq: [
            {
                q: 'Does Happier install Kiro for me?',
                a: 'No — Kiro is the one agent here with no install path inside Happier at all. Install `kiro-cli` the way AWS documents, and Happier finds it on your PATH afterwards.',
            },
            {
                q: 'The binary is kiro-cli, not kiro — does that matter?',
                a: 'Only for detection. Happier looks for `kiro-cli` on your PATH, because that is the name AWS ships. The subcommand you type stays `happier kiro`.',
            },
            {
                q: 'Can I run it on an EC2 box and use it from my phone?',
                a: 'Yes. Install the Happier CLI on that box, start the session there, and open it from any signed-in device. Nothing on the remote end needs a display.',
            },
            {
                q: 'Does Happier need AWS credentials?',
                a: 'No. Happier launches `kiro-cli` as a subprocess and the CLI resolves your AWS identity itself, exactly as it does when you run it directly. Nothing about that reaches a Happier server.',
            },
            {
                q: 'What if my organisation will not allow a third-party relay?',
                a: 'Run your own. The server is in the same public repository, deploys with Docker against PostgreSQL, SQLite or MySQL, and can be locked to your organisation with GitHub OAuth org gating, OIDC or mTLS.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'auggie',
        slug: 'auggie',
        name: 'Auggie',
        vendor: 'Augment Code',
        binary: 'auggie',
        vendorDocs: 'https://augmentcode.com',
        // `docsUrl` in the released registry is the marketing homepage, which is
        // the exact defect setupLinkFor() exists to route around. Augment Code's
        // own install page documents the package Happier manages
        // (`npm install -g @augmentcode/auggie`), the Node floor, the supported
        // platforms (macOS, Windows WSL, Linux) and the shells, then `auggie
        // login`. Verified August 2026.
        vendorSetupGuide: 'https://docs.augmentcode.com/cli/setup-auggie/install-auggie-cli',
        happierDocsPath: '/agents/augment',
        installKind: 'happier-managed-package',
        managedSource: '@augmentcode/auggie',
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        h1: 'Auggie, on your phone and your desktop',
        standfirst:
            'Augment Code’s CLI, running on your own computer under your own Augment entitlement, with the conversation on every device you own.',
        lead: [
            'Auggie is the agent whose two names catch people out. The CLI is Auggie; the vendor is Augment Code; the Happier documentation page is filed at `/agents/augment` and is the same page. Underneath the naming it is an npm install of `@augmentcode/auggie`, run under whichever Augment entitlement that computer is signed in with. Augment Code’s own framing is that it puts agentic coding “in your terminal, on your server, or anywhere your code runs”, which is the half of the product Happier is here for.',
            'Indexing is the setting to know about. Auggie can index a repository, and Happier does not turn that on for you: it is a switch in the composer of a new Auggie session, so a repository you have not decided about is one it has not indexed. You decide it session by session rather than once for everything, which is the right shape for the case where one of your repositories is work code and another is not.',
            'Permissions are the other thing this integration does its own way, because Auggie wants them tool by tool. Happier expands a single choice into a `--permission` rule for every tool the CLI publishes — its editing and file tools, its process tools, web search and fetch, its task list, and its named sub-agents for reviewing code, building components, designing databases and writing tests. Read-only adds Auggie’s own ask mode and then denies the editing and process tools by name on top of it, rather than trusting one flag to cover both. Happier passes your configured MCP servers to Auggie when the session starts.',
        ],
        whatItDoes: [
            'Auggie is Augment Code’s command-line agent. `happier auggie` runs it against your repository from an npm-installed binary, with the account the CLI is already signed in with.',
            'What you get for putting Happier in front of it is portability and one place for the interruptions: the transcript on a phone, the diff on a tablet, and the permission requests from every agent you run collected in a single inbox instead of scattered across terminal windows.',
        ],
        faq: [
            {
                q: 'How is Auggie installed?',
                a: 'From the `@augmentcode/auggie` package. Happier prefers the `auggie` on your PATH and can install the package into its own directory under `~/.happier/` when there is not one.',
            },
            {
                q: 'Why does the Happier docs page say Augment?',
                a: 'Because the docs page is named after the vendor and the CLI is named after the agent. Same thing: `/agents/augment` in the Happier docs is the Auggie page.',
            },
            {
                q: 'Does Augment Code see anything extra because I use Happier?',
                a: 'No. The CLI makes the same calls to Augment it makes when you run it in a terminal yourself. Happier reads the process output on your computer and encrypts it before it goes to any device of yours.',
            },
            {
                q: 'Can I move a session to a different computer?',
                a: 'You can always read and answer a session from any device. Moving the live session onto a different computer is a per-agent capability, and the Happier docs page on session handoff is the accurate place to check which agents have it today.',
            },
            {
                q: 'Do I need an account with Happier?',
                a: 'You need a Happier account to sync sessions between devices, and that account can live on a server you run. The CLI, the apps and the server are all in one public repository.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'pi',
        slug: 'pi',
        name: 'Pi Coding Agent',
        vendor: 'Pi',
        binary: 'pi',
        vendorDocs: null,
        vendorSetupGuide: 'https://github.com/badlogic/pi-mono',
        happierDocsPath: '/agents/pi',
        installKind: 'happier-managed-package',
        managedSource: '@earendil-works/pi-coding-agent',
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'shell-bridge',
            connectedServices: ['openai-codex', 'openai', 'claude-subscription', 'anthropic'],
            terminalPromptInjection: false,
        },
        h1: 'Open-source app for the Pi Coding Agent',
        standfirst:
            'Pi brings its own keys and no model of its own. Happier brings the phone, the browser and the desktop app, and no server in the middle.',
        // Same anchor as Kilo for the experimental label — the app's backend
        // picker renders "Pi CLI (experimental)"
        // (remote-dev/apps/ui/sources/text/translations/en.ts:9820, used by
        // apps/ui/sources/agents/providers/pi/core.ts). Stated as a fact about
        // the provider rather than as a citation of our docs.
        lead: [
            'Pi ships no model, which turns out to be the interesting fact about running it here: every agent credential Happier holds is one Pi will take. Claude-subscription profiles, Anthropic keys, Codex logins and OpenAI keys all work, so the accounts you pooled because you use Claude Code can drive this too — chosen when the session starts rather than decided by whatever that computer was last logged into.',
            'The mechanism is worth a sentence because it explains what does and does not move. Before launch Happier writes the profile you picked into Pi’s own isolated credentials file, in the shape Pi expects: a subscription login becomes an OAuth credential, a setup token or an API key becomes a key. Pi then reads its own file and talks to the provider directly, with no request of yours routed through anything of ours. If several of your profiles fit, the app asks which one rather than picking for you.',
            'There is no sign-in button for this one, and that is Pi rather than an omission: it exposes no interactive login for Happier to drive, so its page under Settings → Agents reports the environment-backed credentials that computer already carries and stops there. Steering does work — a message sent into a turn that is already running is taken by the agent instead of waiting behind it — and when you start Pi from a terminal with its native sign-in, you can choose Pi’s own interface there: switch on “Use Pi’s native terminal” on the same page.',
        ],
        whatItDoes: [
            'Pi is a bring-your-own-key terminal coding agent: it does not ship a model, it drives whichever provider you have credentials for. `happier pi` runs it in your repository with the environment your shell already has.',
            'That fits the way Happier works, because Happier does not hold those keys either. The agent process reads them on your computer, talks to the provider directly, and the only thing that crosses the network is an encrypted transcript going to your own devices.',
            'So the shape of a Pi session is: your keys, your computer, your repository, and a phone in your pocket that can read the conversation and answer it. Nothing in that list is rented from us, and the relay in the middle is one you can run yourself if you would rather not use ours.',
            'Rewind to a recorded Pi prompt to continue the same session from that point. Your workspace files stay as they are.',
        ],
        faq: [
            {
                q: 'How do I install Pi?',
                a: 'From the `@earendil-works/pi-coding-agent` package. Happier will use a `pi` already on your PATH first and can otherwise install the package into `~/.happier/tools/providers/pi/`.',
            },
            {
                q: 'Where do my API keys live?',
                a: 'In your own environment on your own computer, which is where Pi reads them. Happier starts the process and does not copy, store or forward provider keys.',
            },
            {
                q: 'Is this the same as oh-my-pi?',
                a: 'No — different project, different binary. oh-my-pi ships as `omp` from its own repository, and Happier runs that one, too, as an agent of its own with `happier ohmypi`. This page is about `pi`.',
            },
            {
                q: 'Can I switch models mid-session?',
                a: 'Happier exposes the models the agent reports and asks it to switch rather than shipping a list of its own. Whether a change lands on the current turn or the next one is the agent’s behaviour, and the app tells you which it is before you commit to it.',
            },
            {
                q: 'Does it work on an iPad?',
                a: 'Yes — the iOS app runs on iPad, and cloud.happier.dev works in Safari if you would rather not install anything. Both are clients onto the session running on your computer.',
            },
        ],
    },
    {
        availability: 'shipped',
        id: 'grok',
        slug: 'grok',
        name: 'Grok Build',
        vendor: 'xAI',
        binary: 'grok',
        vendorDocs: 'https://x.ai',
        vendorSetupGuide: 'https://x.ai/cli',
        happierDocsPath: '/agents/grok',
        installKind: 'vendor-script',
        managedSource: null,
        runtime: {
            localControl: { kind: 'none' },
            toolsDelivery: 'native-mcp',
            connectedServices: [],
            terminalPromptInjection: false,
        },
        // Experimental is the product's own word here too: the backend picker
        // row is "Grok Build CLI (experimental)"
        // (remote-dev/apps/ui/sources/text/translations/en.ts:9819), and the
        // released manifest declares `tools: { delivery: 'native_mcp', support:
        // 'experimental' }` with `resume.vendorResume: 'experimental'` under a
        // `runtime_checked` policy (packages/agents/src/manifest.ts:479-492).
        // The four unsupported capabilities the copy names are the
        // `sessionCapabilities` / `handoff` blocks at :485-490.
        h1: 'Grok Build CLI from your phone or your desk',
        standfirst:
            'xAI’s coding CLI, running on your own computer with your own xAI account. Plan with it, branch a conversation or go back in it, and follow all of that from your phone.',
        lead: [
            'Grok Build can branch a conversation and go back in it, and it does both with functions of its own. Before Happier rewinds, it checks the exact prompt and asks Grok for a rewind point; if either is unclear, it stops rather than guess. The limits are specific rather than vague: Grok cannot hand its state to another computer, and it does not list its sessions over the protocol, so Happier reads the history on that computer instead. Happier launches `grok` in an update-safe Agent Client Protocol mode — the CLI’s auto-update is switched off for the session, so a release landing mid-conversation cannot change the program you are talking to — and hands it MCP servers natively.',
            'The quirk that looks alarming and is not: Grok gives Happier no reliable non-interactive way to check a cached login, so its page under Settings → Agents shows “Unknown” for it. That is a missing signal, not a verdict — the protocol handshake validates the account for every session independently, so a session that starts is a session that authenticated. There is also a second way in for a computer you cannot open a browser on: alongside the ordinary login, that page can run the device-code flow, which is the difference between signing in to a headless box and giving up on it. An `XAI_API_KEY` in the environment is honoured too, and Happier keeps the value out of session metadata and logs.',
            'Two more places the integration is deliberately literal. Models are only the ones the running session advertises: a reasoning-effort control appears for a model that says it has one, no fallback model id is invented when the CLI offers no inventory, and a switch the CLI rejects is reported as a rejection rather than shown as success. And Grok’s structured questions are drawn as questions — a prompt with no advertised choices takes free text, one with choices can still take an answer of your own, and commas and newlines survive the trip. Happier looks for the binary on your PATH and in `~/.grok/bin`, which is where xAI’s installer puts it.',
        ],
        whatItDoes: [
            'Grok Build is xAI’s coding CLI. `happier grok` runs the `grok` binary in your repository over the Agent Client Protocol, under whichever xAI credentials that computer already has.',
            'Change a compatible Grok Build session between Build, Plan, and Ask for the next prompt.',
            'These are the limits: Grok does not list its sessions over the protocol, sends no media of its own, and cannot hand its state to another computer. Forking, rewind and the rest follow the version of Grok Build you have installed. The Happier docs page linked below is the one to read before you plan a workflow around it.',
        ],
        faq: [
            {
                q: 'What does "experimental" mean here?',
                a: 'It is the word the app puts beside Grok Build: what Happier can do with it follows the version of Grok Build you have installed, and an older one may offer less. The Happier docs page for Grok Build lists the limits explicitly rather than leaving you to discover them.',
            },
            {
                q: 'Can Happier fork or rewind a Grok conversation?',
                a: 'Yes, both, with a current Grok Build. A fork uses Grok’s own fork function, so the new session keeps what the agent knew. Before a rewind, Happier checks the exact prompt you chose and the rewind point Grok offers; if one of them does not match, it stops and leaves your conversation as it is.',
            },
            {
                q: 'How do I install the CLI?',
                a: 'xAI distributes it with an install script, linked above. Happier looks for `grok` on your PATH, including `~/.grok/bin`, and will not execute a vendor install script unattended.',
            },
            {
                q: 'Which xAI account does it use?',
                a: 'Whichever one the `grok` CLI is signed in with on that computer, or the API key in that process’s environment. Happier does not hold xAI credentials and does not proxy the model call.',
            },
            {
                q: `Should I use this or one of the other ${NAMED_AGENTS.length - 1} agents?`,
                a: `Depends entirely on which model you want and what you already pay for. Happier runs all ${NAMED_AGENTS.length} from the same app, so trying Grok Build does not mean giving up the session list you already have.`,
            },
        ],
    },
];

/** Slug → record, for the route table and the page components. */
export const AGENTS_BY_SLUG: ReadonlyMap<string, AgentRecord> = new Map(
    AGENTS.map((agent) => [agent.slug, agent]),
);

/**
 * Per-agent <title> and meta description.
 *
 * Kept beside the records rather than generated from a template because a
 * template is exactly what a search engine reads as a doorway set: thirteen
 * titles differing by one noun. `routes.test.ts` asserts the titles fit and
 * that no two routes share one.
 *
 * There is no per-provider search-volume data behind these — the Semrush plan
 * this site had lost its MCP access, and inventing a number to justify a title
 * would be worse than having none. They are chosen by INTENT SHAPE instead, and
 * the shapes are deliberately mixed rather than templated:
 *
 *   "open-source app for X"   claude-code, opencode, qwen, pi
 *   "X on/from my phone"      codex, kimi, auggie, kilo, grok
 *   "run X from …"            cursor, kiro
 *   "X on every device"       github-copilot
 */
export const AGENT_META: Record<string, { title: string; description: string }> = {
    'claude-code': {
        title: 'Open-source app for Claude Code — Happier',
        description:
            'Run Claude Code on your own computer and drive it from your phone, browser or desktop. Open-source, end-to-end encrypted, self-hostable.',
    },
    codex: {
        title: 'Codex CLI on your phone — open-source Happier',
        description:
            'The openai/codex CLI runs on your computer under your own ChatGPT subscription or API key. Read, approve and steer it from any device. Free, open-source.',
    },
    opencode: {
        title: 'Open-source app for OpenCode — phone and desktop',
        description:
            'OpenCode runs on hardware you control, with your own opencode auth credentials. Happier adds phone, browser and desktop clients over a self-hostable relay.',
    },
    cursor: {
        title: 'Run Cursor Agent CLI from your phone — Happier',
        description:
            'The headless cursor-agent binary on your own computer or server, with the conversation, diffs and approvals on your phone. Open-source app.',
    },
    'github-copilot': {
        title: 'GitHub Copilot CLI from your phone — Happier',
        description:
            'Run the Copilot command-line agent on your computer or build box and drive it from anywhere. Independent open-source client, not a GitHub product.',
    },
    qwen: {
        title: 'Open-source app for Qwen Code — Happier',
        description:
            'Qwen Code runs on your own computer with your own account. Happier puts the session on your phone, browser and desktop over an encrypted relay you can run.',
    },
    kimi: {
        title: 'Kimi CLI from your phone, browser or desktop',
        description:
            'Moonshot’s terminal coding agent stays on your computer while you read and steer it from anywhere. Free, open-source app, end-to-end encrypted.',
    },
    kilo: {
        title: 'Kilo CLI on your phone, laptop and browser',
        description:
            `One open-source app for Kilo CLI and ${NAMED_AGENTS.length - 1} other command-line coding agents, on your own computers with your own accounts. The app is free.`,
    },
    kiro: {
        title: 'Run Kiro CLI from anywhere — Happier',
        description:
            'AWS’s agentic CLI on your own computer or EC2 box, under your own AWS identity, with the session readable from a phone. Open-source, self-hostable relay.',
    },
    auggie: {
        title: 'Auggie on your phone and desktop — Happier',
        description:
            'Augment Code’s CLI runs on your own computer under your own entitlement. Happier collects its transcript and approvals alongside your other agents.',
    },
    pi: {
        title: 'Open-source app for the Pi Coding Agent',
        description:
            'Pi brings your own API keys; Happier brings the phone, browser and desktop clients. Neither holds your keys on a server. Open-source app, self-hostable.',
    },
    grok: {
        title: 'Grok Build CLI from your phone — Happier',
        description:
            'xAI’s coding CLI on your own computer, driven from any device. Plan, fork and rewind a Grok session from your phone, with your own xAI account.',
    },
};
