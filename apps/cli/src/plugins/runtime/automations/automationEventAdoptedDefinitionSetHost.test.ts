import { describe, expect, it, vi } from 'vitest';
import { admitCheckpointedPluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AutomationEventAdmitInputV1Schema, AutomationEventSourceStatusReportV1Schema, type AutomationEventSourceStatusReportV1 } from '@happier-dev/protocol/automations/event';
import { buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1, SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
  admitAccountWritePolicy,
  AutomationEventSourcesListInputV1Schema,
  AutomationEventStoredDefinitionsReadResultV1Schema,
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
  computeAccountEncryptionMigrateKeyFingerprintV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  type AdmittedAccountWritePolicy,
  createAccountScopedCryptoMaterialSnapshotV1,
  openAccountScopedBlobCiphertext,
  sealAutomationTriggerDefinitionStoredEnvelopeV1,
  type AccountEncryptionCurrentnessResponse,
  type AutomationEventStoredDefinitionProjectionV1,
  type AutomationEventDeclarationReleaseV1,
  type AutomationEventStoredDefinitionsReadResultV1,
  type AutomationEventAdmitHttpRequestV1,
  type PluginMachineMaterializationRefV1,
  type PluginWebhookInvocationReferenceV1,
  MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES,
  type AutomationEventSourcesListInputV1,
  MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE,
  SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
  readServerHttpRequestBodyUtf8ByteLengthV1,
} from '@happier-dev/protocol';

const transportMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  createPublisherHeader: vi.fn(),
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: transportMocks.get, post: transportMocks.post } };
});
vi.mock('@/plugins/installations/publisherProof', () => ({
  createDefaultPluginInstallationPublisherHeader: transportMocks.createPublisherHeader,
}));

import {
  AutomationEventStoredDefinitionsConflictError,
  createAutomationEventAdoptedDefinitionSetHostV1,
  createAutomationEventStoredDefinitionsHttpTransportV1,
  readAutomationEventPreviewEnrollmentForHost,
} from './automationEventAdoptedDefinitionSetHost';
import { createAutomationEventActionExecutor } from './automationEventActionExecutor';
import { createPluginInvocationActionsService } from '../invocation/services/actions';
import { readAdoptedHealthCheckBatch } from '@/deployments/healthChecks/readAdoptedHealthCheckBatch';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import type { AutomationSubjectContextV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { declareMachineMcpEvents } from '@/mcp/events/declaredMachineMcpEvents';
import { createSep3415EventObserverManager } from '@/mcp/events/sep3415EventObserver';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import {
  readCurrentPluginWebhookInvocationReferenceV1,
  runWithPluginWebhookInvocationReferenceV1,
} from '../webhooks/pluginWebhookInvocationReference';
import { prepareGithubPreviewSourceRead } from '@happier-dev/plugins-scm-github';
import { GITHUB_BROKER_WATCHER_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';

const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};
const caller = {
  pluginId: 'com.acme.github',
  machineId: 'machine-current',
  materializationId: 'materialization-current',
} as const satisfies PluginMachineMaterializationRefV1;
const immutableGenerationId = 'github-generation-current';
const occurrenceId = 'github-occurrence-current';
const sourceCustody = {
  kind: 'managed' as const,
  immutableGenerationId,
  installSource: 'archive' as const,
};
const actionCaller = {
  pluginId: caller.pluginId,
  occurrenceId,
  sourceCustody,
  materialization: caller,
} as const;
const triggerId = AutomationTriggerIdSchema.parse('trigger-repository-event');
const triggerRevision = 4;
const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
  '9d5af559-2c82-4c22-b6a0-ecabce38a631',
);
const secondSourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
  '8a1e713b-3d8c-44ae-8599-6b0346535f3a',
);
const eventDeclarationRelease = {
  release: { pluginId: caller.pluginId, version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
} as const satisfies AutomationEventDeclarationReleaseV1;
const durableScopeCurrent = 'a'.repeat(43);
const durableScopeMoved = 'b'.repeat(43);
const durableWebhookInvocationReference = {
  v: 1,
  deliveryId: 'delivery-1',
  endpoint: {
    webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
    revision: 3,
    webhookContribution: { pluginId: caller.pluginId, localId: 'repository-events' },
    handlerActionLocalId: 'receive-repository-events',
    sourceInstanceId: 'endpoint-routing-source',
  },
  target: {
    materialization: caller,
    machineInstallationId: 'installation-current',
  },
  lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
} as const satisfies PluginWebhookInvocationReferenceV1;

function storedDefinition(options: Readonly<{
  automationId?: string;
  triggerId?: AutomationEventStoredDefinitionProjectionV1['triggerId'];
  triggerRevision?: number;
  sourceSelectorId?: typeof sourceSelectorId;
  encryptionMaterial?: AccountScopedContentCryptoMaterial;
  writePolicy?: AdmittedAccountWritePolicy;
}> = {}): AutomationEventStoredDefinitionProjectionV1 {
  const automationId = options.automationId ?? 'automation-1';
  const selectedTriggerId = options.triggerId ?? triggerId;
  const selectedTriggerRevision = options.triggerRevision ?? triggerRevision;
  const selectedSourceSelectorId = options.sourceSelectorId ?? sourceSelectorId;
  return {
    automationId,
    triggerId: selectedTriggerId,
    triggerRevision: selectedTriggerRevision,
    eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
    sourceSelectorId: selectedSourceSelectorId,
    sourceContractVersion: 1,
    observationTransport: {
      kind: 'checkpointedPull' as const,
      watcherMaterializationRef: caller,
    },
    payloadSchema: { type: 'object' },
    storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
      ...(options.encryptionMaterial
        ? { mode: 'e2ee' as const,
          writePolicy: options.writePolicy ?? admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: options.encryptionMaterial, randomBytes: (length: number) => new Uint8Array(length).fill(4) }
        : { mode: 'plain' as const }),
      binding: {
        v: 1,
        automationId,
        triggerId: selectedTriggerId,
        triggerRevision: selectedTriggerRevision,
        triggerKind: 'pluginEvent',
        eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
        sourceSelectorId: selectedSourceSelectorId,
      },
      definition: {
        v: 1,
        retired: true,
        sourceInstanceId: 'repository-1',
        sourceConfig: { repositoryId: 42 },
        displayLabel: 'Repository 42',
        filter: null,
        maximumObservationAgeMs: null,
      },
    }),
  };
}

function durablePushStoredDefinition(options: Readonly<{
  automationId?: string;
  triggerId?: AutomationEventStoredDefinitionProjectionV1['triggerId'];
  sourceSelectorId?: typeof sourceSelectorId;
}> = {}): AutomationEventStoredDefinitionProjectionV1 {
  const automationId = options.automationId ?? 'automation-1';
  const selectedTriggerId = options.triggerId ?? triggerId;
  const selectedSourceSelectorId = options.sourceSelectorId ?? sourceSelectorId;
  return {
    ...storedDefinition(),
    automationId,
    triggerId: selectedTriggerId,
    sourceSelectorId: selectedSourceSelectorId,
    observationTransport: {
      kind: 'durablePush',
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      endpointMaterializationRef: caller,
      observationStartsAt: 1,
    },
    storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1,
        automationId,
        triggerId: selectedTriggerId,
        triggerRevision,
        triggerKind: 'pluginEvent',
        eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
        sourceSelectorId: selectedSourceSelectorId,
      },
      definition: {
        v: 1,
        sourceInstanceId: 'repository-private-source',
        webhookRoutingSourceInstanceId: 'endpoint-routing-source',
        sourceConfig: { repositoryId: 42 },
        displayLabel: 'Repository 42',
        filter: null,
        maximumObservationAgeMs: null,
      },
    }),
  };
}

const plainCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => ({
  mode: 'plain',
  version: 7,
  signingKeyFingerprint: 'aemk1_signing',
  contentKeyFingerprint: null,
  updatedAt: 8,
  recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
});

async function collectPreparedAdmissionRequests(
  sequence: AsyncIterableIterator<AutomationEventAdmitHttpRequestV1> | null,
): Promise<AutomationEventAdmitHttpRequestV1[]> {
  if (sequence === null) throw new Error('Expected a prepared Event admission sequence');
  const requests: AutomationEventAdmitHttpRequestV1[] = [];
  for await (const request of sequence) requests.push(request);
  return requests;
}

