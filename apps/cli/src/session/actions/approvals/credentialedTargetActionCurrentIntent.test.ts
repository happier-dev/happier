import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  decodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import type { Credentials, StoredCredentials } from '@/persistence';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

const { mockGet, mockPost, mockFetchServerFeaturesSnapshot } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  mockFetchServerFeaturesSnapshot: vi.fn(),
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  vi.spyOn(actual.default, 'get').mockImplementation(mockGet);
  vi.spyOn(actual.default, 'post').mockImplementation(mockPost);
  return actual;
});

vi.mock('@/configuration', async () => {
  const actual = await vi.importActual<typeof import('@/configuration')>('@/configuration');
  return {
    ...actual,
    configuration: { ...actual.configuration, apiServerUrl: 'http://127.0.0.1:24599' },
  };
});

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: (...args: unknown[]) =>
    mockFetchServerFeaturesSnapshot(...args),
}));

import { createCredentialedTargetActionCurrentIntent } from './credentialedTargetActionCurrentIntent';
import { createCliApprovalsArtifactStore } from './artifactStore';

describe('credentialed target-action current-intent wiring', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    // The HTTP server acknowledges the producer's generated id and initial revisions.
    mockPost.mockImplementation(async (_url: string, payload: { id: string }) => ({
      status: 200, data: { id: payload.id, headerVersion: 1, bodyVersion: 1 },
    }));
    mockFetchServerFeaturesSnapshot.mockReset();
    mockFetchServerFeaturesSnapshot.mockResolvedValue({
      status: 'ready',
      features: {
        capabilities: {
          accountStoredContentCompatibility: {
            v: 1,
            minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1',
          },
        },
      },
    });
  });

  it.each(['cli', 'agent'] as const)('seals an encrypted approval for the admitted Home (%s)', async surface => {
    const homeId = 'srv_approval_home';
    const accountId = 'approval-owner';
    const secret = new Uint8Array(32).fill(17);
    const credentials: Credentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: { type: 'legacy', secret },
    };
    const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret: secret });
    let storedApproval: ({ id: string } & Record<string, unknown>) | undefined;
    mockPost.mockImplementation(async (url: string, payload: { id: string }) => {
      if (new URL(url).pathname === '/v1/artifacts/read') {
        return artifactReadResponse(payload, id => storedApproval?.id === id ? storedApproval : null);
      }
      storedApproval = { ...payload, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
        encryptionMode: 'e2ee', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: { id: payload.id, headerVersion: 1, bodyVersion: 1 } };
    });
    mockGet.mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (storedApproval && pathname === `/v1/artifacts/${encodeURIComponent(String(storedApproval.id))}`) {
        return { status: 200, data: storedApproval };
      }
      switch (pathname) {
        case '/v1/account/encryption': return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        case '/v1/account/encryption/currentness': return { status: 200, data: {
          ...createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', pqEnrollmentAvailable: true, accountScopedWriteV2At: 1 }),
          ...recipient,
        } };
        default: return { status: 404, data: null };
      }
    });
    const serverId = 'selected-qa-profile';
    const machineId = 'asked-computer';
    const sessionId = 'their-session';
    const requester = createCredentialedTargetActionCurrentIntent(credentials);
    const result = await requester({
      action: {
        qualifiedId: 'acme.publisher/actions/releases/publish',
        pluginId: 'acme.publisher',
        localId: 'releases/publish',
        occurrenceId: 'generation-7',
        sourceCustody: { kind: 'development', registeredRootId: 'acme-publisher-root' },
        dangerLevel: 'writesRemote',
        scopes: ['global'],
        surfaces: [surface],
        hostAccess: [],
        ...(surface === 'agent' ? { askedForSavedData: true } : {}),
        input: { secret: 'must-not-leak' },
        policyFingerprint: 'a'.repeat(64),
        confirmation: { title: 'Publish release' },
      },
      fingerprint: 'b'.repeat(64),
      surface,
      ...(surface === 'agent' ? { replayPlacement: { serverId, machineId } } : {}),
      executionOriginV1: {
        v: 1, surface, serverId, serverIdentityId: homeId, accountId,
        ...(surface === 'agent' ? { authority: 'account_automation', machineId, target: { kind: 'machine', machineId },
          caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }
          : { authority: 'present_user', caller: { kind: 'host' } }),
        actionId: 'action.invoke', requestId: 'publish-request',
      },
    });
    expect(result).toMatchObject({ status: 'deferred' });
    const creates = mockPost.mock.calls.filter(([url]) => new URL(url).pathname === '/v1/artifacts');
    expect(creates).toHaveLength(1);
    const payload = creates[0]![1];
    expect(result).toEqual({ status: 'deferred', artifactId: payload.id });
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(payload.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    expect(payload).toMatchObject({
      id: expect.any(String), header: expect.any(String), body: expect.any(String), dataEncryptionKey: expect.any(String),
    });
    expect(JSON.stringify(payload)).not.toContain('acme.publisher/actions/releases/publish');
    expect(JSON.stringify(payload)).not.toContain('must-not-leak');
    if (surface === 'agent') {
      const store = createCliApprovalsArtifactStore({ credentials, serverId, serverIdentityId: homeId,
        serverHttpBaseUrl: 'http://127.0.0.1:24599' });
      const request = await store.targetActionApprovalsGet({ artifactId: payload.id });
      expect(request).toMatchObject({ askedForSavedData: true });
    }
  });

  it('defers an explicit plain public-input request with token-only credentials', async () => {
    const credentials: StoredCredentials = {
      token: 'token-only',
      encryption: null,
    };
    // Account mode is read by path, not by call order: the writer admits it more than once.
    mockGet.mockImplementation(async (url: string) => new URL(url).pathname === '/v1/account/encryption'
      ? { status: 200, data: { mode: 'plain', updatedAt: 1 } } : { status: 404, data: null });
    const requester = createCredentialedTargetActionCurrentIntent(credentials);
    const result = await requester({
      action: {
        qualifiedId: 'acme.publisher/actions/releases/publish',
        pluginId: 'acme.publisher',
        localId: 'releases/publish',
        occurrenceId: 'generation-7',
        sourceCustody: { kind: 'development', registeredRootId: 'acme-publisher-root' },
        dangerLevel: 'writesRemote',
        scopes: ['global'],
        surfaces: ['cli'],
        hostAccess: [],
        input: { release: 'preview' },
        policyFingerprint: 'a'.repeat(64),
        confirmation: { title: 'Publish release' },
      },
      fingerprint: 'b'.repeat(64),
      surface: 'cli',
    });
    expect(mockPost).toHaveBeenCalledTimes(1);
    const [, payload] = mockPost.mock.calls[0]!;
    expect(result).toEqual({ status: 'deferred', artifactId: payload.id });
    expect(payload.dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
    expect(decodePlainArtifactStoredContent(payload.header)).toMatchObject({
      kind: 'target_action_approval.v1',
      qualifiedActionId: 'acme.publisher/actions/releases/publish',
    });
    expect(decodePlainArtifactStoredContent(payload.body)).toMatchObject({
      body: expect.stringContaining('"release":"preview"'),
    });
  });
});
