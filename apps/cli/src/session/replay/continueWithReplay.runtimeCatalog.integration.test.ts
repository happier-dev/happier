import { readAgentAccountStartSettingsV1, retainAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { expectTeamAsk, startWithTeamAsk } from '@/session/creation/teamAsk.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sourceAccountCollect, startingAccountCollect, withStartingAccountHome } from '@/session/actions/lifecycle/fork/forkCollectHome.testkit';

import type { AxiosRequestConfig } from 'axios';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';

const mocks = vi.hoisted(() => ({
  readCredentials: vi.fn(),
  readStoredCredentials: vi.fn(),
  resolveReplaySeedDraft: vi.fn(),
  getOrCreateSessionByTag: vi.fn(),
  fetchSessionOrganizationPlacement: vi.fn(),
  validateStoredAuthTokenAgainstActiveServer: vi.fn(),
  fetchAccountEncryptionCurrentness: vi.fn(),
  readCodexSettings: vi.fn(),
  sendSessionMessage: vi.fn(),
  fetchSessionByIdCompat: vi.fn(),
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readCredentials: (...args: unknown[]) => mocks.readCredentials(...args),
  readStoredCredentials: (...args: unknown[]) => mocks.readStoredCredentials(...args),
}));

vi.mock('@/session/replay/resolveReplaySeedDraft', () => ({
  resolveReplaySeedDraft: (...args: unknown[]) => mocks.resolveReplaySeedDraft(...args),
}));

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  getOrCreateSessionByTag: (...args: unknown[]) => mocks.getOrCreateSessionByTag(...args),
  fetchSessionOrganizationPlacement: (...args: unknown[]) => mocks.fetchSessionOrganizationPlacement(...args),
  fetchSessionByIdCompat: (...args: unknown[]) => mocks.fetchSessionByIdCompat(...args),
  lookupSessionsByTags: async () => ({ state: 'available', sessions: [] }),
}));

vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstActiveServer: (...args: unknown[]) =>
    mocks.validateStoredAuthTokenAgainstActiveServer(...args),
}));

vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  const currentness = answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(),
    () => mocks.fetchAccountEncryptionCurrentness());
  return { ...currentness, default: new Proxy(currentness.default, {
    get: (target, key, receiver) => key === 'get' ? async (url: string, config?: AxiosRequestConfig) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 }, headers: {} };
      }
      if (path === '/v1/account/plugin-settings/happier.agent.codex') {
        return { status: 200, data: mocks.readCodexSettings(), headers: {} };
      }
      return target.get(url, config);
    } : Reflect.get(target, key, receiver),
  }) };
});

vi.mock('@/session/services/sendSessionMessage', () => ({
  sendSessionMessage: (...args: unknown[]) => mocks.sendSessionMessage(...args),
}));

import { continueSessionWithReplay } from './continueWithReplay';

/**
 * The legacy continue-with-replay contract is a compatibility ingress: it keeps
 * its own nonce/tag identity and result shape, while row creation, create-or-
 * rejoin settlement and orphan cleanup belong to the canonical creator.
 */
