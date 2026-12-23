import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

import { ActionOperationDetailModal } from './ActionOperationDetailModal';
import { ActionOperationRows } from './ActionOperationLedger';
import { ProjectCommandOutputPage } from './ProjectCommandOutputPage';
import { ProjectCommandOutputPane } from './ProjectCommandOutputPane';

const initialState = storage.getState();
let homeId = '';
let homeId2 = '';

beforeEach(async () => {
    storage.setState(initialState, true);
    actionOperationStore.reset();
    homeId = (await upsertServerProfile({ serverUrl: 'https://ops-scope.example.test', name: 'Ops Home' })).id;
    homeId2 = (await upsertServerProfile({ serverUrl: 'https://ops-scope-2.example.test', name: 'Ops Home Two' })).id;
});

afterEach(async () => {
    await standardCleanup();
    actionOperationStore.reset();
    storage.setState(initialState, true);
    if (homeId) {
        await removeServerProfile(homeId);
        homeId = '';
    }
    if (homeId2) {
        await removeServerProfile(homeId2);
        homeId2 = '';
    }
});

function createNamedMachine(id: string, displayName: string) {
    return createMachineFixture({
        id,
        activeAt: 100,
        seq: 1,
        metadataVersion: 1,
        metadata: {
            ...createMachineFixture().metadata!,
            displayName,
        },
    });
}

async function publishMachineHeartbeats(
    serverId: string,
    baseMachine: ReturnType<typeof createMachineFixture>,
    count: number,
    startSeq = 1,
) {
    for (let step = 1; step <= count; step += 1) {
        await act(async () => {
            storage.getState().applyMachines([{
                ...baseMachine,
                seq: startSeq + step,
                activeAt: 100 + (startSeq + step) * 1_000,
                updatedAt: 100 + (startSeq + step) * 1_000,
                daemonStateVersion: startSeq + step,
                daemonState: { contributionRegistryProjectionRevision: startSeq + step },
            }], false, { sourceServerId: serverId });
        });
    }
}

