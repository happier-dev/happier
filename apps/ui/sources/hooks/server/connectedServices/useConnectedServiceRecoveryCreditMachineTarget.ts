import * as React from 'react';
import { shallow } from 'zustand/shallow';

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
import { readConnectedBindingAccountId } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useActiveServerAccountScope, useActiveMachineFacts, useMachineListForServer } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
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
const SCOPED_RECOVERY_TARGET_STORAGE_SCOPE = {
    ...RECOVERY_TARGET_STORAGE_SCOPE,
    profileScope: true,
    sessionLocalStateScope: true,
} as const;
const EMPTY_STORAGE_SCOPE = Object.freeze({});

type ConnectedServiceRecoveryCreditMachineTarget = Readonly<{ machineId: string; sessionId: string }>;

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
        const accountId = readConnectedBindingAccountId(binding);
        if (accountId !== null || binding.selection !== 'group') return accountId === profileId;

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

function resolveConnectedServiceRecoveryCreditMachineTargetInternal(params: Readonly<{
    accountScope: ServerAccountScope | null;
    serviceId: string;
    profileId: string;
    sessions: ReadonlyArray<Session> | Readonly<Record<string, Session>> | null;
    selectSession?: (id: string) => Session | null;
    machineById: Readonly<Record<string, Machine>>;
    connectedServicesV2: ReadonlyArray<AccountProfileConnectedService>;
}>): ConnectedServiceRecoveryCreditMachineTarget | null {
    const sessions = params.sessions;
    if (!sessions) return null;
    const serviceKey = resolveQualifiedConnectedAccountServiceKey(params.serviceId);
    const service = serviceKey && parseQualifiedPluginContributionKey(serviceKey);
    if (!serviceKey || !service) return null;
    const matches = buildActiveProfileGroupMatcher({
        services: params.connectedServicesV2,
        legacyServiceId: readBuiltInLegacyConnectedServiceIdForQualifiedService(service),
        profileId: params.profileId,
    });

    const isArray = Array.isArray(sessions);
    const recordState = isArray
        ? null
        : {
            sessions: sessions as Readonly<Record<string, Session>>,
            machines: params.machineById,
        };

    const inspectSession = (session: Session | undefined): ConnectedServiceRecoveryCreditMachineTarget | null => {
        if (!session || !session.active) return null;

        const metadata = readSessionOwnerMetadataView(session);
        const agentId = resolveAgentIdFromSessionMetadata(metadata);
        if (!agentId) return null;

        const bindings = readSessionConnectedServiceBindings({
            metadata,
            agentId,
        });
        if (!matches(bindings?.bindingsByServiceId[serviceKey])) return null;

        const target = resolveMachineControlTargetForSessionFromState(
            recordState ?? { sessions: { [session.id]: session }, machines: params.machineById },
            session.id,
        );
        const machineId = target?.machineId ?? null;
        if (!machineId) return null;

        const machine = params.machineById[machineId];
        return machine && isMachineSelectableForFleet(params.accountScope, machine)
            ? { machineId: machine.id, sessionId: session.id } : null;
    };

    if (isArray) {
        for (const session of sessions as ReadonlyArray<Session>) {
            const target = inspectSession(session);
            if (target) return target;
        }
    } else {
        const sessionsById = sessions as Readonly<Record<string, Session>>;
        for (const sessionId in sessionsById) {
            if (!Object.prototype.hasOwnProperty.call(sessionsById, sessionId)) continue;
            const target = inspectSession(params.selectSession ? params.selectSession(sessionId) ?? undefined : sessionsById[sessionId]);
            if (target) return target;
        }
    }

    return null;
}

export function resolveConnectedServiceRecoveryCreditMachineTarget(params: Readonly<{
    accountScope: ServerAccountScope | null;
    serviceId: string;
    profileId: string;
    sessions: ReadonlyArray<Session> | null;
    machines: ReadonlyArray<Machine>;
    connectedServicesV2: ReadonlyArray<AccountProfileConnectedService>;
}>): ConnectedServiceRecoveryCreditMachineTarget | null {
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
    enabled?: boolean;
    /** A widget's admitted Home and Account. An unavailable binding has no target. */
    accountScope?: ServerAccountScope | null;
}>): ConnectedServiceRecoveryCreditMachineTarget | null {
    const { enabled = true, serviceId, profileId, accountScope: openedScope } = params;
    const activeServerId = useActiveServerSnapshot().serverId;
    const activeScope = useActiveServerAccountScope();
    const scoped = openedScope !== undefined;
    const accountScope = scoped ? openedScope : selectActiveServerAccountScopeForServer(activeScope, activeServerId);
    const background = !!openedScope && !areServerProfileIdentifiersEquivalent(openedScope.serverId, activeServerId);
    const activeMachines = useActiveMachineFacts(enabled && !background && (!scoped || !!accountScope));
    const scopedMachines = useMachineListForServer(openedScope?.serverId ?? '', enabled && background);
    const machines = background ? scopedMachines : activeMachines;
    const reachabilityRevision = useMachineReachabilityRevision(enabled && accountScope != null, accountScope ?? undefined);
    const machineById = React.useMemo(() => buildRecordById(machines ?? []), [machines]);
    const backgroundServices = React.useMemo(() =>
        enabled && background && openedScope ? loadAccountProfile(openedScope).connectedServicesV2 : undefined,
    [background, enabled, openedScope]);

    // Keep the selected pair stable across unrelated Session updates.
    const selectTarget = React.useCallback((state: StorageState): ConnectedServiceRecoveryCreditMachineTarget | null => {
        void reachabilityRevision;
        if (!enabled || (scoped && !accountScope) || (!background && !state.isDataReady)) return null;
        const services = !scoped || areServerAccountScopesEqual(state.profileScope, accountScope)
            ? state.profile.connectedServicesV2 : backgroundServices;
        return resolveConnectedServiceRecoveryCreditMachineTargetInternal({
            accountScope,
            serviceId,
            profileId,
            sessions: state.sessions,
            selectSession: openedScope ? id => selectHomeQualifiedSession(state, id, openedScope.serverId, activeServerId) : undefined,
            machineById,
            connectedServicesV2: services ?? EMPTY_CONNECTED_SERVICES_V2,
        });
    }, [accountScope, activeServerId, background, backgroundServices, enabled, machineById, openedScope, profileId, reachabilityRevision, scoped, serviceId]);

    return useStorage(selectTarget, enabled ? (scoped ? SCOPED_RECOVERY_TARGET_STORAGE_SCOPE : RECOVERY_TARGET_STORAGE_SCOPE) : EMPTY_STORAGE_SCOPE, shallow);
}
