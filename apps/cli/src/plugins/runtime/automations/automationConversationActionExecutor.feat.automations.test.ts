import { beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 } from '@happier-dev/protocol/automations/automationApiV3';
import {
  PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
  AutomationConversationAdmitEncryptedHttpRequestV1Schema,
  AutomationConversationScopedTriggerEvidenceV1Schema,
  AutomationTriggerIdSchema,
  buildAutomationConversationOccurrenceEvidenceV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
  isAutomationTriggerEvidenceCiphertextV1,
  openAutomationConversationReplyContextStoredEnvelopeV1,
  admitAccountWritePolicy,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountEncryptionCurrentnessResponse,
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

import { createAutomationConversationActionExecutor } from './automationConversationActionExecutor';
import { runWithPluginWebhookInvocationReferenceV1 } from '../webhooks/pluginWebhookInvocationReference';

const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};

const input = {
  automationId: 'automation-1',
  bindingId: 'binding-1',
  occurrenceId: 'telegram:update:1',
  occurredAt: 1_700_000_000_000,
  sender: { id: 'sender-1' },
  text: 'Please summarize the latest change.',
  resultDelivery: {
    kind: 'finalResult',
    actionRef: {
      pluginId: 'happier.channels',
      localId: 'automation/result-deliver-v1',
    },
    opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
  },
} as const;
const callerMaterialization = {
  pluginId: 'happier.channels',
  machineId: 'machine-caller',
  materializationId: 'materialization-caller',
} as const;
const callerImmutableGenerationId = 'generation-caller';
const callerOccurrenceId = 'occurrence-caller';
const callerSourceCustody = {
  kind: 'managed' as const,
  immutableGenerationId: callerImmutableGenerationId,
  installSource: 'archive' as const,
};

const plainCurrentness: AccountEncryptionCurrentnessResponse = {
  mode: 'plain',
  version: 7,
  signingKeyFingerprint: null,
  contentKeyFingerprint: null,
  updatedAt: 1_700_000_000_000,
  recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
};

/**
 * The exact-reference revalidators the daemon supplies in production. The
 * durable admit arm reproves the stamped caller through them immediately
 * before transport; these fixtures model a caller that is still current.
 */
const currentCaller = {
  revalidateCallerMaterialization: async () => true,
  revalidateCallerOccurrence: async () => true,
} as const;

/** The Account-mode boundary every admit call now resolves before it produces a body. */
const plainAccount = {
  resolveAccountId: async () => 'account-1',
  resolveAccountEncryptionCurrentness: async () => plainCurrentness,
  resolveAccountEncryptionMaterial: async () => null,
} as const;

function e2eeAccountFixture() {
  const content = tweetnacl.box.keyPair();
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'dataKey', machineKey: content.secretKey },
    dataKeyPublicKey: content.publicKey,
  });
  const contentKeyFingerprint =
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      snapshot.contentPublicKeyFingerprint,
    );
  return {
    snapshot,
    contentKeyFingerprint,
    deps: {
      resolveAccountId: async () => 'account-1',
      resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => ({
        mode: 'e2ee',
        version: 9,
        signingKeyFingerprint: 'aemk1_signing',
        contentKeyFingerprint,
        updatedAt: 1_700_000_000_000,
        recipientEnvelopeReadiness: { status: 'available' },
      }),
      resolveAccountEncryptionMaterial: async () => snapshot,
      randomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => index + 5),
    },
  };
}

