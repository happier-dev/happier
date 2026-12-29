import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { R11PageClose } from '../r11/components/R11PageClose';
import { STORIES } from '../r11/scenes/stories';
import { cardSay, cardURL, MOMENTS } from '../r11/scenes/stories/cards.js';
import { USE_CASES, USE_CASE_GROUPS, type UseCaseRecord } from '../r11/useCases';

const bySlug = new Map(USE_CASES.map((uc) => [uc.slug, uc]));
/** What a card or a globe says: the story's own two lines, or the record's title while the story isn't told. */
const titleOf = (uc: UseCaseRecord) => STORIES[uc.slug]?.title.replace('\n', ' ') ?? uc.title;

/** The worlds in the globes, by how well they stand in a round glass. The one in the middle is shaken first. */
const SHELF = ['client-review', 'solo-builders', 'design-to-code', 'shop-without-code', 'voice-guides-you', 'it-support', 'ten-minutes', 'without-typing', 'connect-your-assistant'];
const FLAKES = Array.from({ length: 26 }, (_, i) => ({ '--x': `${(i * 37) % 92 + 4}%`, '--d': `${((i * 0.37) % 1.2).toFixed(2)}s`, '--s': `${4 + (i % 3) * 2}px` }) as React.CSSProperties);

/**
 * /use-cases: which of these people are you? A shelf of snow globes, each with the real world of one story in it, then every use case as a card,
 * sorted by who you are (useCases.ts USE_CASE_GROUPS; each group's id is its anchor, `/use-cases#teams`). The pictures are the stories' own
 * (scenes/stories/cards.js); a use case without a story or without its picture stands there as a globe that is still snowing. pages/use-cases.js brings them to life.
 */
export function R11UseCasesIndexPage() {
    const shelf = SHELF.filter((slug) => STORIES[slug] && bySlug.has(slug)), first = bySlug.get(shelf[Math.floor(shelf.length / 2)]);
    return (
        <R11Layout activeSlug="use-cases" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/shared/scenes.css" />
            <link rel="stylesheet" href="/r11/styles/use-cases/index.css" />
            <div className="ed ed--scenes ed--ucs" id="main">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <h1>Which one<br />is you?</h1>
                            <p className="ed-hero__lede">
                                {USE_CASES.length} people, each with one job from start to finish, on their own computers or with Happier Cloud. Shake a globe.
                            </p>
                        </div>
                    </div>
                    <div className="gl" data-globes="">
                        <ul className="gl__shelf">
                            {shelf.map((slug, i) => (
                                <li key={slug}>
                                    <button type="button" className="gl__g" data-title={titleOf(bySlug.get(slug)!)} data-href={`/use-cases/${slug}`} aria-label={`Shake: ${titleOf(bySlug.get(slug)!)}`} style={{ '--i': i } as React.CSSProperties}>
                                        <span className="gl__glass"><img src={cardURL(slug)} alt="" width="640" height="400" style={slug === 'design-to-code' ? { objectPosition: '92% 50%' } : undefined} />{FLAKES.map((style, n) => <i key={n} style={style} />)}</span>
                                        <span className="gl__base" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {first ? <p className="gl__say"><a href={`/use-cases/${first.slug}`}><b>{titleOf(first)}</b><span className="arrow" aria-hidden="true">→</span></a></p> : null}
                    </div>
                    <nav className="wrap uc-who" aria-label="Who you are">
                        {USE_CASE_GROUPS.map((group) => <a key={group.id} href={`#${group.id}`}>{group.label}</a>)}
                    </nav>
                </header>

                {USE_CASE_GROUPS.map((group) => (
                    <section key={group.id} id={group.id} className="ed-sec uc-sec" aria-labelledby={`ucg-${group.id}`}>
                        <div className="wrap">
                            <div className="ed-head" data-quiet="">
                                <h2 id={`ucg-${group.id}`}>{group.label}</h2>
                                <p className="ed-lede">{group.say}</p>
                            </div>
                            <ul className="uc-cards">
                                {group.slugs.map((slug) => <Card key={slug} useCase={bySlug.get(slug)!} />)}
                            </ul>
                        </div>
                    </section>
                ))}

                <template data-snowing=""><Snowing /></template>
                <R11PageClose
                    title="Yours isn’t here? Tell it to an agent."
                    text="Every job above runs on your own subscriptions and hardware, with Happier Cloud or a Home you host."
                    waitlist="use-cases-close"
                    secondary={{ href: '/features', label: 'Browse all features' }}
                />
            </div>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'use-cases' }} />
        </R11Layout>
    );
}

/** Where a world belongs that can't be seen: its story isn't told yet, or its picture is missing (pages/use-cases.js puts it there). */
const Snowing = () => <span className="uc-card__snow"><span>{FLAKES.map((style, n) => <i key={n} style={style} />)}</span></span>;

function Card({ useCase }: { useCase: UseCaseRecord }) {
    const story = STORIES[useCase.slug], say = story && cardSay(story, MOMENTS[useCase.slug]);
    return (
        <li className="uc-card">
            <a href={`/use-cases/${useCase.slug}`}>
                <span className="uc-card__pic" data-story={story ? '' : undefined}>
                    {story ? <img src={cardURL(useCase.slug)} alt="" width="640" height="400" loading="lazy" decoding="async" />
                        : <Snowing />}
                    {say ? <span className="uc-card__say" aria-hidden="true" style={{ '--x': `${say.x.toFixed(1)}%`, '--y': `${say.y.toFixed(1)}%` } as React.CSSProperties}>{say.text}</span> : null}
                </span>
                <h3>{titleOf(useCase)}</h3>
                <p>{useCase.summary}</p>
            </a>
        </li>
    );
}
