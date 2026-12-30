// @vitest-environment jsdom
import * as React from 'react';
import type {} from '@tiptap/extension-link';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';

import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import type { MarkdownEditorController, MarkdownSelectionState } from './markdownEditorTypes';
import { RichMarkdownEditorPanel } from './RichMarkdownEditorPanel';
import { CodeEditorWithFind } from '@/components/ui/code/editor/CodeEditorWithFind';
import { KeyboardShortcutProvider, useFindSurfaceRuntime } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { executeFindAction } from '@/keyboard/findActionRuntime';
import type { TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { useMarkdownEditMode, type MarkdownEditModeState } from './useMarkdownEditMode';
import { storage } from '@/sync/domains/state/storageStore';
import { createEditorDocumentHistory } from '@/components/ui/code/editor/editorDocumentHistory';
import { CodeEditor } from '@/components/ui/code/editor/CodeEditor.web';
import * as eligibility from './core/eligibility/markdownRichEligibility';
import { MarkdownCodeEditorField } from './MarkdownCodeEditorField';
import { buildMarkdownFormattingCommands } from '@/components/ui/markdown/editorChrome/markdownFormattingCommands';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Select the real web platform/entry, as Metro does. No panel, controller,
// parser, store or formatting logic is replaced.
vi.mock('react-native', async () => {
    const web = await import('react-native-web');
    type TextInputProps = React.ComponentProps<typeof import('react-native').TextInput>;
    const TextInput = React.forwardRef<React.ComponentRef<typeof import('react-native').TextInput>, TextInputProps>(
        function TestTextInput(props, ref) {
            if (props.testID !== 'markdown-link-bubble:edit-input:input') {
                return <web.TextInput {...props} ref={ref} />;
            }
            // jsdom does not deliver the platform change event for this field.
            return <input data-testid={props.testID} value={props.value}
                onInput={event => props.onChangeText?.(event.currentTarget.value)} />;
        },
    );
    return { ...web, TextInput };
});
vi.mock('@/components/ui/markdown/editor/MarkdownEditor', async () => import('./MarkdownEditor.web'));
const rawResetKeys = vi.hoisted(() => [] as string[]);
vi.mock('@/components/ui/code/editor/CodeEditor', async () => {
    const { CodeEditor: WebCodeEditor } = await import('@/components/ui/code/editor/CodeEditor.web');
    return { CodeEditor: React.forwardRef<CodeEditorHandle, React.ComponentProps<typeof WebCodeEditor>>(function ObservedCodeEditor(props, ref) {
        React.useLayoutEffect(() => { rawResetKeys.push(props.resetKey); }, [props.resetKey]);
        return <WebCodeEditor {...props} ref={ref} />;
    }) };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const engine = vi.hoisted(() => {
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => { release = resolve; });
    return { ready: false, pending, release, current: null as Editor | null, deferCreation: false, sawNull: false, hold: null as Promise<void> | null };
});

// Delay only the third-party engine boundary. Once admitted, its actual hook,
// editor, DOM, commands and events run unchanged.
vi.mock('@tiptap/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@tiptap/react')>();
    return {
        ...actual,
        useEditor(...args: Parameters<typeof actual.useEditor>) {
            if (engine.hold) throw engine.hold;
            if (!engine.ready) throw engine.pending;
            const options = engine.deferCreation
                ? Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(args[0]), immediatelyRender: { value: false, enumerable: true } })
                : args[0];
            const editor = actual.useEditor(options, args[1]);
            if (!editor) engine.sawNull = true;
            engine.current = editor;
            return editor;
        },
    };
});

