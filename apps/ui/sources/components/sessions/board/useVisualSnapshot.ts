import * as React from 'react';

import { useArtifactActionsClient, type ArtifactActionFailure } from '@/components/artifacts/artifactActionsClient';
import type {
    HostedHtmlVisualSnapshotReader,
    HostedHtmlVisualSnapshotRegistration,
} from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
    openVisualSnapshot,
    type OpenVisualSnapshotResult,
    type VisualSnapshotCapture,
    type VisualSnapshotCaptureFailure,
    type VisualSnapshotPostResult,
    type VisualSnapshotSource,
} from './visualSnapshot';

type Opened = Extract<OpenVisualSnapshotResult, { ok: true }>;
type Attempt = Readonly<{ owner: object; controller: AbortController; opened?: Opened }>;

/** The panel opens a capture explicitly. Revisions may advance while its preview is open. */
export function useVisualSnapshot(input: Readonly<{
    home: ServerAccountScope | null;
    source: VisualSnapshotSource;
    title: string;
    capture: VisualSnapshotCapture;
    /** A configured hosted widget keeps an executable revision independent of card chrome. */
    frameRevision?: string;
}>) {
    const client = useArtifactActionsClient(input.home);
    const { sessionId, itemId } = input.source;
    const owner = React.useMemo(() => ({}), [client, sessionId, itemId]);
    const current = React.useRef<Attempt | null>(null);
    const mountedReader = React.useRef<HostedHtmlVisualSnapshotReader | null>(null);
    const registerHostedCapture = React.useCallback<HostedHtmlVisualSnapshotRegistration>(reader => {
        mountedReader.current = reader;
        return () => { if (mountedReader.current === reader) mountedReader.current = null; };
    }, []);
    const [view, setView] = React.useState<Readonly<{
        owner: object;
        opened?: Opened;
        pending: boolean;
        failure?: VisualSnapshotCaptureFailure | ArtifactActionFailure;
        outcome?: VisualSnapshotPostResult;
    }> | null>(null);
    React.useEffect(() => () => {
        // Closing ends a capture. What was opened can still be posted: a press goes on after its window is gone.
        if (current.current?.owner !== owner || current.current.opened) return;
        current.current.controller.abort();
        current.current = null;
    }, [owner]);

    const capture = async () => {
        current.current?.controller.abort();
        const controller = new AbortController();
        const attempt = { owner, controller };
        current.current = attempt;
        setView({ owner, pending: true });
        const read = mountedReader.current;
        const source = input.capture.kind === 'hostedHtml' && !input.capture.read && read
            ? { kind: 'hostedHtml' as const, read: (revision: string, signal?: AbortSignal) =>
                read(input.frameRevision ?? revision, signal) }
            : input.capture;
        const result = client
            ? await openVisualSnapshot({ ...input, capture: source, create: client.createArtifact, signal: controller.signal })
            : { ok: false, code: 'content_unavailable' } as const;
        if (current.current !== attempt) return;
        if (result.ok) {
            current.current = { ...attempt, opened: result };
            setView({ owner, pending: false, opened: result });
        } else {
            setView({ owner, pending: false, failure: result });
        }
    };
    // Held steady: a window draws it in its footer, outside what this hook redraws.
    const post = React.useCallback(async () => {
        const attempt = current.current;
        if (attempt?.owner !== owner || !attempt.opened) return;
        const { opened } = attempt;
        setView({ owner, opened, pending: true });
        const outcome = await opened.post();
        if (current.current === attempt) {
            setView({ owner, opened, pending: false, outcome, ...('failure' in outcome ? { failure: outcome.failure } : {}) });
        }
        return outcome;
    }, [owner]);

    const visible = view?.owner === owner ? view : null;
    return {
        capture,
        registerHostedCapture,
        preview: visible?.opened?.preview ?? null,
        pending: visible?.pending ?? false,
        failure: visible?.failure ?? null,
        outcome: visible?.outcome ?? null,
        post,
    };
}
