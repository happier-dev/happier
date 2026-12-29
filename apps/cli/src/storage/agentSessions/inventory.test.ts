import { describe, expect, it } from 'vitest';

import { createDeferred } from '@/testkit/async/deferred';
import { createAgentSessionsInventory, type LocalHistorySource } from './inventory';

describe('local history inventory', () => {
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

    it('finds a session by the title and project the page shows, reading each log\'s details once per open view', async () => {
        const hydrated: string[] = [];
        const ids = ['first', 'second'];
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'fixture' }, label: 'Fixture', storage: 'files',
            async listMetadata() { return ids.map(remoteSessionId => ({ remoteSessionId, updatedAtMs: 100 })); },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, sizeBytes: 1,
                    subagentTranscripts: 0, paths: [`/fixture/${remoteSessionId}.jsonl`], mtimeMs: 100 }));
            },
            async hydrate(candidates) {
                hydrated.push(...candidates.map(({ remoteSessionId }) => remoteSessionId));
                return candidates.map(candidate => ({ ...candidate,
                    title: `Title for ${candidate.remoteSessionId}`, cwd: `/work/${candidate.remoteSessionId}` }));
            },
        };
        const inventory = createAgentSessionsInventory({ discover: async () => [source], readKept: async () => [] });
        const release = inventory.retainView();
        const [shown] = (await inventory.list({ source: source.key })).rows;
        hydrated.length = 0;
        await expect(inventory.list({ search: shown!.title!.toUpperCase() })).resolves.toMatchObject({
            rows: [{ remoteSessionId: 'first', title: 'Title for first' }], totalCount: 1 });
        expect(hydrated.slice(0, ids.length)).toEqual(ids);
        hydrated.length = 0;
        await expect(inventory.list({ project: 'SECOND' })).resolves.toMatchObject({
            rows: [{ remoteSessionId: 'second', project: '/work/second' }], totalCount: 1 });
        // Only the row the page shows is read afresh.
        expect(hydrated).toEqual(['second']);
        release();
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
            prepareDates: async () => updatedAtMs => updatedAtMs + 50, now: () => 100, noticeMs: 100 });
        await expect(inventory.list({ search: 'shared', leavingSoon: true })).resolves.toMatchObject({
            rows: [{ remoteSessionId: 'old', title: 'Shared title' }], totalCount: 1 });
        expect(new Set(hydrated)).toEqual(new Set(['old']));
    });
});
