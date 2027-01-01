import type { ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { ArtifactFilePosition } from './artifactDetailsTab';
import { TaskResourceAddressV1Schema, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

export function readArtifactTaskRouteParam(value: unknown): TaskResourceAddressV1 | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        const parsed = TaskResourceAddressV1Schema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
}

const DOC_VIEW_PREFIX = '/artifacts/';
const REVIEW_VIEW_PREFIX = '/reviews/';

export function isArtifactThreadDestination(path: string): boolean {
    const prefix = path.startsWith(DOC_VIEW_PREFIX) ? DOC_VIEW_PREFIX
        : path.startsWith(REVIEW_VIEW_PREFIX) ? REVIEW_VIEW_PREFIX : null;
    if (!prefix) return false;
    const id = path.slice(prefix.length);
    return id.length > 0 && !id.includes('/') && path !== '/artifacts/new';
}

export function readArtifactThreadRouteParam(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
}

/** The version a link names; anything else opens the latest, as a link without one does. */
export function readArtifactBodyVersionRouteParam(value: unknown): number | undefined {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined;
    const version = Number(value);
    return Number.isSafeInteger(version) ? version : undefined;
}

type ArtifactViewAnchor = Readonly<{ thread?: string; serverId?: string; bodyVersion?: number; reviewAddress?: ReviewRoundEvidenceAddressV1; owningTask?: TaskResourceAddressV1; filePosition?: ArtifactFilePosition }>;

type ReviewViewAnchor = Omit<ArtifactViewAnchor, 'bodyVersion' | 'owningTask' | 'filePosition' | 'reviewAddress'> & Readonly<{ roundOrdinal?: number; step?: string; compare?: boolean; oneByOne?: boolean; task?: TaskResourceAddressV1 }>;

function withAnchor<P extends string>(path: P, anchor: (ArtifactViewAnchor & ReviewViewAnchor) | undefined): P {
    const roundOrdinal = anchor?.reviewAddress?.roundOrdinal ?? anchor?.roundOrdinal;
    const params = [
        anchor?.thread === undefined ? null : `thread=${encodeURIComponent(anchor.thread)}`,
        anchor?.serverId === undefined ? null : `serverId=${encodeURIComponent(anchor.serverId)}`,
        anchor?.bodyVersion === undefined ? null : `bodyVersion=${anchor.bodyVersion}`,
        anchor?.owningTask === undefined ? null : `owningTask=${encodeURIComponent(JSON.stringify(anchor.owningTask))}`,
        anchor?.filePosition === undefined ? null : `filePosition=${encodeURIComponent(JSON.stringify(anchor.filePosition))}`,
        anchor?.reviewAddress === undefined ? null : `reviewId=${encodeURIComponent(anchor.reviewAddress.reviewId)}`,
        roundOrdinal === undefined ? null : `roundOrdinal=${roundOrdinal}`,
        anchor?.step === undefined ? null : `step=${encodeURIComponent(anchor.step)}`,
        anchor?.compare ? 'compare=1' : null,
        anchor?.oneByOne ? 'oneByOne=1' : null,
        anchor?.serverId && anchor.task ? `taskOwnerAccountId=${encodeURIComponent(anchor.task.ownerAccountId)}` : null,
        anchor?.serverId && anchor.task ? `taskId=${encodeURIComponent(anchor.task.taskId)}` : null,
    ].filter(Boolean);
    return (params.length ? `${path}?${params.join('&')}` : path) as P;
}

/** A Doc's view; `thread` opens it at that passage thread, `bodyVersion` at exactly that version, `filePosition` at a place in it. */
export function artifactViewRoute(artifactId: string, anchor?: ArtifactViewAnchor): `/artifacts/${string}` {
    return withAnchor(`${DOC_VIEW_PREFIX}${encodeURIComponent(artifactId)}` as const, anchor);
}

/**
 * A Review's view, under the Reviews destination. `thread` opens it at that finding, `step` at a step a tester tried
 * (`writeTryItStepRouteParam`), `compare` with that step before and after the change, `oneByOne` on its undecided findings one at a time.
 */
export function reviewViewRoute(reviewId: string, anchor?: ReviewViewAnchor): `/reviews/${string}` {
    return withAnchor(`${REVIEW_VIEW_PREFIX}${encodeURIComponent(reviewId)}` as const, anchor);
}

/** Task identity is meaningful only on the Home named in the Review address. */
export function readReviewTaskRouteParam(params: Readonly<{
    serverId?: unknown; taskOwnerAccountId?: unknown; taskId?: unknown;
}>): TaskResourceAddressV1 | undefined {
    if (!readArtifactThreadRouteParam(params.serverId)) return undefined;
    return TaskResourceAddressV1Schema.safeParse({ ownerAccountId: params.taskOwnerAccountId, taskId: params.taskId }).data;
}

/** Forward a previously captured Home from the document view to its editor. */
export function artifactEditRoute(artifactId: string, serverId?: string): `/artifacts/edit/${string}` {
    const path: `/artifacts/edit/${string}` = `/artifacts/edit/${encodeURIComponent(artifactId)}`;
    return serverId === undefined ? path : `${path}?serverId=${encodeURIComponent(serverId)}`;
}
