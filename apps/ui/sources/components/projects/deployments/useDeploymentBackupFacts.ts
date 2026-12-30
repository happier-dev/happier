import * as React from 'react';
import type { DeploymentBackupHistoryResult } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import type { DeploymentBackupInventoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readDeploymentInventoryFailure } from './deploymentActionOutcome';
import type { createDeploymentActions } from './deploymentActions';

type OperatorHistory = Exclude<DeploymentBackupHistoryResult, { audience: 'reader' }>;
export type BackupHistoryEntry = OperatorHistory['history']['entries'][number];
type MissedSchedule = Readonly<{ triggerId: string; dueAt: number; lastRunAt: number | null }>;
export type DeploymentBackupRestorePointCount =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; count: number }>
  | Readonly<{ status: 'unavailable'; failure: ActionExecuteFailure | null }>;
/** History counts attempts; only native inventory can report snapshots still kept in the repository. */
export type DeploymentBackupFacts =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; history: DeploymentBackupHistoryResult | null; missed: readonly MissedSchedule[];
      /** The history of the sources asked for: a run made before they joined the backups holds nothing of them. */
      entries: readonly BackupHistoryEntry[];
      verifiedOperationIds: ReadonlySet<string>;
      /** Backups made with earlier settings exist and this destination holds none of them. Known only beside its inventory. */
      backupsElsewhere?: boolean }>
  | Readonly<{ status: 'unavailable' }>;
const LOADING_FACTS: DeploymentBackupFacts = Object.freeze({ status: 'loading' });
const NO_MISSED: readonly MissedSchedule[] = Object.freeze([]);

/** Kept backups made with earlier backup settings, which may lie in an earlier destination. */
export function deploymentBackupsMadeEarlier(entries: readonly BackupHistoryEntry[], configRevision: number | undefined) {
  return entries.filter(entry => entry.action === 'backup' && entry.state === 'succeeded' && entry.snapshotIds.length > 0
    && configRevision !== undefined && entry.configRevision !== configRevision);
}

/** History is newest first. A run is verified when every snapshot's latest matching check succeeded. */
function readVerifiedBackupOperations(entries: readonly BackupHistoryEntry[]): ReadonlySet<string> {
  const checksByRevision = new Map<number, Map<string, BackupHistoryEntry>>();
  for (const entry of entries) {
    if (entry.action !== 'verify') continue;
    const [snapshotId] = entry.snapshotIds;
    if (snapshotId === undefined) continue;
    let checks = checksByRevision.get(entry.configRevision);
    if (!checks) {
      checks = new Map();
      checksByRevision.set(entry.configRevision, checks);
    }
    if (!checks.has(snapshotId)) checks.set(snapshotId, entry);
  }
  const verified = new Set<string>();
  for (const entry of entries) {
    if (entry.action !== 'backup' || entry.state !== 'succeeded' || entry.snapshotIds.length === 0) continue;
    const checks = checksByRevision.get(entry.configRevision);
    if (checks && entry.snapshotIds.every(snapshotId => {
      const check = checks.get(snapshotId);
      return check?.state === 'succeeded' && check.completedAt >= entry.completedAt;
    })) verified.add(entry.operationId);
  }
  return verified;
}

/** Read the existing Action owners on presentation, backup settlement in Activity, or an explicit reload.
 * Pass source IDs only where a kept restore-point count is presented; Settings needs receipts alone. */
