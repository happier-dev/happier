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

import { executeSessionSectionActionV1 } from '@happier-dev/protocol/actions/sessionFolders';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { compareSessionSectionOrderV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { openSessionOrganizationDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/organization/content';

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

    it('preserves both prior folders through a bulk move admitted on Plain Home', async () => {
        const { executeAdmittedSessionSectionAction } = await import('@/app/api/routes/actions/executeAdmittedSessionSectionAction');
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessionIds = Array.from({ length: SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS + 1 }, () => randomUUID());
        await db.session.createMany({ data: sessionIds.map(id => ({
            id, accountId: account.id, tag: id, metadata: '{}', encryptionMode: 'plain',
        })) });
        const first = sessionIds[0]!;
        const last = sessionIds.at(-1)!;
        const headers = { 'x-test-user-id': account.id };
        const admissionBoundary = '/test/admitted-folder-move';
        await withAuthenticatedTestApp(app => {
            registerSessionOrganizationRoutes(app);
            app.post(admissionBoundary, { preHandler: app.authenticate }, request => executeAdmittedSessionSectionAction({
                request, actionId: 'session.folder.set', input: request.body, signal: new AbortController().signal,
                archiveSession: () => { throw new Error('A folder move cannot archive a Session'); },
            }));
        }, async app => {
            const createFolder = async (name: string) => {
                const response = await app.inject({ method: 'POST', url: '/v2/session-organization/folders', headers,
                    payload: { folderKey: name, parentFolderId: null, parentFolderKey: null, sortKey: null,
                        display: { t: 'plain', v: { name } } } });
                expect(response.statusCode, response.body).toBe(200);
                return CreateOrUpdateSessionOrganizationFolderResponseSchema.parse(response.json()).folder.folderId;
            };
            const firstFolder = await createFolder('First');
            const lastFolder = await createFolder('Last');
            const destination = await createFolder('Destination');
            for (const [sessionId, folderId] of [[first, firstFolder], [last, lastFolder]]) {
                const assigned = await app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers,
                    payload: { sessionIds: [sessionId], op: { kind: 'folder', request: { folderId } } } });
                expect(SessionOrganizationBatchResponseV1Schema.parse(assigned.json()).results[0]?.ok).toBe(true);
            }
            const { result, writeTransactions } = await captureSqliteTransactionModes('SessionFolderAssignment', () =>
                app.inject({ method: 'POST', url: admissionBoundary, headers, payload: { sessionIds, folderId: destination } }));
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toEqual({ ok: true, result: { results: sessionIds.map(sessionId => ({
                sessionId, ok: true, folderId: destination,
                previousFolderId: sessionId === first ? firstFolder : sessionId === last ? lastFolder : null,
            })) } });
            expect(writeTransactions).toBe(1);
            expect(await db.sessionFolderAssignment.count({ where: { accountId: account.id, folderId: destination } }))
                .toBe(sessionIds.length);
        });
    });

    it('imports predecessor padded keys as fractional keys while preserving Folder order', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const headers = { 'x-test-user-id': account.id };
        // Captured from buildLegacySessionOrganizationImportPlan with predecessor settings.
        const legacyFolders = [
            {
                folderId: 'import-last', folderKey: 'import-last', sortKey: '00000003',
                parentFolderId: null, parentFolderKey: null,
                display: { t: 'plain', v: {
                    name: 'import-last',
                    workspace: {t: 'workspaceScope', serverId: 'fixture-home', machineId: 'fixture-machine', rootPath: '/repo'},
                } },
            },
            {
                folderId: 'import-first', folderKey: 'import-first', sortKey: '00000001',
                parentFolderId: null, parentFolderKey: null,
                display: { t: 'plain', v: {
                    name: 'import-first',
                    workspace: {t: 'workspaceScope', serverId: 'fixture-home', machineId: 'fixture-machine', rootPath: '/repo'},
                } },
            },
            {
                folderId: 'import-middle', folderKey: 'import-middle', sortKey: '00000002',
                parentFolderId: null, parentFolderKey: null,
                display: { t: 'plain', v: {
                    name: 'import-middle',
                    workspace: {t: 'workspaceScope', serverId: 'fixture-home', machineId: 'fixture-machine', rootPath: '/repo'},
                } },
            },
        ];
        await withAuthenticatedTestApp(registerSessionOrganizationRoutes, async app => {
            const imported = await app.inject({ method: 'POST', url: '/v2/session-organization/import', headers,
                payload: { folders: legacyFolders } });
            expect(imported.statusCode, imported.body).toBe(200);
            const stored = await app.inject({ method: 'GET', url: '/v2/session-organization', headers });
            const { snapshot } = SessionOrganizationSnapshotResponseSchema.parse(stored.json());
            const sorted = snapshot.folders.map(row => ({ sectionId: row.folderId, sortKey: row.sortKey }))
                .sort((left, right) => compareSessionSectionOrderV1(left, right));
            expect(sorted.map(row => row.sectionId)).toEqual(['import-first', 'import-middle', 'import-last']);
            expect(snapshot.folders.map(row => row.display)).toEqual(expect.arrayContaining(legacyFolders.map(row => row.display)));
            expect(sorted.map(row => row.sortKey)).toEqual(['a0', 'a1', 'a2']);
        });
    });

    it('reorders retained padded keys in one transaction and leaves no partial repair on refusal', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const headers = { 'x-test-user-id': account.id };
        const folderPath = '/v2/session-organization/folders';
        await withAuthenticatedTestApp(registerSessionOrganizationRoutes, async app => {
            const ids = ['first', 'second', 'third'] as const;
            for (const [index, id] of ids.entries()) {
                const created = await app.inject({ method: 'POST', url: folderPath, headers, payload: {
                    folderId: id, folderKey: id, sortKey: String(index + 1).padStart(8, '0'),
                    parentFolderId: null, parentFolderKey: null, display: { t: 'plain', v: { name: id } },
                } });
                expect(created.statusCode, created.body).toBe(200);
            }
            const readFolders = async () => {
                const response = await app.inject({ method: 'GET', url: '/v2/session-organization', headers });
                return SessionOrganizationSnapshotResponseSchema.parse(response.json()).snapshot.folders;
            };
            const original = await readFolders();
            const run = (withRefusal: boolean) => executeSessionSectionActionV1('session.folders.reorder', {
                folderId: 'third', beforeFolderId: 'first',
            }, {
                assertCurrent() {}, allocateFolderId() { throw new Error('unexpected allocation'); },
                readSnapshot: async () => ({ folders: (await readFolders()).map(folder => ({
                    ...folder, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: folder.display }),
                })), folderAssignments: [] }),
                upsertFolder: async request => {
                    // Simulate a known invalid primary operand at the real Home boundary.
                    const payload = withRefusal && request.folderId === 'third'
                        ? { ...request, parentFolderId: 'missing', parentFolderKey: 'missing' } : request;
                    const response = await app.inject({ method: 'POST', url: folderPath, headers, payload });
                    if (response.statusCode === 400) {
                        return { ok: false, errorCode: 'invalid-parent-folder', error: 'invalid-parent-folder' };
                    }
                    expect(response.statusCode, response.body).toBe(200);
                    const { folder } = CreateOrUpdateSessionOrganizationFolderResponseSchema.parse(response.json());
                    return { ...folder, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: folder.display }) };
                },
                deleteFolder() { throw new Error('unexpected delete'); },
                setAssignments() { throw new Error('unexpected assignment'); },
            });
            expect(await run(true)).toMatchObject({ ok: false, errorCode: 'invalid-parent-folder' });
            expect.soft(await readFolders(), 'no repair survives the refused last write').toEqual(original);
            const { result, writeTransactions } = await captureSqliteTransactionModes('SessionOrganizationFolder', () => run(false));
            expect(result).toMatchObject({ folderId: 'third', sortKey: expect.any(String) });
            expect(writeTransactions).toBe(1);
            const reordered = await readFolders();
            expect(reordered.map(row => ({ sectionId: row.folderId, sortKey: row.sortKey }))
                .sort((left, right) => compareSessionSectionOrderV1(left, right)).map(row => row.sectionId))
                .toEqual(['third', 'first', 'second']);
            expect(reordered.map(row => [row.folderId, row.display]).sort())
                .toEqual(original.map(row => [row.folderId, row.display]).sort());
        });
    });

    it('reparents a nonempty folder using one checkpoint and one cursor allocation', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'filed', metadata: '{}', encryptionMode: 'plain' } });
        const headers = { 'x-test-user-id': account.id };
        const folderPath = '/v2/session-organization/folders';

        await withAuthenticatedTestApp(registerSessionOrganizationRoutes, async app => {
            const createFolder = async (name: string, parent: SessionOrganizationFolder | null) => {
                const result = await app.inject({ method: 'POST', url: folderPath, headers, payload: {
                    folderKey: name, sortKey: null, parentFolderId: parent?.folderId ?? null, parentFolderKey: parent?.folderKey ?? null,
                    display: { t: 'plain', v: { name } },
                } });
                expect(result.statusCode, result.body).toBe(200);
                return CreateOrUpdateSessionOrganizationFolderResponseSchema.parse(result.json()).folder;
            };
            const root = await createFolder('Release', null);
            const folder = await createFolder('Hotfixes', root);
            const child = await createFolder('Follow-ups', folder);
            const placement = await app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers, payload: {
                sessionIds: [session.id], op: { kind: 'folder', request: { folderId: folder.folderId } },
            } });
            expect(SessionOrganizationBatchResponseV1Schema.parse(placement.json()).results[0]?.ok).toBe(true);

            let checkpoints = 0;
            let allocations = 0;
            const stop = observeSqliteRequests({ before: ({ model, action, args, rawSql }) => {
                if (model === 'SessionOrganizationCheckpoint' && action.startsWith('upsert')) checkpoints++;
                const allocatesViaModel = model === 'Account' && action.startsWith('update') && args !== null
                    && typeof args === 'object' && Reflect.has(Reflect.get(args, 'data') ?? {}, 'seq');
                const allocatesViaBatch = rawSql !== undefined && /^\s*UPDATE ["`]Account["`] SET ["`]seq["`] = /.test(rawSql);
                if (allocatesViaModel || allocatesViaBatch) allocations++;
            } });
            try {
                const removed = await app.inject({ method: 'DELETE', url: `${folderPath}/${folder.folderId}`, headers,
                    payload: { folderId: folder.folderId, assignmentBehavior: 'moveAssignmentsToParent' } });
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toMatchObject({ deletedFolderIds: [folder.folderId], assignmentTargetFolderId: root.folderId, affectedAssignmentCount: 1 });
            } finally {
                stop();
            }
            const state = await app.inject({ method: 'GET', url: '/v2/session-organization?includeAllFolderAssignments=true', headers });
            const { snapshot } = SessionOrganizationSnapshotResponseSchema.parse(state.json());
            expect(snapshot.folders.find(row => row.folderId === child.folderId)?.parentFolderId).toBe(root.folderId);
            expect(snapshot.folderAssignments).toContainEqual({ sessionId: session.id, folderId: root.folderId });
            expect({ checkpoints, allocations }).toEqual({ checkpoints: 1, allocations: 1 });
            const changes = await db.accountChange.findMany({ where: { accountId: account.id, kind: 'account' } });
            expect(changes.map(change => change.hint)).toEqual(expect.arrayContaining([
                expect.objectContaining({ scope: 'folders', folderIds: [folder.folderId, child.folderId] }),
                expect.objectContaining({ scope: 'folderAssignments', folderIds: [folder.folderId], toFolderId: root.folderId }),
                expect.objectContaining({ scope: 'folderAssignments', folderIds: [folder.folderId, child.folderId], scopeKeys: [root.folderId] }),
            ]));
        });
    });
});
