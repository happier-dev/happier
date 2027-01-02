import { UPCOMING_RELEASE } from '../data/availability';
import { P, PageHeader, PageShell, Prose } from '../components/PageShell';
import { InstallCommand } from '../components/InstallCommand';
import { useSiteData } from '../i18n/siteData';
import { rich } from '../i18n/rich';
import type { ReactNode } from 'react';
import { useLocalePath } from '../i18n';
import { Island } from '../islands';

/**
 * /agents
 *
 * A directory, not a scoreboard.
 *
 * This page used to open with a thirteen-by-nine capability matrix generated
 * from the agent registry in packages/agents. It was removed for the reason set
 * out in src/data/agents.ts: the registry this repository builds against is
 * ahead of the released build, and on Grok the two disagreed on five cells — so
 * the matrix published capabilities the shipped product does not have. A table
 * that can be wrong about the product is worse than no table, and the honest
 * per-agent limits belong in the docs, which are versioned with the product.
 *
 * ONE PAGE, THE FINISHED PRODUCT. The grid holds the agents with a page of their own; the band below it names the others.
 * No release and no "coming" label: the site describes Happier as it will be when it ships (availability.test.ts).
 */
export function AgentsIndex() {
    const { pageProse: { PAGE_PROSE } } = useSiteData();
    const localeHref = useLocalePath();

    const { agents: { AGENTS, UNLISTED_AGENTS, UPCOMING_AGENTS } } = useSiteData();

    return (
        <PageShell>
            <PageHeader
                eyebrow={PAGE_PROSE.agentsIndex.p7}
                title={PAGE_PROSE.agentsIndex.p8}
                standfirst={rich(PAGE_PROSE.agentsIndex.p14, undefined, { length: AGENTS.length })}
            />

            <Prose data-section="agents-intro">
                <P>{rich(PAGE_PROSE.agentsIndex.p0)}</P>
                <P>{rich(PAGE_PROSE.agentsIndex.p1)}</P>
                <P>{rich(PAGE_PROSE.agentsIndex.p2)}</P>
            </Prose>

            <section className="relative" data-section="agents-list">
                <div className="mx-auto max-w-[1400px] px-6 py-6 md:px-10 md:py-8">
                    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                        {AGENTS.map((agent) => (
                            <a
                                key={agent.id}
                                href={localeHref(`/agents/${agent.slug}`)}
                                className="block rounded-2xl border p-5 transition-transform hover:-translate-y-[2px]"
                                style={{ borderColor: 'var(--card-border)' }}
                            >
                                <h2 className="text-[17px] font-semibold" style={{ color: 'var(--fg)' }}>
                                    {agent.name}
                                </h2>
                                <div
                                    className="mt-1 font-mono text-[12px]"
                                    style={{ color: 'var(--muted)' }}
                                >
                                    {agent.vendor} · happier {agent.id}
                                </div>
                                <p
                                    className="mt-3 text-[14px] leading-[1.6]"
                                    style={{ color: 'var(--muted)' }}
                                >
                                    {agent.standfirst}
                                </p>
                            </a>
                        ))}
                    </div>
                </div>
            </section>

            <Prose heading={PAGE_PROSE.agentsIndex.p9} data-section="agents-unlisted">
                {/*
                 * The dropped clause explained the mechanism to the reader: "A build-time test
                 * fails if a shipped id appears in neither place — which is how this page finds out
                 * about a new agent before you do." True — availability.test.ts asserts every
                 * shipped id is either an AGENTS card or an UNLISTED_AGENTS entry — but it is our
                 * build process, not the reader's answer. Recorded here so the guarantee is not
                 * lost with the sentence.
                 */}
                <P>{rich(PAGE_PROSE.agentsIndex.p3)}</P>
                <dl className="space-y-5">
                    {Object.entries(UNLISTED_AGENTS).filter(([id]) => id !== 'gemini').map(([id, reason]) => (
                        <div key={id}>
                            <dt className="font-mono text-[14px]" style={{ color: 'var(--fg)' }}>
                                {id}
                            </dt>
                            <dd
                                className="mt-1 text-[15px] leading-[1.65]"
                                style={{ color: 'var(--muted)' }}
                            >
                                {reason}
                            </dd>
                        </div>
                    ))}
                </dl>
            </Prose>

            <Prose heading={PAGE_PROSE.agentsIndex.p10} data-section="agents-upcoming">
                <P>{rich(PAGE_PROSE.agentsIndex.p4)}</P>
                <dl className="space-y-5">
                    {UPCOMING_AGENTS.map((agent) => (
                        <div key={agent.id}>
                            <dt className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                                <span className="text-[15px] font-semibold" style={{ color: 'var(--fg)' }}>
                                    {agent.name}
                                </span>
                                <span className="font-mono text-[12px]" style={{ color: 'var(--muted)' }}>
                                    {agent.vendor} · {agent.binary}
                                </span>
                            </dt>
                            <dd
                                className="mt-1.5 text-[15px] leading-[1.65]"
                                style={{ color: 'var(--muted)' }}
                            >
                                {agent.note}
                            </dd>
                        </div>
                    ))}
                </dl>
                <P>{rich(PAGE_PROSE.agentsIndex.p11, undefined, { UPCOMING_RELEASE })}</P>
            </Prose>

            <Prose heading={PAGE_PROSE.agentsIndex.p12} data-section="agents-custom">
                <P>{rich(PAGE_PROSE.agentsIndex.p5)}</P>
            </Prose>

            <Prose heading={PAGE_PROSE.agentsIndex.p13} data-section="agents-cta">
                <P>{rich(PAGE_PROSE.agentsIndex.p6, { 1: (c: ReactNode) => <code className="font-mono">{c}</code>, 2: (c: ReactNode) => <code className="font-mono">{c}</code>, 3: (c: ReactNode) => <code className="font-mono">{c}</code> })}</P>
                <div data-cta-location="call-to-action">
                    <Island name="install-command" component={InstallCommand} />
                </div>
            </Prose>
        </PageShell>
    );
}
