import * as React from 'react';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type SessionPendingRequest, type SessionPendingRequestLists } from '@happier-dev/session-core/pending';

import { useOptionalSessionTranscriptSource, useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { useProjectedPendingRequest } from '@/components/sessions/transcript/source/useProjectedPendingRequest';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { readExitPlanInput, useExitPlanApproval, type ExitPlanApproval, type NativePlanRequest } from './exitPlanApproval';

import { nativePlanTaskSource } from './planChangeRoute';

const NativePlanApprovalContext = React.createContext<Readonly<{
    requestId: string;
    approval: ExitPlanApproval;
    answeredByCard: boolean;
}> | null>(null);

export function useScopedNativePlanApproval(requestId?: string | null) {
    const current = React.useContext(NativePlanApprovalContext);
    return current && current.requestId === requestId ? current.approval : null;
}

/** Whether the plan's own card answers here, so no permission row stands beside it. */
export function useNativePlanAnsweredByCard(requestId?: string | null) {
    const current = React.useContext(NativePlanApprovalContext);
    return current !== null && current.requestId === requestId && current.answeredByCard;
}

/** The plan body and its separate native answer controls share the same attempt. */
export function NativePlanApprovalScope({ toolName, ...plan }: OfferedPlanProps & Readonly<{ toolName: string }>) {
    // Every tool row passes here, so only a plan may follow the Session.
    return normalizeToolNameForView(toolName) === 'ExitPlanMode' ? <OfferedPlanScope {...plan} /> : <>{plan.children}</>;
}

type OfferedPlanProps = React.PropsWithChildren<Readonly<{
    request?: PlanRequestPresentation | null;
    input: unknown;
    /** This place draws the plan and answers it. */
    answersWithCard?: boolean;
}>>;

type PlanRequestPresentation = NativePlanRequest & Readonly<{ requestCreatedAt?: number | null }> &
    Partial<Pick<NonNullable<ToolCall['permission']>, 'status' | 'kind' | 'decisionActor'>>;

function OfferedPlanScope({ request, input, answersWithCard = false, children }: OfferedPlanProps) {
    const source = useOptionalSessionTranscriptSource();
    const existing = useScopedNativePlanApproval(request?.id);
    if (!source || !request || existing) return <>{children}</>;
    const createdAt = request.requestCreatedAt ?? pendingRequestOccurrenceFacts(request).requestCreatedAt;
    const key = pendingRequestOccurrenceKey({
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, requestCreatedAt: createdAt,
    });
    return <NativePlanApprovalProvider key={key} request={{ ...request, createdAt }} input={input} answersWithCard={answersWithCard}>{children}</NativePlanApprovalProvider>;
}

function NativePlanApprovalProvider({ request, input, answersWithCard, children }: React.PropsWithChildren<Readonly<{ request: PlanRequestPresentation; input: unknown; answersWithCard: boolean }>>) {
    const source = useSessionTranscriptSource();
    const address = { sessionId: source.sessionId, serverId: source.serverId, requestId: request.id };
    const mayBePending = source.actions !== null && (request.status === undefined || request.status === 'pending');
    const permission = useProjectedPendingRequest(source, 'permission', mayBePending ? request.id : null);
    // Older Agents presented ExitPlanMode as a user action.
    const legacy = useProjectedPendingRequest(source, 'user_action', mayBePending && request.kind !== 'permission' ? request.id : null);
    const active = permission ?? legacy;
    const [captured, setCaptured] = React.useState<SessionPendingRequest | null>(null);
    const expected = { ...address, ...pendingRequestOccurrenceFacts({
        turnId: request.turnId ?? captured?.turnId,
        createdAt: request.createdAt ?? captured?.requestCreatedAt ?? captured?.createdAt,
        requestCreatedAt: request.requestCreatedAt,
        ...(request.createdAtIsTranscriptOnly === true ? { createdAtIsTranscriptOnly: true as const } : {}),
    }) };
    function matchesOffer(row: Readonly<{ tool: string; turnId?: string; createdAt?: number | null; requestCreatedAt?: number; createdAtIsTranscriptOnly?: true }>) {
        return normalizeToolNameForView(row.tool) === 'ExitPlanMode'
            && matchesPendingRequestOccurrence(expected, {
                ...address, ...pendingRequestOccurrenceFacts(row),
            });
    }
    const matching = active && matchesOffer(active) ? active : null;
    const completion = source.useAgentStateSelection(state => {
        const row = state?.completedRequests?.[request.id];
        return row && matchesOffer(row) ? row : null;
    });
    React.useEffect(() => {
        if (matching) setCaptured(previous => previous ?? matching);
    }, [matching]);
    const seen = matching ?? captured;
    const occurrence = {
        id: request.id,
        turnId: request.turnId ?? seen?.turnId,
        createdAt: pendingRequestOccurrenceFacts(request).requestCreatedAt
            ?? seen?.requestCreatedAt
            ?? (seen?.createdAtIsTranscriptOnly === true ? null : seen?.createdAt),
        revisesPlanRequestId: matching?.revisesPlanRequestId ?? completion?.revisesPlanRequestId
            ?? request.revisesPlanRequestId ?? captured?.revisesPlanRequestId,
    };
    const plan = React.useMemo(() => readExitPlanInput(input), [input]);
    const approval = useExitPlanApproval(occurrence, plan, matching, request, completion, captured !== null);
    const couldBeReplaced = source.actions !== null && (approval.state.status === 'overtaken'
        || (!matching && occurrence.createdAt != null && approval.state.status === 'waiting' && !approval.taskStartApproved
            && (request.status === 'pending' || request.status === 'canceled')
            && (approval.completion === null || approval.completion.status === 'canceled')));
    const pending = source.usePendingRequests(couldBeReplaced);
    const currentRequestId = couldBeReplaced ? findReplacement(pending, occurrence) : null;
    return <NativePlanApprovalContext.Provider value={{
        requestId: request.id,
        approval: currentRequestId === null ? approval : { ...approval, currentRequestId, state: { status: 'overtaken' } },
        // Stored requests without offered choices keep the permission row, which still knows their answers.
        answeredByCard: answersWithCard && seen?.nativeChoices !== undefined,
    }}>{children}</NativePlanApprovalContext.Provider>;
}

function findReplacement(
    pending: SessionPendingRequestLists,
    prior: NativePlanRequest,
): string | null {
    const root = nativePlanTaskSource(prior).id;
    let replacement: Readonly<{ id: string; createdAt: number }> | null = null;
    for (const candidate of [...pending.permissionRequests, ...pending.userActionRequests]) {
        if (candidate.id === prior.id || candidate.inSidechain || normalizeToolNameForView(candidate.tool) !== 'ExitPlanMode') continue;
        const createdAt = pendingRequestOccurrenceFacts(candidate).requestCreatedAt;
        if (createdAt == null || createdAt <= (prior.createdAt ?? 0)) continue;
        if (candidate.revisesPlanRequestId !== root) continue;
        if (replacement === null || createdAt > replacement.createdAt) replacement = { id: candidate.id, createdAt };
    }
    return replacement?.id ?? null;
}
