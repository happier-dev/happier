import { isConnectedServiceAuthGroupQuotaSnapshotExhausted } from '../quotas/quotaUsability';
import type { ConnectedServiceAuthGroupQuotaProbeResult } from '../quotas/preTurnQuotaProbe';
import type { ConnectedServiceAuthGroupSwitchState } from './ConnectedServiceAuthGroupSwitchCoordinator';

export type ConnectedServiceMemberQuotaExhaustionConfirmation = 'exhausted' | 'not_exhausted' | 'unavailable';

export type ConfirmMemberQuotaExhaustionInput<TServiceIdentity> = Readonly<{
    signal?: AbortSignal;
    serviceId: TServiceIdentity;
    groupId: string;
    profileId: string;
    reason: string;
}>;

/**
 * Reads one member's quota through the group quota probe and answers whether the fresh snapshot
 * shows it exhausted. A probe that read nothing new for the member (no quota reader, provider
 * backoff, deadline) is `unavailable`, never an inferred answer.
 */
export async function confirmMemberQuotaExhaustion<TServiceIdentity>(
    input: ConfirmMemberQuotaExhaustionInput<TServiceIdentity>,
    deps: Readonly<{
        nowMs(): number;
        loadState(input: Readonly<{ signal?: AbortSignal; serviceId: TServiceIdentity; groupId: string }>):
            Promise<ConnectedServiceAuthGroupSwitchState<TServiceIdentity>>;
        probeQuotaSnapshotsForGroup?(input: Readonly<{
            signal?: AbortSignal;
            serviceId: TServiceIdentity;
            groupId: string;
            profileIds: ReadonlyArray<string>;
            reason: string;
        }>): Promise<ConnectedServiceAuthGroupQuotaProbeResult | void>;
    }>,
): Promise<ConnectedServiceMemberQuotaExhaustionConfirmation> {
    if (!deps.probeQuotaSnapshotsForGroup) return 'unavailable';
    const probeStartedAtMs = deps.nowMs();
    const probe = await deps.probeQuotaSnapshotsForGroup({
        signal: input.signal, serviceId: input.serviceId, groupId: input.groupId,
        profileIds: [input.profileId], reason: input.reason,
    });
    input.signal?.throwIfAborted();
    if (probe?.status !== 'complete' || probe.completedProfileCount < 1
        || probe.deferredProfiles?.some((member) => member.profileId === input.profileId)) return 'unavailable';
    const loaded = await deps.loadState({ signal: input.signal, serviceId: input.serviceId, groupId: input.groupId });
    const snapshot = loaded.memberStatesByProfileId.get(input.profileId)?.quotaSnapshot ?? null;
    if (!snapshot || snapshot.capturedAtMs < probeStartedAtMs) return 'unavailable';
    return isConnectedServiceAuthGroupQuotaSnapshotExhausted(snapshot) ? 'exhausted' : 'not_exhausted';
}
