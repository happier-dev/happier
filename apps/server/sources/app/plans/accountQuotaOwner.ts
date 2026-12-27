// Analytics charged to a Team resource is shown in that workspace's separate quota.
export function isPersonalAccountQuotaMeter(meter?: string): boolean {
    return meter === 'voice_seconds' || meter === 'analytics_events';
}

/** Hosted buckets follow the winning Team except for Account-scoped usage. */
export function resolveAccountQuotaOwner(accountId: string, teamId: string | null, meter?: string) {
    return teamId && !isPersonalAccountQuotaMeter(meter)
        ? { ownerKind: 'team' as const, ownerId: teamId }
        : { ownerKind: 'account' as const, ownerId: accountId };
}
