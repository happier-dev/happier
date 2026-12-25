import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PluginConnectedAccountAuthenticationV2Schema,
  type QualifiedConnectedAccountGroupV4,
  type QualifiedConnectedAccountProfileV4,
  type QualifiedConnectedAccountPurposeBindingsV1,
} from '@happier-dev/protocol';
import type {
  HostCurrentSessionInteractionsService,
  HostSessionQuestionsRequest,
} from '@/agent/runtime/state/currentSessionUiTypes';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { applyConnectedServiceAuthGenerationToTrackedSession } from '../sessionAuthSwitch/switchSessionConnectedServiceAuth';
import type { ConnectedAccountPurposeBindingStore } from './ConnectedAccountPurposeBindingOwner';
import { createDaemonConnectedAccountPurposeBindingRuntime } from './createDaemonConnectedAccountPurposeBindingRuntime';

const authentication = PluginConnectedAccountAuthenticationV2Schema.parse({
  defaultModeId: 'manual',
  modes: [{
    id: 'manual',
    kind: 'manual',
    outcomeReconciliation: 'none',
    fields: [{ id: 'apiKey', title: 'API key', schema: { type: 'string' }, secret: true }],
  }],
});

function makeProfile(
  service: { pluginId: string; localId: string },
  accountId: string,
  displayName: string,
): QualifiedConnectedAccountProfileV4 {
  return {
    ref: { service, accountId },
    status: 'connected',
    authenticationModeId: 'manual',
    revisionSemantics: 'revisioned',
    credentialRevision: 'csr_abcdefghijklmnopqrstuv',
    configurationReady: true,
    configurationRevision: null,
    kind: 'token',
    expiresAt: null,
    providerIdentity: { accountId, email: `${accountId}@example.test` },
    displayName,
    scopes: [],
  };
}

function makeGroup(
  service: { pluginId: string; localId: string },
  groupId: string,
  displayName: string,
  accountId: string,
): QualifiedConnectedAccountGroupV4 {
  return {
    v: 1,
    ref: { service, groupId },
    incarnation: `qualified-group-row-${groupId}`,
    displayName,
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
    activeConnectedAccountId: accountId,
    generation: 1,
    runtimeStateRevision: 0,
    state: {},
    createdAt: 1,
    updatedAt: 1,
    members: [{
      v: 1,
      connectedAccountId: accountId,
      priority: 1,
      enabled: true,
      state: {},
      createdAt: 1,
      updatedAt: 1,
    }],
  };
}

