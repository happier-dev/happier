import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TriageConfiguredSourceInstanceV1Schema,
    type TriageScanResultV1,
    type TriageListScopeUnitsResultV1,
} from '@happier-dev/triage-protocol/v1';

import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../actions/entryDetailProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from '../actions/reobserveEntryProtocol.js';
import { listTriageEntries, type TriageAdmittedSourceV1 } from '../actions/listEntries.js';
import { createTriageResolveResourceActionHandler } from '../actions/resolveResource.js';
import { createTriageCreateTaskActionHandler } from '../actions/tasks.js';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import { TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '../actions/taskOriginProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { readFixPullRequestSources } from '../corpus/marks/fixPullRequests.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../internalTasks/identity.js';
import { readTriageEntrySessionFactsV1 } from '../sessions/readEntrySessionFacts.js';
import { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';

const fixture = createTriageSourceV1Fixture();

describe('Packet 2 concurrency cost contracts', () => {
    it('overlaps reobserve-v1 and read-detail-v1 in readTriageEntrySessionFactsV1', async () => {
        const reobserveGate = Promise.withResolvers<unknown>();
        let detailStartedBeforeReobserveSettled = false;
        let reobserveSettled = false;

        const host = {
            executeAction: async (action: string | { localId: string }) => {
                const id = typeof action === 'string' ? action : action.localId;
                if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                    const result = await reobserveGate.promise;
                    reobserveSettled = true;
                    return result;
                }
                if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                    detailStartedBeforeReobserveSettled = !reobserveSettled;
                    return {
                        kind: 'read',
                        instance: fixture.configuredInstance,
                        linkedSessions: [],
                    };
                }
                throw new Error(`Unexpected action ${id}`);
            },
        };

        const run = readTriageEntrySessionFactsV1(
            host,
            {
                entryRef: fixture.detailInput.observation.entryRef,
                sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
            },
            undefined,
            new AbortController().signal,
        );

        await new Promise((resolve) => setTimeout(resolve, 20));
        reobserveGate.resolve({
            kind: 'observed',
            entryRef: fixture.detailInput.observation.entryRef,
            observation: {
                sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
                observedAtMs: 1000,
                outcome: {
                    kind: 'present',
                    locator: testkitLocator(),
                    snapshot: testkitSnapshot(),
                    viewer: testkitViewer(),
                },
            },
        });
        const result = await run;
        expect(result).not.toBeNull();
        expect(detailStartedBeforeReobserveSettled).toBe(true);
    });

    it('overlaps userMarks.get and sourceRelations.read in readFixPullRequestSources', async () => {
        const { collections } = createTestkitCorpusCollections();
        const markGate = Promise.withResolvers<undefined>();
        let markSettled = false;
        let relationsStartedBeforeMarkSettled = false;

        const wrappedCollections = {
            userMarks: {
                ...collections.userMarks,
                get: async () => {
                    const value = await markGate.promise;
                    markSettled = true;
                    return value;
                },
            },
        };

        const run = readFixPullRequestSources({
            collections: wrappedCollections,
            sourceRelations: {
                read: async () => {
                    relationsStartedBeforeMarkSettled = !markSettled;
                    return { kind: 'complete', links: [] };
                },
                readSessions: async () => ({ kind: 'complete', links: [] }),
            },
            entryRef: testkitEntryRef(),
        });

        await new Promise((resolve) => setTimeout(resolve, 20));
        markGate.resolve(undefined);
        const result = await run;
        expect(result.incomplete).toBe(false);
        expect(relationsStartedBeforeMarkSettled).toBe(true);
    });

    it('overlaps multi-scope readSessionLinks and corpus sessionLinks reads in createTriageSourceSessionRelations', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const sourceA = { pluginId: 'happier.source.a', localId: 'a' } as const;
        const sourceB = { pluginId: 'happier.source.b', localId: 'b' } as const;
        const idA = '11111111-1111-4111-8111-111111111111';
        const idB = '22222222-2222-4222-8222-222222222222';
        for (const [index, [source, sourceInstanceId]] of [[sourceA, idA], [sourceB, idB]].entries()) {
            control.sourceInstances.seed(toCorpusStoredValue({
                instanceTag: `${index}${'a'.repeat(42)}`,
                sourceQualifiedId: `${source.pluginId}/${source.localId}`,
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
                configuredAtMs: index + 1,
                configured: TriageConfiguredSourceInstanceV1Schema.parse({
                    ...fixture.configuredInstance,
                    instance: { source, sourceInstanceId },
                }),
            }));
        }

        const gateA = Promise.withResolvers<unknown>();
        let aSettled = false;
        let bStartedBeforeASettled = false;
        let corpusStartedBeforeASettled = false;

        const context = {
            signal: new AbortController().signal,
            services: {
                targetedContributions: {
                    observeForSelf: () => ({
                        readCurrent: async () => ({
                            contributions: [
                                {
                                    contributor: { pluginId: sourceA.pluginId, contributionId: sourceA.localId },
                                    descriptor: {
                                        ...fixture.descriptor,
                                        kinds: [{ id: 'pull-request', displayName: 'PR', workflowSubject: 'pullRequest' }],
                                        sessionRelations: { kindIds: ['pull-request'] },
                                    },
                                    operations: { readSessionLinks: { id: 'a' }, linkSession: { id: 'a-w' } },
                                },
                                {
                                    contributor: { pluginId: sourceB.pluginId, contributionId: sourceB.localId },
                                    descriptor: {
                                        ...fixture.descriptor,
                                        kinds: [
                                            { id: 'pull-request', displayName: 'PR', workflowSubject: 'pullRequest' },
                                            { id: 'issue', displayName: 'Issue', workflowSubject: 'issue' },
                                        ],
                                        sessionRelations: { kindIds: ['pull-request'] },
                                    },
                                    operations: { readSessionLinks: { id: 'b' }, linkSession: { id: 'b-w' } },
                                },
                            ],
                        }),
                        dispose() {},
                    }),
                },
                actions: {
                    executeAdmittedTargetedOperation: async (operation: { id: string }) => {
                        if (operation.id === 'a') {
                            const value = await gateA.promise;
                            aSettled = true;
                            return value;
                        }
                        if (operation.id === 'b') {
                            bStartedBeforeASettled = !aSettled;
                            return { kind: 'sessionSet', slices: [{ sessionId: 'session-1', result: { kind: 'complete', links: [] } }] };
                        }
                        throw new Error(`Unexpected op ${operation.id}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const wrappedCollections = {
            ...collections,
            sessionLinks: {
                ...collections.sessionLinks,
                query: async (...args: Parameters<typeof collections.sessionLinks.query>) => {
                    corpusStartedBeforeASettled = !aSettled;
                    return await collections.sessionLinks.query(...args);
                },
            },
        };

        const relations = createTriageSourceSessionRelations(context, wrappedCollections);
        const run = relations.read({ sessionId: 'session-1' as never });
        await new Promise((resolve) => setTimeout(resolve, 20));
        gateA.resolve({ kind: 'sessionSet', slices: [{ sessionId: 'session-1', result: { kind: 'complete', links: [] } }] });
        const result = await run;
        expect(result.lanes.length).toBeGreaterThanOrEqual(3);
        expect(bStartedBeforeASettled).toBe(true);
        expect(corpusStartedBeforeASettled).toBe(true);
    });

    it('overlaps readInternalTasks with external scan and does not block sorted scan on unrelated listScopeUnits', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const extSource = fixture.configuredInstance.instance.source;
        const extId = fixture.configuredInstance.instance.sourceInstanceId;
        const unrelatedSource = { pluginId: 'happier.other', localId: 'other' } as const;
        const unrelatedId = '33333333-3333-4333-8333-333333333333';

        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: 'a'.repeat(43),
            sourceQualifiedId: `${extSource.pluginId}/${extSource.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 1,
            configured: fixture.configuredInstance,
        }));
        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: 'b'.repeat(43),
            sourceQualifiedId: `${unrelatedSource.pluginId}/${unrelatedSource.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 2,
            configured: TriageConfiguredSourceInstanceV1Schema.parse({
                ...fixture.configuredInstance,
                instance: { source: unrelatedSource, sourceInstanceId: unrelatedId },
            }),
        }));

        const taskGate = Promise.withResolvers<null>();
        const scopeGate = Promise.withResolvers<TriageListScopeUnitsResultV1>();
        let tasksSettled = false;
        let scopeSettled = false;
        let scanStartedBeforeTasksSettled = false;
        let scanStartedBeforeScopeSettled = false;

        const admittedExt: TriageAdmittedSourceV1 = {
            contributor: { pluginId: extSource.pluginId, contributionId: extSource.localId },
            descriptor: { ...fixture.descriptor, sortFields: ['created'] },
            operations: { scan: {} as TriageAdmittedSourceV1['operations']['scan'] },
        };
        const admittedUnrelated: TriageAdmittedSourceV1 = {
            contributor: { pluginId: unrelatedSource.pluginId, contributionId: unrelatedSource.localId },
            descriptor: {
                ...fixture.descriptor,
                sortFields: ['created'],
                scopeUnit: { singularLabel: 'Project', pluralLabel: 'Projects' },
            },
            operations: {
                scan: {} as TriageAdmittedSourceV1['operations']['scan'],
                listScopeUnits: {} as NonNullable<TriageAdmittedSourceV1['operations']['listScopeUnits']>,
            },
        };
        const admittedInternal: TriageAdmittedSourceV1 = {
            contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
            descriptor: { ...INTERNAL_TASK_DESCRIPTOR_V1, sortFields: ['created'] },
            operations: { scan: {} as TriageAdmittedSourceV1['operations']['scan'] },
        };

        const run = listTriageEntries(
            {
                v: 1,
                limit: 10,
                order: 'newest',
                sort: { field: 'created', direction: 'desc' },
                sources: {
                    sourceInstances: [
                        { sourceInstanceId: extId, configurationRowId: 'a'.repeat(43) },
                        { sourceInstanceId: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId, configurationRowId: INTERNAL_TASK_SOURCE_RECORD_V1.rowId },
                    ],
                },
            },
            {
                sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: [admittedExt, admittedUnrelated, admittedInternal] }),
                readInternalTasks: async () => {
                    const value = await taskGate.promise;
                    tasksSettled = true;
                    return value;
                },
                executeScopeUnits: async () => {
                    const value = await scopeGate.promise;
                    scopeSettled = true;
                    return value;
                },
                executeScan: async (): Promise<TriageScanResultV1> => {
                    scanStartedBeforeTasksSettled = !tasksSettled;
                    scanStartedBeforeScopeSettled = !scopeSettled;
                    return { kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [] };
                },
                nowMs: () => 1000,
            },
        );

        await new Promise((resolve) => setTimeout(resolve, 20));
        taskGate.resolve(null);
        scopeGate.resolve({ kind: 'page', status: 'complete', selection: { kind: 'all' }, units: [] });
        await run;

        expect(scanStartedBeforeTasksSettled).toBe(true);
        expect(scanStartedBeforeScopeSettled).toBe(true);
    });

    it('runs post-create task links concurrently in createTriageCreateTaskActionHandler', async () => {
        const { collections } = createTestkitCorpusCollections();
        const linkSessionGate = Promise.withResolvers<unknown>();
        let linkSessionSettled = false;
        let originErrorStartedBeforeSessionLinkSettled = false;

        const handler = createTriageCreateTaskActionHandler();
        const context = {
            plugin: { id: 'happier.triage' },
            surface: 'ui',
            invokedAtMs: 1000,
            signal: new AbortController().signal,
            services: {
                storage: { account: { collection: () => collections.sourceInstances } },
                targetedContributions: {
                    observeForSelf: () => ({
                        readCurrent: async () => ({
                            contributions: [{
                                contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
                                descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
                                operations: { create: { handle: 'create' } },
                            }],
                        }),
                        dispose() {},
                    }),
                },
                actions: {
                    executeAdmittedTargetedOperation: async () => ({
                        kind: 'applied',
                        observation: {
                            kind: 'present',
                            localRef: { kindId: 'task', collisionScope: 'personal', entryId: 'task-1' },
                            locator: testkitLocator(),
                            snapshot: testkitSnapshot({ title: 'New task' }),
                            viewer: testkitViewer(),
                        },
                    }),
                    execute: async (action: string | { localId: string }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) {
                            const value = await linkSessionGate.promise;
                            linkSessionSettled = true;
                            return value;
                        }
                        if (id === TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1) {
                            originErrorStartedBeforeSessionLinkSettled = !linkSessionSettled;
                            return { status: 'linked' };
                        }
                        throw new Error(`Unexpected action ${id}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const run = handler(
            {
                v: 1,
                source: INTERNAL_TASK_SOURCE_V1,
                sourceInstanceId: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId,
                kindId: 'task',
                fields: { title: 'New task' },
                linkSession: 'session-1' as never,
                originError: {
                    entryRef: testkitEntryRef(),
                    display: { title: 'Error', scopeLabel: 'app' },
                },
            },
            context,
        );

        await new Promise((resolve) => setTimeout(resolve, 20));
        linkSessionGate.resolve({ status: 'linked' });
        const result = await run;

        expect(result.kind).toBe('createdAndLinkAttempted');
        expect(originErrorStartedBeforeSessionLinkSettled).toBe(true);
    });
});
