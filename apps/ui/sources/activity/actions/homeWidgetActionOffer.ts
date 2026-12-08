import { ACTION_INVOKE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowInvocationCompleteReviewRequestV1Schema, WorkflowInvocationRetryResultV1Schema,
    type WorkflowInvocationCompleteReviewRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowInvocationRetryInputV1Schema, type WorkflowInvocationRetryInputV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ForgeCiRunRerunInputV1Schema, ForgeCiMutationResultV1Schema, GITHUB_ACTIONS_PAGE_ID_V1,
    GITHUB_PROJECT_CI_RERUN_FAILED_ACTION_ID_V1 } from '@happier-dev/triage-protocol/ci/v1';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { z } from 'zod';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { buildPluginProjectPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowInvocationRoute } from '@/sync/domains/workflows/workflowRunRoute';

export const HOME_WIDGET_INTERACTION_SOURCE_PREFIX = 'HappierWidget.';
const decisionPrefix = 'home-widget-decision-v1:';
const openPrefix = 'open:';

export type HomeWidgetActionKind = 'allowOnce' | 'deny' | 'approve' | 'retry' | 'markSeen' | 'laterToday';

export type HomeWidgetActionOffer = Readonly<{
    kind: HomeWidgetActionKind;
    target: string;
    actionId: ActionId;
    payload: unknown;
    scope: ServerAccountScope;
    sessionId?: string;
}>;

/** The original Session and Mark seen offers resolve against current Activity facts. */
export function createHomeWidgetActionOffer(subjectId: string,
    offer: Omit<HomeWidgetActionOffer, 'target'>,
): HomeWidgetActionOffer {
    return {
        ...offer,
        target: activityItemInstanceKey(offer.scope, JSON.stringify([subjectId, offer.kind, offer.actionId, offer.payload])),
    };
}

type Decision =
    | Readonly<{ kind: 'approve'; input: WorkflowInvocationCompleteReviewRequestV1 }>
    | Readonly<{ kind: 'workflowRetry'; input: WorkflowInvocationRetryInputV1 }>
    | Readonly<{ kind: 'ciRetry'; input: ReturnType<typeof ForgeCiRunRerunInputV1Schema.parse>; workspaceRefId: string }>;

const targetSchema = z.tuple([z.string().regex(/^[a-f0-9]{64}$/), z.string(), z.string(), z.unknown(), z.string().optional()]);

export function createHomeWidgetDecisionOffer(subject: string, scope: ServerAccountScope, decision: Decision): HomeWidgetActionOffer {
    const { kind, input } = decision;
    const target = decisionPrefix + JSON.stringify([subject, activityItemInstanceKey(scope, subject), kind, input,
        ...(kind === 'ciRetry' ? [decision.workspaceRefId] : [])]);
    return { kind: kind === 'approve' ? kind : 'retry', scope, target, ...decisionAction(decision) };
}

function decisionAction(decision: Decision): Pick<HomeWidgetActionOffer, 'actionId' | 'payload'> {
    if (decision.kind === 'ciRetry') return { actionId: ACTION_INVOKE_ACTION_ID_V1, payload: {
        action: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_PROJECT_CI_RERUN_FAILED_ACTION_ID_V1 },
        input: decision.input,
    } };
    return { actionId: decision.kind === 'approve' ? 'workflow.run.invocations.complete_review' : 'workflow.run.invocations.retry',
        payload: decision.input };
}

