import { describe, expect, it, vi } from 'vitest';
import {
  admitAccountWritePolicy,
  AutomationEventActionHttpRequestSchemasV1,
  AutomationEventAdmitEncryptedHostEvidenceV1Schema,
  AutomationEventAdmitInputV1Schema,
  buildAutomationPluginEventOccurrenceEvidenceV1,
  deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
  deriveAutomationOccurrenceKeyV1,
  type AutomationEventSourcesListInputV1,
  type AutomationEventSourcesListResultV1,
  type AutomationEventAdmitHttpRequestV1,
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
  type PluginMachineMaterializationRefV1,
  type PluginWebhookInvocationReferenceV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  isAutomationTriggerEvidenceCiphertextV1,
  sealAccountScopedBlobCiphertext,
  sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from '@happier-dev/protocol';

const transportMocks = vi.hoisted(() => ({
  post: vi.fn(),
  createPublisherHeader: vi.fn(),
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, post: transportMocks.post } };
});
vi.mock('@/plugins/installations/publisherProof', () => ({
  createDefaultPluginInstallationPublisherHeader: transportMocks.createPublisherHeader,
}));

import {
  createAutomationEventActionExecutor,
} from './automationEventActionExecutor';
import type {
  AutomationEventAdoptedDefinitionSetV1,
} from './automationEventAdoptedDefinitionSet';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from './automationEventAdoptedDefinitionSetHost';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import axios from 'axios';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { MachineServiceRowV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
  readCurrentPluginWebhookAutomationAdmissionUnresolvedV1,
  runWithPluginWebhookInvocationReferenceV1,
} from '../webhooks/pluginWebhookInvocationReference';

