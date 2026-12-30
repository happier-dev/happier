/** Whose decisions History shows: everything's, or one Project's or Session's on its Home. */
export type DecisionHistoryRouteScope = Readonly<{ serverId: string } & ({ workspaceRefId: string } | { sessionId: string })>;

export function decisionHistoryRoute(scope: DecisionHistoryRouteScope): `/inbox/history?${string}` {
    const subject = 'workspaceRefId' in scope
        ? `workspaceRefId=${encodeURIComponent(scope.workspaceRefId)}`
        : `sessionId=${encodeURIComponent(scope.sessionId)}`;
    return `/inbox/history?${subject}&serverId=${encodeURIComponent(scope.serverId)}`;
}
