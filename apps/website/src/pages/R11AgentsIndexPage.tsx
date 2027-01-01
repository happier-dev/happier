import { AGENTS } from '../data/agents';
import { R11GetHappier } from '../r11/components/R11GetHappier';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { AGENT_ROSTER, NAMED_AGENTS, REVIEW_ENGINES, type RosterAgent } from '../r11/agentRoster';
import * as bag from '../r11/scenes/agent-class/bag.js';
import forwardHTML from '../r11/scenes/agent-class/forward.js';
import * as line from '../r11/scenes/agent-class/line.js';

type DirectoryAgent = {
    id: string;
    name: string;
    vendor: string;
    command: string;
    mark: string;
    href: string;
    standfirst: string;
    tags: string[];
    chips: string[];
};

const PAGE_RECORDS = new Map(AGENTS.map((agent) => [agent.slug, agent]));

/** An Agent with a detail page takes its card from that page's record; the rest carry their card in the roster. */
function directoryCard(agent: RosterAgent): DirectoryAgent {
    const record = agent.page ? PAGE_RECORDS.get(agent.page) : undefined;
    if (!record) {
        const card = agent.card!;
        return {
            id: agent.id, name: agent.name, vendor: card.vendor, command: card.command, mark: agent.mark,
            href: '/features/agents', standfirst: card.standfirst, tags: [...card.tags], chips: [...card.chips],
        };
    }
    const hasTui = record.runtime.localControl.kind !== 'none';
    const hasPool = record.runtime.connectedServices.length > 0;
    const isMcp = record.runtime.toolsDelivery === 'native-mcp';
    return {
        id: agent.id,
        name: record.name,
        vendor: record.vendor,
        command: `happier ${record.id}`,
        mark: agent.mark,
        href: `/agents/${record.slug}`,
        standfirst: record.standfirst,
        tags: [hasTui ? 'tui' : '', hasPool ? 'pool' : '', isMcp ? 'mcp' : ''].filter(Boolean),
        chips: [
            ...(hasTui ? ['TUI handoff'] : []),
            ...(hasPool ? ['Account pool'] : []),
            isMcp ? 'Native MCP' : 'CLI tool bridge',
        ],
    };
}

const DIRECTORY_AGENTS: DirectoryAgent[] = [...AGENT_ROSTER, ...REVIEW_ENGINES].map(directoryCard);
const CODING_AGENT_COUNT = NAMED_AGENTS.length;

/** The directory's filters: [key, what is called out to the row of agents, the button]. */
const ASKS = [
    ['all', 'Is everybody here? One step forward!', `Everybody (${DIRECTORY_AGENTS.length})`],
    ['tui', 'Who has a terminal of their own? Step forward!', 'Terminal TUI handoff'],
    ['pool', 'Who can share a pool of accounts? Step forward!', 'Connected account pool'],
    ['mcp', 'Who takes MCP tools straight from Happier? Step forward!', 'Native MCP'],
];

