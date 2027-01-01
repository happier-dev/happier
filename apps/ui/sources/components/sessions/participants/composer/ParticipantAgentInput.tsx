import * as React from 'react';

import { AgentInput } from '@/components/sessions/agentInput';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { RunPendingPromptProjection } from './resolveRunPendingPromptProjection';

type AgentInputProps = React.ComponentProps<typeof AgentInput>;

/** An attached Run shares its Session's request authority on its own conversation page. */
export const ParticipantAgentInput = React.memo(function ParticipantAgentInput(
    { runPrompts, ...input }: AgentInputProps & Readonly<{ runPrompts?: RunPendingPromptProjection }>,
) {
    return runPrompts ? <RunRequestsAgentInput {...input} runPrompts={runPrompts} /> : <AgentInput {...input} />;
});

function RunRequestsAgentInput({ runPrompts, ...input }: AgentInputProps & Readonly<{ runPrompts: RunPendingPromptProjection }>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const metadata = source.useMetadata();
    return (
        <AgentInput
            {...input}
            permissionRequests={runPrompts.permissions}
            questionRequests={runPrompts.composerQuestions}
            keepAnsweredQuestionsInComposer
            permissionRequestMetadata={metadata}
            canApprovePermissions={interaction.canApprovePermissions}
            permissionDisabledReason={interaction.permissionDisabledReason}
        />
    );
}
