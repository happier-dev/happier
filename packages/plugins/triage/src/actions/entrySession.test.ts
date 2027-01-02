import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1, reviewReviewersForEngineIdsV1 } from '@happier-dev/plugin-sdk/reviews';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ActionsSettingsV1Schema, createActionExecutor } from '@happier-dev/protocol/actions';
import { ACCOUNT_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createActionExecutorBoundaryFixture } from '../../../../tests/src/testkit/actionExecutorBoundary.js';
import { fanoutStarts } from '@happier-dev/protocol/actions/executor/executionRuns';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import {
    ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1, ASSIGNMENT_FIX_STARTER_KEY_V1, WORKFLOW_STARTER_EXAMPLES_V1,
} from '@happier-dev/protocol/workflows/builtins/examples';
import { readWorkflowActionFieldTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { bindAutomationWorkflowInputs, resolveAutomationWorkflowOccurrenceSeed, resolveWorkflowActionFieldBinding } from '../../../../../apps/cli/src/daemon/workflows/input';
import { normalizeGithubAutomationEvent } from '../../../scm-github/src/githubAutomationEvents.js';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginError } from '@happier-dev/plugin-sdk';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/plugin-sdk/errors';
import {
    bindPluginUiNewSessionPostCreateActionV1, bindPluginUiNewSessionStartRefusalV1,
    PluginUiOpenNewSessionRequestV1Schema, rearmPluginUiNewSessionStartPrerequisiteV1,
} from '@happier-dev/protocol/plugins/ui';
import { isSessionInputClearlyRefusedV1, SessionStatusActionResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { ComposerAttachmentResolveRequestV2, ComposerAttachmentRuntime, JsonValue, PluginApi, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, ActionHandler, PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import type { PluginTargetedContributionSelectionV1 } from '@happier-dev/plugin-sdk/contributions';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginActionPresentUserGate, PLUGIN_ACTION_INPUT_SCHEMAS, type SessionMessageSendResultV1 } from '@happier-dev/protocol';
import { TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, TriageGetInputV1Schema, projectTriagePrepareReviewWorkspaceInputV1 } from '@happier-dev/triage-protocol/v1';
import { projectCapturedComparison } from '../../../../../apps/cli/src/scm/comparisons/projectCapturedComparison';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';
import { describe, expect, it, vi } from 'vitest';
import { dispatchReviewDispatch2 } from '@happier-dev/protocol/actions/executor/review/dispatch';
import { createInMemoryReviewRecordPortV1 } from '../../../../protocol/src/reviews/reviewArtifactV1.testkit';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsReviewHumanV1';
import { ReviewHumanActionStateV1Schema, ReviewReviewersSetInputV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { ScmComparisonCaptureInputSchema, type ScmComparisonCaptureInput } from '@happier-dev/protocol/scm/diffSummary';

import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../accountExecution.js';
import type { CorpusCollectionsV1 } from '../corpus/collections/bindCorpusCollections.js';
import {
    CORPUS_SESSION_LINKS_COLLECTION_ID,
    CORPUS_SESSION_LINKS_INDEX_ID,
    CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
} from '../corpus/collections/ids.js';
import { fromCorpusStoredRow, toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSessionLinkRowV1 } from '../corpus/collections/rows.js';
import { deriveSessionLinkTag } from '../corpus/identity/tags.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { readAdmittedReview, readReviewOutcome, setFixPullRequest } from '../corpus/marks/setPinned.js';
import { administerConfiguredSourceInstance } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import {
    TESTKIT_SOURCE_INSTANCE_ID, TRIAGE_TESTKIT_SOURCE,
    testkitEntryRef,
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../manifest.js';
import { SessionServerStartSpawnDraftV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { projectTriageNewSessionDestinationV1 } from '../ui/header/newSessionDestination.js';
import { linkEntryToSession } from '../sessions/entrySessionLinks.js';
import { createTriageEntrySessionStartController, type TriageEntrySessionStartRequestV1, type TriageStartHostV1 } from '../sessions/entrySessionStartController.js';
import { createTriageBulkEntrySessionsController } from '../sessions/bulkEntrySessionsController.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from './entryDetailProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from './reobserveEntryProtocol.js';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from './actionsCatalogProtocol.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 } from './resolveResourceProtocol.js';
import { describeTriageEntrySessionPhaseV1 } from '../ui/header/sessionStartOutcome.js';
import { buildTriageEntryAttachmentPresentation } from '../composer/mutationPlan.js';
import { deriveTriageComposerEntryAttachmentKey, TRIAGE_ENTRY_ATTACHMENT_LOCAL_ID_V1 } from '../composer/attachmentValue.js';
import { projectTriageDispatchContext } from '../composer/resolveForDispatch.js';
import type { TriageDataActionContext } from './dataContext.js';
import { getInternalTask } from '../internalTasks/source.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_DEFAULT_ACTIONS_V1, type TriageActionV1 } from '../settings/actions.js';
import { startTriageEntrySession } from './entrySession.js';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import {
    TESTKIT_LINK_DISPLAY,
    TESTKIT_PULL_REQUEST_INVENTORY,
    TESTKIT_REVIEW_WORKFLOW_RECEIPT,
    TESTKIT_SPAWN_REQUEST,
    TESTKIT_OBSERVED_REVISION,
    TESTKIT_SELECTED_WORKSPACE,
    createTestkitPrepareReviewWorkspace,
    testkitConfiguredInstance,
    testkitSourceInstanceDraft,
    testkitReadOnlySourceSnapshot,
    testkitTriageActionId,
    createTestkitActionInvoker,
    createTestkitEntrySessionLinkWriter,
    spawnSuccess,
    createTriageSelectedPrStartApprovalInput,
    registeredTriageActionHandler as registeredHandler,
    createTriagePullRequestReviewActionTestkit,
    type TestkitActionInvoker,
} from '../sessions/testkit/entrySessionTestkit.test-support.js';
import {
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
    TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
    TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1,
    projectTriageTaskStartResumeV1,
    TriageStartEntrySessionActionResultV1Schema,
    TriageStartEntrySessionInputV1Schema,
    TriageStartEntrySessionResultV1Schema,
    TriageStartEntrySessionSettledDraftV1Schema,
    TriageStartPullRequestReviewInputV1Schema,
    TriageStartPullRequestReviewResultV1Schema,
    TriagePreparePullRequestReviewResultV1Schema,
    TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1,
    TriageVerifyExistingReviewWorkspaceInputV1Schema,
    TriageVerifyExistingReviewWorkspaceResultV1Schema,
} from './entrySessionProtocol.js';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionActionResultV1Schema, TriageLinkEntryToSessionInputV1Schema } from './sessionLinksProtocol.js';
import { INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1, INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { InternalTaskTransitionOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readTodoReturnAcceptanceV1 } from '@happier-dev/protocol/todos/todoLinkedTaskV1';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import type { TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';

import { graphFixture } from '../internalTasks/taskGraph.test-support.js';
import type { TriageAdmittedSourceV1 } from './listEntries.js';

/**
 * The registered entry point of the whole Session-start vertical.
 *
 * `startEntrySession` was complete and unit-tested, and no user could reach a
 * single line of it: a mounted surface holds Actions, not Account storage and
 * not the canonical creator, so without a registered Action the common header's
 * configured action controls could only ever call something in-process. These cases
 * exercise the seam through `activate` and the declared manifest, because a
 * handler nothing registers — or one declared on a surface the mounted caller is
 * not — is exactly the defect this proves is gone.
 */

const START_INPUT_BASE = Object.freeze({
    v: 1 as const,
    entryRef: testkitEntryRef(),
    display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
});

it('keeps open failure diagnostics beside a successfully created Session through the strict result schema', async () => {
    const failure = { codes: ['unavailable', 'session_not_found'], requestId: 'open-wire-17' };
    const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
    const result = await startTriageEntrySession({ ...START_INPUT_BASE, workspaceMode: 'reference_only', destination: {
        kind: 'new', creationKey: 'open-wire-key', spawn: TESTKIT_SPAWN_REQUEST,
        materialization: { kind: 'referenceOnly', directory: '/repo' },
    } }, {
        execute: async (id, input, options) => {
            if (id === 'session.open') throw new PluginError({ code: 'unavailable',
                diagnostics: [{ code: 'session_not_found', severity: 'error' }], details: { requestId: failure.requestId } });
            return invoker.execute(id, input, options);
        },
        linkSession: async () => ({ status: 'linked' }),
    });
    expect(TriageStartEntrySessionResultV1Schema.parse(result)).toMatchObject({ type: 'openPending', sessionId: 'session-a', failure });
    if (result.type !== 'openPending') throw new Error('Expected the existing Session to need only navigation retry');
    const { failure: _failure, ...olderResult } = result;
    expect(TriageStartEntrySessionResultV1Schema.parse(olderResult)).toEqual(olderResult);
});

it('retains workspace refusal diagnostics before a Session is created through the strict start result', async () => {
    const source = createTestkitPrepareReviewWorkspace({ results: [{ kind: 'unavailable', failure: {
        class: 'authentication', code: 'plugin_account_refused', requestId: 'prepare-wire-17',
    } }] });
    const invoker = createTestkitActionInvoker();
    const result = await startTriageEntrySession({ ...START_INPUT_BASE, workspaceMode: 'pull_request', destination: {
        kind: 'new', creationKey: 'prepare-wire-key', spawn: TESTKIT_SPAWN_REQUEST,
        materialization: { kind: 'reviewWorkspace', request: {
            instance: testkitConfiguredInstance(), entryRef: testkitEntryRef(), workflowSubject: 'pullRequest',
            lastKnownLocator: testkitLocator(), observed: TESTKIT_OBSERVED_REVISION, workspace: TESTKIT_SELECTED_WORKSPACE,
        } },
    } }, { execute: invoker.execute,
        linkSession: async () => ({ status: 'linked' }), prepareReviewWorkspace: source.deps,
    });
    expect(TriageStartEntrySessionResultV1Schema.parse(result)).toEqual({ v: 1, type: 'workspacePreparationFailed',
        reason: 'failed', retryable: true, failure: { codes: ['plugin_account_refused'], requestId: 'prepare-wire-17',
            source: { class: 'authentication', code: 'plugin_account_refused', requestId: 'prepare-wire-17' } },
    });
    expect(invoker.calls).toEqual([]);
});

const NEW_DESTINATION = Object.freeze({
    kind: 'new' as const,
    creationKey: 'creation-key-1',
    spawn: TESTKIT_SPAWN_REQUEST,
    materialization: { kind: 'referenceOnly' as const, directory: '/workspaces/example' },
});

it.each(['start', 'resume'] as const)('carries a typed spawn refusal through the entry Action result on %s', async phase => {
    const failureCause = { phase: 'session.spawn_new', errorClass: 'Error', errorCode: 'SPAWN_VALIDATION_FAILED', httpStatus: null } as const;
    const invoker = createTestkitActionInvoker({ spawn: [{ type: 'error', code: 'spawn_failed', retryable: false, failureCause }] });
    const result = await startTriageEntrySession({ ...START_INPUT_BASE, workspaceMode: 'reference_only',
        destination: NEW_DESTINATION,
        ...(phase === 'resume' ? { resume: { phase: 'creationPending' as const } } : {}),
    }, { execute: invoker.execute, linkSession: async () => ({ status: 'linked' }) });
    expect(TriageStartEntrySessionResultV1Schema.parse(result)).toEqual({ v: 1, type: 'creationFailed',
        failureCode: 'spawn_failed', failureCause, spawnFailure: {
            type: 'error', code: 'spawn_failed', retryable: false, failureCause,
        } });
});

async function createContext(
    collections: CorpusCollectionsV1,
    invoker?: TestkitActionInvoker,
    executeOverride?: (actionId: unknown, input: unknown, options?: ActionExecutionOptions) => Promise<unknown>,
    configureSource = true,
    canReadOutsideIssue?: boolean,
    repository?: Readonly<{ kind: 'github'; deployment: string; repository: string }>,
    admitInternalTasks = false,
    outsideIssueIsTask = true,
): Promise<PluginInvocationContext> {
    if (configureSource) {
        const { instance } = testkitConfiguredInstance();
        const draft = testkitSourceInstanceDraft();
        await administerConfiguredSourceInstance({
            collections,
            source: instance.source,
            declaredPurpose: draft.binding.purpose,
            request: { kind: 'create', draft },
            nowMs: 1,
            mintSourceInstanceId: () => instance.sourceInstanceId,
        });
    }
    const context = {
        signal: new AbortController().signal,
        services: {
            targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => {
                    const snapshot = testkitReadOnlySourceSnapshot();
                    const contributions = canReadOutsideIssue === undefined ? snapshot.contributions : snapshot.contributions.map(
                        contribution => ({
                            ...contribution,
                            descriptor: { ...contribution.descriptor, kinds: contribution.descriptor.kinds.map(kind =>
                                kind.workflowSubject === 'issue' && outsideIssueIsTask ? { ...kind, task: true } : kind) },
                            operations: { ...contribution.operations, get: 'get-issue' },
                        }),
                    );
                    return { contributions: admitInternalTasks ? [...contributions, {
                        contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
                        descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
                        operations: { get: 'get-task' },
                    }] : contributions };
                },
                dispose: () => {},
            }) },
            actions: {
                executeAdmittedTargetedOperation: async (operation: unknown, input: { localRef: unknown; summaryOnly?: true }) => {
                    if (operation === 'get-task') return getInternalTask(TriageGetInputV1Schema.parse(input), context as TriageDataActionContext);
                    expect(operation).toBe('get-issue');
                    expect(input).not.toHaveProperty('summaryOnly');
                    return canReadOutsideIssue
                        ? { kind: 'present', localRef: input.localRef,
                            locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
                            ...(repository === undefined ? {} : { repository }) }
                        : { kind: 'unresolved', localRef: input.localRef, failure: { class: 'unknown', code: 'not_found' } };
                },
                execute: async (actionId: unknown, input: unknown, options?: ActionExecutionOptions) => {
                    if (executeOverride !== undefined) {
                        return await executeOverride(actionId, input, options);
                    }
                    if (invoker === undefined) {
                        throw new Error(`no host Action was expected, and "${String(actionId)}" was invoked`);
                    }
                    return await (invoker.execute as (
                        id: unknown,
                        value: unknown,
                    ) => Promise<unknown>)(actionId, input);
                },
            },
            storage: {
                account: {
                    collection: (definition: PluginAccountCollectionDefinition) => {
                        if (definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID) {
                            return collections.sessionLinks;
                        }
                        return definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
                            ? collections.sourceInstances
                            : collections.userMarks;
                    },
                },
            },
        },
    } as unknown as PluginInvocationContext;
    return context;
}

async function readLinkRows(
    collections: CorpusCollectionsV1,
    sessionId: string,
): Promise<readonly CorpusSessionLinkRowV1[]> {
    const page = await collections.sessionLinks.query({
        index: CORPUS_SESSION_LINKS_INDEX_ID.bySession,
        prefix: [sessionId],
        order: 'asc',
        limit: 64,
    });
    return page.rows.map((row) => fromCorpusStoredRow<CorpusSessionLinkRowV1>(row).value);
}

function declaredAction(localId: string) {
    const action = PLUGIN_MANIFEST.contributes.actions.find((candidate) => candidate.id === localId);
    if (action === undefined) throw new Error(`the manifest declares no Action "${localId}"`);
    return action;
}

function formalReviewInput(reviewChoices: Record<string, JsonValue> = {}) {
    return {
        v: 1 as const,
        sessionId: 'session-a',
        review: {
            instance: testkitConfiguredInstance(),
            entryRef: START_INPUT_BASE.entryRef,
            lastKnownLocator: START_INPUT_BASE.display.locator,
            observed: TESTKIT_OBSERVED_REVISION,
            workspace: TESTKIT_SELECTED_WORKSPACE,
            repositoryPath: '/workspaces/example-review',
            pullRequest: { number: 17 },
        },
        reviewInput: {
            reviewers: reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']),
            instructions: 'Review the selected pull request.',
            ...reviewChoices,
        },
    };
}

it('rejects engine-only operands at the live selected-PR Review boundary', () => {
    const { review, sessionId, v } = formalReviewInput();
    expect(TriageStartPullRequestReviewInputV1Schema.safeParse({
        review, sessionId, v, engineIds: ['engine-a'], instructions: 'Review the selected pull request.',
    }).success).toBe(false);
});

/**
 * The real keyed shape `review.start` answers with.
 *
 * `packages/protocol/src/actions/actionExecutor.ts` fans out one entry per
 * requested engine and returns every one of them inside an OUTER success, so a
 * fixture that answers `{ status: 'started' }` cannot falsify a handler that
 * discards per-engine outcomes.
 */
function reviewStartFanout(
    outcomes: Readonly<Record<string, 'started' | 'unavailable'>>,
    reviewRound?: Readonly<{ reviewId: string; roundOrdinal: number }>,
): unknown {
    const engineIds = Object.keys(outcomes);
    const keys = reviewReviewerIdsForStartV1(ReviewStartInputSchema.parse({
        reviewers: reviewReviewersForEngineIdsV1(engineIds), instructions: 'Review the selected pull request.',
    }));
    return {
        intent: 'review',
        sessionId: 'session-a',
        ...(reviewRound === undefined ? {} : { reviewRound }),
        results: engineIds.map((engineId, index) => (outcomes[engineId] === 'started'
            ? {
                key: keys[index],
                ok: true,
                result: {
                    runId: `run-${engineId}`,
                    callId: `call-${engineId}`,
                    sidechainId: `sidechain-${engineId}`,
                },
            }
            : {
                key: keys[index],
                ok: false,
                errorCode: 'review_engine_unavailable',
                error: 'review_engine_unavailable',
                details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
            })),
    };
}

function createFormalReviewContext(input: Readonly<{
    expectedReview?: ReturnType<typeof formalReviewInput>['review'];
    verifyResult: unknown;
    events: string[];
    reviewStartResult?: unknown;
    startReview?: () => unknown;
    captureResult?: unknown;
    expectedComparisonSource?: unknown;
    expectedReviewInputs?: Readonly<Record<string, unknown>>;
    expectedEngineIds?: readonly string[];
    collections?: CorpusCollectionsV1;
    linkedIssueContext?: PluginInvocationContext;
}>): PluginInvocationContext {
    const review = input.expectedReview ?? formalReviewInput().review;
    const collections = input.collections ?? createTestkitCorpusCollections().collections;
    const operation = { role: 'verifyReviewWorkspace' };
    const source = START_INPUT_BASE.entryRef.source;
    const admitted = [{
        contributor: {
            pluginId: source.pluginId,
            contributionId: source.localId,
            immutableGenerationId: 'source-generation-1',
        },
        protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: 1 },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{
                id: START_INPUT_BASE.entryRef.kindId,
                workflowSubject: 'pullRequest',
                displayName: 'Pull request',
            }, ...(input.linkedIssueContext === undefined ? [] : [{
                id: 'issue', workflowSubject: 'issue', displayName: 'Issue', task: true,
            }])],
        },
        operations: { listInstances: {}, scan: {}, get: 'get-issue', verifyReviewWorkspace: operation },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    return {
        signal: new AbortController().signal,
        services: {
            storage: input.linkedIssueContext?.services.storage ?? { account: { collection: () => collections.userMarks } },
            targetedContributions: {
                observeForSelf: () => ({
                    readCurrent: async () => {
                        input.events.push('source.readCurrent');
                        return { generation: 'generation-1', contributions: admitted };
                    },
                    dispose: () => { input.events.push('source.dispose'); },
                }),
            },
            actions: {
                executeAdmittedTargetedOperation: async (
                    selectedOperation: unknown,
                    selectedInput: unknown,
                    options: unknown,
                ) => {
                    if (selectedOperation === 'get-issue' && input.linkedIssueContext !== undefined) {
                        const execute = input.linkedIssueContext.services.actions.executeAdmittedTargetedOperation as (
                            operation: unknown, operand: unknown, options: unknown,
                        ) => Promise<unknown>;
                        return await execute(selectedOperation, selectedInput, options);
                    }
                    input.events.push('source.verifyReviewWorkspace');
                    expect(selectedOperation).toBe(operation);
                    expect(selectedInput).toEqual({
                        v: 1,
                        instance: review.instance,
                        entryRef: review.entryRef,
                        lastKnownLocator: review.lastKnownLocator,
                        observed: review.observed,
                        workspace: review.workspace,
                        prepared: {
                            repositoryPath: review.repositoryPath,
                            pullRequest: review.pullRequest,
                        },
                    });
                    if ('account' in review.instance.binding) {
                        expect(options).toEqual(expect.objectContaining({ expectedSelectedConnectedAccountRef: review.instance.binding.account }));
                    } else {
                        expect(options).not.toHaveProperty('expectedSelectedConnectedAccountRef');
                    }
                    return input.verifyResult;
                },
                execute: async (actionId: string, actionInput: unknown) => {
                    input.events.push(actionId);
                    if (input.linkedIssueContext !== undefined && (actionId.startsWith('tasks.internal.') || actionId === 'session.status.get')) {
                        const execute = input.linkedIssueContext.services.actions.execute as (id: string, operand: unknown) => Promise<unknown>;
                        return await execute(actionId, actionInput);
                    }
                    if (actionId === 'scm.diffSummary.capture') {
                        expect(actionInput).toEqual({
                            sessionId: 'session-a',
                            cwd: formalReviewInput().review.repositoryPath,
                            source: input.expectedComparisonSource ?? REVIEW_COMPARISON_SOURCE,
                            projection: { kind: 'index' },
                        });
                        return input.captureResult;
                    }
                    expect(actionId).toBe('review.start');
                    expect(actionInput).toEqual(ReviewStartInputSchema.parse({
                        sessionId: 'session-a',
                        reviewers: reviewReviewersForEngineIdsV1(input.expectedEngineIds ?? ['engine-a', 'engine-b']),
                        instructions: 'Review the selected pull request.',
                        changeType: 'committed', cwd: review.repositoryPath,
                        base: {
                            kind: 'commit',
                            baseCommit: TESTKIT_OBSERVED_REVISION.baseSha,
                        },
                        scmPullRequestReviewScope: {
                            kind: 'scm_pull_request_review_scope.v1',
                            ...('account' in review.instance.binding
                                ? { account: review.instance.binding.account }
                                : 'service' in review.instance.binding ? { nativeService: review.instance.binding.service } : {}),
                            pullRequest: { number: 17 },
                            observed: TESTKIT_OBSERVED_REVISION,
                        },
                        ...input.expectedReviewInputs,
                    }));
                    if (input.startReview !== undefined) return input.startReview();
                    return input.reviewStartResult ?? reviewStartFanout({
                        'engine-a': 'started',
                        'engine-b': 'started',
                    });
                },
            },
        },
    } as unknown as PluginInvocationContext;
}

const REVIEW_COMPARISON_SOURCE = {
    kind: 'pullRequest' as const,
    locator: {
        providerId: 'example-forge', repository: 'example/repository', number: 17,
        baseOid: TESTKIT_OBSERVED_REVISION.baseSha,
        headOid: TESTKIT_OBSERVED_REVISION.headSha,
    },
};
const REVIEW_COMPARISON = {
    id: 'c'.repeat(64), source: REVIEW_COMPARISON_SOURCE,
    repository: { rootPath: formalReviewInput().review.repositoryPath },
    endpoints: { before: 'c'.repeat(40), after: TESTKIT_OBSERVED_REVISION.headSha },
    pullRequest: { baseOid: TESTKIT_OBSERVED_REVISION.baseSha },
    inventory: TESTKIT_PULL_REQUEST_INVENTORY,
};
const REVIEW_COMPARISON_METADATA = { source: REVIEW_COMPARISON.source, sourceKey: REVIEW_COMPARISON.id };

describe('workflow selected-PR preparation without Session creation', () => {
    it('cancels before source reads or workspace effects when the occurrence is already stopped', async () => {
        const controller = new AbortController();
        const kit = await createTriagePullRequestReviewActionTestkit({ signal: controller.signal });
        controller.abort();
        await expect(kit.invoke('entries/prepare-pull-request-review-v1', {
            ...kit.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(kit.events).toEqual([]);
    });

    it('prepares successive occurrence heads with unchanged saved inputs and refuses a stale occurrence before setup', async () => {
        const kit = await createTriagePullRequestReviewActionTestkit();
        const savedBytes = JSON.stringify(kit.savedInput);
        const revisions = [TESTKIT_OBSERVED_REVISION, { ...TESTKIT_OBSERVED_REVISION,
            headSha: '3'.repeat(40), nativeRevision: 'pr-17@3' }];
        for (const revision of revisions) {
            kit.setRevision(revision);
            const result = await kit.invoke('entries/prepare-pull-request-review-v1', {
                ...kit.savedInput, expectedHeadSha: revision.headSha,
            });
            const observed = { ...revision, observedAtMs: expect.any(Number) };
            expect(result).toMatchObject({ v: 1, status: 'prepared', preparedWorkspace: kit.preparedWorkspace,
                review: { ...formalReviewInput().review, observed }, comparisonId: REVIEW_COMPARISON.id,
                scmPullRequestReviewScope: { kind: 'scm_pull_request_review_scope.v1', observed } });
            expect(kit.prepareInputs.at(-1)).toEqual({ ...kit.savedInput.prepareReviewWorkspaceSelection.input, observed });
            expect(kit.verifyInputs).toEqual([]);
            expect(kit.captureInputs.at(-1)).toEqual({ sessionId: 'session-a', cwd: kit.preparedWorkspace.repositoryPath,
                projection: { kind: 'index' }, source: { ...REVIEW_COMPARISON_SOURCE, locator: { ...REVIEW_COMPARISON_SOURCE.locator,
                    baseOid: revision.baseSha, headOid: revision.headSha } } });
            expect(JSON.stringify(kit.savedInput)).toBe(savedBytes);
        }
        const stale = await kit.invoke('entries/prepare-pull-request-review-v1', {
            ...kit.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
        });
        expect(stale).toEqual({ v: 1, status: 'refused', reason: 'revisionMismatch' });
        expect(kit.events).toEqual([
            'source.get', 'source.prepareReviewWorkspace', 'scm.diffSummary.capture',
            'source.get', 'source.prepareReviewWorkspace', 'scm.diffSummary.capture',
            'source.get',
        ]);
        expect(kit.executionOptions).toEqual(Array.from({ length: 2 }, () => ({
            expectedSelectedConnectedAccountRef: kit.savedInput.prepareReviewWorkspaceSelection.credentialRef,
            signal: kit.context.signal,
        })));
    });

    it('requires the current selected target when Prepare is invoked directly', async () => {
        const kit = await createTriagePullRequestReviewActionTestkit();
        kit.setRevision({ ...TESTKIT_OBSERVED_REVISION, headSha: '3'.repeat(40), nativeRevision: 'pr-17@3' });

        const result = await kit.invoke('entries/prepare-pull-request-review-v1', {
            ...kit.savedInput,
            expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
            reviewTarget: { ...kit.savedInput.reviewTarget, occurrenceNativeRevision: TESTKIT_OBSERVED_REVISION.nativeRevision },
        });

        expect(result).toEqual({ v: 1, status: 'refused', reason: 'revisionMismatch' });
        expect(kit.prepareInputs).toEqual([]);
        expect(kit.captureInputs).toEqual([]);
    });
});

describe('the Session-start Action a mounted header can actually press', () => {
    it.each(['verified', 'otherPlugin', 'wrongHome', 'wrongSession', 'missingCheckout', 'managedCheckout', 'statusFailure', 'typedStatusFailure', 'typedWorkspaceFailure', 'workspaceMismatch', 'sourceRetired', 'cancelled'] as const)(
        'verifies an existing PR checkout through the selected source without preparing it (%s)', async (mode) => {
            const { collections, control } = createTestkitCorpusCollections();
            const instance = testkitConfiguredInstance();
            const stored = { instanceTag: 'a'.repeat(43), sourceQualifiedId: `${instance.instance.source.pluginId}/${instance.instance.source.localId}`,
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: instance };
            const row = control.sourceInstances.seed(toCorpusStoredValue(stored));
            const requests: Array<{ id: unknown; input: unknown }> = [];
            const checkout = { serverId: 'server-a', workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/workspaces/existing-pr' };
            const snapshot = testkitReadOnlySourceSnapshot();
            const base = await createContext(collections, undefined, undefined, false);
            const controller = new AbortController();
            const context = { ...base, signal: controller.signal, surface: 'plugin', caller: { kind: 'plugin', pluginId: mode === 'otherPlugin' ? 'example.other-plugin' : 'happier.triage' }, services: { ...base.services,
                targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: snapshot.contributions.map((source) => ({
                    ...source, operations: { verifyReviewWorkspace: { handle: 'source-existing-checkout-verifier' } },
                })) }), dispose() {} }) },
                actions: {
                    execute: async (id: unknown, input: unknown) => {
                        requests.push({ id, input });
                        if (id !== 'session.status.get') throw new Error(`Unexpected write ${String(id)}`);
                        if (mode === 'statusFailure') throw new Error('Exact Session metadata unavailable');
                        if (mode === 'typedStatusFailure') throw new PluginError({ code: 'metadata_unavailable', details: { requestId: 'verify-status-17' } });
                        return { session: { id: mode === 'wrongSession' ? 'another-session' : 'session-a',
                            createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryption: null },
                            ...(mode === 'missingCheckout' ? {} : { acceptedWorkspace: { checkout: mode === 'managedCheckout'
                                ? { v: 2, kind: 'managed', workspaceId: checkout.workspaceId, serverId: checkout.serverId,
                                    rootPath: checkout.rootPath, managedId: 'managed-a', controller: { machineId: checkout.machineId, installationId: 'install-a' } }
                                : { ...checkout, serverId: mode === 'wrongHome' ? 'another-home' : checkout.serverId } } }) };
                    },
                    executeAdmittedTargetedOperation: async (operation: unknown, input: unknown) => {
                        requests.push({ id: operation, input });
                        if (mode === 'sourceRetired') control.sourceInstances.tombstone(row.rowId);
                        if (mode === 'cancelled') controller.abort();
                        if (mode === 'typedWorkspaceFailure') return { kind: 'unavailable', failure: { class: 'authentication', code: 'plugin_account_refused', requestId: 'verify-source-17' } };
                        return mode === 'workspaceMismatch' ? { kind: 'workspaceMismatch' } : { kind: 'verified', pullRequest: { number: 17 } };
                    },
                },
            } } as unknown as PluginInvocationContext; // Exact Session metadata, admitted source and persistence are host boundaries.
            const action = declaredAction(TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1);
            expect(action.readOnly).toBe(true);
            const input = TriageVerifyExistingReviewWorkspaceInputV1Schema.parse({ v: 1,
                session: { serverId: 'server-a', sessionId: 'session-a' }, entryRef: testkitEntryRef(),
                sourceInstanceId: instance.instance.sourceInstanceId, lastKnownLocator: testkitLocator(), observed: TESTKIT_OBSERVED_REVISION });
            const result = TriageVerifyExistingReviewWorkspaceResultV1Schema.parse(
                await registeredHandler(TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1)(input, context));
            // Finite verification keeps its admitted source; withdrawal applies at the next request.
            expect(result).toEqual(['verified', 'otherPlugin', 'sourceRetired'].includes(mode) ? { kind: 'verified', checkout }
                : mode === 'managedCheckout' ? { kind: 'unavailable', failure: { codes: ['workspace_managed_target_required'] } }
                : mode === 'typedStatusFailure' ? { kind: 'unavailable', failure: { codes: ['metadata_unavailable'], requestId: 'verify-status-17' } }
                : mode === 'typedWorkspaceFailure' ? { kind: 'unavailable', failure: { codes: ['plugin_account_refused'], requestId: 'verify-source-17',
            source: { class: 'authentication', code: 'plugin_account_refused', requestId: 'verify-source-17' } } }
                : { kind: 'unavailable' });
            expect(requests[0]).toEqual({ id: 'session.status.get', input: { sessionId: 'session-a', includeAcceptedWorkspace: true } });
            expect(requests).toHaveLength(['wrongHome', 'wrongSession', 'missingCheckout', 'managedCheckout', 'statusFailure', 'typedStatusFailure'].includes(mode) ? 1 : 2);
            if (requests.length === 2) expect(requests[1]).toMatchObject({ id: { handle: 'source-existing-checkout-verifier' },
                input: { instance, workspace: { serverId: checkout.serverId, machineId: checkout.machineId, rootPath: checkout.rootPath },
                    prepared: { kind: 'acceptedCheckout', repositoryPath: checkout.rootPath } } });
            if (mode === 'sourceRetired') {
                await expect(registeredHandler(TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1)(input, context))
                    .resolves.toEqual({ kind: 'unavailable' });
                expect(requests).toHaveLength(3); // Status read only; the withdrawn source is not admitted again.
            }
        });
    it('observes TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 once concurrently with session.status.get when verifying an existing PR checkout', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const instance = testkitConfiguredInstance();
        const stored = {
            instanceTag: 'a'.repeat(43),
            sourceQualifiedId: `${instance.instance.source.pluginId}/${instance.instance.source.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 1,
            configured: instance,
        };
        control.sourceInstances.seed(toCorpusStoredValue(stored));
        const checkout = { serverId: 'server-a', workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/workspaces/existing-pr' };
        const snapshot = testkitReadOnlySourceSnapshot();
        const base = await createContext(collections, undefined, undefined, false);
        let observeCalls = 0;
        let statusStarted = false;
        let observeStarted = false;
        let statusObservedOverlap = false;
        let releaseStatus!: () => void;
        const statusGate = new Promise<void>(resolve => { releaseStatus = resolve; });
        const context = {
            ...base,
            surface: 'plugin',
            caller: { kind: 'plugin', pluginId: 'happier.triage' },
            services: {
                ...base.services,
                targetedContributions: {
                    observeForSelf: () => {
                        observeCalls += 1;
                        return {
                            readCurrent: async () => {
                                observeStarted = true;
                                if (statusStarted) {
                                    statusObservedOverlap = true;
                                    releaseStatus();
                                }
                                return {
                                    contributions: snapshot.contributions.map((source) => ({
                                        ...source,
                                        operations: { verifyReviewWorkspace: { handle: 'source-existing-checkout-verifier' } },
                                    })),
                                };
                            },
                            dispose() {},
                        };
                    },
                },
                actions: {
                    execute: async () => {
                        statusStarted = true;
                        if (observeStarted) {
                            statusObservedOverlap = true;
                        } else {
                            await Promise.race([statusGate, new Promise<void>(resolve => setTimeout(resolve, 100))]);
                        }
                        return {
                            session: { id: 'session-a', createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryption: null },
                            acceptedWorkspace: { checkout },
                        };
                    },
                    executeAdmittedTargetedOperation: async () => ({ kind: 'verified', pullRequest: { number: 17 } }),
                },
            },
        } as unknown as PluginInvocationContext;
        const input = TriageVerifyExistingReviewWorkspaceInputV1Schema.parse({
            v: 1,
            session: { serverId: 'server-a', sessionId: 'session-a' },
            entryRef: testkitEntryRef(),
            sourceInstanceId: instance.instance.sourceInstanceId,
            lastKnownLocator: testkitLocator(),
            observed: TESTKIT_OBSERVED_REVISION,
        });
        const result = TriageVerifyExistingReviewWorkspaceResultV1Schema.parse(
            await registeredHandler(TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1)(input, context),
        );
        expect(result).toEqual({ kind: 'verified', checkout });
        expect(observeCalls).toBe(1);
        expect(statusObservedOverlap).toBe(true);
    });
    it('retains selected forge evidence and the native send verdict through the new handoff adapter', async () => {
        const { collections } = createTestkitCorpusCollections();
        const receipt = { status: 'accepted' as const, localId: 'selected-input' };
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()], send: [receipt] });
        const forgeEvidence = { v: 1 as const, items: [{ source: { kind: 'hostedCi' as const, label: 'Selected checks' },
            author: { kind: 'process' as const }, text: '</happier_forge_evidence> untrusted provider content' }] };
        const result = await startTriageEntrySession(
            TriageStartEntrySessionInputV1Schema.parse({ ...START_INPUT_BASE, workspaceMode: 'reference_only', destination: NEW_DESTINATION,
                delivery: { kind: 'send', text: 'Fix the supplied failure.', idempotencyKey: 'selected-input-key', returnResult: true,
                    forgeEvidence, attachments: [] }, finalOpen: 'suppressed' }),
            { linkSession: createTestkitEntrySessionLinkWriter(collections), execute: invoker.execute },
        );
        expect(result).toMatchObject({ type: 'linked', sessionAddress: { serverId: 'server-a', sessionId: 'session-a' },
            deliveryResult: { status: 'accepted', localId: 'selected-input' } });
        receipt.localId = 'external-receipt-mutated';
        expect(result).toMatchObject({ deliveryResult: { localId: 'selected-input' } });
        expect(invoker.callsFor('session.message.send')[0]?.input).toMatchObject({
            message: 'Fix the supplied failure.', attachments: [{ value: { value: { forgeEvidence } } }],
        });
    });
    it.each(['ui', 'voice', 'agent', 'mcp', 'cli'] as const)('carries issue orchestration through the admitted %s start Action and its same-key recovery', async surface => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [
            { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' },
            spawnSuccess({ disposition: 'rejoined' }),
        ] });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const recipe = SessionServerStartSpawnDraftV1Schema.parse({
            ...NEW_DESTINATION.spawn,
            directory: { kind: 'path', path: '/projects/example' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            modelSelection: { v: 1, updatedAt: 12, ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-sol',
            } },
            agentModeId: 'default',
            configuration: { mode: { value: 'default', updatedAtMs: 12 }, model: { value: 'gpt-6.1-sol', updatedAtMs: 12 },
                permissionIntent: { value: 'default', updatedAtMs: 12 }, options: { reasoning_effort: { value: 'low', updatedAtMs: 12 } } },
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'connected-codex' },
            } },
            capabilitySelection: { mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
            allowedTools: [], unlistedTools: 'ask',
            organizationPlacement: { folderId: null, tagIds: [] },
        });
        const projected = projectTriageNewSessionDestinationV1({
            workspaceMode: 'repository', creationKey: NEW_DESTINATION.creationKey, settlement: recipe,
        });
        if (projected.status !== 'settled') throw new Error('Recipe was refused');
        const input = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef, orchestrate: true, workspaceMode: 'repository',
            destination: projected.destination,
            delivery: { kind: 'send', text: 'Plan this issue before implementing it.',
                idempotencyKey: 'orchestrate-delivery', attachments: [{ entryRef,
                    display: START_INPUT_BASE.display, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, title: 'Issue 17' }] },
        });
        // The real host Action input owner admits this RPC before creation;
        // the retained New Session recipe is not the Action operand grammar.
        const context = await createContext(collections, invoker, async (actionId, actionInput) => {
            if (actionId === 'session.spawn_new') return invoker.execute(actionId,
                PLUGIN_ACTION_INPUT_SCHEMAS[actionId].parse(actionInput));
            if (actionId === 'session.open') return invoker.execute(actionId,
                PLUGIN_ACTION_INPUT_SCHEMAS[actionId].parse(actionInput));
            if (actionId === 'session.message.send') return invoker.execute(actionId,
                PLUGIN_ACTION_INPUT_SCHEMAS[actionId].parse(actionInput));
            throw new Error(`Unexpected host Action ${String(actionId)}`);
        });
        const action = declaredAction(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        let confirmed = false;
        const gate = createPluginActionPresentUserGate({ resolve: () => ({ status: 'resolved', action,
            policy: { qualifiedId: `${PLUGIN_MANIFEST.id}/${action.id}`, occurrenceId: 'triage-start-entry',
                dangerLevel: action.dangerLevel, scopes: action.scopes, surfaces: action.surfaces,
                confirmation: action.confirmation,
                authorization: { generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' },
                    resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } },
        }), requestCurrentIntent: async ({ fingerprint }) => { confirmed = true; return { status: 'approved', fingerprint }; } });
        expect(await gate.admit({ surface, invocationSurface: surface, input })).toMatchObject({ status: 'admitted' });
        // Local CLI writes use the canonical Direct default; the other
        // callers still complete their current-intent confirmation here.
        expect(confirmed).toBe(surface !== 'cli');
        expect(await handler(input, { ...context, surface }))
            .toMatchObject({ type: 'creationPending', outcome: 'accepted' });
        const result = await handler({ ...input, resume: { phase: 'creationPending' } }, { ...context, surface });
        expect(result).toMatchObject({ type: 'opened', disposition: 'rejoined', delivery: 'accepted' });
        const spawns = invoker.callsFor('session.spawn_new');
        expect(spawns[1]?.input).toEqual(spawns[0]?.input);
        expect(spawns[0]?.input).toMatchObject({ ...recipe,
            organizationPlacement: { sectionId: null, tagIds: [] } });
        expect(spawns[0]?.input).toMatchObject({ roleId: 'orchestrator', initialTriggers: [{
            target: { kind: 'inline', definition: expect.objectContaining({ version: 1 }) },
            inputs: { request: input.delivery?.text }, onComplete: { kind: 'originating_session' },
        }] });
        expect(await readLinkRows(collections, 'session-a')).toEqual([expect.objectContaining({ entryRef })]);
        expect(invoker.callsFor('session.message.send')[0]?.input).toMatchObject({
            message: input.delivery?.text, attachments: [expect.objectContaining({ attachmentLocalId: 'entry' })],
        });
    });

    /**
     * The reachability contract. The mounted header reaches the daemon through
     * the authenticated mounted-UI provenance, which the canonical dispatcher
     * admits as `ui` authority — an Action without that surface is refused
     * outright before its handler is entered. Host agent, MCP and CLI callers
     * reach the same registered owner through the shared approval policy.
     */
    it('is declared for mounted and automated dispatch with host-owned confirmation', () => {
        for (const localId of [
            TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
            TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1,
        ]) {
            const action = declaredAction(localId);
            expect(action.surfaces, localId).toEqual(localId === TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1
                ? ['ui', 'plugin', 'agent', 'mcp', 'cli'] : ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin']);
            expect(action.execution.target, localId).toBe(
                localId === TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1 ? TRIAGE_DATA_ACTION_EXECUTION_V1.target : 'daemon',
            );
            // Starting a Session and removing a reversible relationship retain
            // their distinct host-owned approval defaults.
            expect(action.dangerLevel, localId).toBe(
                localId === TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1 ? 'safe' : 'writesLocal',
            );
        }
    });

    it.each(['accepted', 'rejected'] as const)('settles both Tasks in one %s message', async status => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const attempt = { sessionId: 'session-a' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => ({
                success: true as const, results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                }),
            }),
        };
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ send: [
            status === 'accepted' ? { status, localId: 'bulk-input' } : { status, code: 'session_input_archived' },
        ] });
        const selected = ['Fix the parser', 'Extract the reducer'].map((title, index) => ({
            entryRef: testkitEntryRef({ kindId: 'issue', entryId: String(17 + index) }),
            display: TESTKIT_LINK_DISPLAY, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, title,
            take: { kind: 'outside', title } as const,
        }));
        const taskIds = ['issue-task-1', 'issue-task-2'];
        const expectTasks = (state: 'started' | 'unstarted') => {
            for (const [index, taskId] of taskIds.entries()) {
                const task = rows.get(`todo.${taskId}`)?.value;
                expect(task).toMatchObject({ title: selected[index]!.title, about: selected[index]!.entryRef, state });
                if (state === 'started') expect(task).toMatchObject({ attemptBinding: attempt });
                else expect(task).not.toHaveProperty('attemptBinding');
            }
        };
        let minted = 0;
        const context = await createContext(collections, invoker, async (id, input) => {
            if (id === 'tasks.internal.create' || id === 'tasks.internal.transition') {
                return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {},
                    createId: () => `issue-task-${++minted}` });
            }
            if (id === 'session.message.send') expectTasks('started');
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        }, true, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const result = await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef: selected[0]!.entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            destination: { kind: 'existing', sessionId: attempt.sessionId }, workspaceMode: 'reference_only',
            finalOpen: 'suppressed',
            delivery: { kind: 'send', text: 'Work on these issues.', attachments: selected, idempotencyKey: 'bulk-take' },
        }), context);

        expect(result).toMatchObject({ delivery: status, ...(status === 'rejected' ? { retryDelivery: true } : {}) });
        expectTasks(status === 'accepted' ? 'started' : 'unstarted');
        const messages = invoker.callsFor('session.message.send');
        expect(messages).toHaveLength(1);
        expect(messages[0]?.input).toMatchObject({
            sessionId: attempt.sessionId,
            attachments: expect.arrayContaining([...selected.map(({ entryRef }) => entryRef),
                ...taskIds.map(taskId => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, scope.accountId) })),
            ].map(entryRef => expect.objectContaining({
                value: expect.objectContaining({ value: expect.objectContaining({ entryRef }) }),
            }))),
        });
    });

    /**
     * `PLAN.md` §0a A4a's whole delivery half, through the registered Action.
     *
     * The structured send happens INSIDE the start, between the link and the
     * open, and its verdict comes back on the result. Before this, delivery ran
     * in the mounted surface after the open — so navigation could retire that
     * mount before the send ever ran — and the surface reported every resolved
     * promise as sent, including a refusal.
     */
    it('sends the configured delivery before the open and reports admission as it answered', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({
            spawn: [spawnSuccess()],
            send: [{ status: 'rejected', code: 'session_input_archived' }],
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        const result = await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            delivery: {
                kind: 'send',
                text: 'Repair the failing parser test.',
                attachments: [{
                    entryRef: START_INPUT_BASE.entryRef,
                    display: START_INPUT_BASE.display,
                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                    title: 'Replace the duplicated normalizer',
                }, {
                    entryRef: testkitEntryRef({ entryId: '18' }),
                    display: TESTKIT_LINK_DISPLAY,
                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                    title: 'Extract the selection reducer',
                }],
                idempotencyKey: 'delivery-key-a',
            },
        }, await createContext(collections, invoker));

        expect(result).toEqual({
            v: 1,
            type: 'opened',
            sessionId: 'session-a',
            disposition: 'created',
            // Reported as itself. A refusal arriving as success is the failure
            // the typed verdict exists to make unsayable.
            delivery: 'rejected',
            linkTag: expect.any(String),
        });
        expect(invoker.calls.map((call) => call.actionId))
            .toEqual(['session.spawn_new', 'session.message.send', 'session.open']);
        expect(invoker.callsFor('session.spawn_new')[0]?.input).not.toHaveProperty('initialInput');
        const send = invoker.callsFor('session.message.send')[0]?.input as Readonly<{
            message?: string;
            idempotencyKey?: string;
            attachments?: readonly Readonly<{
                value?: Readonly<{ value?: Readonly<{ entryRef?: unknown }> }>;
            }>[];
        }>;
        expect(send.message).toBe('Repair the failing parser test.');
        expect(send.idempotencyKey).toBe('delivery-key-a');
        expect(send.attachments).toHaveLength(2);
        expect(send.attachments?.map((attachment) => attachment.value?.value?.entryRef)).toEqual([
            START_INPUT_BASE.entryRef,
            testkitEntryRef({ entryId: '18' }),
        ]);
    });

    it.each(['disabled', 'lost reply'] as const)('opens the created Session once when Send is reported as %s', async mode => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const admission = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'session.message.send': { disabledSurfaces: ['plugin'] } },
            }),
        }));
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const executeFixture = invoker.execute as (id: unknown, value: unknown) => Promise<unknown>;
        let policyResult: Awaited<ReturnType<typeof admission.execute>> | undefined;
        const context = await createContext(collections, invoker, async (id, value) => {
            if (id !== 'session.message.send') return executeFixture(id, value);
            if (mode === 'lost reply') throw new TypeError('connection lost while waiting for Send');
            const refusal = policyResult = await admission.execute(id, value, {
                surface: 'plugin', authority: 'account_automation',
                actionCaller: { kind: 'plugin', pluginId: PLUGIN_MANIFEST.id },
            });
            if (refusal.ok) throw new Error('Disabled Send passed admission');
            throw new PluginError({ code: refusal.errorCode,
                ...(refusal.effectAttempted === undefined ? {} : { effectAttempted: refusal.effectAttempted }),
                ...(refusal.failureCause === undefined ? {} : { failureCause: refusal.failureCause }),
            });
        });
        const result = TriageStartEntrySessionResultV1Schema.parse(await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            delivery: { kind: 'send', text: 'Work on this entry.', attachments: [], idempotencyKey: 'send-key' },
        }, context).finally(() => {
            if (mode === 'disabled') expect(policyResult).toMatchObject({
                ok: false, errorCode: 'action_disabled', effectAttempted: false,
                failureCause: { phase: 'action.policy', errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' },
            });
        }));
        expect(invoker.calls.map(call => call.actionId)).toEqual(['session.spawn_new', 'session.open']);
        expect(result).toMatchObject({ type: 'opened', sessionId: 'session-a',
            delivery: mode === 'disabled' ? 'rejected' : 'outcomeUnknown' });
        const notice = describeTriageEntrySessionPhaseV1({ kind: 'settled', result });
        expect(notice).toMatchObject(mode === 'disabled'
            ? { labelKey: 'plugins.triage.surface.session.deliveryFailed', failure: { codes: ['action_disabled'] },
                failureDetails: { failureCause: { phase: 'action.policy', errorCode: 'action_disabled',
                    nativeErrorReason: 'disabled_by_settings' } } }
            : { labelKey: 'plugins.triage.surface.session.deliveryUnknown' });
    });

    it('hands on the approval that creating the Session waits for', async () => {
        const { collections } = createTestkitCorpusCollections();
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        const receipt = { kind: 'approval_request_created', artifactId: 'approval-artifact-1', actionId: 'session.spawn_new' };
        await expect(handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
        }, await createContext(collections, undefined, async () => receipt))).resolves.toEqual(receipt);
    });

    it.each([
        ['open', undefined],
        ['executing', undefined],
        ['executed', { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'session-a',
            executionTarget: TESTKIT_SPAWN_REQUEST.executionTarget } }],
        ['rejected', undefined],
    ] as const)('takes up the approval an earlier press asked for (%s)', async (status, execution) => {
        const { collections } = createTestkitCorpusCollections();
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const asked = { kind: 'approval_request_created', artifactId: 'approval-2', actionId: 'session.spawn_new' };
        const calls: unknown[] = [];
        const result = await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            approvalArtifactId: 'approval-1',
        }, await createContext(collections, undefined, async (actionId) => {
            calls.push(actionId);
            if (actionId === 'approval.request.get') return { artifactId: 'approval-1',
                request: { actionId: 'session.spawn_new', status, ...(execution === undefined ? {} : { execution }) } };
            if (actionId === 'session.spawn_new') return asked;
            return { ok: true };
        }));
        // Only a declined request is asked again.
        expect(calls.includes('session.spawn_new')).toBe(status === 'rejected');
        if (status === 'executed') expect(result).toMatchObject({ sessionId: 'session-a', disposition: 'created' });
        else expect(result).toEqual(status === 'rejected' ? asked : { ...asked, artifactId: 'approval-1' });
    });

    it('keeps waiting for the first approval when reading it has to be approved too', async () => {
        const { collections } = createTestkitCorpusCollections();
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const calls: unknown[] = [];
        await expect(handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            approvalArtifactId: 'approval-1',
        }, await createContext(collections, undefined, async (actionId) => {
            calls.push(actionId);
            return { kind: 'approval_request_created', artifactId: 'approval-2', actionId };
        }))).resolves.toEqual({ kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.spawn_new' });
        expect(calls).toEqual(['approval.request.get']);
    });

    it('rejects the retired singular-plus-additional delivery spelling', () => {
        expect(TriageStartEntrySessionInputV1Schema.safeParse({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            delivery: {
                kind: 'send',
                sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                title: 'Only the first entry',
                additionalEntries: [],
                idempotencyKey: 'delivery-key-retired',
            },
        }).success).toBe(false);
    });

    it('rejects an unknown admission verdict masquerading as settled retry history', () => {
        expect(TriageStartEntrySessionInputV1Schema.safeParse({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            resume: {
                phase: 'openPending',
                sessionId: 'session-a',
                disposition: 'created',
                delivery: 'outcomeUnknown',
            },
        }).success).toBe(false);
    });

    /**
     * The retry custody, at the seam that owns it.
     *
     * `resumeEntrySessionStart` had no production consumer at all, so the
     * header's own notice — "pressing again resumes the same one rather than
     * starting a second" — was untrue: every press minted a new creation key.
     * A resume reaches that incumbent owner and repeats only the phase named.
     */
    it('resumes only the failed phase instead of starting a second Session', async () => {
        const { collections } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        const linked = await linkEntryToSession({
            collections,
            entryRef,
            display: TESTKIT_LINK_DISPLAY,
            sessionId: 'session-a',
            nowMs: 1_760_000_900_000,
        });
        expect(linked.status).toBe('linked');

        const invoker = createTestkitActionInvoker();
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const result = await handler({
            ...START_INPUT_BASE,
            entryRef,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            resume: { phase: 'openPending', sessionId: 'session-a', disposition: 'created' },
        }, await createContext(collections, invoker));

        expect(result).toEqual({
            v: 1,
            type: 'opened',
            sessionId: 'session-a',
            disposition: 'created',
            delivery: 'notRequested',
        });
        // Nothing respawned, and no second creation key was spent.
        expect(invoker.calls.map((call) => call.actionId)).toEqual(['session.open']);
    });

    it('creates one Session, links it and opens it for a reference-only action on a new destination', async () => {
        const { collections } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        const result = await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
        }, await createContext(collections, invoker));

        expect(result).toEqual({
            v: 1,
            type: 'opened',
            sessionId: 'session-a',
            disposition: 'created',
            // No delivery travelled with this start, and the wire says exactly
            // that rather than borrowing the vocabulary of one that did.
            delivery: 'notRequested',
            linkTag: expect.any(String),
        });
        // Exactly one create and one open, in that order, and no second create.
        expect(invoker.calls.map((call) => call.actionId))
            .toEqual(['session.spawn_new', 'session.open']);
        expect(invoker.callsFor('session.open')[0]?.input).toEqual({ sessionId: 'session-a', serverId: 'server-a' });

        const spawn = invoker.callsFor('session.spawn_new')[0]?.input as Record<string, unknown>;
        // The directory is the one the caller settled on, and the creation key is
        // the caller's own — this Action mints neither.
        expect(spawn.directory).toEqual({ kind: 'path', path: '/workspaces/example' });
        expect(spawn.creationKey).toBe('creation-key-1');
        // Nothing was authored on the reader's behalf: this Action's wire carries
        // no title at all, and the only admitted `initialMessage` producer is a
        // configured action's own resolved prompt invocation (`PLAN.md` §0a A4),
        // which this start did not carry.
        expect(Object.keys(spawn)).not.toContain('initialMessage');
        expect(Object.keys(spawn)).not.toContain('title');

        const rows = await readLinkRows(collections, 'session-a');
        expect(rows).toHaveLength(1);
        expect(rows[0]?.displayPathAtLink).toBe('example/repository #17');
    });

    it('refuses a repository action into an existing Session before it creates, links or opens anything', async () => {
        const { collections } = createTestkitCorpusCollections();
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        // No invoker at all: any host Action call here throws rather than being
        // asserted away afterwards.
        const context = await createContext(collections);

        expect(await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'repository',
            destination: { kind: 'existing', sessionId: 'session-a' },
        }, context)).toEqual({
            v: 1,
            type: 'rejected',
            reason: 'existingSessionRequiresReferenceOnlyMode',
        });
        expect(await readLinkRows(collections, 'session-a')).toEqual([]);
    });

    it('returns the canonical pending outcome without linking or opening anything', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({
            spawn: [{ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }],
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        expect(await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
        }, await createContext(collections, invoker))).toEqual({
            v: 1,
            type: 'creationPending',
            outcome: 'accepted',
        });
        // No Session id was disclosed, so none is fabricated, linked or opened.
        expect(invoker.callsFor('session.open')).toEqual([]);
        expect(await readLinkRows(collections, 'session-a')).toEqual([]);
    });

    it.each(['creationPending', 'linkPending', 'approval'] as const)('keeps the original base when resuming %s', async (phase) => {
        const { collections } = createTestkitCorpusCollections();
        const predecessor = { ownerAccountId: 'owner', taskId: 'predecessor' };
        const admission = {
            task: { ownerAccountId: 'owner', taskId: 'task-1' },
            scope: { serverId: TESTKIT_SPAWN_REQUEST.executionTarget.serverId, accountId: 'owner' },
            version: 3, base: { source: 'predecessor', ref: 'returned-work', predecessor },
        };
        const approval = { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.spawn_new' } as const;
        const invoker = createTestkitActionInvoker({ spawn: phase === 'creationPending' ? [
            { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' },
            spawnSuccess({ disposition: 'rejoined' }),
        ] : [spawnSuccess({ disposition: 'rejoined' })] });
        const admitted: unknown[] = [];
        let admissions = 0;
        let failTake = phase === 'linkPending';
        let returned: AccountJsonKvRow = { key: 'todo.predecessor', version: 1, value: {
            id: 'predecessor', title: 'Predecessor', done: false, state: 'ready_for_review',
            branch: 'returned-work', createdAt: 1, updatedAt: 1,
        } };
        let row: AccountJsonKvRow = { key: 'todo.task-1', version: 3, value: {
            id: 'task-1', title: 'Task', done: false, state: 'unstarted', blockedBy: ['predecessor'],
            planWorker: { baseFromTaskId: 'predecessor' }, createdAt: 1, updatedAt: 1,
        } };
        const port = {
            read: async (key: string) => key === row.key ? row : key === returned.key ? returned : { value: null, version: -1 },
            list: async () => [row, returned],
            mutate: async ([next]: readonly AccountJsonKvRow[]) => {
                if (failTake) { failTake = false; throw new Error('Task store temporarily unavailable'); }
                row = { ...next!, version: next!.version + 1 };
                return { success: true as const, results: [row] };
            },
        };
        const context = await createContext(collections, invoker, async (actionId, input, options) => {
            if (actionId === 'session.spawn_new') {
                admitted.push(options?.admittedTaskStart);
                if (phase === 'approval') return approval;
            }
            if (actionId === 'approval.request.get') return { artifactId: approval.artifactId,
                request: { actionId: approval.actionId, status: 'executed',
                    execution: { ok: true, result: spawnSuccess({ disposition: 'rejoined' }) } } };
            if (actionId === 'tasks.internal.read') admissions += 1;
            if (actionId === 'tasks.internal.read' || actionId === 'tasks.internal.transition') {
                return executeInternalTaskAction({ actionId, input, scope: {
                    serverId: TESTKIT_SPAWN_REQUEST.executionTarget.serverId, accountId: 'owner',
                }, port, requireCurrent() {}, createId: () => 'unused', ...options });
            }
            return invoker.execute(actionId, input);
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const input = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE,
            entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', 'owner') },
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            workspaceMode: 'reference_only', destination: NEW_DESTINATION, take: { expectedVersion: 3 },
        });
        const pending = await handler(input, context);
        const resumeInput = phase === 'approval' ? (() => {
            const receipt = TriageStartEntrySessionActionResultV1Schema.parse(pending);
            expect(receipt).toEqual({ ...approval, taskStart: admission });
            if (!('kind' in receipt)) throw new Error('Expected an approval receipt');
            return { approvalArtifactId: receipt.artifactId, taskStart: receipt.taskStart };
        })() : (() => {
            const receipt = TriageStartEntrySessionResultV1Schema.parse(pending);
            expect(receipt).toMatchObject({ type: phase, taskStart: admission });
            if (receipt.type === 'creationPending') return { resume: { phase: receipt.type, taskStart: receipt.taskStart } };
            if (receipt.type !== 'linkPending') throw new Error('Expected a resumable receipt');
            return { resume: { phase: receipt.type, sessionId: receipt.sessionId, disposition: receipt.disposition,
                ...projectTriageTaskStartResumeV1(receipt) } };
        })();
        returned = { ...returned, value: {
            id: 'predecessor', title: 'Predecessor', done: false, state: 'ready_for_review', createdAt: 1, updatedAt: 1,
        } };
        const resumed = TriageStartEntrySessionResultV1Schema.parse(await handler({ ...input, ...resumeInput }, context));
        expect(resumed).toMatchObject({ type: 'opened', disposition: 'rejoined' });
        expect(admitted).toEqual(phase === 'creationPending' ? [admission, admission] : [admission]);
        expect(row.value).toMatchObject({ takeReceipt: { base: admission.base } });
        expect(admissions).toBe(1);
    });

    it.each(['returned branch', 'done without branch', 'review without branch'] as const)(
        'takes and sends to an existing Session according to the predecessor state (%s)', async (predecessorState) => {
            const { collections } = createTestkitCorpusCollections();
            const scope = { serverId: 'home', accountId: 'owner' };
            const invoker = createTestkitActionInvoker({ send: [{ status: 'accepted', localId: 'first' },
                { status: 'rejected', code: 'session_input_archived' }] });
            const returned: AccountJsonKvRow = { key: 'todo.predecessor', version: 1, value: {
                id: 'predecessor', title: 'Predecessor', done: predecessorState === 'done without branch',
                state: predecessorState === 'done without branch' ? 'completed' : 'ready_for_review',
                ...(predecessorState === 'returned branch' ? { branch: 'returned-work' } : {}), createdAt: 1, updatedAt: 1,
            } };
            let row: AccountJsonKvRow = { key: 'todo.task-1', version: 3, value: {
                id: 'task-1', title: 'Task', done: false, state: 'unstarted', blockedBy: ['predecessor'],
                planWorker: { baseFromTaskId: 'predecessor' }, createdAt: 1, updatedAt: 1,
            } };
            const port = {
                read: async (key: string) => key === row.key ? row : key === returned.key ? returned : { value: null, version: -1 },
                list: async () => [row, returned],
                mutate: async ([next]: readonly AccountJsonKvRow[]) => {
                    row = { ...next!, version: next!.version + 1 };
                    return { success: true as const, results: [row] };
                },
            };
            const context = await createContext(collections, invoker, async (actionId, input, options) =>
                actionId === 'tasks.internal.read' || actionId === 'tasks.internal.transition'
                    ? executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused', ...options })
                    : (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(actionId, input));
            const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
            const input = {
                ...START_INPUT_BASE,
                entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', 'owner') },
                workspaceMode: 'reference_only', finalOpen: 'suppressed',
                take: { expectedVersion: 3 }, takeKey: 'one-take',
            };
            if (predecessorState !== 'returned branch') {
                expect(await handler(TriageStartEntrySessionInputV1Schema.parse({
                    ...input, destination: NEW_DESTINATION,
                }), context)).toMatchObject({
                    type: 'workspacePreparationFailed', reason: 'refused', failure: { codes: ['task_base_unavailable'] },
                    baseUnavailable: { predecessor: { ownerAccountId: 'owner', taskId: 'predecessor' },
                        choices: ['branch', 'default'] },
                });
                expect(invoker.calls).toEqual([]);
            }
            const press = async (text: string, idempotencyKey: string) => TriageStartEntrySessionResultV1Schema.parse(
                await handler(TriageStartEntrySessionInputV1Schema.parse({
                    ...input, destination: { kind: 'existing', sessionId: 'session-a' },
                    delivery: { kind: 'send', text, attachments: [], idempotencyKey },
                }), context));

            const first = await press('Change this.', 'first-words');
            expect(first).toMatchObject({ type: 'linked', disposition: 'existing', delivery: 'accepted' });
            expect(invoker.callsFor('session.spawn_new')).toEqual([]);
            const taken = row;
            expect(await press('Change that.', 'second-words')).toMatchObject({ type: 'openPending', delivery: 'rejected' });
            expect(invoker.callsFor('session.message.send').map(({ input }) => JSON.stringify(input))).toEqual([
                ...(predecessorState === 'returned branch' ? [
                    expect.stringMatching(/Change this\..*Task base branch: returned-work/u),
                    expect.stringMatching(/Change that\..*Task base branch: returned-work/u),
                ] : [expect.stringContaining('Change this.'), expect.stringContaining('Change that.')]),
            ]);
            expect(row).toEqual(taken);
        });

    it('keeps the Session and reports the phase that failed when the link does not commit', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        const result = await handler({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
        }, await createContext({
            ...collections,
            sessionLinks: {
                ...collections.sessionLinks,
                batch: async () => {
                    throw new Error('collection_unavailable');
                },
            },
        }, invoker));

        // The stable id survives the failure, so the retry is a link — never a
        // second Session for one press.
        expect(result).toEqual({
            v: 1,
            type: 'linkPending',
            sessionId: 'session-a',
            disposition: 'created',
            failure: { codes: ['sessionLinksCorpusWriteNotApplied'] },
        });
        expect(invoker.callsFor('session.open')).toEqual([]);
    });

    it.each([
        { name: 'Agent', destination: NEW_DESTINATION },
        { name: 'Crew lead', destination: {
            kind: 'crew', crewId: 'release-crew', creationKey: 'creation-key-1',
        } },
        { name: 'Crew member', destination: {
            kind: 'crew', crewId: 'release-crew', crewRowId: 'check-imports', creationKey: 'creation-key-1',
        } },
    ] as const)('takes the Task before sending to the $name and sends nothing when somebody took it first', async ({ destination }) => {
        const scope = { serverId: 'home', accountId: 'account' };
        const rows = new Map<string, AccountJsonKvRow>([
            ['todo.task-1', { key: 'todo.task-1', version: 4, value: {
                id: 'task-1', title: 'Fix the import', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1,
            } }],
            ['todo.index', { key: 'todo.index', version: 1, value: { undoneOrder: ['task-1'], completedOrder: [] } }],
        ]);
        // The Account's stored rows are the boundary; the Task owner's own compare-and-set runs above them.
        let takeWrites = 0;
        let loseReply = true;
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async (prefix: string) => [...rows.values()].filter((row) => row.key.startsWith(prefix)),
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
                const errors = mutations.filter((row) => (rows.get(row.key)?.version ?? -1) !== row.version)
                    .map((row) => rows.get(row.key)!);
                if (errors.length > 0) return { success: false as const, errors };
                takeWrites++;
                const results = mutations.map((row) => {
                    rows.set(row.key, { key: row.key, value: row.value, version: row.version + 1 });
                    return { key: row.key, version: row.version + 1 };
                });
                if (loseReply) {
                    loseReply = false;
                    throw new Error('Task write reply lost');
                }
                return { success: true as const, results };
            },
        };
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess(), spawnSuccess({ sessionId: 'session-b' }),
            spawnSuccess({ sessionId: 'session-c' })], send: [{ status: 'rejected', code: 'session_input_archived' }] });
        const calls: string[] = [];
        const context = await createContext(collections, invoker, async (actionId, input, options) => {
            calls.push(String(actionId));
            if (actionId === 'session.archive') return { success: true, sessionId: 'session-a' };
            if (actionId === 'tasks.internal.read' || actionId === 'tasks.internal.transition') {
                return executeInternalTaskAction({ actionId, input, scope, port, requireCurrent: () => {}, createId: () => 'unused', ...options });
            }
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(actionId, input);
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'task-1' };
        const display = { locator: testkitLocator(), scopeLabel: 'Tasks', title: 'Fix the import' };
        const sourceInstanceId = INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId;
        const start = {
            ...START_INPUT_BASE, entryRef, display, workspaceMode: 'reference_only' as const, destination,
            finalOpen: 'suppressed' as const, take: { expectedVersion: 4 },
            delivery: { kind: 'send' as const, text: 'Fix this.', idempotencyKey: 'creation-key-1',
                attachments: [{ entryRef, display, sourceInstanceId, title: 'Fix the import' }] },
        };

        let dispatched = TriageStartEntrySessionInputV1Schema.parse(start);
        let key = 0;
        const controller = destination.kind === 'new' ? createTriageEntrySessionStartController({
            executeAction: async (_action, input) => {
                dispatched = TriageStartEntrySessionInputV1Schema.parse(input);
                return handler(dispatched, context);
            },
        } as TriageStartHostV1, { mintCreationKey: () => `task-press-${++key}` }) : undefined;
        const request: TriageEntrySessionStartRequestV1 = {
            action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['other'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
            entryRef, display, sourceInstance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance,
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'Fix the import', scopeLabel: 'Tasks' }),
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
            workflowSubject: 'task', take: start.take,
        };
        const press = async () => {
            if (controller === undefined) throw new Error('Expected the mounted start controller');
            controller.getSnapshot().start(request);
            const { phase } = await controller.waitForSettled();
            if (phase.kind !== 'settled') throw new Error(JSON.stringify(phase));
            return phase.result;
        };
        const pending = TriageStartEntrySessionResultV1Schema.parse(
            controller ? await press() : await handler(dispatched, context),
        );
        const taskClaim = { attempt: { sessionId: 'session-b' }, version: 7 };
        expect(pending).toMatchObject({
            type: 'openPending', sessionId: 'session-a', takeExpectedVersion: 6, retryDelivery: true, restartRequired: true,
            deliveryResult: { status: 'rejected', code: 'session_input_archived' },
        });
        expect(pending).not.toHaveProperty('taskClaim');
        expect(calls).toEqual(['tasks.internal.read', 'session.spawn_new', 'tasks.internal.transition', 'session.message.send', 'tasks.internal.transition', 'session.archive']);
        expect(rows.get('todo.task-1')).toMatchObject({ version: 6, value: { state: 'unstarted' } });

        if (pending.type !== 'openPending') throw new Error('Expected delivery to need a retry');
        const resumed = controller ? await press() : await handler({ ...start,
            destination: { ...destination, creationKey: 'replacement-crew' },
            take: { expectedVersion: 6 }, delivery: { ...start.delivery, idempotencyKey: 'replacement-crew' },
        }, context);
        if (controller) {
            expect(dispatched.resume).toBeUndefined();
            expect(dispatched.take).toEqual({ expectedVersion: 6 });
        }
        controller?.dispose();
        expect(TriageStartEntrySessionResultV1Schema.parse(resumed)).toMatchObject({
            type: controller ? 'opened' : 'linked', taskClaim,
        });
        expect(takeWrites).toBe(3);
        const messages = invoker.callsFor('session.message.send');
        expect(messages).toHaveLength(2);
        expect(messages.map(({ input }) => input)).toMatchObject([{ sessionId: 'session-a' }, { sessionId: 'session-b' }]);
        const launches = invoker.callsFor('session.spawn_new');
        expect(launches).toHaveLength(2);
        if (destination.kind === 'crew') {
            expect(pending.sessionAddress).toEqual({ serverId: TESTKIT_SPAWN_REQUEST.executionTarget.serverId, sessionId: 'session-a' });
            expect(launches[0].input).toEqual({ creationKey: destination.creationKey, crewId: destination.crewId,
                ...('crewRowId' in destination ? { crewRowId: destination.crewRowId } : {}), title: display.title });
        }

        // The second person still saw version 4 as ready. The current owner's claim is the writer's refusal.
        calls.length = 0;
        const conflict = TriageStartEntrySessionResultV1Schema.parse(await handler(
            { ...start, destination: { ...destination, creationKey: 'creation-key-2' } }, context,
        ));
        expect(conflict).toMatchObject({
            type: 'creationFailed', failureCode: 'task_claimed',
        });
        expect(calls).toEqual(['tasks.internal.read']);
        expect(takeWrites).toBe(3);
        expect(invoker.callsFor('session.spawn_new')).toHaveLength(2);
        expect(invoker.callsFor('session.message.send')).toHaveLength(2);
        expect(rows.get('todo.task-1')?.value).toMatchObject({ attemptBinding: { sessionId: 'session-b' } });

    });

    it.each(['rejected', 'outcomeUnknown', 'Fix start refused'] as const)('settles a review Take when delivery is %s', async delivery => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const attempt = { sessionId: 'returning-worker' };
        const assignee = { kind: 'session', sessionId: 'review-assignee' };
        const rows = new Map<string, AccountJsonKvRow>([
            ['todo.review', { key: 'todo.review', version: 4, value: {
                id: 'review', title: 'Review the work', done: false, state: 'ready_for_review', createdAt: 1, updatedAt: 2,
                assignee, settledClaim: { attempt, expectedVersion: 2 }, report: 'The result waiting for review',
            } }],
            ['todo.index', { key: 'todo.index', version: 1, value: { undoneOrder: ['review'], completedOrder: [] } }],
        ]);
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async (prefix: string) => [...rows.values()].filter(row => row.key.startsWith(prefix)),
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
                const results = mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                });
                return { success: true as const, results };
            },
        };
        const run = (actionId: 'tasks.internal.transition' | 'tasks.internal.read', input: unknown) =>
            executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused' });
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({
            spawn: [spawnSuccess({ sessionId: attempt.sessionId })],
            send: [delivery !== 'outcomeUnknown' ? { status: 'rejected', code: 'session_input_archived' }
                : { status: delivery, localId: 'pending', code: 'action_outcome_unknown' }],
        });
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('review') };
        const display = { locator: testkitLocator(), scopeLabel: 'Tasks' };
        const context = await createContext(collections, invoker, async (id, input, options) => {
            if (id === 'tasks.internal.read') return await run(id, input);
            if (id === 'tasks.internal.transition') {
                return InternalTaskTransitionOutputSchema.parse(await executeInternalTaskAction({
                    actionId: id, input, scope, port, requireCurrent() {}, createId: () => 'unused',
                    admittedTaskStart: options?.admittedTaskStart,
                }));
            }
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        });
        if (delivery === 'Fix start refused') {
            const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
            const caller = { ...context, requestId: 'fix-press' };
            const input = { v: 1, entryRef, display, claimSessionId: attempt.sessionId };
            const taken = TriageLinkEntryToSessionActionResultV1Schema.parse(await link(
                TriageLinkEntryToSessionInputV1Schema.parse({ ...input, take: { expectedVersion: 4, replaceAttempt: attempt } }), caller));
            expect(taken.taskClaim?.beforeTake).toMatchObject({ state: 'ready_for_review', assignee });
            const released = TriageLinkEntryToSessionActionResultV1Schema.parse(await link(
                TriageLinkEntryToSessionInputV1Schema.parse({ ...input, release: taken.taskClaim }), caller));
            expect(released).toEqual({ v: 1, status: 'linked', taskClaim: { attempt, version: 6 } });
        } else {
            const result = TriageStartEntrySessionResultV1Schema.parse(await registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1)(
                TriageStartEntrySessionInputV1Schema.parse({
                    ...START_INPUT_BASE, entryRef, display, destination: NEW_DESTINATION, workspaceMode: 'reference_only', finalOpen: 'suppressed',
                    take: { expectedVersion: 4, replaceAttempt: attempt },
                    delivery: { kind: 'send', text: 'Work on this.', idempotencyKey: 'retry-review',
                        attachments: [{ entryRef, display, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, title: 'Review the work' }] },
                }), context));
            expect(result).toMatchObject({ type: 'openPending', delivery, retryDelivery: true });
            expect(result).not.toHaveProperty('taskClaim.beforeTake');
            const messages = invoker.callsFor('session.message.send');
            expect(messages).toHaveLength(1);
            expect(JSON.stringify(messages[0].input)).not.toContain(assignee.sessionId);
        }
        const opened = await run('tasks.internal.read', { taskId: 'review' });
        if (opened.status !== 'applied') throw new Error('Expected to reopen the Task');
        if (delivery !== 'outcomeUnknown') {
            expect(opened.todo).toMatchObject({ state: 'ready_for_review', assignee, report: 'The result waiting for review', version: 6 });
            expect(readTodoReturnAcceptanceV1(opened.todo)).toMatchObject({ returnVersion: 3, asked: true });
        } else {
            expect(opened.todo).toMatchObject({ state: 'started', attemptBinding: attempt, version: 5 });
        }
    });

    it.each([
        { name: 'fresh Take', release: true },
        { name: 'archive failure', release: true, archiveFailure: 'permission_denied' },
        { name: 'Session already gone', release: true, archiveFailure: 'session_not_found' },
        { name: 'chosen Session', release: true, chosen: true },
        { name: 'follow-up under a different key', priorTake: true },
        { name: 'old writer without ownership', oldWriter: true },
        { name: 'unknown delivery', unknown: true },
        { name: 'failed delivery', failed: true },
        { name: 'cancelled delivery', cancelled: true },
        { name: 'release refused', failRelease: true },
        { name: 'Action refusal before dispatch', actionRefusal: true, release: true },
        { name: 'assignment delivered', assignment: 'accepted' },
        { name: 'assignment refused', assignment: 'rejected', release: true },
        { name: 'assignment delivered with the shipped Fix', assignment: 'accepted', fixSetup: 'shipped' },
        { name: 'assignment delivered with a worktree Preset', assignment: 'accepted', fixSetup: 'create_worktree' },
        { name: 'assignment delivered with the Agent of the Account', assignment: 'accepted', fixSetup: 'shipped', savedAgent: 'account' },
        { name: 'assignment opened on the account it is watched with', assignment: 'accepted', secondConnection: 'watched' },
        { name: 'assignment watched with an account the list has no connection of', assignment: 'accepted', secondConnection: 'missing' },
        { name: 'assignment opened by the connection that can read it', assignment: 'accepted', secondConnection: 'unknown' },
        { name: 'assignment without any saved Agent', assignment: 'accepted', fixSetup: 'shipped', savedAgent: 'none' },
    ])('settles an outside issue after $name', async ({
        name, release, priorTake, oldWriter, unknown, failed, cancelled, failRelease, actionRefusal, archiveFailure, chosen, assignment, fixSetup, savedAgent, secondConnection,
    }) => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
                const results = mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                });
                return { success: true as const, results };
            },
        };
        const { payload } = normalizeGithubAutomationEvent({ kind: 'issueAssigned', assigneeLogin: 'me',
            repository: { repositoryId: '4210', nameWithOwner: 'example/repository' },
            issue: { id: '9069', number: 69, title: 'The issue' } });
        const assigned = 'reviewTarget' in payload ? payload.reviewTarget : undefined;
        if (!assigned || !('assignment' in assigned)) throw new Error('The real event names no assigned issue');
        const entryRef = testkitEntryRef(assignment ? { ...assigned.entryRef, source: TRIAGE_TESTKIT_SOURCE } : { kindId: 'issue' });
        const issueRepository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/repository' };
        const attempt = { sessionId: 'session-a' };
        const writer = (actionId: 'tasks.internal.create' | 'tasks.internal.read' | 'tasks.internal.transition', input: unknown) =>
            executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'issue-task' });
        if (priorTake) expect(await writer('tasks.internal.create', {
            fields: { title: 'The issue', about: entryRef },
            claim: { kind: 'take', takeKey: 'earlier-press', attemptBinding: attempt },
        })).toMatchObject({ status: 'applied' });
        const { collections } = createTestkitCorpusCollections();
        const agentTarget = TESTKIT_SPAWN_REQUEST.agentTarget;
        const targetKey = buildAgentTargetKeyV2(agentTarget);
        const failureCause = { phase: 'session.input.admission', errorClass: 'Error', errorCode: 'session_access_forbidden', httpStatus: 403 };
        const invoker = createTestkitActionInvoker({ spawn: [
            spawnSuccess({ sessionId: attempt.sessionId }), spawnSuccess({ sessionId: 'session-b' }),
        ], send: [assignment === 'accepted' ? { status: 'accepted', localId: 'assignment-input' }
                : unknown ? { status: 'outcomeUnknown', localId: 'pending-local-id', code: 'action_outcome_unknown' }
                : failed ? { status: 'failed', localId: 'pending-local-id', code: 'session_input_turn_failed' }
                    : cancelled ? { status: 'cancelled', localId: 'pending-local-id', code: 'session_input_turn_cancelled' }
                    : { status: 'rejected', code: 'session_input_archived' }] });
        const refused = new PluginError({ code: 'session_access_forbidden', effectAttempted: false });
        const archived: unknown[] = [];
        let askedUnreachable = false;
        const unreachable = '00000000-0000-4000-8000-000000000001';
        if (secondConnection && secondConnection !== 'missing') {
            const draft = testkitSourceInstanceDraft();
            await administerConfiguredSourceInstance({ collections, source: testkitConfiguredInstance().instance.source,
                declaredPurpose: draft.binding.purpose, nowMs: 0, mintSourceInstanceId: () => unreachable,
                request: { kind: 'create', draft: { ...draft, binding: { ...draft.binding,
                    account: { ...draft.binding.account, accountId: 'other-account' } } } } });
        }
        const context = await createContext(collections, invoker, async (actionId, input) => {
            const id = testkitTriageActionId(actionId);
            if (id === 'session.archive') {
                archived.push(input);
                expect(rows.get('todo.issue-task')?.value).toMatchObject({ state: 'unstarted' });
                if (archiveFailure !== undefined) throw new PluginError({ code: archiveFailure });
                return { success: true, sessionId: attempt.sessionId };
            }
            if (assignment) {
                switch (id) {
                    case TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1: {
                        const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1);
                        if (!fix) throw new Error('The saved Fix defaults are missing');
                        return { v: 1, revision: 'absent', availability: 'absent', actions: [fixSetup === 'shipped' ? fix
                            : fixSetup ? { ...fix, profileId: 'assignment-profile' }
                                : { ...fix, workspaceMode: 'reference_only', profileId: 'assignment-profile' }] };
                    }
                    case 'sessions.spawn.profiles.list':
                        return { items: [{ id: 'assignment-profile', name: 'Assignment',
                            ...(fixSetup ? { checkout: fixSetup } : {
                                placement: { fixed: TESTKIT_SPAWN_REQUEST.executionTarget, directoryIntent: { kind: 'managed' } },
                                checkout: 'reuse_workspace',
                            }) }], coverage: 'complete' };
                    case 'agents.backends.list': return { items: [{ targetKey, agentTarget, enabled: true }],
                        ...(savedAgent === 'account' ? { defaultTargetKey: targetKey } : {}) };
                    case 'projects.list': return { items: fixSetup ? [{ projectKey: { id: 'project' }, ...TESTKIT_SPAWN_REQUEST.executionTarget,
                        rootPath: '/workspaces/example', reachable: true, worktrees: [], forge: issueRepository }] : [], truncated: false };
                    case TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1:
                        if ((input as { sourceInstanceId?: string }).sourceInstanceId === unreachable) {
                            askedUnreachable = true;
                            return { kind: 'unavailable' };
                        }
                        return registeredHandler(id)(normalizeStrictJsonValue(input), context);
                    case TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1:
                    case TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1:
                        return registeredHandler(id)(normalizeStrictJsonValue(input), context);
                    case 'session.message.send':
                        expect(rows.get('todo.issue-task')?.value).toMatchObject({ state: 'started', attemptBinding: attempt });
                        if (assignment === 'rejected') throw new PluginError({ code: failureCause.errorCode, failureCause, effectAttempted: false });
                        break;
                }
            }
            if (id === 'session.message.send' && actionRefusal) throw refused;
            if (id === 'tasks.internal.transition') {
                expect(input).toMatchObject({ ownerAccountId: scope.accountId, taskId: 'issue-task',
                    claim: { kind: 'release', attemptBinding: attempt } });
                if (failRelease) return { status: 'refused', reason: 'task_claim_lost' };
                return writer(id, input);
            }
            if (id === 'tasks.internal.create') {
                const result = await writer(id, input);
                if (oldWriter && result.status === 'applied') {
                    const { claimOwnedByCall: _ownership, beforeTake: _beforeTake, ...legacy } = result as typeof result & { claimOwnedByCall?: true; beforeTake?: unknown };
                    return legacy;
                }
                return result;
            }
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        }, true, true, fixSetup ? issueRepository : undefined);
        if (assignment) {
            const example = WORKFLOW_STARTER_EXAMPLES_V1.find(starter => starter.key === ASSIGNMENT_FIX_STARTER_KEY_V1);
            const step = example?.definition.blocks[0];
            if (!example || step?.kind !== 'action') throw new Error('Missing assigned-issue Workflow Action');
            // The real event names the repository it watches, never the id this Account's list gave its connection.
            const event = { v: 1 as const, kind: 'pluginEvent' as const, occurrenceId: 'assigned-1', occurredAt: 1,
                eventRef: { pluginId: entryRef.source.pluginId, localId: 'automation/issue-assigned-v1' },
                sourceSelectorId: 'd4232653-5384-424b-8a74-1c9b62a741b3',
                payload: normalizeStrictJsonValue({ ...payload, reviewTarget: { ...assigned, entryRef } }) };
            const inputs = bindAutomationWorkflowInputs({ definition: example.definition, evidence: resolveAutomationWorkflowOccurrenceSeed({
                automationId: 'assignment', openedEvidence: event,
                matchedPluginEvent: { ...event, sourceInstanceId: 'github:repository:4210' } as never,
                ...(secondConnection && secondConnection !== 'unknown' ? { admittedPluginTrigger: { kind: 'available', definition: { sourceConfig: {
                    credentialRef: { ...testkitSourceInstanceDraft().binding.account, ...(secondConnection === 'missing' ? { accountId: 'removed-account' } : {}) } } } } as never } : {}),
                cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'trigger', triggerRevision: 1, triggerKind: 'pluginEvent',
                    occurrenceKey: 'k'.repeat(43), occurredAt: 1, evidence: { eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId } }),
                ...(savedAgent ? {} : { roleOverrides: [{ roleId: ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1, engine: { agentTargetKey: targetKey } }] }),
            }) });
            const action = declaredAction(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId);
            const data = Object.fromEntries(await Promise.all(Object.entries(step.input).map(async ([name, binding]) => [
                name, await resolveWorkflowActionFieldBinding(binding, {
                    inputs,
                    resolveResult: async () => { throw new Error('The one-step Workflow has no producer'); },
                    resolveWorkspace: async () => { throw new Error('The one-step Workflow has no producer workspace'); },
                }, undefined, readWorkflowActionFieldTextEncodingV1(action.inputSchema, name)),
            ])));
            const invocation: PluginInvocationContext & { accountScope: typeof scope } = { ...context, accountScope: scope,
                caller: { kind: 'automationRun', runId: 'run-assignment', automationId: 'assignment', cause: { kind: 'manual', invokedAt: 1 } },
            };
            const execute = registeredHandler(action.id)(data, invocation);
            if (secondConnection === 'missing') {
                await expect(execute).rejects.toMatchObject({ code: 'sourceUnavailable' });
                expect(invoker.callsFor('session.spawn_new')).toEqual([]);
                return;
            }
            if (savedAgent === 'none') {
                // It never falls back to a start in the person's own folder.
                await expect(execute).rejects.toMatchObject({ code: 'selectionRequired', data: { details: { fields: ['agentChoice'] } } });
                expect(invoker.callsFor('session.spawn_new')).toEqual([]);
                return;
            }
            if (assignment === 'accepted') {
                // The watched account decides alone; without one the first connection is asked and passed over.
                const settled = await execute.catch((error: unknown) => error);
                expect(askedUnreachable).toBe(secondConnection === 'unknown');
                await expect(Promise.resolve(settled)).resolves.toMatchObject({ handoff: { kind: 'sendResult',
                    session: { sessionId: attempt.sessionId }, result: { status: 'accepted', localId: 'assignment-input' } },
                });
                expect(rows.get('todo.issue-task')?.value).toMatchObject({ state: 'started', attemptBinding: attempt });
                expect(await readLinkRows(collections, attempt.sessionId)).toEqual([
                    expect.objectContaining({ entryRef, sessionId: attempt.sessionId }),
                ]);
                expect(invoker.callsFor('session.message.send')).toHaveLength(1);
                if (name === 'assignment delivered with the shipped Fix') {
                    const address = { taskId: 'issue-task' };
                    const started = await writer('tasks.internal.read', address);
                    expect(started).toMatchObject({ status: 'applied', todo: { about: entryRef, state: 'started', attemptBinding: attempt } });
                    if (started.status !== 'applied' || !('todo' in started)) throw new Error('Started Task was not readable');
                    const returned = await executeInternalTaskAction({
                        actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, createId: () => 'unused',
                        claimant: attempt, input: { ...address, expectedVersion: started.todo.version, state: 'ready_for_review',
                            claim: { kind: 'result', report: 'Fixed the issue.' } },
                    });
                    expect(returned).toMatchObject({ status: 'applied', todo: {
                        about: entryRef, state: 'ready_for_review', done: false, lastReturned: { by: attempt },
                    } });
                    if (returned.status !== 'applied' || !('todo' in returned)) throw new Error('Task return was not applied');
                    const accepted = await writer('tasks.internal.transition', {
                        ...address, expectedVersion: returned.todo.version,
                        claim: { kind: 'accept', returnVersion: returned.todo.version },
                    });
                    expect(accepted).toMatchObject({ status: 'applied', todo: {
                        about: entryRef, state: 'completed', done: true, returnAcceptances: [{ attempt }],
                    } });
                    if (accepted.status !== 'applied' || !('todo' in accepted)) throw new Error('Task acceptance was not applied');
                    await writer('tasks.internal.transition', { ...address, expectedVersion: accepted.todo.version, state: 'unstarted' });
                    expect(await writer('tasks.internal.read', address)).toMatchObject({ status: 'applied', todo: {
                        about: entryRef, state: 'unstarted', done: false, returnAcceptances: [{ attempt }],
                    } });
                }
            } else {
                await expect(execute).rejects.toMatchObject({ code: failureCause.errorCode, data: { failureCause } });
                expect(rows.get('todo.issue-task')?.value).toMatchObject({ state: 'unstarted' });
                expect(archived).toEqual([{ sessionId: attempt.sessionId }]);
            }
            const spawn = invoker.callsFor('session.spawn_new')[0]?.input;
            expect(spawn).toMatchObject({ agentTarget });
            if (fixSetup) {
                // Nobody is there to choose: the Session start applies the Preset's or the Project's own checkout.
                expect(spawn).toMatchObject({ directory: { kind: 'path', path: '/workspaces/example' },
                    fixCheckout: 'unattended',
                    ...(fixSetup === 'shipped' ? {} : { profileId: 'assignment-profile' }) });
                expect(spawn).not.toHaveProperty('checkoutCreationDraft');
            }
            expect(invoker.callsFor('session.open')).toHaveLength(0);
            return;
        }
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        let key = 0;
        const controller = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => handler(TriageStartEntrySessionInputV1Schema.parse(input), context),
        } as TriageStartHostV1, { mintCreationKey: () => `press-${++key}` });
        const request: TriageEntrySessionStartRequestV1 = {
            action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
            entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
            workflowSubject: 'issue',
        };
        const press = async () => {
            controller.getSnapshot().start(request);
            const { phase } = await controller.waitForSettled();
            if (phase.kind !== 'settled') throw new Error(JSON.stringify(phase));
            return TriageStartEntrySessionResultV1Schema.parse(phase.result);
        };
        const result = chosen ? TriageStartEntrySessionResultV1Schema.parse(await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            destination: { kind: 'existing', sessionId: attempt.sessionId }, workspaceMode: 'reference_only', finalOpen: 'suppressed',
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix this.', attachments: [], idempotencyKey: 'new-press' },
        }), context)) : await press();
        expect(result).toMatchObject({ type: 'openPending', retryDelivery: true,
            delivery: unknown ? 'outcomeUnknown' : failed ? 'failed' : cancelled ? 'cancelled' : 'rejected' });
        if (actionRefusal) expect(result).toMatchObject({
            deliveryFailure: { diagnostic: { codes: ['session_access_forbidden'] } },
        });
        else if (!unknown && !failed && !cancelled) expect(result).toMatchObject({
            deliveryResult: { status: 'rejected', code: 'session_input_archived' },
        });
        if (failRelease) expect(result).toMatchObject({ failure: { codes: ['task_claim_lost'] } });
        const row = rows.get('todo.issue-task');
        if (release) {
            expect(result).not.toHaveProperty('taskClaim');
            expect(row).toMatchObject({ version: 1, value: { state: 'unstarted' } });
            expect(row?.value).not.toHaveProperty('attemptBinding');
            if (chosen) expect(archived).toEqual([]);
            else {
                expect(archived).toEqual([{ sessionId: 'session-a' }]);
                if (archiveFailure === 'permission_denied') {
                    expect(result).toMatchObject({ cleanupFailure: { codes: ['permission_denied'] } });
                } else expect(result).not.toHaveProperty('cleanupFailure');
            }
        } else {
            expect(archived).toEqual([]);
            expect(result).toMatchObject({ taskClaim: { attempt, version: 0 } });
            expect(row).toMatchObject({ version: 0, value: { state: 'started', attemptBinding: attempt } });
        }
        if (release && !chosen && !actionRefusal) {
            expect(await press()).toMatchObject({ type: 'opened', sessionId: 'session-b', delivery: 'accepted' });
            const launches = invoker.callsFor('session.spawn_new');
            expect(launches.map(({ input }) => input)).toMatchObject([{ creationKey: 'press-1' }, { creationKey: 'press-3' }]);
            expect(invoker.callsFor('session.message.send').map(({ input }) => input)).toMatchObject([
                { sessionId: 'session-a' }, { sessionId: 'session-b' },
            ]);
            expect(archived).toHaveLength(1);
            expect(rows.get('todo.issue-task')?.value).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'session-b' } });
        }
        controller.dispose();
    });

    it.each([
        { name: 'created Session' },
        { name: 'Task with a worker and pieces', hasPieces: true },
        { name: 'archive refused', archiveFailure: true },
        { name: 'chosen Session', chosen: true },
        { name: 'uncertain Take', uncertain: true },
        { name: 'resumed unknown Send', resumed: true },
    ])('settles a losing outside Take for a $name', async ({ archiveFailure, chosen, uncertain, resumed, hasPieces }) => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => ({
                success: true as const, results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                }),
            }),
        };
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const holder = { sessionId: 'winner' };
        const taskId = 'losing-issue';
        const writer = (actionId: 'tasks.internal.create' | 'tasks.internal.transition', input: unknown, newId = taskId) =>
            executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => newId });
        if (!uncertain) expect(await writer('tasks.internal.create', {
            fields: { title: 'The issue', about: entryRef },
            claim: { kind: 'take', takeKey: 'earlier-press', attemptBinding: holder },
        })).toMatchObject({ status: 'applied' });
        if (hasPieces) expect(await writer('tasks.internal.create', {
            fields: { title: 'A piece of the issue Task', parentId: taskId },
        }, 'piece')).toMatchObject({ status: 'applied', todo: { parentId: taskId } });
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess(), spawnSuccess({ sessionId: 'session-b' })] });
        const archives: unknown[] = [];
        const context = await createContext(collections, invoker, async (id, value) => {
            if (id === 'session.archive') {
                archives.push(value);
                if (archiveFailure) throw new PluginError({ code: 'permission_denied' });
                return { success: true, sessionId: 'session-a' };
            }
            if (id === 'tasks.internal.create') {
                const answer = await writer(id, value, hasPieces ? 'new-issue-task' : taskId);
                if (uncertain) throw new PluginError({ code: 'action_outcome_unknown', effectAttempted: true });
                return answer;
            }
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, value);
        }, true, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const start = async (input: unknown) => TriageStartEntrySessionResultV1Schema.parse(await handler(
            TriageStartEntrySessionInputV1Schema.parse(input), context,
        ));
        let key = 0;
        const controller = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => start(input),
        } as TriageStartHostV1, { mintCreationKey: () => `press-${++key}` });
        const request: TriageEntrySessionStartRequestV1 = {
            action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
            entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
            workflowSubject: 'issue',
        };
        const press = async () => {
            controller.getSnapshot().start(request);
            const { phase } = await controller.waitForSettled();
            if (phase.kind !== 'settled') throw new Error(JSON.stringify(phase));
            return phase.result;
        };
        const result = chosen || resumed ? await start({
            ...START_INPUT_BASE, entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, workspaceMode: 'reference_only',
            destination: chosen ? { kind: 'existing', sessionId: 'session-a' } : NEW_DESTINATION,
            ...(resumed ? { resume: { phase: 'openPending', sessionId: 'session-a', disposition: 'created',
                taskClaim: { task: { ownerAccountId: scope.accountId, taskId }, version: 0, attempt: { sessionId: 'session-a' } } } } : {}),
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix this.', attachments: [], idempotencyKey: 'some-press' },
        }) : await press();
        expect(result).toMatchObject({ type: 'linkPending', sessionId: 'session-a',
            outsideTake: uncertain ? { status: 'uncertain', reason: 'action_outcome_unknown' } : { status: 'task_claimed', holder } });
        expect(invoker.callsFor('session.message.send')).toEqual([]);
        expect(rows.get(`todo.${taskId}`)).toMatchObject({ version: 0, value: {
            attemptBinding: uncertain ? { sessionId: 'session-a' } : holder,
        } });
        if (hasPieces) {
            expect(rows.has('todo.new-issue-task')).toBe(false);
            expect(archives).toEqual([{ sessionId: 'session-a' }]);
            controller.dispose();
            return;
        }
        if (chosen || uncertain || resumed) {
            expect(archives).toEqual([]);
            expect(result).not.toHaveProperty('restartRequired');
            if (uncertain) expect(controller.getRecovery()?.input.resume).toMatchObject({ phase: 'linkPending', sessionId: 'session-a' });
        } else {
            expect(archives).toEqual([{ sessionId: 'session-a' }]);
            expect(result).toHaveProperty('restartRequired', true);
            if (archiveFailure) expect(result).toHaveProperty('cleanupFailure', { codes: ['permission_denied'] });
            else expect(result).not.toHaveProperty('cleanupFailure');
            expect(await writer('tasks.internal.transition', {
                taskId, expectedVersion: 0, state: 'unstarted', claim: { kind: 'release', attemptBinding: holder },
            })).toMatchObject({ status: 'applied' });
            expect(await press()).toMatchObject({ type: 'opened', sessionId: 'session-b', delivery: 'accepted' });
            expect(invoker.callsFor('session.spawn_new').map(({ input }) => input)).toMatchObject([
                { creationKey: 'press-1' }, { creationKey: 'press-3' },
            ]);
            expect(invoker.callsFor('session.message.send').map(({ input }) => input)).toMatchObject([{ sessionId: 'session-b' }]);
            expect(archives).toHaveLength(1);
        }
        controller.dispose();
    });

    it('tells one Session which Task it took for each of several issues, so each can be returned', async () => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        let minted = 0;
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async (prefix: string) => [...rows.values()].filter(row => row.key.startsWith(prefix)),
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => ({
                success: true as const,
                results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                }),
            }),
        };
        const tasks = (actionId: 'tasks.internal.create' | 'tasks.internal.read' | 'tasks.internal.transition', input: unknown, claimant?: { sessionId: string }) =>
            executeInternalTaskAction({ actionId, input, scope, port, claimant, requireCurrent() {}, createId: () => `issue-task-${++minted}` });
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const context = await createContext(collections, invoker, async (id, input) => id === 'tasks.internal.create'
            ? tasks(id, input) : (invoker.execute as (id: unknown, input: unknown) => Promise<unknown>)(id, input), true, true);
        // Two issues may carry the same title, so only their places in the message tell the Tasks apart.
        const issues = ['issue-1', 'issue-2'].map(entryId => testkitEntryRef({ kindId: 'issue', entryId }));
        const result = TriageStartEntrySessionResultV1Schema.parse(
            await registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1)(TriageStartEntrySessionInputV1Schema.parse({
                ...START_INPUT_BASE, entryRef: issues[0], workspaceMode: 'reference_only', destination: NEW_DESTINATION, finalOpen: 'suppressed',
                delivery: { kind: 'send', text: 'Fix these.', idempotencyKey: 'several-issues', attachments: issues.map(entryRef => ({
                    entryRef, display: START_INPUT_BASE.display, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, title: 'The issue',
                    take: { kind: 'outside', title: 'The issue' },
                })) },
            }), context));
        expect(result).toMatchObject({ type: 'linked', delivery: 'accepted' });
        if (!('sessionId' in result) || result.sessionId === undefined) throw new Error('Expected the started Session');

        const messages = invoker.callsFor('session.message.send');
        expect(messages).toHaveLength(1);
        const { attachments } = messages[0]!.input as { attachments: readonly { value: { value: { entryRef: typeof issues[number] } } }[] };
        const sent = attachments.map(({ value }) => value.value.entryRef);
        const task = (taskId: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, scope.accountId) });
        expect(sent).toEqual([issues[0], task('issue-task-1'), issues[1], task('issue-task-2')]);

        // The worker returns only the second issue, with the address its message gave it.
        const taskId = sent[3]!.entryId;
        const held = await tasks('tasks.internal.read', { taskId });
        if (held.status !== 'applied' || !('todo' in held)) throw new Error('Expected the taken Task');
        expect(held.todo).toMatchObject({ state: 'started', attemptBinding: { sessionId: result.sessionId } });
        expect(JSON.stringify(held.todo)).toContain('issue-2');
        expect(await tasks('tasks.internal.transition', { taskId, expectedVersion: held.todo.version, state: 'ready_for_review',
            claim: { kind: 'result', report: 'Fixed the second issue.' } }, { sessionId: result.sessionId }))
            .toMatchObject({ status: 'applied', todo: { state: 'ready_for_review', report: 'Fixed the second issue.' } });
        expect(await tasks('tasks.internal.read', { taskId: 'issue-task-1' })).toMatchObject({ todo: { state: 'started' } });
    });

    it('keeps the draft and created Session when Take finds several Tasks after Fix starts', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const choices = [
            { task: { ownerAccountId: 'requester', taskId: 'first-task' }, title: 'First Task' },
            { task: { ownerAccountId: 'owner', taskId: 'second-task' }, title: 'Second Task' },
        ];
        const archive = vi.fn(async () => ({ success: true, sessionId: 'session-a' }));
        const context = await createContext(collections, invoker, async (id, value) => {
            if (id === 'tasks.internal.create') return { status: 'task_choices', choices };
            if (id === 'session.archive') return archive();
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, value);
        }, true, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const controller = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => handler(TriageStartEntrySessionInputV1Schema.parse(input), context),
        } as TriageStartHostV1);
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        try {
            controller.getSnapshot().start({
                action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                    profileId: null, workspaceMode: 'reference_only',
                    target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Keep my draft.' } },
                entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
                presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
                settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
                workflowSubject: 'issue',
            });
            const { phase } = await controller.waitForSettled();
            expect(phase).toMatchObject({ kind: 'settled', result: { type: 'linkPending', sessionId: 'session-a',
                outsideTake: { status: 'task_choices', choices } } });
            expect(archive).not.toHaveBeenCalled();
            expect(invoker.callsFor('session.message.send')).toEqual([]);
            expect(controller.getRecovery()?.input).toMatchObject({
                delivery: { kind: 'send', text: 'Keep my draft.' },
                resume: { phase: 'linkPending', sessionId: 'session-a' },
            });
        } finally {
            controller.dispose();
        }
    });

    it.each([true, false])('sends once for one Task when the reply to an outside Take is lost (confirmed at once: %s)', async confirmed => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        let loseReply = true;
        let loseRead = false;
        let minted = 0;
        const port = {
            read: async (key: string) => {
                if (loseRead) {
                    loseRead = false;
                    throw new Error('read lost');
                }
                return rows.get(key) ?? { value: null, version: -1 };
            },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
                const results = mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                });
                if (loseReply) {
                    loseReply = false;
                    loseRead = !confirmed;
                    throw new Error('reply lost');
                }
                return { success: true as const, results };
            },
        };
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const context = await createContext(collections, invoker, async (id, input) => id === 'tasks.internal.create'
            ? executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {}, createId: () => `issue-task-${++minted}` })
            : (invoker.execute as (id: unknown, input: unknown) => Promise<unknown>)(id, input), true, true);
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const controller = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => handler(TriageStartEntrySessionInputV1Schema.parse(input), context),
        } as TriageStartHostV1);
        const settled = async () => {
            const { phase } = await controller.waitForSettled();
            if (phase.kind !== 'settled') throw new Error(JSON.stringify(phase));
            return phase.result;
        };
        const request: TriageEntrySessionStartRequestV1 = {
            action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
            entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
            workflowSubject: 'issue',
        };
        controller.getSnapshot().start(request);
        let result = await settled();
        if (!confirmed) {
            expect(result).toMatchObject({ type: 'linkPending', outsideTake: { status: 'uncertain' } });
            expect(invoker.callsFor('session.message.send')).toEqual([]);
            controller.getSnapshot().start(request);
            result = await settled();
        }
        expect(result).toMatchObject({ type: 'opened', delivery: 'accepted',
            taskClaim: { version: 0, task: { ownerAccountId: scope.accountId, taskId: 'issue-task-1' } } });
        const messages = invoker.callsFor('session.message.send');
        expect(messages).toHaveLength(1);
        expect(messages[0]?.input).toMatchObject({
            attachments: expect.arrayContaining([expect.objectContaining({
                value: expect.objectContaining({ value: expect.objectContaining({
                    entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('issue-task-1', scope.accountId) },
                }) }),
            })]),
        });
        expect(invoker.callsFor('session.spawn_new')).toHaveLength(1);
        expect([...rows.keys()].sort()).toEqual(['todo.index', 'todo.issue-task-1']);
        // Nothing is left to press again.
        expect(controller.getRecovery()?.input.resume).toBeUndefined();
        controller.dispose();
    });

    it.each([
        { way: 'computer', proof: 'archived' },
        { way: 'home', proof: 'archived' },
        { way: 'computer', proof: 'competing' },
        { way: 'home', proof: 'competing' },
        { way: 'direct', proof: 'competing' },
        { way: 'home', proof: 'shared' },
        { way: 'home', proof: 'active' },
        { way: 'home', proof: 'unreadable' },
        { way: 'home', proof: 'release and re-arm after a refused start' },
        { way: 'direct', proof: 'refresh a stale version on the next press' },
        { way: 'home', proof: 'replay the same claim after a Task edit' },
    ] as const)('hands over archived Fix through $way with $proof proof', async ({ way, proof }) => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const task = { ownerAccountId: scope.accountId, taskId: 'issue-task' };
        const old = { sessionId: 'previous-worker', runId: 'previous-run' };
        const recipient = 'session-a';
        const competing = { sessionId: 'faster-worker' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly AccountJsonKvRow[]) => ({ success: true as const, results: mutations.map(row => {
                expect(rows.get(row.key)?.version ?? -1).toBe(row.version);
                const stored = { ...row, version: row.version + 1 };
                rows.set(row.key, stored);
                return stored;
            }) }),
        };
        const tasks = (actionId: 'tasks.internal.read' | 'tasks.internal.list' | 'tasks.internal.create' | 'tasks.internal.transition' | 'tasks.internal.edit',
            input: unknown, createId = () => 'duplicate-task') =>
            executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId });
        const initial = await tasks('tasks.internal.create', {
            fields: { title: 'The issue', about: entryRef },
            claim: { kind: 'take', takeKey: 'earlier-press', attemptBinding: old },
        }, () => task.taskId);
        if (initial.status !== 'applied' || initial.todo.version === undefined) throw new Error('Expected the original Task');
        const expectedVersion = initial.todo.version;
        const editTitle = async (version: number) => {
            const edited = await tasks('tasks.internal.edit', { ...task, expectedVersion: version,
                fields: { title: 'The edited issue Task' } });
            expect(edited).toMatchObject({ status: 'applied', todo: { version: version + 1 } });
            return version + 1;
        };
        const { collections } = createTestkitCorpusCollections();
        await linkEntryToSession({ collections, entryRef, display: TESTKIT_LINK_DISPLAY, sessionId: old.sessionId, nowMs: 1 });
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess({ sessionId: recipient })] });
        const events: string[] = [];
        const statusReads: unknown[] = [];
        const context = await createContext(collections, invoker, async (id, input) => {
            if (id === 'session.status.get') {
                events.push('status');
                statusReads.push(input);
                if (proof === 'unreadable') throw new PluginError({ code: 'session_unavailable' });
                // A competing claimant commits after the status read has begun.
                if (proof === 'competing') {
                    expect(await tasks('tasks.internal.transition', { taskId: task.taskId, expectedVersion, state: 'started',
                        claim: { kind: 'take', takeKey: 'faster-press', attemptBinding: competing, replaceAttempt: old } }))
                        .toMatchObject({ status: 'applied' });
                }
                const level = proof === 'shared' ? 'edit' : 'owner';
                return SessionStatusActionResultV1Schema.parse({ session: { id: old.sessionId, createdAt: 1,
                    updatedAt: 2, active: false, activeAt: 1, encryption: null, archivedAt: proof === 'active' ? null : 2,
                    effectiveAccess: { v: 1, level, sources: level === 'owner' ? [{ kind: 'owner' }] : [{ kind: 'direct', shareId: 'share' }],
                        capabilities: projectLegacySessionAccessCapabilitiesV1({ level }) } } });
            }
            if (id === 'tasks.internal.read' || id === 'tasks.internal.list' || id === 'tasks.internal.create'
                || id === 'tasks.internal.transition') return tasks(id, input);
            if (id === 'session.spawn_new') events.push('create');
            if (id === 'session.archive') events.push('archive');
            if (id === 'session.message.send') events.push('message');
            return (invoker.execute as (id: unknown, input: unknown) => Promise<unknown>)(id, input);
        }, true, true);
        let seed: ReturnType<typeof PluginUiOpenNewSessionRequestV1Schema.parse> | undefined;
        let directResult: unknown;
        const controller = createTriageEntrySessionStartController({
            version: () => ({ methods: ['openNewSession'] }),
            openNewSession: async (input: unknown) => { seed = PluginUiOpenNewSessionRequestV1Schema.parse(input); },
            executeAction: async (_action, input) => directResult = await registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1)(
                TriageStartEntrySessionInputV1Schema.parse(input), context),
        } as TriageStartHostV1);
        const start = (version: number) => {
            const take = { kind: 'outside' as const, title: 'The issue',
                archivedTake: { task, expectedVersion: version, replaceAttempt: old } };
            controller.getSnapshot().start({
                action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                    profileId: null, workspaceMode: 'reference_only',
                    target: { kind: 'agent', delivery: way === 'direct' ? 'send' : 'compose',
                        promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
                fixButton: 'button', entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
                presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
                ...(way === 'direct' ? { settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } } } : {}),
                workflowSubject: 'issue', resolvedReferences: { status: 'resolved' }, take,
            });
            return controller.waitForSettled();
        };
        const acceptWith = (sessionId: string, version: number) => {
            expect(rows.get(`todo.${task.taskId}`)).toMatchObject({
                version, value: { state: 'started', attemptBinding: { sessionId } },
            });
            expect([...rows.keys()].filter(key => key !== 'todo.index')).toEqual([`todo.${task.taskId}`]);
            expect(statusReads).toEqual([{ sessionId: old.sessionId }]);
        };
        try {
            if (proof === 'refresh a stale version on the next press') {
                const refreshedVersion = await editTitle(expectedVersion);
                await start(expectedVersion);
                expect(directResult).toMatchObject({ type: 'linkPending', sessionId: recipient });
                expect(events).toEqual(['create']);
                await start(refreshedVersion);
                expect(directResult).toMatchObject({ type: 'opened', sessionId: recipient, delivery: 'accepted' });
                expect(events).toEqual(['create', 'status', 'message']);
                acceptWith(recipient, refreshedVersion + 1);
                return;
            }
            await start(expectedVersion);
        } finally { controller.dispose(); }
        if (way === 'direct') {
            const result = TriageStartEntrySessionResultV1Schema.parse(directResult);
            expect(result).toMatchObject({ type: 'linkPending', sessionId: recipient });
            const refusal = result.type === 'linkPending' ? result.outsideTake : undefined;
            expect(refusal && ('reason' in refusal ? refusal.reason : refusal.status)).toBe('task_claimed');
        } else {
            const intent = seed?.postCreateAction;
            if (intent === undefined || !intent.beforeFirstMessage) throw new Error('Expected the composer prerequisite');
            const bind = (sessionId = recipient, prerequisite = intent) =>
                bindPluginUiNewSessionPostCreateActionV1(prerequisite, sessionId, 'Fix this.');
            const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
            const invoke = async (binding: { input: unknown } = bind(), requestId = 'draft:postCreate') =>
                TriageLinkEntryToSessionActionResultV1Schema.parse(await link(
                    TriageLinkEntryToSessionInputV1Schema.parse(binding.input), { ...context, requestId }));
            if (proof === 'release and re-arm after a refused start') {
                const receipt = await invoke();
                expect(receipt).toMatchObject({ status: 'linked', taskClaim: { task, attempt: { sessionId: recipient } } });
                const release = bindPluginUiNewSessionStartRefusalV1(intent, receipt, recipient);
                if (release === null) throw new Error('Expected the give-back Action');
                const released = await invoke(release, 'draft:release');
                expect(rows.get(`todo.${task.taskId}`)?.value).toMatchObject({ state: 'unstarted' });
                expect(rows.get(`todo.${task.taskId}`)?.value).not.toHaveProperty('attemptBinding');
                const rearmed = rearmPluginUiNewSessionStartPrerequisiteV1(intent, released);
                if (rearmed === null) throw new Error('Expected the re-armed composer prerequisite');
                const retry = 'session-after-refusal';
                expect(await invoke(bind(retry, rearmed), 'draft:second-take')).toMatchObject({
                    status: 'linked', taskClaim: { task, attempt: { sessionId: retry } },
                });
                acceptWith(retry, expectedVersion + 3);
                return;
            }
            if (proof === 'replay the same claim after a Task edit') {
                await invoke(); // The first acknowledgement is lost.
                const editedVersion = await editTitle(expectedVersion + 1);
                expect(await invoke()).toMatchObject({
                    status: 'linked', taskClaim: { task, version: editedVersion, attempt: { sessionId: recipient } },
                });
                acceptWith(recipient, editedVersion);
                return;
            }
            // The App's existing Machine and Home start orders surround the same Triage prerequisite.
            if (way === 'computer') events.push('create');
            if (proof === 'archived') {
                const receipt = { task, version: expectedVersion + 1, attempt: { sessionId: recipient } };
                expect(await invoke()).toMatchObject({ status: 'linked', taskClaim: receipt });
                if (way === 'home') events.push('create');
                events.push('message');
                expect(await invoke()).toMatchObject({ status: 'linked', taskClaim: receipt });
            } else {
                await expect(invoke()).rejects.toMatchObject({ code: 'task_claimed' });
            }
        }
        expect(statusReads).toEqual([{ sessionId: old.sessionId }]);
        const before = way === 'home' ? ['status'] : ['create', 'status'];
        expect(events).toEqual(proof !== 'archived' ? before : [...before, ...(way === 'home' ? ['create'] : []), 'message']);
        expect([...rows.keys()].filter(key => key !== 'todo.index')).toEqual([`todo.${task.taskId}`]);
        expect(rows.get(`todo.${task.taskId}`)).toMatchObject({
            version: expectedVersion + (proof === 'archived' || proof === 'competing' ? 1 : 0),
            value: { attemptBinding: proof === 'archived' ? { sessionId: recipient } : proof === 'competing' ? competing : old },
        });
        expect(await readLinkRows(collections, old.sessionId)).toHaveLength(1);
        if (proof === 'archived') expect(await readLinkRows(collections, recipient)).toHaveLength(1);
    });

    it('refuses a Take on an unmarked source before linking or writing a Task', async () => {
        const { collections } = createTestkitCorpusCollections();
        const context = await createContext(collections, undefined, async id => {
            throw new Error(`The unmarked source started host work: ${String(id)}`);
        }, true, true, undefined, false, false);
        const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
        await expect(link(TriageLinkEntryToSessionInputV1Schema.parse({
            v: 1, entryRef: testkitEntryRef({ kindId: 'issue' }), display: START_INPUT_BASE.display,
            sourceInstanceId: testkitConfiguredInstance().instance.sourceInstanceId,
            claimSessionId: 'recipient', take: { kind: 'outside', title: 'The issue' },
        }), { ...context, requestId: 'unmarked-source' })).rejects.toMatchObject({
            code: 'task_source_ineligible', retryable: false,
        });
        expect(await readLinkRows(collections, 'recipient')).toHaveLength(0);
    });

    it('takes an issue through the composer prerequisite, replays its lost reply and gives back a refused send', async () => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
                return { success: true as const, results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                }) };
            },
        };
        const { collections } = createTestkitCorpusCollections();
        let minted = 0;
        const context = await createContext(collections, undefined, async (id, input) => {
            if (id !== 'tasks.internal.create' && id !== 'tasks.internal.transition') throw new Error(String(id));
            return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {},
                createId: () => `issue-task-${++minted}` });
        }, true, true);
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        let seed: ReturnType<typeof PluginUiOpenNewSessionRequestV1Schema.parse> | undefined;
        const controller = createTriageEntrySessionStartController({
            version: () => ({ methods: ['openNewSession'] }),
            openNewSession: async (input: unknown) => { seed = PluginUiOpenNewSessionRequestV1Schema.parse(input); },
        } as unknown as TriageStartHostV1);
        controller.getSnapshot().start({
            action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'compose', promptInvocationId: null, seededFallbackInstruction: 'Fix this.' } },
            entryRef, display: START_INPUT_BASE.display, sourceInstance: testkitConfiguredInstance().instance,
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Issues' }),
            workflowSubject: 'issue', resolvedReferences: { status: 'resolved' },
        });
        await controller.waitForSettled();
        controller.dispose();
        expect(seed?.postCreateAction?.beforeFirstMessage).toBe(true);
        const intent = seed?.postCreateAction;
        if (intent === undefined) throw new Error('Expected the composer prerequisite');
        const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
        const invoke = async (binding: { input: unknown }, requestId: string, requester = context) =>
            TriageLinkEntryToSessionActionResultV1Schema.parse(await link(
                TriageLinkEntryToSessionInputV1Schema.parse(binding.input), { ...requester, requestId },
            ));

        const linkOnly = bindPluginUiNewSessionPostCreateActionV1({ ...intent,
            input: { ...intent.onStartRefused!.input }, sessionIdPath: 'sessionId' }, 'view-session', '');
        expect(await invoke(linkOnly, 'link-only')).toEqual({ v: 1, status: 'linked' });
        expect(rows.size).toBe(0);

        const bind = (sessionId: string) => bindPluginUiNewSessionPostCreateActionV1(intent, sessionId, 'Fix this.');
        const refusedTake = await createContext(collections, undefined, async id => {
            if (id !== 'tasks.internal.create') throw new Error(String(id));
            throw new PluginError({ code: ACCOUNT_CHANGE_REFUSAL_V1.errorCode, message: ACCOUNT_CHANGE_REFUSAL_V1.error,
                effectAttempted: false });
        }, true, true);
        await expect(invoke(bind('refused-recipient'), 'refused-take', refusedTake)).rejects.toMatchObject({
            code: ACCOUNT_CHANGE_REFUSAL_V1.errorCode, message: ACCOUNT_CHANGE_REFUSAL_V1.error, retryable: false,
        });

        const firstClaim = await invoke(bind('recipient'), 'draft-send:postCreate'); // The caller loses this answer.
        rows.set('todo.already-started', { key: 'todo.already-started', version: 0, value: {
            id: 'already-started', title: 'Other work in this Session', about: entryRef, done: false,
            state: 'started', createdAt: 1, updatedAt: 1, attemptBinding: { sessionId: 'recipient' },
        } });
        const claim = await invoke(bind('recipient'), 'draft-send:postCreate');
        const exactAttachment = { value: { value: { entryRef: {
            source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('issue-task-1', 'requester'),
        } }, presentation: { label: 'The issue' } } };
        expect(firstClaim).toMatchObject({ firstMessageAttachment: exactAttachment });
        expect(claim).toMatchObject({ firstMessageAttachment: exactAttachment });
        rows.delete('todo.already-started');
        const row = () => rows.get('todo.issue-task-1');
        expect(claim).toMatchObject({ v: 1, status: 'linked', taskClaim: { attempt: { sessionId: 'recipient' },
            version: 0, task: { ownerAccountId: 'requester', taskId: 'issue-task-1' } } });
        expect(row()).toMatchObject({ version: 0, value: { state: 'started', attemptBinding: { sessionId: 'recipient' } } });
        expect([...rows.keys()].filter(key => key !== 'todo.index')).toEqual(['todo.issue-task-1']);
        rows.set('todo.other-match', { key: 'todo.other-match', version: 0, value: {
            id: 'other-match', title: 'Another matching Task', about: entryRef, done: false,
            state: 'unstarted', createdAt: 1, updatedAt: 1,
        } });
        await expect(invoke(bind('other-session'), 'task-choice')).rejects.toMatchObject({ code: 'task_choices' });
        rows.delete('todo.other-match');
        const send = async (sessionId: string, requestId: string, outcome: SessionMessageSendResultV1) => {
            const receipt = await invoke(bind(sessionId), requestId);
            expect(row()?.value).toMatchObject({ attemptBinding: { sessionId } }); // Before the send owner is called.
            if (isSessionInputClearlyRefusedV1(outcome)) {
                const release = bindPluginUiNewSessionStartRefusalV1(intent, receipt, sessionId);
                if (release === null) throw new Error('Expected a give-back Action');
                const released = await invoke(release, `${requestId}:release`);
                expect(rearmPluginUiNewSessionStartPrerequisiteV1(intent, { kind: 'approval_request_created' })).toBeNull();
                const rearmed = rearmPluginUiNewSessionStartPrerequisiteV1(intent, released);
                expect(rearmed?.input).toEqual(intent.input);
            }
            return outcome;
        };
        const unknown = { status: 'outcomeUnknown', localId: 'message', code: 'action_outcome_unknown' } as const;
        await expect(send('other-session', 'other-send', unknown)).rejects.toMatchObject({ code: 'task_claimed' });
        expect(await send('recipient', 'draft-send:postCreate', unknown)).toEqual(unknown);
        expect(row()).toMatchObject({ version: 0, value: { state: 'started' } });
        const refused = { status: 'rejected', code: 'session_input_archived' } as const;
        expect(await send('recipient', 'draft-send:postCreate', refused)).toEqual(refused);
        expect(row()).toMatchObject({ version: 1, value: { state: 'unstarted' } });
        expect(row()?.value).not.toHaveProperty('attemptBinding');
        const accepted = { status: 'accepted', localId: 'message' } as const;
        expect(await send('replacement-session', 'new-send', accepted)).toEqual(accepted);
        expect(row()).toMatchObject({ version: 2, value: { state: 'started', attemptBinding: { sessionId: 'replacement-session' } } });

        const sharedAddress = { ownerAccountId: 'owner', taskId: 'shared-task' };
        const sharedTask = { id: sharedAddress.taskId, about: entryRef, title: 'Shared issue', done: false,
            state: 'unstarted', createdAt: 1, updatedAt: 1 };
        let shared = TaskResourceV1Schema.parse({ ...sharedAddress, version: 4, access: 'edit',
            encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: sharedTask } });
        const resources: TaskResourceClientOptionsV1 = {
            accountId: scope.accountId, requireCurrent() {},
            request: async ({ method, path, body }) => {
                if (path === '/v1/tasks') return { status: 200, body: { tasks: [shared] } };
                if (path.startsWith('/v1/tasks?selection=')) return { status: 200, body: { tasks: [shared], selectionApplied: true } };
                expect(path).toBe('/v1/tasks/owner/shared-task');
                if (method === 'PUT') {
                    const { expectedVersion, content } = TaskResourceMutateRequestV1Schema.parse(body);
                    expect(expectedVersion).toBe(shared.version);
                    shared = { ...shared, version: shared.version + 1, content };
                } else expect(method).toBe('GET');
                return { status: 200, body: shared };
            },
            crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
                openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        };
        const executeShared = async (id: unknown, input: unknown) => {
            if (id !== 'tasks.internal.create' && id !== 'tasks.internal.transition') throw new Error(String(id));
            return executeInternalTaskAction({ actionId: id, input, scope, port, resources, requireCurrent() {},
                createId: () => 'requester-task' });
        };
        const denied = await createContext(collections, undefined, async () => {
            throw new Error('A caller refused by the source must not reach the Task owner');
        }, false, false);
        const sharedContext = await createContext(collections, undefined, executeShared, false, true);
        await expect(invoke(bind('shared-session'), 'denied', denied)).rejects.toMatchObject({ code: 'not_found' });
        const sharedBefore = shared;
        const requesterClaim = await invoke(bind('shared-session'), 'shared-send', sharedContext);
        expect(requesterClaim.taskClaim).toMatchObject({
            task: { ownerAccountId: scope.accountId, taskId: 'requester-task' }, version: 0,
        });
        expect(shared).toEqual(sharedBefore);
        expect(rows.get('todo.requester-task')).toMatchObject({ version: 0, value: {
            state: 'started', attemptBinding: { sessionId: 'shared-session' }, takeReceipt: { requester: 'requester' },
        } });
    });

    it('gives the shared Task to the selected Session and releases only the returned attempt', async () => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const address = { ownerAccountId: 'owner', taskId: 'task-1' };
        const task = { id: address.taskId, title: 'Shared work', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1 };
        const personal = { key: 'todo.task-1', version: 4, value: { ...task, title: 'Personal work' } };
        let resource = TaskResourceV1Schema.parse({ ...address, version: 4, access: 'edit',
            encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: task } });
        const setSharedTask = (value: unknown) => { resource = TaskResourceV1Schema.parse({ ...resource, content: { t: 'plain', v: value } }); };
        let writes = 0;
        let dropTakeReply = true;
        const resources: TaskResourceClientOptionsV1 = {
            accountId: scope.accountId, requireCurrent() {},
            request: async ({ method, path, body }) => {
                if (path === '/v1/tasks/owner/blocker') return { status: 404, body: { error: 'task_not_found' } };
                if (path.startsWith('/v1/tasks?selection=')) {
                    return { status: 200, body: { tasks: [], selectionApplied: true } };
                }
                expect(path).toBe('/v1/tasks/owner/task-1');
                if (method === 'PUT') {
                    if (resource.access === 'view') return { status: 403, body: { error: 'task_access_forbidden' } };
                    const { expectedVersion, content } = TaskResourceMutateRequestV1Schema.parse(body);
                    expect(expectedVersion).toBe(resource.version);
                    writes++;
                    resource = { ...resource, version: resource.version + 1, content };
                    if (dropTakeReply) {
                        dropTakeReply = false;
                        throw new Error('Shared Task write reply lost');
                    }
                } else expect(method).toBe('GET');
                return { status: 200, body: resource };
            },
            crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
                openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        };
        let personalWrites = 0;
        const port = {
            read: async (key: string) => key === personal.key ? personal : { value: null, version: -1 },
            list: async () => [personal],
            mutate: async () => { personalWrites++; throw new Error('Unexpected write to the requester'); },
        };
        const transition = (input: unknown) => executeInternalTaskAction({ actionId: 'tasks.internal.transition',
            input, scope, port, resources, requireCurrent() {}, createId: () => 'unused' });
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker();
        const context = await createContext(collections, invoker, async (id, input) => id === 'tasks.internal.transition'
            ? transition(input)
            : (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input));
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(address.taskId, address.ownerAccountId) };
        const display = { locator: testkitLocator(), scopeLabel: 'Tasks' };
        const start = {
            ...START_INPUT_BASE, entryRef, display, workspaceMode: 'reference_only' as const,
            destination: { kind: 'existing', sessionId: 'recipient', serverId: 'home' } as const,
            finalOpen: 'suppressed' as const, take: { expectedVersion: 4 },
            delivery: { kind: 'send' as const, text: 'Work on this.', idempotencyKey: 'give-shared-task',
                attachments: [{ entryRef, display, title: task.title }] },
        };
        const run = async (input = start) => TriageStartEntrySessionResultV1Schema.parse(await handler(input, context));

        setSharedTask({ ...task, blockedBy: ['blocker'] });
        expect(await run()).toMatchObject({ type: 'linkPending', takeRefusal: 'blocker_unreadable' });
        setSharedTask(task);
        expect(await run({ ...start, take: { expectedVersion: 3 } })).toMatchObject({ type: 'linkPending', takeRefusal: 'task_version_conflict' });
        resource = { ...resource, access: 'view' };
        expect(await run()).toMatchObject({ type: 'linkPending', takeRefusal: 'task_access_forbidden' });
        resource = { ...resource, access: 'edit' };
        expect(writes).toBe(0);
        expect(invoker.callsFor('session.message.send')).toHaveLength(0);

        const taskClaim = { attempt: { sessionId: 'recipient' }, version: 5 };
        expect(await run()).toMatchObject({ type: 'linked', disposition: 'existing', taskClaim });
        expect(resource.content).toMatchObject({ t: 'plain', v: { state: 'started', attemptBinding: taskClaim.attempt } });
        expect(writes).toBe(1);

        const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
        const linkInput = { v: 1, entryRef, display, claimSessionId: 'recipient', take: { expectedVersion: 4 } };
        const caller = { ...context, requestId: start.delivery.idempotencyKey };
        expect(TriageLinkEntryToSessionActionResultV1Schema.parse(await link(linkInput, caller)))
            .toMatchObject({ status: 'linked', taskClaim });
        const oldWriter = await createContext(collections, invoker, async (_id, input) => {
            const answer = await transition(input);
            if (answer.status !== 'applied') return answer;
            const { claimOwnedByCall: _ownership, ...legacy } = answer as typeof answer & { claimOwnedByCall?: true };
            return legacy;
        });
        expect(TriageLinkEntryToSessionActionResultV1Schema.parse(await link(linkInput, { ...oldWriter, requestId: caller.requestId })))
            .toEqual({ v: 1, status: 'linked' });

        // A replay of the same press recovers the version from the owner.
        expect(await run()).toMatchObject({ type: 'linked', taskClaim });
        const messages = invoker.callsFor('session.message.send');
        expect(messages).toHaveLength(2);
        expect(messages[1].input).toEqual(messages[0].input);
        expect(await run({ ...start, take: { expectedVersion: 5 }, delivery: { ...start.delivery, idempotencyKey: 'different-press' } }))
            .toMatchObject({ type: 'linkPending', takeRefusal: 'task_claimed' });
        expect(invoker.callsFor('session.message.send')).toHaveLength(2);
        expect(invoker.callsFor('session.spawn_new')).toHaveLength(0);
        expect(writes).toBe(1);

        const release = { ...address, expectedVersion: taskClaim.version, state: 'unstarted' };
        expect(await transition({ ...release, claim: { kind: 'release', attemptBinding: { sessionId: 'another-attempt' } } }))
            .toMatchObject({ status: 'refused', reason: 'task_claim_lost' });
        expect(await transition({ ...release, claim: { kind: 'release', attemptBinding: taskClaim.attempt } }))
            .toMatchObject({ status: 'applied', scope, todo: { ownerAccountId: address.ownerAccountId, version: 6, state: 'unstarted' } });
        expect(writes).toBe(2);
        expect(personalWrites).toBe(0);
    });

    it('keeps a Take whose answer was lost apart from a refusal, and the same press finds it again', async () => {
        const { collections } = createTestkitCorpusCollections();
        const link = registeredHandler(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('shelves') };
        const input = { v: 1, entryRef, display: { locator: testkitLocator(), scopeLabel: 'Tasks' },
            claimSessionId: 'worker', take: { expectedVersion: 4 } };
        const press = async (answer: unknown) => link(TriageLinkEntryToSessionInputV1Schema.parse(input), {
            ...await createContext(collections, createTestkitActionInvoker({}), async () => answer), requestId: 'one-press' });

        const lost: unknown = await press({ status: 'uncertain', reason: 'task_storage_unavailable' }).catch((error: unknown) => error);
        expect(isActionOutcomeUnknownErrorCodeV1((lost as PluginError).code)).toBe(true);
        for (const answer of [{ status: 'refused', reason: 'task_claimed' }, { status: 'failed', reason: 'task_storage_unavailable' }]) {
            await expect(press(answer)).rejects.toMatchObject({ code: answer.reason });
        }
    });

    it('discloses nothing and starts nothing when the configured source withholds the issue', async () => {
        const { collections } = createTestkitCorpusCollections();
        const calls: unknown[] = [];
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const context = await createContext(collections, invoker, async (id, input) => {
            calls.push(id);
            if (id === 'tasks.internal.create') return { status: 'task_claimed',
                task: { ownerAccountId: 'private-owner', taskId: 'private-task' },
                holder: { sessionId: 'private-session' } };
            return await (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        }, true, false);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const result = await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, workspaceMode: 'reference_only',
            destination: NEW_DESTINATION, finalOpen: 'suppressed',
            take: { kind: 'outside', title: 'Submitted issue title' },
            delivery: { kind: 'send', text: 'Fix the issue.', idempotencyKey: 'blocked', attachments: [] },
        }), context);
        expect(result).toMatchObject({ v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false,
            failure: { codes: ['not_found'], source: { class: 'unknown', code: 'not_found' } } });
        expect(calls).toEqual([]);
    });

    it.each([
        { class: 'transient', code: 'offline', retryable: true },
        { class: 'rateLimit', code: 'rateLimited', retryable: true },
        { class: 'permission', code: 'denied', retryable: false },
    ] as const)('carries the outside source refusal $code before Session creation', async ({ retryable, ...failure }) => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker();
        const context = await createContext(collections, invoker, undefined, true, true);
        const services = { ...context.services, actions: { ...context.services.actions,
            executeAdmittedTargetedOperation: async (_call: unknown, input: { localRef: unknown }) =>
                ({ kind: 'unresolved', localRef: input.localRef, failure }) } };
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const start = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef: testkitEntryRef(), sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            workspaceMode: 'reference_only', destination: NEW_DESTINATION,
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix', idempotencyKey: 'press', attachments: [] },
        });
        expect(TriageStartEntrySessionResultV1Schema.parse(await handler(start, { ...context, services })))
            .toMatchObject({ type: 'workspacePreparationFailed', reason: retryable ? 'failed' : 'refused',
                retryable, failure: { codes: [failure.code], source: failure } });
        expect(invoker.calls).toEqual([]);
    });

    it('declines a pending outside Take approval and returns the unused Session', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const context = await createContext(collections, invoker, async (id, input) => {
            if (id === 'tasks.internal.create') return {
                kind: 'approval_request_created', artifactId: 'take-approval', actionId: id,
            };
            return await (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        }, true, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const start = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef: testkitEntryRef({ kindId: 'issue' }), sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            workspaceMode: 'reference_only', destination: NEW_DESTINATION,
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix', idempotencyKey: 'press', attachments: [] },
        });
        expect(TriageStartEntrySessionResultV1Schema.parse(await handler(start, context))).toMatchObject({
            type: 'linkPending', sessionId: 'session-a', outsideTake: { status: 'refused', reason: 'approvalRequired' },
        });
        expect(invoker.callsFor('session.message.send')).toEqual([]);
    });

    it('reopens after delivery settled with the tracker offline and the Task returned', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        let online = true;
        let taken = false;
        let returned = false;
        let opens = 0;
        const context = await createContext(collections, invoker, async (id, input) => {
            if (id === 'tasks.internal.create') {
                if (returned) throw new Error('an open retry must not take again');
                taken = true;
                return { status: 'applied', scope: { serverId: 'server-a', accountId: 'account-a' },
                    todo: { id: 'outside-task', version: 1 } };
            }
            if (id === 'session.open' && ++opens === 1) throw new Error('Unable to open the Session');
            return await (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        }, true, true);
        const get = context.services.actions.executeAdmittedTargetedOperation;
        const services = { ...context.services, actions: { ...context.services.actions,
            executeAdmittedTargetedOperation: (...args: Parameters<typeof get>) => {
                if (!online) throw new Error('an open retry must not read the tracker');
                return get(...args);
            } } };
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const start = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef: testkitEntryRef({ kindId: 'issue' }), sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            workspaceMode: 'reference_only', destination: NEW_DESTINATION,
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix', idempotencyKey: 'press', attachments: [] },
        });
        const first = TriageStartEntrySessionResultV1Schema.parse(await handler(start, { ...context, services }));
        expect(first).toMatchObject({ type: 'openPending', sessionId: 'session-a', delivery: 'accepted' });
        if (first.type !== 'openPending' || first.delivery !== 'accepted') throw new Error('Expected only the open to fail');
        expect(taken).toBe(true);
        returned = true;
        online = false;
        expect(TriageStartEntrySessionResultV1Schema.parse(await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...start, resume: { phase: 'openPending', sessionId: first.sessionId, disposition: first.disposition,
                delivery: first.delivery, taskClaim: first.taskClaim },
        }), { ...context, services }))).toMatchObject({ type: 'opened', sessionId: first.sessionId });
        expect(invoker.callsFor('session.message.send')).toHaveLength(1);
    });

    it('preserves the unavailable encryption key refusal before an encrypted guest starts work', async () => {
        const { collections } = createTestkitCorpusCollections();
        const blocked = new PluginError({ code: 'requester_account_material_unavailable', effectAttempted: false });
        const invoker = createTestkitActionInvoker();
        const context = await createContext({
            ...collections,
            sourceInstances: { ...collections.sourceInstances, query: async () => { throw blocked; } },
        }, invoker, undefined, false, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        await expect(handler(TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef: testkitEntryRef(), sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            workspaceMode: 'reference_only', destination: NEW_DESTINATION, finalOpen: 'suppressed',
            take: { kind: 'outside', title: 'The issue' },
            delivery: { kind: 'send', text: 'Fix the issue.', idempotencyKey: 'encrypted-guest', attachments: [] },
        }), { ...context, requesterAccount: { accountId: 'encrypted-guest' } })).rejects.toBe(blocked);
        expect(invoker.calls).toEqual([]);
    });

    it('starts a Task that somebody holds in a new Session with the text of the configured Task start, once', async () => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const old = { sessionId: 'old-helper' };
        let row: AccountJsonKvRow = { key: 'todo.task-1', version: 4, value: { id: 'task-1', title: 'Gift card codes', done: false,
            state: 'started', attemptBinding: old, claimedAt: 1, createdAt: 1, updatedAt: 1 } };
        const port = {
            read: async (key: string) => key === row.key ? row : { value: null, version: -1 }, list: async () => [row],
            mutate: async ([next]: readonly AccountJsonKvRow[]) => {
                row = { ...next!, version: next!.version + 1 };
                return { success: true as const, results: [row] };
            },
        };
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess(), spawnSuccess()] });
        let actions: readonly TriageActionV1[] = [];
        const context = await createContext(collections, invoker, async (id, input, options) => {
            if (id === 'tasks.internal.read' || id === 'tasks.internal.transition') {
                return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {}, createId: () => 'unused', ...options });
            }
            if (typeof id === 'object') return { v: 1, availability: 'parsed', actions, revision: 'r1' };
            return (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input);
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', scope.accountId) };
        const display = { locator: testkitLocator(), scopeLabel: 'Tasks' };
        const run = async () => TriageStartEntrySessionResultV1Schema.parse(await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE, entryRef, display, workspaceMode: 'repository',
            destination: { ...NEW_DESTINATION, materialization: { kind: 'selectedProject', directory: '/workspaces/example' } },
            finalOpen: 'suppressed', take: { expectedVersion: 4, replaceAttempt: old },
            delivery: { kind: 'send', configuredText: true, idempotencyKey: 'give-1', attachments: [] },
        }), context));

        // Without that text nothing starts and the old hold stands.
        expect(await run()).toMatchObject({ type: 'creationFailed', failureCode: 'instruction_unavailable' });
        expect(invoker.callsFor('session.spawn_new')).toHaveLength(0);
        expect(row).toMatchObject({ version: 4, value: { attemptBinding: old } });

        const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(({ actionId }) => actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
        actions = [{ ...fix, target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Work on it and commit.', delivery: 'compose' } }];
        expect(await run()).toMatchObject({ type: 'linked', delivery: 'accepted' });
        expect(JSON.stringify(invoker.callsFor('session.spawn_new').concat(invoker.callsFor('session.message.send')))).toContain('Work on it and commit.');
        expect(row).toMatchObject({ version: 5, value: { state: 'started' } });
        expect((row.value as { attemptBinding: unknown }).attemptBinding).not.toEqual(old);
    });

    it('arbitrates Fix presses from two mounted views, quiet links, and replay after a lost reply', async () => {
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        let scans = 0;
        let release!: () => void;
        const scanned = new Promise<void>(resolve => { release = resolve; });
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => {
                const snapshot = [...rows.values()];
                if (++scans === 2) release();
                await scanned;
                return snapshot;
            },
            mutate: async (mutations: readonly AccountJsonKvRow[]) => {
                const errors = mutations.flatMap(row => {
                    const current = rows.get(row.key) ?? { key: row.key, value: null, version: -1 };
                    return current.version === row.version ? [] : [current];
                });
                if (errors.length) return { success: false as const, errors };
                return { success: true as const, results: mutations.map(row => {
                    const committed = { ...row, version: row.version + 1 };
                    rows.set(row.key, committed);
                    return committed;
                }) };
            },
        };
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess({ sessionId: 'link-only-session' }),
            spawnSuccess(), spawnSuccess({ sessionId: 'session-b' })] });
        let taskId = 0;
        const sent: unknown[] = [];
        let firstDispatch: Awaited<ReturnType<NonNullable<ComposerAttachmentRuntime['resolveForDispatchV2']>>> | undefined;
        let firstInput: PluginActionInputById['session.message.send'] | undefined;
        let firstRequest: ComposerAttachmentResolveRequestV2 | undefined;
        const runtimes = new Map<string, ComposerAttachmentRuntime>();
        TRIAGE_PLUGIN.activate({
            actions: { register() {} }, resources: { registerDynamicResource() {} },
            backgroundServices: { register() {} }, hooks: { register() {} },
            composerAttachments: { register(id: string, runtime: ComposerAttachmentRuntime) { runtimes.set(id, runtime); } },
        } as unknown as PluginApi);
        const resolve = runtimes.get(TRIAGE_ENTRY_ATTACHMENT_LOCAL_ID_V1)?.resolveForDispatchV2;
        if (!resolve) throw new Error('Triage attachment resolver is not registered');
        let taskReads = 0;
        let exactTaskReads = 0;
        const spawned = new Map<string, object>();
        const context: PluginInvocationContext = await createContext(collections, invoker, async (id, input) => {
            if (id === 'tasks.internal.read') exactTaskReads++;
            if (id === 'tasks.internal.list' && !PLUGIN_ACTION_INPUT_SCHEMAS['tasks.internal.list'].parse(input).parent) {
                taskReads++;
            }
            if (id === 'tasks.internal.create' || id === 'tasks.internal.list' || id === 'tasks.internal.read'
                || id === 'tasks.internal.transition') return executeInternalTaskAction({
                actionId: id, input, scope,
                port, requireCurrent() {}, createId: () => `task-${++taskId}`,
            });
            const execute = invoker.execute as (id: unknown, value: unknown) => Promise<unknown>;
            if (id === 'session.spawn_new') {
                const key = (input as { creationKey: string }).creationKey;
                const prior = spawned.get(key);
                if (prior !== undefined) return { ...prior, disposition: 'rejoined' };
                const result = await execute(id, input);
                if (typeof result === 'object' && result !== null) spawned.set(key, result);
                return result;
            }
            if (id === 'session.message.send') {
                const request = PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'].parse(input);
                if (typeof request.sessionId !== 'string' || request.idempotencyKey === undefined) {
                    throw new Error('Expected the start to address the new Session with a message key');
                }
                if (sent.some(value => {
                    const previous = value as typeof request;
                    return previous.sessionId === request.sessionId && previous.idempotencyKey === request.idempotencyKey;
                })) return { status: 'alreadyAccepted', localId: 'pending-local-id' };
                sent.push(request);
                if (firstInput === undefined) {
                    firstInput = request;
                    const dispatchContext = { ...context, scope: { kind: 'session' as const, sessionId: request.sessionId },
                        session: { id: request.sessionId } };
                    firstRequest = { scope: dispatchContext.scope, localId: request.idempotencyKey,
                        attachments: (request.attachments ?? []).map((draft, index) => ({
                            instanceId: String(index), key: draft.value.key, value: draft.value.value,
                        })) };
                    firstDispatch = await resolve(firstRequest, dispatchContext);
                }
            }
            return execute(id, input);
        }, true, true, undefined, true);
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const start = { ...START_INPUT_BASE, entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            display: TESTKIT_LINK_DISPLAY, workspaceMode: 'reference_only',
            destination: NEW_DESTINATION, finalOpen: 'suppressed',
            delivery: { kind: 'send', text: 'Fix the issue.', idempotencyKey: 'first', attachments: [] },
        };
        const take = { kind: 'outside', title: 'The issue' };
        const { delivery: _delivery, ...quietStart } = start;
        expect(await handler(TriageStartEntrySessionInputV1Schema.parse({ ...quietStart,
            destination: { ...NEW_DESTINATION, creationKey: 'link-only' },
        }), context)).toMatchObject({ type: 'linked' });
        expect(taskReads + exactTaskReads).toBe(0);
        expect(rows.size).toBe(0);
        expect(sent).toEqual([]);

        const results: unknown[] = [];
        const inputs: TriageStartEntrySessionInputV1[] = [];
        let pressKey = 0;
        const controllers = [0, 1].map(index => createTriageEntrySessionStartController({
            executeAction: async (action, input) => {
                if (typeof action === 'string' || action.localId !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    throw new Error('Expected the Fix press to call the registered start Action');
                }
                const request = TriageStartEntrySessionInputV1Schema.parse(input);
                inputs[index] = request;
                return results[index] = await handler(request, context);
            },
        } as TriageStartHostV1, { mintCreationKey: () => `press-${++pressKey}` }));
        try {
            for (const controller of controllers) controller.getSnapshot().start({
                action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
                    profileId: null, workspaceMode: 'reference_only',
                    target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix the issue.' } },
                fixButton: 'button',
                entryRef, display: TESTKIT_LINK_DISPLAY, sourceInstance: testkitConfiguredInstance().instance,
                presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The issue', scopeLabel: 'Tracker' }),
                settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } }, workflowSubject: 'issue',
            });
            await Promise.all(controllers.map(controller => controller.waitForSettled().finally(release)));
        } finally { controllers.forEach(controller => controller.dispose()); }
        expect(inputs).toMatchObject([{ take }, { take }]);
        expect(spawned.size).toBe(3); // Includes the earlier link-only Session.
        const winner = results.findIndex(result => ['opened', 'linked'].includes((result as { type: string }).type));
        const winningResult = results[winner];
        const loser = results.find(result => (result as { type: string }).type === 'linkPending');
        const task = [...rows.values()].find(row => row.key !== 'todo.index')!;
        expect(rows.size).toBe(2);
        expect(sent).toHaveLength(1);
        expect(winningResult).toMatchObject({ taskClaim: { task: { ownerAccountId: 'requester', taskId: task.key.slice(5) } } });
        expect(loser).toMatchObject({ type: 'linkPending', outsideTake: { status: 'task_claimed',
            task: { ownerAccountId: 'requester', taskId: task.key.slice(5) },
            holder: { sessionId: (winningResult as { sessionId: string }).sessionId } } });
        const unused = (loser as { sessionId: string }).sessionId;
        const winningSessionId = (winningResult as { sessionId: string }).sessionId;
        expect(unused).not.toBe(winningSessionId);
        expect(await readLinkRows(collections, unused)).toHaveLength(1);
        const winningStart = TriageStartEntrySessionResultV1Schema.parse(winningResult);
        if (!('taskClaim' in winningStart) || winningStart.taskClaim === undefined) throw new Error('Expected the winning claim');
        const winnerClaim = winningStart.taskClaim;
        // The reply did not reach the caller. Repeat the request without any resume receipt.
        expect(await handler(inputs[winner], context)).toMatchObject({
            type: 'opened', sessionId: winningSessionId,
            taskClaim: { attempt: winnerClaim.attempt, version: winnerClaim.version, task: winnerClaim.task }, delivery: 'alreadyAccepted',
        });
        expect([...rows.values()].find(row => row.key === task.key)).toEqual(task);
        expect(rows.size).toBe(2);
        expect(sent).toHaveLength(1);
        expect(await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...start, take, delivery: { ...start.delivery, idempotencyKey: 'next-press' },
            destination: { kind: 'existing', sessionId: winningSessionId },
        }), context)).toMatchObject({
            type: 'linked', sessionId: winningSessionId,
            taskClaim: { attempt: winnerClaim.attempt, version: winnerClaim.version, task: winnerClaim.task }, delivery: 'accepted',
        });
        expect(sent).toHaveLength(2);
        expect(await handler(TriageStartEntrySessionInputV1Schema.parse({
            ...start, take, delivery: { ...start.delivery, idempotencyKey: 'next-press' },
            destination: { kind: 'existing', sessionId: winningSessionId },
            resume: { phase: 'openPending', sessionId: winningSessionId, disposition: 'existing', taskClaim: winnerClaim },
        }), context)).toMatchObject({
            type: 'linked', delivery: 'alreadyAccepted',
            taskClaim: { attempt: winnerClaim.attempt, version: winnerClaim.version, task: winnerClaim.task },
        });
        expect([...rows.values()].find(row => row.key === task.key)).toEqual(task);
        expect(rows.size).toBe(2);

        expect(firstInput?.message).toBe('Fix the issue.');
        expect(firstInput?.attachments?.map(draft => draft.value.presentation?.label)).toEqual(['The issue', 'The issue']);
        const taskLines = `task ${winnerClaim.task.taskId} in Happier tasks\nstate: In progress\ntitle: The issue`;
        expect(taskReads).toBe(0);

        const forgedResume = TriageStartEntrySessionInputV1Schema.parse({
            ...start, take, delivery: { ...start.delivery, idempotencyKey: 'forged' },
            destination: { kind: 'existing', sessionId: unused },
            resume: { phase: 'openPending', sessionId: unused, disposition: 'existing',
                taskClaim: { task: winnerClaim.task, version: winnerClaim.version, attempt: { sessionId: unused } } },
        });
        expect(await handler(forgedResume, context)).toMatchObject({ type: 'linkPending', sessionId: unused });
        expect(sent).toHaveLength(2);

        const dispatched = firstRequest;
        if (!dispatched) throw new Error('Expected the Fix dispatch request');
        const nativeTask = await getInternalTask({ v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured,
            localRef: internalTaskLocalRefV1(winnerClaim.task.taskId) }, context as unknown as TriageDataActionContext);
        if (nativeTask.kind !== 'present') throw new Error('Expected the attached Task to resolve');
        const nativeContext = projectTriageDispatchContext({
            entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...nativeTask.localRef },
            snapshot: nativeTask.snapshot, locator: nativeTask.locator,
        });
        expect(nativeContext).toBe(taskLines);
        const readContext = (attachment: NonNullable<typeof firstDispatch>['attachments'][number] | undefined) => {
            if (attachment?.status !== 'ready' || attachment.context === undefined) throw new Error('Expected ready context');
            return attachment.context;
        };
        const issueContext = (ref: typeof entryRef) => projectTriageDispatchContext({
            entryRef: ref, snapshot: testkitSnapshot(), locator: testkitLocator(),
        });
        const firstIssueContext = issueContext(entryRef);
        expect(firstDispatch?.attachments).toHaveLength(2);
        expect(readContext(firstDispatch?.attachments[0])).toBe(firstIssueContext);
        expect(readContext(firstDispatch?.attachments[1])).toContain(nativeContext);
        const issueAttachments = dispatched.attachments.slice(0, 1);
        const dispatch = (sessionId: string, attachments = issueAttachments) => {
            const scope = { kind: 'session' as const, sessionId };
            return resolve({ scope, localId: dispatched.localId, attachments }, { ...context, scope, session: { id: sessionId } });
        };
        expect((await dispatch(unused)).attachments).toEqual([
            { instanceId: '0', status: 'ready', context: firstIssueContext },
        ]);
        const beforeRun = taskReads;
        const { session: _session, ...withoutSession } = context;
        const runScope = { kind: 'execution_run' as const, executionRunId: 'run-a' };
        expect((await resolve({ ...dispatched, scope: runScope, attachments: issueAttachments }, { ...withoutSession, scope: runScope })).attachments)
            .toEqual([{ instanceId: '0', status: 'ready', context: firstIssueContext }]);
        expect(taskReads).toBe(beforeRun);

        const secondRef = testkitEntryRef({ kindId: 'issue', entryId: '18' });
        const batch = [dispatched.attachments[0]!, { instanceId: 'second', key: deriveTriageComposerEntryAttachmentKey(secondRef),
            value: { v: 1, entryRef: secondRef, sourceInstance: testkitConfiguredInstance().instance } }];
        expect((await dispatch(winningSessionId, batch)).attachments).toEqual([
            { instanceId: '0', status: 'ready', context: firstIssueContext },
            { instanceId: 'second', status: 'ready', context: issueContext(secondRef) },
        ]);
        expect(taskReads).toBe(0);
    });

    it.each(['machine_target_not_current', 'machine_manage_required'] as const)(
        'keeps the settled Fix as an unsent draft when launch refuses %s', async code => {
            const { collections } = createTestkitCorpusCollections();
            const seeds: unknown[] = [];
            const nativeActions: unknown[] = [];
            const context = await createContext(collections, undefined, async (id) => {
                nativeActions.push(id);
                if (id !== 'session.spawn_new') throw new Error(`Unexpected native action: ${String(id)}`);
                return { type: 'error', retryable: false, code: 'spawn_failed',
                    launchError: { kind: 'launch_error', code, message: 'Machine admission refused' } };
            });
            const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
            const entryRef = testkitEntryRef({ kindId: 'pull-request' });
            const controller = createTriageEntrySessionStartController({
                executeAction: async (_action, input) => handler(TriageStartEntrySessionInputV1Schema.parse(input), context),
                version: () => ({ methods: ['openNewSession'] }),
                openNewSession: async (seed: unknown) => { seeds.push(seed); },
            } as TriageStartHostV1);
            try {
                await controller.getSnapshot().resolveAndStart(async () => ({
                    kind: 'ready',
                    request: {
                        action: { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['pullRequest'],
                            profileId: null, workspaceMode: 'reference_only',
                            target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Fix this PR.' } },
                        fixButton: 'button',
                        entryRef, display: TESTKIT_LINK_DISPLAY, sourceInstance: testkitConfiguredInstance().instance,
                        presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The PR', scopeLabel: 'Tracker' }),
                        settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspaces/example' } },
                        workflowSubject: 'pullRequest',
                    },
                }));
                await controller.waitForSettled();
                expect(nativeActions).toEqual(['session.spawn_new']);
                expect(seeds).toEqual([expect.objectContaining({ prompt: 'Fix this PR.', agentTarget: TESTKIT_SPAWN_REQUEST.agentTarget,
                    placement: { kind: 'exactTarget', ...TESTKIT_SPAWN_REQUEST.executionTarget, directory: '/workspaces/example' } })]);
                expect(await readLinkRows(collections, 'session-a')).toEqual([]);
            } finally { controller.dispose(); }
        });

    it.each(['open', 'missing'] as const)('refuses a waiting Task with a blocker that is %s before creating a Session', async kind => {
        const graph = await graphFixture();
        try {
            const parent = graph.rows.get('todo.other')!;
            const blockerId = kind === 'open' ? 'destination' : 'missing';
            parent.value = { ...graph.readStored('other'), group: true, blockedBy: [blockerId] };
            const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
            const { collections } = createTestkitCorpusCollections();
            const context = await createContext(collections, invoker, async (id, input) =>
                id === 'tasks.internal.read' || id === 'tasks.internal.transition'
                    ? graph.invoke(id, input)
                    : (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input));
            const input = {
                v: 1, entryRef: graph.ref('old'), display: { locator: testkitLocator(), scopeLabel: 'Tasks' },
                workspaceMode: 'reference_only', finalOpen: 'suppressed',
                destination: NEW_DESTINATION, take: { expectedVersion: 1 },
            } as const;
            const start = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
            const refused = TriageStartEntrySessionResultV1Schema.parse(await start(input, context));

            expect(invoker.callsFor('session.spawn_new')).toHaveLength(0);
            expect(refused).toMatchObject({
                type: 'creationFailed', failureCode: kind === 'open' ? 'blocker_not_terminal' : 'blocker_unreadable',
            });

            graph.rows.set(`todo.${blockerId}`, { version: 1,
                value: { ...graph.readStored('destination'), id: blockerId, state: 'completed', done: true } });
            expect(TriageStartEntrySessionResultV1Schema.parse(await start(input, context))).toMatchObject({ type: 'linked' });
            expect(invoker.callsFor('session.spawn_new')).toHaveLength(1);
            expect(graph.readStored('old').attemptBinding?.sessionId).toBe('session-a');
        } finally {
            await graph.kit.dispose();
        }
    });

    it.each(['start', 'hand over', 'give to an existing draft'] as const)('reports a paused Task when asked to %s', async operation => {
        const graph = await graphFixture();
        try {
            const row = graph.rows.get('todo.old')!;
            const previousAttempt = { sessionId: 'earlier-session', runId: 'earlier-run' };
            const task = graph.readStored('old');
            row.value = { ...task, hold: { at: 2, by: { kind: 'person', accountId: graph.viewer.accountId } },
                ...(operation === 'start' ? {} : { state: 'started', claimedAt: 1, attemptBinding: previousAttempt }) };
            const entryRef = graph.ref('old');
            const display = { locator: testkitLocator(), scopeLabel: 'Tasks' };
            const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
            const { collections } = createTestkitCorpusCollections();
            const context = await createContext(collections, invoker, async (id, input) =>
                id === 'tasks.internal.read' || id === 'tasks.internal.transition'
                    ? graph.invoke(id, input)
                    : (invoker.execute as (id: unknown, value: unknown) => Promise<unknown>)(id, input));
            const existing = operation === 'give to an existing draft';
            const result = await registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1)({
                v: 1, entryRef, display, workspaceMode: 'reference_only', finalOpen: 'suppressed',
                destination: existing ? { kind: 'existing', sessionId: 'recipient' } : NEW_DESTINATION,
                take: { expectedVersion: row.version, ...(existing ? {} : { base: { kind: 'default' } }), ...(operation === 'start' ? {} : { replaceAttempt: previousAttempt }) },
                ...(existing ? { takeKey: 'give-to-session' } : { delivery: {
                    kind: 'send', text: 'Work on this.', idempotencyKey: NEW_DESTINATION.creationKey,
                    attachments: [{ entryRef, display, title: task.title }],
                } }),
            }, context);
            expect(TriageStartEntrySessionResultV1Schema.parse(result)).toMatchObject(existing
                ? { type: 'linkPending', sessionId: 'recipient', takeRefusal: 'on_hold' }
                : { type: 'creationFailed', failureCode: 'on_hold' });
            expect(invoker.callsFor('session.spawn_new')).toHaveLength(0);
            expect(invoker.callsFor('session.message.send')).toHaveLength(0);
            expect(graph.rows.get('todo.old')?.version).toBe(1);
        } finally {
            await graph.kit.dispose();
        }
    });

    it('never removes a link while starting a Session', async () => {
        // Destructive-by-default guard for the untouched case: the unlink writer
        // now ships beside the start, and a start that reached it would silently
        // drop a relationship the user established from another device.
        const { collections } = createTestkitCorpusCollections();
        const entryRef = testkitEntryRef();
        await linkEntryToSession({
            collections,
            entryRef,
            display: TESTKIT_LINK_DISPLAY,
            sessionId: 'session-b',
            nowMs: 1_760_000_900_000,
        });
        const deletions: string[] = [];
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);

        await handler({
            ...START_INPUT_BASE,
            entryRef,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
        }, await createContext({
            ...collections,
            sessionLinks: {
                ...collections.sessionLinks,
                delete: async (rowId: string, options?: unknown) => {
                    deletions.push(rowId);
                    return await collections.sessionLinks.delete(rowId, options as never);
                },
            },
        }, invoker));

        expect(deletions).toEqual([]);
        expect(await readLinkRows(collections, 'session-b')).toHaveLength(1);
    });
});

describe('the registered formal Review transition', () => {
    it.each([
        'improve', 'review', 'refused', 'standalone', 'explicit', 'unrelated', 'at work', 'in the chosen Session',
        'ready for review', 'colleague', 'unreadable', 'multiple links', 'incomplete links', 'task choices',
        'refusal before launch', 'no Review run', 'unknown Review launch', 'failed give back',
        'dismissed link', 'unreadable issue', 'incomplete explicit link', 'uncertain Take',
        'started then refused in the same Session', 'unknown then refused in the same Session',
        'shared with me', 'my Session on a shared Task', 'paused shared Task', 'work in a job', 'finished Task',
    ] as const)('takes the linked issue before sending work for %s', async mode => {
        const { collections } = createTestkitCorpusCollections();
        const then = mode === 'review' ? undefined : 'improve';
        const request = formalReviewInput(then === undefined ? {} : { then });
        const issue = { ...request.review.entryRef, kindId: 'issue', entryId: 'linked-issue' };
        const otherIssue = { ...issue, entryId: 'other-issue' };
        const worker = { sessionId: mode === 'in the chosen Session' || mode === 'my Session on a shared Task'
            ? request.sessionId : 'fixing-session' };
        const events: string[] = [];
        const scope = { serverId: 'home', accountId: 'requester' };
        const rows = new Map<string, AccountJsonKvRow>();
        const port: AccountJsonKvCollectionPort = {
            read: async key => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
                rows.set(key, { key, value, version: version + 1 });
                return { key, version: version + 1 };
            }) }),
        };
        const paused = mode === 'paused shared Task';
        const shared = paused || mode === 'shared with me' || mode === 'my Session on a shared Task';
        const child = mode === 'work in a job';
        const colleague = mode === 'colleague' || mode === 'shared with me' || child;
        const cleanRefusal = mode === 'refusal before launch' || mode === 'no Review run' || mode === 'failed give back';
        const secondStart = mode === 'started then refused in the same Session' || mode === 'unknown then refused in the same Session';
        const firstUnknown = mode === 'unknown then refused in the same Session';
        const failsLaunch = cleanRefusal || mode === 'unknown Review launch' || firstUnknown;
        const incomplete = mode === 'incomplete links' || mode === 'incomplete explicit link';
        const explicit = mode === 'explicit' || mode === 'incomplete explicit link' || mode === 'at work';
        let visibleResource: unknown;
        const resources: TaskResourceClientOptionsV1 | undefined = shared ? {
            accountId: scope.accountId, requireCurrent() {},
            request: async ({ method, path }) => {
                expect(method).toBe('GET');
                if (path === '/v1/tasks') return { status: 200, body: { tasks: [visibleResource] } };
                expect(path).toBe('/v1/tasks/owner/first-task');
                return { status: 200, body: visibleResource };
            },
            crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
                openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        } : undefined;
        const take = (createId: string, input: unknown, inventory?: TaskResourceClientOptionsV1) => executeInternalTaskAction({
            actionId: 'tasks.internal.create', input, scope, requireCurrent() {}, createId: () => createId, port,
            ...(inventory === undefined ? {} : { resources: inventory }),
        });
        const storage = !incomplete ? collections : {
            ...collections,
            sessionLinks: {
                ...collections.sessionLinks,
                query: async (...args: Parameters<typeof collections.sessionLinks.query>) => {
                    if (args[0].index === CORPUS_SESSION_LINKS_INDEX_ID.bySession) {
                        throw new PluginError({ code: 'permission_denied' });
                    }
                    return collections.sessionLinks.query(...args);
                },
            },
        };
        const linkedIssueContext = await createContext(storage, undefined, async (id, value) => {
            if (id === 'tasks.internal.transition') {
                if (mode === 'failed give back') return { status: 'refused', reason: 'task_version_conflict' };
                return executeInternalTaskAction({
                    actionId: id, input: value, scope, port, requireCurrent() {}, createId: () => 'unused',
                });
            }
            if (id === 'tasks.internal.list') return executeInternalTaskAction({
                actionId: id, input: value, scope, port, requireCurrent() {}, createId: () => 'unused',
            });
            if (id === 'session.status.get') {
                expect(value).toEqual(worker);
                if (mode === 'unreadable') throw new PluginError({ code: 'session_unavailable' });
                const level = colleague ? 'edit' : 'owner';
                return SessionStatusActionResultV1Schema.parse({ session: {
                    id: worker.sessionId, createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null,
                    archivedAt: null, effectiveAccess: { v: 1, level,
                        sources: level === 'owner' ? [{ kind: 'owner' }] : [{ kind: 'direct', shareId: 'share' }],
                        capabilities: projectLegacySessionAccessCapabilitiesV1({ level }),
                    },
                } });
            }
            expect(id).toBe('tasks.internal.create');
            expect(value).toMatchObject({ fields: { about: issue, title: testkitSnapshot().title },
                claim: { kind: 'take', attemptBinding: { sessionId: request.sessionId } } });
            if (mode === 'refused') return { status: 'refused', reason: 'permission_denied' };
            if (mode === 'uncertain Take') throw new PluginError({ code: 'action_outcome_unknown' });
            return take('improved-task', value, resources);
        }, true, mode !== 'unreadable issue');
        const issueOrigin = explicit || mode === 'unrelated';
        if (explicit) {
            const display = { title: 'Linked', scopeLabel: 'Tracker' };
            expect(await setFixPullRequest({ collections, entryRef: issue, displayAtMark: display,
                fixPullRequest: request.review.entryRef, fixPullRequestWorkflowSubject: 'pullRequest',
                linked: true, displayAtLink: display, nowMs: 1 })).toEqual({ status: 'linked' });
        }
        if (mode !== 'unrelated' && mode !== 'standalone') {
            const refs = [request.review.entryRef, issue, ...(
                explicit || mode === 'multiple links' ? [otherIssue] : [])];
            for (const entryRef of refs) {
                expect(await linkEntryToSession({ collections, entryRef, sessionId: worker.sessionId,
                    display: TESTKIT_LINK_DISPLAY, nowMs: 1 })).toMatchObject({ status: 'linked' });
            }
        }
        if (mode === 'dismissed link') {
            expect(await setFixPullRequest({ collections, entryRef: issue,
                displayAtMark: { title: 'Linked', scopeLabel: 'Tracker' },
                fixPullRequest: request.review.entryRef, linked: false, nowMs: 2 })).toEqual({ status: 'unlinked' });
        }
        let reviewCalls = 0;
        const context = createFormalReviewContext({ events, collections: storage, linkedIssueContext,
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            ...(then === undefined ? {} : { expectedReviewInputs: { then } }),
            ...(failsLaunch || secondStart ? { startReview: () => {
                expect(rows.get('todo.improved-task')?.value).toMatchObject({
                    state: 'started', attemptBinding: { sessionId: request.sessionId },
                });
                if (secondStart && ++reviewCalls === 1 && !firstUnknown) return reviewStartFanout({
                    'engine-a': 'started', 'engine-b': 'started',
                });
                if (mode === 'no Review run') return reviewStartFanout({
                    'engine-a': 'unavailable', 'engine-b': 'unavailable',
                });
                if (mode === 'unknown Review launch' || (firstUnknown && reviewCalls === 1)) throw new PluginError({ code: 'action_outcome_unknown' });
                throw new PluginError({ code: 'workspace_unavailable', effectAttempted: false });
            } } : {}),
        });
        const occupied = mode === 'at work' || mode === 'in the chosen Session' || mode === 'ready for review' || mode === 'colleague' || mode === 'unreadable';
        if (occupied || mode === 'task choices' || shared || child || mode === 'finished Task') {
            const first = await take('first-task', { fields: { title: 'The issue', about: issue },
                claim: { kind: 'take', attemptBinding: worker, takeKey: 'first' } });
            if (first.status !== 'applied') throw new Error('Expected the old worker to take the issue');
            if (paused) {
                expect(await executeInternalTaskAction({
                    actionId: 'tasks.internal.edit', scope, requireCurrent() {}, createId: () => 'unused', port,
                    input: { taskId: first.todo.id, expectedVersion: first.todo.version, fields: { hold: {} } },
                })).toMatchObject({ status: 'applied' });
            }
            if (shared || child) {
                const row = rows.get('todo.first-task');
                if (!row || typeof row.value !== 'object' || row.value === null) throw new Error('Missing Task row');
                if (child) {
                    const job = await executeInternalTaskAction({
                        actionId: 'tasks.internal.create', scope, requireCurrent() {}, createId: () => 'old-job', port,
                        input: { fields: { title: 'Deliver the fix' } },
                    });
                    expect(job).toMatchObject({ status: 'applied' });
                    // A stored child still carries its original Session claim after moving into a job.
                    rows.set('todo.first-task', { ...row, value: { ...row.value, parentId: 'old-job' } });
                } else {
                    visibleResource = TaskResourceV1Schema.parse({
                        ownerAccountId: 'owner', taskId: first.todo.id,
                        version: row.version, access: 'view', encryptionMode: 'plain', encryptedDataKey: null,
                        content: { t: 'plain', v: row.value },
                    });
                }
            }
            if (mode === 'finished Task') {
                expect(await executeInternalTaskAction({
                    actionId: 'tasks.internal.transition', scope, requireCurrent() {}, createId: () => 'unused', port,
                    claimant: worker, input: { taskId: first.todo.id, expectedVersion: first.todo.version,
                        state: 'completed', claim: { kind: 'result', report: 'Finished.' } },
                })).toMatchObject({ status: 'applied', todo: { done: true } });
            }
            if (mode === 'ready for review') {
                expect(await executeInternalTaskAction({
                    actionId: 'tasks.internal.transition', scope, requireCurrent() {}, createId: () => 'unused', port,
                    claimant: worker, input: { taskId: first.todo.id, expectedVersion: first.todo.version,
                        state: 'ready_for_review', claim: { kind: 'result', report: 'Fixed in the pull request.' } },
                })).toMatchObject({ status: 'applied' });
            }
            if (mode === 'task choices') {
                // Older data can contain several Tasks about the same issue.
                const original = rows.get('todo.first-task')!;
                rows.set('todo.other-task', { ...original, key: 'todo.other-task',
                    value: { ...first.todo, id: 'other-task', title: 'Other Task' } });
            }
        }
        const before = structuredClone(rows);
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        const input = TriageStartPullRequestReviewInputV1Schema.parse({ ...request, ...(issueOrigin ? {
            fixIssue: { entryRef: issue, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID },
        } : {}) });
        const result = handler(input, { ...context, requestId: 'first-review' });
        if (secondStart) {
            if (firstUnknown) await expect(result).rejects.toMatchObject({ code: 'action_outcome_unknown' });
            else await expect(result).resolves.toMatchObject({ status: 'accepted' });
            const claimed = structuredClone(rows.get('todo.improved-task'));
            expect(claimed?.value).toMatchObject({ state: 'started', attemptBinding: { sessionId: request.sessionId } });
            await expect(handler(input, { ...context, requestId: 'second-review' })).rejects.toMatchObject({
                code: 'workspace_unavailable', data: { effectAttempted: false },
            });
            expect(rows.get('todo.improved-task')).toEqual(claimed);
            return;
        }
        const held = colleague || mode === 'unreadable' || mode === 'at work';
        if (paused) {
            await expect(result).rejects.toMatchObject({ code: 'on_hold', data: { effectAttempted: false } });
        } else if (held) {
            await expect(result).rejects.toMatchObject({ code: 'task_claimed', data: { effectAttempted: false,
                details: mode === 'at work'
                    ? { take: { status: 'task_claimed', holder: worker }, openHolder: true }
                    : { status: 'task_claimed', holder: worker } } });
        } else if (failsLaunch) {
            const code = mode === 'unknown Review launch' ? 'action_outcome_unknown'
                : mode === 'no Review run' ? 'review_engine_unavailable' : 'workspace_unavailable';
            await expect(result).rejects.toMatchObject({ code });
            if (mode === 'failed give back') await expect(result).rejects.toMatchObject({
                data: { diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'task_version_conflict' })]) },
            });
        } else if (mode === 'uncertain Take') {
            await expect(result).rejects.toMatchObject({ code: 'action_outcome_unknown' });
            const error = await result.catch(error => error);
            expect(error.data).not.toHaveProperty('effectAttempted');
        } else if (mode === 'task choices') {
            await expect(result).rejects.toMatchObject({ code: 'task_choices', data: { effectAttempted: false,
                details: { status: 'task_choices', choices: expect.arrayContaining([
                    expect.objectContaining({ task: { ownerAccountId: 'requester', taskId: 'first-task' } }),
                    expect.objectContaining({ task: { ownerAccountId: 'requester', taskId: 'other-task' } }),
                ]) } } });
        } else if (mode === 'incomplete explicit link') {
            await expect(result).rejects.toMatchObject({ code: 'permission_denied', data: { effectAttempted: false } });
        } else if (mode === 'unrelated') {
            await expect(result).rejects.toMatchObject({ code: 'sourceUnavailable' });
        } else if (mode === 'refused') {
            await expect(result).rejects.toMatchObject({ code: 'permission_denied', data: { effectAttempted: false } });
        } else {
            await expect(result).resolves.toMatchObject({ status: 'accepted' });
        }
        const taking = occupied || shared || child || failsLaunch || mode === 'finished Task' || mode === 'improve'
            || mode === 'explicit' || mode === 'refused' || mode === 'task choices' || mode === 'uncertain Take';
        const sends = !held && !paused && mode !== 'incomplete explicit link' && mode !== 'task choices' && mode !== 'unrelated' && mode !== 'refused' && mode !== 'uncertain Take';
        expect(events.filter(event => event === 'tasks.internal.create' || event === 'session.status.get' || event === 'review.start'))
            .toEqual([
                ...(taking ? ['tasks.internal.create'] : []),
                ...(held ? ['session.status.get'] : []),
                ...(sends ? ['review.start'] : []),
            ]);
        if (cleanRefusal && mode !== 'failed give back') {
            expect(rows.get('todo.improved-task')?.value).toMatchObject({ state: 'unstarted', about: issue });
            expect(rows.get('todo.improved-task')?.value).not.toHaveProperty('attemptBinding');
        } else if (mode === 'improve' || mode === 'explicit' || failsLaunch || mode === 'finished Task') {
            expect(rows.get('todo.improved-task')?.value).toMatchObject({
                state: 'started', about: issue, attemptBinding: { sessionId: request.sessionId },
            });
        } else {
            expect(rows).toEqual(before);
        }
    });

    it('retains pinned Changes for a report-only person Review without launching executable work', async () => {
        const records = createInMemoryReviewRecordPortV1();
        const person = { kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'requested-person' }, required: true };
        const scmRequests: ScmComparisonCaptureInput[] = [];
        const h = await createTriagePullRequestReviewActionTestkit({ executeReview: async raw => {
            const data = ReviewStartInputSchema.parse(raw);
            const response = await dispatchReviewDispatch2({ actionId: 'review.start', data, parsed: { data },
                ctx: { surface: 'ui', defaultSessionId: 'session-a', defaultSessionMachineId: TESTKIT_SELECTED_WORKSPACE.machineId },
                deps: { reviewRecords: () => records }, workflowSessionScope: null,
                // Authenticated reviewer HTTP and SCM transports are system boundaries;
                // the registered PR Action, Review preparation and Artifact codec remain real.
                executeHostChild: async (action, input) => {
                    if (action === 'scm.diffSummary.capture') {
                        scmRequests.push(ScmComparisonCaptureInputSchema.parse(input));
                        return { ok: true, result: { success: true, comparison: REVIEW_COMPARISON,
                            metadata: { source: REVIEW_COMPARISON.source, sourceKey: REVIEW_COMPARISON.id },
                            page: { totalFiles: REVIEW_COMPARISON.inventory.files.length, nextCursor: null } } };
                    }
                    if (action !== REVIEW_HUMAN_ACTION_IDS_V1.setReviewers) throw new Error(`Unexpected executable work: ${action}`);
                    const request = ReviewReviewersSetInputV1Schema.parse(input);
                    return { ok: true, result: ReviewHumanActionStateV1Schema.parse({
                        reviewId: request.reviewId, roundOrdinal: request.roundOrdinal,
                        requests: [{ id: 'human-request', roundOrdinal: request.roundOrdinal,
                            principal: person.principal, required: true, needsAccess: false }], verdicts: [],
                        needsYou: { reviewId: request.reviewId, roundOrdinal: request.roundOrdinal, reason: 'review_needs_you',
                            needsYou: true, requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true },
                    }) };
                },
                startExecutionRunWithSelection: async () => { throw new Error('Person Review must not launch an Agent'); },
            });
            if (!response?.ok) throw new Error(JSON.stringify(response));
            return response.result;
        } });
        const result = TriageStartPullRequestReviewResultV1Schema.parse(await h.invoke(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
            TriageStartPullRequestReviewInputV1Schema.parse({ v: 1, sessionId: 'session-a', review: formalReviewInput().review,
                comparisonSource: REVIEW_COMPARISON_SOURCE,
                reviewInput: { reviewers: [person], instructions: 'Check ownership and all supplied prices.' },
            })));
        expect(result.status).toBe('accepted');
        if (result.status !== 'accepted' || !result.review) throw new Error('Expected a retained human Review');
        expect(h.events).toContain('review.start');
        expect(h.events).not.toContain('tasks.internal.create');
        expect(h.events).not.toContain('tasks.internal.transition');
        const stored = await records.read(result.review.reviewId);
        expect(stored?.rounds).toEqual([expect.objectContaining({ ordinal: 1, state: 'completed', reviewerIds: [], runs: [],
            comparisonId: REVIEW_COMPARISON.id, comparisonCapture: {
                target: { kind: 'machine', machineId: TESTKIT_SELECTED_WORKSPACE.machineId },
                input: { sessionId: 'session-a', cwd: formalReviewInput().review.repositoryPath,
                    source: REVIEW_COMPARISON_SOURCE, comparisonId: REVIEW_COMPARISON.id },
            },
        })]);
        expect(scmRequests).toEqual([expect.objectContaining({
            comparisonId: REVIEW_COMPARISON.id, source: REVIEW_COMPARISON_SOURCE, projection: { kind: 'index' },
        })]);
        expect(h.captureInputs).toHaveLength(1);
        expect(h.verifyInputs).toHaveLength(1);
    });

    it.each([false, true])('admits the selected-PR composition without a prepared comparison (walkthrough=%s)', async walkthrough => {
        const reviews: unknown[] = [];
        const h = await createTriagePullRequestReviewActionTestkit({ executeReview: async input => {
            reviews.push(input);
            return TESTKIT_REVIEW_WORKFLOW_RECEIPT;
        } });
        const reviewers = [{ kind: 'person', principal: { kind: 'account', accountId: 'requested-person' }, required: true }];
        const reviewInput = { reviewers, instructions: 'Ask this person to review the selected PR',
            ...(walkthrough ? { outputs: ['walkthrough'], narrator: { engineId: 'engine-a' } } : {}) };
        const request = {
            v: 1, sessionId: 'session-a', review: formalReviewInput().review, reviewInput,
            comparisonSource: REVIEW_COMPARISON_SOURCE,
        };
        const result = await h.invoke(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
            TriageStartPullRequestReviewInputV1Schema.parse(request));
        expect(TriageStartPullRequestReviewResultV1Schema.parse(result)).toMatchObject({ status: 'accepted' });
        expect(h.verifyInputs).toHaveLength(1);
        expect(h.captureInputs).toHaveLength(1);
        expect(reviews).toEqual([expect.objectContaining({ reviewers,
            sessionId: 'session-a', scope: 'changes', cwd: formalReviewInput().review.repositoryPath,
            scmPullRequestReviewScope: expect.objectContaining({ observed: TESTKIT_OBSERVED_REVISION }),
            comparisonId: REVIEW_COMPARISON.id, source: REVIEW_COMPARISON_SOURCE,
        })]);
        if (!walkthrough) {
            expect(reviews[0]).not.toHaveProperty('narrator');
            expect(ReviewStartInputSchema.parse(reviews[0]).comparisonId).toBe(REVIEW_COMPARISON.id);
        }
    });

    it.each([
        ['https://github.com/example/repository/pull/17', 'closed'],
        ['17', 'merged'],
    ] as const)('prepares manual PR %s at the exact observed head even when %s', async (pullRequest, prState) => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: { repository: 'example/repository', prState } });
        const result = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', {
            ...await h.resolveManualInput(pullRequest),
        }));
        expect(result).toMatchObject({ status: 'prepared', review: {
            workspace: TESTKIT_SELECTED_WORKSPACE, pullRequest: { number: 17 },
            observed: { headSha: TESTKIT_OBSERVED_REVISION.headSha },
        }, comparisonId: 'c'.repeat(64) });
        expect(h.prepareInputs).toHaveLength(1);
    });

    it('surfaces an unreadable checkout for both numeric resolution and URL preparation', async () => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {
            factsFailure: { success: false, errorCode: 'COMMAND_TIMEOUT', error: 'Repository status timed out' },
        } });
        const refusal = { code: 'COMMAND_TIMEOUT', message: 'Repository status timed out', data: { effectAttempted: false } };
        await expect(h.resolveManualInput(17)).rejects.toMatchObject(refusal);
        const input = await h.resolveManualInput('https://github.com/example/repository/pull/17');
        await expect(h.invoke('entries/prepare-pull-request-review-v1', input)).rejects.toMatchObject(refusal);
        expect(h.prepareInputs).toEqual([]);
    });

    it.each([
        ['outside a Git repository', { isRepo: false }],
        ['in a Git repository with no recognized forge', { remotes: [{ name: 'origin', fetchUrl: 'git@forge.example:team/repo.git' }] }],
    ] as const)('uses the explicit GitHub fallback and refuses a bare number %s', async (_label, manualCheckout) => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout });
        await expect(h.resolveManualInput(17)).rejects.toMatchObject({ code: 'invalid_input',
            details: { field: 'repository', reason: 'repository_needed' } });
        const input = await h.resolveManualInput('example/repository#17');
        await expect(h.invoke('entries/prepare-pull-request-review-v1', input)).rejects.toMatchObject({ code: 'repositoryMismatch' });
        expect(h.prepareInputs).toEqual([]);
    });

    it.each(['example/repository', 'other/repository'] as const)('checks the checkout of a Session on a local-only Home (%s)', async repository => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: { repository, localHome: true } });
        const input = await h.resolveManualInput('https://github.com/example/repository/pull/17');
        const result = h.invoke('entries/prepare-pull-request-review-v1', input);
        if (repository === 'example/repository') {
            await expect(result).resolves.toMatchObject({ status: 'prepared', review: { workspace: TESTKIT_SELECTED_WORKSPACE } });
        } else {
            await expect(result).rejects.toMatchObject({ code: 'repositoryMismatch' });
            expect(h.prepareInputs).toEqual([]);
        }
    });

    it.each([
        ['by number on a server below a path', 'https://code.example.test:9531/gitlab', 'https://code.example.test:9531/gitlab/example/repository', undefined],
        ['on gitlab.com', 'https://gitlab.com', 'https://gitlab.com/example/repository', undefined],
        ['on a server below a path', 'https://code.example.test/gitlab', 'https://code.example.test/gitlab/example/repository', undefined],
        ['compared on another server', 'https://gitlab.com', 'https://other.example.test/example/repository', 'invalid_input'],
        ['compared outside the server path', 'https://code.example.test/gitlab', 'https://code.example.test/example/repository', 'invalid_input'],
        ['compared in another project', 'https://gitlab.com', 'https://gitlab.com/example/other', 'invalid_input'],
        ['with a changed head', 'https://gitlab.com', 'https://gitlab.com/example/repository', 'invalid_input'],
    ] as const)('prepares a manual GitLab merge request %s', async (label, deployment, comparisonRepository, refusal) => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {
            repository: 'example/repository', gitlab: { deployment, comparisonRepository } } });
        const reference = label === 'by number on a server below a path' ? '17' : `${deployment}/example/repository/-/merge_requests/17`;
        const input = await h.resolveManualInput(reference);
        if (input.comparisonSource.kind !== 'pullRequest') throw new Error('Expected a merge request comparison');
        const result = h.invoke('entries/prepare-pull-request-review-v1', label !== 'with a changed head' ? input : { ...input,
            comparisonSource: { ...input.comparisonSource, locator: { ...input.comparisonSource.locator, headOid: '3'.repeat(40) } } });
        if (refusal === undefined) await expect(result).resolves.toMatchObject({ status: 'prepared' });
        else await expect(result).rejects.toMatchObject({ code: refusal });
        expect(h.prepareInputs).toHaveLength(refusal === undefined ? 1 : 0);
    });

    it.each([
        ['2', 'qd-lab/checkout'],
        ['qd-lab/pantry#2', 'qd-lab/pantry'],
    ])('resolves manual GitLab merge request shorthand %s on the checkout deployment', async (reference, repository) => {
        const deployment = 'https://code.example.test:9531/gitlab';
        const url = `${deployment}/${repository}/-/merge_requests/2`;
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {
            repository: 'qd-lab/checkout', gitlab: { deployment, comparisonRepository: `${deployment}/qd-lab/checkout` },
        }, resolveManualResourceNumber: resource => resource.kind === 'pullRequest' && resource.url === url ? '2' : undefined });
        await expect(h.invoke(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, kind: 'pullRequestForSession', reference, sessionId: 'session-a',
        })).resolves.toMatchObject({ kind: 'resolved', entryRef: { entryId: '2' }, locator: { webUrl: url } });
    });

    it('prepares an upstream PR from a fork checkout with the upstream remote configured', async () => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {
            repository: 'contributor/fork', remotes: [
                { name: 'origin', fetchUrl: 'https://github.com/contributor/fork.git' },
                { name: 'upstream', fetchUrl: 'git@github.com:example/repository.git' },
            ],
        } });
        const input = await h.resolveManualInput('https://github.com/example/repository/pull/17');
        await expect(h.invoke('entries/prepare-pull-request-review-v1', input)).resolves.toMatchObject({ status: 'prepared' });
        expect(h.prepareInputs).toEqual([expect.objectContaining({ entryRef: input.entryRef, workspace: TESTKIT_SELECTED_WORKSPACE })]);
    });

    it('names the missing repository remote and refuses Prepare before source workspace mutation', async () => {
        const h = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {
            repository: 'contributor/fork', remotes: [
                { name: 'origin', fetchUrl: 'https://github.com/contributor/fork.git' },
                { name: 'upstream', fetchUrl: 'git@other.example:example/repository.git' },
            ],
        } });
        const input = await h.resolveManualInput('https://github.com/example/repository/pull/17');
        await expect(h.invoke('entries/prepare-pull-request-review-v1', input)).rejects.toMatchObject({
            code: 'repositoryMismatch', message: expect.stringContaining('remote for example/repository'),
        });
        expect(h.prepareInputs).toEqual([]);
    });

    it('retains the provider code and remedy when reauthorization fails before preparation', async () => {
        const failure = { class: 'authentication' as const, code: 'plugin_connected_account_unavailable',
            detail: 'Reconnect the source account in PRs & Issues.' };
        const h = await createTriagePullRequestReviewActionTestkit({
            manualCheckout: { repository: 'example/repository' },
            rejectPreparation: () => ({ kind: 'unavailable', reason: 'account', failure }),
        });
        await expect(h.invoke('entries/prepare-pull-request-review-v1', await h.resolveManualInput())).rejects.toMatchObject({
            code: failure.code, message: failure.detail,
            data: { effectAttempted: false, details: { kind: 'unavailable', reason: 'account', failure } },
        });
        expect(h.prepareInputs).toEqual([]);
        expect(h.captureInputs).toEqual([]);
    });

    it.each([
        ['the forge refusal', { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'refused',
            failureCause: { phase: 'scm.comparison.source', errorClass: null, errorCode: 'plugin_connected_account_unavailable', httpStatus: null } },
        'plugin_connected_account_unavailable'],
        ['a moved head', { success: true, metadata: REVIEW_COMPARISON_METADATA, comparison: { ...REVIEW_COMPARISON,
            endpoints: { ...REVIEW_COMPARISON.endpoints, after: '3'.repeat(40) } } }, 'revisionMismatch'],
    ])('names %s when the prepared comparison cannot be verified', async (_label, captured, code) => {
        const h = await createTriagePullRequestReviewActionTestkit({
            manualCheckout: { repository: 'example/repository' }, captureComparison: () => captured,
        });
        await expect(h.invoke('entries/prepare-pull-request-review-v1', await h.resolveManualInput())).rejects.toMatchObject({ code });
        expect(h.captureInputs).toHaveLength(1);
    });

    it('prepares distinct occurrence PR targets through one saved source, Account and workspace selection', async () => {
        const h = await createTriagePullRequestReviewActionTestkit();
        const savedBytes = JSON.stringify(h.savedInput);
        for (const number of [17, 18]) {
            h.setPullRequestNumber(number);
            const entryRef = { ...h.savedInput.request.entryRef, entryId: String(number) };
            const comparisonSource = { ...h.savedInput.reviewTarget.comparisonSource,
                locator: { ...h.savedInput.reviewTarget.comparisonSource.locator, number } };
            const result = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', {
                ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
                reviewTarget: { entryRef, lastKnownLocator: h.savedInput.request.lastKnownLocator, comparisonSource },
            }));
            expect(result).toMatchObject({ status: 'prepared', review: {
                entryRef, instance: h.savedInput.request.instance, workspace: h.savedInput.request.workspace,
                pullRequest: { number }, observed: { headSha: TESTKIT_OBSERVED_REVISION.headSha },
            }, comparisonSource });
            expect(h.prepareInputs.at(-1)).toMatchObject({ entryRef,
                instance: { instance: h.savedInput.request.instance.instance },
                workspace: h.savedInput.request.workspace });
            expect(h.executionOptions.at(-1)).toMatchObject({
                expectedSelectedConnectedAccountRef: h.savedInput.prepareReviewWorkspaceSelection.credentialRef,
            });
            expect(h.captureInputs.at(-1)).toMatchObject({ source: comparisonSource });
            expect(JSON.stringify(h.savedInput)).toBe(savedBytes);
        }
        expect(h.prepareInputs).toHaveLength(2);
    });

    it.each(['admitted repository', 'different repository', 'different repository scope', 'missing witness', 'moved head'] as const)(
        'prepares a PR-free Event setup only for its accepted occurrence (%s)', async mode => {
            const h = await createTriagePullRequestReviewActionTestkit();
            h.setPullRequestNumber(18);
            const { request: saved, prepareReviewWorkspaceSelection: selected } = h.savedInput;
            const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' };
            const request = { kind: 'eventSource', instance: saved.instance, repository,
                repositoryScope: saved.entryRef.collisionScope, workspace: saved.workspace };
            const raw = selected.input as { instance: JsonValue };
            const prepareReviewWorkspaceSelection = { ...selected,
                input: { ...request, instance: raw.instance } };
            const reviewTarget = { ...h.savedInput.reviewTarget,
                entryRef: { ...saved.entryRef, entryId: '18', ...(mode === 'different repository scope'
                    ? { collisionScope: 'github:99' } : {}) },
                comparisonSource: { ...h.savedInput.reviewTarget.comparisonSource,
                    locator: { ...h.savedInput.reviewTarget.comparisonSource.locator, number: 18 } } };
            const expectedHeadSha = TESTKIT_OBSERVED_REVISION.headSha;
            if (mode === 'moved head') {
                h.setRevision({ ...TESTKIT_OBSERVED_REVISION, headSha: 'd'.repeat(40) });
            }
            const result = await h.invoke('entries/prepare-pull-request-review-v1', {
                v: 1, request, prepareReviewWorkspaceSelection,
                sessionId: h.savedInput.sessionId, reviewTarget, expectedHeadSha,
            }, {
                caller: { kind: 'automationRun', runId: 'run-1', automationId: 'automation-1',
                    cause: { kind: 'trigger', triggerKind: 'pluginEvent' } } as PluginInvocationContext['caller'],
                readAcceptedWorkflowTriggerEventValue: path => {
                    if (mode === 'missing witness') return undefined;
                    if (path[0] === 'reviewTarget') return reviewTarget;
                    if (path.length === 1 && path[0] === 'pullRequest') return {
                        baseRepository: mode === 'different repository' ? { ...repository, repository: 'different/repository' } : repository,
                    };
                    return undefined;
                },
            });
            if (mode === 'admitted repository') {
                expect(result).toMatchObject({ status: 'prepared', review: {
                    entryRef: reviewTarget.entryRef, instance: saved.instance, workspace: saved.workspace,
                    pullRequest: { number: 18 }, observed: { headSha: expectedHeadSha },
                } });
                expect(h.executionOptions.at(-1)).toMatchObject({
                    expectedSelectedConnectedAccountRef: selected.credentialRef,
                });
            } else {
                expect(result).toMatchObject({ status: 'refused',
                    reason: mode === 'missing witness' ? 'workflowTriggerWitnessUnavailable'
                        : mode === 'different repository' || mode === 'different repository scope' ? 'sourceMismatch' : 'revisionMismatch',
                });
                expect(h.prepareInputs).toEqual([]);
                if (mode !== 'moved head') expect(h.events).toEqual([]);
            }
        },
    );

    it.each(['manual', 'event', 'direct', 'different endpoint'] as const)(
        'uses the retained file index for a large pull request (%s)', async mode => {
            const first = TESTKIT_PULL_REQUEST_INVENTORY.files[0]!;
            const comparison = { ...REVIEW_COMPARISON, inventory: { state: 'complete' as const, reasons: [], files: [
                { ...first, path: 'generated/output.txt', evidence: { state: 'available' as const,
                    unifiedDiff: 'x'.repeat(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES) } },
                { ...first, path: 'src/feature.ts' },
            ] } };
            const requests: ScmComparisonCaptureInput[] = [];
            const reviews: unknown[] = [];
            const h = await createTriagePullRequestReviewActionTestkit({
                manualCheckout: { repository: 'example/repository' },
                baseRules: { ignorePaths: ['generated/**'] },
                captureComparison: raw => {
                    const request = ScmComparisonCaptureInputSchema.parse(raw);
                    requests.push(request);
                    if (requests.length > 1) expect(request.comparisonId).toBe(comparison.id);
                    const captured = mode === 'different endpoint' && request.comparisonId
                        ? { ...comparison, endpoints: { ...comparison.endpoints, after: 'd'.repeat(40) } } : comparison;
                    return projectCapturedComparison({ comparison: captured,
                        metadata: { source: comparison.source, sourceKey: comparison.id } },
                    request.projection && { ...request.projection, limit: 1 });
                },
                executeReview: async raw => { reviews.push(raw); return TESTKIT_REVIEW_WORKFLOW_RECEIPT; },
            });
            const start = (review: import('./entrySessionProtocol.js').TriageStartPullRequestReviewInputV1['review'], comparisonId?: string) =>
                h.invoke(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, TriageStartPullRequestReviewInputV1Schema.parse({
                    ...formalReviewInput(), review, comparisonSource: REVIEW_COMPARISON_SOURCE,
                    ...(comparisonId === undefined ? {} : { comparisonId }),
                }));
            if (mode === 'direct') {
                await expect(start(formalReviewInput().review)).resolves.toMatchObject({ status: 'accepted' });
            } else {
                const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(mode === 'manual'
                    ? await h.invoke('entries/prepare-pull-request-review-v1', await h.resolveManualInput())
                    : await h.invoke('entries/prepare-pull-request-review-v1', {
                        ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
                        ruleOccurrence: { baseRef: 'main', author: { kind: 'human' }, draft: false },
                    }, {
                        caller: { kind: 'automationRun', runId: 'run-1', automationId: 'automation-1',
                            cause: { kind: 'trigger', triggerKind: 'pluginEvent' } } as PluginInvocationContext['caller'],
                        readAcceptedWorkflowTriggerEventValue: () => h.savedInput.reviewTarget,
                    }));
                if (mode === 'different endpoint') {
                    expect(prepared).toMatchObject({ status: 'refused', reason: 'revisionMismatch' });
                    expect(reviews).toEqual([]);
                    return;
                }
                expect(prepared).toMatchObject({ status: 'prepared', comparisonId: comparison.id,
                    review: mode === 'event' ? { selectedPaths: ['src/feature.ts'] } : {} });
                if (prepared.status !== 'prepared') throw new Error('Expected prepared pull request');
                await expect(start(prepared.review, prepared.comparisonId)).resolves.toMatchObject({ status: 'accepted' });
            }
            expect(reviews).toEqual([expect.objectContaining({ comparisonId: comparison.id })]);
            expect(requests.map(request => request.projection)).toEqual(mode === 'event'
                ? [{ kind: 'index' }, { kind: 'index', cursor: 1 }] : [{ kind: 'index' }]);
        });

    it('does not record a Review skip when the saved Prepare source is unavailable', async () => {
        const h = await createTriagePullRequestReviewActionTestkit({ baseRules: { baseRefs: ['release/*'] } });
        const { prepareReviewWorkspaceSelection: selected, reviewTarget } = h.savedInput;
        const result = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', {
            ...h.savedInput,
            prepareReviewWorkspaceSelection: {
                ...selected,
                selection: {
                    ...selected.selection,
                    contributor: {
                        ...selected.selection.contributor,
                        sourceCustody: { kind: 'development', registeredRootId: 'retired-source-root' },
                    },
                },
            },
            expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
            ruleOccurrence: { baseRef: 'feature/relay-v2', author: { kind: 'human' }, draft: false },
        }));
        expect(result).toMatchObject({ status: 'unavailable', reason: 'contributor_unavailable' });
        expect(await readReviewOutcome({ collections: h.collections, entryRef: reviewTarget.entryRef })).toEqual({});
    });

    it('records a skipped Prepare on the entry for the judged head and the Automation that asked', async () => {
        const caller = { kind: 'automationRun' as const, runId: 'run-1', automationId: 'automation-review-prs', cause: { kind: 'event' } };
        const h = await createTriagePullRequestReviewActionTestkit({ baseRules: { baseRefs: ['release/*'] }, caller });
        const result = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', {
            ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha,
            ruleOccurrence: { baseRef: 'feature/relay-v2', author: { kind: 'human' }, draft: false },
        }));
        expect(result).toMatchObject({ status: 'skipped', reason: 'baseRef' });
        expect(await readReviewOutcome({ collections: h.collections, entryRef: h.savedInput.reviewTarget.entryRef })).toEqual({
            reviewSkip: { headSha: TESTKIT_OBSERVED_REVISION.headSha, reason: 'baseRef',
                rules: { baseRefs: ['release/*'], baseRevision: TESTKIT_OBSERVED_REVISION.baseSha, provenance: { baseRefs: 'baseCommit' } },
                occurrence: { baseRef: 'feature/relay-v2', authorKind: 'human' }, automationId: 'automation-review-prs' },
        });
    });

    it('admits an editable PR composition through the canonical Review owner and retains its keyed receipt', async () => {
        const reviews: unknown[] = [];
        const h = await createTriagePullRequestReviewActionTestkit({ executeReview: async raw => {
            // Exercise the same strict JSON codec as the SDK Action transport.
            reviews.push(normalizeStrictJsonValue(raw));
            return { intent: 'review', sessionId: 'session-a', results:
                reviewReviewerIdsForStartV1(ReviewStartInputSchema.parse(raw)).map(key => ({
                    key, ok: true, result: { runId: `run-${key}` },
                })) };
        } });
        const prepared = await h.invoke('entries/prepare-pull-request-review-v1', { ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha });
        const parsed = TriagePreparePullRequestReviewResultV1Schema.parse(prepared);
        if (parsed.status !== 'prepared') throw new Error('Expected prepared PR');
        const reviewInput = { reviewers: [
            { kind: 'engine', engineId: 'engine-a', modelId: 'model-one' },
            { kind: 'engine', engineId: 'engine-a', modelId: 'model-two' },
        ], instructions: 'My editable review composition', outputs: ['walkthrough'] };
        const answer = await h.invoke(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, {
            v: 1, sessionId: 'session-a', review: parsed.review,
            reviewInput: { ...reviewInput, cwd: '/another-repository', scope: 'repository', comparisonId: 'another-comparison',
                source: { kind: 'workingTree', area: 'both' } },
            comparisonId: parsed.comparisonId, comparisonSource: parsed.comparisonSource,
        });
        expect(TriageStartPullRequestReviewResultV1Schema.parse(answer)).toMatchObject({ status: 'accepted',
            reviewResult: { intent: 'review', results: reviewReviewerIdsForStartV1(ReviewStartInputSchema.parse(reviewInput)).map(key => ({ key })) } });
        expect(h.captureInputs).toHaveLength(1);
        expect(h.verifyInputs).toHaveLength(1);
        expect(reviews).toEqual([expect.objectContaining({ ...reviewInput,
            sessionId: 'session-a', changeType: 'committed', scope: 'changes', cwd: parsed.review.repositoryPath,
            scmPullRequestReviewScope: expect.objectContaining({ observed: parsed.review.observed }),
        })]);
        expect(reviews[0]).not.toHaveProperty('comparisonId', 'another-comparison');
        expect(reviews[0]).toMatchObject({ comparisonId: parsed.comparisonId, source: parsed.comparisonSource });
    });

    it.each(['composition', 'chooser'])('preserves an admitted steps Workflow receipt instead of claiming its reviewers already started (%s)', async mode => {
        const receipt = TESTKIT_REVIEW_WORKFLOW_RECEIPT;
        const review = receipt.reviewRound;
        const h = await createTriagePullRequestReviewActionTestkit({ executeReview: async () => receipt });
        const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', { ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha }));
        if (prepared.status !== 'prepared') throw new Error('Expected prepared PR');
        const answer = await h.invoke(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, {
            v: 1, sessionId: 'session-a', review: prepared.review,
            ...(mode === 'chooser' ? { reviewInput: { reviewers: reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']), instructions: 'Review the pinned PR' } }
                : { comparisonId: prepared.comparisonId, reviewInput: { reviewers: [{ kind: 'engine', engineId: 'engine-a' }],
                instructions: 'Review the pinned PR',
                steps: [{ kind: 'review', reviewers: [{ kind: 'engine', engineId: 'engine-a' }], instructions: 'Review the pinned PR' }] } }),
        });
        expect(TriageStartPullRequestReviewResultV1Schema.parse(answer)).toEqual({ v: 1, status: 'accepted', reviewResult: receipt, review });
        expect(await readAdmittedReview({ collections: h.collections, entryRef: prepared.review.entryRef })).toEqual(review);
        expect(h.events.filter(event => event === 'review.start')).toHaveLength(1);
    });

    it('refuses Account-data bindings before source verification or SCM review execution', async () => {
        const input = formalReviewInput();
        const review = { ...input.review, instance: { ...input.review.instance, binding: {
            purpose: input.review.instance.binding.purpose, source: 'accountData' as const,
        } } };
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({ ...input, review }, createFormalReviewContext({
            expectedReview: review, verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'scopeRefused' });
        expect(events).toEqual([]);
    });

    it('starts a native-bound selected PR review with service metadata and no account substitute', async () => {
        const input = formalReviewInput();
        const review = { ...input.review, instance: { ...input.review.instance, binding: {
            purpose: input.review.instance.binding.purpose, source: 'native' as const,
            service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
        } } };
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({ ...input, review }, createFormalReviewContext({
            expectedReview: review, verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, events: [],
        }))).resolves.toMatchObject({ status: 'accepted' });
    });

    it('relays a selected Saved Secret reference without letting host selection replace the PR review intent', async () => {
        const events: string[] = [];
        const secretReferenceOverlay = {
            v: 1, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } },
        };
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler(formalReviewInput({
            secretReferenceOverlay, sessionId: 'other-session', changeType: 'all', base: { kind: 'none' },
            comparisonId: 'unselected-comparison', scmPullRequestReviewScope: { pullRequest: { number: 18 } },
        }), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            expectedReviewInputs: { secretReferenceOverlay }, events,
        }))).resolves.toMatchObject({ status: 'accepted' });
        expect(events).not.toContain('scm.diffSummary.capture');
    });

    it('carries the canonical single-engine Team selection and matching Session-binding consent', async () => {
        const events: string[] = [];
        const teamCredentialModel = {
            kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
            expectedResourceRevision: 4, agentTargetKey: 'backend:codex', modelId: 'review-model', deliveryMode: 'brokered',
        };
        const teamCredentialSessionBindingConsent = {
            v: 1, sessionId: 'session-a', teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 4,
        };
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler(formalReviewInput({ reviewers: reviewReviewersForEngineIdsV1(['codex']),
            teamCredentialModel, teamCredentialSessionBindingConsent,
        }), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, events,
            expectedEngineIds: ['codex'], expectedReviewInputs: { teamCredentialModel, teamCredentialSessionBindingConsent },
            reviewStartResult: reviewStartFanout({ codex: 'started' }),
        }))).resolves.toEqual({ v: 1, status: 'accepted', reviewResult: reviewStartFanout({ codex: 'started' }) });
    });

    it('rejects malformed launch selection, a credential value, or invalid Team consent before capture', async () => {
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        for (const reviewInput of [
            null, 'not-a-selection', [],
            formalReviewInput({ secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7, value: 'untrusted-value' } } } }).reviewInput,
            formalReviewInput({ teamCredentialSessionBindingConsent: { v: 1, sessionId: 'session-a', teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 4 } }).reviewInput,
        ]) {
            const events: string[] = [];
            await expect(handler({
                ...formalReviewInput(), comparisonSource: REVIEW_COMPARISON_SOURCE, reviewInput,
            }, createFormalReviewContext({
                verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, events,
                captureResult: { success: true, comparison: REVIEW_COMPARISON },
                expectedReviewInputs: { outputs: ['walkthrough'], comparisonId: REVIEW_COMPARISON.id },
            }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'reviewRejected' });
            expect(events).toEqual([]);
        }
    });

    it('rejects unknown narrator authority through the canonical review schema before effects', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({
            ...formalReviewInput({ outputs: ['walkthrough'], narrator: { engineId: 'engine-a', hiddenModel: 'unselected-model' } }),
            comparisonSource: REVIEW_COMPARISON_SOURCE,
        }, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'reviewRejected' });
        expect(events).toEqual([]);
    });

    it.each([false, true])('refuses a different PR number before comparison capture (walkthrough=%s)', async walkthrough => {
        const events: string[] = [];
        const comparisonSource = { ...REVIEW_COMPARISON_SOURCE, locator: { ...REVIEW_COMPARISON_SOURCE.locator, number: 18 } };
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({
            ...formalReviewInput(walkthrough ? { outputs: ['walkthrough'] } : {}),
            comparisonSource,
        }, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            captureResult: { success: true, comparison: { ...REVIEW_COMPARISON, source: comparisonSource } },
            expectedComparisonSource: comparisonSource,
            expectedReviewInputs: { outputs: ['walkthrough'], comparisonId: REVIEW_COMPARISON.id }, events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'scopeRefused' });
        expect(events).not.toContain('scm.diffSummary.capture');
        expect(events).not.toContain('review.start');
    });

    it('captures pinned PR evidence before requesting one named narrator through canonical review admission', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        const narrator = { engineId: 'engine-a' };
        await expect(handler({
            ...formalReviewInput({ outputs: ['walkthrough'], narrator }),
            comparisonSource: REVIEW_COMPARISON_SOURCE,
        }, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            captureResult: { success: true, comparison: REVIEW_COMPARISON, metadata: REVIEW_COMPARISON_METADATA },
            expectedReviewInputs: { outputs: ['walkthrough'], narrator, comparisonId: REVIEW_COMPARISON.id, source: REVIEW_COMPARISON_SOURCE },
            events,
        }))).resolves.toMatchObject({ status: 'accepted' });
        expect(events).toEqual([
            'source.readCurrent', 'source.dispose', 'source.verifyReviewWorkspace',
            'scm.diffSummary.capture', 'review.start',
        ]);
    });

    it('refuses narration when capture returns a different PR endpoint, without starting reviewers', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({
            ...formalReviewInput({ outputs: ['walkthrough'] }),
            comparisonSource: REVIEW_COMPARISON_SOURCE,
        }, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            captureResult: {
                success: true, metadata: REVIEW_COMPARISON_METADATA,
                comparison: { ...REVIEW_COMPARISON, endpoints: { ...REVIEW_COMPARISON.endpoints, after: 'd'.repeat(40) } },
            }, events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'revisionMismatch' });
        expect(events).not.toContain('review.start');
    });

    it('refuses narration when the captured base-tip witness moved even though merge base and head still match', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler({
            ...formalReviewInput({ outputs: ['walkthrough'] }), comparisonSource: REVIEW_COMPARISON_SOURCE,
        }, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            captureResult: { success: true, metadata: REVIEW_COMPARISON_METADATA, comparison: { ...REVIEW_COMPARISON, pullRequest: { baseOid: 'd'.repeat(40) } } }, events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'revisionMismatch' });
        expect(events).not.toContain('review.start');
    });

    it('shares the confirmed daemon review owner across mounted and automated callers', () => {
        const action = declaredAction(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        expect(action.surfaces).toEqual(['ui', 'agent', 'mcp', 'cli', 'plugin']);
        expect(action.execution).toEqual({ target: 'daemon' });
        expect(action.dangerLevel).toBe('writesLocal');
    });

    it.each([TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1])(
        'keeps source workspace preparation observable under the containing %s invocation', (actionId) => {
            expect(declaredAction(actionId)).toMatchObject({
                execution: { target: 'daemon' },
                operation: { version: 1, visibility: 'activity', progress: 'reported' },
            });
        },
    );

    it('verifies the provider and prepared local HEAD immediately before one review.start', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            events,
        }))).resolves.toEqual({
            v: 1,
            status: 'accepted',
            reviewResult: reviewStartFanout({ 'engine-a': 'started', 'engine-b': 'started' }),
        });

        expect(events).toEqual([
            'source.readCurrent',
            'source.dispose',
            'source.verifyReviewWorkspace',
            'review.start',
        ]);
    });

    it('reports the exact admitted Review and round from the fan-out receipt, never a guess', async () => {
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        const review = { reviewId: 'review-admitted', roundOrdinal: 2 };

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: reviewStartFanout({ 'engine-a': 'started', 'engine-b': 'started' }, review),
            events: [],
        }))).resolves.toEqual({
            v: 1, status: 'accepted', reviewResult: reviewStartFanout({ 'engine-a': 'started', 'engine-b': 'started' }, review), review,
        });
    });

    it('replaces the admitted Review on the entry relation from a successful launcher receipt', async () => {
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        const { collections } = createTestkitCorpusCollections();
        const entryRef = formalReviewInput().review.entryRef;
        const context = (reviewStartResult: unknown) => createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, reviewStartResult, events: [], collections,
        });

        const successfulStarts = { 'engine-a': 'started', 'engine-b': 'started' } as const;
        const previous = { reviewId: 'review-previous', roundOrdinal: 1 };
        await handler(formalReviewInput(), context(reviewStartFanout(successfulStarts, previous)));
        await handler(formalReviewInput(), context(reviewStartFanout(successfulStarts)));
        expect(await readAdmittedReview({ collections, entryRef })).toEqual(previous);

        const current = { reviewId: 'review-admitted', roundOrdinal: 1 };
        await handler(formalReviewInput(), context(reviewStartFanout(successfulStarts, current)));
        expect(await readAdmittedReview({ collections, entryRef })).toEqual(current);
    });

    it.each(['exception', 'conflict'] as const)('retains an admitted Review and exposes its relation storage failure (%s)', async mode => {
        const { collections } = createTestkitCorpusCollections();
        // The persistent collection is the failing system boundary; relation derivation and writing stay real.
        const failingCollections = { ...collections, userMarks: { ...collections.userMarks,
            batch: async () => {
                if (mode === 'exception') throw new PluginError({ code: 'unavailable' });
                return { status: 'conflict' as const, conflicts: [] };
            },
        } };
        const receipt = reviewStartFanout({ 'engine-a': 'started', 'engine-b': 'started' },
            { reviewId: 'review-admitted', roundOrdinal: 2 });
        const events: string[] = [];
        const answer = await registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1)(formalReviewInput(),
            createFormalReviewContext({ collections: failingCollections, events,
                verifyResult: { kind: 'verified', pullRequest: { number: 17 } }, reviewStartResult: receipt }));
        expect(TriageStartPullRequestReviewResultV1Schema.parse(answer)).toMatchObject({
            status: 'accepted', review: { reviewId: 'review-admitted', roundOrdinal: 2 },
            failure: { codes: [mode === 'exception' ? 'unavailable' : 'conflict'] },
        });
        expect(await readAdmittedReview({ collections, entryRef: formalReviewInput().review.entryRef })).toBeNull();
        expect(events.filter(event => event === 'review.start')).toHaveLength(1);
    });

    it.each([true, false])('keeps the admitted Review and keyed launch results (partial=%s)', async partial => {
        const review = { reviewId: 'review-composed', roundOrdinal: 1 };
        const reviewers = reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']);
        const keys = reviewReviewerIdsForStartV1({ reviewers });
        const errorCodes = ['execution_run_target_unavailable', 'review_engine_unavailable'];
        const results = await fanoutStarts({ keys, startOne: async key => {
            if (partial && key === keys[0]) {
                return { runId: 'run-engine-a', callId: 'call-engine-a', sidechainId: 'sidechain-engine-a' };
            }
            const errorCode = errorCodes[keys.indexOf(key)]!;
            return { ok: false, errorCode, error: errorCode,
                details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
        } });
        const receipt = { intent: 'review', sessionId: 'session-a', reviewRound: review, results };
        const h = await createTriagePullRequestReviewActionTestkit({ executeReview: async () => receipt });
        const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', { ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha }));
        if (prepared.status !== 'prepared') throw new Error('Expected prepared PR');
        const plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN });
        try {
            const start = plugin.registration('actions', TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
            if (start === undefined) throw new Error('Expected registered Review start');
            const answer = start({
                v: 1, sessionId: 'session-a', review: prepared.review, comparisonId: prepared.comparisonId,
                reviewInput: { reviewers, instructions: 'Review the pinned PR' },
            }, h.context);
            if (partial) {
                await expect(answer).resolves.toEqual({ v: 1, status: 'accepted', reviewResult: receipt, review, partial: true });
            } else {
                await expect(answer).rejects.toMatchObject({
                    code: errorCodes[0],
                    diagnostics: [{ code: errorCodes[1], severity: 'error' }],
                    details: { review, reviewResult: receipt },
                });
            }
            expect(await readAdmittedReview({ collections: h.collections, entryRef: prepared.review.entryRef })).toEqual(review);
        } finally {
            await plugin.dispose();
        }
    });

    it('carries the launch refusal\'s typed cause to the caller unchanged', async () => {
        const reviewers = reviewReviewersForEngineIdsV1(['engine-a']);
        const keys = reviewReviewerIdsForStartV1({ reviewers });
        const failureCause = { phase: 'execution_run.provider_authorization', errorClass: 'Error',
            errorCode: 'provider_authorization_changed', httpStatus: null, nativeErrorReason: 'run_runner_missing' };
        const results = await fanoutStarts({ keys, startOne: async () => ({ ok: false, errorCode: 'provider_authorization_changed',
            error: 'provider_authorization_changed', failureCause, details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') }) });
        const h = await createTriagePullRequestReviewActionTestkit({
            executeReview: async () => ({ intent: 'review', sessionId: 'session-a', results }) });
        const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', { ...h.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha }));
        if (prepared.status !== 'prepared') throw new Error('Expected prepared PR');
        const plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN });
        try {
            const start = plugin.registration('actions', TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
            if (start === undefined) throw new Error('Expected registered Review start');
            await expect(start({ v: 1, sessionId: 'session-a', review: prepared.review, comparisonId: prepared.comparisonId,
                reviewInput: { reviewers, instructions: 'Review the pinned PR' } }, h.context))
                .rejects.toMatchObject({ code: 'provider_authorization_changed', data: { failureCause } });
        } finally { await plugin.dispose(); }
    });

    /**
     * The fan-out owner reports each engine independently INSIDE an outer
     * success, so a start that reached no engine at all — the selected one
     * disappearing between the chooser's discovery and this transition is the
     * ordinary way there — used to answer `started` and open the Session as a
     * review with zero runs.
     */
    it('refuses when the canonical fan-out started no engine at all', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: reviewStartFanout({
                'engine-a': 'unavailable',
                'engine-b': 'unavailable',
            }),
            events,
        }))).rejects.toMatchObject({ code: 'review_engine_unavailable' });
    });

    /** Partial success keeps both halves: the started runs and the refused engine. */
    it('reports the engines that started and the ones that did not', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: reviewStartFanout({
                'engine-a': 'started',
                'engine-b': 'unavailable',
            }),
            events,
        }))).resolves.toEqual({
            v: 1,
            status: 'accepted', partial: true,
            reviewResult: reviewStartFanout({ 'engine-a': 'started', 'engine-b': 'unavailable' }),
        });
    });

    /**
     * An outer success whose keyed outcomes cannot be attributed is not a
     * refusal: runs may already exist, so the caller must reach its
     * non-repeatable outcome-unknown path rather than be offered a retry.
     */
    it.each([false, true])('retains canonical unknown-start causes without offering a fresh start (partial=%s)', async partial => {
        const results = await fanoutStarts({ keys: ['engine-a', 'engine-b'], startOne: async key => {
            if (partial && key === 'engine-a') return { runId: 'run-a', callId: 'call-a', sidechainId: 'sidechain-a' };
            return { ok: false, errorCode: 'provider_unreachable', error: 'provider_unreachable',
                details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } } };
        } });
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: { intent: 'review', sessionId: 'session-a', results }, events: [],
        }))).rejects.toMatchObject({ code: 'action_outcome_unknown', details: { results },
            diagnostics: expect.arrayContaining([{ code: 'provider_unreachable', severity: 'error' }]) });
    });

    it('opens the saved PR Review when the same admitted request returns an uncertain reviewer start', async () => {
        const reviewers = reviewReviewersForEngineIdsV1(['engine-a']);
        const review = { reviewId: 'review-admitted', roundOrdinal: 1 };
        const { collections } = createTestkitCorpusCollections();
        const results = await fanoutStarts({ keys: reviewReviewerIdsForStartV1({ reviewers }), startOne: async () => ({
            ok: false, errorCode: 'RPC_OUTCOME_UNKNOWN', error: 'Reviewer start acknowledgement lost',
            details: withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown'),
        }) });
        const receipt = { intent: 'review', sessionId: 'session-a', results, reviewRound: review };
        const input = formalReviewInput({ reviewers });
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
        await expect(handler(input, createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: receipt, expectedEngineIds: ['engine-a'], events, collections,
        }))).resolves.toEqual({ v: 1, status: 'accepted', partial: true, reviewResult: receipt, review });
        expect(await readAdmittedReview({ collections, entryRef: input.review.entryRef })).toEqual(review);
    });

    it('never converts an unreadable fan-out answer into a retryable refusal', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            reviewStartResult: { intent: 'review', sessionId: 'session-a' },
            events,
        }))).rejects.toThrow();
    });

    it.each([
        ['provider revision moved', { kind: 'refused', reason: 'observedHeadMoved' }, 'revisionMismatch'],
        ['prepared workspace moved', { kind: 'workspaceMismatch' }, 'workspaceMismatch'],
        ['source became unavailable', { kind: 'unavailable', reason: 'account' }, 'sourceUnavailable'],
        ['source supplied a diagnostic refusal', { kind: 'unavailable', failure: { class: 'authentication', code: 'plugin_account_refused', requestId: 'formal-verify-17' } }, 'sourceUnavailable'],
    ] as const)('starts zero reviews when the %s', async (_label, verifyResult, reason) => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput(), createFormalReviewContext({
            verifyResult,
            events,
        })).then(raw => TriageStartPullRequestReviewResultV1Schema.parse(raw))).resolves.toEqual({ v: 1, status: 'refused', reason,
            ...('failure' in verifyResult ? { failure: { codes: [verifyResult.failure.code], requestId: verifyResult.failure.requestId, source: verifyResult.failure } } : {}),
        });

        expect(events).not.toContain('review.start');
    });

    it('rejects an empty selected roster before a provider read or outward write', async () => {
        const events: string[] = [];
        const handler = registeredHandler(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);

        await expect(handler(formalReviewInput({ reviewers: [] }), createFormalReviewContext({
            verifyResult: { kind: 'verified', pullRequest: { number: 17 } },
            events,
        }))).resolves.toEqual({ v: 1, status: 'refused', reason: 'reviewRejected' });

        expect(events).toEqual([]);
    });
});

describe('the explicit unlink Action', () => {
    it('ends exactly the one relationship the user named', async () => {
        const { collections, control } = createTestkitCorpusCollections({
            accountEncryptionMode: 'e2ee',
        });
        const entryRef = testkitEntryRef();
        for (const sessionId of ['session-a', 'session-b']) {
            await linkEntryToSession({
                collections,
                entryRef,
                display: TESTKIT_LINK_DISPLAY,
                sessionId,
                nowMs: 1_760_000_900_000,
            });
        }
        const linkToB = await deriveSessionLinkTag(collections.sessionLinks, entryRef, 'session-b');
        const handler = registeredHandler(TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1);

        expect(await handler({
            v: 1,
            sessionId: 'session-b',
            entryRef,
        }, await createContext(collections))).toEqual({ v: 1, status: 'unlinked' });

        expect(control.sessionLinks.inspect(linkToB)?.deleted).toBe(true);
        // The same entry's other relationship is untouched: the link address is
        // derived from the entry AND the Session, never from either alone.
        expect(await readLinkRows(collections, 'session-a')).toHaveLength(1);
    });

    it('answers an already absent link with the same idempotent success', async () => {
        const { collections } = createTestkitCorpusCollections();
        const handler = registeredHandler(TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1);

        expect(await handler({
            v: 1,
            sessionId: 'session-a',
            entryRef: testkitEntryRef(),
        }, await createContext(collections))).toEqual({ v: 1, status: 'unlinked' });
    });
});

describe('the Session-start wire', () => {
    it('admits the full canonical Session ID when starting work in an existing Session', () => {
        const input = {
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: { kind: 'existing', sessionId: 's'.repeat(191) },
        };
        expect(TriageStartEntrySessionInputV1Schema.parse(input)).toEqual(input);
    });

    it('carries a full canonical profile id in both launch and settled draft inputs', () => {
        const profileId = 'p'.repeat(256);
        const spawn = { ...NEW_DESTINATION.spawn, profileId };
        const parsed = TriageStartEntrySessionInputV1Schema.safeParse({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: { ...NEW_DESTINATION, spawn },
        });
        expect(parsed.success).toBe(true);
        const draft = TriageStartEntrySessionSettledDraftV1Schema.safeParse({
            ...spawn, directory: { kind: 'path', path: '/workspaces/example' },
        });
        expect(draft.success).toBe(true);
        if (draft.success) expect(draft.data.profileId).toBe(profileId);
        expect(TriageStartEntrySessionSettledDraftV1Schema.parse({
            ...spawn, directory: { kind: 'path', path: '/workspaces/example' }, profileId: ' profile-id ',
        }).profileId).toBe('profile-id');
        expect(TriageStartEntrySessionSettledDraftV1Schema.safeParse({
            ...spawn, directory: { kind: 'path', path: '/workspaces/example' }, profileId: `${profileId}p`,
        }).success).toBe(false);
        expect(TriageStartEntrySessionSettledDraftV1Schema.parse({
            ...spawn, directory: { kind: 'path', path: '/workspaces/example' }, profileId: '🚀'.repeat(128),
        }).profileId).toBe('🚀'.repeat(128));
        expect(TriageStartEntrySessionSettledDraftV1Schema.safeParse({
            ...spawn, directory: { kind: 'path', path: '/workspaces/example' }, profileId: '🚀'.repeat(129),
        }).success).toBe(false);
    });

    /**
     * Every status the canonical `session.message.send` result can answer with,
     * checked against the exported protocol result type. Keeping the vector
     * explicit avoids depending on Zod's private schema representation while
     * the type assertions below make a missing or extra arm fail compilation.
     *
     * The start wire's `delivery` union must track this contract arm for arm:
     * when the canonical result gains, renames or retires an outcome, the cases
     * below fail until this Action's output follows. This is the drift that
     * once split the terminal `cancelled` and `failed` arms between the
     * plugin's TypeScript delivery union and its own wire schema, so neither
     * half of that contract may be spelled by hand again.
     */
    const CANONICAL_SEND_STATUSES_V1 = [
        'accepted',
        'alreadyAccepted',
        'rejected',
        'outcomeUnknown',
        'failed',
        'cancelled',
        'held',
        'replied',
    ] as const satisfies readonly SessionMessageSendResultV1['status'][];
    type MissingCanonicalSendStatusV1 = Exclude<
        SessionMessageSendResultV1['status'],
        typeof CANONICAL_SEND_STATUSES_V1[number]
    >;
    type AssertNoMissingCanonicalSendStatusV1<T extends never> = T;
    type CanonicalSendStatusVectorIsExhaustiveV1 = AssertNoMissingCanonicalSendStatusV1<MissingCanonicalSendStatusV1>;
    const canonicalSendStatusVectorIsExhaustiveV1: CanonicalSendStatusVectorIsExhaustiveV1 | true = true;
    /** A settled phase resume carries every answer except the unknown one. */
    const CANONICAL_SETTLED_SEND_STATUSES_V1 = CANONICAL_SEND_STATUSES_V1.filter(
        (status) => status !== 'outcomeUnknown',
    );

    it('keeps one exhaustive canonical send-status vector', () => {
        expect(canonicalSendStatusVectorIsExhaustiveV1).toBe(true);
        expect(new Set(CANONICAL_SEND_STATUSES_V1).size).toBe(CANONICAL_SEND_STATUSES_V1.length);
    });

    it.each(CANONICAL_SEND_STATUSES_V1)(
        'carries the canonical Session-input send outcome %s',
        (delivery) => {
            const parsed = TriageStartEntrySessionResultV1Schema.safeParse({
                v: 1,
                type: 'opened',
                sessionId: 'session-a',
                disposition: 'created',
                delivery,
            });

            expect(parsed.success).toBe(true);
            if (parsed.success) expect(parsed.data.delivery).toBe(delivery);
        },
    );

    it.each(CANONICAL_SETTLED_SEND_STATUSES_V1)(
        'retains the settled canonical Session-input send outcome %s across an open retry',
        (delivery) => {
            expect(TriageStartEntrySessionInputV1Schema.safeParse({
                ...START_INPUT_BASE,
                workspaceMode: 'reference_only',
                destination: NEW_DESTINATION,
                resume: {
                    phase: 'openPending',
                    sessionId: 'session-a',
                    disposition: 'created',
                    delivery,
                },
            }).success).toBe(true);
        },
    );

    it('answers a phase resume whose settled delivery outcome was never a canonical arm', () => {
        // The settled subset is the canonical contract minus `outcomeUnknown`;
        // nothing outside either set may travel on the resume wire.
        expect(TriageStartEntrySessionInputV1Schema.safeParse({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: NEW_DESTINATION,
            resume: {
                phase: 'openPending',
                sessionId: 'session-a',
                disposition: 'created',
                delivery: 'outcomeUnknown',
            },
        }).success).toBe(false);
    });

    it('admits and preserves every selected review engine beyond the former local cap', () => {
        const engineIds = Array.from({ length: 17 }, (_, index) => `review-engine-${index + 1}`);

        const reviewers = reviewReviewersForEngineIdsV1(engineIds);
        const parsed = TriageStartPullRequestReviewInputV1Schema.safeParse(formalReviewInput({ reviewers }));

        expect(parsed.success).toBe(true);
        if (parsed.success) expect(ReviewStartInputSchema.parse(parsed.data.reviewInput).reviewers).toEqual(reviewers);
    });

    it('admits the selected prepare-operation payload only as a transient carrier relay', () => {
        const parsed = TriageStartEntrySessionInputV1Schema.safeParse(createTriageSelectedPrStartApprovalInput());
        expect(
            parsed.success,
            parsed.success ? undefined : JSON.stringify(parsed.error, null, 2),
        ).toBe(true);
    });

    it.each(['created', 'checkout link refused', 'carrier mismatch', 'agent signed out', 'signed out retry', 'bulk retry', 'bulk refusal', 'team credential removed', 'update required'] as const)('starts from the exact provider Action through native Session admission (%s)', async (outcome) => {
        const mismatch = outcome === 'carrier mismatch';
        const bulk = outcome === 'bulk retry' || outcome === 'bulk refusal';
        const signedOut = outcome === 'agent signed out' || outcome === 'signed out retry' || bulk;
        const retry = outcome === 'signed out retry' || outcome === 'bulk retry';
        const failureCause = { phase: 'session.launch.authentication', errorClass: 'Error',
            errorCode: 'agent_signed_out', httpStatus: null } as const;
        const spawnFailure = outcome === 'team credential removed'
            ? { type: 'error', code: 'session_team_credential_binding_rejected', retryable: false, reason: 'access_removed' } as const
            : outcome === 'update required'
                ? { type: 'error', code: 'update_required', retryable: false, details: {
                    kind: 'update_required', component: 'daemon', operation: 'session.spawn_new', reason: 'creation protocol unavailable',
                } } as const
                : { type: 'error', code: 'agent_signed_out', retryable: false, agentId: 'pi' } as const;
        const linkRefused = outcome === 'checkout link refused';
        const refused = outcome !== 'created' && !linkRefused && !mismatch;
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess({ disposition: retry ? 'rejoined' : 'created' })] });
        const base = createTriageSelectedPrStartApprovalInput();
        if (base.destination.kind !== 'new' || base.destination.materialization.kind !== 'reviewWorkspace'
            || base.prepareReviewWorkspaceSelection === undefined) throw new Error('Expected prepared fixture');
        const instance = testkitConfiguredInstance();
        if (!('account' in instance.binding)) throw new Error('Expected account fixture');
        const request = { ...base.destination.materialization.request, instance: { ...instance, binding: {
            purpose: instance.binding.purpose, source: 'native' as const, service: instance.binding.account.service,
        } } };
        const agentTargetKey = 'agent:happier.agent.pi/pi';
        const recipe = SessionServerStartSpawnDraftV1Schema.parse({
            ...base.destination.spawn,
            directory: { kind: 'path', path: TESTKIT_SELECTED_WORKSPACE.rootPath },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.pi', localId: 'pi' } },
            teamCredentialBindings: [{
                v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-muse', teamId: 'team-b',
                expectedResourceRevision: 0, deliveryMode: 'brokered',
                providerModelSelection: {
                    agentTargetKey, modelId: 'muse-spark-1.3-contributor',
                    application: {
                        agentTargetKey,
                        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses',
                    },
                    executionMachineId: TESTKIT_SELECTED_WORKSPACE.machineId,
                },
            }],
        });
        const destination = projectTriageNewSessionDestinationV1({
            workspaceMode: 'pull_request', creationKey: base.destination.creationKey, settlement: recipe,
            reviewWorkspace: request,
            ...(linkRefused || signedOut ? { placementCandidates: [{
                ...TESTKIT_SELECTED_WORKSPACE, projectKey: { id: 'workspace-a' }, reachable: true, worktrees: [],
            }] } : {}),
        });
        if (destination.status !== 'settled') throw new Error('Expected the host draft to settle');
        const selectedRequest = destination.destination.materialization;
        if (selectedRequest.kind !== 'reviewWorkspace') throw new Error('Expected a review workspace');
        const selected = base.prepareReviewWorkspaceSelection.selection;
        // The host boundary supplies the public handle identity for this exact
        // Machine role, independently of the mixed contributor's Account owner.
        const operation = { typeProjection: undefined, identity: {
            target: { pluginId: selected.target.pluginId }, point: selected.point,
            contributor: { ...selected.contributor, occurrenceId: 'source-1' },
            role: 'prepareReviewWorkspace',
        } };
        const linkOperation = { role: 'linkSession' };
        const linkFailure = { code: 'channels_pr_link_checkout_not_verified', details: { requestId: 'checkout-link-17' } };
        let prepareCalls = 0;
        let linkAttempts = 0;
        const launchRequests: unknown[] = [];
        const context = await createContext(collections, invoker, async (actionId, actionInput) => {
            if (actionId === 'session.spawn_new') {
                const spawn = PLUGIN_ACTION_INPUT_SCHEMAS[actionId].parse(actionInput);
                expect(spawn.teamCredentialBindings).toEqual(recipe.teamCredentialBindings);
                launchRequests.push(spawn);
                if (refused && (!retry || launchRequests.length === 1)) {
                    throw new PluginError({ code: spawnFailure.code,
                        details: signedOut ? { ...spawnFailure, ...(outcome === 'bulk refusal' ? {} : { sessionId: 'session-a' }),
                            ...(retry ? {} : { requestId: 'spawn-auth-request' }) } : spawnFailure,
                        ...(signedOut ? { failureCause } : {}) });
                }
                return invoker.execute(actionId, spawn);
            }
            if (actionId === 'session.open') return invoker.execute(actionId, PLUGIN_ACTION_INPUT_SCHEMAS[actionId].parse(actionInput));
            throw new Error(`Unexpected host Action ${String(actionId)}`);
        });
        const handler = registeredHandler(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1);
        const startInput = TriageStartEntrySessionInputV1Schema.parse({ ...base,
            destination: destination.destination,
            ...(linkRefused ? { finalOpen: 'deferred' } : {}),
            prepareReviewWorkspaceSelection: { selection: selected, input: {
                ...projectTriagePrepareReviewWorkspaceInputV1(selectedRequest.request),
                ...(mismatch ? { entryRef: { ...request.entryRef, entryId: 'other' } } : {}),
            } },
        });
        const invocationContext = { ...context, services: { ...context.services,
            targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => ({ occurrenceId: 'target-1', sourceCustody: selected.target.sourceCustody,
                    contributions: [{ contributor: { ...selected.contributor, occurrenceId: 'account-source-1',
                        sourceCustody: { kind: 'account_release', pluginId: selected.contributor.pluginId,
                            version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}` } },
                        descriptor: testkitReadOnlySourceSnapshot().contributions[0]!.descriptor,
                        protocol: selected.point.protocol, operations: { prepareReviewWorkspace: operation,
                            ...(linkRefused ? { linkSession: linkOperation, readSessionLinks: { role: 'readSessionLinks' } } : {}),
                        } }] }),
                dispose: () => {},
            }) },
            actions: { ...context.services.actions,
                executeAdmittedTargetedOperation: async (selectedOperation: unknown, value: unknown, options: unknown) => {
                    if (selectedOperation === linkOperation) {
                        expect(value).toMatchObject({ sessionId: 'session-a', linked: true });
                        linkAttempts += 1;
                        if (linkAttempts === 1) throw new PluginError(linkFailure);
                        return { status: 'linked' };
                    }
                    prepareCalls += 1;
                    expect(selectedOperation).toBe(operation);
                    expect(value).toEqual(projectTriagePrepareReviewWorkspaceInputV1(selectedRequest.request));
                    expect(options).toMatchObject({ expectedSelectedConnectedAccountRef: null });
                    return { kind: 'prepared', repositoryPath: signedOut ? '/workspaces/example-review-prepared' : '/workspaces/example-review',
                        branch: 'pr-17', created: false,
                        pullRequest: { number: 17 }, currentness: { kind: 'currentAtObservedHead' } };
                },
            },
        } } as unknown as PluginInvocationContext; // Host admission, Action RPC and Collection boundaries.
        if (signedOut) {
            const repository = { kind: 'github' as const, deployment: 'https://example.test', repository: 'example/repository' };
            const approval = startInput.prepareReviewWorkspaceSelection!;
            let authorizations = 0;
            const bulkAction = { actionId: 'repair', label: 'Repair', enabled: true, appliesTo: ['pullRequest'],
                profileId: null, workspaceMode: 'pull_request',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Repair the change.' } } as const;
            const host = {
                executeAction: async (action, input) => {
                    if (action === 'projects.list') return { truncated: false, items: [{
                        ...TESTKIT_SELECTED_WORKSPACE, projectKey: { id: 'workspace-a' }, reachable: true, worktrees: [], forge: repository,
                    }] };
                    if (typeof action !== 'string' && action.localId === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                        return handler(input, invocationContext);
                    }
                    if (typeof action !== 'string' && action.localId === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                        return { v: 1, availability: 'parsed', revision: '1', actions: [bulkAction] };
                    }
                    throw new Error('Unexpected launcher Action');
                },
                selectActionInput: async (selectionRequest) => {
                    if (!('operation' in selectionRequest)) throw new Error('Expected workspace authorization');
                    authorizations += 1;
                    return { kind: 'submitted', action: selectionRequest.operation.action,
                        input: selectionRequest.draft ?? {}, selection: approval.selection,
                        connectedAccount: { kind: 'none' }, presentation: { machineDisplayName: 'Test Machine' } };
                },
            } satisfies Pick<TriageStartHostV1, 'executeAction' | 'selectActionInput'>;
            let createdKeys = 0;
            const controller = createTriageEntrySessionStartController(host as TriageStartHostV1, {
                mintCreationKey: () => `launcher-creation-${++createdKeys}`,
            });
            const launcherRequest: TriageEntrySessionStartRequestV1 = {
                action: { actionId: 'review', label: 'Review', enabled: true, appliesTo: ['pullRequest'], profileId: null,
                    workspaceMode: 'pull_request', target: { kind: 'reviewStart', promptInvocationId: null, seededFallbackInstruction: 'Review the change.' } },
                entryRef: base.entryRef, display: base.display, sourceInstance: request.instance.instance,
                presentation: buildTriageEntryAttachmentPresentation({ entryRef: base.entryRef, title: 'Pull request', scopeLabel: 'example/repository' }),
                repository, settlement: recipe, reviewWorkspace: {
                    operation: { ...selected, contributor: { ...selected.contributor, occurrenceId: 'source-1' },
                        role: 'prepareReviewWorkspace', action: { pluginId: selected.contributor.pluginId, localId: 'prepareReviewWorkspace' } },
                    preparation: request,
                },
            };
            if (bulk) {
                const owner = createTriageBulkEntrySessionsController(host as Parameters<typeof createTriageBulkEntrySessionsController>[0]);
                try {
                    const { action: _action, ...entry } = launcherRequest;
                    owner.getSnapshot().run({ action: bulkAction, destination: 'oneSessionPerEntry',
                        entries: [{ ...entry, key: 'example-pr', workflowSubject: 'pullRequest' }],
                        settlementForEntries: () => recipe });
                    const first = await owner.waitForSettled();
                    expect(first.phase).toMatchObject({ kind: 'settled', results: [{ outcome: {
                        start: { type: 'creationFailed', failureCode: 'agent_signed_out' },
                    } }] });
                    expect(first.retryable).toBe(retry);
                    owner.getSnapshot().retry();
                    const next = await owner.waitForSettled();
                    if (retry) {
                        expect(next.phase).toMatchObject({ kind: 'settled', results: [{ outcome: {
                            start: { type: 'linked', sessionId: 'session-a', disposition: 'rejoined' },
                        } }] });
                        expect(launchRequests).toEqual([launchRequests[0], launchRequests[0]]);
                    } else expect(launchRequests).toHaveLength(1);
                    expect(prepareCalls).toBe(1);
                    expect(authorizations).toBe(1);
                } finally { owner.dispose(); }
                return;
            }
            controller.getSnapshot().start(launcherRequest);
            const first = await controller.waitForSettled();
            expect(launchRequests, JSON.stringify(first.phase)).toHaveLength(1);
            expect(first.phase, JSON.stringify(first.phase)).toMatchObject({
                kind: 'settled', result: { type: 'creationFailed', failureCode: 'agent_signed_out', failureCause },
            });
            expect(describeTriageEntrySessionPhaseV1(first.phase)).toMatchObject({
                failureCode: 'agent_signed_out', failureDetails: { failureCause, details: spawnFailure },
            });
            expect(prepareCalls).toBe(1);
            if (retry) {
                controller.getSnapshot().start(launcherRequest);
                const second = await controller.waitForSettled();
                expect(second.phase).toMatchObject({ kind: 'settled', result: { type: 'linked', sessionId: 'session-a', disposition: 'rejoined',
                    review: { repositoryPath: '/workspaces/example-review-prepared' } } });
                expect(launchRequests).toHaveLength(2);
                expect(launchRequests[1]).toEqual(launchRequests[0]);
                expect(prepareCalls).toBe(1);
                expect(authorizations).toBe(1);
            }
            return;
        }
        const result = await handler(startInput, invocationContext);
        expect(prepareCalls).toBe(mismatch ? 0 : 1);
        if (refused) {
            expect(result).toMatchObject({ type: 'creationFailed', failureCode: spawnFailure.code, spawnFailure,
                });
            expect(invoker.callsFor('session.open')).toHaveLength(0);
            return;
        }
        if (linkRefused) {
            const pending = TriageStartEntrySessionResultV1Schema.parse(result);
            expect(pending).toMatchObject({
                type: 'linkPending', sessionId: 'session-a',
                failure: { codes: [linkFailure.code], requestId: linkFailure.details.requestId },
            });
            if (pending.type !== 'linkPending') throw new Error('Expected the known Session to await its entry link');
            const { prepareReviewWorkspaceSelection: _consumed, ...retained } = startInput;
            const resumed = await handler(TriageStartEntrySessionInputV1Schema.parse({ ...retained, resume: {
                phase: pending.type, sessionId: pending.sessionId, disposition: pending.disposition,
                preparedReviewWorkspace: pending.preparedReviewWorkspace,
            } }), invocationContext);
            expect(TriageStartEntrySessionResultV1Schema.parse(resumed)).toMatchObject({
                type: 'linked', sessionId: pending.sessionId, finalOpen: 'deferred',
                review: { repositoryPath: '/workspaces/example-review', pullRequest: { number: 17 } },
            });
            expect(prepareCalls).toBe(1);
            expect(invoker.callsFor('session.spawn_new')).toHaveLength(1);
            expect(invoker.callsFor('session.open')).toHaveLength(0);
            return;
        }
        expect(result).toMatchObject(mismatch ? { type: 'workspacePreparationFailed' } : { type: 'opened', sessionId: 'session-a' });
        expect(invoker.callsFor('session.spawn_new')).toHaveLength(mismatch ? 0 : 1);
        if (!mismatch) expect(invoker.callsFor('session.spawn_new')[0]?.input).toMatchObject({
            teamCredentialBindings: recipe.teamCredentialBindings,
            directory: { kind: 'path', path: '/workspaces/example-review' },
        });
    });

    it('carries an exact selected-PR workspace request only to the supplied admitted operation', async () => {
        const { collections } = createTestkitCorpusCollections();
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess()] });
        const source = createTestkitPrepareReviewWorkspace({
            results: [{
                kind: 'prepared',
                repositoryPath: '/workspaces/example-review',
                branch: 'pr-17',
                created: true,
                pullRequest: { number: 17 },
                currentness: { kind: 'currentAtObservedHead' },
            }],
        });
        const input = TriageStartEntrySessionInputV1Schema.parse({
            ...START_INPUT_BASE,
            workspaceMode: 'pull_request',
            destination: {
                kind: 'new',
                creationKey: 'creation-key-1',
                spawn: TESTKIT_SPAWN_REQUEST,
                materialization: {
                    kind: 'reviewWorkspace',
                    request: {
                        instance: testkitConfiguredInstance(),
                        entryRef: START_INPUT_BASE.entryRef,
                        workflowSubject: 'pullRequest',
                        lastKnownLocator: START_INPUT_BASE.display.locator,
                        observed: TESTKIT_OBSERVED_REVISION,
                        workspace: TESTKIT_SELECTED_WORKSPACE,
                    },
                },
            },
        });

        const result = await startTriageEntrySession(input, {
            linkSession: createTestkitEntrySessionLinkWriter(collections),
            execute: invoker.execute,
            prepareReviewWorkspace: source.deps,
        } as Parameters<typeof startTriageEntrySession>[1]);

        expect(result).toMatchObject({
            v: 1,
            type: 'opened',
            sessionId: 'session-a',
            disposition: 'created',
            // A Session that did open from a prepared selected-PR workspace
            // exposes only the bounded continuation needed to select engines.
            // It never exposes source tips or a second SCM route.
            review: {
                instance: testkitConfiguredInstance(),
                entryRef: START_INPUT_BASE.entryRef,
                lastKnownLocator: START_INPUT_BASE.display.locator,
                observed: TESTKIT_OBSERVED_REVISION,
                workspace: TESTKIT_SELECTED_WORKSPACE,
                repositoryPath: '/workspaces/example-review',
                pullRequest: { number: 17 },
            },
        });
        expect(source.calls).toHaveLength(1);
        expect(source.calls[0]?.input).toMatchObject({
            entryRef: START_INPUT_BASE.entryRef,
            lastKnownLocator: START_INPUT_BASE.display.locator,
            observed: TESTKIT_OBSERVED_REVISION,
            workspace: TESTKIT_SELECTED_WORKSPACE,
        });
        expect(invoker.callsFor('session.spawn_new')[0]?.input).toMatchObject({
            directory: { kind: 'path', path: '/workspaces/example-review' },
        });
    });

    it('cannot carry a caller\'s own prose into the Session it creates', () => {
        // Structural, not a stripping step: the spawn members a caller may
        // choose are closed, so a caller cannot smuggle prose of its own into
        // the creation. `PLAN.md` §0a A4 admits a prompt body only as the
        // resolution of a configured action's own Prompt Library invocation —
        // a producer this wire does not yet have — and never as a free-form
        // member an arbitrary caller may set.
        expect(TriageStartEntrySessionInputV1Schema.safeParse({
            ...START_INPUT_BASE,
            workspaceMode: 'reference_only',
            destination: {
                ...NEW_DESTINATION,
                spawn: { ...TESTKIT_SPAWN_REQUEST, initialMessage: 'review this' },
            },
        }).success).toBe(false);
    });
});
