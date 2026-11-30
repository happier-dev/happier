import { AGENTS, setupLinkFor, type AgentRecord, type ConnectedServiceId } from '../data/agents';
import { DOCS_URL } from '../data/downloads';
import { InstallCommand } from '../components/InstallCommand';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';

const MARK_MAP: Record<string, string> = {
    claude: 'claude',
    codex: 'codex',
    opencode: 'opencode',
    cursor: 'cursor',
    copilot: 'copilot',
    qwen: 'qwen',
    kimi: 'kimi',
    kilo: 'kilo',
    kiro: 'kiro',
    auggie: 'auggie',
    pi: 'pi',
    grok: 'grok',
};

const CONNECTED_SERVICE_LABELS: Record<ConnectedServiceId, string> = {
    'openai-codex': 'Codex subscription',
    openai: 'OpenAI API key',
    'claude-subscription': 'Claude subscription',
    anthropic: 'Anthropic API key',
    gemini: 'Google / Gemini login',
};

function Ticks({ text }: { text: string }) {
    const parts = text.split('`');
    return (
        <>
            {parts.map((part, index) =>
                index % 2 === 1 ? (
                    <code key={index} className="mono" style={{ fontSize: '0.9em', padding: '1px 5px', borderRadius: 5, background: 'var(--fill-2)' }}>
                        {part}
                    </code>
                ) : (
                    part
                ),
            )}
        </>
    );
}

