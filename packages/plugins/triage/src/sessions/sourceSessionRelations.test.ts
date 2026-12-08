import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { JsonValue, PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';

import { activate } from '../accountRuntime.js';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SESSION_LINKS_INDEX_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { TriageReadSourceSessionLinksResultV1Schema, TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../internalTasks/identity.js';
import { createTriageSourceSessionRelations } from './sourceSessionRelations.js';
import { linkEntryToSession } from './entrySessionLinks.js';
import { testkitConfiguredInstance, testkitReadOnlySourceSnapshot, TESTKIT_LINK_DISPLAY } from './testkit/entrySessionTestkit.test-support.js';

describe('native PR Session relations', () => {
    it('reads only the requested Sessions from the corpus index', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        const configured = testkitConfiguredInstance();
        control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
            sourceQualifiedId: `${entryRef.source.pluginId}/${entryRef.source.localId}`, configured }));
        for (const sessionId of ['selected', 'outside']) {
            expect(await linkEntryToSession({ collections, entryRef, sessionId, display: TESTKIT_LINK_DISPLAY, nowMs: 1234 }))
                .toMatchObject({ status: 'linked' });
        }
        const query = vi.spyOn(collections.sessionLinks, 'query');
        const relations = createTriageSourceSessionRelations({ signal: new AbortController().signal,
            services: { actions: {}, targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => testkitReadOnlySourceSnapshot(), dispose() {},
            }) } },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections);

        const result = await relations.readSessions(['selected', 'empty']);

        expect(query).toHaveBeenCalledOnce();
        expect(query.mock.calls[0]?.[0]).toMatchObject({ index: CORPUS_SESSION_LINKS_INDEX_ID.bySession,
            prefixes: [['selected'], ['empty']] });
        expect(result.links.map(link => link.sessionId)).toEqual(['selected']);
    });

    it('retains the indexed corpus read refusal in each existing relation lane', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        const configured = testkitConfiguredInstance();
        control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
            sourceQualifiedId: entryRef.source.pluginId + '/' + entryRef.source.localId, configured }));
        // The Account Collection transport is the storage boundary.
        vi.spyOn(collections.sessionLinks, 'query').mockRejectedValue(new PluginError({
            code: 'account_storage_unavailable', retryable: true, details: { requestId: 'links-corpus-17' },
        }));
        const snapshot = testkitReadOnlySourceSnapshot();
        const relations = createTriageSourceSessionRelations({ signal: new AbortController().signal,
            services: { actions: {}, targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => snapshot, dispose() {},
            }) } },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections);
        const [read] = await relations.readEntries([{ entryRef, sourceInstanceId: configured.instance.sourceInstanceId }]);
        expect(TriageReadSourceSessionLinksResultV1Schema.parse(read?.result)).toMatchObject({
            kind: 'failed', links: [], lanes: [{ health: { kind: 'failed', invocationError: {
                code: 'account_storage_unavailable', requestId: 'links-corpus-17', retryable: true,
            } } }],
        });
    });
    it('retains the source Request ID in the failed exact relation result', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        const configured = testkitConfiguredInstance();
        control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
            sourceQualifiedId: entryRef.source.pluginId + '/' + entryRef.source.localId, configured }));
        const source = testkitReadOnlySourceSnapshot().contributions[0]!;
        const relations = createTriageSourceSessionRelations({ signal: new AbortController().signal,
            services: { targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: [{
                ...source, descriptor: { ...source.descriptor, sessionRelations: { kindIds: [entryRef.kindId] } },
                operations: { readSessionLinks: { role: 'read' }, linkSession: { role: 'write' } },
            }] }), dispose() {} }) }, actions: { executeAdmittedTargetedOperation: async () => ({
                kind: 'failed', failure: { class: 'transient', code: 'source_links_unavailable', requestId: 'links-source-17' },
            }) } },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections); // Host admission and dispatch boundaries.
        const result = await relations.read({ entryRef, sourceInstanceId: configured.instance.sourceInstanceId });
        expect(result).toMatchObject({ kind: 'failed', links: [], lanes: [{ health: {
            kind: 'failed', failure: { code: 'source_links_unavailable', requestId: 'links-source-17' },
        } }] });
    });
    it('reads the first selected PR through Account activation without a retained census', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        const configured = testkitConfiguredInstance();
        control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
            sourceQualifiedId: `${entryRef.source.pluginId}/${entryRef.source.localId}`, configured }));
        const retained = await linkEntryToSession({ collections, entryRef, sessionId: 'retained-session',
            display: TESTKIT_LINK_DISPLAY, nowMs: 1234 });
        if (retained.status !== 'linked') throw new Error('Expected a retained development row');
        const censusReads = vi.spyOn(collections.sessionLinks, 'query');
        const source = testkitReadOnlySourceSnapshot().contributions[0]!;
        // Account storage and admitted source dispatch are host transport boundaries.
        const context = { surface: 'api', signal: new AbortController().signal, services: {
            storage: { account: { collection: (definition: PluginAccountCollectionDefinition) =>
                definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                    : definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
            targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: [{ ...source,
                descriptor: { ...source.descriptor, sessionRelations: { kindIds: [entryRef.kindId] } },
                operations: { readSessionLinks: { role: 'read' }, linkSession: { role: 'write' } },
            }] }), dispose() {} }) },
            actions: { executeAdmittedTargetedOperation: async () => ({ kind: 'complete', links: [{
                localRef: { kindId: entryRef.kindId, collisionScope: entryRef.collisionScope, entryId: entryRef.entryId },
                sessionId: 'native-session', linkedAtMs: 5678, displayPath: 'Native PR',
            }] }) },
        } } as unknown as Parameters<PluginAccountActionHandler>[1];
        const handlers = new Map<string, PluginAccountActionHandler<JsonValue, JsonValue | void>>();
        activate({ resources: { registerDynamicResource() {} }, actions: { register(id, handler) {
            handlers.set(id, handler);
        } } } as PluginAccountApi);
        const read = handlers.get(TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1);
        if (read === undefined) throw new Error('Expected the registered relation owner');
        const result = TriageReadSourceSessionLinksResultV1Schema.parse(await read({ v: 1, entryRef,
            sourceInstanceId: configured.instance.sourceInstanceId }, context));

        expect(censusReads).toHaveBeenCalledTimes(0);
        expect(result).toMatchObject({ kind: 'complete', links: [{ entryRef, sessionId: 'native-session' }] });
        expect(result.links).toHaveLength(1);
        expect(await collections.sessionLinks.get(retained.linkTag)).not.toBeNull();
    });

    it('skips configured-source inventory for empty and task-only readEntries batches', async () => {
        const { collections } = createTestkitCorpusCollections();
        const sourceInstanceReads = vi.spyOn(collections.sourceInstances, 'query');
        let contributionReads = 0;
        const relations = createTriageSourceSessionRelations({ signal: new AbortController().signal,
            services: {
                actions: {},
                targetedContributions: { observeForSelf: () => ({
                    readCurrent: async () => { contributionReads++; return testkitReadOnlySourceSnapshot(); },
                    dispose() {},
                }) },
            },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections, undefined, async () => ({
            status: 'ok', todos: [],
        } as never));

        expect(await relations.readEntries([])).toEqual([]);
        expect(contributionReads).toBe(0);
        expect(sourceInstanceReads).toHaveBeenCalledTimes(0);

        const taskEntryRef = {
            source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1('task-1'),
        };
        const [taskRead] = await relations.readEntries([{ entryRef: taskEntryRef }]);
        expect(taskRead?.result.kind).toBe('complete');
        expect(sourceInstanceReads).toHaveBeenCalledTimes(0);
    });

    it('deduplicates identical source-owned selections and keeps issues off readSessionLinks in readEntries', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const configured = testkitConfiguredInstance();
        const sourceId = `${configured.instance.source.pluginId}/${configured.instance.source.localId}`;
        control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
            sourceQualifiedId: sourceId, configured }));
        const pr1 = { ...testkitEntryRef(), kindId: 'pull-request', entryId: '101' };
        const pr2 = { ...testkitEntryRef(), kindId: 'pull-request', entryId: '102' };
        const issue = { ...testkitEntryRef(), kindId: 'issue', entryId: '201' };
        await linkEntryToSession({ collections, entryRef: issue, sessionId: 'session-issue',
            display: TESTKIT_LINK_DISPLAY, nowMs: 1234 });

        const sourceInstanceReads = vi.spyOn(collections.sourceInstances, 'query');
        const corpusReads = vi.spyOn(collections.sessionLinks, 'query');
        let contributionReads = 0;
        const executeAdmittedTargetedOperation = vi.fn(async (_op: unknown, input: { localRef: { entryId: string; kindId: string; collisionScope: string } }) => ({
            kind: 'complete' as const,
            links: [{
                localRef: input.localRef,
                sessionId: `session-pr-${input.localRef.entryId}`,
                linkedAtMs: 5000,
                displayPath: `PR #${input.localRef.entryId}`,
            }],
        }));
        const source = testkitReadOnlySourceSnapshot().contributions[0]!;
        const relations = createTriageSourceSessionRelations({ signal: new AbortController().signal,
            services: {
                targetedContributions: { observeForSelf: () => ({ readCurrent: async () => {
                    contributionReads++;
                    return { contributions: [{
                        ...source,
                        descriptor: { ...source.descriptor, sessionRelations: { kindIds: ['pull-request'] } },
                        operations: { readSessionLinks: { role: 'read' }, linkSession: { role: 'write' } },
                    }] };
                }, dispose() {} }) },
                actions: { executeAdmittedTargetedOperation },
            },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections);

        const sourceInstanceId = configured.instance.sourceInstanceId;
        const results = await relations.readEntries([
            { entryRef: pr1, sourceInstanceId },
            { entryRef: pr1, sourceInstanceId },
            { entryRef: pr2, sourceInstanceId },
            { entryRef: issue, sourceInstanceId },
        ]);

        expect(results).toHaveLength(4);
        expect(results[0]?.result.links.map(l => l.sessionId)).toEqual(['session-pr-101']);
        expect(results[1]?.result.links.map(l => l.sessionId)).toEqual(['session-pr-101']);
        expect(results[2]?.result.links.map(l => l.sessionId)).toEqual(['session-pr-102']);
        expect(results[3]?.result.links.map(l => l.sessionId)).toEqual(['session-issue']);
        expect(executeAdmittedTargetedOperation).toHaveBeenCalledTimes(2);
        expect(contributionReads).toBe(1);
        expect(sourceInstanceReads).toHaveBeenCalledTimes(1);
        expect(corpusReads).toHaveBeenCalledTimes(1);
    });
});
