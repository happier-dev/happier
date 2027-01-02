// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { TriageJobStory } from '../ui/detail/job/useJobStory.js';
import { TriageJobIssueScope } from '../ui/detail/job/jobIssues.js';
import { useTriageJob } from '../ui/detail/job/useTriageJob.js';
import { useTriageTaskInventory } from '../ui/detail/job/useTriageTaskInventory.js';
import { fixture as taskStoreFixture, graphFixture } from '../internalTasks/taskGraph.test-support.js';
import { PluginError, type JsonValue, type PluginAccountApi, type PluginServices } from '@happier-dev/plugin-sdk';
import { TASK_RETURNED_EVENT_REF_V1 } from '@happier-dev/plugin-sdk/events';
import { createTriageTransitionTaskActionHandler } from './tasks.js';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginClientTestkit, createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    projectSavedJobTrackerCopy,
    TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1,
    TriageSourceDescriptorV1Schema,
    TriageTaskWriteResultV1Schema,
    type TriageTaskWriteResultV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../manifest.js';
import { createTestkitCorpusCollections, selectTestkitConfiguredSources } from '../corpus/testkit/corpusCollections.test-support.js';
import { createExternalTaskSource, externalTaskSourceFixture, type ExternalTaskSourceOptions } from '../corpus/testkit/externalTaskSource.test-support.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { CORPUS_SESSION_LINKS_INDEX_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { TriageListEntriesResultV1Schema } from './listEntriesProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from './reobserveEntryProtocol.js';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } from './sessionLinksProtocol.js';
import { TRIAGE_LIST_NO_FILTERS_V1, triageEntryRowKey } from '../projection/listWindow.js';
import { INTERNAL_TASK_DRAFT_V1, INTERNAL_TASK_SOURCE_V1, type TaskList } from '../internalTasks/source.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { administerConfiguredSourceInstance } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { resolveTriageWorkItems, findLinkedTriageWorkItems, transitionTriageWorkItem, observeTriageWorkItems } from '../workItems/runtime.js';
import { activate as activateTriageWorkClient, TRIAGE_ENTITY_DRAG_DROP_ARTIFACT_ID_V1 } from '../ui/list/entryDragDrop.js';
import { TriageCopyJobResultV1Schema } from './tasksProtocol.js';
import { projectTriageCopyJobPreviewV1 } from '../ui/detail/copyJobPreview.js';
import { TriageRowBylinePublication } from '../ui/list/rowBylinePublication.js';
import { settleTriageTaskDropResult } from '../ui/list/taskDropOutcome.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { fixture, configured, source, instanceId, base, initialTask, entryRef } = externalTaskSourceFixture;
const secondInstanceId = 'ba9752ad-48f8-4a4c-9054-a9ff99a1fc12';
const originError = {
    entryRef: { source: { pluginId: 'example.errors', localId: 'production' }, kindId: 'error', collisionScope: 'project-a', entryId: 'task-1' },
    display: { title: 'Checkout failed', scopeLabel: 'Production' },
};

/** A separately authored source: no aggregate imports or bundled source implementation. */
async function withExternalTaskSource(
    run: (fixture: Readonly<{
        aggregate: PluginTestkit;
        contributor: PluginTestkit;
        corpus: ReturnType<typeof createTestkitCorpusCollections>;
        writes: readonly Readonly<{ role: string; input: JsonValue }>[];
        readRequests: readonly string[];
        setWriteResult: (result: TriageTaskWriteResultV1 | null) => void;
        setAccountTasksUnavailable: (unavailable: boolean) => void;
        withContext: (run: (context: PluginAccountActionContext) => Promise<void>) => Promise<void>;
    }>) => Promise<void>,
    options: ExternalTaskSourceOptions & Readonly<{ retired?: boolean; secondInstance?: boolean; machineUnavailable?: boolean; accountTaskList?: TaskList;
        linkTransport?: 'failed' | 'lost' | 'malformed' | 'notStarted'; originLinkTransport?: 'failed' | 'lost'; reviewLinkConflict?: boolean; reviewReadApproval?: boolean; sourceWriteTransport?: 'invalidResult' | 'notStarted' | 'responseLost' | 'denied' | 'cancelled'; setupReadFailure?: boolean; sourceWriteGate?: () => Promise<void>; accountEncryptionMode?: 'plain' | 'e2ee'; accountTasksAvailable?: boolean; accountTasksUnavailable?: boolean; hostTaskAction?: (id: string, input: unknown) => Promise<unknown> }> = {},
) {
    const { configured, definition, writes, readRequests, setWriteResult } = createExternalTaskSource(options);
    let accountTasksUnavailable = options.accountTasksUnavailable === true;
    const contributor = await createPluginTestkit({ manifest: definition.manifest, module: definition,
        ...(options.machineUnavailable || options.accountSource ? { resolveCurrentPluginMaterializationRef: () => null } : {}),
    });
    const corpus = createTestkitCorpusCollections({ accountEncryptionMode: options.accountEncryptionMode ?? 'plain' });
    corpus.control.sourceInstances.seed(toCorpusStoredValue({
        instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
        lifecycle: options.retired ? CORPUS_SOURCE_INSTANCE_LIFECYCLE.retired : CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1, configured,
        ...(options.retired ? { retiredReason: 'userRemoved' as const } : {}),
    }));
    if (options.machineUnavailable) await administerConfiguredSourceInstance({
        collections: corpus.collections, source: INTERNAL_TASK_SOURCE_V1, declaredPurpose: 'tasks',
        request: { kind: 'create', draft: INTERNAL_TASK_DRAFT_V1 }, nowMs: 2,
        mintSourceInstanceId: () => secondInstanceId,
    });
    if (options.secondInstance) {
        corpus.control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: 'b'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 2,
            configured: {
                ...configured, instance: { ...configured.instance, sourceInstanceId: secondInstanceId },
                localInstanceKey: `${configured.localInstanceKey}/second`,
                locator: { v: 1, displayLabel: 'Second forge connection' },
                configuration: { v: 1, token: 'second-configuration-token' },
            },
        }));
    }
    let reviewConflictPending = options.reviewLinkConflict === true;
    const userMarks: typeof corpus.collections.userMarks = { ...corpus.collections.userMarks,
        batch: async (mutations, writeOptions) => {
            if (reviewConflictPending && mutations.some(mutation => mutation.kind === 'put' && mutation.value.originReview !== undefined)) {
                reviewConflictPending = false;
                return { status: 'conflict', conflicts: [] };
            }
            return corpus.collections.userMarks.batch(mutations, writeOptions);
        },
    };
    const storage = { account: { collection: (definition: { id: string }) => {
        if (definition.id === 'source-instances') return corpus.collections.sourceInstances;
        if (definition.id === 'session-links') return corpus.collections.sessionLinks;
        if (definition.id === 'user-marks') return userMarks;
        throw new Error(`Unexpected Collection ${definition.id}`);
    } } } as unknown as StorageService;
    let aggregate!: PluginTestkit;
    let contextRun: ((context: PluginAccountActionContext) => Promise<void>) | undefined;
    // The host service is a genuine boundary. The SDK issues and dispatches its
    // original opaque handles from the real source declaration + registration;
    // this adapter adds only descriptor semantics, which the testkit omits.
    let sourceObservationDisposed = false;
    const targetedContributions = { observeForSelf: () => { sourceObservationDisposed = false; return {
        readCurrent: async () => {
            if (options.setupReadFailure) throw new PluginError({ code: 'plugin_action_current_intent_unavailable', retryable: false });
            const snapshot = aggregate.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
            return { ...snapshot, contributions: snapshot.contributions.map((entry) => {
                const contributorManifest = [definition.manifest, PLUGIN_MANIFEST].find(
                    (manifest) => manifest.id === entry.contributor.pluginId,
                );
                const declaration = contributorManifest?.contributes?.targetedPluginContributions?.find(
                    (candidate) => candidate.id === entry.contributor.contributionId,
                );
                return { ...entry, descriptor: TriageSourceDescriptorV1Schema.parse(declaration?.descriptor), surfaces: {} };
            }) };
        }, dispose: () => { sourceObservationDisposed = true; },
    }; } } as unknown as PluginServices['targetedContributions'];
    try {
        aggregate = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: {
                ...TRIAGE_PLUGIN,
                activateAccount(api: PluginAccountApi) {
                    TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register(id, handler, registrationOptions) {
                        api.actions.register(id, async (input, context) => {
                            const run = contextRun;
                            contextRun = undefined;
                            if (run) await run({ ...context, services: { ...context.services, targetedContributions } });
                            const deferredSourceWrite: PluginServices['actions']['executeAdmittedTargetedOperation'] = async (operation, sourceInput, executionOptions) => {
                                await options.sourceWriteGate?.();
                                if (sourceObservationDisposed) throw new PluginError({ code: 'plugin_action_generation_retired', retryable: false });
                                return await context.services.actions.executeAdmittedTargetedOperation(operation, sourceInput, executionOptions);
                            };
                            const reviewAwareActions = { ...context.services.actions,
                                // Review Actions cross the host transport; authorization and selected data are supplied by that host.
                                execute: (async (action, reviewInput, actionOptions) => {
                                    if (action === 'reviews.comments.list') {
                                        if (options.reviewReadApproval) return ActionApprovalRequestCreatedResultSchema.parse({
                                            kind: 'approval_request_created', artifactId: 'review-read-approval', actionId: action,
                                        });
                                        if (reviewInput === null || typeof reviewInput !== 'object' || !('reviewId' in reviewInput)
                                            || !('commentIds' in reviewInput) || !Array.isArray(reviewInput.commentIds)
                                            || reviewInput.reviewId !== 'review-selected') {
                                            throw new PluginError({ code: 'review_comment_permission_denied', retryable: false });
                                        }
                                        const selectedIds = reviewInput.commentIds;
                                        return { items: ['finding-1', 'finding-2', 'finding-3']
                                            .filter(id => selectedIds.includes(id)).map(id => ReviewCommentV1Schema.parse({
                                            v: 1, id, reviewId: reviewInput.reviewId, accountId: 'account-1',
                                            anchor: { kind: 'file', filePath: 'src/a.ts' },
                                            snapshot: { kind: 'too_large', filePath: 'src/a.ts', sizeBytes: 10, capBytes: 1, capturedAt: 1 },
                                            body: 'private finding body', bodyVersion: 1, edits: [], author: { kind: 'user', userId: 'user-1' },
                                            state: 'open', flags: {}, dispositions: {}, threadId: id,
                                            transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
                                        })), cursor: null };
                                    }
                                    return context.services.actions.execute(action, reviewInput, actionOptions);
                                }) as typeof context.services.actions.execute,
                            };
                            return handler(input, {
                            ...context, services: { ...context.services, targetedContributions,
                                ...(id === 'tasks/create-v1' || id === 'tasks/set-origin-review-v1' ? { actions: reviewAwareActions } : {}),
                                ...(options.sourceWriteGate === undefined ? {} : { actions: { ...context.services.actions,
                                    executeAdmittedTargetedOperation: deferredSourceWrite,
                                } }),
                                ...(options.sourceWriteTransport === undefined ? {} : { actions: { ...context.services.actions,
                                    // Genuine Action RPC boundary: the aggregate admission and opaque source handles remain real.
                                    executeAdmittedTargetedOperation: async (operation, sourceInput, executionOptions) => {
                                        if (options.sourceWriteTransport === 'invalidResult') {
                                            await context.services.actions.executeAdmittedTargetedOperation(operation, sourceInput, executionOptions);
                                            throw new PluginError({ code: 'plugin_targeted_operation_result_invalid' });
                                        }
                                        const error = new PluginError({ code: options.sourceWriteTransport === 'denied' || options.sourceWriteTransport === 'cancelled'
                                            ? options.sourceWriteTransport : 'unavailable', retryable: false,
                                            effectAttempted: options.sourceWriteTransport !== 'notStarted' });
                                        // Mirrors the host's registration/actionHandlerInvocation.ts transport error, including its wire data.
                                        throw options.sourceWriteTransport === 'notStarted'
                                            ? Object.assign(error, { actionHandlerInvocation: 'notStarted',
                                                data: { ...error.data, actionHandlerInvocation: 'notStarted' } }) : error;
                                    },
                                } }),
                                ...(id !== 'tasks/create-v1' || options.linkTransport === undefined && options.originLinkTransport === undefined ? {} : { actions: { ...context.services.actions,
                                // Genuine Action RPC boundary: all creation, source admission and result handling stay real.
                                execute: async () => {
                                    if (options.originLinkTransport !== undefined) {
                                        if (options.originLinkTransport === 'failed') return { v: 1, status: 'conflict' };
                                        throw new Error('Origin link response lost');
                                    }
                                    if (options.linkTransport === 'notStarted') {
                                        const error = new PluginError({ code: 'unavailable', retryable: false });
                                        throw Object.assign(error, { actionHandlerInvocation: 'notStarted',
                                            data: { ...error.data, actionHandlerInvocation: 'notStarted' } });
                                    }
                                    if (options.linkTransport === 'lost') throw new Error('Link response lost');
                                    return options.linkTransport === 'failed' ? { v: 1, status: 'failed' } : { unexpected: true };
                                },
                            } as typeof context.services.actions }),
                            },
                        });
                        }, registrationOptions);
                    } } });
                },
            }, targetedContributionContributors: [contributor],
            services: { storage, ...(options.machineUnavailable || options.accountTasksAvailable || options.accountTasksUnavailable || options.hostTaskAction ? { actions: { execute: async (id: string, input: unknown) => {
                if (options.hostTaskAction) return options.hostTaskAction(id, input);
                if (id !== 'tasks.internal.list') throw new Error(`Unexpected host Action ${id}`);
                if (accountTasksUnavailable) throw new Error('Account tasks unavailable at the host boundary');
                return options.accountTaskList ?? { status: 'ok', scope: { serverId: 'home', accountId: 'account' },
                    todos: options.machineUnavailable ? [{ id: 'personal', title: 'My Account task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 }] : [],
                    undoneOrder: options.machineUnavailable ? ['personal'] : [], completedOrder: [] };
            } } as unknown as PluginServices['actions'] } : {}) },
            ...(options.machineUnavailable || options.accountSource ? { resolveCurrentPluginMaterializationRef: () => null } : {}),
        });
        // The registered invocation adapter above supplies descriptor semantics
        // at every host entry, including nested link Actions, over real opaque handles.
        await run({ aggregate, contributor, corpus, writes, readRequests, setWriteResult,
            setAccountTasksUnavailable: unavailable => { accountTasksUnavailable = unavailable; },
            withContext: async callback => {
                contextRun = callback;
                // The registered Account Action supplies the canonical testkit
                // invocation lifetime/services; no internal owner is mocked.
                await aggregate.invokeAction('sources/read-configured-v1', { v: 1 }, { surface: 'agent' });
            },
        });
    } finally {
        await aggregate?.dispose();
        await contributor.dispose();
    }
}

