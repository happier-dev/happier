import type { ActionExecutorDeps, ApprovalRequest, TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { LIVE_CLI_APPROVAL_DECIDE_METHOD, readLiveCliApprovalOriginScope } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalOriginFailure } from '@happier-dev/protocol/approvals/approvalStaleReason';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@happier-dev/protocol/rpc/errorIdentity';
import { isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';

type Replay = Omit<Parameters<NonNullable<ActionExecutorDeps['approvalRequestApprovedReplay']>>[0], 'request'>
  & Readonly<{ request: ApprovalRequest | TargetActionApprovalRequestV1 }>;
export async function replayLiveCliApprovalOrigin(args: Replay, account: Readonly<{
  token: string; serverUrl: string;
}>): Promise<Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalRequestApprovedReplay']>>>> {
  const originScope = readLiveCliApprovalOriginScope(args.request);
  if (!originScope) return null;
  const fail = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
  const { request, signal } = args;
  const origin = request.v === 2 || isTargetApproval(request) ? request.executionOriginV1 : undefined;
  // Rejection and cancellation only settle the retained receipt. The existing
  // decision writer owns them even after the original live waiter has closed.
  if (args.decision === 'reject' || args.decision === 'cancel') return null;
  if (args.decision !== 'approve') return fail('approval_origin_unavailable');
  if (signal?.aborted) return fail('cancelled');
  let result: unknown;
  try { result = await runWithServerHttpBaseUrl(account.serverUrl, () => callSessionRpc({
    token: account.token, sessionId: originScope,
    method: LIVE_CLI_APPROVAL_DECIDE_METHOD, mode: 'plain', timeoutMs: null,
    request: { artifactId: args.artifactId, decision: 'approve', serverIdentityId: origin?.serverIdentityId, originServerId: origin?.serverId },
    ...(signal ? { signal } : {}), onIssued: () => args.onReplayDispatched?.(),
  })); } catch (error) {
    // The command that waited has ended and holds the only inputs, so nothing ran and nothing can.
    if (!isRpcMethodNotAvailableError(error) && !isRpcMethodNotFoundError(error)) throw error;
    args.onReplayDispatched?.(false);
    return { ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false };
  }
  const parsed = ActionExecuteResultSchema.safeParse(result);
  return parsed.success ? parsed.data : fail('invalid_action_transport_output');
}
