import * as React from 'react';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';

import { AgentInput } from '@/components/sessions/agentInput';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { isComposerTrayQuestion } from '@/components/tools/renderers/workflow/askUserQuestionCardState';

type AgentInputProps = React.ComponentProps<typeof AgentInput>;

/**
 * A participant composer's input. On an Execution Run's own page it holds what that Run asks, exactly as the
 * Session's composer does: the same request tray, permission and decision, for this Run's requests only.
 */
export const ParticipantAgentInput = React.memo(function ParticipantAgentInput(
    { requestsOfRunId, ...input }: AgentInputProps & Readonly<{ requestsOfRunId?: string }>,
) {
    return requestsOfRunId ? <RunRequestsAgentInput {...input} runId={requestsOfRunId} /> : <AgentInput {...input} />;
});

function RunRequestsAgentInput({ runId, ...input }: AgentInputProps & Readonly<{ runId: string }>) {
    const source = useSessionTranscriptSource();
    const pending = source.usePendingRequests();
    const interaction = source.useInteraction();
    const metadata = source.useMetadata();
    const requests = React.useMemo(() => {
        const ofRun = (request: Readonly<{ id: string }>) => readRunScopedExecutionPermissionRequestIdentity(request.id)?.runId === runId;
        return {
            permissions: pending.permissionRequests.filter(ofRun),
            questions: pending.userActionRequests.filter(request => ofRun(request) && isComposerTrayQuestion(request)),
        };
    }, [pending, runId]);
    return (
        <AgentInput
            {...input}
            permissionRequests={requests.permissions}
            questionRequests={requests.questions}
            permissionRequestMetadata={metadata}
            canApprovePermissions={interaction.canApprovePermissions}
            permissionDisabledReason={interaction.permissionDisabledReason}
        />
    );
}
