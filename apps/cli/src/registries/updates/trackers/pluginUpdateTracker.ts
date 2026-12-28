import { RegistryFetchErrorV1, type RegistryUpstreamCheckV1 } from '@happier-dev/protocol/registries';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { readInstalledPluginUpdateCandidate } from '@/plugins/daemon/updateCandidate';
import type { RegistryUpdateTrackerV1 } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';

/** Native plugin channels share the existing finite registry check and plugin review. */
export function createPluginRegistryUpdateTracker(input: Omit<Parameters<typeof readInstalledPluginUpdateCandidate>[0], 'pluginId' | 'installed'> = {}): RegistryUpdateTrackerV1 {
  const store = createPluginRegistryStateStore({ happyHomeDir: input.happyHomeDir });
  let listedSources: Awaited<ReturnType<typeof store.readUpdateSources>> | undefined;
  return {
    kind: 'plugin',
    async list(keys) {
      listedSources = await store.readUpdateSources();
      const { state } = listedSources;
      const selected = keys ? new Set(keys) : null;
      return Object.entries(state.plugins).filter(([key]) => !selected || selected.has(key))
        .map(([key, record]) => ({ key, installedVersion: record.install.manifestVersion }));
    },
    async check(items) {
      const { state, admittedIntegrityByPluginId } = listedSources ?? await store.readUpdateSources();
      listedSources = undefined;
      const observations = new Map<string, RegistryUpstreamCheckV1>();
      const resolved = await Promise.all(items.map(async item => {
        input.signal?.throwIfAborted();
        const installed = state.plugins[item.key];
        if (!installed) return [item.key, { state: 'unchecked', reason: { state: 'invalid_source' } }] as const;
        const candidate = await readInstalledPluginUpdateCandidate({ ...input, pluginId: item.key, installed });
        if (candidate.state === 'unavailable' && candidate.reason.code === 'plugin_update_resolution_failed') throw candidate.reason.cause;
        const installedIntegrity = admittedIntegrityByPluginId[item.key];
        const observation: RegistryUpstreamCheckV1 = candidate.state === 'resolved'
          ? { state: (candidate.candidateCommit ? candidate.candidateCommit === installed.source.resolvedCommit
              : candidate.candidateVersion === candidate.installedVersion
                && (!candidate.candidateIntegrity || !installedIntegrity || candidate.candidateIntegrity === installedIntegrity))
              ? 'current' : 'update_available',
            latest: { kind: 'version', version: candidate.candidateVersion } }
          : candidate.reason.cause instanceof RegistryFetchErrorV1 && candidate.reason.cause.status.state === 'rate_limited'
          ? { state: 'unchecked', reason: candidate.reason.cause.status }
          : { state: 'unchecked', reason: { state: candidate.reason.code === 'authentication_required' || candidate.reason.code === 'authentication_failed'
            ? 'auth_failed' : candidate.reason.code === 'rate_limited' ? 'rate_limited'
            : candidate.reason.code === 'server_error' || candidate.reason.code === 'request_failed' ? 'unreachable' : 'invalid_source' } };
        return [item.key, observation] as const;
      }));
      for (const [key, observation] of resolved) observations.set(key, observation);
      return observations;
    },
    // Observations are returned by checkNow; plugin installed/trust state changes only through reviewed lifecycle operations.
    async record() {},
  };
}
