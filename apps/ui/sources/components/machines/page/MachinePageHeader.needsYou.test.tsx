import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { getStorage } from '@/sync/domains/state/storageStore';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

// Modal presentation is the platform boundary.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const { ModalProvider } = await import('@/modal');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { MachinePageHeader } = await import('./MachinePageHeader');
const { MachinePagePresenceProvider } = await import('./machinePagePresence');
const { MachineWorkingCountsProvider } = await import('@/components/machines/work/machineWorkingCounts');

afterEach(() => standardCleanup());

const calm = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } };
const pressure = { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: 1, metric: 'memory', kind: 'memory_pressure', pressure: 'critical', swapping: false }] };

async function renderPressedHeader(tab?: 'overview' | 'security', attention: object = pressure) {
    const serverUrl = 'https://needs-you.test';
    const serverIdentityId = 'srv_needs_you';
    const shell = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'owner',
        machineId: 'pressed', actionId: 'machines.terminal.list', tokenEpoch: 0, requesterInvocation: 'credentials',
        execute: () => ({ ok: true, terminals: [], machineShell: { ok: true, cwd: '/home/qa' } }) });
    const machine = createHydratedPlainMachineFixture({ id: 'pressed', accountId: 'owner', machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1, isShared: false,
        installationMlDsa65PublicKey: shell.machine.installationMlDsa65PublicKey,
        metadata: { ...createMachineFixture({ id: 'pressed' }).metadata!, homeDir: '/home/qa' },
        daemonState: { resources: { ...calm, attention } } } });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine });
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl, serverIdentityId, accountId: 'owner', currentAccount: true }],
        route: async request => {
            if (request.path === '/v1/machines') return Response.json([row]);
            if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, id => id === machine.id ? row : null);
            if (request.path === `/v1/machines/${machine.id}`) return Response.json({ machine: row });
            return await shell.handle(request.url, { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body), signal: request.signal }) ?? undefined;
        },
    });
    const serverId = homes.homes.a!.id;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const store = getStorage();
    const previous = store.getState();
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    // The page reads the Home's stored row, which carries the presence Home answered.
    const stored = resolveServerScopedMachine(store.getState(), serverId, machine.id)!;
    const target = { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine: stored, online: true,
        machineName: 'Pressed', machineSentenceName: 'Pressed', isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    const screen = await renderScreen(<ModalProvider>
        <MachineWorkingCountsProvider>
            <MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
                <MachinePageHeader target={target} managedIdentity={null} renaming={false} onRename={() => {}} tab={tab} />
            </MachinePagePresenceProvider>
        </MachineWorkingCountsProvider>
    </ModalProvider>);
    const dispose = async () => {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    };
    return { screen, dispose, serverId };
}

it('offers the needs-you action and moves the available Shell into the Machine menu', async () => {
    const { screen, dispose } = await renderPressedHeader();
    try {
        await vi.waitFor(() => {
            const menu = screen.findAllByType(DropdownMenu).find((candidate) => candidate.props.testID === 'machine-detail-menu');
            expect(menu?.props.items).toContainEqual(expect.objectContaining({ id: 'open-terminal' }));
        });
        expect(screen.findByTestId('machine-detail-needs-you-action')).not.toBeNull();
        expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
    } finally {
        await dispose();
    }
});

it('says that a change waits for the administrator password, and leads to it', async () => {
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { t } = await import('@/text');
    const { screen, dispose, serverId } = await renderPressedHeader(undefined, calm.attention);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineAttention.machine.calmLead')));
        expect(screen.findByTestId('machine-detail-needs-you-action')).toBeNull();
        const running = { version: 1, operationId: 'install-tree', revision: 1, actionId: 'machines.setup.apply', state: 'running',
            scope: { accountId: 'owner', machineId: 'pressed' }, title: 'Install tree', createdAt: 100, startedAt: 100, cancellation: 'supported' } as const;
        await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...running,
            domainRef: { kind: 'machineSetup', serverId, machineId: 'pressed', setupTask: { id: 'task',
                taskKind: 'machine.setup.apply.v1', prompt: { kind: 'sudo.password', adminUsername: 'operator' } } } }] }));
        expect(screen.getTextContent()).toContain(t('machineAttention.machine.waitsForPassword'));
        expect(screen.getTextContent()).not.toContain(t('machineAttention.machine.calmLead'));
        expect(screen.findByTestId('machine-detail-needs-you-action')).not.toBeNull();
        await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...running, revision: 2 }] }));
        expect(screen.getTextContent()).toContain(t('machineAttention.machine.calmLead'));
        expect(screen.findByTestId('machine-detail-needs-you-action')).toBeNull();
    } finally {
        actionOperationStore.reset();
        await dispose();
    }
});

// Switching tabs changes only which action is filled: Start session and the needs-you action keep their places.
it('keeps the header actions in the Overview order on every tab', async () => {
    const order = async (tab: 'overview' | 'security') => {
        const { screen, dispose } = await renderPressedHeader(tab);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('machine-detail-needs-you-action'), screen.getTextContent()).not.toBeNull());
            const drawn = JSON.stringify(screen.tree.toJSON());
            return ['"machine-detail-start-session"', '"machine-detail-needs-you-action"'].map(id => drawn.indexOf(id));
        } finally {
            await dispose();
        }
    };
    for (const tab of ['overview', 'security'] as const) {
        const [start, needsYou] = await order(tab);
        expect(start, tab).toBeGreaterThanOrEqual(0);
        expect(needsYou, tab).toBeGreaterThan(start!);
    }
});
