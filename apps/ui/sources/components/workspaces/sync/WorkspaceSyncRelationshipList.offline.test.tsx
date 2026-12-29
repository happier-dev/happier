import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { WorkspaceSyncRelationshipSummary } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

    it('keeps a cause the daemon names, and its retry', async () => {
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={failedLink('workspace_root_in_use')} />);
        expect(screen.getTextContent()).toContain(t('workspaceSync.error.rootInUse'));
        expect(screen.findByTestId('workspace-sync-relationship-relationship-1-status-retry')).not.toBeNull();
    });
});