export function R11AgentsIndexPage() {
    return (
        <R11Layout activeSlug="agents" mood="warm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/shared/scenes.css" />
            <link rel="stylesheet" href="/r11/styles/shared/agent-class.css" />
            <div className="ed ed--scenes ed--agent-class" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    {CODING_AGENT_COUNT} built-in coding agents in 0.3 · 40+ with the ACP Registry
                                </span>
                            </p>
                            <h1>Every coding agent you use, in one workspace.</h1>
                            <p className="ed-hero__lede">
                                Run Claude Code, Codex, OpenCode, Cursor, Antigravity, and every CLI agent on your own
                                computers, servers and sandboxes, using the subscriptions and API keys you already pay
                                for.
                            </p>
                            <div className="ed-acts">
                                <button type="button" className="btn btn--solid" data-open-waitlist="agents-dir-hero">
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href="/features/agents">
                                    <span>How multi-agent sessions work</span> Agents &amp; subagents →
                                </a>
                            </div>
                        </div>
                    </div>
                    <div className="ed-hero__scene" data-scene="line" dangerouslySetInnerHTML={{ __html: line.html }} />
                </header>

                <section className="ed-sec ed-sec--benefits" aria-label="What every agent gets inside Happier">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <h2>What every agent gains the moment it runs in Happier.</h2>
                            <p className="ed-lede">The same nine things for all of them, whoever made them. One workspace, zero lock-in.</p>
                        </div>
                    </div>
                    <div className="ed-edge" data-scene="bag" dangerouslySetInnerHTML={{ __html: bag.html }} />
                    <div className="wrap">
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as React.CSSProperties} data-quiet="">
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/agents">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="subagents" data-size={22} aria-hidden="true" />
                                        <h3>Switch mid-thread &amp; spawn subagents</h3>
                                    </div>
                                    <p>
                                        Start in Claude Code, hand off to Codex or Antigravity, and keep the same
                                        session, transcript, and permission rules.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/boards">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="apps" data-size={22} aria-hidden="true" />
                                        <h3>Boards, widgets &amp; custom pages</h3>
                                    </div>
                                    <p>
                                        Track sessions across every agent on Kanban or freeform boards, and let agents
                                        drop live charts and interactive widgets into your workspace.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/usage-limits">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="gauge" data-size={22} aria-hidden="true" />
                                        <h3>Never stopped by a usage limit</h3>
                                    </div>
                                    <p>
                                        Sessions move to a fresh account in your pool before a limit hits and pick up
                                        again on their own after a reset, end-to-end encrypted by default.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/plugins#code-mode">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="cube" data-size={22} aria-hidden="true" />
                                        <h3>Code Mode in every agent</h3>
                                    </div>
                                    <p>
                                        Your agent writes one short script across your MCP servers and Actions instead of many round trips, and gets back only the answer.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/plugins">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="apps" data-size={22} aria-hidden="true" />
                                        <h3>Your tools, set up once</h3>
                                    </div>
                                    <p>
                                        MCP servers, skills and prompts follow your account to every agent on every machine.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/machines">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="machines" data-size={22} aria-hidden="true" />
                                        <h3>Run it anywhere, move it anytime</h3>
                                    </div>
                                    <p>
                                        Your laptop, a sandbox or a cloud machine, and hand a running session to another machine without losing it.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/reviews">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="review" data-size={22} aria-hidden="true" />
                                        <h3>A second opinion from another agent</h3>
                                    </div>
                                    <p>Ask Codex to review what Claude Code wrote, add a review engine or a teammate, and send the fixes you approve back.</p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/workflows">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="workflow" data-size={22} aria-hidden="true" />
                                        <h3>Multi-agent workflows for every agent</h3>
                                    </div>
                                    <p>Approve the stages once, then subagents on any engine, reviews and parallel lanes work live in your session.</p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/mobile">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="phone" data-size={22} aria-hidden="true" />
                                        <h3>Answer it from your phone</h3>
                                    </div>
                                    <p>Approvals, questions and replies from iPhone, iPad, Android or the web, while the agent keeps running on your machine.</p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="directory" aria-labelledby="agents-dir-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <h2 id="agents-dir-h">Every coding agent Happier 0.3 runs.</h2>
                            <p className="ed-lede">
                                {CODING_AGENT_COUNT} coding agents you may already use, {REVIEW_ENGINES.length} review engines, and a place for
                                any other ACP CLI. Dozens more, such as goose, Amp, Cline and Mistral Vibe, are one press away in the public ACP Registry. Pick any agent below for exact launch flags, sign-in flow, terminal handoff, account
                                pooling and tool delivery.
                            </p>
                        </div>

                    </div>
                    <div className="ed-edge" data-scene="forward">
                        <script type="application/json" data-asks="" dangerouslySetInnerHTML={{ __html: JSON.stringify(Object.fromEntries(ASKS.map(([key, call]) => [key, call]))) }} />
                        <div dangerouslySetInnerHTML={{ __html: forwardHTML(DIRECTORY_AGENTS, ASKS) }} />
                    </div>
                    <div className="wrap">
                        <div className="ag-grid">
                            {DIRECTORY_AGENTS.map((agent) => (
                                <a
                                    key={agent.id}
                                    id={`agent-${agent.id}`}
                                    href={agent.href}
                                    className="ag-card"
                                    data-agent-card=""
                                    data-agent-tags={agent.tags.join(' ')}
                                >
                                    <div className="ag-card__top">
                                        <canvas data-mark={agent.mark} data-size={32} aria-hidden="true" />
                                        <div>
                                            <h3>{agent.name}</h3>
                                            <div className="ag-card__meta">
                                                {agent.vendor} · {agent.command}
                                            </div>
                                        </div>
                                    </div>
                                    <p className="ag-card__p">{agent.standfirst}</p>
                                    <div className="ag-chips">
                                        {agent.chips.map((chip) => (
                                            <span key={chip} className="ag-chip">
                                                {chip}
                                            </span>
                                        ))}
                                    </div>
                                </a>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="ed-sec" style={{ paddingBottom: 96 }} aria-label="Get Happier">
                    <div className="wrap" style={{ textAlign: 'center' }}>
                        <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 16 }}>
                            One app, every coding agent on your computer.
                        </h2>
                        <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 28px', fontSize: 17 }}>
                            Connect your computer, pick any agent you have signed in, and follow the session from desktop,
                            browser or phone.
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 20 }}>
                            <R11GetHappier waitlist="agents" />
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
