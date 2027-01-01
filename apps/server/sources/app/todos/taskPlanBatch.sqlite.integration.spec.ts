import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaskResourceClientV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { planTodoRemovalV1 } from '@happier-dev/protocol/todos/todoRemovalV1';
import { TASK_RESOURCE_DELETE_SUFFIX_V1, TaskPlanBatchSuccessV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { createTodoItemV1, transitionTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { taskRoutes } from '@/app/api/routes/todos/taskRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { createDiscussion } from '@/app/discussions/mutations';
import { getDiscussion } from '@/app/discussions/queries';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

const indexKey = 'todo.index';
const taskKey = (id: string) => 'todo.' + id;
const todo = (id: string, title: string) => createTodoItemV1({ id, title }, 1);
const plain = (value: unknown) => ({ t: 'plain' as const, v: value });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const headersFor = (id: string) => ({ 'x-test-user-id': id });
const authentication = createPresentUserSessionAccessAuthentication();

async function seedLegacyTasks(todos: readonly ReturnType<typeof todo>[]) {
    const owner = await createEnrolledE2eeFixtureAccount();
    await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At: null } });
    const switchedAt = new Date();
    const legacy = makeCipher(owner, null);
    const headers = { ...headersFor(owner.id),
        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
    const mutations = await Promise.all(todos.map(async task => ({
        key: taskKey(task.id), version: -1, value: await legacy.seal(task),
    })));
    return {
        headers, legacy, mutations, owner,
        current: makeCipher(owner, switchedAt),
        async switchWrites() {
            await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At: switchedAt } });
        },
        readStored: (taskId: string) => db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId: owner.id, key: taskKey(taskId) } },
        }),
    };
}

async function seedPlan(partCount: number) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const rootId = crypto.randomUUID();
    const partIds = Array.from({ length: partCount }, (_, index) => rootId + '-' + index);
    const newPartId = rootId + '-new';
    const index = { undoneOrder: [rootId, ...partIds], completedOrder: [] };
    const initial = [
        { key: taskKey(rootId), value: encode(plain(todo(rootId, 'Reviewed plan'))) },
        ...partIds.map(id => ({ key: taskKey(id), value: encode(plain({ id, title: 'Reviewed part' })) })),
        { key: indexKey, value: encode(plain(index)) },
    ];
    await db.userKVStore.createMany({ data: initial.map(row => ({ ...row, accountId: owner.id, version: 1 })) });

    const payload = {
        writes: [
            { taskId: rootId, expectedVersion: 1, content: plain(todo(rootId, 'Revised plan')) },
            { taskId: newPartId, expectedVersion: -1, content: plain(todo(newPartId, 'New part')) },
        ],
        index: { expectedVersion: 1, value: encode(plain({ undoneOrder: [rootId, newPartId], completedOrder: [] })).toString('base64') },
        removals: partIds.map(taskId => ({ taskId, expectedVersion: 1 })),
    };
    const readRows = () => db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
    return { owner, partIds, newPartId, rootId, payload, readRows };
}

function makeCipher(account: Awaited<ReturnType<typeof createEnrolledE2eeFixtureAccount>>, accountScopedWriteV2At: Date | null) {
    return createAccountKvCipher({
        mode: 'e2ee', material: account.cliEncryption, dataKeyCipher: key => ({
            seal: async value => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
            open: value => openSessionDataKeyBundleV0(decodeBase64(value), key),
        }),
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
    });
}

