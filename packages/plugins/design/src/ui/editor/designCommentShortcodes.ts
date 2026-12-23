import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

type SuggestExpressions = NonNullable<PluginUiHostApi['suggestExpressions']>;
type ShortcodeRequest = Parameters<SuggestExpressions>[0];
type ShortcodeRow = Awaited<ReturnType<SuggestExpressions>>['rows'][number];
export type ReadDesignCommentShortcodes = (request: ShortcodeRequest, signal: AbortSignal) => ReturnType<SuggestExpressions>;

function readComposerInput(field: HTMLTextAreaElement): ShortcodeRequest {
    const start = field.selectionStart ?? field.value.length;
    return { text: field.value, selection: { start, end: field.selectionEnd ?? start } };
}

function isSameInput(left: ShortcodeRequest, right: ShortcodeRequest) {
    return left.text === right.text && left.selection.start === right.selection.start && left.selection.end === right.selection.end;
}

export function useDesignCommentShortcodes(input: Readonly<{
    readSuggestions?: ReadDesignCommentShortcodes;
    onChoose: (text: string, caret: number, choice: ShortcodeRow['choice']) => void;
}>) {
    const { readSuggestions, onChoose } = input;
    const listId = useId();
    const [available, setAvailable] = useState<Readonly<{
        readSuggestions: ReadDesignCommentShortcodes;
        request: ShortcodeRequest;
        rows: readonly ShortcodeRow[];
    }> | null>(null);
    const [activeKey, setActiveKey] = useState<string | null>(null);
    const lookup = useRef<Readonly<{ request: ShortcodeRequest; controller: AbortController }> | null>(null);
    const dismiss = useCallback(() => {
        lookup.current?.controller.abort();
        lookup.current = null;
        setAvailable(null);
        setActiveKey(null);
    }, []);
    useEffect(() => {
        if (!readSuggestions) dismiss();
        return () => { lookup.current?.controller.abort(); lookup.current = null; };
    }, [dismiss, readSuggestions]);
    const update = (field: HTMLTextAreaElement) => {
        // Only the host decides where a shortcode starts and whether it is valid.
        if (!readSuggestions || !field.value.includes(':')) {
            dismiss();
            return;
        }
        const request = readComposerInput(field);
        if (lookup.current && isSameInput(lookup.current.request, request)) return;
        lookup.current?.controller.abort();
        setAvailable(null);
        setActiveKey(null);
        const controller = new AbortController();
        lookup.current = { controller, request };
        void readSuggestions(request, controller.signal).then(result => {
            if (!controller.signal.aborted) setAvailable({ readSuggestions, request, rows: result.rows });
        }, () => {
            // Shortcodes are an accessory. Keep ordinary text and the explicit picker available.
            if (!controller.signal.aborted) dismiss();
        });
    };
    const current = available?.readSuggestions === readSuggestions ? available : null;
    const rows = current?.rows ?? [];
    const selected = rows.findIndex(row => row.key === activeKey);
    const activeIndex = selected >= 0 ? selected : 0;
    const choose = (row: ShortcodeRow, field: HTMLTextAreaElement | null) => {
        if (!current || !field || !isSameInput(current.request, readComposerInput(field))) return;
        const { start, end, text } = row.replacement;
        const draft = current.request.text;
        dismiss();
        onChoose(draft.slice(0, start) + text + draft.slice(end), start + text.length, row.choice);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
        if (rows.length === 0 || event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp': {
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                setActiveKey(rows[(activeIndex + direction + rows.length) % rows.length]!.key);
                break;
            }
            case 'Enter':
                choose(rows[activeIndex]!, event.currentTarget);
                break;
            case 'Escape':
                dismiss();
                break;
            default:
                return false;
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    };
    return { listId, rows, activeIndex, update, dismiss, choose, onKeyDown };
}
