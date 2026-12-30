import * as React from 'react';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';

import { useOptionalSessionTranscriptSource, useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { readExitPlanInput, useExitPlanApproval, type ExitPlanApproval, type NativePlanRequest } from './exitPlanApproval';

const NativePlanApprovalContext = React.createContext<Readonly<{
    requestId: string;
    approval: ExitPlanApproval;
}> | null>(null);

export function useScopedNativePlanApproval(requestId?: string | null) {
    const current = React.useContext(NativePlanApprovalContext);
    return current && current.requestId === requestId ? current.approval : null;
}

/** The plan body and its separate native answer controls share the same attempt. */
export function NativePlanApprovalScope({ toolName, ...plan }: OfferedPlanProps & Readonly<{ toolName: string }>) {
    // Every tool row passes here, so only a plan may follow the Session.
    return normalizeToolNameForView(toolName) === 'ExitPlanMode' ? <OfferedPlanScope {...plan} /> : <>{plan.children}</>;
}

type OfferedPlanProps = React.PropsWithChildren<Readonly<{
    request?: (NativePlanRequest & Readonly<{ requestCreatedAt?: number | null }>) | null;
    input: unknown;
}>>;

function OfferedPlanScope({ request, input, children }: OfferedPlanProps) {
    const source = useOptionalSessionTranscriptSource();
    const existing = useScopedNativePlanApproval(request?.id);
    if (!source || !request || existing) return <>{children}</>;
    const createdAt = request.createdAt ?? request.requestCreatedAt;
    const key = pendingRequestOccurrenceKey({
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, requestCreatedAt: createdAt,
    });
    return <NativePlanApprovalProvider key={key} request={{ id: request.id, turnId: request.turnId, createdAt }} input={input}>{children}</NativePlanApprovalProvider>;
}

function NativePlanApprovalProvider({ request, input, children }: React.PropsWithChildren<Readonly<{ request: NativePlanRequest; input: unknown }>>) {
    const source = useSessionTranscriptSource();
    const active = source.useAgentStateSelection(state => state?.requests?.[request.id] ?? null);
    // Keep the occurrence the person saw when the pending request leaves the Session projection.
    const matching = request.turnId === undefined || request.turnId === active?.turnId ? active : null;
    const [captured, setCaptured] = React.useState(matching);
    React.useEffect(() => {
        if (matching) setCaptured(previous => previous ?? matching);
    }, [matching]);
    const occurrence = {
        id: request.id,
        turnId: request.turnId ?? captured?.turnId,
        createdAt: request.createdAt ?? captured?.createdAt,
    };
    const plan = React.useMemo(() => readExitPlanInput(input), [input]);
    const approval = useExitPlanApproval(occurrence, plan);
    return <NativePlanApprovalContext.Provider value={{ requestId: request.id, approval }}>{children}</NativePlanApprovalContext.Provider>;
}
