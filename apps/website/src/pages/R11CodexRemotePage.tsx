import type { CSSProperties, ReactNode } from 'react';
import { InstallCommand } from '../components/InstallCommand';
import { NAMED_AGENTS } from '../r11/agentRoster';
import { CODEX_COMPARISON_ROWS, CODEX_SCOPE_LIMIT, CODEX_SECTION } from '../data/codexRemote';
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
        q: 'Can I drive Codex directly on a Linux server without a Mac or Windows host in the middle?',
        a: 'Yes. OpenAI’s documentation states that Remote pairs your phone with the ChatGPT desktop app on macOS or Windows and reaches Linux machines as SSH targets from that host. Happier installs directly on Linux, macOS, and Windows so each box is a first-class machine on its own.',
    },
    {
        q: 'How does live TUI handoff work for Codex in Happier?',
        a: 'Start a Codex session from your phone or desktop app, then run `happier attach <session-id>` on that computer to enter Codex’s own TUI on the same session inside tmux. Local control is exclusive, so messages sent from the app while the TUI owns the turn wait in the pending queue until the turn finishes.',
    },
    {
        q: 'How does account pooling work for Codex subscriptions and OpenAI keys?',
        a: 'Connect multiple Codex subscriptions or OpenAI API keys you own, pick the profile at session start, and view quota snapshots in the auth picker. If you group accounts into a pool, automatic fallback stays bounded (at most once per turn and three times per session hour by default), and the same Codex credential can also be shared with OpenCode.',
    },
    {
        q: 'Does Happier offer hosted cloud environments like Codex cloud?',
        a: 'No. Every Happier session runs on a computer or server you own. If you want isolated cloud environments spun up from GitHub, Linear, or Slack without cloning a repository onto your own hardware, Codex cloud is built for that job.',
    },
    {
        q: 'How is my Codex session protected in transit and at rest?',
        a: 'Happier encrypts session transcripts end-to-end by default so the sync server only sees ciphertext. You can self-host the relay or create a 0.3 Personal Home on your own hardware with `happier home create`, and approve permissions from iOS, Android, web, or the native desktop notch.',
    },
] as const;

