import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { createConnectServiceOptionId } from '@/components/sessions/new/components/buildNewSessionConnectedServicesSelectionListModel';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { t } from '@/text';

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { Modal } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { useMachineAgent } = await import('@/agents/machineAgents/useMachineAgents');
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { AgentSetupForm } = await import('./AgentSetupForm');
const { MachineAgentSetupPane } = await import('./MachineAgentSetupPane');
const connections: Awaited<ReturnType<typeof restoreServerAccountForTest>>[] = [];
const before = storage.getState();
const installed: MachineAgentInventoryItem = {
    agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
    update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
    platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
};

afterEach(async () => { standardCleanup(); for (const connection of connections.splice(0).reverse()) await connection.dispose(); storage.setState(before, true); });

describe('Machine agent setup pane', () => {
    it('says the Agent is on the computer once the install finished, whatever it was opened with', async () => {
        await homes.reset();
        const home = await homes.addHome({ name: 'Home', serverUrl: 'https://agent-pane.test', accountId: 'pane-account', currentAccount: true });
        await setActiveServerId(home);
        connections.push(await restoreServerAccountForTest({ serverUrl: 'https://agent-pane.test',
            accountId: 'pane-account', configureSocket: configureConnectedServerSocketBoundary, request: homes.request }));
        const scope = { serverId: home, accountId: 'pane-account' };
        const machine = createMachineFixture({ id: 'pane-machine', active: false, activeAt: 1 });
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [home]: [machine] } });
        const binding = await renderHook(() => useServerCredentialAccountScopeBinding(home));
        await vi.waitFor(() => expect(binding.getCurrent().binding?.scope).toEqual(scope));
        const key = serverAccountScopedResourceKey(scope, 'machine-agents', machine.id);
        const publish = (item: MachineAgentInventoryItem) => act(async () => { machineAgentInventoryStore.publish(key, {
            status: 'ready', items: [item], lastCheckedAt: 1, connectedServicesByAgentId: {} }); });
        await publish({ ...installed, installed: false, version: null });
        const opened = await renderHook(() => useMachineAgent({ serverId: home, machineId: machine.id, agentId: 'codex' }));
        await vi.waitFor(() => expect(opened.getCurrent()).not.toBeNull());
        const openedWith = opened.getCurrent()!;
        await opened.unmount();
        const pane = await renderScreen(<MachineAgentSetupPane agent={openedWith} serverId={home} machineId={machine.id} machineName="Chosen" />);
        expect(pane.getTextContent()).toContain(t('machineAgents.notOnMachineYet', { machine: 'Chosen' }));

        await publish(installed);

        await vi.waitFor(() => expect(pane.getTextContent()).not.toContain(t('machineAgents.notOnMachineYet', { machine: 'Chosen' })));
        await pane.unmount();
        await binding.unmount();
    });
});

describe('Machine agent Connect handoff', () => {
    it.each(['connect', 'connect after focusing another Home', 'refused native sign-in selection'] as const)('%s on the originating Home and Machine', async (path) => {
        await homes.reset();
        const original = await homes.addHome({ name: 'Original', serverUrl: 'https://agent-connect-original.test', accountId: 'original-account', currentAccount: true });
        const other = await homes.addHome({ name: 'Other', serverUrl: 'https://agent-connect-other.test', accountId: 'other-account' });
        await setActiveServerId(original);
        connections.push(await restoreServerAccountForTest({ serverUrl: 'https://agent-connect-original.test',
            accountId: 'original-account', configureSocket: configureConnectedServerSocketBoundary,
            additionalRequestOrigins: ['https://agent-connect-other.test'], request: homes.request }));
        if (path === 'refused native sign-in selection') {
            await homes.setActionPolicy(original, 'connectedServices.accounts.purposeDefault.set', 'ui', 'off');
        }
        const scope = { serverId: original, accountId: 'original-account' };
        const machine = createHydratedPlainMachineFixture({ id: 'chosen-machine', accountId: 'original-account', machine: { active: false, activeAt: 1 } });
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [original]: [machine] } });
        const binding = await renderHook(() => useServerCredentialAccountScopeBinding(original));
        await vi.waitFor(() => expect(binding.getCurrent().binding?.scope).toEqual(scope));
        const screen = await renderScreen(<AgentSetupForm serverId={original} machineId={machine.id}
            machineName="Chosen" agentId="codex" layout="full" testID="agent-connect" />);
        const serviceId = path === 'refused native sign-in selection'
            ? buildQualifiedPluginContributionKey(BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID['openai-codex'].service)
            : 'openai-codex';
        await act(async () => { machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machine.id), {
            status: 'ready', items: [installed], lastCheckedAt: 1,
            connectedServicesByAgentId: { codex: [{ serviceId, title: 'ChatGPT', connected: false, healthy: false, profileLabel: null }] },
        }); });
        if (path === 'refused native sign-in selection') {
            await vi.waitFor(() => expect(screen.findByTestId('agent-connect.openTerminal'), screen.getTextContent()).not.toBeNull());
            vi.mocked(Modal.alert).mockClear();
            vi.mocked(Modal.show).mockClear();
            try {
                await screen.pressByTestIdAsync('agent-connect.openTerminal');
                await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(t('common.error'),
                    t('actionConfirmations.turnedOffUnnamedMessage'), expect.any(Array)));
                expect(Modal.show).not.toHaveBeenCalled();
            } finally {
                await screen.unmount();
                await binding.unmount();
            }
            return;
        }
        const connectChoiceId = `agent-connect.way.${createConnectServiceOptionId('openai-codex')}`;
        await vi.waitFor(() => expect(screen.findByTestId(connectChoiceId), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync(connectChoiceId);
        // A retained form keeps its own operand while navigation focuses a different Home.
        if (path === 'connect after focusing another Home') await act(async () => {
            await setActiveServerId(other);
            connections.push(await restoreServerAccountForTest({ serverUrl: 'https://agent-connect-other.test',
                accountId: 'other-account', configureSocket: configureConnectedServerSocketBoundary,
                additionalRequestOrigins: ['https://agent-connect-original.test'], request: homes.request }));
        });
        vi.mocked(Modal.show).mockClear();
        await screen.pressByTestIdAsync('agent-connect.connectService');
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ request: expect.objectContaining({
            scope,
            initialMachineTarget: { serverIdentityId: original, machineId: machine.id },
            service: BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID['openai-codex'].service,
        }) }) }));
        const modal = vi.mocked(Modal.show).mock.calls.at(-1)![0];
        if (!modal.component) throw new Error('Expected the connected account sheet');
        const sheet = await renderScreen(React.createElement(modal.component,
            { ...modal.props, onClose: () => modal.onRequestClose?.() }));
        // The dialog shows its spinner until the lazily loaded sheet body arrives (ConnectedServiceSetupModal's retryableLazy);
        // the body then decides account or unavailable synchronously from the operand.
        if (path === 'connect after focusing another Home') {
            await vi.waitFor(() => expect(sheet.findHostByTestId('connect-sheet:unavailable'), sheet.getTextContent()).not.toBeNull());
            expect(sheet.root.findAll(node => node.props.diagnosticCode === 'account_scope_mismatch')).not.toHaveLength(0);
        } else {
            await vi.waitFor(() => expect(sheet.findHostByTestId('connect-sheet:account'), sheet.getTextContent()).not.toBeNull());
        }
        modal.onRequestClose?.();
        await sheet.unmount();
        await screen.unmount();
        await binding.unmount();
    });
});
