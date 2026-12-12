import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import * as remoteAlerts from '@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts';
import { readMessageReactionsForTargetsInTx, readPublicShareGuestReactionsForTargetsInTx } from '@/app/expressions/messageReactions';

describe('Remote-alert skip and exact reaction target reads on SQLite', () => {
    let harness: LightSqliteHarness;
    const auth = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w49a-alert-reaction-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SHARING__SESSION_ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('skips scheduleSessionActivityRemoteAlerts on personal owner human_message while preserving collaborator and follower alerts', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const collaborator = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const follower = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const personalSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const sharedSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: sharedSession.id,
                createdByAccountId: owner.id,
                accountId: collaborator.id,
                accessLevel: 'edit',
                canApprovePermissions: false,
            },
        });

        const alertSpy = vi.spyOn(remoteAlerts, 'scheduleSessionActivityRemoteAlerts').mockImplementation(() => {});
        try {
            // 1. Personal owner human_message with 0 external followers -> 0 remote alert calls!
            const personalWrite = await createSessionMessage({
                actorUserId: owner.id,
                sessionId: personalSession.id,
                inputAdmission: 'authenticatedAccount',
                authentication: auth,
                localId: `w49a-personal-${randomUUID()}`,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'owner solo post' } } },
            });
            expect(personalWrite.ok).toBe(true);
            expect(alertSpy).not.toHaveBeenCalled();

            // 2. Collaborator human_message on shared session -> owner IS an external candidate -> scheduled!
            const collabWrite = await createSessionMessage({
                actorUserId: collaborator.id,
                sessionId: sharedSession.id,
                inputAdmission: 'authenticatedAccount',
                authentication: auth,
                localId: `w49a-collab-${randomUUID()}`,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'collab post' } } },
            });
            expect(collabWrite.ok).toBe(true);
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(alertSpy).toHaveBeenCalledWith(expect.objectContaining({
                sessionId: sharedSession.id,
                event: 'human_message',
                sourceAccountId: collaborator.id,
            }));

            // 3. Owner human_message on session with an active external follower -> scheduled!
            alertSpy.mockClear();
            await db.accountSessionFollow.create({
                data: {
                    accountId: follower.id,
                    sessionId: personalSession.id,
                    following: true,
                    hasPersistentFollow: true,
                },
            });
            const followedWrite = await createSessionMessage({
                actorUserId: owner.id,
                sessionId: personalSession.id,
                inputAdmission: 'authenticatedAccount',
                authentication: auth,
                localId: `w49a-followed-${randomUUID()}`,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'owner with follower' } } },
            });
            expect(followedWrite.ok).toBe(true);
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(alertSpy).toHaveBeenCalledWith(expect.objectContaining({
                sessionId: personalSession.id,
                event: 'human_message',
                sourceAccountId: owner.id,
            }));
        } finally {
            alertSpy.mockRestore();
        }
    });

    it('submitSessionActivityRemoteAlerts skips AccountPushToken lookup when only sourceAccountId is a candidate', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.accountPushToken.create({ data: { accountId: owner.id, token: `ExponentPushToken[${randomUUID()}]` } });

        let pushTokenReads = 0;
        const stop = observeSqliteRequests({
            before: (request) => {
                if (request.model === 'AccountPushToken') pushTokenReads += 1;
            },
        });
        try {
            const alerted = await remoteAlerts.submitSessionActivityRemoteAlerts({
                sessionId: session.id,
                event: 'human_message',
                committedMessage: { domain: 'session_transcript', seq: 1 },
                sourceAccountId: owner.id,
            });
            expect(alerted).toEqual([]);
            expect(pushTokenReads).toBe(0);
        } finally {
            stop();
        }
    });

    it('reads Account and guest reactions with one bind per distinct message target', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const messages = await Promise.all(
            Array.from({ length: 5 }, (_, idx) => db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: idx + 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `m${idx}` } } },
                },
            })),
        );
        for (const msg of [messages[0]!, messages[3]!]) {
            const body = { kind: 'unicode' as const, emoji: '👍' };
            const equalityToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'session_message', targetId: msg.id, actorId: owner.id },
                body,
                null,
            );
            await db.messageReaction.create({
                data: {
                    targetKind: 'session_message',
                    targetId: msg.id,
                    actorId: owner.id,
                    equalityToken,
                    encryptedPayload: { t: 'plain', v: body },
                },
            });
        }

        const targetIds = messages.map(message => message.id);
        const requestedIds = [...targetIds, messages[0]!.id];
        const reads: unknown[] = [];
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (action === 'findMany' && (model === 'MessageReaction' || model === 'PublicShareGuestReaction')) {
                reads.push(args);
            }
        } });
        const facts = await (async () => {
            try {
                await readPublicShareGuestReactionsForTargetsInTx(db, requestedIds);
                return await readMessageReactionsForTargetsInTx(db, 'session_message', requestedIds);
            } finally {
                stop();
            }
        })();
        expect(reads).toEqual([
            expect.objectContaining({ where: { targetId: { in: targetIds } } }),
            expect.objectContaining({ where: { targetKind: 'session_message', targetId: { in: targetIds } } }),
        ]);
        expect(facts.size).toBe(2);
        expect(facts.get(messages[0]!.id)).toHaveLength(1);
        expect(facts.get(messages[3]!.id)).toHaveLength(1);
        expect(facts.get(messages[1]!.id)).toBeUndefined();
    });
});
