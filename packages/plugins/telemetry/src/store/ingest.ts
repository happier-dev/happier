import { DatabaseCaptureCoverageV1Schema } from '@happier-dev/database-protocol';
import type { StorageTransaction } from '@happier-dev/plugin-sdk/storage';
import { OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES } from '../otlp/types.js';
import type { CaptureEvent } from './capture.js';

// Budget one resident Capture payload, using the existing collector batch byte budget.
const MAXIMUM_PENDING_CAPTURE_BYTES = OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES;

export type CaptureCoverage = Readonly<{ lostObservations: number; reason: string | null }>;
type WorktreeIdentity = Pick<CaptureEvent, 'physicalRootIdentity'>;
type CaptureStore = 'capture' | 'analytics';
type PartitionCoverage = Readonly<{ coverage: CaptureCoverage; lastLossAt: number; fullStores?: ReadonlySet<CaptureStore> }> & WorktreeIdentity;
type CoverageCheckpoint = Omit<PartitionCoverage, 'fullStores' | 'lastLossAt'> & { partition: string };
const QUOTA_EXCEEDED = 'daemon_database_quota_exceeded';
const QUOTA_COVERAGE_KEY = 'capture.quotaCoverage';

/** Checkpoint the absolute gap independently of the SQLite growth allowance. */
export async function openCaptureQuotaCoverage(storage: StorageTransaction) {
 let checkpoints = new Map<string, CoverageCheckpoint>();
 const stored = await storage.get(QUOTA_COVERAGE_KEY);
 if (stored !== null) {
  if (!Array.isArray(stored)) throw new Error('Invalid Capture quota coverage');
  for (const row of stored) {
   if (!row || Array.isArray(row) || typeof row !== 'object' || typeof row.partition !== 'string'
    || (row.physicalRootIdentity !== undefined && typeof row.physicalRootIdentity !== 'string')) {
    throw new Error('Invalid Capture quota coverage entry');
   }
   checkpoints.set(row.partition, { partition: row.partition, physicalRootIdentity: row.physicalRootIdentity,
    coverage: DatabaseCaptureCoverageV1Schema.parse(row.coverage) });
  }
 }
 async function save(next: Map<string, CoverageCheckpoint>) {
  if (next.size) {
   await storage.set(QUOTA_COVERAGE_KEY, [...next.values()].map(({ partition, physicalRootIdentity, coverage }) =>
    ({ partition, coverage, ...(physicalRootIdentity === undefined ? {} : { physicalRootIdentity }) })));
  } else {
   await storage.delete(QUOTA_COVERAGE_KEY);
  }
  checkpoints = next;
 }
 return {
  entry: (partition: string) => checkpoints.get(partition),
  hasEntries: () => checkpoints.size > 0,
  entries: () => checkpoints.values(),
  record(entries: readonly CoverageCheckpoint[]) {
   const next = new Map(checkpoints);
   for (const entry of entries) {
    next.delete(entry.partition);
    next.set(entry.partition, entry);
   }
   return save(next);
  },
  async discard(partitions: Iterable<string>) {
   const discarded = [...partitions].filter(partition => checkpoints.has(partition));
   if (!discarded.length) return;
   const next = new Map(checkpoints);
   for (const partition of discarded) next.delete(partition);
   await save(next);
  },
 };
}

type ObservationLoss = Readonly<{ count: number }> & WorktreeIdentity;
type PendingCaptureBatch = { events: CaptureEvent[]; bytes: number; overflow: Map<string, ObservationLoss> };
type RejectedTelemetry = ObservationLoss & Readonly<{ partition: string }>;
export type CaptureQuotaRefusal = { accepted: false; code: typeof QUOTA_EXCEEDED; storageFull: true };
type CaptureWriteRefusal = CaptureQuotaRefusal | { accepted: false; code: string; storageFull?: never };
type CaptureWriteResult = { accepted: true; changedTraceIds: readonly string[] } | CaptureWriteRefusal;

