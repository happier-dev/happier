import * as React from 'react';
import { StyleSheet } from 'react-native';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createThemeFixture, renderScreen } from '@/dev/testkit';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import type { FileFindSeed } from '@/components/appShell/panes/fileFindSeedHandoff';
import { FindBar } from '@/components/ui/find/FindBar';
import { KeyboardShortcutProvider, useFindSurfaceRuntime } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const platform = vi.hoisted(() => ({ os: 'ios' }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createFocusableTextInputMock } = await import('@/dev/testkit/mocks/reactNative');
    const TextInput = Object.assign(createFocusableTextInputMock(() => {}), { State: { currentlyFocusedInput: () => null } });
    return createReactNativeWebMock({ TextInput, AccessibilityInfo: { announceForAccessibility() {} },
        Platform: { get OS() { return platform.os; }, select: <T,>(choices: { ios?: T; native?: T; default?: T }) => choices.ios ?? choices.native ?? choices.default } });
});
const keyboard = vi.hoisted(() => ({ isVisible: false, height: 0 }));
vi.mock('@/hooks/ui/useKeyboardHeight', async () => import('@/hooks/ui/useKeyboardHeight.native'));

vi.mock('react-native-keyboard-controller', () => {
    const nativeView = (name: string) => React.forwardRef<unknown, React.PropsWithChildren<Record<string, unknown>>>(
        (props, _ref) => React.createElement(name, props),
    );
    return {
        KeyboardAvoidingView: nativeView('KeyboardAvoidingView'),
        KeyboardStickyView: nativeView('KeyboardStickyView'),
        useKeyboardState: <T,>(selector: (value: typeof keyboard) => T) => selector(keyboard),
    };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

// Vitest does not implement Metro's platform-file resolution. Project the actual native adapter;
// the editor handle, lifecycle publication, bridge, registry and FindBar remain real.
vi.mock('@/components/ui/code/editor/CodeEditor', async () => import('@/components/ui/code/editor/CodeEditor.native'));

const webView = vi.hoisted(() => ({ onMessage: null as null | ((event: { nativeEvent: { data: string } }) => void), post: vi.fn() }));
vi.mock('react-native-webview', async () => {
    const React = await import('react');
    return { WebView: React.forwardRef((props: { onMessage: typeof webView.onMessage }, ref) => {
        webView.onMessage = props.onMessage;
        React.useImperativeHandle(ref, () => ({ postMessage: webView.post, requestFocus() {} }));
        return React.createElement('WebView');
    }) };
});

import { FileEditorPanel } from './FileEditorPanel';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';

describe('file editor Find host', () => {
    it.each(['code', 'markdown'])('keeps an inactive seed, then queues %s into the real native facet and renders live status once', async (kind) => {
        webView.post.mockClear();
        const editorRef = { current: null as CodeEditorHandle | null };
        const consume = vi.fn();
        const seed: FileFindSeed = { query: '\\n', options: { matchCase: true, regex: false },
            target: { kind: 'file', path: 'a.ts', anchor: { kind: 'fileLine', startLine: 2 } } };
        let open: ReturnType<typeof useFindSurfaceRuntime>['open'] = () => false;
        function Probe() { open = useFindSurfaceRuntime().open; return null; }
        const element = (active: boolean, filePath: string) => <KeyboardShortcutProvider handlers={{}}>
            <PluginSurfaceFocusEligibilityProvider active={true}>
                <Probe />
                {kind === 'code' ? <FileEditorPanel theme={createThemeFixture()} editorRef={editorRef} resetKey="a.ts"
                    surfaceId="file:editor" filePath={filePath} active={active}
                    value={'first\\n\r\nsecond\\n'} language="typescript" onChange={() => {}}
                    findSeed={seed} onFindSeedConsumed={consume} /> :
                    <MarkdownCodeEditorField editorRef={editorRef} resetKey="a.ts" sourceOnly
                        findSurfaceId="file:editor" filePath={filePath} active={active}
                        value={'first\\n\r\nsecond\\n'} language="markdown" onChange={() => {}}
                        findSeed={seed} onFindSeedConsumed={consume} />}
            </PluginSurfaceFocusEligibilityProvider>
        </KeyboardShortcutProvider>;
        const screen = await renderScreen(element(false, 'a.ts'));
        expect(consume).not.toHaveBeenCalled();
        expect(open('file:editor')).toBe(false);
        await screen.update(element(true, 'other.ts'));
        expect(consume).not.toHaveBeenCalled();
        await screen.update(element(true, 'a.ts'));
        expect(consume).toHaveBeenCalledTimes(1);
        expect(editorRef.current!.find!.isOpen()).toBe(true);
        const emit = (type: string, payload: object) => webView.onMessage!({ nativeEvent: { data: JSON.stringify({ v: 1, type, payload }) } });
        await act(async () => { emit('ready', { ok: true }); });
        expect(webView.post.mock.calls.map(([raw]) => JSON.parse(String(raw))).filter((envelope) => envelope.type === 'find.set').at(-1)).toEqual({
            v: 1, type: 'find.set', payload: { query: '\\n', options: seed.options, target: { line: 2 } },
        });
        await act(async () => { emit('find.status', { query: seed.query, options: seed.options,
            status: { kind: 'results', total: 2, current: 2, coverage: 'complete' } }); });
        const bars = screen.tree.root.findAllByType(FindBar);
        expect(bars).toHaveLength(1);
        expect(bars[0].props.status).toMatchObject({ total: 2, current: 2 });
        await act(async () => { bars[0].props.onClose(); });
        expect(screen.tree.root.findAllByType(FindBar)).toHaveLength(0);
        expect(editorRef.current!.find!.isOpen()).toBe(false);
    });
});

it('resizes the Android file editor and its key row together above the keyboard', async () => {
    platform.os = 'android';
    try {
        const element = () => <SessionCockpitBottomChromeHeightContext.Provider value={84}>
            <KeyboardShortcutProvider handlers={{}}>
                <PluginSurfaceFocusEligibilityProvider active={true}>
                    <FileEditorPanel resetKey="a.ts" surfaceId="file:editor" filePath="a.ts"
                        active={true} editorRef={{ current: null }}
                        value="const tail = 1;" language="typescript" onChange={() => {}}
                        accessory={{ save: { visible: true, enabled: true, tone: 'primary', onPress() {} } }} />
                </PluginSurfaceFocusEligibilityProvider>
            </KeyboardShortcutProvider>
        </SessionCockpitBottomChromeHeightContext.Provider>;
        const screen = await renderScreen(element());
        const editorFrame = screen.findByType('KeyboardAvoidingView');
        expect(editorFrame.props).toMatchObject({ behavior: 'height', enabled: true, automaticOffset: true });
        expect(editorFrame.findAll((node) => String(node.type) === 'WebView')).toHaveLength(1);
        const keyFrames = () => editorFrame.findAll((node) => String(node.type) === 'KeyboardStickyView');
        expect(keyFrames()).toHaveLength(0);

        Object.assign(keyboard, { isVisible: true, height: 480 });
        await screen.update(element());
        const [keyFrame] = keyFrames();
        expect(keyFrames()).toHaveLength(1);
        expect(keyFrame.props.enabled).toBe(false);
        expect(StyleSheet.flatten(keyFrame.props.style)?.paddingBottom ?? 0).toBe(0);

        Object.assign(keyboard, { isVisible: false, height: 0 });
        await screen.update(element());
        expect(keyFrames()).toHaveLength(0);
        await screen.unmount();
    } finally {
        Object.assign(keyboard, { isVisible: false, height: 0 });
        platform.os = 'ios';
    }
});
