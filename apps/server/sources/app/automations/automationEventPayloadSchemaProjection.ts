import type { AutomationTriggerEventDeclarationsRequest, AutomationTriggerEventDeclarationsResponse } from '@happier-dev/protocol/automations/automationApiV3';
import { readAutomationEligibleEventContributionV1, type AutomationEligibleEventContributionV1 } from '@happier-dev/protocol/plugins/contributions/events';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { currentPluginDeclarationKeyV1, resolveCurrentPluginDeclarationsTx } from '@/app/plugins/availability/currentDeclaration';

export type AutomationEventPayloadSchemaSource = Readonly<{
    triggerId: string;
    accountId: string;
    pluginId: string;
    eventLocalId: string;
    sourceContractVersion?: number;
    machineId: string;
    machineInstallationId?: string;
    materializationId: string;
}>;

/** Saved and intended sources share the current materialization and Event declaration owner. */
export async function loadAutomationEventContributions(sources: readonly AutomationEventPayloadSchemaSource[]): Promise<ReadonlyMap<string, AutomationEligibleEventContributionV1>> {
    if (sources.length === 0) return new Map();
    return inReadSnapshot(async tx => {
        // Deduplicate identical materialization selectors before issuing OR queries
        // so N triggers sharing 1 plugin materialization emit 1 OR predicate, not N.
        const uniqueMaterializationLookups = new Map<string, AutomationEventPayloadSchemaSource>();
        for (const source of sources) {
            const lookupKey = JSON.stringify([
                source.accountId,
                source.pluginId,
                source.machineId,
                source.materializationId,
                source.machineInstallationId ?? null,
            ]);
            if (!uniqueMaterializationLookups.has(lookupKey)) {
                uniqueMaterializationLookups.set(lookupKey, source);
            }
        }
        const materializations = [];
        for (const chunk of portableQueryChunks({
            values: [...uniqueMaterializationLookups.values()],
            bindingsPerValue: 5,
        })) {
            materializations.push(...await tx.pluginMachineMaterialization.findMany({
                where: { OR: chunk.map(source => ({ accountId: source.accountId, pluginId: source.pluginId,
                    machineId: source.machineId, materializationId: source.materializationId,
                    ...(source.machineInstallationId === undefined ? {} : { machine: { installationId: source.machineInstallationId } }) })) },
                select: { accountId: true, pluginId: true, machineId: true, materializationId: true, version: true,
                    machine: { select: { installationId: true } } },
            }));
        }
        const materializationKey = (value: Readonly<{ accountId: string; pluginId: string; machineId: string; materializationId: string }>) =>
            JSON.stringify([value.accountId, value.pluginId, value.machineId, value.materializationId]);
        const byMaterialization = new Map(materializations.map(value => [materializationKey(value), value]));
        const groups = new Map<string, {
            sources: Array<AutomationEventPayloadSchemaSource & { version: string; machineInstallationId: string }>;
            uniqueRefs: Map<string, Readonly<{ pluginId: string; version: string; machineId: string; machineInstallationId: string }>>;
        }>();
        for (const source of sources) {
            const materialization = byMaterialization.get(materializationKey(source));
            if (!materialization || materialization.machine.installationId === null
                || source.machineInstallationId !== undefined && source.machineInstallationId !== materialization.machine.installationId) continue;
            let group = groups.get(source.accountId);
            if (!group) {
                group = { sources: [], uniqueRefs: new Map() };
                groups.set(source.accountId, group);
            }
            const resolved = { ...source, version: materialization.version, machineInstallationId: materialization.machine.installationId };
            group.sources.push(resolved);
            const declKey = currentPluginDeclarationKeyV1(
                resolved.pluginId,
                resolved.version,
                resolved.machineId,
                resolved.machineInstallationId,
            );
            if (!group.uniqueRefs.has(declKey)) {
                group.uniqueRefs.set(declKey, {
                    pluginId: resolved.pluginId,
                    version: resolved.version,
                    machineId: resolved.machineId,
                    machineInstallationId: resolved.machineInstallationId,
                });
            }
        }
        const contributions = new Map<string, AutomationEligibleEventContributionV1>();
        for (const [accountId, group] of groups) {
            const declarations = await resolveCurrentPluginDeclarationsTx({
                tx,
                accountId,
                refs: [...group.uniqueRefs.values()],
            });
            for (const source of group.sources) {
                const declaration = declarations.get(currentPluginDeclarationKeyV1(source.pluginId, source.version,
                    source.machineId, source.machineInstallationId));
                if (!declaration) continue;
                const contribution = readAutomationEligibleEventContributionV1({ events: declaration.manifest.contributes.events,
                    eventLocalId: source.eventLocalId, sourceContractVersion: source.sourceContractVersion });
                if (contribution) contributions.set(source.triggerId, contribution);
            }
        }
        return contributions;
    });
}

