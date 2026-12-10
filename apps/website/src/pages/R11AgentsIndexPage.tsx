import { AGENTS } from '../data/agents';
import { InstallCommand } from '../components/InstallCommand';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { AGENT_ROSTER, CUSTOM_ACP_AGENT, NAMED_AGENTS, REVIEW_ENGINES, type RosterAgent } from '../r11/agentRoster';

// The wall: every bundled coding Agent, the review engines, then the Custom ACP slot (agentRoster.ts owns the list).
const FEATURED_WALL = [...NAMED_AGENTS, ...REVIEW_ENGINES, CUSTOM_ACP_AGENT].map((agent) => ({ mark: agent.mark, label: agent.name }));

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
    const experimental = agent.experimental ? ['Experimental'] : [];
    if (!record) {
        const card = agent.card!;
        return {
            id: agent.id, name: agent.name, vendor: card.vendor, command: card.command, mark: agent.mark,
            href: '/features/agents', standfirst: card.standfirst, tags: [...card.tags], chips: [...card.chips, ...experimental],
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
            ...experimental,
        ],
    };
}

const DIRECTORY_AGENTS: DirectoryAgent[] = [...AGENT_ROSTER, ...REVIEW_ENGINES].map(directoryCard);
const CODING_AGENT_COUNT = NAMED_AGENTS.length;

export function R11AgentsIndexPage() {
    return (
        <R11Layout activeSlug="agents" mood="warm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    {CODING_AGENT_COUNT} built-in coding agents in 0.3 · plus any ACP CLI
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
                </header>

                <section className="ed-sec ed-sec--eco ed-sec--wall" aria-label="Supported coding agents">
                    <div className="wrap">
                        <div className="ed-eco ed-eco--wall" data-quiet="">
                            <p className="ed-eco__label">Works with the coding agents you already run</p>
                            <ul className="ed-eco__wall">
                                {FEATURED_WALL.map((item) => (
                                    <li key={item.label} className="ed-eco__fig">
                                        <canvas data-mark={item.mark} data-size={44} aria-hidden="true" />
                                        <span>{item.label}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--benefits" aria-label="What every agent gets inside Happier">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ONE WORKSPACE, ZERO LOCK-IN</p>
                            <h2>What every agent gains the moment it runs in Happier.</h2>
                        </div>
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
                            <p className="ed-eyebrow">AGENT DIRECTORY</p>
                            <h2 id="agents-dir-h">Every coding agent Happier 0.3 runs.</h2>
                            <p className="ed-lede">
                                Pick any agent below for exact launch flags, sign-in flow, terminal handoff, account
                                pooling and tool delivery, plus built-in review engines and any custom ACP CLI.
                            </p>
                        </div>

                        <div
                            style={{
                                display: 'inline-flex',
                                flexWrap: 'wrap',
                                gap: 6,
                                padding: 5,
                                borderRadius: 12,
                                background: 'var(--fill)',
                                border: '1px solid var(--line)',
                                marginBottom: 28,
                            }}
                            role="group"
                            aria-label="Filter agents"
                        >
                            {[
                                ['all', `All (${DIRECTORY_AGENTS.length})`],
                                ['tui', 'Terminal TUI handoff'],
                                ['pool', 'Connected account pool'],
                                ['mcp', 'Native MCP'],
                            ].map(([key, label]) => (
                                <button
                                    key={key}
                                    type="button"
                                    className="ag-filter-btn"
                                    data-agent-filter={key}
                                    aria-pressed={key === 'all'}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        <style
                            dangerouslySetInnerHTML={{
                                __html: `
                          .ag-filter-btn { padding: 8px 14px; border-radius: 8px; font-size: 13.5px; font-weight: 500; color: var(--fg-2); background: transparent; border: 0; cursor: pointer; transition: background-color .15s, color .15s; }
                          .ag-filter-btn:hover { color: var(--fg); }
                          .ag-filter-btn[aria-pressed="true"] { background: var(--btn) !important; color: var(--on-btn) !important; }
                          .ag-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 16px; }
                          .ag-card { display: flex; flex-direction: column; gap: 12px; padding: 22px; border-radius: var(--r-3);
                            background: var(--sheet); border: 1px solid var(--sheet-edge); transition: border-color .2s, transform .2s var(--ease-out); }
                          .ag-card[hidden] { display: none; }
                          .ag-card { scroll-margin-top: 96px; }
                          .ag-card:target { border-color: var(--line-2); box-shadow: 0 0 0 1px var(--line-2); }
                          .ag-card:hover { border-color: var(--line-2); transform: translateY(-2px); }
                          .ag-card__top { display: flex; align-items: center; gap: 12px; }
                          .ag-card__top canvas { width: 32px; height: 32px; flex: none; }
                          .ag-card__top h3 { margin: 0; font: 500 18px/1.2 var(--display); color: var(--fg); }
                          .ag-card__meta { font: 400 12px/1.2 var(--mono); color: var(--fg-3); margin-top: 2px; }
                          .ag-card__p { margin: 0; font-size: 14.5px; line-height: 1.55; color: var(--fg-2); flex: 1; }
                          .ag-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
                          .ag-chip { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 999px;
                            font: 500 11.5px/1 var(--sans); color: var(--fg-2); background: var(--fill); border: 1px solid var(--line); }
                          /* Phones: a compact logo-and-name grid of about one screen; each tile opens its agent page.
                             The vendor, standfirst and chips wait on that page. Desktop keeps the cards. */
                          @media (max-width: 720px) {
                            .ag-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
                            .ag-card { gap: 0; padding: 12px 6px 10px; border-radius: var(--r-2); text-align: center; }
                            .ag-card:hover { transform: none; }
                            .ag-card__top { flex-direction: column; gap: 7px; }
                            .ag-card__top h3 { font: 500 13px/1.25 var(--sans); overflow-wrap: anywhere; }
                            .ag-card__meta, .ag-card__p, .ag-chips { display: none; }
                          }
                        `,
                            }}
                        />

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

                <section className="ed-sec" style={{ paddingBottom: 96 }} aria-label="Install Happier">
                    <div className="wrap" style={{ textAlign: 'center' }}>
                        <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 16 }}>
                            One install, every coding agent on your machine.
                        </h2>
                        <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 28px', fontSize: 17 }}>
                            Install the CLI on your computer, pick any agent you have signed in, and follow the session
                            from desktop, browser, or phone.
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 20 }}>
                            <Island name="install-command" component={InstallCommand} />
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
