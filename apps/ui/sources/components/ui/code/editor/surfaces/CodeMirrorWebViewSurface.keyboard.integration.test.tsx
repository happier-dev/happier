// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-test-renderer';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as autocomplete from '@codemirror/autocomplete';
import * as search from '@codemirror/search';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { createCodeMirrorDecorations } from '../bridge/codeMirrorDecorations';
import { createCodeMirrorInlineSuggestions } from '../bridge/codeMirrorInlineSuggestions';
import { codeMirrorDocumentOffset } from '../bridge/codeMirrorDocumentOffsets';
import { minimalCodeEditorEdit } from '../codeEditorDocumentEdit';
import type { CodeEditorHandle } from '../codeEditorTypes';

const boundary = vi.hoisted(() => ({ props: null as null | { source: { html: string }; onMessage: (event: { nativeEvent: { data: string } }) => void } }));
const nativeFocus = vi.hoisted(() => ({ releaseFocusForward: vi.fn(), host: { nativeTag: 71 } }));
vi.mock('../bridge/codemirrorWebViewBundle.generated', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    requireCodeMirrorWebViewBundleAsset: () => 'codemirror-runtime-asset',
}));
vi.mock('expo-asset', () => ({
    Asset: { fromModule: (asset: string) => ({ localUri: `file:///app/assets/${asset}`, downloadAsync: async () => {} }) },
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'android', select: (options: Record<string, unknown>) => options.android ?? options.default }, PixelRatio: { getFontScale: () => 1 },
        findNodeHandle: (host: unknown) => host === nativeFocus.host ? nativeFocus.host.nativeTag : null });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The native WebView is the OS boundary. Both sides of its actual bridge and the installed editor remain real.
vi.mock('react-native-webview', () => ({ WebView: React.forwardRef((props: NonNullable<typeof boundary.props>, ref) => {
    boundary.props = props;
    React.useImperativeHandle(ref, () => ({ postMessage: (data: string) => window.dispatchEvent(new MessageEvent('message', { data })) }));
    return React.createElement('WebView');
}) }));

import { CodeMirrorWebViewSurface } from './CodeMirrorWebViewSurface.native';

describe('native editor keyboard leaves the statement the way the web editor does', () => {
    let editor: view.EditorView | null = null;
    let cleanupListeners = () => {};
    let restoreGeometry = () => {};
    let restoreNativeModule = () => {};
    beforeEach(async () => {
        const { File } = await import('expo-file-system');
        const runtime = new File('file:///app/assets/codemirror-runtime-asset');
        if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* installed engine modules */'));
        const { loadCodeMirrorWebViewRuntime } = await import('../bridge/codemirrorWebViewRuntime');
        await loadCodeMirrorWebViewRuntime();
        nativeFocus.releaseFocusForward.mockClear();
        restoreNativeModule = installOptionalNativeModuleForTests('HappierHardwareKeyboardShortcuts', { releaseFocusForward: nativeFocus.releaseFocusForward });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        document.body.innerHTML = '<div id="root"></div>';
        // The production bundle installs these; the stubbed bundle leaves the page script to read them from here.
        vi.stubGlobal('HAPPIER_CODEMIRROR_DOCUMENT_HELPERS', { minimalCodeEditorEdit, codeMirrorDocumentOffset });
        vi.stubGlobal('__CM6__', { ...state, ...view, ...commands, ...language, ...autocomplete, ...search, createCodeMirrorDecorations, createCodeMirrorInlineSuggestions });
        const geometryDescriptors = ['getClientRects', 'getBoundingClientRect'].map(name => [name, Object.getOwnPropertyDescriptor(Range.prototype, name)] as const);
        Object.defineProperties(Range.prototype, {
            getClientRects: { configurable: true, value: () => [] },
            getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
        });
        restoreGeometry = () => {
            for (const [name, descriptor] of geometryDescriptors) {
                if (descriptor) Object.defineProperty(Range.prototype, name, descriptor);
                else Reflect.deleteProperty(Range.prototype, name);
            }
        };
        Object.defineProperty(window, 'ReactNativeWebView', { configurable: true,
            value: { postMessage: (data: string) => boundary.props!.onMessage({ nativeEvent: { data } }) } });
    });
    afterEach(() => {
        editor?.destroy(); editor = null; cleanupListeners(); restoreGeometry();
        vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
        Reflect.deleteProperty(window, 'ReactNativeWebView'); boundary.props = null;
        restoreNativeModule();
    });

    async function mountEditor(value: string, extra: Partial<React.ComponentProps<typeof CodeMirrorWebViewSurface>> = {}) {
        const screen = await renderScreen(<CodeMirrorWebViewSurface testID="keyboard-editor-host" resetKey="keyboard" value={value} language="text" onChange={() => {}} {...extra} />, {
            createNodeMock: element => element.props.testID === 'keyboard-editor-host' ? nativeFocus.host : null,
        });
        const script = boundary.props!.source.html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
        if (!script) throw new Error('WebView source missing');
        const documentListeners = vi.spyOn(document, 'addEventListener');
        const windowListeners = vi.spyOn(window, 'addEventListener');
        cleanupListeners = () => {
            for (const [type, listener] of documentListeners.mock.calls) if (type === 'message') document.removeEventListener(type, listener);
            for (const [type, listener] of windowListeners.mock.calls) if (type === 'message') window.removeEventListener(type, listener);
        };
        await act(async () => { new Function(script)(); });
        const element = document.querySelector<HTMLElement>('.cm-editor');
        editor = element ? view.EditorView.findFromDOM(element) : null;
        if (!editor) throw new Error('Installed editor missing');
        return { screen, engine: editor };
    }
    const press = (engine: view.EditorView, init: KeyboardEventInit) =>
        view.runScopeHandlers(engine, new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }), 'editor');

    it('Tab indents the statement and Shift+Tab outdents it, as Tab does in the web editor', async () => {
        const { screen, engine } = await mountEditor('select 1');
        try {
            await act(async () => { engine.dispatch({ selection: { anchor: 0 } }); });
            await act(async () => { expect(press(engine, { key: 'Tab' })).toBe(true); });
            expect(engine.state.doc.toString()).toMatch(/^\s+select 1$/);
            await act(async () => { expect(press(engine, { key: 'Tab', shiftKey: true })).toBe(true); });
            expect(engine.state.doc.toString()).toBe('select 1');
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('Escape releases native focus from the editor (readOnly=%s)', async (readOnly) => {
        const { screen, engine } = await mountEditor('select 1', { readOnly });
        try {
            engine.contentDOM.focus();
            expect(document.activeElement).toBe(engine.contentDOM);
            await act(async () => { expect(press(engine, { key: 'Escape' })).toBe(true); });
            expect(document.activeElement).not.toBe(engine.contentDOM);
            // DOM blur alone strands Android focus on the WebView: request platform traversal from that host.
            expect(nativeFocus.releaseFocusForward).toHaveBeenCalledWith(nativeFocus.host.nativeTag);
        } finally { await screen.unmount(); }
    });

    it('keeps Tab for the focus order while the editor is read only', async () => {
        const { screen, engine } = await mountEditor('select 1', { readOnly: true });
        try {
            await act(async () => { expect(press(engine, { key: 'Tab' })).toBe(false); });
            expect(engine.state.doc.toString()).toBe('select 1');
        } finally { await screen.unmount(); }
    });
});
