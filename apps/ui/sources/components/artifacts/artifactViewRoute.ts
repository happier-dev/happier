/** A Doc's view; `thread` opens it at that passage thread. */
export function artifactViewRoute(artifactId: string, anchor?: Readonly<{ thread?: string; serverId?: string }>): `/artifacts/${string}` {
    const path: `/artifacts/${string}` = `/artifacts/${encodeURIComponent(artifactId)}`;
    const params = [
        anchor?.thread === undefined ? null : `thread=${encodeURIComponent(anchor.thread)}`,
        anchor?.serverId === undefined ? null : `serverId=${encodeURIComponent(anchor.serverId)}`,
    ].filter(Boolean);
    return params.length ? `${path}?${params.join('&')}` : path;
}

/** Forward a previously captured Home from the document view to its editor. */
export function artifactEditRoute(artifactId: string, serverId?: string): `/artifacts/edit/${string}` {
    const path: `/artifacts/edit/${string}` = `/artifacts/edit/${encodeURIComponent(artifactId)}`;
    return serverId === undefined ? path : `${path}?serverId=${encodeURIComponent(serverId)}`;
}
