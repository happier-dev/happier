import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { SSH_TUNNEL_SYSTEM_TASK_KINDS, type SshTunnelSnapshot } from '@happier-dev/protocol/ssh/tunnels';
import type { SystemTaskJsonValue, SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import type { SystemTasksBridge, SystemTaskBridgeListenerSet } from '@/components/systemTasks/types';
import { createExpoRouterMock, createModalModuleMock, createPlainAccountEncryptionCurrentnessFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const modal = createModalModuleMock();
vi.doMock('@/modal', () => modal.module);
vi.doMock('expo-router', () => createExpoRouterMock({ pathname: '/settings/remote-hosts' }).module);
vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'tauri');

const started = new Map<string, SystemTaskSpec>();
const listeners = new Map<string, SystemTaskBridgeListenerSet>();
const canceled: string[] = [];
let refuseStop = false;
let daemonUnavailable = false;
let tunnels: readonly SshTunnelSnapshot[] = [];

function finish(taskId: string, outcome: { ok: true; data?: SystemTaskJsonValue } | { ok: false; error: { code: string; message: string } }) {
    const listener = listeners.get(taskId);
    if (!listener) throw new Error('Desktop result listener missing');
    listener.onResult({ protocolVersion: 1, taskId, ...outcome });
}

const bridge: SystemTasksBridge = {
    async start(spec) {
        if (spec.kind === SSH_TUNNEL_SYSTEM_TASK_KINDS.stop && refuseStop) throw new Error('Local helper could not start');
        const id = `task-${started.size + 1}`;
        started.set(id, spec);
        return id;
    },
    async subscribe(taskId, listener) {
        listeners.set(taskId, listener);
        const kind = started.get(taskId)?.kind;
        if (kind === SSH_TUNNEL_SYSTEM_TASK_KINDS.list) {
            // The desktop task answers in JSON.
            const carried: SystemTaskJsonValue = JSON.parse(JSON.stringify(tunnels));
            finish(taskId, daemonUnavailable
                ? { ok: false, error: { code: 'ssh_tunnel_control_failed', message: 'No daemon running, no state file found' } }
                : { ok: true, data: { ok: true, tunnels: carried } });
        }
        return () => { listeners.delete(taskId); };
    },
    async cancel(taskId) { canceled.push(taskId); },
    async respond() {},
};
// The desktop process is the only task boundary replaced. The runner, Actions and cards are real.
vi.doMock('@/components/systemTasks/createTauriSystemTaskBridge', () => ({ createTauriSystemTaskBridge: () => bridge }));

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { applyRemoteHostCatalogSnapshot, getRemoteHostCatalogSnapshot, resetRemoteHostCatalogSnapshotsForTests } = await import('@/sync/store/settings/remoteHostCatalogSnapshot');
const { resetRemoteHostCatalogEngineForTests } = await import('@/sync/engine/settings/remoteHostCatalogEngine');
const { getDefaultSystemTaskRunner } = await import('@/components/systemTasks');
const { t } = await import('@/text');
const { RemoteHostsCollectionProvider, useRemoteHostsCollectionController } = await import('./remoteHostsCollectionController');
const { RemoteHostsActiveTask, RemoteHostsAccessPage } = await import('./RemoteHostsCollection');
const { RemoteHostPage } = await import('./RemoteHostPage');
const { REMOTE_HOST_MAINTENANCE_ACTION_IDS } = await import('@/sync/ops/remoteHosts/remoteHostOperations');

const host = { id: 'desktop-host', name: 'Desktop host', createdAt: 1, updatedAt: 2, lastUsedAt: null,
    ssh: { target: 'dev@host.example', authMode: 'agent' as const } };
const secondHost = { ...host, id: 'second-desktop-host', name: 'Second host', ssh: { ...host.ssh, target: 'dev@second.example' } };

async function prepareHome() {
    // Unique process task IDs model the actual bridge across tests sharing its runner.
    const serverId = await home.addHome({ name: 'Desktop Home', serverUrl: 'https://remote-host-desktop.test', accountId: 'account' });
    const scope = { serverId, accountId: 'account' };
    const settings = { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
        [REMOTE_HOST_MAINTENANCE_ACTION_IDS.testConnection]: ['ui'],
        'remote_hosts.tunnel.list': ['ui'],
        'remote_hosts.tunnel.stop': ['ui'],
        'remote_hosts.trusted_keys.list': ['ui'],
    } } };
    storage.setState({ profileScope: scope, settingsScope: scope, settings: settingsParse(settings) });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
    applyRemoteHostCatalogSnapshot(scope, { status: 'ready', revision: 4, hosts: [host, secondHost], diagnostics: [] }, true);
    home.answer(serverId, '/v2/account/settings', { body: { version: 4, content: { t: 'plain', v: settings } } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }) });
    home.answer(serverId, '/v2/account/settings/history', { body: { snapshots: [] } });
    home.answer(serverId, '/v1/account/entity-rows/profiles/transfer', { body: { status: 'absent' } });
    home.answer(serverId, '/v1/account/entity-rows/remote-hosts', { body: { status: 'present', revision: 4,
        content: { t: 'plain', v: { v: 1, hosts: [host, secondHost] } } } });
    return scope;
}

