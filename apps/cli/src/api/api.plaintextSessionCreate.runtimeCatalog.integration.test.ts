import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  deriveSessionCreationTagV1,
  SessionCreationCorrespondenceV1Schema,
  SessionDisplayProjectionV1Schema,
  openSessionOwnerDisplayEnvelopeV1,
  openSessionSharedDisplayEnvelopeV1Sync,
} from '@happier-dev/protocol';

import { buildManagedSessionBirthProofPayloadV1, buildSessionCreationCorrespondence, MANAGED_SESSION_BIRTH_HEADER_V1,
  readManagedSessionBirthProofHeaderV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionRecordAssociationKeyV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import * as installationStore from '@/daemon/identity/store';

import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createArtifactOwnerRecipientFixture } from './artifacts/accountArtifactStore.testkit';
import { buildExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { readSessionMetadataTupleWriterSnapshot } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveExactSessionOrCredentialCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { ApiClient } from './api';
import { openSessionDataEncryptionKeyForReseal } from './client/openSessionDataEncryptionKey';
import type { Metadata } from './types';
import { decodeBase64, decrypt } from './encryption';
import { openResourceDataKey } from './encryption/resourceDataKey';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { resolveSessionCreateEncryptionMode } from './session/resolveSessionCreateEncryptionMode';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { getOrCreateSessionByTag } from '@/session/transport/http/sessionsHttp';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';

const mockPost = vi.fn();
const mockGet = vi.fn();

function serverFeaturesResponse(capabilities: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ features: {}, capabilities }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

vi.mock('axios', () => ({
  default: {
    defaults: {},
    getUri: (config?: { url?: string }) => config?.url ?? '',
    interceptors: { request: { use: vi.fn() } },
    post: (...args: any[]) => mockPost(...args),
    get: (...args: any[]) => mockGet(...args),
    isAxiosError: (value: unknown) =>
      Boolean(
        value
        && typeof value === 'object'
        && (value as { isAxiosError?: unknown }).isAxiosError,
      ),
  },
  isAxiosError: (value: unknown) =>
    Boolean(
      value
      && typeof value === 'object'
      && (value as { isAxiosError?: unknown }).isAxiosError,
    ),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    serverUrl: 'https://api.example.com',
    apiServerUrl: 'https://api.example.com',
    currentCliVersion: '0.0.0-test',
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
  },
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
  },
}));

