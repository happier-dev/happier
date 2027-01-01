import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveExternalSessionsSourceKey } from '@happier-dev/protocol';

import { resolveExternalSessionTagLookupCandidates } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { lookupSessionsByTags } from '@/session/transport/http/sessionsHttp';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';
import { createDeferred } from '@/testkit/async/deferred';
import { createAgentSessionsInventory, type LocalHistorySource } from './inventory';

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
    lookupSessionsByTags: vi.fn(),
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
    fetchAccountEncryptionCurrentnessFromServer: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 }),
}));

describe('local history inventory', () => {
    it('filters kept and linked before paging and facets the whole matching result without hydrating off-page logs', async () => {
        const externalSource = { kind: 'codexHome', home: 'user' } as const;
        const sourceKey = resolveExternalSessionsSourceKey(externalSource)!;
        const key = { agentId: 'codex', sourceKey };
        const machineId = 'machine';
        const rows = [
            { remoteSessionId: 'former-keep', cwd: '/excluded', updatedAtMs: 200 },
            { remoteSessionId: 'unlinked', cwd: '/unlinked', updatedAtMs: 150 },
            { remoteSessionId: 'first', cwd: '/work/repo', updatedAtMs: 120 },
            { remoteSessionId: 'second', cwd: '/work/repo/sibling', updatedAtMs: 100 },
            { remoteSessionId: 'third', cwd: '/work/repo/sibling', updatedAtMs: 90 },
        ];
        function tag(remoteSessionId: string) {
            return resolveExternalSessionTagLookupCandidates({
                machineId, agentId: 'codex', remoteSessionId, source: externalSource,
                releasedPersistedSource: externalSource, sourceKey, releasedSourceKeys: [sourceKey],
            })[0]!.tag;
        }
        const linked = new Map(rows.filter(row => row.remoteSessionId !== 'unlinked')
            .map(({ remoteSessionId }) => [tag(remoteSessionId), createSessionRecordFixture({
                id: `home-${remoteSessionId}`, encryptionMode: 'plain',
            })]));
        const lookup = vi.mocked(lookupSessionsByTags);
        lookup.mockImplementation(async ({ tags }) => {
            const sessions = tags.flatMap(value => linked.get(value) ?? []);
            return { state: 'available', tags, sessions, externalIdentities: tags.flatMap(value => {
                const session = linked.get(value);
                return session ? [{ sessionId: session.id, externalIdentityTag: value, tagMatched: true }] : [];
            }) };
        });
        const hydrated: string[] = [];
        const source: LocalHistorySource = {
            key, label: 'Codex', storage: 'files',
            annotation: { credentials: { token: 'fixture', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                machineId, agentId: 'codex', source: externalSource, sourceKeyOwner: { sourceKey, resolveSourceKey: resolveExternalSessionsSourceKey } },
            async listMetadata() { return rows; },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, sizeBytes: 1,
                    subagentTranscripts: 0, paths: null, mtimeMs: rows.find(row => row.remoteSessionId === remoteSessionId)!.updatedAtMs }));
            },
            async hydrate(candidates) {
                hydrated.push(...candidates.map(row => row.remoteSessionId));
                return candidates;
            },
        };
        const inventory = createAgentSessionsInventory({
            discover: async () => [source],
            readKept: async () => rows.map(({ remoteSessionId, updatedAtMs }) => ({
                ...key, remoteSessionId, activityMs: updatedAtMs, keptMs: updatedAtMs,
                touchedMtimeMs: remoteSessionId === 'former-keep' ? updatedAtMs - 1 : updatedAtMs,
            })),
        });
        const release = inventory.retainView();
        try {
            const query = { kept: true, linked: true, pageSize: 1 };
            const page = await inventory.list(query);
            expect(page).toMatchObject({
                rows: [{ remoteSessionId: 'first', keptAtMs: 120, linkedSessionId: 'home-first' }], totalCount: 3, nextCursor: '1',
                projectFacets: { paths: ['/work/repo', '/work/repo/sibling'], complete: true },
            });
            expect(lookup).toHaveBeenCalledTimes(1);
            const next = await inventory.list({ ...query, cursor: page.nextCursor! });
            expect(next).toMatchObject({
                rows: [{ remoteSessionId: 'second' }], totalCount: 3, nextCursor: '2', projectFacets: page.projectFacets,
            });
            await expect(inventory.list({ ...query, projectPath: '/work/repo' })).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'first' }], totalCount: 1, nextCursor: null,
            });
            lookup.mockResolvedValueOnce({ state: 'unavailable' });
            await expect(inventory.list({ linked: true })).resolves.toMatchObject({
                rows: [], totalCount: 0, annotationsIncomplete: true, projectFacets: { paths: [], complete: false },
            });
            expect(hydrated).toEqual(['first', 'second']);
        } finally {
            lookup.mockReset();
            release();
        }
    });

    it('adopts the first outstanding census when the Storage watch is admitted just after the request', async () => {
        const began = createDeferred();
        const enumerated = createDeferred();
        let walks = 0;
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' }, label: 'Fixture', storage: 'files',
            async listMetadata() {
                walks++;
                began.resolve();
                await enumerated.promise;
                return [];
            },
            async describe() { return []; },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        const cold = inventory.readSnapshot();
        await began.promise;
        const release = inventory.retainView();
        const listed = inventory.list({});
        enumerated.resolve();
        await Promise.all([cold, listed]);
        expect(walks).toBe(1);
        release();
        await inventory.readSnapshot();
        await inventory.readSnapshot();
        expect(walks).toBe(3);
    });

    it('answers a waiting list when the Storage watch re-arms, then stops the census once nobody waits', async () => {
        const began = createDeferred();
        const enumerated = createDeferred();
        let censusSignal: AbortSignal | undefined;
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' }, label: 'Fixture', storage: 'files',
            async listMetadata(signal) {
                censusSignal = signal;
                began.resolve();
                await enumerated.promise;
                signal?.throwIfAborted();
                return [{ remoteSessionId: 'session', updatedAtMs: 100, logFacts: { sizeBytes: 2, primaryPath: '/fixture/session.jsonl' } }];
            },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, sizeBytes: 2,
                    subagentTranscripts: 0, paths: ['/fixture/session.jsonl'], mtimeMs: 100 }));
            },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        const releaseWatch = inventory.retainView();
        const listed = inventory.list({});
        await began.promise;
        releaseWatch();
        enumerated.resolve();
        await expect(listed).resolves.toMatchObject({ rows: [{ remoteSessionId: 'session' }], totalCount: 1 });
        expect(censusSignal?.aborted).toBe(true);
    });

    it('revalidates a persisted path after closing Storage without enumerating the whole source', async () => {
        const path = '/fixture/project/session.jsonl';
        const companion = '/fixture/project/session/subagents';
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' },
            label: 'Fixture',
            storage: 'files',
            async resolveRoots() { return ['/fixture']; },
            async listMetadata() { throw new Error('Persisted path revalidation must not enumerate the source'); },
            async findCandidates(paths) {
                expect(paths).toEqual([companion]);
                return [{ remoteSessionId: 'session', updatedAtMs: 100,
                    logFacts: { sizeBytes: 2, primaryPath: path, relatedPaths: [companion] } }];
            },
            async describe(candidates) {
                expect(candidates).toEqual([{ remoteSessionId: 'session', paths: [path] }]);
                return [{ remoteSessionId: 'session', exists: true, sizeBytes: 2, subagentTranscripts: 1, paths: [path, companion], mtimeMs: 200 }];
            },
            async hydrate(candidates) { return candidates.map(candidate => ({ ...candidate, title: 'Fix the invoice total' })); },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        expect(await inventory.find([companion])).toMatchObject([{
            remoteSessionId: 'session', paths: [path, companion], updatedAtMs: 200, annotation: 'unknown', title: null,
        }]);
        // The pile, Review and Trash name a Session the way the page does.
        expect(await inventory.find([companion], true)).toMatchObject([{ remoteSessionId: 'session', title: 'Fix the invoice total' }]);
    });

    it('admits a listed log from a healthy source while preserving the failure for the unreadable roots', async () => {
        const path = '/fixture/healthy/session.jsonl';
        const failure = new ExternalSessionProviderFailureError({
            code: 'agent_error', operation: 'listCandidates', message: 'Fixture enumeration failed',
        });
        const healthy: LocalHistorySource = {
            key: { agentId: 'healthy', sourceKey: 'fixture' }, label: 'Healthy', storage: 'files',
            async resolveRoots() { return ['/fixture/healthy']; },
            async listMetadata() {
                return [{ remoteSessionId: 'fixture', updatedAtMs: 100, logFacts: { primaryPath: path, sizeBytes: 2 } }];
            },
            async describe() {
                return [{ remoteSessionId: 'fixture', exists: true, paths: [path], mtimeMs: 100, sizeBytes: 2, subagentTranscripts: 0 }];
            },
        };
        const unreadable: LocalHistorySource = {
            ...healthy, key: { agentId: 'unreadable', sourceKey: 'fixture' },
            async resolveRoots() { return ['/fixture/unreadable']; },
            async listMetadata() { throw failure; },
        };
        const inventory = createAgentSessionsInventory({
            discover: async () => [healthy, unreadable], readKept: async () => [],
        });
        const release = inventory.retainView();
        try {
            const page = await inventory.list({});
            expect(page).toMatchObject({
                rows: [{ paths: [path] }],
                unavailableSources: [{ source: unreadable.key, code: 'agent_error' }],
            });
            await expect(inventory.find([page.rows[0]!.paths![0]!], true)).resolves.toMatchObject([{ paths: [path] }]);
            await expect(inventory.find(['/fixture/unreadable/other.jsonl'], true)).rejects.toBe(failure);
            await expect(inventory.find(['/fixture'], true)).rejects.toBe(failure);
        } finally {
            release();
        }
    });

    it('enumerates metadata once for a watched view and enriches only the selected page', async () => {
        let walks = 0;
        const hydrated: string[][] = [];
        const described: string[][] = [];
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' },
            label: 'Fixture',
            storage: 'files',
            async listMetadata() {
                walks++;
                return [
                    { remoteSessionId: 'first', updatedAtMs: 100, logFacts: { sizeBytes: 2, primaryPath: '/fixture/first.jsonl' } },
                    { remoteSessionId: 'second', updatedAtMs: 200, logFacts: { sizeBytes: 1, primaryPath: '/fixture/second.jsonl' } },
                ];
            },
            async describe(candidates) {
                described.push(candidates.map(({ remoteSessionId }) => remoteSessionId));
                return candidates.map(({ remoteSessionId }) => ({
                    remoteSessionId, exists: true, sizeBytes: remoteSessionId === 'first' ? 2 : 1, subagentTranscripts: 0,
                    paths: [`/fixture/${remoteSessionId}.jsonl`], mtimeMs: 100,
                }));
            },
            async hydrate(candidates) {
                hydrated.push(candidates.map(({ remoteSessionId }) => remoteSessionId));
                return candidates.map(candidate => ({ ...candidate, title: `Title for ${candidate.remoteSessionId}` }));
            },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        const releaseFirst = inventory.retainView();
        const releaseSecond = inventory.retainView();
        expect(await inventory.readSnapshot()).toMatchObject([{ value: [{ candidate: { remoteSessionId: 'first' } }, { candidate: { remoteSessionId: 'second' } }] }]);
        const newest = await inventory.list({ sort: 'newest', pageSize: 1 });
        expect(newest).toMatchObject({ rows: [{ remoteSessionId: 'second', title: 'Title for second' }], totalCount: 2 });
        releaseFirst();
        const oldest = await inventory.list({ sort: 'oldest', pageSize: 1 });
        expect(oldest).toMatchObject({ rows: [{ remoteSessionId: 'first', title: 'Title for first' }], totalCount: 2 });
        expect(walks).toBe(1);
        expect(described).toEqual([['second'], ['first']]);
        expect(hydrated).toEqual([['second'], ['first']]);
        releaseSecond();
        const openAgain = inventory.retainView();
        expect(await inventory.readSnapshot()).toMatchObject([{ value: [{ candidate: { remoteSessionId: 'first' } }, { candidate: { remoteSessionId: 'second' } }] }]);
        expect(walks).toBe(2);
        openAgain();
    });

    it('finds a Codex session by the title and project the page shows, with one native read per match', async () => {
        const { createCodexExternalSessionsContribution } = await import('../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution');
        const { createThreadListingExec } = await import('../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/nativeHistoryExec.test-support');
        const home = await mkdtemp(join(tmpdir(), 'happier-history-codex-'));
        const hydrated: string[] = [];
        const ids = ['first', 'second', ...Array.from({ length: 60 }, (_, index) => `extra-${index}`)];
        let launches = 0;
        const codexSource = { kind: 'codexHome', home: 'user', homePath: home } as const;
        const codex = createCodexExternalSessionsContribution({ env: { CODEX_HOME: home } });
        const exec = createThreadListingExec([], ids.map(id => ({
            id, name: `Title for ${id}`, cwd: `/work/${id}`, createdAt: 0, updatedAt: 0,
        })), { items: [], onLaunch: () => { launches += 1; }, onThreadRead: id => { hydrated.push(id); } });
        const source: LocalHistorySource = {
            key: { agentId: 'codex', sourceKey: 'native' }, label: 'Codex', storage: 'files',
            async listMetadata() { return ids.map(remoteSessionId => ({ remoteSessionId, updatedAtMs: 100 })); },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, sizeBytes: 1,
                    subagentTranscripts: 0, paths: [`/fixture/${remoteSessionId}.jsonl`], mtimeMs: 100 }));
            },
            async hydrate(candidates, signal = new AbortController().signal) {
                const result = await codex.hydrateCandidates!({ source: codexSource, signal, exec,
                    candidates: candidates.map(({ remoteSessionId, updatedAtMs }) => ({ remoteSessionId, updatedAtMs })),
                    maxSerializedBytes: 64 * 1024,
                    managedEndpointRead: async () => { throw new Error('No managed endpoint for native files'); },
                    ripgrep: { run: async () => { throw new Error('Hydration does not search the log bodies'); } },
                });
                if (!result.ok) throw new Error(result.message);
                return candidates.map((candidate, index) => {
                    const display = result.value.candidates[index];
                    return { ...candidate, title: display?.title, cwd: display?.cwd };
                });
            },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        const release = inventory.retainView();
        try {
            const control = join(home, 'app-server-control');
            await mkdir(control);
            // The test exec stands in for the Codex proxy and its control socket.
            await writeFile(join(control, 'app-server-control.sock'), '');
            const initial = await inventory.list({ source: source.key, pageSize: 1 });
            const [shown] = initial.rows;
            expect(shown?.title).toBe('Title for first');
            expect(initial.projectFacets).toEqual({ paths: ['/work/first'], complete: false });
            expect(hydrated).toEqual(['first']);
            hydrated.length = 0;
            launches = 0;
            await expect(inventory.list({ projectPath: '/work/first' })).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'first' }], totalCount: 1,
                projectFacets: { paths: ['/work/first'], complete: false },
            });
            expect(hydrated).toEqual([]);
            expect(launches).toBe(0);
            await expect(inventory.list({ search: shown!.title!.toUpperCase() })).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'first', title: 'Title for first' }], totalCount: 1,
                projectFacets: { paths: ['/work/first'], complete: true } });
            expect(hydrated.sort()).toEqual(ids.slice(1).sort());
            expect(launches).toBe(1);
            hydrated.length = 0;
            await expect(inventory.list({ project: 'SECOND' })).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'second', project: '/work/second' }], totalCount: 1,
                projectFacets: { paths: ['/work/second'], complete: true } });
            expect(hydrated).toEqual([]);
            inventory.invalidate();
            await expect(inventory.list({ search: 'title for second' })).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'second', title: 'Title for second' }], totalCount: 1,
            });
            expect(hydrated.sort()).toEqual([...ids].sort());
        } finally {
            release();
            await rm(home, { recursive: true, force: true });
        }
    });

    it('searching inside Leaving soon reads the details of the logs that leave soon, and of no other', async () => {
        const hydrated: string[] = [];
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' }, label: 'Fixture', storage: 'files',
            async listMetadata() { return ['old', 'recent'].map((remoteSessionId, index) => ({ remoteSessionId, updatedAtMs: 100 + index * 1_000 })); },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, sizeBytes: 1,
                    subagentTranscripts: 0, paths: [`/fixture/${remoteSessionId}.jsonl`], mtimeMs: 100 }));
            },
            async hydrate(candidates) {
                hydrated.push(...candidates.map(({ remoteSessionId }) => remoteSessionId));
                return candidates.map(candidate => ({ ...candidate, title: 'Shared title' }));
            },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [],
            prepareDates: async () => ({ usesCleanup: false, read: updatedAtMs => updatedAtMs + 50 }), now: () => 100, noticeMs: 100 });
        await expect(inventory.list({ search: 'shared', leavingSoon: true })).resolves.toMatchObject({
            rows: [{ remoteSessionId: 'old', title: 'Shared title' }], totalCount: 1 });
        expect(new Set(hydrated)).toEqual(new Set(['old']));
    });
});
