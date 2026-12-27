import type { AgentSessionSubagentObservationPublisher } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildAgentActivityEntryId } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryId';
import { projectAgentActivityEntry } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryV1';
import type { AgentActivityStatusV1 } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';

import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { logger } from '@/ui/logger';
import type { SessionOwnerRuntimeFacts } from './ownerRuntimeFacts';

type ObservedStatus = Awaited<ReturnType<AgentSessionSubagentObservationPublisher['observe']>>['status'];
const STATUS_BY_OBSERVATION: Record<ObservedStatus, AgentActivityStatusV1> = {
    starting: 'starting',
    running: 'running',
    completed: 'succeeded',
    failed: 'failed',
    aborted: 'cancelled',
};

export function createExecutionRunHelperObserver(params: Readonly<{
    runId: string;
    backendId: string;
    observer: AgentSessionSubagentObservationPublisher;
    isCurrent: () => boolean;
    publish: (
        fact: NonNullable<SessionOwnerRuntimeFacts['runHelperActivity']>,
        isCurrent: () => boolean,
    ) => Promise<void>;
}>): AgentSessionSubagentObservationPublisher {
    return {
        async observe(input, options) {
            const receipt = await params.observer.observe(input, options);
            if (!input.nativeChild || options?.signal?.aborted || !params.isCurrent()) return receipt;
            // Both native providers use the child Session ID as the transcript roster's join handle.
            const childId = input.nativeChild.vendorSessionId?.trim() || receipt.id;
            const title = redactTranscriptSecrets(input.nativeChild.label?.trim()
                || input.nativeChild.agentKind?.trim() || 'Agent');
            void params.publish({
                kind: 'observe',
                backendId: params.backendId,
                entry: projectAgentActivityEntry({
                    entryId: buildAgentActivityEntryId({ kind: 'subagent', runId: params.runId, agentId: childId }),
                    kind: 'subagent',
                    runId: params.runId,
                    title,
                    status: STATUS_BY_OBSERVATION[receipt.status],
                    updatedAt: receipt.updatedAtMs,
                    ...(receipt.status === 'starting' || receipt.status === 'running'
                        ? { startedAt: receipt.updatedAtMs } : {}),
                }),
            }, params.isCurrent).catch(() =>
                logger.warnLocalFile('[ExecutionRun] Could not publish helper activity', { runId: params.runId }));

            return receipt;
        },
    };
}
