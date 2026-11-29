import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountApi, PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import {
    buildTriageEntryRouteSegmentV1,
    TriageConfiguredSourceInstanceV1Schema,
    TriageListSortV1Schema,
    TriageSourceDescriptorV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { TriageListSettledQueryV1Schema, TriageSurfaceFilterSelectionV1Schema } from '../actions/listEntriesProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { qualifyEntryLocalRef, qualifySourceObservation } from '../corpus/fold/qualify.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    TESTKIT_SOURCE_INSTANCE_ID,
    testkitEntryRef,
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../manifest.js';
import { parseTriageSavedViews } from '../settings/savedViews.js';
import { resolveTriageWorkItems } from '../workItems/runtime.js';

describe('Round-2 Packet 3: WorkItems overlap & corpus/savedViews hot-loop cost contracts', () => {
    it('R2-10: resolveTriageWorkItems overlaps getInternalTasks and external relations.readEntries with Promise.all', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const internalSource = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.source;
        const externalSource = { pluginId: 'happier.example.source', localId: 'example-forge' };
        const externalInstanceId = '22222222-2222-4222-8222-222222222222';

        const internalGate = Promise.withResolvers<void>();
        let internalSettled = false;
        let externalRelationsStartedBeforeInternalSettled = false;

        const todo = {
            id: 'task-1',
            title: 'Internal task',
            done: false,
            createdAt: 1,
            updatedAt: 100,
            linkedSessions: {},
        };
        const rows = new Map<string, { value: unknown; version: number }>([['todo.task-1', { value: todo, version: 1 }]]);
        const port: AccountJsonKvCollectionPort = {
            read: async (key) => structuredClone(rows.get(key) ?? { value: null, version: -1 }),
            list: async (prefix) => {
                await internalGate.promise;
                internalSettled = true;
                return [...rows]
                    .filter(([key]) => key.startsWith(prefix))
                    .map(([key, row]) => ({ key, ...structuredClone(row) }));
            },
            mutate: async () => { throw new Error('unexpected mutate'); },
        };

        const actions = {
            execute: async (id: string, input: unknown) => executeInternalTaskAction({
                actionId: InternalTaskActionIdSchema.parse(id),
                input,
                scope,
                port,
                requireCurrent: () => {},
                createId: () => 'unused',
            }),
            executeAdmittedTargetedOperation: async () => ({
                kind: 'present',
                localRef: { kindId: 'issue', collisionScope: 'example/repo', entryId: '99' },
                locator: testkitLocator(),
                snapshot: testkitSnapshot({ title: 'External task' }),
                viewer: testkitViewer(),
            }),
        } as unknown as PluginServices['actions'];

        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: `e${'0'.repeat(42)}`,
            sourceQualifiedId: `${externalSource.pluginId}/${externalSource.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 1,
            configured: TriageConfiguredSourceInstanceV1Schema.parse({
                v: 1,
                instance: { source: externalSource, sourceInstanceId: externalInstanceId },
                binding: {
                    purpose: 'triage-source',
                    account: { service: { pluginId: externalSource.pluginId, localId: 'accounts' }, accountId: 'account-1' },
                },
                localInstanceKey: 'example/repo',
                configuration: { v: 1, token: 'routing-token' },
                locator: { v: 1, displayLabel: 'example/repo' },
            }),
        }));

        const wrappedSessionLinks = {
            ...collections.sessionLinks,
            query: async (...args: Parameters<typeof collections.sessionLinks.query>) => {
                if (!internalSettled) externalRelationsStartedBeforeInternalSettled = true;
                return await collections.sessionLinks.query(...args);
            },
        };
        const storage = {
            account: {
                collection: (definition: { id: string }) => {
                    if (definition.id === 'source-instances') return collections.sourceInstances;
                    if (definition.id === 'session-links') return wrappedSessionLinks;
                    if (definition.id === 'user-marks') return collections.userMarks;
                    throw new Error(`Unexpected Collection ${definition.id}`);
                },
            },
        } as unknown as PluginServices['storage'];

        let run: ((context: PluginAccountActionContext) => Promise<void>) | undefined;
        let kit: Awaited<ReturnType<typeof createPluginTestkit>>;
        const targetedContributions = {
            observeForSelf: () => ({
                readCurrent: async () => {
                    const snapshot = kit.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
                    const internalContributions = snapshot.contributions.map((entry) => ({
                        ...entry,
                        descriptor: TriageSourceDescriptorV1Schema.parse(
                            PLUGIN_MANIFEST.contributes.targetedPluginContributions
                                .find((c) => c.id === entry.contributor.contributionId)?.descriptor,
                        ),
                        surfaces: {},
                    }));
                    return {
                        ...snapshot,
                        contributions: [
                            ...internalContributions,
                            {
                                contributor: {
                                    pluginId: externalSource.pluginId,
                                    contributionId: externalSource.localId,
                                    occurrenceId: 'ext-1',
                                    sourceCustody: { kind: 'development' as const, registeredRootId: 'ext-root' },
                                },
                                protocol: internalContributions[0]!.protocol,
                                descriptor: TriageSourceDescriptorV1Schema.parse({
                                    v: 1,
                                    purpose: 'triage-source',
                                    displayName: 'Example',
                                    kinds: [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue', task: true }],
                                }),
                                operations: { listInstances: {}, scan: {}, get: { role: 'get' } },
                                surfaces: {},
                            },
                        ],
                    };
                },
                dispose() {},
            }),
        } as unknown as PluginServices['targetedContributions'];

        kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST,
            module: {
                ...TRIAGE_PLUGIN,
                activateAccount(api: PluginAccountApi) {
                    TRIAGE_PLUGIN.activateAccount({
                        ...api,
                        actions: {
                            register(id, handler, options) {
                                api.actions.register(id, async (input, context) => {
                                    const invoke = run;
                                    run = undefined;
                                    const current = {
                                        ...context,
                                        services: {
                                            ...context.services,
                                            targetedContributions,
                                            actions: {
                                                ...context.services.actions,
                                                executeAdmittedTargetedOperation: actions.executeAdmittedTargetedOperation,
                                            },
                                        },
                                    };
                                    if (invoke) await invoke(current);
                                    return handler(input, current);
                                }, options);
                            },
                        },
                    });
                },
            },
            services: { actions, storage },
        });

        const internalId = buildTriageEntryRouteSegmentV1({
            source: internalSource,
            kindId: 'task',
            collisionScope: 'personal',
            entryId: 'task-1',
        });
        const externalId = buildTriageEntryRouteSegmentV1({
            source: externalSource,
            kindId: 'issue',
            collisionScope: 'example/repo',
            entryId: '99',
        });

        try {
            run = async (context) => {
                const pending = resolveTriageWorkItems({ serverId: 'home', itemIds: [internalId, externalId] }, context);
                await new Promise((resolve) => setTimeout(resolve, 25));
                internalGate.resolve();
                const resolved = await pending;
                expect(resolved[internalId]?.title).toBe('Internal task');
                expect(resolved[externalId]?.title).toBe('External task');
            };
            await kit.invokeAction('sources/read-configured-v1', { v: 1 }, { surface: 'agent' });
        } finally {
            await kit.dispose();
        }

        expect(externalRelationsStartedBeforeInternalSettled).toBe(true);
    });

    it('R2-13 (qualify): qualifySourceObservation and qualifyEntryLocalRef reuse a prebuilt ReadonlySet<string> without allocating a new Set', () => {
        const entryRef = testkitEntryRef();
        const declared = new Set<string>([entryRef.kindId]);
        const iterSpy = vi.spyOn(declared, Symbol.iterator);
        const localRef = { kindId: entryRef.kindId, collisionScope: entryRef.collisionScope, entryId: entryRef.entryId };

        const refResult = qualifyEntryLocalRef({
            source: entryRef.source,
            declaredKindIds: declared,
            localRef,
        });
        expect(refResult.status).toBe('qualified');

        const obsResult = qualifySourceObservation({
            source: entryRef.source,
            declaredKindIds: declared,
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            observedAtMs: 1_000,
            observation: {
                kind: 'present',
                localRef,
                locator: testkitLocator(),
                snapshot: testkitSnapshot(),
                viewer: testkitViewer(),
            },
        });
        expect(obsResult.status).toBe('qualified');
        expect(iterSpy).not.toHaveBeenCalled();

        const rejected = qualifyEntryLocalRef({
            source: entryRef.source,
            declaredKindIds: declared,
            localRef: { ...localRef, kindId: 'undeclared' },
        });
        expect(rejected).toEqual({ status: 'rejected', reason: 'undeclaredKind' });
    });

    it('R2-13 (savedViews): parseTriageSavedViews parses multi-view catalogs, defaults view to list, and rejects duplicate facets', () => {
        const validCatalog = {
            v: 1,
            views: Array.from({ length: 5 }, (_, index) => ({
                viewId: `00000000-0000-4000-8000-00000000000${index + 1}`,
                label: `View ${index + 1}`,
                query: '',
                filters: { sources: [], types: [], scopes: [], states: [], attention: [] },
                order: 'smart',
                smartPolicy: { v: 1, precedence: ['attention', 'activity'] },
                ...(index === 0 ? {} : { view: 'board' }),
            })),
        };

        const parsed = parseTriageSavedViews(validCatalog);
        expect(parsed.kind).toBe('parsed');
        expect(parsed.value.views).toHaveLength(5);
        expect(parsed.value.views[0]?.view).toBe('list');
        expect(parsed.value.views[1]?.view).toBe('board');

        // Duplicate facet values must still be rejected as unreadable
        const duplicateCatalog = {
            v: 1,
            views: [{
                viewId: '00000000-0000-4000-8000-000000000001',
                label: 'Duplicate',
                query: '',
                filters: { sources: [], types: [], scopes: [], states: ['open', 'open'], attention: [] },
                order: 'smart',
                smartPolicy: { v: 1, precedence: ['attention', 'activity'] },
            }],
        };
        expect(parseTriageSavedViews(duplicateCatalog).kind).toBe('unreadable');
    });
});
