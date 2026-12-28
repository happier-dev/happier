import { NAMED_AGENTS } from '../r11/agentRoster';
import { Island } from '../islands';
import { R11PageClose } from '../r11/components/R11PageClose';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { PLUS_PRICE } from '../r11/data/cloudPlans';
import { FEATURE_COUNT, FEATURE_GROUPS, r11MegaDoors } from '../r11/navigation';
import { extrasListHTML } from '../r11/editorialRenderer';
import { escapeHtml } from '../r11/engines/publicWalls';
import { STYLE } from '../r11/pages/html/features';
import { ZERO_TWO } from '../r11/engines/alpha-shim.js';

/**
 * All Happier 0.3 features: the featured doors, then the five catalog groups (navigation.ts FEATURE_GROUPS, the same
 * groups as the Features menu), each drawn by the shared feature list (editorialRenderer `extrasListHTML`).
 * Each group's section id is its anchor (`/features#anywhere`).
 */
export function FeaturesHubPage() {
    const featuredDoors = r11MegaDoors(PLUS_PRICE).filter((d) => !d.isAll);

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
                                widgets, isolated sandboxes, remote workspaces over SSH, and one-command server self-hosting under the Functional Source License.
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

                {FEATURE_GROUPS.map((group) => (
                    <section key={group.id} id={group.id} className="ed-sec" style={{ paddingTop: 72 }} aria-labelledby={`fg-${group.id}`}>
                        <div className="wrap">
                            <div className="ed-head" data-quiet="">
                                <h2 id={`fg-${group.id}`}>{group.label}</h2>
                                <p className="ed-lede">{group.say}</p>
                            </div>
                            <div
                                dangerouslySetInnerHTML={{
                                    __html: extrasListHTML(
                                        group.items.map((item) => ({
                                            icon: item.icon,
                                            title: escapeHtml(item.label),
                                            text: escapeHtml(item.hint),
                                            href: item.href,
                                        })),
                                    ),
                                }}
                            />
                        </div>
                    </section>
                ))}

                <R11PageClose
                    title="MIT apps. A server you can host."
                    text="The apps, CLI and daemon are MIT. You can self-host the server for free under the Functional Source License."
                    waitlist="features-close"
                    secondary={{ href: '/plans', label: 'See plans & self-hosting' }}
                />
            </div>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'features' }} />
        </R11Layout>
    );
}
