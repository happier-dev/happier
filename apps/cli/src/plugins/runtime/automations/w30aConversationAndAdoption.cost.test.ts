import { beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  type AccountEncryptionCurrentnessResponse,
  type AutomationEventSourceDefinitionV1,
} from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { GITHUB_BROKER_WATCHER_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

const spies = vi.hoisted(() => ({
  fetchChangesAccountId: vi.fn(),
  canonicalJsonCalls: 0,
}));

vi.mock('@/api/changes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/changes')>();
  return {
    ...actual,
    fetchChangesAccountId: spies.fetchChangesAccountId,
  };
});

vi.mock('@happier-dev/protocol/crypto/canonicalJson', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/crypto/canonicalJson')>();
  return {
    ...actual,
    createCanonicalJsonSigningInput: (value: unknown) => {
      spies.canonicalJsonCalls += 1;
      return actual.createCanonicalJsonSigningInput(value);
    },
  };
});

import { createAutomationConversationActionExecutor } from './automationConversationActionExecutor';
import { createAutomationEventWatcherBroker } from './automationEventWatcherBroker';
import { processClaimedPluginWebhookDeliveryV1 } from '../webhooks/webhookDeliveryWorker';
import type { AutomationEventAdoptedDefinitionSetV1 } from './automationEventAdoptedDefinitionSet';

function buildJwtForSub(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createE2eeDeps() {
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
    revalidateCallerMaterialization: async () => true,
    revalidateCallerOccurrence: async () => true,
    resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => ({
      mode: 'e2ee',
      version: 9,
      signingKeyFingerprint: 'aemk1_signing',
      contentKeyFingerprint,
      updatedAt: 1_700_000_000_000,
      recipientEnvelopeReadiness: { status: 'available' },
    }),
    resolveAccountEncryptionMaterial: async () => snapshot,
    randomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => index + 7),
  };
}

