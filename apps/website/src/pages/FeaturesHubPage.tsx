import { NAMED_AGENTS } from '../r11/agentRoster';
import { Island } from '../islands';
import { R11PageClose } from '../r11/components/R11PageClose';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { PLUS_PRICE } from '../r11/data/cloudPlans';
import { FEATURE_COUNT, FEATURE_GROUPS, r11MegaDoors } from '../r11/navigation';
import { EMBLEMS } from '../r11/scenes/features-hub/emblems.js';
import { emblemHTML, spyHTML, symbolsHTML } from '../r11/scenes/features-hub/spy.js';
import { ZERO_TWO } from '../r11/engines/alpha-shim.js';

/** Every feature of the catalog whose picture is drawn (scenes/features-hub/emblems.js). */
const DRAWN = FEATURE_GROUPS.flatMap((g) => g.items).filter((item) => EMBLEMS[item.slug]);

/**
 * /features: what are you looking for? One crowded picture with a small thing for every feature page, found by saying it in your own words
 * (scenes/features-hub/spy.js); then all of them by group (navigation.ts FEATURE_GROUPS, the same groups as the Features menu), each with the same
 * small thing. Each group's section id is its anchor (`/features#anywhere`).
 */
export function FeaturesHubPage() {
    const featuredDoors = r11MegaDoors(PLUS_PRICE).filter((d) => !d.isAll);

    return (
        <R11Layout activeSlug="features" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/shared/scenes.css" />
            <link rel="stylesheet" href="/r11/styles/features/hub.css" />
            <div dangerouslySetInnerHTML={{ __html: symbolsHTML(DRAWN.map((item) => item.slug)) }} />
            <div className="ed ed--scenes ed--fhub" id="main">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <h1>What are you<br />looking for?</h1>
                            <p className="ed-hero__lede">
                                {FEATURE_COUNT} features, each with a page and a picture of its own, on the machines you control.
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
                    <div dangerouslySetInnerHTML={{ __html: spyHTML(DRAWN) }} />
                </header>

                {FEATURE_GROUPS.map((group) => (
                    <section key={group.id} id={group.id} className="ed-sec fh-sec" aria-labelledby={`fg-${group.id}`}>
                        <div className="wrap">
                            <div className="ed-head" data-quiet="">
                                <h2 id={`fg-${group.id}`}>{group.label}</h2>
                                <p className="ed-lede">{group.say}</p>
                            </div>
                            <ul className="fh-list">
                                {group.items.map((item) => (
                                    <li key={item.slug}>
                                        <a href={item.href}>
                                            <span className="fh-list__e" dangerouslySetInnerHTML={{ __html: emblemHTML(item.slug) }} />
                                            <span><b>{item.label}</b><small>{item.hint}</small></span>
                                        </a>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                ))}

                <section className="ed-sec fh-sec" aria-labelledby="fg-whole">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <h2 id="fg-whole">Or see the whole</h2>
                            <p className="ed-lede">
                                From {NAMED_AGENTS.length} coding agents and autonomous Bots to Kanban &amp; freeform boards, custom
                                widgets, isolated sandboxes, remote workspaces over SSH, and one-command server self-hosting under the Functional Source License.
                            </p>
                        </div>
                        <ul className="fh-doors">
                            {featuredDoors.map((door) => (
                                <li key={door.slug}>
                                    <a href={door.href} className="r11-door">
                                        <canvas data-dot-icon={door.icon} data-size={34} aria-hidden="true" />
                                        <b>{door.label} <span className="arrow" aria-hidden="true">→</span></b>
                                        <small>{door.body}</small>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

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
