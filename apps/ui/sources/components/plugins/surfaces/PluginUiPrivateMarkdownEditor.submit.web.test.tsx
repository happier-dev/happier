/** @vitest-environment jsdom */
import type { editor as MonacoEditor } from 'monaco-editor';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, Text } from 'react-native';
import { expect, it, vi } from 'vitest';

import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { storage } from '@/sync/domains/state/storageStore';
import { PluginUiPrivateMarkdownEditor } from './PluginUiPrivateMarkdownEditor';

// Resolve the real browser editor and pressable as Metro does on web.
vi.mock('react-native', async () => import('react-native-web'));
vi.mock('@/components/ui/markdown/editor/MarkdownEditor', async () => import('@/components/ui/markdown/editor/MarkdownEditor.web'));
vi.mock('@/components/ui/code/editor/CodeEditor', async () => import('@/components/ui/code/editor/CodeEditor.web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

// The browser loads Monaco's vendored bundle through AMD. Emit the real model event
// at that boundary so Happier's Raw surface controls delivery of the edit.
function installMonacoBoundary() {
    const listeners = new Set<(event: MonacoEditor.IModelContentChangedEvent) => void>();
    const noop = () => {};
    const disposable = { dispose: noop };
    const languageDefaults = { modeConfiguration: {}, setModeConfiguration: noop };
    let value = '';
    vi.stubGlobal('require', (_modules: string[], ready: () => void) => ready());
    vi.stubGlobal('monaco', {
        KeyCode: { Tab: 2, RightArrow: 17, Escape: 9, Backslash: 88, F12: 70 },
        KeyMod: { CtrlCmd: 2048, WinCtrl: 256, Alt: 512, Shift: 1024 },
        typescript: { typescriptDefaults: languageDefaults, javascriptDefaults: languageDefaults },
        json: { jsonDefaults: languageDefaults },
        css: { cssDefaults: languageDefaults, scssDefaults: languageDefaults, lessDefaults: languageDefaults },
        html: { htmlDefaults: languageDefaults, handlebarDefaults: languageDefaults, razorDefaults: languageDefaults },
        editor: {
            addKeybindingRule: () => disposable,
            createModel: (initialValue: string, language: string) => {
                value = initialValue;
                return { getValue: () => value, getLanguageId: () => language, getLineCount: () => 1, dispose: noop };
            },
            create: (node: HTMLElement) => ({
                getDomNode: () => node,
                getPosition: () => null,
                createContextKey: () => ({ set: noop, reset: noop }),
                createDecorationsCollection: () => ({ clear: noop, set: noop }),
                addAction: () => disposable,
                onDidChangeModelContent: (listener: (event: MonacoEditor.IModelContentChangedEvent) => void) => {
                    listeners.add(listener);
                    return { dispose: () => listeners.delete(listener) };
                },
                onDidBlurEditorText: () => disposable,
                trigger: noop,
                updateOptions: noop,
                dispose: noop,
            }),
            defineTheme: noop,
            setTheme: noop,
        },
    });
    return (next: string) => {
        expect(listeners.size).toBeGreaterThan(0);
        const previous = value;
        value = next;
        const event: MonacoEditor.IModelContentChangedEvent = {
            changes: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: previous.length + 1 },
                rangeOffset: 0, rangeLength: previous.length, text: next }],
            eol: '\n', versionId: 2, isUndoing: false, isRedoing: false, isFlush: false, isEolChange: false,
            detailedReasonsChangeLengths: [1],
        };
        for (const listener of listeners) listener(event);
    };
}

it.each([
    ['rich', 'click'], ['rich', 'Enter'], ['raw', 'click'], ['raw', 'Enter'],
] as const)('submits the newest %s Markdown edit on %s', async (mode, gesture) => {
    const originalSettings = storage.getState().settings;
    storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: mode,
        featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
    const editRaw = mode === 'raw' ? installMonacoBoundary() : undefined;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const submit = vi.fn<(notes: string) => void>();
    function TaskForm() {
        const [notes, setNotes] = React.useState('');
        return <>
            <PluginUiPrivateMarkdownEditor presentation="document" value={notes} onChange={setNotes}
                disabled={false} accessibilityLabel="Notes" />
            <Pressable accessibilityRole="button" accessibilityLabel="Create task" onPress={() => submit(notes)}>
                <Text>Create task</Text>
            </Pressable>
        </>;
    }

    try {
        await React.act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><TaskForm /></KeyboardShortcutProvider>));
        await React.act(async () => { await vi.dynamicImportSettled(); });
        const editor = container.querySelector<HTMLElement>('[aria-label="Notes"][contenteditable="true"]');
        const button = container.querySelector<HTMLElement>('[aria-label="Create task"]');
        expect(button).not.toBeNull();
        const latestNotes = 'Verify reconnect after a restart.';
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', { value: { getData: (format: string) => format === 'text/plain' ? latestNotes : '' } });

        // The edit and submit are distinct browser events, with no time for an editor debounce to fire.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await React.act(async () => {
            if (editRaw) editRaw(latestNotes);
            else {
                expect(editor).not.toBeNull();
                editor!.dispatchEvent(paste);
                expect(editor!.textContent).toBe(latestNotes);
            }
        });
        await React.act(async () => {
            if (gesture === 'click') button!.click();
            else {
                expect(button!.tagName).toBe('BUTTON');
                button!.focus();
                const keyDown = new KeyboardEvent('keydown', { key: gesture, bubbles: true, cancelable: true });
                button!.dispatchEvent(keyDown);
                // jsdom omits the native button's default keyboard click.
                if (!keyDown.defaultPrevented) button!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
                button!.dispatchEvent(new KeyboardEvent('keyup', { key: gesture, bubbles: true, cancelable: true }));
            }
        });
        expect(submit).toHaveBeenCalledExactlyOnceWith(latestNotes);
    } finally {
        vi.useRealTimers();
        await React.act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
        storage.setState({ settings: originalSettings });
    }
});