describe('W30-A CLI Conversation Admission, Watcher Broker & Webhook Delivery Cost Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spies.canonicalJsonCalls = 0;
  });

  it('resolves E2EE conversation accountId in 0 HTTP calls for JWT tokens and 1 cached call for opaque tokens', async () => {
    const execute = vi.fn(async () => ({ kind: 'admitted', runId: 'run-1', checkpointSafe: true }));
    const e2ee = createE2eeDeps();
    const baseInput = {
      automationId: 'automation-1',
      bindingId: 'binding-1',
      occurredAt: 1_700_000_000_000,
      sender: { id: 'sender-1' },
      text: 'Deploy status?',
      resultDelivery: { kind: 'none' as const },
    };
    const caller = {
      kind: 'plugin' as const,
      pluginId: 'happier.channels',
      contributionLocalId: 'ingress-v1',
      occurrenceId: 'occ-1',
      sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'gen-1', installSource: 'archive' as const },
      materialization: {
        pluginId: 'happier.channels',
        machineId: 'mach-1',
        materializationId: 'mat-1',
      },
    };

    // 1. Standard JWT token: 10 E2EE admissions -> 0 fetchChangesAccountId calls
    spies.fetchChangesAccountId.mockResolvedValue('account-jwt-42');
    const jwtExecutor = createAutomationConversationActionExecutor({
      credentials: { token: buildJwtForSub('account-jwt-42'), encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      transport: { execute },
      ...e2ee,
    });
    for (let i = 0; i < 10; i += 1) {
      const res = await jwtExecutor({
        actionId: 'automation.conversation.admit',
        input: { ...baseInput, occurrenceId: `slack:msg:${i}` },
        caller,
      });
      expect(res).toMatchObject({ kind: 'admitted', runId: 'run-1' });
    }
    expect(spies.fetchChangesAccountId).toHaveBeenCalledTimes(0);

    // 2. Opaque non-JWT token: transient failure retries, then 10 admissions share 1 lookup
    spies.fetchChangesAccountId
      .mockRejectedValueOnce(new Error('transient_network'))
      .mockResolvedValue('account-opaque-99');

    const opaqueExecutor = createAutomationConversationActionExecutor({
      credentials: { token: 'opaque_bearer_token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      transport: { execute },
      ...e2ee,
    });
    await expect(opaqueExecutor({
      actionId: 'automation.conversation.admit',
      input: { ...baseInput, occurrenceId: 'slack:msg:fail' },
      caller,
    })).rejects.toThrow('transient_network');

    for (let i = 0; i < 10; i += 1) {
      const res = await opaqueExecutor({
        actionId: 'automation.conversation.admit',
        input: { ...baseInput, occurrenceId: `slack:msg:ok:${i}` },
        caller,
      });
      expect(res).toMatchObject({ kind: 'admitted', runId: 'run-1' });
    }
    // 1 failed attempt + 1 cached success = 2 total (NOT 11!)
    expect(spies.fetchChangesAccountId).toHaveBeenCalledTimes(2);
  });

  it('computes watcherSourceKey canonical JSON once (not N+1 times) when binding N definitions sharing a GitHub source', () => {
    const broker = createAutomationEventWatcherBroker({
      openGrant: vi.fn(),
      execute: vi.fn(),
    } as never);
    const { service, backgroundServiceId } = GITHUB_BROKER_WATCHER_V1;
    const materialization = {
      pluginId: service.pluginId,
      machineId: 'mach-1',
      materializationId: 'mat-1',
    } as const;
    const teamSelection = {
      teamId: 'team-1',
      purpose: 'github.repository.read',
      selection: {
        source: 'team_resource' as const,
        resourceId: 'res-1',
        deliveryMode: 'brokered' as const,
      },
    };
    const sourceConfig = {
      credentialRef: {
        teamId: 'team-1',
        selection: teamSelection.selection,
      },
      repository: { owner: 'acme', name: 'happier', repositoryId: 'repo-42' },
    };

    const definitions: AutomationEventSourceDefinitionV1[] = Array.from({ length: 20 }, (_, idx) => {
      const triggerId = AutomationTriggerIdSchema.parse(`00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`);
      const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(`11111111-1111-4111-8111-${String(idx + 1).padStart(12, '0')}`);
      return {
        automationId: `automation-${idx}`,
        triggerId,
        triggerRevision: 1,
        eventRef: { pluginId: service.pluginId, localId: 'repository-event' },
        sourceInstanceId: 'github:acme/happier',
        sourceSelectorId,
        sourceContractVersion: 1,
        sourceConfig,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
        filter: null,
        maximumObservationAgeMs: null,
      };
    });

    const adopted = {
      readPublicProjection: () => ({ kind: 'available', revision: '1', definitions }),
    } as unknown as AutomationEventAdoptedDefinitionSetV1;

    spies.canonicalJsonCalls = 0;
    const adapter = broker.bind(
      {
        caller: {
          kind: 'plugin',
          pluginId: service.pluginId,
          occurrenceId: 'occ-broker-1',
          originSurface: 'background',
          contribution: { id: backgroundServiceId, qualifiedId: `${service.pluginId}/${backgroundServiceId}` },
          sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' },
          materialization,
        },
        selected: teamSelection as never,
        input: {
          definitions: definitions.map((d) => ({
            automationId: d.automationId,
            triggerId: d.triggerId,
            triggerRevision: d.triggerRevision,
            sourceSelectorId: d.sourceSelectorId,
            observationTransport: { kind: 'checkpointedPull' as const },
          })),
        },
      },
      new AbortController().signal,
      () => adopted,
    );

    expect(adapter).not.toBeNull();
    // 1 canonical key for the batch instead of N+1 = 21!
    expect(spies.canonicalJsonCalls).toBe(1);
  });

  it('decodes 20 E2EE webhook deliveries with 0 per-delivery TextDecoder allocations', async () => {
    const secret = new Uint8Array(32).fill(5);
    const credentials = {
      token: 'token_test',
      encryption: { type: 'legacy' as const, secret },
    };
    const accountContentSecretKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(accountContentSecretKey).publicKey;
    const deliveryContent = {
      v: 1,
      receivedAtMs: 1_700_000_000_000,
      contentType: 'application/json',
      headers: [{ name: 'x-github-event', value: 'push' }],
      rawBodyBytes: 2,
      rawBodyBase64: 'e30=',
      verified: {
        verifier: 'github_hmac_sha256_v1',
        providerDeliveryId: 'gh-del-1',
        eventType: 'push',
        credentialVersionId: 'cred-1',
      },
    };
    const sealed = sealBoxBundle({
      plaintext: new TextEncoder().encode(JSON.stringify(deliveryContent)),
      recipientPublicKey,
      randomBytes: (len) => new Uint8Array(len).fill(9),
    });
    const claim = {
      kind: 'delivery' as const,
      deliveryId: 'del-e2ee-1',
      target: {
        materialization: {
          pluginId: 'acme.github',
          machineId: 'mach-1',
          materializationId: 'mat-1',
        },
        machineInstallationId: 'inst-1',
      },
      pluginVersion: '1.0.0',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 1,
        webhookContribution: { pluginId: 'acme.github', localId: 'github-events' },
        handlerActionLocalId: 'handle-webhook',
        sourceInstanceId: 'source-1',
      },
      attempt: 1,
      replay: 0,
      receivedAtMs: 1_700_000_000_000,
      envelope: { t: 'encrypted' as const, c: encodeBase64(sealed, 'base64') },
      lease: {
        leaseId: 'lease-1',
        revision: 1,
        firstClaimAtMs: 1_700_000_000_000,
        expiresAtMs: Date.now() + 60_000,
        maxClaimUntilMs: Date.now() + 300_000,
      },
    };

    const OriginalTextDecoder = globalThis.TextDecoder;
    let textDecoderAllocs = 0;
    class CountingTextDecoder extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        textDecoderAllocs += 1;
      }
    }
    vi.stubGlobal('TextDecoder', CountingTextDecoder as unknown as typeof TextDecoder);

    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await processClaimedPluginWebhookDeliveryV1({
          claim,
          credentials,
          transport: {
            renew: async () => ({ kind: 'renewed', revision: 2, expiresAtMs: Date.now() + 60_000 }),
            complete: async () => ({ kind: 'settled', state: 'succeeded' }),
            fail: async () => ({ kind: 'settled', state: 'dead_letter' }),
          },
          execute: async (_actionId, input, options) => {
            await options?.beforeHandlerInvocation();
            expect(input.delivery.providerDeliveryId).toBe('gh-del-1');
            return { kind: 'settled', disposition: 'accepted' };
          },
        });
        expect(res).toEqual({ kind: 'settled', state: 'succeeded' });
      }
    } finally {
      vi.stubGlobal('TextDecoder', OriginalTextDecoder);
    }

    expect(textDecoderAllocs).toBe(0);
  });
});