describe('action operations machine presence cost contracts', () => {
    it('keeps ActionOperationRows at 0 commits on machine heartbeats while preserving rename, Home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
        });

        const operation1: ActionOperationProjection = {
            serverId: homeId,
            snapshot: ActionOperationSnapshotV1Schema.parse({
                version: 1,
                operationId: 'op-ledger-1',
                revision: 1,
                actionId: 'projects.script.run',
                state: 'running',
                scope: { accountId: 'account-1', machineId: 'm1' },
                title: 'Run tests',
                createdAt: 1,
                startedAt: 1,
                cancellation: 'supported',
            }),
            observation: 'available',
            isUnavailableProjection: false,
        };
        const operation2: ActionOperationProjection = {
            serverId: homeId2,
            snapshot: ActionOperationSnapshotV1Schema.parse({
                version: 1,
                operationId: 'op-ledger-2',
                revision: 1,
                actionId: 'projects.script.run',
                state: 'running',
                scope: { accountId: 'account-2', machineId: 'm2' },
                title: 'Run build',
                createdAt: 2,
                startedAt: 2,
                cancellation: 'supported',
            }),
            observation: 'available',
            isUnavailableProjection: false,
        };

        let commits = 0;
        const renderRows = (operation: ActionOperationProjection) => (
            <React.Profiler id="action-operation-rows" onRender={() => { commits += 1; }}>
                <ActionOperationRows operations={[operation]} onOpenOperation={() => undefined} />
            </React.Profiler>
        );

        const screen = await renderScreen(renderRows(operation1));
        try {
            expect(screen.getTextContent()).toContain('Studio Mac');

            // 1. Unrelated store mutation -> 0 commits across 12 machine heartbeats.
            commits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12, 1);
            expect(commits).toBe(0);

            // 2. Changed-row positive update -> machine rename updates the rendered row immediately.
            const renamedMachine1 = {
                ...machine1,
                seq: 30,
                activeAt: 30_000,
                metadataVersion: 2,
                metadata: { ...machine1.metadata!, displayName: 'Renamed Mac' },
            };
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([renamedMachine1], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Mac');

            // 3. Scope / Home switch control -> switch row to homeId2/m2 with zero stale text and 0 commits on churn.
            await screen.update(renderRows(operation2));
            expect(screen.getTextContent()).toContain('Build Box');
            expect(screen.getTextContent()).not.toContain('Renamed Mac');

            commits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, renamedMachine1, 6, 40);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 drops its label; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).not.toContain('Build Box');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: { ...machine2.metadata!, displayName: 'Recovered Build Box' },
            };
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Recovered Build Box');

            commits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps ActionOperationDetailModal at 0 commits on machine heartbeats while preserving rename, Home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        const snapshot1 = ActionOperationSnapshotV1Schema.parse({
            version: 1,
            operationId: 'op-detail-1',
            revision: 1,
            actionId: 'projects.script.run',
            state: 'succeeded',
            scope: { accountId: 'account-1', machineId: 'm1' },
            title: 'Run tests',
            createdAt: 1_000,
            startedAt: 1_100,
            settledAt: 2_000,
            cancellation: 'supported',
        });
        const snapshot2 = ActionOperationSnapshotV1Schema.parse({
            version: 1,
            operationId: 'op-detail-2',
            revision: 1,
            actionId: 'projects.script.run',
            state: 'succeeded',
            scope: { accountId: 'account-2', machineId: 'm2' },
            title: 'Run build',
            createdAt: 2_000,
            startedAt: 2_100,
            settledAt: 3_000,
            cancellation: 'supported',
        });

        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
            actionOperationStore.mergeSnapshots({ serverId: homeId, snapshots: [snapshot1], snapshotComplete: true });
            actionOperationStore.mergeSnapshots({ serverId: homeId2, snapshots: [snapshot2], snapshotComplete: true });
            actionOperationStore.setMachineObservation({ serverId: homeId, accountId: 'account-1', machineId: 'm1' }, 'available');
            actionOperationStore.setMachineObservation({ serverId: homeId2, accountId: 'account-2', machineId: 'm2' }, 'available');
        });

        let commits = 0;
        const renderModal = (serverId: string, operationId: string) => (
            <React.Profiler id="action-operation-detail-modal" onRender={() => { commits += 1; }}>
                <ActionOperationDetailModal serverId={serverId} operationId={operationId} onClose={() => undefined} />
            </React.Profiler>
        );

        const screen = await renderScreen(renderModal(homeId, snapshot1.operationId));
        try {
            expect(screen.getTextContent()).toContain('Studio Mac');

            // 1. Unrelated store mutation -> 0 commits across 12 machine heartbeats.
            commits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12, 1);
            expect(commits).toBe(0);

            // 2. Changed-row positive update -> machine rename updates the modal immediately.
            const renamedMachine1 = {
                ...machine1,
                seq: 30,
                activeAt: 30_000,
                metadataVersion: 2,
                metadata: { ...machine1.metadata!, displayName: 'Renamed Mac' },
            };
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([renamedMachine1], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Mac');

            // 3. Scope / Home switch control -> switch modal to homeId2/m2 with zero stale text and 0 commits on churn.
            await screen.update(renderModal(homeId2, snapshot2.operationId));
            expect(screen.getTextContent()).toContain('Build Box');
            expect(screen.getTextContent()).not.toContain('Renamed Mac');

            commits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, renamedMachine1, 6, 40);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 falls back to machine id; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).not.toContain('Build Box');
            expect(screen.getTextContent()).toContain('m2');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: { ...machine2.metadata!, displayName: 'Recovered Build Box' },
            };
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Recovered Build Box');

            commits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps ProjectCommandOutputPane and ProjectCommandOutputPage at 0 commits on machine heartbeats while preserving rename, Home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        const snapshot1 = ActionOperationSnapshotV1Schema.parse({
            version: 1,
            operationId: 'op-cmd-1',
            revision: 1,
            actionId: 'projects.script.run',
            state: 'running',
            scope: { accountId: 'account-1', machineId: 'm1' },
            title: 'Test',
            createdAt: 1,
            startedAt: 1,
            cancellation: 'supported',
            domainRef: {
                kind: 'projectCommand',
                purpose: 'script',
                serverId: homeId,
                machineId: 'm1',
                workspaceRefId: 'ws-1',
                cwd: '/repo',
            },
        });
        const snapshot2 = ActionOperationSnapshotV1Schema.parse({
            version: 1,
            operationId: 'op-cmd-2',
            revision: 1,
            actionId: 'projects.script.run',
            state: 'running',
            scope: { accountId: 'account-2', machineId: 'm2' },
            title: 'Build',
            createdAt: 2,
            startedAt: 2,
            cancellation: 'supported',
            domainRef: {
                kind: 'projectCommand',
                purpose: 'script',
                serverId: homeId2,
                machineId: 'm2',
                workspaceRefId: 'ws-2',
                cwd: '/other-repo',
            },
        });
        const operation1: ActionOperationProjection = {
            serverId: homeId,
            snapshot: snapshot1,
            observation: 'available',
            isUnavailableProjection: false,
        };
        const operation2: ActionOperationProjection = {
            serverId: homeId2,
            snapshot: snapshot2,
            observation: 'available',
            isUnavailableProjection: false,
        };

        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
            actionOperationStore.mergeSnapshots({ serverId: homeId, snapshots: [snapshot1], snapshotComplete: true });
            actionOperationStore.mergeSnapshots({ serverId: homeId2, snapshots: [snapshot2], snapshotComplete: true });
            actionOperationStore.setMachineObservation({ serverId: homeId, accountId: 'account-1', machineId: 'm1' }, 'available');
            actionOperationStore.setMachineObservation({ serverId: homeId2, accountId: 'account-2', machineId: 'm2' }, 'available');
        });

        let paneCommits = 0;
        let pageCommits = 0;
        const renderOutput = (operation: ActionOperationProjection, serverId: string, operationId: string, name: string) => (
            <>
                <React.Profiler id="command-output-pane" onRender={() => { paneCommits += 1; }}>
                    <ProjectCommandOutputPane operation={operation} title={name} />
                </React.Profiler>
                <React.Profiler id="command-output-page" onRender={() => { pageCommits += 1; }}>
                    <ProjectCommandOutputPage
                        serverId={serverId}
                        operationId={operationId}
                        name={name}
                        command={null}
                        onClose={() => undefined}
                    />
                </React.Profiler>
            </>
        );

        const screen = await renderScreen(renderOutput(operation1, homeId, snapshot1.operationId, 'Test'));
        try {
            expect(screen.getTextContent()).toContain('Studio Mac');

            // 1. Unrelated store mutation -> 0 commits across 12 machine heartbeats.
            paneCommits = 0;
            pageCommits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12, 1);
            expect(paneCommits).toBe(0);
            expect(pageCommits).toBe(0);

            // 2. Changed-row positive update -> machine rename updates both surfaces immediately.
            const renamedMachine1 = {
                ...machine1,
                seq: 30,
                activeAt: 30_000,
                metadataVersion: 2,
                metadata: { ...machine1.metadata!, displayName: 'Renamed Mac' },
            };
            paneCommits = 0;
            pageCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([renamedMachine1], false, { sourceServerId: homeId });
            });
            expect(paneCommits).toBeGreaterThan(0);
            expect(pageCommits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Mac');

            // 3. Scope / Home switch control -> switch both surfaces to homeId2/m2 with zero stale text and 0 commits on churn.
            await screen.update(renderOutput(operation2, homeId2, snapshot2.operationId, 'Build'));
            expect(screen.getTextContent()).toContain('Build Box');
            expect(screen.getTextContent()).not.toContain('Renamed Mac');

            paneCommits = 0;
            pageCommits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, renamedMachine1, 6, 40);
            expect(paneCommits).toBe(0);
            expect(pageCommits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 falls back to machine id; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).not.toContain('Build Box');
            expect(screen.getTextContent()).toContain('m2');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: { ...machine2.metadata!, displayName: 'Recovered Build Box' },
            };
            paneCommits = 0;
            pageCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(paneCommits).toBeGreaterThan(0);
            expect(pageCommits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Recovered Build Box');

            paneCommits = 0;
            pageCommits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(paneCommits).toBe(0);
            expect(pageCommits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
