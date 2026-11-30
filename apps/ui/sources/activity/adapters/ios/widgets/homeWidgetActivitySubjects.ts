import { createHomeWidgetActionOffer } from '@/activity/actions/homeWidgetActionOffer';
import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import type { ActivitySurfaceDeliveryAdmission } from '@/activity/delivery/resolveActivitySurfaceDeliveryAdmission';
import { buildActivitySurfaceViewModel, type ActivitySurfaceItemViewModel } from '@/activity/presentation/buildActivitySurfaceViewModel';
import { readLiveActivityAskRequest, readLiveActivityPermissionChoices } from '@/activity/presentation/buildLiveActivitySessionFacts';
import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { buildSessionPermissionChoiceActionAnswer, getSessionPermissionChoiceKind } from '@/sync/ops/sessionPermissionChoices';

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
                    payload: { sessionId, requestId: request.id, ...(request.turnId ? { turnId: request.turnId } : {}),
                        ...buildSessionPermissionChoiceActionAnswer(choice) },
                })] : []);
        })() : undefined;
        result.push({
            kind: 'sessions', glyph: 'terminal', id,
            title: view.title, subtitle: candidate.workStatus.word, source: '',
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
