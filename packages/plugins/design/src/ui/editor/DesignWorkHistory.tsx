import { useEffect, useState } from 'react';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

export type DesignHistoryActions = Readonly<{
    list(signal: AbortSignal): Promise<{ current: ArtifactRevisionV1; versions: readonly number[] }>;
    read(revision: ArtifactRevisionV1): Promise<{ title: string; frames: number }>;
    restore(expectedRevision: ArtifactRevisionV1, bodyVersion: number): Promise<boolean>;
}>;

export function DesignWorkHistory({ actions, onRestored }: { actions: DesignHistoryActions; onRestored(): void }) {
    const [history, setHistory] = useState<Awaited<ReturnType<DesignHistoryActions['list']>>>();
    const [selected, setSelected] = useState<{ version: number; title: string; frames: number }>();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string>();

    useEffect(() => {
        const request = new AbortController();
        void actions.list(request.signal).then(result => {
            if (!request.signal.aborted) setHistory(result);
        }, error => {
            if (!request.signal.aborted) setFailure(error instanceof Error ? error.message : 'History could not be opened.');
        });
        return () => request.abort();
    }, [actions]);

    async function read(version: number) {
        if (!history) return;
        setBusy(true);
        setFailure(undefined);
        setSelected(undefined);
        try {
            const snapshot = await actions.read({ ...history.current, bodyVersion: version });
            setSelected({ version, ...snapshot });
        } catch (error) {
            setFailure(error instanceof Error ? error.message : 'This version could not be opened.');
        } finally {
            setBusy(false);
        }
    }

    async function restore() {
        if (!history || !selected) return;
        setBusy(true);
        try {
            if (await actions.restore(history.current, selected.version)) onRestored();
        } finally {
            setBusy(false);
        }
    }

    return <section className="dce-history" aria-busy={busy}>
        <strong>Version history</strong>
        {failure ? <p role="alert">{failure}</p> : null}
        {!history && !failure ? <p role="status">Loading versions…</p> : null}
        {history && !history.versions.length ? <p>No earlier versions are available.</p> : null}
        {history?.versions.map(version => <button key={version} type="button" className="dce-btn ghost"
            disabled={busy} aria-pressed={selected?.version === version} onClick={() => void read(version)}>Version {version}</button>)}
        {selected ? <div className="dce-history-selection">
            <span>{selected.title} · {selected.frames} {selected.frames === 1 ? 'frame' : 'frames'}</span>
            <button type="button" className="dce-btn primary" disabled={busy} onClick={() => void restore()}>Restore version {selected.version}</button>
        </div> : null}
    </section>;
}
