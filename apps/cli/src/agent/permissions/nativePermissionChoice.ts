import {
    NativePermissionChoiceAnswerV1Schema,
    NativePermissionChoicesV1Schema,
    type NativePermissionChoicesV1,
    type NativePermissionChoiceAvailabilityV1,
} from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { evaluatePermissionResponseAuthorityV1, type PermissionResponseModeAdmission } from '@happier-dev/agents/permissions';
import { isPermissionMode } from '@/api/permissionModes';
import { admitSessionPermissionMode } from '@/agent/runtime/permissions/modeCanonical';
import type { PermissionResult } from './BasePermissionHandler';
import type { HappierActionPermissionDecision } from '@/agent/tools/happierTools/resolveHappierActionForMcpToolName';
import { deepEqual } from '@/utils/deterministicJson';

/** Native responses that require a mode use the Session host's mode admission. */
export const admitPermissionResponseMode: PermissionResponseModeAdmission = (mode) => {
    const admitted = admitSessionPermissionMode({ mode: isPermissionMode(mode) ? mode : 'yolo' });
    return admitted.ok || admitted.reason === 'permission_mode_not_granted'
        ? { ok: true } : { ok: false, reason: admitted.reason };
};

export function projectNativePermissionChoiceAvailability(
    offered: NativePermissionChoicesV1,
    relationship?: 'owner' | 'sharedApprover',
): NativePermissionChoiceAvailabilityV1[] {
    return offered.choices.map(({ id, scope, response }) => ({
        choiceId: id,
        ...evaluatePermissionResponseAuthorityV1({
            response,
            nativeScope: scope,
            nativeChoice: { id, source: offered.source },
            relationship,
            admitMode: admitPermissionResponseMode,
        }),
    }));
}

/** A required answer can be refused by host policy, but host policy cannot supply an approval. */
export function filterAutomaticPermissionDecision(
    decision: PermissionResult | null,
    requiresAnswer: boolean,
): PermissionResult | null {
    return requiresAnswer && decision?.decision !== 'denied' && decision?.decision !== 'abort' ? null : decision;
}

/** Omitted fields in a native observation are unobserved, never an invented vendor answer. */
export function observedPermissionResultMatches(accepted: unknown, observed: unknown): boolean {
    if (!accepted || !observed || typeof accepted !== 'object' || typeof observed !== 'object'
        || Array.isArray(accepted) || Array.isArray(observed)) return deepEqual(accepted, observed);
    return Object.entries(observed).every(([key, value]) => {
        const acceptedValue = Reflect.get(accepted, key);
        // Native observations report the disposition, not the host's accepted
        // persistence scope. The acknowledged choice retains that scope.
        if (key === 'decision' && value === 'approved'
            && (acceptedValue === 'approved_for_session' || acceptedValue === 'approved_execpolicy_amendment')) return true;
        return deepEqual(acceptedValue, value);
    });
}

/** Preserve the canonical vendor decision payload without the transport's approved/id fields. */
export function nativePermissionResult(response: Pick<PermissionResult,
    'decision' | 'nativeChoice' | 'mode' | 'allowedTools' | 'updatedPermissions' | 'execPolicyAmendment'
>): PermissionResult {
    return {
        decision: response.decision,
        ...(response.nativeChoice !== undefined ? { nativeChoice: response.nativeChoice } : {}),
        ...(response.mode !== undefined ? { mode: response.mode } : {}),
        ...(response.allowedTools !== undefined ? { allowedTools: response.allowedTools } : {}),
        ...(response.updatedPermissions !== undefined ? { updatedPermissions: response.updatedPermissions } : {}),
        ...(response.execPolicyAmendment !== undefined ? { execPolicyAmendment: response.execPolicyAmendment } : {}),
    };
}

/** Select only the exact current native offer; caller authority and application stay with the handler. */
export function resolveNativePermissionChoice(offeredValue: unknown, answerValue: unknown) {
    const offered = NativePermissionChoicesV1Schema.safeParse(offeredValue);
    const answer = NativePermissionChoiceAnswerV1Schema.safeParse(answerValue);
    if (!offered.success || !answer.success || offered.data.requirementId !== answer.data.requirementId) return null;
    // An id two answers share names neither: a "Deny" must never apply the grant beside it.
    const [choice, ambiguous] = offered.data.choices.filter(candidate => candidate.id === answer.data.choiceId);
    if (!choice || ambiguous || (answer.data.feedback !== undefined && choice.allowsFeedback !== true)) return null;
    const result = nativePermissionResult({ ...choice.response, decision: choice.decision, nativeChoice: answer.data });
    return { choice, answer: answer.data, result, response: {
        ...choice.response,
        approved: choice.decision !== 'denied' && choice.decision !== 'abort',
        decision: choice.decision,
        nativeChoice: answer.data,
    } };
}

/** Translate a simple decision only when the native offer has one exact decision/scope match. */
export function resolveMediatedNativePermissionChoice(
    offered: NativePermissionChoicesV1 | undefined,
    decision: 'allow' | 'deny' | 'abort' | undefined,
    scope: 'request' | 'session' | undefined,
) {
    if (!offered || !decision || !scope) return undefined;
    const inScope = offered.choices.filter(choice => choice.scope === (scope === 'session' ? 'session' : 'once'));
    const select = (accepts: (candidate: NativePermissionChoicesV1['choices'][number]['decision']) => boolean) =>
        inScope.filter(choice => accepts(choice.decision));
    // Deny prefers the offered denial; Stop answers a deny only when no denial is offered.
    const matches = decision === 'allow'
        ? select(value => value === 'approved' || value === 'approved_for_session')
        : decision === 'abort' ? select(value => value === 'abort')
            : select(value => value === 'denied').length > 0 ? select(value => value === 'denied') : select(value => value === 'abort');
    // A simple decision cannot select between distinct native offers.
    return matches.length === 1
        ? { requirementId: offered.requirementId, choiceId: matches[0]!.id }
        : undefined;
}

