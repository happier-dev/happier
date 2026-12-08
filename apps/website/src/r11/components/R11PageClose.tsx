import type React from 'react';

/**
 * The closing call to action of an index page (/features, /use-cases): one line, one sentence, Join 0.3 Alpha and one
 * quieter way on. `waitlist` names where the waitlist was opened from.
 */
export function R11PageClose({
    title,
    text,
    waitlist,
    secondary,
}: {
    title: string;
    text: string;
    waitlist: string;
    secondary: { href: string; label: string };
}): React.ReactElement {
    return (
        <section className="ed-sec" style={{ paddingBottom: 96 }} aria-label="Get started">
            <div className="wrap" style={{ textAlign: 'center' }}>
                <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 16 }}>{title}</h2>
                <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 28px', fontSize: 17 }}>{text}</p>
                <div className="ed-acts" style={{ justifyContent: 'center' }}>
                    <button type="button" className="btn btn--solid" data-open-waitlist={waitlist}>
                        Join 0.3 Alpha
                    </button>
                    <a className="btn btn--ghost" href={secondary.href}>
                        {secondary.label}
                    </a>
                </div>
            </div>
        </section>
    );
}