const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};
const readyAdmissionContinuation = {
  kind: 'ready' as const,
  accountCurrentness: { mode: 'plain' as const, version: 10, contentKeyFingerprint: null },
};
const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
  '9d5af559-2c82-4c22-b6a0-ecabce38a631',
);
const secondSourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
  '8a1e713b-3d8c-44ae-8599-6b0346535f3a',
);
const callerMaterialization = {
  pluginId: 'com.acme.github',
  machineId: 'machine-caller',
  materializationId: 'materialization-caller',
} as const;
const immutableGenerationId = 'github-immutable-generation-a';
const occurrenceId = 'github-occurrence-a';
const sourceCustody = {
  kind: 'managed' as const,
  immutableGenerationId,
  installSource: 'archive' as const,
};
const actionCaller = {
  kind: 'plugin' as const,
  pluginId: callerMaterialization.pluginId,
  materialization: callerMaterialization,
  occurrenceId,
  sourceCustody,
};
const httpCaller = {
  pluginId: callerMaterialization.pluginId,
  materialization: callerMaterialization,
  occurrenceId,
  sourceCustody,
};
const eventDeclarationRelease = {
  release: { pluginId: callerMaterialization.pluginId, version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
} as const;

const triggerIdFor = (automationId: string) => AutomationTriggerIdSchema.parse(
  `trigger-${automationId}`,
);
const triggerRevision = 3;
const selectorFor = (automationId: string, selectorId = sourceSelectorId) => ({
  automationId,
  triggerId: triggerIdFor(automationId),
  triggerRevision,
  sourceSelectorId: selectorId,
});

type AutomationEventPublicProjectionOwner = AutomationEventAdoptedDefinitionSetV1 & Readonly<{
  listPublicProjection(params: Readonly<{
    accountId: string;
    input: AutomationEventSourcesListInputV1;
    webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    signal?: AbortSignal;
  }>): Promise<AutomationEventSourcesListResultV1 | Readonly<{ kind: 'unavailable' }>>;
}>;

type AutomationEventActionExecutorWithAdoptedSet = Parameters<
  typeof createAutomationEventActionExecutor
>[0] & Readonly<{
  resolveAdoptedDefinitionSet(
    caller: PluginMachineMaterializationRefV1,
    occurrenceId: string,
    transport: AutomationEventSourcesListInputV1['transport'],
  ): AutomationEventPublicProjectionOwner | null;
}>;

function createAvailableAdoptedDefinitionSet(
  revision: string,
): AutomationEventPublicProjectionOwner {
  return {
    refresh: async () => ({ kind: 'adopted', revision }),
    readPublicProjection: () => ({
      kind: 'available',
      revision,
      definitions: [],
    }),
    listPublicProjection: async () => ({ kind: 'unchanged', revision }),
    prepareAdmission: async () => null,
  };
}

async function* oneShotAdmissionRequests(
  requests: readonly AutomationEventAdmitHttpRequestV1[],
): AsyncIterableIterator<AutomationEventAdmitHttpRequestV1> {
  yield* requests;
}

describe('createAutomationEventActionExecutor', () => {
  it('commits a configured infrastructure failure notice for the background observer without parking its checkpoint', async () => {
    const home = createPlainAccountArtifactHttpBoundary('owner');
    const writeArtifact = home.writes.getMockImplementation()!;
    home.writes.mockImplementation((url, value) => new URL(url).pathname === '/v1/automations/events/admit'
      ? Promise.resolve({ data: { results: [{ kind: 'observed', checkpointSafe: true }], continuation: readyAdmissionContinuation } })
      : writeArtifact(url, value));
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');

    const caller = { ...actionCaller, originSurface: 'background' as const };
    const attribution = { accountId: 'owner', serverId: 'home', machineId: callerMaterialization.machineId, installationId: 'installed' };
    const eventRef = { pluginId: caller.pluginId, localId: 'health-status' };
    const selector = selectorFor('automation-health');
    const subject = { kind: 'machineService' as const, machineId: attribution.machineId, serviceId: 'caddy' };
    const sourceInstanceId = 'caddy-health';
    const sourceConfig = { v: 1, subject, checks: [{
      checkId: 'http', kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
      config: { endpoint: 'http://127.0.0.1/health', expectStatus: 200 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
    }] };
    const observationTransport = { kind: 'checkpointedPull' as const, watcherMaterializationRef: callerMaterialization };
    const storedDefinition = { ...selector, eventRef, sourceContractVersion: 1, observationTransport,
      observationOnly: { kind: 'observationOnly' as const }, payloadSchema: { type: 'object' },
      storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, ...selector, triggerKind: 'pluginEvent', eventRef },
        definition: { v: 1, sourceInstanceId, sourceConfig, filter: null, displayLabel: 'Caddy checks', maximumObservationAgeMs: null },
      }) };
    const signal = new AbortController().signal;
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials: home.credentials, caller: callerMaterialization, occurrenceId, sourceCustody,
      transport: { kind: 'checkpointedPull' }, occurrenceSignal: signal, isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async () => ({ kind: 'page', revision: '7', eventDeclarationRelease,
        definitions: [storedDefinition], nextCursor: null }),
      resolveAccountEncryptionCurrentness: async () => ({ ...readyAdmissionContinuation.accountCurrentness,
        signingKeyFingerprint: null, updatedAt: 1 }),
    });
    try {
      await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
      const service = MachineServiceRowV1Schema.parse({ serviceId: subject.serviceId, name: 'Caddy', authority: 'infrastructure',
        lifecyclePurpose: 'infrastructure', generation: null, state: 'running',
        identity: { kind: 'infrastructure', machineId: subject.machineId, serviceId: subject.serviceId, declarationRevision: '1' },
        capabilities: { start: false, stop: false, restart: false, logs: true, accounting: false } });
      const executor = createCliActionDeps({
        credentials: home.credentials, token: home.credentials.token, sessionId: '', mode: 'plain', ctx: null,
        serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://health-home.test',
        resolveAuthenticatedAccountId: async () => attribution.accountId,
        revalidatePluginActionCallerMaterialization: async () => true, revalidatePluginActionCallerOccurrence: async () => true,
        resolveAutomationEventAdoptedDefinitionSet: (_caller, _occurrence, transport) => transport.kind === 'checkpointedPull' ? owner : null,
        machineActionDirectTargetTransport: {
          machineId: attribution.machineId,
          invoke: async () => { throw new Error('Expected native service detail'); },
          // The receiving Machine exposes installed infrastructure only to its attributed custodian.
          machineServiceAction: async ({ context }) => context.actionCaller === caller
            && context.requesterWorkAttributionV1?.accountId === attribution.accountId
            ? { kind: 'service', service }
            : { kind: 'unavailable', reason: 'unavailable' },
        },
      }).automationEventAction!;
      await expect(executor({ actionId: 'automation.event.admit', caller, signal,
        context: { requesterWorkAttributionV1: attribution },
        input: { eventRef, occurrenceId: 'check-1', occurredAt: 100, observationReceivedAt: 100, definitions: [selector],
          payload: { sourceInstanceId, subject, checkId: 'http', transition: 'failed', observedAt: 100 } },
      })).resolves.toEqual({ results: [{ kind: 'observed', checkpointSafe: true }] });
      const header = [...home.rows.values()][0]?.header;
      expect(typeof header === 'string' && decodePlainArtifactStoredContent(header)).toMatchObject({
        healthPhase: 'open', page: { page: 'machine_service', service: service.identity },
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('publishes source transitions and counter deltas without repeating an acknowledged idle report', async () => {
    transportMocks.createPublisherHeader.mockResolvedValue('publisher-proof');
    transportMocks.post.mockResolvedValue({ data: {} });
    const before = transportMocks.post.mock.calls.length;
    const executor = createAutomationEventActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
    });
    const report = (observedDelta = 0, lastObservedAt?: number) => executor({
      actionId: 'automation.event.source.status.report',
      caller: actionCaller,
      input: {
        kind: 'source', automationId: 'automation-1', triggerId: triggerIdFor('automation-1'), triggerRevision,
        eventRef: { pluginId: callerMaterialization.pluginId, localId: 'repository-event' },
        sourceSelectorId,
        state: 'observing', code: 'none', nextRetryAt: null, observedDelta,
        admittedDelta: 0, skippedDelta: 0,
        ...(lastObservedAt === undefined ? {} : { lastObservedAt }),
      },
    });
    try {
      await expect(report()).resolves.toEqual({});
      for (let wake = 0; wake < 19; wake += 1) await report();
      expect(transportMocks.post.mock.calls.length - before - 1).toBe(0);

      transportMocks.post.mockRejectedValueOnce(new Error('offline'));
      await expect(report(0, 1000)).rejects.toThrow('offline');
      await expect(report(0, 1000)).resolves.toEqual({});
      await expect(report(1, 1000)).resolves.toEqual({});
      await expect(report(1, 1000)).resolves.toEqual({});
      expect(transportMocks.post).toHaveBeenCalledTimes(before + 5);
    } finally {
      transportMocks.post.mockReset();
      transportMocks.createPublisherHeader.mockReset();
    }
  });

  it('signs and sends status reports only to the installed source-status endpoint', async () => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({ data: { zzNewField: true } });
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const revalidateCallerOccurrence = vi.fn(async () => true);
    const executor = createAutomationEventActionExecutor({
      credentials,
      revalidateCallerMaterialization,
      revalidateCallerOccurrence,
      resolveAdoptedDefinitionSet: () => createAvailableAdoptedDefinitionSet('7'),
    });
    const input = {
      kind: 'catalogReconciliation' as const,
      scope: { kind: 'checkpointedPull' as const },
      observedRevision: '7',
      adoptedRevision: '7',
      state: 'current' as const,
      scanStartedAt: 1_723_247_200_000,
      nextRetryAt: null,
    };

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toEqual({});

    const body = {
      v: 1,
      caller: {
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
      input,
    };
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/automations/events/source-status/report',
      body,
    });
    expect(transportMocks.post).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/automations\/events\/source-status\/report$/u),
      body,
      expect.objectContaining({
        headers: expect.objectContaining({
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'publisher-proof',
        }),
      }),
    );
  });

  it('does not let the current executor transport a source status without exact caller occurrence', async () => {
    const execute = vi.fn(async () => ({}));
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      resolveAdoptedDefinitionSet: () => createAvailableAdoptedDefinitionSet('7'),
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_caller_occurrence_unavailable',
      error: 'automation_event_caller_occurrence_unavailable',
    });

    expect(execute).not.toHaveBeenCalled();
  });

  it('revalidates and forwards the stamped caller materialization without accepting target authority', async () => {
    const execute = vi.fn(async () => ({}));
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const revalidateCallerOccurrence = vi.fn(async () => true);
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence,
      resolveAdoptedDefinitionSet: () => createAvailableAdoptedDefinitionSet('7'),
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        contributionLocalId: 'repository-events',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toEqual({});

    expect(revalidateCallerMaterialization).toHaveBeenCalledWith(callerMaterialization);
    expect(revalidateCallerOccurrence).toHaveBeenCalledWith({
      pluginId: 'com.acme.github',
      occurrenceId,
    });
    expect(execute).toHaveBeenCalledWith(
      'automation.event.source.status.report',
      {
        v: 1,
        caller: {
          pluginId: 'com.acme.github',
          contributionLocalId: 'repository-events',
          materialization: callerMaterialization,
          occurrenceId,
        sourceCustody,
        },
        input: {
          kind: 'catalogReconciliation',
          scope: { kind: 'checkpointedPull' },
          observedRevision: '7',
          adoptedRevision: '7',
          state: 'current',
          scanStartedAt: 1_723_247_200_000,
          nextRetryAt: null,
        },
      },
    );
  });

  it('does not transport a status report when its exact caller occurrence retires during preparation', async () => {
    const execute = vi.fn(async () => ({}));
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const revalidateCallerOccurrence = vi.fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence,
      resolveAdoptedDefinitionSet: () => createAvailableAdoptedDefinitionSet('7'),
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        contributionLocalId: 'repository-events',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_caller_occurrence_unavailable',
      error: 'automation_event_caller_occurrence_unavailable',
    });

    expect(revalidateCallerMaterialization).toHaveBeenCalledTimes(2);
    expect(revalidateCallerOccurrence).toHaveBeenCalledTimes(2);
    expect(revalidateCallerOccurrence).toHaveBeenNthCalledWith(1, {
      pluginId: 'com.acme.github',
      occurrenceId,
    });
    expect(revalidateCallerOccurrence).toHaveBeenNthCalledWith(2, {
      pluginId: 'com.acme.github',
      occurrenceId,
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not forward the current Webhook invocation reference into the status caller frame', async () => {
    const execute = vi.fn(async () => ({}));
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
        machineInstallationId: 'installation-1',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
    });
    const input = {
      kind: 'catalogReconciliation' as const,
      scope: {
        kind: 'durablePush' as const,
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      },
      observedRevision: '7',
      adoptedRevision: null,
      state: 'reconciling' as const,
      scanStartedAt: 1_723_247_200_000,
      nextRetryAt: null,
    };

    const { lease, ...referenceWithoutLease } = webhookInvocationReference;
    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.source.status.report',
        input,
        caller: {
          kind: 'plugin',
          pluginId: 'com.acme.github',
          contributionLocalId: 'repository-events',
          materialization: callerMaterialization,
          occurrenceId,
        sourceCustody,
        },
      })).resolves.toEqual({});
    });

    expect(execute).toHaveBeenCalledWith(
      'automation.event.source.status.report',
      {
        v: 1,
        caller: {
          pluginId: 'com.acme.github',
          contributionLocalId: 'repository-events',
          materialization: callerMaterialization,
          occurrenceId,
        sourceCustody,
        },
        input,
      },
    );
  });

  it('does not let catalog status claim current before the caller has adopted that exact revision', async () => {
    const execute = vi.fn(async () => ({}));
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAdoptedDefinitionSet: () => createAvailableAdoptedDefinitionSet('6'),
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_adopted_definitions_unavailable',
      error: 'automation_event_adopted_definitions_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('propagates non-retryable conflict unavailability from automation.event.sources.list', async () => {
    const listPublicProjection = vi.fn(async () => ({
      kind: 'unavailable' as const,
      retryable: false as const,
      conflictCode: 'caller_materialization_not_current',
    }));
    const executor = createAutomationEventActionExecutor({
      credentials,
      resolveAccountId: async () => 'account-1',
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAdoptedDefinitionSet: () => ({
        refresh: async () => ({ kind: 'discarded', reason: 'conflict', conflictCode: 'caller_materialization_not_current' }),
        readPublicProjection: () => ({ kind: 'initializing' }),
        listPublicProjection,
        prepareAdmission: async () => null,
      }),
    });

    await expect(executor({
      actionId: 'automation.event.sources.list',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'automation_event_adopted_definitions_unavailable',
      error: 'caller_materialization_not_current',
      details: { retryable: false },
    });
  });

  it('serves source pages only from the current adopted public projection instead of the server transport', async () => {
    const execute = vi.fn();
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const listPublicProjection = vi.fn(async () => ({
      kind: 'page' as const,
      revision: '7',
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
        sourceInstanceId: 'repository-1',
        sourceSelectorId,
        sourceContractVersion: 1,
        sourceConfig: { repositoryId: 42 },
        observationTransport: {
          kind: 'checkpointedPull' as const,
          watcherMaterializationRef: callerMaterialization,
        },
        filter: null,
        maximumObservationAgeMs: null,
      }],
      nextCursor: null,
    }));
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({
        kind: 'available',
        revision: '7',
        definitions: [],
      }),
      listPublicProjection,
      prepareAdmission: async () => null,
    };
    const resolveAdoptedDefinitionSet = vi.fn(() => adoptedSet);
    const executorParams: AutomationEventActionExecutorWithAdoptedSet = {
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet,
    };
    const executor = createAutomationEventActionExecutor(executorParams);
    const input = { transport: { kind: 'checkpointedPull' as const }, pageSize: 50 };

    await expect(executor({
      actionId: 'automation.event.sources.list',
      input,
      caller: actionCaller,
    })).resolves.toMatchObject({
      kind: 'page',
      revision: '7',
      definitions: [{ automationId: 'automation-1' }],
    });
    expect(resolveAdoptedDefinitionSet).toHaveBeenCalledWith(
      callerMaterialization,
      occurrenceId,
      { kind: 'checkpointedPull' },
    );
    expect(listPublicProjection).toHaveBeenCalledWith({
      accountId: 'account-1',
      input,
      signal: expect.any(AbortSignal),
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('resolves a session-socket admit to the socket adopted set by membership', async () => {
    const execute = vi.fn(async () => ({
      results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
      continuation: readyAdmissionContinuation,
    }));
    const checkpointedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async () => null,
    };
    const prepareAdmission = vi.fn(async (params: Parameters<AutomationEventPublicProjectionOwner['prepareAdmission']>[0]) => oneShotAdmissionRequests([{
      v: 1,
      caller: params.caller,
      input: AutomationEventAdmitInputV1Schema.parse(params.input),
      hostEvidence: {
        v: 1,
        t: 'plain',
        accountCurrentness: { mode: 'plain', version: 10, contentKeyFingerprint: null },
      },
    }]));
    const socketSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({
        kind: 'available' as const,
        revision: '7',
        definitions: [{
          automationId: 'automation-1',
          triggerId: triggerIdFor('automation-1'),
          triggerRevision,
          eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
          sourceInstanceId: 'repository-1',
          sourceSelectorId,
          sourceContractVersion: 1,
          sourceConfig: {},
          observationTransport: {
            kind: 'socket' as const,
            watcherMaterializationRef: callerMaterialization,
          },
          filter: null,
          maximumObservationAgeMs: null,
        }],
      }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission,
    };
    const resolveAdoptedDefinitionSet = vi.fn((
      _caller: PluginMachineMaterializationRefV1,
      _generationId: string,
      transport: AutomationEventSourcesListInputV1['transport'],
    ) => (transport.kind === 'socket' ? socketSet : checkpointedSet));
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet,
    });
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-socket-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [selectorFor('automation-1')],
    });

    await expect(executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
    });
    expect(resolveAdoptedDefinitionSet).toHaveBeenCalledWith(
      callerMaterialization,
      occurrenceId,
      { kind: 'socket' },
    );
    expect(prepareAdmission).toHaveBeenCalled();
  });

  it('lists durable monitoring sources in background and retains the host-held webhook claim when delivered', async () => {
    const listPublicProjection = vi.fn(async () => ({
      kind: 'page' as const,
      revision: '7',
      definitions: [],
      nextCursor: null,
    }));
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection,
      prepareAdmission: async () => null,
    };
    const executor = createAutomationEventActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: (_caller, _occurrenceId, transport) => (
        transport.kind === 'durablePush' ? adoptedSet : null
      ),
    });
    const input = { transport: { kind: 'durablePush' as const }, pageSize: 50 };
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: { pluginId: 'com.acme.github', localId: 'repository-events' },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-routing-source',
      },
      target: {
        materialization: callerMaterialization,
        machineInstallationId: 'installation-caller',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const satisfies PluginWebhookInvocationReferenceV1;

    await expect(executor({
      actionId: 'automation.event.sources.list',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      kind: 'page', revision: '7', definitions: [], nextCursor: null,
    });
    expect(listPublicProjection).toHaveBeenCalledWith({
      accountId: 'account-1', input, signal: expect.any(AbortSignal),
    });

    const { lease, ...referenceWithoutLease } = webhookInvocationReference;
    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.sources.list',
        input,
        caller: actionCaller,
      })).resolves.toEqual({
        kind: 'page',
        revision: '7',
        definitions: [],
        nextCursor: null,
      });
    });

    expect(listPublicProjection).toHaveBeenCalledWith({
      accountId: 'account-1',
      input,
      webhookInvocationReference,
      signal: expect.any(AbortSignal),
    });

    listPublicProjection.mockClear();
    const expired = new AbortController();
    expired.abort();
    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: expired.signal,
    }, async () => {
      await expect(executor({ actionId: 'automation.event.sources.list', input, caller: actionCaller }))
        .resolves.toMatchObject({ ok: false, errorCode: 'automation_event_adopted_definitions_unavailable' });
    });
    expect(listPublicProjection).not.toHaveBeenCalled();
  });

  it('passes plain admission to a custom E2 transport as one strict mode-correct request', async () => {
    const execute = vi.fn(async () => ({
      results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
      continuation: readyAdmissionContinuation,
    }));
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests([{
        v: 1,
        caller: params.caller,
        input: AutomationEventAdmitInputV1Schema.parse(params.input),
        hostEvidence: {
          v: 1,
          t: 'plain',
          accountCurrentness: { mode: 'plain', version: 10, contentKeyFingerprint: null },
        },
      }]),
    };
    const executorParams: AutomationEventActionExecutorWithAdoptedSet = {
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    };
    const executor = createAutomationEventActionExecutor(executorParams);
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        sourceSelectorId,
      }],
    });

    await expect(executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
    });
    expect(execute).toHaveBeenCalledWith('automation.event.admit', {
      v: 1,
      caller: httpCaller,
      input,
      hostEvidence: {
        v: 1,
        t: 'plain',
        accountCurrentness: {
          mode: 'plain',
          version: 10,
          contentKeyFingerprint: null,
        },
      },
    });
  });

  it('forwards stripped E2EE admission from immutable adopted definitions through the strict server boundary', async () => {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    });
    const encryptedCurrentness = {
      mode: 'e2ee' as const,
      version: 8,
      signingKeyFingerprint: 'aemk1_signing',
      contentKeyFingerprint:
        convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          snapshot.contentPublicKeyFingerprint,
        ),
      updatedAt: 9,
      recipientEnvelopeReadiness: { status: 'available' as const },
    };
    const storedDefinition = {
      automationId: 'automation-1',
      triggerId: triggerIdFor('automation-1'),
      triggerRevision,
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      sourceSelectorId,
      sourceContractVersion: 1,
      observationTransport: {
        kind: 'checkpointedPull' as const,
        watcherMaterializationRef: callerMaterialization,
      },
      storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'e2ee',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
        randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
        binding: {
          v: 1,
          automationId: 'automation-1',
          triggerId: triggerIdFor('automation-1'),
          triggerRevision,
          triggerKind: 'pluginEvent',
          eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
          sourceSelectorId,
        },
        definition: {
          v: 1,
          sourceInstanceId: 'private-repository-source',
          sourceConfig: { credentialHandle: 'private-source-config' },
          displayLabel: 'Private repository',
          filter: null,
          maximumObservationAgeMs: null,
        },
      }),
      payloadSchema: {
        type: 'object',
        properties: { action: { type: 'string' } },
        required: ['action'],
        additionalProperties: false,
      },
    };
    const adoptedSet = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller: callerMaterialization,
      occurrenceId,
        sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '7'
        ? { kind: 'unchanged', revision: '7', eventDeclarationRelease }
        : {
          kind: 'page',
          revision: '7',
          eventDeclarationRelease,
          definitions: [storedDefinition],
          nextCursor: null,
        },
      resolveAccountEncryptionCurrentness: async () => encryptedCurrentness,
      resolveAccountEncryptionMaterial: async () => snapshot,
    });
    await expect(adoptedSet.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });

    const publicProjection = adoptedSet.readPublicProjection();
    expect(publicProjection).toMatchObject({ kind: 'available', revision: '7' });
    if (publicProjection.kind !== 'available') return;
    const publicDefinition = publicProjection.definitions[0]!;
    // If the plugin-visible copy aliases the admission lookup, these changes
    // make the definition fail its exact Event/current-materialization checks.
    publicDefinition.eventRef = { pluginId: 'com.acme.github', localId: 'plugin-mutated-event' };
    publicDefinition.sourceInstanceId = 'plugin-mutated-source';
    publicDefinition.sourceConfig = { credentialHandle: 'plugin-mutated-config' };

    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({
      data: {
        results: [{ kind: 'rejoined', runId: 'run-1', checkpointSafe: true }],
        continuation: readyAdmissionContinuation,
        zzNewField: true,
      },
    });
    const requesterOperation = { authorizationToken: 'existing-admitted-root', requestId: 'original-native-operation' };
    const executor = createCliActionDeps({
      credentials, token: credentials.token, sessionId: '', mode: 'e2ee', ctx: null,
      automationEventPublisher: { credentials: { ...credentials, token: 'custodian-publisher' }, requesterOperation },
      revalidatePluginActionCallerMaterialization: async () => true,
      revalidatePluginActionCallerOccurrence: async () => true,
      resolveAuthenticatedAccountId: async () => 'account-1',
      resolveAutomationEventAdoptedDefinitionSet: (_caller, _occurrenceId, transport) => (
        transport.kind === 'checkpointedPull' ? adoptedSet : null
      ),
    }).automationEventAction!;
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        sourceSelectorId,
      }],
    });

    await expect(executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      results: [{ kind: 'rejoined', runId: 'run-1', checkpointSafe: true }],
    });

    const postedBody = transportMocks.post.mock.calls.at(-1)?.[1];
    expect(transportMocks.post.mock.calls.at(-1)?.[2]?.headers.Authorization).toBe('Bearer custodian-publisher');
    expect(postedBody.caller.requesterOperation).toEqual(requesterOperation);
    expect(postedBody).not.toHaveProperty('input');
    const request = AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].parse(
      postedBody,
    );
    expect(JSON.stringify(request)).not.toContain('"payload"');
    expect(request.hostEvidence).not.toHaveProperty('occurrenceId');
    expect(JSON.stringify(request)).not.toContain('private-repository-source');
    expect(JSON.stringify(request)).not.toContain('private-source-config');
    expect(JSON.stringify(request)).not.toContain('private-repository-source');
    expect(JSON.stringify(request)).not.toContain('private-source-config');

    const expectedOccurrenceEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef: input.eventRef,
      sourceSelectorId,
      occurrenceId: input.occurrenceId,
      occurredAt: input.occurredAt,
      payload: input.payload,
    });
    const expectedEqualityTag = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      material: snapshot.material,
      accountId: 'account-1',
      automationId: 'automation-1',
      triggerId: triggerIdFor('automation-1'),
      evidence: expectedOccurrenceEvidence,
    });
    expect(request.hostEvidence).toEqual({
      v: 1,
      t: 'encrypted',
      accountCurrentness: {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint: encryptedCurrentness.contentKeyFingerprint,
      },
      adoptedRevision: '7',
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      eventDeclarationRelease,
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: 'checkpointedPull',
        occurrenceKey: expect.any(String),
        occurredAt: 1,
        triggerEvidenceEnvelope: { t: 'encrypted', c: expect.any(String) },
        occurrenceEvidenceEqualityTag: expectedEqualityTag,
        outcome: { kind: 'matched' },
      }],
    });
    if (request.hostEvidence.t !== 'encrypted') return;
    expect(Object.keys(request.hostEvidence).sort()).toEqual([
      'accountCurrentness',
      'adoptedRevision',
      'definitions',
      'eventDeclarationRelease',
      'eventRef',
      't',
      'v',
    ]);
    expect(Object.keys(request.hostEvidence.definitions[0]!).sort()).toEqual([
      'automationId',
      'observationTransport',
      'occurredAt',
      'occurrenceEvidenceEqualityTag',
      'occurrenceKey',
      'outcome',
      'sourceContractVersion',
      'sourceSelectorId',
      'triggerEvidenceEnvelope',
      'triggerId',
      'triggerRevision',
    ]);
    expect(isAutomationTriggerEvidenceCiphertextV1(
      request.hostEvidence.definitions[0]!.triggerEvidenceEnvelope.c,
    )).toBe(true);
  });

  it('passes a custom E2 transport the complete E3 E2EE body without raw plugin Event input', async () => {
    const occurrenceEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      sourceSelectorId,
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      payload: { action: 'opened' },
    });
    const encryptedTriggerEvidence = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'automation_trigger_evidence',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      payload: { v: 1 },
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    const encryptedHostEvidence = AutomationEventAdmitEncryptedHostEvidenceV1Schema.parse({
      v: 1,
      t: 'encrypted',
      accountCurrentness: {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint: 'aemk1_content_key',
      },
      adoptedRevision: '7',
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      eventDeclarationRelease,
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: 'checkpointedPull',
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
          triggerId: triggerIdFor('automation-1'),
          evidence: occurrenceEvidence,
        }),
        occurredAt: 1,
        triggerEvidenceEnvelope: { t: 'encrypted', c: encryptedTriggerEvidence },
        occurrenceEvidenceEqualityTag: 'A'.repeat(43),
        outcome: { kind: 'skipped', reason: 'filtered' },
      }],
    });
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests([{
        v: 1,
        caller: params.caller,
        hostEvidence: encryptedHostEvidence,
      }]),
    };
    const execute = vi.fn(async (_actionId: string, _request: unknown) => ({
      results: [{ kind: 'skipped', reason: 'filtered', checkpointSafe: true }],
      continuation: readyAdmissionContinuation,
    }));
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    });

    await expect(executor({
      actionId: 'automation.event.admit',
      input: AutomationEventAdmitInputV1Schema.parse({
        eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
        occurrenceId: 'raw-occurrence-id',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: {
          privatePayloadSentinel: 'raw Event data must not cross the E2 transport boundary',
        },
        definitions: [{
          automationId: 'automation-1',
          triggerId: triggerIdFor('automation-1'),
          triggerRevision,
          sourceSelectorId,
        }],
      }),
      caller: actionCaller,
    })).resolves.toEqual({
      results: [{ kind: 'skipped', reason: 'filtered', checkpointSafe: true }],
    });

    const body = execute.mock.calls.at(-1)?.[1];
    expect(body).toEqual({
      v: 1,
      caller: httpCaller,
      hostEvidence: encryptedHostEvidence,
    });
    expect(body).not.toHaveProperty('input');
    expect(JSON.stringify(body)).not.toContain('raw Event data must not cross the E2 transport boundary');
    expect(JSON.stringify(body)).not.toContain('raw-occurrence-id');
  });

  it('sends one frozen ordered sequence of complete encrypted calls while retaining settled outcomes and marking only an unavailable tail checkpoint-unsafe', async () => {
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-segmented-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: callerMaterialization,
        machineInstallationId: 'installation-caller',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-segmented-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: ['automation-a', 'automation-b', 'automation-c', 'automation-d'].map((automationId) => ({
        ...selectorFor(automationId),
      })),
    });
    const occurrenceEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef: input.eventRef,
      sourceSelectorId,
      occurrenceId: input.occurrenceId,
      occurredAt: input.occurredAt,
      payload: input.payload,
    });
    const triggerEvidence = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'automation_trigger_evidence',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      payload: { v: 1 },
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    const evidenceFor = (automationId: string, outcome: 'matched' | 'skipped') => ({
      automationId,
      triggerId: triggerIdFor(automationId),
      triggerRevision,
      sourceSelectorId,
      sourceContractVersion: 1,
      observationTransport: 'durablePush' as const,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({
        triggerId: triggerIdFor(automationId),
        evidence: occurrenceEvidence,
      }),
      occurredAt: 1,
      triggerEvidenceEnvelope: { t: 'encrypted' as const, c: triggerEvidence },
      occurrenceEvidenceEqualityTag: 'A'.repeat(43),
      outcome: outcome === 'matched'
        ? { kind: 'matched' as const }
        : { kind: 'skipped' as const, reason: 'filtered' as const },
    });
    const hostEvidenceFor = (definitions: readonly typeof input.definitions[number][]) =>
      AutomationEventAdmitEncryptedHostEvidenceV1Schema.parse({
        v: 1,
        t: 'encrypted',
        accountCurrentness: {
          mode: 'e2ee',
          version: 8,
          contentKeyFingerprint: 'aemk1_content_key',
        },
        adoptedRevision: '7',
        eventRef: input.eventRef,
        eventDeclarationRelease,
        webhookInvocationReference,
        definitions: definitions.map((definition) =>
          evidenceFor(
            definition.automationId,
            definition.automationId === 'automation-b' ? 'skipped' : 'matched',
          ),
        ),
      });
    const preparedCalls = [
      {
        v: 1 as const,
        caller: httpCaller,
        hostEvidence: hostEvidenceFor(input.definitions.slice(0, 2)),
      },
      {
        v: 1 as const,
        caller: httpCaller,
        hostEvidence: hostEvidenceFor(input.definitions.slice(2)),
      },
    ] as const;
    const prepareAdmission = vi.fn<AutomationEventPublicProjectionOwner['prepareAdmission']>(
      async () => oneShotAdmissionRequests(preparedCalls),
    );
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission,
    };
    const execute = vi.fn()
      .mockResolvedValueOnce({
        results: [
          { kind: 'rejoined', runId: 'run-a', checkpointSafe: true },
          { kind: 'skipped', reason: 'filtered', checkpointSafe: true },
        ],
        continuation: readyAdmissionContinuation,
      })
      .mockRejectedValueOnce(new Error('transport unavailable'));
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    });
    const { lease, ...referenceWithoutLease } = webhookInvocationReference;

    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.admit',
        input,
        caller: actionCaller,
      })).resolves.toEqual({
        results: [
          { kind: 'rejoined', runId: 'run-a', checkpointSafe: true },
          { kind: 'skipped', reason: 'filtered', checkpointSafe: true },
          { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false },
          { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false },
        ],
      });
      expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toEqual({
        v: 1,
        kind: 'automationAdmissionUnresolved',
        totalCount: 2,
        entries: [
          { automationId: 'automation-c', status: { kind: 'blocked', reason: 'temporarilyUnavailable' } },
          { automationId: 'automation-d', status: { kind: 'blocked', reason: 'temporarilyUnavailable' } },
        ],
        omittedCount: 0,
      });
    });
    expect(prepareAdmission).toHaveBeenCalledTimes(1);
    expect(prepareAdmission).toHaveBeenCalledWith(expect.objectContaining({
      accountId: 'account-1',
      caller: httpCaller,
      input,
    }));
    expect(prepareAdmission.mock.calls[0]?.[0]).not.toHaveProperty('startDefinitionIndex');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]?.[1]).toEqual(preparedCalls[0]);
    expect(execute.mock.calls[1]?.[1]).toEqual(preparedCalls[1]);
    expect(execute.mock.calls[0]?.[1]).not.toHaveProperty('input');
    expect(execute.mock.calls[1]?.[1]).not.toHaveProperty('input');
    // Initial admission and every independently committed call revalidate
    // the exact stamped caller; no later call can inherit earlier authority.
    expect(revalidateCallerMaterialization).toHaveBeenCalledTimes(3);
  });

  it('preserves settled calls and blocks only the unsent tail when the stamped caller retires between requests', async () => {
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-retired-between-calls',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [
        selectorFor('automation-a'),
        selectorFor('automation-b', secondSourceSelectorId),
      ],
    });
    const hostEvidence = {
      v: 1 as const,
      t: 'plain' as const,
      accountCurrentness: { mode: 'plain' as const, version: 10, contentKeyFingerprint: null },
    };
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests(
        AutomationEventAdmitInputV1Schema.parse(params.input).definitions.map((definition) => ({
          v: 1,
          caller: params.caller,
          input: { ...input, definitions: [definition] },
          hostEvidence,
        })),
      ),
    };
    const execute = vi.fn(async () => ({
      results: [{ kind: 'admitted', runId: 'run-a', checkpointSafe: true }],
      continuation: readyAdmissionContinuation,
    }));
    const revalidateCallerMaterialization = vi.fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    });

    await expect(executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      results: [
        { kind: 'admitted', runId: 'run-a', checkpointSafe: true },
        { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(revalidateCallerMaterialization).toHaveBeenCalledTimes(3);
  });

  it('preserves a settled prefix and records every remaining position when a composed admission signal aborts during the next request', async () => {
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-aborted-between-calls',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: callerMaterialization,
        machineInstallationId: 'installation-caller',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-aborted-between-calls',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: ['automation-a', 'automation-b', 'automation-c'].map((automationId) => ({
        ...selectorFor(automationId),
      })),
    });
    const hostEvidence = {
      v: 1 as const,
      t: 'plain' as const,
      accountCurrentness: { mode: 'plain' as const, version: 10, contentKeyFingerprint: null },
      webhookInvocationReference,
    };
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests(
        input.definitions.map((definition) => ({
          v: 1,
          caller: params.caller,
          input: { ...input, definitions: [definition] },
          hostEvidence,
        })),
      ),
    };
    const callerCancellation = new AbortController();
    const cancellation = new Error('admission cancelled');
    const execute = vi.fn(async (
      _actionId: unknown,
      _request: unknown,
      transportSignal?: AbortSignal,
    ) => {
      if (execute.mock.calls.length === 1) {
        return {
          results: [{ kind: 'admitted', runId: 'run-a', checkpointSafe: true }],
          continuation: readyAdmissionContinuation,
        };
      }
      callerCancellation.abort(cancellation);
      transportSignal?.throwIfAborted();
      return {
        results: [{ kind: 'admitted', runId: 'unreachable', checkpointSafe: true }],
        continuation: readyAdmissionContinuation,
      };
    });
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    });
    const webhookCancellation = new AbortController();
    const { lease, ...referenceWithoutLease } = webhookInvocationReference;

    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: webhookCancellation.signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.admit',
        input,
        caller: actionCaller,
        signal: callerCancellation.signal,
      })).resolves.toEqual({
        results: [
          { kind: 'admitted', runId: 'run-a', checkpointSafe: true },
          { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false },
          { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false },
        ],
      });
      expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toEqual({
        v: 1,
        kind: 'automationAdmissionUnresolved',
        totalCount: 2,
        entries: [
          { automationId: 'automation-b', status: { kind: 'blocked', reason: 'temporarilyUnavailable' } },
          { automationId: 'automation-c', status: { kind: 'blocked', reason: 'temporarilyUnavailable' } },
        ],
        omittedCount: 0,
      });
    });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]?.[2]?.aborted).toBe(true);
    expect(execute.mock.calls.map(([, request]) => (
      (request as { input: { definitions: readonly { automationId: string }[] } })
        .input.definitions[0]?.automationId
    ))).toEqual(['automation-a', 'automation-b']);
    expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toBeNull();
  });

  it('composes durable-push admission evidence only from the active matching Webhook invocation', async () => {
    const execute = vi.fn(async () => ({
      results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
      continuation: readyAdmissionContinuation,
    }));
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: callerMaterialization,
        machineInstallationId: 'installation-caller',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const input = AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [{
        automationId: 'automation-1',
        triggerId: triggerIdFor('automation-1'),
        triggerRevision,
        sourceSelectorId,
      }],
    });
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests([{
        v: 1,
        caller: params.caller,
        input: AutomationEventAdmitInputV1Schema.parse(params.input),
        hostEvidence: {
          v: 1,
          t: 'plain',
          accountCurrentness: { mode: 'plain', version: 10, contentKeyFingerprint: null },
          webhookInvocationReference,
        },
      }]),
    };
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: (_caller, _occurrenceId, transport) => (
        transport.kind === 'durablePush' ? adoptedSet : null
      ),
    });
    const { lease, ...referenceWithoutLease } = webhookInvocationReference;

    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.admit',
        input,
        caller: actionCaller,
      })).resolves.toEqual({
        results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
      });
    });

    expect(execute).toHaveBeenCalledWith(
      'automation.event.admit',
      {
        v: 1,
        caller: httpCaller,
        input,
        hostEvidence: expect.objectContaining({
          webhookInvocationReference,
        }),
      },
      expect.any(AbortSignal),
    );

    execute.mockClear();
    const cancelledInvocation = new AbortController();
    cancelledInvocation.abort();
    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: cancelledInvocation.signal,
    }, async () => {
      await expect(executor({
        actionId: 'automation.event.admit',
        input,
        caller: actionCaller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_host_evidence_unavailable',
      error: 'automation_event_host_evidence_unavailable',
    });
    });
    expect(execute).not.toHaveBeenCalled();

    await expect(executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_host_evidence_unavailable',
      error: 'automation_event_host_evidence_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('collects every canonical unresolved admission result across strict in-band failed batches', async () => {
    const execute = vi.fn();
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: callerMaterialization,
        machineInstallationId: 'installation-caller',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const admitInput = (automationIds: readonly string[]) => AutomationEventAdmitInputV1Schema.parse({
      eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: automationIds.map((automationId) => ({
        ...selectorFor(automationId),
      })),
    });
    const firstBatch = admitInput(['automation-b', 'automation-safe']);
    const secondBatch = admitInput(['automation-a']);
    const adoptedSet: AutomationEventPublicProjectionOwner = {
      refresh: async () => ({ kind: 'adopted', revision: '7' }),
      readPublicProjection: () => ({ kind: 'available', revision: '7', definitions: [] }),
      listPublicProjection: async () => ({ kind: 'unchanged', revision: '7' }),
      prepareAdmission: async (params) => oneShotAdmissionRequests([{
        v: 1,
        caller: params.caller,
        input: AutomationEventAdmitInputV1Schema.parse(params.input),
        hostEvidence: {
          v: 1,
          t: 'plain',
          accountCurrentness: { mode: 'plain', version: 10, contentKeyFingerprint: null },
          webhookInvocationReference,
        },
      }]),
    };
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: async () => 'account-1',
      resolveAdoptedDefinitionSet: () => adoptedSet,
    });
    const executeAdmission = async (input: typeof firstBatch) => await executor({
      actionId: 'automation.event.admit',
      input,
      caller: actionCaller,
    });
    const { lease, ...referenceWithoutLease } = webhookInvocationReference;

    execute
      .mockResolvedValueOnce({
        results: [
          { kind: 'blocked', reason: 'capacity', checkpointSafe: false },
          { kind: 'admitted', runId: 'run-safe', checkpointSafe: true },
        ],
        continuation: readyAdmissionContinuation,
      })
      .mockResolvedValueOnce({
        results: [{
          kind: 'refreshDefinition',
          reason: 'observationTargetChanged',
          checkpointSafe: false,
        }],
        continuation: readyAdmissionContinuation,
      });

    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executeAdmission(firstBatch)).resolves.toEqual({
        results: [
          { kind: 'blocked', reason: 'capacity', checkpointSafe: false },
          { kind: 'admitted', runId: 'run-safe', checkpointSafe: true },
        ],
      });
      await expect(executeAdmission(secondBatch)).resolves.toEqual({
        results: [{
          kind: 'refreshDefinition',
          reason: 'observationTargetChanged',
          checkpointSafe: false,
        }],
      });
      expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toEqual({
        v: 1,
        kind: 'automationAdmissionUnresolved',
        totalCount: 2,
        entries: [
          {
            automationId: 'automation-a',
            status: { kind: 'refreshDefinition', reason: 'observationTargetChanged' },
          },
          {
            automationId: 'automation-b',
            status: { kind: 'blocked', reason: 'capacity' },
          },
        ],
        omittedCount: 0,
      });
    });
    expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toBeNull();

    execute.mockReset();
    execute
      .mockResolvedValueOnce({
        results: [
          { kind: 'blocked', reason: 'capacity', checkpointSafe: false },
          { kind: 'admitted', runId: 'run-safe', checkpointSafe: true },
        ],
        continuation: readyAdmissionContinuation,
      })
      .mockRejectedValueOnce(new Error('admission unavailable'));

    await runWithPluginWebhookInvocationReferenceV1({
      referenceWithoutLease,
      readLease: () => lease,
      signal: new AbortController().signal,
    }, async () => {
      await expect(executeAdmission(firstBatch)).resolves.toEqual({
        results: [
          { kind: 'blocked', reason: 'capacity', checkpointSafe: false },
          { kind: 'admitted', runId: 'run-safe', checkpointSafe: true },
        ],
      });
      await expect(executeAdmission(secondBatch)).resolves.toEqual({
        results: [{
          kind: 'blocked',
          reason: 'temporarilyUnavailable',
          checkpointSafe: false,
        }],
      });
      expect(readCurrentPluginWebhookAutomationAdmissionUnresolvedV1()).toEqual({
        v: 1,
        kind: 'automationAdmissionUnresolved',
        totalCount: 2,
        entries: [
          {
            automationId: 'automation-a',
            status: { kind: 'blocked', reason: 'temporarilyUnavailable' },
          },
          {
            automationId: 'automation-b',
            status: { kind: 'blocked', reason: 'capacity' },
          },
        ],
        omittedCount: 0,
      });
    });
  });

  it('fails closed before transport when the stamped caller materialization is absent or stale', async () => {
    const execute = vi.fn();
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => false,
      revalidateCallerOccurrence: async () => true,
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
        occurrenceId,
        sourceCustody,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_caller_materialization_unavailable',
      error: 'automation_event_caller_materialization_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: { kind: 'plugin', pluginId: 'com.acme.github' },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'automation_event_caller_materialization_unavailable',
    });
  });

  it('fails closed before transport when the resolved runtime has no currentness owner', async () => {
    const execute = vi.fn();
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
    });

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.github',
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_caller_materialization_unavailable',
      error: 'automation_event_caller_materialization_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});


