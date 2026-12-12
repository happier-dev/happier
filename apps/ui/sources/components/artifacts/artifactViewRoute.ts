/** A Doc's view; `thread` opens it at that passage thread. */
export function artifactViewRoute(artifactId: string, anchor?: Readonly<{ thread: string }>): `/artifacts/${string}` {
    const path: `/artifacts/${string}` = `/artifacts/${encodeURIComponent(artifactId)}`;
    return anchor ? `${path}?thread=${encodeURIComponent(anchor.thread)}` : path;
}
