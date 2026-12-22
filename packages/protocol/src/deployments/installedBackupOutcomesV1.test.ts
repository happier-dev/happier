import { describe, expect, it, vi } from 'vitest';
import type { AccountJsonKvCollectionPort } from '../todos/todoActionOperationsV1.js';
import { MACHINE_OUTCOME_SUMMARY_PREFIX } from '../machines/resources/machineOutcomeSummaryV1.js';
import {
  INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1,
  InstalledBackupOutcomeSlotV1Schema,
  classifyInstalledBackupOutcomesRowV1,
  installedBackupOutcomesKvKeyV1,
  readInstalledBackupOutcomesBatch,
  retainInstalledBackupOutcomeSummary,
  type InstalledBackupOutcomeEventV1,
} from './installedBackupOutcomesV1.js';

function createMemoryKvPort() {
  const rows = new Map<string, { version: number; value: unknown }>();
  const list = vi.fn(async () => {
    throw new Error('Prefix scan must not be called for installed backup outcomes');
  });
  const read = vi.fn(async (key: string) => rows.get(key) ?? { version: -1, value: null });
  const mutate = vi.fn(async (mutations: readonly { key: string; version: number; value: unknown }[]) => {
    const errors: { key: string; error: 'version-mismatch'; version: number; value: unknown }[] = [];
    for (const item of mutations) {
      const current = rows.get(item.key) ?? { version: -1, value: null };
      if (current.version !== item.version) {
        errors.push({ key: item.key, error: 'version-mismatch', version: current.version, value: current.value });
        continue;
      }
      rows.set(item.key, { version: current.version + 1, value: item.value });
    }
    return errors.length > 0 ? { success: false as const, errors } : { success: true as const };
  });
  return { port: { read, list, mutate } as AccountJsonKvCollectionPort, rows, read, list, mutate };
}

