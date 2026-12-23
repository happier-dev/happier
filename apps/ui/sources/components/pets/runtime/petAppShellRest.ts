import type { SessionCockpitComposerRect } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { frameRectsOverlap, resolveFloatingFrameRect, type FrameRect } from '@happier-dev/plugin-ui/presentation';

export const APP_SHELL_PET_MARGIN = 24;

type Size = Readonly<{ width: number; height: number }>;
/** The pet's place as a move from its bottom right corner. */
export type PetDragOffset = Readonly<{ x: number; y: number }>;

/**
 * Where the pet rests: the place it was left in (its corner, until a person moves it), or the nearest place clear
 * of every composer on screen and of a phone's bottom bar. The place it was left in is kept, so the pet returns when
 * they go.
 */
export function resolvePetAppShellRest(input: Readonly<{
    viewport: Size;
    offset: PetDragOffset;
    sprite: Size;
    /** The pet with its activity tray beside or above it; the sprite alone without one. */
    companion: Size;
    /** How far up the drawn companion reaches: its sprite, or the top of the tray above it. */
    companionReachPx: number;
    composerRects: readonly SessionCockpitComposerRect[];
    /** A phone's bottom bar, with the New button at its end; 0 without one. */
    bottomBarHeight: number;
    /** The widest a centred composer gets; the room beside it is free. */
    composerMaxWidth: number;
    keyboardHeight: number;
}>): Readonly<{ offset: PetDragOffset; aboveComposerPx: number }> {
    const { viewport, offset, sprite } = input;
    const right = viewport.width - APP_SHELL_PET_MARGIN;
    const bottom = viewport.height - APP_SHELL_PET_MARGIN;
    const availableRect = { x: APP_SHELL_PET_MARGIN, y: APP_SHELL_PET_MARGIN,
        width: right - APP_SHELL_PET_MARGIN, height: bottom - APP_SHELL_PET_MARGIN };
    // Composers are measured at rest; an open keyboard lifts the ones it would cover onto itself.
    const composers = input.composerRects.map((rect): FrameRect => {
        const width = rect.centred ? Math.min(rect.width, input.composerMaxWidth) : rect.width;
        return { x: rect.x + (rect.width - width) / 2, width, height: rect.height,
            y: Math.min(rect.y, viewport.height - input.keyboardHeight - rect.height) };
    });
    const avoidRects = input.bottomBarHeight > 0 ? [...composers,
        { x: 0, y: viewport.height - input.bottomBarHeight, width: viewport.width, height: input.bottomBarHeight }] : composers;
    const rectAt = (at: PetDragOffset, size: Size): FrameRect => ({
        x: right + at.x - size.width, y: bottom + at.y - size.height, ...size });
    const place = (size: Size) => resolveFloatingFrameRect({ rect: rectAt(offset, size), availableRect, avoidRects });
    let rest = offset;
    if (avoidRects.some((taken) => frameRectsOverlap(rectAt(offset, input.companion), taken))) {
        // A tray too tall for the room above a long draft gives way before the pet does.
        const companion = place(input.companion);
        const { rect } = companion.fits ? companion : place(sprite);
        rest = { x: rect.x + rect.width - right, y: rect.y + rect.height - bottom };
    }
    const spriteRect = rectAt(rest, sprite);
    const drawn = rectAt(rest, { width: input.companion.width, height: input.companionReachPx });
    const aboveComposerPx = Math.max(0, ...composers
        .filter((composer) => drawn.x < composer.x + composer.width && drawn.x + drawn.width > composer.x
            && spriteRect.y + spriteRect.height <= composer.y)
        .map((composer) => composer.y - drawn.y));
    return { offset: rest, aboveComposerPx };
}
