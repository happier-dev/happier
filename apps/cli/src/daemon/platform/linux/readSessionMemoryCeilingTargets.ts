import { readGuardSessionTitle } from '../../guard/readGuardSessionTitle';
import { waitForChangeOrDeadline } from '../../lifecycle/waitForChangeOrDeadline';
import type { createProcessOwnershipRuntime } from '../../processes/ownership/processOwnershipRuntime';
import type { TrackedSession } from '../../types';
import type { SessionMemoryCeilingReadTarget } from './sessionMemoryCeiling';

export function createReadSessionMemoryCeilingTargets(input: Readonly<{
  signal: AbortSignal;
  ownership: Pick<ReturnType<typeof createProcessOwnershipRuntime>, 'readOwners'>;
  trackedSessions(): Iterable<TrackedSession>;
  isTrackedCurrent(tracked: TrackedSession): boolean;
  readMetadata(tracked: TrackedSession, signal: AbortSignal): Promise<Readonly<Record<string, unknown>> | null>;
}>) {
  return async (callerSignal?: AbortSignal, sessionId?: string): Promise<readonly SessionMemoryCeilingReadTarget[]> => {
    const signal = callerSignal ?? input.signal;
    const targets: SessionMemoryCeilingReadTarget[] = [];
    await waitForChangeOrDeadline({ signal, waitForChange: async () => {
      signal.throwIfAborted();
      const sessions = [...input.trackedSessions()].filter(item => sessionId === undefined || item.happySessionId === sessionId);
      const trackedPids = [...new Set(sessions.flatMap(item =>
        [item.pid, item.sessionRunnerPid].filter((pid): pid is number => typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0),
      ))];
      if (trackedPids.length === 0) return;
      const ownership = await input.ownership.readOwners({
        freshness: 'fresh',
        pids: trackedPids,
        fields: ['cgroup', 'ownershipEnvironment'],
      });
      signal.throwIfAborted();
      if (ownership.status !== 'ok') throw new Error('guard_ceiling_ownership_unavailable');
      for (const root of ownership.roots) {
        const attribution = root.requesterWorkAttributionV1;
        if (!root.live || root.owner.kind !== 'session' || !attribution
          || sessionId !== undefined && root.owner.sessionId !== sessionId) continue;
        const ownerSessionId = root.owner.sessionId;
        const tracked = [...input.trackedSessions()].find(item => item.happySessionId === ownerSessionId
          && (item.sessionRunnerPid ?? item.pid) === root.pid);
        if (!tracked) continue;
        if (tracked.scopedSessionRequester) {
          // The local runner has already published its metadata. There is no guest Account read here.
          targets.push({ tracked, root, attribution, label: null, metadata: tracked.happySessionMetadataFromLocalWebhook ?? {} });
          continue;
        }
        let target: SessionMemoryCeilingReadTarget | null = null;
        try {
          const metadata = await input.readMetadata(tracked, signal);
          if (metadata) target = { tracked, root, label: readGuardSessionTitle(metadata), attribution, metadata };
        } catch (cause) {
          target = { tracked, root, failure: { code: 'guard_ceiling_session_metadata_unavailable', cause } };
        }
        signal.throwIfAborted();
        if (!target && input.isTrackedCurrent(tracked))
          targets.push({ tracked, root, failure: { code: 'guard_ceiling_session_metadata_unavailable' } });
        if (target) targets.push(target);
      }
    } });
    signal.throwIfAborted();
    return targets;
  };
}
