import { useState } from 'react';
import { RevealText } from '../components/RevealText';
import { rich } from '../i18n/rich';
import { useSiteData, type SiteData } from '../i18n/siteData';
import { NodeJourney } from '../components/NodeJourney';

/**
 * The three self-host claims, and the one that was false.
 *
 * "Auto-updates, health checks, and monitoring built in. Set it and forget it."
 * is contradicted four times in our own shipped documentation:
 *   deployment/docker.mdx:41    "Docker images do **not** update themselves."
 *   deployment/docker.mdx:72    "It does not install a managed host service."
 *   advanced/updates.mdx:156    "Installers and binary installs do **not**
 *                                auto-update in the background."
 *   hstack/remote-server.mdx:86 "Auto-update is opt-in."
 * /enterprise already had this right (src/data/enterprise.ts). What the managed
 * generic relay runtime genuinely gives you is a service with a lifecycle and
 * an install command that is also the update command
 * (deployment/self-host-runtime.mdx:36-49, advanced/updates.mdx:185-199).
 * "Set it and forget it" was an unverifiable flourish besides, which the
 * anti-polish rule rules out on its own.
 */
const INSTALL_CMD = 'happier home create';

function selfHostTerminalLines(copy: SiteData['pageProse']['PAGE_PROSE']['selfHost']) {
    return [
        { prompt: true, text: INSTALL_CMD },
        { prompt: false, text: `✓ ${copy.serverInstalled}` },
        { prompt: false, text: `✓ ${copy.personalHomeCreated}` },
        { prompt: false, text: `✓ ${copy.irohReachabilityPublished}` },
        { prompt: false, text: '' },
        { prompt: false, text: copy.nextCommand.replace('{command}', 'happier home pair-device') },
    ];
}

export const SELF_HOST_TERMINAL_LINES = selfHostTerminalLines(ENGLISH_PAGE_PROSE.selfHost);

/*
 * SELF_HOST_STACK_NODES and the three highlight cards moved to
 * src/data/pageProse.ts, because a label declared in a component is a label the
 * extractor never sees and the overlay therefore never translates. Re-exported
 * here so src/sections/publicSurfaceLinks.test.ts keeps asserting on the same
 * name; the COMPONENT below reads them through useSiteData(), never through
 * this binding, which is English by construction.
 */
export { SELF_HOST_STACK_NODES } from '../data/pageProse';
import { PAGE_PROSE as ENGLISH_PAGE_PROSE, SELF_HOST_STACK_NODES as SELF_HOST_STACK_NODES_EN } from '../data/pageProse';

type StackNode = (typeof SELF_HOST_STACK_NODES_EN)[number];

