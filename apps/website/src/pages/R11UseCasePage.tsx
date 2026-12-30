import type React from 'react';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11StoryIsland } from '../r11/components/R11StoryIsland';
import { UseCaseStory } from '../r11/components/UseCaseStory';
import { UseCaseWeek } from '../r11/components/UseCaseWeek';
import { STORIES } from '../r11/scenes/stories';
import { USE_CASES, USE_CASE_GROUPS, type UseCaseRecord, type UseCaseShot } from '../r11/useCases';
import { fitted, heroFigureHTML, spotlightsHTML } from '../r11/editorialRenderer';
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
    const frames = (s.phone ?? []).map(({ id, height }) => {
        const all = [0, 0, 972, height * 3];
        return { r11: id, size: [972, height * 3], crop: all, mcrop: all, density: 3, alt: s.alt };
    });
    const narrow = frames.length > 1 ? { pair: frames } : frames[0];
    return { ...src, size: s.size, crop: s.crop, mcrop, density: s.density, alt: s.alt, ...(narrow && { narrow }) };
}

/** #steps: the use case as a how-to, one ordered list of steps on the shared spotlight renderer (editorialRenderer
 *  `spotlightsHTML({ ordered: true })`), the picture side alternating on wide screens and each heading above its figure on
 *  phones. */
function stepsHTML(useCase: UseCaseRecord): string {
    return spotlightsHTML(
        {
            id: 'steps',
            ordered: true,
            eyebrow: useCase.stepsEyebrow,
            title: esc(useCase.stepsTitle),
            lede: esc(useCase.stepsLede),
            items: useCase.steps.map((step) => ({
                title: esc(step.title),
                text: esc(step.detail),
                pic: picOf(step.shot),
                cap: step.caption,
                link: { href: resolveRoute(step.featureSlug), label: step.featureLabel },
            })),
        },
        { palette: useCase.palette, sky: useCase.mood },
    );
}

/** The story's two further ideas after the steps, on the same spotlight renderer. */
function spotlightsOf(useCase: UseCaseRecord): string {
    if (!useCase.spotlights) return '';
    return spotlightsHTML(
        {
            id: 'spotlights',
            label: 'Signature moments',
            items: useCase.spotlights.map((spot) => ({
                eyebrow: spot.eyebrow,
                title: esc(spot.title),
                text: esc(spot.text),
                points: spot.points.map(esc),
                fact: spot.fact ? esc(spot.fact) : undefined,
                cap: spot.caption,
                palette: spot.palette,
                disc: spot.disc,
                pic: picOf(spot.shot),
                link: { href: resolveRoute(spot.href), label: `${spot.linkLabel} →` },
            })),
        },
        { palette: useCase.palette, sky: useCase.mood },
    );
}

/** A title in its two lines (`\n`), so a phone and a wide screen break it at the thought. */
const TwoLines = ({ text }: { text: string }) => text.split('\n').map((line, i) => (i ? [<br key="br" />, line] : line));

/** The way on from a story: every other use case, under the kind of work it is. */
function OtherStories({ slug }: { slug: string }) {
    return (
        <nav className="st-more" aria-label="Other use cases">
            {USE_CASE_GROUPS.map((group) => (
                <div key={group.id}>
                    <b>{group.label}</b>
                    <ul>
                        {group.slugs.filter((s) => s !== slug).map((s) => (
                            <li key={s}><a href={`/use-cases/${s}`}>{USE_CASES.find((u) => u.slug === s)?.label}</a></li>
                        ))}
                    </ul>
                </div>
            ))}
        </nav>
    );
}

