import { describe, expect, it, vi } from 'vitest';
import {
  installedBackupOutcomesKvKeyV1,
  type InstalledBackupOutcomesRecordV1,
  type InstalledBackupOutcomesRowReadV1,
} from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
import type { KvKeyChange } from '@/sync/engine/socket/kvUpdateDispatcher';
import {
  evaluateInstalledBackupOutcomeOwnerEligibility,
  observeInstalledBackupOutcomes,
  type InstalledBackupOutcomesPageRead,
  type InstalledBackupOutcomeTarget,
} from './installedBackupOutcomes';

describe('P45 installedBackupOutcomes UI reader', () => {
  const scope = { serverId: 'home-1', accountId: 'account-a' } as const;

  it('decides owner eligibility before reading and refuses Team, foreign Account, and home mismatch', () => {
    expect(evaluateInstalledBackupOutcomeOwnerEligibility(scope, {
      serverId: 'home-1', environmentId: 'env-own', owner: { kind: 'account', accountId: 'account-a' },
    })).toEqual({
      eligible: true,
      kvKey: installedBackupOutcomesKvKeyV1('home-1', 'env-own'),
    });

    expect(evaluateInstalledBackupOutcomeOwnerEligibility(scope, {
      serverId: 'home-1', environmentId: 'env-team', owner: { kind: 'team', teamId: 'team-1' },
    })).toEqual({ eligible: false, reason: 'team_owned_environment' });

    expect(evaluateInstalledBackupOutcomeOwnerEligibility(scope, {
      serverId: 'home-1', environmentId: 'env-foreign', owner: { kind: 'account', accountId: 'account-b' },
    })).toEqual({ eligible: false, reason: 'foreign_environment_owner' });

    expect(evaluateInstalledBackupOutcomeOwnerEligibility(scope, {
      serverId: 'home-2', environmentId: 'env-other-home', owner: { kind: 'account', accountId: 'account-a' },
    })).toEqual({ eligible: false, reason: 'home_mismatch' });
  });

  it('batch-reads only eligible exact keys, distinguishes ready-empty from unavailable/last-known, invalidates changed keys on push, and withdraws demand on dispose', async () => {
    const ownKey = installedBackupOutcomesKvKeyV1('home-1', 'env-own');
    const emptyKey = installedBackupOutcomesKvKeyV1('home-1', 'env-empty');

    const targets: InstalledBackupOutcomeTarget[] = [
      { serverId: 'home-1', environmentId: 'env-own', owner: { kind: 'account', accountId: 'account-a' } },
      { serverId: 'home-1', environmentId: 'env-empty', owner: { kind: 'account', accountId: 'account-a' } },
      { serverId: 'home-1', environmentId: 'env-team', owner: { kind: 'team', teamId: 'team-1' } },
      { serverId: 'home-1', environmentId: 'env-foreign', owner: { kind: 'account', accountId: 'account-b' } },
    ];

    let recordV1: InstalledBackupOutcomesRecordV1 = {
      v: 1, serverId: 'home-1', environmentId: 'env-own',
      slots: {
        run: { operationId: 'op-1', completedAt: 100, status: 'succeeded', configRevision: 1 },
      },
    };
    let shouldFail = false;
    let invalidOwnRow: InstalledBackupOutcomesRowReadV1 | null = null;
    const readBatch = vi.fn(async (keys: readonly string[]) => {
      if (shouldFail) throw Object.assign(new Error('offline'), { code: 'account_kv_unavailable' });
      const result = new Map<string, InstalledBackupOutcomesRowReadV1>();
      for (const key of keys) {
        if (key === ownKey) {
          result.set(key, invalidOwnRow ?? { kind: 'record', record: recordV1 });
        } else {
          result.set(key, { kind: 'absent' });
        }
      }
      return result;
    });

    let pushListener: ((changes: readonly KvKeyChange[]) => void) | null = null;
    const unsubscribe = vi.fn(() => { pushListener = null; });
    const subscribeInvalidation = vi.fn((listener: (changes: readonly KvKeyChange[]) => void) => {
      pushListener = listener;
      return unsubscribe;
    });

    const snapshots: InstalledBackupOutcomesPageRead[] = [];
    const controller = new AbortController();
    const observer = observeInstalledBackupOutcomes({
      scope,
      targets,
      signal: controller.signal,
      readBatch,
      subscribeInvalidation,
      publish: snapshot => snapshots.push(snapshot),
    });

    // Wait for initial batch read
    await vi.waitFor(() => expect(snapshots.at(-1)?.pending).toBe(false));

    // Only the 2 eligible keys were read — zero read for team/foreign!
    expect(readBatch).toHaveBeenCalledTimes(1);
    expect(new Set(readBatch.mock.calls[0]![0])).toEqual(new Set([ownKey, emptyKey]));

    const ready = snapshots.at(-1)!;
    expect(ready.byEnvironmentId.get('env-own')).toEqual({ status: 'ready', slots: recordV1.slots });
    expect(ready.byEnvironmentId.get('env-empty')).toEqual({ status: 'ready', slots: {} });
    expect(ready.byEnvironmentId.get('env-team')).toEqual({ status: 'refused', reason: 'team_owned_environment' });
    expect(ready.byEnvironmentId.get('env-foreign')).toEqual({ status: 'refused', reason: 'foreign_environment_owner' });

    // Unrelated KV key push triggers zero reads.
    pushListener!([{ key: 'workspace:machine-outcome:v1:pressure:abc', version: 2 }]);
    await Promise.resolve();
    expect(readBatch).toHaveBeenCalledTimes(1);

    // Changed key push re-reads ONLY that one key, and if it fails, preserves lastKnown!
    shouldFail = true;
    pushListener!([{ key: ownKey, version: 2 }]);
    await vi.waitFor(() => expect(readBatch).toHaveBeenCalledTimes(2));
    expect(readBatch.mock.calls[1]![0]).toEqual([ownKey]);
    await vi.waitFor(() => expect(snapshots.at(-1)?.byEnvironmentId.get('env-own')).toEqual({
      status: 'unavailable',
      code: 'account_kv_unavailable',
      lastKnown: recordV1.slots,
    }));
    // Ready empty sibling stays ready empty (not clobbered by unrelated error).
    expect(snapshots.at(-1)?.byEnvironmentId.get('env-empty')).toEqual({ status: 'ready', slots: {} });

    // Recover on next push with updated verify slot.
    shouldFail = false;
    recordV1 = {
      ...recordV1,
      slots: {
        ...recordV1.slots,
        verify: { operationId: 'op-2', completedAt: 200, status: 'succeeded', configRevision: 1, level: 'repositoryCheck' },
      },
    };
    pushListener!([{ key: ownKey, version: 3 }]);
    await vi.waitFor(() => expect(snapshots.at(-1)?.byEnvironmentId.get('env-own')).toEqual({
      status: 'ready',
      slots: recordV1.slots,
    }));

    // Invalid/mismatched nonempty KV row must NOT collapse to ready-empty; it becomes unavailable preserving lastKnown.
    invalidOwnRow = { kind: 'invalid', code: 'backup_outcomes_invalid' };
    pushListener!([{ key: ownKey, version: 4 }]);
    await vi.waitFor(() => expect(snapshots.at(-1)?.byEnvironmentId.get('env-own')).toEqual({
      status: 'unavailable',
      code: 'backup_outcomes_invalid',
      lastKnown: recordV1.slots,
    }));
    // Absent sibling remains ready-empty.
    expect(snapshots.at(-1)?.byEnvironmentId.get('env-empty')).toEqual({ status: 'ready', slots: {} });

    // Demand withdrawn on dispose.
    observer.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushListener).toBeNull();
  });
});
