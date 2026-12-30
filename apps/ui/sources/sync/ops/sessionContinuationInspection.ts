import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/sessionAgentTransitionActionFamily';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const execute = createFrontDoorActionExecute();
const inspectionOutput = SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS[SESSION_CONTINUATION_INSPECT_ACTION_ID_V1];
type MachineInspectionQuery = Extract<ReturnType<typeof inspectionOutput.parse>, { status: 'batch' }>['inspections'][number];

export type SessionContinuationInspectionQueryV1 =
    | MachineInspectionQuery
    | Readonly<{ status: 'refused'; failure: ActionExecuteFailure }>;

/** The Action admits the read and locates the Machine for this Session. */
export async function inspectSessionContinuationsOnMachine(input: Readonly<{
    serverId: string | null;
    expectedAccountId?: string;
    sessionId: string;
    selections: readonly SessionAgentTransitionSelectionV1[];
    signal?: AbortSignal;
}>): Promise<readonly SessionContinuationInspectionQueryV1[]> {
    if (input.selections.length === 0) return [];
    const result = await execute(SESSION_CONTINUATION_INSPECT_ACTION_ID_V1, {
        sessionId: input.sessionId, selections: input.selections,
    }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        ...(input.serverId ? { serverId: input.serverId } : {}),
        ...(input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!result.ok) return input.selections.map(() => ({ status: 'refused', failure: result }));
    const parsed = inspectionOutput.safeParse(result.result);
    if (parsed.success && parsed.data.status === 'batch') return parsed.data.inspections;
    return input.selections.map(() => ({ status: 'indeterminate' }));
}
