import { act, createRef, forwardRef, useImperativeHandle } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CodeEditor } from './CodeEditor.js';
import { DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS, type CodeEditorHandle } from '../presentation/content/CodeEditor.js';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../presentationHost/context.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';

describe('portable CodeEditor selection', () => {
    it('publishes host ranges, preserves the public handle and retires subscriptions on unmount', async () => {
        const listeners = new Set<() => void>();
        let selection: ReturnType<NonNullable<CodeEditorHandle['getSelection']>> = null;
        const handle: CodeEditorHandle = {
            getValue: () => '😀 select', flushPendingChange: async () => {}, revealLine() {}, runCommand() {},
            subscribeHistory: () => () => {}, setDecorations() {}, removeDecoration() {}, onDecorationPress: () => () => {},
            getSelection: () => selection,
            subscribeSelection: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        };
        // The host renderer is the package's platform boundary; selection facts come from its handle.
        const HostEditor = forwardRef<CodeEditorHandle>(function HostEditor(_props, ref) {
            useImperativeHandle(ref, () => handle, []);
            return null;
        });
        const host = { renderCodeEditor: ({ editorRef }) => <HostEditor ref={editorRef} />,
            renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null,
            renderPopover: () => null } satisfies PluginUiPresentationHost;
        const onSelection = vi.fn();
        const ref = createRef<CodeEditorHandle>();
        const screen = mountThroughReactNativeWeb(<PluginUiPresentationHostProviderInternal host={host}>
            <CodeEditor ref={ref} value="😀 select" resetKey="sql" language="sql" onChange={() => {}} onSelection={onSelection} />
        </PluginUiPresentationHostProviderInternal>);
        try {
            expect(ref.current).toBe(handle);
            expect(onSelection).toHaveBeenLastCalledWith(null);
            selection = { startLine: 1, endLine: 1, text: 'select', rect: null, range: { start: 3, end: 9 }, collapsed: false };
            await act(async () => { for (const listener of listeners) listener(); });
            expect(onSelection).toHaveBeenLastCalledWith({ start: 3, end: 9 });
            const publications = onSelection.mock.calls.length;
            // Geometry changes share the handle subscription but do not change the SQL range.
            selection = { ...selection, rect: { x: 1, y: 2, width: 0, height: 12 } };
            await act(async () => { for (const listener of listeners) listener(); });
            expect(onSelection.mock.calls).toHaveLength(publications);
            selection = { ...selection, range: { start: 9, end: 9 }, collapsed: true };
            await act(async () => { for (const listener of listeners) listener(); });
            expect(onSelection).toHaveBeenLastCalledWith({ start: 9, end: 9 });
        } finally { screen.unmount(); }
        expect(listeners.size).toBe(0);
    });
});

it('commits hosted edits once at idle and flushes the last edit on detach', async () => {
    vi.useFakeTimers();
    let enter = (_value: string) => {};
    let draft = '';
    const saved: string[] = [];
    const host = { renderCodeEditor: ({ onChange, changeDebounceMs }) => {
        enter = value => {
            if (changeDebounceMs === 0) onChange(value);
            else setTimeout(() => onChange(value), changeDebounceMs ?? DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS);
        };
        return <></>;
    }, renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null,
    renderPopover: () => null } satisfies PluginUiPresentationHost;
    const screen = mountThroughReactNativeWeb(<PluginUiPresentationHostProviderInternal host={host}>
        <CodeEditor value="" resetKey="sql" language="sql" onChange={value => { draft = value; }}
            onCommit={() => { saved.push(draft); }} />
    </PluginUiPresentationHostProviderInternal>);
    try {
        enter('SELECT');
        enter('SELECT 1');
        expect(saved).toEqual([]);
        await vi.advanceTimersByTimeAsync(DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS);
        expect(saved).toEqual(['SELECT 1']);
        enter('SELECT 2');
    } finally {
        screen.unmount();
        vi.useRealTimers();
    }
    expect(saved).toEqual(['SELECT 1', 'SELECT 2']);
});
