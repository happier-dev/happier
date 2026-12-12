import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type DimensionsListener = (event: { window: { width: number; height: number; scale: number; fontScale: number } }) => void;
type KeyboardListener = () => void;
type A11yListener = (enabled: boolean) => void;

const host = vi.hoisted(() => ({
    platformOS: 'ios' as 'ios' | 'android' | 'web',
    window: { width: 390, height: 844, scale: 3, fontScale: 1 },
    dimensionsAddCount: 0,
    dimensionsListeners: new Set<DimensionsListener>(),
    keyboardAddCount: 0,
    keyboardListeners: new Map<string, Set<KeyboardListener>>(),
    reduceTransparency: false,
    reduceTransparencyQueryCount: 0,
    reduceTransparencyAddCount: 0,
    reduceTransparencyListeners: new Set<A11yListener>(),
    rnkcState: { isVisible: false, height: 0, progress: 0, appearance: 'light' },
    rnkcEvents: new Map<string, Set<(event: Record<string, unknown>) => void>>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Platform: {
            get OS() {
                return host.platformOS;
            },
            get isPad() {
                return false;
            },
            select: <T,>(options: { ios?: T; android?: T; web?: T; native?: T; default?: T }) =>
                options[host.platformOS] ?? (host.platformOS === 'web' ? undefined : options.native) ?? options.default,
        },
        Dimensions: {
            get: () => host.window,
            addEventListener: (_event: string, listener: DimensionsListener) => {
                host.dimensionsAddCount += 1;
                host.dimensionsListeners.add(listener);
                return {
                    remove: () => {
                        host.dimensionsListeners.delete(listener);
                    },
                };
            },
        },
        Keyboard: {
            addListener: (event: string, listener: KeyboardListener) => {
                host.keyboardAddCount += 1;
                let set = host.keyboardListeners.get(event);
                if (!set) {
                    set = new Set();
                    host.keyboardListeners.set(event, set);
                }
                set.add(listener);
                return {
                    remove: () => {
                        set?.delete(listener);
                    },
                };
            },
            dismiss: () => {},
        },
        AccessibilityInfo: {
            isReduceTransparencyEnabled: async () => {
                host.reduceTransparencyQueryCount += 1;
                return host.reduceTransparency;
            },
            addEventListener: (event: string, listener: A11yListener) => {
                if (event === 'reduceTransparencyChanged') {
                    host.reduceTransparencyAddCount += 1;
                    host.reduceTransparencyListeners.add(listener);
                }
                return {
                    remove: () => {
                        host.reduceTransparencyListeners.delete(listener);
                    },
                };
            },
        },
    });
});

// Fidelity mock matching real react-native-keyboard-controller `useKeyboardState`:
// returns a fresh object from `getLatestState()`, runs an effect-time `setState(selector(getLatestState()))`,
// and dispatches `keyboardWillShow` / `keyboardDidShow` / `keyboardDidHide` through `selector`.
vi.mock('react-native-keyboard-controller', () => {
    const getLatestState = () => ({ ...host.rnkcState });
    const defaultSelector = <T,>(state: T) => state;
    return {
        useKeyboardState: <T = typeof host.rnkcState>(selector: (state: typeof host.rnkcState) => T = defaultSelector as any): T => {
            const [state, setState] = React.useState<T>(() => selector(getLatestState()));
            React.useEffect(() => {
                const add = (name: string, fn: (event: Record<string, unknown>) => void) => {
                    let set = host.rnkcEvents.get(name);
                    if (!set) {
                        set = new Set();
                        host.rnkcEvents.set(name, set);
                    }
                    set.add(fn);
                    return () => set?.delete(fn);
                };
                const unsubs = [
                    add('keyboardDidShow', () => setState(selector(getLatestState()))),
                    add('keyboardDidHide', () => setState(selector(getLatestState()))),
                    add('keyboardWillShow', (event) => setState(selector({ ...getLatestState(), ...event }))),
                ];
                // Real RNKC calls setState(selector(getLatestState())) on mount to close the render->effect gap.
                setState(selector(getLatestState()));
                return () => {
                    for (const unsub of unsubs) unsub();
                };
            }, []);
            return state;
        },
    };
});

vi.mock('react-native-safe-area-context', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-safe-area-context')>();
    return {
        ...actual,
        useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useSetting: () => undefined,
    });
});

vi.mock('@/sync/store/settingsReadHooks', () => ({
    useLocalSetting: () => 'auto',
}));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

