import { randomBytes } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { InternalTaskCreateOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { kvRoutes } from '../kv/kvRoutes';
import { taskRoutes } from './taskRoutes';

type Mode = 'plain' | 'e2ee';
type StoredRow = { key: string; value: string | null; version: number };

async function signedInAccount(mode: Mode) {
    const { id } = await db.account.create({ data: mode === 'e2ee'
        ? { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } : { encryptionMode: 'plain' }, select: { id: true } });
    const token = await auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    return { id, mode, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) } };
}

/** One signed-in device: its Account's KV and Task routes over HTTP. Only the client's cipher is a stand-in; the Home never opens it. */
function device(baseUrl: string, account: Awaited<ReturnType<typeof signedInAccount>>) {
    const scope = { serverId: 'home', accountId: account.id };
    const state = { dropReply: false, longestUrl: 0 };
    const flip = (bytes: Uint8Array) => bytes.map(byte => byte ^ 0xff);
    const seal = (value: unknown) => privacyKit.encodeBase64(flip(new TextEncoder().encode(JSON.stringify(value))));
    const openSealed = (value: string) => JSON.parse(new TextDecoder().decode(flip(privacyKit.decodeBase64(value)))) as unknown;
    const encode = (value: unknown) => privacyKit.encodeBase64(new TextEncoder().encode(JSON.stringify(
        account.mode === 'plain' ? { t: 'plain', v: value } : { t: 'encrypted', c: seal(value) })));
    const decode = (row: StoredRow) => {
        if (row.value === null) return { key: row.key, value: null, version: row.version };
        const stored = JSON.parse(new TextDecoder().decode(privacyKit.decodeBase64(row.value))) as { v?: unknown; c?: string };
        return { key: row.key, value: stored.c === undefined ? stored.v : openSealed(stored.c), version: row.version };
    };
    const send = async (method: string, path: string, body?: unknown) => {
        state.longestUrl = Math.max(state.longestUrl, path.length);
        const response = await fetch(`${baseUrl}${path}`, { method, headers: account.headers,
            body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body) });
        return { status: response.status, body: await response.json() as unknown };
    };
    const port: AccountJsonKvCollectionPort = {
        read: async key => {
            const { status, body } = await send('GET', `/v1/kv/${encodeURIComponent(key)}`);
            if (status === 404) return { value: null, version: -1 };
            expect(status, JSON.stringify(body)).toBe(200);
            return decode(body as StoredRow);
        },
        list: async prefix => {
            const { status, body } = await send('GET', `/v1/kv?limit=1000&prefix=${encodeURIComponent(prefix)}`);
            expect(status, JSON.stringify(body)).toBe(200);
            return (body as { items: StoredRow[] }).items.map(decode);
        },
        mutate: async mutations => {
            const { status, body } = await send('POST', '/v1/kv', { mutations: mutations.map(row => ({ ...row, value: encode(row.value) })) });
            if (state.dropReply) { state.dropReply = false; throw new Error('connection lost'); }
            if (status === 409) return { success: false, errors: (body as { errors: StoredRow[] }).errors.map(decode) };
            expect(status, JSON.stringify(body)).toBe(200);
            return body as { success: true; results: { key: string; version: number }[] };
        },
    };
    const resources: TaskResourceClientOptionsV1 = { accountId: account.id, requireCurrent() {},
        request: ({ method, path, body }) => send(method, path, body),
        crypto: { randomBytes: length => new Uint8Array(randomBytes(length)), openAccount: async value => ({ value: openSealed(value) }),
            sealAccount: async value => seal(value), openKey: async () => null,
            open: async value => openSealed(value), seal: async value => seal(value) } };
    const run = (actionId: 'tasks.internal.create' | 'tasks.internal.read' | 'tasks.internal.delete', input: unknown) =>
        executeInternalTaskAction({ actionId, input, scope, port, resources, requireCurrent() {}, createId: () => 'unused' });
    return { state, port,
        save: async (plan: object) => InternalTaskCreateOutputSchema.parse(await run('tasks.internal.create', { plan })),
        lookUp: async (plan: object) => InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', { plan })),
        remove: (taskId: string) => run('tasks.internal.delete', { taskId }) };
}