function readDecision(kind: string, input: unknown, workspaceRefId: string | undefined): Decision | null {
    switch (kind) {
        case 'approve': {
            const parsed = WorkflowInvocationCompleteReviewRequestV1Schema.safeParse(input);
            return parsed.success && parsed.data.mode === 'use_result' && parsed.data.value === undefined
                && parsed.data.followUp === undefined ? { kind, input: parsed.data } : null;
        }
        case 'workflowRetry': {
            const parsed = WorkflowInvocationRetryInputV1Schema.safeParse(input);
            return parsed.success && parsed.data.input.kind === 'original'
                && parsed.data.acknowledgeUncertainPriorEffects === undefined ? { kind, input: parsed.data } : null;
        }
        case 'ciRetry': {
            const parsed = ForgeCiRunRerunInputV1Schema.safeParse(input);
            return parsed.success && parsed.data.repository.kind === 'github'
                && parsed.data.enableDebugLogging === undefined && workspaceRefId
                ? { kind, input: parsed.data, workspaceRefId } : null;
        }
        default: return null;
    }
}

export type HomeWidgetDecisionTap = Readonly<{
    subject: string;
    target: string;
    kind: Decision['kind'];
    scope: ServerAccountScope;
    widgetKind: 'workflow' | 'status';
    route: string;
}>;

export function createHomeWidgetGithubRoute(scope: ServerAccountScope, workspaceRefId: string): string {
    return buildPluginProjectPageRoutePath({
        workspaceRefId, serverId: scope.serverId,
        pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_ACTIONS_PAGE_ID_V1,
    });
}

export type HomeWidgetPendingAction = Readonly<{
    tap: HomeWidgetDecisionTap;
    target: string;
    phase: 'failed';
    errorCode: string;
    fallback: 'openReview' | 'open';
}>;

export function parseHomeWidgetDecisionTarget(target: string, widgetKind: string, scopes: readonly ServerAccountScope[]) {
    const open = target.startsWith(openPrefix);
    const actionTarget = open ? target.slice(openPrefix.length) : target;
    if (!actionTarget.startsWith(decisionPrefix)) return null;
    let raw: unknown;
    try { raw = JSON.parse(actionTarget.slice(decisionPrefix.length)); } catch { return null; }
    const parsed = targetSchema.safeParse(raw);
    if (!parsed.success) return null;
    const [subject, scopeKey, kind, input, workspaceRefId] = parsed.data;
    const decision = readDecision(kind, input, workspaceRefId);
    if (!decision) return null;
    const decisionWidgetKind = decision.kind === 'ciRetry' ? 'status' : 'workflow';
    if (widgetKind !== decisionWidgetKind) return null;
    const scope = scopes.find(candidate => activityItemInstanceKey(candidate, subject) === scopeKey);
    if (!scope) return { kind: 'unbound' as const };
    const route = decision.kind === 'ciRetry' ? createHomeWidgetGithubRoute(scope, decision.workspaceRefId)
        : createWorkflowInvocationRoute(decision.input.runId, decision.input.invocation.recordId, scope.serverId);
    const tap: HomeWidgetDecisionTap = { subject, target: actionTarget, kind: decision.kind, scope, widgetKind: decisionWidgetKind, route };
    return { kind: 'bound' as const, tap, scope, open, ...decisionAction(decision) };
}

export function settleHomeWidgetAction(tap: HomeWidgetDecisionTap, result: ActionExecuteResult): HomeWidgetPendingAction | undefined {
    let errorCode: string | undefined;
    if (!result.ok) errorCode = result.errorCode;
    else {
        if (tap.kind === 'workflowRetry') {
            const retry = WorkflowInvocationRetryResultV1Schema.safeParse(result.result);
            if (retry.success && retry.data.disposition !== 'accepted') errorCode = retry.data.disposition;
        } else if (tap.kind === 'ciRetry') {
            const ci = ForgeCiMutationResultV1Schema.safeParse(result.result);
            if (ci.success && (ci.data.kind === 'rejected' || ci.data.kind === 'outcome_unknown')) {
                errorCode = ci.data.failure?.code ?? ci.data.kind;
            }
        }
    }
    return errorCode === undefined ? undefined : {
        tap, phase: 'failed', errorCode, target: openPrefix + tap.target, fallback: tap.kind === 'approve' ? 'openReview' : 'open',
    };
}
