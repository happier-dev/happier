import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNNER_ARTIFACT_PRODUCT } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import { EPHEMERAL_RUNNER_ARTIFACTS_PATH_V1 } from '@happier-dev/protocol/ephemeralRunner/routes';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import type {
  MessageReactionV1,
  ReactionFactV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
  createLockedEncryptedSessionByIdResponseFixture,
  createPlainSessionByIdResponseFixture,
  createPlainSessionCurrentProjectionRecordFixture,
  createSessionAccessFixture,
  createSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook, standardCleanup } from '@/dev/testkit';

const certificateBoundary = vi.hoisted(() => ({ origin: '', failRelease: false }));
vi.mock(import('@/sync/runtime/homeClientCertificates/runtime'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // This is the native certificate endpoint lease. The request owner, HTTP
    // carrier, Action executor and response projections run normally.
    async prepareHomeClientCertificateEndpoint(...args: Parameters<typeof actual.prepareHomeClientCertificateEndpoint>) {
      const [origin] = args;
      if (origin !== certificateBoundary.origin) return await actual.prepareHomeClientCertificateEndpoint(...args);
      return {
        origin,
        bindingId: 'scoped-release-test',
        endpoint: {
          leaseId: 'scoped-release-test',
          direct: true as const,
          requestUrl: (url: string) => url,
          requestHeaders: (headers: Headers) => headers,
          socketDial: (endpoint: string, extraHeaders: Readonly<Record<string, string>> = {}) => ({ endpoint, extraHeaders }),
          isListening: async () => true,
          async release() {
            if (!certificateBoundary.failRelease) return;
            certificateBoundary.failRelease = false;
            throw new Error('injected native lease release failure');
          },
        },
      };
    },
  };
});

const cleanupMessage = 'Failed to release a Home request carrier';

// Credentials, HTTP and the socket are the genuine boundaries. Authority capture, the
// Session snapshot read, key hydration, sealing and the reaction store stay real.
const homes = createHomeGovernanceHarness();
const httpBoundary = {
  ...homes,
  request: createSessionReadBatchFetchBoundary(homes.request),
};
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();
const {
  reactToSessionMessageOnHome,
  readSessionMessageReactions,
  clearSessionMessageReactions,
} = await import('./sessionMessageReactions');
const { Encryption } = await import('@/sync/encryption/encryption');
const { encodeBase64 } = await import('@/encryption/base64');
const { deriveAccountSigningPublicKey } =
  await import('@/auth/flows/challenge');

beforeEach(async () => {
  await homes.reset();
  installHomeGovernanceBoundaries(httpBoundary);
  certificateBoundary.origin = '';
  certificateBoundary.failRelease = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  clearSessionMessageReactions();
  standardCleanup();
});

const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
const reactionsPath = (sessionId: string) =>
  `/v1/sessions/${sessionId}/messages/msg-1/reactions`;

/** Echoes the written fact back, as the Home does after it commits the reaction. */
function answerReactionWrite(
  serverId: string,
  sessionId: string,
  actorId: string,
  onWrite?: () => void,
) {
  homes.answer(serverId, reactionsPath(sessionId), {
    select: (input) => {
      onWrite?.();
      const body = input as Readonly<{
        equalityToken: string;
        encryptedPayload: ReactionFactV1['encryptedPayload'];
      }>;
      return {
        body: {
          facts: [
            {
              targetKind: 'session_message',
              targetId: 'msg-1',
              actorId,
              equalityToken: body.equalityToken,
              encryptedPayload: body.encryptedPayload,
            },
          ],
          wakeStatus: 'queued',
        },
      };
    },
  });
}

async function addFocusedPlainHome() {
  // The focused Home holds a different Account; nothing about the reaction may come from it.
  return homes.addHome({
    name: 'Focused',
    serverUrl: 'https://reactions-focused.test',
    accountId: 'bob',
    currentAccount: true,
  });
}

