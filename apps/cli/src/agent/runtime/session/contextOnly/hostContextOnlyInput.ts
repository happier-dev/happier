import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { SessionInputCausalPermissionAuthorityV1, WorkerUpdateV1 } from '@happier-dev/protocol';
import type { SessionTurnWorkflowInvocationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { SessionFollowPreparedContext } from '../follow/sessionFollowContextReconciler';
import { measureSessionFollowUtf8Bytes } from '../follow/sessionFollowContextBudget';

export type WorkflowInvocationIdentity = Readonly<SessionTurnWorkflowInvocationV1>;

/** Work a turn started returns under that turn's person, and may do at most what that turn could. */
export type HostContextOnlySourceInput = Readonly<{
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  requestLocalId?: string;
}> & (
  | Readonly<{
      kind: 'worker_update'; localId: string; update: WorkerUpdateV1;
      promptUpdate?: WorkerUpdateV1;
      /** Absent only on an update an older host retained. */
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
      acknowledgeAccepted: () => void;
    }>
  | Readonly<{
      kind: 'workflow_step'; localInputId: string; text: string;
      workflowInvocation: WorkflowInvocationIdentity;
      causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1;
      workDepth: number;
      workStartPreferencesV1?: import('@happier-dev/protocol/sessions/workStartPreferencesV1').WorkStartPreferencesV1;
      acknowledgeAccepted: () => void;
    }>
);

export type PreparedWorkerContextItem = Readonly<{
  finishedAtMs?: number;
  localId: string;
  update: WorkerUpdateV1;
  promptUpdate?: WorkerUpdateV1;
  recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
  acknowledgeAccepted: () => void;
}>;

/** Producers retain their own custody; this is the existing input consumer's pull/hint seam. */
export type HostContextOnlyInputPort = Readonly<{
  take: (signal: AbortSignal, workerWake?: Readonly<{
    allowWake: (update: WorkerUpdateV1) => boolean;
    publishHeld: (items: readonly PreparedWorkerContextItem[]) => Promise<void>;
  }>) => Promise<HostContextOnlySourceInput | null>;
  waitForChange: (signal: AbortSignal) => Promise<boolean>;
  isWorkflowStepDeliverable: (input: Readonly<{ localInputId: string }>) => Promise<boolean>;
  reportWorkflowStepWithdrawn: (input: Readonly<{ localInputId: string }>) => Promise<void>;
  prepareWorkerUpdates?: (input: Readonly<{ signal: AbortSignal; maxUtf8Bytes: number }>) => Promise<readonly PreparedWorkerContextItem[]>;
}>;

export type HostPreparedContext = SessionFollowPreparedContext & Readonly<{
  orderHeldReportsByFinish?: true;
  userTextPlacement?: 'beforeContext';
  prepareLiveWorkPrompt?: (readUsedOptionalUtf8Bytes: () => number) => string | undefined;
  /** Admit each represented worker card to durable transcript custody before provider effect. */
  commitWorkerUpdateEvents?: () => Promise<void>;
  /** Final allowance fit for the optional wake already taken by this turn. */
  contextOnlyWorkerUpdate?: WorkerUpdateV1 | null;
  /** A retained wake that cannot fit keeps its custody until an input/context edge. */
  contextOnlyWorkerDisposition?: 'deferred';
  recheckAdmission?: (signal: AbortSignal) => Promise<boolean>;
}>;

/** Optional blocks share Follow's allowance; required workflow text never enters this owner. */
export function fitWorkerUpdateWithinHostContextAllowance(
  update: WorkerUpdateV1,
  maxUtf8Bytes: number,
  sessionTitle?: string,
): WorkerUpdateV1 | null {
  const measure = (candidate: WorkerUpdateV1) => measureSessionFollowUtf8Bytes(
    renderWorkerUpdatePromptBlockV1(sessionTitle ? { ...candidate, sessionTitle } : candidate),
  );
  if (measure(update) <= maxUtf8Bytes) return update;
  if (!update.transcriptPointer) return null;
  const characters = Array.from(update.result ?? '');
  let low = 0;
  let high = characters.length;
  let fitted: WorkerUpdateV1 | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate: WorkerUpdateV1 = { ...update, result: characters.slice(0, middle).join(''), truncated: true };
    if (measure(candidate) <= maxUtf8Bytes) {
      fitted = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return fitted;
}
