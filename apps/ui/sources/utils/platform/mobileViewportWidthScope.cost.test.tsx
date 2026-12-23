import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionDraftDocumentV1 } from '@happier-dev/protocol/drafts/sessionDrafts';

import {
    flattenTestStyle,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { NewSessionDraftProjection } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type {
    HomeConsoleNavigationMode,
    HomeConsoleRailKind,
} from '@/components/settings/home/governance/HomeConsoleNavigation';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type WindowSnapshot = Readonly<{
    width: number;
    height: number;
    scale: number;
    fontScale: number;
}>;

const dimsState = vi.hoisted(() => {
    let snapshot: WindowSnapshot = Object.freeze({
        width: 390,
        height: 844,
        scale: 3,
        fontScale: 1,
    });
    const listeners = new Set<() => void>();
    return {
        platformOS: 'ios' as 'ios' | 'android' | 'web',
        getSnapshot(): WindowSnapshot {
            return snapshot;
        },
        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        reset(next: Partial<WindowSnapshot> & Readonly<{ platformOS?: 'ios' | 'android' | 'web' }> = {}) {
            if (next.platformOS !== undefined) this.platformOS = next.platformOS;
            snapshot = Object.freeze({
                width: next.width ?? 390,
                height: next.height ?? 844,
                scale: next.scale ?? 3,
                fontScale: next.fontScale ?? 1,
            });
            listeners.clear();
        },
        emit(next: Partial<WindowSnapshot>) {
            snapshot = Object.freeze({
                width: next.width !== undefined ? next.width : snapshot.width,
                height: next.height !== undefined ? next.height : snapshot.height,
                scale: next.scale !== undefined ? next.scale : snapshot.scale,
                fontScale: next.fontScale !== undefined ? next.fontScale : snapshot.fontScale,
            });
            for (const listener of [...listeners]) {
                listener();
            }
        },
        listenerCount(): number {
            return listeners.size;
        },
    };
});

vi.mock('react-native', async () => {
    const ReactMod = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return dimsState.platformOS;
            },
            select: (options: Record<string, unknown>) =>
                options?.[dimsState.platformOS] ?? options?.native ?? options?.default,
        },
        Dimensions: {
            get: () => dimsState.getSnapshot(),
            addEventListener: (_event: string, listener: () => void) => {
                const remove = dimsState.subscribe(listener);
                return { remove };
            },
        },
        AccessibilityInfo: {
            isReduceMotionEnabled: async () => false,
            addEventListener: () => ({ remove: () => {} }),
        },
        // Match real React Native's useWindowDimensions: subscribe to Dimensions and
        // return the fresh snapshot object on every width/height/scale/fontScale event.
        useWindowDimensions: () =>
            ReactMod.useSyncExternalStore(
                dimsState.subscribe,
                dimsState.getSnapshot,
                dimsState.getSnapshot,
            ),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/components/qr', () => ({
    QRCode: (props: { data: string }) => React.createElement('QRCode', props),
}));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: vi.fn(),
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { useDeviceType } = await import('./responsive');
const { SessionListGroupMoreRow } = await import('@/components/sessions/shell/SessionListGroup');
const { NewSessionDraftsSectionView } = await import('@/components/sessions/shell/NewSessionDraftsSection');
const {
    HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX,
    HomeConsoleShell,
    useHomeConsoleNavigation,
} = await import('@/components/settings/home/governance/HomeConsoleNavigation');
const { PASS_ASSEMBLE_MS, SupporterPassMoment } = await import('@/components/plans/pass/SupporterPassMoment');