it('uses saved actor consent for a native After event and applies Only when to the terminal outcome', async () => {
  const { createActionAutomationHttpPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
  const { createWorkflowActorConsentPortV1, createWorkflowTriggerActions } = await import('@happier-dev/protocol/actions/executor/workflowTriggerActions');
  const { AutomationActionAdmitRequestV1Schema } = await import('@happier-dev/protocol/automations/automationActionOccurrenceV1');
  const { AutomationActionTriggerSchema } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');
  const { automationSubjectKeyV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const subject = { kind: 'environment' as const, serverId: 'home', environmentId: 'environment' };
  const matching = { phase: 'after' as const, actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject };
  const workflowId = '22222222-2222-4222-8222-222222222222';
  const source = { automationId: 'shared', triggerId: triggerIdFor('shared'), triggerRevision: 1,
    workflowId,
    workflowRevision: 1, ownerAccountId: 'author', reachesOthers: true, phase: matching.phase, actionIds: matching.actionIds,
    subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, workflowId) };
  const consentFor = { automationId: source.automationId, triggerId: source.triggerId };
  const consent = { automationId: 'saved-consent', triggerId: triggerIdFor('saved-consent'), triggerRevision: 1,
    workflowId: source.workflowId, workflowRevision: 1, ownerAccountId: 'actor', consentFor, consentedWorkflowRevision: 1 };
  const retainedContext = { executionTarget: { kind: 'detached_run' }, actorConsent: { ...matching, agentSteps: [], childRevisions: [] },
    actionApprovals: [{ triggerId: consent.triggerId, operation: { approvedBy: { accountId: 'actor' }, steps: [],
      parent: { actionId: 'approval.request.decide', input: {} } } }] };
  const saved = AutomationDefinitionDetailSchema.parse({ id: consent.automationId, name: 'After consent', description: null,
    enabled: true, targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: source.workflowId,
    executionRecipe: { v: 2, templateVersion: 1, placement: 'action_invocation', triggerEvidence: null,
      managedTarget: null, visibleTeamId: null, workflow: { t: 'plain', v: retainedContext } },
    scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [{ kind: 'action',
      id: consent.triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
      consentFor, consentedWorkflowRevision: 1 }] });
  const unexpected = async (): Promise<never> => { throw new Error('Equal-revision terminal matching needs only retained content'); };
  const actions = createWorkflowTriggerActions({ newId: () => 'unused', resolveWorkflow: unexpected, sealContext: unexpected,
    openContext: async () => retainedContext,
    openSharedActionTrigger: async () => AutomationActionTriggerSchema.parse({ kind: 'action', ...matching,
      filter: { v: 1, all: [{ op: 'eq', field: '/outcome', value: 'failed' }] } }),
    automations: { get: async id => id === consent.automationId ? saved : null,
      list: unexpected, listDetails: unexpected, create: unexpected, reconcile: unexpected, delete: unexpected } });
  const posted: unknown[] = [];
  const http = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, request) => {
    if (request.method === 'GET') return { v: 1, rows: [source, consent] };
    const body = AutomationActionAdmitRequestV1Schema.parse(request.body);
    posted.push(body);
    return { results: body.triggers.map(({ automationId, triggerId }) => ({ automationId, triggerId, kind: 'admitted', runId: 'run' })) };
  } });
  // The consent names no Project, so it holds only while the computer has none here either (dc4946c793c).
  const checks = createWorkflowActorConsentPortV1({ actions, accountId: 'actor', resolveProject: async () => undefined });
  const port = { ...http, prepareMatching: checks.prepareMatching,
    select: (args: Parameters<typeof http.select>[0]) => http.select({ ...args, resolveConsent: checks.resolveConsent }) };
  const executor = createAutomationEventActionExecutor({ credentials, revalidateCallerMaterialization: async () => true,
    revalidateCallerOccurrence: async () => true, nativeCompletion: { port, resolveDeclaration: async ref => ({
      completesActionIds: matching.actionIds, completionOutcome: ref.localId === 'failed' ? 'failed' : 'succeeded',
    }) } });
  const complete = async (outcome: 'failed' | 'succeeded') => executor({ actionId: 'automation.event.admit', caller: actionCaller, input: {
    eventRef: { pluginId: actionCaller.pluginId, localId: outcome }, sourceInstanceId: 'native-receipts', occurrenceId: outcome,
    occurredAt: 100, observationReceivedAt: 101, subjectContexts: [{ role: 'operand', subject }], payload: {}, definitions: [],
  } });
  expect(await complete('succeeded')).toEqual({ results: [] });
  expect(posted).toEqual([]);
  expect(await complete('failed')).toEqual({ results: [] });
  expect(posted).toEqual([expect.objectContaining({ evidence: expect.objectContaining({ outcome: 'failed' }), triggers: [{
    automationId: consent.automationId, triggerId: consent.triggerId, triggerRevision: 1,
  }] })]);
});

