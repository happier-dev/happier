import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const UI_SRC = path.resolve(__dirname, '..');

describe('B1: launchUsable gating for deferred runtimes and SessionsList markdown preload', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('holds 22 deferred runtime mounts behind LaunchCurtain and mounts all 22 once launch becomes usable', async () => {
        const { createDeferredMount } = await import('@/boot/createDeferredMount');
        const curtain = startTestLaunchCurtain();
        const loadCounts = Array.from({ length: 22 }, () => 0);
        const mountedIds = new Set<number>();

        const deferredMounts = loadCounts.map((_, index) =>
            createDeferredMount(async () => {
                loadCounts[index] += 1;
                return function SampleRuntime(): React.ReactElement {
                    React.useEffect(() => {
                        mountedIds.add(index);
                        return () => {
                            mountedIds.delete(index);
                        };
                    }, []);
                    return React.createElement('SampleRuntime', { testID: `deferred-runtime-${index}` });
                };
            }),
        );

        try {
            const screen = await renderScreen(
                React.createElement(
                    React.Fragment,
                    null,
                    ...deferredMounts.map((Component, index) => <Component key={index} />),
                ),
            );
            await flushHookEffects({ cycles: 2 });

            const loadsBeforeUsable = loadCounts.reduce((sum, count) => sum + count, 0);
            expect(loadsBeforeUsable).toBe(0);
            expect(mountedIds.size).toBe(0);

            await act(async () => {
                curtain.releaseShell();
            });
            await curtain.paint();
            await flushHookEffects({ cycles: 3 });

            const loadsAfterUsable = loadCounts.reduce((sum, count) => sum + count, 0);
            expect(loadsAfterUsable).toBe(22);
            expect(mountedIds.size).toBe(22);
            expect(screen.findAllByType('SampleRuntime' as never)).toHaveLength(22);
        } finally {
            curtain.dispose();
        }
    });

    it('mounts immediately with zero deadlock when no LaunchCurtain is active or waitForLaunchUsable is false', async () => {
        const { createDeferredMount } = await import('@/boot/createDeferredMount');
        let noCurtainLoads = 0;
        const NoCurtainDeferred = createDeferredMount(async () => {
            noCurtainLoads += 1;
            return () => React.createElement('NoCurtainLoaded', { testID: 'no-curtain-loaded' });
        });

        const noCurtainScreen = await renderScreen(React.createElement(NoCurtainDeferred));
        await flushHookEffects({ cycles: 2 });
        expect(noCurtainLoads).toBe(1);
        expect(noCurtainScreen.findAllByType('NoCurtainLoaded' as never)).toHaveLength(1);
        await noCurtainScreen.unmount();

        const curtain = startTestLaunchCurtain();
        let immediateLoads = 0;
        const ImmediateShell = createDeferredMount(
            async () => {
                immediateLoads += 1;
                return () => React.createElement('ImmediateShellLoaded', { testID: 'immediate-shell-loaded' });
            },
            { waitForLaunchUsable: false },
        );

        try {
            const shellScreen = await renderScreen(React.createElement(ImmediateShell));
            await flushHookEffects({ cycles: 2 });
            expect(immediateLoads).toBe(1);
            expect(shellScreen.findAllByType('ImmediateShellLoaded' as never)).toHaveLength(1);
        } finally {
            curtain.dispose();
        }
    });

    it('lets the layout error boundary recover a required shell load failure', async () => {
        const { createDeferredMount } = await import('@/boot/createDeferredMount');
        const RequiredShell = createDeferredMount(async () => {
            throw new Error('shell chunk unavailable');
        }, { waitForLaunchUsable: false, required: true });
        class Boundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
            state = { failed: false };
            static getDerivedStateFromError() { return { failed: true }; }
            render() {
                return this.state.failed
                    ? React.createElement('Recovery', { testID: 'shell-load-recovery' })
                    : this.props.children;
            }
        }
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const screen = await renderScreen(<Boundary><RequiredShell /></Boundary>);
        await flushHookEffects();
        expect(screen.findAllByTestId('shell-load-recovery')).toHaveLength(1);
    });

    it('deduplicates deferred mount helpers into canonical createDeferredMount with zero module-level promise caches', () => {
        const targets = [
            path.join(UI_SRC, 'app/_layout.tsx'),
            path.join(UI_SRC, 'app/(app)/_layout.tsx'),
            path.join(UI_SRC, 'components/appShell/runtime/AuthenticatedAppRuntimeMounts.tsx'),
        ];
        for (const filePath of targets) {
            const src = fs.readFileSync(filePath, 'utf8');
            expect(src).toContain('@/boot/createDeferredMount');
            expect(src).not.toContain('function createDeferredLayoutMount');
            expect(src).not.toContain('function createDeferredRuntimeMount');
            expect(src).not.toContain('pendingDesktopBrowserRecordingDeps');
        }

        const helperSrc = fs.readFileSync(path.join(UI_SRC, 'boot/createDeferredMount.tsx'), 'utf8');
        expect(helperSrc).toContain('useLaunchUsable');
        expect(helperSrc).not.toMatch(/\blet\s+pending\b/);

        const sessionsListSrc = fs.readFileSync(path.join(UI_SRC, 'components/sessions/shell/SessionsList.tsx'), 'utf8');
        expect(sessionsListSrc).toContain('whenLaunchUsable');
        expect(sessionsListSrc).toContain('preloadEnrichedMarkdownRuntime');
    });
});
