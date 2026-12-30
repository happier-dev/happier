import { STORIES } from '../scenes/stories';
import { cardURL } from '../scenes/stories/cards.js';
import type { UseCaseMore } from '../useCases';

const slugOf = (href: string) => href.split('/use-cases/')[1] ?? '';

/** What else the same person can do, after the story (#more): one sentence for each, with the small moving picture of the use case it leads to
 *  (scenes/stories/cards.js, played by week.js). A link to another page stands there without a picture. */
export function UseCaseWeek({ more }: { more: UseCaseMore }) {
    return (
        <section className="ed-sec st-week" id="more" aria-labelledby="uc-more-h">
            <div className="wrap">
                <div className="ed-head" data-quiet="">
                    <h2 id="uc-more-h">{more.title}</h2>
                    <p className="ed-lede">{more.lede}</p>
                </div>
                <ul data-week="">
                    {more.items.map((item) => (
                        <li key={item.href}>
                            <a href={item.href}>
                                {STORIES[slugOf(item.href)] ? <span className="st-week__pic"><img src={cardURL(slugOf(item.href))} alt="" width="640" height="400" loading="lazy" decoding="async" /></span> : null}
                                <span className="st-week__t"><small>{item.when}</small><b>{item.text}</b></span>
                            </a>
                        </li>
                    ))}
                </ul>
            </div>
        </section>
    );
}
