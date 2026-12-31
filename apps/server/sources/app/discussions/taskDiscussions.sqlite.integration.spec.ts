import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDiscussionMutationRequestBodyV1, DiscussionCreateResponseV1Schema, DiscussionMessagesResponseV1Schema, DiscussionPostResponseV1Schema, DISCUSSION_HTTP_PATHS_V1 } from '@happier-dev/protocol/discussions/api';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { buildReturnedTaskEditionPart, DiscussionTextMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1, DiscussionAudiencePreviewV1Schema,
} from '@happier-dev/protocol/discussions/participants';
import { DiscussionModelParticipantLaunchV1Schema } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { isExternalTaskDiscussionId } from '@happier-dev/protocol/discussions/references';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, type TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import tweetnacl from 'tweetnacl';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { taskRoutes } from '@/app/api/routes/todos/taskRoutes';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createTodoItemV1, updateTodoItemV1, type TodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { deleteTaskResource, mutateTaskResource } from '@/app/todos/taskResourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { matchDiscussionAccountEncryptionMigrationPostStateInTx, migrateDiscussionAccountEncryptionInTx,
    readDiscussionAccountEncryptionInventoryInTx } from './accountEncryptionMigration';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { getDiscussion, listDiscussions, readAdmittedTaskDiscussionIdForAnchorInTx, readDiscussionMessages } from './queries';
import { commitDiscussionRecipientKeyEnvelopes, readDiscussionRecipientCensus, setDiscussionGrant, inviteDiscussionParticipant } from './accessService';
import { createHash } from 'node:crypto';
import { DISCUSSION_UPLOAD_CONTENT_TYPE_V1 } from '@happier-dev/transfers';

const authentication = createPresentUserSessionAccessAuthentication();

function requestFor(anchor?: { kind: 'task'; entry: TriageEntryRefV1 },
    mentionedAccountId?: string) {
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private comment' },
        ...(mentionedAccountId ? [{ t: 'mention' as const, participant: { kind: 'account' as const, accountId: mentionedAccountId } }] : [])] };
    return buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
        titleContent: { t: 'plain', v: { v: 1, title: 'Private task' } }, anchor,
        firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
            mentionedAccountIds: mentionedAccountId ? [mentionedAccountId] : [] } });
}