describe('Tasks through a separately authored source and registered aggregate Actions', () => {
    it.each([false, true])('refuses Discussion links before dispatching an external source write (declares field: %s)', async (declaresDiscussion) => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const discussion = { serverId: 'discussion-home', discussionId: 'thread' };
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'External task', discussion },
            }, { surface: 'agent' })).toEqual({ kind: 'refused', reason: 'unsupportedField' });
            expect(await aggregate.invokeAction('tasks/edit-v1', {
                v: 1, sourceInstanceId: instanceId, entryRef, fields: { discussion: null },
            }, { surface: 'agent' })).toEqual({ kind: 'refused', reason: 'unsupportedField' });
            expect(writes).toEqual([]);
        }, { declaresDiscussion });
    });

    it('moves only the issue named by the admitted Task return', async () => {
        await withExternalTaskSource(async ({ withContext, writes }) => {
            await withContext(async context => {
                const transition = createTriageTransitionTaskActionHandler();
                const runContext: PluginAccountActionContext = {
                    ...context,
                    caller: { kind: 'automationRun', automationId: 'auto', runId: 'run', cause: {
                        kind: 'trigger', triggerKind: 'pluginEvent', triggerId: 'trigger', triggerRevision: 1,
                        occurrenceKey: 'return', occurredAt: 1,
                        evidence: { eventRef: TASK_RETURNED_EVENT_REF_V1, sourceSelectorId: 'source' },
                    } },
                    readAcceptedWorkflowTriggerEventValue: () => entryRef,
                };
                const input = { v: 1 as const, sourceInstanceId: instanceId, entryRef, transitionId: 'finish' };
                expect(await transition({ ...input, entryRef: { ...entryRef, entryId: 'other' } }, runContext))
                    .toMatchObject({ kind: 'failed', failure: { class: 'permission', code: 'invalidCaller' } });
                expect(await transition(input, runContext)).toMatchObject({ kind: 'applied' });
                expect(writes).toMatchObject([{ role: 'transition', input: {
                    localRef: { entryId: entryRef.entryId }, lastKnownLocator: initialTask.locator,
                } }]);
            });
        });
    });

    it('refuses a Happier revision on an external task before dispatching an unconditional write', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const address = { v: 1, sourceInstanceId: instanceId, entryRef, expectedVersion: 2 };
            expect(await aggregate.invokeAction('tasks/edit-v1', { ...address, fields: { title: 'A task' } }, { surface: 'agent' }))
                .toEqual({ kind: 'refused', reason: 'unsupportedField' });
            expect(await aggregate.invokeAction('tasks/transition-v1', { ...address, transitionId: 'finish' }, { surface: 'cli' }))
                .toEqual({ kind: 'refused', reason: 'unsupportedField' });
            expect(writes).toEqual([]);
        });
    });

    it('passes the exact read revision to an opted-in source and keeps its conflict result', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, setWriteResult }) => {
            const conflict = { kind: 'refused', reason: 'task_version_conflict' } as const;
            setWriteResult(conflict);
            expect(await aggregate.invokeAction('tasks/edit-v1', { v: 1, sourceInstanceId: instanceId, entryRef,
                expectedVersion: 2, fields: { title: 'Edited title' },
            }, { surface: 'agent' })).toEqual(conflict);
            expect(writes).toMatchObject([{ role: 'edit', input: { expectedVersion: 2, fields: { title: 'Edited title' } } }]);
        }, { versionedEdits: true });
    });

    it.each(['create', 'edit', 'transition'] as const)('keeps admitted source observation alive until a deferred %s write settles', async role => {
        let release!: () => void;
        let entered!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { entered = resolve; });
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const pending = role === 'create' ? aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'A task' },
            }, { surface: 'agent' }) : role === 'edit' ? aggregate.invokeAction('tasks/edit-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, fields: { title: 'A task' },
            }, { surface: 'mcp' }) : aggregate.invokeAction('tasks/transition-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish',
            }, { surface: 'cli' });
            await started;
            release();
            expect(await pending).toMatchObject({ kind: 'applied' });
            expect(writes.map(write => write.role)).toEqual([role]);
        }, { sourceWriteGate: async () => { entered(); await gate; } });
    });

    it('reports setup transport failure before create, edit or transition without implying a provider write', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const expected = { kind: 'failed', failure: { class: 'unknown', code: 'plugin_action_current_intent_unavailable' } };
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'A task' },
            }, { surface: 'agent' })).toEqual(expected);
            expect(await aggregate.invokeAction('tasks/edit-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, fields: { title: 'A task' },
            }, { surface: 'mcp' })).toEqual(expected);
            expect(await aggregate.invokeAction('tasks/transition-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish',
            }, { surface: 'cli' })).toEqual(expected);
            expect(writes).toEqual([]);
        }, { setupReadFailure: true });
    });

    it.each(['notStarted', 'responseLost', 'denied', 'cancelled'] as const)('preserves the source write transport outcome through registered create, edit and transition: %s', async sourceWriteTransport => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const expected = sourceWriteTransport === 'notStarted'
                // 8db81218583 preserves the host's author payload and retryability.
                ? { kind: 'refused', reason: 'unavailable', details: { effectAttempted: false }, retryable: false }
                : { kind: 'uncertain', failure: { class: 'unknown', code: sourceWriteTransport === 'responseLost' ? 'unavailable' : sourceWriteTransport } };
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'A task' },
            }, { surface: 'agent' })).toEqual(expected);
            expect(await aggregate.invokeAction('tasks/edit-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, fields: { title: 'A task' },
            }, { surface: 'mcp' })).toEqual(expected);
            expect(await aggregate.invokeAction('tasks/transition-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish',
            }, { surface: 'cli' })).toEqual(expected);
            expect(writes).toEqual([]);
        }, { sourceWriteTransport });
    });

    it('exposes external task work through the registered client and its named native transition Action', async () => {
        await withExternalTaskSource(async ({ aggregate, withContext, writes }) => {
            const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST,
                target: { artifactId: TRIAGE_ENTITY_DRAG_DROP_ARTIFACT_ID_V1, exportName: 'activate', platform: 'web' },
                activate: activateTriageWorkClient });
            try {
                const runtime = client.registration('workItems', 'work-items');
                expect(runtime).toBeDefined();
                if (runtime === undefined) throw new Error('The declared Triage Work Items client is unavailable');
                const itemId = buildTriageEntryRouteSegmentV1(entryRef);
                await withContext(async context => {
                    expect((await runtime.resolve({ serverId: 'home', itemIds: [itemId] }, context))[itemId])
                        .toMatchObject({ title: initialTask.snapshot.title, category: 'unstarted' });
                });
                expect(await aggregate.invokeAction('work-items/transition-v1', {
                    serverId: 'home', itemId, transitionId: 'finish',
                }, { surface: 'ui' })).toMatchObject({ kind: 'applied' });
                expect(writes.map(write => write.role)).toEqual(['transition']);
                // The state it is in now is no longer offered; a caller that names it again still gets its answer.
                await withContext(async context => {
                    const item = (await runtime.resolve({ serverId: 'home', itemIds: [itemId] }, context))[itemId];
                    expect(item?.category).toBe('completed');
                    expect(item?.transitions?.map(({ id }) => id)).not.toContain('finish');
                });
                expect(await aggregate.invokeAction('work-items/transition-v1', {
                    serverId: 'home', itemId, transitionId: 'finish',
                }, { surface: 'agent' })).toMatchObject({ kind: 'applied' });
            } finally { await client.dispose(); }
        }, { accountTasksAvailable: true });
    });

    it('preserves refusals, provider failures, and lost replies from the Work Item transition', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, setWriteResult }) => {
            const input = { serverId: 'home', itemId: buildTriageEntryRouteSegmentV1(entryRef), transitionId: 'finish' };
            setWriteResult({ kind: 'refused', reason: 'nativeFieldUnavailable', requestId: 'refused-request' });
            await expect(aggregate.invokeAction('work-items/transition-v1', input, { surface: 'ui' }))
                .rejects.toMatchObject({ data: { code: 'nativeFieldUnavailable', effectAttempted: false,
                    details: { requestId: 'refused-request' } } });
            expect(writes.map(write => write.role)).toEqual(['transition']);

            setWriteResult({ kind: 'uncertain', failure: { class: 'unknown', code: 'reply_lost', requestId: 'lost-request' } });
            await expect(aggregate.invokeAction('work-items/transition-v1', input, { surface: 'ui' }))
                .rejects.toMatchObject({ data: { code: 'plugin_action_outcome_unknown', effectAttempted: true,
                    details: { code: 'reply_lost', requestId: 'lost-request' } } });
            expect(writes.map(write => write.role)).toEqual(['transition', 'transition']);

            setWriteResult({ kind: 'failed', failure: { class: 'transient', code: 'provider_unavailable', requestId: 'failed-request' } });
            await expect(aggregate.invokeAction('work-items/transition-v1', input, { surface: 'ui' }))
                .rejects.toMatchObject({ data: { code: 'provider_unavailable', effectAttempted: false,
                    details: { requestId: 'failed-request' } } });
            expect(writes.map(write => write.role)).toEqual(['transition', 'transition', 'transition']);
        });
    });

    it('retains proven linked Work Items while another source is unavailable and reports recovery', async () => {
        await withExternalTaskSource(async ({ aggregate, withContext, setAccountTasksUnavailable }) => {
            await aggregate.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, {
                v: 1, entryRef, sessionId: 'session-linked',
                display: { locator: initialTask.locator, scopeLabel: initialTask.snapshot.scopeLabel },
            }, { surface: 'agent' });
            const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST,
                target: { artifactId: TRIAGE_ENTITY_DRAG_DROP_ARTIFACT_ID_V1, exportName: 'activate', platform: 'web' },
                activate: activateTriageWorkClient });
            try {
                const runtime = client.registration('workItems', 'work-items');
                if (runtime === undefined) throw new Error('The declared Triage Work Items client is unavailable');
                const itemId = buildTriageEntryRouteSegmentV1(entryRef);
                const linked: unknown[] = [];
                let resolved: unknown;
                await withContext(async context => {
                    linked.push(await runtime.findLinked?.({ serverId: 'home', sessionIds: ['session-linked', 'session-empty', 'session-linked'] }, context));
                    resolved = (await runtime.resolve({ serverId: 'home', itemIds: [itemId] }, context))[itemId];
                    linked.push(await runtime.findLinked?.({ serverId: 'home', sessionIds: ['session-empty'] }, context));
                });
                setAccountTasksUnavailable(false);
                await withContext(async context => {
                    linked.push(await runtime.findLinked?.({ serverId: 'home', sessionIds: ['session-linked'] }, context));
                });
                expect(linked).toEqual([
                    { itemIds: [itemId], complete: false },
                    { itemIds: [], complete: false },
                    { itemIds: [itemId], complete: true },
                ]);
                expect(resolved).toMatchObject({ title: initialTask.snapshot.title,
                    linkedSessions: [{ serverId: 'home', sessionId: 'session-linked' }] });
            } finally { await client.dispose(); }
        }, { accountTasksUnavailable: true });
    });

    it('keeps read-only Work Items visible without offering a native write', async () => {
        await withExternalTaskSource(async ({ withContext, writes }) => {
            const itemId = buildTriageEntryRouteSegmentV1(entryRef);
            await withContext(async context => {
                const item = (await resolveTriageWorkItems({ serverId: 'home', itemIds: [itemId] }, context))[itemId];
                expect(item?.title).toBe(initialTask.snapshot.title);
                expect(item?.transitions).toBeUndefined();
                await expect(transitionTriageWorkItem({ serverId: 'home', itemId, transitionId: 'finish' }, context))
                    .rejects.toMatchObject({ data: { code: 'unsupportedOperation', effectAttempted: false } });
                expect(writes).toEqual([]);
            });
        }, { readOnly: true });
    });

    it('pushes only demanded Work Items relation changes and retires their observation', async () => {
        await withExternalTaskSource(async ({ withContext, aggregate, readRequests }) => {
            await withContext(async context => {
                let changes = 0;
                const observation = await observeTriageWorkItems({ serverId: 'home',
                    itemIds: [buildTriageEntryRouteSegmentV1(entryRef)] }, () => { changes++; }, context);
                const initial = changes;
                const link = async (ref: typeof entryRef, sessionId: string) => aggregate.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, {
                    v: 1, entryRef: ref, sessionId,
                    display: { locator: initialTask.locator, scopeLabel: initialTask.snapshot.scopeLabel },
                }, { surface: 'agent' });
                await link({ ...entryRef, entryId: 'other-task' }, 'session-unrelated');
                expect(changes).toBe(initial);
                await link(entryRef, 'session-demanded');
                expect(changes).toBe(initial + 1);
                expect(readRequests).toEqual([]);
                await observation.dispose();
                await link(entryRef, 'session-after-close');
                expect(changes).toBe(initial + 1);
            });
        });
    });

    it('discovers only task-linked Work Items and dispatches one native transition through the existing writer', async () => {
        await withExternalTaskSource(async ({ withContext, aggregate, writes, readRequests }) => {
            for (const linkedRef of [entryRef, { source, ...base.localRef }]) {
                await aggregate.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, {
                    v: 1, entryRef: linkedRef, sessionId: 'session-linked',
                    display: { locator: initialTask.locator, scopeLabel: initialTask.snapshot.scopeLabel },
                }, { surface: 'agent' });
            }
            const itemId = buildTriageEntryRouteSegmentV1(entryRef);
            await withContext(async context => {
                expect(await findLinkedTriageWorkItems({ serverId: 'home', sessionIds: ['session-linked', 'session-linked'] }, context)).toEqual({ itemIds: [itemId], complete: true });
                expect(readRequests).toEqual([]);
                expect(await transitionTriageWorkItem({ serverId: 'home', itemId, transitionId: 'finish' }, context)).toMatchObject({ kind: 'applied' });
                expect(writes.map(write => write.role)).toEqual(['transition']);
                expect((await resolveTriageWorkItems({ serverId: 'home', itemIds: [itemId] }, context))[itemId]?.category).toBe('completed');
            });
        }, { accountTasksAvailable: true });
    });

    it('transitions a readable Work Item even when the Session-link read is unavailable', async () => {
        await withExternalTaskSource(async ({ withContext, writes }) => {
            const itemId = buildTriageEntryRouteSegmentV1(entryRef);
            await withContext(async context => {
                const accountStorage = context.services.storage!.account!;
                const unavailableLinksContext = {
                    ...context,
                    services: {
                        ...context.services,
                        storage: {
                            ...context.services.storage,
                            account: {
                                ...accountStorage,
                                collection: (definition: { id: string }) => {
                                    if (definition.id === 'session-links') {
                                        return {
                                            query: async () => { throw new Error('session-links unavailable'); },
                                            get: async () => { throw new Error('session-links unavailable'); },
                                        } as never;
                                    }
                                    return accountStorage.collection(definition as never);
                                },
                            },
                        },
                    },
                };
                expect(await transitionTriageWorkItem({ serverId: 'home', itemId, transitionId: 'finish' }, unavailableLinksContext as never))
                    .toMatchObject({ kind: 'applied' });
                expect(writes.map(write => write.role)).toEqual(['transition']);
            });
        }, { accountTasksAvailable: true });
    });

    it.each(['plain', 'e2ee'] as const)('projects a live external Work Item through the existing source and relation owners (%s)', async accountEncryptionMode => {
        const parent = { ...entryRef, entryId: 'parent,with/slash' };
        await withExternalTaskSource(async ({ withContext, aggregate, readRequests }) => {
            await aggregate.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, {
                v: 1, entryRef, sessionId: 'session-linked',
                display: { locator: initialTask.locator, scopeLabel: initialTask.snapshot.scopeLabel },
            }, { surface: 'agent' });
            const itemId = buildTriageEntryRouteSegmentV1(entryRef);
            await withContext(async context => {
                const result = await resolveTriageWorkItems({ serverId: 'home', itemIds: [itemId, 'invalid'] }, context);
                expect(result.invalid).toBeNull();
                expect(result[itemId]).toMatchObject({ title: initialTask.snapshot.title,
                    category: 'unstarted', parentItemId: buildTriageEntryRouteSegmentV1(parent),
                    linkedSessions: [{ serverId: 'home', sessionId: 'session-linked' }],
                    page: { pageId: 'tasks', subPath: `tasks,mine/${itemId}` },
                    transitions: [{ id: 'begin', category: 'started' }, { id: 'finish', category: 'completed' }],
                });
            });
            expect(readRequests).toEqual(['get']);
        }, { accountEncryptionMode, taskParent: parent });
    });

    it.each(['plain', 'e2ee'] as const)('creates once with an exact origin error and keeps it readable after unpinning the task (%s)', async (accountEncryptionMode) => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const result = await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', placeId: 'native-project/native-type', fields: { title: 'Fix checkout' }, originError,
            }, { surface: 'agent' });
            expect(result).toMatchObject({ kind: 'createdAndLinkAttempted', originErrorLink: 'linked',
                creation: { kind: 'applied', observation: { localRef: initialTask.localRef } } });
            expect(writes.map(write => write.role)).toEqual(['create']);
            expect(writes[0]!.input).toMatchObject({ placeId: 'native-project/native-type' });
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError });
            await aggregate.invokeAction('marks/set-pinned-v1', { v: 1, entryRef, pinned: true,
                displayAtMark: { title: 'Fix checkout', scopeLabel: initialTask.snapshot.scopeLabel } }, { surface: 'agent' });
            await aggregate.invokeAction('marks/set-pinned-v1', { v: 1, entryRef, pinned: false }, { surface: 'agent' });
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError });
            for (const distinctRef of [
                { ...entryRef, source: { ...source, pluginId: 'another.plugin' } },
                { ...entryRef, source: { ...source, localId: 'another-source' } },
                { ...entryRef, kindId: 'another-kind' },
                { ...entryRef, collisionScope: 'another-project' },
                { ...entryRef, entryId: 'another-task' },
            ]) {
                expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef: distinctRef }, { surface: 'agent' }))
                    .toEqual({ v: 1, originError: null });
            }
            const fixPullRequest = { source, ...base.localRef };
            await aggregate.invokeAction('marks/set-fix-pull-request-v1', { v: 1, linked: true, entryRef,
                displayAtMark: originError.display, fixPullRequest, displayAtLink: originError.display }, { surface: 'agent' });
            expect(await aggregate.invokeAction('tasks/set-origin-error-v1', {
                v: 1, entryRef, displayAtMark: originError.display, originError: null,
            }, { surface: 'agent' })).toEqual({ v: 1, status: 'unlinked' });
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError: null });
            expect(await aggregate.invokeAction('marks/read-fix-pull-requests-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toMatchObject({ candidates: [expect.objectContaining({ entryRef: fixPullRequest })] });
        }, { accountEncryptionMode });
    });

    it.each(['failed', 'lost'] as const)('recovers only the origin link after creation succeeds and its link is %s', async (originLinkTransport) => {
        await withExternalTaskSource(async ({ aggregate, writes, readRequests }) => {
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Fix checkout' }, originError,
            }, { surface: 'agent' })).toMatchObject({ kind: 'createdAndLinkAttempted',
                originErrorLink: originLinkTransport === 'failed' ? 'failed' : 'unknown',
                creation: { kind: 'applied', observation: { localRef: initialTask.localRef } } });
            const repair = { v: 1, entryRef, displayAtMark: { title: 'Fix checkout', scopeLabel: initialTask.snapshot.scopeLabel }, originError };
            expect(await aggregate.invokeAction('tasks/set-origin-error-v1', repair, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            expect(await aggregate.invokeAction('tasks/set-origin-error-v1', repair, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError });
            expect(writes.map(write => write.role)).toEqual(['create']);
            expect(readRequests).toEqual([]);
        }, { originLinkTransport });
    });

    it('creates a task with only the selected Review references, retaining no finding content', async () => {
        const originReview = { reviewId: 'review-selected', findingIds: ['finding-1', 'finding-2'] };
        await withExternalTaskSource(async ({ aggregate, corpus, writes }) => {
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Address selected findings' }, originReview,
            }, { surface: 'agent' })).toMatchObject({ kind: 'createdAndLinkAttempted', reviewLink: 'linked', creation: { kind: 'applied' } });
            expect(await aggregate.invokeAction('tasks/read-origin-review-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originReview });
            expect(writes).toHaveLength(1);
            expect(writes[0].input).not.toHaveProperty('originReview');
            const rows = (await corpus.collections.userMarks.query({ index: 'by-pinned', order: 'asc' })).rows;
            expect(JSON.stringify(rows)).not.toContain('finding-3');
            expect(JSON.stringify(rows)).not.toContain('private finding body');
        });
    });

    it('retries a failed Review link without creating a second task', async () => {
        const originReview = { reviewId: 'review-selected', findingIds: ['finding-1', 'finding-2'] };
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Selected findings' }, originReview,
            }, { surface: 'agent' })).toMatchObject({ kind: 'createdAndLinkAttempted', reviewLink: 'failed', creation: { kind: 'applied' } });
            const repair = { v: 1, entryRef, displayAtMark: { title: 'Selected findings', scopeLabel: initialTask.snapshot.scopeLabel }, originReview };
            expect(await aggregate.invokeAction('tasks/set-origin-review-v1', repair, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            expect(await aggregate.invokeAction('tasks/set-origin-review-v1', repair, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            expect(await aggregate.invokeAction('tasks/read-origin-review-v1', { v: 1, entryRef }, { surface: 'agent' })).toEqual({ v: 1, originReview });
            expect(writes.map(write => write.role)).toEqual(['create']);
        }, { reviewLinkConflict: true });
    });

    it('refuses unauthorized selected findings before a task provider effect', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, corpus }) => {
            await expect(aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Not allowed' },
                originReview: { reviewId: 'private-review', findingIds: ['finding-1'] },
            }, { surface: 'agent' })).rejects.toMatchObject({ code: 'review_comment_permission_denied' });
            expect(writes).toEqual([]);
            expect((await corpus.collections.userMarks.query({ index: 'by-pinned', order: 'asc' })).rows).toEqual([]);
        });
    });

    it('waits for Review read approval before any task provider effect', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, corpus }) => {
            await expect(aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Needs approval' },
                originReview: { reviewId: 'review-selected', findingIds: ['finding-1'] },
            }, { surface: 'agent' })).rejects.toMatchObject({ code: 'approval_required' });
            expect(writes).toEqual([]);
            expect((await corpus.collections.userMarks.query({ index: 'by-pinned', order: 'asc' })).rows).toEqual([]);
        }, { reviewReadApproval: true });
    });

    it('rejects a selected finding outside the authorized Review before a provider effect', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            await expect(aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Wrong finding' },
                originReview: { reviewId: 'review-selected', findingIds: ['finding-1', 'another-review-finding'] },
            }, { surface: 'agent' })).rejects.toMatchObject({ code: 'review_comment_not_found' });
            expect(writes).toEqual([]);
        });
    });

    it('does not link or replay an uncertain create from selected findings', async () => {
        await withExternalTaskSource(async ({ aggregate, corpus, writes, setWriteResult }) => {
            setWriteResult({ kind: 'uncertain', observation: initialTask });
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Maybe created' },
                originReview: { reviewId: 'review-selected', findingIds: ['finding-1'] },
            }, { surface: 'agent' })).toEqual({ kind: 'uncertain', observation: initialTask });
            expect(writes.map(write => write.role)).toEqual(['create']);
            expect((await corpus.collections.userMarks.query({ index: 'by-pinned', order: 'asc' })).rows).toEqual([]);
        });
    });

    it('does not record an origin or replay when creation is unknown, even with a returned observation', async () => {
        await withExternalTaskSource(async ({ aggregate, corpus, writes, setWriteResult }) => {
            setWriteResult({ kind: 'uncertain', observation: initialTask });
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Maybe created' }, originError,
            }, { surface: 'agent' })).toEqual({ kind: 'uncertain', observation: initialTask });
            expect(writes.map(write => write.role)).toEqual(['create']);
            expect((await corpus.collections.userMarks.query({ index: 'by-pinned', order: 'asc' })).rows).toEqual([]);
        });
    });

    it('excludes findings from the real task list and refuses completion before provider reads or writes', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, readRequests }) => {
            const input = { v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest' };
            const listed = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', input, { surface: 'agent' }));
            expect(listed.window.rows.map(row => row.entryRef.kindId)).toEqual(['issue']);
            const all = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('entries/list-v1', input, { surface: 'agent' }));
            expect(all.window.rows.map(row => row.entryRef.kindId)).toEqual(expect.arrayContaining(['dependabot-alert', 'code-scanning-alert', 'external-finding']));
            const reads = readRequests.length;
            for (const kindId of ['dependabot-alert', 'code-scanning-alert', 'external-finding']) {
                const result = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/transition-v1', {
                    v: 1, entryRef: { ...entryRef, kindId }, sourceInstanceId: instanceId, transitionId: 'finish',
                }, { surface: 'agent' }));
                expect(result).toEqual({ kind: 'refused', reason: 'unsupportedKind' });
            }
            expect(readRequests).toHaveLength(reads);
            expect(writes).toHaveLength(0);
        }, { findings: true });
    });

    it('retains personal Account rows and reports Machine-required per external source without executing it', async () => {
        await withExternalTaskSource(async ({ aggregate, readRequests, writes }) => {
            const result = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
            }, { surface: 'agent' }));
            expect(result.window.rows.map(row => row.entryRef.entryId)).toEqual(['personal']);
            expect(result.window.lanes.find(lane => lane.sourceInstanceId === instanceId)).toMatchObject({
                health: { kind: 'unavailable', error: { code: 'plugin_action_machine_required' } },
            });
            expect(result.window.lanes.find(lane => lane.sourceInstanceId === INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId))
                .toMatchObject({ health: { kind: 'walkFinished' } });
            expect(readRequests).toEqual([]);
            expect(writes).toEqual([]);
        }, { machineUnavailable: true, initialTaskPage: true });
    });
    it.each([false, true])('projects a personal phase from the Task inventory (partial: %s)', async (partial) => {
        const job = { id: 'job', title: 'Job', state: 'unstarted', done: false, group: true, createdAt: 1, updatedAt: 1 } as const;
        const phase = { ...job, id: 'phase', title: 'Phase', parentId: 'job' };
        const child = { id: 'child', title: 'Canceled child', state: 'canceled', done: true, parentId: 'phase', createdAt: 1, updatedAt: 2 } as const;
        await withExternalTaskSource(async ({ aggregate }) => {
            const result = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
            }, { surface: 'agent' }));
            const observation = result.window.rows.find(row => row.entryRef.entryId === 'phase')?.observation.outcome;
            if (observation?.kind !== 'present') throw new Error('Expected the phase in the Tasks list');
            expect(observation.snapshot.relations?.children).toEqual(partial ? { total: 1, entries: [expect.objectContaining({ entryId: 'child' })] } : {
                total: 1, completed: 1, entries: [expect.objectContaining({ entryId: 'child' })], complete: true,
            });
            expect(result.window.taskProjection?.entries.find(entry => entry.entryRef.entryId === 'phase')?.groupTask).toBe(true);
        }, { machineUnavailable: true, initialTaskPage: true, accountTaskList: {
            status: 'ok', scope: { serverId: 'home', accountId: 'account' }, todos: [job, phase, child],
            undoneOrder: ['job', 'phase'], completedOrder: ['child'],
            ...(partial ? { unavailableTasks: [{ taskId: 'unreadable', ownerAccountId: 'account', error: 'task_content_unavailable', reason: 'recipient_key_pending' }] } : {}),
        } });
    });
    it.each([false, true])('says a job once for all of its Tasks and reads it before them (partial: %s)', async (partial) => {
        const task = { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1 } as const;
        const todos = [
            { ...task, id: 'finished', title: 'Draw the steps', state: 'completed', done: true, parentId: 'understand' },
            { ...task, id: 'taken', title: 'Show the basket', state: 'started', parentId: 'build', claimedAt: 2, attemptBinding: { sessionId: 'worker' } },
            { ...task, id: 'open', title: 'Write an address', parentId: 'build' },
            { ...task, id: 'understand', title: 'Understand', group: true, parentId: 'job' },
            { ...task, id: 'build', title: 'Build', group: true, parentId: 'job' },
            { ...task, id: 'job', title: 'New checkout', group: true },
            { ...task, id: 'part', title: 'A step of an ordinary Task', parentId: 'alone' },
            { ...task, id: 'alone', title: 'Order packing paper' },
        ] as const;
        await withExternalTaskSource(async ({ aggregate }) => {
            const list = async (limit: number) => TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit, order: 'newest',
            }, { surface: 'agent' }));
            const firstPage = await list(3);
            expect(new Set(firstPage.window.rows.map(row => row.entryRef.entryId))).toEqual(new Set(['job', 'part', 'alone']));
            const result = await list(10);
            const entry = (id: string) => result.window.taskProjection?.entries.find(value => value.entryRef.entryId === id);
            expect(entry('job')?.jobTasks).toEqual({ total: 3, ...(partial ? {} : { completed: 1 }), claims: [{ sessionId: 'worker' }] });
            expect(['finished', 'taken', 'build'].map(id => entry(id)?.job?.entryId)).toEqual(['job', 'job', 'job']);
            expect(entry('build')).not.toHaveProperty('jobTasks');
            expect(entry('part')).not.toHaveProperty('job');
        }, { machineUnavailable: true, initialTaskPage: true, accountTaskList: {
            status: 'ok', scope: { serverId: 'home', accountId: 'account' }, todos: [...todos],
            undoneOrder: ['taken', 'open', 'understand', 'build', 'job', 'part', 'alone'], completedOrder: ['finished'],
            ...(partial ? { unavailableTasks: [{ taskId: 'unreadable', ownerAccountId: 'account', error: 'task_content_unavailable', reason: 'recipient_key_pending' }] } : {}),
        } });
    });
    it('reports a saved result and keeps the linked Sessions in the real Tasks list response', async () => {
        const returner = { sessionId: 'earlier-session' };
        const about = { source: { pluginId: 'happier.forge', localId: 'items' }, kindId: 'issue',
            collisionScope: 'github.example/owner/repository', entryId: '42' };
        const returned = { id: 'returned', title: 'Review the work', state: 'ready_for_review', done: false,
            createdAt: 1, updatedAt: 2, version: 2, about, lastReturned: { by: returner, version: 1 },
            linkedSessions: { 'manual-session': { title: 'Manual link', linkedAt: 1 } },
        } as const;
        const taken = { ...returned, id: 'taken', state: 'started', version: 3, claimedAt: 3,
            attemptBinding: { sessionId: 'current-session' },
        } as const;
        const accepted = { ...returned, id: 'accepted', state: 'completed', done: true,
            returnAcceptances: [{ returnVersion: 1, acceptedBy: { kind: 'person', accountId: 'account' } }] } as const;
        const linked = { id: 'linked', title: 'Linked by hand', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1,
            linkedSessions: { 'manual-session': { title: 'Manual link', linkedAt: 1 } } } as const;
        // Handed over once; the next worker has let it go again.
        const handedOver = { ...linked, id: 'handed-over', hadEarlierWorker: true,
            linkedSessions: { ...linked.linkedSessions, 'first-session': { title: '', linkedAt: 2 } } } as const;
        await withExternalTaskSource(async ({ aggregate }) => {
            const result = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
            }, { surface: 'agent' }));
            const entries = result.window.taskProjection?.entries;
            expect(entries?.find(entry => entry.entryRef.entryId === 'returned')).toMatchObject({
                hasEarlierWork: true,
                result: { kind: 'complete', links: expect.arrayContaining([
                    { entryRef: expect.objectContaining({ entryId: 'returned' }), sessionId: 'earlier-session',
                        sourceInstanceId: expect.any(String), linkedAtMs: 2, displayPath: 'Review the work' },
                    expect.objectContaining({ sessionId: 'manual-session' }),
                ]) },
            });
            const claimed = entries?.find(entry => entry.entryRef.entryId === 'taken');
            expect(claimed).toMatchObject({ claim: { attemptBinding: { sessionId: 'current-session' } } });
            expect(claimed?.hasEarlierWork).toBe(true);
            expect(claimed?.about).toEqual(about);
            expect(entries?.find(entry => entry.entryRef.entryId === 'accepted')).toMatchObject({ about, outsideWorkOutcome: 'accepted' });
            expect(entries?.find(entry => entry.entryRef.entryId === 'handed-over')).toMatchObject({ hasEarlierWork: true,
                result: { links: expect.arrayContaining([expect.objectContaining({ sessionId: 'first-session' })]) } });
            expect(entries?.find(entry => entry.entryRef.entryId === 'linked')).not.toHaveProperty('hasEarlierWork');
        }, { machineUnavailable: true, initialTaskPage: true, accountTaskList: {
            status: 'ok', scope: { serverId: 'home', accountId: 'account' }, todos: [returned, taken, linked, handedOver, accepted],
            undoneOrder: ['returned', 'taken', 'linked', 'handed-over'], completedOrder: ['accepted'],
        } });
    });
    it('sends the agent task lens completion boundary only to declared task kinds through admitted scan wiring', async () => {
        await withExternalTaskSource(async ({ aggregate }) => {
            const input = { v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest', tasks: { completedSinceMs: 100 } };
            const taskRead = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', input, { surface: 'agent' }));
            expect(taskRead.window.rows).toMatchObject([{ observation: { outcome: { kind: 'present', snapshot: { completedAtMs: 100 } } } }]);
            const ordinary = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('entries/list-v1', input, { surface: 'agent' }));
            expect(ordinary.window.rows).toEqual([]);
        }, { completedScan: true });
    });
    it('keeps completion coverage partial when an external task source has not declared the read capability', async () => {
        await withExternalTaskSource(async ({ corpus, aggregate }) => {
            // This external-only fixture does not supply personal Account data.
            const read = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: await selectTestkitConfiguredSources([instanceId], corpus.collections.sourceInstances), limit: 10, order: 'newest', tasks: { completedSinceMs: 100 },
            }, { surface: 'agent' }));
            expect(read.window.coverage).toBe('partial');
            expect(read.window.lanes).toMatchObject([{ exhausted: false,
                health: { kind: 'partial', reason: 'completedScanUnavailable' } }]);
            const older = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: await selectTestkitConfiguredSources([instanceId], corpus.collections.sourceInstances), limit: 10, order: 'newest', tasks: { completedSinceMs: 101 },
            }, { surface: 'agent' }));
            expect(older.window.rows).toEqual([]);
        }, { unboundedCompleted: true, completedScanSupport: false });
    });
    it('registers status-column drops as one existing domain transition Action with truthful settlement', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST,
                target: { artifactId: TRIAGE_ENTITY_DRAG_DROP_ARTIFACT_ID_V1, exportName: 'activate', platform: 'web' },
                activate: activateTriageWorkClient });
            try {
                const runtime = client.registration('dropTargets', 'task-status');
                expect(runtime).toBeDefined();
                if (runtime === undefined) throw new Error('The status-column target is not registered');
                const admission = runtime.resolve({ item: { kind: 'plugin', scope: { serverId: 'home', accountId: 'account' },
                    contribution: { pluginId: 'happier.triage', localId: 'entry-reference' }, reference: {
                        entryRef, sourceInstance: configured.instance, lastKnownLocator: initialTask.locator,
                        title: initialTask.snapshot.title, subtitle: 'Example task',
                    } }, targetInput: { candidatesByEntry: { [triageEntryRowKey(entryRef)]: { v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish' } },
                    preview: { verb: 'Change status', target: 'Done' }, unavailableReason: 'Use the task status menu.' }, destination: null, input: 'pointer' });
                expect(admission).toMatchObject({ status: 'allowed', effect: { actionId: 'plugin:happier.triage/tasks/transition-v1' } });
                if (admission.status !== 'allowed') throw new Error('The offered native transition was refused');
                const result = await aggregate.invokeAction('tasks/transition-v1', admission.effect.input, { surface: 'ui' });
                expect(runtime.settle?.(result)).toEqual({ status: 'applied' });
                expect(writes.map(write => write.role)).toEqual(['transition']);
            } finally { await client.dispose(); }
        });
    });
    it('settles task drops from the real transition Action without turning refused or uncertain writes into Applied', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, setWriteResult }) => {
            const input = { v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish' };
            expect(settleTriageTaskDropResult(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'agent' })))
                .toEqual({ status: 'applied' });
            setWriteResult({ kind: 'refused', reason: 'nativeFieldUnavailable' });
            expect(settleTriageTaskDropResult(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'agent' })))
                .toMatchObject({ status: 'refused', reason: { code: 'nativeFieldUnavailable' } });
            setWriteResult({ kind: 'uncertain' });
            expect(settleTriageTaskDropResult(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'agent' })))
                .toMatchObject({ status: 'unknown' });
            setWriteResult({ kind: 'failed', failure: { class: 'transient', code: 'provider_unavailable' } });
            expect(settleTriageTaskDropResult(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'agent' })))
                .toMatchObject({ status: 'refused', reason: { code: 'provider_unavailable' } });
            expect(writes.map(write => write.role)).toEqual(['transition', 'transition', 'transition', 'transition']);
            expect(settleTriageTaskDropResult({ kind: 'applied' })).toMatchObject({ status: 'unknown' });
        });
    });
    it('completes once through the declared role and rereads due/completion facts through the same strict list consumer', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const result = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/transition-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'finish',
            }, { surface: 'agent' }));
            expect(result).toMatchObject({ kind: 'applied', observation: { snapshot: {
                state: { presentation: 'resolved', completionReason: 'completed' }, dueDate: '2026-10-25', completedAtMs: 100,
            } } });
            const read = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
            }, { surface: 'agent' }));
            expect(read.window.rows[0]?.observation.outcome).toMatchObject({ kind: 'present',
                snapshot: { dueDate: '2026-10-25', completedAtMs: 100 } });
            expect(writes.map(write => write.role)).toEqual(['transition']);
        }, { initialTaskPage: true });
    });
    it('carries gathered native transition values through registered aggregate and source admission without replaying a refusal', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, setWriteResult }) => {
            const list = await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
            }, { surface: 'agent' });
            expect(TriageListEntriesResultV1Schema.parse(list).window.rows.map(row => row.entryRef)).toEqual([entryRef]);
            const address = { v: 1, entryRef, sourceInstanceId: instanceId };
            const readDetail = () => aggregate.invokeAction(TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, address, { surface: 'ui' });
            const detail = await readDetail();
            expect(detail).toMatchObject({ kind: 'observed', observation: { outcome: { kind: 'present', snapshot: {
                title: initialTask.snapshot.title, taskCapabilities: { transitions: expect.arrayContaining([{
                    id: 'finish', label: 'Finish', state: { presentation: 'resolved', completionReason: 'completed' },
                    requiredFields: [{ id: 'resolution', label: 'Resolution', kind: 'choice', options: [{ id: 'fixed', label: 'Fixed' }] }],
                }]) },
            } } } });
            const transition = { ...address, transitionId: 'finish' };
            expect(await aggregate.invokeAction('tasks/transition-v1', transition, { surface: 'ui' }))
                .toEqual({ kind: 'refused', reason: 'nativeFieldUnavailable' });
            const fieldValues = [{ fieldId: 'resolution', value: 'fixed' }];
            const input = { ...transition, fieldValues };
            const down = { kind: 'failed', failure: { class: 'transient', code: 'provider_unavailable' } } as const;
            setWriteResult(down);
            expect(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'ui' })).toEqual(down);
            expect(await readDetail()).toMatchObject({ kind: 'observed', observation: { outcome: { kind: 'present', snapshot: {
                state: initialTask.snapshot.state,
            } } } });
            setWriteResult(null);
            const applied = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/transition-v1', input, { surface: 'agent' }));
            expect(applied).toMatchObject({ kind: 'applied', observation: { snapshot: {
                state: { presentation: 'resolved', completionReason: 'completed' },
            } } });
            expect(writes[2]).toEqual({ role: 'transition', input: {
                v: 1, instance: configured, localRef: initialTask.localRef, transitionId: 'finish', fieldValues,
            } });
            expect(await readDetail()).toMatchObject({ kind: 'observed', observation: { outcome: { kind: 'present', snapshot: {
                state: { presentation: 'resolved', completionReason: 'completed' },
            } } } });
        }, { initialTaskPage: true, requiredTransitionField: true });
    });
    it('projects configured scope choices before scanning and applies the same unit filter through agent admission', async () => {
        await withExternalTaskSource(async ({ corpus, aggregate, readRequests }) => {
            // Scope choices belong to these two external connections, not the built-in source.
            const input = { v: 1, sources: await selectTestkitConfiguredSources([instanceId, secondInstanceId], corpus.collections.sourceInstances), limit: 0, order: 'newest' };
            const cold = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', input, { surface: 'agent' }));
            expect(cold.window.rows).toEqual([]);
            expect(cold.configuredSources[0]?.scope).toMatchObject({
                unit: { singularLabel: 'Team', pluralLabel: 'teams' },
                projection: { selection: { kind: 'selected', unitIds: ['team-a', 'team-b'] },
                    units: [{ id: 'team-a', label: 'Platform' }, { id: 'team-b', label: 'Mobile' }] },
            });
            expect(readRequests).toEqual(['scope:configured', 'scope:configured']);
            const filtered = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                ...input, limit: 10, filters: { ...TRIAGE_LIST_NO_FILTERS_V1,
                    scopes: [{ source, sourceInstanceId: instanceId, unitId: 'team-a' }] },
            }, { surface: 'agent' }));
            expect(filtered.window.rows.map((row) => row.entryRef.entryId)).toEqual(['task-1']);
            expect(filtered.window.lanes).toHaveLength(2);
        }, { scopeSelection: true, secondInstance: true, initialTaskPage: true });
    });

    it('applies an agent instance filter after scanning both separately admitted source instances', async () => {
        await withExternalTaskSource(async ({ corpus, aggregate }) => {
            const result = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: await selectTestkitConfiguredSources([instanceId, secondInstanceId], corpus.collections.sourceInstances), limit: 10, order: 'newest',
                filters: { ...TRIAGE_LIST_NO_FILTERS_V1, sources: [{ source, sourceInstanceId: secondInstanceId }] },
            }, { surface: 'agent' }));
            expect(result.window.rows.map((row) => row.entryRef.entryId)).toEqual(['task-2']);
            expect(result.window.lanes.map((lane) => [lane.sourceInstanceId, lane.health.kind]))
                .toEqual([[instanceId, 'walkFinished'], [secondInstanceId, 'walkFinished']]);
            expect(result.configuredSources.map((summary) => summary.sourceInstanceId)).toEqual([instanceId, secondInstanceId]);
        }, { secondInstance: true, initialTaskPage: true });
    });

    it('lists tasks after an entire non-task page through the shared scan and strict result consumer', async () => {
        await withExternalTaskSource(async ({ corpus, aggregate }) => {
            const result = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                v: 1, sources: await selectTestkitConfiguredSources([instanceId], corpus.collections.sourceInstances), limit: 1, order: 'newest',
            }, { surface: 'agent' }));
            expect(result.window.rows.map((row) => row.entryRef)).toEqual([entryRef]);
            expect(result.window.coverage).toBe('complete');
        });
    });

    it.each([false, true])('reaches both source lanes at limit one when the first keeps paging: %s', async (firstInstanceKeepsPaging) => {
        await withExternalTaskSource(async ({ aggregate }) => {
            const input = { v: 1, sources: { kind: 'allConfigured' }, limit: 1, order: 'newest' };
            const first = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', input, { surface: 'agent' }));
            const second = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                ...input, resume: first.window.continuations ?? [],
            }, { surface: 'agent' }));
            expect(new Set([...first.window.rows, ...second.window.rows].map((row) => row.entryRef.entryId)))
                .toEqual(new Set(['task-1', 'task-2']));
        }, { secondInstance: true, initialTaskPage: true, firstInstanceKeepsPaging });
    });

    it.each([['agent', 'daemon'], ['mcp', 'daemon'], ['cli', 'daemon'], ['agent', 'account']] as const)(
        'creates, edits and uses a native transition through real source role handles from %s via %s', async (surface, placement) => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const created = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Created task' },
            }, { surface }));
            expect(created).toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Created task' } } });
            const edited = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/edit-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, fields: { title: 'Edited task' },
            }, { surface }));
            expect(edited).toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Edited task' } } });
            // Entry-specific native workflows stay source-owned; a stale static
            // descriptor must not map or suppress the selected native id.
            const transitioned = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/transition-v1', {
                v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'newly-available-native-transition',
            }, { surface }));
            expect(transitioned).toMatchObject({ kind: 'applied', observation: {
                snapshot: { state: { nativeLabel: 'newly-available-native-transition', stage: 'started' } },
            } });
            expect(writes.map((write) => write.role)).toEqual(['create', 'edit', 'transition']);
            expect(writes[0]?.input).toEqual({ v: 1, instance: placement === 'account'
                ? { ...configured, binding: { purpose: fixture.descriptor.purpose, source: 'accountData' } } : configured,
                kindId: 'issue', fields: { title: 'Created task' } });
            if (placement === 'account') {
                const listed = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                    v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
                }, { surface }));
                expect(listed.window.rows).toMatchObject([{ entryRef, observation: { outcome: { kind: 'present', snapshot: { title: 'Edited task' } } } }]);
            }
        }, { accountSource: placement === 'account' });
    });

    it('preserves uncertain writes without issuing a second create or a confirming aggregate read', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, readRequests, setWriteResult }) => {
            const uncertain = { kind: 'uncertain', failure: { class: 'transient', code: 'responseLost' } } as const;
            setWriteResult(uncertain);
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Maybe created' },
            }, { surface: 'agent' })).toEqual(uncertain);
            expect(writes).toHaveLength(1);
            expect(readRequests).toEqual([]);
        });
    });

    it('creates once then links the confirmed task and its origin through registered relationship Actions', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, corpus }) => {
            const result = await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'From the Session' },
                linkSession: 'task-session', originError,
            }, { surface: 'agent' });
            expect(result).toMatchObject({ kind: 'createdAndLinkAttempted', sessionLink: 'linked', originErrorLink: 'linked',
                creation: { kind: 'applied', observation: { snapshot: { title: 'From the Session' } } } });
            expect(writes.map(write => write.role)).toEqual(['create']);
            const links = await corpus.collections.sessionLinks.query({
                index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: ['task-session'], order: 'asc', limit: 10,
            });
            expect(links.rows).toHaveLength(1);
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError });
        });
    });

    it('does not link or replay a create whose outcome is unknown', async () => {
        await withExternalTaskSource(async ({ aggregate, writes, corpus, setWriteResult }) => {
            setWriteResult({ kind: 'uncertain' });
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Maybe created' },
                linkSession: 'task-session',
            }, { surface: 'agent' })).toEqual({ kind: 'uncertain' });
            expect(writes).toHaveLength(1);
            const links = await corpus.collections.sessionLinks.query({
                index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: ['task-session'], order: 'asc', limit: 10,
            });
            expect(links.rows).toEqual([]);
        });
    });

    it.each(['failed', 'lost', 'malformed', 'notStarted'] as const)('preserves confirmed creation when the optional link result is %s', async (linkTransport) => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            expect(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Created regardless of linking' },
                linkSession: 'task-session',
            }, { surface: 'agent' })).toMatchObject({ kind: 'createdAndLinkAttempted',
                creation: { kind: 'applied', observation: { snapshot: { title: 'Created regardless of linking' } } },
                sessionLink: linkTransport === 'failed' || linkTransport === 'notStarted' ? 'failed' : 'unknown' });
            expect(writes.map(write => write.role)).toEqual(['create']);
        }, { linkTransport });
    });

    it.each(['create', 'edit', 'transition'] as const)('keeps a miscorrelated applied %s result uncertain without replaying the write', async (role) => {
        await withExternalTaskSource(async ({ aggregate, writes, setWriteResult }) => {
            const localRef = role === 'create'
                ? { ...initialTask.localRef, kindId: 'pull-request' }
                : { ...initialTask.localRef, entryId: 'another-task' };
            setWriteResult({ kind: 'applied', observation: { ...initialTask, localRef } });
            const input = role === 'create'
                ? { v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Create' } }
                : role === 'edit'
                    ? { v: 1, entryRef, sourceInstanceId: instanceId, fields: { title: 'Edit' } }
                    : { v: 1, entryRef, sourceInstanceId: instanceId, transitionId: 'begin' };
            const result = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction(`tasks/${role}-v1`, input, { surface: 'agent' }));
            expect(result).toEqual({ kind: 'uncertain', failure: { class: 'unsupportedContract', code: 'taskObservationMismatch' } });
            expect(writes).toHaveLength(1);
        });
    });

    it.each([{ retired: true }, { readOnly: true }])('does not write without current configuration and an admitted role: %j', async (options) => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const result = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Refused' },
            }, { surface: 'agent' }));
            expect(['refused', 'failed']).toContain(result.kind);
            expect(writes).toEqual([]);
        }, options);
    });

    it('rejects a forged configuration, foreign source, non-task kind and unsupported field before writing', async () => {
        await withExternalTaskSource(async ({ aggregate, writes }) => {
            const input = { v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'No write' } };
            await expect(aggregate.invokeAction('tasks/create-v1', { ...input, instance: configured }, { surface: 'agent' })).rejects.toThrow();
            for (const invalid of [
                { ...input, source: { ...source, pluginId: 'example.foreign.source' } },
                { ...input, kindId: 'pull-request' },
                { ...input, fields: { title: 'No write', priority: 1 } },
                { ...input, initialStatusId: 'not-advertised' },
            ]) {
                const result = TriageTaskWriteResultV1Schema.parse(await aggregate.invokeAction('tasks/create-v1', invalid, { surface: 'agent' }));
                expect(['refused', 'failed']).toContain(result.kind);
            }
            expect(writes).toEqual([]);
        });
    });

    it('links through the existing relation writer, so repeating through either Action produces one row', async () => {
        await withExternalTaskSource(async ({ aggregate, corpus }) => {
            const input = { v: 1, entryRef, sessionId: 'task-session', display: {
                locator: initialTask.locator, scopeLabel: initialTask.snapshot.scopeLabel,
            } };
            expect(await aggregate.invokeAction('tasks/link-v1', input, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            expect(await aggregate.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, input, { surface: 'agent' })).toEqual({ v: 1, status: 'linked' });
            const rows = await corpus.collections.sessionLinks.query({
                index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: ['task-session'], order: 'asc', limit: 10,
            });
            expect(rows.rows).toHaveLength(1);
            expect(rows.rows[0]?.revision).toBe(1);
        });
    });

    it('links session, originError, and originReview together on create without colliding on the same user-mark row', async () => {
        await withExternalTaskSource(async ({ aggregate }) => {
            const originReview = { reviewId: 'review-selected', findingIds: ['finding-1', 'finding-2'] };
            const result = await aggregate.invokeAction('tasks/create-v1', {
                v: 1, source, sourceInstanceId: instanceId, kindId: 'issue', fields: { title: 'Both origins' },
                linkSession: 'task-session', originError, originReview,
            }, { surface: 'agent' });
            expect(result).toMatchObject({
                kind: 'createdAndLinkAttempted',
                sessionLink: 'linked',
                originErrorLink: 'linked',
                reviewLink: 'linked',
            });
            expect(await aggregate.invokeAction('tasks/read-origin-error-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originError });
            expect(await aggregate.invokeAction('tasks/read-origin-review-v1', { v: 1, entryRef }, { surface: 'agent' }))
                .toEqual({ v: 1, originReview });
        });
    });
    it('saves the reviewed job and parts with copy intent on the same press that sends their issues', async () => {
        const storage = await taskStoreFixture(undefined, new Map());
        try {
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const input = {
                    v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' },
                    draft: { plan: {
                        source: { kind: 'plan_run', id: 'copy-plan' }, sessionId: 'lead', title: 'The job',
                        tasks: [{ id: 'first', title: 'One part', blockedBy: [] }, { id: 'second', title: 'Two parts', blockedBy: [] }],
                    } },
                    jobFields: { title: 'The job' },
                    items: [
                        { taskId: 'first', fields: { title: 'One part' } },
                        { taskId: 'second', fields: { title: 'Two parts' } },
                    ],
                };
                const result = await aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' });
                expect(result).toMatchObject({ kind: 'copied', jobTaskId: expect.any(String),
                    items: Array.from({ length: 3 }, () => ({ outcome: { kind: 'made' } })) });
                expect(writes).toHaveLength(3);
                expect(writes.map(write => write.input)).toEqual(expect.arrayContaining(
                    ['The job', 'One part', 'Two parts'].map(title => expect.objectContaining({ fields: { title } })),
                ));
                expect([...storage.rows.entries()].filter(([key]) => key !== 'todo.index').map(([, row]) => row.value))
                    .toMatchObject(Array.from({ length: 3 }, () => ({
                        creationIntent: 'tracker_copy', about: { source },
                    })));
                const repeated = TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' }));
                if (repeated.kind !== 'copied') throw new Error('Expected the saved job');
                expect(result).toMatchObject(repeated);
                expect(writes).toHaveLength(3);
            }, { hostTaskAction: storage.execute, createOutcome: () => undefined });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('leaves a hand-added subtask out of an explicit copy of a saved plan', async () => {
        const storage = await taskStoreFixture(undefined, new Map());
        try {
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'copy-plan' }, sessionId: 'lead', title: 'The job', trackerCopy: true,
                tasks: [{ id: 'first', title: 'Plan part', blockedBy: [] }],
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            storage.rows.set('todo.private', { value: {
                id: 'private', title: 'Private hand-added task', parentId: saved.jobTaskId, done: false, createdAt: 1, updatedAt: 1,
            }, version: 1 });
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                await expect(aggregate.invokeAction('tasks/copy-job-v1', {
                    v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' }, jobTaskId: saved.jobTaskId,
                }, { surface: 'ui' })).resolves.toMatchObject({ kind: 'copied' });
                expect(writes.map(write => write.input)).toEqual([
                    expect.objectContaining({ fields: { title: 'The job' } }),
                    expect.objectContaining({ fields: { title: 'Plan part' } }),
                ]);
            }, { hostTaskAction: storage.execute, createOutcome: () => undefined });
        } finally {
            await storage.kit.dispose();
        }
    });

    it.each(['before listing', 'before beginning'] as const)('copies all announced parts after assignment and claim %s', async interleave => {
        const storage = await graphFixture({ rows: new Map() });
        try {
            const sessionId = 'lead';
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'start-copy' }, sessionId, title: 'The job', trackerCopy: true,
                tasks: ['Build', 'Test', 'Review'].map(title => ({ id: title, title, blockedBy: [] })),
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId
                || !('trackerCopyTasks' in saved) || !saved.trackerCopyTasks) throw new Error('Expected the announced saved job');
            const [build, test, review] = saved.tasks.map(row => row.taskId);
            const read = async (taskId: string) => {
                const result = await storage.execute('tasks.internal.read', { taskId });
                if (result.status !== 'applied' || !('todo' in result) || result.todo.version === undefined) throw new Error('Task missing');
                return { ...result.todo, taskId };
            };
            const assign = async () => {
                const task = await read(review!);
                expect(await storage.execute('tasks.internal.edit', {
                    taskId: task.id, expectedVersion: task.version, fields: { owner: 'account' },
                })).toMatchObject({ status: 'applied', todo: { owner: 'account' } });
            };
            const claim = async (taskId: string) => {
                const task = await read(taskId);
                expect(await storage.execute('tasks.internal.transition', {
                    taskId, expectedVersion: task.version, state: 'started',
                    claim: { kind: 'take', attemptBinding: { sessionId }, takeKey: `start-${taskId}` },
                }, { sessionId })).toMatchObject({ status: 'applied', todo: { state: 'started' } });
            };
            await assign();
            await claim(build!);
            if (interleave === 'before listing') await claim(test!);
            let interleaved = interleave === 'before listing';
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const destination = { source, sourceInstanceId: instanceId, kindId: 'issue' };
                const input = { v: 1, destination, jobTaskId: saved.jobTaskId, automaticTasks: saved.trackerCopyTasks };
                const copy = async () => TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' }));
                const result = await copy();
                const tasks = await Promise.all([saved.jobTaskId!, ...saved.tasks.map(row => row.taskId)].map(read));
                const projection = projectSavedJobTrackerCopy({ destination, job: 'The job', place: 'Forge', tasks, press: { kind: 'settled', result } });
                expect(writes.map(write => write.input)).toEqual(expect.arrayContaining(
                    ['Build', 'Review', 'Test', 'The job'].map(title => expect.objectContaining({ fields: { title } })),
                ));
                expect(writes).toHaveLength(4);
                expect(projection.copy).toMatchObject({ made: 4, total: 4 });
                expect(projection.copy.news).toBeUndefined();
                await copy();
                expect(writes).toHaveLength(4);
            }, {
                createOutcome: () => undefined,
                hostTaskAction: async (id, input) => {
                    if (!interleaved && id === 'tasks.internal.edit' && typeof input === 'object' && input !== null
                        && 'taskId' in input && input.taskId === test && 'trackerCopy' in input) {
                        interleaved = true;
                        await claim(test!);
                    }
                    return storage.execute(id, input);
                },
            });
        } finally {
            await storage.kit.dispose();
        }
    });

    it.each(['made', 'refused'] as const)('records a definite %s after a part changes during tracker Create', async outcome => {
        const storage = await graphFixture({ rows: new Map() });
        try {
            const sessionId = 'lead';
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'settle-copy' }, sessionId, title: 'The job', trackerCopy: true,
                tasks: ['Build', 'Review'].map(title => ({ id: title, title, blockedBy: [] })),
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected the saved job');
            const part = saved.tasks[0]!.taskId;
            const readPart = async () => {
                const reply = await storage.execute('tasks.internal.read', { taskId: part });
                if (reply.status !== 'applied' || !('todo' in reply) || reply.todo.version === undefined) throw new Error('Expected the saved part');
                return { ...reply.todo, version: reply.todo.version };
            };
            let secondChange = false;
            let settlementWrites = 0;
            await withExternalTaskSource(async ({ aggregate, writes, readRequests }) => {
                const destination = { source, sourceInstanceId: instanceId, kindId: 'issue' };
                const input = { v: 1, destination, jobTaskId: saved.jobTaskId, taskIds: [part] };
                const result = TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' }));
                expect(result).toMatchObject({ kind: 'copied', items: [{ taskId: part, outcome: outcome === 'made'
                    ? { kind: 'made' } : { kind: 'refused', reason: 'providerRefused' } }] });
                const current = await readPart();
                expect(current.state).toBe('started');
                if (outcome === 'made') {
                    expect(current.about).toBeDefined();
                    expect(current.trackerCopyAttempt).toMatchObject(destination);
                    const projection = projectSavedJobTrackerCopy({
                        destination, job: 'The job', place: 'Forge', tasks: [{ ...current, taskId: part }], press: { kind: 'settled', result },
                    });
                    expect(projection.copy.news).toBeUndefined();
                    await aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' });
                } else {
                    expect(current.trackerCopyAttempt?.refused).toBe(true);
                }
                expect(readRequests).toEqual([]);
                expect(writes).toHaveLength(1);
            }, {
                copyIssueByUuid: false,
                createOutcome: () => outcome === 'refused' ? 'refused' : undefined,
                async sourceWriteGate() {
                    const task = await readPart();
                    expect(task.trackerCopyAttempt?.recoveryScope).toBeUndefined();
                    expect(await storage.execute('tasks.internal.transition', {
                        taskId: part, expectedVersion: task.version, state: 'started',
                        claim: { kind: 'take', attemptBinding: { sessionId }, takeKey: 'while-creating' },
                    }, { sessionId })).toMatchObject({ status: 'applied' });
                },
                async hostTaskAction(id, input) {
                    if (id === 'tasks.internal.edit' && input && typeof input === 'object' && 'trackerCopy' in input
                        && input.trackerCopy && typeof input.trackerCopy === 'object' && 'kind' in input.trackerCopy
                        && input.trackerCopy.kind !== 'begin' && ++settlementWrites === 2 && !secondChange) {
                        secondChange = true;
                        const task = await readPart();
                        expect(await storage.execute('tasks.internal.edit', {
                            taskId: part, expectedVersion: task.version, fields: { title: 'Updated while working' },
                        })).toMatchObject({ status: 'applied' });
                    }
                    return storage.execute(id, input);
                },
            });
            expect(secondChange).toBe(true);
        } finally {
            await storage.kit.dispose();
        }
    });

    it('copies only the confirmed plan text automatically and sends edited text on a separate press', async () => {
        const storage = await taskStoreFixture(undefined, new Map());
        try {
            const plan = {
                source: { kind: 'plan_run', id: 'authored-copy' }, sessionId: 'lead', title: 'The job', trackerCopy: true,
                tasks: [
                    { id: 'first', title: 'First', details: 'Authored notes', parts: ['Authored detail'], blockedBy: [] },
                    { id: 'second', title: 'Second', blockedBy: [] },
                ],
            };
            const saved = await storage.execute('tasks.internal.create', { plan });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            const edited = saved.tasks.find(task => task.planTaskId === 'second')!.taskId;
            const read = async (taskId: string) => {
                const reply = await storage.execute('tasks.internal.read', { taskId });
                if (reply.status !== 'applied' || !('todo' in reply) || reply.todo.version === undefined) throw new Error('Expected a saved Task');
                return { ...reply.todo, taskId };
            };
            const beforeEdit = await read(edited);
            expect(await storage.execute('tasks.internal.edit', {
                taskId: edited, expectedVersion: beforeEdit.version, fields: { notes: 'Private edit' },
            })).toMatchObject({ status: 'applied' });
            const recalled = await storage.execute('tasks.internal.create', { plan });
            expect(recalled).toMatchObject({ status: 'plan_applied', trackerCopyTasks: [
                { taskId: saved.jobTaskId }, { taskId: saved.tasks[0]!.taskId },
            ] });
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const input = { v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' }, jobTaskId: saved.jobTaskId };
                const copied = TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction(
                    'tasks/copy-job-v1', { ...input, automaticTasks: saved.trackerCopyTasks }, { surface: 'ui' },
                ));
                expect(copied).toMatchObject({ kind: 'copied', items: [
                    { taskId: saved.jobTaskId }, { taskId: saved.tasks[0]!.taskId },
                    { taskId: edited, outcome: { kind: 'refused', reason: 'task_job_changed' } },
                ] });
                expect(writes.map(write => write.input)).toEqual([
                    expect.objectContaining({ fields: { title: 'The job' } }),
                    expect.objectContaining({ fields: { title: 'First', body: expect.stringContaining('Authored detail') } }),
                ]);
                const tasks = await Promise.all([saved.jobTaskId!, ...saved.tasks.map(task => task.taskId)].map(read));
                let retry: Promise<unknown> | undefined;
                const projection = projectSavedJobTrackerCopy({
                    destination: input.destination, job: 'The job', place: 'Forge', tasks, press: { kind: 'settled', result: copied },
                    send: taskIds => {
                        expect(taskIds).toEqual([edited]);
                        retry = aggregate.invokeAction('tasks/copy-job-v1', { ...input, taskIds }, { surface: 'ui' });
                    },
                });
                expect(projection.copy.news).toMatchObject([{ kind: 'refused', titles: ['Second'] }]);
                const notice = projection.copy.news?.[0];
        if (notice?.kind === 'refused') notice.onSend?.();
                expect(retry).toBeDefined();
                await expect(retry).resolves.toMatchObject({ kind: 'copied', items: [{ taskId: edited, outcome: { kind: 'made' } }] });
                expect(writes).toHaveLength(3);
                expect(writes[1]?.input).toMatchObject({ fields: { title: 'First', body: expect.stringContaining('Authored notes') } });
                expect(writes[2]?.input).toMatchObject({ fields: { title: 'Second', body: 'Private edit' } });
            }, { hostTaskAction: storage.execute, createOutcome: () => undefined, acceptsTaskBody: true });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('retries only the refused new plan part after a local save with private edits', async () => {
        const storage = await graphFixture({ rows: new Map() });
        try {
            const plan = {
                source: { kind: 'plan_run', id: 'locally-saved-copy' }, sessionId: 'lead', title: 'The job',
                tasks: [
                    { id: 'a', title: 'A', blockedBy: [] },
                    { id: 'b', title: 'B', blockedBy: [] },
                ],
            };
            const saved = await storage.execute('tasks.internal.create', { plan });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            const jobTaskId = saved.jobTaskId;
            const key = `todo.${saved.tasks.find(part => part.planTaskId === 'a')!.taskId}`;
            const row = storage.rows.get(key)!;
            storage.rows.set(key, { value: { ...row.value as object, notes: 'Private edit' }, version: row.version + 1 });

            const updated = { ...plan, tasks: [...plan.tasks, { id: 'c', title: 'C', blockedBy: [] }] };
            const preview = await storage.execute('tasks.internal.create', { plan: { ...updated, compare: true } });
            if (preview.status !== 'refused' || !('comparison' in preview) || !preview.comparison) throw new Error('Expected plan comparison');
            const revision = await storage.execute('tasks.internal.create', {
                plan: { ...updated, trackerCopy: true, revision: { review: preview.comparison.review, remove: [] } },
            });
            if (revision.status !== 'plan_applied' || !('trackerCopyTasks' in revision) || !revision.trackerCopyTasks?.length) {
                throw new Error(`Expected the new part to be offered for copy: ${JSON.stringify(revision)}`);
            }
            const c = revision.tasks.find(part => part.planTaskId === 'c')!.taskId;
            const read = async (taskId: string) => {
                const reply = await storage.execute('tasks.internal.read', { taskId });
                if (reply.status !== 'applied' || !('todo' in reply)) throw new Error('Expected a saved Task');
                return { ...reply.todo, taskId };
            };
            const untouchedIds = [jobTaskId, ...saved.tasks.map(part => part.taskId)];
            const untouched = await Promise.all(untouchedIds.map(read));
            const destination = { source, sourceInstanceId: instanceId, kindId: 'issue' };
            let refuse = true;
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const input = { v: 1, destination, jobTaskId };
                const push = async (selection: object) => TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction(
                    'tasks/copy-job-v1', { ...input, ...selection }, { surface: 'ui' },
                ));
                const result = await push({ automaticTasks: revision.trackerCopyTasks });
                expect(result).toMatchObject({ kind: 'copied', items: [{ taskId: c, outcome: { kind: 'refused' } }] });
                let retry: ReturnType<typeof push> | undefined;
                const view = projectSavedJobTrackerCopy({
                    destination, job: plan.title, place: 'Forge', tasks: [...untouched, await read(c)],
                    press: { kind: 'settled', result },
                    send: taskIds => {
                        retry = push({ taskIds });
                    },
                });
                const notice = view.copy.news?.find(item => item.kind === 'refused');
                if (notice?.kind !== 'refused') throw new Error('Expected a refusal for the new Task');
                expect(notice.titles).toEqual(['C']);
                refuse = false;
                notice.onSend?.();
                expect(await retry).toMatchObject({ kind: 'copied', items: [{ taskId: c, outcome: { kind: 'made' } }] });
                expect(writes.map(write => write.input)).toEqual([
                    expect.objectContaining({ fields: { title: 'C' } }),
                    expect.objectContaining({ fields: { title: 'C' } }),
                ]);
                expect(await Promise.all(untouchedIds.map(read))).toEqual(untouched);
                expect(view.copy.news?.map(item => item.kind)).toEqual(['refused']);
                expect([...view.issues]).toEqual([[c, { kind: 'missing' }]]);
            }, { hostTaskAction: storage.execute, createOutcome: title => title === 'C' && refuse ? 'refused' : undefined, acceptsTaskBody: true });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('does not repeat a tracker create when the host rejects its result after dispatch', async () => {
        const storage = await taskStoreFixture(undefined, new Map([
            ['todo.job-1', { value: { id: 'job-1', title: 'The job', group: true, done: false, createdAt: 1, updatedAt: 1 }, version: 1 }],
        ]));
        try {
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const push = () => aggregate.invokeAction('tasks/copy-job-v1', {
                    v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' }, jobTaskId: 'job-1',
                    items: [{ taskId: 'job-1', fields: { title: 'The job' } }],
                }, { surface: 'ui' });
                const first = await push();
                const second = await push();
                expect(writes).toHaveLength(1);
                expect(first).toMatchObject({ kind: 'copied', items: [{ taskId: 'job-1',
                    outcome: { kind: 'unknown', failure: { class: 'unknown', code: 'plugin_targeted_operation_result_invalid' } } }] });
                expect(second).toMatchObject({ kind: 'copied', items: [{ taskId: 'job-1', outcome: { kind: 'unknown' } }] });
            }, { hostTaskAction: storage.execute, createOutcome: () => undefined, sourceWriteTransport: 'invalidResult' });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('keeps a recovered copy attributed to the connection that made it', async () => {
        const storage = await taskStoreFixture(undefined, new Map());
        try {
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'destination-test' }, sessionId: 'lead', title: 'The job', trackerCopy: true,
                tasks: [
                    { id: 'a', title: 'Loses reply', blockedBy: [] },
                    { id: 'b', title: 'Can go to the second connection', blockedBy: [] },
                ],
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            const partA = saved.tasks.find(task => task.planTaskId === 'a')!.taskId;
            const partB = saved.tasks.find(task => task.planTaskId === 'b')!.taskId;
            await withExternalTaskSource(async ({ aggregate, readRequests, writes }) => {
                const push = (sourceInstanceId: string, taskIds: string[]) => aggregate.invokeAction('tasks/copy-job-v1', {
                    v: 1, destination: { source, sourceInstanceId, kindId: 'issue' }, jobTaskId: saved.jobTaskId, taskIds,
                }, { surface: 'ui' });
                await expect(push(instanceId, [partA])).resolves.toMatchObject({
                    kind: 'copied', items: [{ taskId: partA, outcome: { kind: 'unknown' } }],
                });
                const pending = await storage.execute('tasks.internal.read', { taskId: partA });
                await expect(push(secondInstanceId, [partA, partB])).resolves.toMatchObject({
                    kind: 'copied', items: [
                        { taskId: partA, outcome: { kind: 'alreadyCopying', place: `${fixture.descriptor.displayName} (${configured.locator!.displayLabel})` } },
                        { taskId: partB, outcome: { kind: 'made' } },
                    ],
                });
                expect(await storage.execute('tasks.internal.read', { taskId: partA })).toEqual(pending);
                expect(readRequests).toEqual([]);

                if (pending.status !== 'applied' || !('todo' in pending) || !pending.todo.trackerCopyAttempt) {
                    throw new Error('Expected the original pending copy');
                }
                const attemptId = pending.todo.trackerCopyAttempt.id;
                const recovered = await push(instanceId, [partA]);
                expect(recovered).toMatchObject({
                    kind: 'copied', items: [{ taskId: partA, outcome: { kind: 'made', entryRef: {
                        entryId: attemptId,
                    } } }],
                });
                await expect(push(instanceId, [partA])).resolves.toMatchObject({
                    kind: 'copied', items: [{ taskId: partA, outcome: { kind: 'made', entryRef: { entryId: attemptId } } }],
                });
                const stored = await storage.execute('tasks.internal.read', { taskId: partA });
                if (stored.status !== 'applied' || !('todo' in stored)) throw new Error('Expected the copied Task');
                const tasks = [{ ...stored.todo, taskId: partA }];
                const view = (sourceInstanceId: string) => projectSavedJobTrackerCopy({
                    destination: { source, sourceInstanceId, kindId: 'issue' }, job: 'The job', place: 'Forge', tasks,
                });
                expect(view(instanceId).copy.made).toBe(1);
                expect.soft(view(secondInstanceId).copy.made).toBe(0);
                await expect(push(secondInstanceId, [partA])).resolves.toMatchObject({
                    kind: 'copied', items: [{ taskId: partA, outcome: { kind: 'refused', reason: 'task_already_linked' } }],
                });
                expect(stored.todo.about).toMatchObject({ entryId: attemptId });
                expect(readRequests).toEqual([attemptId]);
                expect(writes).toHaveLength(2);
            }, {
                hostTaskAction: storage.execute, copyIssueByUuid: true, secondInstance: true,
                createOutcome: title => title === 'Loses reply' ? 'uncertain' : undefined,
            });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('keeps an unanswered copy on the mounted Job page and on a clean reopen', async () => {
        const storage = await graphFixture({ rows: new Map() });
        try {
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'mounted-copy' }, sessionId: 'lead', title: 'The job', trackerCopy: true,
                tasks: [{ id: 'part', title: 'Loses reply', blockedBy: [] }],
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            const jobTaskId = saved.jobTaskId;
            const entryRef = storage.ref(jobTaskId);
            const destination = { source, sourceInstanceId: instanceId, kindId: 'issue' };
            function Job() {
                const read = useTriageJob({ entryRef, inventory: useTriageTaskInventory(jobTaskId), trackerDestination: destination });
                return React.createElement(TriageJobStory, {
                    entryRef, sourceInstanceId: 'internal', read, canEdit: false, onApplied: async () => {},
                    children: job => job?.subTasks,
                });
            }
            await withExternalTaskSource(async ({ aggregate, writes }) => {
                const opened: string[] = [];
                async function mount(mountNonce: string) {
                    let ui!: PluginUiTestkit;
                    await act(async () => { ui = await createPluginUiTestkit({
                        identity: { instanceId: jobTaskId, mountNonce },
                        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                        surface: defineUiSurface(() => React.createElement(Job)),
                        surfaceContext: createSurfaceContextFixture(),
                        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                        handlers: {
                            executeAction: async ({ action, input }) => {
                                const id = typeof action === 'string' ? action : action.localId;
                                return id === TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1.localId
                                    ? await aggregate.invokeAction(id, input, { surface: 'ui', agentCaller: false, authority: 'present_user' })
                                    : await storage.invoke(id, input);
                            },
                            openExternalLink: ({ url }) => { opened.push(url); },
                        },
                    }); });
                    return ui;
                }
                const notice = (kind: string) => document.querySelector<HTMLElement>(`[data-testid="triage-job-tracker-${kind}"]`);
                const buttons = (kind: string) => Array.from(notice(kind)?.querySelectorAll<HTMLElement>('button, [role="button"]') ?? []);
                const mounted = await mount('mounted-copy');
                try {
                    const send = await mounted.getByRole('button', { name: 'Try again' });
                    await act(async () => { await mounted.press(send); });
                    await vi.waitFor(() => expect(notice('unknown')?.textContent).toContain('Loses reply'));
                    const repeat = buttons('unknown').find(button => button.textContent?.trim() === 'Send again');
                    if (repeat) await act(async () => repeat.click());
                    expect(writes.filter(write => JSON.stringify(write.input).includes('Loses reply'))).toHaveLength(1);
                    const actions = buttons('unknown');
                    expect(actions).toHaveLength(1);
                    expect(actions[0]?.textContent).toContain('Open ');
                    await act(async () => actions[0]?.click());
                    expect(opened).toEqual([expect.stringMatching(/^https:/)]);
                } finally {
                    await act(async () => mounted.dispose());
                }
                const reopened = await mount('reopened-copy');
                try {
                    await vi.waitFor(() => expect(notice('unknown')?.textContent).toContain('Loses reply'));
                    expect(buttons('unknown').every(button => button.textContent?.startsWith('Open '))).toBe(true);
                    expect(writes.filter(write => JSON.stringify(write.input).includes('Loses reply'))).toHaveLength(1);
                } finally {
                    await act(async () => reopened.dispose());
                }
            }, {
                hostTaskAction: storage.execute,
                createOutcome: title => title === 'Loses reply' ? 'uncertain' : undefined,
            });
        } finally {
            await storage.kit.dispose();
        }
    });

    it('opens the tracker without repeating an uncertain copy on a freshly mounted Job page', async () => {
        const storage = await graphFixture({ rows: new Map() });
        try {
            const saved = await storage.execute('tasks.internal.create', { plan: {
                source: { kind: 'plan_run', id: 'mounted-copy' }, sessionId: 'lead', title: 'The job', trackerCopy: true,
                tasks: [{ id: 'part', title: 'Loses reply', blockedBy: [] }],
            } });
            if (saved.status !== 'plan_applied' || !('jobTaskId' in saved) || !saved.jobTaskId) throw new Error('Expected saved plan job');
            if (saved.trackerCopyTasks === undefined) throw new Error('Expected the saved plan copy intent');
            const { jobTaskId, trackerCopyTasks } = saved;
            const entryRef = storage.ref(jobTaskId);
            const destination = { source, sourceInstanceId: instanceId, kindId: 'issue' };
            function Job() {
                const read = useTriageJob({ entryRef, inventory: useTriageTaskInventory(jobTaskId) });
                const issue = read.model?.root.outsideRef;
                return React.createElement(TriageJobIssueScope, { trackerRefs: issue === undefined ? undefined : [issue] },
                    React.createElement(TriageJobStory, {
                        entryRef, sourceInstanceId: 'internal', read, canEdit: false, onApplied: async () => {},
                        children: job => job?.subTasks,
                    }));
            }
            await withExternalTaskSource(async ({ aggregate, corpus, writes }) => {
                const result = TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction('tasks/copy-job-v1', {
                    v: 1, jobTaskId, destination, automaticTasks: trackerCopyTasks,
                }, { surface: 'ui' }));
                if (result.kind !== 'copied') throw new Error('Expected the provider to answer for each part');
                expect(result.items.map(item => item.outcome.kind)).toEqual(expect.arrayContaining(['made', 'unknown']));
                expect(writes).toHaveLength(2);
                const made = result.items.find(item => item.taskId === jobTaskId)?.outcome;
                if (made?.kind !== 'made' || made.url === undefined) throw new Error('Expected the job to have an issue URL');

                const { configuredSources } = TriageListEntriesResultV1Schema.parse(await aggregate.invokeAction('tasks/list-v1', {
                    v: 1, sources: await selectTestkitConfiguredSources([instanceId], corpus.collections.sourceInstances), limit: 0, order: 'newest',
                }, { surface: 'ui' }));
                const publication = { configuredSources, readRow: () => undefined, subscribeRow: () => () => {} };
                const opened: string[] = [];
                const observed: unknown[] = [];
                async function mount(mountNonce: string) {
                    let ui!: PluginUiTestkit;
                    await act(async () => { ui = await createPluginUiTestkit({
                        identity: { instanceId: jobTaskId, mountNonce },
                        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                        surface: defineUiSurface(() => React.createElement(TriageRowBylinePublication.Provider,
                            { value: publication }, React.createElement(Job))),
                        surfaceContext: createSurfaceContextFixture(),
                        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                        handlers: {
                            executeAction: async ({ action, input }) => {
                                const id = typeof action === 'string' ? action : action.localId;
                                if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) observed.push(input);
                                const result = id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1
                                    ? await aggregate.invokeAction(id, input ?? null, { surface: 'ui', agentCaller: false, authority: 'present_user' })
                                    : await storage.invoke(id, input);
                                return projectNativeJsonValueForTransport(result);
                            },
                            openExternalLink: ({ url }) => { opened.push(url); },
                        },
                    }); });
                    return ui;
                }
                const notice = (kind: string) => document.querySelector<HTMLElement>(`[data-testid="triage-job-tracker-${kind}"]`);
                const buttons = (kind: string) => Array.from(notice(kind)?.querySelectorAll<HTMLElement>('button, [role="button"]') ?? []);
                const reopened = await mount('reopened-copy');
                try {
                    await vi.waitFor(() => {
                        expect(notice('unknown')?.textContent).toContain('Loses reply');
                        expect(buttons('unknown').map(button => button.textContent?.trim())).toEqual([expect.stringMatching(/^Open /)]);
                    });
                    expect(writes).toHaveLength(2);
                    await act(async () => buttons('unknown')[0]?.click());
                    expect(opened).toEqual([made.url]);
                    expect(observed).toEqual([expect.objectContaining({ entryRef: made.entryRef, sourceInstanceId: instanceId })]);
                    expect(writes).toHaveLength(2);
                } finally {
                    await act(async () => reopened.dispose());
                }
            }, {
                hostTaskAction: storage.execute,
                createOutcome: title => title === 'Loses reply' ? 'uncertain' : undefined,
            });
        } finally {
            await storage.kit.dispose();
        }
    });

    it.each([false, true])('retries the same exact UUID only after proved absence: %s', async verifiedAbsent => {
        const storage = await taskStoreFixture(undefined, new Map([
            ['todo.job-1', { value: { id: 'job-1', title: 'The job', group: true, done: false, createdAt: 1, updatedAt: 1 }, version: 1 }],
        ]));
        try {
            let first = true;
            await withExternalTaskSource(async ({ aggregate, readRequests, writes }) => {
                const push = () => aggregate.invokeAction('tasks/copy-job-v1', {
                    v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' }, jobTaskId: 'job-1',
                    items: [{ taskId: 'job-1', fields: { title: 'The job' } }],
                }, { surface: 'ui', agentCaller: false, authority: 'present_user' });
                await expect(push()).resolves.toMatchObject({ kind: 'copied', items: [{ outcome: { kind: 'unknown' } }] });
                first = false;
                const retry = await push();
                expect(writes).toHaveLength(verifiedAbsent ? 2 : 1);
                expect(writes[0]?.input).toMatchObject({ requestedId: expect.any(String) });
                if (verifiedAbsent) expect(writes[1]?.input).toEqual(writes[0]?.input);
                expect(readRequests).toEqual([Reflect.get(writes[0]!.input as object, 'requestedId')]);
                expect(retry).toMatchObject({ kind: 'copied', items: [{ outcome: { kind: verifiedAbsent ? 'made' : 'unknown' } }] });
            }, {
                hostTaskAction: storage.execute, copyIssueByUuid: true, verifiedAbsent,
                createOutcome: () => first ? 'uncertainAbsent' : undefined,
            });
        } finally {
            await storage.kit.dispose();
        }
    });

    it.each([true, false])('reopens a partial tracker copy with exact recovery: %s', async (copyIssueByUuid) => {
        const tasks = [
            { id: 'job-1', title: 'The job', group: true },
            { id: 'part-1', title: 'Will refuse', parentId: 'job-1' },
            { id: 'part-2', title: 'Loses reply', parentId: 'job-1' },
            { id: 'part-3', title: 'Makes an issue', parentId: 'job-1' },
            { id: 'part-4', title: 'Also makes an issue', parentId: 'job-1' },
        ];
        const rows = new Map(tasks.map(task => [`todo.${task.id}`, {
            value: { ...task, done: false, createdAt: 1, updatedAt: 1 }, version: 1,
        }]));
        const storage = await taskStoreFixture(undefined, rows);
        // The freshly saved Plan supplies the job identity; the Action reads the current saved parts.
        const input = {
            v: 1, destination: { source, sourceInstanceId: instanceId, kindId: 'issue' }, jobTaskId: 'job-1',
            items: tasks.map(task => ({ taskId: task.id, fields: { title: task.title } })),
        };
        let refuse = true;
        try {
            await withExternalTaskSource(async ({ aggregate, writes, readRequests }) => {
                const push = () => aggregate.invokeAction('tasks/copy-job-v1', input, { surface: 'ui' });
                const first = await push();
                expect(first).toMatchObject({ kind: 'copied', items: expect.arrayContaining([
                    { taskId: 'job-1', outcome: { kind: 'made' } },
                    { taskId: 'part-1', outcome: { kind: 'refused', reason: 'providerRefused' } },
                    { taskId: 'part-2', outcome: { kind: 'unknown' } },
                ].map(item => expect.objectContaining({ taskId: item.taskId, outcome: expect.objectContaining(item.outcome) }))) });
                expect(writes).toHaveLength(5);
                const stored = await storage.execute('tasks.internal.read', { taskId: 'part-2' });
                expect(stored).toMatchObject({ status: 'applied', todo: { trackerCopyAttempt: { id: expect.any(String) } } });
                const recoverId = stored.status === 'applied' && 'todo' in stored ? stored.todo.trackerCopyAttempt?.id : undefined;

                const reopened = await push();
                expect(reopened).toMatchObject({ kind: 'copied', items: expect.arrayContaining([
                    expect.objectContaining({ taskId: 'part-2', outcome: copyIssueByUuid
                        ? expect.objectContaining({ kind: 'made', entryRef: expect.objectContaining({ entryId: recoverId }), url: expect.stringMatching(/^https:/) })
                        : expect.objectContaining({ kind: 'unknown' }) }),
                ]) });
                expect(readRequests).toEqual(copyIssueByUuid ? [recoverId] : []);
                expect(writes).toHaveLength(6);
                if (copyIssueByUuid) expect(writes.map(write => write.input)).toEqual(
                    Array.from({ length: 6 }, () => expect.objectContaining({ requestedId: expect.any(String) })),
                );
                refuse = false;

                const settled = await push();
                expect(settled).toMatchObject({ kind: 'copied', items: expect.arrayContaining([
                    expect.objectContaining({ taskId: 'part-1', outcome: expect.objectContaining({ kind: 'made' }) }),
                ]) });
                expect(writes).toHaveLength(7);
                expect(writes.slice(0, 5).map(write => write.input)).toEqual(expect.arrayContaining(
                    tasks.map(task => expect.objectContaining({ fields: { title: task.title } })),
                ));
                expect(writes.slice(5).map(write => write.input)).toEqual(Array.from({ length: 2 },
                    () => expect.objectContaining({ fields: { title: 'Will refuse' } })));
                if (!copyIssueByUuid) {
                    const retry = TriageCopyJobResultV1Schema.parse(await aggregate.invokeAction('tasks/copy-job-v1', input, {
                        surface: 'agent', agentCaller: true, authority: 'account_automation',
                    }));
                    const text = (_key: string, fallback: string) => fallback;
                    const previewOptions = { input, result: retry, placeLabel: 'Engineering', homeReadsPrivateCopy: false } as const;
                    const placeUrl = 'https://tracker.example/engineering';
                    expect(projectTriageCopyJobPreviewV1({ ...previewOptions, placeUrl }, text).unknownParts).toEqual([
                        { taskId: 'part-2', placeLabel: 'Engineering', placeUrl },
                    ]);
                    expect(projectTriageCopyJobPreviewV1(previewOptions, text).unknownParts[0]).not.toHaveProperty('placeUrl');
                    expect(writes).toHaveLength(7);
                }
                expect(await storage.execute('tasks.internal.read', { taskId: 'part-2' })).toMatchObject({
                    status: 'applied', todo: copyIssueByUuid
                        ? { about: expect.objectContaining({ entryId: recoverId }) } : { title: 'Loses reply' },
                });
            }, {
                hostTaskAction: storage.execute, copyIssueByUuid,
                createOutcome: title => title === 'Loses reply' ? 'uncertain' : title === 'Will refuse' && refuse ? 'refused' : undefined,
            });
        } finally {
            await storage.kit.dispose();
        }
    });

});
