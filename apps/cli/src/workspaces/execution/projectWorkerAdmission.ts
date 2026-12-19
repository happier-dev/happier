import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import type { MachineFinitePolicyGetResultV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import { PROJECT_WORKER_WAITING_FOR_MEMORY_MONITORING_PHASE_V1, type FiniteAdmissionV1, type ProjectWorkerDependencyV1,
  type ProjectWorkerMemoryObservationV1, type WorkerLoadObservationV1 } from '@happier-dev/protocol/workspaces/projectWorkerExecutionV1';
import type { ProjectMemoryDemandV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectMemoryDemandV1';

import type { DaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';

export type ProjectWorkerDependency = Readonly<ProjectWorkerDependencyV1>;

/** Real preparation/process observations; uncertainty never proves settlement. */
export type ProjectWorkerReservationOutcome = Readonly<{
  kind: 'no_launch' | 'process_settled' | 'outcome_uncertain';
  result: ActionExecuteResult;
}>;
export type ProjectWorkerMemoryObservation = Readonly<ProjectWorkerMemoryObservationV1>;
export type ProjectWorkerFiniteEligibility = Readonly<{
  eligible: boolean;
  reason?: 'not_accepting' | 'draining' | 'memory_insufficient' | 'memory_unavailable' | 'policy_unavailable';
  canStartNow: boolean;
  load: WorkerLoadObservationV1;
  observedMemory?: ProjectWorkerMemoryObservation;
}>;
export type ProjectWorkerServiceEligibility = Readonly<{
  eligible: boolean;
  reason?: 'draining' | 'memory_insufficient' | 'memory_unavailable';
  load: WorkerLoadObservationV1;
  observedMemory?: ProjectWorkerMemoryObservation;
}>;
const monitoringOffProgress = Object.freeze({
  phase: PROJECT_WORKER_WAITING_FOR_MEMORY_MONITORING_PHASE_V1,
  label: 'Waiting — Monitoring Off',
});

export type ProjectWorkerAdmissionRequest = Readonly<{
  operationId: string;
  workspaceRefId: string;
  relationshipId?: string;
  /** Both endpoint bindings of each actual accepted Sync preparation edge. */
  relatedWorkspaces?: readonly Readonly<{ workspaceRefId: string; relationshipId?: string }>[];
  requesterAccountId?: string;
  memoryDemand?: ProjectMemoryDemandV1;
  signal: AbortSignal;
  accept(handle: Extract<FiniteAdmissionV1, { kind: 'accepted' }>): void;
  onQueue?(ahead: number, block?: typeof monitoringOffProgress): void;
  onReserved?(): void;
  onUnknown?(error: unknown): void;
  run(context: Readonly<{ signal: AbortSignal; phase(phase: 'copying' | 'setup' | 'running'): void; waitedInQueue?: boolean }>): Promise<ProjectWorkerReservationOutcome>;
}>;

type Entry = {
  request: ProjectWorkerAdmissionRequest;
  state: ProjectWorkerDependency['state'];
  waitedInQueue: boolean;
  block?: typeof monitoringOffProgress;
  bytes: number;
  relatedWorkspaces: NonNullable<ProjectWorkerAdmissionRequest['relatedWorkspaces']>;
  resolve(result: ActionExecuteResult): void;
  removeAbortListener(): void;
};

const hasWorkerSlot = (runAtMost: number | null, running: number): boolean => runAtMost === null || running < runAtMost;

function fitsWorkerMemory(bytes: number, observation: ProjectWorkerMemoryObservation, heldBytes: number): boolean {
  // Available memory already accounts for RSS. Compare declared reservations separately against total memory.
  return bytes <= observation.availableBytes && bytes <= observation.totalBytes - heldBytes;
}

const cancelled = (): ActionExecuteResult => ({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
const refused = (reason: Extract<FiniteAdmissionV1, { kind: 'not_accepted' }>['reason']): ActionExecuteResult => (
  { ok: true, result: { kind: 'not_accepted', reason } satisfies FiniteAdmissionV1 }
);

/** Process-local FIFO only. Action operations own identity/replay; the process owner owns settlement. */
export function createProjectWorkerAdmission(options: Readonly<{
  machineId: string;
  readPolicy: () => Promise<MachineFinitePolicyGetResultV1>;
  admissionDrain: DaemonAdmissionDrain;
  readMemory?: () => ProjectWorkerMemoryObservation | null;
  /** Held while work waits on memory; admission consumes only readings taken during the hold. */
  holdMemoryDemand?: (onSamplingChanged: () => void) => Readonly<{
    readFresh(): ProjectWorkerMemoryObservation | null;
    isMonitoringOff?(): boolean;
    release(): void;
  }>;
}>) {
  const entries = new Map<string, Entry>();
  const queue: Entry[] = [];
  const readMemory = options.readMemory ?? (() => null);
  let admissionTail: Promise<void> = Promise.resolve();
  let pumping: Promise<MachineFinitePolicyGetResultV1 | undefined> | null = null;
  let changedWhilePumping = false;
  let policyInvalidated = false;
  let headWaitsOnPolicy = false;
  let policyChangedDuringArrival = false;
  let activeCount = 0;
  let activeHeldBytes = 0;
  let queuedMemoryDemandCount = 0;
  let waitingOnMemory: ProjectWorkerMemoryObservation | null | undefined;
  let memoryHold: ReturnType<NonNullable<typeof options.holdMemoryDemand>> | null = null;

  function syncMemoryHold() {
    const waiting = queuedMemoryDemandCount > 0;
    if (waiting && !memoryHold) memoryHold = options.holdMemoryDemand?.(() => { void pumpQueue(); }) ?? null;
    else if (!waiting && memoryHold) { memoryHold.release(); memoryHold = null; }
  }
  async function readPolicy(): Promise<MachineFinitePolicyGetResultV1> {
    try { return await options.readPolicy(); } catch { return { status: 'unavailable' }; }
  }
  function memory(read: () => ProjectWorkerMemoryObservation | null = readMemory): ProjectWorkerMemoryObservation | null {
    try {
      const observation = read();
      return observation && Number.isSafeInteger(observation.totalBytes) && observation.totalBytes > 0
        && Number.isSafeInteger(observation.availableBytes) && observation.availableBytes >= 0
        && observation.availableBytes <= observation.totalBytes ? observation : null;
    } catch { return null; }
  }
  function observedLoad(policy: MachineFinitePolicyGetResultV1): WorkerLoadObservationV1 {
    return policy.status !== 'ready' ? { kind: 'unknown' } : {
      kind: 'known', running: activeCount, queued: queue.length,
      accepting: policy.policy.accepting && !options.admissionDrain.isQuiescing(), runAtMost: policy.policy.runAtMost,
    };
  }
  function assessMemory(memoryDemand?: ProjectMemoryDemandV1): Readonly<{
    reason?: 'memory_insufficient' | 'memory_unavailable';
    observedMemory?: ProjectWorkerMemoryObservation;
  }> {
    const observation = memory();
    if (!memoryDemand) return observation ? { observedMemory: observation } : {};
    if (!observation) return { reason: 'memory_unavailable' };
    if (memoryDemand.bytes > observation.totalBytes) return { reason: 'memory_insufficient', observedMemory: observation };
    return { observedMemory: observation };
  }
  function observeServiceEligibility(memoryDemand: ProjectMemoryDemandV1 | undefined,
    options: Readonly<{ includeLoad: false }>): Promise<Omit<ProjectWorkerServiceEligibility, 'load'>>;
  function observeServiceEligibility(memoryDemand?: ProjectMemoryDemandV1): Promise<ProjectWorkerServiceEligibility>;
  async function observeServiceEligibility(memoryDemand?: ProjectMemoryDemandV1,
    observation?: Readonly<{ includeLoad: false }>): Promise<Omit<ProjectWorkerServiceEligibility, 'load'> | ProjectWorkerServiceEligibility> {
    // Service admission consumes only live drain/memory. Finite policy is an
    // optional load projection; callers enforcing admission need no Home read.
    const policy = observation?.includeLoad === false ? undefined : await readPolicy();
    const assessment = options.admissionDrain.isQuiescing() ? { reason: 'draining' as const } : assessMemory(memoryDemand);
    const { reason } = assessment;
    return { eligible: reason === undefined, ...(reason ? { reason } : {}),
      ...(policy ? { load: observedLoad(policy) } : {}),
      ...('observedMemory' in assessment && assessment.observedMemory ? { observedMemory: assessment.observedMemory } : {}) };
  }
  async function assessAdmission(memoryDemand?: ProjectMemoryDemandV1) {
    const policy = await readPolicy();
    let reason: ProjectWorkerFiniteEligibility['reason'];
    let observedMemory: ProjectWorkerMemoryObservation | undefined;
    if (options.admissionDrain.isQuiescing()) reason = 'draining';
    else if (policy.status !== 'ready') reason = 'policy_unavailable';
    else if (!policy.policy.accepting) reason = 'not_accepting';
    else ({ reason, observedMemory } = assessMemory(memoryDemand));
    return { policy, reason, observedMemory };
  }
  function publishQueuePositions(fromIndex: number) {
    for (let ahead = fromIndex; ahead < queue.length; ahead += 1) {
      const entry = queue[ahead];
      entry.request.onQueue?.(ahead, entry.block);
    }
  }
  function markHeadWaiting(entry: Entry, block?: typeof monitoringOffProgress) {
    entry.waitedInQueue = true;
    if (entry.block === block) return;
    entry.block = block;
    entry.request.onQueue?.(0, block);
  }
  function finish(entry: Entry, result: ActionExecuteResult) {
    if (entries.get(entry.request.operationId) !== entry) return;
    const queuedIndex = entry.state === 'queued' ? queue.indexOf(entry) : -1;
    if (queuedIndex === 0) headWaitsOnPolicy = false;
    if (queuedIndex >= 0) {
      queue.splice(queuedIndex, 1);
      if (entry.bytes > 0) queuedMemoryDemandCount -= 1;
      syncMemoryHold();
    } else if (entry.state !== 'queued') {
      activeCount -= 1;
      activeHeldBytes -= entry.bytes;
    }
    entries.delete(entry.request.operationId);
    entry.removeAbortListener();
    entry.resolve(result);
    if (queuedIndex >= 0) publishQueuePositions(queuedIndex);
    if (queuedIndex <= 0 && queue.length > 0) void pumpQueue();
  }
  async function pump(initial?: { entry: Entry; policy: MachineFinitePolicyGetResultV1 }): Promise<MachineFinitePolicyGetResultV1 | undefined> {
    let lastPolicy: MachineFinitePolicyGetResultV1 | undefined;
    do {
      changedWhilePumping = false;
      policyInvalidated = false;
      waitingOnMemory = undefined;
      let passPolicy: MachineFinitePolicyGetResultV1 | undefined;
      while (queue.length) {
        const entry = queue[0];
        if (policyInvalidated) {
          policyInvalidated = false;
          passPolicy = undefined;
        }
        if (passPolicy === undefined) {
          // An empty queue's first arrival already read policy for this head.
          passPolicy = initial?.entry === entry ? initial.policy : await readPolicy();
          initial = undefined;
          if (policyInvalidated) {
            passPolicy = undefined;
            continue;
          }
        }
        const policy = passPolicy;
        if (queue[0] !== entry) continue;
        headWaitsOnPolicy = policy.status !== 'ready';
        if (policy.status !== 'ready') { markHeadWaiting(entry); break; }
        if (entry.request.signal.aborted) { finish(entry, cancelled()); continue; }
        if (!hasWorkerSlot(policy.policy.runAtMost, activeCount)) { markHeadWaiting(entry); break; }
        if (entry.bytes > 0) {
          const observation = memory(memoryHold ? memoryHold.readFresh : readMemory);
          // Execution-owner notifications/operation inspection can recover telemetry. Accepted custody stays put.
          if (!observation) {
            waitingOnMemory = null;
            markHeadWaiting(entry, memoryHold?.isMonitoringOff?.() ? monitoringOffProgress : undefined);
            break;
          }
          if (entry.bytes > observation.totalBytes) {
            finish(entry, { ok: false, errorCode: 'memory_insufficient', error: 'memory_insufficient' });
            continue;
          }
          if (!fitsWorkerMemory(entry.bytes, observation, activeHeldBytes)) {
            waitingOnMemory = observation;
            markHeadWaiting(entry);
            break;
          }
        }
        queue.shift();
        if (entry.bytes > 0) queuedMemoryDemandCount -= 1;
        syncMemoryHold();
        entry.state = 'reserved';
        activeCount += 1;
        activeHeldBytes += entry.bytes;
        entry.request.onReserved?.();
        publishQueuePositions(0);
        // No work has entered the preparation/process owner yet, so this is a proved no-launch cancellation.
        if (entry.request.signal.aborted) { finish(entry, cancelled()); continue; }
        void (async () => {
          try {
            const outcome = await entry.request.run({ signal: entry.request.signal, waitedInQueue: entry.waitedInQueue, phase: phase => {
              if (entries.get(entry.request.operationId) !== entry) return;
              entry.state = phase;
            } });
            if (outcome.kind === 'outcome_uncertain') {
              entry.request.onUnknown?.(outcome);
              return;
            }
            finish(entry, outcome.result);
          } catch (error) {
            // A rejected launch/stop may have produced descendants. It is not a process-terminal fact.
            entry.request.onUnknown?.(error);
          }
        })();
      }
      lastPolicy = !changedWhilePumping && !policyInvalidated ? passPolicy : undefined;
    } while (changedWhilePumping);
    return lastPolicy;
  }
  function pumpQueue(initial?: { entry: Entry; policy: MachineFinitePolicyGetResultV1 }): Promise<MachineFinitePolicyGetResultV1 | undefined> {
    changedWhilePumping = true;
    if (!pumping) {
      pumping = pump(initial).finally(() => {
        pumping = null;
        // A notification can arrive after pump exits but before this finalizer clears its promise.
        if (changedWhilePumping && queue.length) void pumpQueue();
      });
    }
    return pumping;
  }

  return Object.freeze({
    execute(request: ProjectWorkerAdmissionRequest): Promise<ActionExecuteResult> {
      // Preserve invocation order across asynchronous policy reads; the runner already coalesces operation requests.
      let resolve!: (result: ActionExecuteResult) => void;
      const result = new Promise<ActionExecuteResult>(accept => { resolve = accept; });
      admissionTail = admissionTail.then(async () => {
        if (request.signal.aborted) { resolve(cancelled()); return; }
        if (options.admissionDrain.isQuiescing()) { resolve(refused('draining')); return; }
        let assessment;
        do {
          policyChangedDuringArrival = false;
          assessment = await assessAdmission(request.memoryDemand);
          // A push can invalidate this read before the arrival joins the queue.
        } while (policyChangedDuringArrival && !request.signal.aborted);
        if (request.signal.aborted) { resolve(cancelled()); return; }
        if (assessment.reason === 'policy_unavailable') {
          resolve({ ok: false, errorCode: 'project_worker_policy_unavailable', error: 'project_worker_policy_unavailable' });
          return;
        }
        if (assessment.reason) { resolve(refused(assessment.reason)); return; }
        const bytes = request.memoryDemand?.bytes ?? 0;
        const relatedWorkspaces = [{ workspaceRefId: request.workspaceRefId,
          ...(request.relationshipId ? { relationshipId: request.relationshipId } : {}) }, ...(request.relatedWorkspaces ?? [])]
          .map(related => ({ workspaceRefId: related.workspaceRefId,
            ...(related.relationshipId ? { relationshipId: related.relationshipId } : {}) }));
        const waitedInQueue = queue.length > 0
          || (assessment.policy.status === 'ready' && !hasWorkerSlot(assessment.policy.policy.runAtMost, activeCount));
        const entry: Entry = { request, state: 'queued', waitedInQueue, bytes, relatedWorkspaces, resolve, removeAbortListener: () => undefined };
        const abort = () => { if (entry.state === 'queued') finish(entry, cancelled()); };
        request.signal.addEventListener('abort', abort, { once: true });
        entry.removeAbortListener = () => request.signal.removeEventListener('abort', abort);
        entries.set(request.operationId, entry);
        queue.push(entry);
        if (entry.bytes > 0) queuedMemoryDemandCount += 1;
        syncMemoryHold();
        request.accept({ kind: 'accepted', operationId: request.operationId, machineId: options.machineId,
          workspaceRefId: request.workspaceRefId });
        if (!request.signal.aborted) publishQueuePositions(queue.length - 1);
        const head = queue[0];
        // An arrival with a ready policy can recover an older head after a failed read.
        if (head && (head === entry || headWaitsOnPolicy)) void pumpQueue({ entry: head, policy: assessment.policy });
      }).catch(error => {
        // Pre-acceptance failures cannot acquire a reservation. Accepted callback failures leave custody intact.
        if (!entries.has(request.operationId)) resolve({ ok: false, errorCode: 'project_worker_admission_failed',
          error: error instanceof Error ? error.message : 'project_worker_admission_failed' });
      });
      return result;
    },
    notifyChanged(reason: 'state' | 'memory' = 'state'): Promise<void> {
      if (reason === 'memory') {
        // Only a head blocked on memory can make progress because of a sample.
        if (waitingOnMemory === undefined) return (pumping ?? Promise.resolve()).then(() => undefined);
        const current = memory(memoryHold ? memoryHold.readFresh : readMemory);
        if (current?.availableBytes === waitingOnMemory?.availableBytes
          && current?.totalBytes === waitingOnMemory?.totalBytes) return (pumping ?? Promise.resolve()).then(() => undefined);
      } else {
        policyChangedDuringArrival = true;
        policyInvalidated = true;
      }
      return pumpQueue().then(() => undefined);
    },
    async observeFiniteEligibility(memoryDemand?: ProjectMemoryDemandV1): Promise<ProjectWorkerFiniteEligibility> {
      const { policy, reason, observedMemory } = await assessAdmission(memoryDemand);
      // Advisory inspection never pumps accepted work or acquires a reservation.
      const bytes = memoryDemand?.bytes ?? 0;
      const canStartNow = reason === undefined && policy.status === 'ready' && queue.length === 0
        && hasWorkerSlot(policy.policy.runAtMost, activeCount)
        && (bytes === 0 || (observedMemory !== undefined && fitsWorkerMemory(bytes, observedMemory, activeHeldBytes)));
      return { eligible: reason === undefined, canStartNow, ...(reason ? { reason } : {}), load: observedLoad(policy),
        ...(observedMemory ? { observedMemory } : {}) };
    },
    observeServiceEligibility,
    async load(): Promise<WorkerLoadObservationV1> {
      const policy = await pumpQueue();
      return observedLoad(policy && !changedWhilePumping && !policyInvalidated ? policy : await readPolicy());
    },
    dependencies(filter: Readonly<{ workspaceRefId?: string; relationshipId?: string; requesterAccountId?: string }> = {}): readonly ProjectWorkerDependency[] {
      return [...entries.values()].filter(entry => (filter.requesterAccountId === undefined || entry.request.requesterAccountId === filter.requesterAccountId)
        && entry.relatedWorkspaces.some(related => (filter.workspaceRefId === undefined || related.workspaceRefId === filter.workspaceRefId)
          && (filter.relationshipId === undefined || related.relationshipId === filter.relationshipId))).map(entry => {
        const relationshipId = filter.relationshipId ?? entry.request.relationshipId;
        return { operationId: entry.request.operationId, workspaceRefId: entry.request.workspaceRefId, state: entry.state,
          ...(relationshipId ? { relationshipId } : {}) };
      });
    },
  });
}

export type ProjectWorkerAdmission = ReturnType<typeof createProjectWorkerAdmission>;
