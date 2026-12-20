import * as React from 'react';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';

/** Detached Run cards carry their own responder, never a Session mutation authority. */
export function ExecutionRunPromptSource(props: Readonly<{ runId: string; serverId?: string; children: React.ReactNode }>) {
    const [source] = React.useState(() => createReadOnlySessionTranscriptSource({
        sessionId: props.runId,
        serverId: props.serverId,
        messages: [],
        reducerState: null,
        metadata: null,
        agentState: null,
    }));
    return <SessionTranscriptSourceProvider source={source}>{props.children}</SessionTranscriptSourceProvider>;
}
