import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../protocol/src/reviews/reviewArtifactV1.testkit.js';
import {
    PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
} from '@happier-dev/plugin-sdk/collections';
import {
    MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
    TriageDetailSurfaceInputV1Schema,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { setAdmittedReview, setReviewSkip } from '../corpus/marks/setPinned.js';
import { linkEntryToSession } from '../sessions/entrySessionLinks.js';
import {
    TriageReadEntryDetailInputV1Schema,
    TriageReadEntryDetailResultV1Schema,
} from './entryDetailProtocol.js';
import { createTriageReadEntryDetailActionHandler } from './readEntryDetail.js';
import type { TriageAdmittedSourceV1 } from './listEntries.js';
import { readTriageEntryDetailState } from '../ui/detail/useTriageEntryDetail.js';
import { TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../../../telemetry/src/exceptions/source.js';
import { readActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';

/**
 * The durable half of one mounted detail input.
 *
 * The shell can select a row; without this read it holds nothing the strict
 * `TriageDetailSurfaceInputV1` will admit, because two of that value's three
 * members are Account Collection state a mounted surface cannot reach. These
 * cases preserve the exact source and connection correspondence for every
 * same-Account reader, including other installed plugins.
 */

import { SOURCE, OTHER_SOURCE, INSTANCE_A, INSTANCE_B, SESSION_ID, ENTRY_REF, configuredInstance,
    instanceRow, caller, createContext, detailInput, seedTwoConnections } from './readEntryDetail.test-support.js';

describe('the entry detail read', () => {
    it('opens a setup-free exceptions entry by its catalog row address with its linked Session', async () => {
        const { collections } = createTestkitCorpusCollections();
        // The host contribution boundary supplies the source descriptor; no executable relation role is declared.
        const source = { contributor: { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
            contributionId: TELEMETRY_EXCEPTION_SOURCE_V1.localId }, descriptor: TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1,
            operations: {} } as unknown as TriageAdmittedSourceV1;
        const context = createContext({ collections, hostSurface: 'ui', sources: [source] });
        const entryRef = { source: TELEMETRY_EXCEPTION_SOURCE_V1, kindId: 'exception', collisionScope: 'account', entryId: 'exception-1' };
        const admitted = indexTriageAdmittedSourcesV1([source]);
        const catalog = await readActiveConfiguredSourceRows(collections.sourceInstances, {
            accountDataSources: readAccountDataSourceRecordsV1(admitted),
        });
        const record = catalog.records.find(row => row.value.sourceQualifiedId === 'happier.telemetry/exceptions');
        expect(record).toBeDefined();
        if (!record) throw new Error('Missing exceptions catalog row');
        expect(await linkEntryToSession({ collections, entryRef, sessionId: SESSION_ID, nowMs: 2_000,
            display: { locator: { v: 1, displayPath: 'Exception 1' }, scopeLabel: 'Happier exceptions' },
        })).toMatchObject({ status: 'linked' });
        const handler = createTriageReadEntryDetailActionHandler();
        const input = { v: 1 as const, entryRef, sourceInstanceId: record.value.configured.instance.sourceInstanceId };
        const ordinary = await handler(input, context);
        expect(ordinary).toMatchObject({ kind: 'read', instance: record.value.configured });
        if (ordinary.kind !== 'read') throw new Error('Expected the admitted detail');
        expect(ordinary.linkedSessions).toEqual([{ sessionId: SESSION_ID, updatedAtMs: 2_000 }]);
        expect(await handler({ ...input, sourceInstanceRowId: record.rowId }, context)).toEqual(ordinary);
        expect(await handler({ ...input, sourceInstanceRowId: 'missing-exceptions-row' }, context)).toEqual({ kind: 'unavailable' });
        expect((await collections.sourceInstances.query({ index: 'by-lifecycle', order: 'asc' })).rows).toEqual([]);
    });

    it.each(['present', 'wrongId', 'retired', 'wrongSource', 'missing', 'denied'] as const)(
        'resolves a known row address without catalog discovery when it is %s', async mode => {
            const { collections, control } = createTestkitCorpusCollections();
            const sourceInstanceRowId = `a${'0'.repeat(42)}`;
            const configured = configuredInstance({ source: mode === 'wrongSource' ? OTHER_SOURCE : SOURCE,
                sourceInstanceId: mode === 'wrongId' ? INSTANCE_B : INSTANCE_A, token: 'canonical' });
            if (mode !== 'missing') control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
                tag: sourceInstanceRowId, configured, ...(mode === 'retired' ? { lifecycle: 'retired' } : {}),
            })));
            for (let index = 0; index < 200; index++) control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
                tag: String(index).padStart(43, 'b'), configured: configuredInstance({ source: OTHER_SOURCE,
                    sourceInstanceId: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`, token: `unrelated-${index}` }),
            })));
            const get = vi.spyOn(collections.sourceInstances, 'get');
            const query = vi.spyOn(collections.sourceInstances, 'query');
            if (mode === 'denied') get.mockRejectedValueOnce(new Error('Account row read denied'));
            const context = createContext({ collections, hostSurface: 'ui' });
            const state = await readTriageEntryDetailState({ executeAction: async (_action, input) => (
                await createTriageReadEntryDetailActionHandler()(TriageReadEntryDetailInputV1Schema.parse(input), context)
            ) }, { selection: { entryRef: ENTRY_REF, sourceInstanceId: INSTANCE_A, sourceInstanceRowId }, observation: {
                entryRef: ENTRY_REF, observedAtMs: 2_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
            } });
            expect(state).toMatchObject(mode === 'retired'
                ? { kind: 'unreachable', failure: { code: 'triage_source_retired', data: { retryable: false } } }
                : { kind: mode === 'present' ? 'ready' : mode === 'denied' ? 'unreachable' : 'unavailable' });
            if (state.kind === 'ready') expect(state.input.instance).toEqual(configured);
            expect(get).toHaveBeenCalledTimes(1);
            expect(query).not.toHaveBeenCalled();
        },
    );

    it('lets another same-Account plugin load the configured entry detail', async () => {
        const { collections } = await seedTwoConnections();
        const context = createContext({ collections, callerPluginId: OTHER_SOURCE.pluginId });
        const sourceReads = vi.spyOn(context.services.targetedContributions, 'observeForSelf');
        const state = await readTriageEntryDetailState({ executeAction: async (_action, input) => (
            await createTriageReadEntryDetailActionHandler()(TriageReadEntryDetailInputV1Schema.parse(input), context)
        ) }, { selection: { entryRef: ENTRY_REF, sourceInstanceId: INSTANCE_A }, observation: {
            entryRef: ENTRY_REF, observedAtMs: 2_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } });
        expect(state).toMatchObject({ kind: 'ready' });
        expect(sourceReads).toHaveBeenCalledTimes(1);
    });

    it.each(['typed', 'untyped'] as const)('opens the entry while a %s Session-link refusal reaches the mounted reader', async kind => {
        const { collections } = await seedTwoConnections();
        const failure = new PluginError({ code: 'machine_not_found', retryable: false,
            details: { requestId: 'detail-request-51' }, diagnostics: [{ code: 'target_machine_required', severity: 'error' }] });
        const context = createContext({ collections, relationFailure: kind === 'typed' ? failure : new Error('External transport failed') });
        let reads = 0;
        const state = await readTriageEntryDetailState({ executeAction: async (_action, input) => {
            reads++;
            return await createTriageReadEntryDetailActionHandler()(TriageReadEntryDetailInputV1Schema.parse(input), context);
        } }, { selection: { entryRef: ENTRY_REF, sourceInstanceId: INSTANCE_A }, observation: {
            entryRef: ENTRY_REF, observedAtMs: 2_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } });
        expect(state).toMatchObject({ kind: 'ready', linkedSessions: [], linkedSessionsAttention: true });
        expect(reads).toBe(1);
    });

    it.each(['ui', 'voice', 'agent', 'mcp', 'cli', 'api'] as const)('returns the exact admitted configured connection to a host %s caller', async (hostSurface) => {
        const { collections } = await seedTwoConnections();
        const handler = createTriageReadEntryDetailActionHandler();
        const context = createContext({ collections, hostSurface });
        const result = await handler(detailInput(INSTANCE_A), context);
        expect(result.kind).toBe('read');
        if (result.kind !== 'read') return;
        expect(result.instance.instance).toEqual({ source: SOURCE, sourceInstanceId: INSTANCE_A });
        expect(await handler({ ...detailInput(INSTANCE_A), entryRef: { ...ENTRY_REF, kindId: 'undeclared' } },
            context)).toEqual({ kind: 'unavailable' });
        expect(await handler(detailInput(INSTANCE_A), { ...context, caller: caller(OTHER_SOURCE.pluginId) }))
            .toEqual(result);
    });

    it('reports when the bounded linked-Session page has more rows', async () => {
        const { collections } = await seedTwoConnections();
        expect(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1)
            .toBe(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1);
        for (let index = 0; index < MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1; index += 1) {
            await linkEntryToSession({
                collections,
                entryRef: ENTRY_REF,
                display: { locator: { v: 1, displayPath: 'example/repository#17' }, scopeLabel: 'example/repository' },
                sessionId: `session-${index}`,
                nowMs: 2_000 + index,
            });
        }

        const result = TriageReadEntryDetailResultV1Schema.parse(
            await createTriageReadEntryDetailActionHandler()(
                detailInput(INSTANCE_A),
                createContext({ collections }),
            ),
        );

        expect(result.kind).toBe('read');
        if (result.kind !== 'read') return;
        expect(result.linkedSessions).toHaveLength(MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1);
        expect(result.linkedSessionsNextCursor).toBeDefined();
        if (result.linkedSessionsNextCursor === undefined) return;

        const continued = TriageReadEntryDetailResultV1Schema.parse(
            await createTriageReadEntryDetailActionHandler()(
                { ...detailInput(INSTANCE_A), linkedSessionsCursor: result.linkedSessionsNextCursor },
                createContext({ collections }),
            ),
        );
        expect(continued.kind).toBe('read');
        if (continued.kind !== 'read') return;
        expect(continued.linkedSessions).toHaveLength(1);
        expect(continued.linkedSessionsNextCursor).toBeUndefined();
        expect(result.linkedSessions.map((session) => session.sessionId))
            .not.toContain(continued.linkedSessions[0]?.sessionId);
    });

    it('returns the exact selected connection when several observe one entry', async () => {
        const { collections } = await seedTwoConnections();

        const result = TriageReadEntryDetailResultV1Schema.parse(
            await createTriageReadEntryDetailActionHandler()(
                detailInput(INSTANCE_B),
                createContext({ collections }),
            ),
        );

        expect(result.kind).toBe('read');
        if (result.kind !== 'read') return;
        // The selected one, not the first. With two connections on the same
        // logical entry, opening the wrong one silently shows a different
        // provider's truth under the row the reader pressed.
        expect(result.instance.instance.sourceInstanceId).toBe(INSTANCE_B);
        expect(result.instance.configuration.token).toBe('token-b');
        expect(result.linkedSessions).toEqual([]);
    });

    it('retains links without Session summaries through the published strict detail boundary', async () => {
        const { collections } = await seedTwoConnections();
        await linkEntryToSession({
            collections,
            entryRef: ENTRY_REF,
            display: { locator: { v: 1, displayPath: 'example/repository#17' }, scopeLabel: 'example/repository' },
            sessionId: SESSION_ID,
            nowMs: 2_000,
        });

        const result = TriageReadEntryDetailResultV1Schema.parse(
            await createTriageReadEntryDetailActionHandler()(
                detailInput(INSTANCE_A),
                createContext({
                    collections,
                }),
            ),
        );

        expect(result.kind).toBe('read');
        if (result.kind !== 'read') return;
        expect(result.linkedSessions).toEqual([{
            sessionId: SESSION_ID,
            updatedAtMs: 2_000,
        }]);
        // The whole point of the read: what it returns has to satisfy the exact
        // schema the mounted source detail is admitted through.
        expect(() => TriageDetailSurfaceInputV1Schema.parse({
            v: 1,
            instance: result.instance,
            observation: {
                entryRef: ENTRY_REF,
                observedAtMs: 4_000,
                locator: testkitLocator(),
                snapshot: testkitSnapshot(),
                viewer: testkitViewer(),
            },
            linkedSessions: result.linkedSessions,
            linkedSessionsHasMore: result.linkedSessionsNextCursor !== undefined,
        })).not.toThrow();
    });

    it('reads the admitted Review while the configured source Session-link read is pending', async () => {
        const { collections } = await seedTwoConnections();
        const admittedReview = { reviewId: 'review-admitted', roundOrdinal: 3 };
        await setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview,
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        const relations = Promise.withResolvers<unknown>();
        const readRelations = vi.fn(() => relations.promise);
        const readReview = vi.fn(async (reviewId: string) => ({ review: { reviewId } }));
        const outcome = createTriageReadEntryDetailActionHandler()(detailInput(INSTANCE_A),
            createContext({ collections, readRelations, readReview }));
        try {
            await vi.waitFor(() => expect(readRelations).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(readReview.mock.calls).toEqual([[admittedReview.reviewId]]));
        } finally {
            relations.resolve({ kind: 'complete', links: [{ sessionId: SESSION_ID,
                linkedAtMs: 2_000, displayPath: 'example/repository#17',
                localRef: { kindId: ENTRY_REF.kindId, collisionScope: ENTRY_REF.collisionScope,
                    entryId: ENTRY_REF.entryId } }] });
        }
        expect(await outcome).toMatchObject({ kind: 'read', admittedReview, linkedSessions: [{ sessionId: SESSION_ID }] });
    });

    it('carries the entry\'s admitted Review and round into the mounted detail input, and omits a missing Review without erasing the stored relation', async () => {
        const { collections } = await seedTwoConnections();
        const admittedReview = { reviewId: 'review-admitted', roundOrdinal: 3 };
        let refusal: string | undefined;
        const readReview = vi.fn(async (reviewId: string) => {
            if (refusal !== undefined) throw new PluginError({ code: refusal });
            return { review: { reviewId } };
        });
        const read = async () => await readTriageEntryDetailState({ executeAction: async (_action, input) => (
            await createTriageReadEntryDetailActionHandler()(TriageReadEntryDetailInputV1Schema.parse(input), createContext({ collections, readReview }))
        ) }, { selection: { entryRef: ENTRY_REF, sourceInstanceId: INSTANCE_A }, observation: {
            entryRef: ENTRY_REF, observedAtMs: 2_000, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
        } });

        const before = await read();
        expect(before.kind === 'ready' ? before.input.admittedReview : 'unread').toBeUndefined();
        await setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview,
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        const after = await read();
        expect(after.kind === 'ready' ? after.input.admittedReview : 'unread').toEqual(admittedReview);
        refusal = 'plugin_action_unavailable';
        const unavailable = await read();
        expect(unavailable.kind === 'ready' ? unavailable.input.admittedReview : 'unread').toEqual(admittedReview);
        refusal = 'review_not_found';
        const deleted = await read();
        expect(deleted.kind === 'ready' ? deleted.input.admittedReview : 'unread').toBeUndefined();
        expect(readReview.mock.calls).toEqual([[admittedReview.reviewId], [admittedReview.reviewId], [admittedReview.reviewId]]);
        refusal = undefined;
        const visibleAgain = await read();
        expect(visibleAgain.kind === 'ready' ? visibleAgain.input.admittedReview : 'unread').toEqual(admittedReview);
    });

    it('admits only the marked Review round for the returned head', async () => {
        const { collections } = await seedTwoConnections();
        const head = 'a'.repeat(40);
        const admittedReview = { reviewId: 'review-admitted', roundOrdinal: 3 };
        await setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview,
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        const read = (rounds: readonly { ordinal: number; reviewedHead: string }[]) => {
            const readReview = async () => ({ reviewContent: { rounds } });
            const request = { ...detailInput(INSTANCE_A), returnedReviewHead: head };
            return createTriageReadEntryDetailActionHandler()(request, createContext({ collections, readReview }));
        };
        expect(await read([{ ordinal: 3, reviewedHead: head }])).toMatchObject({ kind: 'read', admittedReview });
        expect(await read([{ ordinal: 2, reviewedHead: head }, { ordinal: 3, reviewedHead: 'b'.repeat(40) }]))
            .not.toHaveProperty('admittedReview');
        expect(await read([])).not.toHaveProperty('admittedReview');
    });

    it.each([
        { providerId: 'github', url: 'https://github.com/example/repository/pull/17',
            repository: 'example/repository', otherRepository: 'example/other' },
        { providerId: 'gitlab', url: 'https://gitlab.com/Example/Repository/-/merge_requests/17',
            repository: 'https://gitlab.com/example/repository', otherRepository: 'https://gitlab.com/example/other' },
    ])('reads the addressed returned Review after the $providerId pull request mark moves', async ({
        providerId, url, repository, otherRepository,
    }) => {
        const { collections } = await seedTwoConnections();
        const head = 'a'.repeat(40);
        const pushedHead = 'b'.repeat(40);
        const first = { reviewId: 'review-h1', roundOrdinal: 1 };
        const later = { reviewId: 'review-h2', roundOrdinal: 1 };
        const other = { reviewId: 'review-other-pr', roundOrdinal: 1 };
        const attempt = { sessionId: 'worker-session', runId: 'worker-run' };
        const scope = { serverId: 'home', accountId: 'requester' };
        const taskId = 'returned-task';
        const taskVersion = 4;
        const rows = new Map<string, { value: unknown; version: number }>([[`todo.${taskId}`, { value: {
            id: taskId, title: 'Returned change', createdAt: 1, updatedAt: 1, state: 'started', done: false,
            owner: scope.accountId, attemptBinding: attempt,
        }, version: taskVersion }]]);
        const port: AccountJsonKvCollectionPort = {
            read: async key => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [],
            mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
                rows.set(key, { value, version: version + 1 });
                return { key, version: version + 1 };
            }) }),
        };
        const taskAction = { scope, port, requireCurrent() {}, createId: () => taskId };
        let forgeHead = head;
        await expect(executeInternalTaskAction({
            ...taskAction, actionId: 'tasks.internal.transition', claimant: attempt,
            input: { taskId, expectedVersion: taskVersion, state: 'ready_for_review',
                claim: { kind: 'result', report: 'Changed the implementation', finish: { prRef: { url, headSha: head } } } },
            linkedEvidence: {
                readPullRequest: async () => ({ url, headSha: forgeHead, headBranch: 'feature', state: 'open' }),
                compareCommit: async () => undefined,
                readDeployment: async () => null,
            },
        })).resolves.toMatchObject({ status: 'applied' });

        const records = createInMemoryReviewRecordPortV1();
        const completedReview = async (address: typeof first, repository: string) => {
            await records.start({ reviewId: address.reviewId, title: 'Review', subjectKind: 'repository',
                sourceKind: 'direct', reviewedHead: forgeHead, startedAt: 1, reviewerIds: [],
                comparisonCapture: { target: { kind: 'machine', machineId: 'test-machine' }, input: {
                    cwd: '/repo', comparisonId: 'c'.repeat(64), source: {
                        kind: 'pullRequest', locator: { providerId, repository, number: 17 },
                    },
                } },
            });
            await records.settle({ ...address, outcome: 'completed', finishedAt: 2, runs: [] });
        };
        const markReview = (admittedReview: typeof first) => setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview,
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        await completedReview(first, repository);
        await markReview(first);
        await completedReview(other, otherRepository);
        forgeHead = pushedHead;
        await completedReview(later, repository);
        await markReview(later);
        const returned = await executeInternalTaskAction({ ...taskAction, actionId: 'tasks.internal.read',
            input: { taskId, ownerAccountId: scope.accountId } });
        expect(returned).toMatchObject({ status: 'applied', todo: { handoff: { prRef: { url, headSha: head } } } });
        if (returned.status !== 'applied' || !('todo' in returned) || !returned.todo.handoff?.prRef.headSha) {
            throw new Error('Missing returned PR head');
        }
        const pr = returned.todo.handoff.prRef;
        const read = (address?: typeof first, refused = false) => {
            const boundary = vi.fn(async (id: string, input: unknown) => {
                if (id === 'review.get' && isRecord(input) && typeof input.reviewId === 'string') {
                    if (refused) throw new PluginError({ code: 'review_not_found' });
                    return { review: { reviewId: input.reviewId } };
                }
                if (id === 'artifact.get' && isRecord(input) && typeof input.artifactId === 'string') {
                    const record = await records.read(input.artifactId);
                    if (record === null) throw new Error('Missing fixture Review');
                    const { rounds, ...header } = record;
                    return { artifact: { artifactId: input.artifactId, header, body: JSON.stringify({ v: 1, rounds }) } };
                }
                throw new Error('Unexpected Action');
            });
            const context = createContext({ collections, hostSurface: 'ui', executeAction: boundary });
            const request = TriageReadEntryDetailInputV1Schema.parse({ ...detailInput(INSTANCE_A), ...(address === undefined ? {} : {
                returnedReviewHead: pr.headSha, returnedReview: { ...address, pullRequestUrl: pr.url },
            }) });
            return { result: createTriageReadEntryDetailActionHandler()(request, context), boundary };
        };

        await expect(read(first).result).resolves.toMatchObject({ kind: 'read', admittedReview: first });
        expect(await read(later).result).not.toHaveProperty('admittedReview');
        expect(await read(other).result).not.toHaveProperty('admittedReview');
        expect(await read({ ...first, roundOrdinal: 2 }).result).not.toHaveProperty('admittedReview');
        const denied = read(first, true);
        await expect(denied.result).rejects.toMatchObject({ code: 'review_not_found' });
        expect(denied.boundary.mock.calls.map(([id]) => id)).toEqual(['review.get']);
        await expect(read().result).resolves.toMatchObject({ kind: 'read', admittedReview: later });
    });

    it('carries the entry\'s skipped Review only while it judged the observed head', async () => {
        const { collections } = await seedTwoConnections();
        const head = 'a'.repeat(40);
        const reviewSkip = { headSha: head, reason: 'draft' as const, occurrence: {}, automationId: 'automation-1',
            rules: { skipDrafts: true, baseRevision: 'b'.repeat(40), provenance: { skipDrafts: 'baseCommit' as const } } };
        await setReviewSkip({ collections, entryRef: ENTRY_REF, reviewSkip,
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        const read = async (headSha: string) => await readTriageEntryDetailState({ executeAction: async (_action, input) => (
            await createTriageReadEntryDetailActionHandler()(TriageReadEntryDetailInputV1Schema.parse(input), createContext({ collections }))
        ) }, { selection: { entryRef: ENTRY_REF, sourceInstanceId: INSTANCE_A }, observation: {
            entryRef: ENTRY_REF, observedAtMs: 2_000, locator: testkitLocator(), viewer: testkitViewer(),
            snapshot: testkitSnapshot({ reviewRevision: { baseSha: 'b'.repeat(40), headSha, nativeRevision: headSha } }),
        } });

        const current = await read(head);
        expect(current.kind === 'ready' ? current.input.reviewSkip : 'unread').toEqual(reviewSkip);
        const pushed = await read('c'.repeat(40));
        expect(pushed.kind === 'ready' ? pushed.input.reviewSkip : 'unread').toBeUndefined();
    });

    it('refuses a retired connection instead of opening it', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
            tag: `a${'0'.repeat(42)}`,
            configured: configuredInstance({ source: SOURCE, sourceInstanceId: INSTANCE_A, token: 'token-a' }),
            lifecycle: 'retired',
        })));

        await expect(createTriageReadEntryDetailActionHandler()(
            detailInput(INSTANCE_A),
            createContext({ collections }),
        )).rejects.toMatchObject({ code: 'triage_source_retired', data: { retryable: false } });
        await expect(createTriageReadEntryDetailActionHandler()(
            TriageReadEntryDetailInputV1Schema.parse({ ...detailInput(INSTANCE_A), forSessionPullRequest: true }),
            createContext({ collections, hostSurface: 'agent' }),
        )).rejects.toMatchObject({
            code: 'sourceUnavailable',
            message: expect.stringContaining('Connect the repository in PRs & Issues'),
        });
    });

    it('refuses a connection that belongs to a different source than the entry', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
            tag: `c${'0'.repeat(42)}`,
            configured: configuredInstance({
                source: OTHER_SOURCE,
                sourceInstanceId: INSTANCE_A,
                token: 'token-other',
            }),
        })));

        const result = await createTriageReadEntryDetailActionHandler()(
            detailInput(INSTANCE_A),
            createContext({ collections }),
        );

        // Handing a tracker's routing token to a forge renderer is how a detail
        // reads the wrong provider under the user's own account.
        expect(result).toEqual({ kind: 'unavailable' });
    });

    it('keeps the durable detail read independent of daemon contribution state', async () => {
        const { collections } = await seedTwoConnections();

        const result = TriageReadEntryDetailResultV1Schema.parse(
            await createTriageReadEntryDetailActionHandler()(
                detailInput(INSTANCE_A),
                // The portable Account context supplies admitted descriptors
                // without requiring a daemon or Machine.
                createContext({ collections }),
            ),
        );

        expect(result.kind).toBe('read');
        if (result.kind !== 'read') return;
        expect(result.instance.instance.sourceInstanceId).toBe(INSTANCE_A);
        expect(Object.hasOwn(result, 'sourceDescriptor')).toBe(false);
    });

    it('lets another plugin read the exact source while refusing source and kind mismatches', async () => {
        const { collections } = await seedTwoConnections();
        const handler = createTriageReadEntryDetailActionHandler();
        const context = createContext({ collections, callerPluginId: OTHER_SOURCE.pluginId });
        const input = detailInput(INSTANCE_A);
        expect(await handler(input, context)).toMatchObject({ kind: 'read', instance: {
            instance: { source: SOURCE, sourceInstanceId: INSTANCE_A },
        } });
        expect(await handler({ ...input, entryRef: { ...ENTRY_REF, source: OTHER_SOURCE } }, context))
            .toEqual({ kind: 'unavailable' });
        expect(await handler({ ...input, entryRef: { ...ENTRY_REF, kindId: 'undeclared' } }, context))
            .toEqual({ kind: 'unavailable' });
    });

    it('skips user-mark and review.get reads when paging linked Sessions with linkedSessionsCursor', async () => {
        const { collections } = await seedTwoConnections();
        for (let index = 0; index < MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1; index += 1) {
            await linkEntryToSession({
                collections,
                entryRef: ENTRY_REF,
                display: { locator: { v: 1, displayPath: 'example/repository#17' }, scopeLabel: 'example/repository' },
                sessionId: `session-page-${index}`,
                nowMs: 1_000 + index,
            });
        }
        await setAdmittedReview({
            collections,
            entryRef: ENTRY_REF,
            admittedReview: { reviewId: 'review-paged-1', roundOrdinal: 1 },
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' },
            nowMs: 2_000,
        });

        const userMarkGetSpy = vi.spyOn(collections.userMarks, 'get');
        const readReview = vi.fn(async () => ({ id: 'review-paged-1' }));
        const handler = createTriageReadEntryDetailActionHandler();

        const first = TriageReadEntryDetailResultV1Schema.parse(
            await handler(detailInput(INSTANCE_A), createContext({ collections, readReview })),
        );
        expect(first.kind).toBe('read');
        if (first.kind !== 'read') return;
        expect(first.admittedReview?.reviewId).toBe('review-paged-1');
        expect(first.linkedSessionsNextCursor).toBeDefined();
        expect(userMarkGetSpy).toHaveBeenCalledTimes(1);
        expect(readReview).toHaveBeenCalledTimes(1);

        const second = TriageReadEntryDetailResultV1Schema.parse(
            await handler(
                { ...detailInput(INSTANCE_A), linkedSessionsCursor: first.linkedSessionsNextCursor },
                createContext({ collections, readReview }),
            ),
        );
        expect(second.kind).toBe('read');
        if (second.kind !== 'read') return;
        expect(second.linkedSessions.length).toBeGreaterThan(0);
        expect(userMarkGetSpy).toHaveBeenCalledTimes(1);
        expect(readReview).toHaveBeenCalledTimes(1);
    });

    it('skips userMarks review-outcome reads for non-pullRequest kinds', async () => {
        const { collections } = await seedTwoConnections();
        const taskSource = {
            contributor: { pluginId: SOURCE.pluginId, contributionId: SOURCE.localId },
            descriptor: {
                v: 1,
                purpose: 'triage-source',
                displayName: 'Example source',
                kinds: [{ id: 'task', workflowSubject: 'task', task: true, displayName: 'Task' }],
            },
            operations: {},
        } as unknown as TriageAdmittedSourceV1;
        const taskRef: TriageEntryRefV1 = Object.freeze({
            source: SOURCE,
            kindId: 'task',
            collisionScope: 'personal',
            entryId: 'task-1',
        });
        const userMarkTagSpy = vi.spyOn(collections.userMarks, 'identityTag');
        const userMarkGetSpy = vi.spyOn(collections.userMarks, 'get');
        const handler = createTriageReadEntryDetailActionHandler();

        const result = TriageReadEntryDetailResultV1Schema.parse(
            await handler(
                { v: 1, entryRef: taskRef, sourceInstanceId: INSTANCE_A },
                createContext({ collections, sources: [taskSource] }),
            ),
        );
        expect(result.kind).toBe('read');
        expect(userMarkTagSpy).toHaveBeenCalledTimes(0);
        expect(userMarkGetSpy).toHaveBeenCalledTimes(0);
    });
});