function makeDraftFixture(draftId: string, serverId: string, text: string): NewSessionDraftProjection {
    const document: SessionDraftDocumentV1 = {
        v: 1,
        extensions: {},
        composer: {
            text: { mutationId: 'text', value: text },
            mentions: { mutationId: 'mentions', value: [] },
            attachments: { mutationId: 'attachments', value: [] },
        },
        target: {
            kind: 'newSession',
            authoring: {
                serverId: { mutationId: 'server', value: serverId },
                machineId: { mutationId: 'machine', value: 'machine-1' },
                agentId: { mutationId: 'agent', value: 'claude' },
                directory: { mutationId: 'directory', value: '/repo' },
            },
        },
    };
    return {
        draftId,
        status: 'pending',
        conflict: null,
        createdAt: 1,
        updatedAt: 2,
        localSupplement: {},
        document,
        readView: {
            address: { kind: 'newSession', draftId },
            revision: 0,
            materialized: true,
            status: 'pending',
            conflict: null,
            createdAt: 1,
            updatedAt: 2,
            localSupplement: {},
            composer: document.composer,
            documentVersion: 1,
            targetKind: 'newSession',
        },
    };
}

function readPinnedRowHeights(screen: Awaited<ReturnType<typeof renderScreen>>): number[] {
    return screen
        .findAll((node) => typeof node.type === 'string')
        .map((node) => flattenTestStyle(node.props.style))
        .filter((style) => typeof style.height === 'number' && style.height === style.minHeight && style.paddingVertical === 0)
        .map((style) => style.height as number);
}