export function R11UseCasePage({ useCase }: { useCase: UseCaseRecord }) {
    const siblings = USE_CASES.filter((item) => item.slug !== useCase.slug);
    const heroShot = useCase.heroShot;
    // Told as one story (scenes/stories/<slug>) or, until it is, as the how-to below.
    const story = STORIES[useCase.slug];
    // The shared hero figure (editorialRenderer `heroFigureHTML`, as on the feature pages): a capture, with the story's phone in
    // front of it when it has one, or the story's demo as the hero's stage.
    const heroFig = story ? '' : heroFigureHTML(
        heroShot.kind === 'demo'
            ? { stage: demoHTML(heroShot.id), cap: useCase.heroCaption }
            : { desk: picOf(heroShot), phone: useCase.heroPhone, cap: useCase.heroCaption },
        { palette: useCase.palette },
    );

    return (
        <R11Layout activeSlug={`use-cases/${useCase.slug}`} mood={useCase.mood}>
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {(useCase.styles ?? []).map((name) => (
                <link key={name} rel="stylesheet" href={`/r11/styles/${name}.css`} />
            ))}
            {story ? (
                <>
                    <link rel="stylesheet" href="/r11/styles/shared/scenes.css" />
                    <link rel="stylesheet" href="/r11/styles/shared/story.css" />
                    <link rel="stylesheet" href={`/r11/styles/use-cases/${useCase.slug}.css`} />
                </>
            ) : null}
            <style>{`
              .uc-sibs { display: flex; flex-wrap: wrap; gap: 12px 22px; align-items: center; justify-content: center; border-top: 1px solid var(--line); padding-top: 28px; }
              .uc-sibs__label { font-size: 13.5px; color: var(--fg-3); }
              .uc-cv__fig { margin-top: clamp(28px, 4vw, 48px); }
              .ed .uc-doc { margin-top: 28px; text-align: center; }
              .uc-cv .ed-bn { margin-top: clamp(36px, 4.4vw, 60px); }
            `}</style>
            <div className={story ? `ed ed--scenes ed--story ed--uc-${useCase.slug}` : 'ed'} id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-dot-icon={useCase.icon} data-size={24} aria-hidden="true" />
                                <span>Use cases</span>
                                <span aria-hidden="true">/</span>
                                <b>{useCase.label}</b>
                            </p>
                            <h1>{story ? <TwoLines text={story.title} /> : useCase.title}</h1>
                            <p className="ed-hero__lede">{story ? story.lede : useCase.lede}</p>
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

                        <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: heroFig }} />
                    </div>
                </header>

                {story ? (
                    <UseCaseStory useCase={useCase} story={story} figure={(shot) => fitted(picOf(shot))} hrefOf={resolveRoute} />
                ) : (
                    <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: stepsHTML(useCase) }} />
                )}

                {story && useCase.more ? <UseCaseWeek more={useCase.more} /> : null}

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

                {useCase.spotlights ? (
                    <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: spotlightsOf(useCase) }} />
                ) : null}

                <section className="ed-sec ed-sec--benefits" id="outcomes" aria-labelledby="uc-outcomes-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            {story ? null : <p className="ed-eyebrow">KEY OUTCOMES</p>}
                            <h2 id="uc-outcomes-h">{story ? useCase.title : 'What changes when this workflow runs in one place.'}</h2>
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
                            {story ? null : <p className="ed-eyebrow">FEATURES USED IN THIS WORKFLOW</p>}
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
                                {story ? null : <p className="ed-eyebrow">FAQ</p>}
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
                                {story ? story.close : 'Ready to try this workflow?'}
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

                        {story ? <OtherStories slug={useCase.slug} /> : <nav className="uc-sibs" aria-label="Other use cases">
                            <span className="uc-sibs__label">Other use cases:</span>
                            {siblings.map((sibling) => (
                                <a key={sibling.slug} href={`/use-cases/${sibling.slug}`} className="ed-quiet">
                                    {sibling.label}
                                    <span className="arrow" aria-hidden="true">→</span>
                                </a>
                            ))}
                        </nav>}
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
            {story ? <Island name="r11-story" component={R11StoryIsland} props={{ slug: useCase.slug }} /> : null}
        </R11Layout>
    );
}
