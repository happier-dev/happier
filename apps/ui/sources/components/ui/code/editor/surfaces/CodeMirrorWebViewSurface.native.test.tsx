import * as React from 'react';
import { act } from 'react-test-renderer';
import { WebView } from 'react-native-webview';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const postMessageSpy = vi.fn();
let lastWebViewProps: any = null;
let lastWebViewInstance: object | null = null;
let webViewRenderCount = 0;
const unistylesState = vi.hoisted(() => ({
    themeOverride: {
        dark: true,
        colors: {
            syntax: {
                keyword: '#ff79c6',
            },
        },
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                    View: 'View',
                    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.native ?? options.default },
                    PixelRatio: {
                        getFontScale: () => 1,
                    },
                }
    );
});

vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef((props: any, ref: any) => {
        webViewRenderCount += 1;
        lastWebViewProps = props;
        lastWebViewInstance = React.useRef({}).current;
        if (ref) {
            ref.current = {
                postMessage: postMessageSpy,
            };
        }
        return React.createElement('WebView', props, props.children);
    }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { createThemeFixture } = await import('@/dev/testkit/fixtures/themeFixtures');
    const base = await createUnistylesMock();
    const baseRt = base.useUnistyles().rt;
    return {
        ...base,
        useUnistyles: () => ({
            theme: createThemeFixture(unistylesState.themeOverride),
            rt: baseRt,
        }),
    };
});

const runtimeAsset = vi.hoisted(() => ({ reads: 0, failNext: false }));
vi.mock('../bridge/codemirrorWebViewBundle.generated', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    requireCodeMirrorWebViewBundleAsset: () => 'codemirror-native-test-asset',
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {
                runtimeAsset.reads += 1;
                if (runtimeAsset.failNext) {
                    runtimeAsset.failNext = false;
                    throw new Error('codemirror asset unavailable');
                }
            },
        }),
    },
}));

import { CodeMirrorWebViewSurface } from './CodeMirrorWebViewSurface.native';
import {
    clearLoadedCodeMirrorWebViewRuntime,
    loadCodeMirrorWebViewRuntime,
} from '../bridge/codemirrorWebViewRuntime';
import { renderScreen } from '@/dev/testkit';
import type { CodeEditorHandle } from '../codeEditorTypes';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { createEditorDocumentHistory } from '../editorDocumentHistory';


function emitEnvelope(envelope: any) {
    if (!lastWebViewProps?.onMessage) throw new Error('WebView onMessage missing');
    lastWebViewProps.onMessage({ nativeEvent: { data: JSON.stringify(envelope) } });
}

function readRequestDocRequestIdFromPostedMessages(callStartIndex: number): string {
    for (const call of postMessageSpy.mock.calls.slice(callStartIndex)) {
        const raw = call?.[0];
        if (typeof raw !== 'string') continue;
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') continue;
            if (parsed.type !== 'requestDoc') continue;
            const payload = (parsed as any).payload;
            const requestId = payload && typeof payload.requestId === 'string' ? payload.requestId : '';
            if (requestId) return requestId;
        } catch {
            // ignore
        }
    }
    throw new Error('requestDoc envelope not found in posted messages');
}

function findPostedInitPayload(callStartIndex: number): any {
    for (const call of postMessageSpy.mock.calls.slice(callStartIndex)) {
        const raw = call?.[0];
        if (typeof raw !== 'string') continue;
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') continue;
            if (parsed.type !== 'init') continue;
            return (parsed as any).payload ?? null;
        } catch {
            // ignore
        }
    }
    return null;
}

