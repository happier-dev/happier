import { TeamCredentialResourceEntitledPageV1Schema, type TeamCredentialResourceDiscoverInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { teamCredentialProviderApplicationKeyV1, type TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { admitTeamCredentialSourceModelRowsV1, type TeamCredentialSourceModelProjectionFailureV1 } from '@happier-dev/protocol/rpc/providers';
import { isSharedConnectionRefusalCodeV1 } from '@happier-dev/protocol/providers/sharedConnectionRefusalV1';
import { isTeamCredentialShareProjectionRefusalV1 } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { Fastify } from '@/app/api/types';
import { readTeamCredentialBrokerPoolCandidateMachineIds } from './brokerPlacementResolver';
import type { TeamCredentialCatalogReadinessProjection } from './brokerReadiness';
import {
    isTeamCredentialModelAllowed,
    projectAdmittedTeamCredentialProviderModels,
    projectTeamCredentialSourceCatalogQuery,
    selectPoolBackedTeamCredentialProviderModels,
    type TeamCredentialSourceModelObservation,
} from './providerModelProjection';
import { readManagedNativeCredentialQualification } from '@/app/machines/managed/credentialDeliveryAdmission';

type CatalogProjection = TeamCredentialCatalogReadinessProjection & Pick<TeamCredentialResourceDiscoverInputV1, 'brokerModel'>;
type NativeQualificationByMachine = Map<string, ReturnType<typeof readManagedNativeCredentialQualification>>;

/** What one catalog request reads once and shares between its applications. */
type SharedCatalogReads = Readonly<{
    nativeQualificationByMachine: NativeQualificationByMachine;
    projectionByKey: Map<string, Promise<TeamCredentialSourceModelObservation | null>>;
    /** Agents asking with several applications: their connection answers once, with all it offers. */
    multiApplicationAgents: ReadonlySet<string>;
}>;

type ProviderProjectionFailure = 'provider_secret_unavailable' | 'provider_secret_missing' | 'provider_catalog_unavailable';

function readProviderProjectionFailure(failure: TeamCredentialSourceModelProjectionFailureV1): ProviderProjectionFailure | null {
    const code = failure.error?.code;
    return code === 'provider_secret_unavailable' || code === 'provider_secret_missing' || code === 'provider_catalog_unavailable' ? code : null;
}

function createSharedCatalogReads(applications: readonly TeamCredentialProviderApplicationQueryV1[]): SharedCatalogReads {
    const agents = applications.map(application => application.agentTargetKey);
    return { nativeQualificationByMachine: new Map(), projectionByKey: new Map(),
        multiApplicationAgents: new Set(agents.filter((agent, index) => agents.indexOf(agent) !== index)) };
}

export async function projectTeamCredentialCatalogApplications(
    app: Pick<Fastify, 'forwardRpcForUser'>,
    result: CatalogProjection,
    applications: readonly TeamCredentialProviderApplicationQueryV1[],
) {
    const reads = createSharedCatalogReads(applications);
    return await Promise.all(applications.map(application => {
        // Each application projector owns its mutable rows and refusals.
        const page = { nextCursor: result.page.nextCursor, resources: result.page.resources.map(resource => ({
            ...resource,
            providerModels: [...resource.providerModels],
            ...('implementationIdentity' in application && result.unavailableNativeResourceIds.has(resource.id) ? {
                deliveryUnavailableReason: 'provider_credential_transport_unavailable' as const,
                recoveryAction: 'choose_another_resource' as const,
            } : {}),
        })) };
        return result.projectionRequests.length > 0
            ? projectTeamCredentialCatalogModels(app, { ...result, page }, application, reads)
            : page;
    }));
}

export async function projectTeamCredentialCatalogModels(
    app: Pick<Fastify, 'forwardRpcForUser'>,
    result: CatalogProjection,
    application: TeamCredentialProviderApplicationQueryV1,
    reads: SharedCatalogReads = createSharedCatalogReads([application]),
) {
    const resourcesById = new Map(result.page.resources.map(resource => [resource.id, resource] as const));
    const { presenceByAccount, poolSnapshots } = result.brokerReadiness;
    const customDirect = !('implementationIdentity' in application);
    type ProjectionFailureReason = TeamCredentialSourceModelProjectionFailureV1['reason'] | 'catalog_empty' | 'provider_model_not_found' | ProviderProjectionFailure;
    type ProjectionFailure = ProjectionFailureReason | NonNullable<TeamCredentialSourceModelProjectionFailureV1['readiness']>;
    const projectionFailuresByResourceId = new Map<string, ProjectionFailure[]>();
    await Promise.all(result.projectionRequests.map(async projectionRequest => {
        if (customDirect && (projectionRequest.deliveryMode !== 'direct' || projectionRequest.source.kind !== 'provider_connection')) return;
        const resource = resourcesById.get(projectionRequest.resourceId);
        if (!resource) return;
        const modelId = projectionRequest.deliveryMode === 'brokered' && result.brokerModel?.resourceId === resource.id
            ? result.brokerModel.modelId : undefined;
        if (modelId && !isTeamCredentialModelAllowed(projectionRequest.allowedModelIds, modelId)) return;
        if (projectionRequest.deliveryMode === 'vendor-native') {
            const target = projectionRequest.nativeTarget;
            if (!target) {
                resource.deliveryUnavailableReason = 'provider_credential_transport_unavailable';
                resource.recoveryAction = 'choose_another_resource';
                return;
            }
            let qualified = reads.nativeQualificationByMachine.get(target.machine.id);
            if (!qualified) {
                qualified = readManagedNativeCredentialQualification(app, target);
                reads.nativeQualificationByMachine.set(target.machine.id, qualified);
            }
            const qualification = await qualified;
            if (qualification !== 'supported') {
                const unavailable = qualification === 'unavailable';
                resource.deliveryUnavailableReason = unavailable ? 'provider_catalog_unavailable' : 'provider_credential_transport_unavailable';
                resource.recoveryAction = unavailable ? 'retry' : 'choose_another_resource';
                return;
            }
        }
        const poolSnapshot = projectionRequest.deliveryMode === 'brokered' && projectionRequest.brokerPoolId
            ? await (async () => {
                const snapshot = poolSnapshots.get(`${projectionRequest.custodianAccountId}\u0000${projectionRequest.brokerPoolId}`);
                return snapshot ? { ok: true as const, value: snapshot } : null;
            })()
            : null;
        const directPresence = projectionRequest.deliveryMode === 'direct'
            ? await presenceByAccount.get(projectionRequest.custodianAccountId) : undefined;
        const recipientCatalog = directPresence?.state === 'known' && directPresence.machineIds.size === 0
            ? projectionRequest.recipientCatalog : undefined;
        const directCatalog = recipientCatalog ? {
            teamId: projectionRequest.teamId,
            resourceId: projectionRequest.resourceId,
            expectedResourceRevision: projectionRequest.resourceRevision,
            ...recipientCatalog.material,
            ...(recipientCatalog.plannedSession ? { plannedSession: recipientCatalog.plannedSession } : {}),
            ...(recipientCatalog.sessionId ? { sessionId: recipientCatalog.sessionId } : {}),
        } : undefined;
        const sourceAccountId = recipientCatalog?.accountId ?? projectionRequest.custodianAccountId;
        const machineIds = projectionRequest.deliveryMode === 'vendor-native'
            ? [projectionRequest.nativeTarget!.controller.machineId]
            : projectionRequest.deliveryMode === 'direct'
            ? recipientCatalog ? [recipientCatalog.machineId]
                : directPresence && directPresence.state !== 'unavailable' ? [...directPresence.machineIds] : []
            : projectionRequest.brokerMachineId
                ? [projectionRequest.brokerMachineId]
                : poolSnapshot?.ok
                    ? readTeamCredentialBrokerPoolCandidateMachineIds(poolSnapshot.value)
                    : [];
        // A saved connection names each exact application on its own rows, which the projector matches to each query.
        // Connected accounts and native sources resolve through the application and are still asked with it.
        const askOnceForAgent = projectionRequest.source.kind === 'provider_connection'
            && projectionRequest.deliveryMode !== 'vendor-native'
            && reads.multiApplicationAgents.has(application.agentTargetKey);
        const sourceQuery = projectTeamCredentialSourceCatalogQuery(projectionRequest.source,
            projectionRequest.deliveryMode === 'brokered' ? { ...projectionRequest, modelId } : undefined);
        const readProjection = async (machineId: string) => {
            const rpcKey = JSON.stringify([sourceAccountId, machineId,
                projectionRequest.source, askOnceForAgent ? application.agentTargetKey : application,
                projectionRequest.deliveryMode, sourceQuery.connectedPoolShare, directCatalog,
                projectionRequest.deliveryMode === 'vendor-native' ? [projectionRequest.resourceId, projectionRequest.resourceRevision] : null]);
            let rpc = reads.projectionByKey.get(rpcKey);
            if (!rpc) {
                rpc = app.forwardRpcForUser({
                    userId: sourceAccountId,
                    method: `${machineId}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`,
                    params: {
                        machineId,
                        agentTargetKey: application.agentTargetKey,
                        ...(askOnceForAgent ? {} : { application }),
                        sourceCatalog: true,
                        ...(projectionRequest.deliveryMode === 'vendor-native'
                            ? { nativeSource: { resourceId: projectionRequest.resourceId,
                                expectedResourceRevision: projectionRequest.resourceRevision }, refreshPolicy: 'current_only' as const } : {}),
                        ...(poolSnapshot?.ok && !sourceQuery.connectedPoolShare?.modelId ? { refreshPolicy: 'current_only' as const } : {}),
                        ...(projectionRequest.deliveryMode === 'direct' ? { includeDirectMaterialization: true as const } : {}),
                        ...(directCatalog ? { directCatalog } : {}),
                        ...sourceQuery,
                    },
                }).then(outcome => outcome.ok ? admitTeamCredentialSourceModelRowsV1(outcome.result) : null, () => null);
                reads.projectionByKey.set(rpcKey, rpc);
            }
            const observation = await rpc;
            if (!observation) return { machineId, models: [], sourcePresentation: null, failure: 'projection_unavailable' as const };
            const projection = projectAdmittedTeamCredentialProviderModels({
                resourceId: projectionRequest.resourceId,
                teamId: projectionRequest.teamId,
                resourceRevision: projectionRequest.resourceRevision,
                agentTargetKey: application.agentTargetKey,
                application,
                allowedModelIds: modelId ? [modelId] : projectionRequest.allowedModelIds,
                allowedProtocolKinds: projectionRequest.allowedProtocolKinds,
                reasoningEffort: projectionRequest.reasoningEffort,
                source: projectionRequest.source,
                deliveryMode: projectionRequest.deliveryMode,
                directMaterialReferences: projectionRequest.directMaterialReferences,
            }, observation);
            return {
                machineId,
                models: [...projection.models],
                failure: projection.status === 'unavailable'
                    ? projection.readiness ?? (modelId && projection.error?.code === 'provider_model_not_found' ? 'provider_model_not_found' as const
                        : readProviderProjectionFailure(projection) ?? projection.reason)
                    : null,
                sourcePresentation: projection.status === 'success' ? projection.sourcePresentation ?? null : null,
            };
        };
        const projections: Awaited<ReturnType<typeof readProjection>>[] = [];
        if (projectionRequest.deliveryMode === 'direct') {
            // A custodian can have many online Machines. Preserve the union of
            // their model offers without opening all RPCs for this source at once.
            for (const machineId of machineIds) projections.push(await readProjection(machineId));
        } else {
            projections.push(...await Promise.all(machineIds.map(readProjection)));
        }
        const projectedModels = poolSnapshot?.ok
            ? selectPoolBackedTeamCredentialProviderModels({
                members: poolSnapshot.value.members,
                availableMachineIds: poolSnapshot.value.availableMachineIds,
                candidates: projections.flatMap(({ machineId, models }) => models.map(model => ({ machineId, model }))),
                requestKey: `credential-catalog\u0000${projectionRequest.resourceId}\u0000${projectionRequest.resourceRevision}`,
            })
            : projections.flatMap(projection => projection.models);
        const models = new Map<string, (typeof resource.providerModels)[number]>();
        for (const model of [...resource.providerModels, ...projectedModels]) {
            const key = JSON.stringify([model.selection.modelId, model.sourceRevision,
                model.selection.deliveryMode, teamCredentialProviderApplicationKeyV1(model.application)]);
            models.set(key, model);
        }
        resource.providerModels = [...models.values()];
        if (projectedModels.length === 0) {
            const reasons: ProjectionFailure[] = projections.length === 0
                ? ['projection_unavailable']
                : projections.map(projection => projection.failure ?? 'catalog_empty');
            const current = projectionFailuresByResourceId.get(resource.id) ?? [];
            projectionFailuresByResourceId.set(resource.id, [...current, ...reasons]);
        }
        const sourcePresentation = projections.find(projection => projection.sourcePresentation !== null)?.sourcePresentation;
        if (sourcePresentation && resource.providerModels.length > 0) resource.sourcePresentation = sourcePresentation;
    }));
    for (const resource of resourcesById.values()) {
        // Live catalog observations never clear a configured allowance or
        // an independently observed structural source/entitlement refusal.
        if (resource.readiness.kind !== 'available'
            && resource.readiness.kind !== 'broker_unavailable'
            && !(resource.readiness.kind === 'source_unavailable'
                && result.projectionRequests.some(request => request.resourceId === resource.id
                    && request.source.kind === 'provider_connection'))) continue;
        const reasons = projectionFailuresByResourceId.get(resource.id);
        if (reasons?.includes('connected_service_credential_reconnect_required')) {
            resource.providerModels = [];
            resource.readiness = { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' };
            resource.recoveryAction = 'source_owner_action';
            continue;
        }
        const policyRefusal = reasons?.find(reason => typeof reason !== 'string' && reason.kind === 'policy_denied');
        if (policyRefusal && resource.providerModels.length === 0) {
            resource.readiness = policyRefusal;
            resource.recoveryAction = null;
            delete resource.deliveryUnavailableReason;
            continue;
        }
        // Current direct material keeps a row available only when the row can
        // still be presented: an available row with no model rows needs a
        // source presentation, which a failed Provider observation cannot supply.
        // A delivered key doesn't make a connection fit an Agent it can't serve.
        const connectionNeverFits = Boolean(reasons?.length) && reasons!.every(reason => reason === 'incompatible')
            && result.projectionRequests.some(request => request.resourceId === resource.id && request.source.kind === 'provider_connection');
        if (resource.providerModels.some(model => model.availability === 'available')
            || (!connectionNeverFits && resource.mayReceiveDirect && resource.directMaterialState === 'current'
                && (resource.providerModels.length > 0 || resource.sourcePresentation !== null))) {
            resource.readiness = { kind: 'available' };
            resource.recoveryAction = null;
            delete resource.deliveryUnavailableReason;
        } else if (resource.providerModels.length === 0) {
            if (!reasons?.length) continue;
            const limits = reasons.filter(reason => typeof reason !== 'string' && reason.kind === 'limit_reached');
            if (limits.length > 0) {
                const reset = limits.flatMap(limit => limit.resetsAtUtc ? [limit.resetsAtUtc] : []).sort()[0];
                const metric = limits.find(limit => limit.metric !== undefined)?.metric;
                resource.readiness = { kind: 'limit_reached', ...(metric ? { metric } : {}), ...(reset ? { resetsAtUtc: reset } : {}) };
                resource.recoveryAction = 'retry';
                delete resource.deliveryUnavailableReason;
                continue;
            }
            const otherReasons = reasons.filter(reason => typeof reason === 'string');
            const shareRefusal = otherReasons.find(isTeamCredentialShareProjectionRefusalV1);
            if (shareRefusal) {
                resource.readiness = { kind: 'source_unavailable', reason: shareRefusal };
                resource.recoveryAction = shareRefusal === 'share_again_required' ? 'source_owner_action' : 'retry';
                continue;
            }
            const connectionRefusal = otherReasons.find(isSharedConnectionRefusalCodeV1);
            if (connectionRefusal) {
                resource.readiness = { kind: 'source_unavailable', reason: connectionRefusal };
                resource.recoveryAction = 'source_owner_action';
                continue;
            }
            const brokerReasons = otherReasons.filter(reason => reason !== 'connected_service_credential_reconnect_required' && !isSharedConnectionRefusalCodeV1(reason)
                && !isTeamCredentialShareProjectionRefusalV1(reason));
            const reason = brokerReasons.every(candidate => candidate === brokerReasons[0]) ? brokerReasons[0]! : 'projection_unavailable';
            if (reason === 'provider_model_not_found') {
                resource.readiness = { kind: 'broker_unavailable', reason: 'catalog_empty' };
                resource.deliveryUnavailableReason = reason;
                resource.recoveryAction = 'choose_another_resource';
                continue;
            }
            // Keep the cause from a responding broker for both launch and catalog readers.
            if (reason === 'provider_secret_unavailable' || reason === 'provider_secret_missing' || reason === 'provider_catalog_unavailable') {
                resource.readiness = { kind: 'broker_unavailable', reason: 'projection_unavailable' };
                resource.deliveryUnavailableReason = reason;
                resource.recoveryAction = reason === 'provider_secret_missing' ? 'source_owner_action' : 'retry';
                continue;
            }
            resource.readiness = { kind: 'broker_unavailable', reason };
            if (connectionNeverFits && resource.mayReceiveDirect) {
                resource.deliveryUnavailableReason = 'provider_incompatible_with_agent';
                resource.recoveryAction = 'choose_another_resource';
                continue;
            }
            resource.recoveryAction = reason === 'not_granted' || reason === 'incompatible'
                ? 'source_owner_action' : 'retry';
        }
    }
    return TeamCredentialResourceEntitledPageV1Schema.parse({
        resources: [...resourcesById.values()],
        nextCursor: result.page.nextCursor,
    });
}