function readWriteRefusal(error: unknown): CaptureWriteRefusal {
 const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'action_failed';
 return code === QUOTA_EXCEEDED ? { accepted: false, code, storageFull: true } : { accepted: false, code };
}
/** One persistence batch at a time. Only request-bound work can wait for the writer. */
export function createCaptureIngest(
 write: (events: readonly CaptureEvent[], coverageChangesAfterCommit?: () => Iterable<string>) => Promise<readonly string[]>,
 publish: (partitions: readonly string[]) => void = () => {},
 readRetainedCoverage?: (partition: string) => Promise<PartitionCoverage | undefined>,
 quotaCoverage?: Awaited<ReturnType<typeof openCaptureQuotaCoverage>>,
 reportCheckpointFailure?: () => void,
) {
 let pending: Promise<void> | null = null;
 let nextBatch: PendingCaptureBatch | null = null;
 let pendingBytes = 0;
 const partitions = new Map<string, PartitionCoverage>();
 const dirtyPartitions = new Set<string>();
 const coverageLoads = new Map<string, Promise<void>>();
 function loadCoverage(partition: string): Promise<void> | undefined {
  if (!readRetainedCoverage) return;
  const active = coverageLoads.get(partition);
  if (active) return active;
  const loading = readRetainedCoverage(partition).then(retained => {
   if (coverageLoads.get(partition) !== loading) return;
   const checkpoint = quotaCoverage?.entry(partition);
   const checkpointIsNewer = checkpoint !== undefined &&
    checkpoint.coverage.lostObservations > (retained?.coverage.lostObservations ?? 0);
   // A checkpoint keeps no time; everything up to now may be missing.
   const baseline = checkpointIsNewer ? { ...checkpoint, lastLossAt: Date.now() } : retained;
   if (!baseline) return;
   const current = partitions.get(partition);
   // Native observation loss may arrive while the retained marker is being read.
   partitions.set(partition, current ? {
    ...current,
    physicalRootIdentity: current.physicalRootIdentity ?? baseline.physicalRootIdentity,
    coverage: { ...current.coverage, lostObservations: baseline.coverage.lostObservations + current.coverage.lostObservations },
   } : baseline);
   if (checkpointIsNewer) dirtyPartitions.add(partition);
  }).catch(error => {
   if (coverageLoads.get(partition) === loading) coverageLoads.delete(partition);
   throw error;
  });
  coverageLoads.set(partition, loading);
  return loading;
 }
 function coverage(partition?: string): CaptureCoverage {
  if (partition !== undefined) return partitions.get(partition)?.coverage ?? { lostObservations: 0, reason: null };
  let lostObservations = 0;
  let reason: string | null = null;
  for (const entry of partitions.values()) {
   lostObservations += entry.coverage.lostObservations;
   reason = entry.coverage.reason;
  }
  return { lostObservations, reason };
 }
 function addLoss(counts: ReadonlyMap<string, ObservationLoss>, cause: string, fullStore?: CaptureStore) {
  const lastLossAt = Date.now();
  for (const [partition, { count, physicalRootIdentity }] of counts) {
   const previous = partitions.get(partition);
   // Keep the latest cause last for the aggregate diagnostic view.
   partitions.delete(partition);
   partitions.set(partition, { physicalRootIdentity: physicalRootIdentity ?? previous?.physicalRootIdentity, lastLossAt,
    fullStores: fullStore ? new Set([...(previous?.fullStores ?? []), fullStore]) : previous?.fullStores,
    coverage: { lostObservations: (previous?.coverage.lostObservations ?? 0) + count, reason: cause } });
   dirtyPartitions.add(partition);
  }
 }
 function countLoss(counts: Map<string, ObservationLoss>, events: readonly CaptureEvent[], start = 0) {
  for (let index = start; index < events.length; index++) {
   const event = events[index]!;
   const previous = counts.get(event.worktree);
   counts.set(event.worktree, { count: (previous?.count ?? 0) + 1,
    physicalRootIdentity: event.physicalRootIdentity ?? previous?.physicalRootIdentity });
  }
 }
 function reportLoss(counts: ReadonlyMap<string, ObservationLoss>, cause: string) {
  addLoss(counts, cause);
  publish([...counts.keys()]);
 }
 async function reportQuotaLoss(counts: ReadonlyMap<string, ObservationLoss>, store: CaptureStore) {
  addLoss(counts, QUOTA_EXCEEDED, store);
  if (quotaCoverage) {
   try {
    await Promise.all([...counts.keys()].map(loadCoverage));
    await quotaCoverage.record([...counts.keys()].map(partition => {
     const { coverage, physicalRootIdentity } = partitions.get(partition)!;
     return { partition, coverage, physicalRootIdentity };
    }));
   } catch { reportCheckpointFailure?.(); }
  }
  publish([...counts.keys()]);
 }
 function recoverWrite(partition: string, store: CaptureStore): boolean {
  const current = partitions.get(partition);
  if (!current?.fullStores?.has(store)) return false;
  const fullStores = new Set(current.fullStores);
  fullStores.delete(store);
  partitions.set(partition, { ...current, fullStores });
  return true;
 }
 async function persist(events: readonly CaptureEvent[], rejected?: RejectedTelemetry): Promise<CaptureWriteResult> {
  if (rejected) addLoss(new Map([[rejected.partition, rejected]]), 'invalid_telemetry');
  if (!events.length && rejected) {
   publish([rejected.partition]);
   return { accepted: true, changedTraceIds: [] };
  }
  if (!events.length && !dirtyPartitions.size) return { accepted: true, changedTraceIds: [] };
  // Accepted and rejected records share the admitted OTLP partition. On failure,
  // reportLoss publishes the loss for that same partition.
  try {
   if (quotaCoverage?.hasEntries() && events.length) {
    const recovering = new Set(events.map(event => event.worktree).filter(partition => quotaCoverage.entry(partition)));
    if (recovering.size) await Promise.all([...recovering].map(loadCoverage));
   }
   const dirty = [...dirtyPartitions];
   if (dirty.length) await Promise.all(dirty.map(loadCoverage));
   const snapshots = dirty.map(partition => ({ partition, snapshot: partitions.get(partition)! }));
   const markers: CaptureEvent[] = snapshots.map(({ partition, snapshot }) => ({ id: 'coverage', worktree: partition, kind: 'coverage', source: 'capture', at: snapshot.lastLossAt,
    physicalRootIdentity: snapshot.physicalRootIdentity, detail: snapshot.coverage }));
   const changedTraceIds = await write(markers.length ? [...events, ...markers] : events, partitions.size ? () => {
    // A loss arriving while this batch commits belongs to the next snapshot.
    for (const { partition, snapshot } of snapshots) {
     if (partitions.get(partition) === snapshot) dirtyPartitions.delete(partition);
    }
    // Report recovery with the committed observations. Flushing a gap marker
    // for a different partition does not indicate that its capture resumed.
    const changed = new Set<string>(rejected ? [rejected.partition] : []);
    for (const event of events) {
     if (event.kind !== 'coverage' && recoverWrite(event.worktree, 'capture')) changed.add(event.worktree);
    }
    return changed;
   } : undefined);
   // SQLite now holds these absolute snapshots. Clearing a checkpoint after this
   // commit is safe even if a newer in-memory loss arrived during the write.
   await quotaCoverage?.discard(snapshots.map(({ partition }) => partition)).catch(() => reportCheckpointFailure?.());
   return { accepted: true, changedTraceIds };
  } catch (error: unknown) {
   const refusal = readWriteRefusal(error);
   if (events.length) {
    const counts = new Map<string, ObservationLoss>();
    countLoss(counts, events);
    if (refusal.storageFull) await reportQuotaLoss(counts, 'capture');
    else reportLoss(counts, refusal.code);
   }
   return refusal;
  }
 }
 function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = (pending ?? Promise.resolve()).then(operation).finally(() => {
   if (pending === settled) pending = null;
  });
  const settled = result.then(() => {}, () => {});
  pending = settled;
  return result;
 }
 return {
  /** Called inside the exclusive writer. */
  write: persist,
  /** The relay never waits. Only adjacent offers can share a queue slot. */
  offer(events: readonly CaptureEvent[]): boolean {
   if (!events.length) return true;
   if (!pending) {
    void enqueue(() => persist(events));
    return true;
   }
   if (!nextBatch) {
    const batch: PendingCaptureBatch = { events: [], bytes: 0, overflow: new Map() };
    nextBatch = batch;
    void enqueue(() => {
     if (nextBatch === batch) nextBatch = null;
     pendingBytes -= batch.bytes;
     if (batch.overflow.size) reportLoss(batch.overflow, 'next_batch_overflow');
     return persist(batch.events);
    });
   }
   let retained = 0;
   for (const event of events) {
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (pendingBytes + bytes > MAXIMUM_PENDING_CAPTURE_BYTES) break;
    nextBatch.events.push(event);
    nextBatch.bytes += bytes;
    pendingBytes += bytes;
    retained++;
   }
   if (retained === events.length) return true;
   // Account for overflow at this slot so a preceding Clear cannot erase it.
   countLoss(nextBatch.overflow, events, retained);
   return false;
  },
  coverage,
  /** With `since`, only a loss that can touch a window starting there counts. */
  async readCoverage(partition: string, since?: number): Promise<CaptureCoverage> {
   await loadCoverage(partition);
   const lastLossAt = partitions.get(partition)?.lastLossAt;
   if (since !== undefined && lastLossAt !== undefined && lastLossAt < since) return { lostObservations: 0, reason: null };
   return coverage(partition);
  },
  storageFull: (partition: string): boolean => (partitions.get(partition)?.fullStores?.size ?? 0) > 0,
  async writeAnalytics(partition: string, count: number, write: () => Promise<{ accepted: number }>) {
   try {
    const result = await write();
    if (result.accepted > 0 && recoverWrite(partition, 'analytics')) publish([partition]);
    return result;
   } catch (error) {
    const refusal = readWriteRefusal(error);
    if (!refusal.storageFull) throw error;
    // Both stores share the existing coverage checkpoint queue. Analytics
    // writes themselves stay independent of the Capture transaction queue.
    await enqueue(() => reportQuotaLoss(new Map([[partition, { count }]]), 'analytics'));
    return refusal;
   }
  },
  recordLoss(partition: string, cause: string, count = 1, physicalRootIdentity?: string) {
   addLoss(new Map([[partition, { count, physicalRootIdentity }]]), cause);
   publish([partition]);
  },
  pendingWorktreePartitions(physicalRoot: string): string[] {
   const keys = new Set([...dirtyPartitions].filter(partition => partitions.get(partition)?.physicalRootIdentity === physicalRoot));
   for (const checkpoint of quotaCoverage?.entries() ?? []) {
    if (checkpoint.physicalRootIdentity === physicalRoot) keys.add(checkpoint.partition);
   }
   return [...keys];
  },
  forgetWorktreeCoverage(partition: string) { coverageLoads.delete(partition); },
  forgetRetainedCoverage(partitionKeys: readonly string[]) {
   for (const partition of partitionKeys) {
    if (dirtyPartitions.has(partition) || partitions.get(partition)?.fullStores?.size) continue;
    partitions.delete(partition);
    coverageLoads.delete(partition);
   }
  },
  /** Called after the owner's successful scoped clear, with its pre-clear snapshot. */
  async clearCoverage(partition: string, previousLostCount: number) {
   if (quotaCoverage) await quotaCoverage.discard([partition]);
   const current = partitions.get(partition);
   if (!current || !previousLostCount) return;
   const remaining = current.coverage.lostObservations - previousLostCount;
   if (remaining) {
    partitions.set(partition, { ...current, fullStores: undefined, coverage: { ...current.coverage, lostObservations: remaining } });
    dirtyPartitions.add(partition);
   } else {
    partitions.delete(partition);
    dirtyPartitions.delete(partition);
   }
   publish([partition]);
  },
  settled(): Promise<void> { return pending ?? Promise.resolve(); },
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
   // An admitted request closes the preceding wire batch to further offers.
   nextBatch = null;
   return enqueue(operation);
  },
 };
}
