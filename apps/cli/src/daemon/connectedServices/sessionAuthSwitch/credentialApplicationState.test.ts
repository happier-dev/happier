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

  it.each(['self_managed', 'superseded'] as const)(
    'returns a %s Codex renewal before a manual switch releases the Session lock',
    async (response) => {
      const core = createConnectedServiceSessionAuthSwitchCore();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const manual = core.run({ sessionId: 'sess_1', reason: 'manual', execute: async () => {
        entered.resolve();
        await release.promise;
      } });
      await entered.promise;
      const serviceId = 'happier.agent.codex/openai-codex';
      const codexTracked = { ...tracked, spawnOptions: {
        directory: '',
        connectedServices: { v: 2 as const, bindingsByServiceId: { [serviceId]: {
          source: 'connected' as const, selection: 'profile' as const, profileId: 'work',
        } } },
      } };
      const applyGeneration = vi.fn(async () => ({ ok: true as const, action: 'restart_requested' }));
      const runtimeOwnsRefreshedCredential = vi.fn(async () => response);
      const renewal = applyConnectedServiceCredentialUpdate({ core, sessionId: 'sess_1', serviceId,
        profileId: 'work', getTrackedSession: () => codexTracked, applyGeneration,
        canOfferRuntimeManagedRenewal: () => true, runtimeOwnsRefreshedCredential,
      });
      try {
        await expect(Promise.race([renewal, new Promise(resolve => setImmediate(() => resolve('blocked')))]))
          .resolves.toEqual({ status: 'unchanged' });
        expect(runtimeOwnsRefreshedCredential).toHaveBeenCalledExactlyOnceWith(codexTracked, serviceId, true);
        expect(applyGeneration).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await manual;
        await renewal;
      }
    },
  );

  it.each(['fx', 'codex'] as const)(
    'renews a ChatGPT binding when the %s runtime does not accept a managed renewal',
    async (backendId) => {
      const serviceId = 'happier.agent.codex/openai-codex';
      const session = { ...tracked, spawnOptions: {
        ...tracked.spawnOptions!,
        backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId } as const,
        connectedServices: { v: 2 as const, bindingsByServiceId: {
          [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
        } },
      } };
      const applyGeneration = vi.fn(async () => ({ ok: true as const, action: 'restart_requested' }));
      const runtimeOwnsRefreshedCredential = vi.fn(async () => 'restart' as const);
      const canOfferManagedRenewal = backendId === 'codex';
      await expect(applyConnectedServiceCredentialUpdate({ sessionId: 'sess_1', serviceId, profileId: 'work',
        canOfferRuntimeManagedRenewal: () => canOfferManagedRenewal, core: createConnectedServiceSessionAuthSwitchCore(),
        getTrackedSession: () => session, applyGeneration, runtimeOwnsRefreshedCredential,
      })).resolves.toEqual({ status: 'restart_requested' });
      expect(runtimeOwnsRefreshedCredential).toHaveBeenCalledExactlyOnceWith(session, serviceId, canOfferManagedRenewal);
      expect(applyGeneration).toHaveBeenCalledOnce();
    },
  );

  it('rechecks the ChatGPT binding after a transition restores the runner', async () => {
    const core = createConnectedServiceSessionAuthSwitchCore();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const serviceId = 'happier.agent.codex/openai-codex';
    let session: TrackedSession | null = null;
    const manual = core.run({ sessionId: 'sess_1', reason: 'manual', execute: async () => {
      entered.resolve();
      await release.promise;
      session = { ...tracked, spawnOptions: {
        directory: '',
        connectedServices: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } },
      } };
    } });
    await entered.promise;
    const applyGeneration = vi.fn(async () => ({ ok: true as const, action: 'restart_requested' }));
    const renewal = applyConnectedServiceCredentialUpdate({ core, sessionId: 'sess_1', serviceId,
      profileId: 'work', getTrackedSession: () => session, applyGeneration,
      canOfferRuntimeManagedRenewal: () => false,
      runtimeOwnsRefreshedCredential: async () => 'restart',
    });
    try {
      await expect(Promise.race([renewal, new Promise(resolve => setImmediate(() => resolve('blocked')))]))
        .resolves.toBe('blocked');
    } finally {
      release.resolve();
      await manual;
      await renewal;
    }
    await expect(renewal).resolves.toEqual({ status: 'restart_requested' });
    expect(applyGeneration).toHaveBeenCalledOnce();
  });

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
