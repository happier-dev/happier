import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildDiscussionMutationRequestBodyV1, type DiscussionCreateRequestV1, type DiscussionPostRequestV1 } from '@happier-dev/protocol/discussions/api';
import type { DiscussionAnswerPolicyV1 } from '@happier-dev/protocol/discussions/participants';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createSessionInputReplyProgressInTx, mutateSessionMessageReplyForAccountInTx, readSessionMessageReplyInTx } from '@/app/session/messages/sessionMessageReply';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inviteDiscussionParticipant, setDiscussionParticipantPolicy } from './accessService';
import { createDiscussion, postDiscussionMessage } from './mutations';

const authentication = createPresentUserSessionAccessAuthentication();
const acceptedTurnId = 'finished-turn';
const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
const mention = (sessionId: string) => ({ v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId } }] });

/**
 * A guest's own reviewer Session answered a question while it ran on somebody else's computer. That computer can't ask
 * the guest, so the Home keeps the answer with its question until the guest posts or declines it.
 */
describe('an answer its person posts or declines (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-answer-', initAuth: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const reviewer = (accountId: string, encryptionMode: 'plain' | 'e2ee') =>
        db.session.create({ data: { accountId, tag: crypto.randomUUID(), encryptionMode, metadata: '{}' } });

    /** The colleague owns the Discussion and asks; the guest and their Session take part. */
    async function askedInColleaguesDiscussion(answerPolicy: DiscussionAnswerPolicyV1) {
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(colleague.id, [guest.id]);
        const session = await reviewer(guest.id, 'plain');
        const created = await createDiscussion({ authentication, actorAccountId: colleague.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: text('Hello') }, authoredContent: text('Hello'), mentionedAccountIds: [] },
            participants: [{ kind: 'account', accountId: guest.id }] }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: guest.id, discussionId,
            request: { participant: { kind: 'session', sessionId: session.id }, answerPolicy } })).toMatchObject({ ok: true });
        const question = await postDiscussionMessage({ authentication, actorAccountId: colleague.id, discussionId,
            request: { ...buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(), content: { t: 'plain', v: mention(session.id) },
                authoredContent: mention(session.id), mentionedAccountIds: [] }), mentionedSessionIds: [session.id] } });
        if (!question.ok) throw new Error(question.error);
        return { guestId: guest.id, colleagueId: colleague.id, sessionId: session.id, discussionId, question: question.value.message,
            answer: { content: { t: 'plain' as const, v: text('Looks good.') } } };
    }

    /** The guest owns an encrypted Discussion: this Home never sees the question, the answer or their keys. */
    async function askedInEncryptedDiscussion(answerPolicy: DiscussionAnswerPolicyV1) {
        const guest = await createEnrolledE2eeFixtureAccount();
        const session = await reviewer(guest.id, 'e2ee');
        const recipient = await inTx(tx => readAccountSealRecipientInTx(tx, guest.id));
        if (recipient.kind !== 'other') throw new Error('Expected the enrolled guest to have a current resource recipient');
        const { encryptedDataKey, recipientContentPublicKeyFingerprint } = await prepareVerifiedOtherResourceRecipientEnvelopeV1({
            recipient: recipient.recipient, purpose: 'discussion', dataKey: tweetnacl.randomBytes(32),
            kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes });
        const request: DiscussionCreateRequestV1 = {
            creationLocalId: crypto.randomUUID(), creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
            dataEncryptionKey: encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: recipientContentPublicKeyFingerprint,
            titleContent: { t: 'encrypted', c: 'sealed-title' }, participants: [{ kind: 'session', sessionId: session.id }],
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted', c: 'sealed-question' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) }, mentionedAccountIds: [], mentionedSessionIds: [session.id] },
        };
        const created = await createDiscussion({ authentication, actorAccountId: guest.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await setDiscussionParticipantPolicy({ authentication, actorAccountId: guest.id, discussionId,
            request: { participant: { kind: 'session', sessionId: session.id }, answerPolicy } })).toMatchObject({ ok: true });
        return { guestId: guest.id, colleagueId: null, sessionId: session.id, discussionId, question: created.value.firstMessage,
            answer: { content: { t: 'encrypted' as const, c: 'sealed-answer' }, requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'C'.repeat(43) } } };
    }

    /** Stores the question in the Session with its finished answer, as the Session's own turn leaves it. */
    async function answered(mode: 'plain' | 'e2ee' = 'plain', answerPolicy: DiscussionAnswerPolicyV1 = 'drafts_for_approval') {
        const asked = await (mode === 'plain' ? askedInColleaguesDiscussion : askedInEncryptedDiscussion)(answerPolicy);
        const { guestId, sessionId, discussionId, question } = asked;
        const discussion = { discussionId, messageId: question.id, throughSeq: question.seq, participantSessionId: sessionId };
        const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: guestId, reply: { mode: 'return', discussion } }));
        if (!progress) throw new Error('The question was not admitted');
        const requestLocalId = deriveDiscussionFollowInputLocalIdV1(discussion);
        await db.sessionMessage.create({ data: { sessionId, seq: 1, localId: requestLocalId, messageRole: 'user', content: { t: 'plain', v: {} },
            replyDisposition: 'return_pending', replyProgress: { ...progress, acceptedTurnId,
                outcome: { kind: 'answer', result: { sessionId, messageId: 'answer-row' } } } } });
        const request: DiscussionPostRequestV1 = { ...asked.answer, mentionedAccountIds: [],
            localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId: requestLocalId, acceptedTurnId }),
            replyTarget: { kind: 'message', messageId: question.id },
            sessionAnswer: { sessionId, serverId: 'home', requestLocalId, acceptedTurnId } };
        const before = await db.discussionMessage.count({ where: { discussionId } });
        return {
            ...asked, request, requestLocalId,
            post: (changed: Partial<Parameters<typeof postDiscussionMessage>[0]> = {}) =>
                postDiscussionMessage({ authentication, actorAccountId: guestId, discussionId, request, ...changed }),
            decline: () => inTx(tx => mutateSessionMessageReplyForAccountInTx(tx, { authentication, accountId: guestId, sessionId,
                localId: requestLocalId, kind: 'discussion_review', discussionId, messageId: question.id, acceptedTurnId, decision: 'reject' })),
            read: () => inTx(tx => readSessionMessageReplyInTx(tx, { authentication, accountId: guestId, sessionId, localId: requestLocalId })),
            posted: async () => await db.discussionMessage.count({ where: { discussionId } }) - before,
        };
    }

    it.each(['plain', 'e2ee'] as const)('posts it once in the Session\'s name, from whichever device answers first (%s)', async mode => {
        const waiting = await answered(mode);
        expect(await waiting.read()).toMatchObject({ status: 'available', awaitsPersonReview: true,
            progress: { disposition: 'return_pending', acceptedTurnId, outcome: { kind: 'answer', result: { messageId: 'answer-row' } } } });

        const [first, second] = await Promise.all([waiting.post(), waiting.post()]);
        if (!first.ok) throw new Error(first.error);
        expect(first.value.message).toMatchObject({ authorAccountId: waiting.guestId, content: waiting.answer.content,
            producerV1: { kind: 'agent', sessionId: waiting.sessionId }, replyTarget: { kind: 'message', messageId: waiting.question.id } });
        expect(second).toMatchObject({ ok: true, value: { message: { id: first.value.message.id } } });
        expect(await waiting.posted()).toBe(1);

        const settled = await waiting.read();
        expect(settled).toMatchObject({ status: 'available', progress: { disposition: 'returned',
            outcome: { kind: 'answer', publicationRef: { messageId: first.value.message.id } } } });
        expect(settled).not.toHaveProperty('awaitsPersonReview');
    });

    it.each(['plain', 'e2ee'] as const)('declines it without a message, and it can\'t be posted afterwards (%s)', async mode => {
        const waiting = await answered(mode);
        expect(await waiting.decline()).toMatchObject({ ok: true, progress: { disposition: 'released', outcome: { kind: 'declined' } } });
        expect(await waiting.read()).not.toHaveProperty('awaitsPersonReview');
        expect(await waiting.post()).toMatchObject({ ok: false });
        expect(await waiting.posted()).toBe(0);
    });

    it('takes the decision only from the sign-in of the person whose Session answered', async () => {
        const waiting = await answered();
        const as = (changed: Partial<SessionAccessAuthentication>) => waiting.post({ authentication: { ...authentication, ...changed } });
        const { sessionId, guestId, colleagueId } = waiting;
        const refused = {
            colleague: await waiting.post({ actorAccountId: colleagueId! }),
            'signed Session': await as({ signedSession: { accountId: guestId, sessionId, machineId: 'colleague-computer', broughtSignIn: false } }),
            'Session runner': await as({ sessionRuntimePrincipal: { sessionId } as SessionAccessAuthentication['sessionRuntimePrincipal'] }),
            'API token': await as({ apiTokenGrant: {} as SessionAccessAuthentication['apiTokenGrant'] }),
            'signed API token': await as({ admittedApiTokenGrant: {} as SessionAccessAuthentication['admittedApiTokenGrant'] }),
            automation: await as({ authority: 'account_automation' }),
            'signed Action': await as({ externalActionExecutionAuthorized: true }),
            'the Session itself': await waiting.post({ producer: { v: 1, kind: 'agent', sessionId } }),
            'another turn': await waiting.post({ request: { ...waiting.request, sessionAnswer: { ...waiting.request.sessionAnswer!, acceptedTurnId: 'another-turn' } } }),
            'another question': await waiting.post({ request: { ...waiting.request, sessionAnswer: { ...waiting.request.sessionAnswer!, requestLocalId: 'another-question' } } }),
        };
        expect(Object.entries(refused).filter(([, result]) => result.ok).map(([name]) => name)).toEqual([]);
        expect(await waiting.posted()).toBe(0);
        expect(await waiting.read()).toMatchObject({ awaitsPersonReview: true });
        // The person's own decision still counts after all of those.
        expect(await waiting.post()).toMatchObject({ ok: true });
    });

    it('still refuses an approved-only Session\'s own post, and lets a direct one through without waiting', async () => {
        const byItself = (waiting: Awaited<ReturnType<typeof answered>>) => {
            const { sessionAnswer, ...request } = waiting.request;
            const { sessionId, ...replyReturn } = sessionAnswer!;
            return waiting.post({ request, producer: { v: 1, kind: 'agent', sessionId }, replyReturn });
        };
        const drafts = await answered('plain', 'drafts_for_approval');
        expect(await byItself(drafts)).toMatchObject({ ok: false, error: 'discussion_post_denied' });

        const direct = await answered('plain', 'when_addressed');
        expect(await direct.read()).not.toHaveProperty('awaitsPersonReview');
        expect(await byItself(direct)).toMatchObject({ ok: true, value: { message: { producerV1: { kind: 'agent', sessionId: direct.sessionId } } } });
        expect(await direct.posted()).toBe(1);
    });
});
