import { useSyncExternalStore } from 'react';

import type { OfficeTyping, OfficeTypingState } from './typing.js';

const nothing = () => () => {};

/** The typing state of the open file; null until the viewer runs or when this file can't be saved from here. */
export function useOfficeTypingState(typing: OfficeTyping | null): OfficeTypingState | null {
    const state = useSyncExternalStore(typing ? typing.subscribe : nothing, () => typing ? typing.get() : null);
    return state?.canSave ? state : null;
}

/** Something of the typing stands under the file: the field, a question or what became of a save. */
export function hasTypingSeat(state: OfficeTypingState | null): state is OfficeTypingState {
    if (!state) return false;
    const { phase } = state;
    return state.editing !== null || !(phase.kind === 'ready' || (phase.kind === 'saved' && !phase.broken && !phase.copyName));
}
