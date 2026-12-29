import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';

export type CommitOnBlurDraft = Readonly<{
    save: (waitForSave: boolean) => Promise<boolean>;
    readDirty: () => boolean;
}>;

export type RegisterCommitOnBlurDraft = (draft: CommitOnBlurDraft) => () => void;

type CommitOnBlurDraftOptions = Readonly<{
    value: string;
    onCommit: (value: string, startedFrom: string) => void | Promise<boolean>;
    offline?: boolean;
    registerDraft?: RegisterCommitOnBlurDraft;
    normalize?: (text: string) => string;
    /** Editors that hold a change until they hand their text back to the field. */
    readPendingText?: () => string | undefined;
    flushPendingText?: () => Promise<void> | undefined;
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
    const reset = useEventCallback(() => {
        typingRef.current = false;
        startedFromRef.current = null;
        show(props.value);
    });
    const normalize = (text: string) => props.normalize ? props.normalize(text) : text;
    const changed = (text: string) => text !== props.value && text !== startedFromRef.current;
    const readDirty = useEventCallback(() => {
        const pending = props.readPendingText?.();
        return changed(normalize(draftRef.current)) || (pending !== undefined && changed(normalize(pending)));
    });
    const commit = useEventCallback(() => {
        if (props.offline) return !readDirty();
        const typed = draftRef.current;
        const value = normalize(typed);
        const startedFrom = startedFromRef.current ?? props.value;
        if (!changed(value)) {
            reset();
            props.onBlurred?.();
            return true;
        }
        const accepted = props.onCommit(value, startedFrom);
        if (accepted === undefined) {
            typingRef.current = false;
            props.onBlurred?.();
            return true;
        }
        // Until the save is accepted the draft stays as typed; later typing then starts from the saved text.
        return accepted.then((saved) => {
            if (!saved) return false;
            if (draftRef.current !== typed) {
                startedFromRef.current = value;
            } else {
                typingRef.current = false;
                startedFromRef.current = null;
                show(value);
                props.onBlurred?.();
            }
            return true;
        });
    });
    const save = useEventCallback(async (waitForSave: boolean) => {
        // A retired or initializing editor can hand over only its last published change.
        const flush = props.flushPendingText?.();
        if (flush) await flush.catch(() => undefined);
        const accepted = commit();
        return waitForSave || typeof accepted === 'boolean' ? accepted : true;
    });
    const { registerDraft } = props;
    React.useLayoutEffect(() => registerDraft?.({ save, readDirty }), [registerDraft, save, readDirty]);
    const onBlur = useEventCallback(() => save(true));
    return { draft, onChangeText, onBlur, readDirty, reset };
}
