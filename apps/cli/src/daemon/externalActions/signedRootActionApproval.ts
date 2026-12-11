import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SignedRootActionId } from '@happier-dev/protocol/actions/actionSpecs';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

type ApprovalUpdate = Parameters<NonNullable<ActionExecutorContext['operationOwnerUpdate']>['update']>[0];
export type RetainedApprovalProgress<TResult> = (update: ApprovalUpdate,
  project: (approval: ActionApprovalRequestCreatedResult) => TResult) => void;

export type SignedRootActionApprovalAcknowledgement = ReturnType<typeof createSignedRootActionApprovalAcknowledgement>;

/** Private operands and results retain the original daemon invocation. */
export function createSignedRootActionApprovalAcknowledgement() {
  const shutdown = new AbortController();
  const retained = new Set<Promise<unknown>>();

  async function retain<TResult>(args: Readonly<{
    actionId: SignedRootActionId;
    signal?: AbortSignal;
    preserveContributedResult?: true;
    run(signal?: AbortSignal, acknowledge?: RetainedApprovalProgress<TResult>): Promise<TResult>;
  }>): Promise<TResult> {
    const spec = await loadActionSpecAsync(args.actionId);
    if (!spec) throw new Error(`Unknown action spec: ${args.actionId}`);
    // The target Action supplies the live-only approval progress for action.invoke.
    const returnContributedApproval = args.actionId === ACTION_INVOKE_ACTION_ID_V1 && !args.preserveContributedResult;
    if (!returnContributedApproval && (spec.approvalInputCustody !== 'live_only' || spec.approvalResultCustody === 'live_only')) {
      return await args.run(args.signal);
    }

    const invocation = new AbortController();
    const cancel = () => invocation.abort(args.signal?.reason);
    const stop = () => invocation.abort(shutdown.signal.reason);
    args.signal?.addEventListener('abort', cancel, { once: true });
    shutdown.signal.addEventListener('abort', stop, { once: true });
    if (args.signal?.aborted) cancel();
    if (shutdown.signal.aborted) stop();
    let acknowledged = false;
    let acknowledge!: (result: TResult) => void;
    const pendingApproval = new Promise<TResult>(resolve => { acknowledge = resolve; });
    const completion = Promise.resolve().then(() => args.run(invocation.signal, ({ progress }, project) => {
      const approval = progress?.approval;
      if (acknowledged || invocation.signal.aborted || progress?.phase !== 'waiting_for_approval'
        || !approval || approval.actionId !== args.actionId) return;
      // Only the executor's persisted approval transfers lifetime. A
      // disconnect before that fact still cancels the original invocation.
      const response = project(approval);
      acknowledged = true;
      args.signal?.removeEventListener('abort', cancel);
      acknowledge(response);
    }));
    retained.add(completion);
    const cleanup = () => {
      args.signal?.removeEventListener('abort', cancel);
      shutdown.signal.removeEventListener('abort', stop);
      retained.delete(completion);
    };
    void completion.then(cleanup, () => {
      cleanup();
      if (acknowledged) logger.warnLocalFile('[Signed root approval] Retained invocation ended unexpectedly', {
        actionId: args.actionId,
      });
    });
    return await Promise.race([completion, pendingApproval]);
  }

  return {
    retain,
    async execute(args: Readonly<{
      actionId: SignedRootActionId;
      surface: 'cli' | 'mcp';
      signal: AbortSignal;
      onApprovalRequested?: (approval: ActionApprovalRequestCreatedResult) => void;
      run(signal: AbortSignal, progress?: ActionExecutorContext['operationOwnerUpdate']): Promise<ActionExecuteResult>;
    }>): Promise<ActionExecuteResult> {
      const reportApproval = (update: ApprovalUpdate) => {
        if (update.progress?.phase === 'waiting_for_approval' && update.progress.approval) {
          args.onApprovalRequested?.(update.progress.approval);
        }
      };
      if (args.surface === 'mcp') {
        return await args.run(args.signal, args.onApprovalRequested ? { update: reportApproval } : undefined);
      }
      return await retain<ActionExecuteResult>({
        actionId: args.actionId, signal: args.signal, preserveContributedResult: true,
        run: (signal, acknowledge) => args.run(signal ?? args.signal, { update: (update) => {
          if (acknowledge) {
            acknowledge(update, result => ({ ok: true, result }));
            return;
          }
          // The original request still owns completion. Report Ask to its
          // live CLI presenter, including Actions with private results.
          reportApproval(update);
        } }),
      });
    },
    async close(): Promise<void> {
      shutdown.abort();
      await Promise.allSettled([...retained]);
    },
  };
}
