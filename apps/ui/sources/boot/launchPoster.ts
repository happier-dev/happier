import { glyphPitch, loadingMarkRadius, loadingMarkSize } from '@happier-dev/brand/glyph-scene';

/**
 * The HTML shell's poster (`public/index.html`, `#launch-planet`): the Loading mark's Still frame, which the page shows
 * by CSS alone once the Loading moment's grace has passed without the app's code (at once under reduced motion). The
 * launch curtain decides once, as it mounts, what becomes of it: a poster already showing is carried on, and the live
 * mark continues from its very frame; a poster still in its grace never shows.
 */
const POSTER_ID = 'launch-planet';

/**
 * Where the curtain's Loading mark stands in a `width` × `height` window: the centre of the poster's box, whose corner
 * the shell rounds down onto the glyph grid (`round(down, 50% - 160px, 8px)` and 16px). On that grid the live mark
 * draws the poster's very cells.
 */
export function launchMarkOrigin(width: number, height: number): Readonly<{ cx: number; cy: number; R: number }> {
    const half = loadingMarkSize / 2;
    const corner = (extent: number, pitch: number) => Math.floor((extent / 2 - half) / pitch) * pitch;
    return { cx: corner(width, glyphPitch[0]) + half, cy: corner(height, glyphPitch[1]) + half, R: loadingMarkRadius };
}

/** The shell's poster if it is on screen now (its grace has passed, or reduced motion shows it at once). */
export function readShowingLaunchPoster(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const poster = document.getElementById(POSTER_ID);
    if (!poster || poster.getClientRects().length === 0) return null;
    return Number(getComputedStyle(poster).opacity) > 0 ? poster : null;
}

/** The poster will not be shown: the curtain's own mark follows its grace instead. */
export function withdrawLaunchPoster(): void {
    if (typeof document !== 'undefined') document.getElementById(POSTER_ID)?.remove();
}

/**
 * Moves the shell's poster into `host`, in the same place, keeping the point its fade-in had reached: a moved element
 * starts its CSS animation over, which would hide it again for the grace.
 */
export function carryLaunchPoster(host: HTMLElement): void {
    const poster = document.getElementById(POSTER_ID);
    if (!poster || poster.parentElement === host) return;
    const reached = poster.getAnimations?.()[0]?.currentTime ?? null;
    host.appendChild(poster);
    const restarted = poster.getAnimations?.()[0];
    if (restarted && reached !== null) restarted.currentTime = reached;
}

/** Settles once a poster still fading in is whole; at once where nothing fades (reduced motion, no poster, phones). */
export async function launchPosterWhole(): Promise<void> {
    if (typeof document === 'undefined') return;
    await document.getElementById(POSTER_ID)?.getAnimations?.()[0]?.finished;
}