afterEach(async () => {
    await standardCleanup();
    resetRemoteHostCatalogSnapshotsForTests();
    resetRemoteHostCatalogEngineForTests();
    publishAppliedActiveServerRuntimeAvailability(false);
    await home.reset();
    modal.spies.alert.mockClear();
    modal.spies.prompt.mockReset();
    canceled.length = 0;
    refuseStop = false;
    daemonUnavailable = false;
    tunnels = [];
});

function TaskPages({ page }: Readonly<{ page: 'host' | 'second-host' | 'access' }>) {
    const controller = useRemoteHostsCollectionController({ availability: 'available', runner: getDefaultSystemTaskRunner(),
        secretMaterialAllowed: false, remoteSshMachineSetupAllowed: false, nativeSshTransportAllowed: false, supportsWholeRowPress: false });
    return <RemoteHostsCollectionProvider value={controller}>
        <RemoteHostsActiveTask />
        {page === 'access' ? <RemoteHostsAccessPage /> : <RemoteHostPage hostId={page === 'host' ? host.id : secondHost.id} />}
    </RemoteHostsCollectionProvider>;
}

function latestTaskId(kind: string) {
    return [...started].filter(([, spec]) => spec.kind === kind).at(-1)?.[0];
}

it('keeps the first maintenance task visible and cancelable after a second host task finishes', async () => {
    const scope = await prepareHome();
    const screen = await renderScreen(<TaskPages page="host" />);
    await vi.waitFor(() => expect(getRemoteHostCatalogSnapshot(scope)?.stale).toBe(false));
    await screen.pressByTestIdAsync('settings.remoteHosts.hostAction.testConnection');
    await vi.waitFor(() => expect(screen.findByTestId('system-task-progress-cancel')).toBeTruthy());
    const first = [...listeners.keys()].find(id => started.get(id)?.kind === 'remote.ssh.manageHost.v1');
    expect(first).toBeDefined();
    await screen.update(<TaskPages page="second-host" />);
    await screen.pressByTestIdAsync('settings.remoteHosts.hostAction.testConnection');
    await vi.waitFor(() => expect([...listeners.keys()].filter(id => started.get(id)?.kind === 'remote.ssh.manageHost.v1')).toHaveLength(2));
    const second = [...listeners.keys()].find(id => id !== first && started.get(id)?.kind === 'remote.ssh.manageHost.v1');
    if (!first || !second) throw new Error('Expected both process receipts');
    const cardText = screen.findAllByTestId('system-task-progress-card').map(card => screen.getTextContent(card));
    expect.soft(cardText).toEqual(expect.arrayContaining([
        expect.stringContaining(`${t('settings.remoteHostsTestConnectionTitle')} · ${host.name}`),
        expect.stringContaining(`${t('settings.remoteHostsTestConnectionTitle')} · ${secondHost.name}`),
    ]));
    modal.spies.prompt.mockResolvedValueOnce('test-only-answer');
    await act(async () => listeners.get(first)?.onEvent({
        protocolVersion: 1, taskId: first, type: 'prompt', tsMs: 1,
        message: t('settings.remoteHostsPasswordRequiredTitle'),
        data: { kind: 'ssh.password', promptId: 'password-1' },
    }));
    expect.soft(modal.spies.prompt).toHaveBeenCalledWith(
        `${t('settings.remoteHostsPasswordRequiredTitle')} · ${host.name}`, undefined,
        expect.objectContaining({ inputType: 'secure-text' }),
    );
    await act(async () => finish(second, { ok: true }));
    expect(modal.spies.alert).toHaveBeenCalledExactlyOnceWith(t('common.success'), t('settings.remoteHostsConnectionSucceeded'));
    await screen.pressByTestIdAsync('system-task-progress-cancel');
    expect(canceled).toEqual([first]);
    await act(async () => finish(first, { ok: false, error: { code: 'canceled', message: 'Canceled.' } }));
    expect(modal.spies.alert).toHaveBeenCalledTimes(2);
    expect(modal.spies.alert).toHaveBeenLastCalledWith(t('common.error'), 'Canceled.');
});

