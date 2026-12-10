import { DatabaseConnectionUrlError, parseDatabaseConnectionUrl } from '@happier-dev/databases';
import type { DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, DatabaseFindingEventSourceV1Schema, databaseEndpointKey,
    selectUniqueCaptureDatabaseBindings } from '@happier-dev/database-protocol';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { materializeSavedSecretReferenceBinding } from '@/settings/secrets/secretReferenceOverlay';
import type { DeploymentTargetRoleAdmissionHost } from '../targets/admitDeploymentTargetRoleForHost';

type BindingSource = NonNullable<DeploymentTelemetryServiceV1['databaseBindings']>;
type DatabaseFindingDemand = true | ReadonlySet<string>;

export function projectCollectorDatabaseFindingDemand(definitions: readonly AutomationEventSourceDefinitionV1[],
    serverId: string, machineId: string): DatabaseFindingDemand {
    const bindingIds = new Set<string>();
    for (const definition of definitions) {
        if (definition.eventRef.pluginId !== DATABASE_FINDING_EVENT_REF.pluginId
            || definition.eventRef.localId !== DATABASE_FINDING_EVENT_REF.localId
            || definition.sourceContractVersion !== DATABASE_FINDING_SOURCE_CONTRACT_VERSION
            || definition.observationTransport.kind !== 'checkpointedPull') continue;
        const source = DatabaseFindingEventSourceV1Schema.safeParse(definition.sourceConfig);
        if (!source.success || source.data.sourceScope.serverId !== serverId || source.data.sourceScope.machineId !== machineId) continue;
        const subject = source.data.subject;
        if (!subject) return true;
        if (subject.serverId === serverId) bindingIds.add(subject.target.bindingId);
    }
    return bindingIds;
}

/** Use ordinary Account admission and release the opened Saved Secret with this one refresh. */
export async function readCollectorDatabaseBindings(host: DeploymentTargetRoleAdmissionHost, environmentId: string,
    signal: AbortSignal, demand: DatabaseFindingDemand, endpointKey?: string): ReturnType<BindingSource['read']> {
    if (demand !== true && !demand.size) return [];
    const { credentials, serverId, serverHttpBaseUrl } = host;
    const context = { signal };
    const { content, targetLinks, savedSecretRevisions } = await host.readEnvironment({ environmentId, context });
    const admitted = new Map(savedSecretRevisions?.map(({ resourceId, revision }) => [formatSharedSavedSecretRefV1(resourceId), revision]));
    type DataRoleBinding = Extract<(typeof content.bindings)[number], { purpose: 'dataRole' }>;
    const candidates = content.bindings.flatMap<DataRoleBinding>(binding => {
        if (binding.purpose !== 'dataRole' || binding.role !== 'write') return [];
        const revision = admitted.get(binding.source.ref);
        if (revision === undefined || revision !== binding.source.resourceRevision) return [];
        if ('service' in binding) {
            return content.template?.data?.some(data => data.service === binding.service) ? [binding] : [];
        }
        return targetLinks.some(({ targetLink }) => targetLink.id === binding.targetLinkId && targetLink.role === 'data'
            && targetLink.state !== 'detached' && targetLink.deletedAtMs === undefined && targetLink.detachedAtMs === undefined) ? [binding] : [];
    });
    const bindings = candidates.map(binding => ({ binding,
        subject: projectAutomationDatabaseFindingSubjectV1(serverId, { kind: 'environment_binding', environmentId,
            address: 'service' in binding ? { service: binding.service } : { targetLinkId: binding.targetLinkId } }),
    }));
    if (!bindings.some(({ subject }) => demand === true || demand.has(subject.target.bindingId))) return [];
    return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const expectedScopeKey = resolveAccountSettingsScopeKey(credentials);
        const active = getActiveAccountSettingsSnapshot();
        const snapshot = active?.scopeKey === expectedScopeKey ? active : await bootstrapAccountSettingsContext({
            credentials, signal, mode: 'blocking', publication: 'invocation', honorAccountSettingsModeEnv: false,
        });
        if (!expectedScopeKey || snapshot.scopeKey !== expectedScopeKey) return [];
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
            snapshot: { ...snapshot, savedSecretResources: [] }, async isCurrent() { await host.assertCurrent(context); return true; } });
        // Sibling bindings are needed to distinguish a uniquely matched endpoint from shared database URLs.
        const references = bindings.map(({ binding: { source } }) => ({ ref: source.ref, revision: source.resourceRevision }));
        try {
            const { materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey, operationContext, signal,
                references, sourceKind: 'inline' });
            const opened = bindings.flatMap(({ subject }, index) => {
                const value = materializeSavedSecretReferenceBinding({ requirementName: 'bound database endpoint',
                    binding: references[index]!, materializer, exactReference: true });
                if (!value) return [];
                try {
                    const { engine, hostname, port, database } = parseDatabaseConnectionUrl(value);
                    if (engine === 'sqlite' || !hostname || !database) return [];
                    const candidate = { engine, hostname, port: port ?? (engine === 'postgresql' ? 5432 : 3306), database, subject };
                    return endpointKey === undefined || databaseEndpointKey(candidate) === endpointKey ? [candidate] : [];
                } catch (error) {
                    if (error instanceof DatabaseConnectionUrlError) return [];
                    throw error;
                }
            });
            return selectUniqueCaptureDatabaseBindings(opened, demand);
        } finally { operationContext.withdrawCatalog(); }
    });
}
