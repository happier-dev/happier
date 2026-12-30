import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';

const STAGE_OWNS_KEYS = Object.freeze({ ownsKeys: true });

export type MediaStageKeyboardActions = Readonly<{
    previous: () => void;
    next: () => void;
    playPause?: () => void;
    annotate?: () => void;
}>;

/**
 * The canonical keyboard provider owns listeners; the open stage supplies only its handlers. The open stage owns
 * its keys (← → walk, play) while it is open, so the app-wide shortcut opt-ins don't gate them here; a Files
 * tab player registering the same commands stays gated.
 */
export function useMediaStageKeyboard(actions: MediaStageKeyboardActions | null): void {
    useKeyboardShortcutHandlers(actions ? {
        'media.previous': actions.previous,
        'media.next': actions.next,
        ...(actions.playPause ? { 'media.playPause': actions.playPause } : {}),
        ...(actions.annotate ? { 'media.annotate': actions.annotate } : {}),
    } : {}, undefined, STAGE_OWNS_KEYS);
}

/** Only the stage viewer that can zoom supplies these operations. */
export function useMediaStageZoomKeyboard(actions: Readonly<{
    zoomIn: () => void;
    zoomOut: () => void;
    fit: () => void;
    actualSize: () => void;
}> | null): void {
    useKeyboardShortcutHandlers(actions ? {
        'media.zoomIn': actions.zoomIn,
        'media.zoomOut': actions.zoomOut,
        'media.fit': actions.fit,
        'media.actualSize': actions.actualSize,
    } : {}, undefined, STAGE_OWNS_KEYS);
}
