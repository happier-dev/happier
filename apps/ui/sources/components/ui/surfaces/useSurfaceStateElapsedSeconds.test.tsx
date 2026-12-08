import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Text } from '@/components/ui/text/Text';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const browser = await installBrowserRuntimeForTests({ url: 'https://surface-elapsed.test/' });
let documentVisible = true;
Object.defineProperty(browser.document, 'visibilityState', {
    configurable: true,
    get: () => documentVisible ? 'visible' : 'hidden',
});

const { useSurfaceStateElapsedSeconds } = await import('./useSurfaceStateElapsedSeconds');

function ElapsedProbe() {
    const seconds = useSurfaceStateElapsedSeconds();
    return <Text testID="elapsed">{String(seconds)}</Text>;
}

describe('useSurfaceStateElapsedSeconds', () => {
    beforeEach(() => {
        browser.activate();
        documentVisible = true;
        browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
    });

    afterEach(async () => {
        await standardCleanup();
        vi.useRealTimers();
    });

    afterAll(() => browser.restore());

    it.each(['layout', 'document'] as const)('stops ticking while %s is hidden and catches up on return', async (hiddenOwner) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const census = installTimerCensus();
        let presented = true;
        const tree = await renderScreen(<ElapsedProbe />, {
            wrapper: (props) => (
                <PluginSurfaceFocusEligibilityProvider active={presented}>
                    {props.children}
                </PluginSurfaceFocusEligibilityProvider>
            ),
        });
        const setVisible = async (active: boolean) => {
            if (hiddenOwner === 'layout') {
                presented = active;
                await tree.update(<ElapsedProbe />);
            } else {
                await act(async () => {
                    documentVisible = active;
                    browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
                });
            }
        };
        try {
            expect(tree.findByTestId('elapsed')?.props.children).toBe('0');
            expect(vi.getTimerCount()).toBe(1);
            await act(async () => { vi.advanceTimersByTime(3_000); });
            expect(tree.findByTestId('elapsed')?.props.children).toBe('3');

            await setVisible(false);
            expect(vi.getTimerCount()).toBe(0);
            const firesWhileVisible = census.readFires();
            await act(async () => { vi.advanceTimersByTime(60_000); });
            expect(census.readFires()).toEqual(firesWhileVisible);
            expect(tree.findByTestId('elapsed')?.props.children).toBe('3');

            await setVisible(true);
            expect(tree.findByTestId('elapsed')?.props.children).toBe('63');
            expect(vi.getTimerCount()).toBe(1);
        } finally {
            await tree.unmount();
            census.stop();
        }
    });
});