describe('Task Discussion first comment', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-discussions-', initAuth: true, initEncrypt: true, initFiles: true,
            env: {
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('holds an ungranted mention and creates one thread for a shared Task', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const create = (request: ReturnType<typeof requestFor>, actorAccountId = owner.id) => createDiscussion({ actorAccountId, authentication, request });
        expect(await create(requestFor())).toMatchObject({ ok: true });

        const taskId = crypto.randomUUID();
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Private task' } })) } });
        await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'account', accountId: member.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        const anchor = { kind: 'task' as const, entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } };

        expect(await create(requestFor(anchor, outsider.id))).toEqual({ ok: false, error: 'discussion_task_share_required' });
        expect(await listDiscussions({ anchorTask: anchor.entry, actorAccountId: owner.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });
        expect(await create({ ...requestFor(anchor, member.id), participants: [{ kind: 'account', accountId: member.id }] }))
            .toEqual({ ok: false, error: 'discussion_task_share_required' });
        const first = await create(requestFor(anchor, member.id));
        expect(first).toMatchObject({ ok: true, value: { discussion: { ownerAccountId: owner.id, messageSeq: 1 } } });
        if (!first.ok) throw new Error(first.error);
        const discussionId = first.value.discussion.id;
        expect(await create(requestFor(anchor), member.id)).toEqual({ ok: false, error: 'discussion_task_thread_exists' });
        expect(await getDiscussion({ discussionId, actorAccountId: member.id, authentication })).toMatchObject({ ok: true });
        expect(await getDiscussion({ discussionId, actorAccountId: outsider.id, authentication })).toEqual({ ok: false, error: 'discussion_not_found' });
        expect(await listDiscussions({ actorAccountId: member.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });
        expect(await listDiscussions({ anchorKinds: ['task'], actorAccountId: member.id, authentication })).toMatchObject({ ok: true,
            value: { discussions: [{ id: discussionId }], nextCursor: null } });
        expect(await listDiscussions({ anchorTask: anchor.entry, actorAccountId: outsider.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });
        expect(await setDiscussionGrant({ discussionId, actorAccountId: owner.id, authentication,
            request: { accessLevel: 'view', principal: { kind: 'account', accountId: outsider.id } } })).toEqual({ ok: false,
            error: 'discussion_access_forbidden' });
        expect(await db.discussionGrant.count({ where: { discussionId } })).toBe(0);
        expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(0);
        await db.taskGrant.deleteMany({ where: { taskId: task.id } });
        expect(await getDiscussion({ discussionId, actorAccountId: member.id, authentication })).toEqual({ ok: false, error: 'discussion_not_found' });
    });

    it.each([
        ['plain', 'first'], ['e2ee', 'first'], ['plain', 'append'], ['e2ee', 'append'],
    ] as const)('checks reassignment on a %s Task at %s publication and rejoins a committed return', async (mode, stage) => {
        const account = () => mode === 'plain' ? db.account.create({ data: { encryptionMode: 'plain' } }) : createEnrolledE2eeFixtureAccount();
        const owner = await account();
        const editor = await account();
        const reader = await account();
        const laterReader = await account();
        await db.userRelationship.createMany({ data: [owner.id, reader.id].map(toUserId =>
            ({ fromUserId: editor.id, toUserId, status: 'friend' })) });
        const newEdition = async () => {
            const artifactId = crypto.randomUUID();
            const key = mode === 'e2ee' ? tweetnacl.randomBytes(32) : undefined;
            const envelope = key && await sealEnrolledRecipientKey(editor.id, key, 'artifact');
            const encode = async (value: { title: string } | { body: string }) =>
                key ? await sealSessionDataKeyBundleV0(value, key) : decodeBase64(encodePlainArtifactStoredContent(value));
            const created = await createArtifact({ actorUserId: editor.id, artifactId,
                header: await encode({ title: 'Selected edition' }), body: await encode({ body: 'Private copy' }),
                dataEncryptionKey: decodeBase64(envelope?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER),
                expectedOwnerContentPublicKeyFingerprint: envelope?.recipientContentPublicKeyFingerprint });
            expect(created).toMatchObject({ ok: true });
            return artifactId;
        };
        const artifactId = await newEdition();
        const followUpArtifactId = await newEdition();
        const grantsOf = (id: string) => db.artifactGrant.findMany({ where: { artifactId: id },
            select: { accountId: true, accessLevel: true }, orderBy: { accessLevel: 'asc' } });
        const ownerGrant = { accountId: owner.id, accessLevel: 'edit' as const };
        const readerGrant = { accountId: reader.id, accessLevel: 'view' };
        await db.artifactGrant.create({ data: { ...ownerGrant, artifactId, principalKind: 'account', createdByAccountId: editor.id } });
        const recipients = [owner, reader].map(({ id }) => ({ kind: 'account' as const, accountId: id }));
        const returnedEdition = { artifactId, recipients };
        await db.account.update({ where: { id: owner.id }, data: { name: 'Task owner' } });
        await db.account.update({ where: { id: reader.id }, data: { name: 'Task reader' } });
        const taskId = crypto.randomUUID();
        const todo = createTodoItemV1({ id: taskId, title: 'Reviewed Task', owner: editor.id }, 1);
        const taskKey = mode === 'e2ee' ? tweetnacl.randomBytes(32) : undefined;
        const taskContent = async (item: TodoItemV1) => taskKey
            ? { t: 'encrypted' as const, k: 'task' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(item, taskKey)) }
            : { t: 'plain' as const, v: item };
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify(await taskContent(todo))) } });
        if (taskKey) {
            const envelope = await sealEnrolledRecipientKey(owner.id, taskKey, 'task');
            await db.taskKeyEnvelope.create({ data: { taskId: task.id, recipientAccountId: owner.id,
                encryptedDataKey: decodeBase64(envelope.encryptedDataKey),
                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
        }
        let taskVersion = task.version;
        const assign = async (accountId: string) => {
            const changed = await mutateTaskResource({ ownerAccountId: owner.id, taskId, actorAccountId: owner.id, authentication,
                request: { expectedVersion: taskVersion, content: await taskContent(updateTodoItemV1(todo, { owner: accountId }, taskVersion + 2)) } });
            expect(changed).toMatchObject({ ok: true, value: { version: taskVersion + 1 } });
            taskVersion += 1;
        };
        const grant = async (accountId: string, accessLevel: 'edit' | 'view') => {
            await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'account', accountId, accessLevel, createdByAccountId: owner.id } });
            if (taskKey) {
                const envelope = await sealEnrolledRecipientKey(accountId, taskKey, 'task');
                await db.taskKeyEnvelope.create({ data: { taskId: task.id, recipientAccountId: accountId,
                    encryptedDataKey: decodeBase64(envelope.encryptedDataKey),
                    recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
            }
        };
        await grant(editor.id, 'edit');
        const anchor = { kind: 'task' as const, entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } };
        const evidence = () => ({ kind: 'e2eeTag' as const, tag: createHash('sha256').update(crypto.randomUUID()).digest('base64url') });
        const plain = requestFor(anchor, reader.id);
        const firstContent = DiscussionTextMessageContentV1Schema.parse(plain.firstMessage.content.t === 'plain' && plain.firstMessage.content.v);
        const authoredReturn = { ...firstContent, parts: [...firstContent.parts, buildReturnedTaskEditionPart(artifactId)] };
        const body = mode === 'plain' ? { ...plain,
            firstMessage: { ...plain.firstMessage, content: { t: 'plain' as const, v: authoredReturn }, returnedEdition },
        } : buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: crypto.randomUUID(), anchor,
            titleContent: { t: 'encrypted', c: 'opaque-title' },
            taskKey: { wrappedDiscussionKey: encodeBase64(tweetnacl.randomBytes(72)) },
            creationEqualityEvidenceV1: evidence(),
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted', c: 'opaque-comment' },
                authoredContent: authoredReturn, returnedEdition,
                mentionedAccountIds: [], requestEqualityEvidenceV1: evidence() },
        });
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const headers = { 'x-test-user-id': editor.id };
            const query = new URLSearchParams({ anchorTask: JSON.stringify(anchor.entry) });
            const previewUrl = `/v1/discussions/task-audience?${query}`;
            const preview = async (reviewedAudience?: string) => {
                const response = await app.inject({ method: 'GET', url: previewUrl, headers: {
                    ...headers, ...(reviewedAudience === undefined ? {} : { [DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1]: reviewedAudience }),
                } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.headers['cache-control']).toBe('no-store');
                const audiencePreview = DiscussionAudiencePreviewV1Schema.parse(response.json());
                if (!audiencePreview.reviewedAudience) throw new Error('Expected a reviewed Task Discussion audience');
                expect(audiencePreview.homeReadable).toBe(mode === 'plain');
                return { ...audiencePreview, reviewedAudience: audiencePreview.reviewedAudience };
            };
            const post = (reviewedAudience: string, expectedTaskVersion = taskVersion) => app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection, headers,
                payload: { ...body, firstMessage: { ...body.firstMessage, reviewedAudience,
                    returnedEdition: { ...returnedEdition, expectedTaskVersion } } } });
            const initial = await preview();
            expect(initial.hasUnnamedReaders).toBe(false);
            expect(initial.namedReaders).toContainEqual({ accountId: owner.id, name: 'Task owner' });
            await grant(reader.id, 'view');
            const stale = await post(initial.reviewedAudience);
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'discussion_audience_changed' });
            expect(await grantsOf(artifactId)).toEqual([ownerGrant]);
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
            const current = await preview(initial.reviewedAudience);
            expect(current.matchesReviewedAudience).toBe(false);
            expect(current.namedReaders).toContainEqual({ accountId: reader.id, name: 'Task reader' });
            const readOnly = await app.inject({ method: 'GET', url: previewUrl, headers: { 'x-test-user-id': reader.id } });
            expect(readOnly.json()).toEqual({ error: 'discussion_publication_read_only' });
            if (stage === 'first') {
                const reviewedTaskVersion = taskVersion;
                await assign(owner.id);
                const reassigned = await post(current.reviewedAudience, reviewedTaskVersion);
                expect(reassigned.statusCode, reassigned.body).toBe(409);
                expect(reassigned.json()).toEqual({ error: 'task_version_conflict' });
                expect(await grantsOf(artifactId)).toEqual([ownerGrant]);
                expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
                if (mode === 'plain') {
                    const stillReassigned = await post(current.reviewedAudience, taskVersion);
                    expect(stillReassigned.json()).toEqual({ error: 'task_version_conflict' });
                }
                await assign(editor.id);
            }
            const committedTaskVersion = taskVersion;
            const created = await post(current.reviewedAudience);
            expect(created.statusCode, created.body).toBe(200);
            const { discussion, firstMessage } = DiscussionCreateResponseV1Schema.parse(created.json());
            expect(discussion).toMatchObject({ ownerAccountId: owner.id, encryptionMode: mode, messageSeq: 1 });
            expect(firstMessage).toMatchObject({ authorAccountId: editor.id, seq: 1 });
            expect(await grantsOf(artifactId)).toEqual([ownerGrant, readerGrant]);
            await db.discussionParticipant.create({ data: { discussionId: discussion.id,
                participantSlotId: 'unreadable-participant', modelLaunch: {}, createdByAccountId: editor.id } });
            const roster = await app.inject({ method: 'GET', headers,
                url: DISCUSSION_HTTP_PATHS_V1.participants.replace(':discussionId', discussion.id) });
            expect(roster.json()).toEqual({ error: 'discussion_invalid_content' });
            const existing = await preview(current.reviewedAudience);
            await db.discussionParticipant.deleteMany({ where: { discussionId: discussion.id } });
            expect(existing.matchesReviewedAudience).toBe(true);
            expect(existing.namedReaders).toContainEqual({ accountId: reader.id, name: 'Task reader' });
            await grant(laterReader.id, 'view');
            await db.artifactGrant.deleteMany({ where: { artifactId, accountId: reader.id } });
            if (stage === 'first') await assign(owner.id);
            const replay = await post(current.reviewedAudience, committedTaskVersion);
            expect(replay.statusCode, replay.body).toBe(200);
            const result = DiscussionCreateResponseV1Schema.parse(replay.json());
            expect(result.discussion.id).toBe(discussion.id);
            expect(result.firstMessage.id).toBe(firstMessage.id);
            expect(await grantsOf(artifactId)).toEqual([ownerGrant]);
            expect(await db.discussionMessage.count({ where: { discussionId: discussion.id } })).toBe(1);
            if (mode === 'plain') {
                const readerHeaders = { 'x-test-user-id': reader.id };
                const refused = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
                    headers: readerHeaders, payload: { ...body, firstMessage: { ...body.firstMessage, reviewedAudience: current.reviewedAudience } } });
                expect(refused.json()).toEqual({ error: 'discussion_publication_read_only' });
                const received = await app.inject({ method: 'GET', headers: readerHeaders,
                    url: DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussion.id) });
                expect(received.statusCode, received.body).toBe(200);
                expect(DiscussionMessagesResponseV1Schema.parse(received.json())).toMatchObject({
                    messageSeq: 1,
                    messages: [{ id: firstMessage.id, authorAccountId: editor.id,
                        mentionedAccountIds: [reader.id], content: body.firstMessage.content }],
                });
            }

            if (stage === 'first') {
                const comment = await app.inject({ method: 'POST', headers,
                    url: DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussion.id),
                    payload: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                        content: mode === 'plain' ? { t: 'plain', v: firstContent } : { t: 'encrypted', c: 'opaque-comment' },
                        ...(mode === 'e2ee' ? { requestEqualityEvidenceV1: evidence() } : {}) },
                });
                expect(comment.statusCode, comment.body).toBe(200);
                expect(DiscussionPostResponseV1Schema.parse(comment.json()).message.seq).toBe(2);
                return;
            }

            const localId = crypto.randomUUID();
            const authoredContent = { v: 1 as const, parts: [buildReturnedTaskEditionPart(followUpArtifactId)] };
            const requestEqualityEvidenceV1 = mode === 'e2ee' ? evidence() : undefined;
            const append = (reviewedAudience: string, selected = recipients, expectedTaskVersion = taskVersion) => app.inject({ method: 'POST', headers,
                url: DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussion.id),
                payload: buildDiscussionMutationRequestBodyV1({
                    kind: 'post', localId, reviewedAudience, requestEqualityEvidenceV1, authoredContent,
                    returnedEdition: { artifactId: followUpArtifactId, recipients: selected, expectedTaskVersion },
                    content: mode === 'e2ee' ? { t: 'encrypted', c: 'opaque-follow-up' } : { t: 'plain', v: authoredContent },
                    mentionedAccountIds: [],
                }),
            });
            const staleAppend = await append(current.reviewedAudience);
            expect(staleAppend.statusCode, staleAppend.body).toBe(409);
            expect(staleAppend.json()).toEqual({ error: 'discussion_audience_changed' });
            expect(await grantsOf(followUpArtifactId)).toEqual([]);
            const refreshed = await preview(current.reviewedAudience);
            expect(refreshed.matchesReviewedAudience).toBe(false);
            expect(refreshed.hasUnnamedReaders).toBe(true);
            const refusedGrant = await append(refreshed.reviewedAudience, [...recipients,
                { kind: 'account', accountId: crypto.randomUUID() }]);
            expect(refusedGrant.json()).toEqual({ error: 'discussion_subject_not_found' });
            expect(await grantsOf(followUpArtifactId)).toEqual([]);
            expect(await db.discussionMessage.count({ where: { discussionId: discussion.id } })).toBe(1);
            const reviewedTaskVersion = taskVersion;
            await assign(owner.id);
            const reassigned = await append(refreshed.reviewedAudience, recipients, reviewedTaskVersion);
            expect(reassigned.statusCode, reassigned.body).toBe(409);
            expect(reassigned.json()).toEqual({ error: 'task_version_conflict' });
            expect(await grantsOf(followUpArtifactId)).toEqual([]);
            expect(await db.discussionMessage.count({ where: { discussionId: discussion.id } })).toBe(1);
            await assign(editor.id);
            const appendedTaskVersion = taskVersion;
            const appended = await append(refreshed.reviewedAudience);
            expect(appended.statusCode, appended.body).toBe(200);
            const followUp = DiscussionPostResponseV1Schema.parse(appended.json()).message;
            expect(followUp.seq).toBe(2);
            expect(await grantsOf(followUpArtifactId)).toEqual(expect.arrayContaining([
                { accountId: owner.id, accessLevel: 'view' }, readerGrant,
            ]));
            await assign(owner.id);
            const appendReplay = await append(refreshed.reviewedAudience, recipients, appendedTaskVersion);
            expect(appendReplay.statusCode, appendReplay.body).toBe(200);
            expect(DiscussionPostResponseV1Schema.parse(appendReplay.json()).message.id).toBe(followUp.id);
            expect(await db.discussionMessage.count({ where: { discussionId: discussion.id } })).toBe(2);

            await db.discussion.update({ where: { id: discussion.id }, data: { archivedAt: new Date() } });
            const archived = await app.inject({ method: 'GET', url: previewUrl, headers });
            expect(archived.statusCode).toBe(409);
            expect(archived.json()).toEqual({ error: 'discussion_archived' });
        });
    });

    it.each(['plain', 'e2ee'] as const)('streams the first Task file from an editor using a %s Account', async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode } });
        const taskId = crypto.randomUUID();
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Shared Task' } })) } });
        const grant = await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'account', accountId: editor.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const request = requestFor({ kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } });
        const bytes = Buffer.from('First Task file');
        const blobId = crypto.randomUUID();
        const attachment = { blobId, t: 'plain' as const };
        const frame = {
            operation: 'create',
            input: { ...request, firstMessage: { ...request.firstMessage, attachments: [attachment],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'task.txt',
                    file: { blobId, mime: 'text/plain', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } } }] } } } },
            attachments: [{ ...attachment, storedSizeBytes: bytes.length }],
        };
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const upload = () => app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.upload, headers: {
                'x-test-user-id': editor.id, 'content-type': DISCUSSION_UPLOAD_CONTENT_TYPE_V1,
            }, payload: Buffer.concat([Buffer.from(JSON.stringify(frame) + '\n'), bytes]) });
            const viewOnly = await upload();
            expect.soft(viewOnly.statusCode, viewOnly.body).toBe(400);
            expect.soft(viewOnly.json()).toEqual({ error: 'discussion_publication_read_only' });
            await db.taskGrant.update({ where: { id: grant.id }, data: { accessLevel: 'edit' } });
            const created = await upload();
            expect(created.statusCode, created.body).toBe(200);
            const { discussion, firstMessage } = created.json();
            expect(discussion).toMatchObject({ ownerAccountId: owner.id, encryptionMode: 'plain' });
            expect(firstMessage).toMatchObject({ authorAccountId: editor.id });
            const file = await app.inject({ method: 'GET', headers: { 'x-test-user-id': owner.id },
                url: `/v1/discussions/${discussion.id}/messages/${firstMessage.id}/attachments/${blobId}` });
            expect(file.statusCode, file.body).toBe(200);
            expect(file.json()).toEqual({ blobId, content: { t: 'plain', v: bytes.toString('base64') } });
        });
    });

    it('requires restricted Team authentication to read or post to a Task Discussion', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Restricted Task Discussion', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        await inTx(async tx => {
            for (const [accountId, role] of [[owner.id, 'owner'], [member.id, 'member']] as const) {
                const admission = await admitTeamMemberInTx(tx, { teamId: team.id, accountId, role, historyAccess: 'all_existing' });
                if (!admission.ok) throw new Error('Team fixture admission failed');
            }
        });
        const taskId = crypto.randomUUID();
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Restricted thread' } })) } });
        await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'team', teamId: team.id, accessLevel: 'edit',
            createdByAccountId: owner.id } });
        const request = requestFor({ kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } });
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request });
        if (!created.ok) throw new Error(created.error);
        const taskDiscussionId = created.value.discussion.id;
        const url = `/v1/discussions/${taskDiscussionId}`;
        const ordinary = await createDiscussion({ actorAccountId: member.id, authentication, request: requestFor() });
        if (!ordinary.ok) throw new Error(ordinary.error);
        const ordinaryId = ordinary.value.discussion.id;
        const credential = await createAccountTokenForTests(member.id, { kind: 'terminal', authority: 'account_automation' });
        const headers = { authorization: `Bearer ${credential}` };
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const read = await app.inject({ method: 'GET', url, headers });
            expect(read.statusCode).toBe(403);
            expect(read.json()).toEqual({ error: 'team_authentication_required' });
            for (const discussionIds of [[ordinaryId, taskDiscussionId], [taskDiscussionId, ordinaryId]]) {
                const batch = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.readBatch, headers, payload: { discussionIds } });
                expect(batch.statusCode).toBe(200);
                expect(batch.json()).toEqual({ discussions: [expect.objectContaining({ id: ordinaryId })],
                    refusals: [{ discussionId: taskDiscussionId, error: 'team_authentication_required' }] });
            }

            const payload = { ...request.firstMessage, localId: crypto.randomUUID() };
            const post = await app.inject({ method: 'POST', url: `${url}/messages`, headers, payload });
            expect(post.statusCode).toBe(403);
            expect(post.json()).toEqual({ error: 'team_authentication_required' });
        }, { authentication: 'real' });
    });

    it('keeps Internal threads separate for two Accounts viewing the same external entry', async () => {
        const first = await db.account.create({ data: { encryptionMode: 'plain' } });
        const second = await db.account.create({ data: { encryptionMode: 'plain' } });
        const entry = { source: { pluginId: 'happier.github', localId: 'issues' }, kindId: 'issue', collisionScope: '1234', entryId: '4567' };
        const anchor = { kind: 'task' as const, entry };
        const create = (actorAccountId: string) => createDiscussion({ actorAccountId, authentication, request: requestFor(anchor) });
        const a = await create(first.id);
        const b = await create(second.id);
        if (!a.ok || !b.ok) throw new Error('External Discussion creation did not succeed');
        expect(a.value.discussion.id).not.toBe(b.value.discussion.id);
        expect(await listDiscussions({ anchorTask: entry, actorAccountId: second.id, authentication })).toMatchObject({ ok: true,
            value: { discussions: [{ id: b.value.discussion.id }], nextCursor: null } });
        expect(await getDiscussion({ discussionId: a.value.discussion.id, actorAccountId: second.id, authentication }))
            .toEqual({ ok: false, error: 'discussion_not_found' });
    });

    it('refuses an independent encryption conversion for a Task-key-owned thread', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const taskId = crypto.randomUUID();
        await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Private task' } })) } });
        const request = requestFor({ kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } });
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
            recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes }));
        const result = await inTx(tx => migrateDiscussionAccountEncryptionInTx(tx, {
            accountId: owner.id, fromMode: 'plain', toMode: 'e2ee', directive: { items: [{ discussionId: discussion.id,
                expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey,
                expectedTitleContent: request.titleContent, titleContent: { t: 'encrypted', c: 'opaque-title' },
                messages: [{ id: firstMessage.id, expectedContent: request.firstMessage.content,
                    content: { t: 'encrypted', c: 'opaque-comment' } }], recipientKeyEnvelopes: [],
            }] },
        }));
        expect(result).toEqual({ status: 'migration_incomplete' });
        expect(await getDiscussion({ discussionId: discussion.id, actorAccountId: owner.id, authentication })).toMatchObject({ ok: true });
    });

    it('converts the thread of a Task that converts with it, and refuses one with grants of its own', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const taskId = crypto.randomUUID();
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Private task' } })) } });
        const request = requestFor({ kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } });
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        const invitedLaunch = DiscussionModelParticipantLaunchV1Schema.parse({
            executionTarget: { serverId: 'private-home', machineId: 'private-machine' },
            directory: { kind: 'path', path: '/private/invited-folder' },
            title: 'Private invited title',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            modelSelection: { v: 1, ref: { agentTargetKey: 'happier.agent.codex/codex', providerConnectionId: null,
                modelId: 'selected-model' }, updatedAt: 1 },
        });
        expect(await inviteDiscussionParticipant({ actorAccountId: owner.id, authentication, discussionId: discussion.id,
            request: { participant: { kind: 'model', participantSlotId: 'invited-agent', launch: invitedLaunch } } }))
            .toMatchObject({ ok: true });
        const wrappedByTask = encodeBase64(tweetnacl.randomBytes(72));
        const input = { accountId: owner.id, fromMode: 'plain' as const, toMode: 'e2ee' as const, managedTasks: new Set([task.id]),
            directive: { items: [{ discussionId: discussion.id, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                dataEncryptionKey: encodeBase64(new TextEncoder().encode(wrappedByTask)),
                expectedTitleContent: request.titleContent, titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
                messages: [{ id: firstMessage.id, expectedContent: request.firstMessage.content,
                    content: { t: 'encrypted' as const, c: 'opaque-comment' } }], recipientKeyEnvelopes: [] }] } };
        const grant = await db.discussionGrant.create({ data: { discussionId: discussion.id, principalKind: 'account',
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });
        expect(await inTx(tx => migrateDiscussionAccountEncryptionInTx(tx, input))).toEqual({ status: 'migration_incomplete' });
        await db.discussionGrant.delete({ where: { id: grant.id } });
        expect(await inTx(tx => migrateDiscussionAccountEncryptionInTx(tx, input))).toEqual({ status: 'applied' });
        const invited = await db.discussionParticipant.findUniqueOrThrow({ where: { discussionId_participantSlotId: {
            discussionId: discussion.id, participantSlotId: 'invited-agent',
        } } });
        expect(invited.modelLaunch).toEqual({
            agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' }, modelId: 'selected-model',
        });
        expect(JSON.stringify(invited.modelLaunch)).not.toMatch(/private-home|private-machine|invited-folder|Private invited title/);
        expect(await inTx(tx => matchDiscussionAccountEncryptionMigrationPostStateInTx(tx, input))).toEqual({ status: 'matched' });
    });

    it('atomically deletes the Task-anchored Discussion thread when deleting a Task', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const taskId = crypto.randomUUID();
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Deletable task' } })) } });
        await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'account', accountId: member.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        const anchor = { kind: 'task' as const, entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } };

        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: requestFor(anchor, member.id) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;

        expect(await getDiscussion({ discussionId, actorAccountId: owner.id, authentication })).toMatchObject({ ok: true });
        expect(await getDiscussion({ discussionId, actorAccountId: member.id, authentication })).toMatchObject({ ok: true });
        expect(await listDiscussions({ anchorTask: anchor.entry, actorAccountId: owner.id, authentication })).toMatchObject({ ok: true,
            value: { discussions: [{ id: discussionId }], nextCursor: null } });
        expect(await db.discussion.count({ where: { id: discussionId } })).toBe(1);
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(1);
        const reactionTargetId = created.value.firstMessage.id;
        await db.messageReaction.create({ data: {
            targetKind: 'discussion_message', targetId: reactionTargetId, actorId: member.id, equalityToken: 'A'.repeat(43),
            encryptedPayload: { t: 'plain', v: { kind: 'unicode', emoji: '👍' } },
        } });

        const childIds = [`a-${taskId}`, `z-${taskId}`];
        const childContent = (id: string, parentId: string) => ({ t: 'plain' as const, v: { id, title: id, parentId } });
        const children = await Promise.all(childIds.map((id, index) => db.userKVStore.create({ data: {
            accountId: owner.id, key: `todo.${id}`, version: index,
            value: new TextEncoder().encode(JSON.stringify(childContent(id, taskId))),
        } })));
        const actor = { ownerAccountId: owner.id, taskId, actorAccountId: owner.id, authentication };
        const changes = childIds.map(id => ({ taskId: id, expectedVersion: 0, content: childContent(id, 'job') }));
        expect(await deleteTaskResource({ ...actor, request: { expectedVersion: task.version, changes } })).toEqual({
            ok: false, error: 'task_version_conflict',
        });
        expect(await db.userKVStore.findUnique({ where: { id: task.id } })).toEqual(task);
        expect(await db.userKVStore.findMany({ where: { id: { in: children.map(child => child.id) } }, orderBy: { key: 'asc' } })).toEqual(children);
        expect(await db.taskGrant.count({ where: { taskId: task.id } })).toBe(1);
        expect(await getDiscussion({ discussionId, actorAccountId: member.id, authentication })).toMatchObject({ ok: true });

        changes[1].expectedVersion = children[1].version;
        expect(await deleteTaskResource({ ...actor, request: { expectedVersion: task.version, changes } })).toEqual({
            ok: true, value: { deleted: true },
        });

        const moved = await db.userKVStore.findMany({ where: { id: { in: children.map(child => child.id) } }, orderBy: { key: 'asc' } });
        expect(moved.map((child, index) => ({
            version: child.version, content: JSON.parse(new TextDecoder().decode(child.value!)), previousVersion: children[index].version,
        }))).toEqual(changes.map(change => ({ version: change.expectedVersion + 1, content: change.content, previousVersion: change.expectedVersion })));

        expect(await getDiscussion({ discussionId, actorAccountId: owner.id, authentication })).toEqual({ ok: false, error: 'discussion_not_found' });
        expect(await getDiscussion({ discussionId, actorAccountId: member.id, authentication })).toEqual({ ok: false, error: 'discussion_not_found' });
        expect(await listDiscussions({ anchorTask: anchor.entry, actorAccountId: owner.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });
        expect(await listDiscussions({ anchorKinds: ['task'], actorAccountId: owner.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });
        expect(await listDiscussions({ anchorKinds: ['task'], actorAccountId: member.id, authentication })).toEqual({ ok: true,
            value: { discussions: [], nextCursor: null } });

        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v1/discussions/${discussionId}`, headers: { authorization: `Bearer ${ownerToken}` } });
            expect(response.statusCode).toBe(404);
        }, { authentication: 'real' });

        expect(await db.discussion.count({ where: { id: discussionId } })).toBe(0);
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(0);
        expect(await db.messageReaction.count({ where: { targetKind: 'discussion_message', targetId: reactionTargetId } })).toBe(0);
        expect(await db.discussionReadState.count({ where: { discussionId } })).toBe(0);
        expect(await db.discussionGrant.count({ where: { discussionId } })).toBe(0);
        expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(0);
        expect(await db.discussionParticipant.count({ where: { discussionId } })).toBe(0);
        expect(await db.taskGrant.count({ where: { taskId: task.id } })).toBe(0);
        expect(await db.taskKeyEnvelope.count({ where: { taskId: task.id } })).toBe(0);
        expect(await inTx(tx => readDiscussionAccountEncryptionInventoryInTx(tx, { accountId: owner.id, authentication }))).toEqual({ items: [] });
        expect(await db.accountChange.count({ where: { accountId: owner.id, kind: 'discussion', entityId: discussionId } })).toBe(1);
        expect(await db.accountChange.count({ where: { accountId: member.id, kind: 'discussion', entityId: discussionId } })).toBe(1);

        const withoutDiscussionTaskId = crypto.randomUUID();
        await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${withoutDiscussionTaskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: withoutDiscussionTaskId, title: 'No comments' } })) } });
        expect(await deleteTaskResource({ ownerAccountId: owner.id, taskId: withoutDiscussionTaskId, actorAccountId: owner.id, authentication, request: { expectedVersion: 0, changes: [] } })).toEqual({
            ok: true, value: { deleted: true },
        });
    });

    it('cleans the Task after a raw 0.2 tombstone and keeps its orphaned child usable', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const make = async (id: string, fields: Partial<TodoItemV1> = {}) => db.userKVStore.create({ data: {
            accountId: owner.id, key: `todo.${id}`, value: new TextEncoder().encode(JSON.stringify({
                t: 'plain', v: { ...createTodoItemV1({ id, title: id }, 1), ...fields },
            })),
        } });
        const parent = await make('phase', { group: true, hold: { at: 1, by: { kind: 'person', accountId: owner.id } } });
        const child = await make('child', { parentId: 'phase' });
        await make('destination');
        await db.taskGrant.create({ data: { taskId: parent.id, principalKind: 'account', accountId: member.id,
            accessLevel: 'edit', createdByAccountId: owner.id } });
        const created = await createDiscussion({ actorAccountId: owner.id, authentication,
            request: requestFor({ kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('phase', owner.id) } }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const task = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) =>
                executeInternalTaskAction({
                    actionId, input, scope: { serverId: 'home', accountId: owner.id },
                    claimant: { sessionId: 'child-worker' }, requireCurrent() {}, createId: () => 'unused',
                    port: { read: async () => ({ value: null, version: -1 }), async list() { throw new Error('Unexpected raw KV list'); },
                        async mutate() { throw new Error('Unexpected raw KV write'); } },
                    resources: {
                        accountId: owner.id, requireCurrent() {}, request: async ({ method, path, body }) => {
                            const response = await app.inject({ method, url: path, headers, ...(body === undefined ? {} : { payload: JSON.stringify(body),
                                headers: { ...headers, 'content-type': 'application/json' } }) });
                            return { status: response.statusCode, body: response.json() };
                        },
                        crypto: {
                            randomBytes: tweetnacl.randomBytes,
                            async openAccount() { throw new Error('Expected plain Task'); },
                            async sealAccount() { throw new Error('Expected plain Task'); },
                            async openKey() { throw new Error('Expected plain Task'); },
                            async open() { throw new Error('Expected plain Task'); },
                            async seal() { throw new Error('Expected plain Task'); },
                        },
                    },
                });
            expect(await task('tasks.internal.read', { taskId: 'child' })).toMatchObject({
                status: 'applied', todo: { parentId: 'phase', readiness: { reason: 'on_hold' } },
            });
            const deleted = await app.inject({ method: 'POST', url: '/v1/kv', headers,
                payload: { mutations: [{ key: parent.key, version: parent.version, value: null }] } });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(deleted.json()).toMatchObject({ success: true });
            expect(await db.userKVStore.findUnique({ where: { id: child.id } })).toEqual(child);
            expect(await db.taskGrant.count({ where: { taskId: parent.id } })).toBe(0);
            expect(await db.discussion.count({ where: { id: discussionId } })).toBe(0);
            const list = await task('tasks.internal.list', {});
            if (list.status !== 'ok') throw new Error('Task list unavailable');
            const orphan = list.todos.find(todo => todo.id === 'child');
            expect(orphan).toMatchObject({ readiness: { ready: true } });
            expect(orphan).not.toHaveProperty('parentId');
            expect(await task('tasks.internal.read', { taskId: 'child' })).toMatchObject({
                status: 'applied', todo: { readiness: { ready: true } },
            });
            expect(await task('tasks.internal.transition', { taskId: 'child', expectedVersion: child.version,
                state: 'started', claim: { kind: 'take' } })).toMatchObject({ status: 'applied',
                todo: { attemptBinding: { sessionId: 'child-worker' } } });
            expect(await task('tasks.internal.edit', { taskId: 'child', expectedVersion: child.version + 1,
                fields: { parentId: 'destination' } })).toMatchObject({
                status: 'applied', todo: { parentId: 'destination', attemptBinding: { sessionId: 'child-worker' } },
            });
        });
    });

    it('shares an external Internal thread with a Team via canonical DiscussionGrant and DiscussionKeyEnvelope while isolating outsiders', async () => {
        const tagFor = (label: string) => createHash('sha256').update(label).digest('base64url');
        const owner = await createEnrolledE2eeFixtureAccount();
        const teammate = await createEnrolledE2eeFixtureAccount();
        const outsider = await createEnrolledE2eeFixtureAccount();

        const team = await db.team.create({ data: { name: 'External Internal Team' } });
        await inTx(async tx => {
            for (const [accountId, role] of [[owner.id, 'owner'], [teammate.id, 'member']] as const) {
                const admission = await admitTeamMemberInTx(tx, { teamId: team.id, accountId, role, historyAccess: 'all_existing' });
                if (!admission.ok) throw new Error('Team fixture admission failed');
            }
        });

        const entry: TriageEntryRefV1 = {
            source: { pluginId: 'happier.github', localId: 'issues' },
            kindId: 'issue',
            collisionScope: 'github:org/repo',
            entryId: '987',
        };
        const anchor = { kind: 'task' as const, entry };
        const dek = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, dek, 'discussion');
        const ownerEnvelope = ownerKey.encryptedDataKey;
        const createRequest = buildDiscussionMutationRequestBodyV1({
            kind: 'create',
            creationLocalId: crypto.randomUUID(),
            titleContent: { t: 'encrypted', c: 'opaque-title' },
            anchor,
            dataEncryptionKey: ownerEnvelope,
            expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: tagFor('create-tag-1') },
            firstMessage: {
                localId: crypto.randomUUID(),
                content: { t: 'encrypted', c: 'opaque-first-comment' },
                authoredContent: { v: 1, parts: [{ t: 'text', text: 'First internal comment' }] },
                mentionedAccountIds: [],
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: tagFor('msg-tag-1') },
            },
        });

        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: createRequest });
        expect(created).toMatchObject({
            ok: true,
            value: {
                discussion: {
                    ownerAccountId: owner.id,
                    encryptionMode: 'e2ee',
                    capabilities: { manageAccess: true, leave: false },
                },
            },
        });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(isExternalTaskDiscussionId(discussionId)).toBe(true);
        const otherAnchor = { ...anchor, entry: { ...entry, entryId: '988' } };
        expect(await createDiscussion({ actorAccountId: owner.id, authentication,
            request: { ...createRequest, anchor: otherAnchor } })).toEqual({ ok: false, error: 'discussion_idempotency_conflict' });
        expect(await listDiscussions({ anchorTask: otherAnchor.entry, actorAccountId: owner.id, authentication })).toEqual({
            ok: true, value: { discussions: [], nextCursor: null },
        });

        // Before sharing, neither teammate nor outsider sees the thread.
        expect(await listDiscussions({ anchorTask: entry, actorAccountId: teammate.id, authentication })).toEqual({
            ok: true, value: { discussions: [], nextCursor: null },
        });
        expect(await listDiscussions({ anchorTask: entry, actorAccountId: outsider.id, authentication })).toEqual({
            ok: true, value: { discussions: [], nextCursor: null },
        });

        // Owner shares the external Internal thread with the Team via canonical DiscussionGrant.
        const granted = await setDiscussionGrant({
            discussionId,
            actorAccountId: owner.id,
            authentication,
            request: { accessLevel: 'edit', principal: { kind: 'team', teamId: team.id } },
        });
        expect(granted).toMatchObject({ ok: true, value: { changed: true } });

        // Owner delivers the E2EE Discussion DEK via canonical DiscussionKeyEnvelope.
        const census = await readDiscussionRecipientCensus({ discussionId, actorAccountId: owner.id, authentication });
        expect(census).toMatchObject({ ok: true });
        if (!census.ok) throw new Error(census.error);
        const teammateKey = await sealEnrolledRecipientKey(teammate.id, dek, 'discussion');
        const committed = await commitDiscussionRecipientKeyEnvelopes({
            discussionId,
            actorAccountId: owner.id,
            authentication,
            request: {
                expectedDataEncryptionKey: census.value.dataEncryptionKey!,
                recipientKeyEnvelopes: [teammateKey],
            },
        });
        expect(committed).toMatchObject({ ok: true });

        // Teammate discovers the thread via listDiscussions({ anchorTask }), receives the DEK, reads, and replies.
        const teammateList = await listDiscussions({ anchorTask: entry, actorAccountId: teammate.id, authentication });
        expect(teammateList).toMatchObject({
            ok: true,
            value: {
                discussions: [{
                    id: discussionId,
                    ownerAccountId: owner.id,
                    keyReadiness: true,
                    dataEncryptionKey: teammateKey.encryptedDataKey,
                    capabilities: { postMessages: true, manageAccess: false, leave: true },
                }],
                nextCursor: null,
            },
        });

        const teammateRead = await readDiscussionMessages({ discussionId, actorAccountId: teammate.id, authentication });
        expect(teammateRead).toMatchObject({ ok: true, value: { messages: [{ seq: 1 }] } });

        const reply = await postDiscussionMessage({
            discussionId,
            actorAccountId: teammate.id,
            authentication,
            request: {
                localId: crypto.randomUUID(),
                content: { t: 'encrypted', c: 'opaque-teammate-reply' },
                mentionedAccountIds: [],
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: tagFor('reply-tag-1') },
            },
        });
        expect(reply).toMatchObject({ ok: true, value: { messageSeq: 2 } });

        // Teammate attempting to create a duplicate thread on the same external ref gets discussion_task_thread_exists.
        const duplicateKey = await sealEnrolledRecipientKey(teammate.id, tweetnacl.randomBytes(32), 'discussion');
        const duplicateCreate = await createDiscussion({
            actorAccountId: teammate.id,
            authentication,
            request: buildDiscussionMutationRequestBodyV1({
                kind: 'create',
                creationLocalId: crypto.randomUUID(),
                titleContent: { t: 'encrypted', c: 'dup-title' },
                anchor,
                dataEncryptionKey: duplicateKey.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: duplicateKey.recipientContentPublicKeyFingerprint,
                creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: tagFor('dup-create-tag') },
                firstMessage: {
                    localId: crypto.randomUUID(),
                    content: { t: 'encrypted', c: 'dup-msg' },
                    authoredContent: { v: 1, parts: [{ t: 'text', text: 'Duplicate comment' }] },
                    mentionedAccountIds: [],
                    requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: tagFor('dup-msg-tag') },
                },
            }),
        });
        expect(duplicateCreate).toEqual({ ok: false, error: 'discussion_task_thread_exists' });

        // Ungranted outsider still sees empty list and cannot read the Team's thread.
        expect(await listDiscussions({ anchorTask: entry, actorAccountId: outsider.id, authentication })).toEqual({
            ok: true, value: { discussions: [], nextCursor: null },
        });
        expect(await getDiscussion({ discussionId, actorAccountId: outsider.id, authentication })).toEqual({
            ok: false, error: 'discussion_not_found',
        });

        // Signed discussionTask anchor proof admits owner & teammate on the exact ref, never outsider or wrong ref.
        expect(await inTx(tx => readAdmittedTaskDiscussionIdForAnchorInTx(tx, {
            actorAccountId: owner.id, authentication, ref: entry, requestedDiscussionId: discussionId,
        }))).toBe(discussionId);
        expect(await inTx(tx => readAdmittedTaskDiscussionIdForAnchorInTx(tx, {
            actorAccountId: teammate.id, authentication, ref: entry, requestedDiscussionId: discussionId,
        }))).toBe(discussionId);
        expect(await inTx(tx => readAdmittedTaskDiscussionIdForAnchorInTx(tx, {
            actorAccountId: outsider.id, authentication, ref: entry, requestedDiscussionId: discussionId,
        }))).toBeNull();
        expect(await inTx(tx => readAdmittedTaskDiscussionIdForAnchorInTx(tx, {
            actorAccountId: teammate.id, authentication, ref: { ...entry, entryId: 'different-issue' }, requestedDiscussionId: discussionId,
        }))).toBeNull();
    });
});
