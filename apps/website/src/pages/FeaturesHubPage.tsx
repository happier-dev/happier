import { NAMED_AGENTS } from '../r11/agentRoster';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { FEATURE_COUNT, R11_MEGA_DOORS, R11_MEGA_GROUPS } from '../r11/navigation';
import { STYLE } from '../r11/pages/html/features';
import { ZERO_TWO } from '../r11/engines/alpha-shim.js';

/**
 * All Happier 0.3 features hub, grouped in the same 6 balanced families as
 * the R11 mega-menu, plus the featured Software Factory, Why Happier, and Plans doors.
 */
export function FeaturesHubPage() {
    const featuredDoors = R11_MEGA_DOORS.filter((d) => !d.isAll);

    return (
        <R11Layout activeSlug="features" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {STYLE ? <style dangerouslySetInnerHTML={{ __html: STYLE }} /> : null}
            <div className="ed" id="main">
                <header className="ed-hero ed-hero--center" style={{ paddingBottom: 24 }}>
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    Happier 0.3 preview
                                </span>
                            </p>
                            <h1>Every capability in Happier, on the machines you control.</h1>
                            <p className="ed-hero__lede">
                                From {NAMED_AGENTS.length} coding agents and autonomous Bots to Kanban &amp; freeform boards, custom
                                widgets, isolated sandboxes, remote workspaces over SSH, and MIT self-hosting.
                                Explore all {FEATURE_COUNT} feature pages below.
                            </p>
                            <div className="ed-acts">
                                <button type="button" className="btn btn--solid" data-open-waitlist="features-hero">
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href={ZERO_TWO.href} target="_blank" rel="noopener">
                                    <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go} →
                                </a>
                            </div>
                        </div>
                    </div>
                </header>

                <section className="ed-sec" style={{ paddingTop: 48 }} aria-label="Featured journeys">
                    <div className="wrap">
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                                gap: 16,
                            }}
                        >
                            {featuredDoors.map((door) => (
                                <a
                                    key={door.slug}
                                    href={door.href}
                                    className="r11-door"
                                    style={
                                        door.tint
                                            ? ({ '--tint': door.tint, padding: '20px 22px' } as React.CSSProperties)
                                            : { padding: '20px 22px' }
                                    }
                                >
                                    <div className="r11-door__top">
                                        <canvas data-dot-icon={door.icon} data-size={28} aria-hidden="true" />
                                        <b style={{ fontSize: 17 }}>{door.label}</b>
                                        <span className="arrow" aria-hidden="true">
                                            →
                                        </span>
                                    </div>
                                    <span style={{ fontSize: 14, marginTop: 4 }}>{door.body}</span>
                                </a>
                            ))}
                        </div>
                    </div>
                </section>

                {R11_MEGA_GROUPS.map((group) => (
                    <section key={group.id} id={group.id} className="ed-sec" style={{ paddingTop: 72 }} aria-labelledby={`fg-${group.id}`}>
                        <div className="wrap">
                            <div className="ed-head" style={{ marginBottom: 28 }}>
                                <h2 id={`fg-${group.id}`} style={{ fontSize: 'var(--fs-stop)' }}>
                                    {group.label}
                                </h2>
                            </div>
                            <ul
                                className="ed-ex"
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                                    gap: 16,
                                    listStyle: 'none',
                                    padding: 0,
                                    margin: 0,
                                }}
                            >
                                {group.items.map((item) => (
                                    <li key={item.slug} className="ed-ex__item ed-ex__item--link">
                                        <a className="ed-ex__link" href={item.href}>
                                            <canvas data-dot-icon={item.icon} data-size={36} aria-hidden="true" />
                                            <h3>
                                                {item.label}
                                                <span className="ed-ex__go" aria-hidden="true">
                                                    →
                                                </span>
                                            </h3>
                                            <p>{item.hint}</p>
                                        </a>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                ))}

                <section className="ed-sec" style={{ paddingBottom: 96 }} aria-label="Get started">
                    <div className="wrap" style={{ textAlign: 'center' }}>
                        <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 16 }}>
                            One workspace, your machines, MIT open source.
                        </h2>
                        <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 28px', fontSize: 17 }}>
                            Every feature above runs on your own subscriptions and hardware, with end-to-end encryption
                            by default and zero token resale.
                        </p>
                        <div className="ed-acts" style={{ justifyContent: 'center' }}>
                            <button type="button" className="btn btn--solid" data-open-waitlist="features-close">
                                Join 0.3 Alpha
                            </button>
                            <a className="btn btn--ghost" href="/plans">
                                See plans &amp; self-hosting
                            </a>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'features' }} />
        </R11Layout>
    );
}
