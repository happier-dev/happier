import type { ActionExecuteResult } from '@happier-dev/protocol';
import { actionTargetUnavailable } from '@happier-dev/protocol/actions/actionExecutionResult';
import { forgetSessionWorkflowWorkCapacityV1, readSessionWorkCapacityV1, type SessionWorkCapacityAdmissionV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';

type Reservation = { references: number };
type ReadFinishedWorkflowLoans = (runIds: string[]) => Promise<ReadonlySet<string>>;
type WorkflowLoanAttempt = { references: number; mayReturn: boolean };
type Admission = Readonly<{
  capacity: SessionWorkCapacityAdmissionV1 | undefined;
  reservation: Reservation | undefined;
  loanAttempt?: WorkflowLoanAttempt;
}>;
type Start = (capacity?: SessionWorkCapacityAdmissionV1, onStarted?: () => void) => Promise<ActionExecuteResult>;

class SessionWorkCapacity {
  private readonly loanAttempts = new Map<string, WorkflowLoanAttempt>();
  private nextAdmission = Promise.resolve();
  private readonly starting = new Map<string | symbol, Reservation>();

  async execute(
    client: HappyMcpSessionClient,
    key: string | symbol,
    signal: AbortSignal | undefined,
    start: Start,
    readFinished: ReadFinishedWorkflowLoans,
    runId?: string,
  ): Promise<ActionExecuteResult> {
    const admission = this.nextAdmission.then(async (): Promise<Admission | null> => {
      let current = readSessionWorkCapacityV1(client.getMetadataSnapshot?.());
      if (current?.workflowShares && Object.keys(current.workflowShares).length > 0) {
        const finished = await readFinished(Object.keys(current.workflowShares).filter(id => id !== runId));
        if (finished.size > 0) await client.updateMetadata(metadata => forgetSessionWorkflowWorkCapacityV1(metadata, finished));
        current = readSessionWorkCapacityV1(client.getMetadataSnapshot?.());
      }
      if (!current) return { capacity: undefined, reservation: undefined };
      const heldShare = runId === undefined ? undefined : current.workflowShares?.[runId];
      if (runId && heldShare !== undefined) {
        const loanAttempt = this.loanAttempts.get(runId);
        if (loanAttempt) loanAttempt.references += 1;
        return { capacity: { freePlaces: heldShare, requestedPlaces: heldShare }, reservation: undefined, loanAttempt };
      }
      const repeated = this.starting.get(key);
      if (repeated) {
        repeated.references++;
        return { capacity: { freePlaces: 1 }, reservation: repeated };
      }
      const lent = Object.values(current.workflowShares ?? {}).reduce((sum, share) => sum + share, 0);
      const unclaimed = current.limit - lent - this.starting.size;
      if (unclaimed <= 0) return { capacity: { freePlaces: 0 }, reservation: undefined };
      const workingSessions = await client.readWorkingManagedSessionCount?.(signal);
      const activeRuns = client.readActiveExecutionRunCount?.();
      if (workingSessions == null || activeRuns === undefined || signal?.aborted) return null;
      const freePlaces = Math.max(0, unclaimed - workingSessions - activeRuns);
      if (freePlaces === 0) return { capacity: { freePlaces }, reservation: undefined };
      if (runId) {
        let share: number | undefined;
        await client.updateMetadata(metadata => {
          const latest = readSessionWorkCapacityV1(metadata);
          if (!latest || signal?.aborted) return metadata;
          const existing = latest.workflowShares?.[runId];
          if (existing !== undefined) {
            share = existing;
            return metadata;
          }
          const lentPlaces = Object.values(latest.workflowShares ?? {}).reduce((sum, places) => sum + places, 0);
          share = latest.limit - lentPlaces - this.starting.size - workingSessions - activeRuns > 0 ? 1 : undefined;
          return share === undefined ? metadata : { ...metadata, workCapacityV1: { ...latest,
            workflowShares: { ...latest.workflowShares, [runId]: share },
          } };
        });
        const loanAttempt = share === undefined ? undefined : { references: 1, mayReturn: true };
        if (loanAttempt) this.loanAttempts.set(runId, loanAttempt);
        return { capacity: { freePlaces: share ?? 0, requestedPlaces: 1 }, reservation: undefined, loanAttempt };
      }
      const reservation = { references: 1 };
      this.starting.set(key, reservation);
      return { capacity: { freePlaces }, reservation };
    });
    this.nextAdmission = admission.then(() => undefined, () => undefined);
    const admitted = await admission.catch(() => null);
    if (!admitted) return actionTargetUnavailable('work_capacity_unavailable');
    let reservation = admitted.reservation;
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
      return result;
    } catch (error) {
      if (admitted.loanAttempt) admitted.loanAttempt.mayReturn = false;
      throw error;
    } finally {
      if (runId && admitted.loanAttempt) {
        const attempt = admitted.loanAttempt;
        const settle = this.nextAdmission.then(async () => {
          attempt.references -= 1;
          if (attempt.references > 0) return;
          this.loanAttempts.delete(runId);
          if (attempt.mayReturn) {
            await client.updateMetadata(metadata => forgetSessionWorkflowWorkCapacityV1(metadata, new Set([runId])));
          }
        });
        this.nextAdmission = settle.catch(() => undefined);
        // Keep the initiating Action's typed result even when returning the loan fails.
        await this.nextAdmission;
      }
      release();
    }
  }
}

// Every MCP exchange for the Session host uses the same local RPC owner.
const capacityByHost = new WeakMap<HappyMcpSessionClient['rpcHandlerManager'], SessionWorkCapacity>();

export function withSessionWorkCapacity(
  client: HappyMcpSessionClient,
  creationKey: string | undefined,
  signal: AbortSignal | undefined,
  start: Start,
  readFinished: ReadFinishedWorkflowLoans,
  workflowRunId?: string,
): Promise<ActionExecuteResult> {
  if (!readSessionWorkCapacityV1(client.getMetadataSnapshot?.())) return start();
  let capacity = capacityByHost.get(client.rpcHandlerManager);
  if (!capacity) {
    capacity = new SessionWorkCapacity();
    capacityByHost.set(client.rpcHandlerManager, capacity);
  }
  return capacity.execute(client, creationKey ?? Symbol(), signal, start, readFinished, workflowRunId);
}