function createEmptyStore(): ConnectedAccountPurposeBindingStore {
  let current: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
  const listeners = new Set<() => void>();
  return {
    read: async () => current,
    update: async (mutate) => {
      current = mutate(current);
      for (const listener of listeners) listener();
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
  };
}

describe('W21 CLI connected services parallel candidate discovery and auth-switch normalization', () => {
  let catalogRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

  beforeAll(async () => {
    catalogRuntime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude'] },
    });
  });

  afterAll(async () => {
    await catalogRuntime?.dispose();
  });

  it('overlaps multi-service purpose-binding candidate fetches while preserving exact serviceRef order', async () => {
    const services = [
      { pluginId: 'acme.ai.one', localId: 'svc-1' },
      { pluginId: 'acme.ai.two', localId: 'svc-2' },
      { pluginId: 'acme.ai.three', localId: 'svc-3' },
      { pluginId: 'acme.ai.four', localId: 'svc-4' },
    ] as const;

    let inFlight = 0;
    let maxInFlight = 0;
    const qualifiedApi = {
      listAccounts: vi.fn(async (service: { pluginId: string; localId: string }) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight -= 1;
        return {
          service,
          accounts: [makeProfile(service, `acct-${service.localId}`, `Account ${service.localId}`)],
        };
      }),
      listGroups: vi.fn(async (service: { pluginId: string; localId: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          groups: [makeGroup(service, `grp-${service.localId}`, `Group ${service.localId}`, `acct-${service.localId}`)],
        };
      }),
    };

    const runtime = createDaemonConnectedAccountPurposeBindingRuntime({
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      establishedRuntimeOwner: {
        async invokeWithReceipt() { throw new Error('unexpected materialization'); },
        invokeDirectMaterial: async () => { throw new Error('unexpected direct material'); },
      },
      qualifiedApi: qualifiedApi as never,
      store: createEmptyStore(),
      runtimeRegistry: {
        subscribe: () => () => undefined,
        async acquire() {
          return {
            isCurrent: () => true,
            resolveService: (ref) => ({
              service: ref,
              availability: 'available' as const,
              authentication,
            }),
            release: vi.fn(async () => {}),
          };
        },
      },
    });

    const seenDescriptions: string[] = [];
    const interactions = {
      request: async (request: HostSessionQuestionsRequest) => {
        const q = (request as HostSessionQuestionsRequest).questions[0];
        if (!q || q.type !== 'singleChoice') throw new Error('expected singleChoice');
        seenDescriptions.push(...q.choices.map((choice) => choice.description ?? ''));
        return {
          requestId: 'req-1',
          kind: 'questions',
          status: 'answered',
          answers: {
            [q.id]: { kind: 'singleChoice', answer: { kind: 'choice', choiceId: q.choices[0]!.id } },
          },
        };
      },
    };

    const result = await runtime.owner.requestSelection({
      purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'realtime_upstream' },
      serviceRefs: [...services],
      currentSession: { interactions: interactions as never },
      assertGenerationCurrent: () => undefined,
      reason: 'Pick upstream',
      signal: new AbortController().signal,
    });

    expect(result.account.accountId).toBe('acct-svc-1');
    expect(seenDescriptions).toEqual([
      'svc-1', 'svc-1 group',
      'svc-2', 'svc-2 group',
      'svc-3', 'svc-3 group',
      'svc-4', 'svc-4 group',
    ]);
    // RED: serial for-of loop over input.serviceRefs ran maxInFlight === 1.
    // GREEN: all 4 services fetch accounts/groups concurrently.
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });

  it('overlaps multi-service auth-switch normalization across services while preserving first-error precedence', async () => {
    const serviceIds = [
      'happier.agent.claude/anthropic',
      'happier.agent.claude/claude-subscription',
    ] as const;

    let inFlight = 0;
    let maxInFlight = 0;
    const qualifiedConnectedAccountApi = {
      listAccounts: vi.fn(async ({ service }: { service: { pluginId: string; localId: string } }) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight -= 1;
        return {
          service,
          accounts: [makeProfile(service, 'acct-1', 'Primary')],
        };
      }),
      readGroup: vi.fn(async () => null),
    };

    const selectedBindings = {
      v: 2 as const,
      bindingsByServiceId: {
        [serviceIds[0]]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'acct-1' },
        [serviceIds[1]]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'acct-1' },
      },
    };

    const unexpectedEffect = async (): Promise<never> => { throw new Error('Unexpected effect in a dry run'); };
    const runtimeEffects = { resolveContinuity: unexpectedEffect, restartSession: unexpectedEffect,
      registerHotApplyTargets: unexpectedEffect, emitSessionEvent: unexpectedEffect, hotApply: unexpectedEffect };
    const okResult = await applyConnectedServiceAuthGenerationToTrackedSession({
      ...runtimeEffects,
      getChildren: () => [],
      resolveInactiveSession: async () => ({
        agentId: 'claude',
        connectedServices: selectedBindings,
      }),
      api: {} as never,
      qualifiedConnectedAccountApi: qualifiedConnectedAccountApi as never,
      persistSessionBindings: async () => {},
      dryRun: true,
      request: {
        sessionId: 'sess_w21',
        agentId: 'claude',
        bindings: selectedBindings,
      },
    });

    expect(okResult).toMatchObject({ ok: true, action: 'unchanged' });
    // RED: serial for-of loop over Object.entries(bindingsByServiceId) ran maxInFlight === 1.
    // GREEN: both services validate concurrently.
    expect(maxInFlight).toBeGreaterThanOrEqual(2);

    // First-error precedence across concurrent async validation:
    // service #1 fails with group_missing AFTER 35ms while service #2 fails with profile_missing in 5ms.
    const orderedErrorApi = {
      listAccounts: vi.fn(async ({ service }: { service: { pluginId: string; localId: string } }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { service, accounts: [] };
      }),
      readGroup: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 35));
        return null;
      }),
    };
    const firstErrorResult = await applyConnectedServiceAuthGenerationToTrackedSession({
      ...runtimeEffects,
      getChildren: () => [],
      resolveInactiveSession: async () => ({
        agentId: 'claude',
        connectedServices: selectedBindings,
      }),
      api: {} as never,
      qualifiedConnectedAccountApi: orderedErrorApi as never,
      persistSessionBindings: async () => {},
      dryRun: true,
      request: {
        sessionId: 'sess_w21',
        agentId: 'claude',
        bindings: {
          v: 2,
          bindingsByServiceId: {
            [serviceIds[0]]: { source: 'connected', selection: 'group', groupId: 'missing-group' },
            [serviceIds[1]]: { source: 'connected', selection: 'profile', profileId: 'missing-profile' },
          },
        },
      },
    });
    expect(firstErrorResult).toMatchObject({
      ok: false,
      errorCode: 'group_missing',
      serviceId: serviceIds[0],
    });
  });
});