export function R11CodexRemotePage() {
    const cmd = 'happier codex';

    return (
        <R11Layout activeSlug="vs-codex" mood="blue">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {/* The agent-switch demo in the one-client section uses the Agents page's .sw styles. */}
            <link rel="stylesheet" href="/r11/styles/features/agents.css" />
            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--split">
                    <div className="wrap">
                        <div className="ed-hero__words" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-mark="codex" data-size={24} aria-hidden="true" />
                                <a href="/agents/codex">Codex</a>
                                <span aria-hidden="true">/</span>
                                <b>{PAGE_PROSE.codexRemotePage.p9}</b>
                            </p>
                            <div className="ed-hero__split">
                                <h1 style={{ maxWidth: '18ch' }}>{PAGE_PROSE.codexRemotePage.p10}</h1>
                                <div>
                                    <p className="ed-hero__lede">{PAGE_PROSE.codexRemotePage.p11}</p>
                                    <div className="ed-acts">
                                        <div className="cmd cmd--primary">
                                            <b>$</b>
                                            <span>{cmd}</span>
                                            <button type="button" data-copy={cmd} aria-label={`Copy ${cmd}`}>
                                                <span className="label">Copy</span>
                                            </button>
                                        </div>
                                        <a href="/agents/codex" className="btn btn--ghost">
                                            Codex guide →
                                        </a>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div
                            data-section="codex-concession"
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
                                {CODEX_SECTION.concession}
                            </p>
                            <p style={{ maxWidth: '72ch', fontSize: 16.5, lineHeight: 1.65, color: 'var(--fg-2)' }}>
                                {CODEX_SECTION.turn}
                            </p>
                        </div>
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" aria-label="Where Happier adds to Codex">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">BEYOND A SINGLE-VENDOR REMOTE</p>
                            <h2>Direct machine control across every agent you run.</h2>
                        </div>
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as CSSProperties} data-quiet="">
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/agents">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="machines" data-size={22} aria-hidden="true" />
                                        <h3>Local machines &amp; {NAMED_AGENTS.length} agents</h3>
                                    </div>
                                    <p>
                                        Run Codex natively on Linux, macOS, and Windows alongside Claude Code, OpenCode, and {NAMED_AGENTS.length - 3} more CLIs, with no Mac or PC required in the middle.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/terminal">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="terminal" data-size={22} aria-hidden="true" />
                                        <h3>Live TUI handoff &amp; account pools</h3>
                                    </div>
                                    <p>
                                        Move between the app and Codex’s real TUI with <code className="mono">happier attach</code>, and pool Codex subscriptions or API keys with bounded automatic fallback.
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
                                        End-to-end encrypted transcripts by default, native mobile apps and macOS desktop notch approvals, plus a self-hostable relay or Personal Home on your own hardware.
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" data-section="codex-table" aria-labelledby="codex-table-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">SETUP REFERENCE</p>
                            <h2 id="codex-table-h">{rich(PAGE_PROSE.codexRemotePage.p14)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.codexRemotePage.p3)}</p>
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
                                    {rich(PAGE_PROSE.codexRemotePage.p15)}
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
                                            {rich(PAGE_PROSE.codexRemotePage.p16)}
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
                                            {rich(PAGE_PROSE.codexRemotePage.p17)}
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
                                            {rich(PAGE_PROSE.codexRemotePage.p18)}
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {CODEX_COMPARISON_ROWS.map((row) => (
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
                                                <Ticks text={row.codex} />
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

                <section className="ed-sec" data-section="codex-strengths" aria-labelledby="codex-strengths-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ON THE RECORD</p>
                            <h2 id="codex-strengths-h">{rich(PAGE_PROSE.codexRemotePage.p12)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.codexRemotePage.p0)}</p>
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
                            {CODEX_SECTION.strengths.map((item) => (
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

                <section className="ed-sec" data-section="codex-conditions" aria-labelledby="codex-conditions-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">DOCUMENTED CONDITIONS</p>
                            <h2 id="codex-conditions-h">{rich(PAGE_PROSE.codexRemotePage.p13)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.codexRemotePage.p1)}</p>
                        </div>
                        <ol
                            style={{
                                listStyle: 'none',
                                margin: 0,
                                padding: 0,
                                display: 'grid',
                                gap: 20,
                            }}
                        >
                            {CODEX_SECTION.conditions.map((item, index) => (
                                <li
                                    key={item.id}
                                    style={{
                                        padding: 'clamp(22px, 2.6vw, 32px)',
                                        background: 'var(--sheet)',
                                        border: '1px solid var(--sheet-edge)',
                                        borderRadius: 'var(--r-4)',
                                        display: 'grid',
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
                                        <Ticks text={item.codex} />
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
                            data-section="codex-scope"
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
                                {CODEX_SCOPE_LIMIT.heading}
                            </h3>
                            <p style={{ fontSize: 16.5, lineHeight: 1.65, color: 'var(--fg)' }}>{CODEX_SCOPE_LIMIT.body}</p>
                            <p style={{ fontSize: 15.5, lineHeight: 1.62, color: 'var(--fg-2)' }}>
                                {rich(PAGE_PROSE.codexRemotePage.p2)}
                            </p>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--gets" data-section="codex-difference" aria-labelledby="codex-diff-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ONE CLIENT FOR EVERY AGENT</p>
                            <h2 id="codex-diff-h">
                                {rich(PAGE_PROSE.codexRemotePage.p19, undefined, { length: NAMED_AGENTS.length })}
                            </h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.codexRemotePage.p4)}</p>
                        </div>
                        {/* One thread carried from Claude Code to Codex and back: the case this section makes, shown instead of told. */}
                        <div style={{ marginBottom: 40 }}>
                            <Island name="agent-switch" component={AgentSwitchIsland} />
                        </div>
                        <ol className="ed-gets__list" data-quiet="">
                            {CODEX_SECTION.arguments.map((item) => {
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
                                {rich(PAGE_PROSE.codexRemotePage.p5, {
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
                                {rich(PAGE_PROSE.codexRemotePage.p6, {
                                    1: (c: ReactNode) => (
                                        <a href="/agents/codex" className="ed-quiet" style={{ color: 'var(--sun-ink)' }}>
                                            {c} →
                                        </a>
                                    ),
                                    2: (c: ReactNode) => (
                                        <a href="/vs/claude-code-remote-control" className="ed-quiet">
                                            {c} →
                                        </a>
                                    ),
                                })}
                            </p>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="codex-faq-h">
                    <div className="wrap ed-faq">
                        <div className="ed-faq__head" data-quiet="">
                            <p className="ed-eyebrow">FAQ</p>
                            <h2 id="codex-faq-h">Questions about Codex in Happier</h2>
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

                <section className="ed-sec" data-section="codex-cta" style={{ paddingBottom: 88 }} aria-labelledby="codex-cta-h">
                    <div className="wrap">
                        <div style={{ textAlign: 'center', marginBottom: 44, display: 'grid', justifyItems: 'center', gap: 16 }}>
                            <p className="ed-eyebrow">{PAGE_PROSE.codexRemotePage.p20.toUpperCase()}</p>
                            <h2 id="codex-cta-h" style={{ fontSize: 'var(--fs-stop)', maxWidth: '24ch' }}>
                                Run Codex from anywhere.
                            </h2>
                            <p style={{ maxWidth: '56ch', fontSize: 16, lineHeight: 1.6, color: 'var(--fg-2)' }}>
                                {rich(PAGE_PROSE.codexRemotePage.p7)}
                            </p>
                            <div data-cta-location="call-to-action" style={{ marginTop: 6, maxWidth: '100%', minWidth: 0 }}>
                                <Island name="install-command" component={InstallCommand} />
                            </div>
                            <p style={{ maxWidth: '58ch', fontSize: 15, lineHeight: 1.6, color: 'var(--fg-2)' }}>
                                {rich(PAGE_PROSE.codexRemotePage.p8, {
                                    1: (c: ReactNode) => <code className="mono">{c}</code>,
                                    2: (c: ReactNode) => <code className="mono">{c}</code>,
                                })}
                            </p>
                            <div className="ed-acts" style={{ justifyContent: 'center', marginTop: 8 }}>
                                <a href="/agents/codex" className="btn btn--primary">
                                    Read the Codex guide →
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
                            <a href="/vs/claude-code-remote-control" className="ed-quiet">
                                Claude Code Remote Control comparison →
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
                            <a href="/features/desktop" className="ed-quiet">
                                Desktop notch →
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
