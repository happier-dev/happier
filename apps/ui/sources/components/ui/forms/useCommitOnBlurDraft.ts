import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';

type CommitOnBlurDraftOptions = Readonly<{
    value: string;
    onCommit: (value: string, startedFrom: string) => void | Promise<boolean>;
    onDraftChange?: (value: string) => void;
    /** Focus left without a change, or the changed draft was accepted. */
    onBlurred?: () => void;
}>;

/**
 * The draft of a page text whose write boundary is focus leaving it. A value that changes elsewhere meanwhile waits:
 * what is being typed stays, and the commit says which value it started from, until another value arrives.
 */
export function useCommitOnBlurDraft(props: CommitOnBlurDraftOptions) {
    const [draft, setDraft] = React.useState(props.value);
    const lastValueRef = React.useRef(props.value);
    const startedFromRef = React.useRef<string | null>(null);
    const typingRef = React.useRef(false);
    // What was typed last, also before it is drawn: an editor may hand over its text and lose focus in one turn.
    const draftRef = React.useRef(draft);
    const show = (value: string) => { draftRef.current = value; setDraft(value); };
    if (lastValueRef.current !== props.value) {
        lastValueRef.current = props.value;
        if (!typingRef.current) {
            startedFromRef.current = null;
            show(props.value);
        }
    }
    const onChangeText = useEventCallback((next: string) => {
        startedFromRef.current ??= props.value;
        typingRef.current = true;
        show(next);
        props.onDraftChange?.(next);
    });
    const readDirty = useEventCallback((text = draftRef.current) =>
        text !== props.value && text !== startedFromRef.current);
    const onBlur = useEventCallback(() => {
        const typed = draftRef.current;
        const startedFrom = startedFromRef.current ?? props.value;
        if (!readDirty(typed)) {
            typingRef.current = false;
            startedFromRef.current = null;
            show(props.value);
            props.onBlurred?.();
            return true;
        }
        const accepted = props.onCommit(typed, startedFrom);
        if (accepted === undefined) {
            typingRef.current = false;
            props.onBlurred?.();
            return true;
        }
        // Until the save is accepted the draft stays as typed; later typing then starts from the saved text.
        return accepted.then((saved) => {
            if (!saved) return false;
            if (draftRef.current !== typed) {
                startedFromRef.current = typed;
            } else {
                typingRef.current = false;
                startedFromRef.current = null;
                props.onBlurred?.();
            }
            return true;
        });
    });
    return { draft, onChangeText, onBlur, readDirty };
}
