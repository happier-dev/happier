import type { ReactNode } from 'react';

import { R11Layout } from '../r11/components/R11Layout';

/**
 * Chrome for content/reference routes (Enterprise, Security, Download, Agents, /vs/*).
 * Re-skinned onto the canonical R11 shell so every page on happier.dev shares
 * the exact same floating glass pill nav, 6-group mega-menu, ambient sky/dot field,
 * warm palette, and footer.
 */
export function PageShell({ children }: { children: ReactNode }) {
    // `break-words`: translated prose carries tokens no phone column can hold — a
    // Russian heading word, `~/.happier/tools/providers`, long environment-variable
    // names. Without it each one widened the whole document sideways at 360px. It
    // only acts on a word that cannot fit its line, so text that already fits is
    // laid out exactly as before.
    return (
        <R11Layout mood="daybreak" className="break-words">
            {children}
        </R11Layout>
    );
}

/**
 * The standard page header for a content route: eyebrow, H1, standfirst.
 *
 * Deliberately NOT <RevealText>. The word-by-word reveal is a hero device; on a
 * reference page it delays the one line the visitor came to read, and these
 * pages are read by machines at least as often as by people.
 */
export function PageHeader({
    eyebrow,
    title,
    standfirst,
}: {
    eyebrow: string;
    title: string;
    standfirst: ReactNode;
}) {
    return (
        <header className="mx-auto max-w-[1400px] px-6 pb-6 pt-28 md:px-10 md:pb-8 md:pt-36">
            <div className="max-w-[880px]">
                <div
                    className="mb-5 text-[11.5px] font-semibold uppercase tracking-[0.18em]"
                    style={{ color: 'var(--muted)' }}
                >
                    {eyebrow}
                </div>
                <h1 className="font-display text-[36px] font-normal leading-[1.05] tracking-[-0.03em] md:text-[52px] lg:text-[60px]">
                    {title}
                </h1>
                <p
                    className="mt-6 max-w-[720px] text-[17px] leading-[1.62] md:text-[19px]"
                    style={{ color: 'var(--muted)' }}
                >
                    {standfirst}
                </p>
            </div>
        </header>
    );
}

/** A titled band of body copy. `id` becomes the deep-link anchor. */
export function Prose({
    id,
    heading,
    children,
    'data-section': dataSection,
}: {
    id?: string;
    heading?: string;
    children: ReactNode;
    'data-section'?: string;
}) {
    return (
        <section id={id} data-section={dataSection} className="relative">
            {/*
                Section rhythm on a reference page, not a landing page.

                Each Prose block used to pay py-10 / md:py-14, and so did the
                header above the first one — so consecutive headings sat 80px
                apart on a phone and 112px apart on a desktop, with the reader
                scrolling past empty column to reach the next thing they came
                for. The marketing pages earn that much air because their
                sections are arguments; these are a manual.
            */}
            <div className="mx-auto max-w-[1400px] px-6 py-6 md:px-10 md:py-8">
                <div className="max-w-[760px]">
                    {heading ? (
                        <h2 className="font-display text-[26px] font-normal leading-[1.14] tracking-[-0.025em] md:text-[34px]">
                            {heading}
                        </h2>
                    ) : null}
                    <div className="mt-5 space-y-5">{children}</div>
                </div>
            </div>
        </section>
    );
}

export function P({ children }: { children: ReactNode }) {
    return (
        <p className="text-[16px] leading-[1.68] md:text-[17px]" style={{ color: 'var(--muted)' }}>
            {children}
        </p>
    );
}
