import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import { getModelPackCatalogEntry, resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { getVoiceModelPackTask, type ModelPackKind, type ModelPackTask } from '@happier-dev/protocol/modelPacks/manifest';

import {
    buildModelCatalogRowsForKind,
    type BuildModelCatalogRowsParams,
    type ModelCatalogRow,
} from '@/voice/settings/panels/modelCatalog/buildModelCatalogRows';

/** One model on the Local models screen: the canonical row plus the facts this screen shows beside it. */
export type LocalModelRow = Readonly<{
    row: ModelCatalogRow;
    task: ModelPackTask | null;
    /** Bytes shown on this row and counted in installed totals when on disk. */
    sizeBytes: number | null;
    /** Published bytes for an install or retry of the currently offered model. */
    downloadBytes: number | null;
    /** Installed transformers manifest bytes, only while its exact catalog version is present. */
    removalBytes: number | null;
    /** Bytes received so far while downloading, when the daemon reports them. */
    downloadedBytes: number | null;
    /** Total bytes reported for the current download. */
    totalBytes: number | null;
    licenseLabel: string | null;
    licenseUrl?: string;
}>;

export type LocalModelGroups = Readonly<{
    installed: readonly LocalModelRow[];
    available: readonly LocalModelRow[];
    /** Sum of known installed bytes, or null if any installed pack has an unknown footprint. */
    installedBytes: number | null;
    /** False while the target cannot answer: last-known rows stay, every operation is withdrawn. */
    operable: boolean;
}>;

/** Screen order follows what people reach for: images, speech in, speech out, then search. */
const TASK_ORDER: readonly ModelPackTask[] = [
    'background-removal', 'automatic-speech-recognition', 'text-to-speech', 'feature-extraction',
];
const KINDS: readonly (ModelPackKind | null)[] = ['transformers_onnx', 'stt_sherpa', 'tts_sherpa', null];

export function sumInstalledLocalModelBytes(installed: readonly LocalModelRow[]): number | null {
    let bytes = 0;
    for (const { sizeBytes } of installed) {
        if (sizeBytes === null) return null;
        bytes += sizeBytes;
    }
    return bytes;
}

function readTask(row: ModelCatalogRow, status: DaemonVoiceInferenceModelStatus | undefined): ModelPackTask | null {
    const declared = getModelPackCatalogEntry(row.packId)?.task ?? status?.task;
    if (declared) return declared;
    return row.kind === null || row.kind === 'transformers_onnx' ? null : getVoiceModelPackTask(row.kind);
}

/**
 * Every local model on one target, grouped by the daemon's on-disk fact. Eligibility,
 * progress and consent come from the canonical catalog row owner; this projection only
 * adds the task, catalog size and licence the screen shows and decides the grouping.
 */
export function buildLocalModelRows(params: Readonly<{
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    statusUnavailable?: boolean;
    actionError?: BuildModelCatalogRowsParams['actionError'];
    /**
     * No target is chosen yet: every published catalog pack is listed under Available to browse, and
     * nothing is operable until a target answers.
     */
    catalogOnly?: boolean;
}>): LocalModelGroups {
    const statusByPackId = new Map(params.statuses.map(status => [resolveCanonicalModelPackId(status.packId), status]));
    const catalogOnly = params.catalogOnly === true;
    const statusUnavailable = catalogOnly || params.statusUnavailable === true;
    const installed: LocalModelRow[] = [];
    const available: LocalModelRow[] = [];
    for (const kind of KINDS) {
        for (const row of buildModelCatalogRowsForKind(kind, statusByPackId, null, statusUnavailable, params.actionError)) {
            const status = statusByPackId.get(row.packId);
            const task = readTask(row, status);
            if (!task && status?.installState !== 'installed') continue;
            const entry = getModelPackCatalogEntry(row.packId);
            const installedOnTarget = status?.installState === 'installed';
            const offeredManifest = entry && 'manifest' in entry ? entry.manifest : null;
            const catalogFactsApply = !installedOnTarget || !offeredManifest || status.version === offeredManifest.version;
            const removalBytes = installedOnTarget && offeredManifest && catalogFactsApply
                ? offeredManifest.files.reduce((total, file) => total + file.sizeBytes, 0)
                : null;
            const downloadBytes = entry?.sizeBytes ?? null;
            const review = row.licenseReview;
            const currentReview = review && (!installedOnTarget || (review.accepted && status.version === review.packVersion))
                ? review : null;
            const license = currentReview
                ? { title: currentReview.licenseTitle, url: currentReview.licenseSourceUrl }
                : catalogFactsApply ? entry?.license : undefined;
            const model: LocalModelRow = {
                row, task,
                sizeBytes: catalogFactsApply ? removalBytes ?? downloadBytes : null,
                downloadBytes,
                removalBytes,
                downloadedBytes: row.state === 'downloading' ? status?.progress?.bytesDownloaded ?? null : null,
                totalBytes: row.state === 'downloading' ? status?.progress?.totalBytes ?? null : null,
                licenseLabel: license?.title ?? null,
                ...(license?.url ? { licenseUrl: license.url } : {}),
            };
            if (installedOnTarget) {
                installed.push(model);
            } else if (status && row.state !== 'unsupported') {
                // Only packs this target reported and can fetch; unpublished ones are not an offer.
                available.push(model);
            } else if (catalogOnly && entry) {
                available.push(model);
            }
        }
    }
    const taskOrder = (task: LocalModelRow['task']) => task === null ? TASK_ORDER.length : TASK_ORDER.indexOf(task);
    const byTask = (left: LocalModelRow, right: LocalModelRow) => taskOrder(left.task) - taskOrder(right.task);
    return {
        installed: installed.sort(byTask),
        available: available.sort(byTask),
        installedBytes: sumInstalledLocalModelBytes(installed),
        operable: !statusUnavailable,
    };
}