/** Account query for pending source locators; authored payload schemas never cross this boundary. */
export async function readAutomationTriggerEventDeclarations(accountId: string,
    input: AutomationTriggerEventDeclarationsRequest): Promise<AutomationTriggerEventDeclarationsResponse> {
    const uniqueDurableSources = new Map<string, Readonly<{ pluginId: string; webhookEndpointId: string }>>();
    for (const trigger of input.triggerEventDeclarations) {
        if (trigger.observationTransport.kind !== 'durablePush') continue;
        const key = `${trigger.eventRef.pluginId}\u0000${trigger.observationTransport.webhookEndpointId}`;
        if (!uniqueDurableSources.has(key)) {
            uniqueDurableSources.set(key, {
                pluginId: trigger.eventRef.pluginId,
                webhookEndpointId: trigger.observationTransport.webhookEndpointId,
            });
        }
    }
    const durableSources = [...uniqueDurableSources.values()];
    const endpoints = durableSources.length === 0 ? [] : (await Promise.all(portableQueryChunks({ values: durableSources, bindingsPerValue: 2, fixedBindings: 1 }).map(chunk =>
        db.pluginWebhookEndpoint.findMany({ where: { accountId, releasedAt: null,
            OR: chunk.map(source => ({ id: source.webhookEndpointId, pluginId: source.pluginId })) },
            select: { id: true, pluginId: true, targetMachineId: true, targetMachineInstallationId: true, targetMaterializationId: true } })))).flat();
    const byEndpoint = new Map(endpoints.map(endpoint => [endpoint.id, endpoint]));
    const sources = input.triggerEventDeclarations.flatMap((trigger, index): AutomationEventPayloadSchemaSource[] => {
        const transport = trigger.observationTransport;
        if (transport.kind !== 'durablePush') {
            // The Home reads its own chart checks: no computer and no plugin declares them.
            if (!('watcherMaterializationRef' in transport)) return [];
            const watcher = transport.watcherMaterializationRef;
            if (watcher.pluginId !== trigger.eventRef.pluginId) return [];
            return [{ triggerId: String(index), accountId, pluginId: trigger.eventRef.pluginId,
                eventLocalId: trigger.eventRef.localId, machineId: watcher.machineId, materializationId: watcher.materializationId }];
        }
        const endpoint = byEndpoint.get(transport.webhookEndpointId);
        if (!endpoint || endpoint.pluginId !== trigger.eventRef.pluginId || endpoint.targetMachineId === null
            || endpoint.targetMachineInstallationId === null || endpoint.targetMaterializationId === null) return [];
        return [{ triggerId: String(index), accountId, pluginId: trigger.eventRef.pluginId, eventLocalId: trigger.eventRef.localId,
            machineId: endpoint.targetMachineId, machineInstallationId: endpoint.targetMachineInstallationId,
            materializationId: endpoint.targetMaterializationId }];
    });
    const contributions = await loadAutomationEventContributions(sources);
    return { triggerEvents: input.triggerEventDeclarations.map((trigger, index) => {
        const contribution = contributions.get(String(index));
        return { event: trigger.eventRef, payloadSchema: contribution?.payloadSchema ?? null,
            ...(contribution?.automation.source.strangersCanWrite ? { strangersCanWrite: true as const } : {}) };
    }) };
}