/** The agent names its Tasks anew each time it offers the same work. */
const proposal = (prefix: string) => ({ source: { kind: 'plan_run', id: 'run' }, sessionId: 'lead', title: 'Move the project', tasks: [
    { id: `${prefix}-build`, title: 'Build' },
    { id: `${prefix}-review`, title: 'Review', blockedBy: [`${prefix}-build`], baseFromTaskId: `${prefix}-build` },
] });

describe('Saved plan through the Home', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-task-plan-save-', initAuth: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('finds the same Tasks after a lost reply, from another device, and only for their owner (%s)', async mode => {
        const owner = await signedInAccount(mode);
        const other = await signedInAccount(mode);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const phone = device(baseUrl, owner);
            const laptop = device(baseUrl, owner);
            const stranger = device(baseUrl, other);
            const rows = () => db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' }, select: { key: true, value: true, version: true } });
            expect(await phone.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });

            phone.state.dropReply = true;
            expect(await phone.save(proposal('a'))).toMatchObject({ status: 'uncertain' });
            const committed = await rows();
            expect(committed).toHaveLength(4);

            const checked = await phone.lookUp(proposal('a'));
            if (checked.status !== 'plan_applied') throw new Error(JSON.stringify(checked));
            const saved = Object.fromEntries((await laptop.port.list('todo.plan-')).map(row => [row.key, row.value]));
            const [build, review] = checked.tasks.map(task => task.taskId);
            expect(saved[`todo.${checked.jobTaskId}`]).toMatchObject({ title: 'Move the project', group: true });
            expect(saved[`todo.${build}`]).toMatchObject({ title: 'Build', parentId: checked.jobTaskId });
            expect(saved[`todo.${review}`]).toMatchObject({ title: 'Review', parentId: checked.jobTaskId, blockedBy: [build], planWorker: { baseFromTaskId: build } });

            const retried = await phone.save(proposal('a'));
            expect(retried).toEqual(checked);
            expect(await laptop.save(proposal('b'))).toEqual({ ...checked,
                tasks: [{ planTaskId: 'b-build', taskId: build }, { planTaskId: 'b-review', taskId: review }] });
            const changed = { ...proposal('a'), tasks: [...proposal('a').tasks, { id: 'a-ship', title: 'Ship' }] };
            expect(await laptop.save(changed)).toEqual({ status: 'refused', reason: 'task_plan_changed', jobTaskId: checked.jobTaskId });
            expect(await rows()).toEqual(committed);

            expect(await stranger.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
        }, { authentication: 'real' });
    });

    it('never makes a deleted job again unasked, and saves it beside when asked', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const saved = await person.save(proposal('a'));
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            expect(await person.remove(saved.jobTaskId!)).toMatchObject({ status: 'deleted' });
            expect(await person.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });
            expect(await person.save(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });

            const copy = await person.save({ ...proposal('a'), copy: true });
            if (copy.status !== 'plan_applied') throw new Error(JSON.stringify(copy));
            expect(copy.jobTaskId).not.toBe(saved.jobTaskId);
            expect((await person.port.read(`todo.${copy.jobTaskId}`)).value).toMatchObject({ title: 'Move the project (2)' });

            // With every row gone the Home shows no trace on reading; the write still knows.
            for (const { taskId } of saved.tasks) expect(await person.remove(taskId)).toMatchObject({ status: 'deleted' });
            expect(await person.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
            expect(await person.save(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });
        }, { authentication: 'real' });
    });

    it('saves and finds the largest plan one write holds, in request lines below 8 KB', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const plan = { ...proposal('a'), tasks: Array.from({ length: 98 }, (_, index) => ({ id: String(index), title: `Task ${index}` })) };
            const saved = await person.save(plan);
            expect(saved).toMatchObject({ status: 'plan_applied' });
            expect(await person.lookUp(plan)).toEqual(saved);
            expect(person.state.longestUrl).toBeLessThan(8192);
        }, { authentication: 'real' });
    });
});
