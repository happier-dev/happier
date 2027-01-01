// @vitest-environment jsdom
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as javascript from '@codemirror/lang-javascript';
import * as autocomplete from '@codemirror/autocomplete';
import * as search from '@codemirror/search';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCodeMirrorWebViewHtml } from './codemirrorWebViewHtml';
import { resolveCodeMirrorWebViewLanguageSpec } from './resolveCodeMirrorWebViewLanguageSpec';
import { createCodeMirrorDecorations } from './codeMirrorDecorations';
import { createCodeMirrorLanguageIntelligence } from './codeMirrorLanguageIntelligence';
import { createCodeMirrorInlineSuggestions } from './codeMirrorInlineSuggestions';
import { CodeMirrorWebViewSurface } from '../surfaces/CodeMirrorWebViewSurface.native';
import type { CodeEditorHandle, TextEditorHandle } from '../codeEditorTypes';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { FileEditorPanel } from '@/components/workspaces/files/file/editor/FileEditorPanel';
import { FileEditorAgentPresence } from '@/components/workspaces/files/file/editor/FileEditorAgentPresence';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { KeyboardShortcutProvider, useFindSurfaceRuntime } from '@/keyboard/KeyboardShortcutProvider';
import { createEditorDocumentHistory } from '../editorDocumentHistory';
import { renderScreen } from '@/dev/testkit';
import { getFileLanguageFromPath } from '@/utils/code/fileLanguage';
import { useWorkspaceFileEditorState } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceFileEditorState';

const keyboard = vi.hoisted(() => ({ visible: false }));
vi.mock('react-native-keyboard-controller', async () => {
    const { createKeyboardControllerModuleMock } = await import('@/dev/testkit/mocks/keyboardController');
    return {
        ...await createKeyboardControllerModuleMock(),
        useKeyboardState: (select: (state: { height: number; isVisible: boolean }) => unknown) =>
            select({ height: keyboard.visible ? 300 : 0, isVisible: keyboard.visible }),
    };
});
vi.mock('@/hooks/ui/useKeyboardHeight', () => import('@/hooks/ui/useKeyboardHeight.native'));
// Select the real native implementation, as Metro would for the Raw Markdown field.
vi.mock('@/components/ui/code/editor/CodeEditor', () => import('../CodeEditor.native'));

const nativeBoundary = vi.hoisted(() => ({
    postMessage: vi.fn<(raw: string) => void>(),
    onMessage: null as ((event: { nativeEvent: { data: string } }) => void) | null,
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View', Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default } });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('react-native-webview', () => ({
    // Only the native transport is replaced; both bridge and surface run unchanged.
    WebView: React.forwardRef((props: { onMessage: NonNullable<typeof nativeBoundary.onMessage> }, ref) => {
        nativeBoundary.onMessage = props.onMessage;
        React.useImperativeHandle(ref, () => ({ postMessage: nativeBoundary.postMessage }));
        return null;
    }),
}));

// Load the installed CodeMirror modules through the WebView's embedded-bundle ABI.
vi.mock('./codemirrorWebViewBundle.generated', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    requireCodeMirrorWebViewBundleAsset: () => 'codemirror-runtime-asset',
}));
vi.mock('expo-asset', () => ({
    Asset: { fromModule: (asset: string) => ({ localUri: `file:///app/assets/${asset}`, downloadAsync: async () => {} }) },
}));

type Envelope = { v: number; type: string; payload: { doc?: string; requestId?: string; message?: string; status?: unknown; items?: { line: number; character: number | null }[] } };

/** Hermes keeps no function source: `toString()` answers a stub whose body is not the function. */
function withHermesFunctionSource<T>(build: () => T): T {
    const original = Function.prototype.toString;
    Function.prototype.toString = function hermesToString(this: Function) {
        return `function ${this.name}(${Array.from({ length: this.length }, (_, index) => `a${index}`).join(', ')}) { [bytecode] }`;
    };
    try { return build(); } finally { Function.prototype.toString = original; }
}

function bootBridge(onMessage?: (raw: string) => void, changeDebounceMs = 100, runtime: 'v8' | 'hermes' = 'v8', fontFamily?: string) {
    const messages: Envelope[] = [];
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubGlobal('__CM6__', { ...state, ...view, ...commands, ...language, ...autocomplete, ...search, langs: { javascript }, createCodeMirrorDecorations, createCodeMirrorLanguageIntelligence, createCodeMirrorInlineSuggestions });
    Object.defineProperty(window, 'ReactNativeWebView', {
        configurable: true,
        value: { postMessage: (raw: string) => { messages.push(JSON.parse(raw)); onMessage?.(raw); } },
    });
    const html = (runtime === 'hermes' ? withHermesFunctionSource : <T,>(build: () => T) => build())(() => buildCodeMirrorWebViewHtml({
        theme: {
            backgroundColor: '#000', widgetBackgroundColor: '#000', stickyBackgroundColor: '#000', textColor: '#fff', dividerColor: '#333', lineNumberColor: '#777',
            activeLineColor: '#111', selectionColor: '#555', isDark: true, changeAddedColor: '#32d74b', changeDeletedColor: '#8e8e93',
            syntax: {
                defaultColor: '#fff', keywordColor: '#fff', stringColor: '#fff', commentColor: '#777',
                numberColor: '#fff', functionColor: '#fff',
            },
        },
        wrapLines: true,
        showLineNumbers: true,
        changeDebounceMs,
        maxChunkBytes: 64_000,
        fontFamily,
        embeddedBundle: '/* installed modules supplied by test */',
    }));
    const pageStyle = document.createElement('style');
    pageStyle.textContent = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
    document.head.append(pageStyle);
    // The WebView runs every classic script the page carries before its bridge module.
    for (const classic of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(classic[1]!)();
    const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error('WebView bridge script missing');
    const documentListeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    new Function(script)();
    expect(messages).toEqual([{ v: 1, type: 'ready', payload: { ok: true } }]);
    const send = (type: string, payload: object | null) => window.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ v: 1, type, payload }),
    }));
    const getView = () => {
        const element = document.querySelector<HTMLElement>('.cm-editor');
        const editor = element ? view.EditorView.findFromDOM(element) : null;
        if (!editor) throw new Error('CodeMirror view missing');
        return editor;
    };
    const cleanup = () => {
        getView().destroy();
        pageStyle.remove();
        for (const [type, listener] of documentListeners.mock.calls) {
            if (type === 'message') document.removeEventListener(type, listener);
        }
        for (const [type, listener] of windowListeners.mock.calls) {
            if (type === 'message' || type === 'resize') window.removeEventListener(type, listener);
        }
    };
    return { messages, send, getView, cleanup };
}

