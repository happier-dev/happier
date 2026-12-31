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

type ArtifactViewAnchor = Readonly<{ thread?: string; serverId?: string; bodyVersion?: number }>;

type ReviewViewAnchor = Omit<ArtifactViewAnchor, 'bodyVersion'> & Readonly<{ roundOrdinal?: number; step?: string; compare?: boolean; oneByOne?: boolean }>;

function withAnchor<P extends string>(path: P, anchor: (ArtifactViewAnchor & ReviewViewAnchor) | undefined): P {
    const params = [
        anchor?.thread === undefined ? null : `thread=${encodeURIComponent(anchor.thread)}`,
        anchor?.serverId === undefined ? null : `serverId=${encodeURIComponent(anchor.serverId)}`,
        anchor?.bodyVersion === undefined ? null : `bodyVersion=${anchor.bodyVersion}`,
        anchor?.roundOrdinal === undefined ? null : `roundOrdinal=${anchor.roundOrdinal}`,
        anchor?.step === undefined ? null : `step=${encodeURIComponent(anchor.step)}`,
        anchor?.compare ? 'compare=1' : null,
        anchor?.oneByOne ? 'oneByOne=1' : null,
    ].filter(Boolean);
    return (params.length ? `${path}?${params.join('&')}` : path) as P;
}

/** A Doc's view; `thread` opens it at that passage thread, `bodyVersion` at exactly that version. */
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

/** Forward a previously captured Home from the document view to its editor. */
export function artifactEditRoute(artifactId: string, serverId?: string): `/artifacts/edit/${string}` {
    const path: `/artifacts/edit/${string}` = `/artifacts/edit/${encodeURIComponent(artifactId)}`;
    return serverId === undefined ? path : `${path}?serverId=${encodeURIComponent(serverId)}`;
}
