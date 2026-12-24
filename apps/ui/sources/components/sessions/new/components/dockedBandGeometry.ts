import { SCRIM_RAMP_UNDERLAP } from '@/components/ui/overlays/progressiveScrimFalloff';

/**
 * The band's ramp around the docked new-session composer, on every width (owner 2026-12-15, reversing 2026-11-11
 * item 20 / New bot 02): the band is seated on the card itself and dissolves upward from its edge over this ramp,
 * across its whole width. Long and soft, so what a draft stacks above its card (a Bot's name, face and purpose,
 * the draft's actions) stands in the dissolve, frosted enough to read over a busy page, and the band has no edge to
 * see over Home's cards or a transcript. It never dissolves sideways: that split page rows into sharp and blurred
 * halves (orchestrator 2026-12-15).
 */
export const DOCKED_BAND_RAMP_HEIGHT = 240;

/**
 * The ramp over the page the dock stands on. Where the page keeps its own bottom bar, that bar stands directly on the
 * dock: the frost stays within the dock (`cardTop`, the card's offset in it), so the page's actions read sharp.
 * A tall stack (a machine being created, with its steps) lengthens the ramp: its top row stands no farther than halfway.
 */
export function dockedBandRampHeight(cardTop: number, pageBarShown: boolean): number {
    return pageBarShown ? cardTop + SCRIM_RAMP_UNDERLAP
        : Math.max(DOCKED_BAND_RAMP_HEIGHT, 2 * (cardTop + SCRIM_RAMP_UNDERLAP));
}

/** How far the frost rises above the dock's top edge. */
export function dockedBandRise(cardTop: number, pageBarShown: boolean): number {
    return Math.max(0, dockedBandRampHeight(cardTop, pageBarShown) - SCRIM_RAMP_UNDERLAP - cardTop);
}
