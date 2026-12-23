import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isRecord } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1, REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { classifyStoreCopyReadFailureV1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, evaluateStoreCopyUpdateV1, storeCopyUpdateUpstreamV1, type ArtifactRevisionV1,
    type StoreCopyUpdateStatusV1 } from '@happier-dev/plugin-sdk/resources';
import type { ArtifactReadOnlyViewerInputV1, PluginUiThemeV1 } from '@happier-dev/plugin-sdk/ui';
import { HappierDraftComparison, HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/components';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import type { DesignSystemV1 } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { openPinnedStoreDesign } from '../artifacts/publishedDesignContentV1.js';
import designPreviewBrowser from '../render/designPreviewBrowser.js';
import type { DesignArtifactExecute, DesignStoreCopy } from './designArtifactReads.js';
import { errorMessage } from './designMessages.js';
import { describeDesignUpdateChanges, type DesignUpdateChange } from './designUpdateChanges.js';

type DesignBody = DesignWorkV1 | DesignSystemV1;
type SavedDesign = Readonly<{ body: DesignBody; media?: DesignParameterMedia; copy: DesignStoreCopy; revision: ArtifactRevisionV1 }>;
type PinnedDesign = ReturnType<typeof openPinnedStoreDesign>;
type Comparison = Readonly<{ saved: SavedDesign; upstream: PinnedDesign; changes: readonly DesignUpdateChange[]; missingBase: boolean }>;
type PreviewBody = NonNullable<ArtifactReadOnlyViewerInputV1['body']>;
type UpdateChoice = 'copy' | 'replace';
export type DesignStoreUpdatePresentation = Readonly<{ notice?: ReactNode; mainPage?: ReactNode }>;

const pickerColors = {
    track: 'var(--happier-plugin-color-control,var(--dce-canvas))', thumb: 'var(--dce-base)',
    label: 'var(--dce-text2)', activeLabel: 'var(--dce-text)', focusRing: 'var(--happier-plugin-color-focus,var(--dce-sel))',
};

const changeLabels = { added: 'Added', removed: 'Removed', moved: 'Moved', changed: 'Changed' } as const;

function comparedWorkBody(value: DesignWorkV1, media?: DesignParameterMedia, pinned?: PinnedDesign): PreviewBody {
    const snapshot = pinned?.snapshot ?? JSON.stringify(value);
    if (!media) return { kind: 'text', text: snapshot };
    const bytes = pinned?.bytes ?? encodeDesignPackageV1({ snapshot, assets: [...media.assets.values()], fontFaces: media.fontFaces });
    return { kind: 'binary', bytes, mime: DESIGN_PACKAGE_MIME_V1 };
}

function ComparedDesign({ title, showHeading, value, media, pinned, signal }: Readonly<{
    title: string; showHeading: boolean; value: DesignBody; media?: DesignParameterMedia; pinned?: PinnedDesign; signal: AbortSignal;
}>) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!root.current || value.kind !== DESIGN_WORK_ARTIFACT_KIND_V1 || signal.aborted) return;
        const lifetime = new AbortController();
        const dispose = designPreviewBrowser.mount(root.current, {
            mode: 'compare', title, networkOff: true, signal: AbortSignal.any([signal, lifetime.signal]),
            header: { kind: pinned ? DESIGN_PREVIEW_ARTIFACT_KIND_V1 : DESIGN_WORK_ARTIFACT_KIND_V1 },
            body: comparedWorkBody(value, media, pinned),
        });
        return () => { lifetime.abort(); dispose?.(); };
    }, [media, pinned, signal, title, value]);
    return <section className={`dce-store-compare-side${showHeading ? '' : ' single'}`} aria-label={title}>
        {showHeading ? <h3>{title}</h3> : null}
        {value.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? <div ref={root} className="dce-store-compare-canvas" />
            : <pre className="dce-store-compare-guidelines">{value.designMarkdown}</pre>}
    </section>;
}

