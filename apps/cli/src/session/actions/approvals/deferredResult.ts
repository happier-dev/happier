import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { randomUUID } from 'node:crypto';
import { describeWorkflowApprovalRequestText } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteResultSchema,
  type ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema, type ApprovalRequestPublicRead } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { isArtifactReadUnavailable, readRecordedApprovalDecision } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { observeAccountChanges } from '@/api/observeAccountChanges';
import { withSharedMachineRpcTransport } from '@/session/transport/rpc/machineRpc';

/** For a deferred receipt, returning without a decision hands approval off to the app. */
export type CliApprovalRequestedHandler = ((artifactId: string, signal: AbortSignal,
  decide: (decision: 'approve' | 'reject') => Promise<ActionExecuteResult>,
  readPreview?: () => Promise<unknown>) => void | ActionExecuteResult | Promise<void | ActionExecuteResult>) & Readonly<{
    presentPreparedWorkflowStart?: NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;
    presentPendingChild?: (approval: ActionApprovalRequestCreatedResult, requestId: string) => void;
  }>;

/** Reading and deciding the pending request are the only Actions this owner runs. */
export type CliApprovalRequestExecute = (actionId: 'approval.request.get' | 'approval.request.decide', input: unknown,
  context: ActionExecutorContext) => Promise<ActionExecuteResult>;

