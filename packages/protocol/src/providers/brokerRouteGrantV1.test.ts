import { describe, expect, it } from 'vitest';
import { answerReader } from '../json/storedReadSchema.js';
import {
  ProviderBrokerRouteGrantPayloadV1Schema,
  ProviderBrokerModelRouteGrantPayloadV1Schema,
  SignedProviderBrokerRouteGrantV1Schema,
  IrohProviderBrokerHandshakeV1Schema,
  ProviderBrokerOpenRequestV1Schema,
  ProviderBrokerOpenResponseV1Schema,
  ProviderBrokerRequestFactsV1Schema,
  ProviderBrokerRequestAdmissionV1Schema,
  ProviderBrokerRequestAdmissionResponseV1Schema,
  ProviderBrokerModelCatalogAuthorizationV1Schema,
  ProviderBrokerModelCatalogAuthorizationResponseV1Schema,
  encodeProviderBrokerAuthorityV1,
  decodeProviderBrokerAuthorityV1,
  PROVIDER_BROKER_AUTHORITY_MAX_ENCODED_BYTES,
  ProviderBrokerAccountOpenRequestV2Schema,
} from './brokerRouteGrantV1.js';
import {
  TeamCredentialResourceCreateInputV1Schema,
  TeamCredentialSourceBindingV1Schema,
} from '../teams/credentials/resourceV1.js';

const payload = {
  v: 1, grantId: 'grant', aud: 'happier-provider-broker-route-v1', issuedAt: 100, expiresAt: 200,
  teamId: 'team', resourceId: 'resource',
  sourceRevision: 'source-revision-3',
  brokerPlacementFingerprint: 'c'.repeat(64),
  initiatorTokenEpoch: 0,
  initiator: { accountId: 'requester', machineId: 'worker', endpointId: 'a'.repeat(64) },
  target: { custodianAccountId: 'custodian', machineId: 'broker', endpointId: 'b'.repeat(64) },
  consumer: { kind: 'session', sessionId: 'session' },
  application: {
    agentTargetKey: 'codex',
    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
    endpointTemplateId: 'openai-responses',
    protocol: 'openai-responses',
  },
};
const authority = { payload, signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url: 'A'.repeat(4412) } };

