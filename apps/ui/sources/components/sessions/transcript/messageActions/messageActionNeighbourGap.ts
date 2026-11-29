import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

/** The square every control in a message's action row draws (`MessageActionIconButton`), and so the row's tallest. */
export const MESSAGE_ACTION_BUTTON_PX = 28;
const TALLEST_ACTION_PX = MESSAGE_ACTION_BUTTON_PX;

/**
 * The free vertical gap between a message's action row buttons and the next card's first control.
 *
 * The row lives in the band its message reserves below itself (`transcript.messageGap`), which is shorter
 * than its buttons, so they overhang it into the next card's own inset (`space.s6`). Only what is left of
 * that inset is free, and the row's buttons and the next card's first control split it, each reaching half.
 * Both owners read this one number so their hit areas meet without overlapping.
 */
export function resolveMessageActionNeighbourGapPx(theme: Readonly<{
    space: Readonly<{ s6: number }>;
    transcript: Readonly<{ messageGap: number }>;
}>): number {
    const overhang = Math.max(0, (TALLEST_ACTION_PX - theme.transcript.messageGap) / 2);
    return Math.max(0, theme.space.s6 - overhang);
}

/**
 * Transcript rhythm: the vertical space between two transcript rows is decided here, from both neighbours,
 * and nowhere else.
 *
 * - A **run** is the agent's work drawn as one-line rows: thinking, the Tool calls header, tool rows, the
 *   "+N more" row, the group's end and the live activity line. Run rows draw at one pitch
 *   (`resolveTranscriptRunPitchPx`) with no vertical padding or margin of their own, and stack with **no gap**.
 * - Where a run ends against anything else (prose, the person's message, a card), the run row leaves the
 *   **paragraph gap** (`space.s12` on a phone, `space.s16` wider). Prose directly under an open plan step's
 *   header is that step's body and sits `space.s4` under it.
 * - A row that carries a message action row (the agent's prose, an opened thought, the person's message) keeps
 *   `transcript.messageGap` below itself whatever follows: that band is where its timestamp and actions draw
 *   (`MessageActionRow`). A folded thought draws no action row, so it joins its run (`transcriptRowRhythm.ts`), and `resolveMessageActionNeighbourGapPx` above splits what the
 *   buttons overhang of it. `MessageView` paints that band; it is this rule's third case, not a second rule.
 */
export type TranscriptRhythmRole = 'run' | 'prose' | 'other';
export type TranscriptRhythmLayout = 'phone' | 'desktop';

/** A phone transcript is the window's two smallest breakpoints (below 500 px): the 390 frames of the labs. */
export function resolveTranscriptRhythmLayout(breakpoint: string | undefined): TranscriptRhythmLayout {
    return breakpoint === 'xs' || breakpoint === 'sm' ? 'phone' : 'desktop';
}

/** One run row's height: the page's small control height on a phone, its control height wider. */
export function resolveTranscriptRunPitchPx(layout: TranscriptRhythmLayout): number {
    return layout === 'phone' ? HAPPIER_PAGE_METRICS.smallControlHeightPx : HAPPIER_PAGE_METRICS.controlHeightPx;
}

/**
 * The space a run row leaves below itself: none against the next run row, the paragraph gap against anything else,
 * except an open fold header (a plan step) over its own prose, which leaves `s4`: the prose is that row's body.
 */
export function resolveTranscriptRunRowTrailingGapPx(input: Readonly<{
    next: TranscriptRhythmRole | null;
    layout: TranscriptRhythmLayout;
    space: Readonly<{ s4: number; s12: number; s16: number }>;
    /** This row is an open fold header whose body follows it (an expanded plan step). */
    opensBody?: boolean;
}>): number {
    if (input.next === 'run') return 0;
    if (input.opensBody === true && input.next === 'prose') return input.space.s4;
    return input.layout === 'phone' ? input.space.s12 : input.space.s16;
}
