import * as React from 'react';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';
import { ApprovalPromptCard } from '@/components/tools/shell/approvals/ApprovalPromptCard';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';

import { ChannelAnswerActionResultReference } from './ChannelAnswerActionResultReference';
import { readAnswerApprovalArtifactId, readAnswerSentByItself } from './channelAnswerModel';
import { useHeldChannelAnswer } from './useHeldChannelAnswer';

type Placed = Readonly<{
    /** Puts the letter where the call's own line would stand. */
    place: (letter: React.ReactNode) => React.ReactNode;
    /** The call's own line, as long as nothing was sent. */
    children: React.ReactNode;
}>;

type AnswerPlacement = Placed & Readonly<{
    sessionId: string;
    serverId?: string;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
}>;

/** A waiting or sent letter stands where the agent wrote it. */
export function ChannelAnswerAtItsCall(props: AnswerPlacement & Readonly<{ tool: ToolCall }>) {
    const { tool } = props;
    const byItself = React.useMemo(() => readAnswerSentByItself(tool) !== null, [tool]);
    const artifactId = React.useMemo(() => readAnswerApprovalArtifactId(tool), [tool]);
    if (byItself) return props.place(<ChannelAnswerActionResultReference tool={tool} sessionId={props.sessionId} serverId={props.serverId} />);
    return artifactId ? <AnswerFromApproval {...props} artifactId={artifactId} /> : props.children;
}

function AnswerFromApproval({ artifactId, serverId, sessionId, canApprovePermissions, disabledReason, place, children }:
    AnswerPlacement & Readonly<{ artifactId: string }>) {
    const { artifact } = useApprovalArtifact({ artifactId, serverId: serverId ?? null, includeAccountActorRoster: false });
    const request = React.useMemo(() => {
        const matched = artifact && typeof artifact.body === 'string'
            ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null;
        return matched?.family === 'target_action' && matched.request.qualifiedActionId === SEND_CHANNEL_ANSWER_ACTION_REF
            ? matched.request : null;
    }, [artifact]);
    const answer = useHeldChannelAnswer(request?.execution?.ok === true ? request : null, true);
    if (answer) return place(answer.letter({ head: true }));
    if (artifact && request?.status === 'open') {
        return place(<ApprovalPromptCard artifact={artifact} approval={request} sessionId={sessionId} chrome="inline" asLetter
            canApprovePermissions={canApprovePermissions} disabledReason={disabledReason} />);
    }
    return children;
}