it.each([
  { privateAvailable: true, admissionKind: 'admitted' as const },
  { privateAvailable: true, admissionKind: 'rejoined' as const },
  { privateAvailable: true, admissionKind: 'skipped' as const },
  { privateAvailable: false, admissionKind: 'admitted' as const },
])('admits a terminal native Event only with its private after Action definition (available: $privateAvailable, admission: $admissionKind)', async ({ privateAvailable, admissionKind }) => {
  const { createActionAutomationHttpPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
  const { createAccountWorkflowTriggerActions } = await import('@happier-dev/protocol/actions/executor/workflowTriggerAccountHost');
  const { createWorkflowActorConsentPortV1 } = await import('@happier-dev/protocol/actions/executor/workflowTriggerActions');
  const { AutomationActionAdmitRequestV1Schema } = await import('@happier-dev/protocol/automations/automationActionOccurrenceV1');
  const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const { PROJECT_PREPARE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/projectActionIdsV1');
  const row = { automationId: 'completion', triggerId: triggerIdFor('completion'), triggerRevision: 1,
    workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'account',
    actionIds: privateAvailable ? [DEPLOYMENT_DEPLOY_ACTION_ID_V1, PROJECT_PREPARE_ACTION_ID_V1] : [DEPLOYMENT_DEPLOY_ACTION_ID_V1], phase: 'after' as const };
  const secondRow = { ...row, triggerId: triggerIdFor('second-completion'), actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1] };
  const rows = privateAvailable ? [row, secondRow] : [row];
  const triggerRef = ({ automationId, triggerId, triggerRevision }: typeof row) => ({ automationId, triggerId, triggerRevision });
  const storedTriggers = rows.map(indexRow => {
    const definition = { kind: 'action' as const, phase: 'after' as const, actionIds: indexRow.actionIds,
      filter: { v: 1 as const, all: [{ op: 'eq' as const, field: '/outcome', value: 'failed' }] } };
    const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, ...triggerRef(indexRow), triggerKind: 'action' }, definition });
    return { id: indexRow.triggerId, revision: 1, kind: 'action' as const, phase: 'after' as const, actionIds: indexRow.actionIds,
      enabled: true, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: JSON.stringify(envelope) };
  });
  const skipReason = (triggerId: string) => triggerId === secondRow.triggerId ? 'triggerDisabled' : 'triggerRevisionMismatch';
  const admitted: unknown[] = [];
  // These boundaries model Home index/occurrence transport and private stored content reads.
  const http = createActionAutomationHttpPortV1({ accountId: 'account', request: async (_path, request) => {
    if (request.method === 'GET') return { v: 1, rows };
    const body = AutomationActionAdmitRequestV1Schema.parse(request.body);
    admitted.push(body);
    return { results: body.triggers.map(({ automationId, triggerId }) => ({ automationId, triggerId,
      ...(admissionKind === 'skipped' ? { kind: admissionKind, reason: skipReason(triggerId) }
        : { kind: admissionKind, runId: 'run' }) })) };
  } });
  const unexpectedWrite = async (): Promise<never> => { throw new Error('Matching performs no write'); };
  let privateReads = 0;
  const triggerActions = createAccountWorkflowTriggerActions({ resolveEncryption: async () => ({ kind: 'available',
    witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }), randomBytes: length => new Uint8Array(length),
    newId: () => 'unused', resolveWorkflow: async () => { throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' }); },
    automations: { get: async () => { privateReads++; return privateAvailable ? ({ id: row.automationId, name: 'Completion', description: null,
      enabled: true, targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: row.workflowId,
      scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: storedTriggers }) : null; },
      list: async () => ({ automations: [], nextCursor: null }), listDetails: async () => ({ automations: [], nextCursor: null }),
      create: unexpectedWrite, reconcile: unexpectedWrite, delete: unexpectedWrite } });
  const checks = createWorkflowActorConsentPortV1({ actions: triggerActions, accountId: 'account',
    resolveProject: async () => ({ machineId: 'machine', directory: '/repo' }) });
  const port = { ...http, prepareMatching: checks.prepareMatching,
    select: (args: Parameters<typeof http.select>[0]) => http.select({ ...args, prepareMatching: checks.prepareMatching }) };
  const executor = createAutomationEventActionExecutor({ credentials,
    revalidateCallerMaterialization: async () => true,
    revalidateCallerOccurrence: async () => true,
    nativeCompletion: {
      port, resolveDeclaration: async ref => ({ completesActionIds: row.actionIds,
        completionOutcome: ref.localId === 'deployment-succeeded' ? 'succeeded' : 'failed' }),
    },
  });
  const result = await executor({ actionId: 'automation.event.admit', caller: actionCaller, input: {
    eventRef: { pluginId: actionCaller.pluginId, localId: 'deployment-failed' }, sourceInstanceId: 'native-receipts',
    occurrenceId: 'receipt-terminal', occurredAt: 100, observationReceivedAt: 101, originRunId: 'origin-run', payload: { private: 'never disclose' }, definitions: [],
  } });
  if (!privateAvailable) {
    expect(result).toMatchObject({ ok: false, errorCode: 'automation_event_host_evidence_unavailable',
      automationNotices: [expect.objectContaining({ code: 'action_automation_skipped',
        automationId: row.automationId, triggerId: row.triggerId, reason: 'automationNotFound' })] });
    expect(privateReads).toBe(1);
    expect(admitted).toEqual([]);
    return;
  }
  expect(admitted).toHaveLength(1);
  const expectedTriggers = [triggerRef(row), triggerRef(secondRow), { ...triggerRef(row), actionId: PROJECT_PREPARE_ACTION_ID_V1 }];
  expect(admitted).toEqual([{
    evidence: expect.objectContaining({ actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, status: 'failed', outcome: 'failed',
      phase: 'after', originRunId: 'origin-run' }),
    triggers: expectedTriggers,
  }]);
  if (admissionKind === 'skipped') {
    expect(result).toMatchObject({ ok: false, errorCode: 'automation_event_host_evidence_unavailable',
      automationNotices: expectedTriggers.map(({ automationId, triggerId }) => ({
        code: 'action_automation_skipped', reason: skipReason(triggerId), automationId, triggerId, workflowId: row.workflowId,
      })) });
    expect(privateReads).toBe(1);
    return;
  }
  expect(result).toEqual({ results: [] });
  expect(privateReads).toBe(1);
  expect(JSON.stringify(admitted)).not.toContain('never disclose');
  await executor({ actionId: 'automation.event.admit', caller: actionCaller, input: {
    eventRef: { pluginId: actionCaller.pluginId, localId: 'deployment-succeeded' }, sourceInstanceId: 'native-receipts',
    occurrenceId: 'another-receipt-terminal', occurredAt: 100, observationReceivedAt: 101, payload: {}, definitions: [],
  } });
  expect(admitted).toHaveLength(1);
  expect(privateReads).toBe(2);
});

