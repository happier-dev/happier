import * as React from 'react';

import {
    resolveAgentIdFromSessionMetadata,
} from '@happier-dev/agents';
import {
    type AccountProfile} from '@happier-dev/protocol/account/profile';
import {
    type ConnectedServiceBindingSelectionV2,
    type ConnectedServiceId,
    readBuiltInLegacyConnectedServiceIdForQualifiedService,
} from '@happier-dev/protocol/connect/connected-service-bindings';

import {
    readSessionConnectedServiceBindings,
} from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useActiveServerAccountScope, useActiveMachineFacts } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/ops/sessionMachineTarget';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type AccountProfileConnectedService = AccountProfile['connectedServicesV2'][number];

const EMPTY_CONNECTED_SERVICES_V2: ReadonlyArray<AccountProfileConnectedService> = Object.freeze([]);
const RECOVERY_TARGET_STORAGE_SCOPE = {
    isDataReady: true,
    sessions: true,
    profile: ['connectedServicesV2'] as const,
} as const;

function buildRecordById<T extends Readonly<{ id: string }>>(items: ReadonlyArray<T>): Record<string, T> {
    const record: Record<string, T> = {};
    for (const item of items) {
        record[item.id] = item;
    }
    return record;
}

function buildActiveProfileGroupMatcher(params: Readonly<{
    services: ReadonlyArray<AccountProfileConnectedService>;
    legacyServiceId: ConnectedServiceId | null;
    profileId: string;
}>): (binding: ConnectedServiceBindingSelectionV2 | undefined) => boolean {
    const { services, legacyServiceId, profileId } = params;
    let activeGroupIds: Set<string> | null | undefined;
    return (binding) => {
        if (!binding || binding.source !== 'connected') return false;
        if (binding.selection !== 'group') return binding.profileId === profileId;
        if (binding.profileId === profileId) return true;

        // The V2 account lookup still speaks scalar service ids; the conversion
        // stays local and typed after the canonical qualified binding resolution.
        if (!legacyServiceId) return false;
        if (activeGroupIds === undefined) {
            const service = services.find((candidate) => candidate.serviceId === legacyServiceId) ?? null;
            if (!service || service.groups.length === 0) {
                activeGroupIds = null;
            } else {
                const matched = new Set<string>();
                for (const group of service.groups) {
                    if (group.activeProfileId === profileId) matched.add(group.groupId);
                }
                activeGroupIds = matched.size > 0 ? matched : null;
            }
        }
        return activeGroupIds !== null && activeGroupIds.has(binding.groupId);
    };
}

/**
 * Typed reason a live hot-apply machine target could not be resolved, so callers
 * can explain WHY instead of collapsing every miss to a generic "request failed":
 * - `no_bound_session`: no active session is currently bound to this profile/pool,
 *   so there is nothing to hot-apply to right now (it applies on next resume).
 * - `machine_offline`: an active session IS bound, but its controlling machine is
 *   offline/unreachable, so the change cannot reach a running session.
 */
export type ConnectedServiceBindingMachineTargetReason = 'no_bound_session' | 'machine_offline';

export type ConnectedServiceBindingMachineTargetStatus =
    | Readonly<{ machineId: string; reason?: undefined }>
    | Readonly<{ machineId: null; reason: ConnectedServiceBindingMachineTargetReason }>;

