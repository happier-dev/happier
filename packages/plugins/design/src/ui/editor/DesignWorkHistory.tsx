import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PluginError } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { DesignFramePreview, type DesignPanelPreview } from '../designPanelCard.js';
import { say, sayCount } from '../designText.js';

type RetainedDesignWork = Readonly<{ title: string; preview: DesignPanelPreview }>;

type DesignHistoryRestoreResult =
    | { kind: 'restored' }
    | { kind: 'approval' }
    | { kind: 'refused'; error: unknown }
    | { kind: 'conflict'; error: PluginError; current?: ArtifactRevisionV1 };

export type DesignHistoryActions = Readonly<{
    list(signal: AbortSignal): Promise<{ current: ArtifactRevisionV1; versions: readonly number[] }>;
    read(revision: ArtifactRevisionV1): Promise<RetainedDesignWork>;
    restore(expectedRevision: ArtifactRevisionV1, bodyVersion: number): Promise<DesignHistoryRestoreResult>;
}>;

export function DesignWorkHistory({ actions, frameId, modeId, previewHost, onRestored }: {
    actions: DesignHistoryActions;
    frameId: string | null;
    modeId: string | null;
    previewHost: HTMLElement | null;
    onRestored(): void;
}) {
    const [history, setHistory] = useState<Awaited<ReturnType<DesignHistoryActions['list']>>>();
    const [selected, setSelected] = useState<RetainedDesignWork & { version: number }>();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string>();
    const [restoreResult, setRestoreResult] = useState<DesignHistoryRestoreResult>();

    useEffect(() => {
        const request = new AbortController();
        void actions.list(request.signal).then(result => {
            if (!request.signal.aborted) setHistory(result);
        }, error => {
            if (!request.signal.aborted) setFailure(error instanceof Error ? error.message : say('plugins.design.ui.historyCouldNotBeOpened', 'History could not be opened.'));
        });
        return () => request.abort();
    }, [actions]);

    async function read(version: number) {
        if (!history) return;
        setBusy(true);
        setFailure(undefined);
        setSelected(undefined);
        setRestoreResult(undefined);
        try {
            const snapshot = await actions.read({ ...history.current, bodyVersion: version });
            setSelected({ version, ...snapshot });
        } catch (error) {
            setFailure(error instanceof Error ? error.message : say('plugins.design.ui.thisVersionCouldNotBe', 'This version could not be opened.'));
        } finally {
            setBusy(false);
        }
    }

    async function restore() {
        if (!history || !selected) return;
        setBusy(true);
        setFailure(undefined);
        try {
            const result = await actions.restore(history.current, selected.version);
            if (result.kind === 'restored') {
                onRestored();
                return;
            }
            if (result.kind === 'conflict' && result.current) {
                setHistory({ ...history, current: result.current });
            }
            setRestoreResult(result);
        } finally {
            setBusy(false);
        }
    }

    const restoreRefusal = restoreResult?.kind === 'refused' || restoreResult?.kind === 'conflict'
        ? restoreResult.error instanceof Error ? restoreResult.error.message : say('plugins.design.ui.thisVersionCouldNotBeRestored', 'This version could not be restored.')
        : undefined;
    const showRetry = restoreResult?.kind === 'conflict' && restoreResult.current !== undefined;
    const retainedFrames = selected ? Object.keys(selected.preview.work.frames) : [];
    const retainedFrameId = frameId && retainedFrames.includes(frameId) ? frameId : retainedFrames[0];

    return <section className="dce-history" aria-busy={busy}>
        <strong>{say('plugins.design.ui.versionHistory', 'Version history')}</strong>
        {failure ? <p role="alert">{failure}</p> : null}
        {restoreRefusal ? <p role="alert">{restoreRefusal}</p> : null}
        {restoreResult?.kind === 'approval' ? <p role="status">{say('plugins.design.ui.approveTheRequestToRestore', 'Approve the request to restore this version.')}</p> : null}
        {!history && !failure ? <p role="status">{say('plugins.design.ui.loadingVersions', 'Loading versions…')}</p> : null}
        {history && !history.versions.length ? <p>{say('plugins.design.ui.noEarlierVersionsAreAvailable', 'No earlier versions are available.')}</p> : null}
        {history?.versions.map(version => <button key={version} type="button" className="dce-btn ghost"
            disabled={busy} aria-pressed={selected?.version === version} onClick={() => void read(version)}>{say('plugins.design.ui.version', 'Version {version}', { version })}</button>)}
        {selected ? <div className="dce-history-selection">
            <span>{selected.title} · {sayCount(retainedFrames.length, ['plugins.design.ui.1Frame', '1 frame'], ['plugins.design.ui.frames', '{count} frames'])}</span>
            {previewHost ? createPortal(
                <section className="dce-history-preview" aria-label={say('plugins.design.ui.historicalVersion', 'Historical version {version}', { version: selected.version })}>
                    <p role="status">{say('plugins.design.ui.viewingVersion', 'Viewing version {version} · {title}', { version: selected.version, title: selected.title })}</p>
                    {retainedFrameId ? <DesignFramePreview {...selected.preview} frameId={retainedFrameId} modeId={modeId}
                        height={240} fit="content" /> : null}
                </section>, previewHost,
            ) : null}
            <button type="button" className="dce-btn ghost" disabled={busy} onClick={() => {
                setSelected(undefined);
                setRestoreResult(undefined);
            }}>{say('plugins.design.ui.backToCurrent', 'Back to current')}</button>
            <button type="button" className="dce-btn primary"
                disabled={busy || (restoreResult?.kind === 'conflict' && !restoreResult.current)}
                onClick={() => void restore()}>{showRetry ? say('plugins.design.ui.retryRestore', 'Retry restore') : say('plugins.design.ui.restoreVersion', 'Restore version {version}', { version: selected.version })}</button>
        </div> : null}
    </section>;
}