async function readCliApprovalReceipt(execute: CliApprovalRequestExecute, artifactId: string,
  context: ActionExecutorContext | undefined, signal: AbortSignal) {
  const observed = await execute('approval.request.get', { artifactId }, { ...context, signal, actionRequestId: randomUUID() });
  if (!observed.ok) return observed;
  const receipt = ApprovalRequestGetResultV1Schema.safeParse(observed.result);
  return receipt.success ? { ok: true as const, request: receipt.data.request }
    : { ok: false as const, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output' };
}

function previewFromReceipt(receipt: Awaited<ReturnType<typeof readCliApprovalReceipt>>) {
  if (!receipt.ok) return undefined;
  if (!('actionId' in receipt.request)) return 'preview' in receipt.request ? receipt.request.preview : undefined;
  const review = describeWorkflowApprovalRequestText(receipt.request);
  return review === null ? receipt.request.preview : { workflowTriggerReview: review };
}

/** Progress can prompt for Ask while the original transport retains private output. */
export async function executeLiveCliApprovalRequest<T extends ActionExecuteResult | null = ActionExecuteResult>(options: Readonly<{
  onApprovalRequested: CliApprovalRequestedHandler;
  actionId?: string;
  execute: CliApprovalRequestExecute;
  context: ActionExecutorContext;
  run(signal: AbortSignal, onApprovalRequested: (approval: ActionApprovalRequestCreatedResult, preview?: unknown) => void): Promise<T>;
}>): Promise<T | ActionExecuteResult> {
  const lifetime = new AbortController();
  const signal = options.context.signal ? AbortSignal.any([options.context.signal, lifetime.signal]) : lifetime.signal;
  let notification: Promise<void | ActionExecuteResult> | undefined;
  const notificationState: { failure?: { error: unknown } | { result: ActionExecuteResult } } = {};
  try {
    const result = await options.run(signal, (approval, preview) => {
      if (options.actionId && approval.actionId !== options.actionId) {
        const requestId = options.context.actionRequestId;
        if (requestId) options.onApprovalRequested.presentPendingChild?.(approval, requestId);
        return;
      }
      notification ??= Promise.resolve().then(() => options.onApprovalRequested(approval.artifactId, signal,
        decision => options.execute('approval.request.decide', { artifactId: approval.artifactId, decision },
          { ...options.context, signal, actionRequestId: randomUUID() }),
        async () => preview ?? previewFromReceipt(await readCliApprovalReceipt(options.execute, approval.artifactId, options.context, signal)),
      )).then(result => {
        if (result && !result.ok) {
          notificationState.failure = { result };
          lifetime.abort();
        }
        return result;
      });
      void notification.catch(error => {
        notificationState.failure = { error };
        lifetime.abort(error);
      });
    });
    if (notificationState.failure) {
      if ('error' in notificationState.failure) throw notificationState.failure.error;
      return notificationState.failure.result;
    }
    return result;
  } finally {
    lifetime.abort();
    await notification?.catch(() => undefined);
  }
}

export function subscribeCliApprovalChanges(options: Readonly<{ token: string; serverHttpBaseUrl: string; artifactId: string }>) {
  return (onChange: () => void, onError: (error: unknown) => void) => observeAccountChanges({
    token: options.token, serverUrl: options.serverHttpBaseUrl, entityId: options.artifactId,
  }, { onChange, onError });
}

function readRecordedCliApprovalResult(request: ApprovalRequestPublicRead): ActionExecuteResult | null {
  if (request.status === 'failed') return buildActionExecuteResultFromRecordedApprovalExecution(request);
  const decision = readRecordedApprovalDecision(request);
  if (!decision) return null;
  if (decision.decision === 'approve') return buildActionExecuteResultFromRecordedApprovalExecution(decision.request);
  const errorCode = decision.decision === 'reject' ? 'approval_rejected' : 'approval_canceled';
  return { ok: false, errorCode, error: errorCode };
}

/** Consume the recorded outcome of the existing approval and its Action. */
export async function consumeDeferredCliApprovalResult(result: ActionExecuteResult, options: Readonly<{
  onApprovalRequested?: CliApprovalRequestedHandler;
  execute: CliApprovalRequestExecute;
  readRecordedExecution?: (artifactId: string, signal: AbortSignal) => Promise<ActionExecuteResult>;
  context?: ActionExecutorContext;
  token: string;
  serverHttpBaseUrl: string;
}>): Promise<ActionExecuteResult> {
  if (!result.ok || !options.onApprovalRequested) return result;
  const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
  if (!pending.success) return result;
  const lifetime = new AbortController();
  const signal = options.context?.signal ? AbortSignal.any([options.context.signal, lifetime.signal]) : lifetime.signal;
  const deliverRecordedExecution = (execution: ActionExecuteResult) => execution.ok && options.readRecordedExecution
    ? options.readRecordedExecution(pending.data.artifactId, signal) : execution;
  let receiptRead: ReturnType<typeof readCliApprovalReceipt> | undefined;
  const readReceipt = () => {
    receiptRead ??= readCliApprovalReceipt(options.execute, pending.data.artifactId, options.context, signal).finally(() => {
      receiptRead = undefined;
    });
    return receiptRead;
  };
  let subscription: ReturnType<ReturnType<typeof subscribeCliApprovalChanges>> | undefined;
  let stopped = false;
  let abortObservation: (() => void) | undefined;
  let refreshObservation: (() => void) | undefined;
  return await withSharedMachineRpcTransport(async () => {
    try {
      let localDecision: Promise<ActionExecuteResult> | undefined;
      const notification = Promise.resolve().then(() => options.onApprovalRequested!(pending.data.artifactId, signal, decision => {
        // The deciding call owns a live result. Its recorded observation can be
        // published before that call returns, and cannot replace its custody.
        localDecision = options.execute('approval.request.decide', { artifactId: pending.data.artifactId, decision },
          { ...options.context, signal, actionRequestId: randomUUID() });
        return localDecision;
      }, async () => pending.data.accountErasure
        ? { accountErasure: pending.data.accountErasure } : previewFromReceipt(await readReceipt())));
      const observation = new Promise<ActionExecuteResult>((resolve, reject) => {
        let reading = false;
        let invalidated = false;
        const invalidate = () => {
          invalidated = true;
          if (reading || stopped) return;
          reading = true;
          void (async () => {
            try {
              while (invalidated && !stopped) {
                invalidated = false;
                let receipt: Awaited<ReturnType<typeof readReceipt>>;
                try { receipt = await readReceipt(); }
                catch (error) {
                  if (isArtifactReadUnavailable(error)) continue;
                  throw error;
                }
                if (stopped) return;
                // The prompt, cancellation and next push retain this wait. A
                // failed projection neither approves nor settles the Action.
                if (!receipt.ok) {
                  if (isArtifactReadUnavailable(receipt)) continue;
                  resolve(receipt); return;
                }
                const execution = readRecordedCliApprovalResult(receipt.request);
                if (execution) { resolve(execution); return; }
              }
            } finally {
              reading = false;
            }
          })().catch(reject);
        };
        refreshObservation = invalidate;
        abortObservation = () => reject(signal.reason ?? new Error('approval_wait_aborted'));
        signal.addEventListener('abort', abortObservation, { once: true });
        if (signal.aborted) { abortObservation(); return; }
        // Observe receipts only. Registering a live decision waiter here would
        // claim the daemon's approved execution instead of collecting its result.
        subscription = subscribeCliApprovalChanges({ token: options.token,
          serverHttpBaseUrl: options.serverHttpBaseUrl, artifactId: pending.data.artifactId })(invalidate, reject);
        invalidate();
      });
      const settled = await Promise.race([
        notification.then(decision => ({ kind: 'notification' as const, decision })),
        observation.then(execution => ({ kind: 'observation' as const, execution }), (error: unknown) => {
          // The deciding call owns its live result. Losing this receipt observer,
          // e.g. because the decided Action revoked this credential, cannot replace it.
          if (!localDecision) throw error;
          return { kind: 'observation_lost' as const };
        }),
      ]);
      if (settled.kind === 'observation' && !localDecision) return await deliverRecordedExecution(settled.execution);
      const decision = settled.kind === 'notification' ? settled.decision : await localDecision!;
      if (!decision) return result;
      if (!decision.ok) return decision;
      if (decision.result && typeof decision.result === 'object' && 'liveExecution' in decision.result) {
        const live = ActionExecuteResultSchema.safeParse(decision.result.liveExecution);
        if (live.success) return live.data;
      }
      if (settled.kind === 'observation') return await deliverRecordedExecution(settled.execution);
      // Decision completion is also a change signal: its terminal write may
      // precede (or lose) the socket push after our initial open-state read.
      refreshObservation?.();
      return await deliverRecordedExecution(await observation);
    } finally {
      stopped = true;
      if (abortObservation) signal.removeEventListener('abort', abortObservation);
      lifetime.abort();
      await subscription?.dispose();
    }
  });
}
