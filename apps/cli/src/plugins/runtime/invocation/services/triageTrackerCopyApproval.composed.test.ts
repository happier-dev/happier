import { expect, it } from 'vitest';
import { createActionExecutor, StrictJsonValueSchema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { createManifestTargetedContributionsService } from '@happier-dev/cli-common/plugins/registration';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginInvocationLifetime } from '@/plugins/runtime/invocation/lifetime';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { copyTriageJobToTrackerV1 } from '../../../../../../../packages/plugins/triage/src/actions/copyJob.js';
import { TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 } from '../../../../../../../packages/plugins/triage/src/actions/tasksProtocol.js';
import {
    CORPUS_SESSION_LINKS_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
    CORPUS_USER_MARKS_COLLECTION_ID,
} from '../../../../../../../packages/plugins/triage/src/corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support.js';
import { createExternalTaskSource, externalTaskSourceFixture } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/externalTaskSource.test-support.js';
import { fixture as taskStoreFixture, scope } from '../../../../../../../packages/plugins/triage/src/internalTasks/taskGraph.test-support.js';
import { executeContributedAction } from '../actions/executeContributedAction';
import { createPluginInvocationActionsService, projectContributedActionExecuteResult } from './actions';
import { createUnavailablePluginServices } from './unavailable';

