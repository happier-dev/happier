import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSocketIoAckTimeoutError } from '@happier-dev/protocol/rpcErrors';

import { createMachineFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { storage } from '@/sync/domains/state/storageStore';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { removeServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { writeCachedMachineDoctorSnapshot } from './cache/machineDoctorSnapshotCache';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => key === 'systemStatus.sections.machinesOtherServer'
        ? `${key} ${params?.server}`
        : key,
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-updates', () => ({
    isEnabled: false,
    updateId: null,
    createdAt: null,
    channel: null,
    runtimeVersion: null,
    isEmbeddedLaunch: true,
    useUpdates: () => ({}),
}));

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
});

describe('SystemStatusView daemon attribution', () => {
    it.each([
        { name: 'timed-out read', error: createSocketIoAckTimeoutError(), detail: 'errors.connectionTimeout' },
        { name: 'absent snapshot', doctorSnapshot: null, detail: 'common.unavailable' },
        { name: 'invalid snapshot', doctorSnapshot: { capturedAt: '2026-12-29T22:43:39Z' }, detail: 'diagnosis.machine.invalidDoctorSnapshot' },
    ])('reports a $name accurately', async ({ error, doctorSnapshot, detail }) => {
        const server = upsertAndActivateServer({ serverUrl: 'https://doctor-relay.example.test' });
        const machine = createMachineFixture({ active: true, activeAt: Date.now() });
        storage.setState({ machineListByServerId: { [server.id]: [machine] } });
        const rpc = vi.spyOn(apiSocket, 'machineRPC');
        if (error) rpc.mockRejectedValue(error);
        else rpc.mockResolvedValue({
            daemonState: null,
            daemonLogs: [],
            runtime: { cwd: '', platform: 'win32', nodeVersion: 'v22.0.0' },
            doctorSnapshot,
        });

        try {
            const { SystemStatusView } = await import('./SystemStatusView');
            const screen = await renderScreen(<SystemStatusView />);
            const refresh = screen.findAllByProps({ title: 'systemStatus.actions.refreshMachineAttribution' })
                .find((row) => typeof row.props.onPress === 'function');
            await pressTestInstanceAsync(refresh);
            expect(rpc).toHaveBeenCalled();
            expect(screen.getTextContent()).toContain(detail);
        } finally {
            await act(async () => { removeServerProfile(server.id); });
        }
    });

    it('shows one machine group for a saved relay with a server identity', async () => {
        const serverUrl = 'https://identity-relay.example.com';
        const relayName = 'Identity relay';
        const server = upsertAndActivateServer({ serverUrl, name: relayName });
        const serverIdentityId = 'srv_identity_relay';
        setServerProfileIdentityForUrl(serverUrl, serverIdentityId);
        const machine = createMachineFixture({ active: false, activeAt: 0 });
        storage.setState({ machineListByServerId: { [serverIdentityId]: [machine] } });

        try {
            const { SystemStatusView } = await import('./SystemStatusView');
            const screen = await renderScreen(<SystemStatusView />);
            const content = screen.getTextContent();
            expect(content).toContain('systemStatus.sections.machinesActiveServer');
            expect(content).toContain('systemStatus.machine.offline');
            expect(content).not.toContain(`systemStatus.sections.machinesOtherServer ${relayName}`);
        } finally {
            await act(async () => { removeServerProfile(server.id); });
        }
    });

    it.each([
        ['root trailing slash', 'https://relay.example.com/', 'https://relay.example.com', 'account-1', false],
        ['default port and host casing', 'https://RELAY.example.com:443/', 'https://relay.example.com', 'account-1', false],
        ['path trailing slash', 'https://relay.example.com/relay/', 'https://relay.example.com/relay', 'account-1', false],
        ['loopback spelling', 'http://localhost:3005/relay', 'http://127.0.0.1:3005/relay/', 'account-1', false],
        ['different host', 'https://relay.example.com/', 'https://other.example.com', 'account-1', true],
        ['different path', 'https://relay.example.com/one', 'https://relay.example.com/two', 'account-1', true],
        ['different scheme', 'https://relay.example.com/', 'http://relay.example.com', 'account-1', true],
        ['different port', 'https://relay.example.com/', 'https://relay.example.com:8443', 'account-1', true],
        ['different account', 'https://relay.example.com/', 'https://relay.example.com', 'account-2', true],
        ['invalid URL', 'https://relay.example.com/', 'https://[invalid', 'account-1', true],
        ['invalid URL with different account', 'https://relay.example.com/', 'https://[invalid', 'account-2', true],
    ])('%s', async (_name, activeUrl, daemonUrl, daemonAccountId, mismatch) => {
        const server = upsertAndActivateServer({ serverUrl: activeUrl });
        // Keep the cached-attribution path real without issuing a machine RPC on mount.
        const machine = createMachineFixture({ active: false, activeAt: 0 });
        storage.setState({
            isDataReady: true,
            profile: { ...storage.getState().profile, id: 'account-1' },
            machines: { [machine.id]: machine },
            machineListByServerId: { [server.id]: [machine] },
            machineListStatusByServerId: { [server.id]: 'idle' },
        });
        writeCachedMachineDoctorSnapshot({
            serverId: server.id,
            machineId: machine.id,
            cachedAt: Date.now(),
            snapshot: {
                capturedAt: new Date().toISOString(),
                server: { activeServerId: server.id, serverUrl: daemonUrl, publicServerUrl: daemonUrl, webappUrl: daemonUrl },
                accountId: daemonAccountId,
                settings: { activeServerId: server.id, servers: [], knownAccountIds: [daemonAccountId] },
            },
        });

        const { SystemStatusView } = await import('./SystemStatusView');
        const screen = await renderScreen(<SystemStatusView />);
        const content = screen.getTextContent();
        expect(content).toContain('systemStatus.machine.daemonAttribution');
        expect(content.includes('systemStatus.mismatch')).toBe(mismatch);
    });
});
