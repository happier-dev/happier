import * as React from 'react';
import { SessionForkVisualOriginV1Schema, type SessionForkVisualContextV1 } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionTranscriptSource } from './types';

const SessionTranscriptSourceContext = React.createContext<SessionTranscriptSource | null>(null);
const SessionReactionContext = React.createContext<Readonly<{ enabled: boolean; viewer: ServerAccountScope | null }>>({
    enabled: false, viewer: null,
});

export function useSessionReactionContext() {
    return React.useContext(SessionReactionContext);
}

const TranscriptVisualContext = React.createContext<SessionForkVisualContextV1 | undefined>(undefined);

export function useTranscriptVisualContext(): SessionForkVisualContextV1 | undefined {
    return React.useContext(TranscriptVisualContext);
}

export function TranscriptVisualContextProvider(props: Readonly<{
    visualContext?: SessionForkVisualContextV1;
    visualOriginV1?: unknown;
    children: React.ReactNode;
}>) {
    const inherited = useTranscriptVisualContext();
    const base = props.visualContext ?? inherited;
    const value = React.useMemo(() => {
        const origin = SessionForkVisualOriginV1Schema.safeParse(props.visualOriginV1);
        return base && origin.success ? { ...base, originAddress: { serverId: origin.data.serverId, sessionId: origin.data.sessionId } } : base;
    }, [base, props.visualOriginV1]);
    return <TranscriptVisualContext.Provider value={value}>{props.children}</TranscriptVisualContext.Provider>;
}

export class SessionTranscriptSourceMissingError extends Error {
    constructor() {
        super('Session presentation requires a SessionTranscriptSourceProvider');
        this.name = 'SessionTranscriptSourceMissingError';
    }
}

export function SessionTranscriptSourceProvider(props: Readonly<{
    source: SessionTranscriptSource | null;
    reactionsEnabled?: boolean;
    reactionViewer?: ServerAccountScope | null;
    children: React.ReactNode;
}>) {
    const key = props.source ? `${props.source.kind}:${props.source.serverId ?? ''}:${props.source.sessionId}` : 'no-session';
    const reactions = React.useMemo(() => ({ enabled: props.reactionsEnabled === true, viewer: props.reactionViewer ?? null }),
        [props.reactionsEnabled, props.reactionViewer]);
    return <SessionTranscriptSourceContext.Provider key={key} value={props.source}>
        <SessionReactionContext.Provider value={reactions}>{props.children}</SessionReactionContext.Provider>
    </SessionTranscriptSourceContext.Provider>;
}

export function useSessionTranscriptSource(): SessionTranscriptSource {
    const source = React.useContext(SessionTranscriptSourceContext);
    if (!source) throw new SessionTranscriptSourceMissingError();
    return source;
}

/** The transcript source when this presentation sits in a transcript; a Run page renders without one. */
export function useOptionalSessionTranscriptSource(): SessionTranscriptSource | null {
    return React.useContext(SessionTranscriptSourceContext);
}
