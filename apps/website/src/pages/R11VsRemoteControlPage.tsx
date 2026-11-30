import type { CSSProperties, ReactNode } from 'react';
import { InstallCommand } from '../components/InstallCommand';
import { NAMED_AGENTS } from '../r11/agentRoster';
import { COMPARISON_ROWS, RC_SCOPE_LIMIT, RC_SECTION, RC_STRENGTHS } from '../data/comparison';
import { PAGE_PROSE } from '../data/pageProse';
import { rich } from '../i18n/rich';
import { Island } from '../islands';
import { AgentSwitchIsland } from '../r11/components/AgentSwitchIsland';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11Layout } from '../r11/components/R11Layout';

function Ticks({ text }: { text: string }) {
    const parts = text.split('`');
    return (
        <>
            {parts.map((part, index) =>
                index % 2 === 1 ? (
                    <code
                        key={index}
                        className="mono"
                        style={{
                            fontSize: '0.9em',
                            padding: '1px 5px',
                            borderRadius: 5,
                            background: 'var(--fill-2)',
                            color: 'var(--fg)',
                        }}
                    >
                        {part}
                    </code>
                ) : (
                    part
                ),
            )}
        </>
    );
}

const ARGUMENT_META: Record<string, { icon: string; href: string }> = {
    oneApp: { icon: 'sessions', href: '/features/agents' },
    mixAndMatch: { icon: 'subagents', href: '/features/agents' },
    accounts: { icon: 'gauge', href: '/features/usage-limits' },
    terminal: { icon: 'terminal', href: '/features/terminal' },
    machines: { icon: 'machines', href: '/features/machines' },
    reviewComments: { icon: 'review', href: '/features/reviews' },
};

const FAQ_ITEMS = [
    {
        q: 'Can I keep using Claude Code with an API key or custom LLM gateway?',
        a: 'Yes. Anthropic’s documentation states that Remote Control does not support API keys, `setup-token` tokens, or custom `ANTHROPIC_BASE_URL` gateways. Happier treats API keys and backend profiles as first-class paths, so you can route Claude Code through your own gateway and still drive the session from desktop, web, or phone.',
    },
    {
        q: 'Where does my session transcript live?',
        a: 'Per Anthropic’s documentation, Remote Control stores the session transcript on Anthropic servers while connected and cannot be enabled under Zero Data Retention rules. Happier accounts are end-to-end encrypted by default so the sync server holds ciphertext it cannot read, and you can self-host the relay or create a 0.3 Personal Home on hardware you control with `happier home create`.',
    },
    {
        q: 'Does Happier replace Claude Code or proxy my model calls?',
        a: 'Neither. Happier starts your local `claude` binary on your own computer under your own subscription or API key. Model calls go directly from Claude Code to Anthropic or your configured endpoint; Happier only carries the encrypted session state between your machines and devices.',
    },
    {
        q: 'Can I switch between the terminal TUI and the Happier app mid-session?',
        a: 'Yes. Start a session in the app from your phone and run `happier attach` on that computer to enter Claude Code’s real TUI with the history already there, or start in the terminal with `happier claude` and continue from the app on the same session.',
    },
    {
        q: 'What does Happier cost?',
        a: 'Happier is free and MIT-licensed. You bring your own Claude subscription, API keys, and hardware. Claude Code Remote Control is included with Claude Pro, Max, Team, and Enterprise plans as a research preview.',
    },
] as const;