describe('Task plan batch', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-plan-batch-', initAuth: true, initEncrypt: true, initFiles: true,
            env: {
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
            },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['create', 'index'] as const)('refuses encrypted %s content for a plain Account before storing anything', async target => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const index = { undoneOrder: ['job'], completedOrder: [] };
        const validTask = plain(todo('job', 'Job'));
        const encrypted = (value: unknown) => ({ t: 'encrypted', c: encode(value).toString('base64') });
        await withAuthenticatedTestApp(taskRoutes, async app => {
            const reply = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload: {
                writes: [{ taskId: 'job', expectedVersion: -1, content: target === 'create' ? encrypted(validTask) : validTask }],
                index: { expectedVersion: -1,
                    value: encode(target === 'index' ? encrypted(plain(index)) : plain(index)).toString('base64') },
                removals: [],
            } });
            expect(reply.statusCode, reply.body).toBe(400);
            expect(reply.json()).toEqual({ error: 'task_encryption_mode_mismatch' });
        });
        expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it('refuses a legacy ciphertext body that would become a plain row after unwrapping', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At: null } });
        const cipher = makeCipher(owner, null);
        await withAuthenticatedTestApp(taskRoutes, async app => {
            const reply = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload: {
                writes: [{ taskId: 'job', expectedVersion: -1,
                    content: { t: 'encrypted', c: encode(plain(todo('job', 'Job'))).toString('base64') } }],
                index: { expectedVersion: -1, value: await cipher.seal({ undoneOrder: ['job'], completedOrder: [] }) },
                removals: [],
            } });
            expect(reply.statusCode, reply.body).toBe(400);
            expect(reply.json()).toEqual({ error: 'task_encryption_mode_mismatch' });
        });
        expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it('refuses to unwrap a bare JSON index over an existing raw encrypted index', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At: null } });
        const headers = { ...headersFor(owner.id),
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
        const before = await makeCipher(owner, null).seal({ undoneOrder: ['job'], completedOrder: [] });
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const seeded = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                mutations: [{ key: indexKey, version: -1, value: before }],
            } });
            expect(seeded.statusCode, seeded.body).toBe(200);
            const c = encode({ undoneOrder: ['forged'], completedOrder: [] }).toString('base64');
            const batch = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                writes: [], removals: [],
                index: { expectedVersion: 0, value: encode({ t: 'encrypted', c }).toString('base64') },
            } });
            const index = await app.inject({ method: 'GET', url: '/v1/kv/' + indexKey, headers });
            expect({ status: batch.statusCode, body: batch.json(), index: index.json() }).toMatchObject({
                status: 400, body: { error: 'task_encryption_mode_mismatch' }, index: { version: 0, value: before },
            });
        });
    });

    it.each(['raw', 'missing', 'deleted', 'envelope', 'v2'] as const)('saves a revised plan with a %s encrypted Account index', async representation => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const accountScopedWriteV2At = representation === 'v2' ? new Date() : null;
        await db.account.update({ where: { id: owner.id }, data: { accountScopedWriteV2At } });
        const cipher = makeCipher(owner, accountScopedWriteV2At);
        const headers = { ...headersFor(owner.id),
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
        const beforeIndex = { undoneOrder: ['job', 'removed'], completedOrder: [] };
        const afterIndex = { undoneOrder: ['added', 'job'], completedOrder: [] };

        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const client = (account: typeof owner) => {
                const accountCipher = makeCipher(account, accountScopedWriteV2At);
                return createTaskResourceClientV1({
                    accountId: account.id, requireCurrent() {},
                    request: async ({ method, path, body }) => {
                        const reply = await app.inject({ method, url: path, headers: {
                            ...headersFor(account.id), ...(body === undefined ? {} : { 'content-type': 'application/json' }),
                        }, payload: body === undefined ? undefined : JSON.stringify(body) });
                        return { status: reply.statusCode, body: reply.json() };
                    },
                    crypto: {
                        randomBytes,
                        openAccount: accountCipher.open,
                        sealAccount: accountCipher.sealEncrypted,
                        openKey: envelope => account.openDataKey(decodeBase64(envelope), 'task'),
                        seal: async (value, key) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
                        open: async (value, key) => {
                            const opened = await openSessionDataKeyBundleV0(decodeBase64(value), key);
                            if (opened.status !== 'authenticated') throw new Error('Task ciphertext did not open');
                            return opened.value;
                        },
                    },
                });
            };
            const taskClient = client(owner);
            const address = (taskId: string) => ({ ownerAccountId: owner.id, taskId });
            const original = [
                { key: indexKey, value: representation === 'envelope'
                    ? encode({ t: 'encrypted', c: await cipher.sealEncrypted(beforeIndex) }).toString('base64')
                    : await cipher.seal(beforeIndex) },
                { key: taskKey('job'), value: await cipher.seal(todo('job', 'Original job')) },
                { key: taskKey('removed'), value: await cipher.seal(todo('removed', 'Original part')) },
            ];
            const seeded = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                mutations: original.filter(row => row.key !== indexKey || representation !== 'missing').map(row => ({ ...row, version: -1 })),
            } });
            expect(seeded.statusCode, seeded.body).toBe(200);
            const readKv = async (key: string) => {
                const response = await app.inject({ method: 'GET', url: '/v1/kv/' + key, headers });
                expect(response.statusCode, response.body).toBe(200);
                return response.json<{ value: string; version: number }>();
            };
            let indexVersion = -1;
            if (representation !== 'missing') {
                const current = await readKv(indexKey);
                expect(await cipher.open(current.value)).toEqual({ value: beforeIndex });
                indexVersion = current.version;
                if (representation === 'deleted') {
                    const deleted = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                        mutations: [{ key: indexKey, version: indexVersion, value: null }],
                    } });
                    expect(deleted.statusCode, deleted.body).toBe(200);
                    indexVersion = deleted.json<{ results: { version: number }[] }>().results[0]!.version;
                }
            }
            const root = await taskClient.save(await taskClient.read(address('job')), todo('job', 'Edited by PUT'));

            expect(await taskClient.savePlanBatch({
                root, checks: [], index: { value: afterIndex, version: indexVersion },
                writes: [{ todo: todo('job', 'Revised job'), current: root }, { todo: todo('added', 'New part') }],
                removals: [{ taskId: 'removed', expectedVersion: 0, changes: [] }],
            })).toMatchObject({ success: true });
            const index = await readKv(indexKey);
            expect(index.version).toBe(indexVersion + 1);
            expect(await cipher.open(index.value)).toEqual({ value: afterIndex });
            const bytes = decodeBase64(index.value);
            if (representation === 'envelope' || representation === 'v2') {
                expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({ t: 'encrypted' });
            } else {
                expect(bytes[0]).toBe(0);
                const reordered = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                    mutations: [{ key: indexKey, version: index.version, value: await cipher.seal(beforeIndex) }],
                } });
                expect(reordered.statusCode, reordered.body).toBe(200);
            }
            expect((await taskClient.read(address('job'))).todo.title).toBe('Revised job');
            await expect(taskClient.read(address('removed'))).rejects.toMatchObject({ code: 'task_not_found' });

            if (representation === 'raw') {
                const added = address('added');
                const stored = await readKv(taskKey(added.taskId));
                expect(await cipher.open(stored.value)).toMatchObject({ value: { title: 'New part' } });
                const newTask = await taskClient.read(added);
                expect(newTask.todo.title).toBe('New part');
                const edited = await taskClient.save(newTask, { ...newTask.todo, title: 'Edited new part' });
                // Personal Session links use ordinary Account KV CAS even on a Task-capable Home.
                const linked = { ...edited.todo,
                    linkedSessions: { 'linked-session': { title: 'Linked Session', linkedAt: 1,
                        session: { serverId: 'home', accountId: owner.id, sessionId: 'linked-session' } } } };
                const ordinaryEdit = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                    mutations: [{ key: taskKey(added.taskId), version: edited.resource.version, value: await cipher.seal(linked) }],
                } });
                expect(ordinaryEdit.statusCode, ordinaryEdit.body).toBe(200);
                const current = await taskClient.read(added);
                expect(current.todo.linkedSessions).toEqual(linked.linkedSessions);

                const reader = await createEnrolledE2eeFixtureAccount();
                await makeShareEligibleForTest(owner.id, reader.id);
                const key = randomBytes(32);
                const shared = await app.inject({ method: 'PUT', url: '/v1/tasks/' + owner.id + '/added/grants',
                    headers, payload: { principal: { kind: 'account', accountId: reader.id }, accessLevel: 'view',
                        promotion: {
                            expectedVersion: current.resource.version,
                            content: { t: 'encrypted', k: 'task', c: encodeBase64(await sealSessionDataKeyBundleV0(current.storedTodo, key)) },
                            ownerKeyEnvelope: await sealEnrolledRecipientKey(owner.id, key, 'task'),
                            recipientKeyEnvelopes: [await sealEnrolledRecipientKey(reader.id, key, 'task')],
                        },
                    } });
                expect(shared.statusCode, shared.body).toBe(200);
                const viewer = client(reader);
                expect((await viewer.read(added)).todo.title).toBe('Edited new part');
                await taskClient.remove(await taskClient.read(added), []);
                await expect(viewer.read(added)).rejects.toMatchObject({ code: 'task_not_found' });
            }
        });
    });

    it('applies a qualified edit with the same authority as PUT and leaves the caller in charge of their creates and index', async () => {
        const { owner: editor, rootId: taskId, payload } = await seedPlan(0);
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = taskKey(taskId);
        const foreign = await db.userKVStore.create({ data: {
            accountId: owner.id, key, value: encode(plain(todo(taskId, 'Foreign original'))), version: 1,
        } });
        await db.taskGrant.createMany({ data: [
            { taskId: foreign.id, principalKind: 'account', accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id },
            { taskId: foreign.id, principalKind: 'account', accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id },
        ] });
        const address = { taskId, ownerAccountId: owner.id };
        const revised = { expectedVersion: 2, content: plain(todo(taskId, 'Qualified batch edit')) };
        const taskUrl = '/v1/tasks/' + owner.id + '/' + taskId;
        const request = { ...payload, writes: [{ ...address, ...revised }, payload.writes[1]!] };
        const indexBefore = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: editor.id, key: indexKey } } });

        await withAuthenticatedTestApp(taskRoutes, async app => {
            const put = await app.inject({ method: 'PUT', url: taskUrl, headers: headersFor(editor.id),
                payload: { expectedVersion: 1, content: plain(todo(taskId, 'Single PUT edit')) } });
            expect(put.statusCode, put.body).toBe(200);
            for (const actor of [viewer, outsider]) {
                const headers = headersFor(actor.id);
                const denied = await app.inject({ method: 'PUT', url: taskUrl, headers, payload: revised });
                expect(denied.statusCode, denied.body).toBe(404);
                const batch = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                    ...request, writes: [{ ...address, ...revised }], index: { ...request.index, expectedVersion: -1 },
                } });
                expect(batch.statusCode, batch.body).toBe(denied.statusCode);
                expect(batch.json()).toEqual({ ...denied.json(), key });
            }
            const headers = headersFor(editor.id);
            const removal = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                ...request, writes: [], removals: [{ ...address, expectedVersion: 2 }],
            } });
            expect(removal.statusCode, removal.body).toBe(404);
            expect(removal.json()).toEqual({ error: 'task_not_found', key });
            const creation = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                ...request, writes: [{ ...payload.writes[1]!, ownerAccountId: owner.id }],
            } });
            expect(creation.statusCode, creation.body).toBe(404);
            expect(creation.json()).toEqual({ error: 'task_not_found', key: taskKey(payload.writes[1]!.taskId) });
            const duplicate = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                ...request, writes: [payload.writes[0]!, { ...payload.writes[0]!, ownerAccountId: editor.id }],
            } });
            expect(duplicate.statusCode, duplicate.body).toBe(400);
            expect(duplicate.json()).toEqual({ error: 'task_invalid_content' });
            expect(await db.userKVStore.findUnique({ where: { id: indexBefore.id } })).toEqual(indexBefore);

            const applied = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: request });
            expect(applied.statusCode, applied.body).toBe(200);
            expect(applied.json()).toEqual({ success: true, results: [
                { key, ownerAccountId: owner.id, version: 3 },
                { key: taskKey(payload.writes[1]!.taskId), version: 0 },
                { key: indexKey, version: 2 },
            ] });
            const read = await app.inject({ method: 'GET', url: taskUrl, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ version: 3, content: revised.content });
        });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: editor.id, key } } })).toMatchObject({ version: 1 });
        expect(await db.userKVStore.count({ where: { accountId: editor.id, key: taskKey(payload.writes[1]!.taskId), version: 0 } })).toBe(1);
        expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(1);
    });

    it('refuses aliases returned by a database with padded key comparisons', async () => {
        const { owner, rootId, payload, readRows } = await seedPlan(0);
        const headers = headersFor(owner.id);
        const url = '/v1/tasks/batch';
        const before = await readRows();
        const transaction = db.$transaction;
        // Model MySQL's PAD SPACE only at the database lookup boundary. The transaction,
        // grants and CAS remain real, including the rollback after an alias is refused.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [(tx: Tx) => callback(new Proxy(tx, { get(inner, property) {
                if (property !== 'userKVStore') return Reflect.get(inner, property);
                const delegate = inner.userKVStore;
                return new Proxy(delegate, { get(model, method) {
                    if (method === 'findUnique') return new Proxy(model.findUnique, { apply(find, calledOn, [query]) {
                        const pair = query.where.accountId_key;
                        return Reflect.apply(find, calledOn, [pair ? { ...query, where: {
                            ...query.where, accountId_key: { ...pair, key: pair.key.trimEnd() },
                        } } : query]);
                    } });
                    if (method === 'findFirst') return new Proxy(model.findFirst, { apply(find, calledOn, [query]) {
                        const key = query.where?.key;
                        return Reflect.apply(find, calledOn, [typeof key === 'string' ? { ...query, where: {
                            ...query.where, key: key.trimEnd(),
                        } } : query]);
                    } });
                    return Reflect.get(model, method);
                } });
            } })), ...args.slice(1)]);
        } });
        try {
            await withAuthenticatedTestApp(taskRoutes, async app => {
                for (const taskId of [rootId + ' ', 'index ']) {
                    const refused = await app.inject({ method: 'POST', url, headers, payload: {
                        ...payload, removals: [{ taskId, expectedVersion: 2 }],
                    } });
                    expect(refused.statusCode, refused.body).toBe(404);
                    expect(refused.json()).toEqual({ error: 'task_not_found', key: taskKey(taskId) });
                    expect(await readRows()).toEqual(before);
                }
                const accepted = await app.inject({ method: 'POST', url, headers, payload });
                expect(accepted.statusCode, accepted.body).toBe(200);
            });
        } finally {
            db.$transaction = transaction;
        }
    });

    it('changes mixed Task and index rows in the same order as plain KV', async () => {
        const seed = async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.userKVStore.createMany({ data: [
                { accountId: owner.id, key: 'todo.a', value: encode(plain(todo('a', 'First'))), version: 1 },
                { accountId: owner.id, key: indexKey, value: encode(plain({ undoneOrder: ['a'], completedOrder: [] })), version: 1 },
                { accountId: owner.id, key: 'todo.z', value: encode(plain(todo('z', 'Last'))), version: 1 },
            ] });
            return owner.id;
        };
        const firstOwner = await seed();
        const secondOwner = await seed();
        const index = { expectedVersion: 1, value: encode(plain({ undoneOrder: ['a', 'b', 'z'], completedOrder: [] })).toString('base64') };
        const writes = [
            { taskId: 'z', expectedVersion: 1, content: plain(todo('z', 'Last changed')) },
            { taskId: 'b', expectedVersion: -1, content: plain(todo('b', 'New')) },
            { taskId: 'a', expectedVersion: 1, content: plain(todo('a', 'First changed')) },
        ];
        await db.$executeRawUnsafe('CREATE TABLE task_plan_write_order (accountId TEXT, key TEXT)');
        for (const event of ['INSERT', 'UPDATE'] as const) {
            await db.$executeRawUnsafe(`CREATE TRIGGER task_plan_order_${event} AFTER ${event} ON UserKVStore
                BEGIN INSERT INTO task_plan_write_order VALUES (NEW.accountId, NEW.key); END`);
        }
        try {
            await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
                const direct = await app.inject({ method: 'POST', url: '/v1/kv',
                    headers: { ...headersFor(firstOwner), 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                    payload: { mutations: [{ key: indexKey, version: index.expectedVersion, value: index.value }, ...writes.map(write => ({
                        key: taskKey(write.taskId), version: write.expectedVersion, value: encode(write.content).toString('base64'),
                    }))] },
                });
                expect(direct.statusCode, direct.body).toBe(200);
                const batch = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(secondOwner),
                    payload: { index, writes, removals: [] },
                });
                expect(batch.statusCode, batch.body).toBe(200);
            });
            const rows = await db.$queryRaw<Array<{ accountId: string; key: string }>>`SELECT accountId, key FROM task_plan_write_order ORDER BY rowid`;
            const order = (accountId: string) => rows.filter(row => row.accountId === accountId).map(row => row.key);
            expect(order(firstOwner)).toEqual(['todo.a', 'todo.b', indexKey, 'todo.z']);
            expect(order(secondOwner)).toEqual(order(firstOwner));
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER task_plan_order_INSERT');
            await db.$executeRawUnsafe('DROP TRIGGER task_plan_order_UPDATE');
            await db.$executeRawUnsafe('DROP TABLE task_plan_write_order');
        }
    });

    it('answers an owner-only DELETE refusal while the database cannot start a transaction', async () => {
        const { owner, rootId } = await seedPlan(0);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(taskRoutes, async app => {
            const url = '/v1/tasks/' + owner.id + '/' + rootId + TASK_RESOURCE_DELETE_SUFFIX_V1;
            const payload = { expectedVersion: 1, changes: [] };
            const transaction = db.$transaction;
            db.$transaction = new Proxy(transaction, { apply() { throw new Error('transaction unavailable'); } });
            try {
                const denied = await app.inject({ method: 'DELETE', url, headers: headersFor(outsider.id), payload });
                expect(denied.statusCode, denied.body).toBe(404);
                expect(denied.json()).toEqual({ error: 'task_not_found' });
            } finally {
                db.$transaction = transaction;
            }
            const deleted = await app.inject({ method: 'DELETE', url, headers: headersFor(owner.id), payload });
            expect(deleted.statusCode, deleted.body).toBe(200);
        });
    });

    it('applies nothing when one of five reviewed parts has since started through Task PUT', async () => {
        const { owner, partIds, payload, readRows } = await seedPlan(5);
        const headers = headersFor(owner.id);

        await withAuthenticatedTestApp(taskRoutes, async app => {
            const started = await app.inject({
                method: 'PUT', url: '/v1/tasks/' + owner.id + '/' + partIds[3], headers,
                payload: { expectedVersion: 1, content: plain(transitionTodoItemV1(todo(partIds[3], 'Reviewed part'), 'started', 2)) },
            });
            expect(started.statusCode).toBe(200);
            const before = await readRows();
            const cursorBefore = await db.accountChange.findMany({ where: { accountId: owner.id }, orderBy: { entityId: 'asc' } });

            const revised = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload });

            expect(revised.statusCode).toBe(409);
            expect(revised.json()).toMatchObject({ error: 'task_version_conflict', key: taskKey(partIds[3]) });
            expect(await readRows()).toEqual(before);
            expect(await db.accountChange.findMany({ where: { accountId: owner.id }, orderBy: { entityId: 'asc' } }))
                .toEqual(cursorBefore);
        });
    });

    it('moves a retained child up with a plan revision and rolls back a stale graph change', async () => {
        const { owner, rootId, partIds: [phaseId], newPartId, payload, readRows } = await seedPlan(1);
        const childId = rootId + '-kept';
        const phase = { todo: { ...todo(phaseId, 'Old phase'), group: true as const, parentId: rootId }, version: 1 };
        const child = { todo: { ...todo(childId, 'Retained child'), parentId: phaseId }, version: 1 };
        await db.userKVStore.update({
            where: { accountId_key: { accountId: owner.id, key: taskKey(phaseId) } },
            data: { value: encode(plain(phase.todo)) },
        });
        await db.userKVStore.create({ data: {
            accountId: owner.id, key: taskKey(childId), version: child.version, value: encode(plain(child.todo)),
        } });
        const order = (ids: string[]) => encode(plain({ undoneOrder: ids, completedOrder: [] }));
        await db.userKVStore.update({
            where: { accountId_key: { accountId: owner.id, key: indexKey } },
            data: { value: order([rootId, phaseId, childId]) },
        });
        const nextOrder = order([rootId, childId, newPartId]);
        const { changes } = await planTodoRemovalV1(owner.id, [
            { todo: todo(rootId, 'Reviewed plan'), version: 1 }, phase, child,
        ], phase, []);
        const graphChanges = changes.map(({ todo: edited, version }) => ({
            taskId: edited.id, expectedVersion: version, content: plain(edited),
        }));
        const before = await readRows();
        await withAuthenticatedTestApp(taskRoutes, async app => {
            const apply = (changes: typeof graphChanges, writes = payload.writes) => app.inject({
                method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id),
                payload: {
                    writes, index: { ...payload.index, value: nextOrder.toString('base64') },
                    removals: [{ taskId: phaseId, expectedVersion: phase.version, changes }],
                },
            });
            const stale = await apply(graphChanges.map(change => ({ ...change, expectedVersion: 0 })));
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'task_version_conflict', key: taskKey(phaseId) });
            expect(await readRows()).toEqual(before);

            const duplicate = await apply(graphChanges, [
                ...payload.writes, { taskId: childId, expectedVersion: child.version, content: plain(child.todo) },
            ]);
            expect(duplicate.statusCode, duplicate.body).toBe(400);
            expect(await readRows()).toEqual(before);

            const revised = await apply(graphChanges);
            expect(revised.statusCode, revised.body).toBe(200);
            const rows = await readRows();
            expect(rows.find(row => row.key === taskKey(phaseId))).toMatchObject({ version: 2, value: null });
            const retained = rows.find(row => row.key === taskKey(childId));
            expect(retained?.version).toBe(2);
            expect(JSON.parse(Buffer.from(retained!.value!).toString())).toMatchObject(plain({ parentId: rootId }));
            const index = rows.find(row => row.key === indexKey);
            expect(index?.version).toBe(2);
            expect(Buffer.from(index!.value!)).toEqual(nextOrder);
        });
    });

    it('retires the shared Task and its Discussion while updating Tasks and the private index', async () => {
        const { owner, partIds: [taskId], payload, rootId, newPartId } = await seedPlan(1);
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key: taskKey(taskId) } } });
        await db.taskGrant.create({ data: {
            taskId: row.id, principalKind: 'account', accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const message = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Task discussion' }] };
        const discussion = await createDiscussion({ actorAccountId: owner.id, authentication, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: crypto.randomUUID(),
            titleContent: plain({ v: 1, title: 'Shared part' }),
            anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } },
            firstMessage: { localId: crypto.randomUUID(), content: plain(message), authoredContent: message, mentionedAccountIds: [] },
        }) });
        if (!discussion.ok) throw new Error(discussion.error);
        const discussionId = discussion.value.discussion.id;

        await withAuthenticatedTestApp(taskRoutes, async app => {
            const url = '/v1/tasks/' + owner.id + '/' + taskId;
            expect((await app.inject({ method: 'GET', url, headers: headersFor(reader.id) })).statusCode).toBe(200);
            expect(await getDiscussion({ discussionId, actorAccountId: reader.id, authentication })).toMatchObject({ ok: true });

            const revised = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload });

            expect(revised.statusCode).toBe(200);
            expect(revised.json()).toEqual({ success: true, results: [
                { key: taskKey(rootId), version: 2 },
                { key: taskKey(newPartId), version: 0 },
                { key: indexKey, version: 2 },
                { key: taskKey(taskId), version: 2 },
            ] });
            expect((await app.inject({ method: 'GET', url, headers: headersFor(reader.id) })).statusCode).toBe(404);
            expect(await getDiscussion({ discussionId, actorAccountId: reader.id, authentication })).toEqual({
                ok: false, error: 'discussion_not_found',
            });
        });

        expect(await db.taskGrant.count({ where: { taskId: row.id } })).toBe(0);
        expect(await db.userKVStore.findUnique({ where: { id: row.id } })).toMatchObject({ version: 2, value: null });
        const index = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key: indexKey } } });
        expect(Buffer.from(index.value!)).toEqual(Buffer.from(payload.index.value, 'base64'));
        const readerChanges = await db.accountChange.findMany({ where: { accountId: reader.id } });
        expect(readerChanges).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'kv', entityId: 'task:' + owner.id + ':' + taskId }),
            expect.objectContaining({ kind: 'discussion', entityId: discussionId }),
        ]));
        expect(readerChanges.some(change => change.entityId === indexKey)).toBe(false);
    });

    it('fits a revision above the former Account KV row cap in a single request', async () => {
        const { owner, partIds, payload, readRows } = await seedPlan(1);
        const additions = Array.from({ length: 101 }, () => {
            const taskId = crypto.randomUUID();
            return { taskId, expectedVersion: -1, content: plain(todo(taskId, 'Added part')) };
        });
        const revised = { ...payload, writes: [...payload.writes, ...additions], index: {
            ...payload.index, value: encode(plain({
                undoneOrder: [...payload.writes.map(write => write.taskId), ...additions.map(write => write.taskId)], completedOrder: [],
            })).toString('base64'),
        } };
        await withAuthenticatedTestApp(taskRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload: revised });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().results).toHaveLength(revised.writes.length + revised.removals.length + 1);
        });
        const rows = await readRows();
        expect(rows.filter(row => row.value !== null)).toHaveLength(revised.writes.length + 1);
        expect(rows.find(row => row.key === taskKey(partIds[0]!))).toMatchObject({ version: 2, value: null });
    });

    it('removes every recipient envelope of a promoted E2EE Task', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const reader = await createEnrolledE2eeFixtureAccount();
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        const cipher = createAccountKvCipher({
            mode: 'e2ee', material: owner.cliEncryption, dataKeyCipher: key => ({
                seal: async value => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
                open: value => openSessionDataKeyBundleV0(decodeBase64(value), key),
            }),
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
        });
        const taskId = crypto.randomUUID();
        const taskDataKey = randomBytes(32);
        const content = { t: 'encrypted' as const, k: 'task' as const,
            c: encodeBase64(await sealSessionDataKeyBundleV0(todo(taskId, 'Shared encrypted part'), taskDataKey)) };
        const { id: rowId } = await db.userKVStore.create({
            data: { accountId: owner.id, key: taskKey(taskId), value: encode(content), version: 3 },
        });
        await db.taskGrant.create({ data: {
            taskId: rowId, principalKind: 'account', accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const recipients = await Promise.all([owner.id, reader.id].map(async recipientAccountId => {
            const sealed = await sealEnrolledRecipientKey(recipientAccountId, taskDataKey, 'task');
            return { taskId: rowId, recipientAccountId, encryptedDataKey: decodeBase64(sealed.encryptedDataKey),
                recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint };
        }));
        await db.taskKeyEnvelope.createMany({ data: recipients });
        await db.userKVStore.create({ data: { accountId: owner.id, key: indexKey, version: 3,
            value: decodeBase64(await cipher.seal({ undoneOrder: [taskId], completedOrder: [] })) } });

        await withAuthenticatedTestApp(taskRoutes, async app => {
            const url = '/v1/tasks/' + owner.id + '/' + taskId;
            const before = await app.inject({ method: 'GET', url, headers: headersFor(reader.id) });
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json()).toMatchObject({ content, encryptedDataKey: encodeBase64(recipients[1]!.encryptedDataKey) });

            const revised = await app.inject({
                method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload: {
                    writes: [], removals: [{ taskId, expectedVersion: 3 }],
                    index: { expectedVersion: 3, value: await cipher.seal({ undoneOrder: [], completedOrder: [] }) },
                },
            });

            expect(revised.statusCode, revised.body).toBe(200);
            expect((await app.inject({ method: 'GET', url, headers: headersFor(reader.id) })).statusCode).toBe(404);
        });
        expect(await db.taskKeyEnvelope.count({ where: { taskId: rowId } })).toBe(0);
    });

    it('saves and reopens a private Task across the Account write format change', async () => {
        const original = todo('job', 'Original');
        const fixture = await seedLegacyTasks([original]);
        const { headers, legacy, current, mutations, owner, readStored } = fixture;
        const url = '/v1/tasks/' + owner.id + '/job';
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const seeded = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: { mutations } });
            expect(seeded.statusCode, seeded.body).toBe(200);
            const put = (expectedVersion: number, content: unknown) =>
                app.inject({ method: 'PUT', url, headers, payload: { expectedVersion, content } });

            const beforeSwitch = { ...original, title: 'Before switch' };
            const raw = await legacy.sealEncrypted(beforeSwitch);
            const legacySave = await put(0, { t: 'encrypted', c: raw });
            expect(legacySave.statusCode, legacySave.body).toBe(200);
            expect(TaskResourceV1Schema.parse(legacySave.json()).version).toBe(1);
            const legacyRow = await readStored('job');
            expect(legacyRow.value).toEqual(decodeBase64(raw));
            expect(await legacy.open(encodeBase64(legacyRow.value!))).toEqual({ value: beforeSwitch });

            const premature = await put(1, { t: 'encrypted', c: await current.sealEncrypted(beforeSwitch) });
            expect(premature.statusCode, premature.body).toBe(400);
            expect((await readStored('job')).value).toEqual(legacyRow.value);

            await fixture.switchWrites();
            const stale = await put(1, { t: 'encrypted', c: raw });
            expect(stale.statusCode, stale.body).toBe(400);
            expect(stale.json()).toEqual({ error: 'task_encryption_mode_mismatch' });
            expect((await readStored('job')).version).toBe(1);
            const checkSave = async (version: number, title: string) => {
                const task = { ...beforeSwitch, title };
                const content = { t: 'encrypted', c: await current.sealEncrypted(task) };
                const saved = await put(version, content);
                expect(saved.statusCode, saved.body).toBe(200);
                const result = TaskResourceV1Schema.parse(saved.json());
                expect(result).toMatchObject({ version: version + 1, content });
                const row = await readStored('job');
                expect(row).toMatchObject({ id: legacyRow.id, version: version + 1 });
                expect(JSON.parse(new TextDecoder().decode(row.value!))).toEqual(content);
                expect(await current.open(encodeBase64(row.value!))).toEqual({ value: task });
                const reopened = await app.inject({ method: 'GET', url, headers });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(TaskResourceV1Schema.parse(reopened.json())).toEqual(result);
                expect(await current.open(content.c)).toEqual({ value: task });
            };
            await checkSave(1, 'After switch');

            for (const content of [{ t: 'encrypted', c: raw }, plain(original)]) {
                const refused = await put(2, content);
                expect(refused.statusCode, refused.body).toBe(400);
                expect(refused.json()).toEqual({ error: 'task_encryption_mode_mismatch' });
                expect((await readStored('job')).version).toBe(2);
            }
            await checkSave(2, 'Edited again');
        });
    });

    it('updates raw private Tasks in a plan edit and a removal rewrite', async () => {
        const root = todo('root', 'Plan');
        const removed = todo('removed', 'Old part');
        const waiter = { ...todo('waiter', 'Waiting part'), blockedBy: ['removed'] };
        const fixture = await seedLegacyTasks([root, removed, waiter]);
        const { headers, legacy, current, mutations, owner, readStored } = fixture;
        const previousIndex = { undoneOrder: [root.id, removed.id, waiter.id], completedOrder: [] };
        const revisedIndex = { undoneOrder: [root.id, waiter.id], completedOrder: [] };
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const seeded = await app.inject({ method: 'POST', url: '/v1/kv', headers, payload: {
                mutations: [...mutations, { key: indexKey, version: -1, value: await legacy.seal(previousIndex) }],
            } });
            expect(seeded.statusCode, seeded.body).toBe(200);
            await fixture.switchWrites();
            const { changes } = await planTodoRemovalV1(owner.id,
                [root, removed, waiter].map(todo => ({ todo, version: 0 })), { todo: removed, version: 0 }, []);
            expect(changes.map(change => change.todo.id)).toEqual(['waiter']);
            const revised = { ...root, title: 'Revised plan' };
            const content = async (task: typeof root) => ({ t: 'encrypted', c: await current.sealEncrypted(task) });
            const reply = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers, payload: {
                writes: [{ taskId: root.id, expectedVersion: 0, content: await content(revised) }],
                index: { expectedVersion: 0, value: await current.seal(revisedIndex) },
                removals: [{ taskId: removed.id, expectedVersion: 0, changes: await Promise.all(changes.map(async change => ({
                    taskId: change.todo.id, expectedVersion: change.version, content: await content(change.todo),
                }))) }],
            } });
            expect(reply.statusCode, reply.body).toBe(200);
            expect(TaskPlanBatchSuccessV1Schema.parse(reply.json()).success).toBe(true);
            const index = await readStored('index');
            expect(index.version).toBe(1);
            expect(JSON.parse(new TextDecoder().decode(index.value!))).toMatchObject({ t: 'encrypted' });
            expect(await current.open(encodeBase64(index.value!))).toEqual({ value: revisedIndex });
            expect(await readStored(removed.id)).toMatchObject({ value: null, version: 1 });
            for (const task of [revised, changes[0]!.todo]) {
                const row = await readStored(task.id);
                expect(row.version).toBe(1);
                expect(JSON.parse(new TextDecoder().decode(row.value!))).toMatchObject({ t: 'encrypted' });
                expect(await current.open(encodeBase64(row.value!))).toEqual({ value: task });
            }
        });
    });

    it('rolls back earlier writes and removals when storage fails during the middle removal', async () => {
        const { owner, partIds, payload, readRows } = await seedPlan(3);
        const middle = await db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId: owner.id, key: taskKey(partIds[1]) } },
        });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const row of await readRows()) {
            if (!partIds.some(id => row.key === taskKey(id))) continue;
            await db.taskGrant.create({ data: {
                taskId: row.id, principalKind: 'account', accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
        }
        // The trigger is installed only in the disposable SQLite harness, at the real storage boundary.
        expect(middle.id).toMatch(/^[a-zA-Z0-9_-]+$/);
        await db.$executeRawUnsafe(`
            CREATE TRIGGER fail_plan_middle_removal BEFORE DELETE ON TaskGrant
            WHEN OLD.taskId = '${middle.id}'
            BEGIN SELECT RAISE(ABORT, 'forced plan removal failure'); END
        `);
        try {
            const before = await readRows();
            const grants = await db.taskGrant.findMany({ where: { accountId: reader.id }, orderBy: { taskId: 'asc' } });
            await withAuthenticatedTestApp(taskRoutes, async app => {
                const revised = await app.inject({ method: 'POST', url: '/v1/tasks/batch', headers: headersFor(owner.id), payload });
                expect(revised.statusCode).toBe(500);
            });
            expect(await readRows()).toEqual(before);
            expect(await db.taskGrant.findMany({ where: { accountId: reader.id }, orderBy: { taskId: 'asc' } })).toEqual(grants);
            expect(await db.accountChange.count({ where: { accountId: { in: [owner.id, reader.id] } } })).toBe(0);
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_plan_middle_removal');
        }
    });
});