async function addEncryptedSourceHome() {
  const secret = new Uint8Array(32).fill(81);
  const writer = await Encryption.create(secret);
  writer.configureNativeCryptoWorker({ routing: { mode: 'off' } });
  const credentials = {
    token: createAccountTokenForTests('alice'),
    secret: encodeBase64(secret),
  };
  const serverId = await homes.addHome({
    name: 'Source',
    serverUrl: 'https://reactions-source.test',
    accountId: 'alice',
    accountEncryptionMode: 'e2ee',
    credentials,
    active: false,
  });
  homes.answer(serverId, '/v1/account/encryption/currentness', {
    body: {
      ...createPlainAccountEncryptionCurrentnessFixture(),
      mode: 'e2ee',
      signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        deriveAccountSigningPublicKey(secret),
      ),
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        writer.contentDataKey,
      ),
      recipientEnvelopeReadiness: { status: 'available' },
    },
  });
  return { serverId, writer };
}

describe('reactToSessionMessageOnHome', () => {
  it('admits a present-user reaction Action on the non-focused Home and seals it with that Session key', async () => {
    await addFocusedPlainHome();
    const { serverId, writer } = await addEncryptedSourceHome();
    const sessionId = 'encrypted-source-session';
    const key = new Uint8Array(32).fill(82);
    const { ownerMetadata: _ownerMetadata, ...record } =
      createPlainSessionCurrentProjectionRecordFixture({ id: sessionId });
    await writer.initializeSessions(new Map([[sessionId, key]]), { serverId });
    const cipher = writer.getSessionEncryption(sessionId)!;
    homes.answer(serverId, `/v2/sessions/${sessionId}`, {
      body: {
        session: {
          ...record,
          encryptionMode: 'e2ee',
          metadataLayoutVersion: 0,
          metadata: await cipher.encryptRaw({
            path: '/source',
            host: 'home',
            name: 'Source',
          }),
          agentState: null,
          dataEncryptionKey: encodeBase64(
            await writer.encryptEncryptionKey(key, {
              suite: 'legacy',
              purpose: 'session',
            }),
          ),
        },
      },
    });
    const warning = vi.spyOn(console, 'warn');
    certificateBoundary.origin = 'https://reactions-source.test';
    answerReactionWrite(serverId, sessionId, 'alice', () => { certificateBoundary.failRelease = true; });

    const actionId = ActionIdSchema.safeParse('session.message.reaction.mutate');
    expect(actionId.success, 'the Session reaction has a registered Action').toBe(true);
    if (!actionId.success) throw actionId.error;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const execute = createDefaultActionExecutor().execute;
    const context = { surface: 'ui', actionCaller: { kind: 'host' }, serverId, expectedAccountId: 'alice' } as const;
    const input = {
      sessionId,
      messageId: 'msg-1',
      change: { operation: 'add', reaction },
      quote: 'Ship it?',
    };
    await expect(execute(actionId.data, input, { ...context, authority: 'account_automation' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(homes.requestsFor(reactionsPath(sessionId))).toEqual([]);
    const outcome = await execute(actionId.data, input, { ...context, authority: 'present_user' });

    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'succeeded', value: [{ actorId: 'alice', reaction }] },
    });
    const writes = homes.requestsFor(reactionsPath(sessionId));
    expect(
      writes.map((write) => [write.serverId, write.method, write.token]),
    ).toEqual([[serverId, 'PUT', createAccountTokenForTests('alice')]]);
    const body = writes[0]!.input as Readonly<{
      equalityToken: string;
      encryptedPayload: ReactionFactV1['encryptedPayload'];
      wake: { t: string };
    }>;
    expect(body.encryptedPayload.t).toBe('encrypted');
    expect(body.wake.t).toBe('encrypted');
    // Only this Home's Session key opens what was written.
    expect(
      await cipher.openMessageReaction({
        targetKind: 'session_message',
        targetId: 'msg-1',
        actorId: 'alice',
        equalityToken: body.equalityToken,
        encryptedPayload: body.encryptedPayload,
      }),
    ).toEqual(reaction);
    expect(readSessionMessageReactions({ serverId, accountId: 'alice' }, sessionId, 'msg-1')).toHaveLength(1);
    expect(warning.mock.calls.filter(([message]) => message === cleanupMessage)).toEqual([[cleanupMessage]]);
  });

  it('refuses an E2EE Session whose key is unavailable with a typed error and writes nothing', async () => {
    await addFocusedPlainHome();
    const { serverId } = await addEncryptedSourceHome();
    const locked = createSessionFixture({
      id: 'locked-session',
      encryptionMode: 'e2ee',
      encryptedContentAvailability: 'encrypted_access_pending',
      // A recipient with no published key: unlike an owner, it has no historical Account-key reader.
      access: createSessionAccessFixture('view'),
    });
    homes.answer(serverId, `/v2/sessions/${locked.id}`, {
      body: await createLockedEncryptedSessionByIdResponseFixture(locked),
    });
    answerReactionWrite(serverId, locked.id, 'alice');

    expect(
      await reactToSessionMessageOnHome({
        home: { serverId, accountId: 'alice' },
        sessionId: locked.id,
        messageId: 'msg-1',
        change: { operation: 'add', reaction },
      }),
    ).toEqual({ kind: 'failed', errorCode: 'session_content_unavailable' });
    expect(homes.requestsFor(reactionsPath(locked.id))).toEqual([]);
  });

  it('writes a plain Session reaction in plain mode on the focused Home', async () => {
    const serverId = await addFocusedPlainHome();
    const session = createSessionFixture({
      id: 'plain-session',
      encryptionMode: 'plain',
    });
    homes.answer(serverId, `/v2/sessions/${session.id}`, {
      body: createPlainSessionByIdResponseFixture(session),
    });
    answerReactionWrite(serverId, session.id, 'bob');

    expect(
      await reactToSessionMessageOnHome({
        home: { serverId },
        sessionId: session.id,
        messageId: 'msg-1',
        change: { operation: 'add', reaction },
      }),
    ).toMatchObject({
      kind: 'succeeded',
      value: [{ actorId: 'bob', reaction }],
    });
    const writes = homes.requestsFor(reactionsPath(session.id));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.input).toMatchObject({
      encryptedPayload: { t: 'plain', v: reaction },
      wake: { t: 'plain' },
    });
  });

  it('refuses to act as a different Account than the viewer saw on that Home', async () => {
    const serverId = await addFocusedPlainHome();
    const session = createSessionFixture({
      id: 'plain-session',
      encryptionMode: 'plain',
    });
    homes.answer(serverId, `/v2/sessions/${session.id}`, {
      body: createPlainSessionByIdResponseFixture(session),
    });
    answerReactionWrite(serverId, session.id, 'bob');

    expect(
      await reactToSessionMessageOnHome({
        home: { serverId, accountId: 'mallory' },
        sessionId: session.id,
        messageId: 'msg-1',
        change: { operation: 'add', reaction },
      }),
    ).toEqual({ kind: 'failed', errorCode: 'session_content_unavailable' });
    expect(homes.requestsFor(reactionsPath(session.id))).toEqual([]);
    expect(homes.requestsFor(`/v2/sessions/${session.id}`)).toEqual([]);
  });

  it('skips the pre-action Session read when the already-admitted encryptionMode is supplied', async () => {
    const serverId = await addFocusedPlainHome();
    const sessionId = 'plain-loaded-session';
    answerReactionWrite(serverId, sessionId, 'bob');

    expect(
      await reactToSessionMessageOnHome({
        home: { serverId, accountId: 'bob' },
        sessionId,
        messageId: 'msg-1',
        encryptionMode: 'plain',
        change: { operation: 'add', reaction },
      }),
    ).toMatchObject({
      kind: 'succeeded',
      value: [{ actorId: 'bob', reaction }],
    });
    expect(homes.requestsFor(`/v2/sessions/${sessionId}`)).toEqual([]);
    expect(homes.requestsFor(reactionsPath(sessionId))).toHaveLength(1);
  });
});