/** Work and System open-time checks and explicit recipient writes use the same mounted flow. */
export function DesignStoreUpdate(props: Readonly<{
    kind: 'designTemplate' | 'designSystem';
    copy: DesignStoreCopy;
    readSaved(): SavedDesign | Promise<SavedDesign | undefined>;
    artifactId: string;
    serverId: string;
    executeAction: DesignArtifactExecute;
    signal: AbortSignal;
    theme: PluginUiThemeV1;
    onReplaced(): void;
    onCopy(artifactId: string): void;
    children(presentation: DesignStoreUpdatePresentation): ReactNode;
}>) {
    const { copy, kind, executeAction, signal } = props;
    const [status, setStatus] = useState<StoreCopyUpdateStatusV1>();
    const [comparison, setComparison] = useState<Comparison>();
    const [choice, setChoice] = useState<UpdateChoice>('copy');
    const [message, setMessage] = useState<string>();
    const [pending, setPending] = useState(false);
    const [life, setLife] = useState<AbortSignal>();
    useEffect(() => {
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        setLife(active);
        const evaluate = (upstream: Parameters<typeof evaluateStoreCopyUpdateV1>[0]['upstream']) =>
            evaluateStoreCopyUpdateV1({ lineage: copy.lineage, currentContentHash: copy.contentHash, upstream });
        void executeAction(REGISTRY_UPDATES_CHECK_ACTION_ID_V1, { kind, source: copy.lineage.source }, { signal: active }).then(value => {
            const { results } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_UPDATES_CHECK_ACTION_ID_V1].parse(value);
            const observation = results.find(item => item.kind === kind && item.key === copy.lineage.source.itemId);
            if (!active.aborted) setStatus(evaluate(observation
                ? storeCopyUpdateUpstreamV1(observation.upstream, copy.lineage.source.version) : { kind: 'unreachable' }));
        }).catch(error => {
            if (!active.aborted) setStatus(evaluate(classifyStoreCopyReadFailureV1(error)));
        });
        return () => controller.abort();
    }, [copy, executeAction, kind, signal, props.artifactId]);

    if (!status || !life || status.state === 'up_to_date') return props.children({});
    if (status.state === 'restricted' || status.state === 'removed' || status.state === 'unreachable') {
        const notice = status.state === 'restricted' ? status.reason ?? 'This listing is restricted.'
            : status.state === 'removed' ? 'This Store listing is unavailable.' : 'Can’t check updates.';
        return props.children({ notice: <div className="dce-repo-notice" role="status">{notice}</div> });
    }
    const source = { ...copy.lineage.source, version: status.latestVersion };
    const options = { signal: life };
    async function run(operation: () => Promise<void>) {
        setPending(true);
        setMessage(undefined);
        try { await operation(); }
        catch (error) { if (!life?.aborted) setMessage(errorMessage(error, 'This Store update could not be completed.')); }
        finally { if (!life?.aborted) setPending(false); }
    }
    async function review() {
        const saved = await props.readSaved();
        if (life?.aborted) return;
        if (!saved) throw new Error('The saved Store copy is unavailable.');
        const current = evaluateStoreCopyUpdateV1({ lineage: saved.copy.lineage, currentContentHash: saved.copy.contentHash,
            upstream: { kind: 'available', latestVersion: source.version } });
        if (current.state === 'up_to_date') { setStatus(current); return; }
        if (current.state === 'update_available') return apply(saved.revision);
        const read = async (version: typeof source, includeAssets: boolean) =>
            openPinnedStoreDesign(await executeAction(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, ...version }, options), kind, version, { includeAssets });
        const [upstream, base] = await Promise.all([
            read(source, true), read(saved.copy.lineage.source, false).catch(() => null),
        ]);
        if (!life?.aborted) setComparison({ saved, upstream, missingBase: base === null,
            changes: describeDesignUpdateChanges({ base: base?.content ?? null, saved: saved.body, upstream: upstream.content }) });
    }
    async function apply(revision?: ArtifactRevisionV1) {
        const receipt = revision
            ? await executeAction(DESIGN_ACTION_IDS.restore, { ref: { serverId: props.serverId, artifactId: props.artifactId },
                expectedRevision: revision, store: { kind, source } }, options)
            : await executeAction(DESIGN_ACTION_IDS.storeAdopt, { kind, source }, options);
        if (life?.aborted) return;
        if (isPluginActionApprovalRequestCreated(receipt)) {
            setMessage('Approve the request to finish the Store update.');
        } else if (revision) {
            props.onReplaced();
        } else if (isRecord(receipt) && typeof receipt.artifactId === 'string') {
            props.onCopy(receipt.artifactId);
        }
    }
    const versionLabel = `v${source.version}`;
    const heading = `Update available · ${versionLabel}`;
    if (!comparison) return props.children({ notice: <div className="dce-repo-notice">
        <button type="button" className="dce-btn secondary" disabled={pending} onClick={() => void run(review)}>{heading}</button>
        {message ? <p role="status">{message}</p> : null}
    </div> });

    const upstreamTitle = `Store version ${versionLabel}`;
    const choices: readonly HappierRadioChoiceOption<UpdateChoice>[] = [
        { id: 'replace', title: 'Replace my changes', description: `Your edits are replaced by ${versionLabel}.` },
        { id: 'copy', title: 'Keep mine as a separate copy', description: `${versionLabel} opens as a new copy beside your saved design.` },
    ];
    function cancel() {
        setComparison(undefined);
        setChoice('copy');
        setMessage(undefined);
    }
    return props.children({ mainPage: <div className="dce-store-compare-page">
        <div className="dce-store-compare">
        <h2>{heading}</h2>
        <HappierDraftComparison
            sidePicker={{ label: 'Compare versions', sides: ['Your saved copy', upstreamTitle], colors: pickerColors }}
            sides={[
                showHeading => <ComparedDesign title="Your saved copy" showHeading={showHeading} value={comparison.saved.body} media={comparison.saved.media} signal={life} />,
                showHeading => <ComparedDesign title={upstreamTitle} showHeading={showHeading} value={comparison.upstream.content} media={comparison.upstream.media} pinned={comparison.upstream} signal={life} />,
            ]} actions={<div className="dce-store-compare-details">
                <section aria-label={`What changed in ${versionLabel}`}>
                    <h3>What changed in {versionLabel}</h3>
                    {comparison.missingBase ? <p>The earlier Store version is unavailable. These differences are from your saved copy.</p> : null}
                    {comparison.changes.length ? <ul>{comparison.changes.map(change => <li key={change.id}>
                        <span className="dce-store-compare-kind">{changeLabels[change.kind]}</span> <strong>{change.title}</strong>
                        {change.detail ? <p>{change.detail}</p> : null}
                        {change.editedToo ? <p className="dce-store-compare-conflict">You edited this too</p> : null}
                    </li>)}</ul> : <p>No changes to show.</p>}
                </section>
                <section className="dce-store-compare-apply" aria-label="Apply update">
                    <h3>Apply {versionLabel}</h3>
                    <HappierRadioChoiceList presentation="rows" options={choices} value={choice} onChange={setChoice}
                        accessibilityLabel="Choose how to apply the update" theme={props.theme} disabled={pending} />
                    <div className="dce-store-compare-footer">
                        <p>Nothing changes until you press Apply.</p>
                        <div className="dce-store-compare-footer-buttons">
                            <button type="button" className="dce-btn ghost" disabled={pending} onClick={cancel}>Cancel</button>
                            <button type="button" className="dce-btn primary" disabled={pending}
                                onClick={() => void run(() => apply(choice === 'replace' ? comparison.saved.revision : undefined))}>
                                {choice === 'replace' ? `Replace with ${versionLabel}` : `Apply ${versionLabel} as a copy`}
                            </button>
                        </div>
                    </div>
                    {message ? <p role="status">{message}</p> : null}
                </section>
            </div>} />
        </div>
    </div> });
}
