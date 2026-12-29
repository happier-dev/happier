import type { DaemonContributionRegistryProjectionAutomationEligibleEventV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    arePluginMachineExecutionOriginsEqual,
    type PluginMachineExecutionOriginV1,
} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

export type PluginContributionIdentity = Readonly<{ pluginId: string; localId: string }>;
export type FreshPluginMachineExecutionOriginComparable = Readonly<{
    origin: PluginMachineExecutionOriginV1;
    selectionRevision?: number;
    machineTarget: Readonly<{
        serverId: string | null;
        target: Readonly<{ serverIdentityId: string; machineId: string }>;
    }>;
}>;

export function arePluginContributionIdentitiesEqual(
    left: PluginContributionIdentity,
    right: PluginContributionIdentity,
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

type EligibleEvent = DaemonContributionRegistryProjectionAutomationEligibleEventV1;

export function resolveUniquePluginEventAutomationEligibleEvent(
    events: readonly EligibleEvent[] | undefined,
    eventRef: PluginContributionIdentity,
): EligibleEvent | null {
    if (!events) return null;
    let match: EligibleEvent | null = null;
    for (const candidate of events) {
        if (!arePluginContributionIdentitiesEqual(candidate.event.identity, eventRef)) continue;
        if (match) return null;
        match = candidate;
    }
    return match;
}

export function matchesPluginEventAutomationSourceContract(
    event: EligibleEvent,
    sourceContractVersion: number,
): boolean {
    const source = event.event.automation.source;
    return source.sourceContractVersion === sourceContractVersion
        && source.setupActionRef !== undefined
        && arePluginContributionIdentitiesEqual(event.setupAction.identity, source.setupActionRef);
}

/** A form can follow a replacement occurrence while its Event and filter contract stay compatible. */
export function arePluginEventAutomationSelectionsCompatible(current: EligibleEvent, retained: EligibleEvent): boolean {
    return arePluginEventAutomationSourceSelectionsCompatible(current, retained)
        && sameStrictJsonValue(current.event.payloadSchema ?? null, retained.event.payloadSchema ?? null);
}

export function arePluginEventAutomationSourceSelectionsCompatible(current: EligibleEvent, retained: EligibleEvent): boolean {
    return arePluginContributionIdentitiesEqual(current.event.identity, retained.event.identity)
        && arePluginContributionIdentitiesEqual(current.setupAction.identity, retained.setupAction.identity)
        && matchesPluginEventAutomationSourceContract(current, retained.event.automation.source.sourceContractVersion);
}

export function areFreshPluginMachineExecutionOriginsCurrent(
    left: FreshPluginMachineExecutionOriginComparable,
    right: FreshPluginMachineExecutionOriginComparable,
): boolean {
    return arePluginMachineExecutionOriginsEqual(left.origin, right.origin)
        && left.selectionRevision === right.selectionRevision
        && left.machineTarget.serverId === right.machineTarget.serverId
        && left.machineTarget.target.serverIdentityId === right.machineTarget.target.serverIdentityId
        && left.machineTarget.target.machineId === right.machineTarget.target.machineId;
}
