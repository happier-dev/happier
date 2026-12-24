import type { ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

import { getExternalSessionFollowInventory } from '@/api/session/external/backgroundFollow/externalSessionFollowInventory';
import { resolveHostedExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionIdentity';
import { runExternalSessionIdentityBackfill, type UnresolvedExternalConversation } from '@/api/session/external/linking/externalSessionIdentityBackfill';
import type { StoredCredentials } from '@/persistence';
import { createExternalSessionSourceKeyOwnerFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { logger } from '@/ui/logger';

/**
 * Apply this Machine's exact candidates from the one-time Account discovery
 * (see `runExternalSessionIdentityBackfill`). Source keys come from the current
 * Agent projection; a hosted Session's source is the configured source that
 * holds its native id, resolved by the current global External Sessions owner.
 *
 * Settles with the conversations it could not match, or null when it could not
 * run. Some never match: their history was removed, or several sources share it.
 * The next daemon start tries them again.
 */
type BackfillInput = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  reloadController: PluginReloadController;
  signal: AbortSignal;
}>;

const pendingBackfills = new WeakMap<
  ReturnType<typeof getExternalSessionFollowInventory>,
  Readonly<{ signal: AbortSignal; work: Promise<readonly UnresolvedExternalConversation[] | null> }>
>();

export async function startDaemonExternalSessionIdentityBackfill(
  input: BackfillInput,
): Promise<readonly UnresolvedExternalConversation[] | null> {
  input.signal.throwIfAborted();
  const followInventory = getExternalSessionFollowInventory(input.credentials, input.machineId);
  const pending = pendingBackfills.get(followInventory);
  if (pending && !pending.signal.aborted) return await raceWithAbort(pending.work, input.signal);
  const work = backfill(input, followInventory);
  pendingBackfills.set(followInventory, { signal: input.signal, work });
  try {
    return await raceWithAbort(work, input.signal);
  } finally {
    if (pendingBackfills.get(followInventory)?.work === work) pendingBackfills.delete(followInventory);
  }
}

async function backfill(
  input: BackfillInput,
  followInventory: ReturnType<typeof getExternalSessionFollowInventory>,
): Promise<readonly UnresolvedExternalConversation[] | null> {
  const resolveSourceKeyOwner = async (agentId: ExternalSessionsAgentId, source: ExternalSessionsSource) => {
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ controller: input.reloadController });
    try {
      return createExternalSessionSourceKeyOwnerFromAgentProjection(lease.registry.contributes, agentId, source);
    } finally {
      await lease.release();
    }
  };
  const router = input.reloadController.currentGlobalExternalSessions;
  const result = await runExternalSessionIdentityBackfill({
    credentials: input.credentials,
    machineId: input.machineId,
    signal: input.signal,
    followInventory,
  }, {
    resolveSourceKeyOwner,
    resolveHostedIdentityTag: async ({ agentId, remoteSessionId, signal }) => {
      await router.activateConfiguredSources(agentId);
      const current = router.resolveCurrent();
      if (!current) return null;
      return await resolveHostedExternalSessionIdentityTag({
        machineId: input.machineId,
        agentId,
        remoteSessionId,
        resolveSourceIdentity: (request) => current.compositionPort.resolveSourceIdentity(request),
        resolveSourceKeyOwner,
        ...(signal ? { signal } : {}),
      });
    },
  });
  if (result.status === 'completed') return result.unresolved;
  logger.debug('[DAEMON RUN] External-session identity backfill settled', result);
  return result.status === 'already_complete' ? [] : null;
}
