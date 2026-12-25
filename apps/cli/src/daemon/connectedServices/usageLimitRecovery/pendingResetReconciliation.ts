import { waitForAccountEncryptionObservation as waitForSharedOperation } from '@happier-dev/sync-client';
import type { ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import type { PendingResetStartBindingV1, TimedPendingResetStartV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { evaluatePendingResetStartReadinessV1, type PendingResetStartReadinessV1 } from '@happier-dev/protocol/sessions/pending/pendingResetStartReadinessV1';
import type { DurableBackoffRecoveryScheduler } from '../recoveryScheduler/DurableBackoffRecoveryScheduler';

export type PendingResetStartDemand = Readonly<{ localId: string; reset: PendingResetStartBindingV1 }>;
export type PendingResetStartSessionPorts = Readonly<{
  read: () => Promise<readonly PendingResetStartDemand[]>;
  readAuthority: (demand: PendingResetStartDemand) => Promise<boolean>;
  readWitness: (reset: PendingResetStartBindingV1) => Promise<ProviderAccountUsageSnapshotV1 | null>;
  readCurrent: (reset: PendingResetStartBindingV1) => Promise<ProviderAccountUsageSnapshotV1 | null>;
  release: (input: PendingResetStartDemand) => Promise<void>;
}>;
export type PendingResetStartRecoveryPorts = Readonly<{
  withSession: (sessionId: string, run: (ports: PendingResetStartSessionPorts) => Promise<void>, signal?: AbortSignal) => Promise<void>;
  /** Holds in other people's Sessions here, for one Session or all. They go by their time alone. */
  readTimed: (sessionId?: string) => Promise<readonly TimedPendingResetStartV1[]>;
  releaseTimed: (hold: TimedPendingResetStartV1) => Promise<void>;
  onError?: (error: unknown) => void;
}>;

type SessionReconciliation = {
  operation: Promise<void>;
  followup?: Promise<void>;
};

/** Pending owns persistence. This scheduler slice owns only retained demand and pre-release reads. */
export class PendingResetReconciliation {
  private disposed = false;
  private readonly demandKeys = new Map<string, Readonly<{ sessionId: string; localId: string }>>();
  private readonly timed = new Map<string, TimedPendingResetStartV1>();
  private readonly reconciliations = new Map<string, SessionReconciliation>();

  constructor(private readonly deps: Readonly<{
    nowMs: () => number;
    ports?: PendingResetStartRecoveryPorts;
    scheduler: Pick<DurableBackoffRecoveryScheduler<never>, 'clearDemand' | 'scheduleDemand'>;
  }>) {}

  dispose(): void {
    this.disposed = true;
    this.demandKeys.clear();
    this.timed.clear();
  }

  /** Whether the Home named any hold of another person. */
  async reconcileTimed(sessionId?: string, signal?: AbortSignal): Promise<boolean> {
    const ports = this.deps.ports;
    signal?.throwIfAborted();
    if (!ports || this.disposed) return false;
    const holds = await ports.readTimed(sessionId);
    signal?.throwIfAborted();
    if (this.disposed) return false;
    for (const [id, held] of this.timed) {
      if (sessionId !== undefined && held.sessionId !== sessionId) continue;
      this.deps.scheduler.clearDemand(held);
      this.timed.delete(id);
    }
    for (const hold of holds) {
      this.timed.set(JSON.stringify([hold.sessionId, hold.localId]), hold);
      await this.releaseTimedWhenDue(hold);
    }
    return holds.length > 0;
  }

  /** The own person's holds don't depend on this read, so its failure is only reported. */
  private async reconcileTimedOrReport(sessionId?: string, signal?: AbortSignal): Promise<boolean> {
    return await this.reconcileTimed(sessionId, signal).catch(error => {
      signal?.throwIfAborted();
      this.deps.ports?.onError?.(error);
      return false;
    });
  }

  private async releaseTimedWhenDue(hold: TimedPendingResetStartV1): Promise<void> {
    const ports = this.deps.ports;
    const id = JSON.stringify([hold.sessionId, hold.localId]);
    if (!ports || this.disposed || this.timed.get(id) !== hold) return;
    if (this.deps.nowMs() < hold.resetAtMs) {
      this.deps.scheduler.scheduleDemand({ key: hold, notBeforeMs: hold.resetAtMs, wake: () => { void this.releaseTimedWhenDue(hold); } });
      return;
    }
    this.timed.delete(id);
    try { await ports.releaseTimed(hold); } catch (error) {
      // The next quota tick or reconnect asks the Home again.
      if (!this.disposed && !this.timed.has(id)) this.timed.set(id, hold);
      ports.onError?.(error);
    }
  }

  async reconcile(sessionId: string, signal?: AbortSignal, hasPendingResetStartDemand?: boolean): Promise<void> {
    signal?.throwIfAborted();
    if (this.disposed || !this.deps.ports) return;
    if (hasPendingResetStartDemand && await this.reconcileTimedOrReport(sessionId, signal)) return;
    if (hasPendingResetStartDemand === false && !this.reconciliations.has(sessionId)
        && ![...this.demandKeys.values()].some(key => key.sessionId === sessionId)) return;
    const incumbent = this.reconciliations.get(sessionId);
    if (!incumbent) return await this.startReconciliation(sessionId, signal);
    // The incumbent belongs to another wake. A cancelled borrower must not
    // cancel its work or issue a follow-up.
    await (signal ? waitForSharedOperation(incumbent.operation, signal) : incumbent.operation);
    signal?.throwIfAborted();
    if (this.disposed) return;
    const followup = incumbent.followup ?? this.reconciliations.get(sessionId)?.operation;
    if (followup) {
      incumbent.followup = followup;
      return await (signal ? waitForSharedOperation(followup, signal) : followup);
    }
    // Every wake overlapping the same pass shares one new snapshot, even if it
    // finishes before a slower borrower resumes.
    incumbent.followup = this.startReconciliation(sessionId, signal);
    await incumbent.followup;
  }

  private startReconciliation(sessionId: string, signal?: AbortSignal): Promise<void> {
    const operation = this.reconcileOnce(sessionId, signal).finally(() => {
      if (this.reconciliations.get(sessionId)?.operation === operation) this.reconciliations.delete(sessionId);
    });
    this.reconciliations.set(sessionId, { operation });
    return operation;
  }

  async reconcileTracked(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if ([...this.timed.values()].some(hold => hold.resetAtMs <= this.deps.nowMs())) {
      await this.reconcileTimedOrReport(undefined, signal);
    }
    const sessionIds = new Set([...this.demandKeys.values()].map(key => key.sessionId));
    // Join issued releases in other Sessions before returning a cancelled preparation.
    const settled = await Promise.allSettled([...sessionIds].map(sessionId => this.reconcile(sessionId, signal)));
    for (const result of settled) if (result.status === 'rejected') throw result.reason;
  }

  private async readReadiness(session: PendingResetStartSessionPorts, { reset }: PendingResetStartDemand,
    signal?: AbortSignal): Promise<PendingResetStartReadinessV1> {
    const [witnessRead, currentRead] = await Promise.allSettled([
      session.readWitness(reset),
      (async () => {
        signal?.throwIfAborted();
        return await session.readCurrent(reset);
      })(),
    ]);
    signal?.throwIfAborted();
    if (witnessRead.status === 'rejected') throw witnessRead.reason;
    if (currentRead.status === 'rejected') throw currentRead.reason;
    return evaluatePendingResetStartReadinessV1({ reset, witness: witnessRead.value, current: currentRead.value,
      nowMs: this.deps.nowMs(), authorityCurrent: !this.disposed });
  }

  private async reconcileOnce(sessionId: string, signal?: AbortSignal): Promise<void> {
    const ports = this.deps.ports;
    if (!ports || this.disposed) return;
    await ports.withSession(sessionId, async session => {
      signal?.throwIfAborted();
      const rows = await session.read();
      signal?.throwIfAborted();
      if (this.disposed) return;
      const localIds = new Set(rows.map(row => row.localId));
      for (const [id, key] of this.demandKeys) {
        if (key.sessionId === sessionId && !localIds.has(key.localId)) {
          this.deps.scheduler.clearDemand(key);
          this.demandKeys.delete(id);
        }
      }
      for (const row of rows) {
        signal?.throwIfAborted();
        if (this.disposed) return;
        const id = JSON.stringify([sessionId, row.localId]);
        const key = this.demandKeys.get(id) ?? { sessionId, localId: row.localId };
        this.demandKeys.set(id, key);
        this.deps.scheduler.clearDemand(key);
        const authorityCurrent = await session.readAuthority(row);
        signal?.throwIfAborted();
        if (!authorityCurrent || this.disposed) continue;
        const readiness = await this.readReadiness(session, row, signal);
        if (readiness.status === 'waiting' && readiness.nextCheckAtMs !== undefined) {
          this.deps.scheduler.scheduleDemand({ key, notBeforeMs: readiness.nextCheckAtMs, wake: () => {
            void this.reconcile(sessionId).catch(error => ports.onError?.(error));
          } });
          continue;
        }
        if (readiness.status !== 'ready') continue;
        // Shared readiness also admits the next fresh comparable window after
        // a missed reset. Release the original row; never rebind its witness.
        // Release is an issued Pending mutation. Retain and join its settlement after cancellation.
        await session.release(row);
        if (this.disposed) return;
        this.demandKeys.delete(id);
      }
    }, signal);
  }
}
