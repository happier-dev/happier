import type { ConnectedAccountServiceKey } from '@happier-dev/protocol';
import { resolveSessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import type { TrackedSession } from '@/daemon/types';
import type { ConnectedServiceRuntimeTarget } from './target';

export function resolveGroupRequiredModelIds(input: Readonly<{
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  targets: ReadonlyArray<Pick<ConnectedServiceRuntimeTarget, 'pid' | 'sessionId' | 'spawnTrackingKey' | 'activeBindings'>>;
  trackedSessions: Iterable<Pick<TrackedSession, 'pid' | 'happySessionId' | 'spawnOptions'> & { happySessionMetadataFromLocalWebhook?: Record<string, unknown> } & Partial<Pick<TrackedSession, 'trackingKey'>>>;
}>): ReadonlyArray<string> {
  const sessions = [...input.trackedSessions];
  const byTrackingKey = new Map<string, (typeof sessions)[number]>();
  const byPid = new Map<number, (typeof sessions)[number] | null>();
  for (const session of sessions) {
    if (session.trackingKey) byTrackingKey.set(session.trackingKey, session);
    byPid.set(session.pid, byPid.has(session.pid) ? null : session);
  }
  const bySessionId = new Map(sessions.flatMap(session => session.happySessionId ? [[session.happySessionId, session] as const] : []));
  const models = new Set<string>();
  const add = (modelId: string | null | undefined) => {
    const value = modelId?.trim();
    if (value && value !== 'default') models.add(value);
  };
  for (const target of input.targets) {
    if (!target.activeBindings.some(binding => binding.serviceId === input.serviceId && binding.groupId === input.groupId)) continue;
    const session = (target.sessionId ? bySessionId.get(target.sessionId) : undefined)
      ?? (target.spawnTrackingKey ? byTrackingKey.get(target.spawnTrackingKey) : byPid.get(target.pid));
    if (!session) continue;
    // The launched model and a newer next-turn intent can both consume this group's credentials.
    const { snapshot } = resolveSessionRuntimeSnapshot({ incomingOptions: session.spawnOptions ?? { directory: '.' },
      persistedMetadata: session.happySessionMetadataFromLocalWebhook });
    // Set back to the Agent's default: nobody here knows the model any more.
    if (snapshot.modelSelection?.value !== null || snapshot.teamModelSelection) add(session.spawnOptions?.modelSelection?.ref.modelId);
    add(snapshot.modelSelection?.value?.modelId);
    add(snapshot.teamModelSelection?.ref.modelId);
  }
  return [...models];
}
