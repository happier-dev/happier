import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { buildDiscussionMutationRequestBodyV1, DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1, DiscussionPostResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionDetailsResultV1Schema, DiscussionPostResultV1Schema, DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { prepareAttachmentPayloads } from '../../../../../../ui/sources/sync/domains/attachments/prepareAttachmentPayloads';
import { prepareDiscussionAttachmentUpload, requestDiscussionAttachmentUpload } from '../../../../../../ui/sources/sync/api/discussions/discussionAttachmentTransport';
import { createDiscussionActionAdapter, readDiscussionExactMessages } from '../../../../../../ui/sources/sync/api/discussions/discussionActions';
import { publishMountedDiscussionChanges } from '../../../../../../ui/sources/sync/domains/discussions/discussionChangeWatch';
import { createDiscussionRepository } from '../../../../../../ui/sources/sync/ops/discussions/discussionRepository';
import { client } from '../../../../../../ui/sources/sync/ops/discussions/discussionRepository.testkit';
import { createAttachmentApp } from './discussionAttachments.testkit';
import { createActionExecutor, normalizeActionsSettingsV1, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { DiscussionRemoveParticipantResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { bindDiscussionParticipantSessionInTx } from '@/app/discussions/accessService';
import { registerSessionArchiveRoutes } from '@/app/api/routes/session/registerSessionArchiveRoutes';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { inTx } from '@/storage/inTx';
import { useDiscussionParticipantManagement } from '../../../../../../ui/sources/components/discussions/useDiscussionParticipantManagement';
import { act, renderHook } from '../../../../../../ui/sources/dev/testkit/hooks/renderHook';
import { createDeferred } from '../../../../../../ui/sources/dev/testkit/hooks/createDeferred';
import type { ServerAccountScopeLifetime } from '../../../../../../ui/sources/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// The existing UI→server lane owns native/Expo boundaries; transfer and storage stay real.
describe('UI-prepared Discussion attachment transport (SQLite composition)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-discussion-ui-files-', initAuth: false, initEncrypt: true, initFiles: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('archives the removed reviewer after the Discussion route retires during removal', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        registerSessionArchiveRoutes(app);
        const participantRemovedAtHome = createDeferred<void>();
        const removalResponseReleased = createDeferred<void>();
        let removal: Promise<unknown> | undefined;
        try {
            const created = await app.inject({ method: 'POST', url: '/v1/discussions', payload: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
                firstMessage: { localId: randomUUID(), mentionedAccountIds: [],
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Ready?' }] } } },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const discussionId: string = created.json().discussion.id;
            const rosterUrl = `/v1/discussions/${discussionId}/participants`;
            const participant = { kind: 'model', participantSlotId: randomUUID() } as const;
            const launch = { executionTarget: { serverId: 'test-home', machineId: 'reviewer-machine' },
                directory: { kind: 'path' as const, path: '/tmp' },
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
            const invitation = await app.inject({ method: 'POST', url: `${rosterUrl}/invite`, payload: { participant: { ...participant, launch } } });
            expect(invitation.statusCode, invitation.body).toBe(200);
            const session = await db.session.create({ data: { accountId: owner.id, encryptionMode: 'plain', tag: randomUUID(),
                metadata: JSON.stringify({ t: 'plain', v: {} }), active: true, originKind: 'discussion',
                originDiscussionId: discussionId, originDiscussionParticipantSlotId: participant.participantSlotId } });
            expect(await inTx(tx => bindDiscussionParticipantSessionInTx(tx, {
                accountId: owner.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
                discussionParticipant: { discussionId, participantSlotId: participant.participantSlotId }, launch,
            }))).toMatchObject({ ok: true, value: { sessionId: session.id } });
            const scope = { serverId: 'test-home', accountId: owner.id };
            const request: Parameters<typeof createDiscussionActionAdapter>[0]['request'] = async (url, init) => {
                const response = await app.inject({ method: init?.method === 'DELETE' ? 'DELETE' : 'GET', url,
                    headers: Object.fromEntries(new Headers(init?.headers)), ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                if (init?.method === 'DELETE') {
                    // The Home committed before navigation disconnected the HTTP reader.
                    participantRemovedAtHome.resolve();
                    await removalResponseReleased.promise;
                    init.signal?.throwIfAborted();
                }
                return new Response(response.body, { status: response.statusCode });
            };
            const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                'session.stop': ['ui'], 'session.archive': ['ui'],
            } });
            const executor = createActionExecutor({
                discussionAction: createDiscussionActionAdapter({ scope, availability: 'available', accountMode: 'plain', encryption: null, request }),
                sessionStop: async ({ sessionId, signal }) => {
                    await db.session.update({ where: { id: sessionId }, data: { active: false } });
                    return { sessionId, stopped: !signal?.aborted };
                },
                sessionArchiveSet: async ({ sessionId }) => {
                    const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/archive`, payload: {} });
                    expect(response.statusCode, response.body).toBe(200);
                    return { sessionId, archivedAt: response.json().archivedAt };
                },
            } as ActionExecutorDeps);
            const repository = createDiscussionRepository({ scope, address: scope, client: client({
                removeParticipant: async (input, signal) => {
                    const result = await executor.execute('discussion.participant.remove', input, {
                        surface: 'ui', authority: 'present_user', serverId: scope.serverId, actionsSettings, signal,
                    });
                    return result.ok ? { kind: 'succeeded', value: DiscussionRemoveParticipantResultV1Schema.parse(result.result) }
                        : { kind: 'failed', errorCode: result.errorCode };
                },
            }) });
            // Route lifetime ends with its view. The signed-in Account stays current.
            let routeCurrent = true;
            const onRouteRetire = new Set<() => void>();
            const accountLifetime: ServerAccountScopeLifetime = {
                scope,
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                isCurrent: () => routeCurrent,
                onRetire(cancel) {
                    onRouteRetire.add(cancel);
                    return { dispose() { onRouteRetire.delete(cancel); } };
                },
            };
            const hook = await renderHook(() => useDiscussionParticipantManagement({
                accountLifetime, discussionId, repository, enabled: true, summary: null,
            }));
            const pending = hook.getCurrent().remove(participant);
            removal = pending;
            await act(async () => {
                await Promise.race([participantRemovedAtHome.promise, pending.then(outcome => {
                    throw new Error(`Removal returned before reaching the Home: ${JSON.stringify(outcome)}`);
                })]);
            });
            expect((await app.inject({ url: rosterUrl })).json().participants).toEqual([]);
            routeCurrent = false;
            for (const retire of onRouteRetire) retire();
            await hook.unmount();
            removalResponseReleased.resolve();
            await pending;
            await expect(db.session.findUniqueOrThrow({ where: { id: session.id }, select: { active: true, archivedAt: true } }))
                .resolves.toEqual({ active: false, archivedAt: expect.any(Date) });
        } finally {
            removalResponseReleased.resolve();
            await removal;
            await app.close();
            restoreEnvironment();
        }
    });

    it('streams two UI files and replays an older attachment removal to an open participant', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        const participant = createAttachmentApp(() => reader.id);
        changesRoutes(participant.app);
        try {
            const created = await app.inject({ method: 'POST', url: '/v1/discussions', payload: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Two selected files' } },
                participants: [{ kind: 'account', accountId: reader.id }], firstMessage: {
                    localId: randomUUID(), mentionedAccountIds: [],
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Existing Discussion' }] } },
                },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const discussionId: string = created.json().discussion.id;
            const responder = await db.session.create({ data: { accountId: owner.id, encryptionMode: 'plain',
                tag: randomUUID(), metadata: JSON.stringify({ t: 'plain', v: {} }) } });
            const responderRef = { kind: 'session', sessionId: responder.id };
            const invite = await app.inject({ method: 'POST', url: `/v1/discussions/${discussionId}/participants/invite`,
                payload: { participant: responderRef } });
            expect(invite.statusCode, invite.body).toBe(200);
            const configured = await app.inject({ method: 'PUT', url: `/v1/discussions/${discussionId}/settings`,
                headers: { accept: DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1 }, payload: { settings: { defaultResponder: responderRef } } });
            expect(configured.statusCode, configured.body).toBe(200);
            await db.session.update({ where: { id: responder.id }, data: { archivedAt: new Date() } });
            const prepareFiles = async () => {
                // Match the live regression's uneven file lengths; bytes remain opaque to the server.
                const leaves = [
                    { blobId: randomUUID(), name: 'attachment-garden.png', mime: 'image/png', bytes: Uint8Array.from({ length: 8600 }, (_, index) => index % 251) },
                    { blobId: randomUUID(), name: 'attachment-note.txt', mime: 'text/plain', bytes: new TextEncoder().encode('n'.repeat(191)) },
                ];
                const prepared = await prepareAttachmentPayloads({ maxFileBytes: 8600, drafts: leaves.map(leaf => ({
                    id: leaf.blobId, source: { kind: 'web' as const, file: new File([leaf.bytes], leaf.name, { type: leaf.mime }) },
                })) });
                const authoredContent = DiscussionMessageContentV1Schema.parse({ v: 1, parts: [
                    { t: 'text', text: 'Two selected files' }, ...prepared.attachments.map(attachment => ({ t: 'attachment', attachment })),
                ] });
                const body = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(),
                    authoredContent, mentionedAccountIds: [], mentionedSessionIds: [], content: { t: 'plain', v: authoredContent } });
                const request: Parameters<typeof createDiscussionActionAdapter>[0]['request'] = async (path, init) => {
                    const response = await app.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: path,
                        headers: Object.fromEntries(new Headers(init?.headers).entries()),
                        ...(init?.body instanceof Blob ? { payload: Buffer.from(await init.body.arrayBuffer()) } : {}) });
                    return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
                };
                const currentPost = () => createDiscussionActionAdapter({ scope: { serverId: 'test-home', accountId: owner.id },
                    availability: 'available', accountMode: 'plain', encryption: null, request, attachmentSources: prepared.sources,
                })({ actionId: 'discussion.post', input: { discussionId, localId: randomUUID(), content: authoredContent },
                    context: { surface: 'ui', serverId: 'test-home' } });
                const postFiles = async () => {
                    const { metadata, segments } = prepareDiscussionAttachmentUpload({ operation: 'post', body, discussionId,
                        references: prepared.sources.map(source => source.reference), sources: prepared.sources,
                        mode: 'plain', encryption: null, assertCurrent: () => {} });
                    return requestDiscussionAttachmentUpload({ request: async (path, init) => {
                        if (!(init?.body instanceof Blob)) throw new Error('Expected the real web upload body');
                        const response = await app.inject({ method: 'POST', url: path,
                            headers: Object.fromEntries(new Headers(init.headers).entries()),
                            payload: Buffer.from(await init.body.arrayBuffer()) });
                        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
                    } }, metadata, segments);
                };
                return { leaves, postFiles, currentPost };
            };
            const natural = await prepareFiles();
            const assertReadback = async (messageId: string, leaves: typeof natural.leaves) => {
                expect(await db.discussionAttachment.count({ where: { messageId } })).toBe(2);
                for (const leaf of leaves) {
                    const read = await app.inject({ method: 'GET',
                        url: `/v1/discussions/${discussionId}/messages/${messageId}/attachments/${leaf.blobId}` });
                    expect(read.statusCode, read.body).toBe(200);
                    expect(decodeBase64(read.json().content.v)).toEqual(leaf.bytes);
                }
                expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
            };
            const naturalPost = DiscussionPostResponseV1Schema.parse(await natural.postFiles());
            expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
            await assertReadback(naturalPost.message.id, natural.leaves);

            const other = await prepareFiles();
            const otherPost = DiscussionPostResultV1Schema.parse(await other.currentPost());
            expect(otherPost.defaultResponderUnavailable).toBe(true);
            const later = await app.inject({ method: 'POST', url: `/v1/discussions/${discussionId}/messages`, payload: {
                localId: randomUUID(), mentionedAccountIds: [],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Newer message' }] } },
            } });
            expect(later.statusCode, later.body).toBe(200);
            const scope = { serverId: 'test-home', accountId: reader.id };
            const reads: string[] = [];
            const adapter: Parameters<typeof createDiscussionActionAdapter>[0] = { scope, availability: 'available', accountMode: 'plain',
                encryption: null, request: async (url, init) => {
                    const messages = typeof init?.body === 'string' ? JSON.parse(init.body).messages as { messageId: string }[] : [];
                    reads.push([url, ...messages.map(row => row.messageId)].join(' '));
                    const response = await participant.app.inject({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()),
                        ...(typeof init?.body === 'string' ? { method: 'POST' as const, payload: init.body } : {}) });
                    return new Response(response.body, { status: response.statusCode });
                },
            };
            const execute = createDiscussionActionAdapter(adapter);
            const context = { surface: 'ui' as const, serverId: scope.serverId };
            const repository = createDiscussionRepository({ scope, address: scope, client: client({
                get: async id => ({ kind: 'succeeded', value: DiscussionDetailsResultV1Schema.parse(
                    await execute({ actionId: 'discussion.get', input: { discussionId: id }, context })) }),
                read: async (id, input = {}) => ({ kind: 'succeeded', value: DiscussionReadResultV1Schema.parse(
                    await execute({ actionId: 'discussion.read', input: { discussionId: id, ...input }, context })) }),
                exactMessages: (messages, signal, representation) => readDiscussionExactMessages(adapter, messages, signal, representation),
            }) });
            const unmount = repository.mount({ discussionId });
            try {
                await repository.refreshDiscussion(discussionId);
                const thread = () => repository.getSnapshot().threads[discussionId]!;
                const attachmentMessage = (id: string) => thread().messages.find(row => row.id === id);
                expect(thread().messages.map(row => row.seq)).toEqual([1, 2, 3, 4]);
                expect(attachmentMessage(naturalPost.message.id)?.removedAttachments).toBeUndefined();
                const cursor = await participant.app.inject({ url: '/v2/cursor' });
                expect(cursor.statusCode, cursor.body).toBe(200);
                const after = cursor.json().cursor as number;
                const attachmentBase = `/v1/discussions/${discussionId}/messages`;
                const blobId = natural.leaves[0]!.blobId;
                const remove = async (messageId: string, id: string) => {
                    const result = await app.inject({ method: 'DELETE', url: `${attachmentBase}/${messageId}/attachments/${id}` });
                    expect(result.statusCode, result.body).toBe(200);
                };
                const applyChanges = async (afterCursor: number) => {
                    const feed = await participant.app.inject({ url: `/v2/changes?after=${afterCursor}` });
                    expect(feed.statusCode, feed.body).toBe(200);
                    const page = ChangesResponseSchema.parse(feed.json());
                    expect(page.changes).toEqual([expect.objectContaining({ kind: 'discussion', entityId: discussionId })]);
                    publishMountedDiscussionChanges({ ...scope, afterCursor, changes: page.changes });
                    return page.nextCursor;
                };
                reads.length = 0;
                await remove(naturalPost.message.id, blobId);
                const next = await applyChanges(after);
                await vi.waitFor(() => expect(attachmentMessage(naturalPost.message.id)?.removedAttachments)
                    .toEqual([{ blobId, removedByAccountId: owner.id }]));
                expect(reads).toEqual([`/v1/discussions/messages/read ${naturalPost.message.id}`]);

                // The Account feed coalesces both writes. Replaying the page must catch both old rows.
                const secondBlobId = natural.leaves[1]!.blobId;
                const otherBlobId = other.leaves[0]!.blobId;
                reads.length = 0;
                await remove(naturalPost.message.id, secondBlobId);
                await remove(otherPost.message.id, otherBlobId);
                await applyChanges(next);
                await vi.waitFor(() => {
                    expect(attachmentMessage(naturalPost.message.id)?.removedAttachments?.map(row => row.blobId))
                        .toEqual(expect.arrayContaining([blobId, secondBlobId]));
                    expect(attachmentMessage(otherPost.message.id)?.removedAttachments)
                        .toEqual([{ blobId: otherBlobId, removedByAccountId: owner.id }]);
                });
                // One read opens every changed message.
                expect(reads).toEqual([`/v1/discussions/messages/read ${naturalPost.message.id} ${otherPost.message.id}`]);
                expect(thread().messages.map(row => row.seq)).toEqual([1, 2, 3, 4]);
            } finally { unmount(); repository.clear(); }
        } finally {
            await participant.app.close();
            participant.restoreEnvironment();
            await app.close();
            restoreEnvironment();
        }
    });
});
