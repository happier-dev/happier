// Every use case that is told as a story. A folder here with a story.js is that use case's page (R11UseCasePage); without one the use case
// keeps its how-to page. Read only by the server: the drawings never reach the browser as code. How to make one:
// .project/tmp/website-personas-1209/all-features-1229/use-cases/HOW-TO.md

import type { UseCaseShot } from '../../useCases';

/** The part of the world that has to be seen, in the drawing's own units: x, y, width, height. `phone` when a phone should come closer. */
export type StoryView = { focus: Box; phone?: Box };
type Box = readonly [number, number, number, number];

/** What happens in the world while one step of the use case (useCases.ts, same order) is read. */
export type StoryStep = StoryView & {
    /** The hour in the story. */
    at: string;
    /** What the person does, in the world's words: one or two sentences. */
    says: string;
    /** What differs from the step's picture in useCases.ts: usually a `crop` that can be read in a narrow card, or another capture. */
    shot?: Partial<Exclude<UseCaseShot, { kind: 'demo' }>>;
    /** One quiet line under the picture, when it shows another moment than the world does. */
    caption?: string;
};

export type Story = {
    /** The opening: what the visitor gets, in two short lines. */
    title: string;
    lede: string;
    /** Said to somebody who can't see the world. */
    alt: string;
    /** The first screen, before anything is read, and the same place while the story is introduced. */
    open: StoryView;
    intro: StoryView;
    steps: readonly StoryStep[];
    /** What the person has at the end that wasn't there before. */
    end: StoryView & { at: string; title: string; text: string };
    /** The heading over the last button. */
    close: string;
    /** The drawing's inner SVG, and the words and buttons on it (parts.js). */
    world: string;
    over: string;
};

const found = import.meta.glob<{ default: Story }>('./*/story.js', { eager: true });

export const STORIES: Readonly<Record<string, Story>> = Object.fromEntries(Object.entries(found).map(([path, m]) => [path.split('/')[1], m.default]));