/**
 * The public Allow/Deny answer of `session.permission.respond` (CLI, Agent, MCP, voice)
 * for a native-offer request: the one exactly matching offered choice, or none.
 * Grants beyond the decision (mode, tool rules, amendments, answers) are never offered natively.
 */
export function resolvePlainNativePermissionChoice(
    offered: NativePermissionChoicesV1 | undefined,
    response: Readonly<{ approved?: boolean; decision?: PermissionResult['decision']; mode?: unknown;
        allowedTools?: unknown; allowTools?: unknown; updatedPermissions?: unknown; execPolicyAmendment?: unknown; answers?: unknown }>,
) {
    if (response.approved === undefined || response.mode !== undefined || response.allowedTools !== undefined
        || response.allowTools !== undefined || response.updatedPermissions !== undefined
        || response.execPolicyAmendment !== undefined || response.answers !== undefined) return undefined;
    const decision = response.decision ?? (response.approved ? 'approved' : 'denied');
    if (response.approved !== (decision !== 'denied' && decision !== 'abort')) return undefined;
    switch (decision) {
        case 'approved': return resolveMediatedNativePermissionChoice(offered, 'allow', 'request');
        case 'approved_for_session': return resolveMediatedNativePermissionChoice(offered, 'allow', 'session');
        case 'denied': return resolveMediatedNativePermissionChoice(offered, 'deny', 'request');
        case 'abort': {
            // A Stop is over once pressed; its scope only says how far the Agent carries what comes with it.
            const [stop, ambiguous] = offered?.choices.filter(choice => choice.decision === 'abort') ?? [];
            return offered && stop && !ambiguous ? { requirementId: offered.requirementId, choiceId: stop.id } : undefined;
        }
        default: return undefined;
    }
}

/**
 * Whether earlier Session answers already named everything a Session answer to this offer would name.
 * The Agent's producer states that extent in `allowedTools`; an offer without one is asked again.
 */
export function isNativeSessionAnswerRecorded(
    offered: NativePermissionChoicesV1 | undefined,
    recorded: Pick<ReadonlySet<string>, 'has'>,
): boolean {
    return offered?.choices.some(({ id, scope, decision, response }) => scope === 'session'
        && (decision === 'approved' || decision === 'approved_for_session') && response.mode === undefined
        && Boolean(response.allowedTools?.length) && response.allowedTools!.every(name => recorded.has(name.trim()))
        && evaluatePermissionResponseAuthorityV1({
            response, nativeScope: scope, nativeChoice: { id, source: offered.source },
            relationship: 'owner', admitMode: admitPermissionResponseMode,
        }).allowed) ?? false;
}

/** A policy owner may select an exact offered grant. */
export function resolveNativePermissionImmediateDecision<T extends PermissionResult>(
    decision: T | null,
    nativeChoices: NativePermissionChoicesV1 | undefined,
    policyOwner?: ResolvedMcpToolIdentityV1 | Extract<HappierActionPermissionDecision, { actionId: string }> | 'managed_mcp_transport' | 'tool_list' | 'session_grant' | 'execution_run' | 'workspace_read' | 'native_plan_subagent' | 'session_full_access' | null,
): PermissionResult | null {
    if (!nativeChoices || !decision || decision.nativeChoice) return decision;
    if (decision.decision === 'denied' || decision.decision === 'abort') {
        const answer = resolveMediatedNativePermissionChoice(nativeChoices, decision.decision === 'abort' ? 'abort' : 'deny', 'request');
        const selected = answer ? resolveNativePermissionChoice(nativeChoices, answer) : null;
        if (!selected) return decision;
        return {
            ...selected.result,
            ...(decision.reasonCode ? { reasonCode: decision.reasonCode } : {}),
            ...(decision.storedRefusalReason ? { storedRefusalReason: decision.storedRefusalReason } : {}),
            ...(decision.rationale !== undefined ? {
                rationale: decision.rationale,
                ...(selected.choice.allowsFeedback === true
                    ? { nativeChoice: { ...selected.answer, feedback: decision.rationale } } : {}),
            } : {}),
        };
    }
    if (!policyOwner) return null;
    const answer = resolveMediatedNativePermissionChoice(nativeChoices, 'allow',
        decision.decision === 'approved_for_session' ? 'session' : 'request');
    const selected = answer && resolveNativePermissionChoice(nativeChoices, answer);
    if (!selected) return null;
    // A once label must never carry a reusable rule or a mode change.
    if (policyOwner === 'tool_list' || policyOwner === 'workspace_read'
        || policyOwner === 'native_plan_subagent' || policyOwner === 'session_full_access') {
        const { scope, decision, response } = selected.choice;
        if (scope !== 'once' || decision !== 'approved' || !response.approved
            || !evaluatePermissionResponseAuthorityV1({ response }).allowed) return null;
    }
    return selected.result;
}

/** Apply an immediate offered answer at the handler, before returning it to SDK waiters. */
export async function applyNativePermissionImmediateDecision(
    decision: PermissionResult,
    context?: Readonly<{ nativeChoices?: NativePermissionChoicesV1; acknowledgeDecisionApplication?: (decision: PermissionResult) => Promise<void> }>,
): Promise<PermissionResult> {
    if (context?.nativeChoices && decision.nativeChoice) await context.acknowledgeDecisionApplication?.(decision);
    return decision;
}
