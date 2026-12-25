import { isDeepStrictEqual } from 'node:util';

import { logger } from '@/ui/logger';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import type { TrackedSession } from '../types';
import type { LiveWorkItemV1, LiveWorkListenerV1, LiveWorkProducerV1 } from './managedActivity';
import type { createSpawnRequestCoalescer } from '../spawn/spawnRequestCoalescer';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { projectSessionLiveWorkItems } from '@/agent/runtime/session/input/sessionLiveWorkEligibility';

/** A runner's live work carried in its own `/session-activity-changed` push, ordered per runner process. */
export type PushedSessionLiveWork = Readonly<{ runnerPid: number; revision: number; activity: SessionInputLiveWork }>;

const UNKNOWN_ATTRIBUTION: LiveWorkItemV1['attribution'] = Object.freeze({ kind: 'unknown' } as const);
const UNKNOWN_ACTIVITY: SessionInputLiveWork = Object.freeze({ session: 'unknown', input: 'unknown' } as const);

type CachedProjectedSessionItems = Readonly<{
  sessionId: string | undefined;
  activity: SessionInputLiveWork;
  attribution: LiveWorkItemV1['attribution'];
  metadata: TrackedSession['happySessionMetadataFromLocalWebhook'];
  metadataPath: string | undefined;
  metadataMachineId: string | undefined;
  workspaceLocation: NonNullable<TrackedSession['happySessionMetadataFromLocalWebhook']>['sessionWorkspaceLocationV1'];
  directory: string | undefined;
  items: readonly LiveWorkItemV1[];
}>;

