import * as React from 'react';
import type { DeploymentBackupHistoryResult } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import type { DeploymentBackupInventoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { createDeploymentActions } from './deploymentActions';

type BackupHistoryEntry = DeploymentBackupHistoryResult['history']['entries'][number];
type MissedSchedule = Readonly<{ triggerId: string; dueAt: number; lastRunAt: number | null }>;
export type DeploymentBackupRestorePointCount =
  | Readonly<{ status: 'ready'; count: number }>
  | Readonly<{ status: 'unavailable' }>;
/** History counts attempts; only native inventory can report snapshots still kept in the repository. */
export type DeploymentBackupFacts =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; history: DeploymentBackupHistoryResult | null; missed: readonly MissedSchedule[];
      restorePoints: DeploymentBackupRestorePointCount | null;
      /** The history of the sources asked for: a run made before they joined the backups holds nothing of them. */
      entries: readonly BackupHistoryEntry[] }>
  | Readonly<{ status: 'unavailable' }>;
const LOADING_FACTS: DeploymentBackupFacts = Object.freeze({ status: 'loading' });
const NO_MISSED: readonly MissedSchedule[] = Object.freeze([]);

/** Read the existing Action owners on presentation and explicit reload, without timers or polling.
 * Pass source IDs only where a kept restore-point count is presented; Settings needs receipts alone. */
export function useDeploymentBackupFacts(
  actions: ReturnType<typeof createDeploymentActions> | null,
  input: Parameters<ReturnType<typeof createDeploymentActions>['backupHistory']>[0] | null,
  presented: boolean,
  restorePointSourceIds: readonly string[] | null = null,
  { includeMissedSchedules = true }: Readonly<{ includeMissedSchedules?: boolean }> = {},
) {
  const key = input ? JSON.stringify([input, restorePointSourceIds, includeMissedSchedules]) : null;
  const [settled, setSettled] = React.useState<{
    key: string | null;
    actions: typeof actions;
    generation: number;
    facts: DeploymentBackupFacts;
    inventory: DeploymentBackupInventoryResultV1 | null;
  }>({
    key: null, actions: null, generation: -1, facts: LOADING_FACTS, inventory: null,
  });
  const [generation, setGeneration] = React.useState(0);
  React.useEffect(() => {
    if (!actions || !input || !presented) return;
    const abort = new AbortController();
    const { signal } = abort;
    void Promise.allSettled([actions.backupHistory(input, { signal }),
      includeMissedSchedules ? actions.missedBackupSchedules({ environmentId: input.environmentId }, { signal }) : Promise.resolve(null),
      restorePointSourceIds === null ? Promise.resolve(null) : actions.backupInventory(input, { signal }),
    ]).then(([history, missed, inventory]) => {
      if (signal.aborted) return;
      if (history.status === 'rejected' && (missed.status === 'rejected' || missed.value === null)
        && (inventory.status === 'rejected' || inventory.value === null)) {
        setSettled({ key, actions, generation, facts: { status: 'unavailable' }, inventory: null });
        return;
      }
      const retainedInventory = restorePointSourceIds !== null && inventory.status === 'fulfilled'
        ? inventory.value
        : null;
      let restorePoints: DeploymentBackupRestorePointCount | null = null;
      let entries: readonly BackupHistoryEntry[] = history.status === 'fulfilled' ? history.value.history.entries : [];
      if (restorePointSourceIds !== null) {
        const sources = new Set(restorePointSourceIds);
        const kept = new Set(retainedInventory?.snapshots.flatMap(row =>
          row.source && sources.has(row.source.sourceId) ? [row.snapshot.snapshotId] : []));
        restorePoints = retainedInventory !== null ? { status: 'ready', count: kept.size } : { status: 'unavailable' };
        // Runs of the saved setup copy these sources; an earlier one is known to by a copy that is still kept.
        entries = entries.filter(entry => entry.action !== 'backup' || entry.configRevision === input.configRevision
          || entry.snapshotIds.some(snapshotId => kept.has(snapshotId)));
      }
      setSettled({
        key,
        actions,
        generation,
        facts: {
          status: 'ready',
          history: history.status === 'fulfilled' ? history.value : null,
          missed: missed.status === 'fulfilled' ? missed.value ?? NO_MISSED : NO_MISSED,
          restorePoints,
          entries,
        },
        inventory: retainedInventory,
      });
    });
    return () => { abort.abort(); };
    // Parsed operands and source IDs may be rebuilt by callers; their serialized values own this read's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, key, presented, generation]);
  const reload = React.useCallback(() => setGeneration(value => value + 1), []);
  const current = input !== null && settled.key === key && settled.actions === actions;
  return {
    facts: input ? (current ? settled.facts : LOADING_FACTS) : null,
    // Invalidate retained inventory while a reload is in-flight so Restore never reuses pre-refresh snapshots.
    inventory: current && settled.generation === generation ? settled.inventory : null,
    reload,
  };
}

/** What the facts say needs the person: an overdue unstarted run first, then a latest backup that failed or left a service out.
 * With `service`, only that service's data counts: a run that left it out is not its last backup. */
export function deploymentBackupAttention(facts: DeploymentBackupFacts | null, service?: string) {
  const ready = facts?.status === 'ready' ? facts : null;
  const missed = ready?.missed[0] ?? null;
  const latestBackup = ready?.entries.find(entry => entry.action === 'backup') ?? null;
  const leftOut = (run: Readonly<{ missingServices?: readonly string[] }>) => !!run.missingServices
    && (service === undefined || run.missingServices.includes(service));
  const last = ready?.history?.lastSuccessfulBackup ?? null;
  const lastGood = !last || service === undefined || !leftOut(last) ? last : ready?.entries.find(entry => entry.action === 'backup'
    && entry.state === 'succeeded' && entry.configRevision === last.configRevision && !leftOut(entry)) ?? null;
  return {
    missed,
    failed: latestBackup?.state === 'failed' ? latestBackup : null,
    incomplete: latestBackup?.state === 'succeeded' && leftOut(latestBackup) ? latestBackup : null,
    lastGood,
    entries: ready?.entries ?? [],
  };
}