export function SelfHost() {
    const { pageProse: { PAGE_PROSE, SELF_HOST_HIGHLIGHTS } } = useSiteData();

    return (
        <section className="relative" data-section="self-host">
            <div className="section-y mx-auto max-w-[1400px] px-6 md:px-10">
                <div className="grid items-center gap-16 md:grid-cols-2 lg:gap-24">
                    <div>
                        <div
                            className="mb-5 inline-flex rounded-full border px-3 py-1 text-[11.5px] font-semibold uppercase tracking-[0.18em]"
                            style={{ color: 'var(--muted)', borderColor: 'var(--card-border)' }}
                        >{rich(PAGE_PROSE.selfHost.p1)}</div>
                        <RevealText
                            as="h2"
                            text={PAGE_PROSE.selfHost.p3}
                            className="font-display text-[36px] font-normal leading-[1.06] tracking-[-0.025em] md:text-[48px] lg:text-[56px]"
                            stagger={60}
                        />
                        <p
                            className="mt-6 max-w-[480px] text-[17px] leading-[1.55] md:text-[18px]"
                            style={{ color: 'var(--muted)' }}
                        >{rich(PAGE_PROSE.selfHost.p0)}</p>

                        <div className="mt-10 space-y-6">
                            {SELF_HOST_HIGHLIGHTS.map((item) => (
                                <div key={item.id}>
                                    <h3
                                        className="text-[16px] font-semibold leading-[1.3]"
                                        style={{ color: 'var(--fg)' }}
                                    >
                                        {item.title}
                                    </h3>
                                    <p
                                        className="mt-1 text-[14px] leading-[1.55]"
                                        style={{ color: 'var(--muted)' }}
                                    >
                                        {item.description}
                                    </p>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="flex flex-col gap-5">
                        <OwnedStack />
                        <TerminalBlock lines={selfHostTerminalLines(PAGE_PROSE.selfHost)} />
                    </div>
                </div>
            </div>
        </section>
    );
}

function OwnedStack() {
    // Through the hook, not the re-export above: that binding is the English one.
    const { pageProse: { SELF_HOST_STACK_NODES } } = useSiteData();

    return (
        <NodeJourney
            nodes={SELF_HOST_STACK_NODES.map((node) => ({
                id: node.id,
                label: node.label,
                detail: node.detail,
            }))}
            renderIcon={(id) => <StackIcon id={id as StackNode['id']} />}
        />
    );
}

function StackIcon({ id }: { id: StackNode['id'] }) {
    // Stroke thins as the glyph grows so the rendered line stays ~1.9px at 36px
    // — a 1.6 stroke scaled 1.5x would read as a much heavier icon set.
    const props = {
        width: 36,
        height: 36,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round' as const,
        strokeLinejoin: 'round' as const,
        'aria-hidden': true,
    };

    if (id === 'device') {
        return (
            <svg {...props}>
                <rect x="7" y="2.5" width="10" height="19" rx="2.6" />
                <path d="M10.9 5.5h2.2" />
            </svg>
        );
    }

    if (id === 'relay') {
        return (
            <svg {...props}>
                <rect x="3" y="4" width="18" height="6.5" rx="2" />
                <rect x="3" y="13.5" width="18" height="6.5" rx="2" />
                <path d="M6.7 7.25h.01M6.7 16.75h.01" />
            </svg>
        );
    }

    return (
        <svg {...props}>
            <rect x="2.5" y="4" width="19" height="13" rx="2.4" />
            <path d="m6.8 8.7 2.5 1.8-2.5 1.8M12 12.9h4.6" />
            <path d="M9 20.5h6" />
        </svg>
    );
}

function TerminalBlock({
    lines,
}: {
    lines: ReadonlyArray<{ prompt: boolean; text: string }>;
}) {
    const { pageProse: { PAGE_PROSE } } = useSiteData();

    const [copied, setCopied] = useState(false);
    const commands = lines.filter((l) => l.prompt).map((l) => l.text).join('\n');

    async function onCopy() {
        try {
            await navigator.clipboard.writeText(commands);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            /* clipboard denied */
        }
    }

    return (
        <div
            className="relative overflow-hidden rounded-2xl border font-mono text-[13px] leading-[1.7]"
            style={{ borderColor: 'var(--card-border)' }}
        >
            <div
                className="flex items-center justify-between border-b px-4 py-2.5"
                style={{ borderColor: 'var(--card-border)' }}
            >
                <div className="flex gap-1.5">
                    <span className="h-3 w-3 rounded-full" style={{ background: 'var(--card-border)' }} />
                    <span className="h-3 w-3 rounded-full" style={{ background: 'var(--card-border)' }} />
                    <span className="h-3 w-3 rounded-full" style={{ background: 'var(--card-border)' }} />
                </div>
                <button
                    onClick={onCopy}
                    className="text-[12px] opacity-60 transition-opacity hover:opacity-100"
                    style={{ color: 'var(--fg)' }}
                    aria-label={PAGE_PROSE.selfHost.p2}
                >
                    {copied ? PAGE_PROSE.selfHost.copied : PAGE_PROSE.selfHost.copy}
                </button>
            </div>
            <div className="px-4 py-4">
                {lines.map((line, i) => (
                    <div key={i}>
                        {line.prompt ? (
                            <span>
                                <span style={{ color: 'var(--muted)' }}>$ </span>
                                <span style={{ color: 'var(--fg)' }}>{line.text}</span>
                            </span>
                        ) : (
                            <span style={{ color: 'var(--muted)' }}>{line.text}</span>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}