it.each(['reject', 'abort', 'restart', 'stop during Create'] as const)('keeps one issue across Copy approval and %s', async firstDecision => {
    const { configured, definition, writes } = createExternalTaskSource({ createOutcome: () => undefined });
    const { source, sourceInstanceId } = configured.instance;
    const provider = await createPluginTestkit({ manifest: definition.manifest, module: definition });
    const task = { id: 'job-1', title: 'The job', group: true, done: false, createdAt: 1, updatedAt: 1,
        about: externalTaskSourceFixture.entryRef };
    const part = { id: 'part-1', title: 'One part', parentId: task.id, done: false, createdAt: 1, updatedAt: 1 };
    const tasks = await taskStoreFixture(undefined, new Map([
        ['todo.job-1', { value: task, version: 1 }],
        ['todo.part-1', { value: part, version: 1 }],
    ]));
    let signal = new AbortController();
    let stoppedProcess = false;
    const creating = Promise.withResolvers<void>();
    const finishCreate = Promise.withResolvers<void>();
    try {
        const corpus = createTestkitCorpusCollections();
        corpus.control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: 'a'.repeat(43), sourceQualifiedId: buildQualifiedPluginContributionKey(source),
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured,
        }));
        // Account collections and approval Artifacts are the persistence boundaries.
        const artifacts = new Map<string, TargetActionApprovalRequestV1>();
        let waiting = Promise.withResolvers<string>();
        const read = async (id: string) => artifacts.get(id) ?? null;
        const update = async ({ artifactId, request }: { artifactId: string; request: TargetActionApprovalRequestV1 }) => {
            if (stoppedProcess) throw new Error('The previous process has exited');
            const previous = artifacts.get(artifactId);
            if (!previous) throw new Error('Expected a persisted Ask');
            const transition = admitTargetActionApprovalTransition(previous, request);
            if (transition.ok) artifacts.set(artifactId, request);
            return transition;
        };
        const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
            read, update,
            create: async request => {
                const artifactId = `ask-${artifacts.size + 1}`;
                artifacts.set(artifactId, request);
                return { artifactId, request };
            },
            subscribeChanges: artifactId => {
                waiting.resolve(artifactId);
                return { dispose() {} };
            },
        });
        const approvalExecutor = () => createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }),
        });
        const triage = normalizePluginManifestV2(PLUGIN_MANIFEST);
        const tracker = normalizePluginManifestV2(definition.manifest);
        const contributions = [triage, tracker].map(manifest => ({
            manifest,
            occurrenceId: createPluginRuntimeOccurrenceId(manifest.id),
            sourceCustody: createManagedPluginSourceCustody(manifest.id),
        }));
        const [triageDeclaration, trackerDeclaration] = contributions;
        if (!triageDeclaration || !trackerDeclaration) throw new Error('Expected both plugin declarations');
        const create = tracker.contributes.actions?.find(action => action.id === 'create');
        if (!create) throw new Error('Expected the tracker Create declaration');
        const sourceAction = { pluginId: tracker.id, localId: create.id };
        const parentAction = { pluginId: triage.id, localId: TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 };
        const runtime = createExternalActionRuntime('global', tracker.id,
            undefined, undefined, undefined, undefined, undefined, 'writesRemote', undefined, {
                localId: create.id, declaredAction: create, pluginVersion: tracker.version,
                occurrenceId: trackerDeclaration.occurrenceId, sourceCustody: trackerDeclaration.sourceCustody,
                readOtherPluginOccurrenceId: id => id === triage.id ? triageDeclaration.occurrenceId : null,
                run: async input => {
                    if (firstDecision === 'stop during Create') {
                        creating.resolve();
                        await finishCreate.promise;
                    }
                    return StrictJsonValueSchema.parse(await provider.invokeAction(create.id, input, { surface: 'plugin' }));
                },
            });
        const registry = {
            ...runtime,
            readPluginOccurrenceId: (id: string) =>
                id === triage.id ? triageDeclaration.occurrenceId : runtime.readPluginOccurrenceId(id),
            isPluginOccurrenceCurrent: (id: string, occurrence: typeof triageDeclaration.occurrenceId) =>
                id === triage.id ? occurrence === triageDeclaration.occurrenceId : runtime.isPluginOccurrenceCurrent(id, occurrence),
        };
        const approvalContext = {
            surface: 'ui', authority: 'present_user', runtimeAccountId: scope.accountId, serverId: scope.serverId,
        } as const;
        const contribution = { id: parentAction.localId, qualifiedId: formatQualifiedPluginActionId(parentAction) };
        const readCurrentDeclarations = () => ({ declarations: contributions });
        const storage = {
            account: {
                collection: ({ id }: { id: string }) => {
                    if (id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID) return corpus.collections.sourceInstances;
                    if (id === CORPUS_SESSION_LINKS_COLLECTION_ID) return corpus.collections.sessionLinks;
                    if (id === CORPUS_USER_MARKS_COLLECTION_ID) return corpus.collections.userMarks;
                    throw new Error(`Unexpected collection ${id}`);
                },
            },
        } as unknown as StorageService;
        const send = async (confirmed = false) => {
            const previous = confirmed ? await tasks.execute('tasks.internal.read', { taskId: part.id }) : undefined;
            const expectedVersion = previous && 'todo' in previous ? previous.todo.version : undefined;
            const lifetime = createPluginInvocationLifetime(signal.signal);
            const targetedContributions = createManifestTargetedContributionsService({
                readCurrentDeclarations, subscribeToCatalogChanges: () => () => {},
            }).bind({ pluginId: triage.id, signal: lifetime.signal, isCurrent: () => !stoppedProcess });
            const actions = createPluginInvocationActionsService({
                actionExecutor: { execute: async (id, input, context) => {
                    if (stoppedProcess) throw new Error('The previous process has exited');
                    context?.signal?.throwIfAborted();
                    return await tasks.executor.execute(id, input, context);
                } },
                seed: {
                    plugin: triage, contribution,
                    occurrenceId: triageDeclaration.occurrenceId, sourceCustody: triageDeclaration.sourceCustody,
                    signal: lifetime.signal, taskEditSettlementSignal: lifetime.redactionLifetimeSignal,
                    surface: 'ui', approvalContext, isOccurrenceCurrent: () => !stoppedProcess,
                    readCurrentTargetedDeclarations: async () => readCurrentDeclarations(),
                },
                // Same handoff as the host's nested contributed Action invoker.
                invokeContributedAction: async request => {
                    const invoked = await executeContributedAction({
                        runtimeRegistry: registry,
                        actionId: buildQualifiedPluginContributionKey(request.action),
                        input: request.input,
                        approvalContext: request.approvalContext,
                        admittedTargetedOperation: request.admittedTargetedOperation,
                        requestCurrentIntent,
                        context: {
                            surface: request.surface, caller: request.caller, signal: request.signal,
                            initiatingActionCaller: request.initiatingActionCaller, beforeHandlerInvocation: request.beforeHandlerInvocation,
                        },
                        actionsSettings: { v: 1, actions: {
                            [formatQualifiedPluginActionId(sourceAction)]: { approvalRequiredSurfaces: ['plugin'] },
                        } },
                    });
                    if (!invoked.matched) throw new Error('Source Create was not registered');
                    const projected = projectContributedActionExecuteResult(invoked.result);
                    return !invoked.result.ok && projected.status === 'failed' && invoked.result.actionHandlerInvocation
                        ? { ...projected, actionHandlerInvocation: invoked.result.actionHandlerInvocation } : projected;
                },
            });
            return Promise.resolve(copyTriageJobToTrackerV1({
                v: 1, destination: { source, sourceInstanceId, kindId: 'issue' }, jobTaskId: task.id,
                items: [task, part].map(({ id, title }) => ({ taskId: id, fields: { title } })),
                ...(expectedVersion === undefined ? {} : { confirmMissingTasks: [{ taskId: part.id, expectedVersion }] }),
            }, {
                plugin: triage, contribution, surface: 'ui', signal: lifetime.signal, invokedAtMs: 1,
                ...{ authority: 'present_user' as const, agentCaller: false },
                services: { ...createUnavailablePluginServices(), storage, targetedContributions, actions },
            })).finally(() => lifetime.complete());
        };
        const decide = async (decision: 'reject' | 'approve' | 'abort' | 'restart' | 'stop during Create', confirmed = false) => {
            waiting = Promise.withResolvers<string>();
            const copy = send(confirmed);
            const artifactId = await Promise.race([
                waiting.promise,
                copy.then(value => { throw new Error(`Copy settled before the Ask: ${JSON.stringify(value)}`); }),
            ]);
            expect(artifacts.get(artifactId)).toMatchObject({ status: 'open', approvalInputCustody: 'live_only' });
            expect(writes).toHaveLength(0);
            if (decision === 'abort') {
                signal.abort();
                await copy.catch(() => undefined);
                expect(await tasks.execute('tasks.internal.read', { taskId: part.id })).toMatchObject({
                    status: 'applied', todo: { trackerCopyAttempt: { refused: true } },
                });
                signal = new AbortController();
                return;
            }
            if (decision === 'restart') {
                stoppedProcess = true;
                getSharedBlockingApprovalCoordinator().dispose();
                await copy.catch(() => undefined);
                expect(artifacts.get(artifactId)).toMatchObject({ status: 'open' });
                stoppedProcess = false;
                expect(await approvalExecutor().execute('approval.request.decide', {
                    artifactId, decision: 'approve',
                }, approvalContext)).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
                expect(artifacts.get(artifactId)).toMatchObject({
                    status: 'failed', execution: { effectAttempted: false, errorCode: 'approval_origin_unavailable' },
                });
                expect(writes).toHaveLength(0);
                return;
            }
            const approval = approvalExecutor().execute('approval.request.decide', {
                artifactId, decision: decision === 'stop during Create' ? 'approve' : decision,
            }, approvalContext);
            if (decision === 'stop during Create') {
                await Promise.race([
                    creating.promise,
                    copy.then(value => { throw new Error(`Copy settled before Create started: ${JSON.stringify(value)}`); }),
                ]);
                signal.abort();
                finishCreate.resolve();
            }
            expect(await approval).toMatchObject({ ok: true });
            return await copy;
        };

        const first = await decide(firstDecision).catch(error => {
            if (firstDecision === 'stop during Create' && signal.signal.aborted) return undefined;
            throw error;
        });
        if (firstDecision === 'stop during Create') {
            const saved = await tasks.execute('tasks.internal.read', { taskId: part.id });
            expect(saved).toMatchObject({ status: 'applied', todo: { about: { source, entryId: '1' } } });
            signal = new AbortController();
            expect(await send()).toMatchObject({ kind: 'copied', items: [{ taskId: task.id },
                { taskId: part.id, outcome: { kind: 'made', entryRef: { source, entryId: '1' } } }] });
            expect(artifacts.size).toBe(1);
            expect(writes).toHaveLength(1);
            return;
        }
        if (firstDecision === 'restart') {
            const before = await tasks.execute('tasks.internal.read', { taskId: part.id });
            if (before.status !== 'applied' || !('todo' in before) || !before.todo.trackerCopyAttempt) {
                throw new Error('Expected the unresolved Copy attempt');
            }
            const refusal = {
                taskId: part.id, expectedVersion: before.todo.version,
                trackerCopy: { kind: 'refused', id: before.todo.trackerCopyAttempt.id },
            };
            const agent = {
                ...approvalContext, surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'session', sessionId: 'agent-session' },
            } as const;
            expect(await tasks.executor.execute('tasks.internal.edit', refusal, agent))
                .toMatchObject({ ok: false, errorCode: 'permission_denied' });
            expect(await tasks.execute('tasks.internal.read', { taskId: part.id })).toEqual(before);
        }
        if (firstDecision === 'reject') {
            expect(first).toMatchObject({ kind: 'copied', items: [{ taskId: 'job-1', outcome: { kind: 'refused', reason: 'task_already_linked' } },
                { taskId: 'part-1', outcome: { kind: 'refused', reason: 'plugin_action_current_intent_rejected' } }] });
        }
        expect(writes).toHaveLength(0);
        const made = await decide('approve', firstDecision === 'restart');
        expect(made, JSON.stringify(made)).toMatchObject({ kind: 'copied', items: [{ taskId: 'job-1', outcome: { kind: 'refused', reason: 'task_already_linked' } },
            { taskId: 'part-1', outcome: { kind: 'made', entryRef: { source, entryId: '1' }, url: expect.stringMatching(/^https:/) } }] });
        expect(await send()).toMatchObject({ kind: 'copied', items: [{ taskId: 'job-1', outcome: { kind: 'refused', reason: 'task_already_linked' } },
            { taskId: 'part-1', outcome: { kind: 'made', entryRef: { source, entryId: '1' } } }] });
        expect(artifacts.size).toBe(2);
        expect(writes).toHaveLength(1);
    } finally {
        finishCreate.resolve();
        signal.abort();
        getSharedBlockingApprovalCoordinator().dispose();
        await provider.dispose();
        await tasks.kit.dispose();
    }
});