describe('continueSessionWithReplay canonical creation delegation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readCredentials.mockResolvedValue(null);
    mocks.readStoredCredentials.mockResolvedValue({
      token: 'token',
      encryption: null,
    });
    mocks.resolveReplaySeedDraft.mockResolvedValue({
      status: 'seeded',
      seedDraft: 'Continue this conversation',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 7,
      referencedSessionMediaWorkspacePaths: [],
    });
    mocks.getOrCreateSessionByTag.mockResolvedValue({
      session: { id: 'replay-child' },
      created: true,
    });
    mocks.fetchSessionOrganizationPlacement.mockResolvedValue({ folderId: null, tagIds: [] });
    mocks.validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid' });
    mocks.fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token: 'token', encryption: null },
      accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: { path: '/tmp/project', host: 'fixture-host', flavor: 'codex', sessionMessageCollect: sourceAccountCollect }, agentState: null });
    mocks.fetchSessionByIdCompat.mockResolvedValue(createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture('parent-session'), encryptionMode: 'plain',
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    }));
  });

  it('uses the same deterministic replay tag and spawn nonce for repeated equivalent requests', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'replay-child',
    } as const));
    const params = {
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const,
      replay: {
        previousSessionId: 'parent-session',
        strategy: 'recent_messages',
      },
    } as const;

    await continueSessionWithReplay(params, { spawnSession });
    await continueSessionWithReplay(params, { spawnSession });

    const firstTag = mocks.getOrCreateSessionByTag.mock.calls[0]?.[0]?.tag;
    const secondTag = mocks.getOrCreateSessionByTag.mock.calls[1]?.[0]?.tag;
    const firstSpawnNonce = spawnSession.mock.calls[0]?.[0].spawnNonce;
    const secondSpawnNonce = spawnSession.mock.calls[1]?.[0].spawnNonce;
    expect(firstTag).toEqual(expect.any(String));
    expect(firstTag).toBe(secondTag);
    expect(firstSpawnNonce).toBe(firstTag);
    expect(secondSpawnNonce).toBe(firstTag);
    expect(mocks.readCredentials).not.toHaveBeenCalled();
  });

  it('reopens the original continuation when the same explicit nonce is retried after an append', async () => {
    let child: { id: string; encryptionMode: 'plain'; metadata: string } | undefined;
    mocks.getOrCreateSessionByTag.mockImplementation(async ({ metadata }) => {
      if (child) return { session: child, created: false };
      child = { id: 'replay-child', encryptionMode: 'plain', metadata: JSON.stringify(metadata) };
      return { session: child, created: true };
    });
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success', sessionId: 'replay-child' } as const));
    const params = {
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      replay: { previousSessionId: 'parent-session' },
      spawnNonce: 'same-continuation',
    } as const;

    await expect(continueSessionWithReplay(params, { spawnSession })).resolves.toEqual({ type: 'success', sessionId: 'replay-child' });
    mocks.resolveReplaySeedDraft.mockResolvedValueOnce({
      status: 'seeded', seedDraft: 'Conversation including the new turn', dialog: [], summaryText: null,
      sourceCutoffSeqInclusive: 8, referencedSessionMediaWorkspacePaths: [],
    });
    await expect(continueSessionWithReplay(params, { spawnSession })).resolves.toEqual({ type: 'success', sessionId: 'replay-child' });
    expect(JSON.parse(child!.metadata).forkV1).toMatchObject({ parentCutoffSeqInclusive: 7 });
  });

  it('admits the new Agent against its own Account record on a cross-Agent continuation', async () => {
    const credentials = { token: 'token', encryption: null };
    const fields = buildSessionMetadataEnvelopeCreateFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { path: '/tmp/project', host: 'fixture-host', flavor: 'claude',
        work: { sessionStartSettingsV1: retainAgentAccountStartSettingsV1(undefined, {
          v: 1, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
          decisions: { effort: { decision: { status: 'available', source: 'member', groupConflict: false, lock: null, value: 'high' }, value: 'high' } },
        }) } },
    });
    mocks.fetchSessionByIdCompat.mockResolvedValue(createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture('parent-session'), encryptionMode: 'plain',
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    }));
    mocks.readCodexSettings.mockReturnValue({
      status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: { codexReasoningSummaries: 'disabled' } } },
    });
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success', sessionId: 'replay-child' } as const));

    await expect(continueSessionWithReplay({
      directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      replay: { previousSessionId: 'parent-session' },
    }, { spawnSession })).resolves.toEqual({ type: 'success', sessionId: 'replay-child' });

    const admitted = {
      agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
      decisions: { codexReasoningSummaries: { decision: { status: 'available', source: 'member' }, value: 'disabled' } },
    };
    expect(spawnSession.mock.calls[0]?.[0].agentAccountSettings).toMatchObject(admitted);
    expect(readAgentAccountStartSettingsV1(mocks.getOrCreateSessionByTag.mock.calls[0]?.[0]?.metadata?.work)).toMatchObject(admitted);
    expect(mocks.readCodexSettings).toHaveBeenCalledTimes(1);
  });

  it('creates the child with the replay recipe and the starting Account choice', async () => {
    const parent = await startWithTeamAsk();
    expectTeamAsk(parent);
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: { token: 'token', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { ...parent, path: '/tmp/project', host: 'fixture-host', flavor: 'codex' } });
    mocks.fetchSessionByIdCompat.mockResolvedValue(createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture('parent-session'), encryptionMode: 'plain',
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState }));
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'replay-child',
    } as const));

    const result = await withStartingAccountHome((credentials) => continueSessionWithReplay(
      {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        replay: { previousSessionId: 'parent-session', strategy: 'recent_messages' },
      },
      { spawnSession, credentials },
    ));

    expect(result).toEqual({ type: 'success', sessionId: 'replay-child' });
    const creationMetadata = mocks.getOrCreateSessionByTag.mock.calls[0]?.[0]?.metadata as Record<string, unknown>;
    expectTeamAsk(creationMetadata);
    expect(creationMetadata.sessionMessageCollect).toEqual(startingAccountCollect);
    expect(creationMetadata.forkV1).toMatchObject({
      v: 1,
      parentSessionId: 'parent-session',
      parentCutoffSeqInclusive: 7,
      strategy: 'replay',
    });
    expect(creationMetadata.replaySeedV1).toMatchObject({
      v: 1,
      seedText: 'Continue this conversation',
      sourceSessionId: 'parent-session',
      sourceCutoffSeqInclusive: 7,
    });
    // The launched runner attaches to the row the canonical creator committed;
    // it never creates a second one.
    expect(spawnSession.mock.calls[0]?.[0].existingSessionId).toBe('replay-child');
  });

  it('continues a Session of a sandbox inside that sandbox, not in the folder the request names', async () => {
    const recipePlacement = { managedId: 'guest', workspaceRoot: '/workspace' };
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token: 'token', encryption: null },
      accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null, metadata: { path: '/tmp/project', host: 'fixture-host', flavor: 'codex',
        sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({ identity: { callerCreationNamespace: 'user', creationKey: 'sandboxed-source' },
          recipe: { execution: { machineId: 'machine-1', directory: { kind: 'path', path: '/tmp/project' } }, organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, managedTargetPlacement: recipePlacement } }) } });
    mocks.fetchSessionByIdCompat.mockResolvedValue(createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture('parent-session'), encryptionMode: 'plain',
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState }));
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success', sessionId: 'replay-child' } as const));
    // Naming the approval profile must not skip reading where the source ran.
    expect(await continueSessionWithReplay({ directory: '/tmp/elsewhere', approvalProfileId: null,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      replay: { previousSessionId: 'parent-session', strategy: 'recent_messages' } }, { spawnSession }))
      .toEqual({ type: 'success', sessionId: 'replay-child' });
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({ directory: '/tmp/project', managedTargetPlacement: recipePlacement,
      sessionCreationCorrespondence: { recipe: { managedTargetPlacement: recipePlacement } } });
  });

  it('preserves media continuity for a source that referenced Session media', async () => {
    mocks.resolveReplaySeedDraft.mockResolvedValueOnce({
      status: 'seeded',
      seedDraft: 'Continue this conversation',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 9,
      referencedSessionMediaWorkspacePaths: ['/tmp/project/.happier/media/a.png'],
    });
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'replay-child',
    } as const));

    await continueSessionWithReplay(
      {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        replay: { previousSessionId: 'parent-session', strategy: 'recent_messages' },
      },
      { spawnSession },
    );

    const creationMetadata = mocks.getOrCreateSessionByTag.mock.calls[0]?.[0]?.metadata as Record<string, unknown>;
    expect(creationMetadata.sessionMediaContinuityV1).toMatchObject({
      v: 1,
      sourceSessionId: 'parent-session',
      sourceCutoffSeqInclusive: 9,
      referencedWorkspacePaths: ['/tmp/project/.happier/media/a.png'],
    });
  });

  it('does not archive the replay-seeded session when spawn times out waiting for webhook', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: 'Timed out waiting for session webhook',
    } as const));

    const result = await continueSessionWithReplay(
      {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        replay: {
          previousSessionId: 'parent-session',
          strategy: 'recent_messages',
        },
      },
      { spawnSession },
    );

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    });
  });

  it('returns a definite spawn failure without duplicating canonical creator cleanup', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'Runner refused to start',
    } as const));

    const result = await continueSessionWithReplay(
      {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        replay: { previousSessionId: 'parent-session', strategy: 'recent_messages' },
      },
      { spawnSession },
    );

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'Runner refused to start',
    });
  });

  it('reports an unresolvable source without creating any child', async () => {
    mocks.resolveReplaySeedDraft.mockResolvedValueOnce({ status: 'unavailable' });
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'replay-child',
    } as const));

    const result = await continueSessionWithReplay(
      {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        replay: { previousSessionId: 'parent-session', strategy: 'recent_messages' },
      },
      { spawnSession },
    );

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(mocks.getOrCreateSessionByTag).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
  });
});
