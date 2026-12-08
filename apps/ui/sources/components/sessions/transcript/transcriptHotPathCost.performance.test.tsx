import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const animatedTelemetry = vi.hoisted(() => ({
    valueConstructs: 0,
    interpolations: 0,
    timingCalls: 0,
}));

const markdownRenderCounter = vi.hoisted(() => ({
    renders: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Animated: {
            Value: class MockAnimatedValue {
                private current: number;
                constructor(value: number) {
                    animatedTelemetry.valueConstructs += 1;
                    this.current = value;
                }
                setValue(value: number) {
                    this.current = value;
                }
                interpolate(_config: unknown) {
                    animatedTelemetry.interpolations += 1;
                    return this.current;
                }
            },
            timing: vi.fn(() => {
                animatedTelemetry.timingCalls += 1;
                return { start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true }) };
            }),
            View: ({ children, ...props }: Record<string, unknown>) => React.createElement('AnimatedView', props, children as React.ReactNode),
        },
        Easing: {
            bezier: () => (t: number) => t,
            linear: (t: number) => t,
        },
    });
});

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: React.memo((props: { markdown: string }) => {
        markdownRenderCounter.renders += 1;
        return React.createElement('MockMarkdownView', null, props.markdown);
    }),
}));

const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
const { TranscriptCollapsible } = await import('./motion/TranscriptCollapsible');
const { TranscriptMotionContext } = await import('./motion/TranscriptMotionContext');
const { TranscriptPassageMarkdownView } = await import('./messageSelection/TranscriptPassageMarkdownView');
const { useStreamingTextSmoothing } = await import('./streaming/useStreamingTextSmoothing');

beforeEach(() => {
    animatedTelemetry.valueConstructs = 0;
    animatedTelemetry.interpolations = 0;
    animatedTelemetry.timingCalls = 0;
    markdownRenderCounter.renders = 0;
});

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('transcript hot-path cost contracts', () => {
    it('mounts 50 collapsed TranscriptCollapsible tool rows with zero Animated.Value and zero interpolate allocations', async () => {
        const runtime: any = {
            gate: { isFresh: () => true, consumeFreshness: () => true, markPainted: () => {}, markSeen: () => {}, isSeen: () => false },
            config: {
                preset: 'subtle',
                freshnessMs: 60_000,
                animateNewItemsEnabled: true,
                animateToolExpandCollapseEnabled: true,
                animateToolExpandCollapseFreshOnly: false,
                animateThinkingEnabled: true,
            },
        };

        const screen = await renderScreen(
            <TranscriptMotionContext.Provider value={runtime}>
                {Array.from({ length: 50 }, (_, index) => (
                    <TranscriptCollapsible key={`tool-${index}`} id={`tool-${index}`} createdAt={1} expanded={false}>
                        <div />
                    </TranscriptCollapsible>
                ))}
            </TranscriptMotionContext.Provider>,
        );

        expect(animatedTelemetry.valueConstructs).toBe(0);
        expect(animatedTelemetry.interpolations).toBe(0);

        // Expanding one row still animates cleanly through Animated.timing.
        await act(async () => {
            await screen.update(
                <TranscriptMotionContext.Provider value={runtime}>
                    {Array.from({ length: 50 }, (_, index) => (
                        <TranscriptCollapsible key={`tool-${index}`} id={`tool-${index}`} createdAt={1} expanded={index === 0}>
                            <div />
                        </TranscriptCollapsible>
                    ))}
                </TranscriptMotionContext.Provider>,
            );
        });

        expect(animatedTelemetry.timingCalls).toBe(1);
        expect(animatedTelemetry.valueConstructs).toBe(1);
        expect(animatedTelemetry.interpolations).toBe(3);
    });

    it('does not re-render TranscriptPassageMarkdownView when parent updates with unchanged displayText during streaming', async () => {
        const counter = createCommittedFiberRenderCounter();
        let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
        const onLinkPress = () => false;

        function StreamingParent(props: Readonly<{ tick: number; displayText: string }>) {
            return (
                <React.Profiler id="passage" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
                    <TranscriptPassageMarkdownView
                        passageSource={null}
                        destinationSessionId="s1"
                        markdown={props.displayText}
                        codeBlockStateKey='["s1","m1"]'
                        renderCacheKey="m1:1"
                        onLinkPress={onLinkPress}
                        selectable
                        profile="assistant"
                        streamingMode="streaming"
                        streamingAnimated
                    />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<StreamingParent tick={0} displayText="Hello streamed" />);
        readRoot = readTestRendererRoot(screen.tree.root);
        expect(markdownRenderCounter.renders).toBe(1);

        counter.start();
        // Simulate 25 delta arrivals before the pacer advances displayText.
        for (let tick = 1; tick <= 25; tick += 1) {
            await act(async () => {
                await screen.update(<StreamingParent tick={tick} displayText="Hello streamed" />);
            });
        }
        counter.stop();
        const measured = counter.read();
        // React.memo on TranscriptPassageMarkdownView means 0 re-renders while props are unchanged.
        expect(measured.rendersFor(TranscriptPassageMarkdownView)).toBe(0);
        expect(markdownRenderCounter.renders).toBe(1);
    });

    it('keeps a pending animation frame armed across rapid streaming deltas instead of cancelling and re-scheduling rAF on every delta', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        let nextFrameId = 1;
        const rafCallbacks = new Map<number, FrameRequestCallback>();
        const rafSpy = vi.fn((cb: FrameRequestCallback) => {
            const id = nextFrameId++;
            rafCallbacks.set(id, cb);
            return id;
        });
        const cafSpy = vi.fn((id: number) => {
            rafCallbacks.delete(id);
        });
        vi.stubGlobal('requestAnimationFrame', rafSpy);
        vi.stubGlobal('cancelAnimationFrame', cafSpy);

        function Harness(props: Readonly<{ targetText: string }>) {
            const result = useStreamingTextSmoothing({
                enabled: true,
                targetText: props.targetText,
                settleDelayMs: 500,
            });
            return React.createElement('span', null, result.displayText);
        }

        let text = 'Start';
        const screen = await renderScreen(<Harness targetText={text} />);
        rafSpy.mockClear();
        cafSpy.mockClear();

        // 20 rapid deltas arrive within the same frame window (no rAF fired yet).
        for (let i = 0; i < 20; i += 1) {
            text += ` tok${i}`;
            await act(async () => {
                await screen.update(<Harness targetText={text} />);
            });
        }

        // Only ONE animation frame should be scheduled and ZERO cancelled while that frame is already pending.
        expect(rafSpy).toHaveBeenCalledTimes(1);
        expect(cafSpy).toHaveBeenCalledTimes(0);

        // Advancing time fires the pending frame and reveals progress toward the latest target.
        await act(async () => {
            vi.setSystemTime(1_020);
            for (const cb of [...rafCallbacks.values()]) cb(1_020);
        });
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Start');
    });
});
