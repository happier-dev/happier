import '@/testkit/http/vendorNetworkGuard';
import { describe, expect, it, vi } from 'vitest';
import { ConnectedServiceBindingsV2Schema, readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { serializeConnectedServiceChildSelectionValues } from '../connectedServiceChildEnvironment';

import type { ApiClient } from '@/api/api';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { ConnectedServiceRefreshCoordinator } from './ConnectedServiceRefreshCoordinator';
import { applyConnectedServiceProjectionCredentialUpdate } from './applyConnectedServiceProjectionCredentialUpdate';

function target() {
  return {
    pid: 42,
    agentId: 'codex' as const,
    sessionId: 'session-42',
    materializationKey: 'materialization-42',
    bindings: [{
      serviceId: 'openai-codex' as const,
      profileId: 'work',
    }],
  };
}

async function unexpectedPresenceRead(): Promise<never> {
  throw new Error('Current credential presence read was unnecessary');
}

describe('applyConnectedServiceProjectionCredentialUpdate', () => {
  it.each(['absent', 'present', 'unavailable', 'rebound', 'new-recipient'] as const)(
    'settles projected deletion against current profile presence with refresh disabled (%s)',
    async (state) => {
      let targets = [target()];
      const readCurrentCredentialPresence = vi.fn(async (): Promise<'present' | 'absent'> => {
        if (state === 'unavailable') throw new Error('Current profile presence unavailable');
        if (state === 'rebound') targets = [{ ...target(), bindings: [{ serviceId: 'openai-codex', profileId: 'other' }] }];
        if (state === 'new-recipient') targets.push({ ...target(), pid: 43, sessionId: 'session-43', materializationKey: 'materialization-43' });
        return state === 'present' ? 'present' : 'absent';
      });
      const stopSession = vi.fn(async (sessionId: string) => {
        targets = targets.filter((target) => target.sessionId !== sessionId);
        return { status: 'stopped' as const };
      });

      const delivery = applyConnectedServiceProjectionCredentialUpdate({
        input: {
          serviceId: 'openai-codex',
          profileId: 'work',
          credentialPresence: { status: 'absent' },
          executionAuthority: 'passive_projection',
        },
        listSessionRuntimeTargets: () => targets,
        readCurrentCredentialPresence,
        stopSession,
        getRefreshCoordinator: () => null,
      });

      if (state === 'unavailable') await expect(delivery).rejects.toThrow('Current profile presence unavailable');
      else await expect(delivery).resolves.toBeUndefined();
      if (state === 'absent' || state === 'new-recipient') expect(stopSession).toHaveBeenCalledExactlyOnceWith('session-42');
      else expect(stopSession).not.toHaveBeenCalled();
      expect(readCurrentCredentialPresence).toHaveBeenCalledOnce();
    },
  );

  it('keeps the parent Session running when the removed binding belongs only to its Run', async () => {
    const registry = new ConnectedServiceRuntimeRegistry();
    const serviceId = 'acme.plugin/novel-service';
    const sessionId = 'session-42';
    const bindings = (profileId: string) => ({
      v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId } },
    });
    registry.registerTarget({ ...target(), connectedServicesBindingsRaw: bindings('parent') });
    registry.registerRunTarget({
      ...target(), pid: 43, runKey: 'owned-run', materializationKey: 'run-materialization',
      connectedServicesBindingsRaw: bindings('run'),
    });
    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api: {} as ApiClient, credentials: { token: 'token', encryption: null },
      machineIdProvider: () => 'machine', activeServerDir: '/tmp/qualified-projection', baseDir: '/tmp/qualified-projection',
      refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => 1_000,
      runtimeRegistry: registry, onAuthUpdated,
    });
    const stopSession = vi.fn(async () => {
      registry.unregisterPid(42);
      return { status: 'stopped' as const };
    });
    const deps = {
      listSessionRuntimeTargets: () => registry.listRefreshTargets().filter(target => registry.isSessionTarget(target)),
      readCurrentCredentialPresence: async () => 'absent' as const,
      stopSession,
      getRefreshCoordinator: () => coordinator,
    };
    const present = { status: 'present', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' } as const;
    const base = { serviceId, executionAuthority: 'passive_projection' } as const;
    await applyConnectedServiceProjectionCredentialUpdate({
      ...deps, input: { ...base, profileId: 'run', credentialPresence: present },
    });
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      affectedTargets: [expect.objectContaining({ materializationKey: 'run-materialization' })],
    }));
    const absent = { status: 'absent' } as const;
    await expect(applyConnectedServiceProjectionCredentialUpdate({
      ...deps, input: { ...base, profileId: 'run', credentialPresence: absent },
    })).resolves.toBeUndefined();
    expect(stopSession).not.toHaveBeenCalled();
    await expect(applyConnectedServiceProjectionCredentialUpdate({
      ...deps, input: { ...base, profileId: 'parent', credentialPresence: absent },
    })).resolves.toBeUndefined();
    expect(stopSession).toHaveBeenCalledExactlyOnceWith(sessionId);
  });

  it('does not acknowledge a present credential revision without its materialization owner', async () => {
    await expect(applyConnectedServiceProjectionCredentialUpdate({
      input: {
        serviceId: 'openai-codex',
        profileId: 'work',
        credentialPresence: {
          status: 'present',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        },
        executionAuthority: 'passive_projection',
      },
      listSessionRuntimeTargets: () => [target()],
      readCurrentCredentialPresence: unexpectedPresenceRead,
      stopSession: vi.fn(),
      getRefreshCoordinator: () => null,
    })).rejects.toThrow('connected_service_credential_projection_materialization_owner_unavailable');
  });

  it('delegates a present credential revision to the refresh materialization owner', async () => {
    const handleExternalCredentialUpdate = vi.fn(async () => {});
    const input = {
      serviceId: 'openai-codex' as const,
      profileId: 'work',
      credentialPresence: {
        status: 'present' as const,
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      },
      executionAuthority: 'fresh_user_action' as const,
    };

    await applyConnectedServiceProjectionCredentialUpdate({
      input,
      listSessionRuntimeTargets: () => [target()],
      readCurrentCredentialPresence: unexpectedPresenceRead,
      stopSession: vi.fn(),
      getRefreshCoordinator: () => ({ handleExternalCredentialUpdate }),
    });

    expect(handleExternalCredentialUpdate).toHaveBeenCalledWith(input);
  });

  it('distributes a novel qualified credential revision to each exact runtime target without a legacy service identity', async () => {
    const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
    const serviceId = 'acme.plugin/novel-service';
    for (const [pid, profileId] of [[42, 'work'], [43, 'work'], [44, 'other']] as const) {
      runtimeRegistry.registerTarget({
        pid, agentId: 'codex', sessionId: `session-${pid}`, materializationKey: `materialization-${pid}`,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId },
        } },
      });
    }
    type AuthUpdate = Parameters<NonNullable<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]['onAuthUpdated']>>[0];
    const applications: AuthUpdate[] = [];
    const coordinator = new ConnectedServiceRefreshCoordinator({
      // API is a system boundary; this registry-only qualified dispatch must make no request.
      api: {} as ApiClient, credentials: { token: 'token', encryption: null },
      machineIdProvider: () => 'machine', activeServerDir: '/tmp/qualified-projection', baseDir: '/tmp/qualified-projection',
      refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => 1_000,
      runtimeRegistry, onAuthUpdated: (event) => { applications.push(event); },
    });
    const input = {
      serviceId, profileId: 'work',
      credentialPresence: { status: 'present', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' },
      executionAuthority: 'passive_projection',
    } as const;
    await applyConnectedServiceProjectionCredentialUpdate({
      input, listSessionRuntimeTargets: () => runtimeRegistry.listRefreshTargets(),
      readCurrentCredentialPresence: unexpectedPresenceRead,
      stopSession: async () => { throw new Error('Present credential must not stop the lifecycle'); },
      getRefreshCoordinator: () => coordinator,
    });
    expect(applications).toHaveLength(1);
    expect(applications[0]).toMatchObject({
      binding: { serviceId, profileId: 'work' }, credentialPresence: input.credentialPresence,
      executionAuthority: 'passive_projection',
    });
    expect(applications[0]?.affectedTargets.map((target) => target.sessionId).sort()).toEqual(['session-42', 'session-43']);
  });

  it.each(['openai-codex', 'acme.plugin/novel-service'] as const)(
    'applies %s revisions only to targets whose applied credential changed', async (serviceId) => {
      const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
      const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
      const staleRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
      const canonicalServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
      if (!canonicalServiceId) throw new Error('Missing canonical fixture service');
      for (let pid = 1; pid <= 53; pid++) {
        runtimeRegistry.registerTarget({
          pid, agentId: 'codex', sessionId: `session-${pid}`, materializationKey: `materialization-${pid}`,
          connectedServicesBindingsRaw: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
            [canonicalServiceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
          } }),
          connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([{ kind: 'profile', serviceId: canonicalServiceId,
            profileId: 'work', credentialRevision: revision }]),
        });
      }
      type AuthUpdate = Parameters<NonNullable<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]['onAuthUpdated']>>[0];
      const applications: AuthUpdate[] = [];
      let credentialReads = 0;
      const coordinator = new ConnectedServiceRefreshCoordinator({
        // HTTP is a system boundary; unchanged targets must not reacquire credentials.
        api: { getAccountEncryptionMode: async () => {
          credentialReads++;
          throw new Error('Already-applied credentials were reacquired');
        } } as unknown as ApiClient, credentials: { token: 'token', encryption: null },
        machineIdProvider: () => 'machine', activeServerDir: '/tmp/current-projection', baseDir: '/tmp/current-projection',
        refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => 1_000,
        runtimeRegistry, onAuthUpdated: (event) => { applications.push(event); },
      });
      const input = { serviceId, profileId: 'work',
        credentialPresence: { status: 'present', credentialRevision: revision },
        executionAuthority: 'passive_projection' } as const;
      const apply = () => applyConnectedServiceProjectionCredentialUpdate({
        input, listSessionRuntimeTargets: () => runtimeRegistry.listRefreshTargets(),
        readCurrentCredentialPresence: unexpectedPresenceRead,
        stopSession: async () => { throw new Error('Present credential must not stop the lifecycle'); },
        getRefreshCoordinator: () => coordinator,
      });
      const outcomes = await Promise.allSettled([apply(), apply()]);
      expect(credentialReads).toBe(0);
      expect(applications).toEqual([]);
      expect(outcomes.every(outcome => outcome.status === 'fulfilled')).toBe(true);
      if (serviceId === 'acme.plugin/novel-service') {
        const target = runtimeRegistry.getBySessionId('session-53')!;
        runtimeRegistry.adoptExactCredentialRevisionForTarget({ target, serviceId,
          expectedCredentialRevision: revision, credentialRevision: staleRevision });
        await apply();
        expect(applications.flatMap(event => event.affectedTargets.map(target => target.sessionId)))
          .toEqual(['session-53']);
      }
    },
  );

  it.each(['late-first-credential', 'withdrawn-binding'] as const)(
    'applies a revision after %s through the retained target selection', async state => {
      const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
      const serviceId = 'acme.plugin/novel-service';
      const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
      runtimeRegistry.registerTarget({
        pid: 42, agentId: 'codex', sessionId: 'session-42', materializationKey: 'materialization-42',
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } },
        ...(state === 'withdrawn-binding' ? { connectedServiceSelectionsEnvRaw: JSON.stringify([
          { kind: 'profile', serviceId, profileId: 'work', credentialRevision: revision },
        ]) } : {}),
      });
      if (state === 'withdrawn-binding') {
        const registered = runtimeRegistry.getBySessionId('session-42')!;
        // The real switch owner withdraws applied bindings before attempting mutation.
        expect(runtimeRegistry.withdrawSessionGroupApplicationBindings(registered)).not.toBeNull();
        expect(runtimeRegistry.listRefreshTargets()[0]?.activeBindings).toEqual([]);
      }
      expect(runtimeRegistry.listRefreshTargets()[0]?.bindings).toEqual([{ serviceId, profileId: 'work' }]);
      const appliedSessions: Array<string | null> = [];
      const coordinator = new ConnectedServiceRefreshCoordinator({
        api: {} as ApiClient, credentials: { token: 'token', encryption: null },
        machineIdProvider: () => 'machine', activeServerDir: '/tmp/late-projection', baseDir: '/tmp/late-projection',
        refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => 1_000, runtimeRegistry,
        onAuthUpdated: event => { appliedSessions.push(...event.affectedTargets.map(target => target.sessionId)); },
      });
      await applyConnectedServiceProjectionCredentialUpdate({
        input: { serviceId, profileId: 'work', credentialPresence: { status: 'present', credentialRevision: revision },
          executionAuthority: 'passive_projection' },
        listSessionRuntimeTargets: () => runtimeRegistry.listRefreshTargets(),
        readCurrentCredentialPresence: unexpectedPresenceRead,
        stopSession: async () => { throw new Error('Present credential must not stop the lifecycle'); },
        getRefreshCoordinator: () => coordinator,
      });
      expect(appliedSessions).toEqual(['session-42']);
    },
  );

  it('leaves a legacy-unfenced projection untouched', async () => {
    const stopSession = vi.fn();
    await expect(applyConnectedServiceProjectionCredentialUpdate({
      input: {
        serviceId: 'openai-codex',
        profileId: 'work',
        credentialPresence: { status: 'legacy_unfenced' },
        executionAuthority: 'runtime_recovery',
      },
      listSessionRuntimeTargets: () => [target()],
      readCurrentCredentialPresence: unexpectedPresenceRead,
      stopSession,
      getRefreshCoordinator: () => null,
    })).resolves.toBeUndefined();
    expect(stopSession).not.toHaveBeenCalled();
  });
});
