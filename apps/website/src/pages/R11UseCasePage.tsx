import type React from 'react';
import { InstallCommand } from '../components/InstallCommand';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { USE_CASES, type UseCaseRecord, type UseCaseShot } from '../r11/useCases';
import { walkHTML } from '../r11/editorialRenderer';

function resolveRoute(slug: string): string {
    return slug.startsWith('/') ? slug : `/features/${slug}`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** A use-case shot as the editorial renderer's picture: real captures, lab exports and media exports keep their crops. */
function picOf(shot: UseCaseShot) {
    // On phones the walk shows `mcrop`, else the whole `crop` (already the panel the step is about).
    const mcrop = shot.mcrop ?? shot.crop;
    if (shot.kind === 'real') return { real: shot.id, crop: shot.crop, mcrop, alt: shot.alt };
    const src = shot.kind === 'lab' ? { lab: shot.id } : { r11: shot.id };
    return { ...src, size: shot.size, crop: shot.crop, mcrop, density: shot.density, alt: shot.alt };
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
                pic: picOf(step.shot),
                link: { href: resolveRoute(step.featureSlug), label: step.featureLabel },
            })),
        },
        { palette: useCase.palette, sky: useCase.mood },
    );
}

function getShotMeta(shot: UseCaseShot) {
    // Real captures default to the app window (editorialRenderer.ts WIN = [318, 222, 2244, 1400] on 2880x1800);
    // lab and media exports default to the whole image. `crop` narrows either to the part the text is about.
    const dir = shot.kind === 'real' ? '/r11/real/' : shot.kind === 'media' ? '/r11/media/' : '/r11/assets/lab/';
    const [sw, sh] = shot.kind === 'real' ? [2880, 1800] : shot.size;
    const [x, y, w, h] = shot.crop ?? (shot.kind === 'real' ? [318, 222, 2244, 1400] : [0, 0, sw, sh]);
    return {
        darkSrc: `${dir}${shot.id}-dark.webp`,
        lightSrc: `${dir}${shot.id}-light.webp`,
        width: sw,
        height: sh,
        ar: w / h,
        natW: Math.round(w / (shot.kind === 'real' ? 2 : shot.density ?? 2)),
        dataCap: shot.kind === 'real' ? shot.id : 'lab',
        style: {
            '--ar': (w / h).toFixed(4),
            '--cw': (w / sw).toFixed(5),
            '--ch': (h / sh).toFixed(5),
            '--cx': (x / sw).toFixed(5),
            '--cy': (y / sh).toFixed(5),
        } as React.CSSProperties,
        isLab: shot.kind === 'lab',
    };
}

function ShotFrame({ shot, eager = false }: { shot: UseCaseShot; eager?: boolean }) {
    const meta = getShotMeta(shot);
    return (
        <div
            className="cap win ed-shot"
            data-cap={meta.dataCap}
            data-armed=""
            role="img"
            aria-label={shot.alt}
            style={meta.style}
        >
            <img
                className="t-dark"
                src={meta.darkSrc}
                alt=""
                width={meta.width}
                height={meta.height}
                decoding="async"
                loading={eager ? 'eager' : 'lazy'}
            />
            <img
                className="t-light"
                src={meta.lightSrc}
                alt=""
                width={meta.width}
                height={meta.height}
                decoding="async"
                loading={eager ? 'eager' : 'lazy'}
            />
        </div>
    );
}

export function R11UseCasePage({ useCase }: { useCase: UseCaseRecord }) {
    const siblings = USE_CASES.filter((item) => item.slug !== useCase.slug);
    const heroMeta = getShotMeta(useCase.heroShot);

    return (
        <R11Layout activeSlug={`use-cases/${useCase.slug}`} mood={useCase.mood}>
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <style>{`
              .uc-spot-link { display: inline-flex; align-items: center; gap: 6px; margin-top: 20px; font-size: 14.5px; font-weight: 500; color: var(--sun-ink); transition: color .2s; }
              .uc-spot-link:hover { color: var(--fg); }
              .uc-spot-link .arrow { transition: transform .25s var(--ease-out); }
              .uc-spot-link:hover .arrow { transform: translateX(3px); }
              .uc-sibs { display: flex; flex-wrap: wrap; gap: 12px 22px; align-items: center; justify-content: center; border-top: 1px solid var(--line); padding-top: 28px; }
              .uc-sibs__label { font-size: 13.5px; color: var(--fg-3); }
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
                                <a className="ed-quiet" href="/download">
                                    <span>Prefer the stable release?</span> Download 0.2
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
                                <div
                                    className="ed-hero__desk"
                                    style={{ '--har': heroMeta.ar.toFixed(4) } as React.CSSProperties}
                                >
                                    <ShotFrame shot={useCase.heroShot} eager />
                                </div>
                            </div>
                            <figcaption className="ed-cap">
                                <span>{useCase.heroCaption}</span>
                                {heroMeta.isLab ? <span className="ed-labtag">0.3 design preview</span> : null}
                            </figcaption>
                        </figure>
                    </div>
                </header>

                <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: journeyHTML(useCase) }} />

                <section className="ed-sec ed-sec--spots" id="spotlights" aria-label="Signature moments">
                    <div className="wrap">
                        <div className="ed-spots">
                            {useCase.spotlights.map((spot, idx) => {
                                const meta = getShotMeta(spot.shot);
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
                                                <div className="ed-spot__pic">
                                                    <div
                                                        className="ed-fit"
                                                        style={
                                                            {
                                                                '--ar': meta.ar.toFixed(4),
                                                                '--nat-w': String(meta.natW),
                                                            } as React.CSSProperties
                                                        }
                                                    >
                                                        <ShotFrame shot={spot.shot} />
                                                    </div>
                                                </div>
                                            </div>
                                            <figcaption className="ed-cap">
                                                <span>{spot.caption}</span>
                                                {meta.isLab ? <span className="ed-labtag">0.3 design preview</span> : null}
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
                                Join the 0.3 Alpha for the full workflow suite, or install 0.2 today with one command.
                            </p>
                            <div className="ed-acts" style={{ justifyContent: 'center', marginBottom: 24 }}>
                                <button
                                    type="button"
                                    className="btn btn--solid"
                                    data-open-waitlist={`use-case-${useCase.slug}-close`}
                                >
                                    Join 0.3 Alpha
                                </button>
                                <a className="btn btn--ghost" href="/download">
                                    Download 0.2 →
                                </a>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'center' }}>
                                <Island name="install-command" component={InstallCommand} />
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
