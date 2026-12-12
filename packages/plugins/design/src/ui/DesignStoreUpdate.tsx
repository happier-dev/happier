import { useEffect, useState } from 'react';
import { isRecord } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { classifyStoreCopyReadFailureV1, DESIGN_WORK_ARTIFACT_KIND_V1, evaluateStoreCopyUpdateV1, type ArtifactRevisionV1,
    type StoreCopyUpdateStatusV1 } from '@happier-dev/plugin-sdk/resources';
import { HappierDraftComparison } from '@happier-dev/plugin-ui/presentation';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import type { DesignSystemV1 } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { compileDesignWorkPreviewHtmlV1, openPinnedStoreDesign } from '../artifacts/publishedDesignContentV1.js';
import type { DesignArtifactExecute, DesignStoreCopy } from './designArtifactReads.js';
import { errorMessage } from './designMessages.js';

type DesignBody = DesignWorkV1 | DesignSystemV1;
type SavedDesign = Readonly<{ body: DesignBody; media?: DesignParameterMedia; copy: DesignStoreCopy; revision: ArtifactRevisionV1 }>;

function comparedBody(title: string, value: DesignBody, media?: DesignParameterMedia) {
    const preview = value.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? compileDesignWorkPreviewHtmlV1(value, media) : null;
    return <section>
        <h3>{title}</h3>
        {preview ? <iframe title={title} srcDoc={preview} sandbox="" /> : null}
        {value.kind !== DESIGN_WORK_ARTIFACT_KIND_V1 ? <pre>{value.designMarkdown}</pre> : null}
        <details open={preview === null && value.kind === DESIGN_WORK_ARTIFACT_KIND_V1}>
            <summary>Design source</summary>
            <pre>{JSON.stringify(value, null, 2)}</pre>
        </details>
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
    onReplaced(): void;
    onCopy(artifactId: string): void;
}>) {
    const { copy, kind, executeAction, signal } = props;
    const [status, setStatus] = useState<StoreCopyUpdateStatusV1>();
    const [comparison, setComparison] = useState<Readonly<{ saved: SavedDesign; upstream: ReturnType<typeof openPinnedStoreDesign> }>>();
    const [message, setMessage] = useState<string>();
    const [pending, setPending] = useState(false);
    const [life, setLife] = useState<AbortSignal>();
    useEffect(() => {
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        setLife(active);
        const { sourceId, itemId } = copy.lineage.source;
        const evaluate = (upstream: Parameters<typeof evaluateStoreCopyUpdateV1>[0]['upstream']) =>
            evaluateStoreCopyUpdateV1({ lineage: copy.lineage, currentContentHash: copy.contentHash, upstream });
        void executeAction(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, sourceId, itemId }, { signal: active }).then(value => {
            const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(value);
            if (!active.aborted && item.summary.version) setStatus(evaluate({ kind: 'available', latestVersion: item.summary.version }));
        }).catch(error => {
            if (!active.aborted) setStatus(evaluate(classifyStoreCopyReadFailureV1(error)));
        });
        return () => controller.abort();
    }, [copy, executeAction, kind, signal]);

    if (!status || !life || status.state === 'up_to_date') return null;
    if (status.state === 'restricted' || status.state === 'removed' || status.state === 'unreachable') {
        const notice = status.state === 'restricted' ? status.reason ?? 'This listing is restricted.'
            : status.state === 'removed' ? 'This Store listing is unavailable.' : 'Can’t check updates.';
        return <div className="dce-repo-notice" role="status">{notice}</div>;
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
        const upstream = openPinnedStoreDesign(await executeAction(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, ...source }, options), kind, source);
        if (!life?.aborted) setComparison({ saved, upstream });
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
    return <div className="dce-repo-notice">
        <button type="button" className="dce-btn secondary" disabled={pending || Boolean(comparison)}
            onClick={() => void run(review)}>
            Update available · v{source.version}
        </button>
        {comparison ? <HappierDraftComparison sides={[
            comparedBody('Your saved copy', comparison.saved.body, comparison.saved.media),
            comparedBody(`Store version v${source.version}`, comparison.upstream.content, comparison.upstream.media),
        ]} actions={<div className="dce-repo-notice-actions">
            <button type="button" className="dce-btn primary" disabled={pending} onClick={() => void run(() => apply(comparison.saved.revision))}>Replace my changes</button>
            <button type="button" className="dce-btn secondary" disabled={pending} onClick={() => void run(() => apply())}>Keep mine as a separate copy</button>
            <button type="button" className="dce-btn ghost" disabled={pending} onClick={() => setComparison(undefined)}>Cancel</button>
        </div>} /> : null}
        {message ? <p role="status">{message}</p> : null}
    </div>;
}
