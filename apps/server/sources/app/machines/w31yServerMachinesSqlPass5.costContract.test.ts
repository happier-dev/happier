import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  markAccountsChanged: vi.fn(async () => {}),
  invalidateManagedMachinesInTx: vi.fn(async () => {}),
  invalidatePresetInTx: vi.fn(async () => {}),
  invalidatePresetsInTx: vi.fn(async () => {}),
  readCurrentServerIdentityId: vi.fn(async () => 'home-1'),
  resolveEffectiveMachineRoleInTx: vi.fn(async () => 'manage'),
  readManagedWakeControllerPublicationAccountIdsInTx: vi.fn(async () => []),
  acquireAccountChangePublicationLocksInTx: vi.fn(async () => {}),
  acquireWorkflowPublicationLocksInTx: vi.fn(async () => {}),
  readMachineAccessKeySessionBindingsInTx: vi.fn(async () => []),
  completeAccountContentRootUpgradeInTx: vi.fn(async () => {}),
  invalidateManagedWakeControllerInTx: vi.fn(async () => {}),
  catchUpAutomationRunLifecycleSourcesForRestoredMachineTx: vi.fn(async () => {}),
  readMachineDevcontainerChildInTx: vi.fn(async () => null),
  resolveMachineAccessInTx: vi.fn(async () => ({ accessState: 'ready' })),
  markAccountChanged: vi.fn(async () => ({ resolveCursor: () => 1 })),
  readMachinePresetSetupSourcesInTx: vi.fn(async () => () => null),
}));

vi.mock('@/storage/db', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/storage/db')>();
  return {
    ...original,
    getActivePrismaRuntime: () => ({ DbNull: null }),
  };
});

vi.mock('@/storage/inTx', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/storage/inTx')>();
  return {
    ...original,
    afterTx: vi.fn(),
  };
});

vi.mock('@/app/changes/markAccountChanged', () => ({
  acquireAccountChangePublicationLocksInTx: hoisted.acquireAccountChangePublicationLocksInTx,
  assertAccountChangePublicationAudienceInTx: vi.fn(async () => {}),
  beforeAccountChangePublication: vi.fn(),
  markAccountChanged: hoisted.markAccountChanged,
  markAccountsChanged: hoisted.markAccountsChanged,
}));

vi.mock('@/app/workflows/acquireWorkflowPublicationLocksInTx', () => ({
  acquireWorkflowPublicationLocksInTx: hoisted.acquireWorkflowPublicationLocksInTx,
}));

vi.mock('@/app/accessKeys/sessionMachineAccessKeyMutations', () => ({
  readMachineAccessKeySessionBindingsInTx: hoisted.readMachineAccessKeySessionBindingsInTx,
}));

vi.mock('@/app/encryption/completeAccountContentRootUpgrade', () => ({
  completeAccountContentRootUpgradeInTx: hoisted.completeAccountContentRootUpgradeInTx,
}));

vi.mock('@/app/automations/automationRunLifecycleAdmission', () => ({
  catchUpAutomationRunLifecycleSourcesForRestoredMachineTx: hoisted.catchUpAutomationRunLifecycleSourcesForRestoredMachineTx,
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
  readCurrentServerIdentityId: hoisted.readCurrentServerIdentityId,
}));

vi.mock('./machineAccess', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./machineAccess')>()),
  resolveEffectiveMachineRoleInTx: hoisted.resolveEffectiveMachineRoleInTx,
  resolveMachineAccessInTx: hoisted.resolveMachineAccessInTx,
}));

vi.mock('./managed/managedWakeAvailability', () => ({
  invalidateManagedWakeControllerInTx: hoisted.invalidateManagedWakeControllerInTx,
  readManagedWakeControllerPublicationAccountIdsInTx: hoisted.readManagedWakeControllerPublicationAccountIdsInTx,
}));

vi.mock('./managed/managedRows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./managed/managedRows')>()),
  invalidateManagedMachinesInTx: hoisted.invalidateManagedMachinesInTx,
  readMachineDevcontainerChildInTx: hoisted.readMachineDevcontainerChildInTx,
}));

vi.mock('./managed/machinePresetService', async (importOriginal) => {
  const original = await importOriginal<typeof import('./managed/machinePresetService')>();
  return {
    ...original,
    invalidatePresetInTx: hoisted.invalidatePresetInTx,
    invalidatePresetsInTx: hoisted.invalidatePresetsInTx,
    readMachinePresetSetupSourcesInTx: hoisted.readMachinePresetSetupSourcesInTx,
  };
});

