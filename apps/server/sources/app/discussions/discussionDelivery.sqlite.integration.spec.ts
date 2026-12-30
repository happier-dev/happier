import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { inTx } from '@/storage/inTx';
import { admitDiscussionFollowAddressingInTx, observeDiscussionFollowSourcesInTx } from '@/app/session/follow/discussionFollowSource';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputRequestV1Schema, withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { enqueuePendingMessageByAuthenticatedMachine } from '@/app/session/pending/pendingMessageService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { inviteDiscussionParticipant } from './accessService';
import { readDiscussionMessages } from './queries';
import { projectDiscussionMessageDeliveriesInTx } from './deliveryProjection';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';

const authentication = createPresentUserSessionAccessAuthentication();
const document = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });

describe('Discussion delivery custody (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-discussion-delivery-', env: {
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('reads each custody table once for an addressed Ask page', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Custody costs' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: document('Start') }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        await db.sessionFollowEdge.create({ data: { destinationSessionId: session.id, sourceDiscussionId: discussionId,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId }),
            relation: 'follower', policyJson: '{"preset":"important"}', deliveredTranscriptSeq: 0 } });
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const reads: string[] = [];
        onDbClientQuery(client, ({ query }) => {
            const table = /^SELECT\b.*?\bFROM\s+(?:`[^\s]+`\.)?`(SessionPendingMessage|SessionMessage|SessionFollowEdge)`/is.exec(query)?.[1];
            if (table) reads.push(table);
            if (/^SELECT\b.*?\bFROM\s+"Session"/is.test(query)) reads.push('Session');
        });
        try {
            const [message] = await client.$transaction(tx => projectDiscussionMessageDeliveriesInTx(tx, [{
                ...created.value.firstMessage, addressingV1: { throughSeq: 1, participantSessionIds: [session.id] },
            }]));
            expect(message?.participantDeliveryV1).toEqual([{ participantSessionId: session.id, disposition: 'pending' }]);
            expect(reads.sort()).toEqual(['Session', 'SessionFollowEdge', 'SessionMessage', 'SessionPendingMessage']);
        } finally {
            await client.$disconnect();
        }
    });

    it('keeps every addressed receiver across the portable database bind boundary', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Many receivers' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: document('Start') }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const sessions = Array.from({ length: 1000 }, () => ({ id: `c${randomUUID().replaceAll('-', '').slice(0, 23)}`,
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain' as const, metadata: '{}' }));
        await db.session.createMany({ data: sessions });
        await db.sessionFollowEdge.createMany({ data: sessions.map(session => ({ destinationSessionId: session.id,
            sourceDiscussionId: discussionId, sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId }),
            relation: 'follower', policyJson: '{"preset":"important"}', deliveredTranscriptSeq: 0 })) });
        const participantSessionIds = sessions.map(session => session.id);
        // Execute the projection through the normal transaction owner against the SQLite database.
        const [message] = await inTx(tx => projectDiscussionMessageDeliveriesInTx(tx, [{
            ...created.value.firstMessage, addressingV1: { throughSeq: 1, participantSessionIds },
        }]));
        const deliveries = message?.participantDeliveryV1 ?? [];
        expect(deliveries).toHaveLength(participantSessionIds.length);
        expect(new Map(deliveries.map(delivery => [delivery.participantSessionId, delivery.disposition])))
            .toEqual(new Map(participantSessionIds.map(sessionId => [sessionId, 'pending'])));
    });

    it('projects pending custody on an initial addressed question and its idempotent create response', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: session.id } }] };
        const input = { authentication, actorAccountId: owner.id, request: buildDiscussionMutationRequestBodyV1({ kind: 'create',
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Initial delivery' } },
            participants: [{ kind: 'session', sessionId: session.id }],
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                mentionedAccountIds: [], mentionedSessionIds: [session.id] } }) };
        const created = await createDiscussion(input);
        expect.soft(created).toMatchObject({ ok: true, value: { firstMessage: {
            participantDeliveryV1: [{ participantSessionId: session.id, disposition: 'pending' }] } } });
        expect(await createDiscussion(input)).toMatchObject({ ok: true, value: { firstMessage: {
            participantDeliveryV1: [{ participantSessionId: session.id, disposition: 'pending' }] } } });
    });

    it.each(['client_start', 'authentication'] as const)('keeps an unaccepted ask visible and retries the exact original without another message (%s)', async phase => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [colleague.id]);
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Delivery' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: document('Start') }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: session.id }, answerPolicy: 'drafts_for_approval' } })).toMatchObject({ ok: true });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'account', accountId: colleague.id } } })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { latestTurnStatus: 'failed',
            lastRuntimeIssue: JSON.stringify({ v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'agent_session_error', occurredAt: 2,
                failureCause: { phase, failureReason: 'unclassified_provider_error', providerErrorCode: 1 } }) } });
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: session.id } },
            { t: 'text' as const, text: 'Please inspect this' }] };
        const input = { authentication, actorAccountId: owner.id, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(), content: { t: 'plain', v: content },
                authoredContent: content, mentionedAccountIds: [], mentionedSessionIds: [session.id] }) };
        const posted = await postDiscussionMessage(input);
        if (!posted.ok) throw new Error(posted.error);
        const pending = [{ participantSessionId: session.id, disposition: 'pending' }];
        const held = [{ participantSessionId: session.id, disposition: 'held', code: 'session_input_target_unavailable' }];
        expect.soft(posted.value.message.participantDeliveryV1).toEqual(held);
        // A refused enqueue has no accepted Pending row: the committed original
        // and unacknowledged Follow frontier are its durable recovery authority.
        expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
        const page = await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId });
        if (!page.ok) throw new Error(page.error);
        expect.soft(page.value.messages.find(message => message.id === posted.value.message.id)?.participantDeliveryV1).toEqual(held);
        const colleaguePage = await readDiscussionMessages({ authentication, actorAccountId: colleague.id, discussionId });
        if (!colleaguePage.ok) throw new Error(colleaguePage.error);
        expect.soft(colleaguePage.value.messages.find(message => message.id === posted.value.message.id)?.participantDeliveryV1).toEqual(held);
        await db.session.update({ where: { id: session.id }, data: { active: true } });
        const observations = await inTx(tx => observeDiscussionFollowSourcesInTx(tx, {
            destinationSessionId: session.id, destinationRuntimeAccountId: owner.id }));
        expect(observations.map(observation => observation.addressing.messageId)).toEqual([posted.value.message.id]);
        const requested = observations[0]!.addressing;
        const unrelatedDiscussions = await Promise.all(Array.from({ length: 11 }, async (_, index) => {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: `Unrelated ${index}` } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: document('Unaddressed') }, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            return created.value.discussion.id;
        }));
        await db.sessionFollowEdge.createMany({ data: unrelatedDiscussions.map(discussionId => ({
            destinationSessionId: session.id, sourceDiscussionId: discussionId,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId }),
            relation: 'follower', policyJson: '{"preset":"important"}', deliveredTranscriptSeq: 0,
        })) });
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        let sourcePageReads = 0;
        onDbClientQuery(client, ({ query }) => {
            if (/^SELECT\b.*?\bFROM\s+(?:`[^\s]+`\.)?`DiscussionMessage`.*?ORDER BY/is.test(query)) sourcePageReads += 1;
        });
        try {
            expect(await client.$transaction(tx => admitDiscussionFollowAddressingInTx(tx, {
                accountId: owner.id, discussion: requested,
            }))).toBe(true);
            expect(sourcePageReads).toBe(1);
        } finally {
            await client.$disconnect();
        }
        const retried = await postDiscussionMessage(input);
        expect(retried).toMatchObject({ ok: true, value: { message: { id: posted.value.message.id, participantDeliveryV1: pending } } });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
        await getOrCreateServerIdentityId();
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const discussion = observations[0]!.addressing;
        const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
            discussionAddressing: discussion, replyIntent: { mode: 'return' } });
        const admission = { accountId: owner.id, sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: session.id,
            localId: deriveDiscussionFollowInputLocalIdV1(discussion), requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1,
            reply: { mode: 'return' as const, discussion },
            content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Please inspect this' }, meta: withSessionInputRequestV1({}, request) } } };
        const cursor = async () => (await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
            accountId: owner.id, kind: 'discussion', entityId: discussionId } } })).cursor;
        const before = await cursor();
        expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toMatchObject({ status: 'accepted' });
        expect.soft(await cursor()).toBeGreaterThan(before);
        const accepted = await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId });
        if (!accepted.ok) throw new Error(accepted.error);
        expect(accepted.value.messages.find(message => message.id === discussion.messageId)).not.toHaveProperty('participantDeliveryV1');
        expect(await inTx(tx => observeDiscussionFollowSourcesInTx(tx, { destinationSessionId: session.id, destinationRuntimeAccountId: owner.id }))).toEqual([]);
        const acceptedCursor = await cursor();
        expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toMatchObject({ status: 'alreadyAccepted' });
        expect(await cursor()).toBe(acceptedCursor);
    });
});