describe('ApiClient.getOrCreateSession (plaintext sessions)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  beforeEach(() => {
    resetServerFeaturesClientForTests();
    mockPost.mockReset();
    mockGet.mockReset();
    mockGet.mockResolvedValue({
      status: 200,
      data: {
        mode: 'plain',
        version: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      },
    });
    vi.unstubAllGlobals();
  });

  it.each([
    { code: 'ECONNABORTED', reason: 'timeout', retryable: true },
    { code: 'ECONNREFUSED', reason: 'network', retryable: true },
    { status: 503, reason: 'http_error', retryable: true },
    { status: 400, reason: 'http_error', retryable: false },
    { status: 200, reason: 'invalid_response', retryable: false },
  ])('preserves a payload-free currentness refusal through real Session commit ($reason/$code/$status)', async failure => {
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({ encryption: {
      storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } })));
    if ('code' in failure) {
      mockGet.mockRejectedValue(Object.assign(new Error('Currentness request failed'), { code: failure.code }));
    } else {
      mockGet.mockResolvedValue({ status: failure.status, data: {} });
    }
    const credentials = { token: '', encryption: null };
    const result = await commitDaemonLaunchSession({
      api: await ApiClient.create(credentials), credentials, options: { directory: '/repo' },
      directory: '/repo', accountSettings: {},
    });
    const detail = {
      kind: 'session_creation_currentness_unavailable', code: 'currentness_unavailable',
      reason: failure.reason, retryable: failure.retryable,
      ...('status' in failure && failure.status !== 200 ? { statusCode: failure.status } : {}),
    };
    expect(result).toMatchObject({ ok: false, result: {
      type: 'error', errorCode: 'SPAWN_FAILED', errorDetail: detail,
    } });
    if (result.ok) throw new Error('Currentness refusal must not create a Session');
    expect(normalizeSpawnSessionErrorDetail(result.result.errorDetail)).toEqual(detail);
    const actionResult = projectSessionSpawnFailure(result.result);
    const { kind: _kind, code: _code, ...currentnessFailure } = detail;
    expect(SessionSpawnNewResultV1Schema.parse(actionResult)).toMatchObject({ type: 'error',
      retryable: failure.retryable, launchError: { code: 'currentness_unavailable', currentnessFailure } });
    // A non-retryable refusal settles here, and even retryable reads do not
    // acquire a second retry owner or send a Session-create mutation.
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each(['team_context_required', 'team_visibility_required'] as const)(
    'preserves the Home refusal %s through both Session creators and the spawn result', async reason => {
      vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({ encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
      } })));
      mockPost.mockImplementation(async (_url: string, _body: unknown, options: { validateStatus?: (status: number) => boolean }) => {
        const response = { status: 400, data: { error: reason } };
        if (options.validateStatus?.(response.status)) return response;
        throw Object.assign(new Error('Request failed with status code 400'), { isAxiosError: true, response });
      });
      const credentials = { token: '', encryption: null };
      const teamCredentialBindings = [{ v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'selected-resource',
        expectedResourceRevision: 3, deliveryMode: 'brokered' as const, teamId: 'selected-team' }];
      const committed = await commitDaemonLaunchSession({
        api: await ApiClient.create(credentials), credentials, options: { directory: '/repo', teamCredentialBindings },
        directory: '/repo', accountSettings: {},
      });
      if (committed.ok) throw new Error('Team credential refusal cannot create a Session');
      const refused = { code: 'session_team_credential_binding_rejected', reason };
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(committed.result)))
        .toMatchObject({ type: 'error', retryable: false, ...refused });
      await expect(getOrCreateSessionByTag({
        credentials, tag: 'credential-policy-refusal', metadata: { path: '/repo', host: 'test-host' },
        agentState: null, teamCredentialBindings,
      })).rejects.toMatchObject(refused);
      expect(mockPost).toHaveBeenCalledTimes(2);
    },
  );

  it('sends the immutable pinned-record key through both Session birth paths and retains a conflicting rejoin refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({ encryption: {
      storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } })));
    mockPost.mockImplementation(async (_url: string, _body: unknown, options: { validateStatus?: (status: number) => boolean }) => {
      const response = { status: 409, data: { error: 'creation_conflict' } };
      if (options.validateStatus?.(response.status)) return response;
      throw Object.assign(new Error('Request failed with status code 409'), { isAxiosError: true, response });
    });
    const credentials = { token: '', encryption: null };
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'user', creationKey: 'record-pinned-birth' },
      recipe: {
        execution: { machineId: 'target-machine', directory: { kind: 'path', path: '/repo' } },
        organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      },
    });
    const recordAssociationKey = deriveSessionRecordAssociationKeyV1({
      accountId: 'requester-account', record: { kind: 'workflow', id: 'existing-record' },
    });
    const sessionCreationCorrespondence = {
      ...correspondence,
      recipe: { ...correspondence.recipe, recordAssociationKey },
    };
    const result = await commitDaemonLaunchSession({
      api: await ApiClient.create(credentials), credentials, directory: '/repo', accountSettings: {},
      options: { directory: '/repo', sessionCreationTag: correspondence.sessionCreationTag, sessionCreationCorrespondence },
    }).then(result => result, (error: unknown) => error);
    const seededResult = await getOrCreateSessionByTag({
      credentials, tag: correspondence.sessionCreationTag, agentState: null,
      metadata: { path: '/repo', host: 'test-host', sessionCreationCorrespondenceV1: sessionCreationCorrespondence },
    }).then(() => null, (error: unknown) => error);

    expect(mockPost.mock.calls.map(([, body]) => body.recordAssociationKey))
      .toEqual([recordAssociationKey, recordAssociationKey]);
    expect(result).toMatchObject({ ok: false, result: { type: 'error', errorDetail: {
      kind: 'session_creation_correspondence_conflict', code: 'creation_conflict',
    } } });
    expect(seededResult).toMatchObject({ code: 'creation_conflict' });
  });

  it('keeps Home\'s typed Session format refusal through both Session birth paths', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({ encryption: {
      storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } })));
    // The body Home's Session create route sends with its 409 (createSessionMetadataPrivacyUpgradeRequiredResponse).
    const refusal = { error: 'Session metadata privacy upgrade required', code: 'metadata_privacy_upgrade_required' };
    mockPost.mockImplementation(async (_url: string, _body: unknown, options: { validateStatus?: (status: number) => boolean }) => {
      const response = { status: 409, data: refusal };
      if (options.validateStatus?.(response.status)) return response;
      throw Object.assign(new Error('Request failed with status code 409'), { isAxiosError: true, response });
    });
    const credentials = { token: '', encryption: null };
    const metadata = { path: '/repo', host: 'test-host' };

    await expect((await ApiClient.create(credentials)).getOrCreateSession({ tag: 'refused-direct', metadata, state: null }))
      .rejects.toMatchObject({ code: refusal.code });
    await expect(getOrCreateSessionByTag({ credentials, tag: 'refused-seeded', metadata, agentState: null }))
      .rejects.toMatchObject({ code: refusal.code });
  });

  it('retains the currentness timeout at the tagged HTTP creation boundary', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({ encryption: {
      storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } })));
    mockGet.mockRejectedValue(Object.assign(new Error('Currentness request timed out'), { code: 'ECONNABORTED' }));
    await expect(getOrCreateSessionByTag({
      credentials: { token: '', encryption: null }, tag: 'currentness-refusal',
      metadata: { path: '/repo', host: 'test-host' }, agentState: null,
    })).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable', cause: { code: 'ECONNABORTED' } });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each([200, 503])('overlaps independent creation preflights without bypassing Account admission (%s)', async status => {
    let releaseFeatures!: () => void;
    const features = new Promise<void>(resolve => { releaseFeatures = resolve; });
    let featureRequests = 0;
    let accountRequests = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      featureRequests += 1;
      await features;
      return serverFeaturesResponse({ encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
      } });
    }));
    mockGet.mockImplementation(async () => {
      accountRequests += 1;
      return { status, data: status === 200 ? {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      } : {} };
    });
    const pending = resolveSessionCreateEncryptionMode({ credentials: { token: 'token-test', encryption: null }, serverBaseUrl: 'https://api.example.com' });
    try {
      await vi.waitFor(() => expect(accountRequests).toBe(1));
      expect(featureRequests).toBe(1);
    } finally {
      releaseFeatures();
    }
    expect(await pending).toMatchObject(status === 200
      ? { status: 'resolved', desiredSessionEncryptionMode: 'plain', storagePolicy: 'optional' }
      : { status: 'currentness_unavailable' });
    expect(accountRequests).toBe(1);
    expect(featureRequests).toBe(1);
  });

  describe.each(['api', 'tagged HTTP'] as const)('%s Session mode admission', road => {
    const activeCredentials = {
      token: 'birth-mode-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    };
    const metadata = { path: '/repo', host: 'test-host' };
    const create = async (credentials: import('@/persistence').StoredCredentials) => road === 'api'
      ? (await ApiClient.create(credentials)).getOrCreateSession({ tag: 'session-mode', metadata, state: null })
      : getOrCreateSessionByTag({ credentials, tag: 'session-mode', metadata, agentState: null });

    function serveMode(storagePolicy: 'optional' | 'plaintext_only', mode: 'plain' | 'e2ee') {
      vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({
        encryption: { storagePolicy, allowAccountOptOut: storagePolicy === 'optional', defaultAccountMode: mode },
      })));
      if (mode === 'e2ee') mockGet.mockResolvedValue({
        status: 200,
        data: { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: 'fingerprint',
          updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } },
      });
    }

    function serveSession(reply: { mode: 'plain' | 'e2ee'; created: boolean }) {
      mockPost.mockImplementation(async (_url: string, body: {
        encryptionMode: 'plain' | 'e2ee'; sharedMetadata: { ciphertext: string }; ownerMetadata: unknown;
        preparedFinalSessionId?: string; dataEncryptionKey: string | null;
      }) => ({
        status: 200,
        data: { created: reply.created, organizationPlacement: { folderId: null, tagIds: [] }, session: {
          id: reply.created ? body.preparedFinalSessionId ?? 'session-mode' : 'retained-mode',
          seq: 1, encryptionMode: reply.mode, metadataLayoutVersion: 1, metadataVersion: 1,
          metadata: reply.mode === body.encryptionMode ? body.sharedMetadata.ciphertext : '{"v":1}',
          ownerMetadata: body.ownerMetadata, share: null, agentState: null, agentStateVersion: 0,
          dataEncryptionKey: reply.mode === 'plain' ? null : body.dataEncryptionKey, createdAt: 1, updatedAt: 1,
          active: false, activeAt: 1,
        } },
      }));
    }

    it('asks a Home that reads as plain-only for an encrypted Session and gives its answer', async () => {
      serveMode('plaintext_only', 'e2ee');
      mockPost.mockImplementation(async (_url: string, _body: unknown, options: { validateStatus?: (status: number) => boolean }) => {
        const response = { status: 400, data: { error: 'invalid-params', code: 'storage_policy_requires_plaintext' } };
        if (options.validateStatus?.(response.status)) return response;
        throw Object.assign(new Error('Request failed with status code 400'), { isAxiosError: true, response });
      });
      await expect(create(activeCredentials)).rejects.toMatchObject({ code: 'storage_policy_requires_plaintext' });

      // The Home allows encryption again while this computer still holds the earlier answer.
      serveSession({ mode: 'e2ee', created: true });
      await expect(create(activeCredentials)).resolves.toBeTruthy();
      for (const [, body] of mockPost.mock.calls) expect(body).toMatchObject({ encryptionMode: 'e2ee' });
    });

    it('refuses plain creation with active keys when the Home reports the Account as plain', async () => {
      serveMode('optional', 'plain');
      serveSession({ mode: 'plain', created: true });
      await expect(create(activeCredentials)).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('refuses a plain creation receipt for an encrypted request', async () => {
      serveMode('optional', 'e2ee');
      serveSession({ mode: 'e2ee', created: true });
      await expect(create(activeCredentials)).resolves.toBeTruthy();

      serveSession({ mode: 'plain', created: true });
      await expect(create(activeCredentials)).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
      expect(mockPost).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ encryptionMode: 'e2ee' }), expect.anything());
    });

    it('refuses a plain rejoin receipt for a new encrypted start', async () => {
      serveMode('optional', 'e2ee');
      serveSession({ mode: 'plain', created: false });
      await expect(create(activeCredentials)).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
      expect(mockPost).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ encryptionMode: 'e2ee' }), expect.anything());
    });

    if (road === 'tagged HTTP') {
      it('rejoins a retained historical plain Session of an encrypted Account', async () => {
        serveMode('optional', 'e2ee');
        serveSession({ mode: 'plain', created: false });
        const result = await getOrCreateSessionByTag({
          credentials: activeCredentials, tag: 'session-mode', metadata, agentState: null,
          retainedSessionId: 'retained-mode', retainedSessionE2ee: false,
        });
        expect(result.session).toMatchObject({ id: 'retained-mode', encryptionMode: 'plain' });
      });
    }

    it('starts on a Personal Home with a keyed sign-in whose keys are historical', async () => {
      serveMode('plaintext_only', 'plain');
      serveSession({ mode: 'plain', created: true });
      await expect(create({ ...activeCredentials, accountE2eeCustody: 'historical' })).resolves.toBeTruthy();
      expect(mockPost).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ encryptionMode: 'plain' }), expect.anything());
    });
  });

  it('sends plaintext metadata when server policy is plaintext_only', async () => {
    const credential = {
      token: 'token-test',
      encryption: null,
    };

    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = typeof input === 'string' ? input : String((input as any)?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
              },
              encryption: {
                storagePolicy: 'plaintext_only',
                allowAccountOptOut: false,
                defaultAccountMode: 'e2ee',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any);


    mockPost.mockImplementation(async (_url: string, body: any) => {
      expect(body.encryptionMode).toBe('plain');
      expect(body.metadataLayoutVersion).toBe(1);
      expect(JSON.parse(body.sharedMetadata.ciphertext)).toMatchObject({
        v: 1,
      });
      expect(body.ownerMetadata).toMatchObject({
        t: 'plain',
        v: {
          workspace: {
            path: '/tmp',
            host: 'localhost',
          },
        },
      });
      expect(body.dataEncryptionKey).toBeNull();

      return {
        data: {
          created: true,
          organizationPlacement: {
            folderId: 'folder-1',
            tagIds: ['tag-1'],
          },
          session: {
            id: 'session-plain',
            seq: 1,
            encryptionMode: 'plain',
            metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata,
            metadataLayoutVersion: 1,
            metadataVersion: 1,
            agentState: body.agentState,
            agentStateVersion: 0,
            dataEncryptionKey: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
      };
    });

    const api = await ApiClient.create(credential);
    const session = await api.getOrCreateSession({
      tag: 'tag-plain',
      metadata: {
        path: '/tmp',
        host: 'localhost',
        homeDir: '/home/user',
        happyHomeDir: '/home/user/.happy',
        happyLibDir: '/home/user/.happy/lib',
        happyToolsDir: '/home/user/.happy/tools',
      },
      state: null,
    });

    expect(session).not.toBeNull();
    expect(session?.metadata.path).toBe('/tmp');
    expect(session?.sessionCreationOutcome).toEqual({
      disposition: 'created',
      organizationPlacement: {
        folderId: 'folder-1',
        tagIds: ['tag-1'],
      },
    });
  });

  it('uses account mode to decide plaintext session creation when policy is optional and keys are historical', async () => {
    const credential = {
      token: 'token-test',
      accountE2eeCustody: 'historical' as const,
      encryption: {
        type: 'legacy' as const,
        secret: new Uint8Array(32).fill(7),
      },
    };

    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = typeof input === 'string' ? input : String((input as any)?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
              },
              encryption: {
                storagePolicy: 'optional',
                allowAccountOptOut: true,
                defaultAccountMode: 'e2ee',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any);

    mockGet.mockResolvedValue({
      status: 200,
      data: {
        mode: 'plain',
        version: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      },
    });

    mockPost.mockImplementation(async (_url: string, body: any) => {
      expect(body.encryptionMode).toBe('plain');
      expect(body.metadataLayoutVersion).toBe(1);
      expect(JSON.parse(body.sharedMetadata.ciphertext)).toMatchObject({
        v: 1,
      });
      expect(body.ownerMetadata).toMatchObject({
        t: 'plain',
        v: {
          workspace: {
            path: '/tmp',
            host: 'localhost',
          },
        },
      });
      expect(body.dataEncryptionKey).toBeNull();
      return {
        data: {
          session: {
            id: 'session-plain',
            seq: 1,
            encryptionMode: 'plain',
            metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata,
            metadataLayoutVersion: 1,
            metadataVersion: 1,
            agentState: body.agentState,
            agentStateVersion: 0,
            dataEncryptionKey: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
      };
    });

    const api = await ApiClient.create(credential as any);
    const session = await api.getOrCreateSession({
      tag: 'tag-plain',
      metadata: {
        path: '/tmp',
        host: 'localhost',
        homeDir: '/home/user',
        happyHomeDir: '/home/user/.happy',
        happyLibDir: '/home/user/.happy/lib',
        happyToolsDir: '/home/user/.happy/tools',
      },
      state: null,
    });

    expect(session).not.toBeNull();
    expect(session?.metadata.path).toBe('/tmp');
  });

  it('creates a keyless plain Session when feature discovery omits stored-content requirements', async () => {
    const credential = {
      token: 'token-test',
      encryption: null,
    };
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : String((input as { url?: unknown })?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              encryption: {
                storagePolicy: 'plaintext_only',
                allowAccountOptOut: false,
                defaultAccountMode: 'plain',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    // Stored-content requirements do not gate Session creation. Account
    // currentness still owns its mode; HTTP carries the current declaration.
    mockPost.mockImplementation(async (_url: string, body: Readonly<{
      sharedMetadata: Readonly<{ ciphertext: string }>;
      ownerMetadata: unknown;
      agentState: string | null;
    }>) => ({ status: 200, data: { session: {
      id: 'session-no-stored-content-requirements',
      projectKey: 'accepted-project',
      seq: 1,
      encryptionMode: 'plain',
      metadata: body.sharedMetadata.ciphertext,
      ownerMetadata: body.ownerMetadata,
      metadataLayoutVersion: 1,
      metadataVersion: 1,
      agentState: body.agentState,
      agentStateVersion: 0,
      dataEncryptionKey: null,
      share: null,
      createdAt: 1,
      updatedAt: 1,
    } } }));
    const api = await ApiClient.create(credential);
    const session = await api.getOrCreateSession({
      tag: 'tag-old-server',
      metadata: {
        path: '/private',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
      },
      state: null,
    });
    expect(session).toMatchObject({
      id: 'session-no-stored-content-requirements',
      projectKey: 'accepted-project',
      encryptionMode: 'plain',
      metadataLayoutVersion: 1,
      metadata: { path: '/private', host: 'private-host' },
    });
    expect(mockGet).toHaveBeenCalledWith(
      'https://api.example.com/v1/account/encryption/currentness',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token-test' }) }),
    );
    expect(mockPost).toHaveBeenCalledExactlyOnceWith('https://api.example.com/v1/sessions',
      expect.objectContaining({ metadataLayoutVersion: 1, encryptionMode: 'plain', dataEncryptionKey: null,
        ownerMetadata: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
          workspace: expect.objectContaining({ path: '/private', host: 'private-host' }),
        }) }),
      }),
      expect.objectContaining({ headers: expect.objectContaining(buildCurrentAccountStoredContentCompatibilityHttpHeaders()) }),
    );
    expect(credential.encryption).toBeNull();
    expect(session).not.toHaveProperty('encryptionKey');
    expect(JSON.parse(mockPost.mock.calls[0]![1].sharedMetadata.ciphertext)).not.toHaveProperty('path');
  });

  it('does not relabel a current invalid-params 400 as an old-server upgrade', async () => {
    const credential = {
      token: 'token-test',
      encryption: null,
    };
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({
          accountStoredContentCompatibility: {
            v: 1,
            minimumProtocolVersion: 2,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1',
          },
          encryption: {
            storagePolicy: 'plaintext_only',
            allowAccountOptOut: false,
            defaultAccountMode: 'plain',
          },
    })));
    mockPost.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: { error: 'invalid-params' },
      },
      message: 'Request failed with status code 400',
    });

    const api = await ApiClient.create(credential);
    const error = await api.getOrCreateSession({
      tag: 'tag-current-invalid',
      metadata: {
        path: '/private',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
      },
      state: null,
    }).catch((caught) => caught);
    expect(error).not.toMatchObject({
      code: 'client-upgrade-required',
    });
    expect(error).toMatchObject({ code: 'home_refused_session_request', response: { status: 400 } });
    expect(mockPost).toHaveBeenCalledOnce();
  });

  it('loads a layout-v1 response through the recipient-safe metadata contract', async () => {
    const credential = {
      token: 'token-test',
      accountE2eeCustody: 'historical' as const,
      encryption: {
        type: 'legacy' as const,
        secret: new Uint8Array(32).fill(7),
      },
    };

    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : String((input as { url?: unknown })?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
              },
              encryption: {
                storagePolicy: 'plaintext_only',
                allowAccountOptOut: false,
                defaultAccountMode: 'e2ee',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    const responseTuple = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: credential,
      accountEncryptionMode: 'plain',
      metadata: {
        path: '/private/workspace',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
      },
      agentState: null,
      storedContentMode: 'plain',
    });
    mockPost.mockImplementation(async () => ({
      data: {
        session: {
          id: 'session-layout-v1',
          seq: 1,
          encryptionMode: 'plain',
          metadata: JSON.stringify({
            v: 1,
            summary: {
              text: 'Recipient-safe summary',
              updatedAt: 10,
            },
          }),
          ownerMetadata: responseTuple.ownerMetadata,
          metadataLayoutVersion: 1,
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    }));

    const api = await ApiClient.create(credential);
    const session = await api.getOrCreateSession({
      tag: 'tag-layout-v1',
      metadata: {
        path: '/private/workspace',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
      },
      state: null,
    });
    if (!session) throw new Error('Expected layout-v1 session response');

    expect(session).toMatchObject({
      metadataLayoutVersion: 1,
      metadata: {
        path: '/private/workspace',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
        summary: {
          text: 'Recipient-safe summary',
          updatedAt: 10,
        },
      },
    });
    expect(session.ownerMetadataEnvelope).toEqual(
      responseTuple.ownerMetadata,
    );
    expect(session.ownerMetadata).toMatchObject({
      v: 1,
      workspace: {
        path: '/private/workspace',
        host: 'private-host',
      },
    });
    expect(session.metadata).not.toHaveProperty('ownerMetadata');
  });

  it.each([
    { lostReceipt: false, inPlace: false }, { lostReceipt: true, inPlace: false }, { lostReceipt: false, inPlace: true },
  ])('rejects a conflicting Session rejoin (lostReceipt=$lostReceipt, inPlace=$inPlace)', async ({ lostReceipt, inPlace }) => {
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS', '0');
    const accountId = 'requester';
    const credential = {
      token: inPlace ? `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` : 'token-test',
      encryption: null,
    };
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: 'manual:correspondence-conflict',
    });
    const managedCreation = { homeId: 'home-1', managedId: 'managed-1',
      controller: { machineId: 'controller-1', installationId: 'installation-1' } };
    const buildCorrespondence = (directory: string) =>
      SessionCreationCorrespondenceV1Schema.parse({
        v: 1,
        sessionCreationTag,
        recipe: {
          execution: { machineId: 'machine-1', directory: { kind: 'path', path: directory } },
          ...(inPlace ? { inPlaceWorkspace: { v: 2, kind: 'managed', serverId: managedCreation.homeId,
            workspaceId: 'workspace-1', managedId: managedCreation.managedId, controller: managedCreation.controller,
            rootPath: directory } } : { managedCreation }),
          organization: { folderId: null, tagIds: [] },
          agentTarget: {
            kind: 'agent',
            identity: { pluginId: 'example.external-agent', localId: 'external' },
          },
          modelSelection: null,
          profileId: null,
          requestedPermissionMode: null,
          agentModeId: null,
          configuration: null,
          connectedServices: null,
          capabilitySelection: null,
          transcriptStorage: null,
          terminal: null,
          agentSessionStartupInstructionsMarkerV1: null,
          checkout: null,
        },
      });
    const admittedCorrespondence = buildCorrespondence('/workspace/admitted');
    const existingCorrespondence = buildCorrespondence('/workspace/existing');
    const existingMetadata = {
      path: '/workspace/existing',
      host: 'private-host',
      homeDir: '/private/home',
      happyHomeDir: '/private/home/.happy',
      happyLibDir: '/private/home/.happy/lib',
      happyToolsDir: '/private/home/.happy/tools',
      sessionCreationCorrespondenceV1: existingCorrespondence,
    };
    const existingEnvelope = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: credential,
      accountEncryptionMode: 'plain',
      metadata: existingMetadata,
      agentState: null,
      storedContentMode: 'plain',
    });

    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : String((input as { url?: unknown })?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
              },
              encryption: {
                storagePolicy: 'plaintext_only',
                allowAccountOptOut: false,
                defaultAccountMode: 'plain',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    mockPost.mockResolvedValue({
      data: {
        created: false,
        organizationPlacement: { folderId: null, tagIds: [] },
        session: {
          id: 'session-existing',
          seq: 1,
          encryptionMode: 'plain',
          metadata: existingEnvelope.sharedMetadata.ciphertext,
          ownerMetadata: existingEnvelope.ownerMetadata,
          metadataLayoutVersion: 1,
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });
    if (lostReceipt) mockPost.mockRejectedValueOnce({ isAxiosError: true, code: 'ECONNRESET' });

    const admittedMetadata: Metadata & Readonly<{
      sessionCreationCorrespondenceV1: typeof admittedCorrespondence;
    }> = {
      ...existingMetadata,
      path: '/workspace/admitted',
      sessionCreationCorrespondenceV1: admittedCorrespondence,
    };
    const api = await ApiClient.create(credential);
    const keys = installationKeyPairFixture();
    const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId: managedCreation.controller.installationId, createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'),
    });
    try {
      await expect(api.getOrCreateSession({ tag: sessionCreationTag, metadata: admittedMetadata, state: null }))
        .rejects.toMatchObject({ code: 'creation_conflict' });
      expect(mockPost).toHaveBeenCalledTimes(lostReceipt ? 2 : 1);
      const [, body, config] = mockPost.mock.calls[0]!;
      expect(body.managedCreation).toEqual(inPlace ? { ...managedCreation, inPlace: true } : managedCreation);
      if (inPlace) {
        const proof = readManagedSessionBirthProofHeaderV1(config.headers[MANAGED_SESSION_BIRTH_HEADER_V1]);
        expect(proof?.machineId).toBe(managedCreation.controller.machineId);
        expect(proof && verifyMachineInstallationProof({ proof: proof.proof, publicKey: keys.publicKey,
          payload: buildManagedSessionBirthProofPayloadV1({ accountId, ...managedCreation.controller, body }) })).toBe(true);
      }
    } finally { installation.mockRestore(); }
  });

  it('signs the enrolled managed birth and reopens its committed owner envelope after rejoin', async () => {
    const homeId = 'srv_managed_birth';
    const accountId = 'requester';
    const accountSecret = new Uint8Array(32).fill(27);
    const credential = {
      token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: { type: 'legacy' as const, secret: accountSecret },
    };
    vi.stubGlobal('fetch', vi.fn(async () => serverFeaturesResponse({
      serverIdentity: { serverIdentityId: homeId },
      accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' },
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' },
    })));
    mockGet.mockResolvedValue({
      status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: 'content', updatedAt: 1, accountScopedWriteV2At: 1,
        recipientEnvelopeReadiness: { status: 'available' }, pqEnrollmentAvailable: true,
        ...await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret }),
      },
    });
    const machineId = 'managed-guest';
    const installationId = 'guest-installation';
    const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'manual:protected-managed' });
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const managedCreation = { homeId, managedId: 'managed-1', controller };
    const metadata = {
      path: '/managed/workspace', host: 'guest', homeDir: '/home/user',
      happyHomeDir: '/home/user/.happy', happyLibDir: '/home/user/.happy/lib', happyToolsDir: '/home/user/.happy/tools',
      sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({
        v: 1, sessionCreationTag: tag,
        recipe: {
          execution: { machineId, directory: { kind: 'path', path: '/managed/workspace' } },
          managedCreation, organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'example.external-agent', localId: 'external' } },
          modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
          connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
          agentSessionStartupInstructionsMarkerV1: null, checkout: null,
        },
      }),
    };
    const keys = installationKeyPairFixture();
    const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId, createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'),
    });
    type BirthBody = {
      preparedFinalSessionId: string;
      dataEncryptionKey: string;
      ownerRecipientContentPublicKeyFingerprint?: string;
      sharedMetadata: { ciphertext: string };
      ownerMetadata: ReturnType<typeof buildSessionMetadataEnvelopeFields>['ownerMetadata'];
    };
    try {
      const api = await ApiClient.create(credential);
      mockPost.mockImplementationOnce(async (_url: string, body: BirthBody, config: { headers: Record<string, string> }) => {
        expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(body.dataEncryptionKey))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        expect(body.ownerRecipientContentPublicKeyFingerprint).toMatch(/^content-public-key-sha256:[a-f0-9]{64}$/u);
        const proof = readManagedSessionBirthProofHeaderV1(config.headers[MANAGED_SESSION_BIRTH_HEADER_V1]);
        expect(proof?.machineId).toBe(machineId);
        expect(proof && verifyMachineInstallationProof({ proof: proof.proof, publicKey: keys.publicKey,
          payload: buildManagedSessionBirthProofPayloadV1({ accountId, machineId, installationId, body }) })).toBe(true);
        return { data: { created: true, session: {
          id: body.preparedFinalSessionId, seq: 1, metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
          metadataLayoutVersion: 1, metadataVersion: 1, encryptionMode: 'e2ee', agentState: null, agentStateVersion: 0,
          dataEncryptionKey: body.dataEncryptionKey, createdAt: 1, updatedAt: 1,
        } } };
      });
      const created = await api.getOrCreateSession({ tag, metadata, state: null, localBirthMachineId: machineId });
      const body: BirthBody = mockPost.mock.calls[0]![1];
      expect(body.preparedFinalSessionId).toBeTruthy();
      expect(created).toMatchObject({ id: body.preparedFinalSessionId, encryptionMode: 'e2ee' });
      if (created?.encryptionMode !== 'e2ee') throw new Error('Expected the committed encrypted Session');
      const session = {
        id: body.preparedFinalSessionId, seq: 1, metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
        metadataLayoutVersion: 1, metadataVersion: 1, encryptionMode: 'e2ee' as const, agentState: null,
        agentStateVersion: 0, dataEncryptionKey: body.dataEncryptionKey, createdAt: 1, updatedAt: 1,
      };
      // The exact receipt is gone. Rejoin and daemon attach must each open the persisted key.
      mockPost.mockResolvedValueOnce({ data: { created: false, session } });
      await expect(api.getOrCreateSession({ tag, metadata, state: null }))
        .resolves.toMatchObject({ id: created.id, encryptionKey: created.encryptionKey });
      expect(await buildExistingSessionAttachContext({ rawSession: session, credentials: credential, accountEncryptionMode: 'e2ee' }))
        .toMatchObject({ ok: true, attachPayload: { encryptionMode: 'e2ee' } });
      await expect(resolveExactSessionOrCredentialCryptoContext({ credentials: credential }, session.id, session))
        .resolves.toMatchObject({ mode: 'e2ee', ctx: { encryptionKey: created.encryptionKey } });
      await expect(openSessionDataEncryptionKeyForReseal({ credential, session }))
        .resolves.toMatchObject({ dataKey: created.encryptionKey });
      await expect(readSessionMetadataTupleWriterSnapshot({ credentials: credential, rawSession: session,
        accountEncryptionCurrentness: { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
          contentKeyFingerprint: 'content', updatedAt: 1, accountScopedWriteV2At: 1 },
      })).resolves.toMatchObject({ value: { metadata: { path: metadata.path } } });
    } finally { installation.mockRestore(); }
  });

  it('creates encrypted fresh sessions on layout 1 without exposing owner metadata in the shared envelope', async () => {
    const credential = {
      token: 'token-test',
      encryption: {
        type: 'legacy' as const,
        secret: new Uint8Array(32).fill(7),
      },
    };
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string'
        ? input
        : String((input as { url?: unknown })?.url ?? input);
      if (url.endsWith('/v1/features')) {
        return serverFeaturesResponse({
              accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
              },
              encryption: {
                storagePolicy: 'required_e2ee',
                allowAccountOptOut: false,
                defaultAccountMode: 'e2ee',
              },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    mockGet.mockResolvedValue({
      status: 200,
      data: {
        mode: 'e2ee',
        version: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: 'content-fingerprint',
        updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'available' },
      },
    });

    mockPost.mockImplementation(async (_url: string, body: any) => {
      expect(body.metadataLayoutVersion).toBe(1);
      const resourceKey = await openResourceDataKey({ credentials: credential, mode: 'e2ee', purpose: 'session', dataEncryptionKey: body.dataEncryptionKey });
      if (resourceKey.mode !== 'e2ee') throw new Error('Expected the submitted Session recipient key envelope to open');
      const sharedMetadata = decrypt(
        resourceKey.dataKey,
        'dataKey',
        decodeBase64(body.sharedMetadata.ciphertext),
      );
      expect(sharedMetadata).toMatchObject({
        v: 1,
      });
      expect(sharedMetadata).not.toHaveProperty('path');
      expect(sharedMetadata).not.toHaveProperty('codexSessionId');
      expect(body.ownerMetadata).toMatchObject({ t: 'encrypted' });
      const display = SessionDisplayProjectionV1Schema.parse(body.displayProjectionV1);
      expect(display).toMatchObject({ v: 1, sourceMetadataVersion: 0, metadataLayoutVersion: 1 });
      const sharedDisplay = openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'e2ee', envelope: display.shared,
        decryptPayload: value => decrypt(resourceKey.dataKey, 'dataKey', decodeBase64(value)) });
      const ownerDisplay = openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: display.owner,
        material: { type: 'legacy', secret: credential.encryption.secret } });
      expect(sharedDisplay.ok).toBe(true);
      expect(ownerDisplay.ok).toBe(true);
      expect(JSON.stringify(sharedDisplay)).not.toContain('/private/e2ee');
      expect(JSON.stringify(sharedDisplay)).not.toContain('codex-private');
      expect(JSON.stringify(ownerDisplay)).toContain('/private/e2ee');
      expect(decrypt(
        resourceKey.dataKey,
        'dataKey',
        decodeBase64(body.agentState),
      )).toMatchObject({
        completedRequests: {
          permission_1: {
            arguments: { command: 'git status' },
          },
        },
      });

      return {
        data: {
          session: {
            id: 'session-e2ee-layout-v1',
            seq: 1,
            // Layout 1 must carry an authenticated owner/recipient projection.
            // This owner response uses the canonical released owner marker.
            share: null,
            encryptionMode: 'e2ee',
            metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata,
            metadataLayoutVersion: 1,
            metadataVersion: 1,
            agentState: body.agentState,
            agentStateVersion: 1,
            dataEncryptionKey: body.dataEncryptionKey,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
      };
    });

    const api = await ApiClient.create(credential);
    const session = await api.getOrCreateSession({
      tag: 'tag-e2ee-layout-v1',
      metadata: {
        path: '/private/e2ee',
        host: 'private-host',
        homeDir: '/private/home',
        happyHomeDir: '/private/home/.happy',
        happyLibDir: '/private/home/.happy/lib',
        happyToolsDir: '/private/home/.happy/tools',
        flavor: 'codex',
        codexSessionId: 'codex-private',
      },
      state: {
        completedRequests: {
          permission_1: {
            tool: 'Bash',
            kind: 'permission',
            arguments: { command: 'git status' },
            createdAt: 1,
            completedAt: 2,
            status: 'approved',
          },
        },
      },
    });

    expect(session).toMatchObject({
      metadataLayoutVersion: 1,
      metadata: {
        path: '/private/e2ee',
        codexSessionId: 'codex-private',
      },
    });
  });
});
