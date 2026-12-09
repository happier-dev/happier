import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    resetSessionDraftValueCachesForTests,
    writeSessionDraftValue,
} from '@/dev/testkit/sessionDraftRepositoryTestkit';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const probes = vi.hoisted(() => ({
    animatedValuesCreated: 0,
    interpolateCalls: 0,
    animatedTimingCalls: 0,
    sharedValues: 0,
    animatedStyles: 0,
    animatedStyleDeps: [] as Array<readonly unknown[] | undefined>,
    derivedValues: 0,
    skiaPathCreated: 0,
    skiaPathDisposed: 0,
    skiaEnableMakeFromSvg: false,
    webViewRenders: 0,
    webViewSources: [] as unknown[],
    webViewOnMessages: [] as unknown[],
    webViewPostMessage: vi.fn(),
    lastWebViewProps: null as Record<string, unknown> | null,
    hostedArtifactFrameProps: [] as Array<Record<string, unknown>>,
    motionLevel: 'subtle' as 'full' | 'subtle' | 'minimal',
    animatedNumbersEnabled: true,
    scaffoldLayoutBottomInset: { value: 0 },
    scaffoldLayoutSetHeight: vi.fn(),
    scaffoldLayoutFreshWrapper: true,
    themeDark: false,
    mmkvStore: new Map<string, string>(),
}));

vi.mock('react-native', async () => {
    const base = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({
        platformOS: 'ios',
    });

    class TrackedAnimatedValue {
        private _value: number;
        constructor(initial: number) {
            this._value = initial;
            probes.animatedValuesCreated += 1;
        }
        setValue(next: number) {
            this._value = next;
        }
        __getValue() {
            return this._value;
        }
        interpolate(config: { inputRange: number[]; outputRange: Array<number | string> }) {
            probes.interpolateCalls += 1;
            return {
                __config: config,
                __getValue: () => config.outputRange[0],
            };
        }
    }

    const timing = (value: TrackedAnimatedValue, config: { toValue: number }) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            probes.animatedTimingCalls += 1;
            value.setValue(config.toValue);
            cb?.({ finished: true });
        },
        stop: () => {},
    });

    const parallel = (animations: Array<{ start: (cb?: (result: { finished: boolean }) => void) => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const anim of animations) anim.start();
            cb?.({ finished: true });
        },
        stop: () => {},
    });

    return {
        ...base,
        View: 'View',
        Animated: {
            ...base.Animated,
            Value: TrackedAnimatedValue,
            timing,
            parallel,
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Animated.View', props, props.children),
            Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Animated.Text', props, props.children),
        },
    };
});

vi.mock('react-native-reanimated', async () => {
    const base = await (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({
        settleTimingCallbacks: true,
    });
    return {
        ...base,
        useSharedValue: <T,>(initial: T) => {
            probes.sharedValues += 1;
            return base.useSharedValue(initial);
        },
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: readonly unknown[]) => {
            probes.animatedStyles += 1;
            probes.animatedStyleDeps.push(deps);
            return base.useAnimatedStyle(updater);
        },
        useDerivedValue: <T,>(updater: () => T, _deps?: readonly unknown[]) => {
            probes.derivedValues += 1;
            return base.useDerivedValue(updater);
        },
    };
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const mock = await createUnistylesMock();
    return {
        ...mock,
        useUnistyles: () => {
            const current = mock.useUnistyles();
            return {
                ...current,
                theme: {
                    ...current.theme,
                    dark: probes.themeDark,
                },
            };
        },
    };
});

vi.mock('@shopify/react-native-skia', () => ({
    Canvas: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('SkiaCanvas', props, props.children),
    Path: (props: Record<string, unknown>) => React.createElement('SkiaPath', props),
    Skia: {
        Path: {
            MakeFromSVGString: (svg: string) => {
                if (!probes.skiaEnableMakeFromSvg) return null;
                probes.skiaPathCreated += 1;
                return {
                    svg,
                    dispose: () => {
                        probes.skiaPathDisposed += 1;
                    },
                };
            },
        },
    },
}));

