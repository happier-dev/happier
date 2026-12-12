import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Animated } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const animStats = vi.hoisted(() => ({
    valueConstructs: 0,
    multiplyCalls: 0,
    interpolateCalls: 0,
    timingConfigs: [] as Array<Record<string, unknown>>,
    stopCalls: 0,
    startCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    class TrackedAnimatedValue {
        _value: number;
        constructor(v: number) {
            this._value = v;
            animStats.valueConstructs += 1;
        }
        setValue(v: number) {
            this._value = v;
        }
        interpolate(config: Record<string, unknown>) {
            animStats.interpolateCalls += 1;
            return { __interpolated: config };
        }
    }
    const base = await createReactNativeNativeMock({ platformOS: 'ios' });
    return {
        ...base,
        Animated: {
            ...base.Animated,
            Value: TrackedAnimatedValue,
            View: ({ children, ...props }: Record<string, unknown>) => React.createElement('AnimatedView', props, children as React.ReactNode),
            multiply: (a: unknown, b: unknown) => {
                animStats.multiplyCalls += 1;
                return { __multiplied: [a, b] };
            },
            timing: (_value: unknown, config: Record<string, unknown>) => {
                animStats.timingConfigs.push(config);
                return {
                    start: (_cb?: (result: { finished: boolean }) => void) => {
                        animStats.startCalls += 1;
                    },
                    stop: () => {
                        animStats.stopCalls += 1;
                    },
                };
            },
        },
        Easing: {
            bezier: () => (t: number) => t,
            linear: (t: number) => t,
            out: (fn: (t: number) => number) => fn,
            cubic: (t: number) => t,
        },
    };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => false);
});

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: (props: Record<string, unknown>) => React.createElement('Avatar', props),
}));

vi.mock('@/components/ui/avatar/AvatarStack', () => ({
    AvatarStack: (props: { entries: Array<{ key: string; content: React.ReactNode }> }) =>
        React.createElement('AvatarStack', null, props.entries.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.content))),
}));

vi.mock('@/components/ui/feedback/ShimmerView', () => ({
    ShimmerView: (props: Record<string, unknown>) => React.createElement('ShimmerView', props, props.children as React.ReactNode),
}));

vi.mock('@/components/ui/status/StatusPill', () => ({
    StatusPill: (props: Record<string, unknown>) => React.createElement('StatusPill', props),
}));

vi.mock('@/components/ui/feedback/ActivitySpinner', () => ({
    ActivitySpinner: (props: Record<string, unknown>) => React.createElement('ActivitySpinner', props),
}));

vi.mock('@/components/ui/icons/Icon', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/components/ui/icons/Icon')>();
    return { ...orig, Icon: (props: Record<string, unknown>) => React.createElement('Icon', props) };
});

const { TranscriptCollapsible } = await import('@/components/sessions/transcript/motion/TranscriptCollapsible');
const { TranscriptMotionContext } = await import('@/components/sessions/transcript/motion/TranscriptMotionContext');
const { SessionViewerFacepile } = await import('@/components/sessions/collaboration/SessionViewerFacepile');
const { WorkflowAgentChangeTint } = await import('@/components/workflows/editor/WorkflowAgentChangeTint');
const { FileEditorStatusPill } = await import('@/components/workspaces/files/file/editor/FileEditorStatusPill');
const { ExternalSessionImportProgressBar } = await import('@/components/sessions/external/progress/ExternalSessionImportProgressBar');

