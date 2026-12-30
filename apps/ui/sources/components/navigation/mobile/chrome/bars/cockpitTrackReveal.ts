/**
 * Where a scrolling phone bar's track scrolls so its selected tab is whole and clear of the edge fade (Plan 30 §457).
 * Null when it already is, so the track stays where it opened, at its start. The selected tab is always fully
 * visible: a selected tab the start shows only partly (the track's peek) moves the track to show it whole
 * (UI refinements 11-19 ruling a). The track then starts on a whole tab (tabs share one width): moved only "just
 * enough", the tab before the selected one was cut through its glyph beside the fixed first tab
 * (ARTIFACTS-STORAGE-ACCEPT-1120 fix 10).
 */
export function resolveCockpitTrackRevealX(input: Readonly<{ x: number; width: number; offset: number; viewport: number; fade: number;
    /** The tabs' whole width: scrolled to its end the last tab sits flush and the tab before it peeks (ORCH-TOP D2). */
    content?: number }>): number | null {
    const start = input.x - input.fade;
    const end = input.x + input.width + input.fade;
    const last = input.content === undefined ? Number.POSITIVE_INFINITY : Math.max(0, input.content - input.viewport);
    let snapped: number;
    if (start < input.offset) snapped = Math.floor(start / input.width) * input.width;
    else if (end > input.offset + input.viewport) snapped = Math.ceil((end - input.viewport) / input.width) * input.width;
    else return null;
    if (input.width <= input.viewport) {
        snapped = Math.min(input.x, Math.max(input.x + input.width - input.viewport, snapped));
    }
    return Math.min(last, Math.max(0, snapped));
}

/**
 * The track's edge fade (ORCH-TOP D2 ruling, 11-29): a quarter of the tab glyph, so the half tab that peeks keeps the
 * near half of its visible glyph crisp and reads as a tab, not an empty slot. A 16 pt fade swallowed the ~12 pt of
 * glyph a half tab shows.
 */
export function resolveCockpitTrackFadePx(input: Readonly<{ glyph: number }>): number {
    return input.glyph / 4;
}

/**
 * What the track brings into view: the selected tab. Null for the first tab and for More, which both stand
 * outside the track, and for an item behind More, which moves nothing (owner 11-10).
 */
export function resolveCockpitTrackRevealTarget(tabIds: readonly string[], activeId: string): string | null {
    if (tabIds[0] === activeId) return null;
    return tabIds.includes(activeId) ? activeId : null;
}

/**
 * How wide a scrolling phone bar's visible track is: whole tabs at their own width (the spacing of every other bar,
 * owner 11-15 MOBILE-FIX-1115 H1) plus the leading half of the next tab, so the overflow visibly peeks instead of
 * ending at a hard edge or a sliver (owner 11-18). With no room for a peek beside one tab, one whole tab. The capsule
 * takes back the remainder. Null until the room is measured.
 */
export function resolveCockpitTrackViewportWidth(input: Readonly<{ room: number; minWidth: number }>): number | null {
    if (!(input.room > 0) || !(input.minWidth > 0)) return null;
    const peek = input.minWidth / 2;
    const whole = Math.floor((input.room - peek) / input.minWidth);
    return whole >= 1 ? whole * input.minWidth + peek : Math.min(input.room, input.minWidth);
}
