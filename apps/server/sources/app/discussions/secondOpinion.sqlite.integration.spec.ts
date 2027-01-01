import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { mayInjectResourceContextInTx } from '@/app/session/access/sessionContextInjection';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { buildDiscussionMutationRequestBodyV1, DISCUSSION_HTTP_PATHS_V1, DiscussionMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { inviteDiscussionParticipant, listDiscussionParticipants, setDiscussionGrant } from './accessService';
import { readDiscussionMessages, listDiscussions, readDiscussionMessageInTx } from './queries';
import { previewDiscussionSecondOpinion } from './secondOpinion';
import { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, DiscussionSecondOpinionPreviewResponseV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { createSignedAccountContentBinding, sealSessionGrantEnvelopeFixture } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DiscussionCreateInputV1Schema, DiscussionPostInputV1Schema, DiscussionInviteInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionSecondOpinionStartInputV1Schema, DiscussionSecondOpinionStartResultV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { projectDiscussionSecondOpinionPreviewInputV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import { PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { resolveDiscussionSecondOpinionSourceGrantsV1 } from '@happier-dev/protocol/discussions/secondOpinion';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { DiscussionMessageContentV1Schema, readDiscussionMentionedParticipantIdsV1 } from '@happier-dev/protocol/discussions/content';
import { DiscussionInitialParticipantsV1Schema, DiscussionInviteRequestV1Schema } from '@happier-dev/protocol/discussions/participants';
import { SessionAccessGrantSetActionInputV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readCommittedSessionMessageInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { putSessionAccessGrantInTx } from '@/app/session/access/sessionAccessGrantService';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { packSessionDataKeyBundle, readSessionDataKeyBundleV0, serializeSessionDataKeyValue, parseSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createSecondOpinionSourceFixture, discussionSecondOpinionSecurityContracts } from './secondOpinionSecurity.testkit';
import { writeSessionPublicShare } from '@/app/share/storedContentPublicShare';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, createPlainSessionOwnerMetadataEnvelopeV1, encodePlainMachineStoredContent, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';

const authentication = createPresentUserSessionAccessAuthentication();
const document = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });

describe('Second opinion source admission (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-second-opinion-', initAuth: false, initEncrypt: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } }); }, 120_000);
    afterAll(async () => { await harness?.close(); });
    const fixture = createSecondOpinionSourceFixture;
    async function encryptedSourceFixture() {
        const fixtureValue = await fixture();
        const binding = createSignedAccountContentBinding();
        await db.account.update({ where: { id: fixtureValue.owner.id }, data: { encryptionMode: 'e2ee',
            publicKey: binding.publicKey, contentPublicKey: Buffer.from(binding.contentPublicKey),
            contentPublicKeySig: Buffer.from(binding.contentPublicKeySig) } });
        await db.session.update({ where: { id: fixtureValue.source.id }, data: { encryptionMode: 'e2ee' } });
        return fixtureValue;
    }
    it('refuses a quoted source before creating a Discussion for a broader audience', async () => {
        const { owner, request } = await fixture();
        expect(await createDiscussion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: false, error: 'discussion_access_forbidden' });
        expect(await db.discussion.count({ where: { creationLocalId: request.creationLocalId } })).toBe(0);
    });
    discussionSecondOpinionSecurityContracts();
    it.each(['friend', 'shared_team', 'agent_approval', 'agent_audience_changed', 'agent_shared_source'] as const)('admits the confirmed person grant through its real subject owner (%s)', async relationship => {
        const { owner, reader, source, answer } = await fixture();
        const sharedSource = relationship === 'agent_shared_source';
        const agent = sharedSource || relationship === 'agent_approval' || relationship === 'agent_audience_changed';
        if (sharedSource) {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id,
                createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        }
        const agentPublisher = sharedSource ? source : agent ? await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } }) : null;
        if (relationship !== 'friend') {
            // The fixture's friend row would admit the person; this case proves the Team co-member route alone.
            await db.userRelationship.deleteMany({ where: { fromUserId: owner.id, toUserId: reader.id } });
            const team = await db.team.create({ data: { name: 'Second-opinion colleagues' } });
            await db.teamMembership.createMany({ data: [owner.id, reader.id].map(accountId => ({
                teamId: team.id, accountId, role: 'member', status: 'active',
            })) });
        }
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        if (relationship !== 'friend' && !sharedSource) {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id,
                createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        }
        const actor = { actorAccountId: owner.id, authentication };
        const fail = (error: string) => ({ ok: false as const, errorCode: error, error });
        // These ports stand in for HTTP only. Every access decision and persistent effect below is real.
        const deps: Pick<ActionExecutorDeps, 'discussionAction' | 'sessionTranscriptGet' | 'sessionAccessAction'> = {
            discussionAction: async ({ actionId, input, context: actionContext }) => {
                if (sharedSource && (actionId === 'discussion.create' || actionId === 'discussion.post')) {
                    expect(actionContext).toMatchObject({ actionCaller: { kind: 'host' }, runtimeAccountId: owner.id,
                        approvedActionReplay: { origin: { caller: { kind: 'session', sessionId: source.id } } } });
                }
                if (actionId === 'discussion.second_opinion.start') return previewDiscussionSecondOpinion({ ...actor,
                    request: projectDiscussionSecondOpinionPreviewInputV1(DiscussionSecondOpinionStartInputV1Schema.parse(input)) });
                if (actionId === 'discussion.create') {
                    const value = DiscussionCreateInputV1Schema.parse(input);
                    if (!value.creationLocalId || !value.firstMessage.localId) throw new Error('Expected explicit create/quote retry identities');
                    const result = await createDiscussion({ ...actor, request: buildDiscussionMutationRequestBodyV1({ kind: 'create',
                        creationLocalId: value.creationLocalId, anchor: value.anchor,
                        participants: value.participants ? DiscussionInitialParticipantsV1Schema.parse(value.participants) : undefined,
                        titleContent: { t: 'plain', v: { v: 1, title: value.title } }, firstMessage: {
                            localId: value.firstMessage.localId, replyTarget: value.firstMessage.replyTarget,
                            content: { t: 'plain', v: value.firstMessage.content },
                            authoredContent: value.firstMessage.content, ...readDiscussionMentionedParticipantIdsV1(value.firstMessage.content),
                        } }) });
                    if (!result.ok) return fail(result.error);
                    const { titleContent: _title, firstMessage: _summaryFirst, latestMessage, ...discussion } = result.value.discussion;
                    const { content: latestContent, ...latest } = latestMessage;
                    const { content, ...message } = result.value.firstMessage;
                    if (content.t !== 'plain') throw new Error('Expected the plain transport fixture');
                    return { v: 1, serverId: 'home', discussion: { ...discussion, title: value.title,
                        latestMessage: { ...latest, ...(latestContent?.t === 'plain' ? { content: latestContent.v } : {}) } }, firstMessage: {
                        ...message, content: content.v, messageRef: createDiscussionMessageRefV1({ serverId: 'home', discussionId: discussion.id }, result.value.firstMessage),
                    } };
                }
                if (actionId === 'discussion.invite') {
                    const { discussionId, ...request } = DiscussionInviteInputV1Schema.parse(input);
                    const result = await inviteDiscussionParticipant({ ...actor, discussionId, request: DiscussionInviteRequestV1Schema.parse(request) });
                    return result.ok ? result.value : fail(result.error);
                }
                if (actionId === 'discussion.participants.list') {
                    const { discussionId } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
                    const result = await listDiscussionParticipants({ ...actor, discussionId });
                    return result.ok ? result.value : fail(result.error);
                }
                if (actionId === 'discussion.post') {
                    const { discussionId, ...value } = DiscussionPostInputV1Schema.parse(input);
                    if (!value.localId) throw new Error('Expected explicit question retry identity');
                    const result = await postDiscussionMessage({ ...actor, discussionId,
                        request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: value.localId, replyTarget: value.replyTarget,
                            content: { t: 'plain', v: value.content }, authoredContent: value.content,
                            ...readDiscussionMentionedParticipantIdsV1(value.content) }) });
                    if (!result.ok) return fail(result.error);
                    const { content, ...message } = result.value.message;
                    if (content.t !== 'plain') throw new Error('Expected the plain transport fixture');
                    return { v: 1, serverId: 'home', messageSeq: result.value.messageSeq, message: {
                        ...message, content: content.v, messageRef: createDiscussionMessageRefV1({ serverId: 'home', discussionId }, result.value.message),
                    } };
                }
                throw new Error(`Unexpected Discussion transport: ${actionId}`);
            },
            sessionTranscriptGet: async () => {
                const result = await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId: owner.id, authentication,
                    sessionId: source.id, messageId: answer.id }));
                if (!result.row) throw new Error('Expected source read admission');
                expect(result.row.content).toEqual({ t: 'plain', v: { text: 'Private answer' } });
                return { ok: true, sessionId: source.id, items: [{ id: result.row.id, semanticRole: 'assistant', role: 'assistant',
                    kind: 'message', createdAt: 1, text: 'Private answer' }], hasMore: false, nextCursor: null,
                    diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
            },
            sessionAccessAction: async ({ input }) => {
                const value = SessionAccessGrantSetActionInputV1Schema.parse(input);
                const result = await inTx(tx => putSessionAccessGrantInTx(tx, { ...actor, sessionId: value.sessionId,
                    subject: value.subject, grant: { accessLevel: value.accessLevel, canApprovePermissions: value.canApprovePermissions } }));
                if (!result.ok) return fail(result.error);
                if (!('value' in result)) throw new Error('Expected an explicit Session access grant');
                return { changed: result.changed, grant: { subject: result.subject, ...result.value } };
            },
        };
        // Approval storage and origin currentness are host ports. Decision and replay run through the executor.
        let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
        const executor = createActionExecutor({
            ...deps,
            approvalsCreate: async ({ request }) => {
                approval = ApprovalRequestV2Schema.parse(request);
                return { artifactId: 'approved-opinion' };
            },
            approvalsGet: async () => approval,
            approvalsUpdate: async ({ request }) => {
                if (!approval) throw new Error('Expected the Agent approval');
                const transition = decideApprovalRequestTransition(approval, request);
                if (transition.ok) approval = ApprovalRequestV2Schema.parse(request);
                return transition;
            },
            isApprovalExecutionOriginCurrent: async ({ origin }) => origin.sessionId === agentPublisher?.id,
            sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
        } as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home',
            ...(sharedSource ? { serverIdentityId: await getOrCreateServerIdentityId() } : {}),
            actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                'discussion.second_opinion.start': ['ui'], 'discussion.create': ['ui'], 'discussion.invite': ['ui'],
                'discussion.post': ['ui'], 'session.access.grant.set': ['ui'], 'session.transcript.get': ['ui'],
            } }) };
        const request = { intent: 'preview', title: 'Payments — second opinion', question: 'What would you change?',
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: relationship === 'friend' ? [{ kind: 'account', accountId: reader.id }] : [],
            reviewers: [{ selection: { kind: 'session', session: { serverId: 'home', sessionId: reviewer.id } } }],
            retry: { creationLocalId: crypto.randomUUID(), quoteLocalId: crypto.randomUUID(), questionLocalId: crypto.randomUUID() } };
        const agentContext = agentPublisher ? { ...context, surface: 'agent' as const, authority: 'account_automation' as const,
            runtimeAccountId: owner.id, defaultSessionId: agentPublisher.id, defaultSessionMachineId: 'machine', actionRequestId: 'ask-opinion',
            actionCaller: { kind: 'session' as const, sessionId: agentPublisher.id, starterDepth: 0, turnDepth: 0 },
        } : null;
        const preview = await executor.execute('discussion.second_opinion.start', request, agentContext ?? context);
        expect(preview).toMatchObject({ ok: true, result: { status: 'preview', preview: sharedSource ? {
            discussionAudienceAccountIds: [owner.id],
            publisher: { audienceAccountIds: [owner.id, reader.id].sort(), disclosure: { ok: true } },
            missingDiscussionSourceAccountIds: [], reviewers: [{ missingSourceAccountIds: [] }],
        } : {
            canGrantSource: true, missingDiscussionSourceAccountIds: [reader.id],
            reviewers: [{ canGrantSource: true, missingSourceAccountIds: [reader.id] }],
        } } });
        if (!preview.ok || !preview.result || typeof preview.result !== 'object' || !('preview' in preview.result)) throw new Error('Expected preview');
        const admittedPreview = DiscussionSecondOpinionPreviewResponseV1Schema.parse({ ok: true, value: preview.result.preview });
        if (!admittedPreview.ok) throw new Error('Expected admitted preview facts');
        if (!sharedSource) expect(resolveDiscussionSecondOpinionSourceGrantsV1(admittedPreview.value)).toEqual({ ok: true, accountIds: [reader.id] });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(sharedSource ? 1 : 0);
        if (!sharedSource) expect(await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId: reader.id, authentication,
            sessionId: source.id, messageId: answer.id }))).toMatchObject({ row: null });
        const ask = { ...request, intent: 'ask', confirmedPreview: preview.result.preview };
        if (relationship === 'friend') {
            const publisher = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
                encryptionMode: 'plain', metadata: '{}' } });
            const publisherReader = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.sessionGrant.createMany({ data: [publisher.id, source.id].map(sessionId => ({
                principalKind: 'account', sessionId, createdByAccountId: owner.id, accountId: publisherReader.id, accessLevel: 'view',
            })) });
            const publication = { ...request, publisherSessionId: publisher.id,
                retry: { creationLocalId: crypto.randomUUID(), quoteLocalId: crypto.randomUUID(), questionLocalId: crypto.randomUUID() } };
            const publicationContext = { ...context, bypassApprovals: true, actionCaller: {
                kind: 'session' as const, sessionId: publisher.id, starterDepth: 0, turnDepth: 0,
            } };
            const publicationPreview = await executor.execute('discussion.second_opinion.start', publication, publicationContext);
            expect(publicationPreview).toMatchObject({ ok: true, result: { status: 'preview', sourceText: 'Private answer',
                preview: { discussionAudienceAccountIds: [owner.id, reader.id].sort(),
                    publisher: { audienceAccountIds: [owner.id, publisherReader.id].sort(), disclosure: { ok: true } } },
            } });
            if (!publicationPreview.ok) throw new Error(publicationPreview.errorCode);
            const publicationFacts = DiscussionSecondOpinionStartResultV1Schema.parse(publicationPreview.result);
            if (publicationFacts.status !== 'preview') throw new Error('Expected the source preview');
            expect.soft(await executor.execute('discussion.second_opinion.start',
                { ...publication, intent: 'ask', confirmedPreview: publicationFacts.preview }, publicationContext))
                .toMatchObject({ ok: false, errorCode: 'discussion_access_forbidden' });
            expect.soft(await db.sessionGrant.count({ where: { sessionId: source.id, accountId: reader.id } })).toBe(0);
            expect.soft(await db.discussion.count({ where: { creationLocalId: publication.retry.creationLocalId } })).toBe(0);
            expect.soft(await db.discussionMessage.count({
                where: { localId: { in: [publication.retry.quoteLocalId, publication.retry.questionLocalId] } },
            })).toBe(0);
            await db.sessionGrant.deleteMany({ where: { sessionId: source.id, accountId: publisherReader.id } });
            // Losing eligibility after confirmation must not spend a stale promise or leave Ask pending.
            await db.userRelationship.deleteMany({ where: { fromUserId: owner.id, toUserId: reader.id, status: 'friend' } });
            expect(await executor.execute('discussion.second_opinion.start', ask, context))
                .toMatchObject({ ok: true, result: { status: 'pending', stage: 'grant', errorCode: 'discussion_subject_ineligible', grantedAccountIds: [] } });
            expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(0);
            expect(await db.discussion.count({ where: { creationLocalId: request.retry.creationLocalId } })).toBe(0);
            await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: reader.id, status: 'friend' } });
        }
        if (relationship === 'shared_team') {
            const laterReader = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(owner.id, laterReader.id);
            const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id,
                createdByAccountId: owner.id, accountId: laterReader.id, accessLevel: 'view' } });
            expect(await executor.execute('discussion.second_opinion.start', ask, context)).toMatchObject({
                ok: true, result: { status: 'preview_changed', grantedAccountIds: [],
                    preview: { missingDiscussionSourceAccountIds: [reader.id, laterReader.id].sort() } },
            });
            expect(await db.discussion.count({ where: { creationLocalId: request.retry.creationLocalId } })).toBe(0);
            expect(await db.sessionGrant.count({ where: { sessionId: source.id } })).toBe(0);
            await db.sessionGrant.delete({ where: { id: grant.id } });
        }
        let outcome: unknown;
        if (agentContext) {
            expect(await executor.execute('discussion.second_opinion.start', ask, {
                ...agentContext, actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
                    'discussion.second_opinion.start': { approvalRequiredSurfaces: ['agent'] },
                } }),
            }))
                .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approved-opinion' } });
            const retained = ApprovalRequestV2Schema.parse(approval);
            const card = describeApprovalActionFields({ actionId: retained.actionId, actionArgs: retained.actionArgs, status: 'open' });
            if (!sharedSource) expect.soft(card.rows).toEqual(expect.arrayContaining([expect.objectContaining({
                title: 'Added to the Discussion',
                entries: expect.arrayContaining([expect.objectContaining({ reference: { kind: 'account', id: reader.id } })]),
            })]));
            if (relationship === 'agent_audience_changed') {
                const laterReader = await db.account.create({ data: { encryptionMode: 'plain' } });
                await makeShareEligibleForTest(owner.id, laterReader.id);
                await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id,
                    createdByAccountId: owner.id, accountId: laterReader.id, accessLevel: 'view' } });
            }
            const decided = await executor.execute('approval.request.decide', { artifactId: 'approved-opinion', decision: 'approve' },
                { ...context, runtimeAccountId: owner.id });
            if (relationship === 'agent_audience_changed') {
                expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'failed', execution: {
                    ok: false, errorCode: 'preview_changed',
                } } });
                expect(await db.sessionGrant.count({ where: { sessionId: source.id } })).toBe(0);
                expect(await db.discussion.count({ where: { creationLocalId: request.retry.creationLocalId } })).toBe(0);
                expect(await db.discussionMessage.count({
                    where: { localId: { in: [request.retry.quoteLocalId, request.retry.questionLocalId] } },
                })).toBe(0);
                return;
            }
            expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            const executed = ApprovalRequestV2Schema.parse(approval).execution;
            outcome = executed?.ok ? executed.result : undefined;
        } else {
            const asked = await executor.execute('discussion.second_opinion.start', ask, context);
            if (!asked.ok) throw new Error(asked.errorCode);
            outcome = asked.result;
        }
        expect(outcome).toMatchObject({ status: 'asked', grantedAccountIds: sharedSource ? [] : [reader.id] });
        const secondOpinion = DiscussionSecondOpinionStartResultV1Schema.parse(outcome);
        if (secondOpinion.status !== 'asked') throw new Error('Expected an addressed question');
        if (sharedSource) {
            const discussionId = secondOpinion.discussion.discussionId;
            expect(await listDiscussionParticipants({ ...actor, discussionId }))
                .toMatchObject({ ok: true, value: { participants: [{ participant: { kind: 'session', sessionId: reviewer.id } }] } });
            await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
                const url = DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussionId);
                const read = (accountId: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user-id': accountId } });
                const opened = await read(owner.id);
                expect(opened.statusCode).toBe(200);
                expect(DiscussionMessagesResponseV1Schema.parse(opened.json()).messages).toMatchObject([
                    { content: { t: 'plain', v: document('Private answer') } },
                    { id: secondOpinion.messageRef.messageId, authorAccountId: owner.id, producerV1: null,
                        addressingV1: { participantSessionIds: [reviewer.id] } },
                ]);
                expect((await read(reader.id)).statusCode).toBe(404);
            });
            return;
        }
        expect(await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId: reader.id, authentication,
            sessionId: source.id, messageId: answer.id }))).toMatchObject({ row: { id: answer.id, content: { t: 'plain', v: { text: 'Private answer' } } } });
        const followUp = document('Later Payments context');
        const later = await postDiscussionMessage({ ...actor, discussionId: secondOpinion.discussion.discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(),
                content: { t: 'plain', v: followUp }, authoredContent: followUp, mentionedAccountIds: [] }) });
        if (!later.ok) throw new Error(later.error);
        if (!agent) expect(await executor.execute('discussion.second_opinion.start', ask, context)).toMatchObject({ ok: true,
            result: { status: 'asked', discussion: secondOpinion.discussion, messageRef: secondOpinion.messageRef } });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id, accountId: reader.id } })).toBe(1);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const url = DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', secondOpinion.discussion.discussionId);
            const read = (accountId: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user-id': accountId } });
            const opened = await read(reader.id);
            expect(opened.statusCode).toBe(200);
            const page = DiscussionMessagesResponseV1Schema.parse(opened.json());
            expect(page.messages).toMatchObject([
                { content: { t: 'plain', v: document('Private answer') } },
                { id: secondOpinion.messageRef.messageId, replyTarget: { kind: 'message', messageId: page.messages[0]?.id },
                    addressingV1: { throughSeq: 2, participantSessionIds: [reviewer.id] } },
                { id: later.value.message.id, content: { t: 'plain', v: followUp }, addressingV1: { participantSessionIds: [] } },
            ]);
            const question = page.messages[1]?.content;
            if (question?.t !== 'plain') throw new Error('Expected the addressed question');
            expect(readDiscussionMentionedParticipantIdsV1(DiscussionMessageContentV1Schema.parse(question.v)).mentionedAccountIds ?? [])
                .toEqual(relationship === 'friend' ? [reader.id] : []);
            const fixedContext = await app.inject({ method: 'GET', url: `${url}?throughSeq=2`, headers: { 'x-test-user-id': reader.id } });
            expect(fixedContext.statusCode).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(fixedContext.json()).messages.map(message => message.id))
                .toEqual(page.messages.slice(0, 2).map(message => message.id));
            expect((await read(outsider.id)).statusCode).toBe(404);
        });
    });
    it('opens the E2EE source as the previewed person only after the explicit canonical grant stores their sealed key', async () => {
        await getOrCreateServerIdentityId();
        const { owner, reader, source, answer } = await encryptedSourceFixture();
        const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: reader.id });
        const key = randomBytes(32), nonce = randomBytes(12);
        // Cipher calls are the platform boundary; framing and JSON use the actual Protocol producers/readers.
        const cipher = createCipheriv('aes-256-gcm', key, nonce);
        const ciphertext = Buffer.concat([cipher.update(serializeSessionDataKeyValue({ text: 'Private encrypted answer' }), 'utf8'), cipher.final()]);
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'encrypted', c: encodeBase64(
            new Uint8Array(packSessionDataKeyBundle({ version: 0, nonce, ciphertext, authTag: cipher.getAuthTag() }))) } } });
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const request = { source: { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: [{ kind: 'account' as const, accountId: reader.id }], reviewers: [{ selection: { kind: 'session' as const,
                session: { serverId: 'home', sessionId: reviewer.id } } }] };
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request });
        expect(preview).toMatchObject({ ok: true, value: { sourceContentReady: true, canGrantSource: true,
            missingDiscussionSourceAccountIds: [reader.id] } });
        if (!preview.ok) throw new Error(preview.error);
        expect(resolveDiscussionSecondOpinionSourceGrantsV1(preview.value)).toEqual({ ok: true, accountIds: [reader.id] });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(0);
        expect(await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId: reader.id, authentication,
            sessionId: source.id, messageId: answer.id }))).toMatchObject({ row: null });
        const accountEnvelopeInput = await sealSessionGrantEnvelopeFixture(reader.id, new Uint8Array(key));
        const grant = await inTx(tx => putSessionAccessGrantInTx(tx, { actorAccountId: owner.id, authentication,
            sessionId: source.id, subject: { kind: 'account', accountId: reader.id },
            grant: { accessLevel: 'view', canApprovePermissions: false }, accountEnvelopeInput }));
        expect(grant).toMatchObject({ ok: true, changed: true });
        const read = await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId: reader.id, authentication,
            sessionId: source.id, messageId: answer.id }));
        expect(read).toMatchObject({ row: { id: answer.id } });
        const stored = SessionStoredMessageContentSchema.parse(read.row?.content);
        if (stored.t !== 'encrypted') throw new Error('Expected encrypted source');
        const envelope = await db.sessionDataKeyEnvelope.findUniqueOrThrow({ where: {
            sessionId_recipientAccountId: { sessionId: source.id, recipientAccountId: reader.id } } });
        const openedKey = openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(envelope.encryptedDataKey),
            recipient: currentRecipient, purpose: 'session', kem: await loadXWingDraft11() });
        expect(openedKey).toEqual(new Uint8Array(key));
        if (!openedKey) throw new Error('Expected recipient source key');
        const bundle = readSessionDataKeyBundleV0(decodeBase64(stored.c));
        if (bundle.status !== 'ready') throw new Error('Expected canonical encrypted bundle');
        const decipher = createDecipheriv('aes-256-gcm', openedKey, bundle.nonce);
        decipher.setAuthTag(bundle.authTag);
        expect(parseSessionDataKeyValue(Buffer.concat([decipher.update(bundle.ciphertext), decipher.final()]).toString('utf8')))
            .toEqual({ status: 'authenticated', value: { text: 'Private encrypted answer' } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true } } });
    });

    it('reports an ungrantable source gap for a real source reader without access-management authority', async () => {
        const { owner, reader, source, answer } = await fixture();
        const person = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.userRelationship.create({ data: { fromUserId: reader.id, toUserId: person.id, status: 'friend' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id,
            accountId: reader.id, accessLevel: 'view' } });
        const reviewer = await db.session.create({ data: { accountId: reader.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: reader.id, request: {
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: [{ kind: 'account', accountId: person.id }],
            reviewers: [{ selection: { kind: 'session', session: { serverId: 'home', sessionId: reviewer.id } } }],
        } });
        expect(preview).toMatchObject({ ok: true, value: { sourceContentReady: true, canGrantSource: false,
            missingDiscussionSourceAccountIds: [person.id] } });
        if (!preview.ok) throw new Error(preview.error);
        expect(resolveDiscussionSecondOpinionSourceGrantsV1(preview.value)).toEqual({ ok: false, errorCode: 'discussion_access_forbidden' });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id, accountId: person.id } })).toBe(0);
    });

    it.each([[true, true], [true, false], [false, true], [false, false]])('asks a colleague beside somebody else\'s Session once the source is shared with them (its owner reads the source: %s, is asked too: %s)', async (readsSource, chosen) => {
        const { owner, reader, source, answer } = await fixture();
        const helper = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, helper.id);
        if (readsSource) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: helper.id, accessLevel: 'view' } });
        const reviewer = await db.session.create({ data: { accountId: helper.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id, createdByAccountId: helper.id, accountId: owner.id, accessLevel: 'edit' } });
        const request = {
            source: { kind: 'session' as const, message: { kind: 'session' as const, session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: [reader.id, ...(chosen ? [helper.id] : [])].map(accountId => ({ kind: 'account' as const, accountId })),
            reviewers: [{ selection: { kind: 'session' as const, session: { serverId: 'home', sessionId: reviewer.id } } }],
        };
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request });
        if (!preview.ok) throw new Error(preview.error);
        const grants = resolveDiscussionSecondOpinionSourceGrantsV1(preview.value);
        // A reviewer Session's owner joins as a reader, whether or not they are also addressed.
        expect(grants).toEqual({ ok: true, accountIds: [reader.id, ...(readsSource ? [] : [helper.id])].sort() });
        expect(preview.value.additionalDiscussionAccountIds ?? []).toEqual(chosen ? [] : [helper.id]);
        if (readsSource) {
            // The invitation that follows decides the same.
            const discussion = await createDiscussion({ authentication, actorAccountId: owner.id, request: buildDiscussionMutationRequestBodyV1({ kind: 'create',
                creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Ask' } },
                participants: [{ kind: 'account', accountId: helper.id }],
                firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: document('Look') }, authoredContent: document('Look'), mentionedAccountIds: [] } }) });
            if (!discussion.ok) throw new Error(discussion.error);
            expect((await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId: discussion.value.discussion.id,
                request: { participant: { kind: 'session', sessionId: reviewer.id } } })).ok).toBe(grants.ok);
        }
        // Asking what would be shared shares nothing.
        expect(await db.sessionGrant.count({ where: { sessionId: source.id, accountId: { in: readsSource ? [reader.id] : [reader.id, helper.id] } } })).toBe(0);
        if (!grants.ok) return;
        for (const accountId of grants.accountIds) {
            expect(await inTx(tx => putSessionAccessGrantInTx(tx, { actorAccountId: owner.id, authentication, sessionId: source.id,
                subject: { kind: 'account', accountId }, grant: { accessLevel: 'view', canApprovePermissions: false } }))).toMatchObject({ ok: true });
        }
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request })).toMatchObject({ ok: true, value: {
            missingDiscussionSourceAccountIds: [], reviewers: [{ missingSourceAccountIds: [], disclosure: { ok: true } }] } });
    });

    it('does not promise a repairable source grant when the reviewer has a public audience', async () => {
        const { owner, reader, source, answer } = await fixture();
        // Keep subject eligibility admitted so only the public audience distinguishes this refusal.
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}',
            metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
        // Exercise the public-share owner with its supported isolated-origin fixture.
        const shared = await writeSessionPublicShare({ authentication, userId: owner.id, sessionId: reviewer.id,
            lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1', configEnv: {
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            } });
        expect(shared.type).toBe('ok');
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request: {
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: [{ kind: 'account', accountId: reader.id }],
            reviewers: [{ selection: { kind: 'session', session: { serverId: 'home', sessionId: reviewer.id } } }],
        } });
        if (!preview.ok) throw new Error(preview.error);
        expect(resolveDiscussionSecondOpinionSourceGrantsV1(preview.value)).toEqual({ ok: false, errorCode: 'discussion_access_forbidden' });
        expect(preview.value.reviewers[0]?.disclosure).toEqual({ ok: false, reason: 'destination_public' });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(0);
    });

    it('previews the actual reviewer audience without grants, content or allocation', async () => {
        const { owner, reader, source, answer } = await fixture();
        // The reviewer audience must stay a person the owner cannot newly share the source with.
        await db.userRelationship.deleteMany({ where: { fromUserId: owner.id, toUserId: reader.id } });
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const sourceRef = { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } };
        const request = { source: sourceRef, publisherSessionId: reviewer.id, reviewers: [{ selection: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: reviewer.id } } }] };
        const counts = await Promise.all([db.session.count(), db.discussion.count(), db.sessionGrant.count({ where: { principalKind: 'account' } })]);
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request });
        expect(DiscussionSecondOpinionPreviewResponseV1Schema.safeParse(preview).success).toBe(true);
        expect(preview).toMatchObject({ ok: true, value: { sourceContentReady: true,
            canGrantSource: true, missingDiscussionSourceAccountIds: [],
            publisher: { sessionId: reviewer.id, answerPolicy: 'when_addressed', audienceAccountIds: expect.arrayContaining([owner.id, reader.id]),
                disclosure: { ok: false, reason: 'destination_audience_broader' } }, reviewers: [{ runtimeAccountId: owner.id,
            missingSourceAccountIds: [reader.id], canGrantSource: false, sourceAccess: 'read',
            disclosure: { ok: false, reason: 'destination_runtime_not_allowed' } }] } });
        expect(JSON.stringify(preview)).not.toContain('Private answer');
        expect(await Promise.all([db.session.count(), db.discussion.count(), db.sessionGrant.count({ where: { principalKind: 'account' } })])).toEqual(counts);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { publisher: { sessionId: reviewer.id, disclosure: { ok: true } },
                // Its reader can open the source now, but isn't in the new Discussion, so inviting it would still be refused.
                reviewers: [{ missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: false, reason: 'destination_runtime_not_allowed' } }] } });
        const uncontrolled = await db.session.create({ data: { accountId: reader.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id,
            request: { ...request, publisherSessionId: uncontrolled.id } }))
            .toEqual({ ok: false, error: 'discussion_subject_ineligible' });
        // A valid ciphertext envelope without the current recipient key stays locked.
        await db.session.update({ where: { id: source.id }, data: { encryptionMode: 'e2ee' } });
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'encrypted', c: 'ciphertext' } } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: false } });
    });
    it('lets a source-reading Discussion editor ask an invited reviewer without acquiring control of its Session', async () => {
        const { owner, reader, source, request } = await fixture();
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: reviewer.id } } })).toMatchObject({ ok: true });
        expect(await inTx(tx => mayInjectResourceContextInTx(tx, { configuringAccountId: reader.id, authentication,
            source: { kind: 'session', sessionId: source.id }, destination: { kind: 'session', sessionId: reviewer.id } })))
            .toEqual({ ok: false, reason: 'configurer_not_allowed' });
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: reviewer.id } },
            { t: 'text' as const, text: 'Please review the source' }] };
        expect(await postDiscussionMessage({ authentication, actorAccountId: reader.id, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(), content: { t: 'plain', v: content },
                authoredContent: content, mentionedAccountIds: [], mentionedSessionIds: [reviewer.id] }) }))
            .toMatchObject({ ok: true, value: { message: { authorAccountId: reader.id, seq: 2 } } });
    });
    it('refuses a second opinion for a canonically granted recipient without encryption material', async () => {
        // The canonical encryption testkit signs the owner's binding; the plain
        // recipient has no Account key and is granted access without an envelope
        // by the normal grant owner. No stored key or credential is removed.
        const { owner, reader, source, answer } = await encryptedSourceFixture();
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', randomBytes(32), nonce);
        const ciphertext = Buffer.concat([cipher.update(serializeSessionDataKeyValue({ text: 'Private encrypted answer' }), 'utf8'), cipher.final()]);
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'encrypted', c: encodeBase64(
            new Uint8Array(packSessionDataKeyBundle({ version: 0, nonce, ciphertext, authTag: cipher.getAuthTag() }))) } } });
        const granted = await inTx(tx => putSessionAccessGrantInTx(tx, {
            authentication, actorAccountId: owner.id, sessionId: source.id,
            subject: { kind: 'account', accountId: reader.id },
            grant: { accessLevel: 'view', canApprovePermissions: false },
        }));
        expect(granted.ok).toBe(true);
        expect(await db.sessionDataKeyEnvelope.count({ where: { sessionId: source.id, recipientAccountId: reader.id } })).toBe(0);
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: reader.id, request: {
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            reviewers: [],
        } });
        expect(preview).toMatchObject({ ok: true, value: { sourceContentReady: false } });
        // HTTP boundary only: the composed Action consumes the real preview,
        // then refuses before it can request source text or outward mutations.
        const deps: Pick<ActionExecutorDeps, 'discussionAction'> = {
            discussionAction: async ({ input }) => previewDiscussionSecondOpinion({ authentication,
                actorAccountId: reader.id,
                request: projectDiscussionSecondOpinionPreviewInputV1(DiscussionSecondOpinionStartInputV1Schema.parse(input)) }),
        };
        const executor = createActionExecutor(deps as ActionExecutorDeps);
        expect(await executor.execute('discussion.second_opinion.start', {
            intent: 'preview', title: 'Review', question: 'Review this answer',
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            reviewers: [], retry: { creationLocalId: crypto.randomUUID(), quoteLocalId: crypto.randomUUID(), questionLocalId: crypto.randomUUID() },
        }, { surface: 'ui', authority: 'present_user', serverId: 'home', actionsSettings: normalizeActionsSettingsV1({ v: 1,
            approvalWaivedSurfaces: { 'discussion.second_opinion.start': ['ui'] } }) }))
            .toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
        expect(await db.discussion.count({ where: { ownerAccountId: reader.id } })).toBe(0);
    });

    it('lets an E2EE owner attempt the historical absent-envelope source read without granting that fallback to recipients', async () => {
        const { owner, reader, source, answer } = await encryptedSourceFixture();
        // Preview inspects only the opaque envelope; the key-holding transcript reader must still open it.
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'encrypted', c: 'opaque-ciphertext' } } });
        const request = { source: { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } }, reviewers: [] };
        expect(await db.sessionDataKeyEnvelope.count({ where: { sessionId: source.id } })).toBe(0);
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: true } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id,
            accountId: reader.id, accessLevel: 'view' } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: reader.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: false } });
        await db.sessionDataKeyEnvelope.create({ data: { sessionId: source.id, recipientAccountId: owner.id,
            encryptedDataKey: Buffer.from([1, 2, 3]) } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: false } });
        await db.sessionDataKeyEnvelope.deleteMany({ where: { sessionId: source.id } });
        await db.account.update({ where: { id: owner.id }, data: { contentPublicKeySig: Buffer.from([1, 2, 3]) } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: false } });
    });
    it('lets the owner ask about an encrypted Session after turning encryption off', async () => {
        const { owner, reader, source, answer } = await encryptedSourceFixture();
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'encrypted', c: 'opaque-ciphertext' } } });
        const request = { source: { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } }, reviewers: [] };
        const ready = async (actorAccountId: string) => {
            const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId, request });
            if (!preview.ok) throw new Error(preview.error);
            return preview.value.sourceContentReady;
        };
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id,
            accountId: reader.id, accessLevel: 'view' } });
        // The switch keeps the Account's public key and leaves the Session encrypted.
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'plain' } });
        expect(await ready(owner.id)).toBe(true);
        await db.sessionDataKeyEnvelope.create({ data: { sessionId: source.id, recipientAccountId: owner.id,
            encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey: randomBytes(32),
                contentRoot: randomBytes(32), randomBytes })) } });
        expect(await ready(owner.id)).toBe(true);
        expect(await ready(reader.id)).toBe(false);
        // An Account that never had keys can't open it.
        await db.account.update({ where: { id: owner.id }, data: { contentPublicKey: null, contentPublicKeySig: null } });
        expect(await ready(owner.id)).toBe(false);
    });
    it('uses the canonical stored Session envelope reader without reinterpreting a source mode mismatch', async () => {
        const { owner, source, answer } = await encryptedSourceFixture();
        const request = { source: { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } }, reviewers: [] };
        for (const content of ['opaque-ciphertext', { ciphertext: 'opaque-ciphertext' },
            { t: 'encrypted', c: 'opaque-ciphertext', futureField: true }]) {
            // Historical stored JSON is written at the database boundary, outside today's strict write type.
            await db.$executeRaw`UPDATE "SessionMessage" SET "content" = ${JSON.stringify(content)} WHERE "id" = ${answer.id}`;
            expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
                .toMatchObject({ ok: true, value: { sourceContentReady: true } });
        }
        await db.sessionMessage.update({ where: { id: answer.id }, data: { content: { t: 'plain', v: { text: 'wrong mode' } } } });
        expect(await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request }))
            .toMatchObject({ ok: true, value: { sourceContentReady: false } });
    });
    it.each([false, true])('addresses only selected reviewers for an Agent question about its own quote (explicit self mention: %s)', async explicitSelfMention => {
        const { owner, reader, source, request } = await fixture();
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const producer = { v: 1 as const, kind: 'agent' as const, sessionId: source.id };
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request, producer });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        for (const sessionId of [source.id, reviewer.id]) expect(await inviteDiscussionParticipant({ authentication,
            actorAccountId: owner.id, discussionId, request: { participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed' } }))
            .toMatchObject({ ok: true });
        const mentionedSessionIds = [reviewer.id, ...(explicitSelfMention ? [source.id] : [])].sort();
        const content = { v: 1 as const, parts: [...mentionedSessionIds.map(sessionId => ({ t: 'mention' as const,
            participant: { kind: 'session' as const, sessionId } })), { t: 'text' as const, text: 'Please review my answer' }] };
        const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, producer,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(), content: { t: 'plain', v: content },
                authoredContent: content, mentionedAccountIds: [], mentionedSessionIds,
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } }) });
        expect(posted).toMatchObject({ ok: true, value: { message: { seq: 2,
            addressingV1: { participantSessionIds: mentionedSessionIds, throughSeq: 2 } } } });
    });
    it.each([false, true])('refuses a reviewer share added after admission (new reader has source access: %s)', async sourceAccess => {
        const { owner, reader, source, answer, request } = await fixture();
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: reviewer.id } } })).toMatchObject({ ok: true });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        if (sourceAccess) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id,
            accountId: outsider.id, accessLevel: 'view' } });
        const preview = await previewDiscussionSecondOpinion({ authentication, actorAccountId: owner.id, request: {
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            participants: [{ kind: 'account', accountId: reader.id }],
            reviewers: [{ selection: { kind: 'session', session: { serverId: 'home', sessionId: reviewer.id } } }],
        } });
        expect(preview).toMatchObject({ ok: true, value: { discussionDisclosure: { ok: true },
            missingDiscussionSourceAccountIds: [], reviewers: [{ disclosure: { ok: true }, missingSourceAccountIds: [] }] } });
        // The post must re-admit the actual Session audience, not rely on this successful preview or invite.
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id, createdByAccountId: owner.id,
            accountId: outsider.id, accessLevel: 'view' } });
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: reviewer.id } },
            { t: 'text' as const, text: 'Check this answer' }] };
        const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(),
            content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [], mentionedSessionIds: [reviewer.id],
            replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } });
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: post }))
            .toEqual({ ok: false, error: 'discussion_access_forbidden' });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(1);
        expect(await db.discussion.findUnique({ where: { id: discussionId }, select: { messageSeq: true } })).toEqual({ messageSeq: 1 });
        expect(await readDiscussionMessages({ authentication, actorAccountId: outsider.id, discussionId }))
            .toMatchObject({ ok: false });
    });
    it('rechecks source disclosure on invite and addressed post, withholding the deleted source quote while retaining independent chat', async () => {
        const { owner, reader, source, request } = await fixture();
        const share = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: reviewer.id } } })).toMatchObject({ ok: true });
        await db.sessionGrant.delete({ where: { principalKind: 'account', id: share.id } });
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: reviewer.id } },
            { t: 'text' as const, text: 'Check this answer' }] };
        const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(),
            content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [], mentionedSessionIds: [reviewer.id] });
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: post }))
            .toMatchObject({ ok: false, error: 'discussion_access_forbidden' });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(1);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'account', accountId: outsider.id } } })).toMatchObject({ ok: false });
        expect(await db.discussionGrant.count({ where: { principalKind: 'account', discussionId, accountId: outsider.id } })).toBe(0);
        expect(await deleteOwnedSession({ sessionId: source.id, ownerAccountId: owner.id, reason: 'user_request' }))
            .toEqual({ ok: true });
        expect(await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId }))
            .toMatchObject({ ok: true, value: { messages: [] } });
        const ordinary = document('The source is now unavailable');
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: crypto.randomUUID(),
                content: { t: 'plain', v: ordinary }, authoredContent: ordinary, mentionedAccountIds: [] }) })).toMatchObject({ ok: true });
        expect(await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId }))
            .toMatchObject({ ok: true, value: { messages: [{ seq: 2, content: { t: 'plain', v: ordinary } }] } });
    });
    it.each(['session', 'message'] as const)('invites into the retained Discussion after its source %s is deleted without granting source access', async deleted => {
        const { owner, reader, source, answer, request } = await fixture();
        const share = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const invite = () => inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: reviewer.id } } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, outsider.id);
        const grant = () => inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'account', accountId: outsider.id } } });
        // A live private source still requires explicit access for the new audience.
        await db.sessionGrant.delete({ where: { principalKind: 'account', id: share.id } });
        expect(await invite()).toEqual({ ok: false, error: 'discussion_access_forbidden' });
        expect(await grant()).toEqual({ ok: false, error: 'discussion_access_forbidden' });
        expect(await setDiscussionGrant({ authentication, actorAccountId: owner.id, discussionId,
            request: { principal: { kind: 'account', accountId: reader.id }, accessLevel: 'admin' } })).toMatchObject({ ok: true });
        const readerReviewer = await db.session.create({ data: { accountId: reader.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        // The source still exists: loss of the configuring actor's transcript access is not deletion.
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: reader.id, discussionId,
            request: { participant: { kind: 'session', sessionId: readerReviewer.id } } }))
            .toEqual({ ok: false, error: 'discussion_content_unavailable' });
        expect(await db.discussionParticipant.count({ where: { discussionId } })).toBe(0);
        expect(await db.sessionFollowEdge.count({ where: { sourceDiscussionId: discussionId } })).toBe(0);
        await db.session.update({ where: { id: source.id }, data: { encryptionMode: 'e2ee' } });
        expect(await invite()).toEqual({ ok: false, error: 'discussion_content_unavailable' });
        await db.session.update({ where: { id: source.id }, data: { encryptionMode: 'plain' } });
        if (deleted === 'session') expect(await deleteOwnedSession({ sessionId: source.id, ownerAccountId: owner.id, reason: 'user_request' })).toEqual({ ok: true });
        else await db.sessionMessage.delete({ where: { id: answer.id } });
        const admitted = await invite();
        expect(admitted).toMatchObject({ ok: true, value: { changed: true } });
        expect(JSON.stringify(admitted)).not.toContain('Private answer');
        expect(await invite()).toMatchObject({ ok: true, value: { changed: false } });
        expect(await grant()).toMatchObject({ ok: true });
        expect(await db.discussionParticipant.count({ where: { discussionId, sessionId: reviewer.id } })).toBe(1);
        expect(await db.sessionFollowEdge.findFirst({ where: { sourceDiscussionId: discussionId, destinationSessionId: reviewer.id } }))
            .toMatchObject({ sourceSessionId: null, deliveredTranscriptSeq: 1 });
        expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(0);
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(1);
        expect(await createDiscussion({ authentication, actorAccountId: owner.id, request }))
            .toEqual({ ok: false, error: 'discussion_content_unavailable' });
        expect(await createDiscussion({ authentication, actorAccountId: owner.id, request: { ...request, creationLocalId: crypto.randomUUID() } }))
            .toEqual({ ok: false, error: 'discussion_content_unavailable' });
        expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(1);
    });
    it.each([
        { mode: 'e2ee', place: 'colleague', caller: 'ui', refused: true }, { mode: 'e2ee', place: 'colleague', caller: 'agent', refused: true },
        { mode: 'e2ee', place: 'colleague', caller: 'ui', refused: false, askedInApp: true },
        { mode: 'e2ee', place: 'colleague', caller: 'agent', refused: false, appStarts: true },
        { mode: 'e2ee', place: 'colleague', caller: 'agent', refused: true, appStarts: false },
        { mode: 'e2ee', place: 'own', caller: 'ui', refused: false }, { mode: 'e2ee', place: 'own', caller: 'agent', refused: false },
        { mode: 'plain', place: 'colleague', caller: 'ui', refused: false }, { mode: 'plain', place: 'colleague', caller: 'agent', refused: false },
        { mode: 'plain', place: 'colleague', caller: 'ui', refused: false, lost: 'access_denied' }, { mode: 'plain', place: 'colleague', caller: 'agent', refused: false, lost: 'access_denied' },
        { mode: 'plain', place: 'own', caller: 'ui', refused: false, lost: 'machine_unavailable' }, { mode: 'e2ee', place: 'own', caller: 'agent', refused: false, lost: 'machine_unavailable' },
    ] as const)('says before the Ask whether a new reviewer can start on the chosen computer ($mode Account, $place computer, asked by $caller, in the App: $askedInApp, then lost: $lost)', async row => {
        const { mode, place, caller, refused } = row;
        const { owner, reader, source, answer } = await fixture();
        if (mode === 'e2ee') await createRotatedE2eeAccount({ existingAccountId: owner.id });
        // A computer's stored details follow its own owner's Account.
        const stored = mode === 'e2ee' && place === 'own'
            ? { metadata: 'encrypted', daemonState: 'encrypted', dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                dataKey: new Uint8Array(randomBytes(32)), recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes })) }
            : { metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                daemonState: encodePlainMachineStoredContent({ status: 'running' }), dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) };
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: place === 'own' ? owner.id : reader.id, installationId: crypto.randomUUID(),
            ...stored, active: true,
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        if (place === 'colleague') expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: reader.id, machineId: machine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const executionTarget = { serverId: 'home', machineId: machine.id };
        const directory = { kind: 'path' as const, path: '/work' };
        const askingMachineId = 'appStarts' in row ? (await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, installationId: crypto.randomUUID(), active: true,
            metadata: 'encrypted', daemonState: 'encrypted',
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                dataKey: new Uint8Array(randomBytes(32)), recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes })),
        } })).id : undefined;
        if (askingMachineId && 'appStarts' in row && row.appStarts) {
            const askingMachine = await db.machine.findUniqueOrThrow({ where: { id: askingMachineId } });
            await db.accessKey.create({ data: { accountId: owner.id, machineId: askingMachineId, sessionId: source.id, data: 'opaque' } });
            await db.session.update({ where: { id: source.id }, data: { runtimeMachineTarget: {
                homeId: await getOrCreateServerIdentityId(), accountId: owner.id, sessionId: source.id,
                machineId: askingMachineId, installationId: askingMachine.installationId!,
            } } });
        }
        const mutations: string[] = [];
        // The HTTP and transcript ports only. The preview, its admission and the executor are real.
        const executor = createActionExecutor({
            discussionAction: async ({ actionId, input }) => {
                if (actionId === 'discussion.second_opinion.start') return previewDiscussionSecondOpinion({ actorAccountId: owner.id, authentication,
                    ...('askedInApp' in row ? { askedInApp: true } : {}),
                    ...(askingMachineId ? { askingMachineId } : {}),
                    request: projectDiscussionSecondOpinionPreviewInputV1(DiscussionSecondOpinionStartInputV1Schema.parse(input)) });
                mutations.push(actionId);
                return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
            },
            sessionTranscriptGet: async () => ({ ok: true, sessionId: source.id, items: [{ id: answer.id, semanticRole: 'assistant', role: 'assistant',
                kind: 'message', createdAt: 1, text: 'Private answer' }], hasMore: false, nextCursor: null,
                diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } }),
            approvalsCreate: async () => { mutations.push('approval'); return { artifactId: 'approval' }; },
        } as ActionExecutorDeps);
        const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: Object.fromEntries(['discussion.second_opinion.start',
            'discussion.create', 'discussion.invite', 'discussion.post', 'session.transcript.get'].map(id => [id, ['ui']])) });
        const context = caller === 'ui' ? { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', actionsSettings }
            : { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home', actionsSettings: normalizeActionsSettingsV1({ v: 1 }), runtimeAccountId: owner.id, defaultSessionId: source.id,
                defaultSessionMachineId: askingMachineId ?? 'machine', actionRequestId: 'ask-opinion',
                actionCaller: { kind: 'session' as const, sessionId: source.id, starterDepth: 0, turnDepth: 0 } };
        const request = { intent: 'preview', title: 'Second opinion', question: 'What would you change?',
            source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            reviewers: [
                { participantSlotId: 'model', selection: { kind: 'model', launch: { executionTarget, directory,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } },
                { participantSlotId: 'role', selection: { kind: 'agent', choice: { kind: 'role', roleId: 'reviewer' }, placement: { executionTarget, directory } } },
            ],
            retry: { creationLocalId: crypto.randomUUID(), quoteLocalId: crypto.randomUUID(), questionLocalId: crypto.randomUUID() } };
        const previewed = await executor.execute('discussion.second_opinion.start', request, context);
        const disclosure = refused ? { ok: false, reason: 'destination_runtime_not_allowed' } : { ok: true };
        expect(previewed, JSON.stringify(previewed)).toMatchObject({ ok: true, result: { status: 'preview', preview: { reviewers: [{ disclosure }, { disclosure }] } } });
        if (!previewed.ok) throw new Error(previewed.errorCode);
        const shown = DiscussionSecondOpinionStartResultV1Schema.parse(previewed.result);
        if (shown.status !== 'preview') throw new Error('Expected the preview');
        expect(shown.preview).toMatchObject('appStarts' in row && row.appStarts ? { requesterAppStartsReviewers: true } : {});
        if (!('appStarts' in row && row.appStarts)) expect(shown.preview).not.toHaveProperty('requesterAppStartsReviewers');
        const one = { ...request, reviewers: request.reviewers.slice(0, 1), intent: 'ask', confirmedPreview: { ...shown.preview, reviewers: shown.preview.reviewers.slice(0, 1) } };
        if ('lost' in row) {
            if (row.lost === 'access_denied') await db.machineGrant.deleteMany({ where: { machineId: machine.id } });
            else await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            // The computer's own refusal, as the start would give it.
            expect(await executor.execute('discussion.second_opinion.start', request, context)).toMatchObject({ ok: false, errorCode: row.lost });
            if (caller === 'ui') expect(await executor.execute('discussion.second_opinion.start', one, context))
                .toMatchObject({ ok: true, result: { status: 'pending', stage: 'grant', errorCode: row.lost, grantedAccountIds: [] } });
            expect(mutations).toEqual([]);
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
            return;
        }
        if ('askedInApp' in row) {
            // The person's App starts each reviewer there with this Discussion's key, one or several.
            await executor.execute('discussion.second_opinion.start', one, context);
            await executor.execute('discussion.second_opinion.start', { ...request, intent: 'ask', confirmedPreview: shown.preview }, context);
            expect(mutations).toEqual(['discussion.create', 'discussion.create']);
            // An Account that has not finished its encryption setup has no such start.
            await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At: null, pqSigningPublicKey: null } });
            expect(await executor.execute('discussion.second_opinion.start', request, context)).toMatchObject({ ok: true,
                result: { preview: { reviewers: [{ disclosure: { ok: false, reason: 'destination_runtime_not_allowed' } }, { disclosure: { ok: false } }] } } });
            return;
        }
        const asked = await executor.execute('discussion.second_opinion.start', one, context);
        if (!refused) {
            expect(mutations, JSON.stringify(asked)).toEqual([caller === 'agent' ? 'approval' : 'discussion.create']);
            return;
        }
        expect(asked).toMatchObject({ ok: false });
        expect(JSON.stringify(asked)).toContain(PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE);
        // A preview confirmed before the Account was encrypted or the computer changed hands stops at the same point.
        if (caller === 'ui') expect(await executor.execute('discussion.second_opinion.start', { ...one, confirmedPreview: { ...one.confirmedPreview,
            reviewers: one.confirmedPreview.reviewers.map(reviewer => ({ ...reviewer, disclosure: { ok: true } })) } }, context))
            .toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false });
        expect(mutations).toEqual([]);
        expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
    });
    it('exposes the closed read-only preview route and previews a model without creating its Session', async () => {
        const { owner, source, answer } = await fixture();
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        // Authentication is the system boundary. Route parsing and all access/key/disclosure owners remain real.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = owner.id;
            request.authAuthority = 'present_user';
            request.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        // Registered without an installation: the older start route still serves it.
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        const payload = { source: { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: source.id }, messageId: answer.id } },
            publisherSessionId: source.id,
            reviewers: [{ selection: { kind: 'model', launch: {
                executionTarget: { serverId: 'home', machineId: machine.id }, directory: { kind: 'path', path: '/work' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            } }, participantSlotId: 'slot' }] };
        const before = await db.session.count();
        try {
            const response = await app.inject({ method: 'POST', url: DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, payload });
            expect(response.statusCode).toBe(200);
            expect(DiscussionSecondOpinionPreviewResponseV1Schema.parse(response.json())).toMatchObject({ ok: true, value: {
                sourceContentReady: true, discussionAudienceAccountIds: [owner.id], missingDiscussionSourceAccountIds: [],
                publisher: { sessionId: source.id, answerPolicy: 'when_addressed', audienceAccountIds: [owner.id], disclosure: { ok: true } },
                reviewers: [{ runtimeAccountId: null, sourceAccess: 'read', audienceAccountIds: [owner.id], disclosure: { ok: true } }],
            } });
            expect(await db.session.count()).toBe(before);
            expect((await app.inject({ method: 'POST', url: DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1,
                payload: { ...payload, quote: 'Unauthorized preview text' } })).statusCode).toBe(400);
        } finally { await app.close(); }
    });
});
