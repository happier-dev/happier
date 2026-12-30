import { randomBytes, randomUUID } from "node:crypto";
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    DeleteSessionOrganizationFolderResponseSchema,
    ReorderSessionOrganizationResponseSchema,
    SessionOrganizationSnapshotResponseSchema,
    SetSessionPinResponseSchema,
    SetSessionTagAssignmentsResponseSchema,
} from "@happier-dev/protocol";
import { deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import {
    buildSessionFolderAssignmentChangeEntityIdV1,
    buildWorkflowFolderAssignmentChangeEntityIdV1,
    SESSION_ORGANIZATION_FOLDERS_CHANGE_ENTITY_ID_V1,
    SessionOrganizationChangeHintSchema,
} from "@happier-dev/protocol/changes";
import { SessionArchiveActionResultV1Schema } from "@happier-dev/protocol/sessions/control/contract";
import type { ImportLegacySessionOrganizationRequest } from "@happier-dev/protocol/sessions/organization/mutations";
import { UpdateContainerSchema } from "@happier-dev/protocol/updates";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerSessionOrganizationRoutes } from "@/app/api/routes/session/registerSessionOrganizationRoutes";
import { registerSessionArchiveRoutes } from "@/app/api/routes/session/registerSessionArchiveRoutes";
import { executeSessionSectionActionV1 } from "@happier-dev/protocol/actions/sessionFolders";
import { getAccountStoredContentV3SocketRoom } from "@/app/api/socketRooms";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prismaClientConstruction";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { observePrismaReads } from "@/testkit/observePrismaReads";
import { captureSqliteTransactionModes, observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import type { Tx } from "@/storage/inTx";

import { setSessionTagAssignments, upsertSessionOrganizationTag } from "./organizationMutations";
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchResponseV1Schema } from "@happier-dev/protocol/sessions/organization/batch";
import { hashSessionOrganizationKey } from "./hashKeys";

const authentication = createPresentUserSessionAccessAuthentication();

/** One entity through the batch route: its HTTP status and its own result (or refusal). */
async function applyOneOrganizationOp(app: ReturnType<typeof createAuthenticatedTestApp>, headers: Record<string, string>,
    entityId: string, op: unknown) {
    const response = await app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers,
        payload: { sessionIds: [entityId], op } });
    const entry = response.statusCode === 200 ? SessionOrganizationBatchResponseV1Schema.parse(response.json()).results[0] : undefined;
    return { statusCode: response.statusCode, entry, json: () => entry?.ok ? entry.result : entry };
}

