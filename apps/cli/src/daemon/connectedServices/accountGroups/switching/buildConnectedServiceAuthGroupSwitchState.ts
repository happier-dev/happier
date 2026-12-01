import type {
    ConnectedServiceAuthGroupMemberStateV1,
    ConnectedServiceAuthGroupV1,
    QualifiedConnectedAccountGroupV4,
    QualifiedConnectedAccountProfileV4,
    QualifiedConnectedAccountServiceRef,
} from '@happier-dev/protocol';
import {
    isOwnedQualifiedConnectedAccountGroupMemberV4,
    qualifiedConnectedAccountGroupMemberSelectorKeyV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseConnectedServiceAuthGroupPolicy } from '@happier-dev/protocol/connect/connected-service-schemas';

import type { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import type { ConnectedServiceAuthGroupMemberRuntimeState } from '../selection/selectConnectedServiceAuthGroupCandidate';
import type { ConnectedServiceAuthGroupSwitchState } from './ConnectedServiceAuthGroupSwitchCoordinator';

function readNumberState(value: unknown): number | null | undefined {
    if (value === null || value === undefined) return value;
    return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function readStringState(value: unknown): string | null | undefined {
    if (value === null || value === undefined) return value;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function mergePersistedMemberRuntimeState(
    runtimeState: ConnectedServiceAuthGroupMemberRuntimeState | null,
    persistedState: ConnectedServiceAuthGroupMemberStateV1,
): ConnectedServiceAuthGroupMemberRuntimeState {
    const persisted = memberStateFromApiState(persistedState);
    const merged = {
        ...persisted,
        ...(runtimeState ?? {}),
    };
    const persistedResetDescribesLimiterFailure = typeof persisted.providerResetsAtMs === 'number' && (
        persisted.lastFailureKind === 'usage_limit'
        || persisted.lastFailureKind === 'rate_limit'
        || persisted.lastFailureKind === 'capacity'
        || typeof persisted.exhaustedUntilMs === 'number'
        || typeof persisted.quotaExhaustedUntilMs === 'number'
        || typeof persisted.rateLimitedUntilMs === 'number'
        || typeof persisted.capacityLimitedUntilMs === 'number'
        || typeof persisted.cooldownUntilMs === 'number'
    );
    return persistedResetDescribesLimiterFailure
        ? { ...merged, providerResetsAtMs: persisted.providerResetsAtMs }
        : merged;
}

function memberStateFromApiState(
    state: ConnectedServiceAuthGroupMemberStateV1,
): ConnectedServiceAuthGroupMemberRuntimeState {
    return {
        ...(readNumberState(state.cooldownStartedAtMs) === undefined ? {} : { cooldownStartedAtMs: readNumberState(state.cooldownStartedAtMs) }),
        ...(readNumberState(state.cooldownUntilMs) === undefined ? {} : { cooldownUntilMs: readNumberState(state.cooldownUntilMs) }),
        ...(readNumberState(state.exhaustedUntilMs) === undefined ? {} : { exhaustedUntilMs: readNumberState(state.exhaustedUntilMs) }),
        ...(readNumberState(state.quotaExhaustedUntilMs) === undefined ? {} : { quotaExhaustedUntilMs: readNumberState(state.quotaExhaustedUntilMs) }),
        ...(readNumberState(state.rateLimitedUntilMs) === undefined ? {} : { rateLimitedUntilMs: readNumberState(state.rateLimitedUntilMs) }),
        ...(readNumberState(state.capacityLimitedUntilMs) === undefined ? {} : { capacityLimitedUntilMs: readNumberState(state.capacityLimitedUntilMs) }),
        ...(readNumberState(state.authInvalidUntilMs) === undefined ? {} : { authInvalidUntilMs: readNumberState(state.authInvalidUntilMs) }),
        ...(readNumberState(state.planUnavailableUntilMs) === undefined ? {} : { planUnavailableUntilMs: readNumberState(state.planUnavailableUntilMs) }),
        ...(state.modelUnavailableUntilMsByModelId === undefined ? {} : { modelUnavailableUntilMsByModelId: state.modelUnavailableUntilMsByModelId }),
        ...(readNumberState(state.validationBlockedUntilMs) === undefined ? {} : { validationBlockedUntilMs: readNumberState(state.validationBlockedUntilMs) }),
        ...(readNumberState(state.providerResetsAtMs) === undefined ? {} : { providerResetsAtMs: readNumberState(state.providerResetsAtMs) }),
        ...(readStringState(state.lastFailureKind) === undefined ? {} : { lastFailureKind: readStringState(state.lastFailureKind) }),
        ...(readStringState(state.lastFailureProviderLimitId) === undefined ? {} : { lastFailureProviderLimitId: readStringState(state.lastFailureProviderLimitId) }),
        ...(readStringState(state.lastFailureCode) === undefined ? {} : { lastFailureCode: readStringState(state.lastFailureCode) }),
        ...(state.autoDisabledReason === undefined ? {} : { autoDisabledReason: state.autoDisabledReason }),
        ...(readNumberState(state.lastObservedAtMs) === undefined ? {} : { lastObservedAtMs: readNumberState(state.lastObservedAtMs) }),
    };
}

export function buildQualifiedConnectedAccountAuthGroupSwitchState(input: Readonly<{
    group: QualifiedConnectedAccountGroupV4;
    profiles: readonly QualifiedConnectedAccountProfileV4[];
    includeBorrowedForSelectionRead?: boolean;
}>): ConnectedServiceAuthGroupSwitchState<QualifiedConnectedAccountServiceRef> {
    const profilesByAccountId = new Map(
        input.profiles.flatMap((profile) => (
            profile.ref.service.pluginId === input.group.ref.service.pluginId
            && profile.ref.service.localId === input.group.ref.service.localId
                ? [[profile.ref.accountId, profile] as const]
                : []
        )),
    );
    const memberStatesByProfileId = new Map<
        string,
        ConnectedServiceAuthGroupMemberRuntimeState
    >();
    const members: ConnectedServiceAuthGroupSwitchState['members'][number][] = [];
    const usedIds = new Set(input.group.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4)
        .map(member => member.connectedAccountId));
    let activeBorrowedProfileId: string | null = null;
    for (const member of input.group.members) {
        let profileId: string;
        let profile: QualifiedConnectedAccountProfileV4 | undefined;
        if (isOwnedQualifiedConnectedAccountGroupMemberV4(member)) {
            profileId = member.connectedAccountId;
            profile = profilesByAccountId.get(profileId);
        } else {
            if (!input.includeBorrowedForSelectionRead) continue;
            profileId = qualifiedConnectedAccountGroupMemberSelectorKeyV4(member);
            // The read uses opaque selector IDs. Reserve owned IDs before assigning a Team member.
            while (usedIds.has(profileId)) profileId = `${profileId}:`;
            usedIds.add(profileId);
            if (member.memberKey === input.group.activeTeamCredentialMemberKey) activeBorrowedProfileId = profileId;
        }
        members.push({ profileId, priority: member.priority, enabled: member.enabled, createdAtMs: member.createdAt });
        memberStatesByProfileId.set(
            profileId,
            mergePersistedMemberRuntimeState(
                profile
                    ? { credentialHealthStatus: profile.status }
                    : null,
                member.state,
            ),
        );
    }
    const activeProfile = input.group.activeConnectedAccountId
        ? profilesByAccountId.get(input.group.activeConnectedAccountId)
        : null;
    const activeSince = input.group.state.activeSince;
    return {
        serviceId: input.group.ref.service,
        groupId: input.group.ref.groupId,
        activeProfileId: activeBorrowedProfileId ?? input.group.activeConnectedAccountId,
        ...(activeBorrowedProfileId ? { activeBorrowedProfile: true } : {}),
        lastSwitchReason: input.group.state.lastSwitchReason,
        lastSwitchAt: input.group.state.lastSwitchAt,
        activeSince: activeSince && 'memberKey' in activeSince ? null : activeSince,
        incarnation: input.group.incarnation,
        generation: input.group.generation,
        runtimeStateRevision: input.group.runtimeStateRevision,
        credentialRevision: activeProfile?.credentialRevision ?? null,
        configurationRevision:
            activeProfile?.configurationRevision ?? null,
        policy: input.group.policy,
        members,
        memberStatesByProfileId,
    };
}

export function buildConnectedServiceAuthGroupSwitchState(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
    runtimeQuotaSnapshots: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore;
    nowMs: number;
}>): ConnectedServiceAuthGroupSwitchState {
    return buildConnectedServiceAuthGroupSwitchStateFromMemberRuntimeStates({
        group: input.group,
        runtimeMemberStates: new Map(input.runtimeQuotaSnapshots.buildMemberStates({
            serviceId: input.group.serviceId,
            groupId: input.group.groupId,
            capturedAtMs: input.nowMs,
        })),
    });
}

export function buildConnectedServiceAuthGroupSwitchStateFromPersistedMemberState(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
}>): ConnectedServiceAuthGroupSwitchState {
    return buildConnectedServiceAuthGroupSwitchStateFromMemberRuntimeStates({
        group: input.group,
        runtimeMemberStates: new Map(),
    });
}

function buildConnectedServiceAuthGroupSwitchStateFromMemberRuntimeStates(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
    runtimeMemberStates: ReadonlyMap<string, ConnectedServiceAuthGroupMemberRuntimeState>;
}>): ConnectedServiceAuthGroupSwitchState {
    const memberStatesByProfileId = new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>();
    for (const member of input.group.members) {
        memberStatesByProfileId.set(
            member.profileId,
            mergePersistedMemberRuntimeState(input.runtimeMemberStates.get(member.profileId) ?? null, member.state),
        );
    }
    return {
        serviceId: input.group.serviceId,
        groupId: input.group.groupId,
        activeProfileId: input.group.activeProfileId,
        lastSwitchReason: input.group.state.lastSwitchReason,
        lastSwitchAt: input.group.state.lastSwitchAt,
        activeSince: input.group.state.activeSince,
        generation: input.group.generation,
        policy: parseConnectedServiceAuthGroupPolicy(input.group.policy),
        members: input.group.members.map((member) => ({
            profileId: member.profileId,
            priority: member.priority,
            enabled: member.enabled,
            createdAtMs: member.createdAt,
        })),
        memberStatesByProfileId,
    };
}
