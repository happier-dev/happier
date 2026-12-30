import * as React from 'react';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';

import { useOptionalSessionTranscriptSource, useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { readExitPlanInput, useExitPlanApproval, type ExitPlanApproval, type NativePlanRequest } from './exitPlanApproval';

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
    request?: (NativePlanRequest & Readonly<{ requestCreatedAt?: number | null }>) | null;
    input: unknown;
    /** This place draws the plan and answers it. */
    answersWithCard?: boolean;
}>>;

function OfferedPlanScope({ request, input, answersWithCard = false, children }: OfferedPlanProps) {
    const source = useOptionalSessionTranscriptSource();
    const existing = useScopedNativePlanApproval(request?.id);
    if (!source || !request || existing) return <>{children}</>;
    const createdAt = request.createdAt ?? request.requestCreatedAt;
    const key = pendingRequestOccurrenceKey({
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, requestCreatedAt: createdAt,
    });
    return <NativePlanApprovalProvider key={key} request={{ id: request.id, turnId: request.turnId, createdAt }} input={input} answersWithCard={answersWithCard}>{children}</NativePlanApprovalProvider>;
}

function NativePlanApprovalProvider({ request, input, answersWithCard, children }: React.PropsWithChildren<Readonly<{ request: NativePlanRequest; input: unknown; answersWithCard: boolean }>>) {
    const source = useSessionTranscriptSource();
    const address = { sessionId: source.sessionId, serverId: source.serverId, requestId: request.id };
    const expected = { ...address, ...pendingRequestOccurrenceFacts(request) };
    const matching = source.useAgentStateSelection(state => {
        const row = state?.requests?.[request.id] ?? state?.completedRequests?.[request.id];
        return row && matchesPendingRequestOccurrence(expected, { ...address, ...pendingRequestOccurrenceFacts(row) }) ? row : null;
    });
    // Keep the occurrence the person saw when the pending request leaves the Session projection.
    const [captured, setCaptured] = React.useState(matching);
    React.useEffect(() => {
        if (matching) setCaptured(previous => previous ?? matching);
    }, [matching]);
    const occurrence = {
        id: request.id,
        turnId: request.turnId ?? captured?.turnId,
        createdAt: request.createdAt ?? captured?.createdAt,
        revisesPlanRequestId: (matching ?? captured)?.revisesPlanRequestId,
    };
    const plan = React.useMemo(() => readExitPlanInput(input), [input]);
    const approval = useExitPlanApproval(occurrence, plan);
    return <NativePlanApprovalContext.Provider value={{ requestId: request.id, approval,
        // Stored requests without offered choices keep the permission row, which still knows their answers.
        answeredByCard: answersWithCard && (matching ?? captured)?.nativeChoices !== undefined }}>{children}</NativePlanApprovalContext.Provider>;
}
