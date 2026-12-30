import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectAccountOrganizationV1Schema, ProjectAccountRowMutationRequestV1Schema,
    StoredProjectAccountRowPayloadV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { holdSessionProjectAccountRows, readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { createNativeUsageProjectResolver, type NativeUsageProjectWitness } from './nativeUsageProjectResolver';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageNativeEventIngestBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createPiExternalSessionsContribution } from '../../../../../packages/plugins/pi/src/agent/externalSessions/contribution';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createUsageObservationPublisher } from '../createUsageObservationPublisher';
import { type NativeUsageCaptureSource } from './nativeUsageCaptureState';
import { createNativeUsageCaptureStoreFixture as createNativeUsageCaptureStore } from './nativeUsageCaptureStore.testkit';
import { createNativeUsageCollector } from './nativeUsageCollector';
import type { StoredCredentials } from '@/persistence';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';

afterEach(() => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot(); });
const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
const token = `header.${Buffer.from(JSON.stringify({ sub: authority.accountId })).toString('base64url')}.signature`;
// HTTP is the Account persistence boundary; the real mode, cipher, mutation, and ref owners run beneath it.
function accountBoundary(rows: ProjectAccountRowV1[]) {
    const boundary = mockProjectAccountRowsHttpBoundary(rows);
    const transport = boundary.getMockImplementation()!;
    return boundary.mockImplementation(async (...args) => {
        expect(args[0].startsWith('https://home.test/')).toBe(true);
        return await transport(...args);
    });
}
type ResolveProject = (project: NativeUsageProjectWitness, signal: AbortSignal) => Promise<{ projectKey: string; workspaceId?: string }>;
async function fixture(run: (resolve: ResolveProject) => Promise<void>,
    encryption: StoredCredentials['encryption'] = null) {
    const directory = await mkdtemp(join(tmpdir(), 'happier-native-project-'));
    try {
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const begin = createNativeUsageProjectResolver({ authority, storage, serverHttpBaseUrl: 'https://home.test',
            readCredentials: async () => ({ token, encryption }) });
        await run((project, signal) => begin(signal).page()(project));
    } finally { await rm(directory, { recursive: true, force: true }); }
}

