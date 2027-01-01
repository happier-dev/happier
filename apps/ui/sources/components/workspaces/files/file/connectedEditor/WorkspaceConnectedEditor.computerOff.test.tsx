import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { PluginSurfaceCompanionContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';
import type { OpenedWorkspaceFileEdition, PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { CheckoutReachabilityScope, type CheckoutMachineScope } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { t } from '@/text';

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

async function mount(opened: OpenedWorkspaceFileEdition | null, projectPage?: CheckoutMachineScope) {
    const editions = new Set<() => void>();
    const mounts = vi.fn();
    function Viewer() {
        React.useEffect(() => { mounts(); }, []);
        return <View testID="viewer" accessibilityLabel={React.useContext(PluginSurfaceCompanionContext) ? 'quiet' : 'speaks for itself'} />;
    }
    const binding: PluginSurfaceOpenableContentBinding = {
        ref: { kind: 'workspaceFile', handle: 'workspace_file' },
        stat: async () => ({ status: 'unavailable' }), read: async () => ({ status: 'unavailable' }),
        readOpenedEdition: () => opened,
        watchOpenedEdition: listener => { editions.add(listener); return () => { editions.delete(listener); }; },
    };
    const page = (shown: boolean) => <CheckoutReachabilityScope scope={projectPage}><RetainedPanelSurface isActive={shown} suspendWhenHidden><WorkspaceConnectedEditor binding={binding} filePath="prices.xlsx"
        scope={{ serverId, machineId: 'shop', rootPath: '/shop' }}
        host={{ targetKind: 'project' } as React.ComponentProps<typeof WorkspaceConnectedEditor>['host']}
        chrome={{ header: () => <View testID="head" />, download: () => {} }}
        render={{ viewer: () => <Viewer />, frame: (header, body) => <>{header}{body}</> }} /></RetainedPanelSurface></CheckoutReachabilityScope>;
    const screen = await renderScreen(page(true));
    return { screen, mounts, show: (shown: boolean) => screen.update(page(shown)),
        change: (next: OpenedWorkspaceFileEdition) => { opened = next; for (const listener of [...editions]) listener(); } };
}

it('keeps the same open viewer while its computer is off and when it comes back', async () => {
    await presence(true);
    const { screen, mounts } = await mount({ bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), mimeType: 'application/x-test' });
    try {
        await act(async () => { await presence(false); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off')).toBeTruthy());
        expect(screen.findByTestId('office-choose-computer')).toBeNull();
        // The page's one line is enough: the viewer below adds no second one.
        expect(screen.findByTestId('viewer')?.props.accessibilityLabel).toBe('quiet');
        await act(async () => { await presence(true); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off')).toBeNull());
        expect(screen.findByTestId('viewer')?.props.accessibilityLabel).toBe('speaks for itself');
        expect(mounts).toHaveBeenCalledTimes(1);
    } finally {
        await screen.unmount();
    }
});

it.each([
    ['office-computer-off', { bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), mimeType: 'application/x-test' }],
    ['office-computer-off-waits', null],
] as const)('calls a computer off only when it was seen going, not when nothing answers (%s)', async (line, opened) => {
    const off = t('files.pane.page.computerOff', { machine: 'Shop computer' });
    await presence(true);
    const { screen } = await mount(opened);
    try {
        await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: 'shop' }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId(line)).toBeTruthy());
        expect(screen.getTextContent()).toContain(t('projects.checkouts.outOfReach', { machine: 'Shop computer' }));
        expect(screen.getTextContent()).not.toContain(off);
        await act(async () => { await presence(false); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(off));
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

it("doesn't bring back a file whose computer was withdrawn while its tab was hidden", async () => {
    await presence(true);
    const { screen, show } = await mount({ bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), mimeType: 'application/x-test' },
        { serverId, machineId: 'shop', savedCheckout: true });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('viewer')).toBeTruthy());
        await show(false);
        await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, []); });
        await show(true);
        expect(screen.findByTestId('viewer')).toBeNull();
        expect(screen.getTextContent()).toContain(t('machine.notFound'));
    } finally {
        await screen.unmount();
    }
});

it('leaves a hidden page and the words typed into it alone when its file gets a new version', async () => {
    await presence(true);
    const { screen, mounts, show, change } = await mount({ bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), mimeType: 'application/x-test' });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('viewer')).toBeTruthy());
        await show(false);
        await act(async () => { change({ bytes: new Uint8Array([2]), sha256: 'b'.repeat(64), mimeType: 'application/x-test' }); });
        await show(true);
        expect(screen.findByTestId('viewer')).toBeTruthy();
        expect(mounts).toHaveBeenCalledTimes(1);
    } finally {
        await screen.unmount();
    }
});
