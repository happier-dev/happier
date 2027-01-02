import { projectTriageEntrySessionStartResultV1 } from '../actions/entrySession.js';
import { createTriageBulkEntrySessionsController, projectTriageConfiguredBulkResultV1, type TriageBulkSessionsRequestV1, type TriageBulkHostV1 } from './bulkEntrySessionsController.js';
import { createTriageEntrySessionStartController, planTriageEntryTaskTakeV1, type TriageStartHostV1, type TriagePendingPullRequestReviewV1 } from './entrySessionStartController.js';
import type { TriageRunConfiguredActionInputV1, TriageLegacyConfiguredStartRecoveryV1, TriageLegacyRunConfiguredActionResultV1 as TriageRunConfiguredActionResultV1, TriageSessionDeliveryFailureDetailV1 } from '../actions/configuredActionRunProtocol.js';
import { planTriageOfferedActionsV1, applyTriageActionLaunchModeV1, readTriageActionIntentV1, type TriageActionV1 } from '../settings/actions.js';
import { canRetryTriageOutsideTakeV1, projectTriageTaskStartResumeV1, readTriageEntryCreationFailureCodeV1, type TriagePullRequestReviewChoiceV1, type TriageStartEntrySessionInputV1, type TriageStartEntrySessionResultV1 } from '../actions/entrySessionProtocol.js';
import { continueTriagePullRequestReviewV1 } from './pullRequestReviewContinuation.js';
import { openLinkedSession } from './entrySessionOpen.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { resolveTriageConfiguredActionForExecutionV1 } from './actionResolution.js';
import { readTriageActionPlacementV1, resolveTriageActionReferencesV1, resolveTriageActionInstructionV1 } from './actionResolution.js';
import { isInternalTaskReferenceV1, readTaskTakeRefusalCopyV1, triageFailureSubjectEntryV1, triageHealthAlertEntryV1, TRIAGE_DEFAULT_FIX_ACTION_ID_V1, type TriageSessionHandoffInputV1, type TriageSessionHandoffResultV1 } from '@happier-dev/triage-protocol/v1';
import { resolveSessionInputHandoffDeliveryV1, composeSessionInputV1, prepareSessionInputCompositionV1, SessionMessageSendResultV1ProtocolSchema, type ActionSessionAddressV1, type SessionInputForgeEvidenceV1, type SessionStatusActionResultV1 } from '@happier-dev/plugin-sdk/sessions';
import { DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, DatabaseFindingBriefBuildResultV1ProtocolSchema, DatabaseStatsReasonV1Schema, type DatabaseInsightBriefBuildInputV1 } from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/plugin-sdk/errors';
import { PluginError, isPluginError, type JsonValue, type PluginCancellationOptions, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, PluginActionInputById, PluginActionResultById, PluginClientActionUi, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual, projectNativeJsonValueForTransport, ProtocolComposerAttachmentAuthorValueV1Schema, ActionOperationGetV1ResponseProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import { SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1, SessionPullRequestWatchReadResultV1Schema,
    SessionPullRequestConfiguredFixInputV1Schema, SessionPullRequestConfiguredFixResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { sameTriageEntryReference } from '../corpus/identity/components.js';
import { buildTriageForgeEvidenceAttachmentDraftV1 } from '../composer/mutationPlan.js';
import { readTriageActionExecutionPlacementV1, readTriageActionLaunchDirectoryV1, readTriageActionCheckoutV1, resolveTriageActionPlacementV1 } from './actionLaunch.js';
import { readTriageAgentExecutionTargetV1, readTriageInvestigationAgentV1 } from './agentTarget.js';
import { triageActionDefaultSeedV1, triageSessionCreationReviewV1, requestTriageNewSessionAuthoringV1 } from './newSessionAuthoring.js';
import { projectTriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import { projectTriageNewSessionDestinationV1 } from '../ui/header/newSessionDestination.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { startEntrySession, resumeEntrySessionStart, type TriageEntrySessionStartResultV1, type TriageEntrySessionPendingPhaseV1, type TriageEntrySessionDepsV1 } from './entrySessionOrchestrator.js';
import { materializationWorkspaceFacts, type TriageEntrySessionWorkspaceFactsV1, type TriagePrepareReviewWorkspaceOperationV1 } from './entrySessionWorkspace.js';
import { readTriageRetainedEntrySessionFactsV1, type TriageEntrySessionFactsV1 } from './readEntrySessionFacts.js';
import type { TriageSessionActionInvokerV1, TriageSessionActionIdV1 } from './entrySessionOpen.js';
import { TriageLinkEntryToSessionActionResultV1Schema, TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import { planTriageActionDeliveryV1, type TriageActionDeliveryPlanV1 } from './actionDelivery.js';
import { planEntrySessionActionDelivery } from './entrySessionDelivery.js';
import type { TriageHandoffRunConfiguredActionResultV1, TriageHandoffStartRecoveryV1, TriageConfiguredStartRecoveryV1 } from '../actions/configuredActionRunProtocol.js';
import { readTriageProjectRegistryV1 } from './projectCandidates.js';
import { TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1, TriageVerifyExistingReviewWorkspaceResultV1Schema } from '../actions/entrySessionProtocol.js';
import { readTriageHealthAlertHandoffV1 } from './healthAlertHandoff.js';
import { evaluateTriageExistingSessionWorkspaceV1, readTriageExistingSessionWorkspaceQueryV1 } from './existingSessionEligibility.js';

type HandoffHost = Omit<TriageConfiguredActionRunHostV1, 'context' | 'selectActionInput'>
    & Pick<PluginClientActionUi, 'context' | 'selectActionInput'>
    & Partial<Pick<PluginClientActionUi, 'readComposer' | 'applyComposer'>> & Readonly<{
        executeAction(action: PluginContributionRef, input: JsonValue, options?: ActionExecutionOptions): Promise<unknown>;
        readSessionStatus?(address: ActionSessionAddressV1, options?: PluginCancellationOptions): Promise<SessionStatusActionResultV1 | null>;
        startTaskSession?(input: TriageStartEntrySessionInputV1,
            placement?: Readonly<{ workspace?: TriageEntrySessionWorkspaceFactsV1; verifiedReviewWorkspace?: true }>,
            taskDraft?: TriageEntrySessionDepsV1['taskDraft']): Promise<TriageStartEntrySessionResultV1>;
        startEntrySessionWithAdmittedPrepare?(input: TriageStartEntrySessionInputV1,
            operation: TriagePrepareReviewWorkspaceOperationV1): Promise<TriageStartEntrySessionResultV1>;
    }>;
type HandoffEntries = readonly TriageEntrySessionFactsV1[];
type HandoffEntryRead = HandoffEntries | NonNullable<TriageHandoffRunConfiguredActionResultV1['failure']> | null;

/** Convert evidence to data only. The attachment dispatch owner alone frames it. */
function handoffForgeEvidence(input: TriageSessionHandoffInputV1,
    health: NonNullable<Awaited<ReturnType<typeof readTriageHealthAlertHandoffV1>>> | undefined,
    database: SessionInputForgeEvidenceV1 | undefined,
): SessionInputForgeEvidenceV1 | undefined {
    const items: SessionInputForgeEvidenceV1['items'][number][] = database ? [...database.items]
        : health ? [...(health.noticeWords ? [health.noticeWords] : []), health.evidence] : [];
    for (const evidence of input.evidence) {
        switch (evidence.kind) {
            case 'failure': case 'alert': break; // The admitted subject contributes its single owner-read reference above.
            case 'entry': case 'alertEntry': case 'databaseFinding': break; // Resolved through the source owner.
            case 'hostedCi':
                items.push({ source: { kind: 'hostedCi', label: evidence.summary.repository.repository,
                    ...(evidence.summary.webUrl === undefined ? {} : { url: evidence.summary.webUrl }) },
                    author: { kind: 'process' }, text: JSON.stringify(evidence.summary) });
                break;
            case 'releaseNotes':
                items.push({ source: { kind: 'releaseNotes', label: evidence.repository.repository },
                    author: { kind: 'unknown' }, text: JSON.stringify(evidence) });
                break;
            case 'localTerminal':
                items.push({ source: { kind: 'localTerminal', label: 'Selected terminal output' },
                    author: { kind: 'process' }, text: JSON.stringify(evidence) });
                break;
        }
    }
    return items.length === 0 ? undefined : { v: 1, items };
}

/** New public operands adapt into the incumbent configured choice/start/delivery owners. */
export async function runTriageConfiguredHandoffV1(
    host: HandoffHost,
    input: TriageSessionHandoffInputV1,
    options: Readonly<{ entries: HandoffEntries | (() => Promise<HandoffEntryRead>); signal: AbortSignal; session?: ActionSessionAddressV1;
        resumeStart?: TriageConfiguredStartRecoveryV1; mintCreationKey?: () => string;
        taskTake?: TriageRunConfiguredActionInputV1['taskTake']; caller?: PluginAccountActionContext['caller']; backgroundSend?: true;
        translatedSeed?: NonNullable<TriageRunConfiguredActionInputV1['entryPresentation']>['instruction'] }>,
): Promise<TriageHandoffRunConfiguredActionResultV1> {
    const finish = (
        handoff: TriageSessionHandoffResultV1,
        recovery?: TriageConfiguredStartRecoveryV1,
        failure?: TriageHandoffRunConfiguredActionResultV1['failure'],
    ): TriageHandoffRunConfiguredActionResultV1 => ({
        v: 1, handoff, ...(recovery === undefined ? {} : { recovery }), ...(failure === undefined ? {} : { failure }),
    });
    const unavailable = (reason: Extract<TriageSessionHandoffResultV1, { kind: 'unavailable' }>['reason']) => finish({ kind: 'unavailable', reason }, options.resumeStart);
    const targetUnavailable = (reason: NonNullable<Extract<TriageSessionHandoffResultV1, { kind: 'unavailable' }>['detail']>['reason'],
        cause?: string, recovery = options.resumeStart, failure?: TriageHandoffRunConfiguredActionResultV1['failure']) =>
        finish({ kind: 'unavailable', reason: 'targetUnavailable', detail: { reason, ...(cause === undefined ? {} : { cause }) } }, recovery, failure);
    const takeRefusal = (result: TriageStartEntrySessionResultV1): TriageHandoffRunConfiguredActionResultV1 | undefined => {
        if (result.type !== 'linkPending') return undefined;
        const outside = result.outsideTake;
        if (outside !== undefined && !canRetryTriageOutsideTakeV1(outside)) {
            const cause = 'reason' in outside ? outside.reason : outside.status;
            return { ...finish({ kind: 'unavailable', reason: 'targetUnavailable',
                detail: { reason: 'entry_start_refused', cause } }, result.restartRequired ? undefined : options.resumeStart), result };
        }
        if (result.takeRefusal !== undefined) {
            return { ...finish({ kind: 'unavailable', reason: 'targetUnavailable',
                detail: { reason: 'entry_start_refused', cause: result.takeRefusal } }, undefined, result.failure), result };
        }
        return undefined;
    };
    const reviewWorkspaceUnavailable = (failure?: TriageHandoffRunConfiguredActionResultV1['failure'], recovery = options.resumeStart) =>
        targetUnavailable('existing_session_review_verification_failed', failure?.codes[0], recovery, failure);
    const composerUnavailable = (failure: TriageHandoffRunConfiguredActionResultV1['failure']) => {
        const cause = failure?.codes[0];
        return finish({ kind: 'unavailable', reason: 'composerUnavailable',
            ...(cause === undefined ? {} : { detail: { reason: 'new_session_draft_unsettled' as const, cause } }),
        }, options.resumeStart, failure);
    };
    const compositionInput = (session: ActionSessionAddressV1, buildPlan: () => TriageActionDeliveryPlanV1):
        Parameters<typeof composeSessionInputV1>[0] => ({
        host, sessionId: session.sessionId, signal: options.signal, presentSession: true,
        buildInput: () => {
            const plan = buildPlan();
            return plan.kind === 'compose' ? { ...plan, attachments: [...plan.attachments] } : { kind: 'none' };
        },
    });
    const finishComposition = (session: ActionSessionAddressV1,
        outcome: Awaited<ReturnType<typeof composeSessionInputV1>>,
        releaseFailure?: TriageHandoffRunConfiguredActionResultV1['failure']) =>
        outcome === 'composed' ? finish({ kind: 'composed', destination: { kind: 'existing', session } })
            : finish({ kind: 'unavailable', reason: outcome === 'none' ? 'evidenceInvalid' : 'composerUnavailable' },
                options.resumeStart, releaseFailure);
    const cancellation = { signal: options.signal };
    if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
    const selected = input.context.kind === 'entry' ? input.context.entry : undefined;
    const retained = options.resumeStart?.state.kind === 'handoff' ? options.resumeStart as TriageHandoffStartRecoveryV1 : undefined;
    const pending = retained?.state.pending;
    const taskTake = options.taskTake;
    const taskSession = input.sessionChoice.kind === 'existing' ? options.session : undefined;
    const taskAttachment = taskTake?.delivery.attachments[0];
    const startTaskSession = host.startTaskSession;
    const composeTask = taskTake !== undefined && 'expectedVersion' in taskTake.take && input.delivery === 'compose';
    if (taskTake !== undefined && (selected === undefined || ('expectedVersion' in taskTake.take) !== isInternalTaskReferenceV1(selected.entryRef)
        || taskSession === undefined || (!composeTask && input.delivery !== 'send') || startTaskSession === undefined
        || taskTake.delivery.attachments.length !== 1 || taskAttachment === undefined
        || !sameTriageEntryReference(taskAttachment.entryRef, selected.entryRef)
        || taskAttachment.sourceInstanceId !== selected.sourceInstanceId)) return unavailable('scopeMismatch');
    const completeTaskTake = async (custody: TriageHandoffStartRecoveryV1, session: ActionSessionAddressV1,
        placement?: Parameters<NonNullable<HandoffHost['startTaskSession']>>[1]): Promise<TriageHandoffRunConfiguredActionResultV1> => {
        const { state } = custody;
        const { take, entryRef, display, delivery } = state.input;
        if (startTaskSession === undefined || take === undefined || entryRef === undefined || display === undefined
            || selected === undefined || delivery === undefined) return unavailable('scopeMismatch');
        const composeTake = input.delivery === 'compose' && 'expectedVersion' in take;
        let draftOutcome: 'composed' | 'composerUnavailable' | undefined;
        let releaseFailure: TriageHandoffRunConfiguredActionResultV1['failure'];
        let taskDraft: TriageEntrySessionDepsV1['taskDraft'];
        if (composeTake) {
            const prepared = await prepareSessionInputCompositionV1(compositionInput(session,
                () => planEntrySessionActionDelivery(delivery, 'compose')));
            if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
            if (prepared.kind !== 'ready') return finishComposition(session, prepared.kind);
            taskDraft = {
                apply: async () => {
                    draftOutcome = await prepared.apply();
                    return draftOutcome === 'composed';
                },
                onReleaseFailure: (failure) => { releaseFailure = failure; },
            };
        }
        const result = await startTaskSession({ v: 1, workspaceMode: state.input.workspaceMode, entryRef, display,
            sourceInstanceId: selected.sourceInstanceId, destination: { kind: 'existing', ...session },
            take, ...(composeTake ? { takeKey: delivery.idempotencyKey } : { delivery }),
            finalOpen: 'suppressed', ...(state.pending === undefined ? {} : { resume: state.pending }),
        }, placement, taskDraft);
        const refusal = takeRefusal(result);
        if (refusal !== undefined) return refusal;
        if (result.type === 'rejected' || result.type === 'workspacePreparationFailed') {
            return { ...targetUnavailable('entry_start_refused', result.reason,
                result.type === 'workspacePreparationFailed' && result.retryable ? custody : undefined,
                result.type === 'workspacePreparationFailed' ? result.failure : undefined), result };
        }
        if (result.type !== 'linked' && result.type !== 'openPending' && result.type !== 'linkPending') return unavailable('sessionUnavailable');
        if (composeTake && result.type !== 'linkPending') {
            if (draftOutcome === undefined) return unavailable('sessionUnavailable');
            return { ...finishComposition(session, draftOutcome, releaseFailure), result };
        }
        const phase = result.type === 'linkPending' ? 'link' : 'send';
        const recovery: TriageHandoffStartRecoveryV1 = { ...custody, state: { ...state, uncertainPhase: phase,
            pending: { phase: result.type === 'linkPending' ? 'linkPending' : 'openPending',
                sessionId: session.sessionId, disposition: result.disposition,
                ...projectTriageTaskStartResumeV1(result),
            },
        } };
        if (result.deliveryResult === undefined || result.delivery === 'outcomeUnknown') {
            return { ...finish({ kind: 'uncertain', phase, session }, recovery), result };
        }
        return { ...finish({ kind: 'sendResult', session, result: result.deliveryResult },
            result.type === 'openPending' && result.retryDelivery === true ? recovery : undefined), result };
    };
    if (taskSession !== undefined && retained?.state.input.take !== undefined) {
        const { state } = retained;
        // The handoff owns the evidence. Compare only the prepared delivery fields on recovery.
        const { forgeEvidence: _retainedEvidence, ...retainedDelivery } = state.input.delivery ?? {};
        const { forgeEvidence: _preparedEvidence, ...preparedDelivery } = taskTake?.delivery ?? {};
        if (JSON.stringify(state.handoff) !== JSON.stringify(input) || state.serverId !== taskSession.serverId
            || state.input.destination.kind !== 'existing' || state.input.destination.sessionId !== taskSession.sessionId
            || selected === undefined || state.input.entryRef === undefined || !sameTriageEntryReference(state.input.entryRef, selected.entryRef)
            || !retained.entries.some((entry) => sameTriageEntryReference(entry.entryRef, selected.entryRef)
                && entry.sourceInstanceId === selected.sourceInstanceId)
            || (taskTake !== undefined && (JSON.stringify(state.input.take) !== JSON.stringify(taskTake.take)
                || !pluginJsonValuesEqual(projectNativeJsonValueForTransport(retainedDelivery),
                    projectNativeJsonValueForTransport(preparedDelivery))))) return unavailable('scopeMismatch');
        if (state.pending !== undefined) return completeTaskTake(retained, taskSession);
    }
    // A null binding records a PR Fix already dispatched through ordinary Session input.
    // Its pending open means the original checkout and link phases have settled.
    const retainedDirectFix = selected !== undefined && input.task === 'fix' && input.sessionChoice.kind === 'existing'
        && retained?.state.configuredFixWatchBindingId === null
        && retained.state.uncertainPhase === 'send' && pending?.phase === 'openPending'
        ? { pending, facts: readTriageRetainedEntrySessionFactsV1(selected, [retained.state.input], null) } : undefined;
    let entries: HandoffEntryRead;
    try {
        entries = retainedDirectFix !== undefined
            ? retainedDirectFix.facts === null ? null : [{ ...retainedDirectFix.facts, workflowSubject: 'pullRequest' }]
            : typeof options.entries === 'function' ? await options.entries() : options.entries;
    } catch (error) {
        if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
        throw error;
    }
    if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
    if (entries === null) return unavailable('evidenceInvalid');
    if ('codes' in entries) return finish({ kind: 'unavailable', reason: 'evidenceInvalid' }, options.resumeStart, entries);

    let configured: Awaited<ReturnType<typeof resolveTriageConfiguredActionForExecutionV1>>;
    try {
        configured = await resolveTriageConfiguredActionForExecutionV1(host, input.configuredActionId, undefined, cancellation);
    } catch (error) {
        if (!isPluginError(error)) throw error;
        return finish({ kind: 'unavailable', reason: 'configuredActionUnavailable',
            detail: { reason: 'action_references_unresolved', cause: error.code } }, options.resumeStart, projectTriageNewSessionFailureV1(error));
    }
    if (configured.status !== 'resolved' || configured.action.target.kind !== 'agent') return unavailable('configuredActionUnavailable');
    if (composeTask && configured.action.target.delivery !== 'compose') return unavailable('scopeMismatch');
    const databaseSources = input.evidence.filter(evidence => evidence.kind === 'databaseFinding');
    if (input.context.kind === 'databaseFinding' ? input.task !== 'investigate' || databaseSources.length !== 1 : databaseSources.length > 0) {
        return unavailable('evidenceInvalid');
    }
    const databaseSource = databaseSources[0];
    const databaseWorkspace = input.context.kind === 'databaseFinding' ? input.context.workspace : undefined;
    const healthRead = input.context.kind === 'healthAlert' || input.context.kind === 'failure'
        ? await readTriageHealthAlertHandoffV1(host, input, options.signal) : undefined;
    if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
    if (healthRead === null || input.context.kind !== 'healthAlert' && input.context.kind !== 'failure' && input.evidence.some(evidence => evidence.kind === 'alert' || evidence.kind === 'failure')) return unavailable('evidenceInvalid');
    const health = healthRead?.kind === 'ready' ? healthRead : undefined;
    const nativeSubject = healthRead === undefined ? undefined : input.context.kind === 'failure'
        ? triageFailureSubjectEntryV1(input.context.subject) : input.context.kind === 'healthAlert'
            ? triageHealthAlertEntryV1(input.context) : undefined;
    const needsEntryIndex = selected !== undefined || input.evidence.some((evidence) => evidence.kind === 'entry' || evidence.kind === 'alertEntry');
    const entriesByKey = needsEntryIndex ? new Map<string, HandoffEntries[number]>() : undefined;
    if (entriesByKey !== undefined) {
        for (const entry of entries) {
            const key = `${entry.sourceInstance.sourceInstanceId}\u0000${triageEntryRowKey(entry.entryRef)}`;
            if (!entriesByKey.has(key)) entriesByKey.set(key, entry);
        }
    }
    const primary = selected === undefined ? undefined
        : entriesByKey?.get(`${selected.sourceInstanceId}\u0000${triageEntryRowKey(selected.entryRef)}`);
    const linkEntry = primary ?? nativeSubject;
    if (selected !== undefined && primary === undefined) return unavailable('evidenceInvalid');
    const reviewWorkspacePreparation = primary?.reviewWorkspace?.preparation ?? primary?.reviewWorkspacePreparation;
    if (primary !== undefined && input.sessionChoice.kind !== 'existing' && options.resumeStart !== undefined) {
        const recovery = options.resumeStart;
        const original = 'handoff' in recovery ? recovery.handoff : undefined;
        if (recovery.state.kind !== 'single' || recovery.state.actionId !== configured.action.actionId
            || original === undefined || JSON.stringify(original) !== JSON.stringify(input)
            || !sameTriageEntryReference(recovery.state.input.entryRef, primary.entryRef)
            || recovery.entries.length !== 1 || !sameTriageEntryReference(recovery.entries[0]!.entryRef, primary.entryRef)
            || recovery.entries[0]!.sourceInstanceId !== primary.sourceInstance.sourceInstanceId) return unavailable('scopeMismatch');
    }
    let repository = input.context.kind === 'repository' ? input.context.repository : primary?.repository;
    let registry: Awaited<ReturnType<typeof readTriageProjectRegistryV1>> | undefined = healthRead?.registry;
    const readRegistry = async () => registry ??= await readTriageProjectRegistryV1(host, cancellation);
    const suppliedWorkspace = input.context.kind === 'repository' ? input.context.workspace : undefined;
    const sameWorkspace = (left: NonNullable<typeof suppliedWorkspace>, right: NonNullable<typeof suppliedWorkspace>) =>
        left.serverId === right.serverId && left.machineId === right.machineId && left.workspaceId === right.workspaceId && left.rootPath === right.rootPath;
    const matchesRepository = async (workspace: NonNullable<typeof suppliedWorkspace>) => {
        const current = await readRegistry();
        return current.status === 'read' && current.projects.some((project) => project.serverId === workspace.serverId
            && project.machineId === workspace.machineId && 'id' in project.projectKey
            && project.projectKey.id === workspace.workspaceId && project.rootPath === workspace.rootPath
            && project.forge !== undefined && repository !== undefined && sameScmHostingRepositoryIdentity(project.forge, repository));
    };
    if (health?.workspace) {
        const current = await readRegistry();
        const project = current.status === 'read' ? current.projects.find(project => project.reachable
            && 'id' in project.projectKey && project.projectKey.id === health.workspace!.workspaceId
            && project.serverId === health.machine.serverId && project.machineId === health.machine.machineId
            && project.rootPath === health.workspace!.rootPath) : undefined;
        if (!project) return unavailable('scopeMismatch');
        repository = project.forge;
    }
    if (suppliedWorkspace !== undefined && !await matchesRepository(suppliedWorkspace)) return unavailable('repositoryMismatch');
    const localTerminalIndices: number[] = [];
    for (let index = 0; index < input.evidence.length; index += 1) {
        const evidence = input.evidence[index]!;
        if (evidence.kind === 'entry' || evidence.kind === 'alertEntry') {
            if (selected !== undefined && (!sameTriageEntryReference(selected.entryRef, evidence.entry.entryRef)
                || selected.sourceInstanceId !== evidence.entry.sourceInstanceId)) break;
            const facts = entriesByKey?.get(`${evidence.entry.sourceInstanceId}\u0000${triageEntryRowKey(evidence.entry.entryRef)}`);
            if (facts === undefined) break;
            if (selected === undefined && (repository === undefined || facts.repository === undefined
                || !sameScmHostingRepositoryIdentity(repository, facts.repository))) break;
        } else if (evidence.kind === 'hostedCi' || evidence.kind === 'releaseNotes') {
            const evidenceRepository = evidence.kind === 'hostedCi' ? evidence.summary.repository : evidence.repository;
            if (repository === undefined || !sameScmHostingRepositoryIdentity(repository, evidenceRepository)) break;
        } else if (evidence.kind === 'alert' || evidence.kind === 'failure') {
            if (!healthRead) break;
        } else if (evidence.kind === 'localTerminal') {
            localTerminalIndices.push(index);
        }
    }
    const prefetchedOperations = new Map<number, unknown>();
    if (localTerminalIndices.length >= 2) {
        const reads = await Promise.all(localTerminalIndices.map((index) => {
            const evidence = input.evidence[index] as Extract<(typeof input.evidence)[number], { kind: 'localTerminal' }>;
            return host.executeAction('action.operations.get', evidence.operationRef, cancellation).catch(() => null);
        }));
        for (let i = 0; i < localTerminalIndices.length; i += 1) {
            prefetchedOperations.set(localTerminalIndices[i]!, reads[i]);
        }
    }
    for (let index = 0; index < input.evidence.length; index += 1) {
        const evidence = input.evidence[index]!;
        if (evidence.kind === 'entry' || evidence.kind === 'alertEntry') {
            if (selected !== undefined && (!sameTriageEntryReference(selected.entryRef, evidence.entry.entryRef)
                || selected.sourceInstanceId !== evidence.entry.sourceInstanceId)) return unavailable('scopeMismatch');
            const facts = entriesByKey?.get(`${evidence.entry.sourceInstanceId}\u0000${triageEntryRowKey(evidence.entry.entryRef)}`);
            if (facts === undefined) return unavailable('evidenceInvalid');
            if (selected === undefined && (repository === undefined || facts.repository === undefined
                || !sameScmHostingRepositoryIdentity(repository, facts.repository))) return unavailable('repositoryMismatch');
        } else if (evidence.kind === 'hostedCi' || evidence.kind === 'releaseNotes') {
            const evidenceRepository = evidence.kind === 'hostedCi' ? evidence.summary.repository : evidence.repository;
            if (repository === undefined || !sameScmHostingRepositoryIdentity(repository, evidenceRepository)) return unavailable('repositoryMismatch');
        } else if (evidence.kind === 'alert' || evidence.kind === 'failure') {
            if (!healthRead) return unavailable('evidenceInvalid');
        } else if (evidence.kind === 'localTerminal') {
            // The operation address names observation custody, not the worker
            // or original checkout. Read only the existing authorized metadata.
            const rawOperation = prefetchedOperations.has(index)
                ? prefetchedOperations.get(index)
                : await host.executeAction('action.operations.get', evidence.operationRef, cancellation).catch(() => null);
            const read = ActionOperationGetV1ResponseProtocolSchema.safeParse(rawOperation);
            if (!read.success || read.data.kind !== 'found' || read.data.operation.operationId !== evidence.operationRef.operationId
                || read.data.operation.domainRef?.kind !== 'projectCommand') return unavailable('evidenceInvalid');
            const workspace = read.data.operation.domainRef.sourceWorkspace;
            if (workspace === undefined) return unavailable('scopeMismatch');
            if (suppliedWorkspace !== undefined && !sameWorkspace(suppliedWorkspace, workspace)) return unavailable('scopeMismatch');
            if (!await matchesRepository(workspace)) return unavailable('repositoryMismatch');
        }
    }
    const action = { ...configured.action,
        profileId: input.agentChoice.kind === 'profile' ? input.agentChoice.profileId : configured.action.profileId,
        target: { ...configured.action.target, delivery: resolveSessionInputHandoffDeliveryV1(input.delivery, configured.action.target.delivery) },
    };
    if (primary !== undefined && (primary.workflowSubject === null
        || planTriageOfferedActionsV1([action], primary.workflowSubject).length === 0)) return unavailable('configuredActionUnavailable');
    const references = await resolveTriageActionReferencesV1(host, action, cancellation);
    if (references.status !== 'resolved') {
        const failure = references.status === 'referenceUnavailable' ? references.failure : undefined;
        return targetUnavailable('action_references_unresolved', failure?.codes[0] ?? references.status, options.resumeStart, failure);
    }
    let databaseBrief: Extract<ReturnType<typeof DatabaseFindingBriefBuildResultV1ProtocolSchema.parse>, { ok: true }>['brief'] | undefined;
    if (databaseSource !== undefined && options.resumeStart === undefined) {
        const { source }: { source: DatabaseInsightBriefBuildInputV1 } = databaseSource;
        const readOptions = 'captureSelection' in source
            ? { ...cancellation, machineId: source.captureSelection.source.machineId }
            : cancellation;
        try {
            const read = DatabaseFindingBriefBuildResultV1ProtocolSchema.safeParse(await host.executeAction(
                { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1) },
                projectNativeJsonValueForTransport(source), readOptions));
            if (options.signal.aborted || read.success && !read.data.ok && read.data.status === 'cancelled') return finish({ kind: 'cancelled' });
            if (!read.success) return unavailable('evidenceInvalid');
            if (!read.data.ok) {
                const failure = read.data;
                const statsReason = failure.status === 'unavailable' && failure.code === 'database_stats_unavailable'
                    ? DatabaseStatsReasonV1Schema.safeParse(failure.reason) : undefined;
                return finish({ kind: 'unavailable', reason: 'evidenceInvalid' }, undefined, {
                    codes: statsReason?.success ? [failure.code, statsReason.data] : [failure.code],
                });
            }
            databaseBrief = read.data.brief;
        } catch (error) {
            if (options.signal.aborted) return finish({ kind: 'cancelled' });
            if (!isPluginError(error)) throw error;
            return finish({ kind: 'unavailable', reason: 'evidenceInvalid' }, undefined, projectTriageNewSessionFailureV1(error));
        }
    }
    const promptText = taskTake?.delivery.text ?? (databaseBrief === undefined
        ? resolveTriageActionInstructionV1(action, references.prompt?.text ?? null, { task: input.task, context: input.context.kind },
            { translatedSeed: options.translatedSeed })
        : [references.prompt?.text, databaseBrief.text].filter(Boolean).join('\n\n'));
    const forgeEvidence = handoffForgeEvidence(input, healthRead, databaseBrief?.evidence);
    const attachment = forgeEvidence === undefined ? [] : [buildTriageForgeEvidenceAttachmentDraftV1(forgeEvidence)];
    if (attachment.some((item) => !ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(item.value).success)) return unavailable('evidenceInvalid');
    const delivery = action.target.delivery;
    // Configured placement preferences choose a new Session; an existing one
    // keeps its Agent unless the caller supplied an explicit Agent/profile.
    const preferredKey = input.sessionChoice.kind === 'existing' && input.agentChoice.kind === 'configured' ? undefined
        : input.agentChoice.kind === 'target' ? input.agentChoice.targetKey : references.profile?.preferredAgentTargetKey;
    // Nobody is there to choose, so a start by itself without a saved Agent takes the Account's own, or says that one is missing.
    const unattended = options.backgroundSend === true && input.sessionChoice.kind !== 'existing';
    const investigationAgent = unattended || healthRead && (healthRead.kind === 'placement_choice_required'
        || input.sessionChoice.kind !== 'existing' && (delivery === 'send' || preferredKey !== undefined))
        ? await readTriageInvestigationAgentV1(host, preferredKey, cancellation) : undefined;
    const agent = investigationAgent?.selection ?? (preferredKey === undefined ? undefined : await readTriageAgentExecutionTargetV1(host, preferredKey, cancellation));
    if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
    if ((unattended && !healthRead || !investigationAgent && preferredKey !== undefined) && agent?.status !== 'resolved') return finish({ kind: 'selectionRequired', fields: ['agentChoice'] }, options.resumeStart);
    if (healthRead?.kind === 'placement_choice_required' && healthRead.explicitMachineChoice) {
        return finish({ kind: healthRead.kind, reason: healthRead.reason, candidates: healthRead.candidates,
            agents: investigationAgent?.candidates ?? [] }, options.resumeStart);
    }
    // Evidence identifies the failure, not an execution preference. The same Profile/Project
    // owner admits health starts and entry starts; a controller alone is never a fixed choice. The Machine
    // that checks a failing service is: its evidence can only be read there.
    const healthPlacement = healthRead ? resolveTriageActionPlacementV1({ workspaceMode: action.workspaceMode,
        profile: healthRead.explicitMachineChoice ? undefined : references.profile?.preferences, forge: repository,
        ...(health?.explicitMachineChoice ? { selectedMachine: health.machine } : {}),
        ...(health?.checksSubject ? { checkingMachine: { target: health.machine } } : {}),
        ...(health?.workspace ? { workspace: health.workspace } : {}),
        projects: registry?.status === 'read' ? registry.projects : [],
        registryComplete: registry?.status === 'read' && registry.complete }) : undefined;
    const healthExecution = healthPlacement === undefined ? null : readTriageActionExecutionPlacementV1(healthPlacement);
    // A subject whose folder or Agent is still open is not a complete start. The person settles it in the
    // prefilled composer (owner ruling 16:50Z); only a caller with no composer receives this typed choice.
    const unresolvedChoice: Extract<TriageSessionHandoffResultV1, { kind: 'placement_choice_required' }> | undefined = healthRead?.kind === 'placement_choice_required' && healthExecution === null
        ? { kind: healthRead.kind, reason: healthRead.reason, candidates: healthRead.candidates, agents: investigationAgent?.candidates ?? [] }
        : health && investigationAgent && agent?.status !== 'resolved'
            ? { kind: 'placement_choice_required', reason: 'agent_required',
                candidates: [{ machine: health.machine, ...(health.workspace ? { workspace: health.workspace } : {}), reachable: true }],
                agents: investigationAgent.candidates }
            : undefined;
    // An existing Session is not authored again; its handoff keeps the typed choice.
    if (unresolvedChoice !== undefined && input.sessionChoice.kind === 'existing') return finish(unresolvedChoice, options.resumeStart);

    if (primary !== undefined && input.sessionChoice.kind !== 'existing') {
        const startWithAdmittedPrepare = host.startEntrySessionWithAdmittedPrepare;
        const admitted = primary.admittedReviewWorkspace;
        const preparedStart = action.workspaceMode === 'pull_request' && input.task === 'fix' && delivery === 'send'
            && admitted !== undefined && startWithAdmittedPrepare !== undefined ? {
                preparation: admitted.preparation,
                submit: (request: TriageStartEntrySessionInputV1) => startWithAdmittedPrepare(request, admitted.operation),
            } : undefined;
        if (action.workspaceMode === 'pull_request' && primary.reviewWorkspace === undefined && preparedStart === undefined)
            return targetUnavailable('entry_review_workspace_missing');
        if (preparedStart !== undefined && options.resumeStart?.state.kind === 'single') {
            const retained = options.resumeStart.state.input;
            const materialization = retained.destination.kind === 'new' ? retained.destination.materialization : undefined;
            if (retained.sourceInstanceId !== primary.sourceInstance.sourceInstanceId || materialization?.kind !== 'reviewWorkspace'
                || !sameTriageEntryReference(materialization.request.entryRef, primary.entryRef)
                || !pluginJsonValuesEqual(materialization.request.instance, preparedStart.preparation.instance))
                return unavailable('scopeMismatch');
        }
        if (options.resumeStart !== undefined && options.resumeStart.state.kind !== 'single') return unavailable('scopeMismatch');
        const openNewSession = host.openNewSession;
        const executionHost: TriageStartHostV1 = {
            ...host,
            executeAction: (id, value, executionOptions) => host.executeAction(id, value, { ...executionOptions, signal: options.signal }),
            selectActionInput: (request, selectionOptions) => host.selectActionInput(request, { ...selectionOptions, signal: options.signal }),
            ...(openNewSession ? { openNewSession: (request: Parameters<typeof openNewSession>[0],
                authoringOptions?: Parameters<typeof openNewSession>[1]) => openNewSession(request, { ...authoringOptions, signal: options.signal }) } : {}),
        };
        const owner = createTriageEntrySessionStartController(executionHost, { mintCreationKey: options.mintCreationKey,
            ...(preparedStart === undefined ? {} : { preparedStart }) });
        try {
            if (options.resumeStart?.state.kind === 'single') owner.restore(options.resumeStart.state);
            owner.getSnapshot().start({ ...primary, action, savedAction: configured.action, requestedTask: input.task, resolvedReferences: references,
                ...(options.backgroundSend ? { backgroundSend: true, finalOpen: 'suppressed' } : {}),
                ...(forgeEvidence === undefined ? {} : { forgeEvidence }),
                ...(agent?.status === 'resolved' ? { resolvedAgentTarget: agent.agentTarget } : {}),
                ...(preferredKey === undefined ? {} : { preferredAgentTargetKey: preferredKey }) });
            const outcome = await owner.waitForSettled();
            const state = owner.getRecovery();
            const recovery = state === null ? undefined : { entries: [{ entryRef: primary.entryRef,
                sourceInstanceId: primary.sourceInstance.sourceInstanceId }], state, handoff: input };
            if (outcome.phase.kind !== 'settled') {
                if (outcome.authoringResult === 'seeded') return finish({ kind: 'composed', destination: { kind: 'newSessionDraft' } });
                if (outcome.authoringResult === 'cancelled') return finish({ kind: 'cancelled' });
                if (options.signal.aborted) return finish({ kind: 'cancelled' }, recovery);
                if (recovery === undefined && outcome.phase.kind === 'unavailable') {
                    if (delivery === 'compose' && (outcome.phase.reason === 'newSessionUnsupported' || outcome.phase.reason === 'newSessionUnavailable'))
                        return composerUnavailable(outcome.phase.failure);
                    if (delivery === 'send' && outcome.phase.reason === 'newSessionUnsupported' && !options.backgroundSend)
                        return finish({ kind: 'selectionRequired', fields: [preferredKey === undefined ? 'agentChoice' : 'sessionChoice'] });
                }
                const failure = outcome.phase.kind === 'unavailable' ? outcome.phase.failure : undefined;
                return recovery === undefined
                    ? targetUnavailable('entry_start_unavailable', failure?.codes[0] ?? (options.backgroundSend && outcome.phase.kind === 'unavailable' ? outcome.phase.reason : outcome.phase.kind), recovery, failure)
                    : finish({ kind: 'uncertain', phase: 'create', session: null }, recovery, failure);
            }
            const result = outcome.phase.result;
            if (result.type === 'creationPending') return finish({ kind: 'uncertain', phase: 'create', session: null }, recovery);
            if (result.type === 'creationFailed' || result.type === 'workspacePreparationFailed' || result.type === 'rejected') {
                return {
                    ...finish({ kind: 'unavailable', reason: 'targetUnavailable', detail: {
                        reason: 'entry_start_refused',
                        cause: result.type === 'creationFailed' ? readTriageEntryCreationFailureCodeV1(result) : result.reason,
                    } }, recovery, result.type === 'workspacePreparationFailed' ? result.failure : undefined),
                    result,
                };
            }
            const refusal = takeRefusal(result);
            if (refusal !== undefined) return refusal;
            if (options.backgroundSend && 'deliveryFailure' in result && result.deliveryFailure !== undefined) {
                const failure = result.deliveryFailure.diagnostic;
                return { ...targetUnavailable('entry_start_refused', failure.codes[0], recovery, failure), result };
            }
            const session = result.sessionAddress;
            if (session === undefined) return unavailable('sessionUnavailable');
            if (result.type === 'linkPending' || (result.delivery === 'outcomeUnknown' && !options.backgroundSend)) return finish({ kind: 'uncertain',
                phase: result.type === 'linkPending' ? 'link' : 'send', session }, recovery);
            return result.deliveryResult === undefined ? finish({ kind: 'uncertain', phase: 'send', session }, recovery)
                : finish({ kind: 'sendResult', session, result: result.deliveryResult });
        } finally { owner.dispose(); }
    }

    const existing = input.sessionChoice.kind === 'existing' ? options.session : undefined;
    let existingWorkspace: TriageEntrySessionWorkspaceFactsV1 | undefined;
    let verifiedReviewWorkspace: true | undefined;
    let verifyReviewWorkspace: (() => Promise<ReturnType<typeof TriageVerifyExistingReviewWorkspaceResultV1Schema.parse> | undefined>) | undefined;
    if (input.sessionChoice.kind === 'existing' && existing === undefined) return unavailable('sessionUnavailable');
    if (options.resumeStart !== undefined && options.resumeStart.state.kind !== 'handoff') return unavailable('scopeMismatch');
    if (retained !== undefined && (retained.state.handoff.configuredActionId !== input.configuredActionId
        || JSON.stringify(retained.state.handoff) !== JSON.stringify(input)
        || retained.state.input.workspaceMode !== action.workspaceMode
        || (existing !== undefined && (retained.state.serverId !== existing.serverId
            || retained.state.input.destination.kind !== 'existing'
            || retained.state.input.destination.sessionId !== existing.sessionId)))) return unavailable('scopeMismatch');
    if (existing !== undefined) {
        const query = readTriageExistingSessionWorkspaceQueryV1(action.workspaceMode, repository, primary?.ownedTaskProject);
        const workspaceIndependentRepositoryAction = action.workspaceMode === 'repository' && query.workspace === 'any';
        const readSession = workspaceIndependentRepositoryAction ? undefined : host.readSession;
        const status = readSession ? null : await host.readSessionStatus?.(existing, cancellation).catch(() => null);
        // The Home projects the same input capability as the picker. Read it
        // before Take when the accepted workspace no longer limits this Action.
        if (workspaceIndependentRepositoryAction && (!status || !('session' in status)
            || status.session.effectiveAccess?.capabilities.submitAgentInput !== true)) return unavailable('sessionUnavailable');
        const state = readSession ? await readSession(existing.sessionId, cancellation).catch(() => null)
            : status && 'session' in status ? { sessionId: status.session.id, serverId: existing.serverId,
                agentTarget: status.agentTarget, acceptedWorkspace: status.acceptedWorkspace,
                workspace: status.session.machineId ? { machineId: status.session.machineId } : undefined } : null;
        if (state == null || state.serverId !== existing.serverId || state.sessionId !== existing.sessionId) return unavailable('sessionUnavailable');
        const eligibility = evaluateTriageExistingSessionWorkspaceV1(query, state.acceptedWorkspace);
        if (eligibility.kind === 'unsupportedWorkspace') return targetUnavailable('existing_session_workspace_missing', eligibility.cause);
        if (action.workspaceMode !== 'reference_only' && health && (state.serverId !== health.machine.serverId || state.workspace?.machineId !== health.machine.machineId)) return unavailable('scopeMismatch');
        const checkout = state.acceptedWorkspace?.checkout;
        if (action.workspaceMode !== 'reference_only' && health?.workspace
            && (!checkout || !('machineId' in checkout) || !sameWorkspace(health.workspace, checkout))) return unavailable('scopeMismatch');
        if (eligibility.kind === 'unavailable') return eligibility.reason === 'repositoryMismatch'
            ? unavailable(eligibility.reason) : targetUnavailable(eligibility.reason);
        if (workspaceIndependentRepositoryAction && eligibility.kind === 'referenceOnly') existingWorkspace = eligibility;
        if (eligibility.kind === 'workspace') {
            const accepted = eligibility.workspace;
            if (suppliedWorkspace !== undefined && !sameWorkspace(suppliedWorkspace, accepted.checkout)) return unavailable('scopeMismatch');
            if (primary !== undefined && reviewWorkspacePreparation !== undefined) {
                verifyReviewWorkspace = async () => {
                    const verified = TriageVerifyExistingReviewWorkspaceResultV1Schema.safeParse(await host.executeAction(
                        { pluginId: 'happier.triage', localId: TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1 }, { v: 1, session: existing,
                            entryRef: primary.entryRef, sourceInstanceId: primary.sourceInstance.sourceInstanceId,
                            lastKnownLocator: reviewWorkspacePreparation.lastKnownLocator, observed: reviewWorkspacePreparation.observed }, cancellation).catch(() => null));
                    if (!verified.success || verified.data.kind === 'verified' && !sameWorkspace(verified.data.checkout, accepted.checkout)) return undefined;
                    return verified.data;
                };
            }
            if (action.workspaceMode === 'pull_request' && retainedDirectFix === undefined) {
                if (verifyReviewWorkspace === undefined) return targetUnavailable('existing_session_review_preparation_missing');
                const verified = await verifyReviewWorkspace();
                if (verified?.kind !== 'verified') return reviewWorkspaceUnavailable(verified?.failure);
                verifiedReviewWorkspace = true;
            }
            existingWorkspace = { kind: 'selectedProject', directory: accepted.checkout.rootPath };
        }
        const currentAgent = state.agentTarget;
        if (preferredKey !== undefined && (agent?.status !== 'resolved' || currentAgent === undefined
            || currentAgent.identity.pluginId !== agent.agentTarget.identity.pluginId
            || currentAgent.identity.localId !== agent.agentTarget.identity.localId
            || currentAgent.definitionId !== agent.agentTarget.definitionId)) return unavailable('agentMismatch');
        if (delivery === 'compose' && taskTake === undefined && retainedDirectFix === undefined) {
            const composed = await composeSessionInputV1(compositionInput(existing, () =>
                planTriageActionDeliveryV1({ delivery: 'compose', promptText, entries, attachments: attachment })));
            return finishComposition(existing, composed);
        }
    }

    if (taskSession !== undefined && selected !== undefined && primary !== undefined && (delivery === 'send' || composeTask)) {
        const take = planTriageEntryTaskTakeV1(action, {
            ...primary, ...(taskTake === undefined || !('expectedVersion' in taskTake.take) ? {} : { take: taskTake.take }),
        });
        if (take === null || (taskTake !== undefined && (take === undefined || ('kind' in take) !== ('kind' in taskTake.take)))) {
            return unavailable('scopeMismatch');
        }
        if (take !== undefined) {
            if (retained?.state.input.take !== undefined) {
                return completeTaskTake(retained, taskSession, { workspace: existingWorkspace, verifiedReviewWorkspace });
            }
            const claimDelivery = {
                ...(taskTake?.delivery ?? {
                    kind: 'send' as const, returnResult: true as const, idempotencyKey: (options.mintCreationKey ?? mintTriageOpaqueIdV1)(),
                    ...(promptText === null || promptText.trim() === '' ? {} : { text: promptText }),
                    attachments: [{ entryRef: primary.entryRef, display: primary.display,
                        sourceInstanceId: selected.sourceInstanceId, title: primary.presentation.label }],
                }),
                ...(forgeEvidence === undefined ? {} : { forgeEvidence }),
            };
            return completeTaskTake({ entries: [selected], state: { kind: 'handoff', handoff: input, serverId: taskSession.serverId,
                input: { workspaceMode: action.workspaceMode, entryRef: primary.entryRef, display: taskAttachment?.display ?? primary.display,
                    destination: { kind: 'existing', ...taskSession }, take: taskTake?.take ?? take, delivery: claimDelivery },
            } }, taskSession, { workspace: existingWorkspace, verifiedReviewWorkspace });
        }
    }

    let custody: TriageHandoffStartRecoveryV1;
    if (retained !== undefined) custody = retained;
    else {
        // An admitted existing Session already owns its placement. Do not read
        // an unrelated project census just to deliver reference-only input.
        const placement = healthPlacement ?? (existing === undefined
            ? registry === undefined
                ? await readTriageActionPlacementV1(host, action, references.profile?.preferences, repository, cancellation)
                : resolveTriageActionPlacementV1({ workspaceMode: action.workspaceMode, profile: references.profile?.preferences,
                    forge: repository, projects: registry.status === 'read' ? registry.projects : [],
                    registryComplete: registry.status === 'read' && registry.complete })
            : resolveTriageActionPlacementV1({ workspaceMode: action.workspaceMode, projects: [], registryComplete: true }));
        const execution = databaseWorkspace !== undefined && action.workspaceMode === 'reference_only'
            ? { executionTarget: { serverId: databaseWorkspace.serverId, machineId: databaseWorkspace.machineId }, directory: databaseWorkspace.rootPath }
            : readTriageActionExecutionPlacementV1(placement);
        const fixCheckout = action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1 && action.workspaceMode === 'repository'
            && existing === undefined && delivery === 'send'
            ? options.caller?.kind === 'automationRun' ? 'unattended' : 'pressed'
            : undefined;
        const checkout = await readTriageActionCheckoutV1(host, action.workspaceMode, references.profile?.preferences,
            !fixCheckout && existing === undefined && unresolvedChoice === undefined && delivery !== 'compose' ? execution : null, cancellation);
        if (options.signal.aborted) return finish({ kind: 'cancelled' }, options.resumeStart);
        const projectQuery = checkout === 'preparedReviewWorkspace'
            ? repository === undefined ? undefined : { kind: 'repository' as const, repository }
            : { kind: 'saved' as const };
        const profile = action.profileId === null ? {} : { profileId: action.profileId };
        const launchDirectory = readTriageActionLaunchDirectoryV1(execution, checkout,
            // A person whose Preset asks answers in New Session; a start by itself gets the refusal.
            fixCheckout === 'unattended' || (fixCheckout === 'pressed' && checkout !== 'ask'));
        const directSettlement: unknown = existing !== undefined || delivery === 'compose' || unresolvedChoice !== undefined ? undefined
            : execution !== null && launchDirectory !== undefined && agent?.status === 'resolved'
                ? { executionTarget: execution.executionTarget, agentTarget: agent.agentTarget, directory: launchDirectory, ...profile }
                : undefined;
        // Compose is authoring, and so is a send whose start is not complete
        // (owner ruling "Agent actions: one shared flow", 2026-11-07): the
        // prefilled New Session composer owns every remaining choice.
        if (existing === undefined && (delivery === 'compose'
            || (directSettlement === undefined && action.workspaceMode !== 'pull_request'))) {
            const composed = await requestTriageNewSessionAuthoringV1(host, {
                entries, attachments: attachment, promptText, profileId: action.profileId,
                ...(linkEntry === undefined ? {} : { linkEntry }),
                // The configurator shows the record as saved, not this handoff's delivery or Profile choice.
                actionDefault: triageActionDefaultSeedV1(configured.action), checkoutIntent: checkout, signal: options.signal,
                creationReview: triageSessionCreationReviewV1(action),
                ...(agent?.status === 'resolved' ? { agentTarget: agent.agentTarget } : {}),
                placement: execution ?? ((input.context.kind === 'healthAlert' || input.context.kind === 'failure') && input.context.machine
                    ? { executionTarget: input.context.machine } : null), projectQuery,
            });
            if (composed.status === 'unavailable') return composerUnavailable(composed.failure);
            return composed.status === 'seeded' ? finish({ kind: 'composed', destination: { kind: 'newSessionDraft' } })
                : composed.status === 'cancelled' ? finish({ kind: 'cancelled' })
                // A caller with no composer (agent, MCP, CLI) keeps its typed choice request.
                : composed.status === 'unsupported' && unresolvedChoice !== undefined ? finish(unresolvedChoice, options.resumeStart)
                : composed.status === 'unsupported' && delivery !== 'compose'
                    ? finish({ kind: 'selectionRequired', fields: [agent?.status === 'resolved' ? 'sessionChoice' : 'agentChoice'] })
                    : unavailable('composerUnavailable');
        }
        if (existing === undefined && action.workspaceMode === 'pull_request') return targetUnavailable('subject_review_workspace_missing');
        let destination: TriageHandoffStartRecoveryV1['state']['input']['destination'];
        if (existing !== undefined) destination = { kind: 'existing', sessionId: existing.sessionId };
        else {
            const projected = projectTriageNewSessionDestinationV1({ workspaceMode: action.workspaceMode,
                creationKey: (options.mintCreationKey ?? mintTriageOpaqueIdV1)(), settlement: directSettlement, fixCheckout,
                ...(action.profileId === null ? {} : { profileId: action.profileId }) });
            if (projected.status !== 'settled') return targetUnavailable('new_session_destination_refused', projected.reason);
            destination = projected.destination;
        }
        custody = { entries: entries.map((entry) => ({ entryRef: entry.entryRef, sourceInstanceId: entry.sourceInstance.sourceInstanceId })),
            state: { kind: 'handoff', handoff: input,
                serverId: destination.kind === 'new' ? destination.spawn.executionTarget.serverId : existing!.serverId,
                input: { workspaceMode: action.workspaceMode,
                    ...(linkEntry === undefined ? {} : { entryRef: linkEntry.entryRef, display: linkEntry.display }), destination,
                    delivery: { kind: 'send', text: promptText ?? undefined, returnResult: true,
                        idempotencyKey: (options.mintCreationKey ?? mintTriageOpaqueIdV1)(),
                        attachments: entries.map((entry) => ({ entryRef: entry.entryRef, display: entry.display,
                            sourceInstanceId: entry.sourceInstance.sourceInstanceId, title: entry.presentation.label })),
                        ...(forgeEvidence === undefined ? {} : { forgeEvidence }) } } } };
    }
    const invocation = custody.state.input;
    const isConfiguredPullRequestFix = input.task === 'fix' && primary?.workflowSubject === 'pullRequest';
    let deliveryFailure: TriageSessionDeliveryFailureDetailV1 | undefined;
    let deliveryRefusal: ReturnType<typeof targetUnavailable> | undefined;
    let configuredFixWatchBindingId = retained?.state.configuredFixWatchBindingId;
    let effectPhase: 'create' | 'link' | 'send' = invocation.destination.kind === 'new' ? 'create' : 'link';
    let knownSession: ActionSessionAddressV1 | null = invocation.destination.kind === 'existing'
        ? { serverId: custody.state.serverId, sessionId: invocation.destination.sessionId }
        : custody.state.pending?.phase === 'linkPending' || custody.state.pending?.phase === 'openPending'
            ? { serverId: custody.state.serverId, sessionId: custody.state.pending.sessionId } : null;
    // The canonical host Action executor validates each generated Action result at this RPC boundary.
    const execute: TriageSessionActionInvokerV1 = async <TActionId extends TriageSessionActionIdV1>(
        id: TActionId, value: PluginActionInputById[TActionId], executionOptions?: Parameters<TriageSessionActionInvokerV1>[2],
    ): Promise<PluginActionResultById[TActionId]> => {
        if (id === 'session.message.send') effectPhase = 'send';
        const dispatchSessionAction = () => host.executeAction(id, value as unknown as JsonValue, { ...executionOptions, signal: options.signal });
        let result: unknown;
        // An admitted ordinary input keeps its original owner even when Watch changes.
        if (id === 'session.message.send' && isConfiguredPullRequestFix && retainedDirectFix === undefined) {
            const unavailableFix = () => new PluginError({ code: 'triage_configured_fix_unavailable',
                message: 'Retain this Fix input and retry when its original delivery target is available.', retryable: true });
            if (!knownSession || reviewWorkspacePreparation === undefined
                || !('message' in value) || !('idempotencyKey' in value) || typeof value.idempotencyKey !== 'string') throw unavailableFix();
            const watch = { pluginId: 'happier.channels', localId: SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1 };
            const watchOptions = { signal: options.signal, sessionAddress: knownSession };
            const watchState = SessionPullRequestWatchReadResultV1Schema.parse(await host.executeAction(watch,
                { kind: 'get', sessionId: knownSession.sessionId }, watchOptions));
            options.signal.throwIfAborted();
            if (watchState.kind !== 'ready' || watchState.sessionId !== knownSession.sessionId) throw unavailableFix();

            const sourceUrl = (reviewWorkspacePreparation?.lastKnownLocator ?? primary?.lastKnownLocator)?.webUrl;
            const matchingBindings = watchState.bindings.filter(({ link }) =>
                (repository === undefined || link.provider === repository.kind)
                && (sourceUrl === undefined || link.url === sourceUrl));
            if (matchingBindings.length > 1 || (sourceUrl === undefined && matchingBindings.length > 0)) throw unavailableFix();
            const relation = matchingBindings[0];
            const mode = relation?.watch.policy.mode;
            // A paused or exhausted fixing Watch still owns its delivery decision.
            // Retained Watch sends must also reach their original owner after a policy change.
            const legacyWatchRetry = configuredFixWatchBindingId === undefined && retained?.state.uncertainPhase === 'send';
            const binding = mode === 'address' || mode === 'autoFix'
                || typeof configuredFixWatchBindingId === 'string' || legacyWatchRetry ? relation : undefined;
            // Repository-mode Fix also needs the exact PR checkout before ordinary delivery.
            // A fixing Watch keeps its own admission.
            if (!binding && !verifiedReviewWorkspace) {
                const verified = await verifyReviewWorkspace?.();
                options.signal.throwIfAborted();
                if (verified?.kind !== 'verified') {
                    if (retained?.state.uncertainPhase !== 'send') {
                        deliveryRefusal = reviewWorkspaceUnavailable(verified?.failure, custody);
                    }
                    throw unavailableFix();
                }
            }
            const bindingId = binding?.bindingId ?? null;
            // A retry must stay with the owner that may already have accepted the input.
            if (configuredFixWatchBindingId !== undefined ? configuredFixWatchBindingId !== bindingId
                : legacyWatchRetry && bindingId === null) throw unavailableFix();

            configuredFixWatchBindingId = bindingId;
            if (!binding) result = await dispatchSessionAction();
            else {
                const request = SessionPullRequestConfiguredFixInputV1Schema.parse({ kind: 'deliverConfiguredFix', sessionId: knownSession.sessionId,
                    bindingId: binding.bindingId, expectedRevision: binding.revision,
                    pullRequest: { repository: binding.link.repository, number: binding.link.number }, expectedHeadSha: reviewWorkspacePreparation.observed.headSha,
                    delivery: { idempotencyKey: value.idempotencyKey, text: value.message,
                        ...('attachments' in value && value.attachments ? { attachments: value.attachments } : {}) } });
                const delivered = SessionPullRequestConfiguredFixResultV1Schema.parse(await host.executeAction(watch, request, watchOptions).catch((error: unknown) => {
                    // This Watch admission refused before dispatch. An older uncertain send still owns its retry.
                    if (retained?.state.uncertainPhase !== 'send' && isPluginError(error) && error.code === 'channels_pr_watch_not_fixing') {
                        deliveryRefusal = targetUnavailable('session_start_refused', error.code, custody, projectTriageNewSessionFailureV1(error));
                    }
                    throw error;
                }));
                if (delivered.kind !== 'configuredFixResult') throw unavailableFix();
                result = delivered.result;
            }
        } else result = await dispatchSessionAction();
        if (isPluginActionApprovalRequestCreated(result)) {
            throw new PluginError({ code: 'approval_required', details: { artifactId: result.artifactId, actionId: result.actionId } });
        }
        if (id === 'session.spawn_new' && typeof result === 'object' && result !== null && 'type' in result && result.type === 'success'
            && 'sessionId' in result && typeof result.sessionId === 'string') knownSession = { serverId: custody.state.serverId, sessionId: result.sessionId };
        return result as PluginActionResultById[TActionId];
    };
    const deps = { execute, signal: options.signal,
        onDeliveryFailure: (detail: TriageSessionDeliveryFailureDetailV1) => { deliveryFailure = detail; },
        linkSession: async (value: Parameters<NonNullable<Parameters<typeof startEntrySession>[0]['linkSession']>>[0]) => {
            effectPhase = 'link';
            const result = TriageLinkEntryToSessionActionResultV1Schema.parse(await host.executeAction(
                { pluginId: 'happier.triage', localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 }, { v: 1, ...value }, cancellation));
            return result;
        } };
    let result: TriageEntrySessionStartResultV1;
    try {
        if (retainedDirectFix !== undefined && knownSession !== null && existingWorkspace?.kind === 'selectedProject') {
            result = await resumeEntrySessionStart(deps, {
                pending: { type: 'openPending', sessionId: knownSession.sessionId,
                    disposition: retainedDirectFix.pending.disposition, workspace: existingWorkspace },
                serverId: knownSession.serverId, delivery: invocation.delivery, finalOpen: 'suppressed',
            });
        } else if (custody.state.pending !== undefined && invocation.destination.kind === 'new') {
            const pending = custody.state.pending;
            const materialization = invocation.destination.materialization;
            if (materialization.kind === 'reviewWorkspace') return targetUnavailable('retained_review_workspace_unsupported');
            const workspace = materializationWorkspaceFacts(materialization);
            const phase: TriageEntrySessionPendingPhaseV1 = pending.phase === 'creationPending'
                ? { type: 'creationPending', creationKey: invocation.destination.creationKey,
                    spawn: invocation.destination.spawn, directory: materialization.directory, workspace }
                : { type: pending.phase, sessionId: pending.sessionId, disposition: pending.disposition,
                    workspace, ...(pending.delivery === undefined ? {} : { settledDelivery: pending.delivery }) };
            result = await resumeEntrySessionStart(deps, { entryRef: invocation.entryRef, display: invocation.display,
                pending: phase, serverId: custody.state.serverId, delivery: invocation.delivery, finalOpen: 'suppressed' });
        } else result = await startEntrySession(deps, { ...invocation,
            destination: invocation.destination.kind === 'existing' ? { ...invocation.destination, serverId: custody.state.serverId,
                ...(existingWorkspace === undefined ? {} : { workspace: existingWorkspace }),
                ...(verifiedReviewWorkspace === undefined ? {} : { verifiedReviewWorkspace }) } : invocation.destination,
            finalOpen: 'suppressed' });
    } catch (error) {
        if (!isPluginError(error)) throw error;
        const priorUncertainSend = error.data.effectAttempted === false && retained?.state.uncertainPhase === 'send';
        if (!priorUncertainSend && !isActionOutcomeUnknownErrorCodeV1(error.code)) {
            const preparedRepositoryStart = input.context.kind === 'repository' && input.delivery === 'send' && effectPhase === 'create';
            return targetUnavailable('session_start_refused', error.code,
                knownSession !== null || preparedRepositoryStart ? custody : options.resumeStart,
                projectTriageNewSessionFailureV1(error));
        }
        const phase = priorUncertainSend ? 'send' : effectPhase;
        return finish({ kind: 'uncertain', phase, session: knownSession }, { ...custody,
            state: { ...custody.state, uncertainPhase: phase } }, projectTriageNewSessionFailureV1(error));
    }
    if (deliveryRefusal !== undefined) return deliveryRefusal;
    if (result.type === 'creationPending') return finish({ kind: 'uncertain', phase: 'create', session: null }, {
        ...custody, state: { ...custody.state, pending: { phase: 'creationPending' }, uncertainPhase: 'create' } });
    if (result.type === 'creationFailed') {
        const preparedRepositoryStart = input.context.kind === 'repository' && input.delivery === 'send'
            && result.committedSessionId === undefined;
        const reason = readTriageEntryCreationFailureCodeV1(result);
        const refusal = targetUnavailable('session_start_refused', reason, preparedRepositoryStart ? custody : undefined);
        return result.committedSessionId === undefined && reason !== undefined && readTaskTakeRefusalCopyV1(reason) !== undefined
            ? { ...refusal, result: projectTriageEntrySessionStartResultV1(result, invocation) }
            : refusal;
    }
    if (result.type === 'rejected' || result.type === 'workspacePreparationFailed') return targetUnavailable('session_start_refused', result.reason);
    const refusal = result.type === 'linkPending' && (result.takeRefusal !== undefined || result.outsideTake !== undefined)
        ? takeRefusal(projectTriageEntrySessionStartResultV1(result, invocation)) : undefined;
    if (refusal !== undefined) return refusal;
    const session = { serverId: custody.state.serverId, sessionId: result.sessionId };
    if (result.type === 'linkPending' || result.delivery === 'outcomeUnknown') {
        const phase = result.type === 'linkPending' ? 'link' : 'send';
        // A failed Watch read leaves the input ready to retry. No delivery owner
        // has been selected, so it cannot have accepted the input.
        const preDispatch = phase === 'send' && isConfiguredPullRequestFix && configuredFixWatchBindingId === undefined;
        return finish({ kind: 'uncertain', phase, session }, { ...custody,
            state: { ...custody.state, pending: { phase: result.type === 'linkPending' ? 'linkPending' : 'openPending',
                sessionId: result.sessionId, disposition: result.disposition },
                ...(preDispatch ? {} : { uncertainPhase: phase }),
                ...(deliveryFailure === undefined ? {} : { detail: deliveryFailure }),
                ...(configuredFixWatchBindingId === undefined ? {} : { configuredFixWatchBindingId }) } });
    }
    if (result.deliveryResult === undefined) return finish({ kind: 'uncertain', phase: 'send', session }, custody);
    return finish({ kind: 'sendResult', session, result: SessionMessageSendResultV1ProtocolSchema.parse(result.deliveryResult) });
}

export type TriageConfiguredActionRunHostV1 = TriageBulkHostV1 & TriageStartHostV1;
export type TriageConfiguredActionRunRequestV1 = Readonly<{
    actionId: string;
    entries: TriageBulkSessionsRequestV1['entries'];
    /** Original addressed identities, including unavailable/refused rows, on retained continuation. */
    selectedEntries?: TriageLegacyConfiguredStartRecoveryV1['entries'];
    unavailableKeys?: readonly string[];
    destination: 'single' | TriageBulkSessionsRequestV1['destination'];
    settlements?: readonly unknown[];
    singleIntent?: TriageRunConfiguredActionInputV1['singleIntent'];
    reviewChoices?: TriagePullRequestReviewChoiceV1;
    resumeReview?: TriageRunConfiguredActionInputV1['resumeReview'];
    resumeStart?: TriageLegacyConfiguredStartRecoveryV1;
}>;

export async function runTriageConfiguredActionV1(
    host: TriageConfiguredActionRunHostV1,
    request: TriageConfiguredActionRunRequestV1,
    options?: Readonly<{ signal?: AbortSignal; mintCreationKey?: () => string }>,
): Promise<TriageRunConfiguredActionResultV1> {
    if (options?.signal?.aborted) return { v: 1, status: 'cancelled' };
    const refuse = (reason: string): TriageRunConfiguredActionResultV1 => ({
        v: 1, status: 'unavailable', reason,
        ...(request.resumeStart === undefined ? {} : {
            recovery: request.resumeStart,
            ...(request.resumeStart.state.kind === 'bulk' ? {
                results: request.resumeStart.state.units.map((unit) => unit.result),
                refusals: request.resumeStart.state.refusals,
                unavailableKeys: request.resumeStart.state.unavailableKeys,
            } : {}),
        }),
        ...(request.resumeReview === undefined ? {} : {
            result: request.resumeReview.result, reviewInstructions: request.resumeReview.instructions,
        }),
    });
    const intent = request.singleIntent;
    if (intent !== undefined && request.destination !== 'single') return refuse('scopeMismatch');
    const isBulkRecovery = request.destination !== 'single'
        && request.resumeStart?.state.kind === 'bulk'
        && request.resumeReview === undefined;
    let action: TriageActionV1;
    let savedAction: TriageActionV1 | undefined;
    if (intent?.kind === 'orchestrate' || intent?.kind === 'comparison') {
        action = intent.kind === 'orchestrate' ? {
            actionId: 'orchestrate-issue', label: 'Orchestrate this', enabled: true, appliesTo: ['issue'],
            profileId: null, workspaceMode: 'repository', target: { kind: 'agent', promptInvocationId: null, delivery: 'send' },
        } : {
            actionId: 'walk-comparison', label: 'Walk through', enabled: true, appliesTo: ['pullRequest'],
            profileId: null, workspaceMode: 'reference_only', target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
        };
    } else if (isBulkRecovery && request.resumeStart?.state.kind === 'bulk') {
        // The canonical bulk retry owner reads the current catalog once for both
        // mounted and portable callers, rather than reading it a second time here.
        action = request.resumeStart.state.action;
    } else {
        const resolved = await resolveTriageConfiguredActionForExecutionV1(host, request.actionId, undefined,
            options?.signal === undefined ? undefined : { signal: options.signal });
        if (options?.signal?.aborted) return { v: 1, status: 'cancelled' };
        if (resolved.status !== 'resolved') return refuse(resolved.reason);
        const selected = intent === undefined ? resolved.action : applyTriageActionLaunchModeV1(resolved.action, intent.launchMode);
        if (selected === null) return refuse('instructionMissing');
        action = selected;
        savedAction = resolved.action;
    }
    const selectedEntries = request.selectedEntries ?? request.entries.map((entry) => ({ entryRef: entry.entryRef, sourceInstanceId: entry.sourceInstance.sourceInstanceId }));
    const recovery = request.resumeStart;
    if (recovery !== undefined) {
        const matchesEntries = recovery.entries.length === selectedEntries.length && recovery.entries.every((retained, index) => {
            const current = selectedEntries[index];
            return current !== undefined && triageEntryRowKey(retained.entryRef) === triageEntryRowKey(current.entryRef)
                && retained.sourceInstanceId === current.sourceInstanceId;
        });
        const state = recovery.state;
        const matchesStart = state.kind === 'single'
            ? request.destination === 'single' && state.actionId === action.actionId
                && selectedEntries.length === 1
                && triageEntryRowKey(state.input.entryRef) === triageEntryRowKey(selectedEntries[0]!.entryRef)
            : request.destination === state.destination && state.action.actionId === request.actionId;
        if (!matchesEntries || !matchesStart || request.resumeReview !== undefined) {
            return refuse('startContinuationMismatch');
        }
    }
    if (request.destination === 'single' && recovery === undefined && request.resumeReview === undefined) {
        const entry = request.entries.length === 1 ? request.entries[0] : undefined;
        if (entry === undefined) return refuse('singleEntryRequired');
        if (entry.workflowSubject === null || planTriageOfferedActionsV1([action], entry.workflowSubject, intent?.kind === 'orchestrate' ? intent.prompt : undefined).length === 0) {
            return refuse('actionInapplicable');
        }
    }
    const finishReview = async (pending: TriagePendingPullRequestReviewV1, result: TriageStartEntrySessionResultV1): Promise<TriageRunConfiguredActionResultV1> => {
        const basis = { v: 1 as const, result, reviewInstructions: pending.instructions };
        if (request.reviewChoices === undefined) return { ...basis, status: 'awaitingReview' };
        const continuation = await continueTriagePullRequestReviewV1(host, pending, request.reviewChoices, options);
        if (continuation.kind !== 'settled') return { ...basis, status: continuation.kind === 'unknown'
            ? 'reviewUnknown' : continuation.kind === 'cancelled' ? 'awaitingReview' : 'reviewRefused',
            ...(continuation.kind !== 'cancelled' && continuation.failure !== undefined ? { failure: continuation.failure } : {}) };
        const reviewResult = continuation.result;
        if (reviewResult.status === 'refused') return { ...basis, status: 'reviewRefused', reviewResult };
        if (reviewResult.status === 'accepted' && reviewResult.partial) return { ...basis, status: 'reviewPartial', reviewResult };
        const opened = await openLinkedSession({ execute: async (id, input, cancellation) => host.executeAction(id, input, cancellation),
            sessionId: pending.sessionId, signal: options?.signal });
        return { ...basis, status: 'reviewStarted', reviewResult, sessionOpen: opened.status,
            ...(reviewResult.failure === undefined ? {} : { failure: reviewResult.failure }),
            ...(opened.status === 'failed' && opened.failure !== undefined ? { failure: opened.failure } : {}) };
    };
    if (request.resumeReview !== undefined) {
        const { result, instructions } = request.resumeReview;
        const entry = selectedEntries.length === 1 ? selectedEntries[0] : undefined;
        if (request.destination !== 'single' || action.target.kind !== 'reviewStart'
            || action.workspaceMode !== 'pull_request' || entry === undefined
            || (result.type !== 'linked' && result.type !== 'opened') || result.review === undefined
            || triageEntryRowKey(result.review.entryRef) !== triageEntryRowKey(entry.entryRef)
            || result.review.instance.instance.sourceInstanceId !== entry.sourceInstanceId) {
            return refuse('reviewContinuationMismatch');
        }
        // Retained facts are input, not authority: the incumbent final Review Action
        // rereads the source/workspace and admits the canonical review.start request.
        return finishReview({ actionId: action.actionId, sessionId: result.sessionId, review: result.review, instructions }, result);
    }
    if (request.destination === 'single') {
        const entry = request.entries.length === 1 ? request.entries[0] : undefined;
        if (entry === undefined) return refuse('singleEntryRequired');
        const singleHost: TriageStartHostV1 = options?.signal === undefined ? host : {
            ...host,
            executeAction: (id, input, executionOptions) => host.executeAction(id, input, { ...executionOptions, signal: options.signal }),
            selectActionInput: (input, selectionOptions) => host.selectActionInput(input, { ...selectionOptions, signal: options.signal }),
        };
        const owner = createTriageEntrySessionStartController(singleHost, options);
        try {
            if (recovery?.state.kind === 'single') owner.restore(recovery.state);
            owner.getSnapshot().start({ ...entry, action, ...(savedAction === undefined ? {} : { savedAction }),
                ...(intent?.kind === 'orchestrate' ? { orchestrationPrompt: intent.prompt } : {}),
                ...(intent?.kind === 'comparison' ? { comparisonDestination: { kind: 'scmReview', comparison: intent.comparison, view: 'walkthrough' } } : {}),
                ...(intent?.kind === 'configured' && intent.comparisonSource !== undefined ? { comparisonSource: intent.comparisonSource } : {}),
                ...(request.settlements?.[0] === undefined ? {} : { settlement: request.settlements[0] }) });
            const outcome = await owner.waitForSettled();
            const state = owner.getRecovery();
            const retained = state === null ? {} : { recovery: { entries: selectedEntries, state } };
            if (outcome.phase.kind === 'settled' && outcome.review !== null) {
                return finishReview(outcome.review, outcome.phase.result);
            }
            if (outcome.phase.kind === 'settled') return {
                v: 1, status: 'single', result: outcome.phase.result,
                ...retained,
                ...(outcome.review === null ? {} : { reviewInstructions: outcome.review.instructions }),
            };
            if (outcome.authoringResult === 'cancelled' || options?.signal?.aborted) {
                return { v: 1, status: 'cancelled', ...retained };
            }
            if (outcome.phase.kind === 'waitingForApproval') return { v: 1, status: 'unavailable', reason: 'startOutcomeUnknown', ...retained };
            if (outcome.phase.kind === 'unavailable') return { v: 1, status: 'unavailable', reason: outcome.phase.reason,
                ...(outcome.phase.failure === undefined ? {} : { failure: outcome.phase.failure }), ...retained };
            return { v: 1, status: 'seeded' };
        } finally { owner.dispose(); }
    }
    const owner = createTriageBulkEntrySessionsController(host, options);
    const detach = () => owner.dispose();
    options?.signal?.addEventListener('abort', detach, { once: true });
    try {
        if (recovery?.state.kind === 'bulk') {
            if (!owner.restore(recovery.state, request.entries)) return refuse('startContinuationMismatch');
            owner.getSnapshot().retry();
        } else owner.getSnapshot().run({ action, entries: request.entries, destination: request.destination, unavailableKeys: request.unavailableKeys,
            settlementForEntries: (entries) => request.settlements?.[
                request.destination === 'oneSessionForAllEntries' ? 0
                    : request.entries.findIndex((candidate) => candidate.key === entries[0]?.key)
            ],
        });
        const { phase } = await owner.waitForSettled();
        const retryRefusal = owner.getRetryRefusal();
        if (retryRefusal !== null) return refuse(retryRefusal);
        const state = owner.getRecovery();
        if (phase.kind === 'settled') return {
            ...(phase.failure === undefined ? {} : { failure: phase.failure }),
            v: 1, status: 'bulk', unavailableKeys: [...phase.unavailableKeys],
            refusals: phase.refusals.map((refusal) => ({ entryRef: refusal.entry.entryRef, reason: refusal.reason })),
            results: phase.results.map(projectTriageConfiguredBulkResultV1),
            ...(state === null ? {} : { recovery: { entries: selectedEntries, state } }),
        };
        if (phase.kind === 'seeded') return { v: 1, status: 'seeded', entries: [...phase.outcomes],
            ...(phase.unavailableKeys.length === 0 ? {} : { unavailableKeys: [...phase.unavailableKeys] }),
            refusals: phase.refusals.map((refusal) => ({ entryRef: refusal.entry.entryRef, reason: refusal.reason })),
        };
        if (phase.kind === 'unavailable') return { ...refuse(phase.reason),
            ...(phase.failure === undefined ? {} : { failure: phase.failure }) };
        return { v: 1, status: 'cancelled' };
    } finally {
        options?.signal?.removeEventListener('abort', detach);
        owner.dispose();
    }
}