describe('Provider broker authority V1', () => {
  it('retains sanitized source failure facts through both broker open and finite Action refusals', async () => {
    const { ProviderBrokerActionExecuteResponseV3Schema } = await import('./brokerRouteGrantV1.js');
    const failureCause = { phase: 'providers.source_open', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503 };
    const refusal = { ok: false, reasonCode: 'broker_unavailable', failureCause };
    for (const schema of [ProviderBrokerOpenResponseV1Schema, ProviderBrokerActionExecuteResponseV3Schema]) {
      expect(schema.parse(JSON.parse(JSON.stringify(refusal)))).toEqual(refusal);
      expect(answerReader(schema).parse({ ...refusal, failureCause: { ...failureCause, message: 'PRIVATE_SOURCE_OUTPUT' } })).toEqual(refusal);
    }
    expect(ProviderBrokerOpenResponseV1Schema.safeParse({
      ...refusal, failureCause: { ...failureCause, message: 'PRIVATE_SOURCE_OUTPUT' },
    }).success).toBe(false);
  });

  it('preserves closed source-open reasons while accepting refusals without diagnostic fields', () => {
    const legacy = { ok: false, reasonCode: 'resource_unavailable' };
    expect(ProviderBrokerOpenResponseV1Schema.parse(legacy)).toEqual(legacy);
    const failure = { ...legacy, sourceOpenFailureReason: 'managed_custody_unavailable' };
    expect(ProviderBrokerOpenResponseV1Schema.parse(failure)).toEqual(failure);
    expect(ProviderBrokerOpenResponseV1Schema.safeParse({
      ...legacy, sourceOpenFailureReason: 'private upstream exception',
    }).success).toBe(false);
  });

  it('carries finite Action identity through the canonical consumer and admitted-operation response', async () => {
    const { ProviderBrokerConsumerV1Schema } = await import('./brokerRouteGrantV1.js');
    const operation = { kind: 'action_operation', operationId: 'request-1', actionId: 'example.cloud/actions/options', pluginVersion: '1.0.0',
      purpose: { consumer: { pluginId: 'example.cloud', localId: 'options' }, purpose: 'cloud-api' } };
    expect(ProviderBrokerConsumerV1Schema.safeParse(operation).success).toBe(true);
    expect(ProviderBrokerRequestAdmissionResponseV1Schema.parse({ ok: true, resourceId: 'resource',
      brokerMachineId: 'broker', source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: {
        service: { pluginId: 'example.cloud', localId: 'cloud' }, accountId: 'owner-account' } },
        credentialIncarnation: 'source-1' }, operation, usageEventId: null, quotaVisible: false })).toMatchObject({
      operation, quotaVisible: false,
    });
  });

  it('carries same-Machine Team authority through encoding and the exact carrier handshake', () => {
    const localAuthority = { ...authority, payload: { ...payload,
      target: { ...payload.target, machineId: payload.initiator.machineId, endpointId: payload.initiator.endpointId },
    } };
    const admitted = SignedProviderBrokerRouteGrantV1Schema.parse(localAuthority);
    expect(decodeProviderBrokerAuthorityV1(encodeProviderBrokerAuthorityV1(admitted))).toEqual(admitted);
    expect(IrohProviderBrokerHandshakeV1Schema.parse({ v: 1, kind: 'provider_broker', authority: admitted }))
      .toMatchObject({ authority: admitted });
  });

  it('refuses a personal hub open directed back to the initiating Machine', () => {
    expect(ProviderBrokerAccountOpenRequestV2Schema.safeParse({
      v: 2, source: { kind: 'account_connection', connectionId: 'personal-connection',
        expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
        expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' },
      initiatorMachineId: 'worker', targetMachineId: 'worker', consumer: payload.consumer, application: payload.application,
    }).success).toBe(false);
  });
  it('carries the complete target descriptor bound to the signed endpoint identity', () => {
    const endpoint = {
      endpointId: payload.target.endpointId,
      directAddresses: ['10.0.0.2:7777'],
      relayUrls: ['https://target-relay.example.test/'],
    };
    const response = {
      ok: true,
      authority,
      target: {
        custodianAccountId: payload.target.custodianAccountId,
        brokerMachineId: payload.target.machineId,
        endpointId: payload.target.endpointId,
        endpointRevision: 7,
        endpoint,
      },
    };
    expect(ProviderBrokerOpenResponseV1Schema.parse(response)).toEqual(response);
    expect(ProviderBrokerOpenResponseV1Schema.safeParse({
      ...response,
      target: { ...response.target, endpoint: { ...endpoint, endpointId: 'd'.repeat(64) } },
    }).success).toBe(false);
  });

  it('initializes the broker and Team credential resource schema graph', () => {
    expect(ProviderBrokerRequestAdmissionResponseV1Schema).toBeDefined();
    expect(TeamCredentialResourceCreateInputV1Schema).toBeDefined();
    expect(TeamCredentialSourceBindingV1Schema).toBeDefined();
  });

  it('round-trips the exact strict authority for Session and Run consumers', () => {
    for (const consumer of [payload.consumer, { kind: 'execution_run', executionRunId: 'run' }]) {
      const grant = SignedProviderBrokerRouteGrantV1Schema.parse({
        ...authority,
        payload: {
          ...payload,
          consumer,
          ...(consumer.kind === 'execution_run' ? { executionRunOccurrenceId: 'occurrence' } : {}),
        },
      });
      expect(decodeProviderBrokerAuthorityV1(encodeProviderBrokerAuthorityV1(grant))).toEqual(grant);
      expect(IrohProviderBrokerHandshakeV1Schema.parse({ v: 1, kind: 'provider_broker', authority: grant }).authority).toEqual(grant);
    }
  });

  it('signs no model id: the model is a current request fact (L10/04:270)', () => {
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse(payload).success).toBe(true);
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse({ ...payload, modelId: 'gpt-5' }).success).toBe(false);
  });

  it('uses the canonical Provider model-id contract in signed pool, open, and request facts', () => {
    const open = {
      v: 1,
      resourceId: 'resource', expectedResourceRevision: 3,
      modelId: 'Vendor/模型', sourceRevision: 'source-revision-3', initiatorMachineId: 'worker',
      consumer: { kind: 'session' as const, sessionId: 'session' }, application: payload.application,
    };
    const requestFacts = {
      generation: true,
      routeKind: 'openai_responses' as const,
      modelId: 'Vendor/模型',
      reasoningEffort: null,
    };
    expect(ProviderBrokerModelRouteGrantPayloadV1Schema.parse({
      ...payload,
      poolRequest: { resourceId: 'resource', usageEventId: 'usage', modelId: 'Vendor/模型', turnId: null },
    }).poolRequest?.modelId).toBe('Vendor/模型');
    expect(ProviderBrokerOpenRequestV1Schema.parse(open).modelId).toBe('Vendor/模型');
    expect(ProviderBrokerRequestFactsV1Schema.parse(requestFacts).modelId).toBe('Vendor/模型');

    for (const malformed of ['Vendor/Model With Space\r\n', 'Model\u0085Id']) {
      expect(ProviderBrokerModelRouteGrantPayloadV1Schema.safeParse({
        ...payload,
        poolRequest: { resourceId: 'resource', usageEventId: 'usage', modelId: malformed, turnId: null },
      }).success).toBe(false);
      expect(ProviderBrokerOpenRequestV1Schema.safeParse({ ...open, modelId: malformed }).success).toBe(false);
      expect(ProviderBrokerRequestFactsV1Schema.safeParse({ ...requestFacts, modelId: malformed }).success).toBe(false);
    }
  });

  it('requires the opaque original placement without disclosing Pool identity', () => {
    const { brokerPlacementFingerprint, ...missingPlacement } = payload;
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse(missingPlacement).success).toBe(false);
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse({ ...payload, brokerPlacementFingerprint: 'pool-id' }).success).toBe(false);
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse({ ...payload, brokerPoolId: 'pool-id' }).success).toBe(false);
    expect(ProviderBrokerModelRouteGrantPayloadV1Schema.parse(payload).brokerPlacementFingerprint).toBe(brokerPlacementFingerprint);
  });

  it('requires an exact occurrence on signed Run authority while open resolves it daemon-side', () => {
    expect(ProviderBrokerOpenRequestV1Schema.safeParse({
      v: 1,
      resourceId: 'resource', expectedResourceRevision: 3,
      modelId: 'gpt-5', sourceRevision: 'source-revision-3', initiatorMachineId: 'worker',
      consumer: { kind: 'execution_run', executionRunId: 'run' },
      application: payload.application,
    }).success).toBe(true);
    expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse({
      ...payload,
      consumer: { kind: 'execution_run', executionRunId: 'run' },
    }).success).toBe(false);
  });

  it('keeps broker open and per-request admission inputs recursively closed', () => {
    expect(ProviderBrokerOpenRequestV1Schema.parse({
      v: 1,
      resourceId: 'resource',
      expectedResourceRevision: 3,
      modelId: 'gpt-5',
      sourceRevision: 'source-revision-3',
      initiatorMachineId: 'worker',
      consumer: { kind: 'session', sessionId: 'session' },
      application: payload.application,
      refreshAuthority: authority,
    })).toEqual({
      v: 1,
      resourceId: 'resource',
      expectedResourceRevision: 3,
      modelId: 'gpt-5',
      sourceRevision: 'source-revision-3',
      initiatorMachineId: 'worker',
      consumer: { kind: 'session', sessionId: 'session' },
      application: payload.application,
      refreshAuthority: authority,
    });
    expect(ProviderBrokerOpenRequestV1Schema.safeParse({
      v: 1,
      resourceId: 'resource',
      initiatorMachineId: 'worker',
      consumer: { kind: 'session', sessionId: 'session' },
      accountId: 'forged',
    }).success).toBe(false);
    expect(ProviderBrokerOpenRequestV1Schema.safeParse({
      v: 1,
      resourceId: 'resource',
      expectedResourceRevision: 3,
      modelId: 'gpt-5',
      sourceRevision: 'source-revision-3',
      initiatorMachineId: 'worker',
      consumer: { kind: 'session', sessionId: 'session' },
      application: payload.application,
      brokerMachineId: 'caller-chosen-machine',
    }).success).toBe(false);

    const admission = {
      v: 1,
      authority,
      expectedResourceRevision: 3,
      sourceMemberKey: 'opaque-source-member-key',
      requestId: 'request-1',
      requestFacts: {
        generation: true,
        routeKind: 'openai_chat_completions',
        modelId: 'gpt-5',
        reasoningEffort: null,
      },
    } as const;
    expect(ProviderBrokerRequestAdmissionV1Schema.parse(admission)).toEqual(admission);
    expect(ProviderBrokerRequestAdmissionV1Schema.safeParse({
      ...admission,
      expectedResourceRevision: 0,
    }).success).toBe(true);
    expect(ProviderBrokerRequestAdmissionV1Schema.safeParse({
      ...admission,
      expectedResourceRevision: -1,
    }).success).toBe(false);
    expect(ProviderBrokerRequestAdmissionV1Schema.safeParse({
      ...admission,
      requestFacts: { ...admission.requestFacts, prompt: 'must never cross Home admission' },
    }).success).toBe(false);

    const metadataAuthorization = {
      v: 1,
      authority,
      expectedResourceRevision: 3,
    } as const;
    expect(ProviderBrokerModelCatalogAuthorizationV1Schema.parse(metadataAuthorization)).toEqual(metadataAuthorization);
    expect(ProviderBrokerModelCatalogAuthorizationV1Schema.safeParse({
      ...metadataAuthorization,
      expectedResourceRevision: 0,
    }).success).toBe(true);
    expect(ProviderBrokerModelCatalogAuthorizationV1Schema.safeParse({
      ...metadataAuthorization,
      requestFacts: admission.requestFacts,
    }).success).toBe(false);
    expect(ProviderBrokerModelCatalogAuthorizationResponseV1Schema.parse({ ok: true })).toEqual({ ok: true });
  });

  it('rejects unknown policy, plumbing and ambiguous identity at every boundary', () => {
    const invalidPayloads = [
      // The resource revision is a mutable policy fact rechecked online on
      // every request; the signed operation authority never carries it
      // (`04-private-iroh-broker-transport.md:272`).
      ...['resourceRevision', 'expectedResourceRevision', 'port', 'secret'].map((key) => ({ ...payload, [key]: 1 })),
      { ...payload, aud: 'happier-daemon-route-grant' },
      { ...payload, expiresAt: payload.issuedAt },
      { ...payload, initiator: { ...payload.initiator, accountId: '' } },
      { ...payload, target: { ...payload.target, custodianAccountId: payload.initiator.accountId } },
      { ...payload, target: { ...payload.target, machineId: payload.initiator.machineId } },
      { ...payload, target: { ...payload.target, endpointId: payload.initiator.endpointId } },
      { ...payload, initiator: { ...payload.initiator, port: 1234 } },
      { ...payload, application: { ...payload.application, endpointTemplateId: '' } },
      { ...payload, application: { ...payload.application, implementationIdentity: { ...payload.application.implementationIdentity, localId: '' } } },
      { ...payload, consumer: { ...payload.consumer, sessionId: '' } },
      { ...payload, consumer: { ...payload.consumer, executionRunId: 'run' } },
    ];
    for (const value of invalidPayloads) expect(ProviderBrokerRouteGrantPayloadV1Schema.safeParse(value).success).toBe(false);
    expect(SignedProviderBrokerRouteGrantV1Schema.safeParse({ ...authority, secret: 'x' }).success).toBe(false);
    expect(SignedProviderBrokerRouteGrantV1Schema.safeParse({ ...authority, signature: { ...authority.signature, valueBase64Url: 'A'.repeat(4411) } }).success).toBe(false);
    expect(IrohProviderBrokerHandshakeV1Schema.safeParse({ v: 1, kind: 'provider_broker', authority, port: 1234 }).success).toBe(false);
    expect(decodeProviderBrokerAuthorityV1('Bearer something')).toBeNull();
    expect(decodeProviderBrokerAuthorityV1(Buffer.from(JSON.stringify({ v: 1, kind: 'provider_broker', authority })).toString('base64url'))).toBeNull();
  });

  it('bounds encoded authority before transport and fits handshake and capability headers', () => {
    const grant = SignedProviderBrokerRouteGrantV1Schema.parse(authority);
    const encoded = encodeProviderBrokerAuthorityV1(grant);
    expect(Buffer.byteLength(JSON.stringify({ v: 1, kind: 'provider_broker', authority: grant }))).toBeLessThan(64 * 1024);
    expect(Buffer.byteLength(`Authorization: Bearer ${encoded}\r\nX-Happier-Machine-Local-Capability: ${'x'.repeat(64)}\r\n`)).toBeLessThan(16 * 1024);
    const envelopeBytes = Buffer.from(encoded, 'base64url').byteLength;
    const maximumResourceBytes = Math.floor(PROVIDER_BROKER_AUTHORITY_MAX_ENCODED_BYTES * 3 / 4) - envelopeBytes + payload.resourceId.length;
    const maximumGrant = SignedProviderBrokerRouteGrantV1Schema.parse({ ...authority, payload: { ...payload, resourceId: 'x'.repeat(maximumResourceBytes) } });
    const maximumEncoded = encodeProviderBrokerAuthorityV1(maximumGrant);
    expect(Buffer.byteLength(`Authorization: Bearer ${maximumEncoded}\r\nX-Happier-Machine-Local-Capability: ${'x'.repeat(64)}\r\n`)).toBeLessThanOrEqual(16 * 1024);
    expect(decodeProviderBrokerAuthorityV1(`${encoded}=`)).toBeNull();
    expect(decodeProviderBrokerAuthorityV1('A'.repeat(PROVIDER_BROKER_AUTHORITY_MAX_ENCODED_BYTES + 1))).toBeNull();
    const oversized = { ...authority, payload: { ...payload, resourceId: 'x'.repeat(PROVIDER_BROKER_AUTHORITY_MAX_ENCODED_BYTES) } };
    expect(SignedProviderBrokerRouteGrantV1Schema.safeParse(oversized).success).toBe(false);
    expect(IrohProviderBrokerHandshakeV1Schema.safeParse({ v: 1, kind: 'provider_broker', authority: oversized }).success).toBe(false);
  });
});