describe('Mobile viewport width & device-type subscription narrowing cost contracts', () => {
    beforeEach(() => {
        dimsState.reset({ platformOS: 'ios', width: 390, height: 844, scale: 3, fontScale: 1 });
    });

    afterEach(async () => {
        await standardCleanup();
        vi.useRealTimers();
    });

    it('keeps SessionListGroupMoreRow at 0 commits on keyboard height jitter while updating on width/fontScale, density scope, and recovery', async () => {
        // 1. Native phone soft-keyboard height jitter + scale ticks -> 0 commits
        let commits = 0;
        const phoneScreen = await renderScreen(
            <React.Profiler id="more-row-phone" onRender={() => { commits += 1; }}>
                <SessionListGroupMoreRow
                    testID="more-row"
                    title="Show 12 more"
                    density="minimal"
                    onPress={() => {}}
                />
            </React.Profiler>,
        );
        try {
            const restingHeights = readPinnedRowHeights(phoneScreen);
            expect(restingHeights).toHaveLength(1);
            commits = 0;

            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 844 - step * 20 });
                });
            }
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    dimsState.emit({ scale: 2 + (step % 2) });
                });
            }
            expect(commits).toBe(0);

            // Positive control on iOS: system fontScale still grows row height via useHappierHostFontScale
            await act(async () => {
                dimsState.emit({ fontScale: 2 });
            });
            expect(commits).toBeGreaterThan(0);
            expect(readPinnedRowHeights(phoneScreen)[0]!).toBeGreaterThan(restingHeights[0]!);
        } finally {
            await phoneScreen.unmount();
        }

        // 2. Web viewport width threshold positive control, height/fontScale quiet control, and recovery
        dimsState.reset({ platformOS: 'web', width: 1024, height: 900, scale: 1, fontScale: 1 });
        let webCommits = 0;
        let setTitle!: (title: string) => void;

        function WebMoreRowHarness() {
            const [title, updateTitle] = React.useState('Show 8 more');
            setTitle = updateTitle;
            return (
                <React.Profiler id="more-row-web" onRender={() => { webCommits += 1; }}>
                    <SessionListGroupMoreRow
                        testID="more-row-web"
                        title={title}
                        density="minimal"
                        onPress={() => {}}
                    />
                </React.Profiler>
            );
        }

        const webScreen = await renderScreen(<WebMoreRowHarness />);
        try {
            const desktopHeight = readPinnedRowHeights(webScreen)[0]!;
            webCommits = 0;

            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 900 - step * 25, fontScale: 1 + step * 0.1 });
                });
            }
            expect(webCommits).toBe(0);

            // Positive width control: crossing below tabletMin activates readable touch compact row height
            await act(async () => {
                dimsState.emit({ width: 390 });
            });
            expect(webCommits).toBeGreaterThan(0);
            const mobileWebHeight = readPinnedRowHeights(webScreen)[0]!;
            expect(mobileWebHeight).toBeGreaterThan(desktopHeight);

            // Recovery back to desktop width + prop update
            webCommits = 0;
            await act(async () => {
                dimsState.emit({ width: 1024 });
            });
            expect(webCommits).toBeGreaterThan(0);
            expect(readPinnedRowHeights(webScreen)[0]).toBe(desktopHeight);

            await act(async () => {
                setTitle('Show 3 more');
            });
            webCommits = 0;
            await act(async () => {
                dimsState.emit({ height: 640 });
            });
            expect(webCommits).toBe(0);
        } finally {
            await webScreen.unmount();
        }
    });

    it('keeps NewSessionDraftsSectionView (NewSessionDraftRow) at 0 commits on keyboard height jitter while proving width, Home scope switch, and empty->re-seed recovery', async () => {
        dimsState.reset({ platformOS: 'web', width: 1024, height: 900, scale: 1, fontScale: 1 });
        const draftHomeA = makeDraftFixture('draft-a', 'home-a', 'Draft on Home A');
        const draftHomeB = makeDraftFixture('draft-b', 'home-b', 'Draft on Home B');

        // Admit built-in agent artwork once before profiling (matches NewSessionDraftsSection.fanout.test.tsx)
        const warm = await renderScreen(
            <NewSessionDraftsSectionView
                drafts={[draftHomeA]}
                density="minimal"
                serverId="home-a"
                onContinue={() => {}}
                onDelete={async () => false}
            />,
        );
        await flushHookEffects({ cycles: 3, turns: 2 });
        await warm.unmount();

        let commits = 0;
        let setHarnessState!: React.Dispatch<React.SetStateAction<Readonly<{
            drafts: readonly NewSessionDraftProjection[];
            serverId: string;
        }>>>;

        function DraftHarness() {
            const [state, setState] = React.useState<Readonly<{
                drafts: readonly NewSessionDraftProjection[];
                serverId: string;
            }>>({ drafts: [draftHomeA], serverId: 'home-a' });
            setHarnessState = setState;
            return (
                <React.Profiler id="new-session-drafts" onRender={() => { commits += 1; }}>
                    <NewSessionDraftsSectionView
                        drafts={state.drafts}
                        density="minimal"
                        serverId={state.serverId}
                        onContinue={() => {}}
                        onDelete={async () => false}
                    />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<DraftHarness />);
        await flushHookEffects({ cycles: 3, turns: 2 });
        try {
            expect(screen.findAllByTestId('session-draft-row:new-session:draft-a').length).toBeGreaterThan(0);
            const desktopHeight = readPinnedRowHeights(screen)[0]!;
            commits = 0;

            // 1. Unrelated viewport churn (height + fontScale + scale) -> 0 commits
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 900 - step * 20, fontScale: 1 + (step % 3) * 0.25, scale: 1 + (step % 2) });
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-viewport positive control: narrow phone width updates row geometry
            await act(async () => {
                dimsState.emit({ width: 390 });
            });
            expect(commits).toBeGreaterThan(0);
            expect(readPinnedRowHeights(screen)[0]!).toBeGreaterThan(desktopHeight);

            // 3. Scope / Home switch control (Home A -> Home B) + quiet on subsequent height jitter
            await act(async () => {
                setHarnessState({ drafts: [draftHomeB], serverId: 'home-b' });
            });
            await flushHookEffects({ cycles: 2, turns: 1 });
            expect(screen.findAllByTestId('session-draft-row:new-session:draft-b').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('session-draft-row:new-session:draft-a')).toHaveLength(0);

            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 844 - step * 20 });
                });
            }
            expect(commits).toBe(0);

            // 4. Recovery control: empty -> re-seed recovers row and remains quiet on height jitter
            await act(async () => {
                setHarnessState({ drafts: [], serverId: 'home-b' });
            });
            expect(screen.findAllByTestId('session-draft-row:new-session:draft-b')).toHaveLength(0);

            await act(async () => {
                setHarnessState({ drafts: [draftHomeB], serverId: 'home-b' });
            });
            await flushHookEffects({ cycles: 2, turns: 1 });
            expect(screen.findAllByTestId('session-draft-row:new-session:draft-b').length).toBeGreaterThan(0);

            commits = 0;
            await act(async () => {
                dimsState.emit({ height: 600 });
            });
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps useHomeConsoleNavigation and useDeviceType at 0 commits on height/fontScale jitter while proving width thresholds, Home/presentation scope switches, and invalid-dimension recovery', async () => {
        dimsState.reset({ platformOS: 'web', width: HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX + 160, height: 960, scale: 1, fontScale: 1 });
        let navCommits = 0;
        let deviceCommits = 0;
        let latestMode: HomeConsoleNavigationMode = 'none';
        let latestDeviceType: 'phone' | 'tablet' = 'phone';
        let setShellState!: React.Dispatch<React.SetStateAction<Readonly<{
            mounted: boolean;
            serverId: string;
            rail: HomeConsoleRailKind;
            presented: boolean;
        }>>>;

        const NavProbe = React.memo(function NavProbe() {
            latestMode = useHomeConsoleNavigation();
            return null;
        });

        const DeviceProbe = React.memo(function DeviceProbe() {
            latestDeviceType = useDeviceType();
            return null;
        });

        function ConsoleHarness() {
            const [shell, setShell] = React.useState<Readonly<{
                mounted: boolean;
                serverId: string;
                rail: HomeConsoleRailKind;
                presented: boolean;
            }>>({ mounted: true, serverId: 'home-a', rail: 'console', presented: true });
            setShellState = setShell;

            const inner = (
                <React.Profiler id="home-console-nav" onRender={() => { navCommits += 1; }}>
                    <NavProbe />
                </React.Profiler>
            );
            return (
                <PluginSurfaceFocusEligibilityProvider active={shell.presented} presentationActive={shell.presented}>
                    <React.Profiler id="device-type" onRender={() => { deviceCommits += 1; }}>
                        <DeviceProbe />
                    </React.Profiler>
                    {shell.mounted ? (
                        <HomeConsoleShell serverId={shell.serverId} rail={shell.rail}>
                            {inner}
                        </HomeConsoleShell>
                    ) : inner}
                </PluginSurfaceFocusEligibilityProvider>
            );
        }

        const screen = await renderScreen(<ConsoleHarness />);
        try {
            expect(latestMode).toBe('sidebar');
            expect(latestDeviceType).toBe('tablet');
            navCommits = 0;
            deviceCommits = 0;

            // 1. Unrelated height, scale, and fontScale churn -> 0 commits
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 960 - step * 20, scale: 1 + (step % 2), fontScale: 1 + step * 0.05 });
                });
            }
            expect(navCommits).toBe(0);
            expect(deviceCommits).toBe(0);

            // 2. Changed-viewport positive controls: sidebar -> menu -> index -> sidebar
            await act(async () => {
                dimsState.emit({ width: HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX - 120 });
            });
            expect(latestMode).toBe('menu');
            expect(navCommits).toBeGreaterThan(0);
            expect(latestDeviceType).toBe('tablet');
            // Crossing sidebar width while still tablet keeps useDeviceType at 0 commits
            expect(deviceCommits).toBe(0);

            navCommits = 0;
            await act(async () => {
                dimsState.emit({ width: 390, height: 844 });
            });
            expect(latestDeviceType).toBe('phone');
            expect(latestMode).toBe('index');
            expect(deviceCommits).toBeGreaterThan(0);
            expect(navCommits).toBeGreaterThan(0);

            await act(async () => {
                dimsState.emit({ width: HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX + 160, height: 960 });
            });
            expect(latestDeviceType).toBe('tablet');
            expect(latestMode).toBe('sidebar');

            // 3. Scope / Home switch + hidden-pane presentation gating control
            await act(async () => {
                setShellState({ mounted: true, serverId: 'home-b', rail: 'people', presented: true });
            });
            expect(latestMode).toBe('sidebar');
            navCommits = 0;
            deviceCommits = 0;
            await act(async () => {
                dimsState.emit({ height: 700 });
            });
            expect(navCommits).toBe(0);
            expect(deviceCommits).toBe(0);

            // Hide retained pane -> resize while hidden triggers 0 commits on useDeviceType -> reveal catches up
            await act(async () => {
                setShellState({ mounted: true, serverId: 'home-b', rail: 'people', presented: false });
            });
            deviceCommits = 0;
            await act(async () => {
                dimsState.emit({ width: 390, height: 844 });
            });
            expect(deviceCommits).toBe(0);

            await act(async () => {
                setShellState({ mounted: true, serverId: 'home-b', rail: 'people', presented: true });
            });
            expect(latestDeviceType).toBe('phone');
            expect(latestMode).toBe('index');

            await act(async () => {
                dimsState.emit({ width: HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX + 160, height: 960 });
            });
            expect(latestDeviceType).toBe('tablet');
            expect(latestMode).toBe('sidebar');

            // 4. Recovery control: transient invalid dimensions (0x0 / NaN) + shell unmount/remount
            deviceCommits = 0;
            await act(async () => {
                dimsState.emit({ width: 0, height: 0 });
                dimsState.emit({ width: Number.NaN, height: Number.NaN });
            });
            expect(latestDeviceType).toBe('tablet');
            expect(deviceCommits).toBe(0);

            await act(async () => {
                dimsState.emit({ width: 390, height: 844 });
            });
            expect(latestDeviceType).toBe('phone');
            expect(latestMode).toBe('index');

            await act(async () => {
                setShellState({ mounted: false, serverId: 'home-b', rail: 'people', presented: true });
            });
            expect(latestMode).toBe('none');

            await act(async () => {
                dimsState.emit({ width: HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX + 160, height: 960 });
                setShellState({ mounted: true, serverId: 'home-b', rail: 'console', presented: true });
            });
            expect(latestMode).toBe('sidebar');
        } finally {
            await screen.unmount();
        }
    });

    it('keeps SupporterPassMoment at 0 commits on soft-keyboard height and fontScale churn while still updating when supporter identity arrives', async () => {
        vi.useFakeTimers();
        dimsState.reset({ platformOS: 'ios', width: 390, height: 844, scale: 3, fontScale: 1 });
        let commits = 0;
        let setIdentity!: (next: Readonly<{ number: number; name: string | null; sinceMs: number | null }> | null) => void;

        function PassHarness() {
            const [identity, updateIdentity] = React.useState<Readonly<{
                number: number;
                name: string | null;
                sinceMs: number | null;
            }> | null>(null);
            setIdentity = updateIdentity;
            return (
                <React.Profiler id="supporter-pass-moment" onRender={() => { commits += 1; }}>
                    <SupporterPassMoment
                        editionLabel="Supporter"
                        identity={identity}
                        digits="0042"
                        width={240}
                    />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<PassHarness />);
        try {
            // Settle opening assembly timer once before profiling viewport jitter
            await act(async () => {
                vi.advanceTimersByTime(PASS_ASSEMBLE_MS + 100);
            });
            commits = 0;

            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    dimsState.emit({ height: 844 - step * 20, fontScale: 1 + step * 0.05, scale: 2 + (step % 2) });
                });
            }
            expect(commits).toBe(0);

            // Positive identity recovery control: null -> arrived identity updates pass & QR
            await act(async () => {
                setIdentity({ number: 42, name: 'Ada', sinceMs: Date.UTC(2026, 10, 3) });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.root.findAll((node) => (node.type as unknown) === 'QRCode')).toHaveLength(1);
        } finally {
            await screen.unmount();
            vi.useRealTimers();
        }
    });
});
