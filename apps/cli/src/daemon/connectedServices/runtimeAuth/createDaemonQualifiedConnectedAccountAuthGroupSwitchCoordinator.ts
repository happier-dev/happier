import { projectBorrowedPoolQuotaMeter } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { PredictiveSoftSwitchCapability } from '../accountGroups/switching/predictiveSoftSwitchPolicy';
import type { ProviderAccountUsageSnapshotV1, QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4, QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol';

import {
    QualifiedConnectedAccountGroupConflictError,
    listQualifiedConnectedAccountsV4,
    readQualifiedConnectedAccountGroupV4,
    setQualifiedConnectedAccountGroupActiveAccountV4,
    updateQualifiedConnectedAccountGroupMemberV4,
    updateQualifiedConnectedAccountGroupRuntimeStateV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import type { TeamCredentialQuotaReader } from '@/providers/broker/teamCredentialQuotaClient';
import { buildConnectedServiceAuthGroupRuntimeStateFromMeters } from '../accountGroups/quotas/projection';
import { projectConnectedServiceAuthGroupQuotaSnapshot } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import type { ConnectedServiceAuthGroupMemberRuntimeState } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import {
    ConnectedServiceAuthGroupSwitchCoordinator,
    InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
    type ConnectedServiceAuthGroupAccountScope,
    type ConnectedServiceAuthGroupGenerationApplyInput,
    type ConnectedServiceAuthGroupGenerationApplyResult,
    type ConnectedServiceAuthGroupSwitchEvent,
} from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import {
    buildQualifiedConnectedAccountAuthGroupSwitchState,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import {
    buildConnectedServiceAuthGroupObservedFailureMemberState,
} from '../accountGroups/runtimeState/buildConnectedServiceAuthGroupObservedFailureMemberState';
import {
    updateConnectedServiceAuthGroupRuntimeStateWithRetry,
} from '../accountGroups/runtimeState/updateConnectedServiceAuthGroupRuntimeStateWithRetry';
import type { ConnectedServiceAuthGroupCandidatePreparationResult } from '../refresh/ConnectedServiceRefreshCoordinator';
import {
    buildConnectedServiceAuthGroupSwitchStateFromAccountUsage,
    buildQualifiedConnectedAccountAuthGroupAccountUsageView,
    type AccountUsageStoreForAuthGroupSwitchState,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import { ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING, CONFIRMED_ACCOUNT_USAGE_REFUSAL, clearAccountUsageRefusal, reconcileMemberRuntimeStateWithFreshQuotaEvidence } from '../accountGroups/state/memberRuntimeState';
import type { ConnectedServiceAuthGroupQuotaProbeResult } from '../accountGroups/quotas/preTurnQuotaProbe';
import type { ConnectedServiceQuotaRecoveryCreditConsumeResult } from '../quotas/ConnectedServiceQuotasCoordinator';

type QualifiedConnectedAccountAuthGroupApi = Readonly<{
    readGroup: typeof readQualifiedConnectedAccountGroupV4;
    listAccounts: (params: Parameters<typeof listQualifiedConnectedAccountsV4>[0]) => ReturnType<typeof listQualifiedConnectedAccountsV4>;
    setActiveAccount:
        typeof setQualifiedConnectedAccountGroupActiveAccountV4;
    updateRuntimeState:
        typeof updateQualifiedConnectedAccountGroupRuntimeStateV4;
    updateMember?: typeof updateQualifiedConnectedAccountGroupMemberV4;
}>;

type QualifiedPoolAccountUsageRefusal = Readonly<{
    token: string;
    service: QualifiedConnectedAccountServiceRef;
    groupId: string;
    profileId: string;
    groupGeneration: number;
    observedAtMs: number;
    assertCurrent: () => Promise<void>;
    api?: Pick<QualifiedConnectedAccountAuthGroupApi, 'readGroup' | 'updateRuntimeState'>;
    onCleared?: () => void | Promise<void>;
}>;

/** A provider answer attributed to this exact pool identity can also resume other Sessions. */
export const recordQualifiedPoolAccountUsageSuccess = clearQualifiedPoolAccountUsageRefusal;

export async function clearQualifiedPoolAccountUsageRefusal(input: QualifiedPoolAccountUsageRefusal): Promise<void> {
    const api = input.api ?? defaultQualifiedConnectedAccountAuthGroupApi;
    const ref = { service: input.service, groupId: input.groupId };
    let cleared = false;
    await updateConnectedServiceAuthGroupRuntimeStateWithRetry({
        serviceId: input.service, groupId: input.groupId, expectedGeneration: input.groupGeneration,
        loadGroup: async () => {
            await input.assertCurrent();
            const group = await api.readGroup({ token: input.token, group: ref, shareInFlight: true });
            if (group) assertExactGroup(group, input.service, input.groupId);
            return group;
        },
        buildPatch: (group: QualifiedConnectedAccountGroupV4) => {
            if (group.activeConnectedAccountId !== input.profileId) return null;
            const member = group.members.find(candidate => isOwnedQualifiedConnectedAccountGroupMemberV4(candidate)
                && candidate.connectedAccountId === input.profileId);
            if (!member) return null;
            const state = clearAccountUsageRefusal(member.state, input.observedAtMs);
            return state === member.state ? null : { expectedIncarnation: group.incarnation,
                runtimeState: { memberStates: [{ connectedAccountId: input.profileId, state }] } };
        },
        update: async patch => {
            await input.assertCurrent();
            const updated = await api.updateRuntimeState({
                token: input.token,
                patch: {
                    service: input.service, groupId: input.groupId, expectedGeneration: patch.expectedGeneration,
                    expectedIncarnation: patch.expectedIncarnation, expectedRuntimeStateRevision: patch.expectedRuntimeStateRevision,
                    runtimeState: patch.runtimeState,
                },
            });
            cleared = true;
            return updated;
        },
    });
    if (cleared) await input.onCleared?.();
}

const defaultQualifiedConnectedAccountAuthGroupApi:
    QualifiedConnectedAccountAuthGroupApi = {
        readGroup: readQualifiedConnectedAccountGroupV4,
        listAccounts: listQualifiedConnectedAccountsV4,
        setActiveAccount:
            setQualifiedConnectedAccountGroupActiveAccountV4,
        updateRuntimeState:
            updateQualifiedConnectedAccountGroupRuntimeStateV4,
        updateMember: updateQualifiedConnectedAccountGroupMemberV4,
    };

function sameQualifiedService(
    left: QualifiedConnectedAccountServiceRef,
    right: QualifiedConnectedAccountServiceRef,
): boolean {
    return left.pluginId === right.pluginId
        && left.localId === right.localId;
}

function assertExactGroup(
    group: QualifiedConnectedAccountGroupV4,
    service: QualifiedConnectedAccountServiceRef,
    groupId: string,
): void {
    if (
        !sameQualifiedService(group.ref.service, service)
        || group.ref.groupId !== groupId
    ) {
        throw new Error(
            'qualified_connected_account_group_identity_mismatch',
        );
    }
}

function assertExactAccountList(
    service: QualifiedConnectedAccountServiceRef,
    response: Readonly<{
        service: QualifiedConnectedAccountServiceRef;
        accounts: readonly QualifiedConnectedAccountProfileV4[];
    }>,
): void {
    if (!sameQualifiedService(response.service, service)) {
        throw new Error(
            'qualified_connected_account_list_service_mismatch',
        );
    }
    if (
        response.accounts.some(
            (profile) => !sameQualifiedService(
                profile.ref.service,
                service,
            ),
        )
    ) {
        throw new Error(
            'qualified_connected_account_list_service_mismatch',
        );
    }
}

function resolveQualifiedGroupGenerationConflict(
    error: unknown,
): number | null {
    if (
        !(error instanceof QualifiedConnectedAccountGroupConflictError)
        || error.code !== 'connect_group_generation_conflict'
    ) {
        return null;
    }
    return error.generation;
}

export function createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator(
    params: Readonly<{
        token: string;
        accountScope?: ConnectedServiceAuthGroupAccountScope;
        isCurrent?: (signal?: AbortSignal) => Promise<boolean>;
        nowMs: () => number;
        resolveRequiredModelIds?: (input: Readonly<{ serviceId: QualifiedConnectedAccountServiceRef; groupId: string }>) => ReadonlyArray<string>;
        accountUsageStore?: AccountUsageStoreForAuthGroupSwitchState;
        readTeamCredentialQuota?: TeamCredentialQuotaReader;
        hydrateQuotaSnapshotsForGroup?: (input: Readonly<{
            signal?: AbortSignal;
            group: QualifiedConnectedAccountGroupV4;
            profiles: readonly QualifiedConnectedAccountProfileV4[];
        }>) => Promise<ReadonlyMap<string, ProviderAccountUsageSnapshotV1> | void>;
        probeQuotaSnapshotsForGroup?: (input: Readonly<{
            signal?: AbortSignal;
            serviceId: QualifiedConnectedAccountServiceRef; groupId: string; profileIds: ReadonlyArray<string>; reason: string;
            verifyCredentialRevision?: string;
            proveActiveUsageRefusal?: true;
        }>, allowUnprovenUsageLimitRetry?: boolean) => Promise<ConnectedServiceAuthGroupQuotaProbeResult | void>;
        consumeAvailableRecoveryCreditForProfile?: (input: Readonly<{
            serviceId: QualifiedConnectedAccountServiceRef; groupId: string; profileId: string;
            automaticResetContext: Readonly<{ groupId: string; sessionId?: string }>;
        }>) => Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult>;
        api?: QualifiedConnectedAccountAuthGroupApi;
        leases?: InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<
            QualifiedConnectedAccountServiceRef
        >;
        applyGeneration: (
            input: ConnectedServiceAuthGroupGenerationApplyInput<
                QualifiedConnectedAccountServiceRef
            >,
        ) => Promise<ConnectedServiceAuthGroupGenerationApplyResult>;
        resolvePredictiveSoftSwitchMode?: (
            input: ConnectedServiceAuthGroupGenerationApplyInput<QualifiedConnectedAccountServiceRef>,
        ) => Promise<PredictiveSoftSwitchCapability>;
        prepareCandidateForSwitch?: (input: Readonly<{
            signal?: AbortSignal;
            serviceId: QualifiedConnectedAccountServiceRef;
            groupId: string;
            profileId: string;
            reason: string;
        }>) => Promise<ConnectedServiceAuthGroupCandidatePreparationResult>;
        emitEvent?: (
            event: ConnectedServiceAuthGroupSwitchEvent<
                QualifiedConnectedAccountServiceRef
            >,
        ) => void;
    }>,
): ConnectedServiceAuthGroupSwitchCoordinator<
    QualifiedConnectedAccountServiceRef
> {
    const api =
        params.api ?? defaultQualifiedConnectedAccountAuthGroupApi;
    const assertCurrent = async (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (params.isCurrent && !await params.isCurrent(signal)) throw new Error('requester_session_not_current');
        signal?.throwIfAborted();
    };
    const buildState = (
        input: Parameters<typeof buildQualifiedConnectedAccountAuthGroupSwitchState>[0],
        localSnapshots?: ReadonlyMap<string, ProviderAccountUsageSnapshotV1>,
    ) => {
        const state = { ...buildQualifiedConnectedAccountAuthGroupSwitchState(input),
            requiredModelIds: params.resolveRequiredModelIds?.({ serviceId: input.group.ref.service, groupId: input.group.ref.groupId }),
        };
        const { accountUsageStore } = params;
        const usage = accountUsageStore ? buildConnectedServiceAuthGroupSwitchStateFromAccountUsage({
            group: buildQualifiedConnectedAccountAuthGroupAccountUsageView(input.group),
            accountUsageStore: {
                resolveBySource: source => localSnapshots?.get(source.profileId) ?? accountUsageStore.resolveBySource(source),
            },
        }) : null;
        if (!usage) return state;
        return { ...state, memberStatesByProfileId: new Map([...state.memberStatesByProfileId].map(([profileId, member]) => [
            profileId, { ...usage.state.memberStatesByProfileId.get(profileId), ...member },
        ])) };
    };

    const readBorrowedQuota = async (
        group: QualifiedConnectedAccountGroupV4,
        input: Readonly<{ signal?: AbortSignal; plainBorrowedQuotaOnly?: true }>,
    ) => {
        const quota = new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>();
        const read = params.readTeamCredentialQuota;
        if (!read) return quota;
        const resourceIds = new Set(group.members.flatMap(member =>
            member.enabled && !isOwnedQualifiedConnectedAccountGroupMemberV4(member) ? [member.teamCredential.resourceId] : []));
        await Promise.all([...resourceIds].map(async resourceId => {
            const result = await read({ resourceId, signal: input.signal, includeFreshness: true,
                ...(input.plainBorrowedQuotaOnly ? { plainQuotaOnly: true } : {}),
            });
            if (!result.ok) return;
            const runtimeState = result.freshness ? buildConnectedServiceAuthGroupRuntimeStateFromMeters({
                ...result.freshness,
                meters: result.windows.map(projectBorrowedPoolQuotaMeter),
            }) : {};
            quota.set(resourceId, { ...runtimeState, borrowedQuota: {
                windows: result.windows, ...(result.freshness ? { freshness: result.freshness } : {}),
            } });
        }));
        return quota;
    };

    const loadState = async (input: Readonly<{
        signal?: AbortSignal;
        serviceId: QualifiedConnectedAccountServiceRef;
        groupId: string;
        observationOnly?: boolean;
        plainBorrowedQuotaOnly?: true;
    }>) => {
        const service =
            QualifiedConnectedAccountServiceRefSchema.parse(
                input.serviceId,
            );
        await assertCurrent(input.signal);
        const group = await api.readGroup({
            signal: input.signal,
            token: params.token,
            group: { service, groupId: input.groupId },
        });
        if (!group) {
            throw new Error(
                'qualified_connected_account_group_not_found',
            );
        }
        assertExactGroup(group, service, input.groupId);
        await assertCurrent(input.signal);
        const ownedMembers = group.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4);
        const includeBorrowedForSelectionRead = input.observationOnly === true;
        let profiles: readonly QualifiedConnectedAccountProfileV4[] = [];
        if (ownedMembers.length > 0) {
            const listed = await api.listAccounts({
                signal: input.signal, token: params.token, service, requestPurpose: 'connected-accounts:auth-group',
            });
            assertExactAccountList(service, listed);
            await assertCurrent(input.signal);
            const accountIds = new Set(listed.accounts.map(profile => profile.ref.accountId));
            if (ownedMembers.some(member => !accountIds.has(member.connectedAccountId))) {
                throw new Error('qualified_connected_account_group_member_missing');
            }
            profiles = listed.accounts;
        }
        const [borrowedQuotaByResourceId, localSnapshots] = await Promise.all([
            includeBorrowedForSelectionRead ? readBorrowedQuota(group, input) : undefined,
            profiles.length > 0 ? params.hydrateQuotaSnapshotsForGroup?.({ signal: input.signal, group, profiles }) : undefined,
        ]);
        return buildState({
            group, profiles, includeBorrowedForSelectionRead, borrowedQuotaByResourceId,
        }, localSnapshots ?? undefined);
    };

    return new ConnectedServiceAuthGroupSwitchCoordinator({
        accountScope: params.accountScope,
        leases: params.leases
            ?? new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<
                QualifiedConnectedAccountServiceRef
            >(),
        nowMs: params.nowMs,
        loadState,
        probeQuotaSnapshotsForGroup: params.probeQuotaSnapshotsForGroup,
        consumeAvailableRecoveryCreditForProfile: params.consumeAvailableRecoveryCreditForProfile,
        commitSwitch: async (input) => {
            const service =
                QualifiedConnectedAccountServiceRefSchema.parse(
                    input.serviceId,
                );
            const expectedSource = input.fromProfileId && input.expectedCredentialRevision != null
                && input.expectedConfigurationRevision !== undefined ? {
                    connectedAccountId: input.fromProfileId,
                    credentialRevision: input.expectedCredentialRevision,
                    configurationRevision: input.expectedConfigurationRevision,
                } : null;
            if (
                !input.fromProfileId
                || !input.expectedIncarnation
                || input.expectedRuntimeStateRevision === undefined
                || (!input.fromBorrowedProfile && !expectedSource)
            ) {
                throw new Error(
                    'qualified_connected_account_switch_basis_unavailable',
                );
            }
            await assertCurrent(input.signal);
            // Mutation admission ends cancellation; committed group/application custody settles below.
            let group = await api.setActiveAccount({
                token: params.token,
                mutation: {
                    group: {
                        service,
                        groupId: input.groupId,
                    },
                    connectedAccountId: input.toProfileId,
                    expectedGeneration: input.expectedGeneration,
                    expectedIncarnation: input.expectedIncarnation,
                    expectedRuntimeStateRevision:
                        input.expectedRuntimeStateRevision,
                    ...(!input.fromBorrowedProfile && expectedSource ? { expectedSource } : {}),
                    overrideRuntimeCooldown: true,
                    switchReason: input.reason,
                },
            });
            assertExactGroup(group, service, input.groupId);
            // Persist the exclusion first; only disable after the daemon selected a usable replacement.
            // The server's priority fallback remains available for manual/older-client disables.
            if (api.updateMember) {
                for (const member of group.members) {
                    if (!member.enabled || !isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                        || member.connectedAccountId === group.activeConnectedAccountId
                        || member.state.autoDisabledReason !== 'model_not_entitled') continue;
                    await assertCurrent();
                    group = await api.updateMember({ token: params.token, mutation: {
                        group: { service, groupId: input.groupId }, connectedAccountId: member.connectedAccountId,
                        expectedGeneration: group.generation, expectedIncarnation: group.incarnation,
                        expectedRuntimeStateRevision: group.runtimeStateRevision, enabled: false, state: member.state,
                    } });
                    assertExactGroup(group, service, input.groupId);
                }
            }
            await assertCurrent();
            const listed = await api.listAccounts({
                token: params.token,
                service,
                requestPurpose: 'connected-accounts:auth-group',
            });
            assertExactAccountList(service, listed);
            await assertCurrent();
            return buildState({
                group,
                profiles: listed.accounts,
            });
        },
        ...(params.prepareCandidateForSwitch
            ? {
                prepareCandidateForSwitch:
                    params.prepareCandidateForSwitch,
            }
            : {}),
        recordObservedFailureState: async (input) => {
            // Unknown provider-started member attribution must never stamp the current Account.
            if (input.observedProfileId === null) return;
            const service =
                QualifiedConnectedAccountServiceRefSchema.parse(
                    input.serviceId,
                );
            const observedAccountId =
                input.observedProfileId?.trim()
                || input.loaded.activeProfileId;
            if (!observedAccountId || (input.loaded.activeBorrowedProfile && observedAccountId === input.loaded.activeProfileId)) return;
            if (input.expectedFailureSource?.memberOnly && input.reason === 'auth_expired') {
                const expected = input.expectedFailureSource;
                const listed = await api.listAccounts({
                    token: params.token, service, requestPurpose: 'connected-accounts:auth-group',
                });
                assertExactAccountList(service, listed);
                await assertCurrent();
                if (expected.profileId !== observedAccountId || !listed.accounts.some(account =>
                    account.ref.accountId === observedAccountId && account.credentialRevision === expected.credentialRevision)) return;
            }
            const observedAtMs = input.replayedFailureObservedAtMs ?? params.nowMs();
            await updateConnectedServiceAuthGroupRuntimeStateWithRetry<
                QualifiedConnectedAccountServiceRef,
                QualifiedConnectedAccountGroupV4,
                Readonly<{
                    expectedIncarnation: string;
                    observedMemberIsInactive: boolean;
                    runtimeState: Readonly<{
                        memberStates: ReadonlyArray<Readonly<{
                            connectedAccountId: string;
                            state:
                                QualifiedConnectedAccountGroupV4[
                                    'members'
                                ][number]['state'];
                        }>>;
                    }>;
                }>
            >({
                serviceId: service,
                groupId: input.groupId,
                expectedGeneration: input.loaded.generation,
                loadGroup: async () => {
                    await assertCurrent();
                    const group = await api.readGroup({
                        token: params.token,
                        group: {
                            service,
                            groupId: input.groupId,
                        },
                    });
                    await assertCurrent();
                    if (group) {
                        assertExactGroup(
                            group,
                            service,
                            input.groupId,
                        );
                    }
                    return group;
                },
                buildPatch: (group) => {
                    if (input.confirmedActiveUsageRefusal && (group.activeConnectedAccountId !== observedAccountId
                        || group.incarnation !== input.loaded.incarnation)) return null;
                    const member = group.members.find(
                        (candidate) => isOwnedQualifiedConnectedAccountGroupMemberV4(candidate)
                            && candidate.connectedAccountId === observedAccountId,
                    );
                    if (!member) return null;
                    const refuted = input.refutedUsageLimit;
                    const reconciled = refuted ? reconcileMemberRuntimeStateWithFreshQuotaEvidence({
                        state: member.state, quotaSnapshot: refuted.quotaSnapshot, policy: group.policy, nowMs: params.nowMs(),
                        refutedUsageLimit: refuted,
                    }) : null;
                    const previousQuota = input.confirmedActiveUsageRefusal
                        ? projectConnectedServiceAuthGroupQuotaSnapshot(input.loaded.memberStatesByProfileId.get(observedAccountId)?.quotaSnapshot ?? null, group.policy)
                        : null;
                    const previous = input.confirmedActiveUsageRefusal && reconcileMemberRuntimeStateWithFreshQuotaEvidence({
                        state: member.state, quotaSnapshot: previousQuota, policy: group.policy, nowMs: observedAtMs,
                    });
                    const previousWindowEnd = (previous || null)?.providerResetsAtMs ?? member.state.providerResetsAtMs;
                    const hadUsageRefusal = member.state.lastFailureCode === CONFIRMED_ACCOUNT_USAGE_REFUSAL
                        || member.state.lastFailureCode === ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING;
                    const previousLimitId = member.state.lastFailureProviderLimitId?.trim();
                    const currentLimitId = input.providerLimitId?.trim();
                    const sameRefusal = hadUsageRefusal
                        && (previousWindowEnd == null || previousWindowEnd > observedAtMs)
                        && (input.resetsAtMs == null || previousWindowEnd == null || previousWindowEnd === input.resetsAtMs)
                        && (!previousLimitId || !currentLimitId || previousLimitId === currentLimitId);
                    const qualifiedRetry = sameRefusal && previous
                        && previous.lastFailureCode === ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING
                        && (previous.lastObservedAtMs ?? observedAtMs) < observedAtMs;
                    if (refuted && (!reconciled || reconciled === member.state
                        || group.activeConnectedAccountId !== observedAccountId
                        || group.incarnation !== input.loaded.incarnation
                        || group.generation !== input.loaded.generation)) return null;
                    return {
                        expectedIncarnation: group.incarnation,
                        observedMemberIsInactive: group.activeConnectedAccountId !== observedAccountId,
                        runtimeState: {
                            memberStates: [{
                                connectedAccountId:
                                    observedAccountId,
                                state:
                                    reconciled ?? buildConnectedServiceAuthGroupObservedFailureMemberState({
                                        existing: member.state,
                                        confirmedActiveUsageRefusal: input.confirmedActiveUsageRefusal,
                                        retriedAfterReading: Boolean(qualifiedRetry),
                                        continuesUsageRefusal: sameRefusal,
                                        refusalWindowEndMs: sameRefusal ? previousWindowEnd : null,
                                        reason: input.reason,
                                        limitCategory:
                                            input.limitCategory,
                                        quotaScope: input.quotaScope,
                                        providerLimitId:
                                            input.providerLimitId,
                                        retryAtMs: input.retryAtMs,
                                        retryAfterMs: input.retryAfterMs,
                                        resetsAtMs: input.resetsAtMs,
                                        cooldownMs:
                                            input.loaded.policy
                                                .cooldownMs,
                                        autoDisablePlanInvalidAccounts:
                                            input.loaded.policy
                                                .autoDisablePlanInvalidAccounts,
                                        planType:
                                            input.planType,
                                        observedAtMs,
                                    }),
                            }],
                        },
                    };
                },
                update: async ({
                    serviceId,
                    groupId,
                    expectedGeneration,
                    expectedIncarnation,
                    expectedRuntimeStateRevision,
                    observedMemberIsInactive,
                    runtimeState,
                }) => {
                    await assertCurrent();
                    const observedState = runtimeState.memberStates.find(member => member.connectedAccountId === observedAccountId)?.state;
                    // The CAS basis proves disabling an already inactive member cannot select a replacement.
                    if (observedMemberIsInactive && observedState?.autoDisabledReason === 'model_not_entitled' && api.updateMember) {
                        return await api.updateMember({ token: params.token, mutation: {
                            group: { service: serviceId, groupId }, connectedAccountId: observedAccountId,
                            expectedGeneration, expectedIncarnation, expectedRuntimeStateRevision,
                            enabled: false, state: observedState,
                        } });
                    }
                    return await api.updateRuntimeState({
                        token: params.token,
                        patch: {
                            service: serviceId,
                            groupId,
                            expectedGeneration,
                            expectedIncarnation,
                            expectedRuntimeStateRevision,
                            runtimeState,
                        },
                    });
                },
            });
        },
        applyGeneration: async (input) => { await assertCurrent(); return await params.applyGeneration(input); },
        ...(params.resolvePredictiveSoftSwitchMode
            ? { resolvePredictiveSoftSwitchMode: params.resolvePredictiveSoftSwitchMode }
            : {}),
        resolveGenerationConflict:
            resolveQualifiedGroupGenerationConflict,
        ...(params.emitEvent
            ? { emitEvent: params.emitEvent }
            : {}),
    });
}
