import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';

// Reanimated 4 guest-runtime semantics: `sharedValue.value = x` dispatches an ASYNC write
// (`setAsync`), while `sharedValue.value` reads return the last synchronized value. A JS
// write immediately followed by a JS read therefore observes the PREVIOUS value. This
// harness models that lag: writes land in `pending` and become readable only after
// `flushSharedValues()`. The layout hook must never depend on write-then-read freshness —
// subscriber notifications must carry the freshly computed local value.
// (Live evidence 2026-07-09: composer growth 137→153→172 notified 404→404→420 instead of
// 404→420→439, leaving the transcript composer inset one step behind and the last rows
// rendered under the composer on native iOS.)
//
// SCOPE — read before adding a test here. This suite pins ONE contract: what the JS thread
// NOTIFIES and REPLAYS. It cannot pin rendered geometry, because `keyboardAnimation.height` is
// frozen at 0 in this file's mock and `listBottomInsetAnimated` re-derives on the UI thread,
// which observes committed writes and therefore has no lag to model. Every test below must die
// under a read-back mutant (recompute reading `.value` instead of the JS-owned record; a notify
// or a subscribe replay carrying `.value` instead of the freshly computed local). A test that
// survives all of those is asserting nothing this suite owns.
//
// The UI-thread/rendered side — the interactive-dismiss freeze, the post-hide latch, retained
// lift, and `listBottomInsetAnimated` under a moving keyboard — is pinned in
// `useComposerKeyboardLayout.native.test.ts`, which drives `reanimatedKeyboardHeight`. A
// dismissal-shaped test written HERE looks like it grades the device shape and does not: the
// mirror test deleted on 2026-08-09 passed against the fix reverted, against the freeze deleted,
// and against the rendered spacer swapped for the settled total (all three MEASURED).

const lagState = vi.hoisted(() => ({
    keyboardHandlers: null as null | {
        onEnd?: (event: { height: number; progress: number }) => void;
        onInteractive?: (event: { height: number; progress: number }) => void;
        onMove?: (event: { height: number; progress: number }) => void;
        onStart?: (event: { height: number; progress: number }) => void;
    },
    keyboardListeners: new Map<string, (event?: { endCoordinates?: { height?: number; screenY?: number } }) => void>(),
    laggingValues: [] as Array<{ commit: () => void }>,
    platformOS: 'android' as 'android' | 'ios',
    // When set, `runOnJS` queues the call instead of running it, modelling a JS thread that is
    // behind the UI thread: worklet frames reach JS later, in order, interleaved with whatever
    // else the JS queue already holds.
    deferRunOnJS: false,
    pendingRunOnJS: [] as Array<() => void>,
}));

function drainOneRunOnJS(): void {
    lagState.pendingRunOnJS.shift()?.();
}

function drainRunOnJS(): void {
    while (lagState.pendingRunOnJS.length > 0) {
        drainOneRunOnJS();
    }
}

function flushSharedValues(): void {
    for (const value of lagState.laggingValues) {
        value.commit();
    }
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Keyboard: {
            addListener: (eventName: string, listener: (event?: { endCoordinates?: { height?: number; screenY?: number } }) => void) => {
                lagState.keyboardListeners.set(eventName, listener);
                return {
                    remove: () => {
                        lagState.keyboardListeners.delete(eventName);
                    },
                };
            },
        },
        Platform: {
            get OS() {
                return lagState.platformOS;
            },
            select: <T,>(options: { android?: T; default?: T; native?: T; ios?: T; web?: T }) => (
                lagState.platformOS === 'ios'
                    ? options.ios ?? options.native ?? options.default ?? options.android ?? options.web
                    : options.android ?? options.native ?? options.default ?? options.ios ?? options.web
            ),
        },
        useWindowDimensions: () => ({ width: 390, height: 800, scale: 1, fontScale: 1 }),
    });
});

