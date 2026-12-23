import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/rpc/handlers/registerSessionHandlers';
import type { TrackedSession } from '@/daemon/types';

function isPidPlaceholderSessionId(value: string): boolean {
  return /^PID-\d+$/.test(value);
}

export function withReportedInitialTitle(
  result: Extract<SpawnSessionResult, { type: 'success' }>,
  tracked: TrackedSession | undefined,
  requestedTitle: string | undefined,
): Extract<SpawnSessionResult, { type: 'success' }> {
  if (
    !requestedTitle || !result.sessionId || tracked?.happySessionId !== result.sessionId
    || tracked.happySessionMetadataFromLocalWebhook?.summary?.text !== requestedTitle
  ) {
    return result;
  }
  return { ...result, initialTitleAccepted: true };
}

export function resolveSpawnWebhookResult(params: Readonly<{
  pid: number;
  result: SpawnSessionResult;
  pidToTrackedSession: Map<number, TrackedSession>;
  requestedInitialTitle?: string;
  warn: (message: string) => void;
}>): SpawnSessionResult {
  if (params.result.type === 'success') {
    return params.requestedInitialTitle
      ? withReportedInitialTitle(params.result, params.pidToTrackedSession.get(params.pid), params.requestedInitialTitle)
      : params.result;
  }
  if (params.result.type !== 'error' || params.result.errorCode !== SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT) {
    return params.result;
  }

  const tracked = params.pidToTrackedSession.get(params.pid);
  if (!tracked) {
    return params.result;
  }

  const attachSessionId =
    tracked.spawnOptions && typeof tracked.spawnOptions.existingSessionId === 'string'
      ? tracked.spawnOptions.existingSessionId.trim()
      : '';
  if (attachSessionId) {
    params.warn(
      `[DAEMON RUN] Session webhook timed out for PID ${params.pid} while attaching to an existing session; keeping timeout error until webhook or child-exit proof arrives`,
    );
    return params.result;
  }

  const trackedSessionId = typeof tracked.happySessionId === 'string' ? tracked.happySessionId.trim() : '';
  if (trackedSessionId && !isPidPlaceholderSessionId(trackedSessionId)) {
    params.warn(
      `[DAEMON RUN] Session webhook timed out for PID ${params.pid}, but canonical session id ${trackedSessionId} is already tracked; continuing`,
    );
    return withReportedInitialTitle({ type: 'success', sessionId: trackedSessionId }, tracked, params.requestedInitialTitle);
  }

  params.warn(
    `[DAEMON RUN] Session webhook timeout for PID ${params.pid}; canonical session id not available yet`,
  );
  return params.result;
}
