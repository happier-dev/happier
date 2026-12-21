type ArtifactViewAnchor = Readonly<{ thread?: string; serverId?: string }>;

function withAnchor<P extends string>(path: P, anchor: ArtifactViewAnchor | undefined): P {
    const params = [
        anchor?.thread === undefined ? null : `thread=${encodeURIComponent(anchor.thread)}`,
        anchor?.serverId === undefined ? null : `serverId=${encodeURIComponent(anchor.serverId)}`,
    ].filter(Boolean);
    return (params.length ? `${path}?${params.join('&')}` : path) as P;
}

/** A Doc's view; `thread` opens it at that passage thread. */
export function artifactViewRoute(artifactId: string, anchor?: ArtifactViewAnchor): `/artifacts/${string}` {
    return withAnchor(`/artifacts/${encodeURIComponent(artifactId)}` as const, anchor);
}

/**
 * A Review's view: the same Artifact reader, under the Reviews destination, so the bar, the tab and the rail keep
 * Reviews while one is open (J5 P2). `thread` opens it at that finding.
 */
export function reviewViewRoute(reviewId: string, anchor?: ArtifactViewAnchor): `/reviews/${string}` {
    return withAnchor(`/reviews/${encodeURIComponent(reviewId)}` as const, anchor);
}

/** Forward a previously captured Home from the document view to its editor. */
export function artifactEditRoute(artifactId: string, serverId?: string): `/artifacts/edit/${string}` {
    const path: `/artifacts/edit/${string}` = `/artifacts/edit/${encodeURIComponent(artifactId)}`;
    return serverId === undefined ? path : `${path}?serverId=${encodeURIComponent(serverId)}`;
}
