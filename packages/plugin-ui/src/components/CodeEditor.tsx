import { forwardRef, useCallback, useLayoutEffect, useRef } from 'react';
import { DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS } from '../presentation/content/CodeEditor.js';
import type { CodeEditorDocumentChange, CodeEditorHandle, CodeEditorProps, CodeEditorSelectionRange } from '../presentation/content/CodeEditor.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { TextField } from './Form.js';

/** The incumbent native/web editor; workspace intelligence remains with its workspace host. */
export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps & Readonly<{
    /** Keep the current edit local and commit at idle or before the editor detaches. */
    onCommit?: () => void;
}>>(function CodeEditor({ onSelection, onCommit, ...props }, ref) {
    const host = useOptionalPluginUiPresentationHost();
    const pendingCommit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const flushCommit = useCallback(() => {
        if (pendingCommit.current === undefined) return;
        clearTimeout(pendingCommit.current);
        pendingCommit.current = undefined;
        onCommit?.();
    }, [onCommit]);
    useLayoutEffect(() => flushCommit, [flushCommit, props.resetKey]);
    const onChange = (value: string, change?: CodeEditorDocumentChange) => {
        props.onChange(value, change);
        if (!onCommit) return;
        clearTimeout(pendingCommit.current);
        const cadence = props.changeDebounceMs ?? DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS;
        if (change?.history || cadence <= 0) {
            pendingCommit.current = undefined;
            onCommit();
        } else {
            pendingCommit.current = setTimeout(flushCommit, cadence);
        }
    };
    const unsubscribeSelection = useRef<(() => void) | undefined>(undefined);
    const bindEditor = useCallback((handle: CodeEditorHandle | null) => {
        unsubscribeSelection.current?.();
        unsubscribeSelection.current = undefined;
        if (typeof ref === 'function') ref(handle);
        else if (ref) ref.current = handle;
        if (!handle || !onSelection) return;
        let previous: CodeEditorSelectionRange | null | undefined;
        const publish = () => {
            const next = handle.getSelection?.()?.range ?? null;
            // The incumbent subscription also publishes scrolling/geometry; this callback owns only the range.
            if (previous === next || (previous && next && previous.start === next.start && previous.end === next.end)) return;
            previous = next;
            onSelection(next);
        };
        unsubscribeSelection.current = handle.subscribeSelection?.(publish);
        publish();
    }, [onSelection, ref]);
    // Commit-aware callers receive the edit before the surface can disappear.
    // Only this editor boundary debounces their commits.
    const editor = host?.renderCodeEditor?.({ ...props, ...(onCommit ? { onChange, changeDebounceMs: 0 } : {}), editorRef: bindEditor });
    if (editor !== undefined && editor !== null) return <>{editor}</>;
    return <TextField multiline label={props.testID ?? 'Code'} value={props.value} onChange={onChange}
        disabled={props.readOnly} testID={props.testID} presentation={props.presentation === 'canvas' ? 'document' : 'field'} />;
});
export type { CodeEditorProps, CodeEditorHandle, CodeEditorSelectionRange, CodeEditorCompletionSource, CodeEditorCompletionPosition, CodeEditorCompletionItem } from '../presentation/content/CodeEditor.js';
