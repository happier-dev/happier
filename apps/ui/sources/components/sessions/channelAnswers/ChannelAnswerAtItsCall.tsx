import * as React from 'react';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';

import { ChannelAnswerActionResultReference } from './ChannelAnswerActionResultReference';
import { readAnswerApprovalArtifactId, readAnswerSentByItself } from './channelAnswerModel';
import { useHeldChannelAnswer } from './useHeldChannelAnswer';

type Placed = Readonly<{
    /** Puts the letter where the call's own line would stand. */
    place: (letter: React.ReactNode) => React.ReactNode;
    /** The call's own line, as long as nothing was sent. */
    children: React.ReactNode;
}>;

/** An answer that left, by itself or because the person sent it, stands as its letter where the agent wrote it. */
export function ChannelAnswerAtItsCall(props: Placed & Readonly<{ tool: ToolCall; sessionId: string; serverId?: string }>) {
    const { tool } = props;
    const byItself = React.useMemo(() => readAnswerSentByItself(tool) !== null, [tool]);
    const artifactId = React.useMemo(() => readAnswerApprovalArtifactId(tool), [tool]);
    if (byItself) return props.place(<ChannelAnswerActionResultReference tool={tool} sessionId={props.sessionId} serverId={props.serverId} />);
    return artifactId ? <SentByPerson artifactId={artifactId} serverId={props.serverId ?? null} place={props.place}>{props.children}</SentByPerson> : props.children;
}

function SentByPerson(props: Placed & Readonly<{ artifactId: string; serverId: string | null }>) {
    const { artifact } = useApprovalArtifact({ artifactId: props.artifactId, serverId: props.serverId, includeAccountActorRoster: false });
    const request = React.useMemo(() => {
        const matched = artifact && typeof artifact.body === 'string'
            ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null;
        return matched?.family === 'target_action' && matched.request.execution?.ok === true ? matched.request : null;
    }, [artifact]);
    const answer = useHeldChannelAnswer(request, true);
    return answer ? props.place(answer.letter({ head: true })) : props.children;
}
