import type { SessionActionTarget } from './sessionActionTypes';
import type { CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { KeyboardShortcutHandlers } from '@/keyboard/runtime';

type Source = Readonly<{
    read(): readonly SessionActionTarget[];
    setCommandPalettePresented: NonNullable<CurrentUiContextLocalCommand['setCommandPalettePresented']>;
    keyboardCommands?: KeyboardShortcutHandlers;
}>;
let focusedSource: Source | null = null;
const EMPTY_TARGETS: readonly SessionActionTarget[] = Object.freeze([]);

/** The focused list publishes its existing selection decision; consumers never derive targets. */
export function registerFocusedSessionActionTargets(source: Source): () => void {
    focusedSource = source;
    return () => { if (focusedSource === source) focusedSource = null; };
}

export function readFocusedSessionActionTargets(): readonly SessionActionTarget[] {
    return focusedSource?.read() ?? EMPTY_TARGETS;
}

/** Null means the list does not own the command context; an empty array is its explicit absent target. */
export function readFocusedSessionActionTargetSource(): readonly SessionActionTarget[] | null {
    return focusedSource?.read() ?? null;
}

export function readFocusedSessionActionCommandSource(): Source | null {
    return focusedSource;
}
