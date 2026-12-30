import { isApprovalRequestExecutionApproved } from '../approvals/approvalAutomaticChecks.js';
import type { ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { ApprovalRequestConflict, decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { readApprovalExecutionFailure } from '../approvals/approvalExecutionFailure.js';
import { isSavedDataApprovalRefusal, type TargetActionApprovalRequestV1 } from '../approvals/targetActionApprovalRequestV1.js';
import { targetActionApprovalSubjectsEqual } from '../approvals/targetActionApprovalRequestTransition.js';
import type { ActionRequiredAuthority } from './metadata.js';
import type { ActionExecuteFailure, ActionExecuteResult } from './actionExecutionResult.js';
import type { ActionExecutorContext } from './executor/types.js';
import type { ApprovalRequestPublicRead } from '../approvals/approvalRequestPublicRead.js';

type RequesterApprovalDecision = NonNullable<ActionExecutorContext['requesterApprovalDecision']>;
/** Host-private: how the yes arrived, with what the deciding person's App opened for it. */
type DecisionAuthorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;

/** Host-private one-shot custody for an approved token's live requester. */
export type BlockingApprovalTokenExecution = Readonly<{
  settled: Promise<void>;
  execute(input: unknown, signal?: AbortSignal): Promise<ActionExecuteResult>;
  dispose(): Promise<void>;
}>;

export type BlockingApprovalRequest =
  | ApprovalRequest
  | TargetActionApprovalRequestV1;

type BlockingApprovalConsent =
  | Readonly<{ decision: 'approve'; request: BlockingApprovalRequest; decisionAuthority?: ActionRequiredAuthority;
      requesterApprovalDecision?: RequesterApprovalDecision;
      decisionAuthorization?: DecisionAuthorization;
      tokenExecution?: BlockingApprovalTokenExecution }>
  | Readonly<{ decision: 'reject'; request: BlockingApprovalRequest; reason?: string }>
  | Readonly<{ decision: 'canceled'; request: BlockingApprovalRequest; reason?: string }>;

export type BlockingApprovalWaitDecision = BlockingApprovalConsent
  | Readonly<{ decision: 'failed'; request: TargetActionApprovalRequestV1; failure: ActionExecuteFailure }>;

export type BlockingApprovalChangeSubscription = (
  onChange: () => void,
  onError: (error: unknown) => void,
) => Readonly<{ dispose(): void | Promise<void> }>;

type BlockingApprovalWaitArgs<Request extends BlockingApprovalRequest = BlockingApprovalRequest> = Readonly<{
  artifactId: string;
  request: Request;
  serverId?: string | null;
  signal?: AbortSignal;
  readRequest?: (() => Promise<BlockingApprovalRequest | null>) | null;
  subscribeChanges?: BlockingApprovalChangeSubscription;
  /** A private waiter can receive an admitted decision before its Artifact is observable. */
  observeAfter?: Promise<void>;
  /** The originating Action owns completion and cancellation of its effect. */
  effectLifetime?: AbortSignal;
}>;

export type BlockingApprovalCoordinator = Readonly<{
  waitForDecision: {
    (args: BlockingApprovalWaitArgs<ApprovalRequest>): Promise<BlockingApprovalConsent>;
    (args: BlockingApprovalWaitArgs): Promise<BlockingApprovalWaitDecision>;
  };
  notifyApprovalUpdated: (args: Readonly<{
    artifactId: string;
    request: BlockingApprovalRequest;
    /** A write lost the durable basis. The request identifies the family, not the result. */
    invalidateOnly?: true;
  }>) => void;
  subscribeApprovalChanges: (listener: (change: Readonly<{
    artifactId: string;
    request: BlockingApprovalRequest;
    invalidateOnly?: true;
  }>) => void) => Readonly<{ dispose(): void }>;
  resolveBlockingDecision: (args: Readonly<{
    artifactId: string;
    request: BlockingApprovalRequest;
    decision: 'approve' | 'reject';
    /** Authenticated live decision ingress only; never read from the Artifact. */
    decisionAuthority?: ActionRequiredAuthority;
    requesterApprovalDecision?: RequesterApprovalDecision;
    decisionAuthorization?: DecisionAuthorization;
    tokenExecution?: BlockingApprovalTokenExecution;
    waitForEffect?: boolean;
  }>) => Promise<Readonly<{ resolved: boolean }>>;
  cancelApproval: (artifactId: string, reason?: string) => void;
  dispose: (reason?: string) => void;
  getLiveWaiterCount: (artifactId: string) => number;
}>;

type Waiter = {
  request: BlockingApprovalRequest;
  effectLifetime?: AbortSignal;
  resolve: (value: BlockingApprovalWaitDecision) => void;
  reject: (error: Error) => void;
  cleanup: () => void | Promise<void>;
};

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function createCoordinatorError(reason: unknown, fallback: string): Error {
  return new Error(typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : fallback);
}

/** An unavailable Artifact projection is not an approval decision. */
export function isArtifactReadUnavailable(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'artifact_read_unavailable'
    || typeof error === 'object' && error !== null && 'ok' in error && error.ok === false
      && 'errorCode' in error && error.errorCode === 'artifact_read_unavailable';
}

type TargetApprovalRead = TargetActionApprovalRequestV1
  | Extract<ApprovalRequestPublicRead, { kind: 'plugin_target_action' }>;

function isTargetApproval(request: BlockingApprovalRequest): request is TargetActionApprovalRequestV1;
function isTargetApproval(request: BlockingApprovalRequest | ApprovalRequestPublicRead): request is TargetApprovalRead;
function isTargetApproval(request: BlockingApprovalRequest | ApprovalRequestPublicRead): request is TargetApprovalRead {
  return 'kind' in request && request.kind === 'plugin_target_action';
}

function readDecision(request: BlockingApprovalRequest): BlockingApprovalWaitDecision | null {
  if (
    (request.status === 'approved'
      || request.status === 'executed'
      || ((request.status === 'failed' || request.status === 'outcome_unknown') && 'execution' in request && request.execution))
    && isApprovalRequestExecutionApproved(request)
  ) {
    return { decision: 'approve', request };
  }
  if (request.status === 'rejected' && request.decision?.kind === 'reject') {
    return { decision: 'reject', request };
  }
  if (request.status === 'canceled') {
    return { decision: 'canceled', request };
  }
  return null;
}

/** Observation of history never supplies a live approval witness or claims execution. */
export function readRecordedApprovalDecision<Request extends BlockingApprovalRequest | ApprovalRequestPublicRead>(request: Request):
  | Readonly<{ decision: 'approve'; request: Request }>
  | Readonly<{ decision: 'reject'; request: Request }>
  | Readonly<{ decision: 'canceled'; request: Request }>
  | null {
  // A persisted person label is history, never a live decision witness. The
  // original waiter must receive the authenticated ingress's currentness check.
  if ((request.status === 'executed' || request.status === 'failed' || request.status === 'outcome_unknown')
    && (isApprovalRequestExecutionApproved(request)
      || (request.v === 2 || isTargetApproval(request)) && request.automaticChecks?.phase === 'refused')
    && 'execution' in request
    && request.execution) {
    return { decision: 'approve', request };
  }
  if (request.status === 'rejected' && request.decision?.kind === 'reject') {
    return { decision: 'reject', request };
  }
  if (request.status === 'canceled') {
    return { decision: 'canceled', request };
  }
  return null;
}

function readRecordedBlockingApprovalDecision(request: BlockingApprovalRequest): BlockingApprovalWaitDecision | null {
  if (isTargetApproval(request) && isSavedDataApprovalRefusal(request)) {
    const failure = readApprovalExecutionFailure(request);
    if (failure) return { decision: 'failed', request, failure };
  }
  return readRecordedApprovalDecision(request);
}

export function createBlockingApprovalCoordinator(): BlockingApprovalCoordinator {
  const waitersByArtifactId = new Map<string, Set<Waiter>>();
  const approvalChangeListeners = new Set<(change: Readonly<{
    artifactId: string;
    request: BlockingApprovalRequest;
  }>) => void>();

  const removeWaiter = (artifactId: string, waiter: Waiter): void => {
    const waiters = waitersByArtifactId.get(artifactId);
    if (!waiters) return;
    waiters.delete(waiter);
    if (waiters.size === 0) {
      waitersByArtifactId.delete(artifactId);
    }
  };

  const rejectWaiters = (artifactId: string, reason: string): void => {
    const waiters = waitersByArtifactId.get(artifactId);
    if (!waiters) return;
    waitersByArtifactId.delete(artifactId);
    for (const waiter of waiters) {
      waiter.reject(createCoordinatorError(reason, 'approval_wait_canceled'));
    }
  };

  function waitForDecision(args: BlockingApprovalWaitArgs<ApprovalRequest>): Promise<BlockingApprovalConsent>;
  function waitForDecision(args: BlockingApprovalWaitArgs): Promise<BlockingApprovalWaitDecision>;
  function waitForDecision({ artifactId: rawArtifactId, request, signal, readRequest, subscribeChanges,
    observeAfter, effectLifetime }: BlockingApprovalWaitArgs): Promise<BlockingApprovalWaitDecision> {
    const artifactId = normalizeId(rawArtifactId);
    if (!artifactId) return Promise.reject(new Error('approval_artifact_id_required'));
    if (signal?.aborted) {
      return Promise.reject(createCoordinatorError(signal.reason, 'approval_wait_aborted'));
    }

    return new Promise<BlockingApprovalWaitDecision>((resolve, reject) => {
      let settled = false;
      let subscription: ReturnType<BlockingApprovalChangeSubscription> | undefined;
      const waiter: Waiter = {
        request,
        effectLifetime,
        resolve: (value) => {
          if (settled) { if (value.decision === 'approve') void value.tokenExecution?.dispose(); return; }
          if (value.decision === 'approve' && value.tokenExecution) {
            const custody = value.tokenExecution;
            const retire = () => { void custody.dispose(); };
            signal?.addEventListener('abort', retire, { once: true });
            if (signal?.aborted) retire();
            value = { ...value, tokenExecution: { settled: custody.settled, execute: custody.execute,
              dispose: async () => { signal?.removeEventListener('abort', retire); await custody.dispose(); } } };
          }
          settled = true;
          removeWaiter(artifactId, waiter);
          void Promise.resolve().then(() => waiter.cleanup()).then(() => resolve(value), reject);
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          removeWaiter(artifactId, waiter);
          void Promise.resolve().then(() => waiter.cleanup()).then(() => reject(error), reject);
        },
        cleanup: () => {
          signal?.removeEventListener('abort', abort);
          const current = subscription;
          subscription = undefined;
          return current?.dispose();
        },
      };
      const abort = () => {
        if (settled) return;
        waiter.reject(createCoordinatorError(signal?.reason, 'approval_wait_aborted'));
      };
      if (signal) {
        signal.addEventListener('abort', abort, { once: true });
      }

      const waiters = waitersByArtifactId.get(artifactId) ?? new Set<Waiter>();
      waiters.add(waiter);
      waitersByArtifactId.set(artifactId, waiters);

      let reading = false;
      let readRequested = false;
      const invalidate = () => {
        if (settled || !readRequest) return;
        readRequested = true;
        if (reading) return;
        reading = true;
        void (async () => {
          try {
            while (!settled && readRequested) {
              readRequested = false;
              const latest = await readRequest();
              if (settled) return;
              if (latest) {
                const decision = readRecordedBlockingApprovalDecision(latest);
                if (decision && (decision.decision !== 'failed' || isTargetApproval(request))) {
                  waiter.resolve(decision);
                  return;
                }
              }
            }
          } catch (error) {
            // An unavailable projection is non-decision evidence. Keep the
            // waiter's existing signal/direct-decision lifetime so the
            // authenticated command racing the read can still reach it. This
            // does not retry or treat a persisted approval label as authority.
            if (isArtifactReadUnavailable(error)) return;
            waiter.reject(error instanceof Error ? error : createCoordinatorError(error, 'approval_read_failed'));
          } finally {
            reading = false;
          }
        })();
      };
      const observationFailed = (error: unknown) => {
        waiter.reject(error instanceof Error ? error : createCoordinatorError(error, 'approval_feed_failed'));
      };
      const observe = () => {
        if (settled) return;
        try {
          subscription = subscribeChanges?.(invalidate, observationFailed);
          // Subscribe first so changes racing the initial durable read remain pending.
          invalidate();
        } catch (error) {
          observationFailed(error);
        }
      };
      if (observeAfter) void observeAfter.then(observe, observationFailed);
      else observe();
    });
  }

  return {
    waitForDecision,
    notifyApprovalUpdated: ({ artifactId: rawArtifactId, request, invalidateOnly }) => {
      const artifactId = normalizeId(rawArtifactId);
      if (!artifactId) return;
      const change = Object.freeze({ artifactId, request, ...(invalidateOnly ? { invalidateOnly } : {}) });
      for (const listener of [...approvalChangeListeners]) {
        try {
          listener(change);
        } catch {
          // Queue delivery listeners are isolated; their owner records diagnostics.
        }
      }
      if (invalidateOnly) return;
      const decision = readRecordedBlockingApprovalDecision(request);
      if (!decision) return;

      const waiters = waitersByArtifactId.get(artifactId);
      if (!waiters) return;
      for (const waiter of waiters) {
        if (decision.decision !== 'failed' || isTargetApproval(waiter.request)) waiter.resolve(decision);
      }
    },
    subscribeApprovalChanges: (listener) => {
      approvalChangeListeners.add(listener);
      let disposed = false;
      return Object.freeze({
        dispose() {
          if (disposed) return;
          disposed = true;
          approvalChangeListeners.delete(listener);
        },
      });
    },
    resolveBlockingDecision: async ({ artifactId: rawArtifactId, request, decision, decisionAuthority, tokenExecution, requesterApprovalDecision, decisionAuthorization, waitForEffect }) => {
      const artifactId = normalizeId(rawArtifactId);
      if (!artifactId) return { resolved: false };
      const waiters = waitersByArtifactId.get(artifactId);
      if (!waiters || waiters.size === 0) return { resolved: false };

      // A generic Artifact writer cannot substitute the subject whose private
      // input this waiter retains. Refuse before releasing any waiter; treating
      // a mismatch as absent custody would relay back into this same origin.
      for (const waiter of waiters) {
        if (isTargetApproval(waiter.request)) {
          if (!isTargetApproval(request) || !targetActionApprovalSubjectsEqual(waiter.request, request)) throw new ApprovalRequestConflict();
          continue;
        }
        if (resolveApprovalExecutor(waiter.request).kind !== 'live_invocation') continue;
        if ('kind' in request || !decideApprovalRequestTransition(waiter.request, request).ok) {
          throw new ApprovalRequestConflict();
        }
      }

      const resolvedDecision = readDecision(request) ?? { decision, request };
      if (resolvedDecision.decision === 'approve' && 'requesterConfirmation' in request
        && request.requesterConfirmation && !requesterApprovalDecision) return { resolved: false };
      const liveDecision = resolvedDecision.decision === 'approve' && decisionAuthority !== undefined
        ? { ...resolvedDecision, decisionAuthority, ...(tokenExecution ? { tokenExecution } : {}),
            ...(requesterApprovalDecision ? { requesterApprovalDecision } : {}),
            ...(decisionAuthorization ? { decisionAuthorization } : {}) }
        : resolvedDecision;
      waitersByArtifactId.delete(artifactId);
      for (const waiter of waiters) {
        waiter.resolve(liveDecision);
      }
      if (waitForEffect && liveDecision.decision === 'approve') {
        await Promise.all([...waiters].map(({ effectLifetime }) => {
          if (!effectLifetime || effectLifetime.aborted) return;
          return new Promise<void>(resolve => effectLifetime.addEventListener('abort', () => resolve(), { once: true }));
        }));
      }
      return { resolved: true };
    },
    cancelApproval: (artifactId, reason = 'approval_wait_canceled') => {
      rejectWaiters(normalizeId(artifactId), reason);
    },
    dispose: (reason = 'approval_coordinator_disposed') => {
      approvalChangeListeners.clear();
      for (const artifactId of [...waitersByArtifactId.keys()]) {
        rejectWaiters(artifactId, reason);
      }
    },
    getLiveWaiterCount: (artifactId) => waitersByArtifactId.get(normalizeId(artifactId))?.size ?? 0,
  };
}

let sharedBlockingApprovalCoordinator: BlockingApprovalCoordinator | null = null;

export function getSharedBlockingApprovalCoordinator(): BlockingApprovalCoordinator {
  if (!sharedBlockingApprovalCoordinator) {
    sharedBlockingApprovalCoordinator = createBlockingApprovalCoordinator();
  }
  return sharedBlockingApprovalCoordinator;
}
