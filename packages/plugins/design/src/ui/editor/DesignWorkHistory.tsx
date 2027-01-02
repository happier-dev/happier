import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { PluginError } from '@happier-dev/plugin-sdk';
import { readArtifactHistoryAuthorV1, type ArtifactHistoryWriterV1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { resolveDesignFrameModeId } from '../../render/resolveDesignRenderScene.js';
import { DesignFramePreview, type DesignPanelPreview } from '../designPanelCard.js';
import { formatDesignDateTime } from '../designIntlCache.js';
import { refusalText } from '../designMessages.js';
import { say } from '../designText.js';
import type { DesignCanvasEditorProps } from './DesignCanvasEditor.js';
import type { DesignRenderExports } from './DesignExport.js';
import { DesignIcon } from './designIcons.js';
import { designFramePlacements, type DesignFramePlacement } from './designWorkProjection.js';

type RetainedDesignWork = Readonly<{
    preview: DesignPanelPreview;
    savedBy?: NonNullable<NonNullable<Parameters<typeof readArtifactHistoryAuthorV1>[1]>['provenance']>['savedBy'];
    rasterMedia?: DesignCanvasEditorProps['rasterMedia'];
    readCode: DesignCanvasEditorProps['readCode'];
    renderExports: DesignRenderExports;
    implement?: DesignCanvasEditorProps['onImplement'];
}>;

export type DesignHistorySelection = RetainedDesignWork & Readonly<{ revision: ArtifactRevisionV1 }>;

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

export function retainedDesignFrameMode(work: DesignWorkV1, savedModeId?: string) {
    return resolveDesignFrameModeId(savedModeId, undefined, work.themeModes[0]?.id);
}

export function DesignWorkHistory({ actions, placements, previewHost, phone = false, selected, setSelected, onRestored }: {
    actions: DesignHistoryActions;
    placements: readonly DesignFramePlacement[] | undefined;
    /** Over the canvas: the version's frames and, beside the rail, what to do with it. */
    previewHost: HTMLElement | null;
    /** A sheet: the list says which version is shown, and its foot restores it. */
    phone?: boolean;
    selected?: DesignHistorySelection;
    setSelected(snapshot?: DesignHistorySelection): void;
    onRestored(): void;
}) {
    const [history, setHistory] = useState<Awaited<ReturnType<DesignHistoryActions['list']>>>();
    const lifetime = useRef<AbortSignal>(null);
    /** Who saved the versions opened so far, as each says itself. */
    const [opened, setOpened] = useState<ReadonlyMap<number, Pick<RetainedDesignWork, 'savedBy'>>>(new Map());
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string>();
    const [restoreResult, setRestoreResult] = useState<DesignHistoryRestoreResult>();

    useEffect(() => {
        const request = new AbortController();
        lifetime.current = request.signal;
        void actions.list(request.signal).then(result => {
            if (!request.signal.aborted) setHistory(result);
        }, async error => {
            const message = await refusalText(error, say('plugins.design.ui.historyCouldNotBeOpened', 'History could not be opened.'));
            if (!request.signal.aborted) setFailure(message);
        });
        return () => {
            request.abort();
            setSelected(undefined);
        };
    }, [actions, setSelected]);

    async function read(version: number) {
        const signal = lifetime.current;
        if (!history || !signal || signal.aborted) return;
        setBusy(true);
        setFailure(undefined);
        setSelected(undefined);
        setRestoreResult(undefined);
        try {
            const revision = { ...history.current, bodyVersion: version };
            const snapshot = await actions.read(revision);
            if (signal.aborted) return;
            setSelected({ revision, ...snapshot });
            setOpened(known => new Map(known).set(version, { savedBy: snapshot.savedBy }));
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
            const result = await actions.restore(history.current, selected.revision.bodyVersion);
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

    const conflict = restoreResult?.kind === 'conflict' && restoreResult.current !== undefined;
    const blocked = busy || (restoreResult?.kind === 'conflict' && !restoreResult.current);
    const saved = (version: number, savedAt: number | undefined) => savedAt === undefined
        ? say('plugins.design.ui.version', 'Version {version}', { version })
        : <time dateTime={new Date(savedAt).toISOString()}>{formatDesignDateTime(savedAt)}</time>;
    const authorOf = (version: number, writer: ArtifactHistoryWriterV1 | undefined) => {
        // Only an opened version says whether an Agent saved it. Until then the list knows at most whose Account it was.
        const known = opened.get(version);
        if (!known) {
            const name = writer?.displayName;
            return { text: name || say('plugins.design.ui.saved', 'Saved'), face: name ? initialsOf(name) : null, agent: false };
        }
        const author = readArtifactHistoryAuthorV1(writer, { provenance: { savedBy: known.savedBy } });
        const text = author.kind === 'agent' ? author.name
            ? say('plugins.design.ui.historySavedByAgentFor', 'Saved by agent session for {name}', { name: author.name })
            : say('plugins.design.ui.historySavedByAgent', 'Saved by agent session')
            : author.kind === 'member' ? say('plugins.design.ui.historySavedByMember', 'Saved by {name}', { name: author.name })
            : author.kind === 'you' ? say('plugins.design.ui.historySavedByYou', 'Saved by you')
                : say('plugins.design.ui.historySavedByUser', 'Saved by user');
        const face = author.kind === 'agent' ? <DesignIcon name="sparkle" size={12} />
            : author.kind === 'member' ? initialsOf(author.name)
            : author.kind === 'you' ? initialsOf(say('plugins.design.ui.you', 'You')) : null;
        return { text, face, agent: author.kind === 'agent' };
    };
    const current = () => {
        setSelected(undefined);
        setRestoreResult(undefined);
        setFailure(undefined);
    };
    const shown = selected ? history?.versions.find(({ version }) => version === selected.revision.bodyVersion) : undefined;
    const restoreButton = <button type="button" className="dce-btn primary" disabled={blocked} onClick={() => void restore()}>
        {say('plugins.design.ui.restoreThisVersion', 'Restore this version')}</button>;

    return <section className="dce-history" aria-busy={busy}>
        <p>{say('plugins.design.ui.savedVersionsOfThisDesign', 'Saved versions of this design. Restoring makes a new version; nothing is lost.')}</p>
        {conflict ? <div className="dce-history-err" role="alert">
            <b>{say('plugins.design.ui.changedWhileRestoring', 'Somebody changed this design while you were restoring.')}</b>
            <span>{say('plugins.design.ui.nothingWasOverwritten', 'Nothing was overwritten.')}</span>
            <button type="button" className="dce-btn secondary sm" disabled={busy} onClick={() => void restore()}>
                <DesignIcon name="regenerate" size={14} />{say('plugins.design.ui.retryRestore', 'Retry restore')}</button>
        </div> : failure ? <div className="dce-history-err" role="alert"><b>{failure}</b></div> : null}
        {restoreResult?.kind === 'approval' ? <p role="status">{say('plugins.design.ui.approveTheRequestToRestore', 'Approve the request to restore this version.')}</p> : null}
        {!history && !failure ? <p role="status">{say('plugins.design.ui.loadingVersions', 'Loading versions…')}</p> : null}
        {history && !history.versions.length ? <p>{say('plugins.design.ui.noEarlierVersionsAreAvailable', 'No earlier versions are available.')}</p> : null}
        {history?.versions.length ? <div className="dce-history-list" role="radiogroup" aria-label={say('plugins.design.ui.versionHistory', 'Version history')}>
            <button type="button" role="radio" aria-checked={!selected} className={`dce-ver${selected ? '' : ' on'}`} disabled={busy} onClick={current}>
                <span className="dot" /><span className="x"><b>{say('plugins.design.ui.currentVersion', 'Current')}</b></span>
            </button>
            {history.versions.map(({ version, savedAt, writer }) => {
                const author = authorOf(version, writer);
                const on = selected?.revision.bodyVersion === version;
                return <button key={version} type="button" role="radio" aria-checked={on} className={`dce-ver${on ? ' on' : ''}`} disabled={busy}
                    title={say('plugins.design.ui.version', 'Version {version}', { version })} data-version={version} onClick={() => void read(version)}>
                    <span className="dot" />
                    <span className="x"><b>{saved(version, savedAt)}</b><span>{author.text}</span></span>
                    {author.face ? <span className={`dce-av${author.agent ? ' agent' : ''}`} aria-hidden="true">{author.face}</span> : null}
                </button>;
            })}
        </div> : null}
        {selected && previewHost ? createPortal(
            <section className="dce-history-preview" aria-label={say('plugins.design.ui.historicalVersion', 'Historical version {version}', { version: selected.revision.bodyVersion })}>
                {phone ? shown?.savedAt === undefined ? null : <div className="dce-flt dce-history-at" role="status">
                    {say('plugins.design.ui.viewingVersion', 'Viewing {date}', { date: formatDesignDateTime(shown.savedAt) })}
                </div> : <div className="dce-flt dce-history-bar" role="status">
                    <b>{saved(selected.revision.bodyVersion, shown?.savedAt)}</b>
                    <span className="by">{authorOf(selected.revision.bodyVersion, shown?.writer).text}</span>
                    <button type="button" className="dce-btn ghost" disabled={busy} onClick={current}>{say('plugins.design.ui.backToCurrent', 'Back to current')}</button>
                    {restoreButton}
                </div>}
                <div className="dce-history-frames">
                    {placements?.map(({ frameId, title, viewport }) => <figure key={frameId}>
                        <figcaption><b>{title}</b><span>{`${viewport.width} × ${viewport.height}`}</span></figcaption>
                        <div className="pic" style={{ '--ratio': viewport.width / viewport.height } as CSSProperties}>
                            <DesignFramePreview {...selected.preview} frameId={frameId} height="100%"
                                modeId={retainedDesignFrameMode(selected.preview.work, selected.preview.work.frames[frameId]?.modeId) ?? null} />
                        </div>
                    </figure>)}
                </div>
            </section>, previewHost,
        ) : null}
        {phone && selected && !conflict ? <div className="dce-history-foot">{restoreButton}</div> : null}
    </section>;
}

const initialsOf = (name: string) => name.trim().split(/\s+/u).slice(0, 2).map((word) => [...word][0] ?? '').join('').toUpperCase();

/** The version's frames on the page in view, each once; a page the version does not have yet shows its first one. */
export function designHistoryPage(work: DesignWorkV1, pageId: string) {
    const own = designFramePlacements(work, pageId).filter(({ primary }) => primary);
    const first = own.length ? undefined : work.roots.find((id) => id !== pageId);
    return first === undefined
        ? { pageId, placements: own }
        : { pageId: first, placements: designFramePlacements(work, first).filter(({ primary }) => primary) };
}
