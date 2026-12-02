import { OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES } from '../otlp/types.js';
import type { CaptureEvent } from './capture.js';

// Budget one resident Capture payload, using the existing collector batch byte budget.
const MAXIMUM_PENDING_CAPTURE_BYTES = OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES;

export type CaptureCoverage = Readonly<{ lostObservations: number; reason: string | null }>;
type WorktreeIdentity = Pick<CaptureEvent, 'physicalRootIdentity'>;
type PartitionCoverage = Readonly<{ coverage: CaptureCoverage; storageFull?: boolean }> & WorktreeIdentity;
type ObservationLoss = Readonly<{ count: number }> & WorktreeIdentity;
type PendingCaptureBatch = { events: CaptureEvent[]; bytes: number; overflow: Map<string, ObservationLoss> };
type RejectedTelemetry = ObservationLoss & Readonly<{ partition: string }>;
type CaptureWriteResult = { accepted: true; changedTraceIds: readonly string[] } | { accepted: false; code: string; storageFull?: true };
/** One persistence batch at a time. Only request-bound work can wait for the writer. */
export function createCaptureIngest(
 write: (events: readonly CaptureEvent[], coverageChangesAfterCommit?: () => Iterable<string>) => Promise<readonly string[]>,
 publish: (partitions: readonly string[]) => void = () => {},
 retainedCoverage: readonly (PartitionCoverage & { partition: string })[] = [],
) {
 let pending: Promise<void> | null = null;
 let nextBatch: PendingCaptureBatch | null = null;
 let pendingBytes = 0;
 const partitions = new Map<string, PartitionCoverage>(retainedCoverage.map(({ partition, ...marker }) => [partition, marker]));
 const dirtyPartitions = new Set<string>();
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
 function addLoss(counts: ReadonlyMap<string, ObservationLoss>, cause: string, storageFull?: boolean) {
  for (const [partition, { count, physicalRootIdentity }] of counts) {
   const previous = partitions.get(partition);
   // Keep the latest cause last for the aggregate diagnostic view.
   partitions.delete(partition);
   partitions.set(partition, { physicalRootIdentity: physicalRootIdentity ?? previous?.physicalRootIdentity,
    storageFull: storageFull ?? previous?.storageFull,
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
 function reportLoss(counts: ReadonlyMap<string, ObservationLoss>, cause: string, storageFull?: boolean) {
  addLoss(counts, cause, storageFull);
  publish([...counts.keys()]);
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
  const snapshots = [...dirtyPartitions].map(partition => ({ partition, snapshot: partitions.get(partition)! }));
  const at = Date.now();
  const markers: CaptureEvent[] = snapshots.map(({ partition, snapshot }) => ({ id: 'coverage', worktree: partition, kind: 'coverage', source: 'capture', at,
   physicalRootIdentity: snapshot.physicalRootIdentity, detail: snapshot.coverage }));
  try {
   const changedTraceIds = await write(markers.length ? [...events, ...markers] : events, partitions.size ? () => {
    // A loss arriving while this batch commits belongs to the next snapshot.
    for (const { partition, snapshot } of snapshots) {
     if (partitions.get(partition) === snapshot) dirtyPartitions.delete(partition);
    }
    // Report recovery with the committed observations. Flushing a gap marker
    // for a different partition does not indicate that its capture resumed.
    const changed = new Set<string>(rejected ? [rejected.partition] : []);
    for (const event of events) {
     const current = partitions.get(event.worktree);
     if (event.kind === 'coverage' || !current?.storageFull) continue;
     partitions.set(event.worktree, { ...current, storageFull: false });
     changed.add(event.worktree);
    }
    return changed;
   } : undefined);
   return { accepted: true, changedTraceIds };
  } catch (error: unknown) {
   const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'action_failed';
   const storageFull = code === 'daemon_database_quota_exceeded';
   if (events.length) {
    const counts = new Map<string, ObservationLoss>();
    countLoss(counts, events);
    reportLoss(counts, code, storageFull);
   }
   return storageFull ? { accepted: false, code, storageFull } : { accepted: false, code };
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
  storageFull: (partition: string): boolean => partitions.get(partition)?.storageFull === true,
  recordLoss(partition: string, cause: string, count = 1, physicalRootIdentity?: string) {
   addLoss(new Map([[partition, { count, physicalRootIdentity }]]), cause);
   publish([partition]);
  },
  pendingWorktreePartitions(physicalRoot: string): string[] {
   return [...dirtyPartitions].filter(partition => partitions.get(partition)?.physicalRootIdentity === physicalRoot);
  },
  /** Called after the owner's successful scoped clear, with its pre-clear snapshot. */
  clearCoverage(partition: string, previousLostCount: number) {
   const current = partitions.get(partition);
   if (!current || !previousLostCount) return;
   const remaining = current.coverage.lostObservations - previousLostCount;
   if (remaining) {
    partitions.set(partition, { ...current, storageFull: false, coverage: { ...current.coverage, lostObservations: remaining } });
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