/** Queries the live host rather than deriving idle from a nullable turn marker or process presence. */
export function createSessionLiveWorkProducer(params: Readonly<{
  readSessions: () => readonly TrackedSession[];
  /** Whom a tracked Session runs for, when the caller also hosts scoped Sessions. */
  readRequester?: (tracked: TrackedSession) => TrackedSession['requesterWorkAttributionV1'];
  /** The daemon composition owns exact current requester-safe Session transport. */
  readActivity: (tracked: TrackedSession) => Promise<SessionInputLiveWork>;
  startup?: Pick<ReturnType<typeof createSpawnRequestCoalescer>, 'readInFlightRequests' | 'subscribeChanges'>;
}>): LiveWorkProducerV1 & Readonly<{
  notifyChanged: LiveWorkListenerV1;
  /**
   * A runner's change. Its pushed live work applies without a read; a content-free change, or a push
   * the daemon cannot attribute to the tracked runner process, is a gap that rereads that runner.
   */
  notifySessionChanged(sessionId: string | null, pushed?: PushedSessionLiveWork): void;
  /** A runner can be asked again. That is no work: only a runner without a report is read. */
  notifySessionReachable(sessionId: string): void;
  /** The processes of these Sessions ended. */
  notifySessionsEnded(ended: readonly TrackedSession[]): void;
  subscribe(listener: LiveWorkListenerV1, sessionId?: string): () => void;
}> {
  const listeners = new Set<Readonly<{ listener: LiveWorkListenerV1; sessionId?: string }>>();
  // Runners push their live work after every change (`subscribeLiveWork` →
  // `/session-activity-changed`), which a passive refresh applies without a read. Content-free
  // pushes invalidate, and a passive refresh rereads only those runners; failed/unknown
  // observations are never retained.
  const retained = new WeakMap<TrackedSession, Readonly<{ sessionId: string; activity: SessionInputLiveWork; pushed?: true }>>();
  // Retain per-session projected items keyed by the exact input references so unchanged
  // sessions keep stable LiveWorkItemV1 identities across sibling activity pushes.
  const projectedItemsBySession = new WeakMap<TrackedSession, CachedProjectedSessionItems>();
  // Not cleared by reads: a delayed older push never replaces a newer one from the same process,
  // and a read reply never replaces a push accepted after that read was issued.
  const pushedRevisions = new WeakMap<TrackedSession, Readonly<{
    runnerPid: number; revision: number; sessionId: string; activity: SessionInputLiveWork;
  }>>();
  // An exit is told twice, before and after the process leaves the set, and the read between them drops the report.
  const endedAtRest = new WeakSet<TrackedSession>();
  const invalidatedSessionIds = new Set<string>();
  let invalidatedAll = true;
  const projectSessionItems = (tracked: TrackedSession, activity: SessionInputLiveWork): readonly LiveWorkItemV1[] => {
    const sessionId = tracked.happySessionId;
    const requester = params.readRequester ? params.readRequester(tracked) : tracked.requesterWorkAttributionV1;
    const attribution = requester ?? UNKNOWN_ATTRIBUTION;
    const metadata = tracked.happySessionMetadataFromLocalWebhook;
    const metadataPath = metadata?.path;
    const metadataMachineId = metadata?.machineId;
    const workspaceLocation = metadata?.sessionWorkspaceLocationV1;
    const directory = tracked.spawnOptions?.directory;
    const cached = projectedItemsBySession.get(tracked);
    if (
      cached
      && cached.sessionId === sessionId
      && cached.activity === activity
      && isDeepStrictEqual(cached.attribution, attribution)
      && cached.metadata === metadata
      && cached.metadataPath === metadataPath
      && cached.metadataMachineId === metadataMachineId
      && cached.workspaceLocation === workspaceLocation
      && cached.directory === directory
    ) {
      return cached.items;
    }
    const candidatePath = metadataPath ?? directory;
    const machineId = requester?.machineId ?? metadataMachineId;
    const workspacePath = candidatePath && machineId
      ? resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath }).machinePath
      : candidatePath;
    const workspace = workspacePath ? { workspacePath } : {};
    const items = projectSessionLiveWorkItems(activity).map(item => ({
      ...item, ownerRef: tracked, attribution, ...workspace,
    } satisfies LiveWorkItemV1));
    projectedItemsBySession.set(tracked, {
      sessionId,
      activity,
      attribution,
      metadata,
      metadataPath,
      metadataMachineId,
      workspaceLocation,
      directory,
      items,
    });
    return items;
  };
  const notifyListeners = (sessionId: string | null, change?: 'observation') => {
    for (const subscription of listeners) {
      if (sessionId === null || subscription.sessionId === undefined || subscription.sessionId === sessionId) {
        subscription.listener(change);
      }
    }
  };
  const invalidate = (sessionId: string | null) => {
    if (sessionId === null) invalidatedAll = true;
    else invalidatedSessionIds.add(sessionId);
    notifyListeners(sessionId);
  };
  /** Unattributed edges (process set, transport) reread every runner. */
  const notifyChanged: LiveWorkListenerV1 = change => {
    invalidatedAll = true;
    for (const { listener } of listeners) listener(change);
  };
  return {
    async read(scope) {
      const sessions = params.readSessions();
      // Explicit confirmations and unattributed (structural) changes read every runner.
      const rereadAll = scope !== 'changed' || invalidatedAll;
      const invalidated = invalidatedSessionIds.size > 0 ? new Set(invalidatedSessionIds) : null;
      invalidatedAll = false;
      invalidatedSessionIds.clear();

      type SessionObservation = Readonly<{ tracked: TrackedSession; sessionId: string | undefined; activity: SessionInputLiveWork }>;
      const cachedObservations = new Map<TrackedSession, SessionObservation>();
      const pendingTargets: Array<Readonly<{
        tracked: TrackedSession;
        sessionId: string;
        previous: Readonly<{ sessionId: string; activity: SessionInputLiveWork; pushed?: true }> | undefined;
      }>> = [];

      for (const tracked of sessions) {
        const sessionId = tracked.happySessionId;
        if (!sessionId) {
          cachedObservations.set(tracked, { tracked, sessionId, activity: UNKNOWN_ACTIVITY });
          continue;
        }
        const previous = retained.get(tracked);
        if (!rereadAll && previous?.sessionId === sessionId && !invalidated?.has(sessionId)) {
          cachedObservations.set(tracked, { tracked, sessionId, activity: previous.activity });
          continue;
        }
        pendingTargets.push({ tracked, sessionId, previous });
      }

      let currentSessions: readonly TrackedSession[] = sessions;
      if (pendingTargets.length > 0) {
        const freshObservations = await Promise.all(pendingTargets.map(async ({ tracked, sessionId, previous }) => {
          let activity: SessionInputLiveWork = UNKNOWN_ACTIVITY;
          const pushedBeforeRead = pushedRevisions.get(tracked);
          retained.delete(tracked);
          try {
            const read = await params.readActivity(tracked);
            // A push accepted after this read was issued is at least as new as the reply, even
            // when a concurrent read has since dropped it from `retained`. The runner pushes only
            // its own changes, so a stale reply kept here would never be corrected.
            const pushed = pushedRevisions.get(tracked);
            if (pushed && pushed !== pushedBeforeRead && pushed.sessionId === sessionId) {
              activity = pushed.activity;
              retained.set(tracked, { sessionId, activity, pushed: true });
            } else {
              activity = read;
              retained.set(tracked, { sessionId, activity });
            }
          } catch {
            // Missing live coverage stays unknown, except that a passive refresh after a
            // structural change keeps this runner's latest report, pushed or read: the
            // runner pushes every change, so nothing it reported has changed, and a reader
            // that lost its authority (a withdrawn requester) must still see the runner
            // settle. A content-free change supersedes it; confirmations stay fresh.
            const latest = retained.get(tracked) ?? previous;
            if (latest && latest.sessionId === sessionId && !invalidated?.has(sessionId)) {
              retained.set(tracked, latest);
              if (scope === 'changed') activity = latest.activity;
            }
          }
          return { tracked, sessionId, activity };
        }));
        for (const observation of freshObservations) {
          cachedObservations.set(observation.tracked, observation);
        }
        // Reconcile the current process set after network reads: neither a retired
        // occurrence's reply nor an omitted new process can prove the successor idle.
        currentSessions = params.readSessions();
      }

      const items: LiveWorkItemV1[] = [];
      let hasUnknown = false;
      const inFlightStartup = params.startup?.readInFlightRequests();
      if (inFlightStartup?.length) {
        for (const ownerRef of inFlightStartup) {
          items.push({
            category: 'setup' as const, ownerRef, attribution: UNKNOWN_ATTRIBUTION, state: 'active' as const,
          });
        }
      }
      for (const tracked of currentSessions) {
        const observed = cachedObservations.get(tracked);
        const activity: SessionInputLiveWork = observed && observed.sessionId === tracked.happySessionId
          ? observed.activity : UNKNOWN_ACTIVITY;
        const projected = projectSessionItems(tracked, activity);
        for (const item of projected) {
          items.push(item);
          if (item.state === 'unknown') hasUnknown = true;
        }
      }
      return { items, coverage: hasUnknown ? 'unknown' as const : 'complete' as const };
    },
    subscribe(listener, sessionId?: string) {
      const subscription = { listener, sessionId };
      listeners.add(subscription);
      const unsubscribeStartup = params.startup?.subscribeChanges(listener);
      return () => { listeners.delete(subscription); unsubscribeStartup?.(); };
    },
    notifyChanged,
    notifySessionsEnded(ended) {
      // Ending a Session that was already resting is no use of the computer.
      for (const tracked of ended) {
        const last = retained.get(tracked);
        if (last !== undefined && last.sessionId === tracked.happySessionId
          && projectSessionLiveWorkItems(last.activity).every(item => item.state === 'settled')) endedAtRest.add(tracked);
      }
      notifyChanged(ended.length > 0 && ended.every(tracked => endedAtRest.has(tracked)) ? 'observation' : undefined);
    },
    notifySessionReachable(sessionId) { notifyListeners(sessionId, 'observation'); },
    notifySessionChanged(sessionId, pushed) {
      const tracked = pushed && sessionId !== null ? params.readSessions().find(candidate =>
        candidate.happySessionId === sessionId
        // The daemon may track the launcher process; the runner reports under its own.
        && (candidate.pid === pushed.runnerPid || candidate.sessionRunnerPid === pushed.runnerPid)) : undefined;
      if (!pushed || !tracked || sessionId === null) {
        invalidate(sessionId);
        return;
      }
      const previous = pushedRevisions.get(tracked);
      if (previous?.runnerPid === pushed.runnerPid && previous.revision >= pushed.revision) return;
      pushedRevisions.set(tracked, { runnerPid: pushed.runnerPid, revision: pushed.revision, sessionId, activity: pushed.activity });
      retained.set(tracked, { sessionId, activity: pushed.activity, pushed: true });
      logger.infoFile('[LIVE WORK] Daemon report accepted', { sessionId, runnerPid: pushed.runnerPid, revision: pushed.revision,
        agentWork: pushed.activity.session, input: pushed.activity.input, agents: pushed.activity.agents ?? 'absent' });
      notifyListeners(sessionId);
    },
  };
}
