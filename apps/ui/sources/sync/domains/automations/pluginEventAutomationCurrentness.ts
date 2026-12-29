import type { DaemonContributionRegistryProjectionAutomationEligibleEventV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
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
type PluginJsonSchemaV2 = EligibleEvent['setupAction']['inputSchema'];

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

// Strip presentation at schema nodes only. Property names and literal values can contain these same keys.
function schemaContract(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
    const { title: _title, description: _description, ...contract } = schema;
    if (contract.required) contract.required = [...new Set(contract.required)].sort();
    if (contract.enum) contract.enum = [...new Set(contract.enum.map(createCanonicalJsonSigningInput))].sort();
    for (const key of ['properties', 'definitions', '$defs'] as const) {
        const children = contract[key];
        if (children) {
            contract[key] = Object.fromEntries(
                Object.entries(children).map(([name, child]) => [name, schemaContract(child)]),
            );
        }
    }
    for (const key of ['propertyNames', 'not', 'additionalProperties', 'additionalItems'] as const) {
        const child = contract[key];
        if (typeof child === 'object') contract[key] = schemaContract(child);
    }
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
        const children = contract[key];
        if (children) contract[key] = children.map(schemaContract);
    }
    if (contract.items) {
        contract.items = Array.isArray(contract.items) ? contract.items.map(schemaContract) : schemaContract(contract.items);
    }
    return contract;
}

function areSchemaContractsEqual(left?: PluginJsonSchemaV2, right?: PluginJsonSchemaV2): boolean {
    return left === right || (left !== undefined && right !== undefined
        && sameStrictJsonValue(schemaContract(left), schemaContract(right)));
}

/** A form can follow a replacement occurrence while the Event and setup contracts still fit. */
export function arePluginEventAutomationSelectionsCompatible(current: EligibleEvent, retained: EligibleEvent): boolean {
    return arePluginEventAutomationSourceSelectionsCompatible(current, retained)
        && current.event.automation.source.strangersCanWrite === retained.event.automation.source.strangersCanWrite
        && areSchemaContractsEqual(current.event.payloadSchema, retained.event.payloadSchema)
        && areSchemaContractsEqual(current.setupAction.inputSchema, retained.setupAction.inputSchema);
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
