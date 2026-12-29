type AllResultsRouteScope = Readonly<{
    serverId: string;
} & ({ workspaceRefId: string } | { sessionId: string })>;

/** The results page is addressed to one Project workspace or Session on its Home. */
export function allResultsRoute(scope: AllResultsRouteScope): `/projects/results?${string}` {
    const subject = 'workspaceRefId' in scope
        ? `workspaceRefId=${encodeURIComponent(scope.workspaceRefId)}`
        : `sessionId=${encodeURIComponent(scope.sessionId)}`;
    return `/projects/results?${subject}&serverId=${encodeURIComponent(scope.serverId)}`;
}
