import { useEffect } from 'react';

/** What only one story moves with a script of its own: scenes/stories/<slug>/play.js, `play(stage)`. */
const PLAYS = import.meta.glob<{ play: (stage: Element) => void }>('../scenes/stories/*/play.js');

/** Starts the stage of a use case told as a story (UseCaseStory). Everything it shows is already in the page. */
export function R11StoryIsland({ slug }: { slug: string }) {
    useEffect(() => {
        const root = document.querySelector('[data-story]');
        if (!root) return;
        void import('../scenes/stories/stage.js').then((m) => m.mount(root));
        const week = document.querySelector('[data-week]');
        if (week) void import('../scenes/stories/week.js').then((m) => m.mount(week));
        void PLAYS[`../scenes/stories/${slug}/play.js`]?.().then((m) => m.play(root.querySelector('.st__stage')!));
    }, [slug]);
    return null;
}
