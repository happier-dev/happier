import { describe, expect, it, vi } from 'vitest';

import type { TrackedSession } from '@/daemon/types';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import { createConnectedServiceSessionAuthSwitchCore } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { applyConnectedServiceCredentialUpdate, readConnectedServiceCredentialApplicationState } from './credentialApplicationState';

describe('connected-service credential application admission', () => {
  it.each(['openai-codex', 'happier.agent.codex/openai-codex'])('retains the actual selected pool member and generation for %s ingress', (serviceId) => {
    const state = readConnectedServiceCredentialApplicationState({
      serviceId,
      connectedServicesBindingsRaw: { v: 2, retiredBindingsField: true, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'selected', retiredBindingField: true },
      } },
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
        kind: 'group', serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', activeProfileId: 'selected',
        fallbackProfileId: 'fallback', generation: 7, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      }]) },
    });
    expect(state?.binding).toEqual({ source: 'connected', selection: 'group', groupId: 'pool', profileId: 'selected' });
    expect(state?.childSelection).toMatchObject({ kind: 'group', groupId: 'pool', activeProfileId: 'selected',
      fallbackProfileId: 'fallback', generation: 7, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' });
  });
});

describe('connected-service credential update application', () => {
  const serviceId = 'happier.agent.antigravity/antigravity-account' as const;
  const tracked = { pid: 1, happySessionId: 'sess_1', spawnOptions: {
    connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId: 'agy', profileId: 'work' } } },
    environmentVariables: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'group', serviceId, groupId: 'agy',
      activeProfileId: 'work', fallbackProfileId: 'work', generation: 4, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' }]) },
  } } as unknown as TrackedSession;

  it.each([[true, 'unchanged', 0], [false, 'restart_requested', 1]] as const)(
    'refreshing the running account when the runtime owns its refresh=%s is %s',
    async (runtimeOwnsRefresh, status, applications) => {
      const applyGeneration = vi.fn(async () => ({ ok: true as const, action: 'restart_requested' }));
      await expect(applyConnectedServiceCredentialUpdate({ sessionId: 'sess_1', serviceId, profileId: 'work',
        core: createConnectedServiceSessionAuthSwitchCore(), getTrackedSession: () => tracked, applyGeneration,
        runtimeOwnsRefreshedCredential: async () => runtimeOwnsRefresh ? 'self_managed' : 'restart',
      })).resolves.toEqual({ status });
      expect(applyGeneration).toHaveBeenCalledTimes(applications);
    });
});