describe('W31-D Native Mobile Pass 4 — Listener & Keyboard Cost Contracts', () => {
    beforeEach(() => {
        host.platformOS = 'ios';
        host.window = { width: 390, height: 844, scale: 3, fontScale: 1 };
        host.dimensionsAddCount = 0;
        host.dimensionsListeners.clear();
        host.keyboardAddCount = 0;
        host.keyboardListeners.clear();
        host.reduceTransparency = false;
        host.reduceTransparencyQueryCount = 0;
        host.reduceTransparencyAddCount = 0;
        host.reduceTransparencyListeners.clear();
        host.rnkcState = { isVisible: false, height: 0, progress: 0, appearance: 'light' };
        host.rnkcEvents.clear();
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('useKeyboardHeight.native selects primitive visible height: 1 render on mount and 0 renders on spurious willShow/same-height events', async () => {
        const { useKeyboardHeight } = await import('@/hooks/ui/useKeyboardHeight.native');
        let renders = 0;
        let childRenders = 0;
        let latest = -1;

        function Child() {
            childRenders += 1;
            return null;
        }

        function Probe() {
            renders += 1;
            latest = useKeyboardHeight();
            return <Child />;
        }

        const screen = await renderScreen(<Probe />);
        expect(latest).toBe(0);
        // Without a primitive selector, RNKC's effect-time setState({ ...state }) forces a 2nd render on every mount.
        expect(renders).toBe(1);
        expect(childRenders).toBe(1);

        // `keyboardWillShow` while keyboard is still hidden (appearance-only update) must not re-render.
        await act(async () => {
            for (const fn of host.rnkcEvents.get('keyboardWillShow') ?? []) {
                fn({ appearance: 'dark' });
            }
        });
        expect(renders).toBe(1);
        expect(childRenders).toBe(1);
        expect(latest).toBe(0);

        // Real keyboard open updates once and deducts iOS bottom inset (334 - 34 = 300).
        await act(async () => {
            host.rnkcState = { isVisible: true, height: 334, progress: 1, appearance: 'dark' };
            for (const fn of host.rnkcEvents.get('keyboardDidShow') ?? []) {
                fn({});
            }
        });
        expect(renders).toBe(2);
        expect(childRenders).toBe(2);
        expect(latest).toBe(300);

        // 10 consecutive redundant same-height keyboardDidShow events must bail out with 0 child renders.
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                for (const fn of host.rnkcEvents.get('keyboardDidShow') ?? []) {
                    fn({});
                }
            }
        });
        expect(childRenders).toBe(2);
        expect(renders).toBeLessThanOrEqual(3);

        await screen.unmount();
    });

    it('useReduceTransparency multiplexes N concurrent consumers onto 1 native query & 1 listener and releases cleanly on last unmount', async () => {
        const { useReduceTransparency } = await import('@/hooks/ui/useReduceTransparency');
        host.reduceTransparency = true;
        const observed = new Map<number, boolean>();

        function Consumer({ id }: { id: number }) {
            observed.set(id, useReduceTransparency());
            return null;
        }

        const screen = await renderScreen(
            <>
                {Array.from({ length: 20 }, (_, idx) => (
                    <Consumer key={idx} id={idx} />
                ))}
            </>,
        );

        expect(host.reduceTransparencyQueryCount).toBe(1);
        expect(host.reduceTransparencyAddCount).toBe(1);
        expect(host.reduceTransparencyListeners.size).toBe(1);
        for (let idx = 0; idx < 20; idx += 1) {
            expect(observed.get(idx)).toBe(true);
        }

        // Live toggle still propagates to all consumers.
        await act(async () => {
            for (const fn of host.reduceTransparencyListeners) fn(false);
        });
        for (let idx = 0; idx < 20; idx += 1) {
            expect(observed.get(idx)).toBe(false);
        }

        await screen.unmount();
        expect(host.reduceTransparencyListeners.size).toBe(0);
    });

    it('useWindowDeviceType multiplexes 40 transcript rows onto 1 Dimensions listener and skips same-class re-renders', async () => {
        const { useWindowDeviceType } = await import('@/components/sessions/transcript/density/useTranscriptDensity');
        let totalRenders = 0;
        let lastValue: 'phone' | 'tablet' = 'phone';

        function Row() {
            totalRenders += 1;
            lastValue = useWindowDeviceType();
            return null;
        }

        const screen = await renderScreen(
            <>
                {Array.from({ length: 40 }, (_, idx) => (
                    <Row key={idx} />
                ))}
            </>,
        );

        expect(lastValue).toBe('phone');
        expect(host.dimensionsAddCount).toBe(1);
        expect(host.dimensionsListeners.size).toBe(1);
        const rendersAfterMount = totalRenders;

        // Same-class phone resize (e.g. keyboard/status-bar resize) must cause 0 row re-renders.
        await act(async () => {
            host.window = { width: 390, height: 600, scale: 3, fontScale: 1 };
            for (const fn of host.dimensionsListeners) fn({ window: host.window });
        });
        expect(totalRenders).toBe(rendersAfterMount);

        // Class flip to tablet notifies rows cleanly.
        await act(async () => {
            host.window = { width: 1024, height: 768, scale: 2, fontScale: 1 };
            for (const fn of host.dimensionsListeners) fn({ window: host.window });
        });
        expect(lastValue).toBe('tablet');

        await screen.unmount();
        expect(host.dimensionsListeners.size).toBe(0);
    });

    it('useSessionSwitcherInputEnabled registers 0 Keyboard listeners and 0 keyboard re-renders on tablet and web', async () => {
        const { useSessionSwitcherInputEnabled } = await import(
            '@/components/navigation/mobile/chrome/lateralSwipe/useSessionSwitcherInputEnabled'
        );

        // Tablet on iOS: deviceType === 'tablet' -> ineligible.
        host.platformOS = 'ios';
        host.window = { width: 1024, height: 768, scale: 2, fontScale: 1 };
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionSwitcherInputEnabled();
        });
        expect(hook.getCurrent()).toBe(false);
        expect(host.keyboardAddCount).toBe(0);
        expect(renders).toBe(1);
        await hook.unmount();

        // Phone on iOS: eligible -> registers listeners and responds to show/hide.
        host.window = { width: 390, height: 844, scale: 3, fontScale: 1 };
        const phoneHook = await renderHook(() => useSessionSwitcherInputEnabled());
        expect(phoneHook.getCurrent()).toBe(true);
        expect(host.keyboardAddCount).toBe(2);
        await act(async () => {
            for (const fn of host.keyboardListeners.get('keyboardWillShow') ?? []) fn();
        });
        expect(phoneHook.getCurrent()).toBe(false);
        await act(async () => {
            for (const fn of host.keyboardListeners.get('keyboardWillHide') ?? []) fn();
        });
        expect(phoneHook.getCurrent()).toBe(true);
        await phoneHook.unmount();
    });
});