describe('W75 Pass #13 — RN Animated lifecycle, native-driver & per-render allocation cost contracts', () => {
    beforeEach(() => {
        animStats.valueConstructs = 0;
        animStats.multiplyCalls = 0;
        animStats.interpolateCalls = 0;
        animStats.timingConfigs = [];
        animStats.stopCalls = 0;
        animStats.startCalls = 0;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('TranscriptCollapsible stops in-flight Animated.timing on overlapping toggles and unmount', async () => {
        const runtime: any = {
            gate: { isFresh: () => true, consumeFreshness: () => true, markPainted: () => {}, markSeen: () => {}, isSeen: () => false },
            config: {
                preset: 'full',
                animateToolExpandCollapseEnabled: true,
                animateToolExpandCollapseFreshOnly: false,
            },
        };

        const screen = await renderScreen(
            <TranscriptMotionContext.Provider value={runtime}>
                <TranscriptCollapsible id="row-1" createdAt={1} expanded={false}>
                    <Animated.View testID="child" />
                </TranscriptCollapsible>
            </TranscriptMotionContext.Provider>,
        );

        await screen.update(
            <TranscriptMotionContext.Provider value={runtime}>
                <TranscriptCollapsible id="row-1" createdAt={1} expanded={true}>
                    <Animated.View testID="child" />
                </TranscriptCollapsible>
            </TranscriptMotionContext.Provider>,
        );
        expect(animStats.startCalls).toBe(1);

        // Overlapping collapse while expand animation is still in-flight must stop the first animation.
        await screen.update(
            <TranscriptMotionContext.Provider value={runtime}>
                <TranscriptCollapsible id="row-1" createdAt={1} expanded={false}>
                    <Animated.View testID="child" />
                </TranscriptCollapsible>
            </TranscriptMotionContext.Provider>,
        );
        expect(animStats.stopCalls).toBeGreaterThanOrEqual(1);

        const stopsBeforeUnmount = animStats.stopCalls;
        await screen.unmount();
        expect(animStats.stopCalls).toBeGreaterThan(stopsBeforeUnmount);
    });

    it('SessionViewerFacepile, WorkflowAgentChangeTint, and FileEditorStatusPill allocate Animated.Value once across 5 re-renders', async () => {
        const viewers = [{
            account: { accountId: 'acc-1', firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null },
            typing: false,
            lastSeenAt: 1000,
        }] as any;

        const facepile = await renderScreen(
            <SessionViewerFacepile viewers={viewers} stale={false} onPress={() => {}} />,
        );
        for (let i = 0; i < 4; i += 1) {
            await facepile.update(
                <SessionViewerFacepile viewers={viewers} stale={i % 2 === 1} onPress={() => {}} />,
            );
        }
        expect(animStats.valueConstructs).toBe(1);
        await facepile.unmount();

        animStats.valueConstructs = 0;
        const tint = await renderScreen(<WorkflowAgentChangeTint blockId="b1" />);
        for (let i = 0; i < 4; i += 1) {
            await tint.update(<WorkflowAgentChangeTint blockId={`b${i + 2}`} />);
        }
        expect(animStats.valueConstructs).toBe(1);
        await tint.unmount();

        animStats.valueConstructs = 0;
        const editorBase = { status: 'clean', savedAtMs: null } as any;
        const pill = await renderScreen(<FileEditorStatusPill editor={editorBase} />);
        for (let i = 0; i < 4; i += 1) {
            await pill.update(<FileEditorStatusPill editor={{ status: i % 2 === 0 ? 'dirty' : 'clean', savedAtMs: null } as any} />);
        }
        expect(animStats.valueConstructs).toBe(1);
        await pill.unmount();
    });

    it('ExternalSessionImportProgressBar transitions safely from indeterminate (null) to determinate ratio with 1 interpolate', async () => {
        const screen = await renderScreen(
            <ExternalSessionImportProgressBar
                importedItemCount={0}
                totalItemEstimate={null}
                ratio={null}
                accessibilityLabel="Importing"
            />,
        );
        for (const ratio of [0.25, 0.5, 0.75, 1]) {
            await screen.update(
                <ExternalSessionImportProgressBar
                    importedItemCount={Math.round(ratio * 100)}
                    totalItemEstimate={100}
                    ratio={ratio}
                    accessibilityLabel="Importing"
                />,
            );
        }
        expect(animStats.valueConstructs).toBe(1);
        expect(animStats.interpolateCalls).toBe(1);
        await screen.unmount();
    });
});