it('opens a host without an error card when the background tunnel list finds no daemon', async () => {
    await prepareHome();
    daemonUnavailable = true;
    const previousList = latestTaskId(SSH_TUNNEL_SYSTEM_TASK_KINDS.list);
    const screen = await renderScreen(<TaskPages page="host" />);
    await vi.waitFor(() => {
        const id = latestTaskId(SSH_TUNNEL_SYSTEM_TASK_KINDS.list);
        expect(id).toBeDefined();
        expect(id).not.toBe(previousList);
        expect(getDefaultSystemTaskRunner().getSnapshot(id!)?.result).toMatchObject({
            ok: false, error: { code: 'ssh_tunnel_control_failed' },
        });
    });
    expect(screen.findByTestId('settings.remoteHosts.tunnel.error')).toBeFalsy();
});

it.each([
    { firstPage: 'host', secondPage: 'access' },
    { firstPage: 'access', secondPage: 'host' },
] as const)('shows desktop stop failures from $firstPage and allows retry on $secondPage', async ({ firstPage, secondPage }) => {
    await prepareHome();
    tunnels = [{ tunnelKey: 'desktop-tunnel', httpBaseUrl: 'http://127.0.0.1:49152', wsBaseUrl: 'ws://127.0.0.1:49152',
        localPort: 49152, remoteHost: '127.0.0.1', remotePort: 3005, purpose: 'remote-host-access',
        remoteHostId: host.id, status: 'available', leaseCount: 1, createdAt: '2026-05-06T10:00:00.000Z',
        lastProbeAt: '2026-05-06T10:01:00.000Z' }];
    const screen = await renderScreen(<TaskPages page={firstPage} />);
    const stopButton = `settings.remoteHosts.sshTunnel.stop.${host.id}`;
    const errorCard = 'settings.remoteHosts.tunnel.error';
    await vi.waitFor(() => expect(screen.findByTestId(stopButton)).toBeTruthy());
    refuseStop = true;
    await screen.pressByTestIdAsync(stopButton);
    await vi.waitFor(() => expect(screen.findByTestId(errorCard)).toBeTruthy());
    expect.soft(screen.getTextContent(screen.findByTestId(errorCard)!)).toContain(t('settings.systemTaskStartFailed'));
    await screen.update(<TaskPages page={secondPage} />);
    expect(screen.findByTestId(errorCard)).toBeTruthy();
    refuseStop = false;
    await screen.pressByTestIdAsync(stopButton);
    const failed = await vi.waitFor(() => {
        const id = latestTaskId(SSH_TUNNEL_SYSTEM_TASK_KINDS.stop);
        if (!id || !listeners.has(id)) throw new Error('Expected a stop receipt');
        return id;
    });
    await act(async () => finish(failed, { ok: false, error: { code: 'ssh_tunnel_unavailable', message: 'ssh_tunnel_unavailable' } }));
    const failureText = screen.getTextContent(screen.findByTestId(errorCard)!);
    expect.soft(failureText).toContain(t('errors.operationFailed'));
    expect.soft(failureText).not.toContain('ssh_tunnel_unavailable');
    await screen.pressByTestIdAsync(stopButton);
    const succeeding = await vi.waitFor(() => {
        const id = latestTaskId(SSH_TUNNEL_SYSTEM_TASK_KINDS.stop);
        if (!id || id === failed || !listeners.has(id)) throw new Error('Expected a new stop receipt');
        return id;
    });
    tunnels = [];
    await act(async () => finish(succeeding, { ok: true }));
    await vi.waitFor(() => expect(screen.findByTestId(stopButton)).toBeFalsy());
    expect(screen.findByTestId(errorCard)).toBeFalsy();
});