export function useDeploymentBackupFacts(
  actions: ReturnType<typeof createDeploymentActions> | null,
  input: Parameters<ReturnType<typeof createDeploymentActions>['backupHistory']>[0] | null,
  presented: boolean,
  restorePointSourceIds: readonly string[] | null = null,
  { includeMissedSchedules = true, readOnly = false }: Readonly<{ includeMissedSchedules?: boolean; readOnly?: boolean }> = {},
) {
  const key = input ? JSON.stringify([input, restorePointSourceIds, includeMissedSchedules, readOnly]) : null;
  const [historyRead, setHistoryRead] = React.useState<{
    key: string | null;
    actions: typeof actions;
    facts: DeploymentBackupFacts;
  } | null>(null);
  type InventoryRead = {
    key: string | null;
    actions: typeof actions;
    generation: number;
  } & ({ result: DeploymentBackupInventoryResultV1; failure?: never } | {
    result: null; failure: ActionExecuteFailure | null;
  });
  const [inventoryRead, setInventoryRead] = React.useState<InventoryRead | null>(null);
  const [generation, setGeneration] = React.useState(0);
  const reload = React.useCallback(() => setGeneration(value => value + 1), []);
  const machineId = input?.machineId;
  const environmentId = input?.environmentId;
  React.useEffect(() => {
    if (!presented || !actions || !machineId || !environmentId) return;
    return actions.subscribeBackupRunSettlements({ machineId, environmentId }, reload);
  }, [actions, environmentId, machineId, presented, reload]);
  const publishInventory = useEventCallback((read: InventoryRead, signal: AbortSignal) => {
    if (!signal.aborted && presented && read.key === key && read.actions === actions && read.generation === generation) {
      setInventoryRead(read);
    }
  });
  const readInventory = actions && input && restorePointSourceIds !== null ? async (signal: AbortSignal) => {
    const scope = { key, actions, generation };
    try {
      const result = await actions.backupInventory(input, { signal });
      publishInventory({ ...scope, result }, signal);
      return result;
    } catch (error) {
      if (!signal.aborted) publishInventory({ ...scope, result: null, failure: readDeploymentInventoryFailure(error) }, signal);
      throw error;
    }
  } : null;
  React.useEffect(() => {
    if (!actions || !input || !presented) return;
    const abort = new AbortController();
    const { signal } = abort;
    void Promise.allSettled([actions.backupHistory(input, { signal }),
      includeMissedSchedules ? actions.missedBackupSchedules({ environmentId: input.environmentId }, { signal }) : Promise.resolve(null),
    ]).then(([history, missed]) => {
      if (signal.aborted) return;
      if (history.status === 'rejected' && (missed.status === 'rejected' || missed.value === null)) {
        setHistoryRead({ key, actions, facts: { status: 'unavailable' } });
        return;
      }
      const result = history.status === 'fulfilled' ? history.value : null;
      const entries = result && !('audience' in result) ? result.history.entries : [];
      setHistoryRead({
        key,
        actions,
        facts: {
          status: 'ready',
          history: result,
          missed: missed.status === 'fulfilled' ? missed.value ?? NO_MISSED : NO_MISSED,
          entries,
          verifiedOperationIds: readVerifiedBackupOperations(entries),
        },
      });
    });
    if (readInventory) void readInventory(signal).catch(() => { /* The shared read already published its refusal. */ });
    return () => { abort.abort(); };
    // Parsed operands and source IDs may be rebuilt by callers; their serialized values own this read's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, key, presented, generation]);
  const currentHistory = historyRead?.key === key && historyRead.actions === actions ? historyRead.facts : LOADING_FACTS;
  const currentInventory = inventoryRead?.key === key && inventoryRead.actions === actions ? inventoryRead : null;
  const configRevision = input?.configRevision;
  const { facts, restorePoints } = React.useMemo((): {
    facts: DeploymentBackupFacts | null;
    restorePoints: DeploymentBackupRestorePointCount | null;
  } => {
    if (configRevision === undefined) return { facts: null, restorePoints: null };
    if (restorePointSourceIds === null) return { facts: currentHistory, restorePoints: null };
    const sources = new Set(restorePointSourceIds);
    const kept = new Set(currentInventory?.result?.snapshots.flatMap(row =>
      row.source && sources.has(row.source.sourceId) ? [row.snapshot.snapshotId] : []));
    // Runs of the saved setup copy these sources; an earlier one is known to by a copy that is still kept.
    const inDestination = currentInventory?.result
      ? new Set(currentInventory.result.snapshots.map(row => row.snapshot.snapshotId)) : null;
    const earlier = currentHistory.status === 'ready' ? deploymentBackupsMadeEarlier(currentHistory.entries, configRevision) : [];
    const facts = currentHistory.status === 'ready' ? { ...currentHistory,
      backupsElsewhere: inDestination !== null && earlier.length > 0
        && earlier.every(entry => !entry.snapshotIds.some(snapshotId => inDestination.has(snapshotId))),
      entries: currentHistory.entries.filter(entry => entry.action !== 'backup' || entry.configRevision === configRevision
        || entry.snapshotIds.some(snapshotId => kept.has(snapshotId))),
    } : currentHistory;
    return { facts, restorePoints: currentInventory?.result ? { status: 'ready', count: kept.size }
      // A failure belongs to its own read: once the page reads again, that read has not failed.
      : currentInventory?.generation === generation ? { status: 'unavailable', failure: currentInventory.failure } : { status: 'loading' } };
    // The serialized key keeps the source filter stable across equivalent inline vectors.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configRevision, currentHistory, currentInventory, generation, key]);
  return {
    facts,
    restorePoints,
    // Invalidate retained inventory while a reload is in-flight so Restore never reuses pre-refresh snapshots.
    inventory: currentInventory?.generation === generation ? currentInventory.result : null,
    readInventory,
    reload,
  };
}

export function deploymentBackupHistoryStatus(facts: DeploymentBackupFacts | null) {
  if (facts === null) return 'unconfigured';
  if (facts.status === 'loading') return 'loading';
  return facts.status === 'ready' && facts.history ? 'ready' : 'unavailable';
}

/** What the facts say needs the person: an overdue unstarted run first, then a latest backup that failed or left a service out.
 * With `service`, only that service's data counts: a run that left it out is not its last backup. */
export function deploymentBackupAttention(facts: DeploymentBackupFacts | null, service?: string) {
  const ready = facts?.status === 'ready' ? facts : null;
  const missed = ready?.missed[0] ?? null;
  const latestBackup = ready?.entries.find(entry => entry.action === 'backup') ?? null;
  const leftOut = (run: Readonly<{ missingServices?: readonly string[] }>) => !!run.missingServices
    && (service === undefined || run.missingServices.includes(service));
  const history = ready?.history;
  const last = history && !('audience' in history) ? history.lastSuccessfulBackup ?? null : null;
  const lastGood = !last || service === undefined || !leftOut(last) ? last : ready?.entries.find(entry => entry.action === 'backup'
    && entry.state === 'succeeded' && entry.configRevision === last.configRevision && !leftOut(entry)) ?? null;
  return {
    historyStatus: deploymentBackupHistoryStatus(facts),
    missed,
    failed: latestBackup?.state === 'failed' ? latestBackup : null,
    incomplete: latestBackup?.state === 'succeeded' && leftOut(latestBackup) ? latestBackup : null,
    lastGood,
    entries: ready?.entries ?? [],
  };
}
