import type { Story, StoryView } from '../scenes/stories';
import type { UseCaseRecord, UseCaseShot } from '../useCases';

const boxOf = (view: StoryView) => ({ 'data-focus': view.focus.join(' '), 'data-phone': view.phone?.join(' ') });

/**
 * A use case as one story (#steps): the world stays on stage while its steps pass over it, each with what the person does, how it is done in
 * Happier, and the real screen. The words of a step stay in useCases.ts; the world and what happens in it come from scenes/stories/<slug>.
 */
export function UseCaseStory({ useCase, story, figure, hrefOf }: {
    useCase: UseCaseRecord;
    story: Story;
    figure: (shot: UseCaseShot) => string;
    hrefOf: (slug: string) => string;
}) {
    const last = useCase.steps.length + 1;
    return (
        <section className="st" id="steps" data-story="" aria-labelledby="steps-h">
            <div className="st__stage" data-at="0" data-been="0" {...boxOf(story.open)}>
                <svg className="st__world" viewBox={story.open.focus.join(' ')} preserveAspectRatio="xMidYMid slice" role="img" aria-label={story.alt} dangerouslySetInnerHTML={{ __html: story.world }} />
                <div className="st__over" dangerouslySetInnerHTML={{ __html: story.over }} />
            </div>
            <div className="st__track">
                <div className="st__place" data-step="0" {...boxOf(story.intro)}>
                    <div className="st__card st__card--words">
                        <h2 id="steps-h">{useCase.stepsTitle}</h2>
                        <p>{useCase.stepsLede}</p>
                    </div>
                </div>
                <ol className="st__steps">
                    {useCase.steps.map((step, i) => {
                        const scene = story.steps[i];
                        // One picture for every width: a phone and the card beside the world are equally narrow.
                        const shot = step.shot.kind === 'demo' ? step.shot : ({ ...step.shot, crop: step.shot.mcrop ?? step.shot.crop, ...scene.shot, mcrop: undefined, phone: undefined } as UseCaseShot);
                        return (
                            <li key={step.title} id={`step-${i + 1}`} className="st__place" data-step={i + 1} {...boxOf(scene)}>
                                <article className="st__card">
                                    <p className="st__when"><span>Step {i + 1}</span><b>{scene.at}</b></p>
                                    <h3>{step.title}</h3>
                                    <p className="st__says">{scene.says}</p>
                                    <figure className="st__pic">
                                        <div dangerouslySetInnerHTML={{ __html: figure(shot) }} />
                                        {scene.caption ? <figcaption>{scene.caption}</figcaption> : null}
                                    </figure>
                                    <p className="st__how">{step.detail}</p>
                                    <a className="ed-quiet" href={hrefOf(step.featureSlug)}>{step.featureLabel} <span className="arrow" aria-hidden="true">→</span></a>
                                </article>
                            </li>
                        );
                    })}
                </ol>
                <div className="st__place" id="ending" data-step={last} {...boxOf(story.end)}>
                    <div className="st__card st__card--words">
                        <p className="st__when"><b>{story.end.at}</b></p>
                        <h2>{story.end.title}</h2>
                        <p>{story.end.text}</p>
                    </div>
                </div>
            </div>
        </section>
    );
}