describe('native CodeMirror WebView line endings', () => {
    let cleanup: (() => void) | undefined;
    let restoreRangeGeometry: (() => void) | undefined;

    beforeEach(async () => {
        const { File } = await import('expo-file-system');
        const runtime = new File('file:///app/assets/codemirror-runtime-asset');
        if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* installed modules supplied by test */'));
        const { loadCodeMirrorWebViewRuntime } = await import('./codemirrorWebViewRuntime');
        await loadCodeMirrorWebViewRuntime();
        (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // JSDOM has no layout engine; retain the real CodeMirror measurement path over a DOM boundary fixture.
        const descriptors = ['getClientRects', 'getBoundingClientRect'].map((name) => [name, Object.getOwnPropertyDescriptor(Range.prototype, name)] as const);
        Object.defineProperties(Range.prototype, {
            getClientRects: { configurable: true, value: () => [] },
            getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
        });
        restoreRangeGeometry = () => {
            for (const [name, descriptor] of descriptors) {
                if (descriptor) Object.defineProperty(Range.prototype, name, descriptor);
                else Reflect.deleteProperty(Range.prototype, name);
            }
        };
    });

    it('measures a shared overlay line until the last overlay closes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const comment = { startLine: 2, endLine: 2, content: null, close() {} };
        const presence = { startLine: 1, endLine: 2, agentId: null, agentName: 'Agent', reducedMotion: true };
        function Surface({ publishHandle, observe }: {
            publishHandle: React.RefCallback<TextEditorHandle>;
            observe: (handle: TextEditorHandle | null) => void;
        }) {
            const publish = React.useCallback((handle: TextEditorHandle | null) => {
                publishHandle(handle);
                observe(handle);
            }, [publishHandle, observe]);
            return React.createElement(CodeMirrorWebViewSurface, {
                ref: publish, resetKey: 'overlays', value: 'one\ntwo\nthree', language: 'text', onChange() {},
            });
        }
        function Overlays({ showComment, showPresence }: { showComment: boolean; showPresence: boolean }) {
            const [handle, setHandle] = React.useState<TextEditorHandle | null>(null);
            const editorRef = React.useRef<TextEditorHandle | null>(null);
            return React.createElement(KeyboardShortcutProvider, { handlers: {} },
                React.createElement(FileEditorPanel, {
                    resetKey: 'overlays', value: 'one\ntwo\nthree', language: 'text', surfaceId: 'overlays', editorRef,
                    onChange() {},
                    inlineComment: showComment ? comment : null,
                    renderEditor: publishHandle => React.createElement(Surface, { publishHandle, observe: setHandle }),
                }),
                React.createElement(FileEditorAgentPresence, { handle, presence: showPresence ? presence : null }),
            );
        }
        const screen = await renderScreen(React.createElement(Overlays, { showComment: true, showPresence: true }));
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        const deliver = (raw: string) => { const envelope = JSON.parse(raw); bridge.send(envelope.type, envelope.payload); };
        nativeBoundary.postMessage.mockImplementation(deliver);
        const scroll = async () => {
            await act(async () => { vi.advanceTimersByTime(64); });
            const start = bridge.messages.length;
            await act(async () => {
                bridge.getView().scrollDOM.dispatchEvent(new Event('scroll'));
                vi.advanceTimersByTime(64);
            });
            return bridge.messages.slice(start).flatMap(message => message.type === 'geometry'
                ? message.payload.items?.map(({ line, character }) => ({ line, character })) ?? []
                : []);
        };
        try {
            await act(async () => { for (const raw of outbound.splice(0)) deliver(raw); });
            expect(await scroll()).toEqual(expect.arrayContaining([{ line: 1, character: null }, { line: 2, character: null }]));
            await screen.update(React.createElement(Overlays, { showComment: true, showPresence: false }));
            expect(await scroll()).toEqual([{ line: 2, character: null }]);
            await screen.update(React.createElement(Overlays, { showComment: false, showPresence: false }));
            expect(await scroll()).toEqual([]);
        } finally {
            await screen.unmount();
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
        }
    });

    it.each(['short line', 'wrapped row end'] as const)('reveals the focused caret at a %s after the WebView shrinks during typing', layout => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
        vi.stubGlobal('innerHeight', 768);
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const lines = Array.from({ length: 112 }, (_, index) => 'line ' + index);
        const wrapped = layout === 'wrapped row end';
        bridge.send('init', { doc: [...lines, wrapped ? 'wrapped '.repeat(160) : 'line 112'].join('\n') });
        const editor = bridge.getView();
        const reveal = vi.spyOn(view.EditorView, 'scrollIntoView');
        editor.focus();
        const length = editor.state.doc.length;
        const typedAt = wrapped ? editor.state.doc.line(113).from + 80 : length;
        const caret = state.EditorSelection.cursor(typedAt + 1, wrapped ? -1 : 0);
        editor.dispatch({
            changes: { from: typedAt, insert: 'x' }, selection: state.EditorSelection.create([caret]),
            userEvent: 'input.type', scrollIntoView: true,
        });
        vi.runOnlyPendingTimers();
        expect(editor.hasFocus).toBe(true);
        expect(editor.state.selection.main.head).toBe(typedAt + 1);
        reveal.mockClear();
        // JSDOM has no visual wrapping. At a wrap boundary, the same character position either
        // shows a caret at the end of the visible row or the start of the already hidden next row.
        vi.spyOn(editor, 'coordsAtPos').mockImplementation((_pos, side) =>
            wrapped && side !== -1 ? { left: 12, right: 12, top: 770, bottom: 792 }
                : { left: 32, right: 32, top: 668, bottom: 690 });
        const position = editor.lineBlockAt(typedAt + 1);
        const blockBottom = wrapped ? 840 : 690;
        editor.scrollDOM.scrollTop = Math.max(0, position.bottom - blockBottom);
        vi.spyOn(editor.contentDOM, 'getBoundingClientRect').mockReturnValue(
            new DOMRect(0, blockBottom - position.bottom, 400, position.bottom),
        );

        vi.stubGlobal('innerHeight', 460);
        window.dispatchEvent(new Event('resize'));
        vi.runOnlyPendingTimers();
        expect(reveal).toHaveBeenCalledExactlyOnceWith(caret, { y: 'nearest' });
        expect(editor.state.doc.length).toBe(length + 1);
    });

    it.each([
        { raw: false, keyId: 'code-editor-accessory-find', reader: 'code' },
        { raw: true, keyId: 'markdown-editor-accessory-find', reader: 'Raw Markdown' },
    ])('opens the focused shared Find input from the native $reader key row', async ({ raw, keyId }) => {
        keyboard.visible = true;
        const editorRef = React.createRef<TextEditorHandle>();
        function FileEditor() {
            const find = useFindSurfaceRuntime();
            const accessory = {
                save: { visible: false, enabled: false, tone: 'default' as const, onPress() {} },
                onFind: () => find.open('file'),
            };
            const editor = { editorRef, accessory, resetKey: 'file', value: 'one two', onChange() {} };
            return raw
                ? React.createElement(MarkdownCodeEditorField, { ...editor, findSurfaceId: 'file', filePath: 'README.md', sourceOnly: true })
                : React.createElement(FileEditorPanel, { ...editor, surfaceId: 'file', language: 'text' });
        }
        try {
            const screen = await renderScreen(React.createElement(
                KeyboardShortcutProvider,
                { handlers: {} },
                React.createElement(PluginSurfaceFocusEligibilityProvider, { active: true, children: React.createElement(FileEditor) }),
            ));
            try {
                expect(editorRef.current?.find?.presentation).toBe('shared');
                expect(screen.findByTestId('file-editor-find.input')).toBeNull();
                await screen.pressByTestIdAsync(keyId);
                expect(editorRef.current?.find?.isOpen()).toBe(true);
                expect(screen.findByTestId('file-editor-find.input')?.props.autoFocus).toBe(true);
            } finally { await screen.unmount(); }
        } finally { keyboard.visible = false; nativeBoundary.onMessage = null; }
    });

    it('sets monospace fallbacks in the isolated editor for a native-only font', () => {
        const bridge = bootBridge(undefined, undefined, 'hermes', 'HappierMono_400Regular');
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'const answer = 42;' });
        const editor = bridge.getView();
        expect(getComputedStyle(editor.dom).fontFamily).toMatch(/^HappierMono_400Regular, .+monospace$/);
        expect(getComputedStyle(editor.scrollDOM).fontFamily).toBe(getComputedStyle(editor.dom).fontFamily);
    });

    it.each([
        { name: 'takes a new disk version into an untouched editor', typed: false, seed: 'one', incoming: 'agent' },
        { name: 'takes a new disk version into an untouched editor with mixed line endings', typed: false, seed: 'one\r\ntwo\n', incoming: 'agent\r\ntwo\n' },
        { name: 'keeps typing the editor has not reported when the file changes on disk', typed: true, seed: 'one', incoming: 'agent' },
    ])('$name', async ({ typed, seed, incoming }) => {
        const mountedRef = { current: true };
        const observed: { current: ReturnType<typeof useWorkspaceFileEditorState> | null } = { current: null };
        function FileEditor(props: Readonly<{ fileText: string; fileHash: string }>) {
            const editor = useWorkspaceFileEditorState({ accountId: 'alice', scope: { serverId: 's1', machineId: 'm1', rootPath: '/repo' },
                filePath: 'a.ts', displayMode: 'file', ...props, fileWriteSupported: true, setFileWriteSupported() {},
                fileEditorFeatureEnabled: true, filesEditorWebMonacoEnabled: true, filesEditorNativeCodeMirrorEnabled: true,
                filesEditorAutoSave: false, filesEditorChangeDebounceMs: 10, mountedRef, refreshAll: async () => {} });
            observed.current = editor;
            const { editorHandleRef } = editor;
            const publishHandle = React.useCallback((handle: CodeEditorHandle | null) => {
                editorHandleRef.current = handle;
            }, [editorHandleRef]);
            return editor.isEditingFile ? React.createElement(CodeMirrorWebViewSurface, { ref: publishHandle,
                resetKey: String(editor.editorResetKey), value: editor.editorSeedText, language: null,
                history: editor.history, onChange: editor.onEditorChange }) : null;
        }
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const screen = await renderScreen(React.createElement(FileEditor, { fileText: seed, fileHash: 'base' }));
        await act(async () => { observed.current!.startEditingFile(); });
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        const deliver = (raw: string) => { const envelope = JSON.parse(raw); bridge.send(envelope.type, envelope.payload); };
        nativeBoundary.postMessage.mockImplementation(deliver);
        try {
            await act(async () => { for (const raw of outbound.splice(0)) deliver(raw); });
            const resetKey = observed.current!.editorResetKey;
            // The pause after which the engine reports typing has not passed yet.
            if (typed) bridge.getView().dispatch({ changes: { from: 0, insert: 'mine ' } });
            expect(observed.current!.editorDirty).toBe(false);
            await act(async () => { await screen.update(React.createElement(FileEditor, { fileText: incoming, fileHash: 'agent-hash' })); });
            const shown = observed.current!.readSnapshot();
            if (typed) {
                expect(observed.current!.editorResetKey).toBe(resetKey);
                expect(observed.current!.getEditorText()).toBe('mine one');
                expect(shown).toMatchObject({ dirty: true, hash: 'base', conflict: { theirsText: 'agent', theirsHash: 'agent-hash' } });
            } else {
                expect(observed.current!.getEditorText()).toBe(incoming);
                expect(shown).toMatchObject({ dirty: false, savedText: incoming, hash: 'agent-hash', conflict: null });
                expect(observed.current!.history.undo(incoming)).toBeNull();
            }
        } finally {
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
            await screen.unmount();
        }
    });

    it('keeps the selection and undo when a new gutter width arrives with the same language', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const doc = 'let value = 1;';
        bridge.send('init', { doc, language: resolveCodeMirrorWebViewLanguageSpec('javascript'), lineNumberDigits: 2 });
        bridge.getView().dispatch({ changes: { from: doc.length - 2, to: doc.length - 1, insert: '2' }, selection: { anchor: 4, head: 9 } });
        vi.advanceTimersByTime(100);
        const changed = 'let value = 2;';
        bridge.send('init', { doc: changed, language: resolveCodeMirrorWebViewLanguageSpec('javascript'), lineNumberDigits: 3 });

        const editor = bridge.getView();
        expect(editor.state.selection.main).toMatchObject({ anchor: 4, head: 9 });
        bridge.send('command', { command: 'undo' });
        expect(editor.state.doc.toString()).toBe(doc);
    });

    it('keeps buffered typing when JavaScript switches to TypeScript', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const doc = 'type Value = number;';
        bridge.send('init', { doc, language: resolveCodeMirrorWebViewLanguageSpec('javascript') });
        expect(language.syntaxTree(bridge.getView().state).toString()).not.toContain('TypeAliasDeclaration');
        bridge.getView().dispatch({ changes: { from: doc.length, insert: '\nconst value: Value = 1;' } });
        const typed = bridge.getView().state.doc.toString();
        expect(bridge.messages.filter(message => message.type === 'docChanged')).toEqual([]);

        bridge.send('init', { doc, language: resolveCodeMirrorWebViewLanguageSpec('typescript') });
        bridge.send('requestDoc', { requestId: 'after-language-change' });
        vi.advanceTimersByTime(100);

        expect(bridge.messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload)
            .toEqual({ requestId: 'after-language-change', doc: typed });
        expect(bridge.messages.filter(message => message.type === 'docChanged').map(message => message.payload.doc))
            .toEqual([typed]);
        expect(language.syntaxTree(bridge.getView().state).toString()).toContain('TypeAliasDeclaration');
    });

    it('parses JSX in JSX and TSX files, also after switching from a file without it', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const doc = 'const view = <Row title="one">two</Row>;';
        const parsed = (path: string) => {
            bridge.send('init', { doc, language: resolveCodeMirrorWebViewLanguageSpec(getFileLanguageFromPath(path)) });
            return language.syntaxTree(bridge.getView().state).toString();
        };
        for (const [plain, withJsx] of [['a.js', 'a.jsx'], ['a.ts', 'a.tsx']] as const) {
            expect(parsed(plain)).not.toContain('JSXElement');
            expect(parsed(withJsx)).toContain('JSXElement');
        }
    });

    it('conditionally replaces at the engine after typing interleaves with the caller snapshot', async () => {
        const history = createEditorDocumentHistory();
        let text = 'seed';
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref, resetKey: 'conditional-replace', value: text, language: null, history,
            onChange: next => { history.record(text, next); text = next; },
        }));
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        let typeBeforeReplace = false;
        const deliver = (raw: string) => {
            const envelope = JSON.parse(raw) as { type: string; payload: { replacement?: unknown } | null };
            if (envelope.payload?.replacement && typeBeforeReplace) {
                typeBeforeReplace = false;
                bridge.getView().dispatch({ changes: { from: 4, insert: ' typed' } });
            }
            bridge.send(envelope.type, envelope.payload);
        };
        nativeBoundary.postMessage.mockImplementation(deliver);
        for (const raw of outbound) deliver(raw);
        try {
            await act(async () => { await ref.current!.flushPendingChange(); });
            typeBeforeReplace = true;
            await act(async () => {
                expect(await ref.current!.replaceDocumentIfCurrent!({ expectedText: 'seed', replacement: 'agent' }))
                    .toEqual({ ok: false, code: 'version_mismatch' });
            });
            expect(bridge.messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({
                requestId: expect.any(String), doc: 'seed typed', replacement: { ok: false, code: 'version_mismatch' },
            });
            expect(bridge.getView().state.doc.toString()).toBe('seed typed');
            expect(text).toBe('seed typed');
            await act(async () => {
                expect(await ref.current!.replaceDocumentIfCurrent!({ expectedText: 'seed typed', replacement: 'agent' }))
                    .toEqual({ ok: true, before: 'seed typed', after: 'agent' });
            });
            expect(text).toBe('agent');
            expect(history.undo(text)).toBe('seed typed');
            expect(history.undo('seed typed')).toBe('seed');
        } finally {
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
            await screen.unmount();
        }
    });

    it('publishes a zero-debounce edit before the WebView can be detached', () => {
        const bridge = bootBridge(undefined, 0);
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'seed', language: 'text' });
        bridge.getView().dispatch({ changes: { from: 0, insert: 'edit' } });
        expect(bridge.messages.filter(message => message.type === 'docChanged')).toEqual([
            { v: 1, type: 'docChanged', payload: { doc: 'editseed' } },
        ]);
    });

    it('publishes an edit and its selection when the app runtime keeps no function source (Hermes)', () => {
        const bridge = bootBridge(undefined, 0, 'hermes');
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'select 1', language: 'sql' });
        bridge.messages.length = 0;
        bridge.getView().dispatch({ changes: { from: 8, insert: ';' }, selection: { anchor: 9 } });
        expect(bridge.messages.filter(message => message.type === 'docChanged')).toEqual([
            { v: 1, type: 'docChanged', payload: { doc: 'select 1;' } },
        ]);
        expect(bridge.messages.find(message => message.type === 'selection')?.payload).toMatchObject({ range: { start: 9, end: 9 } });
    });

    it('publishes buffered typing before a public flush even when inline context already advanced the native mirror', async () => {
        const history = createEditorDocumentHistory();
        let text = 'seed';
        const publications: string[] = [];
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref, resetKey: 'inline-flush', value: text, language: 'text', history,
            onChange: next => { publications.push(next); history.record(text, next); text = next; },
        }));
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        const deliver = (raw: string) => {
            const envelope = JSON.parse(raw) as { type: string; payload: object };
            bridge.send(envelope.type, envelope.payload);
        };
        nativeBoundary.postMessage.mockImplementation(deliver);
        for (const raw of outbound) deliver(raw);
        try {
            await act(async () => { bridge.getView().dispatch({ changes: { from: 4, insert: ' typed' } }); });
            expect(ref.current!.getValue()).toBe('seed typed');
            expect(text).toBe('seed');
            await act(async () => { await ref.current!.flushPendingChange(); });
            expect(text).toBe('seed typed');
            await act(async () => { await ref.current!.flushPendingChange(); vi.advanceTimersByTime(101); });
            expect(publications).toEqual(['seed typed']);
            expect(history.undo(text)).toBe('seed');
            expect(history.getSnapshot()).toEqual({ canUndo: false, canRedo: true });
        } finally {
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
            await screen.unmount();
        }
    });
    afterEach(() => {
        cleanup?.();
        cleanup = undefined;
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        Reflect.deleteProperty(window, 'ReactNativeWebView');
        restoreRangeGeometry?.();
        restoreRangeGeometry = undefined;
    });

    it('delegates shared Undo before engine history and applies exact tagged bytes without echoing an edit', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'before\r\n', sharedHistory: true });
        const editor = bridge.getView();
        editor.dispatch({ changes: { from: 0, insert: 'after ' } });
        expect(commands.undo(editor)).toBe(false);
        const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
        editor.contentDOM.dispatchEvent(undo);
        expect(undo.defaultPrevented).toBe(true);
        expect(bridge.messages.filter(message => message.type === 'history.command').at(-1)?.payload).toEqual({ command: 'undo' });
        const systemRedo = new InputEvent('beforeinput', { inputType: 'historyRedo', bubbles: true, cancelable: true });
        editor.contentDOM.dispatchEvent(systemRedo);
        expect(systemRedo.defaultPrevented).toBe(true);
        expect(bridge.messages.filter(message => message.type === 'history.command').at(-1)?.payload).toEqual({ command: 'redo' });
        editor.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }));
        expect(bridge.messages.filter(message => message.type === 'history.command')).toHaveLength(2);
        expect(editor.state.doc.toString()).toBe('after before\n');
        bridge.send('command', { command: { replaceDocument: 'before\r\n', history: 'undo' } });
        vi.advanceTimersByTime(101);
        bridge.send('requestDoc', { requestId: 'shared-undo' });
        expect(bridge.messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({ requestId: 'shared-undo', doc: 'before\r\n' });
        expect(bridge.messages.filter(message => message.type === 'docChanged')).toHaveLength(0);
    });

    it('previews an insertion without changing bytes, then accepts through authorization with one isolated undo', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'const café =\r\nnext' });
        const editor = bridge.getView();
        editor.dispatch({ selection: { anchor: editor.state.doc.line(1).to } });
        const rawDoc = () => {
            bridge.send('requestDoc', { requestId: 'inline-bytes' });
            return bridge.messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload.doc;
        };
        bridge.send('inline.set', { id: 'one', text: ' naïve😀\r\nfinish', line: 1, character: 12 });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')?.textContent).toBe(' naïve😀\r\nfinish');
        expect(rawDoc()).toBe('const café =\r\nnext');
        bridge.send('command', { command: 'inlineSuggestAccept' });
        expect(rawDoc()).toBe('const café =\r\nnext');
        const request = bridge.messages.filter(message => message.type === 'inline.acceptRequested').at(-1);
        expect(request?.payload).toMatchObject({ id: 'one', partial: false });
        bridge.send('inline.accept', request!.payload);
        expect(rawDoc()).toBe('const café = naïve😀\r\nfinish\r\nnext');
        bridge.send('command', { command: 'undo' });
        expect(rawDoc()).toBe('const café =\r\nnext');
    });

    it('keeps a matching typed prefix, accepts Unicode words separately, and refuses stale authorization', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'x' });
        const editor = bridge.getView();
        editor.dispatch({ selection: { anchor: 1 } });
        bridge.send('inline.set', { id: 'unicode', text: 'café😀\r\nend', line: 1, character: 1 });
        editor.dispatch({ changes: { from: 1, insert: 'c' }, selection: { anchor: 2 } });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')?.textContent).toBe('afé😀\r\nend');
        bridge.send('command', { command: 'inlineSuggestAcceptWord' });
        const request = bridge.messages.filter(message => message.type === 'inline.acceptRequested').at(-1)!;
        bridge.send('inline.accept', request.payload);
        expect(editor.state.sliceDoc()).toBe('xcafé');
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')?.textContent).toBe('😀\r\nend');
        bridge.send('command', { command: 'undo' });
        expect(editor.state.sliceDoc()).toBe('xc');
        bridge.send('inline.accept', request.payload);
        expect(editor.state.sliceDoc()).toBe('xc');
    });

    it('retires a ghost on an incompatible edit or selection and manual trigger never changes bytes', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'x' });
        const editor = bridge.getView();
        editor.dispatch({ selection: { anchor: 1 } });
        bridge.send('inline.set', { id: 'one', text: 'end', line: 1, character: 1 });
        editor.dispatch({ changes: { from: 0, insert: '!' } });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')).toBeNull();
        bridge.send('inline.set', { id: 'two', text: 'end', line: 1, character: 1 });
        editor.dispatch({ selection: { anchor: 0, head: 1 } });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')).toBeNull();
        bridge.send('command', { command: 'inlineSuggestTrigger' });
        expect(bridge.messages.filter(message => message.type === 'inline.event').at(-1)?.payload).toMatchObject({ kind: 'trigger' });
        expect(editor.state.sliceDoc()).toBe('!x');
    });

    it('suppresses ghost acceptance during composition, with multiple carets, and while a real completion list is pending', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'xy' });
        const editor = bridge.getView();
        editor.dispatch({ effects: state.StateEffect.appendConfig.of(state.EditorState.allowMultipleSelections.of(true)),
            selection: state.EditorSelection.create([state.EditorSelection.cursor(0), state.EditorSelection.cursor(1)]) });
        bridge.send('inline.set', { id: 'multi', text: 'tail', line: 1, character: 1 });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')).toBeNull();
        editor.dispatch({ selection: { anchor: 1 } });
        editor.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        bridge.send('inline.set', { id: 'ime', text: 'tail', line: 1, character: 1 });
        bridge.send('command', { command: 'inlineSuggestAccept' });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')).toBeNull();
        expect(bridge.messages.some(message => message.type === 'inline.acceptRequested')).toBe(false);
        editor.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        editor.dispatch({ effects: state.StateEffect.appendConfig.of(autocomplete.autocompletion({ override: [() => new Promise(() => {})] })) });
        autocomplete.startCompletion(editor);
        expect(autocomplete.completionStatus(editor.state)).toBe('pending');
        bridge.send('inline.set', { id: 'list', text: 'tail', line: 1, character: 1 });
        bridge.send('command', { command: 'inlineSuggestAccept' });
        expect(editor.dom.querySelector('.happier-editor-inline-suggestion')).toBeNull();
        expect(bridge.messages.some(message => message.type === 'inline.acceptRequested')).toBe(false);
        expect(editor.state.doc.toString()).toBe('xy');
    });

    it('reports a single compact UTF-16 edit for a keystroke on a 5k-line CRLF document', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const text = Array.from({ length: 5_000 }, (_, index) => `const value${index} = ${index};`).join('\r\n');
        bridge.send('init', { doc: text });
        const editor = bridge.getView();
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: '😀' }, selection: { anchor: editor.state.doc.length + 2 } });
        expect(bridge.messages.filter(message => message.type === 'inline.context').at(-1)?.payload).toMatchObject({
            changes: [{ from: text.length, to: text.length, insert: '😀' }],
            context: { line: 5_000, offset: text.length + 2, eol: '\r\n' },
        });
        expect(bridge.messages.filter(message => message.type === 'docChanged')).toHaveLength(0);
    });

    it('routes the native autocomplete through controller envelopes and cancels after an incompatible edit', async () => {
        const bridge = bootBridge(); cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'ans' });
        bridge.send('intelligence.configure', { path: 'a.ts', inlayHints: 'off', semanticHighlighting: false, capabilities: { completion: true, completionTriggerCharacters: ['.'] } });
        const editor = bridge.getView(); editor.dispatch({ selection: { anchor: 3 } });
        bridge.send('command', { command: 'suggest' });
        await vi.waitFor(() => expect(bridge.messages.some(message => message.type === 'intelligence.request')).toBe(true));
        const sent = bridge.messages.find(message => message.type === 'intelligence.request');
        expect(sent?.payload).toMatchObject({ kind: 'completion', options: { position: { line: 0, character: 3 } } });
        expect(sent?.payload).not.toHaveProperty('text');
        editor.dispatch({ changes: { from: 3, insert: 'x' } });
        expect(bridge.messages.some(message => message.type === 'intelligence.cancel')).toBe(true);
    });

    it('requests native document, selection and save formatting with the editor tab size', () => {
        const bridge = bootBridge(); cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one\ntwo' });
        bridge.send('intelligence.configure', { path: 'a.ts', inlayHints: 'off', semanticHighlighting: false,
            capabilities: { formatting: true, rangeFormatting: true } });
        bridge.send('command', { command: 'format' });
        bridge.getView().dispatch({ selection: { anchor: 0, head: 3 } });
        bridge.send('command', { command: 'formatSelection' });
        bridge.send('intelligence.format', { id: 'save' });
        const formattingOptions = { tabSize: 2, insertSpaces: true };
        expect(bridge.messages.filter(message => message.type === 'intelligence.request').map(message => message.payload))
            .toMatchObject([
                { kind: 'formatting', options: { formattingOptions } },
                { kind: 'rangeFormatting', options: { formattingOptions, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } } },
                { kind: 'formatting', options: { formattingOptions } },
            ]);
    });

    it('removes one tracked decoration through the bridge without reseeding the shifted remainder', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'first\nsecond\nthird\nlast' });
        bridge.send('decorations.set', { layer: 'change', items: [
            { id: 'first', key: 'first', kind: 'modified', startLine: 1, endLine: 1 },
            { id: 'last', key: 'last', kind: 'modified', startLine: 4, endLine: 4 },
        ] });
        const editor = bridge.getView();
        editor.dispatch({ changes: { from: 0, insert: 'before\n' } });
        bridge.send('decorations.remove', { layer: 'change', id: 'first' });
        bridge.send('command', { command: 'nextChange' });
        expect(bridge.messages.filter(message => message.type === 'decorations.press').at(-1)?.payload)
            .toMatchObject({ layer: 'change', item: { id: 'last', startLine: 5 } });
        bridge.send('decorations.remove', { layer: 'change', id: 'last' });
        const presses = bridge.messages.filter(message => message.type === 'decorations.press').length;
        bridge.send('command', { command: 'nextChange' });
        expect(bridge.messages.filter(message => message.type === 'decorations.press')).toHaveLength(presses);
    });

    it('reads a pressed change from its first column when the editor was scrolled sideways', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: `const label = '${'x'.repeat(400)}';\nlast` });
        bridge.send('decorations.set', { layer: 'change', items: [{ id: 'long', key: 'long', kind: 'modified', startLine: 1, endLine: 1 }] });
        const editor = bridge.getView();
        editor.scrollDOM.scrollLeft = 240;
        expect(editor.scrollDOM.scrollLeft).toBe(240);
        const mark = editor.dom.querySelector('.happier-editor-gutter-change .cm-gutterElement:not(:first-child)')
            ?? editor.dom.querySelector('.happier-editor-gutter-change .cm-gutterElement');
        if (!mark) throw new Error('change gutter missing');
        mark.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 1, clientY: 1 }));
        expect(bridge.messages.filter(message => message.type === 'decorations.press').at(-1)?.payload).toMatchObject({ layer: 'change', item: { id: 'long' } });
        expect(editor.scrollDOM.scrollLeft).toBe(0);
    });

    it('publishes the current line at a caret and exact CRLF selection text with whole-line anchor bounds', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'first\r\nsecond\r\nthird' });
        const selections = () => bridge.messages.filter((message) => message.type === 'selection');
        expect(selections().at(-1)?.payload).toMatchObject({ startLine: 1, endLine: 1, text: 'first' });
        const editor = bridge.getView();
        editor.dispatch({ selection: { anchor: 2, head: editor.state.doc.line(3).from } });
        expect(selections().at(-1)?.payload).toMatchObject({ startLine: 1, endLine: 2, text: 'rst\r\nsecond\r\n' });
        editor.dispatch({ selection: { anchor: editor.state.doc.line(2).from + 1 } });
        expect(selections().at(-1)?.payload).toMatchObject({ startLine: 2, endLine: 2, text: 'second' });
        editor.dispatch({ changes: { from: editor.state.doc.line(2).to, insert: '!' } });
        expect(selections().at(-1)?.payload).toMatchObject({ startLine: 2, endLine: 2, text: 'second!' });
    });

    it('carries original-document UTF-16 caret and selection offsets through the native bridge', async () => {
        const text = '😀 same\r\nsame\r\nlast';
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref, resetKey: 'offsets', value: text, language: 'sql', onChange: () => {},
        }));
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        const deliver = (raw: string) => {
            const envelope = JSON.parse(raw) as { type: string; payload: object };
            bridge.send(envelope.type, envelope.payload);
        };
        nativeBoundary.postMessage.mockImplementation(deliver);
        for (const raw of outbound) deliver(raw);
        try {
            const editor = bridge.getView();
            expect(ref.current?.getSelection?.()).toMatchObject({ range: { start: 0, end: 0 } });
            await act(async () => { editor.dispatch({ selection: { anchor: editor.state.doc.line(2).from + 2 } }); });
            expect(ref.current?.getSelection?.()).toMatchObject({ range: { start: 11, end: 11 }, collapsed: true });
            await act(async () => { editor.dispatch({ selection: { anchor: editor.state.doc.line(3).from, head: 3 } }); });
            expect(ref.current?.getSelection?.()).toMatchObject({ range: { start: 3, end: 15 }, text: text.slice(3, 15), collapsed: false });
        } finally {
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
            await screen.unmount();
        }
    });

    it('requests and applies portable completions through the native editor without a workspace language server', async () => {
        const text = '😀 same\r\nse';
        const complete = vi.fn(async (_position: { offset: number; line: number; character: number; explicit: boolean }, _signal: AbortSignal) => [
            { label: 'second', detail: 'text', range: { start: 9, end: 11 } },
        ]);
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref, resetKey: 'completion', value: text, language: 'sql', onChange, completionSource: { complete },
        }));
        const outbound: string[] = [];
        nativeBoundary.postMessage.mockImplementation(raw => { outbound.push(raw); });
        const bridge = bootBridge(raw => nativeBoundary.onMessage?.({ nativeEvent: { data: raw } }));
        cleanup = bridge.cleanup;
        const deliver = (raw: string) => {
            const envelope = JSON.parse(raw) as { type: string; payload: object };
            bridge.send(envelope.type, envelope.payload);
        };
        nativeBoundary.postMessage.mockImplementation(deliver);
        for (const raw of outbound) deliver(raw);
        try {
            const editor = bridge.getView();
            editor.dispatch({ selection: { anchor: editor.state.doc.length } });
            await act(async () => { autocomplete.startCompletion(editor); await vi.advanceTimersByTimeAsync(100); });
            expect(complete).toHaveBeenCalledWith({ offset: 11, line: 2, character: 2, explicit: true }, expect.any(AbortSignal));
            expect(autocomplete.currentCompletions(editor.state).map(item => item.label)).toEqual(['second']);
            await act(async () => {
                await vi.waitFor(() => expect(autocomplete.acceptCompletion(editor)).toBe(true));
                await ref.current!.flushPendingChange();
            });
            expect(onChange).toHaveBeenLastCalledWith('😀 same\r\nsecond');
            let pendingSignal: AbortSignal | undefined;
            let settle: (items: Awaited<ReturnType<typeof complete>>) => void = () => {};
            complete.mockResolvedValue([]).mockImplementationOnce((_position, signal) => {
                pendingSignal = signal;
                return new Promise(resolve => { settle = resolve; });
            });
            await act(async () => { autocomplete.startCompletion(editor); await vi.advanceTimersByTimeAsync(100); });
            expect(pendingSignal?.aborted).toBe(false);
            await act(async () => { editor.dispatch({ changes: { from: editor.state.doc.length, insert: 'x' } }); });
            expect(pendingSignal?.aborted).toBe(true);
            await act(async () => { settle([{ label: 'stale', detail: 'text', range: { start: 9, end: 11 } }]); await vi.advanceTimersByTimeAsync(100); });
            expect(autocomplete.currentCompletions(editor.state).map(item => item.label)).not.toContain('stale');
        } finally {
            nativeBoundary.postMessage.mockReset();
            nativeBoundary.onMessage = null;
            await screen.unmount();
        }
    });

    it('forwards only configured editor shortcuts before native CodeMirror handlers and preserves composing input', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one\ntwo' });
        bridge.send('decorations.set', { layer: 'change', items: [{ id: 'two', key: 'two', kind: 'modified', startLine: 2, endLine: 2 }] });
        bridge.send('keyboard.config', { signatures: ['i|shift=false|ctrl=false|meta=true|alt=false'] });
        const editor = bridge.getView();
        const sendKey = (init: KeyboardEventInit) => {
            const event = new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true, cancelable: true, ...init });
            editor.contentDOM.dispatchEvent(event);
            return event;
        };
        expect(sendKey({ key: 'F5', code: 'F5', altKey: true }).defaultPrevented).toBe(false);
        expect(bridge.messages.some(message => message.type === 'decorations.press')).toBe(false);
        expect(sendKey({ metaKey: true }).defaultPrevented).toBe(true);
        const shortcut = bridge.messages.filter((message) => message.type === 'keyboard.shortcut');
        expect(shortcut).toHaveLength(1);
        expect(shortcut[0].payload).toMatchObject({ key: 'i', code: 'KeyI', modifiers: { shift: false, ctrl: false, meta: true, alt: false } });
        expect(sendKey({ metaKey: true, isComposing: true }).defaultPrevented).toBe(false);
        bridge.send('keyboard.config', { signatures: [] });
        expect(sendKey({ metaKey: true }).defaultPrevented).toBe(false);
        expect(bridge.messages.filter((message) => message.type === 'keyboard.shortcut')).toHaveLength(1);
    });

    it('bridges pointer, activation and cursor positions from the real editor in UTF-16', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one\n😀 symbol' });
        const editor = bridge.getView();
        editor.dispatch({ selection: { anchor: 7 } });
        expect(bridge.messages).toContainEqual({ v: 1, type: 'cursor', payload: { line: 2, character: 3 } });
        vi.spyOn(editor, 'posAtCoords').mockReturnValue(7);
        vi.spyOn(editor, 'coordsAtPos').mockReturnValue({ left: 10, right: 10, top: 20, bottom: 42 });
        editor.contentDOM.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 20 }));
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'pointer', payload: {
            line: 2, character: 3, rect: { x: 10, y: 20, width: 0, height: 22 },
        } });
        const click = new MouseEvent('mousedown', { bubbles: true, cancelable: true, metaKey: true, clientX: 10, clientY: 20 });
        editor.contentDOM.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'activate', payload: { line: 2, character: 3 } });
        editor.contentDOM.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'pointer', payload: null });
        const activations = bridge.messages.filter((message) => message.type === 'activate').length;
        editor.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, metaKey: true, button: 2, clientX: 10, clientY: 20 }));
        expect(bridge.messages.filter((message) => message.type === 'activate')).toHaveLength(activations);
    });

    it('executes accessory commands and whole-document replacement as one undoable edit, guarded during composition', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one\ntwo\nthree' });
        bridge.send('reveal', { line: 2, select: true });
        const editor = bridge.getView();
        expect(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)).toBe('two');
        bridge.send('command', { command: { insert: 'TWO' } });
        expect(editor.state.doc.toString()).toBe('one\nTWO\nthree');
        bridge.send('command', { command: 'indent' });
        expect(editor.state.doc.line(2).text).toBe('  TWO');
        bridge.send('command', { command: 'outdent' });
        expect(editor.state.doc.line(2).text).toBe('TWO');
        bridge.send('command', { command: { replaceDocument: 'one\nSECOND\nthree' } });
        expect(editor.state.doc.toString()).toBe('one\nSECOND\nthree');
        bridge.send('command', { command: 'undo' });
        expect(editor.state.doc.toString()).toBe('one\nTWO\nthree');
        expect(bridge.messages.filter(message => message.type === 'docChanged').at(-1)?.payload)
            .toEqual({ doc: 'one\nTWO\nthree', history: 'undo' });
        expect(bridge.messages).toContainEqual({ v: 1, type: 'history.state', payload: { canUndo: true, canRedo: true } });
        bridge.send('command', { command: 'redo' });
        expect(editor.state.doc.line(2).text).toBe('SECOND');
        expect(bridge.messages.filter(message => message.type === 'docChanged').at(-1)?.payload)
            .toEqual({ doc: 'one\nSECOND\nthree', history: 'redo' });
        Object.defineProperty(editor, 'composing', { configurable: true, value: true });
        bridge.send('command', { command: { insert: 'ignored' } });
        bridge.send('command', { command: 'undo' });
        expect(editor.state.doc.line(2).text).toBe('SECOND');
    });

    it('finds literal backslashes on the live CRLF document, seeds the addressed hit and preserves selection on close', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: '😀 first\\n\r\nsecond\\n\r\nthird\\n' });
        bridge.send('find.set', { query: '\\n', options: { matchCase: true, regex: false }, target: { line: 2, column: 7 } });
        const editor = bridge.getView();
        expect(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)).toBe('\\n');
        expect(editor.state.doc.lineAt(editor.state.selection.main.from).number).toBe(2);
        expect(bridge.messages.at(-1)).toMatchObject({ type: 'find.status', payload: {
            status: { kind: 'results', current: 2, total: 3, coverage: 'complete' },
        } });
        expect(document.querySelector('.cm-search')).toBeNull();
        expect(document.querySelectorAll('.cm-searchMatch')).toHaveLength(3);
        expect(document.querySelectorAll('.cm-searchMatch-selected')).toHaveLength(1);

        bridge.send('find.step', { direction: 1 });
        expect(editor.state.doc.lineAt(editor.state.selection.main.from).number).toBe(3);
        expect(bridge.messages.at(-1)?.payload.status).toMatchObject({ current: 3, total: 3 });
        const selection = editor.state.selection;
        bridge.send('find.close', {});
        expect(editor.state.selection).toBe(selection);
        expect(bridge.messages.at(-1)?.payload.status).toEqual({ kind: 'idle' });
        bridge.send('requestDoc', { requestId: 'after-find' });
        expect(bridge.messages.at(-1)?.payload.doc).toBe('😀 first\\n\r\nsecond\\n\r\nthird\\n');
    });

    it('reports invalid regex and refreshes counts from edits before the host change debounce', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one two' });
        bridge.send('find.set', { query: '[', options: { matchCase: false, regex: true } });
        expect(bridge.messages.at(-1)?.payload.status).toEqual({ kind: 'invalidPattern' });
        bridge.send('find.set', { query: 'one', options: { matchCase: false, regex: false } });
        bridge.getView().dispatch({ changes: { from: 7, insert: ' one' } });
        expect(bridge.messages.filter(message => message.type === 'find.status').at(-1)?.payload.status).toMatchObject({ kind: 'results', total: 2 });
    });

    it.each(['\r\n', '\r', '\n'])('preserves %j in snapshots, debounced changes and stale-host flushes', (separator) => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        const initial = `one${separator}two${separator}`;
        bridge.send('init', { doc: initial });
        bridge.send('requestDoc', { requestId: 'initial' });
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'docSnapshot', payload: { requestId: 'initial', doc: initial } });

        const editor = bridge.getView();
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: `three${separator}` } });
        vi.advanceTimersByTime(100);
        const changed = `${initial}three${separator}`;
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'docChanged', payload: { doc: changed } });

        editor.dispatch({ selection: { anchor: 2 } });
        const beforeEcho = editor.state;
        bridge.send('setDoc', { doc: changed });
        expect(editor.state).toBe(beforeEcho);
        expect(editor.state.selection.main.anchor).toBe(2);

        editor.dispatch({ changes: { from: editor.state.doc.length, insert: 'four' } });
        bridge.send('setDoc', { doc: changed });
        expect(bridge.messages.at(-1)).toEqual({ v: 1, type: 'docChanged', payload: { doc: `${changed}four` } });
        bridge.send('requestDoc', { requestId: 'latest' });
        expect(bridge.messages.at(-1)?.payload.doc).toBe(`${changed}four`);
    });

    it('detects the separator again when the host replaces the document', () => {
        const bridge = bootBridge();
        cleanup = bridge.cleanup;
        bridge.send('init', { doc: 'one\r\ntwo\r\n' });
        bridge.send('setDoc', { doc: 'alpha\rbeta\r' });
        bridge.send('requestDoc', { requestId: 'replacement' });
        expect(bridge.messages.at(-1)?.payload.doc).toBe('alpha\rbeta\r');
        const editor = bridge.getView();
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: 'gamma\r' } });
        vi.advanceTimersByTime(100);
        expect(bridge.messages.at(-1)?.payload.doc).toBe('alpha\rbeta\rgamma\r');
    });
});
