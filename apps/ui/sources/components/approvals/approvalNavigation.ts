/** The existing Inbox detail route, typed for navigation and string-valued Action links. */
export function buildApprovalHref(artifactId: string, serverId: string, completionHref?: string, sessionId?: string | null): `/inbox/approvals/${string}?serverId=${string}` {
    const completion = completionHref ? `&completionHref=${encodeURIComponent(completionHref)}` : '';
    const session = sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : '';
    return `/inbox/approvals/${encodeURIComponent(artifactId)}?serverId=${encodeURIComponent(serverId)}${completion}${session}`;
}

/** Whether a string-valued link is the route above, so a surface that only carries strings can open it in the App. */
export function isApprovalHref(href: string): href is ReturnType<typeof buildApprovalHref> {
    return /^\/inbox\/approvals\/[^/?#]+\?serverId=/.test(href);
}
