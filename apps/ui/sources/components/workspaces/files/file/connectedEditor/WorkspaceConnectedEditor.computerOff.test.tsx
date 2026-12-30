import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import type { OpenedWorkspaceFileEdition, PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const home = createHomeGovernanceHarness();
const serverId = 'srv_office_computer_off';
installHomeGovernanceBoundaries(home);
const { WorkspaceConnectedEditor } = await import('./WorkspaceConnectedEditor');

beforeEach(async () => {
    await home.reset();
    await home.addHome({ name: 'Office Home', serverUrl: 'https://office-off.example.test', serverIdentityId: serverId, accountId: 'account-a' });
});
afterEach(async () => {
    standardCleanup();
    await home.reset();
});

async function presence(online: boolean) {
    const machine = createMachineFixture({ id: 'shop', presenceProtocolVersion: 1, active: online, activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [{
        ...machine, metadata: { ...machine.metadata!, displayName: 'Shop computer' },
    }]);
}

async function mount(opened: OpenedWorkspaceFileEdition | null) {
    const mounts = vi.fn();
    function Viewer() {
        React.useEffect(() => { mounts(); }, []);
        return <View testID="viewer" />;
    }
    const binding: PluginSurfaceOpenableContentBinding = {
        ref: { kind: 'workspaceFile', handle: 'workspace_file' },
        stat: async () => ({ status: 'unavailable' }), read: async () => ({ status: 'unavailable' }),
        readOpenedEdition: () => opened, watchOpenedEdition: () => () => {},
    };
    const screen = await renderScreen(<WorkspaceConnectedEditor binding={binding} filePath="prices.xlsx"
        scope={{ serverId, machineId: 'shop', rootPath: '/shop' }}
        host={{ targetKind: 'project' } as React.ComponentProps<typeof WorkspaceConnectedEditor>['host']}
        chrome={{ header: () => <View testID="head" />, download: () => {} }}
        render={{ viewer: () => <Viewer />, frame: (header, body) => <>{header}{body}</> }} />);
    return { screen, mounts };
}

it('keeps the same open viewer while its computer is off and when it comes back', async () => {
    await presence(true);
    const { screen, mounts } = await mount({ bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), mimeType: 'application/x-test' });
    try {
        await act(async () => { await presence(false); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off')).toBeTruthy());
        expect(screen.findByTestId('office-choose-computer')).toBeNull();
        await act(async () => { await presence(true); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off')).toBeNull());
        expect(screen.findByTestId('viewer')).toBeTruthy();
        expect(mounts).toHaveBeenCalledTimes(1);
    } finally {
        await screen.unmount();
    }
});

it('waits for the computer of a file that was not open yet and then opens it by itself', async () => {
    await presence(false);
    const { screen, mounts } = await mount(null);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off-waits')).toBeTruthy());
        expect(mounts).not.toHaveBeenCalled();
        await act(async () => { await presence(true); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('viewer')).toBeTruthy());
        expect(screen.findByTestId('office-computer-off-waits')).toBeNull();
    } finally {
        await screen.unmount();
    }
});