import type { Tx } from '@/storage/inTx';
import {
  readInstallationReplacementPublicationAccountIdsInTx,
  updateMachineInstallationIdentityInTx,
} from './installationIdentityUpdate';
import { applyMachineReplacement, clearMachineReplacement } from './applyMachineReplacement';
import { resolveMachineSetup } from './managed/machineSetup';
import { readManagedNativeCredentialBindingForGuestInTx } from './managed/credentialDeliveryAdmission';

describe('W31-Y Server machines SQL N+1 & narrow scalar select cost contracts', () => {
  it('installationIdentityUpdate batches team preset audience queries and preset invalidations instead of N+1 loops', async () => {
    vi.clearAllMocks();
    const presetOwners = Array.from({ length: 8 }, (_, idx) => ({
      teamId: `team-${idx}`,
      custodianAccountId: 'acct-owner',
    }));

    const teamMembershipFindMany = vi.fn(async (args: { where?: { teamId?: string | { in?: string[] } } }) => {
      const teamIds = typeof args.where?.teamId === 'string'
        ? [args.where.teamId]
        : args.where?.teamId?.in ?? [];
      return teamIds.map((teamId) => ({ accountId: `member-of-${teamId}` }));
    });

    const tx = {
      machine: {
        findUnique: vi.fn(async () => ({ installationId: 'inst-old' })),
        update: vi.fn(async () => ({
          id: 'machine-1',
          accountId: 'acct-owner',
          metadata: '{}',
          daemonState: null,
          dataEncryptionKey: null,
        })),
      },
      managedMachine: {
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      managedMachinePreset: {
        findMany: vi.fn(async () => presetOwners),
        updateMany: vi.fn(async () => ({ count: 8 })),
      },
      machineRepairCredential: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
      teamMembership: {
        findMany: teamMembershipFindMany,
      },
    } as unknown as Tx;

    const audience = await readInstallationReplacementPublicationAccountIdsInTx(tx, {
      accountId: 'acct-owner',
      machineId: 'machine-1',
      installationId: 'inst-new',
    });

    expect(audience).toHaveLength(8);
    // 1 batched chunked query instead of 8 N+1 per-team queries.
    expect(teamMembershipFindMany).toHaveBeenCalledTimes(1);

    await updateMachineInstallationIdentityInTx(
      tx,
      { id: 'machine-1', accountId: 'acct-owner', dataEncryptionKey: null, installationId: 'inst-old' },
      { installationId: 'inst-new' },
    );

    // 1 batched invalidatePresetsInTx instead of 8 serial invalidatePresetInTx calls.
    expect(hoisted.invalidatePresetInTx).toHaveBeenCalledTimes(0);
    expect(hoisted.invalidatePresetsInTx).toHaveBeenCalledTimes(1);
    expect(hoisted.invalidatePresetsInTx).toHaveBeenCalledWith(tx, presetOwners);
  });

  it('applyMachineReplacement and clearMachineReplacement use narrow scalar selects on Machine reads and updates', async () => {
    vi.clearAllMocks();
    const machineFindMany = vi.fn(async () => [
      {
        id: 'old-m',
        accountId: 'acct-1',
        kind: 'persistent',
        active: false,
        revokedAt: null,
        installationId: 'inst-old',
        installationPublicKey: null,
        installationMlDsa65PublicKey: null,
        contentPublicKeyFingerprint: null,
        replacedByMachineId: null,
        signInId: 'signin-1',
        deploymentAppDeploymentId: null,
        contentRootUpgradeV1: null,
      },
      {
        id: 'new-m',
        accountId: 'acct-1',
        kind: 'persistent',
        active: true,
        revokedAt: null,
        installationId: 'inst-new',
        installationPublicKey: null,
        installationMlDsa65PublicKey: null,
        contentPublicKeyFingerprint: null,
        replacedByMachineId: null,
        signInId: null,
        deploymentAppDeploymentId: null,
        contentRootUpgradeV1: null,
      },
    ]);
    const machineUpdate = vi.fn(async () => ({ id: 'new-m' }));
    const machineUpdateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      machine: {
        findMany: machineFindMany,
        findUnique: vi.fn(async (query: { where: { accountId_id?: { accountId: string; id: string } } }) => {
          if (!query.where.accountId_id) return null;
          return { replacedByMachineId: 'new-m', metadata: 'encrypted-meta', daemonState: null,
            dataEncryptionKey: null, account: { encryptionMode: 'e2ee' } };
        }),
        update: machineUpdate,
        updateMany: machineUpdateMany,
      },
      managedMachine: { findMany: vi.fn(async () => []) },
    } as unknown as Tx;

    await applyMachineReplacement({
      tx,
      accountId: 'acct-1',
      oldMachineId: 'old-m',
      replacementMachineId: 'new-m',
      reason: 'reinstalled',
      source: 'automatic',
      actorUserId: 'acct-1',
      signInId: 'signin-1',
    });

    const findManyArg = (machineFindMany.mock.calls[0] as unknown as [{ select?: Record<string, boolean> }])?.[0];
    expect(findManyArg?.select).toBeDefined();
    expect(findManyArg?.select?.metadata).toBeUndefined();
    expect(findManyArg?.select?.daemonState).toBeUndefined();
    expect(findManyArg?.select?.dataEncryptionKey).toBeUndefined();

    const transferUpdateArg = (machineUpdate.mock.calls[0] as unknown as [{ select?: Record<string, boolean> }])?.[0];
    expect(transferUpdateArg?.select).toEqual({ id: true });

    await clearMachineReplacement({
      tx,
      accountId: 'acct-1',
      oldMachineId: 'old-m',
    });

    const clearUpdateArg = (machineUpdate.mock.calls[1] as unknown as [{ select?: Record<string, boolean> }])?.[0];
    expect(clearUpdateArg?.select).toEqual({ id: true });
  });

  it('machineSetup.requireTargetInTx selects only scalar Machine availability columns without blobs', async () => {
    vi.clearAllMocks();
    const machineFindUnique = vi.fn(async () => ({
      id: 'machine-1',
      accountId: 'acct-1',
      revokedAt: null,
      replacedByMachineId: null,
    }));
    const managedMachineFindUnique = vi.fn(async () => null);
    const tx = {
      machine: { findUnique: machineFindUnique },
      managedMachine: { findUnique: managedMachineFindUnique },
    } as unknown as Tx;

    const inTxMod = await import('@/storage/inTx');
    const spy = vi.spyOn(inTxMod, 'inReadSnapshot').mockImplementation(async (fn) => fn(tx));
    try {
      await resolveMachineSetup({
        actorAccountId: 'acct-1',
        custodianAccountId: 'acct-1',
        input: { homeId: 'home-1', machineId: 'machine-1', purpose: 'creationOrigin', candidates: [] },
      });
    } finally {
      spy.mockRestore();
    }

    const arg = (machineFindUnique.mock.calls[0] as unknown as [{ select?: Record<string, boolean> }])?.[0];
    expect(arg?.select).toBeDefined();
    expect(arg?.select?.metadata).toBeUndefined();
    expect(arg?.select?.daemonState).toBeUndefined();
    expect(arg?.select?.dataEncryptionKey).toBeUndefined();
  });

  it('credentialDeliveryAdmission.readManagedNativeCredentialBindingForGuestInTx selects only scalar Machine identity columns without blobs', async () => {
    vi.clearAllMocks();
    const machineFindUnique = vi.fn(async () => null);
    const tx = {
      machine: { findUnique: machineFindUnique },
    } as unknown as Tx;

    const result = await readManagedNativeCredentialBindingForGuestInTx(tx, {
      actorAccountId: 'acct-1',
      homeId: 'home-1',
      authentication: { kind: 'account', accountId: 'acct-1', authority: 'user' } as never,
      request: {
        homeId: 'home-1',
        machineId: 'guest-1',
        installationId: 'inst-1',
        sessionId: 'sess-1',
        teamId: 'team-1',
        resourceId: 'res-1',
        expectedResourceRevision: 1,
        managedId: 'managed-1',
        bindingKey: 'binding-1',
        purpose: 'vendor_native_binding',
        expectedSourceRevision: 'rev-1',
        expectedProviderTicket: 'ticket-1',
        proof: { algorithm: 'ml-dsa-65', signature: 'sig', timestampMs: 1 } as never,
      },
    });

    expect(result).toEqual({ status: 'unavailable', reason: 'binding_unavailable' });
    const arg = (machineFindUnique.mock.calls[0] as unknown as [{ select?: Record<string, boolean> }])?.[0];
    expect(arg?.select).toBeDefined();
    expect(arg?.select?.metadata).toBeUndefined();
    expect(arg?.select?.daemonState).toBeUndefined();
    expect(arg?.select?.dataEncryptionKey).toBeUndefined();
  });
});
