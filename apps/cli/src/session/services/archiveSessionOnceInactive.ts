import type { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { fetchSessionStatusById } from '@/session/transport/http/sessionStatusHttp';
import { openSessionEventSource } from '@/session/transport/socket/sessionSocketAgentState';
import type { resolveSessionIdOrPrefix } from '@/session/query/resolveSessionId';

import { isSessionActiveArchiveError, setSessionArchivedStateById } from './sessionArchivedStateById';

export async function archiveSessionOnceInactive(params: Readonly<{
  token: string;
  sessionId: string;
  originRunId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  serverFeaturesSnapshot?: Parameters<typeof fetchSessionByIdCompat>[0]['serverFeaturesSnapshot'];
  resolveAuthorizationHeaders?: Parameters<typeof resolveSessionIdOrPrefix>[0]['resolveAuthorizationHeaders'];
}>): ReturnType<typeof setSessionArchivedStateById> {
  params.signal?.throwIfAborted();
  const deadlineMs = params.timeoutMs === undefined ? null : Date.now() + params.timeoutMs;
  let events: ReturnType<typeof openSessionEventSource> | undefined;
  let inactiveRetryRevision: number | undefined;
  try {
    while (true) {
      params.signal?.throwIfAborted();
      const revision = events?.currentRevision();
      try {
        return await setSessionArchivedStateById({
          token: params.token,
          sessionId: params.sessionId,
          archived: true,
          ...(params.originRunId !== undefined ? { originRunId: params.originRunId } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
          ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        });
      } catch (error) {
        if (!isSessionActiveArchiveError(error)) {
          throw error;
        }
        if (deadlineMs !== null && Date.now() >= deadlineMs) {
          throw error;
        }
      }

      // Subscribe before reading activity so the baseline covers a Stop
      // that completed between the rejected Archive and the subscription.
      events ??= openSessionEventSource(params);
      const observedRevision = revision ?? events.currentRevision();
      const rawSession = await fetchSessionStatusById({
        token: params.token,
        sessionId: params.sessionId,
        serverFeaturesSnapshot: params.serverFeaturesSnapshot,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
      }).catch(() => { params.signal?.throwIfAborted(); return null; });

      if (!rawSession || rawSession.active !== false || inactiveRetryRevision === observedRevision) {
        if (!(await events.waitForChange(observedRevision, { deadlineMs, signal: params.signal }))) {
          params.signal?.throwIfAborted();
          throw Object.assign(new Error('Cannot archive an active session'), { code: 'session_active' });
        }
      } else {
        // Retry once for this freshly observed inactive fact, not repeatedly on a stale snapshot.
        inactiveRetryRevision = observedRevision;
      }
    }
  } finally {
    await events?.close();
  }
}