export function R11AgentDetailPage({ agent }: { agent: AgentRecord }) {
    const markId = MARK_MAP[agent.id] || 'claude';
    const setupUrl = setupLinkFor(agent);
    const docsUrl = `${DOCS_URL.replace(/\/$/, '')}${agent.happierDocsPath}`;
    const siblings = AGENTS.filter((a) => a.slug !== agent.slug).slice(0, 6);
    const cmd = `happier ${agent.id}`;

    return (
        <R11Layout activeSlug="agents" mood="warm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--split">
                    <div className="wrap">
                        <div className="ed-hero__words" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-mark={markId} data-size={24} aria-hidden="true" />
                                <a href="/agents">Agents</a>
                                <span aria-hidden="true">/</span>
                                <b>{agent.name}</b>
                            </p>
                            <div className="ed-hero__split">
                                <h1>{agent.h1}</h1>
                                <div>
                                    <p className="ed-hero__lede">{agent.standfirst}</p>
                                    <div className="ed-acts">
                                        <div className="cmd cmd--primary">
                                            <b>$</b>
                                            <span>{cmd}</span>
                                            <button type="button" data-copy={cmd} aria-label={`Copy ${cmd}`}>
                                                <span className="label">Copy</span>
                                            </button>
                                        </div>
                                        <button type="button" className="btn btn--ghost" data-open-waitlist={`agent-${agent.slug}`}>
                                            Join 0.3 Alpha
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <figure className="ed-hero__fig">
                            <div className="ed-plate ed-hero__plate" data-palette="daybreak" data-disc="0.5,0.12,1.1">
                                <canvas className="art" aria-hidden="true" />
                                <div className="ed-hero__desk" style={{ '--har': '1.6029' } as React.CSSProperties}>
                                    <div
                                        className="cap win ed-shot"
                                        data-cap="home.hero"
                                        data-armed=""
                                        role="img"
                                        aria-label={`${agent.name} running inside Happier on desktop`}
                                        style={
                                            {
                                                '--ar': '1.6029',
                                                '--cw': '0.77917',
                                                '--ch': '0.77778',
                                                '--cx': '0.11042',
                                                '--cy': '0.12333',
                                            } as React.CSSProperties
                                        }
                                    >
                                        <img className="t-dark" src="/r11/real/home.hero-dark.webp" alt="" width={2880} height={1800} loading="lazy" />
                                        <img className="t-light" src="/r11/real/home.hero-light.webp" alt="" width={2880} height={1800} loading="lazy" />
                                    </div>
                                </div>
                            </div>
                            <figcaption className="ed-cap">
                                <span>
                                    Run {agent.name} ({agent.vendor}) on your own machine and follow the live session
                                    from desktop, browser, or phone.
                                </span>
                            </figcaption>
                        </figure>
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" aria-label={`How Happier runs ${agent.name}`}>
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">VERIFIED RUNNER DETAILS</p>
                            <h2>How Happier runs {agent.name} on your machine.</h2>
                        </div>
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as React.CSSProperties} data-quiet="">
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="terminal" data-size={22} aria-hidden="true" />
                                    <h3>Launch &amp; install</h3>
                                </div>
                                <p>
                                    Uses your existing <code className="mono">{agent.binary}</code> on PATH first
                                    {agent.managedSource ? `, or Happier can install ${agent.managedSource} automatically.` : '.'}{' '}
                                    Start any session with <code className="mono">{cmd}</code>.
                                </p>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/terminal">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="machines" data-size={22} aria-hidden="true" />
                                        <h3>Terminal &amp; app control</h3>
                                    </div>
                                    <p>
                                        {agent.runtime.localControl.kind !== 'none'
                                            ? `${agent.name} supports full terminal TUI handoff: switch between the vendor TUI in your shell and the Happier app on the same session.`
                                            : `${agent.name} runs as a managed Happier session—follow every tool call, edit, and approval from desktop, web, or phone.`}
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                            <li className="ed-bn__item ed-bn__item--link">
                                <a className="ed-bn__link" href="/features/usage-limits">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon="key" data-size={22} aria-hidden="true" />
                                        <h3>Accounts &amp; tools</h3>
                                    </div>
                                    <p>
                                        {agent.runtime.connectedServices.length > 0
                                            ? `Connect once via ${agent.runtime.connectedServices.map((s) => CONNECTED_SERVICE_LABELS[s]).join(' or ')} for automatic usage-limit recovery and account pooling.`
                                            : `Uses the credentials already signed into ${agent.binary} on your computer—never proxied through Happier servers.`}{' '}
                                        Tool delivery: {agent.runtime.toolsDelivery === 'native-mcp' ? 'native MCP.' : 'happier tools CLI bridge.'}
                                    </p>
                                    <span className="ed-bn__jump" aria-hidden="true">→</span>
                                </a>
                            </li>
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="details" aria-labelledby="agent-lead-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">{agent.vendor.toUpperCase()} · {agent.binary.toUpperCase()}</p>
                            <h2 id="agent-lead-h">What happens when you start {agent.name} in Happier.</h2>
                        </div>
                        <div style={{ maxWidth: '72ch', display: 'grid', gap: 18, fontSize: 17, lineHeight: 1.65, color: 'var(--fg-2)' }}>
                            {agent.lead.map((para, idx) => (
                                <p key={idx}>
                                    <Ticks text={para} />
                                </p>
                            ))}
                        </div>
                        <div className="ed-acts" style={{ marginTop: 28 }}>
                            <a className="btn btn--ghost" href={docsUrl} target="_blank" rel="noreferrer">
                                Read Happier’s {agent.name} guide →
                            </a>
                            {setupUrl ? (
                                <a className="ed-quiet" href={setupUrl} target="_blank" rel="noreferrer">
                                    Official {agent.vendor} docs →
                                </a>
                            ) : null}
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--gets" aria-labelledby="agent-03-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">HAPPIER 0.3 CAPABILITIES</p>
                            <h2 id="agent-03-h">Everything {agent.name} unlocks inside Happier 0.3.</h2>
                        </div>
                        <ol className="ed-gets__list" data-quiet="">
                            {[
                                { icon: 'subagents', title: 'Mid-thread switching & subagents', text: `Start in ${agent.name}, switch to Claude Code, Codex, or Antigravity mid-session, or fan out parallel subagents.`, href: '/features/agents' },
                                { icon: 'apps', title: 'Boards, widgets & custom HTML', text: `Track ${agent.name} sessions on Kanban or freeform boards and let it pin live charts and custom HTML widgets.`, href: '/features/boards' },
                                { icon: 'bot', title: 'Scheduled Bots & PR CI watch', text: `Turn ${agent.name} into an autonomous Bot on cron schedules, PR triggers, and team channels.`, href: '/features/bots' },
                                { icon: 'machines', title: 'Sandboxes & remote workspaces', text: `Run ${agent.name} locally, in Docker/Lima sandboxes, over zero-install SSH/Coder, or on remote worker pools.`, href: '/features/machines' },
                                { icon: 'review', title: 'Side-by-side code reviews', text: 'Inspect diffs, leave inline comments, and approve or request changes from desktop or phone.', href: '/features/reviews' },
                                { icon: 'key', title: 'End-to-end encrypted secrets', text: 'Inject 1Password or E2EE vault secrets at runtime with masked approvals—never leaked into prompts.', href: '/features/secrets' },
                            ].map((item) => (
                                <li key={item.title}>
                                    <a className="ed-gets__row" href={item.href}>
                                        <canvas data-dot-icon={item.icon} data-size={36} aria-hidden="true" />
                                        <b>
                                            {item.title}
                                            <i className="ed-gets__jump" aria-hidden="true">→</i>
                                        </b>
                                        <span>{item.text}</span>
                                    </a>
                                </li>
                            ))}
                        </ol>
                    </div>
                </section>

                {agent.faq.length > 0 ? (
                    <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="agent-faq-h">
                        <div className="wrap ed-faq">
                            <div className="ed-faq__head" data-quiet="">
                                <p className="ed-eyebrow">FAQ</p>
                                <h2 id="agent-faq-h">Questions about {agent.name} in Happier</h2>
                            </div>
                            <div className="ed-faq__list">
                                {agent.faq.map((item) => (
                                    <details key={item.q} className="ed-qa">
                                        <summary>
                                            <span>{item.q}</span>
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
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
                ) : null}

                <section className="ed-sec" style={{ paddingBottom: 88 }} aria-label="Install and explore other agents">
                    <div className="wrap">
                        <div style={{ textAlign: 'center', marginBottom: 48 }}>
                            <h2 style={{ fontSize: 'var(--fs-stop)', marginBottom: 16 }}>
                                Ready to run {agent.name} from anywhere?
                            </h2>
                            <div style={{ display: 'flex', justifyContent: 'center' }}>
                                <Island name="install-command" component={InstallCommand} />
                            </div>
                        </div>
                        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 28, display: 'flex', flexWrap: 'wrap', gap: '10px 20px', alignItems: 'center', justifyContent: 'center' }}>
                            <span style={{ fontSize: 13.5, color: 'var(--fg-3)' }}>Other coding agents:</span>
                            {siblings.map((s) => (
                                <a key={s.slug} href={`/agents/${s.slug}`} className="ed-quiet">
                                    {s.name} →
                                </a>
                            ))}
                            <a href="/agents" className="ed-quiet" style={{ color: 'var(--sun-ink)' }}>
                                View all {AGENTS.length} guides →
                            </a>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
