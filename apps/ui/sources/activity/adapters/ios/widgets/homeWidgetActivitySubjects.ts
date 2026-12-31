import { createHomeWidgetActionOffer, createHomeWidgetDecisionOffer } from '@/activity/actions/homeWidgetActionOffer';
import { decodeExecutionRunResultObservation } from '@happier-dev/protocol/execution/runs/resultContract';
import { WorkflowResultContractSchema, workflowWaitAsksForAnswerV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import type { ActivitySurfaceDeliveryAdmission } from '@/activity/delivery/resolveActivitySurfaceDeliveryAdmission';
import { buildActivitySurfaceViewModel, type ActivitySurfaceItemViewModel } from '@/activity/presentation/buildActivitySurfaceViewModel';
import { readLiveActivityAskRequest, readLiveActivityPermissionChoices } from '@/activity/presentation/buildLiveActivitySessionFacts';
import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { buildSessionPermissionChoiceActionAnswer, getSessionPermissionChoiceKind } from '@/sync/ops/sessionPermissionChoices';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import type { WorkflowActionExecute } from '@/sync/domains/workflows/callWorkflowAction';
import { readWorkflowPlanResult } from '@/sync/domains/workflows/workflowPlanReview';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import type { HomeWidgetSubject, HomeWidgetTemplateData } from './homeWidgetData';

const itemKinds = {
    workflow: { kind: 'workflow', glyph: 'arrow.triangle.branch' },
    triage: { kind: 'triage', glyph: 'tray' },
    review: { kind: 'reviews', glyph: 'checkmark.seal' },
} as const satisfies Record<ActivitySurfaceItemViewModel['glyph'], Pick<HomeWidgetSubject, 'kind' | 'glyph'>>;

export function projectHomeWidgetRowState(status: ActivitySurfaceItemViewModel['workStatus']): 'failed' | 'waiting' | 'running' | 'ok' {
    if (status.tone === 'danger') return 'failed';
    if (status.bucket === 'needs_you' || status.attentionType === 'decision' || status.attentionType === 'approval') return 'waiting';
    return status.bucket === 'working' ? 'running' : 'ok';
}

function projectWorkflowSteps(item: ActivitySurfaceItemViewModel): HomeWidgetTemplateData | null {
    if (!item.progress) return null;
    const { completed, total } = item.progress;
    const { stepNames, currentStepIndex, heldStepIndex, failedStepIndex } = item.workflow ?? {};
    return {
        template: 'steps', total,
        steps: Array.from({ length: Math.min(total, 12) }, (_, index) => ({
            name: stepNames?.[index] ?? undefined,
            state: index === heldStepIndex ? 'waiting' : index === failedStepIndex ? 'failed'
                : index === currentStepIndex ? 'running' : index < completed ? 'done' : 'pending',
        })),
    };
}

function projectTriageQueue(item: ActivitySurfaceItemViewModel, since: number): HomeWidgetTemplateData | null {
    const queue = item.triage;
    if (queue?.outstanding === undefined) return null;
    const titles = queue.headTitle === undefined ? [] : [queue.headTitle, ...(queue.tailTitles ?? [])];
    return {
        template: 'list',
        count: queue.partial ? { atLeast: queue.outstanding, coverage: '' } : { exact: queue.outstanding },
        rows: titles.map(title => ({ title, state: 'unknown', since })),
    };
}

/** Adapt the same admitted Activity facts the islands and existing widget use. */
export function projectHomeWidgetActivitySubjects(
    admission: ActivitySurfaceDeliveryAdmission,
    scopes: ReadonlyMap<string, ServerAccountScope>,
    policy: ActivitySurfacePolicy,
): HomeWidgetSubject[] {
    const result: HomeWidgetSubject[] = [];
    for (const candidate of admission.candidates) {
        const address = normalizeSessionAddress(candidate.address?.serverId ?? candidate.serverId ?? candidate.session.serverId, candidate.sessionId);
        const scope = address && scopes.get(address.serverId);
        const privacy = admission.privacyModeFor(candidate);
        if (!scope || !privacy) continue;
        const view = buildActivitySurfaceViewModel({
            candidate, policy, showMachinePath: false, showPreviewText: policy.widgets.showPreviewText,
            isPrimary: false, resolveCandidatePrivacyMode: admission.privacyModeFor, widget: true,
        });
        const since = view.sinceMs ?? view.updatedAt;
        const id = activityItemInstanceKey(scope, JSON.stringify(['session', candidate.sessionId]));
        const request = view.previewCeiling === 'include_preview' && view.canExecuteDirectActions
            ? readLiveActivityAskRequest(candidate) : null;
        const actionOffers = request?.kind === 'permission' ? (() => {
            const choices = readLiveActivityPermissionChoices(candidate, request);
            const allow = choices.find(choice => getSessionPermissionChoiceKind(choice) === 'approve');
            const deny = choices.find(choice => getSessionPermissionChoiceKind(choice) === 'deny');
            const { sessionId } = candidate;
            return ([['allowOnce', allow], ['deny', deny]] as const).flatMap(([kind, choice]) => choice
                ? [createHomeWidgetActionOffer(id, {
                    kind, scope, sessionId, actionId: 'session.permission.respond',
                    payload: { sessionId, requestId: request.id, ...pendingRequestOccurrenceFacts(request),
                        ...(request.turnId ? { turnId: request.turnId } : {}),
                        ...buildSessionPermissionChoiceActionAnswer(choice) },
                })] : []);
        })() : undefined;
        result.push({
            kind: 'sessions', glyph: 'terminal', id,
            title: view.title, subtitle: candidate.workStatus.word, source: '',
            ...(view.identity?.kind === 'agent' && { agentId: view.identity.assetKey }),
            recency: view.updatedAt, state: 'ok', privacy: view.previewCeiling, unit: { kind: 'count' },
            window: { start: since, end: view.updatedAt, label: '' },
            actionOffers,
            ...(view.askSinceMs !== undefined && { needsYou: { since: view.askSinceMs, question: view.askHeadline } }),
            data: { template: 'list', count: { exact: 1 }, rows: [{
                title: view.title, whisper: view.askHeadline ?? undefined, since, state: projectHomeWidgetRowState(candidate.workStatus),
            }] },
        });
    }
    for (const candidate of admission.items ?? []) {
        const privacy = admission.privacyModeFor(candidate);
        if (!privacy) continue;
        const item = buildActivitySurfaceViewModel({ candidate, privacyMode: privacy, showPreviewText: policy.widgets.showPreviewText });
        const kind = itemKinds[item.glyph];
        const asOf = candidate.meaningfulActivityAt;
        const since = candidate.sinceMs ?? asOf;
        const state = projectHomeWidgetRowState(item.workStatus);
        const needsYou = candidate.template === 'needs_you'
            ? { since, question: item.subtitle ?? undefined } : undefined;
        const data = kind.kind === 'workflow' ? projectWorkflowSteps(item)
            : kind.kind === 'triage' ? projectTriageQueue(item, since) : null;
        result.push({
            ...kind, id: item.key, title: item.title, subtitle: item.workStatus.word, source: '',
            recency: asOf, state: 'ok', privacy: item.previewCeiling, unit: { kind: 'count' },
            ...(item.previewCeiling === 'include_preview' && candidate.workflowFailureSeenInput && {
                actionOffers: [createHomeWidgetActionOffer(item.key, {
                    kind: 'markSeen', scope: candidate.scope, actionId: 'workflow.run.read_state.set',
                    payload: candidate.workflowFailureSeenInput,
                })],
            }),
            ...(candidate.subject.kind === 'workflow_run' && item.previewCeiling === 'include_preview' && {
                openRoute: candidate.openRoute,
            }),
            ...(candidate.subject.kind === 'workflow_run' && candidate.openTarget.kind === 'workflow_run'
                && item.previewCeiling === 'include_preview' && (candidate.openTarget.invocationId !== undefined || item.workStatus.state === 'failed') && {
                workflowDecision: {
                    kind: candidate.openTarget.invocationId === undefined ? 'failure' : 'hold',
                    scope: candidate.scope, runId: candidate.subject.runId,
                    invocationId: candidate.openTarget.invocationId, observedAt: asOf,
                },
            }),
            window: { start: since, end: asOf, label: '' }, needsYou,
            data: data ?? (kind.kind !== 'reviews'
                ? { template: 'status', status: state, detail: item.workStatus.word, since }
                : { template: 'list', count: { exact: 1 }, rows: [{
                    state, title: item.title, whisper: item.subtitle ?? undefined, since, needsYou: needsYou !== undefined,
                }] }),
        });
    }
    return result;
}

/** Resolve operands while producing the snapshot for an installed pin. */
export async function readHomeWidgetWorkflowAction(subject: HomeWidgetSubject, execute: WorkflowActionExecute, signal: AbortSignal): Promise<HomeWidgetSubject> {
    const target = subject.workflowDecision;
    if (!target || subject.privacy !== 'include_preview') return subject;
    const { scope, runId } = target;
    const actions = createWorkflowRunDetailActions({ execute });
    const { run, callerAccess, definition, acceptedContext } = await actions.getRun(runId, signal, { includeUsage: false });
    if (!callerAccess.canEdit || signal.aborted || run.id !== runId) return subject;
    let invocationId: string;
    if (target.kind === 'hold') {
        if (run.heldCount !== 1 || !run.heldStep || run.heldStep.kind === 'child_session_permission'
            || (target.invocationId !== undefined && run.heldStep.invocationId !== target.invocationId)) return subject;
        invocationId = run.heldStep.invocationId;
    } else {
        if (run.state !== 'failed') return subject;
        const failed = await actions.listInvocations({ runId, lifecycles: ['failed'], includeContent: true }, signal);
        if (failed.nextCursor !== undefined || failed.parentRevision !== run.revision || signal.aborted) return subject;
        const { selectWorkflowRunFailureInvocation } = await import('@/components/workflows/run/workflowRunDetailPresentation');
        const { projectWorkflowInvocationStructure } = await import('@/components/workflows/run/workflowInvocationStructure');
        const structure = projectWorkflowInvocationStructure({ definition, frozenChildren: acceptedContext.frozenChildren,
            invocations: failed.invocations,
            progressByInvocationId: new Map(failed.invocationDetails?.map(({ index, progress }) => [index.id, progress])) });
        const failure = selectWorkflowRunFailureInvocation({ invocations: failed.invocations,
            firstFailedInvocationId: failed.invocations[0]?.id ?? null, structure });
        if (!failure) return subject;
        invocationId = failure.id;
    }
    const { invocation } = await actions.getInvocation({ runId, invocationId }, signal);
    const { index, progress } = invocation;
    if (signal.aborted || index.id !== invocationId || index.runId !== runId || invocation.parentRevision !== run.revision) return subject;
    const reference = { recordId: invocationId };
    if (target.kind === 'hold') {
        if (index.lifecycle !== 'waiting_for_review') return subject;
        const contract = WorkflowResultContractSchema.safeParse(progress.resultContract);
        // A Wait that requires a value must be answered in the editor. For a
        // held result the owner already stores the value at this exact revision.
        const canUseStoredResult = progress.blockKind === 'wait'
            ? (contract.success || progress.resultContract === undefined) && progress.result === undefined
                && !workflowWaitAsksForAnswerV1({ result: contract.data, choices: progress.wait?.choices })
            : progress.result !== undefined && (contract.success || progress.resultContract === undefined)
                && decodeExecutionRunResultObservation({ encoding: 'typed', value: progress.result }, contract.data).ok
                && !(contract.data?.kind === 'json' && readWorkflowPlanResult(progress.result));
        if (!canUseStoredResult) return subject;
        const offer = createHomeWidgetDecisionOffer(subject.id, scope, { kind: 'approve', input: {
            runId, invocation: reference, expectedContentRevision: index.contentRevision, mode: 'use_result',
        } });
        return { ...subject, actionOffers: [offer, ...(subject.actionOffers ?? [])] };
    }
    if (index.lifecycle !== 'failed') return subject;
    const { projectWorkflowInvocationRecovery } = await import('@/components/workflows/run/workflowRunDetailPresentation');
    const recovery = projectWorkflowInvocationRecovery({ run, invocation: index, progress,
        recoveryAvailability: invocation.recoveryAvailability, machineHomeDirectory: null });
    // The Run screen also sends its plain Retry for non-step invocations as fresh_agent.
    const retryFresh = recovery.canRetryFreshAgent || recovery.canRetry;
    if (recovery.canRetrySameConversation === retryFresh || recovery.requiresUncertaintyAcknowledgement) return subject;
    const offer = createHomeWidgetDecisionOffer(subject.id, scope, { kind: 'workflowRetry', input: {
        runId, invocation: reference, expectedRevision: run.revision, causalInvocationIds: [...recovery.retryCausalInvocationIds],
        conversation: recovery.canRetrySameConversation ? 'same_conversation' : 'fresh_agent', input: { kind: 'original' },
    } });
    return { ...subject, actionOffers: [offer, ...(subject.actionOffers ?? [])] };
}