export function R11VsRemoteControlPage() {
    const cmd = 'happier claude';
    const disableCases = RC_SECTION.cases.filter((item) => item.id !== 'otherAgents');

    return (
        <R11Layout activeSlug="vs-claude" mood="warm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {/* The agent-switch demo in the one-client section uses the Agents page's .sw styles. */}
            <link rel="stylesheet" href="/r11/styles/features/agents.css" />
            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--split">
                    <div className="wrap">
                        <div className="ed-hero__words" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-mark="claude" data-size={24} aria-hidden="true" />
                                <a href="/agents/claude-code">Claude Code</a>
                                <span aria-hidden="true">/</span>
                                <b>{PAGE_PROSE.vsRemoteControlPage.p8}</b>
                            </p>
                            <div className="ed-hero__split">
                                <h1 style={{ maxWidth: '18ch' }}>{PAGE_PROSE.vsRemoteControlPage.p9}</h1>
                                <div>
                                    <p className="ed-hero__lede">{PAGE_PROSE.vsRemoteControlPage.p10}</p>
                                    <div className="ed-acts">
                                        <div className="cmd cmd--primary">
                                            <b>$</b>
                                            <span>{cmd}</span>
                                            <button type="button" data-copy={cmd} aria-label={`Copy ${cmd}`}>
                                                <span className="label">Copy</span>
                                            </button>
                                        </div>
                                        <a href="/agents/claude-code" className="btn btn--ghost">
                                            Claude Code guide →
                                        </a>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div
                            data-section="rc-concession"
                            data-quiet=""
                            style={{
                                marginTop: 'clamp(40px, 5vw, 64px)',
                                padding: 'clamp(24px, 3vw, 40px)',
                                background: 'var(--sheet)',
                                border: '1px solid var(--sheet-edge)',
                                borderRadius: 'var(--r-4)',
                                display: 'grid',
                                gap: 16,
                            }}
                        >
                            <p className="ed-eyebrow">THE SHORT VERSION</p>
                            <p style={{ maxWidth: '72ch', fontSize: 17, lineHeight: 1.65, color: 'var(--fg)' }}>
                                {RC_SECTION.concession}
                            </p>
                            <p style={{ maxWidth: '72ch', fontSize: 16.5, lineHeight: 1.65, color: 'var(--fg-2)' }}>
                                {RC_SECTION.turn}
                            </p>
                        </div>
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" aria-label="Where Happier adds to Claude Code">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">BEYOND A SINGLE-VENDOR REMOTE</p>
                            <h2>Built for multi-agent workflows on your own machines.</h2>
                        </div>
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as CSSProperties} data-quiet="">
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/agents">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="subagents" data-size={22} aria-hidden="true" />
                                        <h3>{NAMED_AGENTS.length} agents, one inbox</h3>
                                    </div>
                                    <p>
                                        Switch mid-thread between Claude Code, Codex, OpenCode, and {NAMED_AGENTS.length - 3} more CLIs, or delegate subagent runs across providers from one approval inbox.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/security">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="lock" data-size={22} aria-hidden="true" />
                                        <h3>End-to-end encryption &amp; self-hosting</h3>
                                    </div>
                                    <p>
                                        End-to-end encrypted transcripts by default, persistent background daemon across your machines, and a relay or Personal Home you can run on hardware you own.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/boards">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="apps" data-size={22} aria-hidden="true" />
                                        <h3>Desktop notch, boards, reviews &amp; workflows</h3>
                                    </div>
                                    <p>
                                        Approve from the macOS desktop notch or mobile app, track sessions on Kanban boards, leave cross-agent inline diff comments, and run repeatable workflows.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" data-section="rc-table" aria-labelledby="rc-table-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">SETUP REFERENCE</p>
                            <h2 id="rc-table-h">{rich(PAGE_PROSE.vsRemoteControlPage.p13)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.vsRemoteControlPage.p3)}</p>
                        </div>
                        <div
                            style={{
                                overflowX: 'auto',
                                background: 'var(--sheet)',
                                border: '1px solid var(--sheet-edge)',
                                borderRadius: 'var(--r-4)',
                            }}
                        >
                            <table
                                style={{
                                    width: '100%',
                                    minWidth: 640,
                                    borderCollapse: 'collapse',
                                    textAlign: 'left',
                                    fontSize: 15,
                                    lineHeight: 1.5,
                                }}
                            >
                                <caption
                                    style={{
                                        padding: '18px 24px 12px',
                                        textAlign: 'left',
                                        fontSize: 13.5,
                                        color: 'var(--fg-3)',
                                    }}
                                >
                                    {rich(PAGE_PROSE.vsRemoteControlPage.p14)}
                                </caption>
                                <thead>
                                    <tr style={{ borderTop: '1px solid var(--line)' }}>
                                        <th
                                            scope="col"
                                            style={{
                                                padding: '14px 24px',
                                                fontWeight: 500,
                                                color: 'var(--fg)',
                                                width: '30%',
                                            }}
                                        >
                                            {rich(PAGE_PROSE.vsRemoteControlPage.p15)}
                                        </th>
                                        <th
                                            scope="col"
                                            style={{
                                                padding: '14px 24px',
                                                fontWeight: 500,
                                                color: 'var(--fg-2)',
                                                width: '35%',
                                            }}
                                        >
                                            {rich(PAGE_PROSE.vsRemoteControlPage.p16)}
                                        </th>
                                        <th
                                            scope="col"
                                            style={{
                                                padding: '14px 24px',
                                                fontWeight: 500,
                                                color: 'var(--sun-ink)',
                                                width: '35%',
                                            }}
                                        >
                                            {rich(PAGE_PROSE.vsRemoteControlPage.p17)}
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {COMPARISON_ROWS.map((row) => (
                                        <tr key={row.id} style={{ borderTop: '1px solid var(--line)' }}>
                                            <th
                                                scope="row"
                                                style={{
                                                    padding: '16px 24px',
                                                    fontWeight: 500,
                                                    color: 'var(--fg)',
                                                    verticalAlign: 'top',
                                                }}
                                            >
                                                {row.capability}
                                            </th>
                                            <td
                                                style={{
                                                    padding: '16px 24px',
                                                    color: 'var(--fg-2)',
                                                    verticalAlign: 'top',
                                                }}
                                            >
                                                <Ticks text={row.rc} />
                                            </td>
                                            <td
                                                style={{
                                                    padding: '16px 24px',
                                                    color: 'var(--fg)',
                                                    verticalAlign: 'top',
                                                }}
                                            >
                                                <Ticks text={row.happier} />
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" data-section="rc-strengths" aria-labelledby="rc-strengths-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ON THE RECORD</p>
                            <h2 id="rc-strengths-h">{rich(PAGE_PROSE.vsRemoteControlPage.p11)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.vsRemoteControlPage.p0)}</p>
                        </div>
                        <dl
                            style={{
                                margin: 0,
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                                gap: '32px 44px',
                                borderTop: '1px solid var(--line)',
                                paddingTop: 28,
                            }}
                        >
                            {RC_STRENGTHS.map((item) => (
                                <div key={item.id}>
                                    <dt
                                        style={{
                                            fontFamily: 'var(--display)',
                                            fontSize: 20,
                                            lineHeight: 1.22,
                                            letterSpacing: '-0.02em',
                                            color: 'var(--fg)',
                                        }}
                                    >
                                        {item.title}
                                    </dt>
                                    <dd
                                        style={{
                                            margin: '10px 0 0',
                                            fontSize: 15.5,
                                            lineHeight: 1.6,
                                            color: 'var(--fg-2)',
                                        }}
                                    >
                                        <Ticks text={item.body} />
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                </section>

                <section className="ed-sec" data-section="vs-remote-control" aria-labelledby="rc-conditions-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">DOCUMENTED CONDITIONS</p>
                            <h2 id="rc-conditions-h">{rich(PAGE_PROSE.vsRemoteControlPage.p12)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.vsRemoteControlPage.p1)}</p>
                        </div>
                        <ol
                            style={{
                                listStyle: 'none',
                                margin: 0,
                                padding: 0,
                                display: 'grid',
                                gridTemplateColumns: 'minmax(0, 1fr)',
                                gap: 20,
                                overflowWrap: 'anywhere',
                            }}
                        >
                            {disableCases.map((item, index) => (
                                <li
                                    key={item.id}
                                    className="ed-glass"
                                    style={{
                                        padding: 'clamp(22px, 2.6vw, 32px)',
                                        borderRadius: 'var(--r-4)',
                                        display: 'grid',
                                        gridTemplateColumns: 'minmax(0, 1fr)',
                                        gap: 12,
                                    }}
                                >
                                    <h3
                                        style={{
                                            fontSize: 'clamp(20px, 1.8vw, 24px)',
                                            lineHeight: 1.2,
                                            letterSpacing: '-0.024em',
                                        }}
                                    >
                                        <span className="mono" style={{ color: 'var(--sun-ink)', marginRight: 10, fontSize: '0.82em' }}>
                                            0{index + 1}
                                        </span>
                                        {item.when}
                                    </h3>
                                    <p style={{ maxWidth: '72ch', fontSize: 15.5, lineHeight: 1.62, color: 'var(--fg-2)' }}>
                                        <Ticks text={item.rc} />
                                    </p>
                                    <p
                                        style={{
                                            maxWidth: '72ch',
                                            fontSize: 15.5,
                                            lineHeight: 1.62,
                                            color: 'var(--fg)',
                                            borderLeft: '2px solid var(--sun-ink)',
                                            paddingLeft: 16,
                                            marginTop: 2,
                                        }}
                                    >
                                        <Ticks text={item.happier} />
                                    </p>
                                </li>
                            ))}
                        </ol>

                        <div
                            data-section="rc-scope"
                            style={{
                                marginTop: 'clamp(44px, 5vw, 68px)',
                                paddingTop: 28,
                                borderTop: '1px solid var(--line)',
                                display: 'grid',
                                gap: 14,
                                maxWidth: '72ch',
                            }}
                        >
                            <p className="ed-eyebrow">PRODUCT SCOPE</p>
                            <h3
                                style={{
                                    fontSize: 'clamp(24px, 2.4vw, 32px)',
                                    lineHeight: 1.12,
                                    letterSpacing: '-0.03em',
                                }}
                            >
                                {RC_SCOPE_LIMIT.heading}
                            </h3>
                            <p style={{ fontSize: 16.5, lineHeight: 1.65, color: 'var(--fg)' }}>{RC_SCOPE_LIMIT.body}</p>
                            <p style={{ fontSize: 15.5, lineHeight: 1.62, color: 'var(--fg-2)' }}>
                                {rich(PAGE_PROSE.vsRemoteControlPage.p2)}
                            </p>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--gets" data-section="rc-difference" aria-labelledby="rc-diff-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ONE CLIENT FOR EVERY AGENT</p>
                            <h2 id="rc-diff-h">
                                {rich(PAGE_PROSE.vsRemoteControlPage.p18, undefined, { length: NAMED_AGENTS.length })}
                            </h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.vsRemoteControlPage.p4)}</p>
                        </div>
                        {/* One thread carried from Claude Code to Codex and back: the case this section makes, shown instead of told. */}
                        <div style={{ marginBottom: 40 }}>
                            <Island name="agent-switch" component={AgentSwitchIsland} />
                        </div>
                        <ol className="ed-gets__list" data-quiet="">
                            {RC_SECTION.arguments.map((item) => {
                                const meta = ARGUMENT_META[item.id] || { icon: 'agent', href: '/features/agents' };
                                return (
                                    <li key={item.id}>
                                        <a className="ed-gets__row" href={meta.href}>
                                            <canvas data-dot-icon={meta.icon} data-size={36} aria-hidden="true" />
                                            <b>
                                                {item.title}
                                                <i className="ed-gets__jump" aria-hidden="true">→</i>
                                            </b>
                                            <span>
                                                <Ticks text={item.body} />
                                            </span>
                                        </a>
                                    </li>
                                );
                            })}
                        </ol>
                        <div style={{ marginTop: 32, maxWidth: '72ch', display: 'grid', gap: 14, fontSize: 16, lineHeight: 1.65, color: 'var(--fg-2)' }}>
                            <p>
                                {rich(PAGE_PROSE.vsRemoteControlPage.p5, {
                                    1: (c: ReactNode) => (
                                        <code
                                            className="mono"
                                            style={{
                                                fontSize: '0.9em',
                                                padding: '1px 5px',
                                                borderRadius: 5,
                                                background: 'var(--fill-2)',
                                                color: 'var(--fg)',
                                            }}
                                        >
                                            {c}
                                        </code>
                                    ),
                                })}
                            </p>
                            <p>
                                {rich(
                                    PAGE_PROSE.vsRemoteControlPage.p6,
                                    {
                                        1: (c: ReactNode) => (
                                            <a href="/agents" className="ed-quiet" style={{ color: 'var(--sun-ink)' }}>
                                                {c} →
                                            </a>
                                        ),
                                    },
                                    { length: NAMED_AGENTS.length },
                                )}
                            </p>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="rc-faq-h">
                    <div className="wrap ed-faq">
                        <div className="ed-faq__head" data-quiet="">
                            <p className="ed-eyebrow">FAQ</p>
                            <h2 id="rc-faq-h">Questions about Claude Code in Happier</h2>
                        </div>
                        <div className="ed-faq__list">
                            {FAQ_ITEMS.map((item) => (
                                <details key={item.q} className="ed-qa">
                                    <summary>
                                        <span>{item.q}</span>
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
                                    </summary>
                                    <div className="ed-qa__a">
                                        <p>
                                            <Ticks text={item.a} />
                                        </p>
                                    </div>
                                </details>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="ed-sec" data-section="rc-cta" style={{ paddingBottom: 88 }} aria-labelledby="rc-cta-h">
                    <div className="wrap">
                        <div style={{ textAlign: 'center', marginBottom: 44, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', justifyItems: 'center', gap: 16 }}>
                            <p className="ed-eyebrow">{PAGE_PROSE.vsRemoteControlPage.p19.toUpperCase()}</p>
                            <h2 id="rc-cta-h" style={{ fontSize: 'var(--fs-stop)', maxWidth: '24ch' }}>
                                Run Claude Code from anywhere.
                            </h2>
                            <p style={{ maxWidth: '56ch', fontSize: 16, lineHeight: 1.6, color: 'var(--fg-2)' }}>
                                {rich(PAGE_PROSE.vsRemoteControlPage.p7)}
                            </p>
                            <div data-cta-location="call-to-action" style={{ marginTop: 6, width: '100%', minWidth: 0, display: 'flex', justifyContent: 'center' }}>
                                <Island name="install-command" component={InstallCommand} />
                            </div>
                            <p style={{ maxWidth: '58ch', fontSize: 15, lineHeight: 1.6, color: 'var(--fg-2)' }}>
                                Then <code className="mono">happier claude</code> in a repository, or{' '}
                                <code className="mono">happier codex</code>, or any of the other{' '}
                                agent subcommands. The conditions above are the ones that decide it;
                                everything else on this page is the detail behind them.
                            </p>
                            <div className="ed-acts" style={{ justifyContent: 'center', marginTop: 8 }}>
                                <a href="/agents/claude-code" className="btn btn--primary">
                                    Read the Claude Code guide →
                                </a>
                                <a href="/download" className="btn btn--ghost">
                                    Download apps
                                </a>
                            </div>
                        </div>

                        <div
                            style={{
                                borderTop: '1px solid var(--line)',
                                paddingTop: 28,
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '10px 22px',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <span style={{ fontSize: 13.5, color: 'var(--fg-3)' }}>Explore more:</span>
                            <a href="/vs/codex-remote" className="ed-quiet">
                                Codex Remote comparison →
                            </a>
                            <a href="/features/agents" className="ed-quiet">
                                Agents &amp; subagents →
                            </a>
                            <a href="/features/terminal" className="ed-quiet">
                                Terminal handoff →
                            </a>
                            <a href="/features/usage-limits" className="ed-quiet">
                                Usage limits &amp; pools →
                            </a>
                            <a href="/features/workflows" className="ed-quiet">
                                Workflows →
                            </a>
                            <a href="/security" className="ed-quiet" style={{ color: 'var(--sun-ink)' }}>
                                Security &amp; E2EE →
                            </a>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
