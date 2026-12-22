import type { SessionCockpitComposerRect } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { frameRectsOverlap, resolveFloatingFrameRect, type FrameRect } from '@happier-dev/plugin-ui/presentation';

export const APP_SHELL_PET_MARGIN = 24;

type Size = Readonly<{ width: number; height: number }>;
/** The pet's place as a move from its bottom right corner. */
export type PetDragOffset = Readonly<{ x: number; y: number }>;

/**
 * Where the pet rests: the place it was left in (its corner, until a person moves it), or the nearest place clear
 * of every composer on screen. The place it was left in is kept, so the pet returns when the composer goes.
 */
export function resolvePetAppShellRest(input: Readonly<{
    viewport: Size;
    offset: PetDragOffset;
    sprite: Size;
    /** The pet with its activity tray standing above it; the sprite alone without one. */
    companion: Size;
    composerRects: readonly SessionCockpitComposerRect[];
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
    const avoidRects = input.composerRects.map((rect): FrameRect => {
        const width = rect.centred ? Math.min(rect.width, input.composerMaxWidth) : rect.width;
        return { x: rect.x + (rect.width - width) / 2, width, height: rect.height,
            y: Math.min(rect.y, viewport.height - input.keyboardHeight - rect.height) };
    });
    const rectAt = (at: PetDragOffset, size: Size): FrameRect => ({
        x: right + at.x - size.width, y: bottom + at.y - size.height, ...size });
    const place = (size: Size) => resolveFloatingFrameRect({ rect: rectAt(offset, size), availableRect, avoidRects });
    let rest = offset;
    if (avoidRects.some((composer) => frameRectsOverlap(rectAt(offset, input.companion), composer))) {
        // A tray too tall for the room above a long draft gives way before the pet does.
        const companion = place(input.companion);
        const { rect } = companion.fits ? companion : place(sprite);
        rest = { x: rect.x + rect.width - right, y: rect.y + rect.height - bottom };
    }
    const spriteRect = rectAt(rest, sprite);
    const aboveComposerPx = Math.max(0, ...avoidRects
        .filter((composer) => spriteRect.x < composer.x + composer.width && spriteRect.x + spriteRect.width > composer.x
            && spriteRect.y + spriteRect.height <= composer.y)
        .map((composer) => composer.y - spriteRect.y));
    return { offset: rest, aboveComposerPx };
}
