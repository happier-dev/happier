import type { DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, DatabaseFindingEventSourceV1Schema, databaseEndpointKey,
    selectUniqueCaptureDatabaseBindings, type CaptureDatabaseBinding } from '@happier-dev/database-protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSet';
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

type CollectorAdoptedDefinitionSet = Pick<AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1,
    'readPublicProjection' | 'reconcileCatalog'>;

/** The collector owns which adopted source arms database attribution and which changes invalidate it. */
export function createCollectorDatabaseFindingDemand(resolveAdoptedDefinitionSet: (pluginId: string) => CollectorAdoptedDefinitionSet | null) {
    const listeners = new Set<() => void>();
    let initialReconciliations = 0;
    return {
        async read(serverId: string, machineId: string, signal: AbortSignal): Promise<DatabaseFindingDemand> {
            const owner = resolveAdoptedDefinitionSet(DATABASE_FINDING_EVENT_REF.pluginId);
            if (!owner) return new Set();
            let adopted = owner.readPublicProjection();
            if (adopted.kind === 'initializing') {
                // The initializing read consumes this adoption itself. A reset would abort that read.
                initialReconciliations += 1;
                try {
                    await owner.reconcileCatalog(signal);
                } finally {
                    initialReconciliations -= 1;
                }
                adopted = owner.readPublicProjection();
            }
            return adopted.kind === 'available' ? projectCollectorDatabaseFindingDemand(adopted.definitions, serverId, machineId) : new Set();
        },
        notifyChanged(pluginIds: readonly string[]): void {
            if (initialReconciliations > 0 || !pluginIds.includes(DATABASE_FINDING_EVENT_REF.pluginId)) return;
            for (const listener of listeners) listener();
        },
        subscribeChanged(listener: () => void): () => void {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

function defaultDatabasePort(engine: string): number {
    return engine === 'postgresql' ? 5432 : 3306;
}

/** Use ordinary Account admission and release any opened managed credentials with this refresh. */
export async function readCollectorDatabaseBindings(host: DeploymentTargetRoleAdmissionHost, environmentId: string,
    signal: AbortSignal, demand: DatabaseFindingDemand, endpointKey?: string): ReturnType<BindingSource['read']> {
    if (demand !== true && !demand.size) return [];
    const { credentials, serverId, serverHttpBaseUrl } = host;
    const context = { signal };
    const { content, targetLinks, savedSecretRevisions } = await host.readEnvironment({ environmentId, context });
    if (!content) return [];
    const { resolveOwnServerDataQueryDefinitionForHost } = await import('../targets/ownServer/dataQueryScope');
    const { readDeploymentRuntimeLiteralVariableV1 } = await import('@happier-dev/deployments');
    const { DatabaseConnectionUrlError, parseDatabaseConnectionUrl } = await import('@happier-dev/databases');
    const matchesEndpoint = (binding: CaptureDatabaseBinding) => endpointKey === undefined || databaseEndpointKey(binding) === endpointKey;
    const isDemanded = ({ subject }: Pick<CaptureDatabaseBinding, 'subject'>) => demand === true || demand.has(subject.target.bindingId);
    const native = content.bindings.flatMap(binding => {
        if (binding.purpose !== 'dataRole' || binding.role !== 'write' || !('service' in binding)) return [];
        const { service } = binding;
        try {
            const { engine, database, port, variables } = resolveOwnServerDataQueryDefinitionForHost(content, service);
            const hostname = readDeploymentRuntimeLiteralVariableV1(content.bindings, variables?.host) ?? service;
            const literalPort = readDeploymentRuntimeLiteralVariableV1(content.bindings, variables?.port);
            const parsedPort = literalPort && /^\d+$/.test(literalPort) ? Number(literalPort) : 0;
            const candidate = { engine, database, hostname, port: parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : port ?? defaultDatabasePort(engine),
                subject: projectAutomationDatabaseFindingSubjectV1(serverId, { kind: 'environment_binding', environmentId, address: { service } }) };
            return matchesEndpoint(candidate) ? [candidate] : [];
        } catch (error) {
            if (error instanceof PluginError && (error.code === 'target_mismatch' || error.code === 'deployment_invalid'
                || error.code === 'unsupported_action')) return [];
            throw error;
        }
    });
    const admitted = new Map(savedSecretRevisions?.map(({ resourceId, revision }) => [formatSharedSavedSecretRefV1(resourceId), revision]));
    const candidates = content.bindings.flatMap(binding => {
        if (binding.purpose !== 'dataRole' || binding.role !== 'write' || !('targetLinkId' in binding)) return [];
        const revision = admitted.get(binding.source.ref);
        if (revision === undefined || revision !== binding.source.resourceRevision) return [];
        return targetLinks.some(({ targetLink }) => targetLink.id === binding.targetLinkId && targetLink.role === 'data'
            && targetLink.state !== 'detached' && targetLink.deletedAtMs === undefined && targetLink.detachedAtMs === undefined) ? [binding] : [];
    });
    const managed = candidates.map(binding => ({ binding,
        subject: projectAutomationDatabaseFindingSubjectV1(serverId, { kind: 'environment_binding', environmentId,
            address: { targetLinkId: binding.targetLinkId } }),
    }));
    if (!managed.length || !(native.some(isDemanded) || managed.some(isDemanded))) return selectUniqueCaptureDatabaseBindings(native, demand);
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
        const references = managed.map(({ binding: { source } }) => ({ ref: source.ref, revision: source.resourceRevision }));
        try {
            const { materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey, operationContext, signal,
                references, sourceKind: 'inline' });
            const opened = managed.flatMap(({ subject }, index) => {
                const value = materializeSavedSecretReferenceBinding({ requirementName: 'bound database endpoint',
                    binding: references[index]!, materializer, exactReference: true });
                if (!value) return [];
                try {
                    const { engine, hostname, port, database } = parseDatabaseConnectionUrl(value);
                    if (engine === 'sqlite' || !hostname || !database) return [];
                    const candidate = { engine, hostname, port: port ?? defaultDatabasePort(engine), database, subject };
                    return matchesEndpoint(candidate) ? [candidate] : [];
                } catch (error) {
                    if (error instanceof DatabaseConnectionUrlError) return [];
                    throw error;
                }
            });
            return selectUniqueCaptureDatabaseBindings([...native, ...opened], demand);
        } finally { operationContext.withdrawCatalog(); }
    });
}
