import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';

import { createEnvKeyScope } from '@/testkit/env/envScope';

function createLegacyCredentials() {
  return {
    token: 'token-1',
    encryption: {
      type: 'legacy' as const,
      secret: new Uint8Array(32).fill(1),
    },
  };
}

function createTokenOnlyCredentials() {
  return {
    token: 'token-1',
    encryption: null,
  };
}

const plainAccountEncryptionCurrentness = {
  mode: 'plain' as const,
  version: 1,
  signingKeyFingerprint: null,
  contentKeyFingerprint: null,
  updatedAt: 1,
};

describe('sessionControl.sessionsHttp authentication status handling', () => {
  let envScope = createEnvKeyScope(['HAPPIER_SERVER_URL']);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(['HAPPIER_SERVER_URL']);
    vi.restoreAllMocks();
    vi.resetModules();
    vi.doUnmock('@/api/session/resolveSessionCreateEncryptionMode');
    vi.unstubAllGlobals();
  });

  it.each([
    { status: 401, phase: 'verification_purpose' },
    { status: 403, phase: 'effect_family' },
  ] as const)('keeps a signed archive refusal definite and sends one request (%j)', async ({ status, phase }) => {
    const { archiveSession } = await import('./sessionsHttp');
    const send = vi.spyOn(axios, 'post').mockResolvedValueOnce({
      status,
      data: { error: status === 401 ? 'invalid_token' : 'credential_scope_denied', authorizationRefusal: phase },
    });
    await expect(archiveSession({
      token: 'unused-bearer',
      sessionId: 'session',
      resolveAuthorizationHeaders: () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'fixture' }),
    })).rejects.toMatchObject({
      errorCode: 'action_forbidden',
      error: phase === 'verification_purpose' ? expect.stringMatching(/^Home refused a request outside the scope of this approved Action\./)
          : `action_forbidden (home_signed_authorization_rejected:${phase})`,
      failureCause: { phase: `home.authorization.${phase}`, httpStatus: status },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('throws a stable auth status error for fetchSessionById', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.resetModules();
    const { fetchSessionById } = await import('./sessionsHttp');

    vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 401, data: {} } as never);

    await expect(fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' })).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });
  });

  it('retains the Home refusal when a Session metadata patch needs authentication', async () => {
    const { patchSessionMetadata } = await import('./sessionsHttp');
    vi.spyOn(axios, 'patch').mockResolvedValueOnce({
      status: 403, data: { error: 'session_access_authentication_required' },
    });

    await expect(patchSessionMetadata({ token: 'token-1', sessionId: 'sess-1', ciphertext: 'ciphertext', expectedVersion: 1 }))
      .rejects.toMatchObject({ response: { status: 403 }, code: 'session_access_authentication_required' });
  });

  it('throws a stable auth status error for fetchSessionsPage', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.resetModules();
    const { fetchSessionsPage } = await import('./sessionsHttp');

    vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 403, data: {} } as never);

    await expect(fetchSessionsPage({ token: 'token-1', limit: 10 })).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 403 },
      code: 'not_authenticated',
    });
  });

  it('throws a stable auth status error for commitSessionStoredMessage without losing session-not-found semantics', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.resetModules();
    const { commitSessionStoredMessage } = await import('./sessionsHttp');

    vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 401, data: {} } as never);

    await expect(
      commitSessionStoredMessage({
        token: 'token-1',
        sessionId: 'sess-1',
        content: { t: 'plain', v: { type: 'user', text: 'hi' } },
        localId: 'local-1',
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });

    vi.restoreAllMocks();
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 404, data: {} } as never);

    await expect(
      commitSessionStoredMessage({
        token: 'token-1',
        sessionId: 'sess-1',
        content: { t: 'plain', v: { type: 'user', text: 'hi' } },
        localId: 'local-2',
      }),
    ).rejects.toMatchObject({
      message: 'Session not found',
      code: 'session_not_found',
    });

    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('throws a stable auth status error for getOrCreateSessionByTag', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(async () => ({
        status: 'resolved',
        desiredSessionEncryptionMode: 'plain',
        accountEncryptionCurrentness: plainAccountEncryptionCurrentness,
        accountWritePolicy: admitAccountWritePolicy(plainAccountEncryptionCurrentness),
        serverSupportsFeatureSnapshot: true,
      })),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');

    vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 401, data: {} } as never);

    await expect(
      getOrCreateSessionByTag({
        credentials: createLegacyCredentials(),
        tag: 'tag-1',
        metadata: { path: '/private/project', host: 'private-host' },
        agentState: null,
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });
  });

  it('surfaces the wrapped transport failure when the Account currentness preflight is unavailable', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    const { AccountEncryptionCurrentnessUnavailableError } = await import('@/api/client/connectedServiceCredentialApi');
    const { createHttpStatusError } = await import('@/api/client/httpStatusError');
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(async () => ({
        status: 'currentness_unavailable',
        error: new AccountEncryptionCurrentnessUnavailableError(
          'Account encryption currentness is unavailable (401)',
          undefined,
          { cause: createHttpStatusError(401, 'Account encryption currentness is unavailable (401)', 'not_authenticated') },
        ),
      })),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');
    const post = vi.spyOn(axios, 'post');

    // An unavailable currentness is never reinterpreted as a Plain Account: the
    // transport failure it wraps is what the caller classifies.
    await expect(
      getOrCreateSessionByTag({
        credentials: createLegacyCredentials(),
        tag: 'tag-currentness-unavailable',
        metadata: { path: '/private/project', host: 'private-host' },
        agentState: null,
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('does not POST a tagged Session when the server is too old for current stored content', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(async () => {
        throw Object.assign(new Error('server is too old'), {
          code: 'client-upgrade-required' as const,
          retryable: false as const,
          decision: 'server-too-old' as const,
        });
      }),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');
    const post = vi.spyOn(axios, 'post');

    await expect(getOrCreateSessionByTag({
      credentials: createTokenOnlyCredentials(),
      tag: 'tag-old-server',
      metadata: { path: '/private/project', host: 'private-host' },
      agentState: null,
    })).rejects.toMatchObject({
      code: 'client-upgrade-required',
      retryable: false,
      decision: 'server-too-old',
    });
    expect(post).not.toHaveBeenCalled();
  }, 120_000);

  it('does not relabel a current invalid-params 400 as an old-server upgrade', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(async () => ({
        status: 'resolved',
        desiredSessionEncryptionMode: 'plain',
        accountEncryptionCurrentness: plainAccountEncryptionCurrentness,
        accountWritePolicy: admitAccountWritePolicy(plainAccountEncryptionCurrentness),
        serverSupportsFeatureSnapshot: true,
      })),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');
    const post = vi.spyOn(axios, 'post').mockResolvedValueOnce({
      status: 400,
      data: { error: 'invalid-params' },
    } as never);

    const error = await getOrCreateSessionByTag({
      credentials: createTokenOnlyCredentials(),
      tag: 'tag-current-invalid',
      metadata: { path: '/private/project', host: 'private-host' },
      agentState: null,
    }).catch((caught) => caught);
    expect(error).not.toMatchObject({
      code: 'client-upgrade-required',
    });
    expect(post).toHaveBeenCalledOnce();
  }, 120_000);

  it('returns exact create-or-load truth while accepting released responses that omit it', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(async () => ({
        status: 'resolved',
        desiredSessionEncryptionMode: 'plain',
        accountEncryptionCurrentness: plainAccountEncryptionCurrentness,
        accountWritePolicy: admitAccountWritePolicy(plainAccountEncryptionCurrentness),
        serverSupportsFeatureSnapshot: true,
      })),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');
    const session = {
      id: 'session-1',
      seq: 0,
      createdAt: 1,
      updatedAt: 1,
      active: true,
      activeAt: 1,
      metadata: '{}',
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      dataEncryptionKey: null,
      encryptionMode: 'plain',
    };
    const post = vi.spyOn(axios, 'post')
      .mockResolvedValueOnce({ status: 200, data: { session, created: false } } as never)
      .mockResolvedValueOnce({ status: 200, data: { session } } as never);

    const input = {
      credentials: createTokenOnlyCredentials(),
      tag: 'tag-1',
      metadata: { path: '/private/project', host: 'private-host' },
      agentState: null,
    };
    await expect(getOrCreateSessionByTag(input)).resolves.toMatchObject({ created: false });
    await expect(getOrCreateSessionByTag(input)).resolves.toMatchObject({ created: true });
    expect(post).toHaveBeenCalledTimes(2);
    for (const call of post.mock.calls) {
      const requestBody = call[1] as Readonly<{
        metadataLayoutVersion: 1;
        sharedMetadata: Readonly<{ ciphertext: string }>;
        ownerMetadata: Readonly<{
          t: 'plain';
          v: Readonly<Record<string, unknown>>;
        }>;
        agentState: null;
      }>;
      expect(requestBody).toMatchObject({
        metadataLayoutVersion: 1,
        agentState: null,
        ownerMetadata: {
          t: 'plain',
          v: {
            workspace: {
              path: '/private/project',
              host: 'private-host',
            },
          },
        },
      });
      expect(JSON.parse(requestBody.sharedMetadata.ciphertext))
        .not.toHaveProperty('path');
    }
  });

  it('revalidates a caller commit precondition after asynchronous create preparation', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    let releasePreparation!: () => void;
    vi.doMock('@/api/session/resolveSessionCreateEncryptionMode', () => ({
      resolveSessionCreateEncryptionMode: vi.fn(
        async () => await new Promise((resolve) => {
          releasePreparation = () => resolve({
            status: 'resolved',
            desiredSessionEncryptionMode: 'plain',
            accountEncryptionCurrentness: plainAccountEncryptionCurrentness,
            accountWritePolicy: admitAccountWritePolicy(plainAccountEncryptionCurrentness),
            serverSupportsFeatureSnapshot: true,
          });
        }),
      ),
    }));
    vi.resetModules();
    const { getOrCreateSessionByTag } = await import('./sessionsHttp');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({
      status: 200,
      data: {
        session: {
          id: 'session-created-after-retirement',
          seq: 0,
          createdAt: 1,
          updatedAt: 1,
          active: true,
          activeAt: 1,
          metadata: '{}',
          metadataVersion: 0,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
        },
        created: true,
      },
    } as never);
    let shouldCommit = true;
    const pending = getOrCreateSessionByTag({
      credentials: createLegacyCredentials(),
      tag: 'tag-1',
      metadata: { path: '/private/project', host: 'private-host' },
      agentState: null,
      shouldCommit: () => shouldCommit,
    });
    await vi.waitFor(() => {
      expect(typeof releasePreparation).toBe('function');
    });

    shouldCommit = false;
    releasePreparation();

    await expect(pending).rejects.toThrow('Session creation commit precondition failed');
    expect(post).not.toHaveBeenCalled();
  }, 120_000);

  it('keeps archive domain errors distinct while normalizing auth failures', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    vi.resetModules();
    const { archiveSession } = await import('./sessionsHttp');

    vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 401, data: {} } as never);

    const authError = await archiveSession({ token: 'token-1', sessionId: 'sess-1' }).catch((error) => error);
    expect(authError).toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });

    vi.restoreAllMocks();
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 409, data: {} } as never);

    await expect(archiveSession({ token: 'token-1', sessionId: 'sess-1' })).rejects.toMatchObject({
      message: 'Cannot archive an active session',
      code: 'session_active',
    });
  });

  it('retains the pending physical Stop when Archive is recorded on an offline Machine', async () => {
    vi.resetModules();
    const { setSessionArchivedStateById } = await import('../../services/sessionArchivedStateById');
    const stopOutcome = { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' };
    vi.spyOn(axios, 'post').mockResolvedValueOnce({
      status: 200, data: { success: true, archivedAt: 1234, stopOutcome },
    });

    await expect(setSessionArchivedStateById({ token: 'token-1', sessionId: 'sess-1', archived: true }))
      .resolves.toEqual({ archivedAt: 1234, stopOutcome });
  }, 120_000);

  it('does not treat an unclassified archive server error as proof that the mutation failed', async () => {
    vi.resetModules();
    const { archiveSession, unarchiveSession } = await import('./sessionsHttp');
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 500, data: { error: 'private server diagnostic' } });
    const results = await Promise.allSettled([
      archiveSession({ token: 'token-1', sessionId: 'sess-1' }),
      unarchiveSession({ token: 'token-1', sessionId: 'sess-1' }),
    ]);
    expect(results).toMatchObject([
      { status: 'rejected', reason: { code: 'outcome_unknown' } },
      { status: 'rejected', reason: { code: 'outcome_unknown' } },
    ]);
  });
});