it.each([
  { phase: 'before', shared: true },
  { phase: 'after', shared: true },
  { phase: 'before', shared: false },
  { phase: 'after', shared: false },
] as const)('keeps private After Skip evidence and excludes shared triggers without consent (shared=$shared, $phase)', async ({ phase, shared }) => {
  const { createActionAutomationHttpPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
  const { automationSubjectKeyV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
  const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'subject-machine' };
  const row = { automationId: shared ? 'shared-completion' : 'completion',
    triggerId: triggerIdFor('completion'), triggerRevision: 1,
    workflowId: 'workflow', workflowRevision: 1,
    ...(shared ? { ownerAccountId: 'author', reachesOthers: true } : { ownerAccountId: 'account' }),
    actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], phase, ...(phase === 'before' ? { mode: 'notify' as const } : {}),
    subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, shared ? 'workflow' : undefined) };
  const port = createActionAutomationHttpPortV1({ accountId: 'account', request: async (_path, request) => {
    if (request.method === 'GET') return { v: 1, rows: [row] };
    throw new Error('A selector Skip cannot admit an occurrence');
  } });
  const executor = createAutomationEventActionExecutor({ credentials,
    revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
    nativeCompletion: { port, resolveDeclaration: async () => ({ completesActionIds: row.actionIds, completionOutcome: 'failed' }) },
  });
  const result = await executor({ actionId: 'automation.event.admit', caller: actionCaller, input: {
    eventRef: { pluginId: actionCaller.pluginId, localId: 'deployment-failed' }, sourceInstanceId: 'native-receipts',
    occurrenceId: shared ? 'shared-receipt-terminal' : 'receipt-terminal',
    occurredAt: 100, observationReceivedAt: 101, payload: {}, definitions: [],
    subjectContexts: [{ role: 'operand', subject }],
  } });
  if (phase === 'before' || shared) {
    expect(result).toEqual({ results: [] });
    return;
  }
  expect(result).toMatchObject({ ok: false, errorCode: 'automation_event_host_evidence_unavailable',
    automationNotices: [{ code: 'action_automation_skipped', reason: 'content_unavailable',
      automationId: row.automationId, triggerId: row.triggerId, workflowId: row.workflowId }] });
});