describe('Automation Event adopted-definition host factory', () => {
  it('uses one exact Home source read per encrypted MCP webhook and keeps the Machine poll occurrence identity', async () => {
    const pluginId = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
    const sourceConfig = { serverId: 'linear', eventName: 'issues.opened', input: { project: 'happier' } };
    const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
    const eventRef = { pluginId, localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) };
    const otherSource = { ...sourceConfig, serverId: 'other-issue-tracker', input: { project: 'unrelated' } };
    const declared = declareMachineMcpEvents({
      sources: [
        { id: otherSource.serverId, title: 'Other tracker', descriptors: [{ name: otherSource.eventName, delivery: ['webhook'] }] },
        { id: sourceConfig.serverId, title: 'Linear', descriptors: [{ name: sourceConfig.eventName, delivery: ['webhook', 'poll'] }] },
      ],
      cliRoot: '/test/cli', version: '1.0.0', readHistoryGapTransport: () => null,
      acknowledgeHistoryGap: async () => { throw new Error('No history gap in webhook delivery'); },
    });
    if (!declared) throw new Error('Expected MCP declarations');
    const endpoint = { ...durableWebhookInvocationReference.endpoint, sourceInstanceId,
      webhookContribution: { pluginId, localId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 },
      handlerActionLocalId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 };
    const materialization = { ...caller, pluginId };
    const reference = { ...durableWebhookInvocationReference, endpoint,
      target: { ...durableWebhookInvocationReference.target, materialization } };
    const ownerCaller = { ...actionCaller, pluginId, materialization };
    const selected = durablePushStoredDefinition();
    const selector = { automationId: selected.automationId, triggerId, triggerRevision, sourceSelectorId };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret } });
    const privateValue = 'private-issue-team';
    const otherSelector = {
      ...selector,
      automationId: 'automation-other-webhook',
      triggerId: AutomationTriggerIdSchema.parse('trigger-other-webhook'),
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('8545d28e-43de-4e56-a74c-16283a975347'),
    };
    const createDefinition = (
      observationTransport: AutomationEventStoredDefinitionProjectionV1['observationTransport'],
      delivery: 'poll' | 'webhook',
      source = sourceConfig,
      sourceSelector = selector,
    ): AutomationEventStoredDefinitionProjectionV1 => {
      const contribution = { pluginId, localId: buildMcpEventContributionLocalId(source.serverId, source.eventName) };
      return {
        ...selected, ...sourceSelector, eventRef: contribution, observationTransport,
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
          mode: 'e2ee', material: snapshot.material, randomBytes: length => new Uint8Array(length).fill(4),
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          binding: { v: 1, ...sourceSelector, triggerKind: 'pluginEvent', eventRef: contribution },
          definition: { v: 1, sourceInstanceId: buildSep3415EventSourceInstanceIdV1(source),
            sourceConfig: { ...source, delivery }, displayLabel: 'MCP Issues', maximumObservationAgeMs: null,
            filter: { v: 1, all: [{ op: 'eq', field: '/data/team', value: privateValue }] } },
        }),
      };
    };
    const release = { ...eventDeclarationRelease, release: { pluginId, version: '1.0.0' } };
    const exactHomeReads: Array<PluginWebhookInvocationReferenceV1['endpoint'] & { deliveryId: string }> = [];
    const createOwner = (definition: AutomationEventStoredDefinitionProjectionV1,
      otherDefinitions: readonly AutomationEventStoredDefinitionProjectionV1[] = []) => createAutomationEventAdoptedDefinitionSetHostV1({
      credentials, caller: materialization, occurrenceId, sourceCustody,
      transport: { kind: definition.observationTransport.kind }, occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input, webhookInvocationReference }) => {
        if (webhookInvocationReference) exactHomeReads.push({
          ...webhookInvocationReference.endpoint, deliveryId: webhookInvocationReference.deliveryId,
        });
        return input.knownRevision === '9'
          ? { kind: 'unchanged', revision: '9', scope: durableScopeCurrent, eventDeclarationRelease: release }
          : { kind: 'page', revision: '9', scope: durableScopeCurrent, eventDeclarationRelease: release,
            definitions: [definition, ...otherDefinitions], nextCursor: null };
      },
      resolveAccountEncryptionCurrentness: async () => ({ mode: 'e2ee', version: 8,
        signingKeyFingerprint: 'aemk1_signing', contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
        updatedAt: 9, recipientEnvelopeReadiness: { status: 'available' } }),
      resolveAccountEncryptionMaterial: async () => snapshot,
    });
    const owner = createOwner(createDefinition({ kind: 'durablePush', webhookEndpointId: endpoint.webhookEndpointId,
      endpointMaterializationRef: materialization, observationStartsAt: 1 }, 'webhook'), [
      createDefinition({ kind: 'durablePush', webhookEndpointId: 'wh_ep_BAECAwQFBgcICQoLDA0ODw',
        endpointMaterializationRef: materialization, observationStartsAt: 1 }, 'webhook', otherSource, otherSelector),
    ]);
    const pollOwner = createOwner(createDefinition({ kind: 'checkpointedPull', watcherMaterializationRef: materialization }, 'poll'));
    const matchedEvent = { eventId: 'delivery-matched', name: sourceConfig.eventName,
      timestamp: new Date(15).toISOString(), data: { team: privateValue, priority: 1e308 } };
    const pollRequest = Promise.withResolvers<AutomationEventAdmitHttpRequestV1>();
    const pollObserver = createSep3415EventObserverManager({
      resolveTransport: () => ({
        async listEvents() { return { events: [{ name: sourceConfig.eventName, delivery: ['poll'] }] }; },
        async pollEvents({ arguments: args }) {
          expect(args).toEqual(sourceConfig.input);
          return { events: [{ ...matchedEvent, cursor: 'poll-cursor' }], cursor: 'poll-cursor', hasMore: false };
        },
      }),
      checkpointStore: { async loadCursor() { return null; }, async saveCursor() {} },
      now: () => 16,
      async admitOccurrence(observed) {
        try {
          const { occurrenceId, occurredAt, observationReceivedAt, payload } = observed;
          const requests = await collectPreparedAdmissionRequests(await pollOwner.prepareAdmission({
            accountId: 'account-1', caller: ownerCaller,
            input: { eventRef, occurrenceId, occurredAt, observationReceivedAt, payload, definitions: [selector] },
            randomBytes: length => new Uint8Array(length).fill(7),
          }));
          expect(requests).toHaveLength(1);
          pollRequest.resolve(requests[0]!);
          return { kind: 'checkpointSafe' };
        } catch (error) {
          pollRequest.reject(error);
          return { kind: 'unsettled', reason: 'unsettled_admission' };
        }
      },
    });
    const manifest = parsePluginManifest(declared.module.manifest);
    if (!manifest.ok) throw new Error('Expected a valid MCP event manifest');
    const kit = await createPluginTestkit({ manifest: manifest.manifest, module: declared.module });
    const sent: AutomationEventAdmitHttpRequestV1[] = [];
    try {
      const handle = kit.registration('actions', SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1);
      if (!handle) throw new Error('Expected the subscribed MCP handler');
      const signal = new AbortController().signal;
      const ingressCaller = { kind: 'host', domain: 'ingress', originSurface: 'webhook',
        contribution: { id: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
          qualifiedId: `${pluginId}/${SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1}` } } as const;
      const statuses: AutomationEventSourceStatusReportV1[] = [];
      const actions = createPluginInvocationActionsService({
        seed: { signal, caller: ingressCaller, surface: 'background', plugin: { id: pluginId, version: '1.0.0' },
          contribution: { id: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
            qualifiedId: `${pluginId}/${SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1}` },
          occurrenceId, sourceCustody, isOccurrenceCurrent: () => true,
          resolveCurrentPluginMaterializationRef: () => materialization },
        invokeContributedAction: async () => { throw new Error('Expected only host Actions'); },
        actionExecutor: { execute: async (actionId, input) => {
          if (actionId === 'automation.event.sources.list') {
            const webhookInvocationReference = readCurrentPluginWebhookInvocationReferenceV1();
            if (!webhookInvocationReference) throw new Error('Expected the current delivery lease');
            return { ok: true, result: await owner.listPublicProjection({
              accountId: 'account-1', input: AutomationEventSourcesListInputV1Schema.parse(input), webhookInvocationReference,
            }) };
          }
          if (actionId === 'automation.event.admit') {
            const requests = await collectPreparedAdmissionRequests(await owner.prepareAdmission({
              accountId: 'account-1', caller: ownerCaller, input: AutomationEventAdmitInputV1Schema.parse(input),
              randomBytes: length => new Uint8Array(length).fill(5),
            }));
            sent.push(...requests);
            return { ok: true, result: { results: requests.flatMap(request => request.hostEvidence.t === 'encrypted'
              ? request.hostEvidence.definitions.map(({ outcome }) => outcome.kind === 'matched'
                ? { kind: 'admitted', runId: 'run-1', checkpointSafe: true }
                : { kind: 'skipped', reason: outcome.reason, checkpointSafe: true })
              : []) } };
          }
          if (actionId === 'automation.event.source.status.report') {
            statuses.push(AutomationEventSourceStatusReportV1Schema.parse(input));
            return { ok: true, result: {} };
          }
          throw new Error(`Unexpected host Action: ${actionId}`);
        } },
      });
      // Only the unused SDK context fields are absent. Nested Actions use the actual daemon front door.
      const context = { signal, caller: ingressCaller, surface: 'background', services: { actions } } as unknown as PluginInvocationContext;
      const sendVerifiedDelivery = (deliveryId: string, rawBody: string) => {
        const body = new TextEncoder().encode(rawBody);
        const { lease, ...referenceWithoutLease } = reference;
        return runWithPluginWebhookInvocationReferenceV1({
          referenceWithoutLease: { ...referenceWithoutLease, deliveryId },
          readLease: () => lease,
          signal,
        }, async () => handle({ v: 1, endpoint: { webhookEndpointId: endpoint.webhookEndpointId, sourceInstanceId,
          webhookContribution: endpoint.webhookContribution },
          delivery: { deliveryId, attempt: 1, replay: 0, receivedAtMs: 16, providerDeliveryId: deliveryId },
          request: { contentType: 'application/json', headers: [], rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body, 'base64') },
          verified: { verifier: 'standard_webhooks_v1' } }, context));
      };
      for (const [deliveryId, event] of [
        ['delivery-rejected', { ...matchedEvent, eventId: 'event-rejected', data: { team: 'other' } }],
        ['delivery-matched', { ...matchedEvent, cursor: 'webhook-cursor' }],
        ['delivery-conflict', { ...matchedEvent, cursor: 'webhook-cursor', data: { team: privateValue, priority: 'urgent' } }],
      ] as const) {
        await expect(sendVerifiedDelivery(deliveryId, JSON.stringify(event))).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
      }
      // Keep the overflow as a JSON number literal in the already-verified worker delivery.
      const overflow = JSON.stringify({ ...matchedEvent, eventId: 'event-overflow' }).replace('"priority":1e+308', '"priority":1e309');
      await expect(sendVerifiedDelivery('delivery-overflow', overflow))
        .resolves.toEqual({ kind: 'retry', code: 'plugin_action_input_schema_invalid' });
      expect(statuses.at(-1)).toMatchObject({ kind: 'source', ...selector, eventRef,
        state: 'attention', code: 'plugin_action_input_schema_invalid', lastDispositionAt: null, admittedDelta: 0 });
      expect(sent.map(request => request.hostEvidence)).toMatchObject([
        { t: 'encrypted', webhookInvocationReference: { ...reference, deliveryId: 'delivery-rejected' },
          definitions: [{ outcome: { kind: 'skipped', reason: 'filtered' } }] },
        { t: 'encrypted', webhookInvocationReference: { ...reference, deliveryId: 'delivery-matched' },
          definitions: [{ outcome: { kind: 'matched' } }] },
        { t: 'encrypted', webhookInvocationReference: { ...reference, deliveryId: 'delivery-conflict' },
          definitions: [{ outcome: { kind: 'matched' } }] },
      ]);
      expect.soft(exactHomeReads).toEqual([
        { ...endpoint, deliveryId: 'delivery-rejected' },
        { ...endpoint, deliveryId: 'delivery-matched' },
        { ...endpoint, deliveryId: 'delivery-conflict' },
        { ...endpoint, deliveryId: 'delivery-overflow' },
      ]);
      await pollObserver.reconcileSubscriptions([{ ...sourceConfig, subscriptionId: triggerId, mode: 'poll' }]);
      const polled = await pollRequest.promise;
      const replayed = sent[1]!;
      const changed = sent[2]!;
      if (polled.hostEvidence.t !== 'encrypted' || replayed.hostEvidence.t !== 'encrypted'
        || changed.hostEvidence.t !== 'encrypted') {
        throw new Error('Expected encrypted admissions from both transports');
      }
      const [original] = polled.hostEvidence.definitions;
      const [replay] = replayed.hostEvidence.definitions;
      const [conflict] = changed.hostEvidence.definitions;
      expect(original).toMatchObject({ observationTransport: 'checkpointedPull', outcome: { kind: 'matched' } });
      expect(replay).toMatchObject({ observationTransport: 'durablePush', occurrenceKey: original!.occurrenceKey,
        occurrenceEvidenceEqualityTag: original!.occurrenceEvidenceEqualityTag });
      expect(conflict).toHaveProperty('occurrenceKey', original!.occurrenceKey);
      expect(conflict?.occurrenceEvidenceEqualityTag).not.toBe(original!.occurrenceEvidenceEqualityTag);
      expect(JSON.stringify([polled, ...sent])).not.toContain(privateValue);
      if (!replay?.triggerEvidenceEnvelope) throw new Error('Expected sealed replay evidence');
      expect(openAccountScopedBlobCiphertext({
        kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
        material: snapshot.material,
        ciphertext: replay.triggerEvidenceEnvelope.c,
      })).toMatchObject({ value: { payload: { cursor: 'webhook-cursor', data: matchedEvent.data } } });
    } finally {
      await pollObserver.dispose();
      await kit.dispose();
    }
  });

  it.each([
    { observedMachineId: 'private-source-machine', observedHome: 'home-1', matched: true },
    { observedMachineId: 'different-machine', observedHome: 'home-1', matched: false },
    { observedMachineId: 'private-source-machine', observedHome: 'other-home', matched: false },
  ])('matches encrypted Event subjects at the host for $observedMachineId on $observedHome', async testCase => {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret } });
    const definition = storedDefinition();
    definition.storedDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material, randomBytes: length => new Uint8Array(length).fill(4),
      binding: { v: 1, automationId: definition.automationId, triggerId, triggerRevision,
        triggerKind: 'pluginEvent', eventRef: definition.eventRef, sourceSelectorId },
      definition: { v: 1, sourceInstanceId: 'repository-1', sourceConfig: {}, displayLabel: 'Repository',
        filter: null, maximumObservationAgeMs: null,
        subject: { kind: 'machine', serverId: 'home-1', machineId: 'private-source-machine' } },
    });
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({ credentials, caller, occurrenceId, sourceCustody,
      transport: { kind: 'checkpointedPull' }, occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async () => ({ kind: 'page', revision: '9', eventDeclarationRelease,
        definitions: [definition], nextCursor: null }),
      resolveAccountEncryptionCurrentness: async () => ({ mode: 'e2ee', version: 8,
        signingKeyFingerprint: 'aemk1_signing', contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
        updatedAt: 9, recipientEnvelopeReadiness: { status: 'available' } }),
      resolveAccountEncryptionMaterial: async () => snapshot,
    });
    expect(await owner.refresh()).toEqual({ kind: 'adopted', revision: '9' });
    const subjectContexts: AutomationSubjectContextV1[] = [{ role: 'context', subject: {
      kind: 'machine', serverId: testCase.observedHome, machineId: testCase.observedMachineId,
    } }];
    const input = { eventRef: definition.eventRef, occurrenceId: 'subject-delivery-1', occurredAt: 1,
      observationReceivedAt: 2, payload: {},
      definitions: [{ automationId: definition.automationId, triggerId, triggerRevision, sourceSelectorId }] };
    const beforeEnrichment = await collectPreparedAdmissionRequests(await owner.prepareAdmission({
      accountId: 'account-1', caller: actionCaller, input,
      randomBytes: length => new Uint8Array(length).fill(5),
    }));
    const requests = await collectPreparedAdmissionRequests(await owner.prepareAdmission({
      accountId: 'account-1', caller: actionCaller,
      input: { ...input, subjectContexts },
      randomBytes: length => new Uint8Array(length).fill(5),
    }));
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    if ('input' in request) throw new Error('Expected encrypted admission');
    const priorRequest = beforeEnrichment[0]!;
    if ('input' in priorRequest) throw new Error('Expected encrypted admission before enrichment');
    expect(priorRequest.hostEvidence.definitions[0]!.outcome).toEqual({ kind: 'skipped', reason: 'subjectMismatch' });
    expect(request.hostEvidence.definitions[0]!.occurrenceKey)
      .toBe(priorRequest.hostEvidence.definitions[0]!.occurrenceKey);
    expect(request.hostEvidence.definitions[0]!.occurrenceEvidenceEqualityTag)
      .toBe(priorRequest.hostEvidence.definitions[0]!.occurrenceEvidenceEqualityTag);
    expect(request.hostEvidence.definitions[0]!.outcome).toEqual(testCase.matched
      ? { kind: 'matched' } : { kind: 'skipped', reason: 'subjectMismatch' });
    if (testCase.matched) {
      expect(openAccountScopedBlobCiphertext({
        kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1, material: snapshot.material,
        ciphertext: request.hostEvidence.definitions[0]!.triggerEvidenceEnvelope.c,
      })).toMatchObject({ value: { subjectContexts } });
    }
    expect(JSON.stringify(request)).not.toContain('private-source-machine');
  });
  it('lends one admitted saved health batch without another stored-source scan', async () => {
    const sourceConfig = { v: 1, subject: { kind: 'machineService', machineId: 'service-machine', serviceId: 'service-a' },
      checks: ['first', 'second'].map(checkId => ({ checkId,
        kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'http://127.0.0.1/health', expectStatus: 200 },
        periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 })) } as const;
    const initial = storedDefinition();
    const stored = { ...initial, storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, automationId: initial.automationId, triggerId: initial.triggerId,
        triggerRevision: initial.triggerRevision, triggerKind: 'pluginEvent', eventRef: initial.eventRef,
        sourceSelectorId: initial.sourceSelectorId },
      definition: { v: 1, sourceInstanceId: 'health:service-a', sourceConfig, displayLabel: 'Service checks',
        filter: null, maximumObservationAgeMs: null },
    }) };
    const readStoredDefinitions = vi.fn(async () => ({ kind: 'page' as const, revision: '7',
      eventDeclarationRelease, definitions: [stored, storedDefinition({ automationId: 'automation-2',
        triggerId: AutomationTriggerIdSchema.parse('trigger-unrelated'), sourceSelectorId: secondSourceSelectorId })], nextCursor: null }));
    const signal = new AbortController().signal;
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({ credentials, caller, occurrenceId, sourceCustody,
      transport: { kind: 'checkpointedPull' }, occurrenceSignal: signal, isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
      readStoredDefinitions, resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null });
    expect(readAdoptedHealthCheckBatch({ resolveAdoptedDefinitionSet: () => owner, caller, occurrenceId,
      sourceInstanceId: 'health:service-a', signal })).toEqual({ kind: 'unavailable', reason: 'source_unavailable' });
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    expect(readAdoptedHealthCheckBatch({ resolveAdoptedDefinitionSet: () => owner, caller, occurrenceId,
      sourceInstanceId: 'health:service-a', signal })).toEqual({ kind: 'available', revision: '7', source: sourceConfig });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);
    expect(readAdoptedHealthCheckBatch({ resolveAdoptedDefinitionSet: () => owner,
      caller: { ...caller, machineId: 'another-machine' }, occurrenceId,
      sourceInstanceId: 'health:service-a', signal })).toEqual({ kind: 'unavailable', reason: 'source_unavailable' });
  });
  it('reuses a clean adopted catalog across host reconciliations and reads immediately after a definition invalidation', async () => {
    const before = transportMocks.post.mock.calls.length;
    transportMocks.createPublisherHeader.mockResolvedValue('publisher-proof');
    let revision = '7';
    transportMocks.post.mockImplementation(async () => ({
      data: { kind: 'page', revision, eventDeclarationRelease, definitions: [], nextCursor: null },
    }));
    try {
      const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials, caller, occurrenceId, sourceCustody,
        transport: { kind: 'checkpointedPull' },
        occurrenceSignal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        resolveAccountEncryptionCurrentness: plainCurrentness,
        resolveAccountEncryptionMaterial: async () => null,
      });
      await expect(owner.reconcileCatalog()).resolves.toEqual({ kind: 'adopted', revision: '7' });
      for (let wake = 0; wake < 12; wake += 1) {
        await owner.reconcileCatalog();
      }
      expect(transportMocks.post.mock.calls.length - before - 1).toBe(0);

      revision = '8';
      owner.invalidate();
      await expect(owner.reconcileCatalog()).resolves.toEqual({ kind: 'adopted', revision: '8' });
      expect(transportMocks.post).toHaveBeenCalledTimes(before + 2);
    } finally {
      transportMocks.post.mockReset();
      transportMocks.createPublisherHeader.mockReset();
    }
  });

  it('uses the incumbent private Event route and rejects malformed response bytes at the HTTP boundary', async () => {
    const requesterOperation = { authorizationToken: 'existing-home-admission', requestId: 'original-request' };
    const immutableGenerationId = 'github-generation-current';
    const stampedCaller = {
      pluginId: caller.pluginId,
      occurrenceId,
  sourceCustody,
      materialization: caller,
    } as const;
    const revalidateCaller = vi.fn(async () => true);
    const page = AutomationEventStoredDefinitionsReadResultV1Schema.parse({
      kind: 'page',
      revision: '7',
      eventDeclarationRelease,
      scope: durableScopeCurrent,
      definitions: [storedDefinition()],
      nextCursor: null,
    });
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({ data: { ...page, zzNewField: true } });
    const transport = createAutomationEventStoredDefinitionsHttpTransportV1({
      credentials,
      requesterOperation,
      revalidateCaller,
    });

    await expect(transport.read({
      caller: stampedCaller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
      signal: new AbortController().signal,
    })).resolves.toEqual(page);
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/automations/events/stored-definitions/read',
      body: {
        v: 1,
        caller: { ...stampedCaller, requesterOperation },
        input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
      },
    });
    expect(transportMocks.post).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/automations\/events\/stored-definitions\/read$/u),
      expect.objectContaining({ v: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(revalidateCaller).toHaveBeenCalledWith(stampedCaller, expect.any(AbortSignal));

    const posts = transportMocks.post.mock.calls.length;
    await expect(transport.read({
      caller: stampedCaller,
      input: {
        transport: { kind: 'durablePush' }, pageSize: 500,
        definition: { automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId },
      },
    })).rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'custom', path: ['input', 'definition'] })] });
    expect(transportMocks.post).toHaveBeenCalledTimes(posts);

    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({
      data: { kind: 'unchanged', revision: '7', sourceConfig: { forbidden: true } },
    });
    await expect(transport.read({
      caller: stampedCaller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    })).rejects.toThrow();
  });

  it('drops retired stored definition fields in one current generation-local adopted set and fails closed without encrypted material', async () => {
    const page: AutomationEventStoredDefinitionsReadResultV1 = {
      kind: 'page',
      revision: '7',
      eventDeclarationRelease,
      definitions: [storedDefinition()],
      nextCursor: null,
    };
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '7'
        ? { kind: 'unchanged', revision: '7', eventDeclarationRelease }
        : page,
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    const prepared = await owner.prepareAdmission({
      caller: actionCaller,
      input: {
        eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
        occurrenceId: 'delivery-1',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: { action: 'opened' },
        definitions: [{
          automationId: 'automation-1',
          triggerId,
          triggerRevision,
          sourceSelectorId,
        }],
      },
      accountId: 'account-1',
      randomBytes: (length) => new Uint8Array(length),
      signal: new AbortController().signal,
    });
    await expect(collectPreparedAdmissionRequests(prepared)).resolves.toEqual([{
      v: 1,
      caller: actionCaller,
      input: {
        eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
        occurrenceId: 'delivery-1',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: { action: 'opened' },
        definitions: [{ automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId }],
      },
      hostEvidence: {
        v: 1,
        t: 'plain',
        accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
      },
    }]);

    const encryptedOwner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async () => ({
        kind: 'page',
        revision: '8',
        eventDeclarationRelease,
        definitions: [{
          ...storedDefinition(),
          storedDefinitionEnvelope: { t: 'encrypted', c: 'opaque-ciphertext' },
        }],
        nextCursor: null,
      }),
      resolveAccountEncryptionCurrentness: async () => ({
        mode: 'e2ee',
        version: 8,
        signingKeyFingerprint: 'aemk1_signing',
        contentKeyFingerprint: 'aemk1_content_key',
        updatedAt: 9,
        recipientEnvelopeReadiness: { status: 'available' },
      }),
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(encryptedOwner.refresh()).resolves.toEqual({
      kind: 'discarded',
      reason: 'notCurrent',
    });
    expect(encryptedOwner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it.each([2, MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE + 1])('reads only the selected definition among %i rows without replacing the adopted catalog', async (catalogSize) => {
    let sourceStillCurrent = true;
    let callerCurrent = true;
    let revision = '7';
    const stored = [
      { ...storedDefinition(), observationOnly: { kind: 'observationOnly' as const } },
      ...Array.from({ length: catalogSize - 1 }, (_, index) => storedDefinition({
        triggerId: AutomationTriggerIdSchema.parse(`other-trigger-${index}`),
        sourceSelectorId: secondSourceSelectorId,
      })),
    ];
    // Home's stored-definition boundary owns exact selection and pagination.
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>) => {
      if (input.knownRevision === revision) {
        return { kind: 'unchanged' as const, revision, eventDeclarationRelease };
      }
      const selected = input.definition;
      const rows = !sourceStillCurrent ? [] : selected === undefined ? stored : stored.filter(row =>
        row.automationId === selected.automationId && row.triggerId === selected.triggerId
        && row.triggerRevision === selected.triggerRevision && row.sourceSelectorId === selected.sourceSelectorId);
      const start = Number(input.cursor ?? 0);
      const end = Math.min(start + (input.pageSize ?? MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE), rows.length);
      return {
        kind: 'page' as const, revision, eventDeclarationRelease,
        definitions: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null,
      };
    });
    transportMocks.createPublisherHeader.mockResolvedValue('publisher-proof');
    transportMocks.post.mockReset().mockImplementation(async (_url, body) => ({ data: await readStoredDefinitions(body) }));
    const definition = { automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId };
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => callerCurrent,
      // Every read crosses the real Home request; only the network answers here.
      readStoredDefinitions: createAutomationEventStoredDefinitionsHttpTransportV1({
        credentials, revalidateCaller: async () => true,
      }).read,
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });

    // A finite requester owner starts without any adopted watcher catalog.
    await expect(owner.readCurrentCheckpointedPullSource({ reset: definition })).resolves.toMatchObject(definition);
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);
    expect(readStoredDefinitions).toHaveBeenLastCalledWith(expect.objectContaining({
      input: { transport: { kind: 'checkpointedPull' }, pageSize: MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE, definition },
    }));
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    const send = createAutomationEventActionExecutor({
      credentials,
      resolveAccountId: async () => 'account-1',
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => callerCurrent,
      resolveAdoptedDefinitionSet: () => owner,
    });
    const transport = { kind: 'checkpointedPull' } as const;
    const read = (
      input: unknown,
    ) => send({
      actionId: 'automation.event.sources.list', caller: { ...actionCaller, kind: 'plugin' }, input,
    });

    // Legacy callers still receive a paginated catalog from this Action.
    await expect(read({ transport, pageSize: 1 })).resolves.toMatchObject({
      kind: 'page', nextCursor: expect.any(String),
    });
    readStoredDefinitions.mockClear();
    await expect(read({ transport, definition })).resolves.toMatchObject({
      kind: 'page', revision: '7', definitions: [definition], nextCursor: null,
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);
    expect(readStoredDefinitions).toHaveBeenLastCalledWith(expect.objectContaining({
      input: { transport, pageSize: MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE, definition },
    }));
    await expect(read({ transport, definition, knownRevision: '7' })).resolves.toEqual({ kind: 'unchanged', revision: '7' });
    await expect(read({ transport, definition: { ...definition, triggerRevision: triggerRevision + 1 }, knownRevision: '7' }))
      .resolves.toEqual({ kind: 'page', revision: '7', definitions: [], nextCursor: null });
    await expect(read({ transport, definition: { ...definition, automationId: 'other-account-automation' } }))
      .resolves.toEqual({ kind: 'page', revision: '7', definitions: [], nextCursor: null });

    callerCurrent = false;
    await expect(read({ transport, definition })).resolves.toMatchObject({ ok: false });
    callerCurrent = true;

    revision = '8';
    owner.invalidate();
    readStoredDefinitions.mockClear();
    await expect(owner.readCurrentCheckpointedPullSource({
      reset: {
        automationId: 'automation-1',
        triggerId,
        triggerRevision,
        sourceSelectorId,
      },
    })).resolves.toMatchObject({
      ...definition,
      sourceConfig: { repositoryId: 42 },
      observationOnly: { kind: 'observationOnly' },
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
    });
    expect(readStoredDefinitions).toHaveBeenLastCalledWith(expect.objectContaining({
      input: { transport, pageSize: MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE, definition },
    }));

    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available', revision: '7', definitions: stored.map(row => ({ triggerId: row.triggerId })),
    });
    // The exact read must not consume the pending full-catalog invalidation.
    readStoredDefinitions.mockClear();
    await expect(owner.reconcileCatalog()).resolves.toEqual({ kind: 'adopted', revision: '8' });
    expect(readStoredDefinitions.mock.calls.every(([request]) => request.input.definition === undefined)).toBe(true);
    expect(owner.readPublicProjection()).toMatchObject({ kind: 'available', revision: '8', definitions: stored.map(row => ({ triggerId: row.triggerId })) });

    await expect(owner.readCurrentCheckpointedPullSource({
      reset: {
        automationId: 'automation-1',
        triggerId,
        triggerRevision,
        sourceSelectorId: secondSourceSelectorId,
      },
    })).resolves.toBeNull();

    await expect(read({ transport, definition, knownRevision: '8' })).resolves.toEqual({ kind: 'unchanged', revision: '8' });
    await expect(read({ transport, definition: { ...definition, triggerRevision: triggerRevision + 1 }, knownRevision: '8' }))
      .resolves.toEqual({ kind: 'page', revision: '8', definitions: [], nextCursor: null });

    sourceStillCurrent = false;
    await expect(read({ transport, definition, knownRevision: '7' }))
      .resolves.toEqual({ kind: 'page', revision: '8', definitions: [], nextCursor: null });
  });

  it('keeps a whole plain snapshot that fits the transport ceiling in one request, without exposing a cursor', async () => {
    // The snapshot cardinality below is the current source-LIST page maximum.
    // It is read pagination, never an admission bound: a plain snapshot this
    // size serializes far below the server transport ceiling, so the ordered
    // sequence is one complete request and no definition count splits it.
    const definitions = Array.from(
      { length: MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE },
      (_, index) => storedDefinition({
        automationId: `automation-plain-${index}`,
        triggerId: AutomationTriggerIdSchema.parse(`trigger-plain-${index}`),
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(
          `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        ),
      }),
    );
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '11'
        ? { kind: 'unchanged', revision: '11', eventDeclarationRelease }
        : { kind: 'page', revision: '11', eventDeclarationRelease, definitions, nextCursor: null },
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });
    const input = {
      eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
      occurrenceId: 'delivery-plain-many',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: definitions.map((definition) => ({
        automationId: definition.automationId,
        triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision,
        sourceSelectorId: definition.sourceSelectorId,
      })),
    } as const;

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '11' });
    const prepare = () => owner.prepareAdmission({
      accountId: 'account-1',
      caller: actionCaller,
      input,
      randomBytes: (length) => new Uint8Array(length),
    });
    const sequence = await prepare();
    if (sequence === null) throw new Error('plain admission sequence was unavailable');
    const first = await sequence.next();
    if (first.done) throw new Error('plain admission sequence ended before its first request');
    const requests = [first.value];
    while (true) {
      const next = await sequence.next();
      if (next.done) break;
      requests.push(next.value);
    }

    expect(requests).toHaveLength(1);
    expect(requests.every((request) => 'input' in request)).toBe(true);
    expect(requests.map((request) => (
      'input' in request ? request.input.definitions : []
    ))).toEqual([input.definitions]);
    expect(requests.map((request) => (
      request.hostEvidence.accountCurrentness
    ))).toEqual([
      { mode: 'plain', version: 7, contentKeyFingerprint: null },
    ]);
  });

  it('opens the managed webhook Source selected by Home for a finite preview', async () => {
    const templateRef = { serverId: 'server-1', environmentId: 'preview-template' };
    const stored = durablePushStoredDefinition();
    const enrollment = { automationId: stored.automationId, triggerId: stored.triggerId,
      triggerRevision: stored.triggerRevision, sourceSelectorId: stored.sourceSelectorId };
    transportMocks.get.mockReset().mockResolvedValue({ status: 200, data: await plainCurrentness() });
    await runWithServerHttpBaseUrl('https://finite-preview-source.test', async () => {
      await expect(readAutomationEventPreviewEnrollmentForHost({
        caller: actionCaller, credentials: { token: credentials.token, encryption: null }, templateRef, enrollment,
        signal: new AbortController().signal,
        transport: { read: async () => ({ kind: 'page', revision: '9', eventDeclarationRelease,
          scope: durableScopeCurrent, nextCursor: null,
          definitions: [{ ...stored, deploymentPreview: templateRef, managedRepositoryHook: true }],
        }) },
      })).resolves.toMatchObject({ ...enrollment, deploymentPreview: templateRef,
        observationTransport: { kind: 'durablePush' }, webhookRoutingSourceInstanceId: 'endpoint-routing-source' });
    });
  });

  it('uses the revision-2 encrypted managed Preview enrollment after a same-installation re-pair', async () => {
    const { service } = GITHUB_BROKER_WATCHER_V1;
    const eventRef = { pluginId: service.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
    const materialization = { ...caller, pluginId: service.pluginId };
    const templateRef = { serverId: 'srv_preview', environmentId: 'preview-template' };
    const enrollment = { automationId: 'preview-automation', triggerId, triggerRevision: 2, sourceSelectorId };
    const account = { service, accountId: 'preview-connection' };
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: credentials.encryption });
    const storedWith = (sealedPreview: typeof templateRef | undefined) => ({
      ...durablePushStoredDefinition(), ...enrollment, eventRef, deploymentPreview: templateRef, managedRepositoryHook: true,
      observationTransport: { kind: 'durablePush', webhookEndpointId: durableWebhookInvocationReference.endpoint.webhookEndpointId,
        endpointMaterializationRef: materialization, observationStartsAt: 1 },
      storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'e2ee', material: material.material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        binding: { v: 1, ...enrollment, triggerKind: 'pluginEvent', eventRef },
        definition: { v: 1, displayLabel: 'Preview repository', sourceInstanceId: 'github:repository:77', filter: null,
          maximumObservationAgeMs: null, sourceConfig: { v: 1, credentialRef: account,
            repository: { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' } },
          ...(sealedPreview ? { deploymentPreview: sealedPreview } : {}) },
        randomBytes: length => new Uint8Array(length).fill(5),
      }),
    } as const satisfies AutomationEventStoredDefinitionProjectionV1);
    let stored = storedWith(templateRef);
    const before: Parameters<typeof readAutomationEventPreviewEnrollmentForHost>[0]['caller'] = {
      ...actionCaller, pluginId: service.pluginId, materialization,
    };
    const after = { ...before, occurrenceId: 'github-occurrence-repaired' };
    const installationId = durableWebhookInvocationReference.target.machineInstallationId;
    let active = { occurrenceId: before.occurrenceId, installationId };
    const reboundCredentials = { ...credentials, token: 'token_after_repair' };
    transportMocks.createPublisherHeader.mockResolvedValue('signed-test-publisher');
    transportMocks.get.mockReset().mockResolvedValue({ status: 200, data: {
      mode: 'e2ee', version: 8, signingKeyFingerprint: 'aemk1_signing',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
      updatedAt: 9, recipientEnvelopeReadiness: { status: 'available' },
    } });
    transportMocks.post.mockReset().mockImplementation(async (_url, request) => {
      expect(request).toMatchObject({ caller: { occurrenceId: active.occurrenceId, materialization },
        previewEnvironmentId: templateRef.environmentId, input: { definition: enrollment } });
      return { data: { kind: 'page', nextCursor: null, revision: '9', definitions: [stored],
        eventDeclarationRelease: { ...eventDeclarationRelease, release: { pluginId: service.pluginId, version: '1.0.0' } } } };
    });
    const read = (selected: typeof before, accountCredentials: Parameters<typeof readAutomationEventPreviewEnrollmentForHost>[0]['credentials']) =>
      readAutomationEventPreviewEnrollmentForHost({ caller: selected, credentials: accountCredentials, templateRef, enrollment,
        signal: new AbortController().signal, transport: createAutomationEventStoredDefinitionsHttpTransportV1({
          credentials: accountCredentials,
          revalidateCaller: async candidate => active.installationId === installationId && candidate.occurrenceId === active.occurrenceId,
        }) });
    await runWithServerHttpBaseUrl('https://managed-preview-after-repair.test', async () => {
      await expect(read(before, credentials)).resolves.toMatchObject(enrollment);
      active = { occurrenceId: after.occurrenceId, installationId };
      const source = await read(after, reboundCredentials);
      expect(source).toMatchObject({ ...enrollment, webhookRoutingSourceInstanceId: 'github:repository:77' });
      await expect.soft(read(before, credentials)).rejects.toMatchObject({ errorCode: 'caller_materialization_not_current' });
      await expect.soft(read(after, { ...reboundCredentials, encryption: null })).rejects.toMatchObject({ errorCode: 'client_required' });
      expect(prepareGithubPreviewSourceRead(source)).toMatchObject({ credentialRef: account });
      // The Home's readable copy alone never chooses the Environment of an encrypted Account.
      for (const sealedPreview of [{ ...templateRef, environmentId: 'another-template' }, undefined]) {
        stored = storedWith(sealedPreview);
        await expect.soft(read(after, reboundCredentials)).rejects.toMatchObject({ errorCode: 'workflow_trigger_target_save_required' });
      }
    });
  });

  it('adopts a durable-push definition at its selected transport without exposing endpoint routing identity', async () => {
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'durablePush' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => {
        expect(input.transport).toEqual({ kind: 'durablePush' });
        if (input.knownRevision === '9') {
          return {
            kind: 'unchanged',
            revision: '9',
            eventDeclarationRelease,
            scope: durableScopeCurrent,
          };
        }
        return {
          kind: 'page',
          revision: '9',
          eventDeclarationRelease,
          scope: durableScopeCurrent,
          definitions: [durablePushStoredDefinition()],
          nextCursor: null,
        };
      },
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 500 },
    })).resolves.toMatchObject({
      kind: 'page', revision: '9',
      definitions: [expect.objectContaining({ observationTransport: expect.objectContaining({ kind: 'durablePush' }) })],
      nextCursor: null,
    });
    expect(owner.readPublicProjection()).toEqual({
      kind: 'available',
      revision: '9',
      definitions: [expect.not.objectContaining({
        webhookRoutingSourceInstanceId: expect.anything(),
      })],
    });
  });

  it('re-adopts the full durable snapshot when its endpoint target moves without a catalog revision', async () => {
    let endpointTargetsCaller = true;
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: { knownRevision?: string };
    }>) => {
      if (input.knownRevision === '9') {
        return {
          kind: 'unchanged' as const,
          revision: '9',
          eventDeclarationRelease,
          scope: endpointTargetsCaller ? durableScopeCurrent : durableScopeMoved,
        };
      }
      return {
        kind: 'page' as const,
        revision: '9',
        eventDeclarationRelease,
        scope: endpointTargetsCaller ? durableScopeCurrent : durableScopeMoved,
        definitions: endpointTargetsCaller ? [durablePushStoredDefinition(), durablePushStoredDefinition({
          automationId: 'automation-2', triggerId: AutomationTriggerIdSchema.parse('trigger-durable-2'),
          sourceSelectorId: secondSourceSelectorId,
        })] : [],
        nextCursor: null,
      };
    });
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'durablePush' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions,
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    const firstPage = await owner.listPublicProjection({
      accountId: 'account-1', input: { transport: { kind: 'durablePush' }, pageSize: 1 },
    });
    expect(firstPage).toMatchObject({ kind: 'page', nextCursor: expect.any(String) });
    if (firstPage.kind !== 'page' || firstPage.nextCursor === null) throw new Error('Expected monitoring cursor');
    endpointTargetsCaller = false;

    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 1, cursor: firstPage.nextCursor },
    })).resolves.toEqual({ kind: 'cursorStale', currentRevision: '9' });
    endpointTargetsCaller = true;
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    endpointTargetsCaller = false;
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 500, knownRevision: '9' },
    })).resolves.toEqual({ kind: 'page', revision: '9', definitions: [], nextCursor: null });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 500, knownRevision: '9' },
    })).resolves.toEqual({ kind: 'unchanged', revision: '9' });
    expect(owner.readPublicProjection()).toEqual({
      kind: 'available',
      revision: '9',
      definitions: [],
    });
    expect(readStoredDefinitions).toHaveBeenLastCalledWith(expect.objectContaining({
      caller: actionCaller,
      input: { transport: { kind: 'durablePush' }, pageSize: 500, knownRevision: '9' },
    }));
  });

  it('fails closed for a durable-push public cursor when its invocation target moves without a catalog revision', async () => {
    let endpointTargetsCaller = true;
    const readStoredDefinitions = vi.fn(async ({ input, webhookInvocationReference }: Readonly<{
      input: { knownRevision?: string };
      webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    }>) => {
      if (webhookInvocationReference !== undefined) {
        expect(webhookInvocationReference).toEqual(durableWebhookInvocationReference);
        if (!endpointTargetsCaller) {
          throw new Error('durable_push_endpoint_context_unavailable');
        }
      }
      const scope = endpointTargetsCaller ? durableScopeCurrent : durableScopeMoved;
      if (input.knownRevision === '9') {
        return { kind: 'unchanged' as const, revision: '9', eventDeclarationRelease, scope };
      }
      return {
        kind: 'page' as const,
        revision: '9',
        eventDeclarationRelease,
        scope,
        definitions: endpointTargetsCaller
          ? [
            durablePushStoredDefinition(),
            durablePushStoredDefinition({
              automationId: 'automation-2',
              triggerId: AutomationTriggerIdSchema.parse('trigger-durable-2'),
              sourceSelectorId: secondSourceSelectorId,
            }),
          ]
          : [],
        nextCursor: null,
      };
    });
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'durablePush' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions,
      resolveAccountEncryptionCurrentness: plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    const first = await owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 1 },
      webhookInvocationReference: durableWebhookInvocationReference,
    });
    expect(first).toMatchObject({
      kind: 'page',
      revision: '9',
      definitions: [expect.objectContaining({ automationId: 'automation-1' })],
      nextCursor: expect.any(String),
    });
    if (first.kind !== 'page' || typeof first.nextCursor !== 'string') {
      throw new Error('Expected a durable-push public cursor');
    }

    endpointTargetsCaller = false;

    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: {
        transport: { kind: 'durablePush' },
        pageSize: 1,
        cursor: first.nextCursor,
      },
      webhookInvocationReference: durableWebhookInvocationReference,
    })).resolves.toEqual({ kind: 'unavailable' });
  });

  it('drops retired encrypted stored definition fields and exposes one ordered sequence of complete transport-bounded requests', async () => {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret },
    });
    const definitions = Array.from({ length: 70 }, (_, index) => {
      const automationId = `automation-large-${index}`;
      return {
        ...storedDefinition(),
        automationId,
        triggerId: AutomationTriggerIdSchema.parse(`trigger-large-${index}`),
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
          mode: 'e2ee',
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
          randomBytes: (length) => new Uint8Array(length).fill(4),
          binding: {
            v: 1,
            automationId,
            triggerId: AutomationTriggerIdSchema.parse(`trigger-large-${index}`),
            triggerRevision,
            triggerKind: 'pluginEvent',
            eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
            sourceSelectorId,
          },
          definition: {
            v: 1,
            retired: true,
            sourceInstanceId: `repository-${index}`,
            sourceConfig: { repositoryId: index },
            displayLabel: `Repository ${index}`,
            filter: null,
            maximumObservationAgeMs: null,
          },
        }),
      };
    });
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '9'
        ? { kind: 'unchanged', revision: '9', eventDeclarationRelease }
        : {
          kind: 'page',
          revision: '9',
          eventDeclarationRelease,
          definitions,
          nextCursor: null,
        },
      resolveAccountEncryptionCurrentness: async () => ({
        mode: 'e2ee',
        version: 8,
        signingKeyFingerprint: 'aemk1_signing',
        contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            snapshot.contentPublicKeyFingerprint,
          ),
        updatedAt: 9,
        recipientEnvelopeReadiness: { status: 'available' },
      }),
      resolveAccountEncryptionMaterial: async () => snapshot,
    });
    const input = {
      eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
      occurrenceId: 'delivery-large-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: definitions.map((definition) => ({
        automationId: definition.automationId,
        triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision,
        sourceSelectorId: definition.sourceSelectorId,
      })),
    } as const;

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    const prepare = () => owner.prepareAdmission({
      accountId: 'account-1',
      caller: actionCaller,
      input,
      randomBytes: (length) => new Uint8Array(length),
    });
    const sequence = await prepare();
    if (sequence === null) throw new Error('encrypted admission sequence was unavailable');
    const first = await sequence.next();
    if (first.done) throw new Error('encrypted admission sequence ended before its first request');
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      snapshot.contentPublicKeyFingerprint,
    );
    const requests = [first.value];
    while (true) {
      const next = await sequence.next();
      if (next.done) break;
      requests.push(next.value);
    }

    expect(requests).toHaveLength(1);
    expect(requests.every((request) => !('input' in request))).toBe(true);
    expect(requests.map((request) => (
      'input' in request ? null : request.hostEvidence.accountCurrentness
    ))).toEqual([
      {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint,
      },
    ]);
    expect(requests.flatMap((request) => (
      'input' in request
        ? request.input.definitions
        : request.hostEvidence.definitions.map((definition) => ({
          automationId: definition.automationId,
          triggerId: definition.triggerId,
          triggerRevision: definition.triggerRevision,
          sourceSelectorId: definition.sourceSelectorId,
        }))
    ))).toEqual(input.definitions);
  });

  it('splits a multi-page adopted snapshot at the server transport ceiling without successor witnesses', async () => {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret },
    });
    // Every sealed definition carries the occurrence payload, so a maximal
    // payload plus a catalog spanning several source-list pages is the smallest
    // realistic snapshot whose single request body would exceed the transport
    // ceiling this host must never reach.
    const CURSOR_PREFIX = 'oversized-page-';
    const payload = {
      action: 'opened',
      blob: 'x'.repeat(
        MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES
          - JSON.stringify({ action: 'opened', blob: '' }).length,
      ),
    };
    const definitions = Array.from(
      { length: MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE * 3 },
      (_, index) => {
        const automationId = `automation-oversized-${index}`;
        const definitionTriggerId = AutomationTriggerIdSchema.parse(`trigger-oversized-${index}`);
        return {
          ...storedDefinition({ automationId, triggerId: definitionTriggerId }),
          storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'e2ee',
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
            randomBytes: (length) => new Uint8Array(length).fill(4),
            binding: {
              v: 1,
              automationId,
              triggerId: definitionTriggerId,
              triggerRevision,
              triggerKind: 'pluginEvent',
              eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
              sourceSelectorId,
            },
            definition: {
              v: 1,
              sourceInstanceId: `repository-${index}`,
              sourceConfig: { repositoryId: index },
              displayLabel: `Repository ${index}`,
              filter: null,
              maximumObservationAgeMs: null,
            },
          }),
        };
      },
    );
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      // The catalog is served exactly as the canonical page contract allows:
      // three progressing pages at the page maximum, one stable revision, and
      // distinct opaque cursors.
      readStoredDefinitions: async ({ input: readInput }) => {
        if (readInput.knownRevision === '9') {
          return { kind: 'unchanged', revision: '9', eventDeclarationRelease };
        }
        const pageIndex = readInput.cursor === undefined
          ? 0
          : Number.parseInt(readInput.cursor.slice(CURSOR_PREFIX.length), 10);
        const start = pageIndex * MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE;
        const pageDefinitions = definitions.slice(
          start,
          start + MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE,
        );
        return {
          kind: 'page',
          revision: '9',
          eventDeclarationRelease,
          definitions: pageDefinitions,
          nextCursor: start + pageDefinitions.length < definitions.length
            ? `${CURSOR_PREFIX}${pageIndex + 1}`
            : null,
        };
      },
      resolveAccountEncryptionCurrentness: async () => ({
        mode: 'e2ee',
        version: 8,
        signingKeyFingerprint: 'aemk1_signing',
        contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            snapshot.contentPublicKeyFingerprint,
          ),
        updatedAt: 9,
        recipientEnvelopeReadiness: { status: 'available' },
      }),
      resolveAccountEncryptionMaterial: async () => snapshot,
    });
    const input = {
      eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
      occurrenceId: 'delivery-oversized-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload,
      definitions: definitions.map((definition) => ({
        automationId: definition.automationId,
        triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision,
        sourceSelectorId: definition.sourceSelectorId,
      })),
    } as const;

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '9' });
    const sequence = await owner.prepareAdmission({
      accountId: 'account-1',
      caller: actionCaller,
      input,
      randomBytes: (length) => new Uint8Array(length),
    });
    if (sequence === null) throw new Error('encrypted admission sequence was unavailable');
    // Each request is summarized and released so the assertions never retain
    // the whole catalog's sealed evidence at once.
    const observed: Array<Readonly<{
      bodyBytes: number;
      firstDefinitionBytes: number;
      selectors: readonly unknown[];
    }>> = [];
    while (true) {
      const next = await sequence.next();
      if (next.done) break;
      const request = next.value;
      if ('input' in request) throw new Error('an E2EE snapshot must not yield a plain request');
      const definitionEvidence = request.hostEvidence.definitions;
      observed.push({
        bodyBytes: readServerHttpRequestBodyUtf8ByteLengthV1(request),
        firstDefinitionBytes: readServerHttpRequestBodyUtf8ByteLengthV1(definitionEvidence[0]),
        selectors: definitionEvidence.map((definition) => ({
          automationId: definition.automationId,
          triggerId: definition.triggerId,
          triggerRevision: definition.triggerRevision,
          sourceSelectorId: definition.sourceSelectorId,
        })),
      });
    }

    expect(observed.length).toBeGreaterThan(1);
    expect(observed.every((request) => (
      request.bodyBytes <= SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1
    ))).toBe(true);
    // The split lands on the transport boundary itself: the first position of
    // the following request could not have been carried by its predecessor.
    expect(observed[0]!.bodyBytes + observed[1]!.firstDefinitionBytes + 1)
      .toBeGreaterThan(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
    expect(observed.flatMap((request) => request.selectors)).toEqual(input.definitions);
  });

  it('opens one byte-20 encrypted definition through the exact current Account material', async () => {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret },
    });
    const plain = storedDefinition();
    const encrypted = {
      ...plain,
      storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'e2ee',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
        randomBytes: (length) => new Uint8Array(length).fill(4),
        binding: {
          v: 1,
          automationId: plain.automationId,
          triggerId: plain.triggerId,
          triggerRevision: plain.triggerRevision,
          triggerKind: 'pluginEvent',
          eventRef: plain.eventRef,
          sourceSelectorId: plain.sourceSelectorId,
        },
        definition: {
          v: 1,
          sourceInstanceId: 'repository-1',
          sourceConfig: { repositoryId: 42 },
          displayLabel: 'Repository 42',
          filter: null,
          maximumObservationAgeMs: null,
        },
      }),
    };
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials,
      caller,
      occurrenceId,
  sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '8'
        ? { kind: 'unchanged', revision: '8', eventDeclarationRelease }
        : {
          kind: 'page',
          revision: '8',
          eventDeclarationRelease,
          definitions: [encrypted],
          nextCursor: null,
        },
      resolveAccountEncryptionCurrentness: async () => ({
        mode: 'e2ee',
        version: 8,
        signingKeyFingerprint: 'aemk1_signing',
        contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            snapshot.contentPublicKeyFingerprint,
          ),
        updatedAt: 9,
        recipientEnvelopeReadiness: { status: 'available' },
      }),
      resolveAccountEncryptionMaterial: async () => snapshot,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '8' });
    const prepared = await owner.prepareAdmission({
      accountId: 'account-1',
      caller: actionCaller,
      input: {
        eventRef: plain.eventRef,
        occurrenceId: 'delivery-1',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: { action: 'opened' },
        definitions: [{
          automationId: plain.automationId,
          triggerId: plain.triggerId,
          triggerRevision: plain.triggerRevision,
          sourceSelectorId: plain.sourceSelectorId,
        }],
      },
      randomBytes: (length) => new Uint8Array(length),
    });
    await expect(collectPreparedAdmissionRequests(prepared)).resolves.toMatchObject([{
      hostEvidence: { t: 'encrypted', eventDeclarationRelease },
    }]);
  });
});

describe('adopted definition set Account-currentness cost', () => {
  it('prepares the same rotated Event occurrence after a root-only re-pair', async () => {
    const contentRoot = new Uint8Array(32).fill(8);
    const predecessor = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { ...credentials.encryption, contentRoot } });
    const definition = storedDefinition({
      encryptionMaterial: predecessor.material,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    });
    const currentness: AccountEncryptionCurrentnessResponse = {
      mode: 'e2ee', version: 8, signingKeyFingerprint: null, updatedAt: 8,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(predecessor.contentPublicKeyFingerprint),
      accountScopedWriteV2At: 8,
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)),
    };
    const prepare = async (material: typeof predecessor | ReturnType<typeof createRootOnlySnapshot>) => {
      const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials, caller, occurrenceId, sourceCustody, transport: { kind: 'checkpointedPull' },
        occurrenceSignal: new AbortController().signal, isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
        readStoredDefinitions: async () => ({ kind: 'page', revision: '7', eventDeclarationRelease,
          definitions: [definition], nextCursor: null }),
        resolveAccountEncryptionCurrentness: async () => currentness,
        resolveAccountEncryptionMaterial: async () => material,
      });
      await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
      const requests = await collectPreparedAdmissionRequests(await owner.prepareAdmission({
        caller: actionCaller, accountId: 'account-1', randomBytes: length => new Uint8Array(length),
        input: { eventRef: definition.eventRef, occurrenceId: 'rotation-delivery', occurredAt: 1, observationReceivedAt: 2,
          payload: { action: 'opened' }, definitions: [{ automationId: definition.automationId, triggerId,
            triggerRevision, sourceSelectorId }] },
      }));
      const hostEvidence = requests[0]?.hostEvidence;
      expect(hostEvidence?.t).toBe('encrypted');
      if (hostEvidence?.t !== 'encrypted') throw new Error('Expected encrypted Event admission');
      return hostEvidence.definitions[0];
    };
    const createRootOnlySnapshot = () => createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
    });
    const rePaired = await prepare(createRootOnlySnapshot());
    const retained = await prepare(predecessor);
    expect(rePaired).toMatchObject({
      occurrenceKey: retained?.occurrenceKey,
      occurrenceEvidenceEqualityTag: retained?.occurrenceEvidenceEqualityTag,
    });
    expect(rePaired).not.toHaveProperty('predecessorOccurrenceEvidenceEqualityTag');
    expect(retained).toHaveProperty('predecessorOccurrenceEvidenceEqualityTag', expect.any(String));
  });

  it('shares one currentness GET across encrypted admissions until the Home invalidates the witness', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const serverBaseUrl = 'https://encrypted-event-admission.test';
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret } });
    const definition = storedDefinition({ encryptionMaterial: material.material });
    const currentness = {
      mode: 'e2ee', version: 8, signingKeyFingerprint: 'aemk1_signing',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
      updatedAt: 8, recipientEnvelopeReadiness: { status: 'available' },
    } satisfies AccountEncryptionCurrentnessResponse;
    let currentnessGets = 0;
    transportMocks.get.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        currentnessGets += 1;
        return { status: 200, data: currentness };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId: 'account-1', token: credentials.token, serverBaseUrl });
    try {
      await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
        await holder.read();
        const owner = createAutomationEventAdoptedDefinitionSetHostV1({
          credentials, caller, occurrenceId, sourceCustody, transport: { kind: 'checkpointedPull' },
          occurrenceSignal: new AbortController().signal, isOccurrenceCurrent: () => true,
          revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
          readStoredDefinitions: async () => ({ kind: 'page', revision: '7', eventDeclarationRelease,
            definitions: [definition], nextCursor: null }),
        });
        await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
        const prepare = async (delivery: string) => await collectPreparedAdmissionRequests(await owner.prepareAdmission({
          caller: actionCaller, accountId: 'account-1', randomBytes: length => new Uint8Array(length),
          input: { eventRef: definition.eventRef, occurrenceId: delivery, occurredAt: 1, observationReceivedAt: 2,
            payload: { action: 'opened' }, definitions: [{ automationId: definition.automationId, triggerId,
              triggerRevision, sourceSelectorId }] },
        }));
        const runBatch = async (first: string, second: string) => {
          expect(await Promise.all([prepare(first), prepare(second)])).toMatchObject([
            [{ hostEvidence: { t: 'encrypted' } }], [{ hostEvidence: { t: 'encrypted' } }],
          ]);
        };
        await runBatch('delivery-1', 'delivery-2');
        expect(currentnessGets).toBe(1);
        await channel.push('account-1', null);
        await runBatch('delivery-3', 'delivery-4');
        expect(currentnessGets).toBe(2);
      });
    } finally { await holder.dispose(); await channel.close(); }
  });

  /**
   * The adopted catalog publishes atomically, so nothing is observable while it
   * is built. One Account crypto/currentness snapshot therefore covers the
   * whole attempt: the per-definition reads that made adoption O(N) remote
   * round trips buy no observable guarantee the boundary rechecks do not.
   */
  it('reads Account currentness a constant number of times per refresh attempt', async () => {
    const measure = async (definitionCount: number) => {
      let currentnessReads = 0;
      const definitions = Array.from({ length: definitionCount }, (_unused, index) => (
        storedDefinition({
          automationId: `automation-${index + 1}`,
          triggerId: AutomationTriggerIdSchema.parse(`trigger-cost-${index + 1}`),
        })
      ));
      const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials,
        caller,
        occurrenceId,
  sourceCustody,
        transport: { kind: 'checkpointedPull' },
        occurrenceSignal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        readStoredDefinitions: async (): Promise<AutomationEventStoredDefinitionsReadResultV1> => ({
          kind: 'page',
          revision: '7',
          eventDeclarationRelease,
          definitions,
          nextCursor: null,
        }),
        resolveAccountEncryptionCurrentness: async () => {
          currentnessReads += 1;
          return await plainCurrentness();
        },
        resolveAccountEncryptionMaterial: async () => null,
      });
      await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
      return currentnessReads;
    };

    const oneDefinition = await measure(1);
    const twentyDefinitions = await measure(20);
    expect(twentyDefinitions).toBe(oneDefinition);
    // One opening snapshot and one final admission, independent of pages.
    expect(oneDefinition).toBe(2);
  });

  it('reads fresh Account authority only at unchanged refresh and public disclosure boundaries', async () => {
    // This path exercises credential-aware HTTP admission for a Plain Account.
    const plainCredentials = { token: credentials.token, encryption: null };
    let currentness = await plainCurrentness();
    transportMocks.get.mockReset().mockImplementation(async () => ({ status: 200, data: currentness }));
    transportMocks.createPublisherHeader.mockResolvedValue('publisher-proof');
    let heldRead: (() => void) | undefined;
    let releaseRead: (() => void) | undefined;
    transportMocks.post.mockImplementation(async (_url, body: { input: { knownRevision?: string } }) => {
      if (body.input.knownRevision === '7') {
        if (heldRead) {
          heldRead();
          await new Promise<void>(resolve => { releaseRead = resolve; });
        }
        return { data: { kind: 'unchanged', revision: '7', eventDeclarationRelease } };
      }
      return { data: { kind: 'page', revision: '7', eventDeclarationRelease,
        definitions: [storedDefinition()], nextCursor: null } };
    });
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials: plainCredentials, caller, occurrenceId, sourceCustody,
      transport: { kind: 'checkpointedPull' }, occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
    });
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    transportMocks.get.mockClear();
    await expect(owner.refresh()).resolves.toEqual({ kind: 'unchanged', revision: '7' });
    expect(transportMocks.get).toHaveBeenCalledTimes(1);
    transportMocks.get.mockClear();
    await expect(owner.listPublicProjection({ accountId: 'account-1', input: {
      transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7',
    } })).resolves.toEqual({ kind: 'unchanged', revision: '7' });
    expect(transportMocks.get).toHaveBeenCalledTimes(2);

    const reading = new Promise<void>(resolve => { heldRead = resolve; });
    const pending = owner.listPublicProjection({ accountId: 'account-1', input: {
      transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7',
    } });
    await reading;
    // The stale adopted Plain snapshot must not authorize disclosure after a
    // Home mode change, even before its socket publication reaches the host.
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: credentials.encryption.secret } });
    currentness = { ...currentness, mode: 'e2ee', version: 8,
      signingKeyFingerprint: 'aemk1_signing', contentKeyFingerprint:
        convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
      updatedAt: 8, recipientEnvelopeReadiness: { status: 'available' } };
    releaseRead?.();
    await expect(pending).resolves.toEqual({ kind: 'unavailable' });

    const changedCurrentness = currentness;
    currentness = await plainCurrentness();
    let startedAuthority!: () => void;
    let releaseAuthority!: () => void;
    const authorityStarted = new Promise<void>(resolve => { startedAuthority = resolve; });
    const authorityResponse = new Promise<void>(resolve => { releaseAuthority = resolve; });
    transportMocks.get.mockClear().mockImplementation(async () => {
      startedAuthority();
      await authorityResponse;
      return { status: 200, data: currentness };
    });
    // An already adopted page does not refresh the stored definitions. Its
    // own final HTTP admission must still observe an unpublished mode change.
    const cachedPage = owner.listPublicProjection({ accountId: 'account-1', input: {
      transport: { kind: 'checkpointedPull' }, pageSize: 500,
    } });
    await authorityStarted;
    currentness = changedCurrentness;
    releaseAuthority();
    await expect(cachedPage).resolves.toEqual({ kind: 'unavailable' });
    expect(transportMocks.get).toHaveBeenCalledTimes(1);
  });

  it('admits two empty checkpointed sources with zero Home reads under a live Account observation', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const serverBaseUrl = 'https://empty-checkpointed-sources.test';
    const plainCredentials = { token: credentials.token, encryption: null };
    const currentness = await plainCurrentness();
    const readCurrentness = transportMocks.get.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
      throw new Error(`Unexpected GET ${url}`);
    });
    const storedReads = vi.fn(async (): Promise<AutomationEventStoredDefinitionsReadResultV1> =>
      ({ kind: 'page', revision: '7', eventDeclarationRelease, definitions: [], nextCursor: null }));
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId: 'account-1', token: credentials.token, serverBaseUrl });
    try {
      await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
        await holder.read();
        const signal = new AbortController().signal;
        const owner = createAutomationEventAdoptedDefinitionSetHostV1({
          credentials: plainCredentials, caller, occurrenceId, sourceCustody,
          transport: { kind: 'checkpointedPull' }, occurrenceSignal: signal,
          isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
          revalidateCallerOccurrence: async () => true,
          readStoredDefinitions: storedReads,
        });
        await expect(owner.reconcileCatalog()).resolves.toEqual({ kind: 'adopted', revision: '7' });
        storedReads.mockClear();
        readCurrentness.mockClear();
        const source = { eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
          sourceContractVersion: 1, sourceInstanceIds: ['all-databases', 'one-database'] };
        expect(owner.readCheckpointedSourceAutomation?.(source, signal)).toBe(false);
        const send = createAutomationEventActionExecutor({
          credentials: plainCredentials, resolveAccountId: async () => 'account-1',
          revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
          resolveAdoptedDefinitionSet: () => owner,
        });
        // Compose the SDK and CLI owners across the plugin host Action boundary.
        const execute = vi.fn(async (actionId: string, input: unknown) => {
          if (actionId !== 'automation.event.sources.list') throw new Error(`Unexpected Action ${actionId}`);
          return send({ actionId, input: AutomationEventSourcesListInputV1Schema.parse(input),
            signal, caller: { ...actionCaller, kind: 'plugin' } });
        });
        const context = { signal, services: { actions: { execute } } } as unknown as PluginInvocationContext;
        const observations = ['all-databases', 'one-database'].map(sourceInstanceId =>
          admitCheckpointedPluginEventObservationV1({
            eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
            sourceInstanceId, sourceContractVersion: 1, occurrenceId: 'observed-1',
            occurredAt: 1, observationReceivedAt: 1, observedDelta: 1, payload: {},
          }, context));
        await expect(Promise.all(observations)).resolves.toEqual([
          { kind: 'checkpointSafe' }, { kind: 'checkpointSafe' },
        ]);
        expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual([
          'automation.event.sources.list', 'automation.event.sources.list',
        ]);
        expect(storedReads).not.toHaveBeenCalled();
        expect(readCurrentness).not.toHaveBeenCalled();
        owner.invalidate();
        expect(owner.readCheckpointedSourceAutomation?.(source, signal)).toBeUndefined();
        expect(storedReads).not.toHaveBeenCalled();
        expect(readCurrentness).not.toHaveBeenCalled();
      });
    } finally { await holder.dispose(); await channel.close(); }
  });

  // P03 R3 / review F1: refreshes borrow the held observation, but event
  // admission seals or posts payloads and must observe a committed switch.
  it('refuses event admission after a plain-to-E2EE switch the held observation has not yet received', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const serverBaseUrl = 'https://f1-admission.test';
    const plainCredentials = { token: credentials.token, encryption: null };
    let currentness = await plainCurrentness();
    let currentnessReads = 0;
    transportMocks.get.mockReset().mockImplementation(async (url: string) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) { currentnessReads += 1; return { status: 200, data: currentness }; }
      throw new Error(`Unexpected GET ${url}`);
    });
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId: 'account-1', token: credentials.token, serverBaseUrl });
    try {
      await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
        await holder.read();
        const owner = createAutomationEventAdoptedDefinitionSetHostV1({
          credentials: plainCredentials, caller, occurrenceId, sourceCustody,
          transport: { kind: 'checkpointedPull' }, occurrenceSignal: new AbortController().signal,
          isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
          revalidateCallerOccurrence: async () => true,
          readStoredDefinitions: async () => ({ kind: 'page', revision: '7', eventDeclarationRelease,
            definitions: [storedDefinition()], nextCursor: null }),
        });
        const readsBeforeRefresh = currentnessReads;
        await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
        expect(currentnessReads - readsBeforeRefresh).toBe(0);
        const prepare = (delivery: string) => owner.prepareAdmission({
          caller: actionCaller,
          input: { eventRef: { pluginId: caller.pluginId, localId: 'repository-event' }, occurrenceId: delivery,
            occurredAt: 1, observationReceivedAt: 2, payload: { action: 'opened' },
            definitions: [{ automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId }] },
          accountId: 'account-1', randomBytes: length => new Uint8Array(length), signal: new AbortController().signal,
        });
        await channel.push('account-1', null);
        const readsBeforePlainAdmission = currentnessReads;
        await expect(collectPreparedAdmissionRequests(await prepare('delivery-plain'))).resolves.toMatchObject([
          { hostEvidence: { t: 'plain' } },
        ]);
        expect.soft(currentnessReads - readsBeforePlainAdmission).toBe(1);
        // Refill the socket witness while the Home is still Plain.
        await holder.read();
        // The Home commits plain→E2EE; its socket publication has not arrived.
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
          material: { type: 'legacy', secret: credentials.encryption.secret } });
        currentness = { ...currentness, mode: 'e2ee', version: 8, signingKeyFingerprint: 'aemk1_signing',
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
          updatedAt: 8, recipientEnvelopeReadiness: { status: 'available' } };
        const prepared = await prepare('delivery-after-switch');
        const sent = prepared === null ? [] : await collectPreparedAdmissionRequests(prepared);
        expect(sent).toEqual([]);
      });
    } finally { await holder.dispose(); await channel.close(); }
  });

  it('classifies HTTP 409 stored-definitions reads as AutomationEventStoredDefinitionsConflictError', async () => {
    transportMocks.createPublisherHeader.mockResolvedValue('publisher-proof');
    const axios409 = Object.assign(new Error('Request failed with status code 409'), {
      isAxiosError: true,
      response: { status: 409, data: { error: 'caller_materialization_not_current' } },
    });
    transportMocks.post.mockRejectedValueOnce(axios409);

    const transport = createAutomationEventStoredDefinitionsHttpTransportV1({
      credentials,
      revalidateCaller: async () => true,
    });

    await expect(transport.read({
      caller: actionCaller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    })).rejects.toSatisfy((error: unknown) => (
      error instanceof AutomationEventStoredDefinitionsConflictError
      && error.status === 409
      && error.code === 'caller_materialization_not_current'
    ));

    const axios409Fallback = Object.assign(new Error('Request failed with status code 409'), {
      isAxiosError: true,
      response: { status: 409, data: {} },
    });
    transportMocks.post.mockRejectedValueOnce(axios409Fallback);

    await expect(transport.read({
      caller: actionCaller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    })).rejects.toSatisfy((error: unknown) => (
      error instanceof AutomationEventStoredDefinitionsConflictError
      && error.status === 409
      && error.code === 'stored_definitions_conflict'
    ));
  });
});
