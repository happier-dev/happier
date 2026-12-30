import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TaskResourceDeleteResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { buildDiscussionMutationRequestBodyV1, DISCUSSION_HTTP_PATHS_V1, DiscussionCreateResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { bindTaskResourcePathV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { DISCUSSION_UPLOAD_CONTENT_TYPE_V1 } from '@happier-dev/transfers';

import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { taskRoutes } from '@/app/api/routes/todos/taskRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import * as blobFiles from '@/storage/blob/files';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import * as serverLogging from '@/utils/logging/log';

describe('Deleting a Task with Discussion attachments', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-discussion-delete-', initAuth: true, initEncrypt: true, initFiles: true,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('retains a failed Task attachment deletion for Account erasure', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const taskId = crypto.randomUUID();
        await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Task with files' } })) } });
        const bytes = Buffer.from('Task attachment');
        const [failedBlobId, healthyBlobId] = [crypto.randomUUID(), crypto.randomUUID()];
        const attachments = [failedBlobId, healthyBlobId].map(blobId => ({
            blobId, t: 'plain' as const, storedSizeBytes: bytes.length,
        }));
        const parts = attachments.map(({ blobId }) => ({
            t: 'attachment' as const,
            attachment: { kind: 'file' as const, id: blobId, name: 'task.txt', file: {
                blobId, mime: 'text/plain', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
            } },
        }));
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const headers = { authorization: `Bearer ${token}` };
        await withAuthenticatedTestApp(app => { taskRoutes(app); registerDiscussionRoutes(app); }, async app => {
            const content = { v: 1 as const, parts };
            const anchorOf = (id: string) => ({ kind: 'task' as const,
                entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, owner.id) } });
            const request = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Task with files' } },
                anchor: anchorOf(taskId),
                firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                    mentionedAccountIds: [] },
            });
            const posted = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.upload,
                headers: { ...headers, 'content-type': DISCUSSION_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.concat([Buffer.from(JSON.stringify({ operation: 'create', input: request, attachments }) + '\n'), bytes, bytes]),
            });
            expect(posted.statusCode, posted.body).toBe(200);
            const { firstMessage } = DiscussionCreateResponseV1Schema.parse(posted.json());
            const [failed, healthy] = await Promise.all([
                db.discussionAttachment.findUniqueOrThrow({ where: { blobId: failedBlobId }, select: { storageKey: true } }),
                db.discussionAttachment.findUniqueOrThrow({ where: { blobId: healthyBlobId }, select: { storageKey: true } }),
            ]);
            const paths = [failed.storageKey, healthy.storageKey];
            const readCustody = () => db.uploadedFile.findMany({ where: { path: { in: paths } },
                select: { accountId: true, path: true } });
            expect(await readCustody()).toEqual([]);
            await expect(blobFiles.readPrivateFile(failed.storageKey)).resolves.toBeDefined();
            await expect(blobFiles.readPrivateFile(healthy.storageKey)).resolves.toBeDefined();
            const deleteFile = blobFiles.deletePrivateFile;
            const remove = vi.spyOn(blobFiles, 'deletePrivateFile').mockImplementation(async path => {
                if (path === failed.storageKey) throw new Error('Private storage temporarily unavailable');
                await deleteFile(path);
            });
            const diagnostic = vi.spyOn(serverLogging, 'log');
            try {
                const deleted = await app.inject({ method: 'DELETE', headers,
                    url: `${bindTaskResourcePathV1({ ownerAccountId: owner.id, taskId })}/delete`,
                    payload: { expectedVersion: 0, changes: [] } });
                expect(deleted.statusCode, deleted.body).toBe(200);
                expect(TaskResourceDeleteResponseV1Schema.parse(deleted.json())).toEqual({ deleted: true });
                expect(await db.discussionAttachment.count({ where: { messageId: firstMessage.id } })).toBe(0);
                expect(await readCustody()).toContainEqual({ accountId: owner.id, path: failed.storageKey });
                await vi.waitFor(async () => {
                    expect(await readCustody()).toEqual([{ accountId: owner.id, path: failed.storageKey }]);
                    expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ module: 'api', level: 'warn' }), expect.any(String));
                });
                await expect(blobFiles.readPrivateFile(healthy.storageKey)).rejects.toThrow();
                await expect(blobFiles.readPrivateFile(failed.storageKey)).resolves.toBeDefined();

                // The file kept back must not stand in the way of the owner's next upload.
                const nextTaskId = crypto.randomUUID();
                await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${nextTaskId}`,
                    value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: nextTaskId, title: 'Next Task' } })) } });
                const nextBlobId = crypto.randomUUID();
                const nextContent = { v: 1 as const, parts: [{ ...parts[0]!, attachment: { ...parts[0]!.attachment, id: nextBlobId,
                    file: { ...parts[0]!.attachment.file, blobId: nextBlobId } } }] };
                const nextRequest = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                    titleContent: { t: 'plain', v: { v: 1, title: 'Next Task' } }, anchor: anchorOf(nextTaskId),
                    firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: nextContent }, authoredContent: nextContent,
                        mentionedAccountIds: [] },
                });
                const next = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.upload,
                    headers: { ...headers, 'content-type': DISCUSSION_UPLOAD_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([Buffer.from(JSON.stringify({ operation: 'create', input: nextRequest,
                        attachments: [{ blobId: nextBlobId, t: 'plain', storedSizeBytes: bytes.length }] }) + '\n'), bytes]),
                });
                expect(next.statusCode, next.body).toBe(200);
                expect(await readCustody()).toEqual([{ accountId: owner.id, path: failed.storageKey }]);
                const kept = await db.discussionAttachment.findUniqueOrThrow({ where: { blobId: nextBlobId }, select: { storageKey: true } });

                remove.mockReset().mockImplementation(deleteFile);
                expect(await deleteAccountForErasure({ accountId: owner.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                expect(remove.mock.calls.map(([path]) => path).sort()).toEqual([failed.storageKey, kept.storageKey].sort());
                await expect(blobFiles.readPrivateFile(failed.storageKey)).rejects.toThrow();
            } finally {
                remove.mockRestore();
                diagnostic.mockRestore();
            }
        }, { authentication: 'real' });
    });
});
