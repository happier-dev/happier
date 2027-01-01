import { randomUUID } from 'node:crypto';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { deriveArtifactStoredKindV1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import tweetnacl from 'tweetnacl';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildDiscussionMutationRequestBodyV1, DISCUSSION_AGENT_POST_EVENT_V1, DISCUSSION_DEFAULT_PAGE_SIZE_V1, DiscussionAgentPostResponseV1Schema, DiscussionCreateRequestV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionListQueryV1Schema } from '@happier-dev/protocol/discussions/query';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputRequestV1Schema, SessionInputAdmissionReceiptV1Schema,
    settleSessionInputRequestV1, settleSessionMessageProvenanceV1, SESSION_MESSAGE_PROVENANCE_META_KEY,
    withSessionInputAuthorityV1, withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createSessionInputReplyProgressInTx, projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { enqueuePendingMessageByAuthenticatedMachine, materializeNextPendingMessage, resolveAcceptedPendingDelivery,
    settlePendingInputAdmission } from '@/app/session/pending/pendingMessageService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createArtifact, updateArtifact } from '@/app/artifacts/artifactWriteService';
import { decideArtifactEditProposal } from '@/app/artifacts/artifactEditProposalService';
import { commitArtifactRecipientKeyEnvelopesInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { auth } from '@/app/auth/auth';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { observePendingSessionFollowForDestinationInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { updateAccountFollowCreationPreferencesInTx } from '@/app/session/follow/accountFollowCreationPreferences';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { getSocketHandler } from '@/app/api/testkit/socketHarness';
import { commitDiscussionRecipientKeyEnvelopes, inviteDiscussionParticipant, setDiscussionGrant, setDiscussionParticipantPolicy } from './accessService';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { sealSessionStoredContent } from '../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';
import { createReadyMachineContentRootSlot } from '@/testkit/rotatedAccount';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { plainMachine, publisherSocket } from './discussionPublisher.testkit';
import { archiveDiscussion, createDiscussion, postDiscussionMessage } from './mutations';

const authentication = createPresentUserSessionAccessAuthentication();

describe('resolved canvas discussions through the authenticated route and real writer', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-canvas-archive-', initEncrypt: true, initAuth: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function createCanvasThread(encryptionMode: 'plain' | 'e2ee') {
        const encrypted = encryptionMode === 'e2ee';
        const owner = encrypted ? await createEnrolledE2eeFixtureAccount() : await db.account.create({ data: { encryptionMode } });
        const sealForAccount = async (accountId: string, purpose: 'artifact' | 'discussion', dataKey: Uint8Array) => {
            const current = await inTx(async tx => (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId));
            if (!current) throw new Error('Missing current Account recipient for the Canvas fixture');
            return sealAccountRecipientDataKey({ purpose, recipient: { kind: 'other', recipient: current.recipient },
                dataKey, randomBytes: tweetnacl.randomBytes });
        };
        const artifactDataKey = encrypted ? tweetnacl.randomBytes(32) : null;
        const artifactKey = artifactDataKey && await sealForAccount(owner.id, 'artifact', artifactDataKey);
        const createdCanvas = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
            header: encrypted ? new Uint8Array([1]) : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: DESIGN_WORK_ARTIFACT_KIND_V1 })),
            body: encrypted ? new Uint8Array([2]) : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            ...(artifactKey ? { dataEncryptionKey: privacyKit.decodeBase64(artifactKey.encryptedDataKey),
                expectedOwnerContentPublicKeyFingerprint: artifactKey.recipientContentPublicKeyFingerprint }
                : { dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) }),
        });
        if (!createdCanvas.ok) throw new Error(createdCanvas.error);
        const ref = { serverId: 'test-home', artifactId: createdCanvas.artifact.id };
        const target = { v: 1, ref, baseRevision: { headerVersion: createdCanvas.artifact.headerVersion, bodyVersion: createdCanvas.artifact.bodyVersion },
            frameId: 'frame', frameRevision: 1, nodeId: 'headline' };
        const message = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });
        const evidence = (character: string) => ({ kind: 'e2eeTag' as const, tag: character.repeat(43) });
        const initial = prepareCanvasDiscussionMutationV1({ target, localId: randomUUID(), content: message('A note on the headline.') }, ref.serverId);
        if (initial.actionId !== 'discussion.create' || !initial.input.creationLocalId || !initial.input.firstMessage.localId) {
            throw new Error('Expected the Canvas Discussion root');
        }
        const { anchor, creationLocalId, firstMessage } = initial.input;
        const title = { v: 1 as const, title: initial.input.title };
        const discussionDataKey = encrypted ? tweetnacl.randomBytes(32) : null;
        const discussionKey = discussionDataKey && await sealForAccount(owner.id, 'discussion', discussionDataKey);
        const root = await createDiscussion({ authentication, actorAccountId: owner.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', anchor, creationLocalId,
            ...(discussionKey ? { titleContent: { t: 'encrypted', c: 'sealed-title' }, creationEqualityEvidenceV1: evidence('A'),
                dataEncryptionKey: discussionKey.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: discussionKey.recipientContentPublicKeyFingerprint }
                : { titleContent: { t: 'plain', v: title } }),
            firstMessage: { ...firstMessage, localId: firstMessage.localId, mentionedAccountIds: [],
                authoredContent: firstMessage.content,
                ...(encrypted ? { content: { t: 'encrypted', c: 'sealed-root' }, requestEqualityEvidenceV1: evidence('E') }
                    : { content: { t: 'plain', v: firstMessage.content } }),
            },
        }) });
        if (!root.ok) throw new Error(root.error);
        return { owner, target, root: root.value, message, evidence, artifactKey, discussionKey,
            sealArtifactKeyFor: (accountId: string) => artifactDataKey && sealForAccount(accountId, 'artifact', artifactDataKey),
            sealDiscussionKeyFor: (accountId: string) => discussionDataKey && sealForAccount(accountId, 'discussion', discussionDataKey) };
    }

    it('replays a Build picture mark only for the same creator and exact root', async () => {
        const { owner, target, message } = await createCanvasThread('plain');
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const localId = randomUUID();
        const content = { ...message('Mark this off-center badge.'), canvasBuildPicture: {
            v: 1 as const, number: 7, viewId: 'checkout', picture: 'built' as const, strokes: [[{ x: 0.1, y: 0.6 }]],
        } };
        const note = (noteId: string, authored = content) => {
            const prepared = prepareCanvasDiscussionMutationV1({ target: { v: 1, ref: target.ref, baseRevision: target.baseRevision },
                localId: noteId, content: authored }, target.ref.serverId);
            if (prepared.actionId !== 'discussion.create' || !prepared.input.creationLocalId || !prepared.input.firstMessage.localId) {
                throw new Error('Expected the Build-mark Discussion root');
            }
            const { anchor, creationLocalId, firstMessage, title } = prepared.input;
            return buildDiscussionMutationRequestBodyV1({ kind: 'create', anchor, creationLocalId,
                titleContent: { t: 'plain', v: { v: 1, title } }, firstMessage: { ...firstMessage, localId: firstMessage.localId,
                    mentionedAccountIds: [], authoredContent: firstMessage.content, content: { t: 'plain', v: firstMessage.content } } });
        };
        const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const ownerToken = await token(owner.id);
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerDiscussionRoutes(app);
        onTestFinished(() => app.close());
        const request = note(localId);
        const replay = { ...request, replayOnly: true as const };
        const post = (payload: typeof request & { replayOnly?: true }, credential = ownerToken) => app.inject({
            method: 'POST', url: '/v1/discussions', payload, headers: { authorization: `Bearer ${credential}` },
        });
        const firstAttempt = await post(replay);
        expect(firstAttempt.statusCode).toBe(404);
        expect(firstAttempt.json()).toEqual({ error: 'discussion_creation_required' });
        const created = await post(request);
        expect(created.statusCode).toBe(200);
        const repeated = await post(replay);
        expect(repeated.statusCode).toBe(200);
        expect(repeated.json()).toEqual(created.json());

        const changed = await post({ ...note(localId, { ...content, canvasBuildPicture: { ...content.canvasBuildPicture, strokes: [[{ x: 0.9, y: 0.6 }]] } }),
            replayOnly: true });
        expect(changed.statusCode).toBe(409);
        expect(changed.json()).toEqual({ error: 'discussion_idempotency_conflict' });
        for (const absent of [await post({ ...note(randomUUID()), replayOnly: true }), await post(replay, await token(other.id))]) {
            expect(absent.statusCode).toBe(404);
            expect(absent.json()).toEqual({ error: 'discussion_creation_required' });
        }
        expect(await db.discussionMessage.count({ where: { discussionId: created.json().discussion.id } })).toBe(1);
    });

    it.each([['plain', 'when_addressed'], ['e2ee', 'every_message']] as const)(
        'delivers a Canvas reply to its answering parent as information with %s storage and %s policy', async (encryptionMode, answerPolicy) => {
        const { owner, target, root, message, evidence } = await createCanvasThread(encryptionMode);
        const encrypted = encryptionMode === 'e2ee';
        const ref = target.ref;
        const receiver = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode, metadata: '{}' } });
        const discussionId = root.discussion.id;
        const policy: FollowPolicyV1 = { preset: 'custom', events: { needs_you: { decision: { delivery: 'interrupt' } },
            person_wrote: { delivery: 'interrupt' } } };
        await inTx(tx => updateAccountFollowCreationPreferencesInTx(tx, { accountId: owner.id,
            patch: { discussionReceivePolicy: policy } }));
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant: { kind: 'session', sessionId: receiver.id }, answerPolicy } })).toMatchObject({ ok: true });
        const parentText = message('I revised the contrast.');
        const parent = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(), authoredContent: parentText, mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: root.firstMessage.id },
                ...(encrypted ? { content: { t: 'encrypted', c: 'sealed-parent' }, requestEqualityEvidenceV1: evidence('I') }
                    : { content: { t: 'plain', v: parentText } }),
            }), producer: { v: 1, kind: 'agent', sessionId: receiver.id } });
        if (!parent.ok) throw new Error(parent.error);
        const prepared = prepareCanvasDiscussionMutationV1({
            target, localId: randomUUID(), parentMessageRef: createDiscussionMessageRefV1({ serverId: ref.serverId, discussionId }, parent.value.message),
            content: message('I noticed the contrast improved.'),
        }, ref.serverId);
        if (prepared.actionId !== 'discussion.reply' || !prepared.input.localId) throw new Error('Expected the Canvas Discussion reply');
        const { content, localId, replyTarget, mentionedSessionIds } = prepared.input;
        const request = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId, authoredContent: content,
            ...(encrypted ? { content: { t: 'encrypted', c: 'sealed-comment' }, requestEqualityEvidenceV1: evidence('M') }
                : { content: { t: 'plain', v: content } }), replyTarget, mentionedSessionIds, mentionedAccountIds: [] });
        const reply = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request });
        if (!reply.ok) throw new Error(reply.error);
        expect(reply.value.message.replyTarget).toEqual({ kind: 'message', messageId: parent.value.message.id });
        const observed = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
            principal: { kind: 'destination_runtime', destinationRuntimeAccountId: owner.id, authentication }, destinationSessionId: receiver.id,
        }));
        const addressing = { discussionId, messageId: reply.value.message.id,
            throughSeq: reply.value.message.seq, participantSessionId: receiver.id };
        expect(observed.observations).toEqual([{ source: { kind: 'discussion', discussionId }, destinationSessionId: receiver.id,
            policy, event: { kind: 'person_wrote' }, addressing }]);
        const [observation] = observed.observations;
        if (!observation || !('addressing' in observation)) throw new Error('Expected the committed Canvas Follow recipient');
        if (encrypted) {
            // The deployed Machine opens sealed payloads. Here the Home still
            // has to admit the E2EE original without reading its content.
            expect(await inTx(tx => createSessionInputReplyProgressInTx(tx, {
                accountId: owner.id, authentication, requestSessionId: receiver.id,
                reply: { mode: 'return', discussion: observation.addressing },
            }))).toMatchObject({ disposition: 'observing', discussion: addressing });
        } else {
            await getOrCreateServerIdentityId();
            const { machine } = await publisherSocket(owner.id, receiver.id);
            const current = await db.session.findUniqueOrThrow({ where: { id: receiver.id } });
            const publisherAuthority = { accountId: owner.id, sessionId: receiver.id, machineId: machine.id, committedFence: current.lastActiveAt };
            const inputLocalId = deriveDiscussionFollowInputLocalIdV1(observation.addressing);
            const returnAddress = { mode: 'return' as const, discussion: observation.addressing };
            const inputRequest = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
                discussionAddressing: observation.addressing, replyIntent: { mode: 'return' } });
            if (!('kind' in content) || content.kind !== 'canvas_node_comment') throw new Error('Expected the authored Canvas comment');
            const note = content.content.parts.find(part => part.t === 'text');
            if (!note) throw new Error('Expected the authored Canvas note');
            const pendingContent = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: note.text },
                meta: withSessionInputRequestV1({}, inputRequest) } };
            expect(await enqueuePendingMessageByAuthenticatedMachine({
                accountId: owner.id, sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: receiver.id,
                localId: inputLocalId, content: pendingContent, requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1, reply: returnAddress,
            })).toEqual({ status: 'accepted', localId: inputLocalId });

            const pendingTarget = { actorUserId: owner.id, sessionId: receiver.id, publisherAuthority };
            const claim = await materializeNextPendingMessage({ ...pendingTarget,
                deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
            expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId: inputLocalId } });
            if (!claim.ok || !claim.didMaterialize) throw new Error('Expected the original Canvas note to reach provider intake');
            const receipt = SessionInputAdmissionReceiptV1Schema.parse(claim.message.inputAdmissionReceipt);
            const finalContent = { ...pendingContent, v: { ...pendingContent.v, meta: {
                ...withSessionInputAuthorityV1(pendingContent.v.meta, settleSessionInputRequestV1({
                    request: inputRequest, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt })),
                [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({
                    request: inputRequest, requestedProvenance: undefined, inputAdmissionReceipt: receipt }),
            } } };
            expect(await settlePendingInputAdmission({ ...pendingTarget, localId: inputLocalId,
                decision: { kind: 'admit', finalContent, validation: { reply: returnAddress, autonomousCheckIn: { afterTurns: 5 } } } }))
                .toMatchObject({ ok: true, result: { status: 'accepted', localId: inputLocalId } });

            const turnId = randomUUID();
            // The provider accepts the input at the native turn boundary.
            const turn = await db.sessionTurn.create({ data: {
                sessionId: receiver.id, turnId, status: 'running', startedAt: 1n, updatedAt: 1n,
            } });
            expect(await resolveAcceptedPendingDelivery({ ...pendingTarget, localId: inputLocalId, acceptedTurn: { kind: 'newTurn', turnId } }))
                .toMatchObject({ ok: true, didResolve: true });
            const original = () => db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: receiver.id, localId: inputLocalId } } });
            const input = await original();
            expect(input).toMatchObject({ acceptedTurnId: turnId, content: finalContent, replyProgress: { disposition: 'observing', discussion: addressing } });
            const completed = await db.sessionTurn.update({ where: { id: turn.id }, data: {
                status: 'completed', updatedAt: 2n, transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [input.seq] }),
            } });
            await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, completed));
            expect((await original()).replyProgress).toMatchObject({ disposition: 'released', outcome: { kind: 'terminal_no_result' } });
            expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(3);
        }
        expect(reply.value.message.addressingV1).not.toHaveProperty('informationalSessionIds');
        expect(reply.value.message.participantDeliveryV1 ?? []).toEqual([]);
    });

    it.each(['plain', 'e2ee'] as const)('admits a person replying on someone else’s shared Design (%s)', async encryptionMode => {
        const { owner, target, root, message, evidence, artifactKey, discussionKey, sealArtifactKeyFor, sealDiscussionKeyFor }
            = await createCanvasThread(encryptionMode);
        const reviewer = encryptionMode === 'e2ee' ? await createEnrolledE2eeFixtureAccount()
            : await db.account.create({ data: { encryptionMode } });
        await makeShareEligibleForTest(owner.id, [reviewer.id]);
        const discussionId = root.discussion.id;
        const principal = { kind: 'account' as const, accountId: reviewer.id };
        expect(await setDiscussionGrant({ authentication, actorAccountId: owner.id, discussionId,
            request: { principal, accessLevel: 'view' } })).toMatchObject({ ok: true });
        if (discussionKey) {
            const recipient = await sealDiscussionKeyFor(reviewer.id);
            if (!recipient) throw new Error('Expected the reviewer’s Discussion key envelope');
            expect(await commitDiscussionRecipientKeyEnvelopes({ authentication, actorAccountId: owner.id, discussionId,
                request: { expectedDataEncryptionKey: discussionKey.encryptedDataKey, recipientKeyEnvelopes: [recipient] } }))
                .toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [reviewer.id] } });
        }
        const prepared = prepareCanvasDiscussionMutationV1({
            target, localId: randomUUID(), content: message('The contrast reads well.'),
            parentMessageRef: createDiscussionMessageRefV1({ serverId: target.ref.serverId, discussionId }, root.firstMessage),
        }, target.ref.serverId);
        if (prepared.actionId !== 'discussion.reply' || !prepared.input.localId) throw new Error('Expected a reply');
        const { content, localId, replyTarget } = prepared.input;
        const request = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId, replyTarget, authoredContent: content, mentionedAccountIds: [],
            ...(discussionKey ? { content: { t: 'encrypted', c: 'sealed-reviewer-comment' }, requestEqualityEvidenceV1: evidence('J') }
                : { content: { t: 'plain', v: content } }) });
        const token = await auth.createToken(reviewer.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerDiscussionRoutes(app);
        onTestFinished(() => app.close());
        const post = (automated = false) => app.inject({ method: 'POST', url: `/v1/discussions/${discussionId}/messages`,
            payload: request, headers: { authorization: `Bearer ${token}`,
                ...(automated ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) },
        });
        const viewOnly = await post();
        expect(viewOnly.statusCode).toBe(409);
        expect(viewOnly.json()).toEqual({ error: 'discussion_content_unavailable' });
        // Sharing the Design itself lets the reader comment without granting Design edit rights.
        const artifactId = target.ref.artifactId;
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            authentication, actorAccountId: owner.id, artifactId, principal, accessLevel: 'view',
        }))).toMatchObject({ ok: true });
        if (artifactKey) {
            const recipient = await sealArtifactKeyFor(reviewer.id);
            if (!recipient) throw new Error('Expected the reviewer’s Design key envelope');
            expect(await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { authentication,
                actorAccountId: owner.id, artifactId, expectedDataEncryptionKey: artifactKey.encryptedDataKey,
                recipientKeyEnvelopes: [recipient],
            }))).toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [reviewer.id] } });
        }
        const automated = await post(true);
        expect(automated.statusCode).toBe(403);
        expect(automated.json()).toEqual({ error: 'discussion_post_denied' });
        const reply = await post();
        expect(reply.statusCode).toBe(200);
        expect(reply.json()).toMatchObject({ messageSeq: 2, message: { authorAccountId: reviewer.id, producerV1: null, replyTarget } });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
    });

    it('takes a comment on what was built from somebody who can only view the Design, and nothing that changes it', async () => {
        const { owner, target, root, message } = await createCanvasThread('plain');
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [viewer.id]);
        const { artifactId, serverId } = target.ref;
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { authentication, actorAccountId: owner.id, artifactId,
            principal: { kind: 'account', accountId: viewer.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
        const note = prepareCanvasDiscussionMutationV1({ target: { v: 1, ref: target.ref, baseRevision: target.baseRevision }, localId: randomUUID(),
            content: { ...message('The basket covers the price.'), canvasBuildPicture: {
                v: 1, number: 1, viewId: 'mobile', picture: 'built', strokes: [[{ x: 0.5, y: 0.1 }]] } } }, serverId);
        if (note.actionId !== 'discussion.create' || !note.input.creationLocalId || !note.input.firstMessage.localId) throw new Error('Expected a new comment');
        const { anchor, creationLocalId, firstMessage, title } = note.input;
        const said = await createDiscussion({ authentication, actorAccountId: viewer.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', anchor, creationLocalId, titleContent: { t: 'plain', v: { v: 1, title } }, firstMessage: { ...firstMessage,
                localId: firstMessage.localId, mentionedAccountIds: [], authoredContent: firstMessage.content, content: { t: 'plain', v: firstMessage.content } } }) });
        expect(said).toMatchObject({ ok: true, value: { firstMessage: { authorAccountId: viewer.id } } });

        expect(await archiveDiscussion({ authentication, actorAccountId: viewer.id, discussionId: root.discussion.id }))
            .toMatchObject({ ok: false, error: 'discussion_manage_denied' });
        const before = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
        expect(await updateArtifact({ authentication, actorUserId: viewer.id, artifactId, body: {
            bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 2 })), expectedVersion: target.baseRevision.bodyVersion } }))
            .toMatchObject({ ok: false, error: ARTIFACT_VIEW_ONLY_V1 });
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId } })).toMatchObject({ bodyVersion: before.bodyVersion, body: before.body });
    });

    it.each(['plain', 'e2ee'] as const)('takes the answer of an Agent in a design thread it never joined, and keeps what the person set once it takes part (%s)', async encryptionMode => {
        const { owner, target, root, message, evidence } = await createCanvasThread(encryptionMode);
        const discussionId = root.discussion.id;
        const agent = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode, metadata: '{}' } });
        const machine = await plainMachine(owner.id);
        if ('cliEncryption' in owner) {
            // An encrypted Account's computer publishes only while it holds the current Account key.
            const installation = installationKeyPairFixture();
            const currentRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(owner.cliEncryption.contentRoot));
            const machineKey = createMachineDataEncryptionKeyV1({ material: owner.cliEncryption, dataKeyPublicKey: owner.content.publicKey,
                randomBytes: tweetnacl.randomBytes });
            const facts = sealSessionStoredContent({ mode: 'e2ee', ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' }, payload: {} });
            if (facts.t !== 'encrypted') throw new Error('Expected encrypted computer facts');
            await db.machine.update({ where: { id: machine.id }, data: { metadata: facts.c, dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
                installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey),
                contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId: owner.id, machineId: machine.id,
                    installationId: machine.installationId!, installation, currentRecipient }) } });
        }
        const { socket } = await publisherSocket(owner.id, agent.id, undefined, machine.id);
        const answer = async () => {
            const prepared = prepareCanvasDiscussionMutationV1({ target, localId: randomUUID(), content: message('The heading is shorter now.'),
                parentMessageRef: createDiscussionMessageRefV1({ serverId: target.ref.serverId, discussionId }, root.firstMessage) }, target.ref.serverId);
            if (prepared.actionId !== 'discussion.reply' || !prepared.input.localId) throw new Error('Expected the Canvas Discussion reply');
            const { content, localId, replyTarget } = prepared.input;
            const request = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId, authoredContent: content, replyTarget, mentionedAccountIds: [],
                ...(encryptionMode === 'e2ee' ? { content: { t: 'encrypted', c: 'sealed-answer' }, requestEqualityEvidenceV1: evidence('M') }
                    : { content: { t: 'plain', v: content } }) });
            let response: unknown;
            await getSocketHandler(socket, DISCUSSION_AGENT_POST_EVENT_V1)({ v: 1, sessionId: agent.id, discussionId, request }, (value: unknown) => { response = value; });
            return DiscussionAgentPostResponseV1Schema.parse(response);
        };
        const denied = { ok: false, error: 'discussion_post_denied' };
        const accepted = { ok: true, value: { message: { authorAccountId: owner.id,
            producerV1: { kind: 'agent', sessionId: agent.id }, replyTarget: { kind: 'message', messageId: root.firstMessage.id } } } };
        expect(await answer()).toMatchObject(accepted);
        // The same holds in a thread its own first proposal opened. Opening one never made it a participant.
        await db.discussionMessage.update({ where: { id: root.firstMessage.id }, data: { producerV1: { v: 1, kind: 'agent', sessionId: agent.id } } });
        expect(await answer()).toMatchObject(accepted);

        const participant = { kind: 'session' as const, sessionId: agent.id };
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant, answerPolicy: 'reads_only' } })).toMatchObject({ ok: true });
        expect(await answer()).toMatchObject(denied);
        expect(await setDiscussionParticipantPolicy({ authentication, actorAccountId: owner.id, discussionId,
            request: { participant, answerPolicy: 'drafts_for_approval' } })).toMatchObject({ ok: true });
        expect(await answer()).toMatchObject(denied);
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(3);

        // A thread about anything else still needs the Agent to take part.
        await db.discussionParticipant.deleteMany({ where: { discussionId, sessionId: agent.id } });
        await db.discussion.update({ where: { id: discussionId }, data: { anchorArtifactId: null } });
        expect(await answer()).toMatchObject(denied);
    });

    it('pages only roots published by the requested Run on the selected canvas', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: 'design_work.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        const canvas = { ref: { serverId: 'test-home', artifactId: created.artifact.id },
            revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
        const node = { v: 1, ref: canvas.ref, baseRevision: canvas.revision, frameId: 'frame', frameRevision: 1, nodeId: 'headline' };
        const runId = randomUUID();
        async function createThread(updatedAt: Date, sourceRunId?: string) {
            const result = await createDiscussion({ authentication, actorAccountId: owner.id,
                request: DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(), anchor: { kind: 'canvas', canvas },
                    titleContent: { t: 'plain', v: { v: 1, title: 'Canvas feedback' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'canvas_node_comment', node,
                        content: { v: 1, parts: [{ t: 'text', text: 'Keep this decision available.' }] } } },
                        mentionedAccountIds: [], replyTarget: { kind: 'canvas_node', canvas } } }) });
            if (!result.ok) throw new Error(result.error);
            await db.discussion.update({ where: { id: result.value.discussion.id }, data: { lastMessageAt: updatedAt } });
            if (sourceRunId) {
                // This read fixture represents a root stamped by admitted Workflow publication.
                await db.discussionMessage.update({ where: { id: result.value.firstMessage.id }, data: { producerV1: {
                    v: 1, kind: 'workflow', runId: sourceRunId, invocationRecordId: randomUUID(), invocationAttempt: '1',
                    execution: { kind: 'action', actionId: 'happier.design/actions/panel/judgeCandidates' }, outcome: 'answer',
                } } });
            }
            return result.value.discussion.id;
        }
        const selected = await createThread(new Date('2026-01-01'), runId);
        const newer = await createThread(new Date('2026-01-03'), randomUUID());
        await createThread(new Date('2026-01-02'));
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = incoming.headers['x-fixture-other'] ? other.id : owner.id;
            incoming.authAuthority = 'present_user'; incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        try {
            const url = `/v1/discussions?anchorCanvasArtifactId=${canvas.ref.artifactId}&state=active&limit=1`;
            const unfiltered = await app.inject({ method: 'GET', url });
            expect(DiscussionListResponseV1Schema.parse(unfiltered.json())).toMatchObject({
                discussions: [{ id: newer }], nextCursor: expect.any(String),
            });
            const scopedUrl = `${url}&producerRunId=${runId}`;
            const scoped = await app.inject({ method: 'GET', url: scopedUrl });
            expect(scoped.statusCode).toBe(200);
            expect(DiscussionListResponseV1Schema.parse(scoped.json())).toMatchObject({
                discussions: [{ id: selected, firstMessage: { producerV1: { kind: 'workflow', runId } } }], nextCursor: null,
            });
            const outside = await app.inject({ method: 'GET', url: scopedUrl, headers: { 'x-fixture-other': '1' } });
            expect(DiscussionListResponseV1Schema.parse(outside.json())).toEqual({ discussions: [], nextCursor: null });
        } finally { await app.close(); }
    });

    it('lists the newest open Canvas proposal behind ordinary replies and changes it after a decline', async () => {
        const { owner, target, root, message } = await createCanvasThread('plain');
        const discussionId = root.discussion.id;
        const actor = { authentication, actorAccountId: owner.id };
        const proposal = (text: string) => ({
            kind: 'canvas_edit_proposal' as const, proposal: { v: 1 as const, target: { ...target, v: 1 as const },
                operations: [{ op: 'set_text' as const, nodeId: target.nodeId, text }] },
        });
        async function append(content: ReturnType<typeof proposal> | ReturnType<typeof message>) {
            const posted = await postDiscussionMessage({ ...actor, discussionId, request: {
                localId: randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: root.firstMessage.id },
                content: { t: 'plain', v: content },
            } });
            if (!posted.ok) throw new Error(posted.error);
            return posted.value.message;
        }
        const earlier = await append(proposal('First adjustment'));
        const newest = await append(proposal('Second adjustment'));
        let reply = await append(message('I can take a look.'));
        for (let i = 1; i < DISCUSSION_DEFAULT_PAGE_SIZE_V1; i += 1) reply = await append(message(`Review note ${i}`));
        const tokenFor = (id: string) => auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const token = await tokenFor(owner.id);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsiderToken = await tokenFor(outsider.id);

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerDiscussionRoutes(app);
        onTestFinished(() => app.close());
        const get = async (url: string, credential = token) => {
            const response = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${credential}` } });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        const history = DiscussionMessagesResponseV1Schema.parse(await get(`/v1/discussions/${discussionId}/messages`));
        expect(history.messages).toHaveLength(DISCUSSION_DEFAULT_PAGE_SIZE_V1);
        expect(history.messages.map(row => row.id)).not.toContain(newest.id);
        const list = async (url: string, credential?: string) => DiscussionListResponseV1Schema.parse(await get(url, credential))
            .discussions.find(row => row.id === discussionId);
        const url = `/v1/discussions?anchorCanvasArtifactId=${target.ref.artifactId}&state=active`;
        expect(await list(url)).toMatchObject({ messageSeq: reply.seq, firstMessage: { id: root.firstMessage.id },
            newestOpenCanvasProposal: { id: newest.id, docEditProposalDispositionV1: { state: 'open' } } });
        const decline = (messageId: string) => decideArtifactEditProposal({ ...actor, kind: 'canvas', decision: 'decline',
            proposalRef: { kind: 'discussion', discussion: { serverId: target.ref.serverId, discussionId }, messageId } });
        expect(await decline(newest.id)).toMatchObject({ ok: true });
        expect(await list(url)).toMatchObject({ messageSeq: reply.seq, newestOpenCanvasProposal: { id: earlier.id } });
        expect(await decline(earlier.id)).toMatchObject({ ok: true });
        expect(await list(url)).toMatchObject({ messageSeq: reply.seq, newestOpenCanvasProposal: null });
        expect(await list(url, outsiderToken)).toBeUndefined();
        expect(await list('/v1/discussions?state=active')).toBeUndefined();
    });

    it('lists only archived discussions on the requested canvas and preserves the Doc active-only contract', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: 'design_work.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        const canvas = { ref: { serverId: 'test-home', artifactId: created.artifact.id },
            revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
        const node = { v: 1, ref: canvas.ref, baseRevision: canvas.revision, frameId: 'frame', frameRevision: 1, nodeId: 'headline' };
        const result = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(), anchor: { kind: 'canvas', canvas },
                titleContent: { t: 'plain', v: { v: 1, title: 'A resolved decision' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'canvas_node_comment', node,
                    content: { v: 1, parts: [{ t: 'text', text: 'Keep this decision available.' }] } } },
                    mentionedAccountIds: [], replyTarget: { kind: 'canvas_node', canvas } } }) });
        if (!result.ok) throw new Error(result.error);
        const archived = await archiveDiscussion({ authentication, actorAccountId: owner.id, discussionId: result.value.discussion.id });
        expect(archived.ok).toBe(true);
        const query = DiscussionListQueryV1Schema.parse({ state: 'archived', anchorCanvasArtifactId: canvas.ref.artifactId });
        expect(DiscussionListQueryV1Schema.safeParse({ state: 'archived', anchorDocArtifactId: canvas.ref.artifactId }).success).toBe(false);
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = owner.id; incoming.authAuthority = 'present_user'; incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        try {
            const response = await app.inject({ method: 'GET', url: `/v1/discussions?${new URLSearchParams({ state: query.state!, anchorCanvasArtifactId: query.anchorCanvasArtifactId! })}` });
            expect(response.statusCode).toBe(200);
            expect(DiscussionListResponseV1Schema.parse(response.json())).toMatchObject({ discussions: [{ id: result.value.discussion.id,
                firstMessage: { id: result.value.firstMessage.id }, capabilities: { restore: true } }] });
            const active = await app.inject({ method: 'GET', url: `/v1/discussions?anchorCanvasArtifactId=${canvas.ref.artifactId}&state=active` });
            expect(DiscussionListResponseV1Schema.parse(active.json()).discussions).toEqual([]);
            const other = await app.inject({ method: 'GET', url: '/v1/discussions?anchorCanvasArtifactId=another-canvas&state=archived' });
            expect(DiscussionListResponseV1Schema.parse(other.json()).discussions).toEqual([]);
        } finally { await app.close(); }
    });
});
