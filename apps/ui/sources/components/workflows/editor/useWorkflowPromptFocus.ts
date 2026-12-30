import * as React from 'react';

/**
 * Where each step takes focus: its prompt, or a step without one the control that edits it. A request for a step
 * that isn't mounted yet waits for it to register, so selecting a step and asking for its focus is one move.
 */
export function useWorkflowPromptFocus(): Readonly<{
    registerPromptRef: (blockId: string, focus: (() => void) | null) => void;
    requestPromptFocus: (blockId: string) => void;
}> {
    const [focusByBlockId] = React.useState(() => new Map<string, () => void>());
    const pendingBlockId = React.useRef<string | null>(null);
    const registerPromptRef = React.useCallback((blockId: string, focus: (() => void) | null) => {
        if (focus === null) {
            focusByBlockId.delete(blockId);
            return;
        }
        focusByBlockId.set(blockId, focus);
        if (pendingBlockId.current === blockId) {
            pendingBlockId.current = null;
            focus();
        }
    }, [focusByBlockId]);
    const requestPromptFocus = React.useCallback((blockId: string) => {
        const focus = focusByBlockId.get(blockId);
        if (focus !== undefined) {
            focus();
            return;
        }
        pendingBlockId.current = blockId;
    }, [focusByBlockId]);
    return { registerPromptRef, requestPromptFocus };
}
