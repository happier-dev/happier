import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { WorkspaceSyncRelationshipSummary } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({ execute, ready: true, isCurrent: () => true, resolution: { kind: 'bound' }, getSignal: () => undefined }),
}));

const home = createHomeGovernanceHarness();
const HOME = 'srv_workspace_sync_offline';
installHomeGovernanceBoundaries(home);

const { storage } = await import('@/sync/domains/state/storageStore');
const { t } = await import('@/text');
const { WorkspaceSyncRelationshipRow } = await import('./WorkspaceSyncRelationshipList');

const initialStorage = storage.getState();

function endpoint(side: 'alpha' | 'beta', machineName: string): WorkspaceSyncRelationshipSummary['alpha'] {
    return {
        workspaceRefId: `workspace-${side}`,
        workspaceRef: { id: `workspace-${side}`, serverId: HOME, machineId: `machine-${side}`, rootPath: `/${side}`, label: side, createdAtMs: 1 },
        label: side,
        name: side,
        machineName,
    };
}

function failedLink(errorCode: string): WorkspaceSyncRelationshipSummary {
    return {
        relationshipId: 'relationship-1',
        relationship: {
            v: 1, relationshipId: 'relationship-1', controllerMachineId: 'machine-alpha',
            alphaWorkspaceRefId: 'workspace-alpha', betaWorkspaceRefId: 'workspace-beta', mode: 'keep_both_in_sync',
            contentPolicy: { v: 1, selection: 'git_worktree', extraIgnorePatterns: [], extraIncludePatterns: [], policyDigest: 'sha256:test' },
            enabled: true, createdAtMs: 1, updatedAtMs: 2,
        },
        alpha: endpoint('alpha', 'Alpha Mac'),
        beta: endpoint('beta', 'Beta workstation'),
        status: {
            relationshipId: 'relationship-1', controllerMachineId: 'machine-alpha', state: 'error', errorCode,
            alphaPath: '/alpha', betaPath: '/beta', mode: 'keep_both_in_sync',
            endpointStates: { alpha: null, beta: null }, conflictCount: 0, lastCycleObservedAtMs: 4,
        },
    };
}

describe('WorkspaceSyncRelationshipRow with an offline computer', () => {
    beforeEach(async () => {
        await home.reset();
        storage.setState(initialStorage, true);
        await home.addHome({ name: 'Sync Home', serverUrl: 'https://workspace-sync-offline.example.test', serverIdentityId: HOME, accountId: 'account-a' });
        await publishMachineInventoryForTest({ serverId: HOME, accountId: 'account-a' }, [
            createMachineFixture({ id: 'machine-alpha', active: true, activeAt: Date.now() }),
            createMachineFixture({ id: 'machine-beta', active: false, activeAt: 1 }),
        ]);
    });
    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorage, true);
        await home.reset();
    });

    it('names the offline computer and offers no retry', async () => {
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={failedLink('engine_error')} />);
        expect(screen.getTextContent()).toContain(t('sessionAgentActivity.roster.machineOffline', { machine: 'Beta workstation' }));
        expect(screen.findByTestId('workspace-sync-relationship-relationship-1-status-retry')).toBeNull();
    });

    it('names the offline computer when Sync now is refused', async () => {
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined as never);
        try {
            execute.mockResolvedValueOnce({ ok: false, errorCode: 'target_unavailable', error: 'machine_unavailable', effectAttempted: false,
                details: { reason: 'machine_offline' },
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null } });
            const link = failedLink('engine_error');
            const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={{ ...link,
                relationship: { ...link.relationship, controllerMachineId: 'machine-beta' } }} />);
            const menu = screen.findAll((node) => typeof node.props.onSelect === 'function' && Array.isArray(node.props.items))[0];
            await act(async () => { menu?.props.onSelect('sync'); });
            await vi.waitFor(() => expect(alert.mock.lastCall?.[1])
                .toBe(t('sessionAgentActivity.roster.machineOffline', { machine: 'Beta workstation' })));
        } finally {
            alert.mockRestore();
        }
    });

    it('keeps a cause the daemon names, and its retry', async () => {
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={failedLink('workspace_root_in_use')} />);
        expect(screen.getTextContent()).toContain(t('workspaceSync.error.rootInUse'));
        expect(screen.findByTestId('workspace-sync-relationship-relationship-1-status-retry')).not.toBeNull();
    });
});