describe('completed requests on a secondary Home with a failed carrier release', () => {
  async function addSecondaryPlainHome() {
    await addFocusedPlainHome();
    certificateBoundary.origin = 'https://scoped-release-source.test';
    const serverId = await homes.addHome({
      name: 'Source', serverUrl: certificateBoundary.origin, accountId: 'alice', active: false,
    });
    return { serverId, accountId: 'alice' };
  }

  it.each(['catalog', 'typed failure'] as const)('shows the Temporary computer %s and reports cleanup separately', async (outcome) => {
    const scope = await addSecondaryPlainHome();
    const warning = vi.spyOn(console, 'warn');
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { useTemporaryComputerAvailability } = await import('@/components/sessions/new/hooks/useTemporaryComputerAvailability');
    const savedProfile = getServerProfileById(scope.serverId)!;
    const profile = { ...savedProfile, homeConnectionDescriptor: {
      v: 1 as const, homeServerIdentityId: 'srv_home_secondary',
      canonicalServerUrl: savedProfile.serverUrl, revision: 1,
      endpoints: [{ kind: 'https' as const, url: savedProfile.serverUrl }],
    } };
    const features = createRootLayoutFeaturesResponse();
    for (const feature of ['sessions', 'machines', 'sessions.drafts', 'sessions.ephemeralRunner'] as const) {
      expect(tryWriteServerEnabledBitInPlace(features, feature, true)).toBe(true);
    }
    homes.answer(scope.serverId, '/v1/features', { body: features });
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });

    const publicationFailure = { reason: 'upstream', status: 503 } as const;
    const artifact = {
      identity: { product: RUNNER_ARTIFACT_PRODUCT, version: '0.3.0', target: 'linux-x64', sha256: 'c'.repeat(64) },
      channel: 'stable', url: 'https://artifact.test/runner.tar.gz',
      checksumsUrl: 'https://artifact.test/checksums.txt', checksumsSignatureUrl: 'https://artifact.test/checksums.txt.minisig',
      sizeBytes: 123, entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 100, mode: 0o755 }],
    };
    homes.answer(scope.serverId, EPHEMERAL_RUNNER_ARTIFACTS_PATH_V1, { select: () => {
      certificateBoundary.failRelease = true;
      return outcome === 'catalog'
        ? { body: { status: 'available', artifacts: [artifact] } }
        : { status: 503, body: { error: 'runner_artifact_publication_unavailable', publicationFailure } };
    } });

    const hook = await renderHook(() => useTemporaryComputerAvailability({
      serverId: scope.serverId, accountScope: scope, profile, interactive: true,
    }));
    try {
      await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject(outcome === 'catalog'
        ? { status: 'available', artifacts: [artifact] }
        : { status: 'unavailable', reason: 'unavailable', publicationFailure }));
      expect(warning.mock.calls.filter(([message]) => message === cleanupMessage)).toEqual([[cleanupMessage]]);
    } finally {
      await hook.unmount();
    }
  });

  it('keeps the typed read-state conflict and its viewer details when release fails', async () => {
    const scope = await addSecondaryPlainHome();
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const connection = await restoreServerAccountForTest({
      serverUrl: 'https://reactions-focused.test', accountId: 'bob',
      credentials: { token: createAccountTokenForTests('bob', { currentAccount: true }) },
      request: httpBoundary.request,
    });
    (await import('@/utils/system/runtimeFetch')).setRuntimeFetch(httpBoundary.request);
    const warning = vi.spyOn(console, 'warn');
    const viewer = {
      latestFailureSeq: null, readState: { state: 'not_started' },
      relevance: { relevant: false, reasons: [] },
      attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
      follow: { follows: false, notificationLevel: null },
      notification: { level: 'none', source: 'none' },
    };
    const path = '/v2/sessions/untracked/read-state';
    homes.answer(scope.serverId, `POST ${path}`, { select: () => {
      certificateBoundary.failRelease = true;
      return { status: 409, body: { error: 'session_not_tracked', viewer } };
    } });
    const { sessionReadStateAction } = await import('./sessionReadStateAction');
    try {
      const result = await sessionReadStateAction({
        context: { surface: 'ui', authority: 'present_user' },
        actionId: 'session.read_state.set', input: { sessionId: 'untracked', state: 'read' }, serverId: scope.serverId,
      });
      expect(homes.requestsFor(path)).toHaveLength(1);
      expect(result).toEqual({
        ok: false, error: 'session_not_tracked', errorCode: 'session_not_tracked', details: { viewer },
      });
      expect(warning.mock.calls.filter(([message]) => message === cleanupMessage)).toEqual([[cleanupMessage]]);
    } finally {
      await connection.dispose();
    }
  });
});
