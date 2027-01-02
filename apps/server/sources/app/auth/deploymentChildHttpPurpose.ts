import * as deploymentActionIds from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import * as managedIds from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { DeploymentEnvironmentGetInputV1Schema, DeploymentReceiptGetInputV1Schema, DeploymentReceiptListInputV1Schema, DeploymentTransitionInputV1Schema,
    DeploymentDomainListInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import type { DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readAdmittedDeploymentReadScopeInTx } from '@/app/deployments/deploymentReadAuthorization';
import { readMemberDeploymentDomainContentInTx } from '@/app/deployments/deploymentDomainService';
import { getDeploymentTargetLinkCustodyLineageV1, getDeploymentTargetLinkLineageV1 } from '@happier-dev/deployments/contracts/v1';
import type { Prisma } from '@prisma/client';
import { EnvironmentSecretLaunchAdmissionInputV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { readAcceptedLaunchCollectorInTx, type DeploymentChildAdmission } from '@/app/deployments/deploymentChildAuthorization';
import { isDeploymentEnvironmentRemoval } from '@/app/deployments/deploymentLiveReferences';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DirectRouteGrantRequestV2Schema } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DeploymentChildExecutionProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { isDeploymentCandidatePublicationHttpPurposeInTx, isDeploymentWorkspaceListHttpPurpose, readDeploymentEnvironmentContentPreparationHttpPurpose } from '@/app/deployments/deploymentPreparationAuthorization';
import { managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { isAccountEncryptionCurrentnessHttpRead } from './accountEncryptionCurrentnessHttpRead';

function readArtifactId(path: string): string | null {
    const match = /^\/v1\/artifacts\/([^/?#]+)$/u.exec(path);
    if (!match) return null;
    try {
        const id = decodeURIComponent(match[1]);
        return encodeURIComponent(id) === match[1] ? id : null;
    } catch { return null; }
}

/** The existing finite-transfer carrier is the only peer grant a retained child may request. */
export function readDeploymentChildPeerGrantTarget(proof: Readonly<{
    method: string; path: string; body: unknown; routeInput?: unknown;
}>): string | null {
    if (proof.method.toUpperCase() !== 'POST' || proof.path !== '/v1/machines/peer/mediation/route-grants') return null;
    const parsed = DirectRouteGrantRequestV2Schema.safeParse(proof.body);
    if (!parsed.success) return null;
    const body = parsed.data;
    return body.flowKind === 'bounded_transfer' && body.routeKind === 'iroh_peer'
        && body.scope.kind === 'bounded_transfer' && body.scope.mode === 'carrier'
        && body.iroh?.initiator.kind === 'account_client' && body.iroh.operationKind === 'finite_transfer'
        && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, body)) ? body.machineId : null;
}

/** A retained controller packet authorizes only this child's exact reads and single-stage publication. */
export async function readDeploymentChildHttpPurposeInTx(tx: Tx, routing: DeploymentChildRoutingV1,
    proof: Readonly<{ method: string; path: string; body: unknown; routeInput?: unknown;
        effectActionId?: string;
        nativeIncumbentSource?: DeploymentChildExecutionProofV1['nativeIncumbentSource'] }>,
    admittedChild?: DeploymentChildAdmission,
): Promise<boolean | Readonly<{ artifactContentReference: DeploymentArtifactContentReferenceV1 }>
    | Readonly<{ metadataRead: Readonly<{ environmentId: string; deploymentId?: string; contentCustody: true; liveReferences?: true; receiptHistoryWhere?: Prisma.DeploymentWhereInput }> }>> {
    const method = proof.method.toUpperCase();
    const readScope = getActionSpec(routing.actionId).deploymentReadScope;
    const matchesDeclaredRead = (actionId: Parameters<typeof getActionSpec>[0], input: unknown): boolean => {
        const { serverTransport, inputSchema } = getActionSpec(actionId);
        if (serverTransport?.method !== 'GET') return false;
        return bindHomeDomainHttpRequestV1({ transport: serverTransport, inputSchema, input }).path === proof.path;
    };
    if (routing.kind === 'snapshot') {
        const input = { homeId: routing.input.serverId, managedId: routing.managedId };
        const machine = admittedChild?.snapshotManagedMachine;
        return method === 'POST' && !proof.nativeIncumbentSource
            && proof.path === managedMachineActionEndpointPathV1(managedIds.MANAGED_GET_ACTION_ID_V1)
            && machine !== undefined && unwrapManagedMachineReadV1(machine).id === routing.managedId
            && sameStrictJsonValue(proof.body, input)
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, input));
    }
    if (routing.kind === 'serviceCopies') {
        if (!admittedChild || proof.nativeIncumbentSource) return false;
        const { serverId, environmentId } = routing.input;
        const { targetLinkId, deploymentId } = routing;
        if (method === 'POST' && proof.path === `/v1/deployments/environments/${encodeURIComponent(environmentId)}/secret-launch-admission`) {
            const parsed = EnvironmentSecretLaunchAdmissionInputV1Schema.safeParse(proof.body);
            if (!parsed.success) return false;
            const body = parsed.data;
            return body.serverId === serverId && body.environmentId === environmentId && body.targetLinkId === targetLinkId
                && body.machineId === routing.machineId && body.installationId === routing.installationId
                && body.materialization.kind === 'deployment' && body.materialization.deploymentId === deploymentId
                && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, body));
        }
        if (method !== 'GET' || proof.body !== undefined) return false;
        if (isAccountEncryptionCurrentnessHttpRead(proof) || proof.path === '/v1/features/authenticated') return true;
        const scope = await readAdmittedDeploymentReadScopeInTx(tx, { environmentId, targetLinkId, deploymentId });
        if (!scope) return false;
        const artifactId = readArtifactId(proof.path);
        if (artifactId) {
            if (proof.routeInput !== undefined && !sameStrictJsonValue(proof.routeInput, { id: artifactId })) return false;
            const content = scope.artifactContents.find(reference => reference.contentArtifactId === artifactId)
                ?? await readMemberDeploymentDomainContentInTx(tx, { environmentId, targetLinkId, artifactId,
                    machineId: routing.machineId, installationId: routing.installationId });
            return content ? { artifactContentReference: content } : false;
        }
        const metadata = { serverId, environmentId };
        if (matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, metadata)
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, metadata))) {
            return { metadataRead: { environmentId, contentCustody: true } };
        }
        const receipt = { ...metadata, deploymentId };
        if (matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, receipt)
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, receipt))) {
            return { metadataRead: { environmentId, deploymentId, contentCustody: true } };
        }
        const list = DeploymentDomainListInputV1Schema.safeParse(proof.routeInput);
        return list.success && list.data.serverId === serverId && list.data.environmentId === environmentId
            && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, list.data);
    }
    if (routing.kind === 'dataRole') {
        if (method !== 'GET' || proof.body !== undefined || proof.nativeIncumbentSource) return false;
        if (proof.path === '/v1/account/encryption/currentness' || proof.path === '/v1/features/authenticated') return true;
        const artifactId = readArtifactId(proof.path);
        if (artifactId) {
            if (proof.routeInput !== undefined && !sameStrictJsonValue(proof.routeInput, { id: artifactId })) return false;
            const content = admittedChild?.dataRoleArtifactContents?.find(reference => reference.contentArtifactId === artifactId);
            return content ? { artifactContentReference: content } : false;
        }
        const metadata = (readScope?.childMetadataReads.dataRole ?? []).map(({ actionId, operand }) => ({
            actionId, value: { serverId: routing.input.serverId, environmentId: routing.input.environmentId,
                ...(operand === 'receipt' ? { deploymentId: routing.deploymentId } : {}) },
        }));
        const selected = metadata.find(({ actionId, value }) =>
            (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, value)) && matchesDeclaredRead(actionId, value));
        return selected ? { metadataRead: { environmentId: routing.input.environmentId,
            ...('deploymentId' in selected.value ? { deploymentId: routing.deploymentId } : {}),
            contentCustody: true } } : false;
    }
    if (routing.kind === 'domainTemporary') {
        return method === 'GET' && proof.body === undefined && proof.nativeIncumbentSource === undefined
            && (proof.path === '/v1/account/encryption/currentness' || proof.path === '/v1/features/authenticated');
    }
    if (routing.kind === 'domain' || routing.kind === 'domainDiscover' || routing.kind === 'domainReview' || routing.kind === 'domainDns') {
        if (method === 'POST' && routing.kind === 'domain' && !proof.nativeIncumbentSource) {
            const domainAdmission = admittedChild?.domainAdmission;
            if (proof.path === `/v1/deployments/machines/${encodeURIComponent(routing.machineId)}/connector-secret-grant`) {
                // The route owns operation, signer and subject admission.
                return !!admittedChild?.domainJob;
            }
            const secret = EnvironmentSecretLaunchAdmissionInputV1Schema.safeParse(proof.body);
            if (!secret.success || secret.data.materialization.kind !== 'domain') return false;
            const body = secret.data, materialization = secret.data.materialization;
            if (materialization.use && (!readScope?.childMayMaterializeDomainUse || !routing.capture.desired)) return false;
            const recipient = materialization.use ? { machineId: routing.machineId, installationId: routing.installationId }
                : domainAdmission?.controller;
            return body.serverId === routing.input.serverId && body.environmentId === routing.input.environmentId
                && body.targetLinkId === routing.capture.placement.targetLinkId && body.machineId === recipient?.machineId
                && body.installationId === recipient?.installationId && materialization.domainId === routing.input.domainId
                && (materialization.use ? materialization.use.domainId === routing.input.domainId
                    : domainAdmission?.actionOperationId === routing.actionOperationId)
                && materialization.expectedDomainRevision === routing.expectedDomainRevision
                && materialization.actionOperationId === routing.actionOperationId
                && sameStrictJsonValue(materialization.capture, routing.capture)
                && proof.path === `/v1/deployments/environments/${encodeURIComponent(routing.input.environmentId)}/secret-launch-admission`
                && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, body));
        }
        if (method !== 'GET' || proof.body !== undefined || proof.nativeIncumbentSource) return false;
        if (proof.path === '/v1/account/encryption/currentness' || proof.path === '/v1/features/authenticated') return true;
        const input = routing.input;
        const artifactId = readArtifactId(proof.path);
        if (artifactId && proof.routeInput !== undefined && !sameStrictJsonValue(proof.routeInput, { id: artifactId })) return false;
        if (artifactId && routing.kind === 'domain') {
            const content = [routing.capture.content, routing.capture.environmentContent, routing.capture.targetLinkContent]
                .find(reference => reference?.contentArtifactId === artifactId);
            return content ? { artifactContentReference: content } : false;
        }
        const environment = await tx.deploymentEnvironment.findUnique({ where: { id: input.environmentId },
            select: { projectSourceId: true, contentArtifactId: true } });
        if (!environment) return false;
        if (matchesDeclaredRead(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId: input.serverId, sourceId: environment.projectSourceId })) return true;
        const metadata = (readScope?.childMetadataReads[routing.kind] ?? []).map(({ actionId, operand }) => ({
            actionId, value: operand === 'domain' ? input : { serverId: input.serverId, environmentId: input.environmentId },
        }));
        for (const { actionId, value } of metadata) {
            if ((proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, value)) && matchesDeclaredRead(actionId, value))
                return { metadataRead: { environmentId: input.environmentId, contentCustody: true } };
        }
        if (!artifactId) return false;
        const content = routing.kind === 'domain' ? routing.capture.content
            : routing.kind !== 'domainDns' && 'contentArtifactId' in routing.input ? routing.input : undefined;
        if (artifactId === content?.contentArtifactId || artifactId === environment.contentArtifactId) return true;
        const targetLinkId = routing.kind === 'domain' ? routing.capture.placement.targetLinkId : routing.input.targetLinkId;
        return await tx.deploymentTargetLink.findFirst({ where: { id: targetLinkId, environmentId: input.environmentId,
            contentArtifactId: artifactId }, select: { id: true } }) !== null;
    }
    if (routing.kind === 'prepare' && routing.actionId === 'deployments.environments.update') {
        const input = routing.input;
        if (!admittedChild || !proof.effectActionId || proof.nativeIncumbentSource) return false;
        const read = DeploymentEnvironmentGetInputV1Schema.safeParse(proof.routeInput);
        if (method === 'GET' && proof.body === undefined && read.success
            && read.data.serverId === input.serverId && read.data.environmentId === input.environmentId
            && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, read.data)) {
            return { metadataRead: { environmentId: input.environmentId, contentCustody: true } };
        }
        if (method === 'GET' && proof.body === undefined && readArtifactId(proof.path) === routing.input.contentArtifactId
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, { id: routing.input.contentArtifactId }))) {
            const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = routing.input;
            return { artifactContentReference: { contentArtifactId, contentHeaderVersion, contentBodyVersion } };
        }
        return await readDeploymentEnvironmentContentPreparationHttpPurpose(tx, admittedChild.binding, proof.effectActionId, proof) === true;
    }
    const input = routing.input;
    // Native teardown children report observations to their captured controller;
    // they never publish aggregate transitions or acquire fresh secret custody.
    if ((routing.kind === 'teardown' || routing.kind === 'prepare' && readScope?.childReadOnly) && method !== 'GET') return false;
    const native = proof.nativeIncumbentSource;
    if (native && (routing.kind !== 'review' || native.environmentId !== input.environmentId
        || method !== 'GET' || proof.body !== undefined)) return false;
    if (!native && (routing.kind === 'prepare' || routing.kind === 'review' || routing.kind === 'build' || routing.kind === 'member')
        && isDeploymentWorkspaceListHttpPurpose(input.serverId, proof)) return true;
    if (method === 'POST') {
        if (routing.kind === 'prepare' || routing.kind === 'retention') return false;
        const secret = EnvironmentSecretLaunchAdmissionInputV1Schema.safeParse(proof.body);
        if (secret.success) {
            const body = secret.data;
            return body.serverId === input.serverId && body.environmentId === input.environmentId && body.targetLinkId === input.targetLinkId
                && body.machineId === routing.machineId && body.installationId === routing.installationId
                && proof.path === `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}/secret-launch-admission`
                && (routing.kind === 'review'
                    ? body.materialization.kind === 'review' && body.materialization.contentArtifactId === routing.input.contentArtifactId
                    : body.materialization.kind === 'deployment' && body.materialization.deploymentId === routing.deploymentId
                        && body.materialization.actionOperationId === routing.actionOperationId)
                && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, body));
        }
        if (routing.kind === 'review') return false;
        const transition = DeploymentTransitionInputV1Schema.safeParse(proof.body);
        if (!transition.success) return false;
        const body = transition.data;
        return body.serverId === input.serverId && body.environmentId === input.environmentId && body.deploymentId === routing.deploymentId
            && body.actionOperationId === routing.actionOperationId && body.machineId === routing.machineId && body.installationId === routing.installationId
            && body.kind === 'stage' && body.state === 'running' && body.expectedTargetLinkRevision === undefined && !body.teardownProof
            && (body.contentArtifactId === undefined || body.contentArtifactId === routing.input.contentArtifactId)
            && proof.path === `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}/deployments/${encodeURIComponent(routing.deploymentId)}/transitions`
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, body));
    }
    if (method !== 'GET' || proof.body !== undefined) return false;
    // Build and activation both acquire the launch runtime, which reads the Environment's Domains and opens
    // the captures placed on this child's Machine or on the Environment's selected collector.
    if (!native && (routing.kind === 'member' || routing.kind === 'build')) {
        const list = DeploymentDomainListInputV1Schema.safeParse(proof.routeInput);
        if (list.success && list.data.serverId === input.serverId && list.data.environmentId === input.environmentId
            && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, list.data)) return true;
        const artifactId = readArtifactId(proof.path);
        if (artifactId && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, { id: artifactId }))) {
            const read = (placement: Readonly<{ machineId: string; installationId: string }>) => readMemberDeploymentDomainContentInTx(tx, {
                environmentId: input.environmentId, targetLinkId: input.targetLinkId, ...placement, artifactId });
            const collector = async () => {
                const selected = admittedChild ? await readAcceptedLaunchCollectorInTx(tx, admittedChild) : null;
                return selected?.domainPlacement ? read(selected.domainPlacement) : null;
            };
            const content = await read({ machineId: routing.machineId, installationId: routing.installationId }) ?? await collector();
            if (content) return { artifactContentReference: content };
        }
    }
    if (!native) {
        // Only Deploy preparation creates a candidate Artifact with a fresh owner envelope.
        const preparesCandidate = routing.kind === 'prepare' && routing.actionId === deploymentActionIds.DEPLOYMENT_DEPLOY_ACTION_ID_V1;
        if (proof.path === '/v1/features/authenticated'
            || (preparesCandidate ? isAccountEncryptionCurrentnessHttpRead(proof) : proof.path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)) return true;
    }
    const environmentRead = DeploymentEnvironmentGetInputV1Schema.safeParse(proof.routeInput);
    if (!native && environmentRead.success && environmentRead.data.serverId === input.serverId && environmentRead.data.environmentId === input.environmentId
        && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, environmentRead.data))
        return { metadataRead: { environmentId: input.environmentId, contentCustody: true } };
    const environment = await tx.deploymentEnvironment.findUnique({ where: { id: input.environmentId },
        select: { projectSourceId: true, contentArtifactId: true } });
    if (!environment) return false;
    if (!native && matchesDeclaredRead(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId: input.serverId, sourceId: environment.projectSourceId })) return true;
    const readLineage = async () => {
        const links = await tx.deploymentTargetLink.findMany({ where: { environmentId: input.environmentId, role: 'runtime' },
            select: { id: true, environmentId: true, predecessorTargetLinkId: true, contentArtifactId: true, activeDeploymentId: true,
                createdAt: true, deletedAt: true, detachedAt: true, state: true, targetKind: true } });
        const headers = links.map(link => ({ ...link, predecessorTargetLinkId: link.predecessorTargetLinkId ?? undefined,
            createdAtMs: link.createdAt.getTime(), deletedAtMs: link.deletedAt?.getTime(), detachedAtMs: link.detachedAt?.getTime() }));
        const selected = headers.find(link => link.id === input.targetLinkId);
        const lineage = selected ? getDeploymentTargetLinkLineageV1(selected, headers) : new Set<string>();
        return { links: headers, lineage, selected };
    };
    let lineageRead: ReturnType<typeof readLineage> | undefined;
    const getLineage = () => lineageRead ??= readLineage();
    if (native) {
        const deploymentId = native.restorationForDeploymentId ?? native.sourceDeploymentId;
        const receiptInput = DeploymentReceiptGetInputV1Schema.safeParse(proof.routeInput);
        const metadata = receiptInput.success && receiptInput.data.serverId === input.serverId
            && receiptInput.data.environmentId === input.environmentId && receiptInput.data.deploymentId === deploymentId
            && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, receiptInput.data);
        const artifactId = readArtifactId(proof.path);
        if (!metadata && !artifactId) return false;
        let receipt: { contentArtifactId: string | null } | null = null;
        for (const linkChunk of portableQueryChunks({ values: [...(await getLineage()).lineage], bindingsPerValue: 1, fixedBindings: 4 })) {
            receipt = await tx.deployment.findFirst({ where: { id: deploymentId, environmentId: input.environmentId,
                targetLinkId: { in: [...linkChunk] } }, select: { contentArtifactId: true } });
            if (receipt) break;
        }
        if (!receipt) return false;
        return metadata ? { metadataRead: { environmentId: input.environmentId, deploymentId, contentCustody: true } }
            : artifactId === receipt.contentArtifactId;
    }
    const parent = routing.kind === 'review' || routing.kind === 'prepare' ? null : await tx.deployment.findUnique({ where: { id: routing.deploymentId }, select: { id: true, promotedFromDeploymentId: true, rollbackOfDeploymentId: true } });
    const promotedFromDeploymentId = parent && 'promotedFromDeploymentId' in parent && typeof parent.promotedFromDeploymentId === 'string'
        ? parent.promotedFromDeploymentId : null;
    const promotionReceipt = routing.kind !== 'prepare' && routing.kind !== 'teardown' && routing.promotion
        && (routing.kind === 'review' || promotedFromDeploymentId === routing.promotion.sourceDeploymentId)
        ? await tx.deployment.findFirst({ where: {
            id: routing.promotion.sourceDeploymentId, environmentId: routing.promotion.sourceEnvironmentId,
            ...(routing.kind === 'review' ? { state: { in: ['succeeded', 'running_unverified'] } } : {}),
        }, select: { id: true, environmentId: true, contentArtifactId: true,
            environment: { select: { projectSourceId: true } } } }) : null;
    // Promote reopens its selected source metadata during finite child work.
    // Accepted work derives that source from the stored parent, never another request tuple.
    if (promotionReceipt && environmentRead.success && environmentRead.data.serverId === input.serverId
        && environmentRead.data.environmentId === promotionReceipt.environmentId
        && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, environmentRead.data))
        return { metadataRead: { environmentId: promotionReceipt.environmentId, contentCustody: true } };
    // Preparation reconstructs member versions from the same runtime history that execution and retention consume.
    // A native rollback review may also reopen a capture retained by a successful join of its selected release.
    const reviewScope = routing.kind === 'review' ? await getLineage() : null;
    const reviewLink = reviewScope?.selected;
    const rollbackSelection = admittedChild && routing.kind === 'review'
        && routing.actionId === deploymentActionIds.DEPLOYMENT_ROLLBACK_ACTION_ID_V1
        && reviewLink?.targetKind === 'ownServer' ? routing.input.deploymentId : undefined;
    const rollbackLinks = rollbackSelection && reviewLink && reviewScope
        ? [...getDeploymentTargetLinkCustodyLineageV1(reviewLink, reviewScope.links)] : [];
    const rollbackCaptureWhere = rollbackSelection ? ({
        operation: 'deploy', predecessorDeploymentId: rollbackSelection,
        state: { in: ['succeeded', 'running_unverified'] },
    } satisfies Prisma.DeploymentWhereInput) : undefined;
    const sourceCustodyRead = routing.kind === 'prepare' || routing.kind === 'retention' || routing.kind === 'member'
        || routing.kind === 'build' || routing.kind === 'teardown';
    if (sourceCustodyRead || rollbackCaptureWhere) {
        const list = DeploymentReceiptListInputV1Schema.safeParse(proof.routeInput);
        if (list.success && list.data.serverId === input.serverId && list.data.environmentId === input.environmentId
            && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, list.data)) {
            // Archive retirement reads live references: retention, and a member's Environment Delete step.
            const liveReferences = routing.kind === 'retention' || routing.kind === 'teardown'
                && admittedChild?.acceptedReceipt !== undefined && isDeploymentEnvironmentRemoval(admittedChild.acceptedReceipt);
            if (sourceCustodyRead) return { metadataRead: { environmentId: input.environmentId, contentCustody: true,
                ...(liveReferences ? { liveReferences: true as const } : {}) } };
            if (list.data.attemptsOnly && !list.data.inProgressOnly && list.data.teardownRequestKey === undefined && rollbackCaptureWhere) {
                return { metadataRead: { environmentId: input.environmentId, contentCustody: true,
                    receiptHistoryWhere: { ...rollbackCaptureWhere, targetLinkId: { in: rollbackLinks } } } };
            }
        }
    }
    const receiptIds = [...new Set([parent?.id, parent?.rollbackOfDeploymentId, promotedFromDeploymentId,
        ...(routing.kind === 'review' ? [routing.input.deploymentId, reviewScope?.selected?.activeDeploymentId] : []),
        ...(routing.kind === 'member' ? [routing.selectedDeploymentId] : [])].filter((id): id is string => !!id))];
    const hasDeploymentInLineage = async (
        lineageIds: readonly string[],
        whereExtra: Readonly<Record<string, unknown>>,
    ): Promise<boolean> => {
        for (const linkChunk of portableQueryChunks({ values: lineageIds, bindingsPerValue: 1, fixedBindings: 10 })) {
            const matched = await tx.deployment.findFirst({
                where: { ...whereExtra, targetLinkId: { in: [...linkChunk] } },
                select: { id: true },
            });
            if (matched !== null) return true;
        }
        return false;
    };
    const receiptRead = DeploymentReceiptGetInputV1Schema.safeParse(proof.routeInput);
    const sourceReceipt = (sourceCustodyRead || rollbackCaptureWhere) && receiptRead.success
        && receiptRead.data.environmentId === input.environmentId && !receiptIds.includes(receiptRead.data.deploymentId)
        && await hasDeploymentInLineage(sourceCustodyRead ? [...(await getLineage()).lineage] : rollbackLinks, {
            ...rollbackCaptureWhere,
            id: receiptRead.data.deploymentId,
            environmentId: input.environmentId,
        });
    if (receiptRead.success && receiptRead.data.serverId === input.serverId && (sourceReceipt
        || promotionReceipt?.id === receiptRead.data.deploymentId && promotionReceipt.environmentId === receiptRead.data.environmentId
        || receiptIds.includes(receiptRead.data.deploymentId) && (!reviewScope
            || receiptRead.data.environmentId === input.environmentId && await hasDeploymentInLineage(
                [...reviewScope.lineage],
                { id: receiptRead.data.deploymentId, environmentId: input.environmentId, state: { in: ['succeeded', 'running_unverified'] } },
            ))) && matchesDeclaredRead(deploymentActionIds.DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, receiptRead.data))
        return { metadataRead: { environmentId: promotionReceipt?.id === receiptRead.data.deploymentId
            ? promotionReceipt.environmentId : input.environmentId,
            deploymentId: receiptRead.data.deploymentId, contentCustody: true } };
    const artifactId = readArtifactId(proof.path);
    if (!artifactId) return false;
    // Review reopens the exact replacement Environment content captured in the
    // signed promotion packet, alongside its selected same-Source receipt.
    if (promotionReceipt && routing.kind === 'review' && admittedChild
        && promotionReceipt.environment.projectSourceId === environment.projectSourceId
        && routing.promotion?.destinationContent.contentArtifactId === artifactId
        && await isDeploymentCandidatePublicationHttpPurposeInTx(tx, admittedChild.binding, routing.actionId, proof)) return true;
    if (promotionReceipt?.contentArtifactId === artifactId) return true;
    if ((routing.kind !== 'prepare' && artifactId === routing.input.contentArtifactId) || artifactId === environment.contentArtifactId) return true;
    const { links, lineage } = await getLineage();
    if (links.some(link => lineage.has(link.id) && link.contentArtifactId === artifactId)) return true;
    if ((sourceCustodyRead || rollbackCaptureWhere)
        && await hasDeploymentInLineage(sourceCustodyRead ? [...lineage] : rollbackLinks, {
            ...rollbackCaptureWhere,
            environmentId: input.environmentId, contentArtifactId: artifactId,
        })) return true;
    if (receiptIds.length === 0) return false;
    if (reviewScope) {
        return await hasDeploymentInLineage([...reviewScope.lineage], {
            id: { in: receiptIds },
            environmentId: input.environmentId,
            state: { in: ['succeeded', 'running_unverified'] },
            contentArtifactId: artifactId,
        });
    }
    return await tx.deployment.findFirst({ where: { id: { in: receiptIds },
        contentArtifactId: artifactId }, select: { id: true } }) !== null;
}

export async function isDeploymentChildHttpPurposeInTx(...args: Parameters<typeof readDeploymentChildHttpPurposeInTx>): Promise<boolean> {
    return Boolean(await readDeploymentChildHttpPurposeInTx(...args));
}
