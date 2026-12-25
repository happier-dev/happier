import type {
  ConnectedServiceRuntimeRefreshTarget,
  ConnectedServiceRuntimeRegistry,
} from '../connectedServices/runtimeRegistry/registry';
import { trackedSessionForSingleSessionProcess, type ReadonlyTrackedSessionMap } from '../sessions/sessionTrackingKey';

export function resolveConnectedServiceRefreshSessionIds(params: Readonly<{
  affectedTargets: ReadonlyArray<ConnectedServiceRuntimeRefreshTarget>;
  registry: ConnectedServiceRuntimeRegistry;
  trackedSessions: ReadonlyTrackedSessionMap;
}>): ReadonlyArray<string> {
  const sessionIds = new Set<string>();
  for (const target of params.affectedTargets) {
    if (!params.registry.isSessionTarget(target)) continue;
    const sessionId = target.sessionId?.trim()
      || trackedSessionForSingleSessionProcess(params.trackedSessions, target.pid)?.happySessionId?.trim()
      || '';
    if (sessionId) sessionIds.add(sessionId);
  }
  return [...sessionIds];
}

export async function applyConnectedServiceRefreshToSessions(
  params: Parameters<typeof resolveConnectedServiceRefreshSessionIds>[0] & Readonly<{
    apply(sessionId: string): Promise<void>;
  }>,
): Promise<ReadonlyMap<string, unknown>> {
  const sessions = resolveConnectedServiceRefreshSessionIds(params);
  // One Session's switch may still own its lock. Let every other Session
  // take its own lock while that update is queued.
  const results = await Promise.allSettled(sessions.map(sessionId => params.apply(sessionId)));
  // Each failure belongs to its own Session. The others took the credential.
  return new Map(sessions.flatMap((sessionId, index) => {
    const result = results[index]!;
    return result.status === 'rejected' ? [[sessionId, result.reason] as const] : [];
  }));
}
