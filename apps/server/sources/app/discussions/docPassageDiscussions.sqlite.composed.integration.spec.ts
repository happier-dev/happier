import { createHash, randomUUID } from 'node:crypto';
import { createActionExecutor, FeaturesResponseSchema, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DISCUSSION_HTTP_PATHS_V1, DISCUSSION_LIST_DOC_PROPOSAL_ACCEPT_V1, DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema, DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { bindDiscussionActionHttpRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { buildDiscussionPublicReviewDisplayV1, DiscussionMessageContentV1StoredSchema } from '@happier-dev/protocol/discussions/content';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { DiscussionCreateResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionSummaryV1Schema } from '@happier-dev/protocol/discussions/models';
import { prepareCanvasDiscussionMutationV1, prepareDocDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { deriveDiscussionMutationEqualityTagV1, serializeDiscussionMutationEqualityIntentV1 } from '@happier-dev/protocol/discussions/equality';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';
import { createDiscussionActionDeps } from '../../../../cli/src/discussions/discussionActionDeps';
import { encrypt } from '../../../../cli/src/api/encryption';
import { openSessionStoredContent, sealSessionStoredContent } from '../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionInputReplyProgressInTx } from '@/app/session/messages/sessionMessageReply';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { decideArtifactEditProposal } from '@/app/artifacts/artifactEditProposalService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { archiveDiscussion, createDiscussion, postDiscussionMessage, restoreDiscussion } from './mutations';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { getDiscussion, listDiscussions, readDiscussionMessageInTx, readDiscussionMessages } from './queries';
import { readDiscussionAttention } from './attentionFacts';
import { readDiscussionAccountEncryptionInventoryInTx } from './accountEncryptionMigration';
import { setDiscussionReadCursor } from './readState';
import { inviteDiscussionParticipant, listDiscussionParticipants, removeDiscussionParticipant } from './accessService';

const authentication = createPresentUserSessionAccessAuthentication();
const text = (value: string) => ({ v: 1, parts: [{ t: 'text', text: value }] });

describe('Doc passage Discussions through the canonical writer and client codec (SQLite composition)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-doc-discussions-', initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'again / again!' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        const doc = { ref: { kind: 'doc' as const, artifactId: created.artifact.id, serverId: 'test-home' },
            revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
        const passage = { ...doc, range: { start: 8, end: 13 }, quote: 'again', prefix: 'again / ', suffix: '!' };
        const request = DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(),
            titleContent: { t: 'plain', v: { v: 1, title: 'Document comments' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: {
                kind: 'doc_passage_comment', passage, content: text('Clarify this occurrence'),
            } }, mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc } } });
        return { owner, reader, doc, passage, request };
    }

    it.each(['doc', 'design'] as const)('opens a sealed-Account writer’s new %s comment as the plain item owner', async kind => {
        const { owner, doc } = await fixture();
        const writer = await createEnrolledE2eeFixtureAccount();
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const plainWriter = await db.account.create({ data: { encryptionMode: 'plain' } });
        const namedReader = await createEnrolledE2eeFixtureAccount();
        await makeShareEligibleForTest(writer.id, namedReader.id);
        const serverId = await getOrCreateServerIdentityId();
        const design = kind === 'design' ? await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: DESIGN_WORK_ARTIFACT_KIND_V1 })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        }) : null;
        if (design && !design.ok) throw new Error(design.error);
        const artifactId = design?.artifact.id ?? doc.ref.artifactId;
        await db.artifactGrant.createMany({ data: [writer.id, namedReader.id, plainWriter.id].map(accountId => ({
            principalKind: 'account', artifactId, accountId, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        const ref = { artifactId, serverId };
        const content = text('Please clarify this.');
        const participant = { kind: 'account' as const, accountId: namedReader.id };
        const artifactMention = { kind: MENTION_KIND_V1.artifact, token: '@source',
            ref: buildMentionRefForKindV1(MENTION_KIND_V1.artifact, artifactId) };
        const linkedContent = { ...content, parts: [...content.parts, { t: 'reference', reference: artifactMention }] };
        const preparePublication = (content: unknown) => design
            ? prepareCanvasDiscussionMutationV1({ target: { v: 1, ref, baseRevision: {
                headerVersion: design.artifact.headerVersion, bodyVersion: design.artifact.bodyVersion,
            }, frameId: 'frame', frameRevision: 1, nodeId: 'headline' }, localId: randomUUID(), content }, serverId)
            : prepareDocDiscussionMutationV1('doc.comment.reply', { target: { ref: { ...ref, kind: 'doc' },
                revision: doc.revision, range: { start: 8, end: 13 }, quote: 'again' },
                localId: randomUUID(), content }, serverId);
        const publication = preparePublication({ ...content, parts: [...content.parts, { t: 'mention', participant }] });
        if (publication.actionId !== 'discussion.create') throw new Error('Expected a new comment');
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        // Replace credential verification only. The client crosses loopback HTTP and the registered Home routes.
        const token = (id: string) => `fixture.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.fixture`;
        const accountIdsByToken = new Map([owner.id, writer.id, outsider.id, namedReader.id, plainWriter.id].map(id => [`Bearer ${token(id)}`, id]));
        app.decorate('authenticate', async (request: FastifyRequest, reply) => {
            const id = accountIdsByToken.get(request.headers.authorization ?? '');
            if (!id) return reply.code(401).send();
            request.userId = id;
            request.authAuthority = 'present_user';
            request.authTokenKind = 'account';
            request.authTokenLegacy = false;
        });
        const submittedReplies: Array<ReturnType<typeof DiscussionPostRequestV1Schema.parse>> = [];
        app.addHook('preHandler', async request => {
            if (request.method === 'POST' && request.routeOptions.url === DISCUSSION_HTTP_PATHS_V1.messages) {
                submittedReplies.push(DiscussionPostRequestV1Schema.parse(request.body));
            }
        });
        registerDiscussionRoutes(app);
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({
            features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: serverId } },
        }) };
        const executor = (id: string, encryption: typeof writer.cliEncryption | null) => createActionExecutor(createDiscussionActionDeps({
            credentials: { token: token(id), encryption }, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
            resolveServerFeaturesSnapshot: () => features,
        }));
        const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId,
            actionsSettings: normalizeActionsSettingsV1({ v: 1 }) };
        try {
            const created = await executor(writer.id, writer.cliEncryption).execute('discussion.create', {
                ...publication.input, participants: [participant],
            }, context);
            expect(created).toMatchObject({ ok: true, result: { discussion: { encryptionMode: 'plain' } } });
            if (!created.ok) throw new Error(created.errorCode);
            const { discussion: { id: discussionId } } = DiscussionCreateResultV1Schema.parse(created.result);
            const address = { discussionId };
            const read = await executor(owner.id, null).execute('discussion.read', address, context);
            expect(read).toMatchObject({ ok: true, result: { messages: [{ content: publication.input.firstMessage.content }] } });
            expect(await executor(outsider.id, null).execute('discussion.read', address, context))
                .toMatchObject({ ok: false, errorCode: 'discussion_not_found' });

            const writerActions = executor(writer.id, writer.cliEncryption);
            const named = await writerActions.execute('discussion.create', {
                title: 'Shared notes', creationLocalId: randomUUID(), participants: [participant],
                firstMessage: { localId: randomUUID(), content: linkedContent },
            }, context);
            if (!named.ok) throw new Error(named.errorCode);
            const namedDiscussion = DiscussionCreateResultV1Schema.parse(named.result).discussion;
            expect(namedDiscussion.encryptionMode).toBe('e2ee');
            expect(await executor(namedReader.id, namedReader.cliEncryption).execute('discussion.read', { discussionId: namedDiscussion.id }, context))
                .toMatchObject({ ok: true, result: { messages: [{ content: linkedContent }] } });
            expect(await executor(owner.id, null).execute('discussion.read', { discussionId: namedDiscussion.id }, context))
                .toMatchObject({ ok: false, errorCode: 'discussion_not_found' });

            const privateDiscussion = await writerActions.execute('discussion.create', {
                title: 'Private notes', creationLocalId: randomUUID(),
                ...(design ? {} : { anchor: publication.input.anchor }),
                firstMessage: { localId: randomUUID(), content: linkedContent },
            }, context);
            if (!privateDiscussion.ok) throw new Error(privateDiscussion.errorCode);
            const privateSummary = DiscussionCreateResultV1Schema.parse(privateDiscussion.result).discussion;
            expect(privateSummary.encryptionMode).toBe('e2ee');
            expect(await executor(owner.id, null).execute('discussion.read', { discussionId: privateSummary.id }, context))
                .toMatchObject({ ok: false, errorCode: 'discussion_not_found' });

            const stale = await writerActions.execute('discussion.create', { ...publication.input,
                expectedItemEncryptionMode: 'e2ee', creationLocalId: randomUUID(),
                firstMessage: { ...publication.input.firstMessage, localId: randomUUID() },
            }, context);
            expect(stale).toMatchObject({ ok: false, errorCode: 'discussion_encryption_mode_mismatch' });

            const inventory = await inReadSnapshot(tx => readDiscussionAccountEncryptionInventoryInTx(tx, { accountId: writer.id, authentication }));
            expect(inventory.items.map(row => row.discussionId).sort())
                .toEqual([namedDiscussion.id, privateSummary.id].sort());

            const bytes = Buffer.from('A small attachment');
            const blobId = randomUUID();
            const upload = preparePublication({ v: 1, parts: [...content.parts, { t: 'attachment', attachment: {
                kind: 'file', id: blobId, name: 'note.txt',
                file: { blobId, mime: 'text/plain', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
            } }] });
            if (upload.actionId !== 'discussion.create') throw new Error('Expected attached root');
            const uploadLocalId = upload.input.creationLocalId ?? randomUUID();
            const { firstMessage, title, anchor } = upload.input;
            const attachment = { blobId, t: 'plain' as const };

            const attached = await app.inject({ method: 'POST', url: '/v1/discussions/upload', headers: {
                authorization: `Bearer ${token(writer.id)}`, 'content-type': 'application/vnd.happier.discussion-upload-v1',
            }, payload: Buffer.concat([Buffer.from(JSON.stringify({ operation: 'create', attachments: [{ ...attachment, storedSizeBytes: bytes.length }],
                input: { creationLocalId: uploadLocalId, anchor, titleContent: { t: 'plain', v: { v: 1, title } },
                    firstMessage: { ...firstMessage, mentionedAccountIds: [], attachments: [attachment],
                        content: { t: 'plain', v: firstMessage.content } } },
            }) + '\n'), bytes]) });
            expect(attached.json()).toMatchObject({ discussion: { encryptionMode: 'plain' } });
            const openedAttachment = DiscussionCreateResponseV1Schema.parse(attached.json());
            expect(await executor(owner.id, null).execute('discussion.attachment.read', {
                discussionId: openedAttachment.discussion.id, messageId: openedAttachment.firstMessage.id, blobId,
            }, context)).toMatchObject({ ok: true, result: { bytesBase64: bytes.toString('base64') } });

            const reply = (localId: string) => writerActions.execute('discussion.post', {
                discussionId, localId, content: text('A follow-up'),
            }, context);
            const firstReply = randomUUID();
            expect(await reply(firstReply)).toMatchObject({ ok: true, result: { message: { content: text('A follow-up') } } });
            // Change the Account and stored artifact basis at the boundary the Home admission reads.
            await db.$transaction([
                db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } }),
                db.artifact.update({ where: { id: artifactId }, data: { dataEncryptionKey: Uint8Array.of(2, 1) } }),
            ]);
            // The converted source can no longer prove this plaintext exception to the CLI.
            expect(await reply(randomUUID())).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
            expect(await reply(firstReply)).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
            expect(submittedReplies).toHaveLength(1);
            const original = submittedReplies[0]!;
            const path = DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', encodeURIComponent(discussionId));
            const submit = (payload: typeof original) => app.inject({ method: 'POST', url: path,
                headers: { authorization: `Bearer ${token(writer.id)}` }, payload });
            const newReply = await submit({ ...original, localId: randomUUID() });
            expect(newReply.statusCode).toBe(400);
            expect(newReply.json()).toMatchObject({ error: 'discussion_encryption_mode_mismatch' });
            const replay = await submit(original);
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toMatchObject({ message: { localId: firstReply, content: { t: 'plain', v: text('A follow-up') } } });
            const plainContent = text('A follow-up from the plaintext Account');
            expect(await executor(plainWriter.id, null).execute('discussion.post', {
                discussionId, localId: randomUUID(), content: plainContent,
            }, context)).toMatchObject({ ok: true, result: { message: { content: plainContent } } });
        } finally {
            await app.close();
        }
    });

    it('applies selected-Team scope before the Doc preparation window', async () => {
        const { owner, doc, request } = await fixture();
        const team = await db.team.create({ data: { name: 'Doc Team scope' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const ids: string[] = [];
        for (let index = 0; index < 3; index++) {
            const result = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                ...request, creationLocalId: randomUUID(), anchor: { kind: 'doc', doc },
                firstMessage: { ...request.firstMessage, localId: randomUUID() },
            } });
            if (!result.ok) throw new Error(result.error);
            ids.push(result.value.discussion.id);
            await db.discussion.update({ where: { id: result.value.discussion.id }, data: { lastMessageAt: new Date(index + 1) } });
        }
        await db.discussionGrant.create({ data: { principalKind: 'team', discussionId: ids[0]!,
            teamId: team.id, createdByAccountId: owner.id, accessLevel: 'view' } });
        const page = await listDiscussions({ actorAccountId: owner.id, authentication,
            sharedWithTeamId: team.id, anchorDocArtifactId: doc.ref.artifactId, limit: 1 });
        expect(page).toMatchObject({ ok: true, value: { discussions: [{ id: ids[0] }], nextCursor: null } });
        const shared = await listDiscussions({ actorAccountId: owner.id, authentication, sharedWithTeamId: team.id, limit: 1 });
        expect(shared).toMatchObject({ ok: true, value: { discussions: [{ id: ids[0] }], nextCursor: null } });
    });

    it('pages ordinary Discussions across newer item comments and selects item comments through the Action transport', async () => {
        const { owner, reader, doc, request } = await fixture();
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const create = async (at: number, anchor?: DiscussionAnchorV1) => {
            const result = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                ...request, creationLocalId: randomUUID(), anchor: anchor?.kind === 'task' ? undefined : anchor,
                firstMessage: anchor?.kind === 'doc' ? request.firstMessage
                    : { localId: randomUUID(), content: { t: 'plain', v: text('Reply') }, mentionedAccountIds: [] },
            } });
            if (!result.ok) throw new Error(result.error);
            const row = result.value.discussion;
            // Preserve the historic source-qualified Discussion shape independently of new Task creation.
            await db.discussion.update({ where: { id: row.id }, data: { lastMessageAt: new Date(at),
                ...(anchor?.kind === 'task' ? { anchorV1: anchor } : {}) } });
            return row;
        };
        const standalone = await create(1_000);
        const sessionThread = await create(2_000, { kind: 'session', sessionId: session.id });
        const docThread = await create(3_000, { kind: 'doc', doc });
        const taskThread = await create(4_000, { kind: 'task', entry: { source: { pluginId: 'unavailable.tasks', localId: 'issues' },
            kindId: 'task', collisionScope: 'project', entryId: 'PAY-212' } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        let actorAccountId = owner.id;
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = actorAccountId; incoming.authAuthority = 'present_user'; incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        const list = async (input: unknown) => {
            const { path } = bindDiscussionActionHttpRequestV1('discussion.list', input);
            const response = await app.inject({ method: 'GET', url: path });
            expect(response.statusCode, response.body).toBe(200);
            const page = DiscussionListResponseV1Schema.parse(response.json());
            return { ids: page.discussions.map(row => row.id), cursor: page.nextCursor };
        };
        try {
            const ordinary = await list({ limit: 1 });
            expect(ordinary).toEqual({ ids: [sessionThread.id], cursor: expect.any(String) });
            expect(await list({ limit: 1, cursor: ordinary.cursor })).toEqual({ ids: [standalone.id], cursor: null });
            const comments = await list({ limit: 1, anchorKinds: ['doc', 'task'] });
            expect(comments).toEqual({ ids: [taskThread.id], cursor: expect.any(String) });
            expect(await list({ limit: 1, anchorKinds: ['doc', 'task'], cursor: comments.cursor }))
                .toEqual({ ids: [docThread.id], cursor: null });
            expect(await list({ anchorKinds: ['task'] })).toEqual({ ids: [taskThread.id], cursor: null });
            expect(await list({ anchorSessionId: session.id })).toEqual({ ids: [sessionThread.id], cursor: null });
            expect(await list({ anchorDocArtifactId: doc.ref.artifactId })).toEqual({ ids: [docThread.id], cursor: null });
            expect(await list({ creationLocalId: taskThread.creationLocalId })).toEqual({ ids: [taskThread.id], cursor: null });
            expect((await app.inject({ method: 'GET', url: '/v1/discussions?anchorKinds=unknown' })).statusCode).toBe(400);
            actorAccountId = reader.id;
            expect(await list({ anchorKinds: ['doc', 'task'] })).toEqual({ ids: [], cursor: null });
        } finally { await app.close(); }
    });

    it('projects only active matching Doc roots through the scoped list and preserves explicit source unavailability', async () => {
        const { owner, reader, doc, request } = await fixture();
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId, accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const create = async (anchorDoc = doc) => {
            const result = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                ...request, creationLocalId: randomUUID(), anchor: { kind: 'doc', doc: anchorDoc },
                participants: [{ kind: 'account', accountId: reader.id }],
                firstMessage: { ...request.firstMessage, localId: randomUUID() },
            } });
            if (!result.ok) throw new Error(result.error);
            return result.value;
        };
        const first = await create(), second = await create({ ...doc, ref: { ...doc.ref, serverId: 'another-client-profile' } });
        await archiveDiscussion({ authentication, actorAccountId: owner.id, discussionId: second.discussion.id });
        const ordinary = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            ...request, creationLocalId: randomUUID(), participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { ...request.firstMessage, localId: randomUUID(), content: { t: 'plain', v: text('Unrelated ordinary Discussion') }, replyTarget: undefined },
        } });
        if (!ordinary.ok) throw new Error(ordinary.error);
        const other = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Other source', kind: 'markdown' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'PRIVATE_OTHER_DOC' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!other.ok) throw new Error(other.error);
        const otherDoc = { ref: { ...doc.ref, artifactId: other.artifact.id },
            revision: { headerVersion: other.artifact.headerVersion, bodyVersion: other.artifact.bodyVersion } };
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: other.artifact.id, accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const later = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId: first.discussion.id,
            request: DiscussionPostRequestV1Schema.parse({ localId: randomUUID(), content: { t: 'plain', v: {
                kind: 'doc_passage_comment', passage: { ...otherDoc, range: { start: 0, end: 17 }, quote: 'PRIVATE_OTHER_DOC' },
                content: text('PRIVATE_LATER_CONTENT'),
            } }, replyTarget: { kind: 'doc_passage', doc: otherDoc }, mentionedAccountIds: [] }) });
        if (!later.ok) throw new Error(later.error);
        await db.artifactGrant.delete({ where: { principalKind: 'account', artifactId_accountId: { artifactId: other.artifact.id, accountId: reader.id } } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = reader.id; incoming.authAuthority = 'present_user'; incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        const scope = `anchorDocArtifactId=${encodeURIComponent(doc.ref.artifactId)}`;
        try {
            const direct = await listDiscussions({ authentication, actorAccountId: reader.id,
                ...{ anchorDocArtifactId: doc.ref.artifactId } });
            expect(direct).toMatchObject({ ok: true });
            if (!direct.ok) throw new Error(direct.error);
            expect(direct.value.discussions.map(row => row.id)).toEqual([first.discussion.id]);
            const mismatch = await app.inject({ method: 'GET', url: '/v1/discussions?anchorDocArtifactId=unrelated-doc' });
            expect(mismatch.statusCode).toBe(200);
            expect(mismatch.json()).toEqual({ discussions: [], nextCursor: null });
            const list = await app.inject({ method: 'GET', url: `/v1/discussions?${scope}&limit=1` });
            expect(list.statusCode).toBe(200);
            expect(list.json().discussions.map((row: { id: string }) => row.id)).toEqual([first.discussion.id]);
            expect(list.json().discussions[0].commentedArtifactId).toBe(doc.ref.artifactId);
            const details = await app.inject({ method: 'GET', url: `/v1/discussions/${first.discussion.id}` });
            expect(details.statusCode, details.body).toBe(200);
            expect(details.json().discussion.commentedArtifactId).toBe(doc.ref.artifactId);
            expect(list.json().discussions[0].latestMessage).not.toHaveProperty('content');
            expect(list.json().discussions[0].firstMessage).toMatchObject({ id: first.firstMessage.id, seq: 1,
                content: request.firstMessage.content, replyTarget: request.firstMessage.replyTarget });
            expect(JSON.stringify(list.json())).not.toContain('PRIVATE_LATER_CONTENT');
            expect(JSON.stringify(list.json())).not.toContain('PRIVATE_OTHER_DOC');
            const exactUrl = `/v1/discussions/${first.discussion.id}/messages?messageId=${encodeURIComponent(first.firstMessage.id)}`;
            const exact = await app.inject({ method: 'GET', url: `${exactUrl}&throughSeq=1` });
            expect(exact.statusCode).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(exact.json())).toMatchObject({
                messages: [{ id: first.firstMessage.id, seq: 1 }], hasMoreOlder: false, messageSeq: 1,
            });
            const beforeExact = await app.inject({ method: 'GET', url: `${exactUrl}&throughSeq=0` });
            expect(beforeExact.statusCode).toBe(200);
            expect(beforeExact.json()).toEqual({ messages: [], hasMoreOlder: false, messageSeq: 0 });
            const privateExact = await app.inject({ method: 'GET',
                url: `/v1/discussions/${first.discussion.id}/messages?localId=${encodeURIComponent(request.firstMessage.localId)}` });
            expect(privateExact.statusCode).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(privateExact.json()).messages).toEqual([]);
            expect((await app.inject({ method: 'GET', url: `${exactUrl}&limit=1` })).statusCode).toBe(400);
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const destination = await db.session.create({ data: { accountId: reader.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: destination.id, createdByAccountId: reader.id, accountId: outsider.id, accessLevel: 'edit' } });
            const forbiddenContext = await listDiscussions({ actorAccountId: reader.id,
                authentication: { ...authentication, contentDisclosureSessionId: destination.id }, ...{ anchorDocArtifactId: doc.ref.artifactId } });
            expect(forbiddenContext).toMatchObject({ ok: true, value: { discussions: [{ id: first.discussion.id, firstMessage: null }] } });
            const unfiltered = await app.inject({ method: 'GET', url: '/v1/discussions' });
            expect(unfiltered.json().discussions.every((row: { firstMessage?: unknown }) => row.firstMessage === undefined)).toBe(true);
            expect((await app.inject({ method: 'GET', url: `/v1/discussions?${scope}&state=archived` })).statusCode).toBe(400);
            await restoreDiscussion({ authentication, actorAccountId: owner.id, discussionId: second.discussion.id });
            const page = await app.inject({ method: 'GET', url: `/v1/discussions?${scope}&limit=1` });
            expect(page.json().nextCursor).toEqual(expect.any(String));
            const next = await app.inject({ method: 'GET', url: `/v1/discussions?${scope}&limit=1&cursor=${encodeURIComponent(page.json().nextCursor)}` });
            expect(new Set([...page.json().discussions, ...next.json().discussions].map((row: { id: string }) => row.id)))
                .toEqual(new Set([first.discussion.id, second.discussion.id]));
            await db.artifactGrant.delete({ where: { principalKind: 'account', artifactId_accountId: { artifactId: doc.ref.artifactId, accountId: reader.id } } });
            const unavailable = await app.inject({ method: 'GET', url: `/v1/discussions?${scope}` });
            expect(unavailable.statusCode).toBe(200);
            expect(unavailable.json().discussions).toHaveLength(2);
            for (const row of unavailable.json().discussions) {
                expect(row.firstMessage).toBeNull();
                expect(row.latestMessage).not.toHaveProperty('content');
            }
            expect(JSON.stringify(unavailable.json())).not.toContain('again');
            const withheldExact = await app.inject({ method: 'GET', url: exactUrl });
            expect(withheldExact.statusCode).toBe(409);
            expect(withheldExact.json()).toEqual({ error: 'discussion_content_unavailable' });
            await db.discussionMessage.delete({ where: { id: first.firstMessage.id } });
            const corrupt = await app.inject({ method: 'GET', url: `/v1/discussions?${scope}` });
            expect(corrupt.statusCode).toBe(400);
            expect(corrupt.json()).toEqual({ error: 'discussion_invalid_content' });
        } finally { await app.close(); }
    });

    it.each(['account', 'team'] as const)('a %s Doc reader starts a passage thread for the owner and all current readers', async kind => {
        const { owner, reader, doc, passage } = await fixture();
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        if (kind === 'account') {
            await db.artifactGrant.createMany({ data: [reader.id, colleague.id].map(accountId => ({ principalKind: 'account' as const,
                artifactId: doc.ref.artifactId, accountId, accessLevel: 'view', createdByAccountId: owner.id,
            })) });
        } else {
            const team = await db.team.create({ data: { name: 'Doc audience' } });
            await db.teamMembership.createMany({ data: [owner.id, reader.id, colleague.id].map(accountId => ({
                teamId: team.id, accountId, role: accountId === owner.id ? 'owner' : 'member',
            })) });
            await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: doc.ref.artifactId, teamId: team.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
        }
        // Use the same public Doc action's child intent as the inline composer, with no chosen invitees.
        const prepared = prepareDocDiscussionMutationV1('doc.comment.reply', {
            target: passage, localId: randomUUID(), content: text('Can we clarify this?'),
        }, doc.ref.serverId);
        if (prepared.actionId !== 'discussion.create') throw new Error('Expected a new passage thread');
        const child = prepared.input;
        const request = DiscussionCreateRequestV1Schema.parse({ creationLocalId: child.creationLocalId,
            anchor: child.anchor, titleContent: { t: 'plain', v: { v: 1, title: child.title } },
            firstMessage: { ...child.firstMessage, mentionedAccountIds: [], content: { t: 'plain', v: child.firstMessage.content } } });
        const created = await createDiscussion({ authentication, actorAccountId: reader.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        for (const accountId of [owner.id, colleague.id]) {
            expect(await readDiscussionMessages({ authentication, actorAccountId: accountId, discussionId }))
                .toMatchObject({ ok: true, value: { messages: [{ id: created.value.firstMessage.id }] } });
            expect(await listDiscussions({ authentication, actorAccountId: accountId,
                anchorDocArtifactId: doc.ref.artifactId }))
                .toMatchObject({ ok: true, value: { discussions: [{ id: discussionId }] } });
            expect(await readDiscussionAttention({ authentication, actorAccountId: accountId, discussionId }))
                .toMatchObject({ ok: true, value: { discussions: [{ discussion: { id: discussionId },
                    occurrences: [{ type: 'update', message: { id: created.value.firstMessage.id } }] }] } });
        }
        expect(await db.discussionReadState.count({ where: { discussionId } })).toBe(3);
        expect(await createDiscussion({ authentication, actorAccountId: reader.id, request }))
            .toMatchObject({ ok: true, value: { discussion: { id: discussionId } } });
    });

    it('commits the exact passage once and reopens the same root after a lost create/post response', async () => {
        const { owner, passage, request } = await fixture();
        const input = { authentication, actorAccountId: owner.id, request };
        const created = await createDiscussion(input);
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        expect(firstMessage.content).toMatchObject({ t: 'plain', v: { kind: 'doc_passage_comment', passage } });
        expect(JSON.stringify(firstMessage.replyTarget)).not.toContain('again');
        expect(await createDiscussion(input)).toMatchObject({ ok: true, value: {
            discussion: { id: discussion.id }, firstMessage: { id: firstMessage.id },
        } });
        const replyInput = { authentication, actorAccountId: owner.id, discussionId: discussion.id,
            request: DiscussionPostRequestV1Schema.parse({ localId: randomUUID(),
                content: { t: 'plain', v: text('An ordinary reply') }, mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: firstMessage.id } }) };
        const reply = await postDiscussionMessage(replyInput);
        expect(reply).toMatchObject({ ok: true });
        if (!reply.ok) throw new Error(reply.error);
        expect(await postDiscussionMessage(replyInput)).toMatchObject({ ok: true, value: { message: { id: reply.value.message.id } } });
        expect(await db.discussionMessage.count({ where: { discussionId: discussion.id } })).toBe(2);
        const ref = createDiscussionMessageRefV1({ serverId: 'test-home', discussionId: discussion.id }, firstMessage);
        expect(ref.messageId).toBe(firstMessage.id);
        expect(await getDiscussion({ authentication, actorAccountId: owner.id, discussionId: ref.discussion.discussionId }))
            .toMatchObject({ ok: true, value: { discussion: { id: discussion.id } } });
        expect(await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId: ref.discussion.discussionId }))
            .toMatchObject({ ok: true, value: { messages: [
                { id: ref.messageId, content: { t: 'plain', v: { passage } } },
                { id: reply.value.message.id, replyTarget: { kind: 'message', messageId: ref.messageId } },
            ] } });
    });

    it('roundtrips the canonical Doc creator anchor and preserves its Discussion after source deletion', async () => {
        const { owner, reader, doc, passage } = await fixture();
        const prepared = prepareDocDiscussionMutationV1('doc.comment.reply', {
            target: passage, localId: randomUUID(), content: text('Discuss this passage'),
        }, doc.ref.serverId);
        if (prepared.actionId !== 'discussion.create') throw new Error('Expected the canonical root creator');
        const child = prepared.input;
        const request = DiscussionCreateRequestV1Schema.parse({ creationLocalId: child.creationLocalId,
            anchor: child.anchor, titleContent: { t: 'plain', v: { v: 1, title: child.title } },
            firstMessage: { localId: child.firstMessage.localId, content: { t: 'plain', v: child.firstMessage.content },
                mentionedAccountIds: [], replyTarget: child.firstMessage.replyTarget } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const anchor = { kind: 'doc', doc };
        expect(DiscussionSummaryV1Schema.parse(created.value.discussion)).toMatchObject({ anchor, commentedArtifactId: doc.ref.artifactId });
        expect(await getDiscussion({ authentication, actorAccountId: reader.id, discussionId })).toMatchObject({ ok: false });
        expect(await db.artifactGrant.count({ where: { principalKind: 'account', artifactId: doc.ref.artifactId } })).toBe(0);
        expect(await db.discussionGrant.count({ where: { principalKind: 'account', discussionId } })).toBe(0);
        await db.artifact.delete({ where: { id: doc.ref.artifactId } });
        const opened = await getDiscussion({ authentication, actorAccountId: owner.id, discussionId });
        expect(opened).toMatchObject({ ok: true, value: { discussion: { id: discussionId, anchor, commentedArtifactId: null } } });
        if (!opened.ok) throw new Error(opened.error);
        expect(DiscussionSummaryV1Schema.parse(opened.value.discussion).latestMessage.content).toBeUndefined();
        expect(await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId }))
            .toMatchObject({ ok: true, value: { messages: [], hasMoreOlder: false, messageSeq: 1 } });
        const linkedOnly = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, creationLocalId: randomUUID(), firstMessage: { localId: randomUUID(),
                content: { t: 'plain', v: text('A link without copied source content') }, mentionedAccountIds: [] } } });
        expect(linkedOnly).toMatchObject({ ok: true, value: { discussion: { anchor, commentedArtifactId: null } } });
    });

    it('lets whoever can open the Doc read its comments, and nobody who cannot', async () => {
        const { owner, reader, doc, passage } = await fixture();
        const late = await db.account.create({ data: { encryptionMode: 'plain' } });
        const share = (accountId: string) => db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId,
            accountId, accessLevel: 'view', createdByAccountId: owner.id } });
        const unshare = (accountId: string) => db.artifactGrant.delete({ where: { principalKind: 'account',
            artifactId_accountId: { artifactId: doc.ref.artifactId, accountId } } });
        const comment = async (actorAccountId: string, content: string) => {
            const prepared = prepareDocDiscussionMutationV1('doc.comment.reply', { target: passage, localId: randomUUID(), content: text(content) }, doc.ref.serverId);
            if (prepared.actionId !== 'discussion.create') throw new Error('Expected the canonical root creator');
            const { firstMessage, title, creationLocalId, anchor } = prepared.input;
            const created = await createDiscussion({ authentication, actorAccountId, request: DiscussionCreateRequestV1Schema.parse({
                creationLocalId, anchor, titleContent: { t: 'plain', v: { v: 1, title } },
                firstMessage: { localId: firstMessage.localId, content: { t: 'plain', v: firstMessage.content },
                    mentionedAccountIds: [], replyTarget: firstMessage.replyTarget } }) });
            if (!created.ok) throw new Error(created.error);
            return { discussionId: created.value.discussion.id, messageId: created.value.firstMessage.id };
        };
        const reply = (actorAccountId: string, thread: Awaited<ReturnType<typeof comment>>, content: string, mentionedAccountIds: string[] = [], quoting = true) =>
            postDiscussionMessage({ authentication, actorAccountId, discussionId: thread.discussionId, request: {
                localId: randomUUID(), content: { t: 'plain', v: text(content) }, mentionedAccountIds,
                ...(quoting ? { replyTarget: { kind: 'message' as const, messageId: thread.messageId } } : {}) } });
        const listed = async (actorAccountId: string) => {
            const result = await listDiscussions({ authentication, actorAccountId, anchorDocArtifactId: doc.ref.artifactId });
            if (!result.ok) throw new Error(result.error);
            return result.value.discussions.map(row => row.id).sort();
        };
        const attention = async (actorAccountId: string) => {
            const result = await readDiscussionAttention({ authentication, actorAccountId });
            if (!result.ok) throw new Error(result.error);
            return result.value.discussions.map(row => row.discussion.id);
        };

        await share(reader.id);
        const byReader = await comment(reader.id, 'Written before the third person came');
        const elsewhere = await createDiscussion({ authentication, actorAccountId: owner.id, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Between two' } }, participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: text('Private') }, mentionedAccountIds: [] } }) });
        if (!elsewhere.ok) throw new Error(elsewhere.error);
        expect(await listed(late.id)).toEqual([]);

        await share(late.id);
        expect(await listed(late.id)).toEqual([byReader.discussionId]);
        expect(await readDiscussionMessages({ authentication, actorAccountId: late.id, discussionId: byReader.discussionId }))
            .toMatchObject({ ok: true, value: { messages: [{ seq: 1, content: { v: { content: text('Written before the third person came') } } }] } });
        // There is no seat of their own to leave: the Doc lets them read.
        expect(await getDiscussion({ authentication, actorAccountId: late.id, discussionId: byReader.discussionId }))
            .toMatchObject({ ok: true, value: { discussion: { capabilities: { postMessages: true, leave: false } } } });
        expect(await getDiscussion({ authentication, actorAccountId: late.id, discussionId: elsewhere.value.discussion.id })).toMatchObject({ ok: false });
        expect(await attention(late.id)).toEqual([]);
        expect(await reply(owner.id, byReader, 'For the newcomer too', [late.id])).toMatchObject({ ok: true });
        expect(await attention(late.id)).toEqual([byReader.discussionId]);
        expect(await reply(late.id, byReader, 'Thanks')).toMatchObject({ ok: true });

        await unshare(reader.id);
        expect(await listed(owner.id)).toEqual([byReader.discussionId]);
        // The person who started the thread left; the others keep talking and they hear nothing of it.
        expect(await reply(owner.id, byReader, 'Between those who stay')).toMatchObject({ ok: true });
        expect(await reply(owner.id, byReader, 'And without quoting anything', [], false)).toMatchObject({ ok: true });
        expect(await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId: byReader.discussionId })).toMatchObject({ ok: false });
        expect(await getDiscussion({ authentication, actorAccountId: reader.id, discussionId: byReader.discussionId })).toMatchObject({ ok: false });
        expect(await listed(reader.id)).toEqual([]);
        expect(await reply(reader.id, byReader, 'Too late')).toMatchObject({ ok: false });
        expect(await reply(reader.id, byReader, 'Too late, quoting nothing', [], false)).toMatchObject({ ok: false });
        await unshare(late.id);
        expect(await listed(late.id)).toEqual([]);
        expect(await attention(late.id)).toEqual([]);
        expect(await getDiscussion({ authentication, actorAccountId: late.id, discussionId: byReader.discussionId })).toMatchObject({ ok: false });
    });

    it('lists and removes a Discussion-only invitee on a Doc comment', async () => {
        const { owner, reader, doc, request } = await fixture();
        const created = await createDiscussion({
            authentication, actorAccountId: owner.id, request: { ...request, anchor: { kind: 'doc', doc } },
        });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const principal = { kind: 'account' as const, accountId: reader.id };
        const actor = { authentication, actorAccountId: owner.id, discussionId };
        expect(await inviteDiscussionParticipant({ ...actor, request: { participant: principal } })).toMatchObject({ ok: true });
        for (const actorAccountId of [owner.id, reader.id]) {
            expect(await getDiscussion({ ...actor, actorAccountId })).toMatchObject({ ok: true, value: {
                discussion: { commentedArtifactId: doc.ref.artifactId },
            } });
            expect(await listDiscussionParticipants({ ...actor, actorAccountId })).toMatchObject({ ok: true, value: {
                grants: [{ principal }],
            } });
        }
        expect(await db.artifactGrant.count({ where: { artifactId: doc.ref.artifactId, accountId: reader.id } })).toBe(0);
        expect(await readDiscussionMessages({ ...actor, actorAccountId: reader.id })).toMatchObject({ ok: true, value: { messages: [] } });
        expect(await removeDiscussionParticipant({ ...actor, request: { participant: principal } })).toMatchObject({ ok: true });
        expect(await listDiscussionParticipants(actor)).toMatchObject({ ok: true, value: { grants: [] } });
        expect(await getDiscussion({ ...actor, actorAccountId: reader.id })).toMatchObject({ ok: false });
    });

    it('takes the answer of whoever views a set of photos under their own name, until the access is taken away', async () => {
        const { owner, reader } = await fixture();
        const header = { title: 'Photos', kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
        const photos = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(), kind: deriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)), body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!photos.ok) throw new Error(photos.error);
        const artifactId = photos.artifact.id;
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const answer = async (words: string) => {
            const prepared = prepareCanvasDiscussionMutationV1({ target: { v: 1, ref: { artifactId, serverId: 'test-home' },
                baseRevision: { headerVersion: photos.artifact.headerVersion, bodyVersion: photos.artifact.bodyVersion } }, localId: randomUUID(),
                content: { ...text(words), publicReview: buildDiscussionPublicReviewDisplayV1('Lea', [{ frameId: 'vase', nodeId: 'photo', x: 0.5, y: 0.5 }]) } }, 'test-home');
            if (prepared.actionId !== 'discussion.create') throw new Error('Expected a new comment');
            const { firstMessage, title, creationLocalId, anchor } = prepared.input;
            return createDiscussion({ authentication, actorAccountId: reader.id, request: DiscussionCreateRequestV1Schema.parse({
                creationLocalId, anchor, titleContent: { t: 'plain', v: { v: 1, title } }, firstMessage: { localId: firstMessage.localId,
                    content: { t: 'plain', v: firstMessage.content }, mentionedAccountIds: [], replyTarget: firstMessage.replyTarget } }) });
        };
        const sent = await answer('This one.');
        if (!sent.ok) throw new Error(sent.error);
        expect(sent.value.firstMessage.authorAccountId).toBe(reader.id);

        await db.artifactGrant.delete({ where: { principalKind: 'account', artifactId_accountId: { artifactId, accountId: reader.id } } });
        expect(await answer('And this one.')).toMatchObject({ ok: false });
        expect(await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId: sent.value.discussion.id }))
            .toMatchObject({ ok: true, value: { messages: [{ authorAccountId: reader.id, content: { v: { publicReview: { name: 'Lea' } } } }] } });
    });

    it('rejoins a retained Doc create when the canonical producer adds its derived source anchor', async () => {
        const { owner, passage, request } = await fixture();
        const prepared = prepareDocDiscussionMutationV1('doc.comment.reply', { target: passage,
            localId: request.firstMessage.localId, content: text('Clarify this occurrence') }, passage.ref.serverId);
        if (prepared.actionId !== 'discussion.create' || !prepared.input.creationLocalId) throw new Error('Expected the canonical root creator');
        const retained = { ...request, creationLocalId: prepared.input.creationLocalId };
        const first = await createDiscussion({ authentication, actorAccountId: owner.id, request: retained });
        if (!first.ok) throw new Error(first.error);
        const retried = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...retained, anchor: prepared.input.anchor } });
        expect(retried).toMatchObject({ ok: true, value: {
            discussion: { id: first.value.discussion.id }, firstMessage: { id: first.value.firstMessage.id },
        } });
        expect(await db.discussion.count({ where: { createdByAccountId: owner.id } })).toBe(1);
    });

    it('initializes a plain proposal once and refuses a proposal marker on ordinary content', async () => {
        const { owner, passage, request } = await fixture();
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const proposal = { localId: randomUUID(), mentionedAccountIds: [], replyTarget: {
            kind: 'message' as const, messageId: created.value.firstMessage.id,
        }, content: { t: 'plain' as const, v: { kind: 'doc_edit_proposal', proposal: {
            target: passage, baseRevision: passage.revision, before: passage.quote, after: 'once more', reason: 'Clarify',
        } } } };
        const input = { authentication, actorAccountId: owner.id, discussionId, request: proposal };
        expect(await postDiscussionMessage(input)).toMatchObject({ ok: true, value: { message: {
            docEditProposalDispositionV1: { state: 'open' },
        } } });
        expect(await postDiscussionMessage(input)).toMatchObject({ ok: true, value: { message: {
            docEditProposalDispositionV1: { state: 'open' },
        } } });
        expect(await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId }))
            .toMatchObject({ ok: true, value: { messages: [{ id: created.value.firstMessage.id }, {
                docEditProposalDispositionV1: { state: 'open' },
            }] } });
        const forged = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: { localId: randomUUID(), mentionedAccountIds: [], content: { t: 'plain', v: text('Ordinary text') }, docEditProposal: true } });
        expect(forged).toMatchObject({ ok: false, error: 'discussion_invalid_content' });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
    });

    it('projects only the current Doc suggestion and keeps its settled disposition', async () => {
        const { owner, reader, doc, passage, request } = await fixture();
        const created = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, anchor: { kind: 'doc', doc } } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const suggest = async (after: string) => {
            const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
                localId: randomUUID(), mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id },
                content: { t: 'plain', v: { kind: 'doc_edit_proposal', proposal: {
                    target: passage, baseRevision: passage.revision, before: passage.quote, after, reason: 'Clarify',
                } } } } });
            if (!posted.ok) throw new Error(posted.error);
            return posted.value.message;
        };
        const decisions = async () => {
            const read = await readDiscussionAttention({ authentication, actorAccountId: owner.id });
            if (!read.ok) throw new Error(read.error);
            return read.value.discussions.flatMap(entry => entry.occurrences)
                .filter(occurrence => occurrence.type === 'decision').map(occurrence => occurrence.message.id);
        };
        const readScoped = async () => {
            const listed = await listDiscussions({ authentication, actorAccountId: owner.id,
                anchorDocArtifactId: passage.ref.artifactId, includeCurrentDocProposal: true });
            if (!listed.ok) throw new Error(listed.error);
            return listed.value.discussions.find(row => row.id === discussionId);
        };
        const older = await suggest('once more');
        expect(await decisions()).toEqual([older.id]);
        expect(await readScoped()).toMatchObject({ firstMessage: { id: created.value.firstMessage.id },
            currentDocProposal: { id: older.id, docEditProposalDispositionV1: { state: 'open' } } });
        const newer = await suggest('one more time');
        expect(await decisions()).toEqual([newer.id]);
        expect(await decideArtifactEditProposal({ authentication, actorAccountId: owner.id,
            proposalRef: createDiscussionMessageRefV1({ serverId: 'test-home', discussionId }, newer),
            expectedRevision: passage.revision, decision: 'decline' })).toMatchObject({ ok: true });
        expect(await decisions()).toEqual([]);
        expect(await readScoped()).toMatchObject({
            currentDocProposal: { id: newer.id, docEditProposalDispositionV1: { state: 'declined' } } });
        const fresh = await suggest('one more pass');
        expect(await readScoped()).toMatchObject({
            currentDocProposal: { id: fresh.id, docEditProposalDispositionV1: { state: 'open' } } });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = incoming.headers.authorization === 'Bearer reader' ? reader.id : owner.id;
            incoming.authAuthority = 'present_user';
            incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        const url = `/v1/discussions?anchorDocArtifactId=${passage.ref.artifactId}`;
        const headers = { accept: DISCUSSION_LIST_DOC_PROPOSAL_ACCEPT_V1 };
        try {
            const legacy = await app.inject({ method: 'GET', url });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json().discussions[0]).not.toHaveProperty('currentDocProposal');
            const supported = await app.inject({ method: 'GET', url, headers });
            expect(supported.statusCode).toBe(200);
            expect(supported.headers.vary).toBe('Accept');
            expect(DiscussionListResponseV1Schema.parse(supported.json()).discussions[0]?.currentDocProposal?.id).toBe(fresh.id);
            const outsider = await app.inject({ method: 'GET', url, headers: { ...headers, authorization: 'Bearer reader' } });
            expect(outsider.statusCode).toBe(200);
            expect(outsider.json().discussions).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it('never calls a person\'s own replaced suggestion unread, while another reader still sees it', async () => {
        const { owner, reader, doc, passage, request } = await fixture();
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, authentication,
            artifactId: doc.ref.artifactId, principal: { kind: 'account', accountId: reader.id }, accessLevel: 'view' })))
            .toMatchObject({ ok: true });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        for (const actorAccountId of [owner.id, reader.id]) {
            expect(await setDiscussionReadCursor({ authentication, actorAccountId, discussionId, lastReadSeq: 1 })).toMatchObject({ ok: true });
        }
        const suggested: string[] = [];
        for (const after of ['once more', 'one more time']) {
            const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
                localId: randomUUID(), mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id },
                content: { t: 'plain', v: { kind: 'doc_edit_proposal', proposal: {
                    target: passage, baseRevision: passage.revision, before: passage.quote, after, reason: 'Clarify',
                } } } } });
            if (!posted.ok) throw new Error(posted.error);
            suggested.push(posted.value.message.id);
        }
        const occurrences = async (actorAccountId: string) => {
            const read = await readDiscussionAttention({ authentication, actorAccountId });
            if (!read.ok) throw new Error(read.error);
            return read.value.discussions.flatMap(entry => entry.occurrences)
                .map(occurrence => `${occurrence.type}:${suggested.indexOf(occurrence.message.id)}`).sort();
        };
        expect(await occurrences(owner.id)).toEqual(['decision:1']);
        expect(await occurrences(reader.id)).toEqual(['update:0', 'update:1']);
    });

    it('keeps asking about a suggestion when a later one is about another Doc', async () => {
        const { owner, passage, request } = await fixture();
        const other = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Other', kind: 'markdown' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'again / again!' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!other.ok) throw new Error(other.error);
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const suggest = async (target: typeof passage) => {
            const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId: created.value.discussion.id,
                request: { localId: randomUUID(), mentionedAccountIds: [],
                    replyTarget: { kind: 'doc_passage', doc: { ref: target.ref, revision: target.revision } },
                    content: { t: 'plain', v: { kind: 'doc_edit_proposal', proposal: {
                        target, baseRevision: target.revision, before: target.quote, after: 'once more', reason: 'Clarify',
                    } } } } });
            if (!posted.ok) throw new Error(posted.error);
            return posted.value.message.id;
        };
        const replaced = await suggest(passage);
        const first = await suggest(passage);
        const second = await suggest({ ...passage, ref: { ...passage.ref, artifactId: other.artifact.id },
            revision: { headerVersion: other.artifact.headerVersion, bodyVersion: other.artifact.bodyVersion } });
        const read = await readDiscussionAttention({ authentication, actorAccountId: owner.id });
        if (!read.ok) throw new Error(read.error);
        const decisions = read.value.discussions.flatMap(entry => entry.occurrences)
            .filter(occurrence => occurrence.type === 'decision').map(occurrence => occurrence.message.id);
        expect([...decisions].sort()).toEqual([first, second].sort());
        expect(decisions).not.toContain(replaced);
    });

    it.each(['first comment', 'reply'] as const)('settles the addressed Doc %s with one invited Session proposal before final completion', async entry => {
        const { owner, reader, doc, passage, request } = await fixture();
        const grantSourceAccess = (accessLevel: 'view' | 'edit') => inTx(tx => setArtifactAccessGrantInTx(tx, {
            actorAccountId: owner.id, authentication, artifactId: doc.ref.artifactId,
            principal: { kind: 'account', accountId: reader.id }, accessLevel,
        }));
        expect(await grantSourceAccess('view')).toMatchObject({ ok: true });
        const session = await db.session.create({ data: { accountId: reader.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const content = { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId: session.id } },
            { t: 'text', text: ' Propose a clearer version' }] };
        const addressed = { ...request.firstMessage, mentionedSessionIds: [session.id], content: { t: 'plain' as const,
            v: { kind: 'doc_passage_comment', passage, content } } };
        const created = await createDiscussion({ authentication, actorAccountId: reader.id,
            request: DiscussionCreateRequestV1Schema.parse({ ...request,
                participants: entry === 'first comment' ? [{ kind: 'session', sessionId: session.id }] : [],
                firstMessage: entry === 'first comment' ? addressed : request.firstMessage }) });
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        let parent = created.value.firstMessage;
        if (entry === 'reply') {
            expect(await inviteDiscussionParticipant({ authentication, actorAccountId: reader.id, discussionId,
                request: { participant: { kind: 'session', sessionId: session.id } } })).toMatchObject({ ok: true });
            const reply = await postDiscussionMessage({ authentication, actorAccountId: reader.id, discussionId,
                request: DiscussionPostRequestV1Schema.parse({ ...addressed, localId: randomUUID(),
                    content: { t: 'plain', v: content }, replyTarget: { kind: 'message', messageId: parent.id } }) });
            if (!reply.ok) throw new Error(reply.error);
            parent = reply.value.message;
        }
        expect(await db.discussionParticipant.findUnique({ where: { discussionId_sessionId: { discussionId, sessionId: session.id } } }))
            .toMatchObject({ removedAt: null, answerPolicy: 'when_addressed' });
        const discussion = { serverId: 'test-home', discussionId };
        const inputId = randomUUID(), turnId = randomUUID();
        const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: reader.id, requestSessionId: session.id,
            reply: { mode: 'return', discussion: { discussionId, messageId: parent.id, throughSeq: parent.seq,
                participantSessionId: session.id } } }));
        if (!progress) throw new Error('Original addressed Doc reply unavailable');
        await db.sessionMessage.create({ data: { sessionId: session.id, localId: inputId, seq: 1, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Propose a clearer version' } } },
            replyDisposition: progress.disposition, replyProgress: { ...progress, acceptedTurnId: turnId } } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId, status: 'in_progress', startedAt: 1n, updatedAt: 2n,
            transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, userMessageSeqs: [1] }) } });
        const prepared = prepareDocDiscussionMutationV1('doc.edit.propose', { target: passage,
            localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId: session.id, localId: inputId, acceptedTurnId: turnId }),
            baseRevision: doc.revision, before: passage.quote, after: 'once more', reason: 'Clarify',
            discussionRef: discussion, replyTo: createDiscussionMessageRefV1(discussion, parent) }, discussion.serverId);
        if (prepared.actionId !== 'discussion.reply') throw new Error('Expected a proposal reply to the addressed message');
        const proposalInput = { authentication: { ...authentication, contentDisclosureSessionId: session.id },
            actorAccountId: reader.id, discussionId, producer: { v: 1, kind: 'agent', sessionId: session.id },
            replyReturn: { serverId: discussion.serverId, requestLocalId: inputId, acceptedTurnId: turnId },
            request: DiscussionPostRequestV1Schema.parse({ localId: prepared.input.localId, replyTarget: prepared.input.replyTarget, mentionedAccountIds: [],
                content: { t: 'plain', v: prepared.input.content } }) } satisfies Parameters<typeof postDiscussionMessage>[0];
        expect(await postDiscussionMessage(proposalInput)).toEqual({ ok: false, error: 'discussion_publication_read_only' });
        expect(await grantSourceAccess('edit')).toMatchObject({ ok: true });
        const result = await postDiscussionMessage(proposalInput);
        if (!result.ok) throw new Error(result.error);
        const proposalMessageId = result.value.message.id;
        expect(result.value.message).toMatchObject({ replyTarget: { kind: 'message', messageId: parent.id },
            producerV1: { kind: 'agent', sessionId: session.id, replyReturn: { outcome: 'answer' } },
            docEditProposalDispositionV1: { state: 'open' } });
        await db.sessionMessage.create({ data: { sessionId: session.id, localId: randomUUID(), seq: 2, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: 'Proposal submitted' } } } } });
        expect(await applySessionTurnMutation({ actorUserId: reader.id, authentication,
            mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), action: 'complete', turnId, observedAt: 3,
                transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
                    endSeqInclusive: 2, finalAssistantMessageSeq: 2 } } })).toMatchObject({ ok: true });
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: inputId } } }))
            .toMatchObject({ replyDisposition: 'returned', replyProgress: { outcome: { kind: 'answer', publicationRef: { messageId: proposalMessageId } } } });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(parent.seq + 1);
    });

    it('admits a same-Doc redo from another client Home label without admitting a different Doc', async () => {
        const { owner, doc, passage, request } = await fixture();
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const target = { ...passage, ref: { ...passage.ref, serverId: 'another-device-profile' } };
        const proposal = { kind: 'doc_edit_proposal', proposal: { target, baseRevision: doc.revision,
            before: passage.quote, after: 'once more', reason: 'QA redo from another device' } };
        const post = (content: unknown) => postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: DiscussionPostRequestV1Schema.parse({ localId: randomUUID(), content: { t: 'plain', v: content },
                mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } }) });
        expect(await post({ ...proposal, proposal: { ...proposal.proposal,
            target: { ...target, ref: { ...target.ref, artifactId: randomUUID() } } } })).toMatchObject({ ok: false });
        const posted = await post(proposal);
        expect(posted).toMatchObject({ ok: true });
        if (!posted.ok) throw new Error(posted.error);
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
        const proposalRef = createDiscussionMessageRefV1({ serverId: 'reader-device-profile', discussionId }, posted.value.message);
        expect(await decideArtifactEditProposal({ authentication, actorAccountId: owner.id,
            proposalRef, expectedRevision: doc.revision, decision: 'accept' })).toMatchObject({ ok: true,
            disposition: { state: 'accepted', acceptedRevision: { headerVersion: 1, bodyVersion: 2 } } });
    });

    it('denies a broader audience before creating or appending any quoted content', async () => {
        const { owner, reader, request } = await fixture();
        const deniedCreate = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, participants: [{ kind: 'account', accountId: reader.id }] } });
        expect(deniedCreate).toMatchObject({ ok: false });
        expect(await db.discussion.count({ where: { createdByAccountId: owner.id, creationLocalId: request.creationLocalId } })).toBe(0);
        const normal = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            ...request, creationLocalId: randomUUID(), participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { ...request.firstMessage, content: { t: 'plain', v: text('Ordinary chat') }, replyTarget: undefined },
        } });
        if (!normal.ok) throw new Error(normal.error);
        const post = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId: normal.value.discussion.id,
            request: request.firstMessage });
        expect(post).toMatchObject({ ok: false });
        expect(await db.discussionMessage.count({ where: { discussionId: normal.value.discussion.id } })).toBe(1);
    });

    it.each(['root', 'proposal', 'reply'] as const)('withholds latest %s content from list/get summaries after Doc revocation', async latest => {
        const { owner, reader, doc, passage, request } = await fixture();
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId,
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, participants: [{ kind: 'account', accountId: reader.id }] } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        if (latest !== 'root') {
            const content = latest === 'proposal' ? { kind: 'doc_edit_proposal', proposal: {
                target: passage, baseRevision: doc.revision, before: passage.quote, after: 'once more', reason: 'Clarify',
            } } : text('again: inherited source context');
            const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
                request: DiscussionPostRequestV1Schema.parse({ localId: randomUUID(), content: { t: 'plain', v: content },
                    mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } }) });
            if (!posted.ok) throw new Error(posted.error);
        }
        const read = { authentication, actorAccountId: reader.id, discussionId };
        const admitted = await getDiscussion(read);
        expect(admitted).toMatchObject({ ok: true });
        expect(JSON.stringify(admitted)).toContain('again');
        expect(await listDiscussions({ authentication, actorAccountId: reader.id })).toMatchObject({ ok: true });
        await db.artifactGrant.delete({ where: { principalKind: 'account', artifactId_accountId: { artifactId: doc.ref.artifactId, accountId: reader.id } } });
        const deniedGet = await getDiscussion(read);
        const deniedList = await listDiscussions({ authentication, actorAccountId: reader.id });
        expect(deniedGet).toMatchObject({ ok: true });
        expect(deniedList).toMatchObject({ ok: true });
        if (!deniedGet.ok || !deniedList.ok) throw new Error('Discussion metadata remains independently authorized');
        expect(deniedGet.value.discussion.latestMessage.content).toBeUndefined();
        expect(deniedList.value.discussions.find(row => row.id === discussionId)?.latestMessage.content).toBeUndefined();
        expect(JSON.stringify([deniedGet, deniedList])).not.toContain('again');
        expect(await getDiscussion({ ...read, actorAccountId: owner.id })).toMatchObject({ ok: true });
    });

    it('withholds quoted roots, inherited replies and retry acknowledgements after source revocation', async () => {
        const { owner, reader, doc, request } = await fixture();
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId,
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, participants: [{ kind: 'account', accountId: reader.id }] } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId })).toMatchObject({ ok: true });
        const committedReply = await postDiscussionMessage({ authentication, actorAccountId: reader.id, discussionId,
            request: { localId: randomUUID(), content: { t: 'plain', v: text('Context inherited from the root') }, mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } } });
        expect(committedReply).toMatchObject({ ok: true });
        await db.artifactGrant.delete({ where: { principalKind: 'account', artifactId_accountId: { artifactId: doc.ref.artifactId, accountId: reader.id } } });
        const deniedRead = await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId });
        expect(deniedRead).toMatchObject({ ok: true, value: { messages: [], hasMoreOlder: false } });
        expect(JSON.stringify(deniedRead)).not.toContain('again');
        const deniedPage = await readDiscussionMessages({ authentication, actorAccountId: reader.id, discussionId, afterSeq: 1 });
        expect(deniedPage).toMatchObject({ ok: true, value: { messages: [], hasMoreOlder: false } });
        expect(JSON.stringify(deniedPage)).not.toContain('Context inherited');
        const deniedRetry = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: { ...request, participants: [{ kind: 'account', accountId: reader.id }] } });
        expect(deniedRetry).toMatchObject({ ok: false });
        const reply = await postDiscussionMessage({ authentication, actorAccountId: reader.id, discussionId,
            request: { localId: randomUUID(), content: { t: 'plain', v: text('Reply') }, mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } } });
        expect(reply).toMatchObject({ ok: false });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
        await db.artifact.delete({ where: { id: doc.ref.artifactId } });
        const unavailable = await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId });
        expect(unavailable).toMatchObject({ ok: true, value: { messages: [], hasMoreOlder: false } });
        expect(JSON.stringify(unavailable)).not.toContain('again');
    });

    it.each(['revoke', 'delete'] as const)('pages independent chat past unavailable Doc roots and inherited replies after source %s', async change => {
        const { owner, reader, doc, request } = await fixture();
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId,
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            ...request, participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: text('Independent before') }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const root = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: request.firstMessage });
        if (!root.ok) throw new Error(root.error);
        const reply = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
            localId: randomUUID(), content: { t: 'plain', v: text('Private inherited passage context') }, mentionedAccountIds: [],
            replyTarget: { kind: 'message', messageId: root.value.message.id },
        } });
        if (!reply.ok) throw new Error(reply.error);
        const last = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
            localId: randomUUID(), content: { t: 'plain', v: text('Independent after') }, mentionedAccountIds: [],
        } });
        if (!last.ok) throw new Error(last.error);
        const read = { authentication, actorAccountId: reader.id, discussionId };
        expect(await readDiscussionMessages(read)).toMatchObject({ ok: true, value: { messages: [
            { seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 },
        ] } });
        if (change === 'revoke') await db.artifactGrant.delete({ where: { principalKind: 'account',
            artifactId_accountId: { artifactId: doc.ref.artifactId, accountId: reader.id },
        } });
        else await db.artifact.delete({ where: { id: doc.ref.artifactId } });
        const page = await readDiscussionMessages(read);
        expect(page).toMatchObject({ ok: true, value: { messages: [{ seq: 1 }, { seq: 4 }], hasMoreOlder: false, messageSeq: 4 } });
        if (!page.ok) throw new Error(page.error);
        expect(DiscussionMessagesResponseV1Schema.parse(page.value).messages.map(row => row.seq)).toEqual([1, 4]);
        expect(JSON.stringify(page)).not.toContain('again');
        expect(JSON.stringify(page)).not.toContain('Private inherited');
        expect(await readDiscussionMessages({ ...read, limit: 1 })).toMatchObject({ ok: true,
            value: { messages: [{ seq: 4 }], hasMoreOlder: true, messageSeq: 4 } });
        expect(await readDiscussionMessages({ ...read, beforeSeq: 4, limit: 1 })).toMatchObject({ ok: true,
            value: { messages: [{ seq: 1 }], hasMoreOlder: false, messageSeq: 4 } });
        expect(await readDiscussionMessages({ ...read, afterSeq: 1, limit: 1 })).toMatchObject({ ok: true,
            value: { messages: [{ seq: 4 }], messageSeq: 4 } });
        expect(await readDiscussionMessages({ ...read, throughSeq: 3, limit: 1 })).toMatchObject({ ok: true,
            value: { messages: [{ seq: 1 }], hasMoreOlder: false, messageSeq: 3 } });
        expect(await readDiscussionMessages({ ...read, afterSeq: 1, throughSeq: 3, limit: 1 })).toMatchObject({ ok: true,
            value: { messages: [], hasMoreOlder: false, messageSeq: 3 } });
        for (const messageId of [root.value.message.id, reply.value.message.id]) {
            expect(await inTx(tx => readDiscussionMessageInTx(tx, { ...read, messageId })))
                .toEqual({ ok: false, error: 'discussion_content_unavailable' });
        }
        expect(await inTx(tx => readDiscussionMessageInTx(tx, { ...read, messageId: last.value.message.id })))
            .toMatchObject({ ok: true, value: { id: last.value.message.id, content: { t: 'plain', v: text('Independent after') } } });
    });

    it('roundtrips E2EE root and proposal through the one codec and rejoins randomized ciphertext', async () => {
        const owner = { id: (await createRotatedE2eeAccount()).accountId };
        const recipient = { id: (await createRotatedE2eeAccount()).accountId };
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.id, recipient.id]));
        const docKey = tweetnacl.randomBytes(32), discussionKey = tweetnacl.randomBytes(32);
        const seal = (accountId: string, purpose: 'artifact' | 'discussion', dataKey: Uint8Array) => {
            const current = recipients.get(accountId);
            if (!current) throw new Error('Expected the enrolled Account recipient');
            return sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current.recipient },
                purpose, dataKey, randomBytes: tweetnacl.randomBytes });
        };
        const ownerArtifactKey = await seal(owner.id, 'artifact', docKey);
        const ownerDiscussionKey = await seal(owner.id, 'discussion', discussionKey);
        const recipientArtifactKey = await seal(recipient.id, 'artifact', docKey);
        const recipientDiscussionKey = await seal(recipient.id, 'discussion', discussionKey);
        const createdDoc = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: encrypt(docKey, 'dataKey', { title: 'Source', kind: 'markdown' }),
            body: encrypt(docKey, 'dataKey', { body: 'again / again!' }),
            dataEncryptionKey: privacyKit.decodeBase64(ownerArtifactKey.encryptedDataKey),
            expectedOwnerContentPublicKeyFingerprint: ownerArtifactKey.recipientContentPublicKeyFingerprint });
        if (!createdDoc.ok) throw new Error(createdDoc.error);
        const doc = { ref: { kind: 'doc' as const, artifactId: createdDoc.artifact.id, serverId: 'test-home' },
            revision: { headerVersion: createdDoc.artifact.headerVersion, bodyVersion: createdDoc.artifact.bodyVersion } };
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: doc.ref.artifactId, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await db.artifactKeyEnvelope.create({ data: { artifactId: doc.ref.artifactId, recipientAccountId: recipient.id,
            encryptedDataKey: privacyKit.decodeBase64(recipientArtifactKey.encryptedDataKey),
            recipientContentPublicKeyFingerprint: recipientArtifactKey.recipientContentPublicKeyFingerprint } });
        const passage = { ...doc, range: { start: 8, end: 13 }, quote: 'again', prefix: 'again / ', suffix: '!' };
        const content = DiscussionMessageContentV1StoredSchema.parse({ kind: 'doc_passage_comment', passage, content: text('Review') });
        const title = { v: 1 as const, title: 'Document comments' };
        const replyTarget = { kind: 'doc_passage' as const, doc };
        const localId = randomUUID(), creationLocalId = randomUUID();
        const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: discussionKey, encryptionVariant: 'dataKey' as const } };
        const tag = (canonicalIntent: string) => ({ kind: 'e2eeTag' as const,
            tag: deriveDiscussionMutationEqualityTagV1({ dataKey: discussionKey, canonicalIntent }) });
        const anchor = { kind: 'doc' as const, doc };
        const request = DiscussionCreateRequestV1Schema.parse({ creationLocalId, anchor,
            titleContent: sealSessionStoredContent({ ...crypto, payload: title }),
            dataEncryptionKey: ownerDiscussionKey.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerDiscussionKey.recipientContentPublicKeyFingerprint,
            creationEqualityEvidenceV1: tag(serializeDiscussionMutationEqualityIntentV1({ kind: 'create', title, anchor,
                firstMessage: { localId, content, mentionedAccountIds: [], replyTarget } })),
            firstMessage: { localId, content: sealSessionStoredContent({ ...crypto, payload: content }), mentionedAccountIds: [], replyTarget,
                requestEqualityEvidenceV1: tag(serializeDiscussionMutationEqualityIntentV1({ kind: 'post', content, mentionedAccountIds: [], replyTarget })) } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        // Whoever only reads the Doc waits for nobody: they open its comments with the Doc's key.
        expect(await getDiscussion({ authentication, actorAccountId: owner.id, discussionId }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: false } } });
        const scopedOwner = await listDiscussions({ authentication, actorAccountId: owner.id, anchorDocArtifactId: doc.ref.artifactId });
        expect(scopedOwner).toMatchObject({ ok: true, value: { discussions: [{ firstMessage: { id: created.value.firstMessage.id, seq: 1 } }] } });
        if (!scopedOwner.ok || !scopedOwner.value.discussions[0]?.firstMessage) throw new Error('Expected the admitted sealed root');
        expect(DiscussionMessageContentV1StoredSchema.parse(openSessionStoredContent({ ...crypto,
            content: scopedOwner.value.discussions[0].firstMessage.content }))).toEqual(content);
        const scopedRecipient = { authentication, actorAccountId: recipient.id, anchorDocArtifactId: doc.ref.artifactId };
        const locked = await listDiscussions(scopedRecipient);
        expect(locked).toMatchObject({ ok: true, value: { discussions: [{ keyReadiness: false, firstMessage: null }] } });
        expect(JSON.stringify(locked)).not.toContain(request.firstMessage.content.t === 'encrypted' ? request.firstMessage.content.c : 'again');
        await db.discussionKeyEnvelope.create({ data: { discussionId, recipientAccountId: recipient.id,
            encryptedDataKey: privacyKit.decodeBase64(recipientDiscussionKey.encryptedDataKey),
            recipientContentPublicKeyFingerprint: recipientDiscussionKey.recipientContentPublicKeyFingerprint } });
        expect(await listDiscussions(scopedRecipient)).toMatchObject({ ok: true,
            value: { discussions: [{ keyReadiness: true, firstMessage: { id: created.value.firstMessage.id, seq: 1 } }] } });
        const reopened = await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId });
        if (!reopened.ok) throw new Error(reopened.error);
        expect(DiscussionMessageContentV1StoredSchema.parse(openSessionStoredContent({ ...crypto, content: reopened.value.messages[0]!.content }))).toEqual(content);
        const candidate = DiscussionMessageContentV1StoredSchema.parse({ kind: 'doc_edit_proposal', proposal: {
            target: passage, baseRevision: doc.revision, before: 'again', after: 'once more', reason: 'Clarify',
        } });
        const parent = { kind: 'message' as const, messageId: created.value.firstMessage.id };
        const proposalRequest = DiscussionPostRequestV1Schema.parse({ localId: randomUUID(), mentionedAccountIds: [], replyTarget: parent, docEditProposal: true,
            content: sealSessionStoredContent({ ...crypto, payload: candidate }),
            requestEqualityEvidenceV1: tag(serializeDiscussionMutationEqualityIntentV1({ kind: 'post', content: candidate, mentionedAccountIds: [], replyTarget: parent })) });
        const first = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: proposalRequest });
        if (!first.ok) throw new Error(first.error);
        expect(first.value.message.docEditProposalDispositionV1).toEqual({ state: 'open' });
        const retry = { ...proposalRequest, content: sealSessionStoredContent({ ...crypto, payload: candidate }) };
        expect(retry.content).not.toEqual(proposalRequest.content);
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: retry }))
            .toMatchObject({ ok: true, value: { message: { id: first.value.message.id } } });
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: { ...retry, docEditProposal: undefined } }))
            .toMatchObject({ ok: false, error: 'discussion_idempotency_conflict' });
        const stored = await db.discussionMessage.findMany({ where: { discussionId }, orderBy: { seq: 'asc' } });
        expect(stored).toHaveLength(2);
        expect(JSON.stringify(stored)).not.toContain('again');
        expect(DiscussionMessageContentV1StoredSchema.parse(openSessionStoredContent({ ...crypto, content: stored[1]!.content }))).toEqual(candidate);
        await setDiscussionReadCursor({ authentication, actorAccountId: owner.id, discussionId, lastReadSeq: 2 });
        const attention = await readDiscussionAttention({ authentication, actorAccountId: owner.id });
        expect(attention).toMatchObject({ ok: true, value: { discussions: [{ discussion: { lastReadSeq: 2 },
            occurrences: [{ type: 'decision', message: { id: first.value.message.id, content: stored[1]!.content } }] }] } });
        expect(JSON.stringify(attention)).not.toContain('again');
        const summary = await getDiscussion({ authentication, actorAccountId: owner.id, discussionId });
        expect(summary).toMatchObject({ ok: true, value: { discussion: { latestMessage: { content: stored[1]!.content } } } });
        await db.artifact.delete({ where: { id: doc.ref.artifactId } });
        expect(await readDiscussionAttention({ authentication, actorAccountId: owner.id }))
            .toMatchObject({ ok: true, value: { discussions: [], incomplete: true } });
        const unavailableRead = await readDiscussionMessages({ authentication, actorAccountId: owner.id, discussionId });
        expect(unavailableRead).toMatchObject({ ok: true, value: { messages: [], hasMoreOlder: false } });
        expect(JSON.stringify(unavailableRead)).not.toContain(proposalRequest.content.t === 'encrypted' ? proposalRequest.content.c : 'again');
        const unavailableGet = await getDiscussion({ authentication, actorAccountId: owner.id, discussionId });
        const unavailableList = await listDiscussions({ authentication, actorAccountId: owner.id });
        expect(unavailableGet).toMatchObject({ ok: true });
        expect(unavailableList).toMatchObject({ ok: true });
        if (!unavailableGet.ok || !unavailableList.ok) throw new Error('Discussion metadata must remain readable');
        expect(unavailableGet.value.discussion.latestMessage.content).toBeUndefined();
        expect(unavailableList.value.discussions.find(row => row.id === discussionId)?.latestMessage.content).toBeUndefined();
        expect(JSON.stringify([unavailableGet, unavailableList])).not.toContain(proposalRequest.content.t === 'encrypted' ? proposalRequest.content.c : 'again');
        const changedMetadataRetry = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: { ...retry, replyTarget: undefined } });
        expect(changedMetadataRetry).toMatchObject({ ok: false });
        expect(JSON.stringify(changedMetadataRetry)).not.toContain(stored[1]!.id);
    });
});
