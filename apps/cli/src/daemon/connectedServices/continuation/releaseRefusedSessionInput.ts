import axios from 'axios';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { updatePendingQueueV2RequestedAction } from '@/api/session/pendingQueueV2Transport';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { logger } from '@/ui/logger';

import type { RuntimeAuthRecoveryContinuationAdmission } from './createConnectedServiceContinuationMessageDispatcher';

/** Reopens the same Home input after its connected account becomes usable. */
export async function releaseRefusedSessionInput(input: Readonly<{
  token: string;
  sessionId: string;
  refused: Readonly<{ localId: string; occurredAt: number }>;
  isCurrent: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
  recordLocalId?: RuntimeAuthRecoveryContinuationAdmission['recordLocalId'];
}>): Promise<boolean> {
  const { token, sessionId, refused, signal, recordLocalId } = input;
  if (!(await input.isCurrent()) || signal?.aborted) return false;
  const recordContinuation = async (reason?: string) => {
    if (!recordLocalId) return;
    const { recordContinuationBestEffort } = await import('./createConnectedServiceContinuationMessageDispatcher');
    await recordContinuationBestEffort(() => recordLocalId(refused.localId, reason), sessionId);
  };
  await recordContinuation();

  const release = async (resolveAuthorizationHeaders: Parameters<typeof updatePendingQueueV2RequestedAction>[0]['resolveAuthorizationHeaders']) => {
    if (!(await input.isCurrent()) || signal?.aborted) return false;
    const result = await updatePendingQueueV2RequestedAction({
      token, sessionId, localId: refused.localId, requestedAction: { v: 1, kind: 'enqueue' },
      expectedQuotaRefusalAtMs: refused.occurredAt, signal, resolveAuthorizationHeaders,
    });
    return result.didUpdate && result.requestedAction.kind === 'enqueue';
  };
  let refusalReason = 'provider_rejected_before_acceptance';
  try {
    const released = await (readRestrictedMachineCredentialScope(token) === undefined
      ? release(() => ({ authorization: `Bearer ${token}` }))
      : (async () => {
          const { readRestrictedQuotaContinuationAuthority } = await import('./sendSessionContinuationMessage');
          const { signed } = await readRestrictedQuotaContinuationAuthority({ token, sessionId });
          return await runWithServerHttpBaseUrl(signed.authority.projection.serverHttpBaseUrl,
            () => release(request => signed.authority.authorizeRequest(request, signal)));
        })());
    if (released) return true;
  } catch (error) {
    const response = axios.isAxiosError<{ error?: unknown }>(error) ? error.response?.data : undefined;
    if (typeof response?.error === 'string') refusalReason = response.error;
    logger.debug('[connected-services] Could not release the refused Pending input', { sessionId, reason: refusalReason });
  }
  await recordContinuation(refusalReason);
  return false;
}
