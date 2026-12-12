import { isCancel } from 'axios';
import { waitForAccountEncryptionObservation as waitForSharedOperation } from '@happier-dev/sync-client';
import type { ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import type { PendingResetStartBindingV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { evaluatePendingResetStartReadinessV1 } from '@happier-dev/protocol/sessions/pending/pendingResetStartReadinessV1';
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
  onError?: (error: unknown) => void;
}>;

type SessionReconciliation = {
  operation: Promise<void>;
  signal?: AbortSignal;
  followup?: SessionReconciliation;
};

/** Pending owns persistence. This scheduler slice owns only retained demand and pre-release reads. */
export class PendingResetReconciliation {
  private disposed = false;
  private readonly demandKeys = new Map<string, Readonly<{ sessionId: string; localId: string }>>();
  private readonly reconciliations = new Map<string, SessionReconciliation>();

  constructor(private readonly deps: Readonly<{
    nowMs: () => number;
    ports?: PendingResetStartRecoveryPorts;
    scheduler: Pick<DurableBackoffRecoveryScheduler<never>, 'clearDemand' | 'scheduleDemand'>;
  }>) {}

  dispose(): void {
    this.disposed = true;
    this.demandKeys.clear();
  }

  async reconcile(sessionId: string, signal?: AbortSignal, hasPendingResetStartDemand?: boolean): Promise<void> {
    signal?.throwIfAborted();
    if (this.disposed || !this.deps.ports) return;
    if (hasPendingResetStartDemand === false && !this.reconciliations.has(sessionId)
        && ![...this.demandKeys.values()].some(key => key.sessionId === sessionId)) return;
    let incumbent = this.reconciliations.get(sessionId);
    if (!incumbent) return await this.startReconciliation(sessionId, signal).operation;
    await this.waitForReconciliation(incumbent, signal);
    for (;;) {
      signal?.throwIfAborted();
      if (this.disposed) return;
      const followup: SessionReconciliation | undefined = incumbent.followup ?? this.reconciliations.get(sessionId);
      if (!followup) {
        // Every overlapping wake shares this new snapshot, even if it finishes
        // before a slower waiter resumes. Each wake can start one pass.
        incumbent.followup = this.startReconciliation(sessionId, signal);
        return await incumbent.followup.operation;
      }
      incumbent.followup = followup;
      if (await this.waitForReconciliation(followup, signal)) return;
      // A cancelled owner leaves the fresh read owed to the other wakes.
      incumbent = followup;
    }
  }

  private async waitForReconciliation(pass: SessionReconciliation, signal?: AbortSignal): Promise<boolean> {
    try {
      await (signal ? waitForSharedOperation(pass.operation, signal) : pass.operation);
      return true;
    } catch (error) {
      signal?.throwIfAborted();
      // Preparation can return an Axios cancellation or the owning wake's reason.
      if (pass.signal?.aborted && (Object.is(error, pass.signal.reason) || isCancel(error))) return false;
      throw error;
    }
  }

  private startReconciliation(sessionId: string, signal?: AbortSignal): SessionReconciliation {
    const operation = this.reconcileOnce(sessionId, signal).finally(() => {
      if (this.reconciliations.get(sessionId)?.operation === operation) this.reconciliations.delete(sessionId);
    });
    const pass = { operation, signal };
    this.reconciliations.set(sessionId, pass);
    return pass;
  }

  async reconcileTracked(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const sessionIds = new Set([...this.demandKeys.values()].map(key => key.sessionId));
    // Join issued releases in other Sessions before returning a cancelled preparation.
    const settled = await Promise.allSettled([...sessionIds].map(sessionId => this.reconcile(sessionId, signal)));
    for (const result of settled) if (result.status === 'rejected') throw result.reason;
  }

  private async reconcileOnce(sessionId: string, signal?: AbortSignal): Promise<void> {
    const ports = this.deps.ports;
    if (!ports || this.disposed) return;
    let enteredSession = false;
    await ports.withSession(sessionId, async session => {
      enteredSession = true;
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
        const [witnessRead, currentRead] = await Promise.allSettled([
          session.readWitness(row.reset),
          (async () => {
            signal?.throwIfAborted();
            return await session.readCurrent(row.reset);
          })(),
        ]);
        signal?.throwIfAborted();
        if (witnessRead.status === 'rejected') throw witnessRead.reason;
        if (currentRead.status === 'rejected') throw currentRead.reason;
        const readiness = evaluatePendingResetStartReadinessV1({ reset: row.reset, witness: witnessRead.value, current: currentRead.value,
          nowMs: this.deps.nowMs(), authorityCurrent: !this.disposed });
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
    // Requester currentness can resolve false on cancellation before the Session read begins.
    if (!enteredSession) signal?.throwIfAborted();
  }
}
