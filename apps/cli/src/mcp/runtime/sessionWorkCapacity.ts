import { isDeepStrictEqual } from 'node:util';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionTargetUnavailable } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeSessionTargetV1, type SessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { forgetSessionWorkflowWorkCapacityV1, readSessionWorkCapacityV1, retainSessionWorkflowWorkCapacityApprovalV1, type SessionWorkCapacityAdmissionV1, type SessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';

type Reservation = { references: number };
type ReadFinishedWorkflowLoans = (runIds: readonly string[], approvalArtifactIds?: SessionWorkCapacityV1['workflowApprovalArtifactIds']) =>
  Promise<ReadonlySet<string>>;
type WorkflowLoanAttempt = { references: number; mayReturn: boolean };
type Admission = Readonly<{
  capacity: SessionWorkCapacityAdmissionV1 | undefined;
  reservation: Reservation | undefined;
  loanAttempt?: WorkflowLoanAttempt;
}>;
type Start = (capacity?: SessionWorkCapacityAdmissionV1, onStarted?: () => void) => Promise<ActionExecuteResult>;

function exhaustedCapacity(workflowShares: SessionWorkCapacityAdmissionV1['workflowShares']): SessionWorkCapacityAdmissionV1 {
  const held = Object.entries(workflowShares ?? {}).filter(([, share]) => share > 0);
  return { freePlaces: 0, ...(held.length > 0 ? { workflowShares: Object.fromEntries(held) } : {}) };
}

type Send = (capacity?: SessionWorkCapacityAdmissionV1) => Promise<ActionExecuteResult>;

/** An undefined list leaves relationship and filter recipients to the Send executor. */
function readNamedHelpers(places: Readonly<Record<string, boolean>>, target: SessionTargetV1, leadSessionId: string): readonly string[] | undefined {
  const ids = Object.keys(places);
  if (typeof target === 'string') {
    if (Object.hasOwn(places, target)) return [target];
    const started = ids.filter(id => id.startsWith(target));
    return started.length === 1 ? started : [];
  }
  if (target.selector === 'self') return target.of && Object.hasOwn(places, target.of) ? [target.of] : [];
  if (target.selector === 'workers' && !target.recursive && (target.of === undefined || target.of === leadSessionId)) return ids;
  if (target.selector !== 'sessions') return undefined;
  const named = new Set(target.addresses.map(({ sessionId }) => sessionId));
  return ids.filter(id => named.has(id));
}

class SessionWorkCapacity {
  private readonly loanAttempts = new Map<string, WorkflowLoanAttempt>();
  private nextAdmission = Promise.resolve();
  private readonly starting = new Map<string | symbol, Reservation>();
  private readonly sending = new Map<string, Reservation>();

  private serializeAdmission<T>(read: () => Promise<T>): Promise<T> {
    const admission = this.nextAdmission.then(read);
    this.nextAdmission = admission.then(() => undefined, () => undefined);
    return admission;
  }

  private async readCurrentLimit(client: HappyMcpSessionClient, readFinished: ReadFinishedWorkflowLoans, runId?: string) {
    const current = readSessionWorkCapacityV1(client.getMetadataSnapshot?.());
    if (current?.limit != null && current.workflowShares && Object.keys(current.workflowShares).length > 0) {
      const approvalArtifactIds = current.workflowApprovalArtifactIds;
      const candidates = Object.keys(current.workflowShares).filter(id => id !== runId && !this.loanAttempts.has(id));
      const finished = await readFinished(candidates, approvalArtifactIds);
      if (finished.size > 0) {
        await client.updateMetadata(metadata => {
          const latest = readSessionWorkCapacityV1(metadata)?.workflowApprovalArtifactIds;
          const unchanged = new Set([...finished].filter(id => isDeepStrictEqual(latest?.[id], approvalArtifactIds?.[id])));
          return forgetSessionWorkflowWorkCapacityV1(metadata, unchanged);
        });
      }
      return readSessionWorkCapacityV1(client.getMetadataSnapshot?.());
    }
    return current;
  }

  private beginLoanAttempt(runId: string, mayReturn: boolean): WorkflowLoanAttempt {
    const attempt = this.loanAttempts.get(runId) ?? { references: 0, mayReturn };
    attempt.references++;
    this.loanAttempts.set(runId, attempt);
    return attempt;
  }

  private async readManagedPlaces(client: HappyMcpSessionClient, signal: AbortSignal | undefined) {
    // Capture reservations before the Home read. An Action can settle while that snapshot is in flight.
    const occupied = new Set(this.sending.keys());
    const snapshot = client.readManagedSessionWorkCapacity
      ? await client.readManagedSessionWorkCapacity(signal)
      : { working: await client.readWorkingManagedSessionCount?.(signal), places: undefined };
    if (!snapshot) return null;
    if (!snapshot.places) return { count: snapshot.working, places: undefined, occupied };
    for (const [id, takesPlace] of Object.entries(snapshot.places)) {
      if (takesPlace) occupied.add(id);
    }
    return { count: occupied.size, places: snapshot.places, occupied };
  }

  private unclaimedPlaces(limit: number, shares: SessionWorkCapacityAdmissionV1['workflowShares']): number {
    return limit - Object.values(shares ?? {}).reduce((sum, share) => sum + share, 0) - this.starting.size;
  }

  async send(
    client: HappyMcpSessionClient,
    target: SessionTargetV1,
    signal: AbortSignal | undefined,
    send: Send,
    readFinished: ReadFinishedWorkflowLoans,
  ): Promise<ActionExecuteResult> {
    let normalizedTarget: SessionTargetV1;
    try { normalizedTarget = normalizeSessionTargetV1(target); }
    catch { return send(); } // The Send executor reports malformed selector shorthands.
    const admission = await this.serializeAdmission(async () => {
      const current = await this.readCurrentLimit(client, readFinished);
      if (current?.limit == null) return { ok: true as const, helpers: [], capacity: undefined };
      const unclaimed = this.unclaimedPlaces(current.limit, current.workflowShares);
      const projection = await this.readManagedPlaces(client, signal);
      if (signal?.aborted || !projection) return actionTargetUnavailable('work_capacity_unavailable');
      const { count, places, occupied } = projection;
      const named = places ? readNamedHelpers(places, normalizedTarget, client.sessionId) : [];
      const helpers = named ?? [];
      const resting = (named ?? Object.keys(places ?? {})).filter(id => !occupied.has(id));
      if (resting.length > 0) {
        const activeRuns = client.readActiveExecutionRunCount?.();
        if (count == null || activeRuns === undefined) return actionTargetUnavailable('work_capacity_unavailable');
        const freePlaces = Math.max(0, unclaimed - count - activeRuns);
        if (named === undefined) {
          return { ok: true as const, helpers, capacity: {
            freePlaces, restingHelpers: { serverId: client.getServerBinding().serverId, sessionIds: resting },
          } };
        }
        if (freePlaces < resting.length) {
          return { ok: false as const, effectAttempted: false, errorCode: 'work_capacity_exhausted',
            error: readWorkflowOperationProblemCopyV1('work_capacity_exhausted').text };
        }
      }
      for (const id of helpers) {
        const reservation = this.sending.get(id) ?? { references: 0 };
        this.sending.set(id, reservation);
        reservation.references++;
      }
      return { ok: true as const, helpers, capacity: undefined };
    }).catch(() => actionTargetUnavailable('work_capacity_unavailable'));
    if (!admission.ok) return admission;
    try {
      return await send(admission.capacity);
    } finally {
      for (const id of admission.helpers) {
        const reservation = this.sending.get(id);
        if (reservation && --reservation.references === 0) this.sending.delete(id);
      }
    }
  }

  async execute(
    client: HappyMcpSessionClient,
    key: string | symbol,
    signal: AbortSignal | undefined,
    start: Start,
    readFinished: ReadFinishedWorkflowLoans,
    runId?: string,
  ): Promise<ActionExecuteResult> {
    const admission = this.serializeAdmission(async (): Promise<Admission | null> => {
      const current = await this.readCurrentLimit(client, readFinished, runId);
      if (current?.limit == null) return { capacity: undefined, reservation: undefined };
      const heldShare = runId === undefined ? undefined : current.workflowShares?.[runId];
      if (runId && heldShare !== undefined) {
        return { capacity: { freePlaces: heldShare, requestedPlaces: heldShare }, reservation: undefined,
          loanAttempt: this.beginLoanAttempt(runId, false) };
      }
      const repeated = this.starting.get(key);
      if (repeated) {
        repeated.references++;
        return { capacity: { freePlaces: 1 }, reservation: repeated };
      }
      const unclaimed = this.unclaimedPlaces(current.limit, current.workflowShares);
      if (unclaimed <= 0) return { capacity: exhaustedCapacity(current.workflowShares), reservation: undefined };
      const occupiedSessions = (await this.readManagedPlaces(client, signal))?.count;
      const activeRuns = client.readActiveExecutionRunCount?.();
      if (occupiedSessions == null || activeRuns === undefined || signal?.aborted) return null;
      const freePlaces = Math.max(0, unclaimed - occupiedSessions - activeRuns);
      if (freePlaces === 0) return { capacity: exhaustedCapacity(current.workflowShares), reservation: undefined };
      if (runId) {
        let capacity: SessionWorkCapacityAdmissionV1 | undefined = exhaustedCapacity(current.workflowShares);
        let granted = false;
        await client.updateMetadata(metadata => {
          granted = false;
          const latest = readSessionWorkCapacityV1(metadata);
          if (signal?.aborted) {
            capacity = exhaustedCapacity(latest?.workflowShares);
            return metadata;
          }
          if (latest?.limit == null) {
            capacity = undefined;
            return metadata;
          }
          const existing = latest.workflowShares?.[runId];
          if (existing !== undefined) {
            capacity = { freePlaces: existing, requestedPlaces: existing };
            return metadata;
          }
          const share = this.unclaimedPlaces(latest.limit, latest.workflowShares) - occupiedSessions - activeRuns;
          if (share <= 0) {
            capacity = exhaustedCapacity(latest.workflowShares);
            return metadata;
          }
          capacity = { freePlaces: share, requestedPlaces: share };
          granted = true;
          return { ...metadata, workCapacityV1: { ...latest,
            workflowShares: { ...latest.workflowShares, [runId]: share },
          } };
        });
        const loanAttempt = capacity?.requestedPlaces === undefined ? undefined : this.beginLoanAttempt(runId, granted);
        return { capacity, reservation: undefined, loanAttempt };
      }
      const reservation = { references: 1 };
      this.starting.set(key, reservation);
      return { capacity: { freePlaces }, reservation };
    });
    const admitted = await admission.catch(() => null);
    if (!admitted) return actionTargetUnavailable('work_capacity_unavailable');
    let reservation = admitted.reservation;
    let approvalArtifactId: string | undefined;
    const release = () => {
      if (!reservation) return;
      if (--reservation.references === 0) this.starting.delete(key);
      reservation = undefined;
    };
    try {
      const result = await start(admitted.capacity, release);
      // A refused start can return its loan. An uncertain result or an Ask preserves it.
      if (admitted.loanAttempt && (result.ok || result.effectAttempted !== false || result.errorCode === 'approval_request_created')) {
        admitted.loanAttempt.mayReturn = false;
      }
      if (runId && result.ok) {
        const ask = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
        if (ask.success && ask.data.actionId === WORKFLOW_RUN_START_ACTION_ID_V1) approvalArtifactId = ask.data.artifactId;
      }
      return result;
    } catch (error) {
      if (admitted.loanAttempt) admitted.loanAttempt.mayReturn = false;
      throw error;
    } finally {
      const attempt = admitted.loanAttempt;
      if (runId && (attempt || approvalArtifactId)) {
        const artifactId = approvalArtifactId;
        // Keep the initiating Action's typed result if the metadata write fails.
        await this.serializeAdmission(async () => {
          let mayReturn = false;
          if (attempt && --attempt.references === 0) {
            this.loanAttempts.delete(runId);
            mayReturn = attempt.mayReturn;
          }
          if (artifactId) {
            await client.updateMetadata(metadata => retainSessionWorkflowWorkCapacityApprovalV1(metadata, { runId, artifactId }));
          } else if (mayReturn) {
            await client.updateMetadata(metadata => forgetSessionWorkflowWorkCapacityV1(metadata, new Set([runId])));
          }
        }).catch(() => undefined);
      }
      release();
    }
  }
}

// Every MCP exchange for the Session host uses the same local RPC owner.
const capacityByHost = new WeakMap<HappyMcpSessionClient['rpcHandlerManager'], SessionWorkCapacity>();

function capacityFor(client: HappyMcpSessionClient): SessionWorkCapacity {
  let capacity = capacityByHost.get(client.rpcHandlerManager);
  if (!capacity) {
    capacity = new SessionWorkCapacity();
    capacityByHost.set(client.rpcHandlerManager, capacity);
  }
  return capacity;
}

export function withSessionWorkCapacity(
  client: HappyMcpSessionClient,
  creationKey: string | undefined,
  signal: AbortSignal | undefined,
  start: Start,
  readFinished: ReadFinishedWorkflowLoans,
  workflowRunId?: string,
): Promise<ActionExecuteResult> {
  if (readSessionWorkCapacityV1(client.getMetadataSnapshot?.())?.limit == null) return start();
  return capacityFor(client).execute(client, creationKey ?? Symbol(), signal, start, readFinished, workflowRunId);
}

export function withManagedMessageWorkCapacity(
  client: HappyMcpSessionClient,
  target: SessionTargetV1,
  signal: AbortSignal | undefined,
  send: Send,
  readFinished: ReadFinishedWorkflowLoans,
): Promise<ActionExecuteResult> {
  if (!client.readManagedSessionWorkCapacity || readSessionWorkCapacityV1(client.getMetadataSnapshot?.())?.limit == null) return send();
  return capacityFor(client).send(client, target, signal, send, readFinished);
}