vi.mock('react-native-keyboard-controller', () => ({
    useKeyboardHandler: (handlers: NonNullable<typeof lagState.keyboardHandlers>) => {
        lagState.keyboardHandlers = handlers;
    },
    useReanimatedKeyboardAnimation: () => ({
        height: { value: 0 },
        progress: { value: 0 },
    }),
}));

vi.mock('react-native-reanimated', async () => {
    const React = await import('react');
    return {
        runOnJS: (callback: (...args: readonly unknown[]) => void) => (...args: readonly unknown[]) => {
            if (!lagState.deferRunOnJS) {
                callback(...args);
                return;
            }
            lagState.pendingRunOnJS.push(() => callback(...args));
        },
        useSharedValue: <T,>(initial: T) => {
            const ref = React.useRef<{ value: T } | null>(null);
            if (ref.current === null) {
                let committed = initial;
                let pending = initial;
                const lagging = {
                    get value(): T {
                        return committed;
                    },
                    set value(next: T) {
                        pending = next;
                    },
                };
                lagState.laggingValues.push({
                    commit: () => {
                        committed = pending;
                    },
                });
                ref.current = lagging;
            }
            return ref.current;
        },
        // Derived values are recomputed on the UI thread, which observes committed writes only.
        // Reading through the same lagging shared values keeps this suite's premise intact.
        useDerivedValue: <T,>(factory: () => T) => {
            const factoryRef = React.useRef(factory);
            factoryRef.current = factory;
            const derived = React.useRef<{ value: T } | null>(null);
            if (!derived.current) {
                derived.current = { get value() { return factoryRef.current(); } } as { value: T };
            }
            return derived.current;
        },
    };
});