vi.mock('react-native-svg', () => ({
    Svg: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Svg', props, props.children),
    Path: (props: Record<string, unknown>) => React.createElement('SvgPath', props),
}));

vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef((props: Record<string, unknown>, ref: React.ForwardedRef<unknown>) => {
        probes.webViewRenders += 1;
        probes.webViewSources.push(props.source);
        probes.webViewOnMessages.push(props.onMessage);
        probes.lastWebViewProps = props;
        if (ref && typeof ref === 'object') {
            (ref as React.MutableRefObject<unknown>).current = {
                postMessage: probes.webViewPostMessage,
                requestFocus: vi.fn(),
            };
        }
        return React.createElement('WebView', props);
    }),
}));

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) { return probes.mmkvStore.get(key); }
        set(key: string, value: string) { probes.mmkvStore.set(key, value); }
        delete(key: string) { probes.mmkvStore.delete(key); }
        getAllKeys() { return [...probes.mmkvStore.keys()]; }
        clearAll() { probes.mmkvStore.clear(); }
    }
    return { MMKV };
});

vi.mock('@/components/instrument/motion/useMotionPreferences', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/instrument/motion/useMotionPreferences')>();
    return {
        ...actual,
        useMotionPreferences: () => actual.resolveMotionPreferences({
            visualEffectsLevel: probes.motionLevel,
            animatedNumbers: probes.animatedNumbersEnabled,
            hapticsEnabled: true,
            contextGaugeStyle: 'gauge',
            osReduceMotion: false,
            isWeb: false,
        }),
    };
});

vi.mock('@/components/plugins/hostedWeb/HostedArtifactFrame.native', () => ({
    HostedArtifactFrame: (props: Record<string, unknown>) => {
        probes.hostedArtifactFrameProps.push(props);
        return React.createElement('HostedArtifactFrame', props);
    },
    HostedInlineDocumentFrame: (props: Record<string, unknown>) =>
        React.createElement('HostedInlineDocumentFrame', props),
}));

vi.mock('@/components/browser/adapters/HostedPluginTarget.native', () => ({
    HostedPluginTarget: (props: Record<string, unknown>) =>
        React.createElement('HostedPluginTarget', props),
}));

vi.mock('@/components/browser/frame/BrowserFrameLoading', () => ({
    BrowserFrameLoading: (props: Record<string, unknown>) =>
        React.createElement('BrowserFrameLoading', props),
}));

vi.mock('@/components/sessions/keyboardAvoidance/useComposerKeyboardLayout.native', () => ({
    useComposerKeyboardLayout: () => ({
        availablePanelHeight: { value: 0 },
        bottomInset: probes.scaffoldLayoutBottomInset,
        composerHeight: { value: 0 },
        isKeyboardLiftSuppressed: { value: false },
        keyboardHeightForInset: { value: 0 },
        keyboardHeightLive: { value: 0 },
        keyboardProgress: { value: 0 },
        listBottomInset: { value: 0 },
        setComposerMeasuredHeight: probes.scaffoldLayoutSetHeight,
    }),
}));

vi.mock('@/modal', () => ({
    useOptionalModal: () => ({ isKeyboardLiftSuppressedByModal: false, state: { modals: [] } }),
}));

vi.mock('@/modal/context/ModalBoundaryContext', () => ({
    useIsInsideModalBoundary: () => false,
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSettingMutable: (key: string) => [key === 'titleStripThemeToggleVisible' ? true : 'light', vi.fn()],
        useActiveServerAccountScope: () => ({ serverId: 'server-a', accountId: 'account-a' }),
    });
});

vi.mock('@/components/ui/popover', () => ({
    Popover: () => null,
}));

vi.mock('@/components/settings/appearance/useApplyThemeSelection', () => ({
    resolveThemeMode: (value: string) => value,
    useApplyThemeSelection: () => vi.fn(),
    useToggleThemeMode: () => vi.fn(),
}));

