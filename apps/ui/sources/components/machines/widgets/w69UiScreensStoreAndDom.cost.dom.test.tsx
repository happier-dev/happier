// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPdfCanvasViewer, type PdfCanvasDocument } from '@/components/ui/media/pdf/pdfCanvasViewer';
import { useComposerKeyboardLayout } from '@/components/sessions/keyboardAvoidance/useComposerKeyboardLayout.web';
import { storage } from '@/sync/domains/state/storageStore';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
        Pressable: (props: Record<string, unknown>) => React.createElement('Pressable', props, props.children as React.ReactNode),
        useWindowDimensions: () => ({ width: 1024, height: 800, scale: 1, fontScale: 1 }),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-reanimated', async () => {
    const ReactMod = await import('react');
    const identity = (v: number) => v;
    const AnimatedView = (props: Record<string, unknown>) => ReactMod.createElement('AnimatedView', props, props.children as React.ReactNode);
    const Animated = {
        View: AnimatedView,
        Text: AnimatedView,
        ScrollView: AnimatedView,
        createAnimatedComponent: <T,>(c: T) => c,
    };
    return {
        default: Animated,
        ...Animated,
        useSharedValue: <T,>(value: T) => ReactMod.useRef({ value }).current,
        useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
        withTiming: <T,>(v: T) => v,
        withSpring: <T,>(v: T) => v,
        cancelAnimation: () => {},
        runOnJS: <T,>(fn: T) => fn,
        Easing: {
            bezier: () => identity,
            bezierFn: () => identity,
            linear: identity,
            ease: identity,
            quad: identity,
            cubic: identity,
            in: () => identity,
            out: () => identity,
            inOut: () => identity,
        },
    };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: vi.fn() } }).module;
});

vi.mock('@/sync/domains/machines/storage/useMachineStorageSummary', () => ({
    useMachineStorageSummary: () => ({ status: 'empty', summary: null, error: null, refresh: vi.fn(), readAt: null }),
}));

vi.mock('./machineWidgetKit', () => ({
    MachineWidgetSectionLabel: () => null,
    MachineWidgetState: (props: Record<string, unknown>) => React.createElement('MachineWidgetState', props),
    MachineWidgetTwoColumns: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
    readStorageWidgetFreshness: () => ({ kind: 'live' }),
    useMachineWidgetFreshness: () => undefined,
    useMachineWidgetMachine: () => ({ online: true, name: 'box-1' }),
    useMachineWidgetSize: () => 'medium',
    useMachineWidgetTarget: () => ({ serverId: 'home-a', machineId: 'machine-1' }),
    useOpenMachinePage: () => vi.fn(),
}));

const { MachineSuggestionWidget } = await import('./MachineSuggestionWidget');
const initialStorageState = storage.getState();

function makeDocArtifact(id: string, version: number): DecryptedArtifact {
    return {
        id,
        title: `Doc ${id}`,
        header: { v: 1, kind: 'prompt_doc.v2', title: `Doc ${id}` },
        rawHeader: { v: 1, kind: 'prompt_doc.v2', title: `Doc ${id}` },
        headerVersion: version,
        body: `{"markdown":"hello ${version}"}`,
        bodyVersion: version,
        seq: version,
        createdAt: 1_000 + version,
        updatedAt: 1_000 + version,
        isDecrypted: true,
        storageMode: 'plain',
        access: 'owner',
        ownerAccountId: 'acc-1',
        sourceServerId: 'home-a',
    };
}

describe('W69 UI screens store & DOM listener cost contracts', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        standardCleanup();
        storage.setState(initialStorageState, true);
    });

    it('MachineSuggestionWidget does not re-render when unrelated Account artifacts arrive', async () => {
        let renderCount = 0;
        function Probe(props: { testID: string }) {
            return (
                <React.Profiler id="machine-suggestion" onRender={() => { renderCount += 1; }}>
                    <MachineSuggestionWidget input={{}} serverId="home-a" testID={props.testID} />
                </React.Profiler>
            );
        }

        await renderScreen(<Probe testID="msw" />);
        const baselineRenders = renderCount;
        expect(baselineRenders).toBeGreaterThanOrEqual(1);

        act(() => {
            for (let i = 0; i < 20; i += 1) {
                storage.getState().applyArtifacts([makeDocArtifact(`doc-${i}`, i + 1)]);
            }
        });

        expect(renderCount).toBe(baselineRenders);
    });

    it('useComposerKeyboardLayout.web registers passive visualViewport scroll and resize listeners', async () => {
        const calls: Array<{ type: string; options: unknown }> = [];
        const originalVisualViewport = window.visualViewport;
        const fakeViewport = {
            height: 800,
            width: 1024,
            offsetTop: 0,
            addEventListener: (type: string, _fn: EventListenerOrEventListenerObject, options?: unknown) => {
                calls.push({ type, options });
            },
            removeEventListener: vi.fn(),
        };
        Object.defineProperty(window, 'visualViewport', { value: fakeViewport, configurable: true, writable: true });

        try {
            await renderHook(() => useComposerKeyboardLayout({ headerHeight: 60, safeAreaBottom: 0 }));
            const scrollCall = calls.find((entry) => entry.type === 'scroll');
            const resizeCall = calls.find((entry) => entry.type === 'resize');
            expect(scrollCall?.options).toEqual(expect.objectContaining({ passive: true }));
            expect(resizeCall?.options).toEqual(expect.objectContaining({ passive: true }));
        } finally {
            Object.defineProperty(window, 'visualViewport', { value: originalVisualViewport, configurable: true, writable: true });
        }
    });

    it('pdfCanvasViewer registers passive scroll listener on container', async () => {
        const previousObserver = globalThis.IntersectionObserver;
        globalThis.IntersectionObserver = class {
            observe() {}
            unobserve() {}
            takeRecords() { return []; }
            disconnect() {}
            root = null;
            rootMargin = '0px';
            scrollMargin = '0px';
            thresholds = [0];
        };
        const container = document.createElement('div');
        document.body.appendChild(container);
        const addSpy = vi.spyOn(container, 'addEventListener');
        const documentProxy = {
            numPages: 1,
            getPage: async () => ({
                getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
                render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
            }),
        } as unknown as PdfCanvasDocument;

        try {
            const viewer = createPdfCanvasViewer({ container, document: documentProxy, scale: 1 });
            await viewer.ready;
            const scrollCall = addSpy.mock.calls.find(([type]) => type === 'scroll');
            expect(scrollCall?.[2]).toEqual(expect.objectContaining({ passive: true }));
            viewer.dispose();
        } finally {
            globalThis.IntersectionObserver = previousObserver;
            container.remove();
        }
    });
});