describe('rich markdown ready-panel boundary (web)', () => {
    it('names the actual Rich and Raw editing fields', async () => {
        engine.ready = true;
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>
                <MarkdownCodeEditorField value="Document content" onChange={() => {}} resetKey="doc" language="markdown"
                    accessibilityLabel="Meeting notes" />
            </KeyboardShortcutProvider>));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(container.querySelector('.ProseMirror[contenteditable]')?.getAttribute('aria-label')).toBe('Meeting notes');
            const raw = container.querySelector<HTMLElement>('[data-testid="markdown-edit-mode:raw"]')!;
            expect(raw).not.toBeNull();
            await act(async () => raw.click());
            expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('Meeting notes');
        } finally {
            await act(async () => root.unmount());
            container.remove();
            storage.setState({ settings: originalSettings });
        }
    });
    it.each(['framed', 'canvas'] as const)('opens the slash menu in the %s rich editor after reseeding', async (presentation) => {
        engine.ready = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        const onChange = vi.fn();
        const render = (resetKey: string) => <RichMarkdownEditorPanel
            resetKey={resetKey} value="" editorRef={editorRef} onChange={onChange}
            presentation={presentation} hideFooterToolbar
        />;
        try {
            await act(async () => root.render(render('initial')));
            await act(async () => { await vi.dynamicImportSettled(); });
            const previous = engine.current;
            await act(async () => root.render(render('new-draft')));
            const editor = engine.current!;
            expect(editor).not.toBe(previous);
            // jsdom lacks caret geometry. The real engine still detects the slash and routes its keys.
            vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 20, top: 50, bottom: 70 });
            await act(async () => { editor.commands.insertContentAt(1, '/'); });
            expect(document.querySelector('[data-testid="markdown-slash-menu:surface"]')).not.toBeNull();
            await act(async () => {
                editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(document.querySelector('[data-testid="markdown-slash-menu:surface"]')).toBeNull();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('opens the Side Chat switcher from the rich body and keeps the editor redo chord', async () => {
        engine.ready = true;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const original = '# Before';
        const updated = '# After';
        const history = createEditorDocumentHistory();
        history.record(original, updated);
        const onChange = vi.fn();
        const editorRef = { current: null as TextEditorHandle | null };
        function Shell() {
            const [open, setOpen] = React.useState(false);
            return <KeyboardShortcutProvider handlers={{ 'sideChat.switcher.open': () => setOpen(true) }}>
                <RichMarkdownEditorPanel editorRef={editorRef} resetKey="doc-switcher" value={updated} onChange={onChange}
                    history={history} hideFooterToolbar />
                {open && <div role="dialog">Side Chat</div>}
            </KeyboardShortcutProvider>;
        }
        try {
            await act(async () => root.render(<Shell />));
            await act(async () => { await vi.dynamicImportSettled(); });
            const editor = container.querySelector<HTMLElement>('.ProseMirror')!;
            editor.focus();
            const press = async (key: string, shiftKey = false) => act(async () => {
                editor.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`,
                    ctrlKey: true, shiftKey, bubbles: true, cancelable: true }));
            });
            await press('z');
            expect(editorRef.current?.getValue()).toBe(original);
            await press('Y', true);
            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            expect(editorRef.current?.getValue()).toBe(original);
            await press('y');
            expect(editorRef.current?.getValue()).toBe(updated);
        } finally { await act(async () => root.unmount()); container.remove(); }
    });

    it('uses the full-document history for a raw frontmatter edit and subsequent rich body edits', async () => {
        engine.ready = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const original = '---\ntitle: Before\n---\n# Body\n';
        const draft = original.replace('Before', 'After');
        const history = createEditorDocumentHistory();
        history.record(original, draft);
        const editorRef = { current: null as TextEditorHandle | null };
        let text = draft;
        function Field() {
            return <RichMarkdownEditorPanel editorRef={editorRef} resetKey="full-document-history" value={draft} history={history}
                onChange={(next, change) => { if (!change) history.record(text, next); text = next; }} changeDebounceMs={500} hideFooterToolbar />;
        }
        try {
            await act(async () => root.render(<Field />));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect('undo' in engine.current!.commands).toBe(false);
            await act(async () => {
                container.querySelector('.ProseMirror')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
            });
            expect(text).toBe(original);
            expect(editorRef.current?.getValue()).toBe(original);
            await act(async () => root.render(<Field />));
            expect(editorRef.current?.getValue()).toBe(original);
            const editor = engine.current!;
            await act(async () => { editor.commands.insertContentAt(1, 'Updated '); });
            await act(async () => { await editorRef.current?.flushPendingChange(); });
            const edited = text;
            expect(edited).toContain('Updated');
            await act(async () => { editorRef.current?.runCommand?.('undo'); });
            expect(text).toBe(original);
            await act(async () => { editorRef.current?.runCommand?.('redo'); });
            expect(text).toBe(edited);
            await act(async () => { editor.commands.insertContentAt(1, 'Pending '); });
            const pending = '---\ntitle: Before\n---\n# Pending Updated Body\n';
            const replacement = '---\ntitle: Replacement\n---\n# New body\n';
            await act(async () => { editorRef.current?.runCommand?.({ replaceDocument: replacement }); });
            expect(text).toBe(replacement);
            await act(async () => { editorRef.current?.runCommand?.('undo'); });
            expect(text).toBe(pending);
            await act(async () => { editorRef.current?.runCommand?.('undo'); });
            expect(text).toBe(edited);
            await act(async () => { editorRef.current?.runCommand?.('undo'); });
            expect(text).toBe(original);
        } finally { await act(async () => root.unmount()); container.remove(); }
    });
    it('retains one full-document history through real Raw and Rich mode switches', async () => {
        engine.ready = true;
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const initial = '---\ntitle: Before\n---\n# Guide\n\n- one\n- two\n';
        const history = createEditorDocumentHistory();
        const editorRef = { current: null as TextEditorHandle | null };
        let mode: MarkdownEditModeState | null = null;
        let text = initial;
        const onChange = (next: string, change?: { history: 'undo' | 'redo' }) => {
            if (!change) history.record(text, next);
            text = next;
        };
        function Field() {
            // File hosts keep the seed stable; the mounted surface owns live bytes.
            mode = useMarkdownEditMode({ value: initial, language: 'markdown', baseResetKey: 'mode', editorHandleRef: editorRef, onValueChange: onChange });
            return mode.showRich ? <RichMarkdownEditorPanel editorRef={editorRef} resetKey={mode.resetKey}
                value={mode.seedText} onChange={onChange} history={history} changeDebounceMs={500} hideFooterToolbar />
                : <CodeEditor ref={handle => { editorRef.current = handle; }} resetKey={mode.resetKey}
                    value={mode.seedText} language="markdown" onChange={onChange} history={history} />;
        }
        const currentMode = () => { if (!mode) throw new Error('Mode owner not mounted'); return mode; };
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><Field /></KeyboardShortcutProvider>));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(currentMode().showRich).toBe(true);
            await act(async () => { await currentMode().onToggle('raw'); });
            expect(text).toBe(initial);
            expect(currentMode().markdownEditMode).toBe('raw');
            expect(container.querySelector('textarea')).not.toBeNull();
            const raw = initial.replace('Before', 'Raw');
            await act(async () => { editorRef.current!.runCommand!({ replaceDocument: raw }); });
            expect(text).toBe(raw);
            await act(async () => { await currentMode().onToggle('rich'); });
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(text).toBe(raw);
            expect(currentMode().showRich).toBe(true);
            const editor = engine.current!;
            await act(async () => { editor.commands.insertContentAt(1, 'Rich '); });
            const edited = '---\ntitle: Raw\n---\n# Rich Guide\n\n- one\n- two\n';
            await act(async () => { await currentMode().onToggle('raw'); });
            expect(text).toBe(edited);
            expect(container.querySelector('textarea')?.value).toBe(edited);
            await act(async () => { editorRef.current!.runCommand!('undo'); });
            expect(text).toBe(raw);
            await act(async () => { editorRef.current!.runCommand!('undo'); });
            expect(text).toBe(initial);
            await act(async () => { editorRef.current!.runCommand!('redo'); });
            expect(text).toBe(raw);
            await act(async () => { await currentMode().onToggle('rich'); });
            await act(async () => { await vi.dynamicImportSettled(); });
            await act(async () => { editorRef.current!.runCommand!('redo'); });
            expect(text).toBe(edited);
            expect(editorRef.current!.getValue()).toBe(edited);
        } finally {
            await act(async () => root.unmount()); container.remove(); storage.setState({ settings: originalSettings });
        }
    });


    it.each(['conditional', 'seed'] as const)('hands an accepted %s document to Raw without losing draft bytes', async (entry) => {
        engine.ready = true;
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        const initial = '---\ntitle: Draft\n---\nTry apples.';
        const incoming = '---\ntitle: From outside\n---\nTry apples.\n\n![Pear](fruit.png)\n';
        const onChange = vi.fn();
        const render = (value: string) => <KeyboardShortcutProvider handlers={{}}>
            <MarkdownCodeEditorField value={value} onChange={onChange} resetKey="doc" language="markdown"
                editorRef={editorRef} changeDebounceMs={500} />
        </KeyboardShortcutProvider>;
        try {
            await act(async () => root.render(render(initial)));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(container.querySelector('.ProseMirror[contenteditable]')).not.toBeNull();
            await act(async () => { engine.current!.commands.insertContentAt(1, 'Local '); });
            const draft = initial.replace('Try', 'Local Try');
            if (entry === 'conditional') {
                await act(async () => {
                    expect(await editorRef.current!.replaceDocumentIfCurrent!({ expectedText: initial, replacement: incoming }))
                        .toEqual({ ok: false, code: 'version_mismatch' });
                });
                expect(editorRef.current!.getValue()).toBe(draft);
                const accepted = incoming.replace('Try', 'Local Try');
                await act(async () => {
                    expect(await editorRef.current!.replaceDocumentIfCurrent!({ expectedText: draft, replacement: accepted }))
                        .toEqual({ ok: true, before: draft, after: accepted });
                });
                expect(container.querySelector('textarea')?.value).toBe(accepted);
                expect(onChange).toHaveBeenLastCalledWith(accepted);
            } else {
                await act(async () => root.render(render(incoming)));
                expect(editorRef.current!.getValue()).toBe(draft);
                expect(onChange).toHaveBeenLastCalledWith(draft);
                await act(async () => root.render(render(draft)));
                const accepted = incoming.replace('Try', 'Local Try');
                await act(async () => root.render(render(accepted)));
                expect(container.querySelector('textarea')?.value).toBe(accepted);
            }
        } finally {
            await act(async () => root.unmount());
            container.remove();
            storage.setState({ settings: originalSettings });
        }
    });

    it('routes a same-key replacement into Raw while TipTap is still loading', async () => {
        engine.ready = true;
        let release!: () => void;
        engine.hold = new Promise<void>(resolve => { release = resolve; });
        const originalSettings = storage.getState().settings;
        const editorRef = { current: null as TextEditorHandle | null };
        const table = '| Fruit | Count |\n| --- | --- |\n| Pear | 2 |\n';
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const render = (value: string) => <KeyboardShortcutProvider handlers={{}}>
            <MarkdownCodeEditorField value={value} onChange={() => {}} editorRef={editorRef} resetKey="doc" language="markdown" />
        </KeyboardShortcutProvider>;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        try {
            await act(async () => root.render(render('Original draft')));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(container.querySelector('.ProseMirror, textarea')).toBeNull();
            await act(async () => root.render(render(table)));
            await act(async () => { engine.hold = null; release(); });
            expect(container.querySelector('textarea')?.value).toBe(table);
            expect(editorRef.current?.getValue()).toBe(table);
            expect(container.querySelector('.ProseMirror')).toBeNull();
        } finally {
            engine.hold = null;
            release();
            await act(async () => root.unmount());
            container.remove();
            storage.setState({ settings: originalSettings });
        }
    });

    it('opens a table in Raw once and keeps its reset key', async () => {
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const table = '| Fruit | Count |\n| --- | --- |\n| Pear | 2 |';
        const render = (value: string) => <KeyboardShortcutProvider handlers={{}}>
            <MarkdownCodeEditorField value={value} onChange={() => {}} resetKey="doc" language="markdown" />
        </KeyboardShortcutProvider>;
        rawResetKeys.length = 0;
        try {
            await act(async () => root.render(render(table)));
            expect(container.querySelector('textarea')?.value).toBe(table);
            expect(rawResetKeys).toEqual(['doc:raw:0']);
            await act(async () => root.render(render('# Draft without a table')));
            expect(container.querySelector('textarea')?.value).toBe('# Draft without a table');
            expect(rawResetKeys).toEqual(['doc:raw:0']);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            storage.setState({ settings: originalSettings });
        }
    });

    it.each(['controlled', 'live store'] as const)('checks external seeds without rechecking Rich typing via %s', async (host) => {
        engine.ready = true;
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: { ...originalSettings, experiments: true, markdownDefaultEditMode: 'rich',
            featureToggles: { ...originalSettings.featureToggles, 'files.editor': true, 'files.markdownRichEditor': true } } });
        const evaluate = vi.spyOn(eligibility, 'evaluateMarkdownRichEligibility');
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const initial = 'Apples | pears.';
        const external = initial + '\n\n| Fruit | Count |\n| --- | --- |\n| Pear | 2 |\n';
        const listeners = new Set<() => void>();
        let text = initial;
        const liveValue = { get: () => text, subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        } };
        function Field({ incoming }: { incoming?: string }) {
            const [value, setValue] = React.useState(initial);
            return <MarkdownCodeEditorField value={incoming ?? value} resetKey="doc" language="markdown" changeDebounceMs={0}
                liveValue={host === 'live store' ? liveValue : undefined} onChange={(next) => {
                    text = next;
                    if (host === 'controlled') setValue(next);
                    else listeners.forEach(listener => listener());
                }} />;
        }
        const render = (incoming?: string) => <KeyboardShortcutProvider handlers={{}}><Field incoming={incoming} /></KeyboardShortcutProvider>;
        try {
            await act(async () => root.render(render()));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(container.querySelector('.ProseMirror[contenteditable]')).not.toBeNull();
            expect(evaluate).toHaveBeenCalledWith(initial, expect.anything());
            evaluate.mockClear();
            for (const letter of ['A', 'B', 'C', 'D']) {
                await act(async () => { engine.current!.commands.insertContentAt(1, letter); });
                expect(text.startsWith(letter)).toBe(true);
            }
            expect(evaluate).not.toHaveBeenCalled();
            await act(async () => root.render(render(external)));
            expect(evaluate).toHaveBeenCalledWith(external, expect.anything());
            expect(container.querySelector('textarea')?.value).toBe(external);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            storage.setState({ settings: originalSettings });
            evaluate.mockRestore();
        }
    });

    it('keeps the active Find result at the source line after frontmatter', async () => {
        engine.ready = true;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        const value = '---\ntitle: Retries\n---\n\nRetry **now**.\n\nRetry now.\n';
        const onChange = vi.fn();
        const findSeed = {
            query: 'Retry now',
            options: { matchCase: false, regex: false },
            target: { kind: 'file', path: 'retries.md', anchor: { kind: 'fileLine', startLine: 7 } },
        } as const;
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>
                <PluginSurfaceFocusEligibilityProvider active><CodeEditorWithFind
                    editorRef={editorRef} resetKey="rich-seed" value={value} language="markdown" onChange={onChange}
                    filePath="retries.md" surfaceId="rich:seed" findSeed={findSeed}
                    renderEditor={publish => <RichMarkdownEditorPanel editorRef={editorRef} onEditorHandleChange={publish}
                        resetKey="rich-seed" value={value} onChange={onChange} hideFooterToolbar />}
                /></PluginSurfaceFocusEligibilityProvider>
            </KeyboardShortcutProvider>));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(editorRef.current?.find?.getSnapshot().status).toEqual({ kind: 'results', total: 2, current: 2, coverage: 'complete' });
            expect(onChange).not.toHaveBeenCalled();
        } finally { await act(async () => root.unmount()); container.remove(); }
    });

    it('opens and searches the rich surface through the shared registered Find composition', async () => {
        engine.ready = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        let open: ReturnType<typeof useFindSurfaceRuntime>['open'] = () => false;
        function Probe() { open = useFindSurfaceRuntime().open; return null; }
        const onChange = vi.fn();
        const value = '# Retries\n\nRetry **now**. Retry now.\n';
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>
                <PluginSurfaceFocusEligibilityProvider active><Probe /><CodeEditorWithFind
                    editorRef={editorRef} resetKey="rich-find" value={value} language="markdown" onChange={onChange} surfaceId="rich:file"
                    renderEditor={publish => <RichMarkdownEditorPanel editorRef={editorRef} onEditorHandleChange={publish}
                        resetKey="rich-find" value={value} onChange={onChange} hideFooterToolbar />}
                /></PluginSurfaceFocusEligibilityProvider>
            </KeyboardShortcutProvider>));
            await act(async () => { await vi.dynamicImportSettled(); });
            await act(async () => { expect(open('rich:file')).toBe(true); });
            expect(container.querySelector('[data-testid="file-editor-find"]')).not.toBeNull();
            await act(async () => {
                await executeFindAction({ actionId: 'ui.find', input: { op: 'set', query: 'Retry now' }, context: { surface: 'ui' } });
            });
            expect(editorRef.current?.find?.getSnapshot().status).toEqual({ kind: 'results', total: 2, current: 1, coverage: 'complete' });
            expect(container.querySelector('.ProseMirror')).not.toBeNull();
            expect(onChange).not.toHaveBeenCalled();
        } finally { await act(async () => root.unmount()); container.remove(); }
    });

    it('keeps the surface focus handle safe after its real editor is destroyed and focuses the replacement', async () => {
        engine.ready = true;
        engine.deferCreation = true;
        // jsdom has no Range layout API; keep real ranges/selection while
        // supplying only the browser geometry boundary used by focus scrolling.
        const createRange = document.createRange.bind(document);
        const rangeGeometry = vi.spyOn(document, 'createRange').mockImplementation(() => {
            const range = createRange();
            range.getClientRects = () => Object.assign([], { item: () => null });
            range.getBoundingClientRect = () => new DOMRect();
            return range;
        });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef: React.MutableRefObject<CodeEditorHandle | null> = { current: null };
        const onChange = vi.fn();
        const render = (resetKey: string) => <RichMarkdownEditorPanel
            resetKey={resetKey} value="**Seed**" editorRef={editorRef} onChange={onChange} presentation="canvas"
        />;
        try {
            await act(async () => root.render(render('first')));
            await act(async () => { await vi.dynamicImportSettled(); });
            const first = engine.current;
            const handle = editorRef.current;
            if (!first || !handle?.focus) throw new Error('The real editor focus handle was not published');
            await act(async () => {
                handle.focus!();
                await vi.waitFor(() => expect(document.activeElement).toBe(first.view.dom));
            });
            await act(async () => {
                // The real SDK nulls commandManager on destroy. The surface can
                // still hold that instance until its replacement effect commits.
                first.destroy();
                expect(first.isDestroyed).toBe(true);
                expect(() => handle.focus!()).not.toThrow();
            });
            await act(async () => root.render(render('replacement')));
            const replacement = engine.current;
            if (!replacement || replacement === first) throw new Error('The editor was not replaced');
            expect(replacement.isDestroyed).toBe(false);
            await act(async () => {
                editorRef.current?.focus?.();
                await vi.waitFor(() => expect(document.activeElement).toBe(replacement.view.dom));
            });
            expect(editorRef.current?.getValue()).toContain('**Seed**');
            expect(onChange).not.toHaveBeenCalled();
        } finally {
            await act(async () => root.unmount());
            container.remove();
            engine.deferCreation = false;
            rangeGeometry.mockRestore();
        }
    });

    it('mounts the footer before the editor exists and receives its first selection', async () => {
        engine.ready = true;
        engine.deferCreation = true;
        engine.sawNull = false;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef: React.MutableRefObject<CodeEditorHandle | null> = { current: null };
        const onChange = vi.fn();
        const readyValues: string[] = [];
        const onReady = () => { readyValues.push(editorRef.current?.getValue() ?? 'missing-handle'); };
        try {
            await act(async () => {
                root.render(<RichMarkdownEditorPanel resetKey="deferred" value="**Seed**" editorRef={editorRef} onChange={onChange} onReady={onReady} />);
            });
            // Commit the Suspense render before waiting for its lazy imports.
            await act(async () => {
                await vi.dynamicImportSettled();
            });
            expect(engine.sawNull).toBe(true);
            expect(container.querySelector('[data-testid="file-details-rich-editor-toolbar:bold"]')?.getAttribute('aria-pressed')).toBe('true');
            expect(editorRef.current?.getValue()).toContain('**Seed**');
            expect(readyValues).toEqual(['**Seed**']);
            expect(onChange).not.toHaveBeenCalled();
        } finally {
            await act(async () => root.unmount());
            container.remove();
            engine.deferCreation = false;
        }
    });

    it.each(['framed', 'canvas'] as const)('keeps the %s toolbar safe before creation and during editor replacement', async (presentation) => {
        engine.ready = true;
        engine.deferCreation = true;
        engine.sawNull = false;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef: React.MutableRefObject<CodeEditorHandle | null> = { current: null };
        const onChange = vi.fn();
        const render = (resetKey: string, hideFooterToolbar: boolean) => <RichMarkdownEditorPanel
            resetKey={resetKey} value="**Seed**" editorRef={editorRef} onChange={onChange}
            presentation={presentation} hideFooterToolbar={hideFooterToolbar}
        />;
        try {
            await act(async () => {
                root.render(render('first', true));
                await vi.dynamicImportSettled();
            });
            expect(engine.sawNull).toBe(true);
            const first = engine.current;
            expect(first).not.toBeNull();
            // useEditor destroys the previous instance in its passive effect.
            // A newly mounted toolbar subscribes in that same commit, before
            // React processes the replacement editor snapshot.
            await act(async () => root.render(render('second', false)));
            expect(first?.isDestroyed).toBe(true);
            expect(engine.current).not.toBe(first);
            const bold = container.querySelector<HTMLElement>('[data-testid="file-details-rich-editor-toolbar:bold"]');
            expect(bold).not.toBeNull();
            expect(bold?.getAttribute('aria-pressed')).toBe('true');
            expect(editorRef.current?.getValue()).toContain('**Seed**');
            expect(onChange).not.toHaveBeenCalled();
        } finally {
            await act(async () => root.unmount());
            container.remove();
            engine.deferCreation = false;
        }
    });

    it('admits the latest draft and live controller together, retaining the editor on updates', async () => {
        engine.ready = false;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef: React.MutableRefObject<CodeEditorHandle | null> = { current: null };
        const selections: MarkdownSelectionState[] = [];
        let controller: MarkdownEditorController | null = null;
        const getController = (): MarkdownEditorController | null => controller;
        let unsubscribe: (() => void) | undefined;
        const onControllerChange = vi.fn((next: MarkdownEditorController | null) => {
            controller = next;
            unsubscribe?.();
            unsubscribe = next?.subscribeSelection((state) => selections.push(state));
        });
        const onChange = vi.fn();
        const render = (value: string) => <RichMarkdownEditorPanel
            resetKey="draft" value={value} editorRef={editorRef} onChange={onChange}
            onControllerChange={onControllerChange} hideFooterToolbar changeDebounceMs={0}
        />;
        try {
            await act(async () => {
                root.render(render('---\ntitle: original\n---\n# Original'));
                await vi.dynamicImportSettled();
            });
            expect(container.querySelector('[data-testid="rich-markdown-editor-loading"]')).not.toBeNull();
            expect(editorRef.current).toBeNull();
            expect(onControllerChange).not.toHaveBeenCalled();

            await act(async () => root.render(render('---\ntitle: latest\n---\n# Latest')));
            await act(async () => {
                engine.ready = true;
                engine.release();
                await vi.dynamicImportSettled();
            });
            const editor = engine.current;
            const publishedController = getController();
            expect(editor).not.toBeNull();
            expect(publishedController).not.toBeNull();
            expect(editorRef.current).not.toBeNull();
            if (!editor || !publishedController || !editorRef.current) throw new Error('The ready editor/controller was not published');
            expect(container.querySelector('[data-testid="rich-markdown-editor-loading"]')).toBeNull();
            expect(editorRef.current.getValue()).toContain('title: latest');
            expect(editorRef.current.getValue()).toContain('# Latest');
            expect(onChange).not.toHaveBeenCalled();
            const content = container.querySelector<HTMLElement>('.ProseMirror');
            expect(content).not.toBeNull();

            await act(async () => {
                editor.commands.setTextSelection({ from: 1, to: 7 });
                publishedController.runCommand({ kind: 'toggleBold' });
            });
            expect(selections.at(-1)?.marks.bold).toBe(true);
            await act(async () => { await editorRef.current?.flushPendingChange(); });
            expect(onChange.mock.calls.at(-1)?.[0]).toContain('title: latest');
            const edited = editorRef.current.getValue();
            await act(async () => root.render(render(edited)));
            expect(engine.current).toBe(editor);
            expect(container.querySelector('.ProseMirror')).toBe(content);
            expect(controller).toBe(publishedController);
            expect(editorRef.current.getValue()).toBe(edited);
        } finally {
            unsubscribe?.();
            await act(async () => root.unmount());
            container.remove();
        }
        expect(editorRef.current).toBeNull();
        expect(controller).toBeNull();
    });

    it.each([
        { name: 'paragraph and heading', value: 'Plan the route\n\n## Pack supplies', expected: 'Plan the route\n\nPack supplies' },
        { name: 'heading inside a quote', value: '> ## Take a map', expected: 'Take a map' },
        { name: 'paragraph and list', value: 'Pack supplies\n\n- Water\n- Food', expected: 'Pack supplies\n\nWater\n\nFood' },
        { name: 'list inside a quote', value: '> - Water\n> - Food', expected: 'Water\n\nFood' },
        { name: 'heading', value: '## Bring a **map**', expected: 'Bring a **map**' },
    ])('changes $name to paragraphs from the block menu', async ({ value, expected }) => {
        engine.ready = true;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        const key = (id: string) => document.querySelector<HTMLElement>(`[data-testid="markdown-selection-bubble:${id}"]`);
        // Supply the browser geometry used to position the dropdown's portal.
        const layout = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(new DOMRect(100, 100, 200, 40));
        try {
            await act(async () => root.render(<RichMarkdownEditorPanel resetKey="text" value={value}
                editorRef={editorRef} onChange={() => {}} presentation="canvas" selectionBubble changeDebounceMs={0} />));
            await act(async () => { await vi.dynamicImportSettled(); });
            const editor = engine.current!;
            vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 60, top: 50, bottom: 70 });
            const blocks = editor.view.dom.querySelectorAll('p, h2');
            const first = blocks[0]!;
            const last = blocks[blocks.length - 1]!;
            await act(async () => {
                editor.commands.setTextSelection({
                    from: editor.view.posAtDOM(first, 0),
                    to: editor.view.posAtDOM(last, last.childNodes.length),
                });
            });
            await act(async () => { key('block')!.click(); });
            await vi.waitFor(() => expect(key('block:paragraph')).not.toBeNull());
            await act(async () => { key('block:paragraph')!.click(); });
            await vi.waitFor(() => expect(key('block:paragraph')).toBeNull());
            await vi.waitFor(async () => {
                await act(async () => { await editorRef.current!.flushPendingChange(); });
                expect(editorRef.current!.getValue().trimEnd()).toBe(expected);
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
            layout.mockRestore();
        }
    });

    it('keeps a refused address editable and then displays the accepted correction', async () => {
        engine.ready = true;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const original = 'https://example.test/guide';
        const refused = 'unknown-scheme:note';
        const corrected = 'https://example.test/revised';
        const editorRef = { current: null as TextEditorHandle | null };
        const key = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="markdown-link-bubble:${id}"]`);
        const edit = async (value: string) => {
            const input = key<HTMLInputElement>('edit-input:input');
            if (!input) throw new Error('Expected the address input');
            await act(async () => {
                input.value = value;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
        };
        try {
            await act(async () => root.render(<RichMarkdownEditorPanel resetKey="link" value={`[Field notes](${original})`}
                editorRef={editorRef} onChange={() => {}} presentation="canvas" hideFooterToolbar />));
            await act(async () => { await vi.dynamicImportSettled(); });
            const editor = engine.current!;
            vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 60, top: 50, bottom: 70 });
            await act(async () => { editor.commands.setTextSelection(3); });
            await act(async () => { key('edit')!.click(); });
            expect(editor.can().setLink({ href: refused })).toBe(false);
            await edit(refused);
            await act(async () => { key('edit-input:save')!.click(); });
            expect(editor.getAttributes('link').href).toBe(original);
            expect(key<HTMLInputElement>('edit-input:input')?.value).toBe(refused);

            await edit(corrected);
            await act(async () => { key('edit-input:save')!.click(); });
            expect(editor.getAttributes('link').href).toBe(corrected);
            expect(key('edit-input:input')).toBeNull();
        } finally { await act(async () => root.unmount()); container.remove(); }
    });

    it('formats a text selection from the selection bubble, which reads the toolbar\'s command list', async () => {
        engine.ready = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const editorRef = { current: null as TextEditorHandle | null };
        const onChange = vi.fn();
        const bubbleKey = (id: string) => document.querySelector<HTMLElement>(`[data-testid="markdown-selection-bubble:${id}"]`);
        try {
            await act(async () => root.render(<RichMarkdownEditorPanel resetKey="bubble" value="Hello world" editorRef={editorRef}
                onChange={onChange} presentation="canvas" selectionBubble changeDebounceMs={0} />));
            await act(async () => { await vi.dynamicImportSettled(); });
            const editor = engine.current!;
            // jsdom lacks selection geometry; the real engine still owns the selection and its commands.
            vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 60, top: 50, bottom: 70 });
            expect(bubbleKey('surface'), 'a collapsed caret shows no bubble').toBeNull();

            await act(async () => { editor.commands.setTextSelection({ from: 1, to: 6 }); });
            expect(bubbleKey('surface')).not.toBeNull();
            const marks = buildMarkdownFormattingCommands().filter((entry) => entry.group === 'mark');
            expect(marks.length).toBeGreaterThan(0);
            for (const mark of marks) expect(bubbleKey(mark.id), `the bubble offers ${mark.id} from the shared list`).not.toBeNull();

            await act(async () => { bubbleKey('bold')!.click(); });
            await act(async () => { await editorRef.current?.flushPendingChange(); });
            expect(onChange.mock.calls.at(-1)?.[0]).toBe('**Hello** world');

            await act(async () => { editor.commands.setTextSelection(3); });
            // The popover plays its exit before it unmounts.
            await vi.waitFor(() => expect(bubbleKey('surface'), 'collapsing the selection closes the bubble').toBeNull());
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
