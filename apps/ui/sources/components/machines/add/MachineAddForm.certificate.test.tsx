import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';

installApprovalCommonModuleMocks({
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
});

// The device's certificate store is the boundary: what it keeps for a Home's origin. The flow, the hook and the
// selection above it run for real.
const device = vi.hoisted(() => ({ bindings: new Map<string, unknown>() }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding(origin: string) { return device.bindings.get(origin) ?? null; },
        async choose() { return { status: 'cancelled' }; },
        async cancel() {},
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        async prepareBinding() { return { status: 'unbound' }; },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { t } = await import('@/text');
const { MachineAddForm } = await import('./MachineAddForm');

const ORIGIN = 'https://gateway-home.example.test:8443';
const PANE = 'form.pane';

beforeEach(async () => {
    await harness.reset();
    device.bindings.clear();
    const serverId = await harness.addHome({ name: 'Gateway', serverUrl: ORIGIN, serverIdentityId: 'srv_gateway_home', accountId: 'owner' });
    const { storage } = await import('@/sync/domains/state/storageStore');
    await storage.getState().activateSettingsScope({ serverId, accountId: 'owner' });
});
afterEach(async () => {
    const { discardMachineAdd } = await import('./useMachineAddFlow');
    await act(async () => discardMachineAdd());
    standardCleanup();
    vi.unstubAllGlobals();
});

async function renderSsh() {
    const screen = await renderScreen(
        <MachineAddForm layout="panel" initialPath="ssh" testID="form" onClose={() => {}} onStartSession={() => {}} />,
    );
    await waitForHomeGovernance(() => expect(
        screen.findAll((node) => node.props.testID === `${PANE}.ssh-sshHostInput` || node.props.testID === `${PANE}.facts`).length,
    ).toBeGreaterThan(0));
    return screen;
}

describe('Adding a Machine to a Home that needs a certificate', () => {
    it('on a device that keeps a certificate for the Home, says the new computer needs certificate files', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Gateway CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderSsh();

        await vi.waitFor(() => expect(screen.findByTestId(`${PANE}.certificateFiles`)).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('addFlows.certificateFilesNeeded'));
        expect(screen.getTextContent()).toContain('--client-certificate');
        const open = vi.fn();
        vi.stubGlobal('open', open);
        await screen.pressByTestIdAsync(`${PANE}.certificateFiles.guide`);
        await vi.waitFor(() => expect(open).toHaveBeenCalledWith(
            'https://docs.happier.dev/apps/cli#try-a-client-certificate-for-a-home-03-development', '_blank', 'noopener,noreferrer',
        ));
        await screen.unmount();
    });

    it('on the wide Add a machine page, says it beside the command another computer runs', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Gateway CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const { MachineAddFlowPage } = await import('./MachineAddFlowPage');
        const { useMachineAddFlow } = await import('./useMachineAddFlow');
        function Page() {
            const flow = useMachineAddFlow({ initialPath: 'anotherComputer', initialCreating: false });
            return <MachineAddFlowPage testID="page" flow={flow} purpose="machine" canCreate={false} startOnWay onUseMachine={() => {}} />;
        }
        const screen = await renderScreen(<Page />);

        await vi.waitFor(() => expect(screen.findByTestId('page.certificateFiles')).not.toBeNull());
        expect(screen.getTextContent()).toContain('--client-key');
        await screen.unmount();
    });

    it('says nothing about certificate files for a plain Home', async () => {
        const screen = await renderSsh();
        // Let the device's (empty) answer for the Home's origin arrive before checking.
        await flushHookEffects({ cycles: 5 });

        expect(screen.findByTestId(`${PANE}.certificateFiles`)).toBeNull();
        await screen.unmount();
    });
});
