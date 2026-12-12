import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { standardCleanup } from '@/dev/testkit';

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
});
afterEach(() => {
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
) {
  homes.answer(serverId, reactionsPath(sessionId), {
    select: (input) => {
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
    answerReactionWrite(serverId, sessionId, 'alice');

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