describe('useComposerKeyboardLayout native (guest-runtime shared-value write lag)', () => {
    beforeEach(() => {
        standardCleanup();
        lagState.keyboardHandlers = null;
        lagState.keyboardListeners.clear();
        lagState.laggingValues.length = 0;
        lagState.platformOS = 'android';
        lagState.deferRunOnJS = false;
        lagState.pendingRunOnJS.length = 0;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('notifies list bottom inset subscribers with the freshly computed value on composer growth', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));
        const received: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        flushSharedValues();
        act(() => {
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            received.push(height);
        });
        received.length = 0;

        // Composer grows two steps in quick succession; the async shared-value writes have
        // NOT synchronized between steps. Every notification must still carry the total
        // computed from the writer's own fresh inputs, not a stale read-back.
        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(153);
            hook.getCurrent().setComposerMeasuredHeight(172);
        });

        expect(received).toContain(153 + 267);
        expect(received[received.length - 1]).toBe(172 + 267);
    });

    it('notifies the freshly derived inset when the settled keyboard height lands from JS', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));
        const received: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        flushSharedValues();

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            received.push(height);
        });
        received.length = 0;

        // Settled keyboard height arrives via the JS listener; no shared-value flush in
        // between: the notification must reflect the just-received keyboard height.
        act(() => {
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });

        expect(received[received.length - 1]).toBe(137 + 267);
    });

    it('notifies the freshly applied safe area in the same pass as the layout option change', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { safeAreaBottom: number }) => useComposerKeyboardLayout({ safeAreaBottom: props.safeAreaBottom }),
            { initialProps: { safeAreaBottom: 34 } },
        );
        const received: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        flushSharedValues();

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            received.push(height);
        });
        received.length = 0;

        // The composer block grows by 26px because the safe area grew. The option effect writes
        // the new safe area and recomputes in the SAME pass, so the recompute must consume the
        // fresh local — a `.value` read-back still sees 34 and leaves the transcript inset one
        // growth step behind, rendering the last rows under the composer.
        await hook.rerender({ safeAreaBottom: 60 });

        expect(received[received.length - 1]).toBe(137 + 60);
    });

    it('notifies the freshly applied header height to available-panel subscribers in the same pass', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { headerHeight: number }) => useComposerKeyboardLayout({
                headerHeight: props.headerHeight,
                safeAreaBottom: 34,
            }),
            { initialProps: { headerHeight: 0 } },
        );
        const received: number[] = [];

        hook.getCurrent().subscribeAvailablePanelHeight?.((height) => {
            received.push(height);
        });
        received.length = 0;

        await hook.rerender({ headerHeight: 44 });

        // viewport 800 - header 44 - max(safeArea 34, keyboard 0) - reserved 0
        expect(received[received.length - 1]).toBe(800 - 44 - 34);
    });

    it('notifies the collapsed inset in the same pass as keyboard lift suppression is applied', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { keyboardLiftSuppressed: boolean }) => useComposerKeyboardLayout({
                keyboardLiftSuppressed: props.keyboardLiftSuppressed,
                safeAreaBottom: 34,
            }),
            { initialProps: { keyboardLiftSuppressed: false } },
        );
        const received: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        flushSharedValues();
        act(() => {
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            received.push(height);
        });
        received.length = 0;

        // Suppression zeroes the keyboard contribution. The effect writes the suppression flag
        // and the zeroed keyboard heights, then recomputes in the same pass: read-backs still
        // report an open 267px keyboard and hold the inset a full step behind.
        await hook.rerender({ keyboardLiftSuppressed: true });

        expect(received[received.length - 1]).toBe(137 + 34);
    });

    it('replays the freshly notified available panel height to a late subscriber', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));
        const received: number[] = [];

        // Scaffold measurement recomputes the panel height; the shared-value write has NOT
        // synchronized when the panel subscribes, so the replay must come from the last
        // notified value rather than a `.value` read-back.
        act(() => {
            hook.getCurrent().setScaffoldMeasuredHeight?.(700);
        });

        hook.getCurrent().subscribeAvailablePanelHeight?.((height) => {
            received.push(height);
        });

        expect(received[0]).toBe(700 - 34);
    });

    // Measured 2026-08-08 across a 25-send device QA: ~36% of sends left the composer drawn
    // over the transcript at the keyboard-raised seat, permanently. It reproduces with no send
    // and never with the keyboard already down, so the trigger is the DISMISSAL, and the send
    // only supplies the JS-thread stall (2-4.5 s) that keeps the hide writes unsynchronized.
    it('seats the composer at the safe area when a composer measurement lands before the hide writes synchronize', async () => {
        lagState.platformOS = 'ios';
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));
        const notifiedInsets: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        flushSharedValues();
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
        });
        flushSharedValues();
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            notifiedInsets.push(height);
        });
        notifiedInsets.length = 0;

        // The keyboard dismisses: its hide frames run on the UI thread and `keyboardDidHide`
        // settles the layout to a closed keyboard. The JS thread is behind, so NONE of those
        // writes has synchronized when the composer's own layout pass — it shrinks as the draft
        // clears — is processed next.
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
            lagState.keyboardListeners.get('keyboardDidHide')?.();
        });
        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(120);
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
        expect(notifiedInsets[notifiedInsets.length - 1]).toBe(120 + 34);
        expect(hook.getCurrent().listBottomInsetAnimated.value).toBe(120 + 34);

        // And it must stay seated. The frame replayed here is a STALE NON-ZERO one — the shape
        // the post-hide latch exists to swallow. Replaying a zero frame instead proved nothing:
        // it seats the composer at the safe area whether the latch is armed or not, so the
        // assertion passed with the latch deleted (MEASURED 2026-08-09).
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
        expect(hook.getCurrent().listBottomInsetAnimated.value).toBe(120 + 34);
    });

    // Reported 2026-11-24 on Android with several sessions streaming: the keyboard closes and the
    // composer stays at the keyboard-raised seat over the transcript. On Android `keyboardDidHide`
    // reaches JS as the hide begins, while the hide frames' `runOnJS` crossings queue up behind a
    // stalled JS thread. The `onStart` frame carries the retained open height, so a composer
    // measurement processed between it and the `onEnd` frame recomputes from a keyboard-raised
    // record. That JS write lands on the UI thread after `onEnd` docked the composer, and nothing
    // later re-seats it: the settled hide was already handled.
    it('re-seats the composer when the settled hide frame reaches JS after a stale recompute', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        expect(hook.getCurrent().bottomInset.value).toBe(267);

        // UI thread: the whole hide animation runs and its writes commit.
        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onMove?.({ height: 120, progress: 0.45 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();
        expect(hook.getCurrent().bottomInset.value).toBe(34);

        // JS thread catches up: the hide event first, then the queued frames, with a composer
        // measurement (the status line changing while sessions stream) between them.
        act(() => {
            lagState.keyboardListeners.get('keyboardDidHide')?.();
            drainOneRunOnJS();
            hook.getCurrent().setComposerMeasuredHeight(120);
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
    });

    // iOS branch: a hide that arrives while the lift is retained returns early and leaves the
    // last-event height at the open value, so the release clears nothing. On Android the hide
    // listener settles the layout to zero itself, which hides this window.
    it('keeps the composer docked when a retained settled frame reaches JS after the retention is released', async () => {
        lagState.platformOS = 'ios';
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));
        const notifiedInsets: number[] = [];

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        // UI thread: the keyboard hides while the lift is retained, so the frames carry 267.
        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();
        expect(hook.getCurrent().bottomInset.value).toBe(267);

        hook.getCurrent().subscribeListBottomInset?.((height) => {
            notifiedInsets.push(height);
        });
        notifiedInsets.length = 0;

        // JS thread: the hide event and the release are processed before the queued hide frames
        // reach JS, so the release still sees the open height and clears nothing.
        act(() => {
            lagState.keyboardListeners.get('keyboardDidHide')?.();
            releaseRetention?.();
            // Everything queued before the settled `onEnd` frame, which is last in the queue.
            while (lagState.pendingRunOnJS.length > 1) {
                drainOneRunOnJS();
            }
        });
        // Isolate what the queued settled frame itself publishes.
        notifiedInsets.length = 0;
        act(() => {
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
        // The settled frame must publish the docked total and never its stale retained one.
        expect(notifiedInsets).toContain(137 + 34);
        expect(notifiedInsets).not.toContain(137 + 267);
        // A subscriber arriving now must replay the corrected total, not the retained one.
        const replayed: number[] = [];
        hook.getCurrent().subscribeListBottomInset?.((height) => {
            replayed.push(height);
        });
        expect(replayed[replayed.length - 1]).toBe(137 + 34);

        // A later retention while the keyboard is closed must not restore the dropped height.
        const rereleaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();
        expect(hook.getCurrent().listBottomInsetAnimated.value).toBe(137 + 34);
        rereleaseRetention?.();
        flushSharedValues();
    });

    it('keeps the lifted geometry when a settled frame reaches JS while the retention is still held', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        // Retention is still held when the queued frames arrive: the lifted seat must stand.
        act(() => {
            lagState.keyboardListeners.get('keyboardDidHide')?.();
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
        // The transcript inset must follow the lifted composer once the hide frames settle.
        expect(hook.getCurrent().listBottomInsetAnimated.value).toBe(137 + 267);
        releaseRetention?.();
        flushSharedValues();
    });

    // CodeRabbit (0c3cd44): a settled frame captured while the lift was suppressed carries a
    // zeroed height even though the raw settle was open. If suppression is removed before the frame
    // reaches JS, the frame must not dock the composer behind the open keyboard.
    it('keeps the open keyboard lift when suppression is removed before the settled frame reaches JS', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { keyboardLiftSuppressed: boolean }) => useComposerKeyboardLayout({
                keyboardLiftSuppressed: props.keyboardLiftSuppressed,
                safeAreaBottom: 34,
            }),
            { initialProps: { keyboardLiftSuppressed: false } },
        );

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();

        // A modal suppresses the lift; the UI thread settles the keyboard while it is suppressed.
        await hook.rerender({ keyboardLiftSuppressed: true });
        flushSharedValues();
        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
        });
        flushSharedValues();

        // The modal closes before the queued settled frame is processed.
        await hook.rerender({ keyboardLiftSuppressed: false });
        flushSharedValues();
        act(() => {
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
    });

    // CodeRabbit (3fb2bae): a settled frame captured under a retention that was later released is
    // stale even when retention has been reacquired by delivery time. Restoring its captured lift
    // raises the composer over a keyboard that has closed.
    it('does not restore a captured lift after the retention is released and reacquired before delivery', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const firstRelease = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        // UI thread: the keyboard hides while the lift is held; the settled frame captures 267.
        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        // JS thread: the lift is released, then a new retention is taken, before the queued frames drain.
        act(() => {
            firstRelease?.();
            hook.getCurrent().retainKeyboardLift?.();
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
    });

    // Known residual from 0c3cd44 (fixed here): a lift held across a suppression. The hide settles
    // while a modal suppresses the lift, so the worklet's retained substitution reads the
    // suppression-zeroed height and captures 0. Once the modal closes, the held lift must still stand.
    it('keeps a held lift when the hide settles under suppression and suppression is then removed', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { keyboardLiftSuppressed: boolean }) => useComposerKeyboardLayout({
                keyboardLiftSuppressed: props.keyboardLiftSuppressed,
                safeAreaBottom: 34,
            }),
            { initialProps: { keyboardLiftSuppressed: false } },
        );

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        await hook.rerender({ keyboardLiftSuppressed: true });
        flushSharedValues();

        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        await hook.rerender({ keyboardLiftSuppressed: false });
        flushSharedValues();
        act(() => {
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
        releaseRetention?.();
        flushSharedValues();
    });

    // CodeRabbit (25a49de): two overlapping retentions. Releasing one must not advance the epoch,
    // or a settled frame captured under both is treated as released while a retention is still held.
    it('keeps a held lift when one of two overlapping retentions is released before a settled frame drains', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const releaseFirst = hook.getCurrent().retainKeyboardLift?.();
        const releaseSecond = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        act(() => {
            lagState.keyboardListeners.get('keyboardDidHide')?.();
            releaseFirst?.();
            drainRunOnJS();
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
        releaseSecond?.();
        flushSharedValues();
    });

    // CodeRabbit (e055013): the hide settles while suppressed and is DELIVERED before suppression is
    // removed. The suppression-release path must restore the held height, not the raw zero the settled
    // frame recorded.
    it('restores a held lift when suppression is removed after the settled hide was delivered', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { keyboardLiftSuppressed: boolean }) => useComposerKeyboardLayout({
                keyboardLiftSuppressed: props.keyboardLiftSuppressed,
                safeAreaBottom: 34,
            }),
            { initialProps: { keyboardLiftSuppressed: false } },
        );

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        await hook.rerender({ keyboardLiftSuppressed: true });
        flushSharedValues();
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        await hook.rerender({ keyboardLiftSuppressed: false });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
        releaseRetention?.();
        flushSharedValues();
    });

    // CodeRabbit (e055013): on Android the start frame keeps the open height through its own guard
    // (zero progress, no suppression). The last-open height must follow that same decision, or a
    // retention taken before the hide's end frame captures zero.
    it('keeps the open height through an Android zero-progress start frame before retention is taken', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();

        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(267);
        releaseRetention?.();
        flushSharedValues();
    });

    // The Android final-frame event is the authority on the open keyboard height (it corrects an
    // under-reporting worklet height through screenY). A lift held across the hide must hold that
    // corrected height, not the worklet's.
    it('holds the Android final-frame keyboard height when a retained hide settles', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 250, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 250, screenY: 500 } });
        });
        flushSharedValues();
        expect(hook.getCurrent().bottomInset.value).toBe(300);
        const releaseRetention = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(300);
        releaseRetention?.();
        flushSharedValues();
    });

    it('does not restore a stale captured lift through a later suppression release', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(
            (props: { keyboardLiftSuppressed: boolean }) => useComposerKeyboardLayout({
                keyboardLiftSuppressed: props.keyboardLiftSuppressed,
                safeAreaBottom: 34,
            }),
            { initialProps: { keyboardLiftSuppressed: false } },
        );

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onStart?.({ height: 267, progress: 1 });
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const firstRelease = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        lagState.deferRunOnJS = true;
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        // A popover effect re-run releases and reacquires the lift before the queued hide drains.
        let secondRelease: (() => void) | undefined;
        act(() => {
            firstRelease?.();
            secondRelease = hook.getCurrent().retainKeyboardLift?.();
            drainRunOnJS();
        });
        flushSharedValues();
        lagState.deferRunOnJS = false;
        expect(hook.getCurrent().bottomInset.value).toBe(34);

        // A modal then suppresses and releases the lift while the keyboard stays closed.
        await hook.rerender({ keyboardLiftSuppressed: true });
        flushSharedValues();
        await hook.rerender({ keyboardLiftSuppressed: false });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
        secondRelease?.();
        flushSharedValues();
    });

    it('does not restore a dropped lift when a new retention sees a zero-height settled frame', async () => {
        const { useComposerKeyboardLayout } = await import('./useComposerKeyboardLayout.native');
        const hook = await renderHook(() => useComposerKeyboardLayout({ safeAreaBottom: 34 }));

        act(() => {
            hook.getCurrent().setComposerMeasuredHeight(137);
        });
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 267, progress: 1 });
            lagState.keyboardListeners.get('keyboardDidShow')?.({ endCoordinates: { height: 267 } });
        });
        flushSharedValues();
        const firstRelease = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();

        // The keyboard hides under the held lift, then the lift is released with the keyboard gone.
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();
        act(() => {
            firstRelease?.();
        });
        flushSharedValues();
        expect(hook.getCurrent().bottomInset.value).toBe(34);

        // A picker opens with the keyboard closed and a zero-height settled frame arrives.
        const secondRelease = hook.getCurrent().retainKeyboardLift?.();
        flushSharedValues();
        act(() => {
            lagState.keyboardHandlers?.onEnd?.({ height: 0, progress: 0 });
        });
        flushSharedValues();

        expect(hook.getCurrent().bottomInset.value).toBe(34);
        secondRelease?.();
        flushSharedValues();
    });

    // DELETED 2026-08-09: 'notifies the docked transcript inset when an interactive dismiss
    // settles before its writes synchronize'. It claimed to pin the mirror shape (transcript
    // keeps the keyboard-sized gap while the composer docks) and pinned nothing of the kind,
    // for three independent reasons:
    //   1. It asserted the NOTIFIED settled inset. The gap the device grades is the rendered
    //      spacer, `ComposerKeyboardScrollInset.tsx:85-87` → `listBottomInsetAnimated`, which
    //      re-derives on the UI thread and never reads the notified total.
    //   2. It drove `onInteractive({ height: 0 })`, which react-native-keyboard-controller
    //      1.18.5 provably never emits: `KeyboardMovementObserver+Interactive.swift:41-45`
    //      returns early when `position == 0`.
    //   3. It could not fail. `keyboardDidHide` → `applyFinalKeyboardHeightFromJS(0)` forces
    //      `isInteractiveDismissActive: false` into the recompute, so the freeze is released on
    //      that path whatever the implementation does.
    // MEASURED: it passed with the 580e3e389 fix reverted, with the interactive-dismiss freeze
    // deleted, with the post-hide latch deleted, with the retention release neutered, and with
    // the rendered spacer swapped for the settled total. Nothing here could be strengthened
    // without leaving this suite's premise (write lag) for a latch, so it was removed rather
    // than weakened. The reachable instance of that shape is pinned, on the rendered value and
    // with the small non-zero interactive frame the library actually emits, by
    // `useComposerKeyboardLayout.native.test.ts`: 'releases the interactive-dismiss inset freeze
    // when the keyboard hides behind a retained lift' (dies when the fix is reverted) plus its
    // guard 'holds the transcript inset while an interactive dismissal is still in flight'
    // (dies when the freeze is deleted).
});
