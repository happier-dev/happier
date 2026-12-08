import type React from 'react';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { USE_CASES, type UseCaseRecord, type UseCaseShot } from '../r11/useCases';
import { fitted, shot, walkHTML } from '../r11/editorialRenderer';
import USE_CASE_DEMOS from '../r11/useCaseDemos';
import { ZERO_TWO } from '../r11/engines/alpha-shim.js';

function resolveRoute(slug: string): string {
    return slug.startsWith('/') ? slug : `/features/${slug}`;
}

/** A demo figure's markup (src/r11/useCaseDemos). Kept out of useCases.ts, which the nav ships to every page. */
function demoHTML(id: string): string {
    const html = USE_CASE_DEMOS[id];
    if (!html) throw new Error(`No use-case demo named ${id}`);
    return html;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** A use-case shot as the editorial renderer's picture: real captures, lab exports and media exports keep their crops.
 *  `mcrop` is the phone framing (editorialRenderer `shot()`); without one the shot keeps its desktop crop on phones. */
export function picOf(s: UseCaseShot, mcrop = s.mcrop) {
    if (s.kind === 'demo') return { html: demoHTML(s.id), ar: s.ar, w: s.w, alt: s.alt };
    if (s.kind === 'real') return { real: s.id, size: s.size, density: s.density, crop: s.crop, mcrop, alt: s.alt };
    const src = s.kind === 'lab' ? { lab: s.id } : { r11: s.id };
    return { ...src, size: s.size, crop: s.crop, mcrop, density: s.density, alt: s.alt };
}

/** #journey: the site's one walkthrough (step rail, screen, caption), the same one feature pages' `walk` sections use. */
function journeyHTML(useCase: UseCaseRecord): string {
    return walkHTML(
        {
            id: 'journey',
            eyebrow: useCase.walkEyebrow,
            title: esc(useCase.walkTitle),
            lede: esc(useCase.walkLede),
            beats: useCase.journeySteps.map((step) => ({
                station: step.station,
                icon: step.icon,
                time: step.time,
                title: esc(step.title),
                text: esc(step.detail),
                // On phones the walk shows `mcrop`, else the whole `crop` (already the panel the step is about).
                pic: picOf(step.shot, step.shot.mcrop ?? step.shot.crop),
                link: { href: resolveRoute(step.featureSlug), label: step.featureLabel },
            })),
        },
        { palette: useCase.palette, sky: useCase.mood },
    );
}

export function R11UseCasePage({ useCase }: { useCase: UseCaseRecord }) {
    const siblings = USE_CASES.filter((item) => item.slug !== useCase.slug);
    const heroShot = useCase.heroShot;
    const hero = heroShot.kind === 'demo' ? null : shot(picOf(heroShot), { eager: true });

    return (
        <R11Layout activeSlug={`use-cases/${useCase.slug}`} mood={useCase.mood}>
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {(useCase.styles ?? []).map((name) => (
                <link key={name} rel="stylesheet" href={`/r11/styles/${name}.css`} />
            ))}
            <style>{`
              .uc-spot-link { display: inline-flex; align-items: center; gap: 6px; margin-top: 20px; font-size: 14.5px; font-weight: 500; color: var(--sun-ink); transition: color .2s; }
              .uc-spot-link:hover { color: var(--fg); }
              .uc-spot-link .arrow { transition: transform .25s var(--ease-out); }
              .uc-spot-link:hover .arrow { transform: translateX(3px); }
              .uc-sibs { display: flex; flex-wrap: wrap; gap: 12px 22px; align-items: center; justify-content: center; border-top: 1px solid var(--line); padding-top: 28px; }
              .uc-sibs__label { font-size: 13.5px; color: var(--fg-3); }
              .uc-cv__fig { margin-top: clamp(28px, 4vw, 48px); }
              .uc-doc { margin-top: 28px; text-align: center; }
              .uc-cv .ed-bn { margin-top: clamp(36px, 4.4vw, 60px); }
              @media (prefers-reduced-motion: reduce) {
                .uc-spot-link .arrow { transition: none !important; }
              }
            `}</style>
            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-dot-icon={useCase.icon} data-size={24} aria-hidden="true" />
                                <span>Use cases</span>
                                <span aria-hidden="true">/</span>
                                <b>{useCase.label}</b>
                            </p>
                            <h1>{useCase.title}</h1>
                            <p className="ed-hero__lede">{useCase.lede}</p>
                            <div className="ed-acts">
                                <button
                                    type="button"
                                    className="btn btn--solid"
                                    data-open-waitlist={`use-case-${useCase.slug}-hero`}
                                >
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href={ZERO_TWO.href} target="_blank" rel="noopener">
                                    <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </div>
                        </div>

                        <figure className="ed-hero__fig">
                            <div
                                className="ed-plate ed-hero__plate"
                                data-palette={useCase.palette}
                                data-disc="0.5,0.12,1.1"
                            >
                                <canvas className="art" aria-hidden="true" />
                                {hero ? (
                                    <div
                                        className="ed-hero__desk"
                                        style={{ '--har': hero.ar.toFixed(4) } as React.CSSProperties}
                                        dangerouslySetInnerHTML={{ __html: hero.html }}
                                    />
                                ) : (
                                    <div
                                        className="ed-hero__stage"
                                        dangerouslySetInnerHTML={{ __html: demoHTML(heroShot.id) }}
                                    />
                                )}
                            </div>
                            <figcaption className="ed-cap">
                                <span>{useCase.heroCaption}</span>
                            </figcaption>
                        </figure>
                    </div>
                </header>

                <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: journeyHTML(useCase) }} />

                {useCase.convergence ? (
                    <section className="ed-sec uc-cv" id="convergence" aria-labelledby="uc-cv-h">
                        <div className="wrap">
                            <div className="ed-head" data-quiet="">
                                <p className="ed-eyebrow">{useCase.convergence.eyebrow}</p>
                                <h2 id="uc-cv-h">{useCase.convergence.title}</h2>
                                <p className="ed-lede">{useCase.convergence.lede}</p>
                            </div>
                            <figure className="ed-spot__fig uc-cv__fig">
                                <div
                                    className="ed-plate ed-spot__stage"
                                    data-palette={useCase.convergence.palette}
                                    data-disc={useCase.convergence.disc || '0.5,0.2,1'}
                                >
                                    <canvas className="art" aria-hidden="true" />
                                    <div
                                        className="ed-spot__pic"
                                        dangerouslySetInnerHTML={{ __html: fitted(picOf(useCase.convergence.shot)) }}
                                    />
                                </div>
                                <figcaption className="ed-cap">
                                    <span>{useCase.convergence.caption}</span>
                                </figcaption>
                            </figure>
                            <ul className="ed-bn" style={{ '--bn-cols': 3 } as React.CSSProperties} data-quiet="">
                                {useCase.convergence.points.map((point) => (
                                    <li key={point.title} className="ed-bn__item">
                                        <div className="ed-bn__head">
                                            <canvas data-dot-icon={point.icon} data-size={22} aria-hidden="true" />
                                            <h3>{point.title}</h3>
                                        </div>
                                        <p>{point.detail}</p>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                ) : null}

                <section className="ed-sec ed-sec--spots" id="spotlights" aria-label="Signature moments">
                    <div className="wrap">
                        <div className="ed-spots">
                            {useCase.spotlights.map((spot, idx) => {
                                const flip = idx % 2 === 1;
                                return (
                                    <article
                                        key={spot.title}
                                        className={`ed-spot${flip ? ' ed-spot--flip' : ''}`}
                                    >
                                        <div className="ed-spot__text" data-quiet="">
                                            <p className="ed-eyebrow">{spot.eyebrow}</p>
                                            <h3>{spot.title}</h3>
                                            <p>{spot.text}</p>
                                            <ul className="ed-spot__pts">
                                                {spot.points.map((pt) => (
                                                    <li key={pt}>{pt}</li>
                                                ))}
                                            </ul>
                                            {spot.fact ? <p className="ed-spot__fact">{spot.fact}</p> : null}
                                            <a className="uc-spot-link" href={resolveRoute(spot.href)}>
                                                <span>{spot.linkLabel}</span>
                                                <span className="arrow" aria-hidden="true">→</span>
                                            </a>
                                        </div>
                                        <figure className="ed-spot__fig">
                                            <div
                                                className="ed-plate ed-spot__stage"
                                                data-palette={spot.palette}
                                                data-disc={spot.disc || '0.5,0.2,1'}
                                            >
                                                <canvas className="art" aria-hidden="true" />
                                                <div
                                                    className="ed-spot__pic"
                                                    dangerouslySetInnerHTML={{ __html: fitted(picOf(spot.shot)) }}
                                                />
                                            </div>
                                            <figcaption className="ed-cap">
                                                <span>{spot.caption}</span>
                                            </figcaption>
                                        </figure>
                                    </article>
                                );
                            })}
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--benefits" id="outcomes" aria-labelledby="uc-outcomes-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">KEY OUTCOMES</p>
                            <h2 id="uc-outcomes-h">What changes when this workflow runs in one place.</h2>
                        </div>
                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as React.CSSProperties} data-quiet="">
                            {useCase.outcomes.map((outcome) => (
                                <li key={outcome.title} className="ed-bn__item ed-bn__item--link">
                                    <a className="ed-bn__link" href={resolveRoute(outcome.href)}>
                                        <div className="ed-bn__head">
                                            <canvas data-dot-icon={outcome.icon} data-size={22} aria-hidden="true" />
                                            <h3>{outcome.title}</h3>
                                        </div>
                                        <p>{outcome.detail}</p>
                                        <span className="ed-bn__jump" aria-hidden="true">→</span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

                <section className="ed-sec ed-sec--gets" id="features" aria-labelledby="uc-features-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">FEATURES USED IN THIS WORKFLOW</p>
                            <h2 id="uc-features-h">Explore every building block behind this setup.</h2>
                            <p className="ed-lede">
                                Adopt the whole loop at once or start with a single capability and add pieces as your
                                workflow grows.
                            </p>
                        </div>
                        <ol className="ed-gets__list" data-quiet="">
                            {useCase.usedFeatures.map((feat) => (
                                <li key={feat.slug}>
                                    <a className="ed-gets__row" href={resolveRoute(feat.slug)}>
                                        <canvas data-dot-icon={feat.icon} data-size={36} aria-hidden="true" />
                                        <b>
                                            {feat.label}
                                            <i className="ed-gets__jump" aria-hidden="true">→</i>
                                        </b>
                                        <span>{feat.why}</span>
                                    </a>
                                </li>
                            ))}
                        </ol>
                        {useCase.setupDocHref ? (
                            <p className="uc-doc">
                                <a className="ed-quiet" href={useCase.setupDocHref}>
                                    <span>Set it up step by step:</span> {useCase.setupDocLabel ?? 'Read the guide'}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </p>
                        ) : null}
                    </div>
                </section>

                {useCase.faq.length > 0 ? (
                    <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="uc-faq-h">
                        <div className="wrap ed-faq">
                            <div className="ed-faq__head" data-quiet="">
                                <p className="ed-eyebrow">FAQ</p>
                                <h2 id="uc-faq-h">Common questions</h2>
                            </div>
                            <div className="ed-faq__list">
                                {useCase.faq.map((item) => (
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
                                            <p>{item.a}</p>
                                        </div>
                                    </details>
                                ))}
                            </div>
                        </div>
                    </section>
                ) : null}

                <section className="ed-sec" style={{ paddingBottom: 88 }} aria-label="Get started and other use cases">
                    <div className="wrap">
                        <div style={{ textAlign: 'center', marginBottom: 48 }}>
                            <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 14 }}>
                                Ready to try this workflow?
                            </h2>
                            <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 24px', fontSize: 17 }}>
                                Join the 0.3 Alpha for the full workflow suite.
                            </p>
                            <div className="ed-acts" style={{ justifyContent: 'center', marginBottom: 24 }}>
                                <button
                                    type="button"
                                    className="btn btn--solid"
                                    data-open-waitlist={`use-case-${useCase.slug}-close`}
                                >
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href={ZERO_TWO.href} target="_blank" rel="noopener">
                                    <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            </div>
                        </div>

                        <nav className="uc-sibs" aria-label="Other use cases">
                            <span className="uc-sibs__label">Other use cases:</span>
                            {siblings.map((sibling) => (
                                <a key={sibling.slug} href={`/use-cases/${sibling.slug}`} className="ed-quiet">
                                    {sibling.label}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            ))}
                        </nav>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