describe("session organization mutations on SQLite", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-organization-sqlite-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    });

    beforeEach(() => {
        harness.resetEnv();
    });

    afterAll(async () => {
        await harness.close();
    });

    it('preserves historical tag display while refusing new predecessor display after rotation', async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const oldDisplay = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'session_organization_display',
            material: { type: 'dataKey', machineKey: randomBytes(32) }, payload: { label: 'historical' }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) };
        const stamp = new Date();
        const newDisplay = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'session_organization_display',
            material: { type: 'contentRoot', contentRoot: randomBytes(32) }, payload: { label: 'current' }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() }) }) };
        const upsert = (display: typeof oldDisplay) => upsertSessionOrganizationTag({ accountId: account.id,
            request: { tagKey: 'private-tag', sortKey: 'a', display } });
        expect(await upsert(oldDisplay)).toMatchObject({ tag: { display: oldDisplay } });
        await db.account.update({ where: { id: account.id }, data: { accountScopedWriteV2At: stamp } });
        expect(await upsert(oldDisplay)).toEqual({ error: 'invalid-display-envelope' });
        expect(await db.sessionOrganizationTag.findFirstOrThrow({ where: { accountId: account.id } }))
            .toMatchObject({ displayDbValue: JSON.stringify(oldDisplay) });
        expect(await upsert(newDisplay)).toMatchObject({ tag: { display: newDisplay } });
    });

    it('replaces a 50-entry organization order with bounded SQL writes', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const scopeKind = 'group';
        const scopeKey = 'root';
        const row = (key: string, itemKey: string) => ({
            accountId: account.id, scopeKind, scopeKey: key, scopeHash: hashSessionOrganizationKey(key),
            itemKind: 'group', itemKey, itemHash: hashSessionOrganizationKey(itemKey), sortKey: 'old',
        });
        await db.sessionOrganizationOrderEntry.createMany({ data: [
            row(scopeKey, 'group-0'), row(scopeKey, 'removed'), row('other-root', 'untouched'),
        ] });
        const entries = Array.from({ length: 50 }, (_, index) => ({
            itemKind: 'group', itemKey: `group-${index}`, sortKey: `b${String(index).padStart(2, '0')}`,
        }));
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const statements: string[] = [];
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        const transaction = db.$transaction;
        db.$transaction = new Proxy(transaction, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        try {
            const response = await app.inject({ method: 'PUT', url: '/v2/session-organization/order',
                headers: { 'x-test-user-id': account.id }, payload: { scopeKind, scopeKey,
                    entries: [...entries, { ...entries[0], sortKey: 'a' }],
                } });
            expect(response.statusCode).toBe(200);
            const expected = [{ ...entries[0], sortKey: 'a' }, ...entries.slice(1)];
            expect(ReorderSessionOrganizationResponseSchema.parse(response.json()).orderEntries)
                .toEqual(expected.map(entry => ({ ...entry, scopeKind, scopeKey })));
            const writes = statements.filter(query => /^(?:DELETE|INSERT|UPDATE)\b/.test(query) && query.includes('SessionOrganizationOrderEntry'));
            console.info('ORGANIZATION_ORDER_SQL', { entries: expected.length, bodyEntries: entries.length + 1, writes: writes.length });
            expect(writes).toHaveLength(2);
            expect(await db.sessionOrganizationOrderEntry.findMany({ where: { accountId: account.id, scopeKey: 'other-root' },
                select: { itemKey: true, sortKey: true },
            })).toEqual([{ itemKey: 'untouched', sortKey: 'old' }]);
        } finally {
            db.$transaction = transaction;
            await client.$disconnect();
            await app.close();
        }
    });

    it('routes private Workflow assignments through the same folders without replacing Session rows', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const foreignAccount = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', agentState: null } });
        const artifact = (accountId: string, kind: string) => db.artifact.create({ data: {
            id: randomUUID(), accountId, kind: deriveArtifactStoredKindV1({ kind }),
            header: Buffer.alloc(0), body: Buffer.alloc(0), dataEncryptionKey: Buffer.alloc(0),
        } });
        const [saved, foreign, otherArtifact] = await Promise.all([
            artifact(account.id, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1),
            artifact(foreignAccount.id, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1),
            artifact(account.id, 'document'),
        ]);
        const folder = (accountId: string, folderKey: string) => db.sessionOrganizationFolder.create({ data: {
            accountId, folderKey, folderHash: hashSessionOrganizationKey(folderKey),
        } });
        const [first, second, privateFolder] = await Promise.all([
            folder(account.id, 'first'), folder(account.id, 'second'), folder(foreignAccount.id, 'private'),
        ]);
        await db.sessionFolderAssignment.create({ data: { accountId: account.id, sessionId: session.id, folderId: first.id } });
        await db.organizationFolderAssignment.create({ data: {
            accountId: foreignAccount.id, entityKind: 'workflow', entityId: foreign.id, folderId: privateFolder.id,
        } });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { 'x-test-user-id': account.id };
        const setSection = (entityId: string, folderId: string | null) => applyOneOrganizationOp(app, headers, entityId,
            { kind: 'folder', request: { entityKind: 'workflow', folderId } });
        try {
            expect((await setSection(foreign.id, first.id)).entry).toEqual({ sessionId: foreign.id, ok: false, error: 'workflow-not-found' });
            expect((await setSection(otherArtifact.id, first.id)).entry).toMatchObject({ ok: false, error: 'workflow-not-found' });
            expect((await setSection(saved.id, privateFolder.id)).entry).toMatchObject({ ok: false, error: 'invalid-request' });
            const placed = await setSection(saved.id, first.id);
            expect(placed.statusCode).toBe(200);
            expect(placed.json()).toMatchObject({ entityKind: 'workflow', entityId: saved.id, folderId: first.id, previousFolderId: null });
            const moved = await setSection(saved.id, second.id);
            expect(moved.json()).toMatchObject({ folderId: second.id, previousFolderId: first.id });
            const read = await app.inject({ method: 'GET', headers, url: '/v2/session-organization?' + new URLSearchParams({
                entityKind: 'workflow', includeAllFolderAssignments: 'true', includeTags: 'false', includeLabels: 'false',
            }) });
            expect(read.statusCode).toBe(200);
            const { snapshot } = SessionOrganizationSnapshotResponseSchema.parse(read.json());
            expect(snapshot.folders.map(row => row.folderId).sort()).toEqual([first.id, second.id].sort());
            expect(snapshot.folderAssignments).toEqual([]);
            expect(snapshot.entityFolderAssignments).toEqual([{ entityKind: 'workflow', entityId: saved.id, folderId: second.id }]);
            const removed = await setSection(saved.id, null);
            expect(removed.json()).toMatchObject({ folderId: null, previousFolderId: second.id });
            const pinned = await applyOneOrganizationOp(app, headers, session.id,
                { kind: 'pin', request: { surface: "rail", pinned: true, sortKey: "session" } });
            expect(pinned.statusCode).toBe(200);
            const workflowChange = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: account.id, kind: "account", entityId: buildWorkflowFolderAssignmentChangeEntityIdV1(saved.id),
            } } });
            expect(SessionOrganizationChangeHintSchema.parse(workflowChange.hint)).toMatchObject({
                scope: "folderAssignments", resourceIds: [saved.id],
            });
            expect(await db.sessionFolderAssignment.findMany({ where: { accountId: account.id }, select: { sessionId: true, folderId: true } }))
                .toEqual([{ sessionId: session.id, folderId: first.id }]);
        } finally {
            await app.close();
        }
    });

    it('patches only named tag assignments and rejects another Account tag without changing membership', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const foreign = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', agentState: null } });
        const tags = await Promise.all(['ordinary', 'space-a', 'space-b', 'space-c'].map(async tagKey =>
            await db.sessionOrganizationTag.create({ data: { accountId: account.id, tagKey, tagHash: hashSessionOrganizationKey(tagKey) } })));
        const foreignTag = await db.sessionOrganizationTag.create({ data: { accountId: foreign.id, tagKey: 'foreign', tagHash: hashSessionOrganizationKey('foreign') } });
        await db.sessionTagAssignment.createMany({ data: tags.slice(0, 3).map(tag => ({ accountId: account.id, sessionId: session.id, tagId: tag.id })) });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { 'x-test-user-id': account.id };
        const setTags = (request: unknown) => applyOneOrganizationOp(app, headers, session.id, { kind: 'tags', request });
        try {
            const moved = await setTags({ addTagIds: [tags[3]!.id], removeTagIds: [tags[1]!.id] });
            expect(moved.statusCode).toBe(200);
            expect(SetSessionTagAssignmentsResponseSchema.parse(moved.json()).tagIds.slice().sort())
                .toEqual([tags[0]!.id, tags[2]!.id, tags[3]!.id].sort());
            const refused = await setTags({ addTagIds: [foreignTag.id], removeTagIds: [tags[0]!.id] });
            expect(refused.entry).toMatchObject({ ok: false, error: 'invalid-request' });
            expect((await db.sessionTagAssignment.findMany({ where: { accountId: account.id, sessionId: session.id } })).map(row => row.tagId).sort())
                .toEqual([tags[0]!.id, tags[2]!.id, tags[3]!.id].sort());
        } finally { await app.close(); }
    });

    it("refuses a duplicate client-selected Folder id through import and direct writes", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { "x-test-user-id": account.id };
        const folder = {
            folderId: randomUUID(),
            folderKey: "retained-root",
            parentFolderId: null,
            parentFolderKey: null,
            sortKey: null,
            display: null,
        };
        const importFolders = (folders: ImportLegacySessionOrganizationRequest["folders"]) => app.inject({
            method: "POST", url: "/v2/session-organization/import", headers,
            payload: { folders, pins: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] },
        });
        try {
            const created = await importFolders([folder]);
            expect(created.statusCode, created.body).toBe(200);
            const conflicting = { ...folder, folderKey: "retained-other" };
            const first = { ...folder, folderId: randomUUID(), folderKey: "retained-before-conflict", sortKey: "a0" };
            const refusedImport = await importFolders([first, { ...conflicting, sortKey: "a1" }]);
            expect(refusedImport.statusCode, refusedImport.body).toBe(400);
            expect(refusedImport.json()).toEqual({ error: "invalid-session-organization-import" });
            const refusedWrite = await app.inject({
                method: "POST", url: "/v2/session-organization/folders", headers, payload: conflicting,
            });
            expect(refusedWrite.statusCode, refusedWrite.body).toBe(400);
            expect(refusedWrite.json()).toEqual({ error: "invalid-session-organization-folder" });
            expect(await db.sessionOrganizationFolder.findMany({
                where: { accountId: account.id }, select: { id: true, folderKey: true },
            })).toEqual([{ id: folder.folderId, folderKey: folder.folderKey }]);
        } finally {
            await app.close();
        }
    });

    it("imports what 0.2 kept locally once, leaves an archived pin out and repeats safely", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const [session, archived] = await Promise.all([null, new Date()].map(archivedAt => db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}", archivedAt } })));
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const [folderId, tagId] = [randomUUID(), randomUUID()];
        const workspace = { scopeKind: "workspace", scopeKey: "server_1", itemKind: "workspace", itemKey: "server_1:/private/project", sortKey: "a0" };
        const label = { labelKind: "workspace", scopeKey: "server_1:/private/project", display: { t: "plain", v: { label: "Project" } } };
        const pinnedOrder = { scopeKind: "pinned", scopeKey: "pins", itemKind: "session", itemKey: session!.id, sortKey: "a0" };
        const send = (payload: object) => app.inject({ method: "POST", url: "/v2/session-organization/import",
            headers: { "x-test-user-id": account.id }, payload });
        try {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const imported = await send({
                    pins: [session!, archived!].map(({ id }) => ({ sessionId: id, sortKey: "a0" })),
                    folders: [{ folderId, folderKey: "legacy/folder", parentFolderId: null, parentFolderKey: null, sortKey: "a0", display: null }],
                    tags: [{ tagId, tagKey: "legacy/tag", sortKey: "a0", display: null }],
                    tagAssignments: [{ sessionId: session!.id, tagIds: [tagId] }],
                    orderEntries: [workspace, pinnedOrder], labels: [label],
                });
                expect(imported.statusCode, imported.body).toBe(200);
                expect(imported.json()).toEqual({ imported: { pins: 1, folders: 1, tags: 1, orderEntries: attempt === 0 ? 2 : 1, labels: 1 } });
            }
            const where = { accountId: account.id };
            expect((await db.sessionPin.findMany({ where })).map(pin => pin.sessionId)).toEqual([session!.id]);
            expect(await db.sessionTagAssignment.findMany({ where, select: { sessionId: true, tagId: true } }))
                .toEqual([{ sessionId: session!.id, tagId }]);
            expect(await db.sessionOrganizationFolder.count({ where })).toBe(1);
            expect(await db.sessionOrganizationOrderEntry.findMany({ where, select: { itemKey: true } })).toEqual([{ itemKey: workspace.itemKey }]);
            expect(await db.sessionOrganizationLabel.findMany({ where, select: { scopeKey: true } })).toEqual([{ scopeKey: label.scopeKey }]);
        } finally {
            await app.close();
        }
    });

    it.each(["workspace", "group"] as const)("imports only missing %s order entries after a Home reorder", async (scopeKind) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { "x-test-user-id": account.id };
        const scopeKey = "order-scope";
        const entry = (itemKey: string, sortKey: string) => ({ itemKind: scopeKind, itemKey, sortKey });
        const reorder = (entries: ReturnType<typeof entry>[]) => app.inject({
            method: "PUT", url: "/v2/session-organization/order", headers, payload: { scopeKind, scopeKey, entries },
        });
        const importOrder = () => app.inject({
            method: "POST", url: "/v2/session-organization/import", headers,
            payload: { pins: [], folders: [], tags: [], tagAssignments: [], labels: [],
                orderEntries: [entry("a", "legacy-a"), entry("b", "legacy-b")].map(row => ({ ...row, scopeKind, scopeKey })),
            },
        });
        const readOrder = () => db.sessionOrganizationOrderEntry.findMany({
            where: { accountId: account.id, scopeKind, scopeKey }, orderBy: { itemKey: "asc" },
            select: { itemKind: true, itemKey: true, sortKey: true },
        });
        const checkpoint = () => db.sessionOrganizationCheckpoint.findUniqueOrThrow({ where: { accountId: account.id } });
        try {
            expect((await reorder([entry("a", "initial-a"), entry("c", "home-c")])).statusCode).toBe(200);
            // Home edits A after the legacy plan was prepared and before import admission.
            expect((await reorder([entry("a", "edited-a"), entry("c", "home-c")])).statusCode).toBe(200);
            const first = await importOrder();
            expect(first.statusCode, first.body).toBe(200);
            const expected = [entry("a", "edited-a"), entry("b", "legacy-b"), entry("c", "home-c")];
            expect(await readOrder()).toEqual(expected);
            expect(first.json().imported.orderEntries).toBe(1);

            const beforeRepeat = await checkpoint();
            const repeat = await importOrder();
            expect(repeat.statusCode, repeat.body).toBe(200);
            expect(repeat.json().imported.orderEntries).toBe(0);
            expect(await readOrder()).toEqual(expected);
            expect(await checkpoint()).toEqual(beforeRepeat);
        } finally {
            await app.close();
        }
    });

    it("moves a branch that fits at depth eight and refuses the same branch at depth nine", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const createFolder = (key: string, parentKey: string | null) => db.sessionOrganizationFolder.create({
            data: { accountId: account.id, folderKey: key, folderHash: hashSessionOrganizationKey(key),
                parentKey, parentHash: parentKey === null ? null : hashSessionOrganizationKey(parentKey) },
        });
        const chain = [await createFolder("level-1", null)];
        for (let level = 2; level <= 7; level++) {
            chain.push(await createFolder(`level-${level}`, chain.at(-1)!.folderKey));
        }
        const branch = await createFolder("branch", null);
        const child = await createFolder("child", branch.folderKey);
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        try {
            const move = (parent: (typeof chain)[number], folderId: string | null = branch.id) => app.inject({
                method: "POST", url: "/v2/session-organization/folders", headers: { "x-test-user-id": account.id },
                payload: { ...(folderId === null ? {} : { folderId }), folderKey: branch.folderKey, parentFolderId: parent.id,
                    parentFolderKey: parent.folderKey, sortKey: null, display: null },
            });
            const allowed = await move(chain[5]!);
            expect(allowed.statusCode, allowed.body).toBe(200);
            for (const refused of [await move(chain[6]!), await move(chain[6]!, null), await move(child)]) {
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toMatchObject({ error: "invalid-parent-folder" });
            }
            expect(await db.sessionOrganizationFolder.findUnique({ where: { id: branch.id } }))
                .toMatchObject({ parentKey: chain[5]!.folderKey });
            expect(await db.sessionOrganizationFolder.findUnique({ where: { id: child.id } }))
                .toMatchObject({ parentKey: branch.folderKey });
        } finally { await app.close(); }
    });

    it.each([false, true])("removes only the named folder through HTTP, preserving descendants (nested=%s)", async (nested) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const createFolder = async (key: string, parentKey: string | null) => await db.sessionOrganizationFolder.create({
            data: { accountId: account.id, folderKey: key, folderHash: hashSessionOrganizationKey(key),
                parentKey, parentHash: parentKey === null ? null : hashSessionOrganizationKey(parentKey), sortKey: key },
        });
        const parent = nested ? await createFolder("parent", null) : null;
        const removed = await createFolder("removed", parent?.folderKey ?? null);
        const child = await createFolder("child", removed.folderKey);
        const grandchild = await createFolder("grandchild", child.folderKey);
        const neighbor = await createFolder("neighbor", null);
        await db.sessionOrganizationFolder.createMany({ data: Array.from({ length: 100 }, (_, index) => {
            const folderKey = `unrelated-${index}`;
            return { accountId: account.id, folderKey, folderHash: hashSessionOrganizationKey(folderKey) };
        }) });
        const foldersBefore = [child, grandchild, neighbor];
        const sessions = await Promise.all([removed, child, grandchild, neighbor].map(async (folder) => {
            const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}", agentState: null } });
            await db.sessionFolderAssignment.create({ data: { accountId: account.id, sessionId: session.id, folderId: folder.id } });
            return session;
        }));
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        registerSessionArchiveRoutes(app);
        await app.ready();
        const headers = { "x-test-user-id": account.id };
        const url = `/v2/session-organization/folders/${removed.id}`;
        const readFolderIds: string[] = [];
        const originalTransaction = db.$transaction;
        // Observe actual SQLite reads without replacing query results or domain logic.
        db.$transaction = new Proxy(originalTransaction, {
            apply(target, thisArg, args) {
                const operation: unknown = args[0];
                if (typeof operation !== "function") return Reflect.apply(target, thisArg, args);
                return Reflect.apply(target, thisArg, [async (tx: Tx) => {
                    const observed = observePrismaReads(tx, ["sessionOrganizationFolder"]);
                    try { return await Reflect.apply(operation, undefined, [observed.tx]); }
                    finally { readFolderIds.push(...observed.rows.flatMap(row => row.ids)); }
                }, ...args.slice(1)]);
            },
        });
        try {
            const { result: response, writeTransactions } = await captureSqliteTransactionModes("SessionOrganizationFolder", () =>
                app.inject({ method: "DELETE", url, headers,
                    payload: { folderId: removed.id, assignmentBehavior: "moveAssignmentsToParent" } }));
            expect(response.statusCode).toBe(200);
            expect(writeTransactions).toBe(1);
            expect(readFolderIds.sort()).toEqual([removed.id, child.id, ...(parent ? [parent.id] : [])].sort());
            expect(DeleteSessionOrganizationFolderResponseSchema.parse(response.json())).toEqual({
                deletedFolderIds: [removed.id], assignmentTargetFolderId: parent?.id ?? null, affectedAssignmentCount: 1,
            });
            const folderChange = await db.accountChange.findUniqueOrThrow({ where: {
                accountId_kind_entityId: { accountId: account.id, kind: "account", entityId: SESSION_ORGANIZATION_FOLDERS_CHANGE_ENTITY_ID_V1 },
            } });
            const folderHint = SessionOrganizationChangeHintSchema.parse(folderChange.hint);
            expect(folderHint.folderIds?.slice().sort()).toEqual([removed.id, child.id].sort());
            await expect(db.sessionOrganizationFolder.findUniqueOrThrow({ where: { id: removed.id } }))
                .resolves.toMatchObject({ archivedAt: expect.any(Date) });
            for (const folder of foldersBefore) {
                const retained = await db.sessionOrganizationFolder.findUniqueOrThrow({ where: { id: folder.id } });
                expect(retained).toMatchObject({ folderKey: folder.folderKey, sortKey: folder.sortKey, archivedAt: null,
                    parentKey: folder.id === child.id ? parent?.folderKey ?? null : folder.parentKey,
                    parentHash: folder.id === child.id ? parent?.folderHash ?? null : folder.parentHash });
            }
            const assignments = await db.sessionFolderAssignment.findMany({ where: { accountId: account.id },
                select: { sessionId: true, folderId: true }, orderBy: { sessionId: "asc" } });
            expect(assignments).toEqual([
                ...(parent ? [{ sessionId: sessions[0]!.id, folderId: parent.id }] : []),
                ...[child, grandchild, neighbor].map((folder, index) => ({ sessionId: sessions[index + 1]!.id, folderId: folder.id })),
            ].sort((left, right) => left.sessionId.localeCompare(right.sessionId)));
            expect(await db.session.count({ where: { accountId: account.id } })).toBe(4);
            const checkpoint = await db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } });
            // The retired opt-in cannot block Sections, including an idempotent repeat.
            harness.resetEnv({ HAPPIER_FEATURE_SESSIONS_FOLDERS__ENABLED: "0" });
            const repeated = await app.inject({ method: "DELETE", url, headers,
                payload: { folderId: removed.id, assignmentBehavior: "moveAssignmentsToParent" } });
            expect(repeated.statusCode).toBe(200);
            expect(DeleteSessionOrganizationFolderResponseSchema.parse(repeated.json())).toEqual({
                deletedFolderIds: [], assignmentTargetFolderId: null, affectedAssignmentCount: 0,
            });
            await expect(db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } })).resolves.toEqual(checkpoint);
            if (!nested) return;
            db.$transaction = originalTransaction;

            const unexpectedWrite = () => { throw new Error("Folder archive should only write Session archive transitions"); };
            const archive = await executeSessionSectionActionV1("session.folders.archive", { folderId: child.id }, {
                assertCurrent: () => {}, allocateFolderId: unexpectedWrite, upsertFolder: unexpectedWrite,
                deleteFolder: unexpectedWrite, setAssignments: unexpectedWrite,
                readSnapshot: async request => {
                    const query = new URLSearchParams({ includeFolders: String(request.includeFolders ?? true),
                        includeTags: "false", includeLabels: "false" });
                    if (request.folderIds?.length) query.set("folderIds", request.folderIds.join(","));
                    const response = await app.inject({ method: "GET", headers, url: `/v2/session-organization?${query}` });
                    expect(response.statusCode, response.body).toBe(200);
                    const { snapshot } = SessionOrganizationSnapshotResponseSchema.parse(response.json());
                    return { ...snapshot, folders: snapshot.folders.map(folder => ({ ...folder,
                        displayState: { status: "available" as const, value: null },
                    })) };
                },
                archiveSession: async sessionId => {
                    const response = await app.inject({ method: "POST", headers, url: `/v2/sessions/${sessionId}/archive` });
                    expect(response.statusCode, response.body).toBe(200);
                    const body = response.json();
                    if (typeof body !== "object" || body === null || Array.isArray(body)) {
                        throw new Error("Expected a JSON object in the archive response");
                    }
                    return { ok: true, result: SessionArchiveActionResultV1Schema.parse({ ...body, sessionId }) };
                },
            });
            expect(archive).toEqual({ archivedSessionIds: expect.arrayContaining([sessions[1]!.id, sessions[2]!.id]),
                failures: [], unknownSessionIds: [] });
            const archived = await db.session.findMany({ where: { accountId: account.id, archivedAt: { not: null } }, select: { id: true } });
            expect(archived.map(({ id }) => id).sort()).toEqual([sessions[1]!.id, sessions[2]!.id].sort());
        } finally {
            db.$transaction = originalTransaction;
            await app.close();
        }
    });

    it("keeps independent pin memberships and shared order through authenticated HTTP and SQLite", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: `session-${randomUUID()}`, metadata: "{}", metadataVersion: 0,
            agentState: null, agentStateVersion: 0,
        }, select: { id: true } });
        const retained = await db.sessionPin.create({ data: {
            accountId: account.id, sessionId: session.id, sortKey: "saved", pinnedAt: new Date(1234),
        } });
        const neighbor = await db.session.create({ data: {
            accountId: account.id, tag: `session-${randomUUID()}`, metadata: "{}", metadataVersion: 0,
            agentState: null, agentStateVersion: 0,
        }, select: { id: true } });
        const otherAccount = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const untouchedPins = await db.sessionPin.createMany({ data: [
            { accountId: account.id, sessionId: neighbor.id, sortKey: "neighbor", listPinned: true, railPinned: true },
            { accountId: otherAccount.id, sessionId: session.id, sortKey: "foreign", listPinned: true, railPinned: false },
        ] });
        expect(untouchedPins.count).toBe(2);
        const untouchedWhere = { OR: [{ accountId: account.id, sessionId: neighbor.id }, { accountId: otherAccount.id }] };
        const beforeNeighbors = await db.sessionPin.findMany({ where: untouchedWhere, orderBy: { id: "asc" } });
        expect(retained).toMatchObject({ listPinned: true, railPinned: false });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { "x-test-user-id": account.id };
        const setPin = (request: unknown) => applyOneOrganizationOp(app, headers, session.id, { kind: 'pin', request });
        const deliveredUpdates: Array<{ rooms: string | string[]; payload: unknown }> = [];
        // Socket.IO is the transport boundary; keep the real mutation, transaction,
        // after-commit publisher, event routing, and wire consumer schemas beneath it.
        eventRouter.setIo({
            to: (rooms) => ({
                emit: (event, payload) => {
                    if (event === "update") deliveredUpdates.push({ rooms, payload });
                },
                disconnectSockets: () => {},
            }),
        });
        try {
            const pinned = await setPin({ surface: "rail", pinned: true, sortKey: "ignored" });
            expect(pinned.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(pinned.json())).toEqual({ pin: {
                sessionId: session.id, listPinned: true, railPinned: true, sortKey: "saved", pinnedAt: 1234,
            } });
            await expect(db.sessionPin.findUnique({ where: { id: retained.id } })).resolves.toMatchObject({
                listPinned: true, railPinned: true, sortKey: "saved", pinnedAt: new Date(1234),
            });
            const repeatedPinCheckpoint = await db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } });
            deliveredUpdates.length = 0;
            const repeatedPin = await setPin({ surface: "rail", pinned: true, sortKey: "another-ignored-order" });
            expect(repeatedPin.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(repeatedPin.json())).toEqual(SetSessionPinResponseSchema.parse(pinned.json()));
            expect(deliveredUpdates.filter(({ payload }) => UpdateContainerSchema.parse(payload).body.t === "account-change")).toHaveLength(0);
            await expect(db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } })).resolves.toEqual(repeatedPinCheckpoint);
            const clearedList = await setPin({ surface: "list", pinned: false });
            expect(clearedList.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(clearedList.json())).toEqual({ pin: {
                sessionId: session.id, listPinned: false, railPinned: true, sortKey: "saved", pinnedAt: 1234,
            } });
            const repeatedUnpinCheckpoint = await db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } });
            deliveredUpdates.length = 0;
            const repeatedUnpin = await setPin({ surface: "list", pinned: false });
            expect(SetSessionPinResponseSchema.parse(repeatedUnpin.json())).toEqual(SetSessionPinResponseSchema.parse(clearedList.json()));
            expect(deliveredUpdates.filter(({ payload }) => UpdateContainerSchema.parse(payload).body.t === "account-change")).toHaveLength(0);
            await expect(db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } })).resolves.toEqual(repeatedUnpinCheckpoint);
            // A retained caller omitting surface still changes only list membership.
            const legacyList = await setPin({ pinned: true, sortKey: "replacement" });
            expect(legacyList.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(legacyList.json())).toEqual({ pin: {
                sessionId: session.id, listPinned: true, railPinned: true, sortKey: "saved", pinnedAt: 1234,
            } });
            await expect(db.sessionPin.findUnique({ where: { id: retained.id } })).resolves.toMatchObject({
                listPinned: true, railPinned: true, sortKey: "saved", pinnedAt: new Date(1234),
            });
            const reclearedList = await setPin({ surface: "list", pinned: false });
            expect(reclearedList.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(reclearedList.json()).pin?.listPinned).toBe(false);
            deliveredUpdates.length = 0;
            const reordered = await app.inject({ method: "PUT", url: "/v2/session-organization/order", headers, payload: {
                scopeKind: "pinned", scopeKey: "root", entries: [{ itemKind: "session", itemKey: session.id, sortKey: "moved" }],
            } });
            expect(reordered.statusCode).toBe(200);
            expect(ReorderSessionOrganizationResponseSchema.parse(reordered.json())).toEqual({ orderEntries: [{
                scopeKind: "pinned", scopeKey: "root", itemKind: "session", itemKey: session.id, sortKey: "moved",
            }] });
            await expect(db.sessionPin.findUnique({ where: { id: retained.id } })).resolves.toMatchObject({
                listPinned: false, railPinned: true, sortKey: "moved", pinnedAt: new Date(1234),
            });
            const organizationChange = await db.accountChange.findUniqueOrThrow({ where: {
                accountId_kind_entityId: { accountId: account.id, kind: "account", entityId: "session-organization-pins" },
            } });
            expect(SessionOrganizationChangeHintSchema.parse(organizationChange.hint)).toEqual({
                sessionOrganization: true, scope: "pins", sessionIds: [session.id],
                previousOrganizationCursor: expect.any(Number),
            });
            const pinWakes = deliveredUpdates.filter(({ payload }) =>
                UpdateContainerSchema.parse(payload).body.t === "account-change");
            expect(pinWakes).toHaveLength(1);
            expect(pinWakes[0]?.rooms).toBe(getAccountStoredContentV3SocketRoom(account.id));
            expect(UpdateContainerSchema.parse(pinWakes[0]?.payload)).toMatchObject({
                seq: organizationChange.cursor, body: { t: "account-change" },
            });
            const snapshot = await app.inject({ method: "GET", url: "/v2/session-organization", headers });
            expect(snapshot.statusCode).toBe(200);
            expect(SessionOrganizationSnapshotResponseSchema.parse(snapshot.json()).snapshot.pins).toEqual([
                { sessionId: session.id, listPinned: false, railPinned: true, sortKey: "moved", pinnedAt: 1234 },
                expect.objectContaining({ sessionId: neighbor.id, sortKey: "neighbor", listPinned: true, railPinned: true }),
            ]);
            const compiledRailReorder = {
                scopeKind: "pinned" as const, scopeKey: "root",
                entries: [{ itemKind: "session" as const, itemKey: session.id, sortKey: "stale" }],
            };
            const clearedRail = await setPin({ surface: "rail", pinned: false });
            expect(clearedRail.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(clearedRail.json())).toEqual({ pin: null });
            await expect(db.sessionPin.findUnique({ where: { id: retained.id } })).resolves.toBeNull();
            const checkpoint = await db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } });
            const staleReorder = await app.inject({ method: "POST", url: "/v2/session-organization/pins/reorder", headers,
                payload: compiledRailReorder });
            expect(staleReorder.statusCode).toBe(200);
            expect(ReorderSessionOrganizationResponseSchema.parse(staleReorder.json())).toEqual({ orderEntries: [] });
            await expect(db.sessionPin.findUnique({ where: { accountId_sessionId: { accountId: account.id, sessionId: session.id } } }))
                .resolves.toBeNull();
            await expect(db.sessionPin.findMany({ where: untouchedWhere, orderBy: { id: "asc" } })).resolves.toEqual(beforeNeighbors);
            await expect(db.sessionOrganizationCheckpoint.findUnique({ where: { accountId: account.id } })).resolves.toEqual(checkpoint);
            const railOnly = await setPin({ surface: "rail", pinned: true });
            expect(railOnly.statusCode).toBe(200);
            expect(SetSessionPinResponseSchema.parse(railOnly.json()).pin).toMatchObject({
                sessionId: session.id, listPinned: false, railPinned: true,
            });
            await expect(db.sessionPin.findUnique({ where: { accountId_sessionId: {
                accountId: account.id, sessionId: session.id,
            } } })).resolves.toMatchObject({ listPinned: false, railPinned: true });
        } finally {
            eventRouter.clearIo();
            await app.close();
        }
    });

    it("commits a batch with per-entity results and one change publication naming every changed Session", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const foreignAccount = await db.account.create({ data: { publicKey: randomUUID() } });
        const own = await Promise.all([0, 1, 2].map(async index => await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', agentState: null, agentStateVersion: index === 1 ? 5 : 0,
        } })));
        await db.accountSessionReadState.createMany({ data: own.map(session => ({
            accountId: account.id, sessionId: session.id, lastViewedSessionSeq: 0, unreadSince: null })) });
        const foreign = await db.session.create({ data: { accountId: foreignAccount.id, tag: randomUUID(), metadata: '{}' } });
        const archived = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', archivedAt: new Date() } });
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { 'x-test-user-id': account.id };
        const wakes: unknown[] = [];
        eventRouter.setIo({ to: () => ({ emit: (event, payload) => {
            if (event === 'update' && UpdateContainerSchema.parse(payload).body.t === 'account-change') wakes.push(payload);
        }, disconnectSockets: () => {} }) });
        const batch = async (sessionIds: string[], op: unknown) => {
            const response = await app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers, payload: { sessionIds, op } });
            expect(response.statusCode, response.body).toBe(200);
            return SessionOrganizationBatchResponseV1Schema.parse(response.json()).results;
        };
        const changeRow = (entityId: string) => db.accountChange.findUniqueOrThrow({ where: {
            accountId_kind_entityId: { accountId: account.id, kind: 'account', entityId } } });
        try {
            const pinned = await batch([own[0]!.id, foreign.id, own[2]!.id, archived.id, own[1]!.id], { kind: 'pin', request: { pinned: true } });
            // Request order is kept; foreign and archived refusals leave their siblings committed.
            expect(pinned.map(entry => [entry.sessionId, entry.ok ? 'ok' : entry.error])).toEqual([[own[0]!.id, 'ok'],
                [foreign.id, 'session-not-found'], [own[2]!.id, 'ok'], [archived.id, 'session-not-found'], [own[1]!.id, 'ok']]);
            expect(await db.sessionPin.count({ where: { accountId: account.id } })).toBe(3);
            expect(wakes).toHaveLength(1);
            expect(SessionOrganizationChangeHintSchema.parse((await changeRow('session-organization-pins')).hint).sessionIds)
                .toEqual([own[0]!.id, own[2]!.id, own[1]!.id]);

            wakes.length = 0;
            const standings = await batch(own.map(session => session.id),
                { kind: 'attentionStanding', request: { remindAt: Date.now() + 60_000, expectedAgentStateVersion: 0 } });
            expect(standings.map(entry => entry.ok ? 'ok' : entry.error)).toEqual(['ok', 'session_attention_changed', 'ok']);
            expect(wakes).toHaveLength(1);
            expect(SessionOrganizationChangeHintSchema.parse((await changeRow('session-organization-attention-standings')).hint).sessionIds)
                .toEqual([own[0]!.id, own[2]!.id]);

            // Re-asserting the same pins changes nothing and publishes nothing.
            wakes.length = 0;
            expect((await batch(own.map(session => session.id), { kind: 'pin', request: { pinned: true } })).every(entry => entry.ok)).toBe(true);
            expect(wakes).toHaveLength(0);
        } finally {
            eventRouter.clearIo();
            await app.close();
        }
    });

    it("publishes only changed Session folder assignments, including when clearing a mixed batch", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const createSessionId = async () => (await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}" }, select: { id: true },
        })).id;
        const [first, second, unfiled] = await Promise.all([createSessionId(), createSessionId(), createSessionId()]);
        const createFolderId = async (folderKey: string) => (await db.sessionOrganizationFolder.create({
            data: { accountId: account.id, folderKey, folderHash: hashSessionOrganizationKey(folderKey) }, select: { id: true },
        })).id;
        const [folderId, otherFolderId] = await Promise.all([createFolderId("batch-folder"), createFolderId("other-folder")]);
        const app = createAuthenticatedTestApp();
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const headers = { "x-test-user-id": account.id };
        const wakes: unknown[] = [];
        eventRouter.setIo({ to: () => ({ emit: (event, payload) => {
            if (event === "update" && UpdateContainerSchema.parse(payload).body.t === "account-change") wakes.push(payload);
        }, disconnectSockets: () => {} }) });
        try {
            const file = async (sessionIds: string[], destination: string | null, expectedWakes: number) => {
                wakes.length = 0;
                const assignmentWrites: string[] = [];
                const stop = observeSqliteRequests({ before: ({ model, action }) => {
                    if (model === "SessionFolderAssignment" && ["createMany", "updateMany", "deleteMany"].includes(action)) {
                        assignmentWrites.push(action);
                    }
                } });
                const response = await app.inject({ method: "POST", url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
                    headers, payload: { sessionIds, op: { kind: "folder", request: { folderId: destination } } } }).finally(stop);
                expect(response.statusCode, response.body).toBe(200);
                const { results } = SessionOrganizationBatchResponseV1Schema.parse(response.json());
                expect(results).toEqual(sessionIds.map(sessionId => ({
                    sessionId, ok: true, result: { sessionId, folderId: destination },
                })));
                expect(wakes).toHaveLength(expectedWakes);
                return assignmentWrites;
            };

            const checkpoint = () => db.sessionOrganizationCheckpoint.findUniqueOrThrow({ where: { accountId: account.id } });
            const changeCursor = async (sessionId: string) => (await db.accountChange.findUnique({
                where: { accountId_kind_entityId: { accountId: account.id, kind: "account",
                    entityId: buildSessionFolderAssignmentChangeEntityIdV1(sessionId) } }, select: { cursor: true },
            }))?.cursor;
            expect(await file([first], folderId, 1)).toEqual(["createMany"]);
            const firstCursor = await changeCursor(first);
            expect(await file([first, second], folderId, 1)).toEqual(["createMany"]);
            expect(await changeCursor(first)).toBe(firstCursor);
            expect(await changeCursor(second)).toBeGreaterThan(firstCursor!);
            const filedCheckpoint = await checkpoint();
            expect(await file([first, second], folderId, 0)).toEqual([]);
            expect(await checkpoint()).toEqual(filedCheckpoint);
            expect(await file([second, unfiled], null, 1)).toEqual(["deleteMany"]);
            expect(await changeCursor(unfiled)).toBeUndefined();
            const clearedCheckpoint = await checkpoint();
            expect(await file([second, unfiled], null, 0)).toEqual([]);
            expect(await checkpoint()).toEqual(clearedCheckpoint);
            expect(await file([first], otherFolderId, 1)).toEqual(["updateMany"]);
            expect(await db.sessionFolderAssignment.findMany({ where: { accountId: account.id },
                select: { sessionId: true, folderId: true } })).toEqual([{ sessionId: first, folderId: otherFolderId }]);
        } finally {
            eventRouter.clearIo();
            await app.close();
        }
    });

    it("persists tag assignments through the real SQLite Prisma client", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}` },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `session-${randomUUID()}`,
                metadata: "{}",
                metadataVersion: 0,
                agentState: null,
                agentStateVersion: 0,
            },
            select: { id: true },
        });
        const [firstTag, secondTag] = await Promise.all([
            db.sessionOrganizationTag.create({
                data: {
                    accountId: account.id,
                    tagKey: `tag-${randomUUID()}`,
                    tagHash: `tag-hash-${randomUUID()}`,
                },
                select: { id: true },
            }),
            db.sessionOrganizationTag.create({
                data: {
                    accountId: account.id,
                    tagKey: `tag-${randomUUID()}`,
                    tagHash: `tag-hash-${randomUUID()}`,
                },
                select: { id: true },
            }),
        ]);

        const result = await setSessionTagAssignments({
            accountId: account.id,
            sessionId: session.id,
            request: { tagIds: [firstTag.id, secondTag.id] },
            authentication,
        });

        expect(SetSessionTagAssignmentsResponseSchema.parse(result)).toEqual({
            sessionId: session.id,
            tagIds: [firstTag.id, secondTag.id].sort(),
        });
        await expect(
            db.sessionTagAssignment.findMany({
                where: { accountId: account.id, sessionId: session.id },
                orderBy: { tagId: "asc" },
                select: { tagId: true },
            }),
        ).resolves.toEqual([
            { tagId: firstTag.id },
            { tagId: secondTag.id },
        ].sort((left, right) => left.tagId.localeCompare(right.tagId)));
        await expect(
            db.sessionOrganizationCheckpoint.findUnique({
                where: { accountId: account.id },
                select: { version: true },
            }),
        ).resolves.toEqual({ version: 1 });
    });
});