function resetProbes() {
    probes.animatedValuesCreated = 0;
    probes.interpolateCalls = 0;
    probes.animatedTimingCalls = 0;
    probes.sharedValues = 0;
    probes.animatedStyles = 0;
    probes.animatedStyleDeps.length = 0;
    probes.derivedValues = 0;
    probes.skiaPathCreated = 0;
    probes.skiaPathDisposed = 0;
    probes.skiaEnableMakeFromSvg = false;
    probes.webViewRenders = 0;
    probes.webViewSources.length = 0;
    probes.webViewOnMessages.length = 0;
    probes.webViewPostMessage.mockClear();
    probes.lastWebViewProps = null;
    probes.hostedArtifactFrameProps.length = 0;
    probes.motionLevel = 'subtle';
    probes.animatedNumbersEnabled = true;
    probes.themeDark = false;
    probes.mmkvStore.clear();
    resetSessionDraftValueCachesForTests();
}

async function renderTree(element: React.ReactElement) {
    return renderScreen(element);
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');

describe('W66-MOBILE-NATIVE-P7 cost contracts', () => {
    beforeEach(() => {
        resetProbes();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Contract 1: SoftSlideTransitionFrame avoids render-phase double-renders and per-render Animated.Value / interpolate churn', async () => {
        const { SoftSlideTransitionFrame } = await import('./SoftSlideTransitionFrame');
        let childRenderCount = 0;
        function SlideBody({ tick }: Readonly<{ tick: number }>) {
            childRenderCount += 1;
            return React.createElement('View', { testID: `body-${tick}` });
        }

        const screen = await renderTree(
            <SoftSlideTransitionFrame transitionKey="step-1" direction="forward" reducedMotion={false} testID="soft">
                <SlideBody tick={0} />
            </SoftSlideTransitionFrame>,
        );

        for (let tick = 1; tick < 10; tick += 1) {
            await screen.update(
                <SoftSlideTransitionFrame transitionKey="step-1" direction="forward" reducedMotion={false} testID="soft">
                    <SlideBody tick={tick} />
                </SoftSlideTransitionFrame>,
            );
        }

        expect(childRenderCount).toBe(10);
        expect(probes.animatedValuesCreated).toBe(2);
        expect(probes.interpolateCalls).toBeLessThanOrEqual(2);

        // Behavioral control: transitionKey change still preserves outgoing slide exit layer.
        await screen.update(
            <SoftSlideTransitionFrame transitionKey="step-2" direction="forward" reducedMotion={false} testID="soft">
                <SlideBody tick={10} />
            </SoftSlideTransitionFrame>,
        );
        expect(screen.findByTestId('soft-exit-layer')).toBeTruthy();
        expect(screen.findByTestId('body-9')).toBeTruthy();
        expect(screen.findByTestId('body-10')).toBeTruthy();
        await screen.unmount();
    });

    it('Contract 2: XtermWebViewSurface.native memoizes WebView/source/handlers and avoids double JSON.stringify on writes', async () => {
        const { XtermWebViewSurface } = await import('@/components/terminal/xterm/webview/XtermWebViewSurface.native');
        const ref = React.createRef<import('@/components/terminal/xterm/webview/XtermWebViewSurface.native').XtermWebViewSurfaceHandle>();

        const renderSurface = (nonce: number) => (
            <XtermWebViewSurface
                ref={ref}
                fontSize={14}
                lineHeightPx={18}
                onInput={() => void nonce}
                onResize={() => void nonce}
                onReady={() => void nonce}
            />
        );

        const screen = await renderScreen(renderSurface(0));
        for (let i = 1; i < 8; i += 1) {
            await screen.update(renderSurface(i));
        }

        expect(probes.webViewRenders).toBe(1);
        expect(new Set(probes.webViewSources).size).toBe(1);
        expect(new Set(probes.webViewOnMessages).size).toBe(1);

        // Emit ready and send 10 live writes; each write must JSON.stringify once (serializeChunkedEnvelope), not twice.
        const onMessage = probes.lastWebViewProps?.onMessage as (event: { nativeEvent: { data: string } }) => void;
        act(() => {
            onMessage({ nativeEvent: { data: JSON.stringify({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }) } });
        });
        probes.webViewPostMessage.mockClear();

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 10; i += 1) {
            ref.current!.write(`chunk-${i}\n`, { intent: 'replay' });
        }
        expect(probes.webViewPostMessage).toHaveBeenCalledTimes(10);
        expect(stringifySpy).toHaveBeenCalledTimes(10);
        await screen.unmount();
    });

    it('Contract 3: PluginHostedWebFrame.native keeps onMessage, onUnavailable, and navigationCommand referentially stable across re-renders', async () => {
        const { PluginHostedWebFrame } = await import('@/components/plugins/hostedWeb/PluginHostedWebFrame.native');
        const bridge = {
            expectedOrigin: 'happier-hosted-artifact://hpa_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            identity: { instanceId: 'm1', mountNonce: 'n1' },
            allowedMessageKinds: new Set(['ready']),
            onMessage: vi.fn(),
        };
        const security = {
            allowedNavigationOrigins: [] as string[],
            allowedCallbackOrigins: [] as string[],
            allowedConnectOrigins: [] as string[],
            sourceMaps: 'disabled' as const,
            mixedContent: 'deny' as const,
            csp: {
                connectSrc: 'selfOnly' as const,
                allowDataUrls: false,
                allowBlobUrls: false,
                allowInlineStyles: false,
                allowEval: false,
            },
        };
        const sandbox = { scripts: true, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false };
        const onUnavailable = vi.fn();
        const nativeArtifact = { artifactHandleToken: 'hpat_1', initialPathAndQuery: '/' };
        const navigationCommand = { commandId: 'cmd-1', kind: 'goBack' as const };

        const makeEl = (title: string) => (
            <PluginHostedWebFrame
                title={title}
                security={security}
                sandbox={sandbox}
                testID="phw"
                nativeArtifact={nativeArtifact}
                bridge={bridge}
                navigationCommand={navigationCommand}
                onNativeArtifactUnavailable={onUnavailable}
            />
        );

        const screen = await renderScreen(makeEl('Preview 0'));
        for (let i = 1; i < 6; i += 1) {
            await screen.update(makeEl(`Preview ${i}`));
        }

        expect(probes.hostedArtifactFrameProps).toHaveLength(6);
        expect(new Set(probes.hostedArtifactFrameProps.map((p) => p.onMessage)).size).toBe(1);
        expect(new Set(probes.hostedArtifactFrameProps.map((p) => p.onUnavailable)).size).toBe(1);
        expect(new Set(probes.hostedArtifactFrameProps.map((p) => p.navigationCommand)).size).toBe(1);
        await screen.unmount();
    });

    it('Contract 4: useSessionRecipientState performs zero JSON.stringify / JSON.parse / re-renders on unrelated composer keystrokes', async () => {
        const { useSessionRecipientState } = await import('@/components/sessions/agentInput/routing/useSessionRecipientState');
        const scope: ServerAccountScope = Object.freeze({ serverId: 'server-a', accountId: 'account-a' });
        const lifetime: ServerAccountScopeLifetime = Object.freeze({
            scope,
            isCurrent: () => true,
            onRetire: () => Object.freeze({ dispose: () => undefined }),
        });
        const persisted = { kind: 'execution_run', runId: 'run-1' } as const;
        writeSessionDraftValue(scope, 'session-a', 'routing.recipient', persisted);

        let renders = 0;
        const targets = [{ key: 'execution_run:run-1', displayLabel: 'Run 1', recipient: persisted }];
        const hook = await renderHook(
            () => {
                renders += 1;
                return useSessionRecipientState({
                    targets,
                    autoRecipient: null,
                    accountLifetime: lifetime,
                    draftPersistence: { sessionId: 'session-a', surface: 'mainComposer' },
                });
            },
            { flushOptions: { cycles: 2, turns: 2 } },
        );
        expect(hook.getCurrent().recipient).toEqual(persisted);
        const settledRenders = renders;

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const parseSpy = vi.spyOn(JSON, 'parse');
        for (let i = 0; i < 15; i += 1) {
            await act(async () => {
                writeExistingSessionDraft({
                    scope,
                    sessionId: 'session-a',
                    patch: { text: `typing keystroke ${i}` },
                    materializationIntent: 'userEdit',
                });
            });
        }
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(renders).toBe(settledRenders);
        // Only the MMKV draft persistence itself may stringify/parse if at all; filter out calls on routing arrays.
        const routingStringifyCalls = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg) && arg.length === 3,
        );
        const routingParseCalls = parseSpy.mock.calls.filter(
            ([arg]) => typeof arg === 'string' && arg.startsWith('['),
        );
        expect(routingStringifyCalls).toHaveLength(0);
        expect(routingParseCalls).toHaveLength(0);

        // Behavioral control: real sessionMessaging change still propagates immediately.
        await act(async () => {
            writeExistingSessionDraft({
                scope,
                sessionId: 'session-a',
                patch: { sessionMessaging: { kind: 'post_update' } },
                materializationIntent: 'userEdit',
            });
            await flushHookEffects({ cycles: 2, turns: 2 });
        });
        expect(hook.getCurrent().sessionMessage).toEqual({ kind: 'post_update' });
        await hook.unmount();
    });

    it('Contract 5: DrawnLinePath disposes SkPath & avoids fallback worklets; LineFade & AnimatedNumber mount 0 idle worklets when static/disabled', async () => {
        const { DrawnLinePath } = await import('@/components/instrument/charts/DrawnLinePath.tsx');
        const { AnimatedNumber } = await import('@/components/instrument/AnimatedNumber');

        // 5A: Skia path disposal + 0 useDerivedValue
        probes.motionLevel = 'full';
        probes.skiaEnableMakeFromSvg = true;
        const skiaTree = await renderTree(<DrawnLinePath path="M0 0 L10 10" width={20} height={10} color="#000" />);
        expect(probes.skiaPathCreated).toBe(1);
        expect(probes.derivedValues).toBe(0);
        for (let i = 2; i <= 4; i += 1) {
            await skiaTree.update(<DrawnLinePath path={`M0 0 L${i * 10} 10`} width={20} height={10} color="#000" />);
        }
        await skiaTree.unmount();
        expect(probes.skiaPathCreated).toBe(4);
        expect(probes.skiaPathDisposed).toBe(4);

        // 5B: Fallback static (minimal / animateOnMount=false) mounts 0 sharedValues, 0 derivedValues, 0 animatedStyles
        resetProbes();
        probes.motionLevel = 'minimal';
        probes.skiaEnableMakeFromSvg = false;
        const fallbackTree = await renderTree(<DrawnLinePath path="M0 0 L5 5" width={10} height={10} color="#000" animateOnMount={false} />);
        expect(probes.sharedValues).toBe(0);
        expect(probes.derivedValues).toBe(0);
        expect(probes.animatedStyles).toBe(0);
        await fallbackTree.unmount();

        // 5C: AnimatedNumber disabled -> 0 sharedValues & 0 animatedStyles; enabled steady-state -> 1 animatedStyle per glyph (not 2)
        resetProbes();
        probes.animatedNumbersEnabled = false;
        const disabledTree = await renderTree(
            <>
                <AnimatedNumber value={1} format={(n) => `${n}`} />
                <AnimatedNumber value={2} format={(n) => `${n}`} />
                <AnimatedNumber value={3} format={(n) => `${n}`} />
            </>,
        );
        expect(probes.sharedValues).toBe(0);
        expect(probes.animatedStyles).toBe(0);
        await disabledTree.unmount();

        resetProbes();
        probes.animatedNumbersEnabled = true;
        const enabledTree = await renderTree(<AnimatedNumber value={1234} format={(n) => `${n}t`} />);
        // 5 glyphs (1 incoming style each) + 1 root pulseStyle = 6 (NOT 11 with unused outgoingStyle per idle glyph)
        expect(probes.animatedStyles).toBe(6);
        await enabledTree.unmount();
    });

    it('Contract 6: AppShellThemeToggle, MeterBar, and ComposerKeyboardScaffold eliminate per-render Animated/callback churn', async () => {
        const { AppShellThemeToggle } = await import('@/components/navigation/shell/appRail/AppShellThemeToggle');
        const { MeterBar } = await import('@/components/ui/lists/MeterBar');
        const { ComposerKeyboardScaffold } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.native');

        // 6A: AppShellThemeToggle ThemeToggleGlyph — 0 mount Animated.timing, 1 Animated.Value & 1 interpolate across 6 renders
        const toggleTree = await renderTree(<AppShellThemeToggle buttonSize={32} glyphSize={18} />);
        for (let i = 1; i < 6; i += 1) {
            await toggleTree.update(<AppShellThemeToggle buttonSize={32} glyphSize={18} color={`#00000${i}`} />);
        }
        expect(probes.animatedValuesCreated).toBe(1);
        expect(probes.interpolateCalls).toBe(1);
        expect(probes.animatedTimingCalls).toBe(0);
        await toggleTree.unmount();

        // 6B: MeterBar animated — 0 mount Animated.timing, 1 Animated.Value across 6 progress ticks, 5 timing runs for 5 changes
        resetProbes();
        const meterTree = await renderTree(<MeterBar testID="m" tone="neutral" animated fillFraction={0.1} />);
        expect(probes.animatedTimingCalls).toBe(0);
        for (let i = 2; i <= 6; i += 1) {
            await meterTree.update(<MeterBar testID="m" tone="neutral" animated fillFraction={i / 10} />);
        }
        expect(probes.animatedValuesCreated).toBe(1);
        expect(probes.animatedTimingCalls).toBe(5);
        await meterTree.unmount();

        // 6C: ComposerKeyboardScaffold.native keeps useAnimatedStyle dep narrowed to bottomInset & stable onLayout
        resetProbes();
        const onLayouts: unknown[] = [];
        const scaffoldTree = await renderTree(
            <ComposerKeyboardScaffold mode="session" composerTestID="c" composer={React.createElement('View')}>
                {React.createElement('View')}
            </ComposerKeyboardScaffold>,
        );
        onLayouts.push(scaffoldTree.findByTestId('c')?.props.onLayout);
        for (let i = 1; i < 5; i += 1) {
            await scaffoldTree.update(
                <ComposerKeyboardScaffold mode="session" headerHeight={i} composerTestID="c" composer={React.createElement('View')}>
                    {React.createElement('View')}
                </ComposerKeyboardScaffold>,
            );
            onLayouts.push(scaffoldTree.findByTestId('c')?.props.onLayout);
        }
        expect(new Set(onLayouts).size).toBe(1);
        expect(probes.animatedStyleDeps[0]).toEqual([probes.scaffoldLayoutBottomInset]);
        await scaffoldTree.unmount();
    });

    it('Contract 7: Native iOS Swift & Android Kotlin modules enforce equality guards, value-type caret rects, and O(1) bitmask shortcut lookup', () => {
        const iosComposerModule = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-composer-input/ios/HappierComposerInputModule.swift'),
            'utf8',
        );
        const iosComposerView = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-composer-input/ios/HappierComposerInputView.swift'),
            'utf8',
        );
        const iosComposerTextView = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-composer-input/ios/HappierComposerInputTextView.swift'),
            'utf8',
        );
        const iosShortcuts = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-hardware-keyboard-shortcuts/ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );
        const androidShortcutsModule = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-hardware-keyboard-shortcuts/android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsModule.kt'),
            'utf8',
        );
        const androidShortcutsBridge = readFileSync(
            join(REPO_ROOT, 'apps/ui/modules/happier-hardware-keyboard-shortcuts/android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'),
            'utf8',
        );

        expect(iosComposerModule).toContain('if view.input.isEditable != value');
        expect(iosComposerModule).toContain('if view.input.returnKeyType != nextReturnKeyType');
        expect(iosComposerView).toContain('applyCaret(to:');
        expect(iosComposerTextView).toContain('func sourceCaretFrame() -> CGRect?');
        expect(iosComposerTextView).toContain('if decorations.isEmpty && value.isEmpty { return }');
        expect(iosComposerTextView).toContain('guard clamped != initialScrollY else { return }');
        expect(iosShortcuts).toContain('consumableKeyMasks');
        expect(androidShortcutsModule).toContain('cachedKeyModifierMasks');
        expect(androidShortcutsBridge).toContain('LOWER_LETTER_KEYS');
    });
});