function resolveConnectedServiceMachineTargetStatusForBinding(params: Readonly<{
    accountScope: ServerAccountScope | null;
    /** Canonical qualified Connected Account service key of the session bindings. */
    serviceKey: string;
    sessions: ReadonlyArray<Session> | Readonly<Record<string, Session>> | null;
    machineById: Readonly<Record<string, Machine>>;
    matches: (binding: ConnectedServiceBindingSelectionV2 | undefined) => boolean;
}>): ConnectedServiceBindingMachineTargetStatus {
    if (!params.sessions) {
        return { machineId: null, reason: 'no_bound_session' };
    }

    const isArray = Array.isArray(params.sessions);
    if (isArray && params.sessions.length === 0) {
        return { machineId: null, reason: 'no_bound_session' };
    }

    const recordState = isArray
        ? null
        : {
            sessions: params.sessions as Readonly<Record<string, Session>>,
            machines: params.machineById,
        };

    let hadMatchingBinding = false;
    const inspectSession = (session: Session | undefined): string | null => {
        if (!session || !session.active) return null;

        const metadata = readSessionOwnerMetadataView(session);
        const agentId = resolveAgentIdFromSessionMetadata(metadata);
        if (!agentId) return null;

        const bindings = readSessionConnectedServiceBindings({
            metadata,
            agentId,
        });
        if (!params.matches(bindings?.bindingsByServiceId[params.serviceKey])) return null;
        hadMatchingBinding = true;

        const target = resolveMachineControlTargetForSessionFromState(
            recordState ?? { sessions: { [session.id]: session }, machines: params.machineById },
            session.id,
        );
        const machineId = target?.machineId ?? null;
        if (!machineId) return null;

        const machine = params.machineById[machineId];
        return machine && isMachineSelectableForFleet(params.accountScope, machine) ? machine.id : null;
    };

    if (isArray) {
        for (const session of params.sessions as ReadonlyArray<Session>) {
            const matchedMachineId = inspectSession(session);
            if (matchedMachineId) return { machineId: matchedMachineId };
        }
    } else {
        const sessionsById = params.sessions as Readonly<Record<string, Session>>;
        for (const sessionId in sessionsById) {
            if (!Object.prototype.hasOwnProperty.call(sessionsById, sessionId)) continue;
            const matchedMachineId = inspectSession(sessionsById[sessionId]);
            if (matchedMachineId) return { machineId: matchedMachineId };
        }
    }

    return { machineId: null, reason: hadMatchingBinding ? 'machine_offline' : 'no_bound_session' };
}

function resolveConnectedServiceRecoveryCreditMachineTargetInternal(params: Readonly<{
    accountScope: ServerAccountScope | null;
    serviceId: string;
    profileId: string;
    sessions: ReadonlyArray<Session> | Readonly<Record<string, Session>> | null;
    machineById: Readonly<Record<string, Machine>>;
    connectedServicesV2: ReadonlyArray<AccountProfileConnectedService>;
}>): string | null {
    const serviceKey = resolveQualifiedConnectedAccountServiceKey(params.serviceId);
    const service = serviceKey && parseQualifiedPluginContributionKey(serviceKey);
    if (!serviceKey || !service) return null;
    const legacyServiceId = readBuiltInLegacyConnectedServiceIdForQualifiedService(service);
    return resolveConnectedServiceMachineTargetStatusForBinding({
        accountScope: params.accountScope,
        serviceKey,
        sessions: params.sessions,
        machineById: params.machineById,
        matches: buildActiveProfileGroupMatcher({
            services: params.connectedServicesV2,
            legacyServiceId,
            profileId: params.profileId,
        }),
    }).machineId;
}

export function resolveConnectedServiceRecoveryCreditMachineTarget(params: Readonly<{
    accountScope: ServerAccountScope | null;
    serviceId: string;
    profileId: string;
    sessions: ReadonlyArray<Session> | null;
    machines: ReadonlyArray<Machine>;
    connectedServicesV2: ReadonlyArray<AccountProfileConnectedService>;
}>): string | null {
    return resolveConnectedServiceRecoveryCreditMachineTargetInternal({
        accountScope: params.accountScope,
        serviceId: params.serviceId,
        profileId: params.profileId,
        sessions: params.sessions,
        machineById: buildRecordById(params.machines),
        connectedServicesV2: params.connectedServicesV2,
    });
}

export function useConnectedServiceRecoveryCreditMachineTarget(params: Readonly<{
    serviceId: string;
    profileId: string;
}>): string | null {
    const machines = useActiveMachineFacts();
    const activeServer = useActiveServerSnapshot();
    const activeScope = useActiveServerAccountScope();
    const accountScope = selectActiveServerAccountScopeForServer(activeScope, activeServer.serverId);
    const reachabilityRevision = useMachineReachabilityRevision(accountScope != null, accountScope ?? undefined);
    const machineById = React.useMemo(() => buildRecordById(machines), [machines]);

    // Subscribe directly to the resolved primitive machineId so unrelated session
    // churn never allocates a sessions array/record copy or re-renders this caller.
    const selectMachineId = React.useCallback((state: StorageState): string | null => {
        void reachabilityRevision;
        if (!state.isDataReady) return null;
        return resolveConnectedServiceRecoveryCreditMachineTargetInternal({
            accountScope,
            serviceId: params.serviceId,
            profileId: params.profileId,
            sessions: state.sessions,
            machineById,
            connectedServicesV2: state.profile.connectedServicesV2 ?? EMPTY_CONNECTED_SERVICES_V2,
        });
    }, [accountScope, machineById, params.profileId, params.serviceId, reachabilityRevision]);

    return useStorage(selectMachineId, RECOVERY_TARGET_STORAGE_SCOPE);
}