describe('installedBackupOutcomesV1', () => {
  it('keys per exact Home + Environment outside MACHINE_OUTCOME_SUMMARY_PREFIX without prefix scanning', async () => {
    const { port, rows, list, read } = createMemoryKvPort();
    const key = installedBackupOutcomesKvKeyV1('home-1', 'env-1');
    expect(key.startsWith(INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1)).toBe(true);
    expect(key.startsWith(MACHINE_OUTCOME_SUMMARY_PREFIX)).toBe(false);

    // Seed an unrelated pressure row under MACHINE_OUTCOME_SUMMARY_PREFIX to prove isolation.
    rows.set(`${MACHINE_OUTCOME_SUMMARY_PREFIX}pressure:deadbeef`, { version: 1, value: { v: 1, outcomes: [] } });

    const empty = await readInstalledBackupOutcomesBatch(port, [{ serverId: 'home-1', environmentId: 'env-1' }]);
    expect(list).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(key);
    expect(empty.get('env-1')).toEqual({});
  });

  it('retains all four settled slots independently without clobbering siblings and ignores stale writes', async () => {
    const { port } = createMemoryKvPort();
    const runEvent: InstalledBackupOutcomeEventV1 = {
      serverId: 'home-1', environmentId: 'env-1', slot: 'run',
      outcome: { operationId: 'op-run-1', completedAt: 100, status: 'succeeded', configRevision: 3 },
    };
    const verifyEvent: InstalledBackupOutcomeEventV1 = {
      serverId: 'home-1', environmentId: 'env-1', slot: 'verify',
      outcome: { operationId: 'op-verify-1', completedAt: 200, status: 'succeeded', configRevision: 3, level: 'manifestReadBack' },
    };
    const pruneEvent: InstalledBackupOutcomeEventV1 = {
      serverId: 'home-1', environmentId: 'env-1', slot: 'prune',
      outcome: { operationId: 'op-prune-1', completedAt: 300, status: 'failed', configRevision: 3, code: 'backup_prune_failed', step: 'prune' },
    };
    const restoreEvent: InstalledBackupOutcomeEventV1 = {
      serverId: 'home-1', environmentId: 'env-1', slot: 'restore',
      outcome: { operationId: 'op-restore-1', completedAt: 400, status: 'unknown', expectedRevision: 5, restoreResultKind: 'outcome_unknown', verified: false },
    };

    await retainInstalledBackupOutcomeSummary(port, runEvent);
    await retainInstalledBackupOutcomeSummary(port, verifyEvent);
    await retainInstalledBackupOutcomeSummary(port, pruneEvent);
    await retainInstalledBackupOutcomeSummary(port, restoreEvent);

    // Stale run must not clobber newer run or sibling slots.
    await retainInstalledBackupOutcomeSummary(port, {
      ...runEvent,
      outcome: { operationId: 'op-run-old', completedAt: 50, status: 'failed', configRevision: 2, code: 'old_failure' },
    });

    const batch = await readInstalledBackupOutcomesBatch(port, [{ serverId: 'home-1', environmentId: 'env-1' }]);
    expect(batch.get('env-1')).toEqual({
      run: runEvent.outcome,
      verify: verifyEvent.outcome,
      prune: pruneEvent.outcome,
      restore: restoreEvent.outcome,
    });
  });

  it('rejects full Action results and native/repository details in slot payloads', () => {
    expect(InstalledBackupOutcomeSlotV1Schema.safeParse({
      operationId: 'op-1', completedAt: 100, status: 'succeeded', configRevision: 1,
      manifests: [],
    }).success).toBe(false);
    expect(InstalledBackupOutcomeSlotV1Schema.safeParse({
      operationId: 'op-1', completedAt: 100, status: 'failed', configRevision: 1,
      error: 'private stderr',
    }).success).toBe(false);
  });

  it('preserves invalid or mismatched nonempty KV rows without overwriting them and distinguishes them from absent rows', async () => {
    const { port, rows, mutate } = createMemoryKvPort();
    const key = installedBackupOutcomesKvKeyV1('home-1', 'env-1');
    const event: InstalledBackupOutcomeEventV1 = {
      serverId: 'home-1', environmentId: 'env-1', slot: 'run',
      outcome: { operationId: 'op-run-1', completedAt: 100, status: 'succeeded', configRevision: 1 },
    };

    // 1. Corrupt / future-schema nonempty row must be preserved untouched.
    const corruptRow = { version: 7, value: { v: 99, unexpected: true } };
    rows.set(key, corruptRow);
    expect(classifyInstalledBackupOutcomesRowV1(corruptRow.value, { serverId: 'home-1', environmentId: 'env-1' }))
      .toEqual({ kind: 'invalid', code: 'backup_outcomes_invalid' });
    expect(await retainInstalledBackupOutcomeSummary(port, event))
      .toEqual({ status: 'refused', reason: 'invalid_existing_record' });
    expect(mutate).not.toHaveBeenCalled();
    expect(rows.get(key)).toEqual(corruptRow);

    // 2. Mismatched serverId/environmentId nonempty row must be preserved untouched.
    const mismatchedRow = {
      version: 3,
      value: {
        v: 1, serverId: 'home-other', environmentId: 'env-other',
        slots: { verify: { operationId: 'op-v', completedAt: 50, status: 'succeeded', configRevision: 1 } },
      },
    };
    rows.set(key, mismatchedRow);
    expect(classifyInstalledBackupOutcomesRowV1(mismatchedRow.value, { serverId: 'home-1', environmentId: 'env-1' }))
      .toEqual({ kind: 'invalid', code: 'backup_outcomes_target_mismatch' });
    expect(await retainInstalledBackupOutcomeSummary(port, event))
      .toEqual({ status: 'refused', reason: 'mismatched_existing_record' });
    expect(mutate).not.toHaveBeenCalled();
    expect(rows.get(key)).toEqual(mismatchedRow);

    // 3. Genuinely absent row classifies as absent and admits retention.
    expect(classifyInstalledBackupOutcomesRowV1(null, { serverId: 'home-1', environmentId: 'env-1' }))
      .toEqual({ kind: 'absent' });
    rows.delete(key);
    expect(await retainInstalledBackupOutcomeSummary(port, event)).toEqual({ status: 'retained' });
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
