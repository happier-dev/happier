import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
installDisconnectedServerSocketBoundary();

const [{ InjectedAuthProvider }, { MultiProviderPoolFrames }, engineOptions] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('@/components/dev/connectedServices/multiProviderPoolFrames'),
    import('@/components/sessions/agentPicker/buildSessionAgentPickerOptions'),
]);

it('keeps the open pool engine catalog stable when the pool name changes', async () => {
    // Measure the real picker projection. The renderer replaces only the external list and platform boundaries.
    const builds = vi.spyOn(engineOptions, 'buildSessionAgentPickerOptions');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MultiProviderPoolFrames frame="editor" /></InjectedAuthProvider>);
    try {
        await screen.pressByTestIdAsync('multi-provider-pool:cell:0:1-agentTarget');
        await flushHookEffects();
        expect(builds.mock.calls.length).toBeGreaterThan(0);
        builds.mockClear();
        await act(async () => screen.findByTestId('multi-provider-pool:name')?.props.onChangeText('Renamed pool'));
        expect(screen.findByTestId('multi-provider-pool:name')?.props.value).toBe('Renamed pool');
        expect(builds.mock.calls.length).toBe(0);
    } finally {
        builds.mockRestore();
        await screen.unmount();
    }
});
