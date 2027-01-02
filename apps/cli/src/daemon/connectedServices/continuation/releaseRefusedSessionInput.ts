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
  resumeWhenAvailable?: false;
  recordLocalId?: RuntimeAuthRecoveryContinuationAdmission['recordLocalId'];
}>): Promise<Readonly<{ status: 'released' | 'superseded' }>
  | Readonly<{ status: 'not_ready'; error: unknown }>> {
  const { token, sessionId, refused, signal, recordLocalId } = input;
  if (!(await input.isCurrent()) || signal?.aborted) return { status: 'superseded' };
  const recordContinuation = async (reason?: string) => {
    if (!recordLocalId) return;
    const { recordContinuationBestEffort } = await import('./createConnectedServiceContinuationMessageDispatcher');
    await recordContinuationBestEffort(() => recordLocalId(refused.localId, reason), sessionId);
  };
  await recordContinuation();

  const release = async (resolveAuthorizationHeaders: Parameters<typeof updatePendingQueueV2RequestedAction>[0]['resolveAuthorizationHeaders']) => {
    if (!(await input.isCurrent()) || signal?.aborted) return { status: 'superseded' } as const;
    const result = await updatePendingQueueV2RequestedAction({
      token, sessionId, localId: refused.localId, requestedAction: { v: 1, kind: 'enqueue' },
      expectedQuotaRefusalAtMs: refused.occurredAt, signal, resolveAuthorizationHeaders,
      ...(input.resumeWhenAvailable === false ? { resumeWhenAvailable: false } : {}),
    });
    return result.requestedAction.kind === 'enqueue' ? { status: 'released' } as const : null;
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
    if (released) return released;
  } catch (error) {
    if (signal?.aborted || axios.isCancel(error)) return { status: 'superseded' };
    if (axios.isAxiosError<{ error?: unknown }>(error)) {
      if (!error.response) return { status: 'not_ready', error };
      const reason = error.response.data?.error;
      if (reason === 'already-sent' && error.response.status === 409) return { status: 'released' };
      if (typeof reason === 'string') refusalReason = reason;
    }
    logger.debug('[connected-services] Could not release the refused Pending input', { sessionId, reason: refusalReason });
  }
  await recordContinuation(refusalReason);
  return { status: 'superseded' };
}
