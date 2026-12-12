import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    CreateOrUpdateSessionOrganizationFolderResponseSchema,
    SessionOrganizationSnapshotResponseSchema,
    type SessionOrganizationFolder,
} from '@happier-dev/protocol';
import {
    SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
    SessionOrganizationBatchResponseV1Schema,
} from '@happier-dev/protocol/sessions/organization/batch';

import { registerSessionOrganizationRoutes } from '@/app/api/routes/session/registerSessionOrganizationRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';

describe('Folders through the SQLite organization route', () => {
    let sqlite: LightSqliteHarness;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-folders-tree-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    });

    afterAll(async () => {
        await sqlite?.close();
    });

    it('creates three levels, files a selection in one write and reloads without writes', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = await Promise.all(['first', 'second'].map(tag => db.session.create({
            data: { accountId: account.id, tag, metadata: '{}', encryptionMode: 'plain' },
        })));
        const headers = { 'x-test-user-id': account.id };
        const folderPath = '/v2/session-organization/folders';

        await withAuthenticatedTestApp(registerSessionOrganizationRoutes, async app => {
            const createFolder = async (name: string, parent: SessionOrganizationFolder | null) => {
                const { result, writeTransactions } = await captureSqliteTransactionModes('SessionOrganizationFolder', () =>
                    app.inject({ method: 'POST', url: folderPath, headers, payload: {
                        folderKey: name,
                        parentFolderId: parent?.folderId ?? null,
                        parentFolderKey: parent?.folderKey ?? null,
                        sortKey: null,
                        display: { t: 'plain', v: { name } },
                    } }));
                expect(result.statusCode, result.body).toBe(200);
                expect(writeTransactions).toBe(1);
                return CreateOrUpdateSessionOrganizationFolderResponseSchema.parse(result.json()).folder;
            };

            const section = await createFolder('Release', null);
            const folder = await createFolder('Current', section);
            const subfolder = await createFolder('Hotfixes', folder);
            const sessionIds = sessions.map(session => session.id);
            const { result: move, writeTransactions: moveWrites } = await captureSqliteTransactionModes('SessionFolderAssignment', () =>
                app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers, payload: {
                    sessionIds, op: { kind: 'folder', request: { folderId: subfolder.folderId } },
                } }));
            expect(move.statusCode, move.body).toBe(200);
            expect(SessionOrganizationBatchResponseV1Schema.parse(move.json()).results)
                .toEqual(sessionIds.map(sessionId => ({ sessionId, ok: true, result: expect.objectContaining({ sessionId, folderId: subfolder.folderId }) })));
            expect(moveWrites).toBe(1);

            const reload = async () => {
                const writes: string[] = [];
                const stop = observeSqliteRequests({ before: ({ action }) => {
                    if (/^(create|update|delete|upsert|executeRaw)/.test(action)) writes.push(action);
                } });
                try {
                    const result = await app.inject({
                        method: 'GET', headers, url: '/v2/session-organization?includeAllFolderAssignments=true',
                    });
                    expect(result.statusCode, result.body).toBe(200);
                    expect(writes).toEqual([]);
                    return SessionOrganizationSnapshotResponseSchema.parse(result.json()).snapshot;
                } finally {
                    stop();
                }
            };
            const filed = await reload();
            expect(new Map(filed.folders.map(row => [row.folderId, row.parentFolderId]))).toEqual(new Map([
                [section.folderId, null], [folder.folderId, section.folderId], [subfolder.folderId, folder.folderId],
            ]));
            expect(filed.folderAssignments).toEqual(expect.arrayContaining(
                sessionIds.map(sessionId => ({ sessionId, folderId: subfolder.folderId })),
            ));
            expect(await reload()).toEqual(filed);
        });
    });
});