describe('createAutomationConversationActionExecutor', () => {
  beforeEach(() => {
    transportMocks.post.mockReset();
    transportMocks.createPublisherHeader.mockReset();
  });

  it.each(['claimed', 'retained'] as const)('signs %s webhook custody alongside sealed Conversation evidence', async (custody) => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({
      status: 200,
      data: { kind: 'admitted', runId: 'run-1', checkpointSafe: true },
    });
    const executor = createAutomationConversationActionExecutor({
      credentials, ...currentCaller, ...e2eeAccountFixture().deps,
    });
    const referenceWithoutLease = {
      v: 1 as const,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw', revision: 1,
        webhookContribution: { pluginId: 'happier.channel-telegram', localId: 'telegram-updates' },
        handlerActionLocalId: 'receive-webhook', sourceInstanceId: 'source-1',
      },
      target: {
        materialization: {
          pluginId: 'happier.channel-telegram',
          machineId: callerMaterialization.machineId,
          materializationId: 'materialization-telegram',
        },
        machineInstallationId: 'installation-1',
      },
    };
    const lease = { leaseId: 'lease-1', revision: 2 };
    const durableWebhook = {
      deliveryId: referenceWithoutLease.deliveryId,
      endpointId: referenceWithoutLease.endpoint.webhookEndpointId,
    };
    const admit = () => executor({
      actionId: 'automation.conversation.admit',
      input: { ...input, durableWebhook },
      caller: {
        kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization,
      },
    });
    const admission = custody === 'claimed'
      ? runWithPluginWebhookInvocationReferenceV1({
        referenceWithoutLease,
        readLease: () => lease,
        signal: new AbortController().signal,
      }, admit)
      : admit();
    await expect(admission).resolves.toMatchObject({ kind: 'admitted', runId: 'run-1' });
    const body = transportMocks.post.mock.calls[0]?.[1];
    expect(body).toMatchObject({ durableWebhook, hostEvidence: { t: 'encrypted' } });
    if (custody === 'claimed') {
      expect(body).toHaveProperty('webhookInvocationReference', { ...referenceWithoutLease, lease });
    } else {
      expect(body).not.toHaveProperty('webhookInvocationReference');
    }
    expect(body).not.toHaveProperty('input');
    expect(JSON.stringify(body)).not.toContain(input.text);
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST', path: '/v1/automations/conversation/admit', body,
    });
  });

  it.each(['plain', 'e2ee'] as const)('refuses scoped evidence for another binding before %s admission', async (mode) => {
    const execute = vi.fn(async () => ({ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...(mode === 'plain' ? plainAccount : e2eeAccountFixture().deps),
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: {
        ...input,
        sender: { principalId: '123' },
        resultDelivery: { kind: 'none' },
        hostEvidence: {
          bindingId: 'another-binding',
          sessionId: 'session-1',
          triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
          triggerRevision: 0,
          triggerKind: 'prComment',
          pullRequest: { repository: 'acme/widgets', number: 1 },
          observationActorPrincipalId: '123',
          actor: { principalId: '123', repositoryWriteAccess: true },
        },
      },
      caller: {
        kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization,
      },
    })).resolves.toEqual({ kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('refuses scoped permission evidence for a different or unattributed sender before %s admission', async (mode) => {
    const execute = vi.fn(async () => ({ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }));
    const executor = createAutomationConversationActionExecutor({ credentials, transport: { execute },
      ...currentCaller, ...(mode === 'plain' ? plainAccount : e2eeAccountFixture().deps) });
    for (const sender of [{ principalId: '456' }, input.sender]) {
      await expect(executor({ actionId: 'automation.conversation.admit',
        input: { ...input, sender, resultDelivery: { kind: 'none' }, hostEvidence: {
          bindingId: input.bindingId, sessionId: 'session-1', triggerId: AutomationTriggerIdSchema.parse('trigger-1'), triggerRevision: 0,
          triggerKind: 'prComment', pullRequest: { repository: 'acme/widgets', number: 1 },
          observationActorPrincipalId: '123', actor: { principalId: '123', repositoryWriteAccess: true },
        } },
        caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1',
          occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization },
      })).resolves.toEqual({ kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['prComment', 'ciFailed'] as const)('binds encrypted scoped %s permission evidence to the admitted occurrence', async (triggerKind) => {
    const eventActors = ['123', '456'].map((principalId, index) => ({ occurrenceId: index === 0 ? input.occurrenceId : 'github:comment:2',
      sender: { principalId }, observationActorPrincipalId: principalId, actor: { principalId, repositoryWriteAccess: true } }));
    const sender = { principalId: '123', label: 'Private author label' };
    const prUpdate = { v: 1, comments: ['First full comment', 'Second full comment'], log: 'Private CI failure details',
      events: eventActors.map((entry, index) => triggerKind === 'ciFailed' && index === 0
        ? { kind: 'check', author: { principalId: null, kind: 'process' } }
        : { kind: 'review', author: { principalId: entry.actor.principalId, kind: 'person' } }) };
    const account = e2eeAccountFixture();
    const scopedTrigger = AutomationConversationScopedTriggerEvidenceV1Schema.parse({ bindingId: input.bindingId, sessionId: 'session-1', triggerId: AutomationTriggerIdSchema.parse('trigger-1'), triggerRevision: 0, triggerKind,
      pullRequest: { repository: 'acme/widgets', number: 1 }, observationActorPrincipalId: '123',
      actor: { principalId: '123', repositoryWriteAccess: true }, eventActors });
    const execute = vi.fn(async (_actionId: string, _request: unknown) => ({ kind: 'admitted' as const,
      runId: 'run-1', checkpointSafe: true as const }));
    const executor = createAutomationConversationActionExecutor({ credentials, transport: { execute },
      ...currentCaller, ...account.deps });
    await executor({ actionId: 'automation.conversation.admit',
      input: { ...input, sender, resultDelivery: { kind: 'none' }, hostEvidence: scopedTrigger, prUpdate },
      caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization },
    });
    const request = AutomationConversationAdmitEncryptedHttpRequestV1Schema.parse(execute.mock.calls[0]?.[1]);
    const { pullRequest: privateSelection, ...correspondence } = scopedTrigger;
    expect(request.hostEvidence.scopedTrigger).toEqual(correspondence);
    expect(request.hostEvidence.scopedTrigger).not.toHaveProperty('pullRequest');
    expect(JSON.stringify(request)).not.toContain(privateSelection.repository);
    expect(JSON.stringify(request)).not.toContain(sender.label);
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({ accountMode: 'e2ee',
      bindingId: input.bindingId, occurrenceId: input.occurrenceId, occurredAt: input.occurredAt,
      caller: { pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1', machineId: callerMaterialization.machineId },
      sender, text: input.text, resultDelivery: { kind: 'none' }, hostEvidence: scopedTrigger, prUpdate });
    expect(request.hostEvidence.occurrenceEvidenceEqualityTag).toBe(deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      material: account.snapshot.material, accountId: 'account-1', automationId: input.automationId, evidence }));
    const opened = openAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence', material: account.snapshot.material,
      ciphertext: request.hostEvidence.triggerEvidenceEnvelope.c });
    expect(opened?.value).toMatchObject({ hostEvidence: scopedTrigger, input: { sender, prUpdate } });
    expect(JSON.stringify(request)).not.toContain('Private CI failure details');
    expect(JSON.stringify(request)).not.toContain(input.text);
  });

  it.each(['plain', 'e2ee'] as const)('refuses substituted composite-event senders before %s native admission', async (mode) => {
    const execute = vi.fn(async () => ({ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }));
    const executor = createAutomationConversationActionExecutor({ credentials, transport: { execute },
      ...currentCaller, ...(mode === 'plain' ? plainAccount : e2eeAccountFixture().deps) });
    const eventActors = ['123', '456'].map((principalId, index) => ({ occurrenceId: index === 0 ? input.occurrenceId : 'github:comment:2',
      sender: { principalId }, observationActorPrincipalId: principalId, actor: { principalId, repositoryWriteAccess: true } }));
    await expect(executor({ actionId: 'automation.conversation.admit', input: { ...input,
      sender: eventActors[0]!.sender, resultDelivery: { kind: 'none' },
      prUpdate: { events: eventActors.map(entry => ({ author: { principalId: entry.actor.principalId } })) },
      hostEvidence: { bindingId: input.bindingId, sessionId: 'session-1', triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
        triggerRevision: 0, triggerKind: 'prComment', pullRequest: { repository: 'acme/widgets', number: 1 },
        observationActorPrincipalId: '123', actor: eventActors[0]!.actor,
        eventActors: [eventActors[0]!, { ...eventActors[1]!, sender: { principalId: '123' } }],
      } }, caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization },
    })).resolves.toEqual({ kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps the private PR selector out of target verification wire', async () => {
    const account = e2eeAccountFixture();
    const correspondence = { sessionId: 'session-1', triggerId: AutomationTriggerIdSchema.parse('trigger-1'), triggerRevision: 0,
      triggerKind: 'prComment' as const };
    const execute = vi.fn(async (_actionId: string, _request: unknown) => ({ kind: 'verified' as const }));
    const executor = createAutomationConversationActionExecutor({ credentials, transport: { execute },
      ...currentCaller, ...account.deps });
    await executor({ actionId: 'automation.conversation.target.verify',
      input: { automationId: input.automationId, scopedTrigger: { ...correspondence,
        pullRequest: { repository: 'private-owner/private-repository', number: 17 } } },
      caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization },
    });
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ input: { scopedTrigger: correspondence } });
    const request = execute.mock.calls[0]?.[1];
    expect(JSON.stringify(request)).not.toContain('private-owner/private-repository');
  });

  it('signs and sends the bounded target list only to the exact selector endpoint', async () => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({
      status: 200,
      data: {
        items: [{
          automationId: 'automation-1',
          label: 'Conversation target',
          execution: { targetType: 'new_session', enabled: true },
        }],
        nextCursor: null,
      },
    });
    const listInput = { limit: 2, cursor: 'automation-0' } as const;
    const executor = createAutomationConversationActionExecutor({
      credentials,
      ...currentCaller,
    });

    await expect(executor({
      actionId: 'automation.conversation.targets.list',
      input: listInput,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      items: [{
        automationId: 'automation-1',
        label: 'Conversation target',
        execution: { targetType: 'new_session', enabled: true },
      }],
      nextCursor: null,
    });

    const body = {
      v: 1,
      caller: {
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      input: listInput,
    };
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/automations/conversation/targets/list',
      body,
    });
    expect(transportMocks.post).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/automations\/conversation\/targets\/list$/u),
      body,
      expect.objectContaining({
        headers: expect.objectContaining({
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'publisher-proof',
        }),
      }),
    );
  });

  it.each(['plain', 'e2ee'] as const)('opens private target labels for eligible IDs with one definition read in %s mode', async mode => {
    const e2ee = e2eeAccountFixture();
    const marker = AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1;
    const items = ['review', 'ship', 'missing'].map(automationId => ({
      automationId, label: marker, execution: { targetType: 'new_session', enabled: true },
    }));
    const definition = (id: string, name: string) => {
      const payload = { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, display: { name, description: null } };
      const workflow = mode === 'plain' ? { t: 'plain', v: payload } : { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          kind: 'automation_template_payload', material: e2ee.snapshot.material, payload, randomBytes: e2ee.deps.randomBytes }) };
      return {
        id, name: marker, description: null, targetType: 'newSession', enabled: true,
        existingSessionId: null, templateVersion: 1, workflowDefinitionId: null, scopeSessionId: null,
        lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow },
      };
    };
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post
      .mockResolvedValueOnce({ status: 200, data: { items, nextCursor: 'missing' } })
      .mockResolvedValueOnce({ status: 200, data: { automations: [
        definition('review', 'Review changes'), definition('ship', 'Ship the result'),
      ], nextCursor: null } });
    const executor = createAutomationConversationActionExecutor({ credentials, ...currentCaller, ...(mode === 'plain' ? plainAccount : e2ee.deps) });
    await expect(executor({ actionId: 'automation.conversation.targets.list', input: { limit: 3 },
      caller: { kind: 'plugin', pluginId: callerMaterialization.pluginId, contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId, sourceCustody: callerSourceCustody, materialization: callerMaterialization },
    })).resolves.toEqual({ nextCursor: 'missing', items: [
      { ...items[0], label: 'Review changes' }, { ...items[1], label: 'Ship the result' }, items[2],
    ] });
    expect(transportMocks.post).toHaveBeenNthCalledWith(2, expect.stringMatching(/\/v3\/automations\/query$/u),
      { automationIds: ['review', 'ship', 'missing'], details: true, limit: 3 }, expect.anything());
    expect(transportMocks.post).toHaveBeenCalledTimes(2);
  });

  it('honors cancellation before the target-list HTTP request', async () => {
    const controller = new AbortController();
    const cancellation = new Error('cancelled');
    controller.abort(cancellation);
    const executor = createAutomationConversationActionExecutor({
      credentials,
      ...currentCaller,
    });

    await expect(executor({
      actionId: 'automation.conversation.targets.list',
      input: {},
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      signal: controller.signal,
    })).rejects.toBe(cancellation);
    expect(transportMocks.createPublisherHeader).not.toHaveBeenCalled();
    expect(transportMocks.post).not.toHaveBeenCalled();
  });

  it('signs and sends target verification only to the exact verifier endpoint', async () => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.post.mockResolvedValueOnce({
      status: 200,
      data: { kind: 'verified' },
    });
    const verifyInput = {
      automationId: 'automation-1',
    } as const;
    const executor = createAutomationConversationActionExecutor({
      credentials,
      ...currentCaller,
    });

    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: verifyInput,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({ kind: 'verified' });

    const body = {
      v: 1,
      caller: {
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      input: verifyInput,
    };
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/automations/conversation/target/verify',
      body,
    });
    expect(transportMocks.post).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/automations\/conversation\/target\/verify$/u),
      body,
      expect.objectContaining({
        headers: expect.objectContaining({
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'publisher-proof',
        }),
      }),
    );
  });

  it('transports target verification through the strict route with the same stamped caller and cancellation', async () => {
    const controller = new AbortController();
    const verifyInput = {
      automationId: 'automation-1',
    } as const;
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
    });

    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: verifyInput,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      signal: controller.signal,
    })).resolves.toEqual({ kind: 'verified' });
    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        v: 1,
        caller: {
          pluginId: 'happier.channels',
          contributionLocalId: 'binding/create-v1',
          occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
          materialization: callerMaterialization,
        },
        input: verifyInput,
      },
      controller.signal,
    );
  });

  it('honors cancellation before the verifier HTTP request', async () => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    const controller = new AbortController();
    const cancellation = new Error('cancelled');
    controller.abort(cancellation);
    const executor = createAutomationConversationActionExecutor({
      credentials,
      ...currentCaller,
    });

    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: {
        automationId: 'automation-1',
      },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'binding/create-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      signal: controller.signal,
    })).rejects.toBe(cancellation);
    expect(transportMocks.createPublisherHeader).not.toHaveBeenCalled();
    expect(transportMocks.post).not.toHaveBeenCalled();
  });

  it('forwards the host-stamped ingress materialization and cancellation without accepting target authority in input', async () => {
    const controller = new AbortController();
    const execute = vi.fn(async () => ({
      kind: 'admitted' as const,
      runId: 'run-1',
      checkpointSafe: true as const,
    }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...plainAccount,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
      signal: controller.signal,
    })).resolves.toEqual({ kind: 'admitted', runId: 'run-1', checkpointSafe: true });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.admit',
      {
        v: 1,
        caller: {
          pluginId: 'happier.channels',
          contributionLocalId: 'provider/observation-ingest-v1',
          occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
          materialization: callerMaterialization,
        },
        input,
        replyHandoff: {
          actionRef: input.resultDelivery.actionRef,
          replyContextEnvelope: {
            t: 'plain',
            v: expect.objectContaining({
              v: 1,
              correspondence: {
                automationId: input.automationId,
                occurrenceKey: expect.any(String),
              },
              opaqueContext: input.resultDelivery.opaqueContext,
            }),
          },
        },
      },
      controller.signal,
    );
  });

  it('forwards a current host-stamped external plugin caller for generic conversation admission', async () => {
    const externalMaterialization = {
      ...callerMaterialization,
      pluginId: 'com.acme.other',
    } as const;
    const execute = vi.fn(async () => ({
      kind: 'admitted' as const,
      runId: 'run-1',
      checkpointSafe: true as const,
    }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...plainAccount,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'com.acme.other',
        contributionLocalId: 'observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: externalMaterialization,
      },
    })).resolves.toEqual({ kind: 'admitted', runId: 'run-1', checkpointSafe: true });

    expect(execute).toHaveBeenCalledWith('automation.conversation.admit', {
      v: 1,
      caller: {
        pluginId: 'com.acme.other',
        contributionLocalId: 'observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: externalMaterialization,
      },
      input,
      replyHandoff: {
        actionRef: input.resultDelivery.actionRef,
        replyContextEnvelope: {
          t: 'plain',
          v: expect.objectContaining({
            v: 1,
            correspondence: {
              automationId: input.automationId,
              occurrenceKey: expect.any(String),
            },
            opaqueContext: input.resultDelivery.opaqueContext,
          }),
        },
      },
    }, undefined);
  });

  it('fails closed before transport when the host-stamped caller materialization is absent', async () => {
    const execute = vi.fn();
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_materialization_unavailable',
      error: 'automation_conversation_caller_materialization_unavailable',
    });
  });

  it('rejects a caller the host never stamped as a plugin before transport', async () => {
    const execute = vi.fn();
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
    });

    // The canonical executor already refuses a non-plugin caller for these
    // plugin-only Actions, so any frame reaching here is missing the exact
    // host-stamped contribution this transport must publish.
    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: {
        automationId: 'automation-1',
      },
      caller: { kind: 'host' } as never,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_contribution_unavailable',
      error: 'automation_conversation_caller_contribution_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('drives the whole conversation flow for a third-party plugin that is not Channels', async () => {
    const thirdPartyMaterialization = {
      pluginId: 'acme.slack-bridge',
      machineId: 'machine-caller',
      materializationId: 'materialization-slack-1',
    } as const;
    const thirdPartyCaller = {
      kind: 'plugin',
      pluginId: 'acme.slack-bridge',
      contributionLocalId: 'slack/binding-v1',
      occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
      materialization: thirdPartyMaterialization,
    } as const;
    const stampedCaller = {
      pluginId: 'acme.slack-bridge',
      contributionLocalId: 'slack/binding-v1',
      occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
      materialization: thirdPartyMaterialization,
    } as const;
    const admitInput = {
      ...input,
      // The shared fixture's reply Action belongs to Channels, while a reply
      // must stay inside its admitting plugin. This path exercises admission
      // without result delivery; the third-party handoff suite covers replies.
      resultDelivery: { kind: 'none' },
    } as const;
    const execute = vi.fn(async (
      actionId: string,
      request: Readonly<{ caller: unknown }>,
    ) => {
      expect(request.caller).toEqual(stampedCaller);
      return actionId === 'automation.conversation.targets.list'
        ? {
          items: [{
            automationId: 'automation-1',
            label: 'Target',
            execution: { targetType: 'new_session' as const, enabled: true },
          }],
          nextCursor: null,
        }
        : actionId === 'automation.conversation.target.verify'
          ? { kind: 'verified' as const }
          : { kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const };
    });
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...plainAccount,
    });

    await expect(executor({
      actionId: 'automation.conversation.targets.list',
      input: { limit: 2 },
      caller: thirdPartyCaller,
    })).resolves.toEqual({
      items: [{
        automationId: 'automation-1',
        label: 'Target',
        execution: { targetType: 'new_session', enabled: true },
      }],
      nextCursor: null,
    });
    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: {
        automationId: 'automation-1',
      },
      caller: thirdPartyCaller,
    })).resolves.toEqual({ kind: 'verified' });
    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: admitInput,
      caller: thirdPartyCaller,
    })).resolves.toEqual({ kind: 'admitted', runId: 'run-1', checkpointSafe: true });

    expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual([
      'automation.conversation.targets.list',
      'automation.conversation.target.verify',
      'automation.conversation.admit',
    ]);
  });

  it('seals Conversation evidence for an E2EE Account so no plaintext reaches the wire', async () => {
    const account = e2eeAccountFixture();
    const execute = vi.fn(async (_actionId: string, _request: unknown) => ({
      kind: 'admitted' as const,
      runId: 'run-1',
      checkpointSafe: true as const,
    }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...account.deps,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: { ...input, resultDelivery: { kind: 'none' } },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({ kind: 'admitted', runId: 'run-1', checkpointSafe: true });

    expect(execute).toHaveBeenCalledTimes(1);
    const call = execute.mock.calls[0]!;
    expect(call[0]).toBe('automation.conversation.admit');
    const request = call[1];
    // The encrypted arm is structurally incapable of carrying plugin input.
    expect(request).not.toHaveProperty('input');
    expect(JSON.stringify(request)).not.toContain(input.text);
    expect(JSON.stringify(request)).not.toContain('sender-1');
    expect(JSON.stringify(request)).not.toContain(input.bindingId);

    const hostEvidence = (request as { hostEvidence: unknown }).hostEvidence as {
      t: string;
      accountCurrentness: unknown;
      automationId: string;
      occurrenceKey: string;
      occurredAt: number;
      triggerEvidenceEnvelope: { t: string; c: string };
      executionTriggerEvidenceEnvelope: { t: string; c: string };
      occurrenceEvidenceEqualityTag: string;
    };
    expect(hostEvidence.t).toBe('encrypted');
    expect(hostEvidence.accountCurrentness).toEqual({
      mode: 'e2ee',
      version: 9,
      contentKeyFingerprint: account.contentKeyFingerprint,
    });
    expect(hostEvidence.automationId).toBe(input.automationId);
    expect(hostEvidence.occurredAt).toBe(input.occurredAt);
    expect(hostEvidence).not.toHaveProperty('triggerId');
    const conversationEvidence = buildAutomationConversationOccurrenceEvidenceV1({
      accountMode: 'e2ee',
      bindingId: input.bindingId,
      occurrenceId: input.occurrenceId,
      occurredAt: input.occurredAt,
      caller: {
        pluginId: callerMaterialization.pluginId,
        contributionLocalId: 'provider/observation-ingest-v1',
        machineId: callerMaterialization.machineId,
      },
      sender: input.sender,
      text: input.text,
      resultDelivery: { kind: 'none' },
    });
    expect(hostEvidence.occurrenceEvidenceEqualityTag).toBe(
      deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
        material: account.snapshot.material,
        accountId: 'account-1',
        automationId: input.automationId,
        evidence: conversationEvidence,
      }),
    );
    expect(isAutomationTriggerEvidenceCiphertextV1(hostEvidence.triggerEvidenceEnvelope.c)).toBe(true);
    expect(
      isAutomationTriggerEvidenceCiphertextV1(hostEvidence.executionTriggerEvidenceEnvelope.c),
    ).toBe(true);

    // The Account key — and only the Account key — recovers the admitted message.
    const opened = openAccountScopedBlobCiphertext({
      kind: 'automation_trigger_evidence',
      material: account.snapshot.material,
      ciphertext: hostEvidence.triggerEvidenceEnvelope.c,
    });
    expect(opened?.value).toMatchObject({
      kind: 'conversation',
      bindingId: input.bindingId,
      occurrenceId: input.occurrenceId,
      input: { sender: input.sender, text: input.text },
    });
    const openedRunEvidence = openAccountScopedBlobCiphertext({
      kind: 'automation_trigger_evidence',
      material: account.snapshot.material,
      ciphertext: hostEvidence.executionTriggerEvidenceEnvelope.c,
    });
    expect(openedRunEvidence?.value).toMatchObject({
      kind: 'conversation',
      input: { sender: input.sender, text: input.text },
      observationReceivedAt: expect.any(Number),
    });
  });

  it('seals an E2EE finalResult handoff before admission without leaking its reply context', async () => {
    const account = e2eeAccountFixture();
    const execute = vi.fn(async (_actionId: string, _request: unknown) => ({
      kind: 'admitted' as const,
      runId: 'run-1',
      checkpointSafe: true as const,
    }));
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      ...account.deps,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({ kind: 'admitted', runId: 'run-1', checkpointSafe: true });
    expect(execute).toHaveBeenCalledOnce();

    const request = execute.mock.calls[0]![1] as {
      hostEvidence: {
        occurrenceKey: string;
        replyHandoff?: {
          actionRef: unknown;
          replyContextEnvelope: unknown;
        };
      };
    };
    expect(request).not.toHaveProperty('input');
    expect(JSON.stringify(request)).not.toContain(input.resultDelivery.opaqueContext.conversationId);
    const replyHandoff = request.hostEvidence.replyHandoff;
    expect(replyHandoff?.actionRef).toEqual(input.resultDelivery.actionRef);
    if (!replyHandoff) throw new Error('Expected a sealed E2EE reply handoff');
    expect(openAutomationConversationReplyContextStoredEnvelopeV1({
      mode: 'e2ee',
      material: account.snapshot.material,
      envelope: replyHandoff.replyContextEnvelope,
    })).toEqual({
      kind: 'available',
      correspondence: {
        automationId: input.automationId,
        occurrenceKey: request.hostEvidence.occurrenceKey,
      },
      opaqueContext: input.resultDelivery.opaqueContext,
    });
  });

  it('refuses a plain admission whose caller materialization retires while Account work is in flight', async () => {
    const execute = vi.fn();
    let callerCurrent = true;
    const revalidateCallerMaterialization = vi.fn(async () => callerCurrent);
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
      revalidateCallerOccurrence: async () => true,
      resolveAccountId: plainAccount.resolveAccountId,
      // A reload retires the stamped caller while this host is still resolving
      // Account currentness for the admission it is about to send.
      resolveAccountEncryptionCurrentness: async () => {
        callerCurrent = false;
        return plainCurrentness;
      },
      resolveAccountEncryptionMaterial: plainAccount.resolveAccountEncryptionMaterial,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: { ...input, resultDelivery: { kind: 'none' } },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_materialization_unavailable',
      error: 'automation_conversation_caller_materialization_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(revalidateCallerMaterialization).toHaveBeenCalledWith(callerMaterialization);
  });

  it('refuses an E2EE admission whose caller occurrence retires while evidence is sealed', async () => {
    const account = e2eeAccountFixture();
    const execute = vi.fn();
    let generationCurrent = true;
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => generationCurrent,
      ...account.deps,
      // Account identity resolution precedes evidence construction and sealing;
      // the admitted generation is replaced while that work is in flight.
      resolveAccountId: async () => {
        generationCurrent = false;
        return 'account-1';
      },
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: { ...input, resultDelivery: { kind: 'none' } },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_occurrence_unavailable',
      error: 'automation_conversation_caller_occurrence_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects target list and verify when the exact caller materialization is stale before HTTP', async () => {
    const revalidateCallerMaterialization = vi.fn(async () => false);
    const executor = createAutomationConversationActionExecutor({
      credentials,
      revalidateCallerMaterialization,
      revalidateCallerOccurrence: async () => true,
    });
    const caller = {
      kind: 'plugin',
      pluginId: 'happier.channels',
      contributionLocalId: 'provider/observation-ingest-v1',
      occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
      materialization: callerMaterialization,
    } as const;

    await expect(executor({
      actionId: 'automation.conversation.targets.list',
      input: { limit: 2 },
      caller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_materialization_unavailable',
      error: 'automation_conversation_caller_materialization_unavailable',
    });
    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: { automationId: 'automation-1' },
      caller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_materialization_unavailable',
      error: 'automation_conversation_caller_materialization_unavailable',
    });

    expect(revalidateCallerMaterialization).toHaveBeenCalledTimes(2);
    expect(transportMocks.createPublisherHeader).not.toHaveBeenCalled();
    expect(transportMocks.post).not.toHaveBeenCalled();
  });

  it('rejects target list and verify when the exact caller occurrence is stale before HTTP', async () => {
    const revalidateCallerOccurrence = vi.fn(async () => false);
    const executor = createAutomationConversationActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence,
    });
    const caller = {
      kind: 'plugin',
      pluginId: 'happier.channels',
      contributionLocalId: 'provider/observation-ingest-v1',
      occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
      materialization: callerMaterialization,
    } as const;

    await expect(executor({
      actionId: 'automation.conversation.targets.list',
      input: { limit: 2 },
      caller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_occurrence_unavailable',
      error: 'automation_conversation_caller_occurrence_unavailable',
    });
    await expect(executor({
      actionId: 'automation.conversation.target.verify',
      input: { automationId: 'automation-1' },
      caller,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_caller_occurrence_unavailable',
      error: 'automation_conversation_caller_occurrence_unavailable',
    });

    expect(revalidateCallerOccurrence).toHaveBeenCalledTimes(2);
    expect(transportMocks.createPublisherHeader).not.toHaveBeenCalled();
    expect(transportMocks.post).not.toHaveBeenCalled();
  });

  it('fails closed when Account currentness cannot be established for an admission', async () => {
    const execute = vi.fn();
    const executor = createAutomationConversationActionExecutor({
      credentials,
      transport: { execute },
      ...currentCaller,
      resolveAccountId: async () => 'account-1',
      resolveAccountEncryptionCurrentness: async () => {
        throw new Error('currentness unavailable');
      },
      resolveAccountEncryptionMaterial: async () => null,
    });

    await expect(executor({
      actionId: 'automation.conversation.admit',
      input: { ...input, resultDelivery: { kind: 'none' } },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'provider/observation-ingest-v1',
        occurrenceId: callerOccurrenceId,
        sourceCustody: callerSourceCustody,
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_conversation_account_encryption_unavailable',
      error: 'automation_conversation_account_encryption_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
