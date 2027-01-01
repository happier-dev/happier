import type { InjectOptions } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { buildProjectAccountRowPhysicalKeyV1, PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, type ProjectAccountRowKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeWorkspaceSyncPolicyDigest, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';

const graphKey = { kind: 'relationship-graph' } as const;
const refKey = (id: string) => ({ kind: 'workspace-ref', serverId: 'home-a', id } as const);
const plain = (key: ProjectAccountRowKeyV1, value: unknown) => ({ t: 'plain', v: { key, value } });
const refValue = (id: string, label = 'original') => ({ id, serverId: 'home-a', machineId: `machine-${id}`, rootPath: `/repo/${id}`, label, createdAtMs: 1 });
const mutation = (key: ProjectAccountRowKeyV1, expectedRevision: number | 'absent', value: unknown) => ({ key, expectedRevision, content: plain(key, value) });
function relationship(id: string, alpha: string, beta: string) {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    return { v: 1, relationshipId: id, controllerMachineId: 'machine-a', alphaWorkspaceRefId: alpha, betaWorkspaceRefId: beta,
        mode: 'keep_synced', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
}

describe('Project Account rows (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-project-account-rows-' });
    }, 120_000);
    afterEach(async () => { await db.account.deleteMany(); });
    afterAll(async () => { await harness?.close(); });

    it('conditionally lists the authorized projection while preserving legacy full reads', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const list = (payload: object) => app.inject({ method: 'POST', url: '/v1/account/project-rows/list', headers, payload });
            const write = (expectedRevision: number | 'absent') => app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers,
                payload: { mutations: [mutation(graphKey, expectedRevision, { relationships: [] })], expectedRefs: [], topologyChange: false } });
            expect((await write('absent')).json()).toMatchObject({ status: 'updated' });

            const full = await list({});
            expect(full.json()).toMatchObject({ status: 'listed', rows: [{ key: graphKey, revision: 0 }] });
            expect(full.headers.etag).toEqual(expect.any(String));
            const validator = full.headers.etag;
            const reads: unknown[] = [];
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'UserKVStore' && request.action === 'findMany') reads.push(request.args);
            } });
            try {
                const unchanged = await list({ validator });
                expect(unchanged.statusCode).toBe(204);
                expect(unchanged.body).toBe('');
                expect(reads).toHaveLength(1);
                expect(reads[0]).toMatchObject({ select: { key: true, version: true } });
                expect(reads[0]).not.toMatchObject({ select: { value: true } });
            } finally { stop(); }
            expect((await list({})).json()).toEqual(full.json());

            const differentSelection = await list({ kinds: ['workspace-ref'], validator });
            expect(differentSelection.statusCode).toBe(200);
            expect(differentSelection.json()).toMatchObject({ status: 'listed', rows: [] });

            expect((await write(0)).json()).toMatchObject({ status: 'updated' });
            const changed = await list({ validator });
            expect(changed.statusCode).toBe(200);
            expect(changed.headers.etag).not.toBe(validator);
            expect(changed.json()).toMatchObject({ status: 'listed', rows: [{ key: graphKey, revision: 1 }] });
        });
    });

    it('retains the qualified Keyword List through an organization rewrite without publishing an unknown change', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const target = { serverId: 'home-a', projectKey: 'launch' };
        const organization = { ...target, kind: 'project-organization' } as const;
        const keywords = { ...target, kind: 'project-keyword-lists' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (operation: string, payload: InjectOptions['payload']) => (await app.inject({
                method: 'POST', url: `/v1/account/project-rows/${operation}`, headers: { 'x-test-user-id': account.id }, payload,
            })).json();
            const write = (value: ReturnType<typeof mutation>) => send('mutate', { expectedRefs: [], topologyChange: false, mutations: [value] });
            expect(await write(mutation(organization, 'absent', { label: 'Launch' }))).toMatchObject({ status: 'updated' });
            const readChanges = () => db.accountChange.findMany({
                where: { accountId: account.id }, orderBy: { cursor: 'asc' }, select: { cursor: true, entityId: true, hint: true },
            });
            const originalChanges = await readChanges();
            expect(originalChanges).toMatchObject([{
                entityId: buildProjectAccountRowPhysicalKeyV1(organization),
                hint: { projectAccountRow: true, key: organization, revision: 0 },
            }]);
            expect(await write(mutation(keywords, 'absent', { keywordListIds: ['terms'] }))).toMatchObject({ status: 'updated' });
            expect(await readChanges()).toEqual(originalChanges);
            expect(await write(mutation(organization, 0, { label: 'Launch', hidden: true }))).toMatchObject({ status: 'updated' });
            const rewrittenChanges = await readChanges();
            expect(rewrittenChanges).toMatchObject([{
                entityId: buildProjectAccountRowPhysicalKeyV1(organization),
                hint: { projectAccountRow: true, key: organization, revision: 1 },
            }]);
            expect(rewrittenChanges[0]?.cursor).toBeGreaterThan(originalChanges[0]!.cursor);
            expect(await send('list', { serverId: target.serverId })).toMatchObject({
                status: 'listed', rows: [{ key: organization, revision: 1, content: plain(organization, { label: 'Launch', hidden: true }) }],
            });
            expect(await send('list', { kinds: [keywords.kind], serverId: target.serverId })).toMatchObject({
                status: 'listed', rows: [{ key: keywords, revision: 0, content: plain(keywords, { keywordListIds: ['terms'] }) }],
            });
        });
    });

    it('requires the graph to replace an admitted managed checkout controller at the same path', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = refKey('managed-checkout');
        const original = { v: 2, kind: 'managed', id: key.id, serverId: key.serverId, managedId: 'managed-workspace',
            controller: { machineId: 'controller', installationId: 'accepted-installation' }, rootPath: '/work/repo', createdAtMs: 1 };
        const replacement = { ...original, controller: { ...original.controller, installationId: 'different-installation' } };
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (operation: string, payload: InjectOptions["payload"]) => (await app.inject({
                method: 'POST', url: `/v1/account/project-rows/${operation}`, headers: { 'x-test-user-id': account.id }, payload,
            })).json();
            expect(await send('mutate', { expectedRefs: [], topologyChange: true, mutations: [
                mutation(key, 'absent', original), mutation(graphKey, 'absent', { relationships: [] }),
            ] })).toMatchObject({ status: 'updated' });
            expect(await send('mutate', { expectedRefs: [], topologyChange: false,
                mutations: [mutation(key, 0, replacement)] })).toEqual({ status: 'graph-required' });
            expect(await send('read', { key })).toMatchObject({ status: 'present', row: { revision: 0, content: plain(key, original) } });
            expect(await send('mutate', { expectedRefs: [], topologyChange: false,
                mutations: [mutation(key, 0, { ...original, label: 'Renamed' })] })).toMatchObject({ status: 'updated' });
        });
    });

    it('records an exact checkout authoring relation once, opts in disclosure, preserves edits and clears on Forget', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = refKey('authored');
        const session = { serverId: 'other-home', sessionId: 'authored-session' };
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (operation: string, payload: InjectOptions["payload"], accountId = account.id) => app.inject({
                method: 'POST', url: `/v1/account/project-rows/${operation}`, headers: { 'x-test-user-id': accountId }, payload,
            });
            expect((await send('mutate', { mutations: [mutation(key, 'absent', refValue(key.id)), mutation(graphKey, 'absent', { relationships: [] })], expectedRefs: [], topologyChange: true })).json().status).toBe('updated');
            expect((await send('authoring-session', { key, session })).json()).toEqual({ status: 'recorded', row: {
                key, revision: 1, content: plain(key, refValue(key.id)), authoringSession: session,
            } });
            const before = await db.account.findUniqueOrThrow({ where: { id: account.id } });
            const changes = await db.accountChange.count({ where: { accountId: account.id } });
            const stored = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(key) } } });
            expect((await send('authoring-session', { key, session })).json().row.revision).toBe(1);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: stored.key } } })).toEqual(stored);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).seq).toBe(before.seq);
            expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(changes);
            expect((await send('read', { key })).json().row).toEqual({ key, revision: 1, content: plain(key, refValue(key.id)) });
            expect((await send('read', { key, includeAuthoringSession: true })).json().row.authoringSession).toEqual(session);
            expect((await send('list', { includeAuthoringSession: true })).json().rows.find((row: { key: ProjectAccountRowKeyV1 }) => row.key.kind === 'workspace-ref').authoringSession).toEqual(session);
            expect((await send('authoring-session', { key, session }, outsider.id)).json()).toEqual({ status: 'absent' });
            expect((await send('authoring-session', { key, session: { ...session, title: 'private' } })).statusCode).toBe(400);
            expect((await send('mutate', { mutations: [{ ...mutation(key, 1, refValue(key.id, 'renamed')), authoringSession: session }], expectedRefs: [], topologyChange: false })).statusCode).toBe(400);
            const edited = (await send('mutate', { mutations: [mutation(key, 1, refValue(key.id, 'renamed'))], expectedRefs: [], topologyChange: false })).json();
            expect(edited.rows[0]).toEqual({ key, revision: 2, content: plain(key, refValue(key.id, 'renamed')) });
            expect((await send('read', { key, includeAuthoringSession: true })).json().row.authoringSession).toEqual(session);
            expect((await send('mutate', { mutations: [{ key, expectedRevision: 2, content: null }, mutation(graphKey, 0, { relationships: [] })], expectedRefs: [], topologyChange: true })).json().status).toBe('updated');
            expect((await send('authoring-session', { key, session })).json()).toEqual({ status: 'absent' });
        });
    });

    it('serializes stale relationship creation against Forget and rolls back every losing row', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (payload: InjectOptions["payload"]) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload })).json();
            expect(await send({ mutations: [mutation(refKey('a'), 'absent', refValue('a')), mutation(refKey('b'), 'absent', refValue('b')), mutation(graphKey, 'absent', { relationships: [] })], expectedRefs: [], topologyChange: true })).toMatchObject({ status: 'updated' });
            // Both authenticated clients have admitted their intent from graph=0/ref=0 before either commits.
            const responses = await Promise.all([
                send({ mutations: [{ key: refKey('a'), expectedRevision: 0, content: null }, mutation(graphKey, 0, { relationships: [] })], expectedRefs: [{ key: refKey('a'), expectedRevision: 0 }], topologyChange: true }),
                send({ mutations: [mutation(graphKey, 0, { relationships: [relationship('ab', 'a', 'b')] })], expectedRefs: [{ key: refKey('a'), expectedRevision: 0 }, { key: refKey('b'), expectedRevision: 0 }], topologyChange: false }),
            ]);
            expect(responses.map(r => r.status).sort()).toEqual(['conflict', 'updated']);
            const list = (await app.inject({ method: 'POST', url: '/v1/account/project-rows/list', headers: { 'x-test-user-id': account.id }, payload: {} })).json();
            expect(list.coverage).toBe('complete');
            const graph = list.rows.find((row: { key: ProjectAccountRowKeyV1 }) => row.key.kind === 'relationship-graph');
            const ref = list.rows.find((row: { key: ProjectAccountRowKeyV1 }) => row.key.kind === 'workspace-ref' && row.key.id === 'a');
            expect(graph.revision).toBe(1);
            expect(graph.content.v.value.relationships.length === 0 ? ref.content : ref.content.t).toEqual(graph.content.v.value.relationships.length === 0 ? null : 'plain');
            expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(3);
        });
    });

    it('requires graph advancement for insertion, Forget and Plain root changes even when the caller omits topology intent', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (mutations: unknown[]) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload: { mutations, expectedRefs: [], topologyChange: false } })).json();
            expect(await send([mutation(refKey('a'), 'absent', refValue('a'))])).toMatchObject({ status: 'graph-required' });
            expect(await send([mutation(refKey('a'), 'absent', refValue('a')), mutation(graphKey, 'absent', { relationships: [] })])).toMatchObject({ status: 'updated' });
            expect(await send([mutation(refKey('a'), 0, { ...refValue('a'), rootPath: '/moved' })])).toMatchObject({ status: 'graph-required' });
            expect(await send([{ key: refKey('a'), expectedRevision: 0, content: null }])).toMatchObject({ status: 'graph-required' });
            expect(await send([{ key: graphKey, expectedRevision: 0, content: null }])).toMatchObject({ status: 'graph-deletion-forbidden' });
        });
    });

    it('admits only one of two overlapping daemon graph writes and leaves the loser ref unchanged', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (payload: InjectOptions["payload"]) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload })).json();
            expect(await send({ mutations: ['a', 'b', 'c'].map(id => mutation(refKey(id), 'absent', refValue(id))).concat([mutation(graphKey, 'absent', { relationships: [] })]), expectedRefs: [], topologyChange: true })).toMatchObject({ status: 'updated' });
            const create = (endpoint: string) => send({ mutations: [mutation(refKey(endpoint), 0, refValue(endpoint, 'winner')), mutation(graphKey, 0, { relationships: [relationship(`a${endpoint}`, 'a', endpoint)] })], expectedRefs: [{ key: refKey('a'), expectedRevision: 0 }, { key: refKey(endpoint), expectedRevision: 0 }], topologyChange: false });
            const results = await Promise.all([create('b'), create('c')]);
            expect(results.map(r => r.status).sort()).toEqual(['conflict', 'updated']);
            const list = (await app.inject({ method: 'POST', url: '/v1/account/project-rows/list', headers: { 'x-test-user-id': account.id }, payload: {} })).json();
            const refs = list.rows.filter((r: { key: ProjectAccountRowKeyV1 }) => r.key.kind === 'workspace-ref');
            expect(refs.map((r: { content: { v: { value: { label: string } } } }) => r.content.v.value.label).sort()).toEqual(['original', 'original', 'winner']);
        });
    });

    it('lets unrelated ref labels and Project organization edits both commit without graph contention', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const organizationKey = { kind: 'project-organization', serverId: 'home-a', projectKey: 'other' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (mutations: unknown[]) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload: { mutations, expectedRefs: [], topologyChange: false } })).json();
            expect(await send([mutation(refKey('a'), 'absent', refValue('a')), mutation(graphKey, 'absent', { relationships: [] })])).toMatchObject({ status: 'updated' });
            const results = await Promise.all([send([mutation(refKey('a'), 0, refValue('a', 'renamed'))]), send([mutation(organizationKey, 'absent', { hidden: true, pinned: true })])]);
            expect(results.map(r => r.status)).toEqual(['updated', 'updated']);
            const graph = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(graphKey) } } });
            expect(graph.version).toBe(0);
        });
    });

    it('refuses a stale reached-ref census even when the graph revision is current, preserving the whole batch', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const organizationKey = { kind: 'project-organization', serverId: 'home-a', projectKey: 'batch' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (payload: InjectOptions["payload"]) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload })).json();
            expect(await send({ mutations: [mutation(refKey('a'), 'absent', refValue('a')), mutation(refKey('b'), 'absent', refValue('b')), mutation(graphKey, 'absent', { relationships: [] })], expectedRefs: [], topologyChange: true })).toMatchObject({ status: 'updated' });
            expect(await send({ mutations: [mutation(refKey('b'), 0, refValue('b', 'newer'))], expectedRefs: [], topologyChange: false })).toMatchObject({ status: 'updated' });
            const before = await db.account.findUniqueOrThrow({ where: { id: account.id } });
            expect(await send({ mutations: [mutation(organizationKey, 'absent', { hidden: true }), mutation(graphKey, 0, { relationships: [relationship('ab', 'a', 'b')] })],
                expectedRefs: [{ key: refKey('a'), expectedRevision: 0 }, { key: refKey('b'), expectedRevision: 0 }], topologyChange: false }))
                .toEqual({ status: 'conflict', key: refKey('b'), revision: 1 });
            const graph = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(graphKey) } } });
            expect(graph.version).toBe(0);
            expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(organizationKey) } } })).toBeNull();
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).seq).toBe(before.seq);
            expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(3);
        });
    });

    it('refuses mismatched payload identity and Account mode without changing any row', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = { kind: 'project-organization', serverId: 'home-a', projectKey: 'private' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (content: unknown) => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload: { mutations: [{ key, expectedRevision: 'absent', content }], expectedRefs: [], topologyChange: false } })).json();
            expect(await send({ t: 'encrypted', c: 'opaque' })).toMatchObject({ status: 'account-mode-mismatch' });
            expect(await send(plain({ ...key, projectKey: 'foreign' }, { hidden: true }))).toMatchObject({ status: 'invalid-stored-content' });
            expect(await db.userKVStore.count({ where: { accountId: account.id } })).toBe(0);
        });
    });

    it('keeps E2EE content opaque while refusing wrong-mode reads and writes', async () => {
        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: 'e2ee', publicKey: Buffer.from(signing.publicKey).toString('hex'),
            contentPublicKey: new Uint8Array(contentKey.publicKey), contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: contentKey.publicKey }) } });
        const key = { kind: 'project-organization', serverId: 'home-a', projectKey: 'encrypted' } as const;
        // Only the real Account cipher's framing is server-readable; opaque bytes are never interpreted here.
        const ciphertext = new Uint8Array(43); ciphertext[0] = 0xa1; ciphertext[1] = 34; ciphertext[42] = 7;
        const content = { t: 'encrypted', c: encodeBase64(ciphertext) };
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const send = async (value: unknown, expectedRevision: number | 'absent') => (await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload: { mutations: [{ key, expectedRevision, content: value }], expectedRefs: [], topologyChange: false } })).json();
            expect(await send(content, 'absent')).toMatchObject({ status: 'updated' });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': account.id }, payload: { key } })).json()).toEqual({ status: 'present', row: { key, revision: 0, content } });
            const checkoutKey = refKey('encrypted-checkout');
            await db.userKVStore.create({ data: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(checkoutKey), version: 0,
                value: new TextEncoder().encode(JSON.stringify(content)) } });
            const switchedAt = 5000;
            await db.account.update({ where: { id: account.id }, data: { accountScopedWriteV2At: new Date(switchedAt) } });
            expect(await send(content, 0)).toEqual({ status: 'invalid-stored-content' });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': account.id }, payload: { key } })).json())
                .toEqual({ status: 'present', row: { key, revision: 0, content } });
            const currentContent = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1,
                material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(5), contentRoot: new Uint8Array(32).fill(6) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: switchedAt }),
                payload: { key, value: {} }, randomBytes: tweetnacl.randomBytes,
            }) };
            expect(await send(currentContent, 0)).toMatchObject({ status: 'updated', rows: [{ key, revision: 1 }] });
            const session = { serverId: 'other-home', sessionId: 'encrypted-authoring-session' };
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/authoring-session', headers: { 'x-test-user-id': account.id },
                payload: { key: checkoutKey, session } })).json()).toEqual({ status: 'recorded', row: { key: checkoutKey, revision: 1, content, authoringSession: session } });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': account.id },
                payload: { key: checkoutKey } })).json()).toEqual({ status: 'present', row: { key: checkoutKey, revision: 1, content } });
            expect(await send(plain(key, { hidden: true }), 1)).toMatchObject({ status: 'account-mode-mismatch' });
            await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/list', headers: { 'x-test-user-id': account.id }, payload: {} })).json()).toEqual({ status: 'account-mode-mismatch' });
        });
    });

    it('reads nested stored extras, then emits only canonical known fields on write', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = { kind: 'project-organization', serverId: 'home-a', projectKey: 'private' } as const;
        const entry = { id: 'context-a', enabled: true, placement: 'system_append', ref: { kind: 'doc', artifactId: 'doc-a' } };
        const canonicalValue = { hidden: true, promptStack: [entry] };
        const stored = { t: 'plain', envelopeExtra: true, v: { key: { ...key, keyExtra: true }, payloadExtra: true, value: { ...canonicalValue,
            promptStack: [{ ...entry, editPolicy: 'user_only', entryExtra: true, ref: { ...entry.ref, referenceExtra: true } }], nestedExtra: { private: true } } } };
        const bytes = encodeAccountScopedKvJson(stored);
        if (bytes === null) throw new Error('fixture encoding failed');
        await db.userKVStore.create({ data: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(key), version: 0, value: decodeBase64(bytes) } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const read = (await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': account.id }, payload: { key } })).json();
            expect(read).toEqual({ status: 'present', row: { key, revision: 0, content: plain(key, canonicalValue) } });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': account.id }, payload: { mutations: [{ key, expectedRevision: 0, content: read.row.content }], expectedRefs: [], topologyChange: false } })).json()).toMatchObject({ status: 'updated' });
            const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(key) } } });
            expect(JSON.parse(new TextDecoder().decode(row.value!))).toEqual(plain(key, canonicalValue));
            const corrupt = encodeAccountScopedKvJson(plain(key, { hidden: 'wrong-known-type' }));
            if (corrupt === null) throw new Error('fixture encoding failed');
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: row.key } }, data: { value: decodeBase64(corrupt) } });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': account.id }, payload: { key } })).json()).toEqual({ status: 'invalid-stored-content' });
        });
    });

    it('does not disclose another Account row or let an input select the Account owner', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = { kind: 'project-organization', serverId: 'home-a', projectKey: 'private' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers: { 'x-test-user-id': owner.id }, payload: { mutations: [mutation(key, 'absent', { hidden: true })], expectedRefs: [], topologyChange: false } })).json()).toMatchObject({ status: 'updated' });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': outsider.id }, payload: { key } })).json()).toEqual({ status: 'absent' });
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/read', headers: { 'x-test-user-id': outsider.id }, payload: { key, accountId: owner.id } })).statusCode).toBe(400);
        });
    });

    it('stores keyless Plain organization rows without settings or history writes', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = { kind: 'project-organization', serverId: 'home-a', projectKey: randomUUID() };
        const before = await db.account.findUniqueOrThrow({ where: { id: account.id } });
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate',
                headers: { 'x-test-user-id': account.id }, payload: {
                    mutations: [{ key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value: { hidden: true } } } }],
                    expectedRefs: [], topologyChange: false,
                } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ status: 'updated', rows: [{ key, revision: 0 }] });
            const read = await app.inject({ method: 'POST', url: '/v1/account/project-rows/read',
                headers: { 'x-test-user-id': account.id }, payload: { key } });
            expect(read.json()).toMatchObject({ status: 'present', row: { key, content: { t: 'plain', v: { value: { hidden: true } } } } });
        });
        const after = await db.account.findUniqueOrThrow({ where: { id: account.id } });
        expect(after.settings).toEqual(before.settings);
        expect(after.settingsVersion).toBe(before.settingsVersion);
        expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
    });

    it('keeps pinned services as one row a reader lists only by asking for it, so an older default census never sees it', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const services = { kind: 'services-organization', serverId: 'home-a' } as const;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
            const post = async (operation: string, payload: InjectOptions["payload"]) => (await app.inject({ method: 'POST', url: `/v1/account/project-rows/${operation}`,
                headers: { 'x-test-user-id': account.id }, payload })).json();
            expect(await post('mutate', { mutations: [mutation(services, 'absent', { pinnedEnvironmentIds: ['env-a'] }),
                mutation(refKey('a'), 'absent', refValue('a')), mutation(graphKey, 'absent', { relationships: [] })],
            expectedRefs: [], topologyChange: true })).toMatchObject({ status: 'updated' });
            const kinds = (rows: { key: { kind: string } }[]) => rows.map(row => row.key.kind).sort();
            expect(kinds((await post('list', {})).rows)).toEqual(['relationship-graph', 'workspace-ref']);
            const asked = await post('list', { kinds: ['workspace-ref', 'relationship-graph', 'project-organization', 'services-organization'], serverId: 'home-a' });
            expect(kinds(asked.rows)).toEqual(['relationship-graph', 'services-organization', 'workspace-ref']);
            expect(asked.rows.find((row: { key: { kind: string } }) => row.key.kind === 'services-organization'))
                .toMatchObject({ content: { t: 'plain', v: { value: { pinnedEnvironmentIds: ['env-a'] } } } });
        });
        // An encryption-mode migration re-seals every row the Account holds: pinned services are never left behind.
        const { migrateProjectAccountRowsForAccountModeInTx } = await import('./projectAccountRowsEncryptionMigration');
        const { inTx } = await import('@/storage/inTx');
        const item = (key: ProjectAccountRowKeyV1, value: unknown) => ({ key, expectedRevision: 0, content: plain(key, value) });
        const projectItems = [item(refKey('a'), refValue('a')), item(graphKey, { relationships: [] })];
        await expect(inTx(tx => migrateProjectAccountRowsForAccountModeInTx(tx, { accountId: account.id, toMode: 'plain',
            directive: { items: projectItems } as never }))).resolves.toMatchObject({ status: 'migration_incomplete' });
        await expect(inTx(tx => migrateProjectAccountRowsForAccountModeInTx(tx, { accountId: account.id, toMode: 'plain',
            directive: { items: [...projectItems, item(services, { pinnedEnvironmentIds: ['env-a'] })] } as never })))
            .resolves.toMatchObject({ status: 'applied', rows: expect.arrayContaining([expect.objectContaining({ key: services, revision: 1 })]) });
    });
});