describe('native accounting Account Project resolution', () => {
    it('admits only the canonical optional human label while stored readers retain known organization fields', () => {
        expect(ProjectAccountOrganizationV1Schema.parse({ label: 'Native repository', pinned: true }))
            .toEqual({ label: 'Native repository', pinned: true });
        expect(ProjectAccountOrganizationV1Schema.safeParse({ label: 'Native repository', rootPath: '/private' }).success).toBe(false);
        const key = { kind: 'project-organization', serverId: 'home', projectKey: 'opaque' };
        expect(StoredProjectAccountRowPayloadV1Schema.parse({ key, value: { label: 'Native repository', pinned: true, future: 1 } }))
            .toEqual({ key, value: { label: 'Native repository', pinned: true } });
    });
    it('accepts a canonical opaque Project and private label without sending the native root in any HTTP body', async () => {
        const rows: ProjectAccountRowV1[] = [];
        const transport = accountBoundary(rows);
        await fixture(async resolve => {
            const result = await resolve({ rootPath: '/work/native', label: 'Native repository' }, new AbortController().signal);
            expect(result).toEqual({ projectKey: expect.any(String) });
            expect(result.projectKey).not.toContain('/work/native');
            expect(transport.mock.calls.filter(([url]) => url.endsWith('/list') || url.endsWith('/read')).map(([, body]) => body))
                .toEqual([{ kinds: ['workspace-ref'], serverId: 'home' },
                    { key: { kind: 'project-organization', serverId: 'home', projectKey: result.projectKey } }]);
            expect(rows).toEqual([expect.objectContaining({ key: { kind: 'project-organization', serverId: 'home', projectKey: result.projectKey },
                content: { t: 'plain', v: { key: { kind: 'project-organization', serverId: 'home', projectKey: result.projectKey }, value: { label: 'Native repository' } } } })]);
            const acceptedRows = structuredClone(rows);
            expect(await resolve({ rootPath: '/work/native' }, new AbortController().signal)).toEqual(result);
            expect(rows).toEqual(acceptedRows);
            expect(JSON.stringify(transport.mock.calls.map(([, body]) => body))).not.toContain('/work/native');
        });
    });
    it('reuses the exact accepted Project anchor without replacing its Account label', async () => {
        const ref = { id: 'workspace-accepted', projectKey: 'project-accepted', serverId: 'home', machineId: 'machine',
            rootPath: '/work/native', label: 'User label', createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: 'home', id: ref.id };
        const rows: ProjectAccountRowV1[] = [{ key, revision: 0, content: { t: 'plain', v: { key, value: ref } } }];
        for (let index = 0; index < 1024; index++) {
            const unrelated = { kind: 'project-organization' as const, serverId: 'home', projectKey: `unrelated-${index}` };
            rows.push({ key: unrelated, revision: 0, content: { t: 'plain', v: { key: unrelated, value: { label: 'Other' } } } });
        }
        const transport = accountBoundary(rows);
        await fixture(async resolve => {
            expect(await resolve({ rootPath: '/work/native', label: 'Vendor label' }, new AbortController().signal))
                .toEqual({ projectKey: 'project-accepted', workspaceId: 'workspace-accepted' });
            expect(rows[0]).toEqual({ key, revision: 0, content: { t: 'plain', v: { key, value: ref } } });
            expect(transport.mock.calls.map(([, body]) => body)).toEqual([{ kinds: ['workspace-ref'], serverId: 'home' }]);
            rows[0] = { key, revision: 1, content: { t: 'plain', v: { key, value: { ...ref, projectKey: 'changed-project' } } } };
            expect(await resolve({ rootPath: '/work/native' }, new AbortController().signal))
                .toEqual({ projectKey: 'changed-project', workspaceId: 'workspace-accepted' });
            expect(transport.mock.calls.map(([, body]) => body)).toEqual([
                { kinds: ['workspace-ref'], serverId: 'home' }, { kinds: ['workspace-ref'], serverId: 'home' },
            ]);
        });
    });
    it('reads a Session\'s Project association once per held Account and again after a project-row change', async () => {
        const rows: ProjectAccountRowV1[] = [];
        const transport = accountBoundary(rows);
        const modeReads = () => vi.mocked(axios.get).mock.calls.length;
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-project-held-'));
        // The live Session owner that receives this Account's project-row wakes.
        const hold = holdSessionProjectAccountRows({ serverHttpBaseUrl: 'https://home.test/', accountId: authority.accountId });
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const begin = createNativeUsageProjectResolver({ authority, storage, serverHttpBaseUrl: 'https://home.test',
                readCredentials: async () => ({ token, encryption: null }),
                sessionCustody: { serverId: 'home', accountId: authority.accountId, serverHttpBaseUrl: 'https://home.test',
                    isCurrent: async () => true } });
            const turn = async () => {
                const before = { rows: transport.mock.calls.length, modes: modeReads() };
                const result = await begin(new AbortController().signal).page()({ rootPath: '/work/native', label: 'Native repository' });
                return { result, rows: transport.mock.calls.length - before.rows, modes: modeReads() - before.modes };
            };
            const first = await turn();
            expect(first.rows).toBeGreaterThan(0);
            // The label write retires the held reads it changed; the next Turn re-reads once.
            await turn();
            const steady = [await turn(), await turn()];
            expect(steady.map(({ rows, modes }) => ({ rows, modes }))).toEqual([{ rows: 0, modes: 0 }, { rows: 0, modes: 0 }]);
            expect(steady[0]!.result).toEqual(first.result);
            // A project-row change announced on the Account socket drops the held reads.
            hold.invalidate();
            const after = await turn();
            expect(after.rows).toBeGreaterThan(0);
            expect(after.result).toEqual(first.result);
        } finally {
            hold.release();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('reuses the daemon Account feed projection across native publications and sees the next checkout change', async () => {
        const serverId = configuration.activeServerId;
        const serverHttpBaseUrl = 'https://home.test';
        const credentials: StoredCredentials = { token, encryption: null };
        const rows: ProjectAccountRowV1[] = [];
        const transport = accountBoundary(rows);
        const requests = () => ({ get: vi.mocked(axios.get).mock.calls.length, post: transport.mock.calls.length });
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-project-installed-'));
        const install = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
            readProjectAccountRows({ credentials, serverId, publication: 'installed' }));
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const begin = createNativeUsageProjectResolver({ authority: { ...authority, serverId }, storage,
                serverHttpBaseUrl, readCredentials: async () => credentials });
            const publish = () => begin(new AbortController().signal).page()({ rootPath: '/work/native', label: 'Native repository' });
            const initial = await publish();
            await install();
            const settled = requests();
            expect(await publish()).toEqual(initial);
            expect(await publish()).toEqual(initial);
            expect(requests()).toEqual(settled);

            const key = { kind: 'workspace-ref' as const, serverId, id: 'new-checkout' };
            rows.push({ key, revision: 0, content: { t: 'plain', v: { key, value: {
                id: key.id, serverId, machineId: authority.machineId, rootPath: '/work/native',
                createdAtMs: 1, projectKey: 'accepted-project',
            } } } });
            await install();
            const afterWake = requests();
            expect(await publish()).toEqual({ projectKey: 'accepted-project', workspaceId: key.id });
            expect(requests()).toEqual(afterWake);

            // The same root under another Account cannot borrow the installed checkout.
            const otherAccount = 'other-account';
            const otherCredentials: StoredCredentials = {
                token: `header.${Buffer.from(JSON.stringify({ sub: otherAccount })).toString('base64url')}.signature`,
                encryption: null,
            };
            accountBoundary([]);
            const other = createNativeUsageProjectResolver({ authority: { ...authority, serverId, accountId: otherAccount },
                storage, serverHttpBaseUrl, readCredentials: async () => otherCredentials });
            const otherProject = await other(new AbortController().signal).page()({ rootPath: '/work/native' });
            expect(otherProject.projectKey).not.toBe('accepted-project');
            expect(otherProject.workspaceId).toBeUndefined();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('does not invent another Project anchor when an accepted exact checkout is ambiguous', async () => {
        const rows = ['one', 'two'].map((id): ProjectAccountRowV1 => {
            const key = { kind: 'workspace-ref' as const, serverId: 'home', id };
            return { key, revision: 0, content: { t: 'plain', v: { key, value: {
                id, projectKey: `project-${id}`, serverId: 'home', machineId: 'machine', rootPath: '/work/native', createdAtMs: 1,
            } } } };
        });
        const transport = accountBoundary(rows);
        await fixture(async resolve => {
            await expect(resolve({ rootPath: '/work/native' }, new AbortController().signal))
                .rejects.toMatchObject({ code: 'workspace_ref_ambiguous' });
            expect(transport.mock.calls.every(([url]) => url.endsWith('/list'))).toBe(true);
            expect(rows).toHaveLength(2);
        });
    });
    it('does not return publishable IDs for an invalid Account row acknowledgement', async () => {
        const transport = accountBoundary([]);
        const canonicalBoundary = transport.getMockImplementation()!;
        transport.mockImplementation(async (url, body, config) => {
            if (!url.endsWith('/mutate')) return await canonicalBoundary(url, body, config);
            const request = ProjectAccountRowMutationRequestV1Schema.parse(body);
            return { status: 200, data: { status: 'updated', cursor: 1,
                rows: request.mutations.map(mutation => ({ key: mutation.key, revision: 99, content: mutation.content })) } };
        });
        await fixture(async resolve => {
            await expect(resolve({ rootPath: '/work/native' }, new AbortController().signal))
                .rejects.toMatchObject({ code: 'project_account_row_outcome_unknown' });
        });
    });
    it('does not publish or mutate a Project when Account E2EE material is unavailable', async () => {
        const transport = accountBoundary([]);
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { mode: 'e2ee', updatedAt: 0 } });
        await fixture(async resolve => {
            await expect(resolve({ rootPath: '/work/native' }, new AbortController().signal))
                .rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' });
            expect(transport).not.toHaveBeenCalled();
        });
    });
    it('seals a native human label under actual Account E2EE material without uploading the cwd', async () => {
        const rows: ProjectAccountRowV1[] = [];
        const transport = accountBoundary(rows);
        const secret = new Uint8Array(32).fill(8);
        const encryption = { type: 'legacy' as const, secret };
        const readCurrentness = createAccountEncryptionCurrentnessRequestFixture({ token, encryption });
        vi.mocked(axios.get).mockImplementation(async url => {
            if (url.endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)) return await readCurrentness();
            return { status: 200, data: { mode: 'e2ee', updatedAt: 0 } };
        });
        await fixture(async resolve => {
            const result = await resolve({ rootPath: '/private/native', label: 'Private repository' }, new AbortController().signal);
            expect(rows).toHaveLength(1);
            expect(rows[0].content).toMatchObject({ t: 'encrypted', c: expect.any(String) });
            const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret }, randomBytes: size => new Uint8Array(size) });
            const opened = cipher.open(rows[0].key, rows[0].content!);
            expect(opened).toEqual({
                key: { kind: 'project-organization', serverId: 'home', projectKey: result.projectKey },
                value: { label: 'Private repository', nativeUsageRootPath: '/private/native' },
            });
            const requests = JSON.stringify(transport.mock.calls.map(([, request]) => request));
            expect(requests).not.toContain('/private/native');
            expect(requests).not.toContain('Private repository');
            const plainCipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) });
            expect(plainCipher.seal(opened)).toEqual({ t: 'plain', v: {
                key: opened.key, value: { label: 'Private repository' },
            } });
        }, encryption);
    });
    it('keeps real Pi cwd facts sealed until canonical Account Project acceptance, then publishes opaque IDs only', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-project-capture-'));
        let collector: ReturnType<typeof createNativeUsageCollector> | undefined;
        try {
            const agentDir = join(directory, 'agent');
            const nativeDir = join(agentDir, 'sessions', '--project--');
            await mkdir(nativeDir, { recursive: true });
            for (const [file, rootPath, inferenceId] of [['one', '/work/native', 'paid'], ['two', '/work/second', 'other-paid']] as const) {
                await writeFile(join(nativeDir, `${file}.jsonl`), JSON.stringify({ type: 'session', version: 3,
                    id: file, cwd: rootPath, timestamp: '2026-01-01T00:00:00.000Z' }) + '\n'
                    + JSON.stringify({ type: 'message', id: inferenceId, parentId: null, timestamp: '2026-01-01T00:00:01.000Z',
                        message: { role: 'assistant', model: 'model', provider: 'provider', timestamp: 1767225601000,
                            usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 }, content: [] } }) + '\n');
            }
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            const contribution = createPiExternalSessionsContribution({ env: { NODE_ENV: 'test', PI_CODING_AGENT_DIR: agentDir } });
            const rows: ProjectAccountRowV1[] = [];
            const transport = accountBoundary(rows);
            vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { mode: 'e2ee', updatedAt: 0 } });
            const published: unknown[] = [];
            const attempted: unknown[] = [];
            let ingestAvailable = false;
            const deps = { authority, storage, store,
                beginProjectResolution: createNativeUsageProjectResolver({ authority, storage, serverHttpBaseUrl: 'https://home.test',
                    readCredentials: async () => ({ token, encryption: null }) }),
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [{ agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
                    source: { kind: 'piAgentDir', agentDir }, sourceKey: agentDir, root: agentDir, supported: true }],
                resolveRoot: async () => { throw new Error('No root edit requested'); },
                readAccounting: async (source: NativeUsageCaptureSource, signal: AbortSignal) => {
                    if (!contribution.readAccounting) throw new Error('Accounting absent');
                    return contribution.readAccounting({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) });
                },
                // OS observer boundary; the real codec, store, collector and publisher remain beneath it.
                subscribeSource: async () => ({ dispose() {} }),
                publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token, apiServerUrl: 'https://home.test',
                    postJson: async request => {
                        const batch = request.path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH
                            ? UsageNativeEventIngestBatchRequestSchema.parse(request.body) : undefined;
                        const events = batch?.events ?? [UsageEventIngestRequestSchema.parse(request.body)];
                        attempted.push(...events);
                        if (!ingestAvailable) throw Object.assign(new Error('Usage transport unavailable'), { response: { status: 503 } });
                        published.push(...events);
                        if (batch) return { ok: true, data: { acknowledgedCount: events.length } };
                        return { ok: true };
                    },
                }).publishNativeBatch,
                deleteHistory: async () => ({ success: true as const, deletedEventCount: 0 }),
            };
            collector = createNativeUsageCollector(deps);
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect(attempted).toEqual([]);
            expect(published).toEqual([]);
            expect((await store.read()).sources[0]).toMatchObject({ cursor: expect.any(String),
                pending: [{ inferenceId: 'paid', project: { rootPath: '/work/native' } },
                    { inferenceId: 'other-paid', project: { rootPath: '/work/second' } }] });
            await collector.dispose();
            collector = undefined;
            await rm(join(nativeDir, 'one.jsonl'));
            await rm(join(nativeDir, 'two.jsonl'));
            const beforeLists = transport.mock.calls.filter(([url]) => url.endsWith('/list')).length;
            vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 0 } });
            collector = createNativeUsageCollector(deps);
            await collector.initialize();
            await collector.flushPending();
            const acceptedProjectKey = (label: string) => {
                const accepted = rows.find(row => row.key.kind === 'project-organization' && row.content?.t === 'plain'
                    && ProjectAccountOrganizationV1Schema.safeParse(row.content.v.value).data?.label === label);
                return accepted?.key.kind === 'project-organization' ? accepted.key.projectKey : undefined;
            };
            const projectKey = acceptedProjectKey('native');
            const otherProjectKey = acceptedProjectKey('second');
            expect(projectKey).toEqual(expect.any(String));
            expect(otherProjectKey).toEqual(expect.any(String));
            expect(otherProjectKey).not.toBe(projectKey);
            expect(attempted.length).toBeGreaterThan(0);
            expect(published).toEqual([]);
            const pending = (await store.read()).sources[0].pending;
            expect(pending).toEqual([expect.objectContaining({ inferenceId: 'paid', projectKey }),
                expect.objectContaining({ inferenceId: 'other-paid', projectKey: otherProjectKey })]);
            const batchLists = transport.mock.calls.filter(([url]) => url.endsWith('/list')).length - beforeLists;
            expect(pending[0]).not.toHaveProperty('project');
            expect(JSON.stringify(pending)).not.toContain('/work/native');
            await collector.dispose();
            collector = undefined;
            vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { mode: 'e2ee', updatedAt: 0 } });
            ingestAvailable = true;
            collector = createNativeUsageCollector(deps);
            await collector.initialize();
            await collector.flushPending();
            expect(published).toHaveLength(2);
            const events = published.map(event => UsageEventIngestRequestSchema.parse(event));
            expect(events).toEqual(expect.arrayContaining([
                expect.objectContaining({ projectKey, workspaceId: null }),
                expect.objectContaining({ projectKey: otherProjectKey, workspaceId: null }),
            ]));
            expect(JSON.stringify(events)).not.toContain('/work/native');
            expect(JSON.stringify(events)).not.toContain('/work/second');
            expect(JSON.stringify(events)).not.toContain(agentDir);
            expect(JSON.stringify(transport.mock.calls.map(([, request]) => request))).not.toContain('/work/native');
            expect((await store.read()).sources[0].pending).toEqual([]);
            expect(batchLists).toBe(1);
        } finally { await collector?.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
});
