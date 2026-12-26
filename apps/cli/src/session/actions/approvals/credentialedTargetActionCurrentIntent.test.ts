import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  decodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import type { Credentials, StoredCredentials } from '@/persistence';
import { createArtifactOwnerRecipientFixture, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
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
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';

/** One person's encrypted Home. Another person's computer holds their sign-in and public key, never what opens their items. */
async function openEncryptedApprovalHome() {
  const homeId = 'srv_approval_home';
  const accountId = 'approval-owner';
  const secret = new Uint8Array(32).fill(17);
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret: secret });
  const own: StoredCredentials = { token, encryption: { type: 'legacy', secret } };
  const guest: StoredCredentials = { token, encryption: null, accountXWingPublicKey: new Uint8Array(Buffer.from(recipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')) };
  const rows = new Map<string, { id: string } & Record<string, unknown>>();
  const home = { homeId, accountId, token, own, guest, reads: 0 };
  mockPost.mockImplementation(async (url: string, payload: Record<string, unknown> & { id: string }) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/artifacts/read') { home.reads++; return artifactReadResponse(payload, id => rows.get(id) ?? null); }
    if (pathname === '/v1/artifacts') {
      const stored = { ...payload, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
        encryptionMode: 'e2ee', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      rows.set(payload.id, stored);
      return { status: 200, data: stored };
    }
    const mutation = readCarrierMutation(payload);
    const current = [...rows.values()].find(({ id }) => pathname.includes(encodeURIComponent(id)))!;
    const stored: { id: string } & Record<string, unknown> = { ...current, header: mutation.header, body: mutation.body,
      headerVersion: Number(current.headerVersion) + 1, bodyVersion: Number(current.bodyVersion) + 1 };
    rows.set(stored.id, stored);
    return { status: 200, data: { success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion } };
  });
  mockGet.mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    const stored = [...rows.values()].find(({ id }) => pathname === `/v1/artifacts/${encodeURIComponent(id)}`);
    if (stored) { home.reads++; return { status: 200, data: stored }; }
    switch (pathname) {
      case '/v1/account/encryption': return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      case '/v1/account/encryption/currentness': return { status: 200, data: {
        ...createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', pqEnrollmentAvailable: true, accountScopedWriteV2At: 1 }), ...recipient } };
      default: return { status: 404, data: null };
    }
  });
  return home;
}

const askedServer = { serverId: 'selected-qa-profile', serverHttpBaseUrl: 'http://127.0.0.1:24599' };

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

  it.each(['own computer', 'shared computer'] as const)('holds a question whose input is not kept until the person answers (%s)', async place => {
    const home = await openEncryptedApprovalHome();
    const { homeId, accountId } = home;
    const credentials = place === 'own computer' ? home.own : home.guest;
    const machineId = 'asked-computer';
    const { serverId } = askedServer;
    const asked: { artifactId?: string } = {};
    let ended: unknown;
    const pending = createCredentialedTargetActionCurrentIntent(credentials)({
      action: { qualifiedId: 'acme.publisher/actions/releases/publish', pluginId: 'acme.publisher', localId: 'releases/publish',
        occurrenceId: 'generation-7', sourceCustody: { kind: 'development', registeredRootId: 'acme-publisher-root' },
        dangerLevel: 'writesRemote', scopes: ['global'], surfaces: ['agent'], hostAccess: [], input: { sql: 'SELECT 1' },
        policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Publish release' } },
      fingerprint: 'b'.repeat(64), surface: 'agent', approvalInputCustody: 'live_only', replayPlacement: { serverId, machineId },
      executionOriginV1: { v: 1, surface: 'agent', serverId, serverIdentityId: homeId, accountId, authority: 'account_automation',
        machineId, target: { kind: 'machine', machineId }, caller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 },
        actionId: 'action.invoke', requestId: 'publish-request' },
      onLiveApprovalRequested: artifactId => { asked.artifactId = artifactId; },
    }).then(result => { ended = result; return result; }, (error: unknown) => { ended = error; throw error; });
    void pending.catch(() => undefined);
    await vi.waitFor(() => expect(home.reads).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(ended, 'the question is still waiting').toBeUndefined();
    const { artifactId } = asked;
    if (!artifactId) throw new Error('Nobody was asked');
    const coordinator = getSharedBlockingApprovalCoordinator();
    expect(coordinator.getLiveWaiterCount(artifactId)).toBe(1);
    // The person's App carries the question's own key with the answer; that store writes and releases the waiting call.
    const answering = createCliApprovalsArtifactStore({ credentials: home.own, serverIdentityId: homeId, ...askedServer });
    const request = await answering.targetActionApprovalsGet({ artifactId });
    const approved = { ...request!, status: 'approved', updatedAtMs: request!.updatedAtMs + 1, decision: { kind: 'approve',
      decidedAtMs: request!.updatedAtMs + 1, authority: 'present_user', decidingAccountId: accountId } } as TargetActionApprovalRequestV1;
    expect(await answering.targetActionApprovalsUpdate({ artifactId, request: approved })).toEqual({ ok: true });
    await coordinator.resolveBlockingDecision({ artifactId, request: approved, decision: 'approve', decisionAuthority: 'present_user' });
    expect(await pending).toMatchObject({ status: 'approved', artifactId });
  });

  it('still opens its first question after the same store asked a second one on a shared computer', async () => {
    const home = await openEncryptedApprovalHome();
    const store = createCliApprovalsArtifactStore({ credentials: home.guest, serverIdentityId: home.homeId, ...askedServer });
    const ask = (summary: string) => store.targetActionApprovalsCreate({ request: { v: 1, kind: 'plugin_target_action', status: 'open',
      createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
      qualifiedActionId: 'acme.publisher/actions/releases/publish', input: { summary }, secretInputPaths: [], approvalInputCustody: 'live_only',
      sourceCustody: { kind: 'development', registeredRootId: 'acme-publisher-root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary } });
    const first = await ask('First');
    const second = await ask('Second');
    expect(second.artifactId).not.toBe(first.artifactId);
    expect(await store.targetActionApprovalsGet(first)).toMatchObject({ summary: 'First' });
    expect(await store.targetActionApprovalsGet(second)).toMatchObject({ summary: 'Second' });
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
