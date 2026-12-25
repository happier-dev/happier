import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import type { RunSetupWait } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { useRunIdsHeldForSetupAnswer } from '@/sync/domains/actionOperations/useActionOperations';

const NO_RUNS: readonly string[] = [];

/** Whether a Run waits for the setup question, and whether this person is the one who can answer it. */
export function useRunSetupWait(
    run: Pick<ExecutionRunPublicState, 'runId' | 'status' | 'waitingFor'> | null,
    serverId: string | null | undefined,
): RunSetupWait | null {
    const running = run?.status === 'running' ? run : null;
    const held = useRunIdsHeldForSetupAnswer(serverId, running ? [running.runId] : NO_RUNS);
    return held !== '' ? 'you' : running?.waitingFor ? 'someone' : null;
}