describe('CodeMirrorWebViewSurface (native)', () => {
    beforeEach(async () => {
        runtimeAsset.reads = 0;
        runtimeAsset.failNext = false;
        const { File } = await import('expo-file-system');
        const runtime = new File('file:///app/assets/codemirror-native-test-asset');
        if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* offline codemirror bundle */'));
        await loadCodeMirrorWebViewRuntime();
    });

    it('restarts after a process exit, rejects the interrupted save, and confirms edits on the replacement', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="draft" value="original" onChange={onChange} language="text" />);
        const editor = ref.current!;
        const history = vi.fn();
        editor.subscribeHistory!(history);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'confirmed draft' } });
        emitEnvelope({ v: 1, type: 'history.state', payload: { canUndo: true, canRedo: false } });
        expect(history).toHaveBeenLastCalledWith({ canUndo: true, canRedo: false });
        const options = { matchCase: true, regex: false };
        editor.find!.set('draft', options);
        const interrupted = editor.flushPendingChange().then(() => 'saved', () => 'unconfirmed');
        const deadPage = lastWebViewProps;
        const deadInstance = lastWebViewInstance;
        const start = postMessageSpy.mock.calls.length;

        await act(async () => {
            deadPage.onRenderProcessGone({ nativeEvent: { didCrash: true } });
            deadPage.onMessage({ nativeEvent: { data: JSON.stringify({ v: 1, type: 'docChanged', payload: { doc: 'late stale draft' } }) } });
        });

        expect(lastWebViewInstance).not.toBe(deadInstance);
        expect(await Promise.race([interrupted, Promise.resolve('still waiting')])).toBe('unconfirmed');
        expect(history).toHaveBeenLastCalledWith({ canUndo: false, canRedo: false });
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        expect(findPostedInitPayload(start)).toMatchObject({ doc: 'confirmed draft', readOnly: false });
        expect(postMessageSpy.mock.calls.slice(start).map(([raw]) => JSON.parse(raw))).toContainEqual(
            expect.objectContaining({ type: 'find.set', payload: { query: 'draft', options } }),
        );

        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'kept typing' } });
        expect(onChange).toHaveBeenLastCalledWith('kept typing');
        const saveStart = postMessageSpy.mock.calls.length;
        const save = editor.flushPendingChange();
        emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: readRequestDocRequestIdFromPostedMessages(saveStart), doc: 'kept typing' } });
        await expect(save).resolves.toBeUndefined();
        expect(editor.getValue()).toBe('kept typing');
    });

    it('retries before first ready, restores its retry after editor.ready, and stops after consecutive exits', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="draft" value="original" onChange={vi.fn()} language="text" />);
        const initialPage = lastWebViewInstance;
        const exit = () => act(async () => { lastWebViewProps.onRenderProcessGone({ nativeEvent: { didCrash: true } }); });
        await exit();
        expect(lastWebViewInstance).not.toBe(initialPage);
        const start = postMessageSpy.mock.calls.length;
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        expect(findPostedInitPayload(start)).toMatchObject({ doc: 'original' });
        emitEnvelope({ v: 1, type: 'editor.ready', payload: {} });
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'confirmed draft' } });

        const readyPage = lastWebViewInstance;
        await exit();
        expect(lastWebViewInstance).not.toBe(readyPage);
        expect(screen.findAllByType(WebView)).toHaveLength(1);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        const editor = ref.current!;
        const interrupted = editor.flushPendingChange().then(() => 'saved', () => 'unconfirmed');

        await exit();

        expect(await Promise.race([interrupted, Promise.resolve('still waiting')])).toBe('unconfirmed');
        expect(screen.findAllByType('WebView' as never)).toHaveLength(0);
        await expect(editor.flushPendingChange()).rejects.toThrow('editor_document_snapshot_unconfirmed');
        expect(editor.getValue()).toBe('confirmed draft');
    });

    it.each(['ready', 'readOnly'] as const)('keeps the latest confirmed text when %s initializes the editor again', async (restart) => {
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        const render = (value: string, readOnly = false) => (
            <CodeMirrorWebViewSurface ref={ref} resetKey="draft" value={value} language="text" onChange={onChange} readOnly={readOnly} />
        );
        const screen = await renderScreen(render('Initial notes'));
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        await screen.update(render('Shared notes'));
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'Edited notes' } });
        await screen.update(render('Edited notes'));
        expect(ref.current!.getValue()).toBe('Edited notes');

        const restartStart = postMessageSpy.mock.calls.length;
        if (restart === 'ready') emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        else await screen.update(render('Edited notes', true));

        expect(findPostedInitPayload(restartStart)?.doc).toBe('Edited notes');
        expect(ref.current!.getValue()).toBe('Edited notes');
    });

    it('publishes compact text changes before context and authorizes only the current explicit ghost acceptance', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="inline-bridge" value="a" language="text" onChange={vi.fn()} />);
        let stopContext = () => {};
        try {
            emitEnvelope({ v: 1, type: 'ready', payload: {} });
            const observed: string[] = [];
            stopContext = ref.current!.inlineSuggestions!.subscribeContext(() => { observed.push(ref.current!.getValue()); });
            const context = { line: 1, character: 2, offset: 2, version: 2, eol: '\r\n', selectionCount: 1,
                hasSelection: false, composing: false, suggestWidgetOpen: false };
            const suggestion = { id: 'one', text: 'tail', line: 1, character: 2 };
            emitEnvelope({ v: 1, type: 'inline.context', payload: { context, suggestion, changes: [{ from: 1, to: 1, insert: 'b' }] } });
            expect(observed).toEqual(['ab']);
            const snapshot = ref.current!.inlineSuggestions!.getSuggestion();
            emitEnvelope({ v: 1, type: 'inline.context', payload: { context, suggestion, changes: [] } });
            expect(ref.current!.inlineSuggestions!.getSuggestion()).toBe(snapshot);
            const request = { id: 'one', version: 2, partial: false };
            const acceptMessages = () => postMessageSpy.mock.calls.map(([raw]) => JSON.parse(raw)).filter(message => message.type === 'inline.accept');
            emitEnvelope({ v: 1, type: 'inline.acceptRequested', payload: request });
            expect(acceptMessages()).toEqual([]);
            ref.current!.inlineSuggestions!.setAcceptGuard(() => true);
            emitEnvelope({ v: 1, type: 'inline.acceptRequested', payload: { ...request, version: 1 } });
            expect(acceptMessages()).toEqual([]);
            emitEnvelope({ v: 1, type: 'inline.acceptRequested', payload: request });
            expect(acceptMessages()).toEqual([{ v: 1, type: 'inline.accept', payload: request }]);
        } finally { stopContext(); await screen.unmount(); }
    });
    it('records pending typing and an explicit shared insert as separate undo steps', async () => {
        postMessageSpy.mockClear();
        const history = createEditorDocumentHistory();
        let value = 'seed';
        const onChange = (next: string) => { history.record(value, next); value = next; };
        const ref = React.createRef<CodeEditorHandle>();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="insert-history" value={value} language="text" onChange={onChange} history={history} />);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        const start = postMessageSpy.mock.calls.length;
        await act(async () => { ref.current!.runCommand({ insert: '!' }); });
        const beforeId = readRequestDocRequestIdFromPostedMessages(start);
        const afterStart = postMessageSpy.mock.calls.length;
        await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: beforeId, doc: 'seed typed' } }); });
        const afterId = readRequestDocRequestIdFromPostedMessages(afterStart);
        await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: afterId, doc: 'seed typed!' } }); });
        expect(history.undo(value)).toBe('seed typed');
        expect(history.undo('seed typed')).toBe('seed');
    });
    it('does not consume shared Undo when the WebView never confirms its current document', async () => {
        vi.useFakeTimers();
        try {
            const history = createEditorDocumentHistory();
            history.record('before', 'after');
            const ref = React.createRef<CodeEditorHandle>();
            await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="unconfirmed-history" value="after" language="text" onChange={vi.fn()} history={history} />);
            emitEnvelope({ v: 1, type: 'ready', payload: {} });
            const pendingStart = postMessageSpy.mock.calls.length;
            await act(async () => { ref.current!.runCommand('undo'); });
            const expiredRequestId = readRequestDocRequestIdFromPostedMessages(pendingStart);
            await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
            expect(ref.current!.getValue()).toBe('after');
            expect(history.getSnapshot()).toEqual({ canUndo: true, canRedo: false });
            const failure = ref.current!.flushPendingChange().then(() => false, () => true);
            await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
            expect(await failure).toBe(true);
            emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: expiredRequestId, doc: 'stale draft' } });
            expect(ref.current!.getValue()).toBe('after');
            const recoveryStart = postMessageSpy.mock.calls.length;
            const recovery = ref.current!.flushPendingChange();
            const recoveryId = readRequestDocRequestIdFromPostedMessages(recoveryStart);
            emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: recoveryId, doc: 'after' } });
            await recovery;
        } finally { vi.useRealTimers(); }
    });
    it('drops a cancelled live draft when resetKey changes back to the unchanged original seed', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="edit" value="original" language="text" onChange={onChange} />);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'cancelled draft' } });
        emitEnvelope({ v: 1, type: 'inline.context', payload: { context: { line: 1, character: 15, offset: 15,
            version: 1, eol: '\n', selectionCount: 1, hasSelection: false, composing: false, suggestWidgetOpen: false },
            changes: [], suggestion: { id: 'cancelled-ghost', text: ' tail', line: 1, character: 15 } } });
        ref.current!.inlineSuggestions!.setAcceptGuard(() => true);
        expect(ref.current!.getValue()).toBe('cancelled draft');
        const pendingStart = postMessageSpy.mock.calls.length;
        const cancelledFlush = ref.current!.flushPendingChange().then(() => null, error => error);
        const cancelledRequestId = readRequestDocRequestIdFromPostedMessages(pendingStart);
        await screen.update(<CodeMirrorWebViewSurface ref={ref} resetKey="cancelled" value="original" language="text" onChange={onChange} />);
        expect(await cancelledFlush).toBeInstanceOf(Error);
        const beforeStaleAccept = postMessageSpy.mock.calls.length;
        emitEnvelope({ v: 1, type: 'inline.acceptRequested', payload: { id: 'cancelled-ghost', version: 1, partial: false } });
        expect(postMessageSpy.mock.calls.slice(beforeStaleAccept).map(([raw]) => JSON.parse(raw).type)).not.toContain('inline.accept');
        expect(ref.current!.inlineSuggestions!.getSuggestion()).toBeNull();
        emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: cancelledRequestId, doc: 'cancelled draft' } });
        expect(ref.current!.getValue()).toBe('original');
        const start = postMessageSpy.mock.calls.length;
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        expect(findPostedInitPayload(start)?.doc).toBe('original');
        let flushed = false;
        const flush = ref.current!.flushPendingChange().then(() => { flushed = true; });
        const requestId = readRequestDocRequestIdFromPostedMessages(start);
        emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'original' } });
        await flush;
        expect(flushed).toBe(true);
        expect(ref.current!.getValue()).toBe('original');
    });
    it('rejects an unmounted flush and ignores its late document acknowledgement', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="unmount-flush" value="seed" language="text" onChange={onChange} />);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        const handle = ref.current!;
        const pendingStart = postMessageSpy.mock.calls.length;
        const outcome = handle.flushPendingChange().then(() => null, error => error);
        const requestId = readRequestDocRequestIdFromPostedMessages(pendingStart);
        const deliverLate = lastWebViewProps.onMessage;
        await screen.unmount();
        expect(await outcome).toBeInstanceOf(Error);
        deliverLate({ nativeEvent: { data: JSON.stringify({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'late draft' } }) } });
        expect(handle.getValue()).toBe('seed');
        expect(onChange).not.toHaveBeenCalled();
    });
    it('waits for a queued shared edit before confirming a public flush', async () => {
        const history = createEditorDocumentHistory();
        let value = 'seed';
        const onChange = (next: string) => { history.record(value, next); value = next; };
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="queued-flush" value={value} language="text" onChange={onChange} history={history} />);
        try {
            emitEnvelope({ v: 1, type: 'ready', payload: {} });
            let settled = false;
            let start = postMessageSpy.mock.calls.length;
            let flush!: Promise<void>;
            await act(async () => {
                ref.current!.runCommand({ insert: '!' });
                flush = ref.current!.flushPendingChange().then(() => { settled = true; });
            });
            let requestId = readRequestDocRequestIdFromPostedMessages(start);
            start = postMessageSpy.mock.calls.length;
            await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'seed typed' } }); });
            expect(settled).toBe(false);
            requestId = readRequestDocRequestIdFromPostedMessages(start);
            start = postMessageSpy.mock.calls.length;
            await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'seed typed!' } }); });
            expect(settled).toBe(false);
            requestId = readRequestDocRequestIdFromPostedMessages(start);
            await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'seed typed!' } }); await flush; });
            expect(settled).toBe(true);
            expect(ref.current!.getValue()).toBe('seed typed!');
            expect(history.undo(value)).toBe('seed typed');
            expect(history.undo('seed typed')).toBe('seed');
        } finally { await screen.unmount(); }
    });
    it('flushes the current document before shared Undo and emits tagged replacement bytes', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const history = createEditorDocumentHistory();
        history.record('original', 'draft');
        let value = 'draft';
        const onChange = vi.fn((next: string, change?: { history: 'undo' | 'redo' }) => {
            if (!change) history.record(value, next);
            value = next;
        });
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="shared-history" value="draft" language="text" onChange={onChange} history={history} />);
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        const state = vi.fn();
        ref.current!.subscribeHistory(state);
        expect(state).toHaveBeenLastCalledWith({ canUndo: true, canRedo: false });
        const start = postMessageSpy.mock.calls.length;
        await act(async () => { ref.current!.runCommand('undo'); });
        expect(ref.current!.getValue()).toBe('draft');
        const requestId = readRequestDocRequestIdFromPostedMessages(start);
        await act(async () => { emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'unflushed draft' } }); });
        expect(ref.current!.getValue()).toBe('draft');
        expect(onChange).toHaveBeenLastCalledWith('draft', { history: 'undo' });
        const commands = postMessageSpy.mock.calls.map(([raw]) => JSON.parse(String(raw))).filter(message => message.type === 'command');
        expect(commands.at(-1)?.payload.command).toEqual({ replaceDocument: 'draft', history: 'undo' });
    });
    it('forwards the configured editor save chord through the canonical host dispatcher', async () => {
        postMessageSpy.mockClear();
        const save = vi.fn();
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState().settings;
        try {
            storage.setState({ settings: { ...previous } });
            await renderScreen(<KeyboardShortcutProvider handlers={{ 'files.editor.save': save }}>
                <CodeMirrorWebViewSurface resetKey="save-shortcut" value="one" language="text" onChange={vi.fn()} />
            </KeyboardShortcutProvider>);
            emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
            const configs = postMessageSpy.mock.calls.map(([raw]) => JSON.parse(String(raw))).filter(message => message.type === 'keyboard.config');
            expect(configs.at(-1)?.payload.signatures).toContain('s|shift=false|ctrl=false|meta=true|alt=false');
            emitEnvelope({ v: 1, type: 'keyboard.shortcut', payload: { key: 's', code: 'KeyS', modifiers: { shift: false, ctrl: false, meta: true, alt: false }, repeat: false } });
            expect(save).toHaveBeenCalledOnce();
        } finally {
            await act(async () => { storage.setState({ settings: previous }); });
        }
    });
    it('consumes pointer, activation and cursor bridge events through the canonical handle and ignores malformed positions', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="intelligence" value="one" language="text" onChange={vi.fn()} />);
        expect(ref.current!.getCursorPosition!()).toBeNull();
        const pointer = vi.fn();
        const activate = vi.fn();
        const stopPointer = ref.current!.onPointerPosition!(pointer);
        const stopActivate = ref.current!.onActivatePosition!(activate);
        emitEnvelope({ v: 1, type: 'cursor', payload: { line: 2, character: 3 } });
        expect(ref.current!.getCursorPosition!()).toEqual({ line: 2, character: 3 });
        emitEnvelope({ v: 1, type: 'pointer', payload: { line: 2, character: 3, rect: { x: 10, y: 20, width: 0, height: 22 } } });
        expect(pointer).toHaveBeenLastCalledWith({ line: 2, character: 3, rect: { x: 10, y: 20, width: 0, height: 22 } });
        emitEnvelope({ v: 1, type: 'activate', payload: { line: 2, character: 3 } });
        expect(activate).toHaveBeenLastCalledWith({ line: 2, character: 3 });
        emitEnvelope({ v: 1, type: 'cursor', payload: { line: 0, character: -1 } });
        expect(ref.current!.getCursorPosition!()).toEqual({ line: 2, character: 3 });
        emitEnvelope({ v: 1, type: 'pointer', payload: null });
        expect(pointer).toHaveBeenLastCalledWith(null);
        stopPointer(); stopActivate();
        pointer.mockClear(); activate.mockClear();
        emitEnvelope({ v: 1, type: 'activate', payload: { line: 2, character: 3 } });
        emitEnvelope({ v: 1, type: 'pointer', payload: null });
        expect(pointer).not.toHaveBeenCalled();
        expect(activate).not.toHaveBeenCalled();
    });
    it('exposes bridge selection changes and clears the snapshot when its document is replaced', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="selection" value="one\ntwo" language="text" onChange={vi.fn()} />);
        expect(ref.current?.getSelection?.()).toBeNull();
        const listener = vi.fn();
        const unsubscribe = ref.current!.subscribeSelection!(listener);
        const selection = { startLine: 1, endLine: 2, text: 'ne\ntw', range: { start: 1, end: 6 }, rect: { x: 5, y: 8, width: 0, height: 18 } };
        emitEnvelope({ v: 1, type: 'selection', payload: selection });
        expect(ref.current!.getSelection!()).toEqual({ ...selection, collapsed: false });
        expect(listener).toHaveBeenCalledTimes(1);
        await screen.update(<CodeMirrorWebViewSurface ref={ref} resetKey="new-file" value="elsewhere" language="text" onChange={vi.fn()} />);
        expect(ref.current!.getSelection!()).toBeNull();
        unsubscribe();
        listener.mockClear();
        emitEnvelope({ v: 1, type: 'selection', payload: selection });
        expect(listener).not.toHaveBeenCalled();
    });
    it('answers line and position geometry from the WebView, so a host overlay can follow the text', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="geometry" value="one\ntwo\nthree" language="text" onChange={vi.fn()} />);
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        const listener = vi.fn();
        ref.current!.subscribeSelection!(listener);
        const stopWatching = ref.current!.watchGeometry!([{ line: 2, character: null }, { line: 3, character: 5 }]);
        expect(ref.current!.getLineRect!(2)).toBeNull();
        expect(ref.current!.getPositionRect!(3, 5)).toBeNull();
        const watched = postMessageSpy.mock.calls.map(([raw]) => JSON.parse(raw)).filter((envelope) => envelope.type === 'geometry.watch').at(-1);
        expect(watched?.payload.positions).toEqual([{ line: 2, character: null }, { line: 3, character: 5 }]);
        emitEnvelope({ v: 1, type: 'geometry', payload: { items: [
            { line: 2, character: null, rect: { x: 40, y: 20, width: 300, height: 18 } },
            { line: 3, character: 5, rect: { x: 82, y: 38, width: 0, height: 18 } },
        ] } });
        expect(ref.current!.getLineRect!(2)).toEqual({ x: 40, y: 20, width: 300, height: 18 });
        expect(ref.current!.getPositionRect!(3, 5)).toEqual({ x: 82, y: 38, width: 0, height: 18 });
        expect(listener).toHaveBeenCalled();
        // A line scrolled out of the editor answers null again.
        emitEnvelope({ v: 1, type: 'geometry', payload: { items: [{ line: 2, character: null, rect: null }] } });
        expect(ref.current!.getLineRect!(2)).toBeNull();
        // A new document starts with no geometry.
        await screen.update(<CodeMirrorWebViewSurface ref={ref} resetKey="geometry-2" value="other" language="text" onChange={vi.fn()} />);
        expect(ref.current!.getPositionRect!(3, 5)).toBeNull();
        stopWatching();
        await screen.unmount();
    });
    it('keeps a line that a single read asked for up to date as the text scrolls', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const screen = await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="anchor" value="one" language="text" onChange={() => {}} />);
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        expect(ref.current!.getLineRect!(1)).toBeNull();
        expect(postMessageSpy.mock.calls.map(([raw]) => JSON.parse(raw)).filter(envelope => envelope.type === 'geometry.watch').at(-1)?.payload.positions)
            .toEqual([{ line: 1, character: null }]);
        const answer = (y: number) => emitEnvelope({ v: 1, type: 'geometry', payload: { items: [{ line: 1, character: null, rect: { x: 40, y, width: 300, height: 18 } }] } });
        answer(20);
        answer(-60);
        expect(ref.current!.getLineRect!(1)?.y).toBe(-60);
        await screen.unmount();
    });
    it('reveals after document initialization and publishes engine history without rerendering its host', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        const onReady = vi.fn();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="commands" value="one\ntwo" language="text" onChange={vi.fn()} initialLine={2} onReady={onReady} />);
        const listener = vi.fn();
        const unsubscribe = ref.current!.subscribeHistory(listener);
        expect(listener).toHaveBeenLastCalledWith({ canUndo: false, canRedo: false });
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        expect(findPostedInitPayload(0)).toMatchObject({ reveal: { line: 2, behavior: 'instant' } });
        emitEnvelope({ v: 1, type: 'editor.ready', payload: {} });
        expect(onReady).toHaveBeenCalled();
        ref.current!.runCommand({ insert: '{}' });
        expect(JSON.parse(postMessageSpy.mock.calls.at(-1)![0])).toEqual({ v: 1, type: 'command', payload: { command: { insert: '{}' } } });
        emitEnvelope({ v: 1, type: 'history.state', payload: { canUndo: true, canRedo: false } });
        expect(listener).toHaveBeenLastCalledWith({ canUndo: true, canRedo: false });
        unsubscribe();
        listener.mockClear();
        emitEnvelope({ v: 1, type: 'history.state', payload: { canUndo: false, canRedo: true } });
        expect(listener).not.toHaveBeenCalled();
    });
    it('queues decoration layers until ready and reports the engine-tracked pressed range', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="markers" value="one\ntwo" language="text" onChange={vi.fn()} />);
        expect(ref.current).toHaveProperty('setDecorations', expect.any(Function));
        const marker = { id: 'unit', key: 'content', kind: 'modified' as const, startLine: 2, endLine: 2, removedLines: ['before'] };
        ref.current!.setDecorations!('change', [marker]);
        const pressed = vi.fn();
        const unsubscribe = ref.current!.onDecorationPress!(pressed);
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        expect(postMessageSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)))).toContainEqual({ v: 1, type: 'decorations.set', payload: { layer: 'change', items: [marker] } });
        emitEnvelope({ v: 1, type: 'decorations.press', payload: { layer: 'change', item: { ...marker, startLine: 3, endLine: 3 } } });
        expect(pressed).toHaveBeenLastCalledWith('change', { ...marker, startLine: 3, endLine: 3 });
        unsubscribe();
        pressed.mockClear();
        emitEnvelope({ v: 1, type: 'decorations.press', payload: { layer: 'change', item: marker } });
        expect(pressed).not.toHaveBeenCalled();
    });
    it('removes a queued marker before readiness and forwards a live single-marker removal', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        await renderScreen(<CodeMirrorWebViewSurface ref={ref} resetKey="remove-markers" value="one\ntwo" language="text" onChange={vi.fn()} />);
        const first = { id: 'first', key: 'first', kind: 'modified' as const, startLine: 1, endLine: 1 };
        const second = { ...first, id: 'second', key: 'second', startLine: 2, endLine: 2 };
        ref.current!.setDecorations('change', [first, second]);
        ref.current!.removeDecoration('change', first.id);
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        expect(postMessageSpy.mock.calls.map(([raw]) => JSON.parse(String(raw))))
            .toContainEqual({ v: 1, type: 'decorations.set', payload: { layer: 'change', items: [second] } });
        ref.current!.removeDecoration('change', second.id);
        expect(JSON.parse(String(postMessageSpy.mock.calls.at(-1)![0])))
            .toEqual({ v: 1, type: 'decorations.remove', payload: { layer: 'change', id: second.id } });
    });
    it('queues a travelling query until ready and publishes engine status through the existing handle', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<CodeEditorHandle>();
        await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref, resetKey: 'find', value: 'one\r\ntwo\\n', language: 'plaintext', onChange: vi.fn(),
        }));
        ref.current?.find?.seed('\\n', { matchCase: true, regex: false }, { line: 2, column: 4 });
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        const posted = postMessageSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)));
        expect(posted.at(-1)).toEqual({ v: 1, type: 'find.set', payload: {
            query: '\\n', options: { matchCase: true, regex: false }, target: { line: 2, column: 4 },
        } });
        const listener = vi.fn();
        const unsubscribe = ref.current!.find!.subscribe(listener);
        emitEnvelope({ v: 1, type: 'find.status', payload: {
            query: '\\n', options: { matchCase: true, regex: false },
            status: { kind: 'results', current: 1, total: 1, coverage: 'complete' },
        } });
        expect(ref.current!.find!.getSnapshot()).toEqual({ query: '\\n', options: { matchCase: true, regex: false },
            status: { kind: 'results', current: 1, total: 1, coverage: 'complete' },
        });
        expect(listener).toHaveBeenCalled();
        ref.current!.find!.set('two', { matchCase: false, regex: false });
        emitEnvelope({ v: 1, type: 'find.status', payload: {
            query: '\\n', options: { matchCase: true, regex: false },
            status: { kind: 'results', current: 1, total: 1, coverage: 'complete' },
        } });
        expect(ref.current!.find!.getSnapshot().status).toEqual({ kind: 'searching', total: 0 });
        unsubscribe();
        ref.current!.find!.close();
        expect(ref.current!.find!.isOpen()).toBe(false);
    });
    beforeEach(() => {
        unistylesState.themeOverride = {
            dark: true,
            colors: {
                syntax: {
                    keyword: '#ff79c6',
                },
            },
        };
    });

    it('exposes imperative handle and can flush current doc via request/response', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;

        const ref = React.createRef<any>();

        await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
                    ref,
                    resetKey: '1',
                    value: 'hello',
                    language: 'markdown',
                    onChange: vi.fn(),
                    changeDebounceMs: 10,
                }));

        expect(ref.current).toBeTruthy();
        expect(typeof ref.current.getValue).toBe('function');
        expect(typeof ref.current.flushPendingChange).toBe('function');

        // Editor reports ready; host sends init.
        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        expect(postMessageSpy).toHaveBeenCalled();

        // Editor emits a debounced change update.
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'hello world' } });
        expect(ref.current.getValue()).toBe('hello world');

        // Flush should request the doc snapshot and resolve once received.
        const callCountBeforeFlush = postMessageSpy.mock.calls.length;
        const flushPromise = ref.current.flushPendingChange();
        expect(postMessageSpy).toHaveBeenCalled();

        // Respond with a snapshot (requestId matching is handled by the implementation).
        const requestId = readRequestDocRequestIdFromPostedMessages(callCountBeforeFlush);
        emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId, doc: 'final' } });

        await flushPromise;
        expect(ref.current.getValue()).toBe('final');
    });

    it('re-sends init when readOnly changes after ready', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;

        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'hello',
                    language: 'markdown',
                    onChange: vi.fn(),
                    readOnly: false,
                }));

        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        postMessageSpy.mockClear();

        await act(async () => {
            await screen.update(
                React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'hello',
                    language: 'markdown',
                    onChange: vi.fn(),
                    readOnly: true,
                }),
            );
        });

        expect(findPostedInitPayload(0)).toEqual(expect.objectContaining({
            doc: 'hello',
            readOnly: true,
        }));
    });

    it('re-sends init with the latest editor document when readOnly changes before parent value catches up', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;

        const onChange = vi.fn();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'hello',
                    language: 'markdown',
                    onChange,
                    readOnly: false,
                }));

        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        postMessageSpy.mockClear();

        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'hello world' } });
        expect(onChange).toHaveBeenCalledWith('hello world');
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'hello', history: 'undo' } });
        expect(onChange).toHaveBeenLastCalledWith('hello', { history: 'undo' });
        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'hello world', history: 'redo' } });
        expect(onChange).toHaveBeenLastCalledWith('hello world', { history: 'redo' });

        await act(async () => {
            await screen.update(
                React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'hello',
                    language: 'markdown',
                    onChange,
                    readOnly: true,
                }),
            );
        });

        expect(findPostedInitPayload(0)).toEqual(expect.objectContaining({
            doc: 'hello world',
            readOnly: true,
        }));
    });

    it('does not re-send init when accepting a doc change from the editor', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;

        const onChange = vi.fn();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'test',
                    language: 'markdown',
                    onChange,
                    readOnly: false,
                }));

        emitEnvelope({ v: 1, type: 'ready', payload: { ok: true } });
        postMessageSpy.mockClear();

        emitEnvelope({ v: 1, type: 'docChanged', payload: { doc: 'test 123' } });
        expect(onChange).toHaveBeenCalledWith('test 123');

        await act(async () => {
            await screen.update(
                React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'test 123',
                    language: 'markdown',
                    onChange,
                    readOnly: false,
                }),
            );
        });

        expect(findPostedInitPayload(0)).toBeNull();
    });

    it('keeps typed text the page has not reported yet when the theme changes', async () => {
        const ref = React.createRef<CodeEditorHandle>();
        const onChange = vi.fn();
        const render = () => <CodeMirrorWebViewSurface ref={ref} resetKey="draft" value="saved" language="text" onChange={onChange} />;
        const screen = await renderScreen(render());
        emitEnvelope({ v: 1, type: 'ready', payload: {} });
        const firstHtml = lastWebViewProps.source.html;

        const start = postMessageSpy.mock.calls.length;
        const previousTheme = unistylesState.themeOverride;
        try {
            unistylesState.themeOverride = { dark: true, colors: { syntax: { keyword: '#123456' } } };
            await screen.update(render());
            expect(lastWebViewProps.source.html).toBe(firstHtml);

            await act(async () => {
                emitEnvelope({ v: 1, type: 'docSnapshot', payload: { requestId: readRequestDocRequestIdFromPostedMessages(start), doc: 'typed' } });
            });
            expect(lastWebViewProps.source.html).toContain('#123456');
            emitEnvelope({ v: 1, type: 'ready', payload: {} });
            expect(findPostedInitPayload(start)?.doc).toBe('typed');
            expect(onChange).toHaveBeenLastCalledWith('typed');
        } finally {
            unistylesState.themeOverride = previousTheme;
        }
    });

    it('rebuilds WebView HTML when syntax theme colors change', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;

        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'const message = \"hello\";',
                    language: 'typescript',
                    onChange: vi.fn(),
                }));

        const firstHtml = lastWebViewProps?.source?.html;
        expect(firstHtml).toContain('#ff79c6');

        unistylesState.themeOverride = {
            dark: true,
            colors: {
                syntax: {
                    keyword: '#00ffaa',
                },
            },
        };

        await act(async () => {
            await screen.update(
                React.createElement(CodeMirrorWebViewSurface, {
                    resetKey: '1',
                    value: 'const message = \"hello\";',
                    language: 'typescript',
                    onChange: vi.fn(),
                }),
            );
        });

        expect(lastWebViewProps?.source?.html).toContain('#00ffaa');
        expect(lastWebViewProps?.source?.html).not.toBe(firstHtml);
    });

    it('keeps WebView mounted without re-renders or source prop churn across value updates', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onChange = vi.fn();
        const screen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            resetKey: 'stable-source',
            value: 'line 1',
            language: 'typescript',
            onChange,
        }));
        try {
            expect(webViewRenderCount).toBe(1);
            const initialSource = lastWebViewProps?.source;

            for (let i = 2; i <= 6; i += 1) {
                await act(async () => {
                    await screen.update(React.createElement(CodeMirrorWebViewSurface, {
                        resetKey: 'stable-source',
                        value: `line ${i}`,
                        language: 'typescript',
                        onChange,
                    }));
                });
            }

            expect(webViewRenderCount).toBe(1);
            expect(lastWebViewProps?.source).toBe(initialSource);
        } finally {
            await screen.unmount();
        }
    });

    it('mounts once on cold runtime load without dropping subscriptions, falls back to CDN on read failure, and reloads after shedding', async () => {
        clearLoadedCodeMirrorWebViewRuntime();
        runtimeAsset.reads = 0;
        webViewRenderCount = 0;
        lastWebViewProps = null;

        // Concurrent cold loads share one packaged-asset read.
        const [a, b] = await Promise.all([loadCodeMirrorWebViewRuntime(), loadCodeMirrorWebViewRuntime()]);
        expect(a).toBe('/* offline codemirror bundle */');
        expect(b).toBe(a);
        expect(runtimeAsset.reads).toBe(1);

        // Shedding clears cache and cold mount renders WebView exactly once with offline bundle,
        // without unsubscribing a language-intelligence port bound during mount.
        expect(clearLoadedCodeMirrorWebViewRuntime()).toBe(true);
        const unsubscribe = vi.fn();
        const ref = React.createRef<CodeEditorHandle>();
        const coldScreen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            ref,
            resetKey: 'cold-mount',
            value: 'hello',
            language: 'typescript',
            onChange: vi.fn(),
        }));
        try {
            ref.current!.setLanguageIntelligence!({
                path: 'a.ts',
                inlayHints: false,
                semanticHighlighting: false,
                getSnapshot: () => ({ capabilities: { completion: true, hover: false, definition: false, signatureHelp: false, documentFormatting: false } }),
                subscribe: () => unsubscribe,
                query: async () => null,
            } as any);
            await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
            expect(lastWebViewProps?.source?.html).toContain('/* offline codemirror bundle */');
            expect(lastWebViewProps?.source?.html).not.toContain('cdn.jsdelivr.net');
            expect(unsubscribe).not.toHaveBeenCalled();
            expect(runtimeAsset.reads).toBe(2);
        } finally {
            await coldScreen.unmount();
        }
        expect(unsubscribe).toHaveBeenCalledTimes(1);

        // Transient asset read failure falls back to CDN ESM, and the next open retries and succeeds.
        clearLoadedCodeMirrorWebViewRuntime();
        runtimeAsset.failNext = true;
        webViewRenderCount = 0;
        lastWebViewProps = null;
        const fallbackScreen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            resetKey: 'cdn-fallback',
            value: 'hello',
            language: 'typescript',
            onChange: vi.fn(),
        }));
        try {
            await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
            expect(lastWebViewProps?.source?.html).toContain('cdn.jsdelivr.net');
        } finally {
            await fallbackScreen.unmount();
        }

        webViewRenderCount = 0;
        lastWebViewProps = null;
        const recoveredScreen = await renderScreen(React.createElement(CodeMirrorWebViewSurface, {
            resetKey: 'recovered',
            value: 'hello',
            language: 'typescript',
            onChange: vi.fn(),
        }));
        try {
            await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
            expect(lastWebViewProps?.source?.html).toContain('/* offline codemirror bundle */');
            expect(lastWebViewProps?.source?.html).not.toContain('cdn.jsdelivr.net');
        } finally {
            await recoveredScreen.unmount();
        }
    });
});
