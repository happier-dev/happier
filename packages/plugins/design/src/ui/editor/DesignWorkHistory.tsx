import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PluginError } from '@happier-dev/plugin-sdk';
import { readArtifactHistoryAuthorV1, type ArtifactHistoryWriterV1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { DesignFramePreview, type DesignPanelPreview } from '../designPanelCard.js';
import { formatDesignDateTime } from '../designIntlCache.js';
import { refusalText } from '../designMessages.js';
import { say, sayCount } from '../designText.js';

type RetainedDesignWork = Readonly<{ title: string; preview: DesignPanelPreview;
    savedBy?: NonNullable<Parameters<typeof readArtifactHistoryAuthorV1>[1]>['bodySavedBy'] }>;

type DesignHistoryRestoreResult =
    | { kind: 'restored' }
    | { kind: 'approval' }
    | { kind: 'refused'; error: unknown }
    | { kind: 'conflict'; error: PluginError; current?: ArtifactRevisionV1 };

export type DesignHistoryActions = Readonly<{
    list(signal: AbortSignal): Promise<{ current: ArtifactRevisionV1; versions: readonly Readonly<{ version: number; savedAt?: number; writer?: ArtifactHistoryWriterV1 }>[] }>;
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
        }, async error => {
            const message = await refusalText(error, say('plugins.design.ui.historyCouldNotBeOpened', 'History could not be opened.'));
            if (!request.signal.aborted) setFailure(message);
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
            setFailure(await refusalText(error, say('plugins.design.ui.thisVersionCouldNotBe', 'This version could not be opened.')));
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
            if (result.kind === 'refused' || result.kind === 'conflict') {
                setFailure(await refusalText(result.error, say('plugins.design.ui.thisVersionCouldNotBeRestored', 'This version could not be restored.')));
            }
            setRestoreResult(result);
        } finally {
            setBusy(false);
        }
    }

    const showRetry = restoreResult?.kind === 'conflict' && restoreResult.current !== undefined;
    const retainedFrames = selected ? Object.keys(selected.preview.work.frames) : [];
    const retainedFrameId = frameId && retainedFrames.includes(frameId) ? frameId : retainedFrames[0];

    return <section className="dce-history" aria-busy={busy}>
        <strong>{say('plugins.design.ui.versionHistory', 'Version history')}</strong>
        {failure ? <p role="alert">{failure}</p> : null}
        {restoreResult?.kind === 'approval' ? <p role="status">{say('plugins.design.ui.approveTheRequestToRestore', 'Approve the request to restore this version.')}</p> : null}
        {!history && !failure ? <p role="status">{say('plugins.design.ui.loadingVersions', 'Loading versions…')}</p> : null}
        {history && !history.versions.length ? <p>{say('plugins.design.ui.noEarlierVersionsAreAvailable', 'No earlier versions are available.')}</p> : null}
        {history?.versions.map(({ version, savedAt, writer }) => {
            // Only an opened version says whether an Agent saved it.
            const author = readArtifactHistoryAuthorV1(writer, selected?.version === version ? { bodySavedBy: selected.savedBy } : undefined);
            const savedBy = author.kind === 'agent' ? author.name
                ? say('plugins.design.ui.historySavedByAgentFor', 'Saved by agent session for {name}', { name: author.name })
                : say('plugins.design.ui.historySavedByAgent', 'Saved by agent session')
                : author.kind === 'member' ? say('plugins.design.ui.historySavedByMember', 'Saved by {name}', { name: author.name })
                : author.kind === 'you' ? say('plugins.design.ui.historySavedByYou', 'Saved by you')
                    : say('plugins.design.ui.historySavedByUser', 'Saved by user');
            return <button key={version} type="button" className="dce-btn ghost"
                disabled={busy} aria-pressed={selected?.version === version} onClick={() => void read(version)}>
                {say('plugins.design.ui.version', 'Version {version}', { version })}
                <span className="dce-history-meta">
                    {savedAt === undefined ? null : <time dateTime={new Date(savedAt).toISOString()}>{formatDesignDateTime(savedAt)}</time>}
                    <span>{savedBy}</span>
                </span>
            </button>;
        })}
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
