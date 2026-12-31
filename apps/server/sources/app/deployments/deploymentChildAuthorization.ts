import { warn } from '@/utils/logging/log';
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import * as deploymentActionIds from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { DeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import { isDeploymentDomainRemoveActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { matchesDeploymentBackupSourcePrepareRootV1, matchesDeploymentCreateChildRequestKeyV1, matchesDeploymentDomainReviewRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { DeploymentStateV1Schema, getDeploymentTargetLinkLineageV1, isDeploymentRollbackSourceEligibleV1 } from '@happier-dev/deployments/contracts/v1';
import { type EnvironmentDomainSecretLaunchAdmissionV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { isDeploymentDomainDnsNativeAdmissionV1, isDeploymentDomainNativeAdmissionV1, type ExternalActionExecutionAuthorizationBindingV1,
    type ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { DeploymentChildExecutionProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Prisma } from '@prisma/client';
import { admitDeploymentMachinesInTx, canDeployDeploymentEnvironment, canPromoteToDeploymentEnvironment, canTeardownDeploymentEnvironment, projectDeploymentControllerPlacementFailure, type DeploymentAuthentication } from './deploymentAdmission';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { loadDeploymentEnvironmentInTx, loadDeploymentEnvironmentCustodyInTx, readCreatedDeploymentEnvironmentIdInTx } from './deploymentEnvironmentService';
import { admitDeploymentStoredContentInTx } from './deploymentStoredContent';
import { readActiveMachineAdmissionInTx, resolveMachineAdmissionInTx, resolveMachineAdmissionsWithPrincipalAccessInTx, resourceContentMatchesMode } from '@/app/machines/machineAccess';
import { readDeploymentAcceptedExecution, readAcceptedDeploymentReceiptInTx } from './deploymentAcceptedExecution';
import { readProjectSourceCustodyInTx, readProjectSourcesCustodyInTx } from '@/app/projects/sources/projectSourceService';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { deploymentChildEffectActionIdForRootV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readAcceptedDeploymentDomainInTx, hasCurrentDeploymentDomainCaptureInTx, hasCurrentTemporaryDeploymentDomainInTx, readDeploymentDomainCollectorPlacementInTx,
    type DeploymentDomainJobAdmission } from './deploymentDomainService';
import { readTemplateDeploymentEnvironmentIdInTx, readAdmittedCreateDeploymentEnvironmentCustodyInTx,
    readDeploymentPreparationEnvironmentIdInTx, readFailedDeploymentRolloutForRecoveryInTx,
    type DeploymentRolloutRecoveryAdmission } from './deploymentPreparationAuthorization';
import { deploymentTeardownMembershipAdmissionSchema, readDeploymentMembershipAdmissionInTx } from './deploymentMembershipService';
import { readDeploymentTargetAuthorizationInTx, readAdmittedDeploymentReadScopeInTx } from './deploymentReadAuthorization';
import type { DeploymentContentReference } from './deploymentStoredContent';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { projectManagedMachineReadForActor } from '@/app/machines/managed/managedRead';
import type { ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

export type DeploymentChildAdmission = Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1; routing: DeploymentChildRoutingV1;
    /** Captured placements from this request's single accepted-job lookup. */
    acceptedReceipt?: NonNullable<Awaited<ReturnType<typeof readAcceptedDeploymentReceiptInTx>>>;
    domainJob?: DeploymentDomainJobAdmission;
    /** Requester Use and the destination codec are admitted together once per child. */
    destinationCodecAdmission?: SocketRpcMachineAdmissionContextV1;
    /** Populated only after authentication verifies the captured controller's signature. */
    domainAdmission?: EnvironmentDomainSecretLaunchAdmissionV1;
    /** Exact read scope captured by the reviewed role bootstrap admission. */
    dataRoleArtifactContents?: readonly DeploymentContentReference[];
    /** Exact enrolled allocation admitted for this signed pre-restore snapshot child. */
    snapshotManagedMachine?: ManagedMachineReadV1;
    /** Exact failed-rollout recovery scope admitted once for this child packet. */
    rolloutRecovery?: DeploymentRolloutRecoveryAdmission;
}>;

export { isDeploymentPreparationMachineReadHttpPurposeInTx } from './deploymentPreparationAuthorization';

/** Consumers retain this request's admission instead of repeating the job lookup. */
export async function readDeploymentChildAdmissionInTx(tx: Tx, binding: ExternalActionExecutionAuthorizationBindingV1,
    routing: DeploymentChildRoutingV1, authentication: DeploymentAuthentication = {},
    admittedReadContinuation?: true, reviewedChild?: ReviewedActionChildHttpProofV1,
): Promise<DeploymentChildAdmission | ActionExecuteFailure | null> {
    if (deploymentChildEffectActionIdForRootV1(binding.actionId, binding.deploymentPreparationAdmission, routing.actionId) !== routing.actionId
        || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId
        || routing.input.serverId !== binding.serverIdentityId
        || binding.environmentId !== undefined && binding.environmentId !== (routing.kind === 'domain' && routing.observeTopology
            ? routing.observeTopology.environmentId : routing.input.environmentId)) return null;
    const recovery = routing.actionId === deploymentActionIds.DEPLOYMENT_ROLLBACK_ACTION_ID_V1
        && binding.actionId !== routing.actionId;
    const rolloutRecovery = recovery
        ? await readFailedDeploymentRolloutForRecoveryInTx(tx, binding, reviewedChild) ?? undefined
        : undefined;
    if (recovery && (!rolloutRecovery || !('contentArtifactId' in routing.input)
        || routing.input.contentArtifactId !== rolloutRecovery.scope.contentArtifactId)) return null;
    if (rolloutRecovery && routing.kind === 'review') {
        if (rolloutRecovery.rollout.targetLinkId !== routing.input.targetLinkId
            || rolloutRecovery.rollout.predecessorDeploymentId !== routing.input.deploymentId
            || routing.input.requestKey !== `${deploymentActionIds.DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1}:${rolloutRecovery.rollout.id}`) return null;
    }
    const nativeAdmission = binding.deploymentNativeAdmission;
    const renewal = isDeploymentDomainNativeAdmissionV1(nativeAdmission) ? nativeAdmission.certificateRenewal : undefined;
    if (renewal || routing.kind === 'domain' && routing.projection === 'certificateRenewal') {
        if (!renewal || !isDeploymentDomainNativeAdmissionV1(nativeAdmission)
            || routing.kind !== 'domain' || routing.projection !== 'certificateRenewal'
            || nativeAdmission.actionId !== routing.actionId || nativeAdmission.domainId !== routing.input.domainId
            || nativeAdmission.environmentId !== routing.input.environmentId
            || renewal.expectedDomainRevision !== routing.expectedDomainRevision) return null;
    }
    if (routing.kind === 'domain' && routing.observeTopology) {
        if (routing.actionId !== deploymentActionIds.DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1 || !routing.capture.desired
            || routing.input.environmentId !== routing.observeTopology.environmentId) return null;
        const acceptedReceipt = await readAcceptedDeploymentReceiptInTx(tx, binding, {
            ...routing.observeTopology, installationId: binding.installationId,
        }, { cancelRequestedAt: null, state: { in: ['queued', 'running'] },
            environment: { deletedAt: null }, targetLink: { deletedAt: null, detachedAt: null } });
        if (!acceptedReceipt || !await hasCurrentDeploymentDomainCaptureInTx(tx, { ...routing.input,
            expectedDomainRevision: routing.expectedDomainRevision, capture: routing.capture })) return null;
        return { binding, routing, acceptedReceipt };
    }
    if (routing.kind === 'domainDns') {
        const native = binding.deploymentNativeAdmission;
        if (!isDeploymentDomainDnsNativeAdmissionV1(native)) return null;
        const { kind: _kind, actionId: _actionId, temporaryOriginMachineId, ...admitted } = native;
        const { serverId: _serverId, ...selected } = routing.input;
        if (!sameStrictJsonValue(admitted, selected) || temporaryOriginMachineId !== undefined
            && temporaryOriginMachineId !== routing.machineId) return null;
    } else if (isDeploymentDomainDnsNativeAdmissionV1(binding.deploymentNativeAdmission)) return null;
    if (routing.kind === 'snapshot') {
        const native = binding.deploymentNativeAdmission;
        if (native?.kind !== 'restore' || native.mode !== 'confirm' || native.snapshot === false
            || native.environmentId !== routing.input.environmentId || native.targetLinkId !== routing.input.targetLinkId
            || native.machineId !== routing.input.machineId || native.installationId !== routing.input.installationId
            || native.prepareOperationId !== routing.input.prepareOperationId || native.expectedRevision !== routing.input.expectedRevision) return null;
        const row = await tx.managedMachine.findFirst({ where: { id: routing.managedId,
            homeId: binding.serverIdentityId, enrolledMachineId: native.machineId,
            controllerMachineId: routing.machineId, controllerInstallationId: routing.installationId,
            intentRevision: routing.intentRevision } });
        return row ? { binding, routing, snapshotManagedMachine: projectManagedMachineReadForActor(row,
            projectManagedMachine(row), binding.accountId) } : null;
    }
    if (routing.kind === 'domainReview' && !matchesDeploymentDomainReviewRoutingV1(routing, binding)) return null;
    if (routing.kind === 'domainDns' && admittedReadContinuation) return { binding, routing };
    if (routing.kind === 'serviceCopies') {
        const { environmentId, service, copies, expectedRevision } = routing.input;
        if (!sameStrictJsonValue(binding.deploymentNativeAdmission,
            { kind: 'serviceCopies', actionId: routing.actionId, environmentId, service, copies, expectedRevision })) return null;
        if (admittedReadContinuation) return { binding, routing };
        const target = await tx.deploymentTargetLink.findFirst({ where: {
            id: routing.targetLinkId, environmentId, role: 'runtime', targetKind: 'ownServer', deletedAt: null,
            detachedAt: null, activeDeploymentId: routing.deploymentId,
            environment: { deletedAt: null, runtimeTargetLinkId: routing.targetLinkId },
            machines: { some: { machineId: routing.machineId, installationId: routing.installationId, state: 'active' } },
        }, select: { id: true } });
        if (!target) return null;
        const destination = await resolveMachineAdmissionInTx(tx, { actorAccountId: binding.accountId,
            machineId: routing.machineId, requiredRole: 'use' });
        if (destination.kind !== 'admitted' || destination.installationId !== routing.installationId) return null;
        const { kind: _kind, ...destinationCodecAdmission } = destination;
        return { binding, routing, destinationCodecAdmission };
    }
    if (routing.kind === 'dataRole') {
        // The receiver signs the already admitted finite effect. Only content
        // membership is read here; requester permission is not admitted again.
        if (admittedReadContinuation) {
            const scope = await readAdmittedDeploymentReadScopeInTx(tx, {
                environmentId: routing.input.environmentId, targetLinkId: routing.targetLinkId, deploymentId: routing.deploymentId,
            });
            return scope ? { binding, routing, dataRoleArtifactContents: [
                ...scope.artifactContents, ...(routing.candidateContent ? [routing.candidateContent] : []),
            ] } : null;
        }
        const loaded = await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId,
            routing.input.environmentId, authentication);
        if (!loaded.ok || !loaded.admission.canManage || loaded.row.deletedAt
            || loaded.row.revision !== routing.input.expectedRevision) return null;
        if (loaded.row.controllerMachineId !== binding.machineId) {
            return projectDeploymentControllerPlacementFailure(loaded.row.controllerMachineId);
        }
        const selected = await readDeploymentTargetAuthorizationInTx(tx, loaded.row, {
            actionId: deploymentActionIds.DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, environmentId: routing.input.environmentId,
            deploymentId: routing.deploymentId,
            targetLinkId: routing.targetLinkId, machineId: routing.machineId, installationId: routing.installationId });
        if (!selected?.ok) return null;
        const { principalAccess, admissions } = await resolveMachineAdmissionsWithPrincipalAccessInTx(tx, {
            actorAccountId: binding.accountId,
            principal: loaded.admission.owner,
            machineIds: [binding.machineId, routing.machineId],
            requiredRole: 'use',
        });
        const controller = admissions.get(binding.machineId);
        const destination = admissions.get(routing.machineId);
        if (!principalAccess.get(binding.machineId) || !principalAccess.get(routing.machineId)
            || controller?.kind !== 'admitted' || controller.installationId !== binding.installationId
            || destination?.kind !== 'admitted' || destination.installationId !== routing.installationId) {
            return null;
        }
        if (routing.candidateContent && await admitDeploymentStoredContentInTx(tx, binding.accountId,
            loaded.admission.owner, routing.candidateContent, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'read')) return null;
        const { kind: _kind, ...destinationCodecAdmission } = destination;
        return { binding, routing, destinationCodecAdmission };
    }
    if (routing.kind === 'domain' && routing.actionId !== deploymentActionIds.DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1) {
        if (routing.actionOperationId === undefined) return null;
        const domainJob = await readAcceptedDeploymentDomainInTx(tx, binding, {
            ...routing.input, expectedDomainRevision: routing.expectedDomainRevision, actionOperationId: routing.actionOperationId, capture: routing.capture });
        return domainJob ? { binding, routing, domainJob } : null;
    }
    if (routing.kind === 'domainDiscover' && routing.actionId === deploymentActionIds.DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1 && routing.input.membershipDeploymentId) {
        const admitted = await readDeploymentMembershipAdmissionInTx(tx, binding, routing.input);
        if (!admitted) return null;
        if (admitted.members.some(member => member.machineId === routing.machineId
            && member.installationId === routing.installationId)) return { binding, routing };
        if (admitted.link.environmentId === routing.input.environmentId) {
            const environment = await tx.deploymentEnvironment.findFirst({
                where: { id: routing.input.environmentId },
                select: { id: true, edgeMachineId: true, telemetryMachineId: true },
            });
            if (environment?.edgeMachineId === routing.machineId) return { binding, routing };
            if (routing.input.telemetryMachineId && environment?.telemetryMachineId === routing.input.telemetryMachineId) {
                const collector = await readDeploymentDomainCollectorPlacementInTx(tx, routing.input.telemetryMachineId);
                if (collector?.machineId === routing.machineId && collector.installationId === routing.installationId) {
                    const destination = await resolveMachineAdmissionInTx(tx, { actorAccountId: binding.accountId,
                        machineId: routing.machineId, requiredRole: 'use' });
                    if (destination.kind !== 'admitted' || destination.installationId !== routing.installationId) return null;
                    const { kind: _kind, ...destinationCodecAdmission } = destination;
                    return { binding, routing, destinationCodecAdmission };
                }
            }
        }
        return null;
    }
    if (routing.kind === 'domainTemporary' && (admittedReadContinuation
        || routing.actionId !== deploymentActionIds.DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1)) {
        return await hasCurrentTemporaryDeploymentDomainInTx(tx, binding, routing) ? { binding, routing } : null;
    }
    const retainedReview = routing.kind === 'review' && admittedReadContinuation === true;
    const rolloutRecoveryField = rolloutRecovery ? { rolloutRecovery } : {};
    const current = await isCurrentDeploymentChildRoutingInTx(tx, binding, routing, authentication, retainedReview,
        rolloutRecovery?.scope.contentArtifactId);
    if (current === null || current === false) return null;
    if (typeof current !== 'boolean') {
        return 'ok' in current ? current : { binding, routing, acceptedReceipt: current, ...rolloutRecoveryField };
    }
    if (retainedReview) return { binding, routing, ...rolloutRecoveryField };
    // These destinations are selected after mint. Source custody alone never grants the requester Use.
    const destination = await resolveMachineAdmissionInTx(tx, { actorAccountId: binding.accountId,
        machineId: routing.machineId, requiredRole: 'use' });
    if (destination.kind !== 'admitted' || destination.installationId !== routing.installationId) return null;
    const { kind: _kind, ...destinationCodecAdmission } = destination;
    return { binding, routing, destinationCodecAdmission, ...rolloutRecoveryField };
}

export async function isCurrentDeploymentChildInTx(tx: Tx, binding: ExternalActionExecutionAuthorizationBindingV1,
    routing: DeploymentChildRoutingV1, authentication: DeploymentAuthentication = {},
): Promise<boolean> {
    const admitted = await readDeploymentChildAdmissionInTx(tx, binding, routing, authentication);
    return admitted !== null && !('ok' in admitted);
}

export type DeploymentChildMachineRead = Readonly<{
    machineId: string; installationId: string; actorAccountId: string; routing?: DeploymentChildRoutingV1;
    codecAdmission: SocketRpcMachineAdmissionContextV1;
    archiveOrigin?: DeploymentChildExecutionProofV1['archiveOrigin'];
}>;

type ArchiveLineageRow = Readonly<{
    id: string;
    environmentId: string;
    state: string;
    operation: string;
    rollbackOfDeploymentId: string | null;
    promotedFromDeploymentId: string | null;
    projectSourceId: string | null;
}>;

async function readArchiveOriginLineageInTx(
    tx: Tx,
    startDeploymentId: string,
    targetDeploymentId: string,
): Promise<ArchiveLineageRow[]> {
    const { sql, raw } = getActivePrismaRuntime();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'sqlite'));
    const q = dialect === 'mysql' ? '`' : '"';
    const col = (name: string) => raw(`${q}${name}${q}`);
    const depTbl = col('Deployment');
    const envTbl = col('DeploymentEnvironment');
    const basePath = dialect === 'mysql'
        ? raw(`CAST(CONCAT('|', d.${q}id${q}, '|') AS CHAR(4000))`)
        : raw(`CAST('|' || d.${q}id${q} || '|' AS TEXT)`);
    const nextPath = dialect === 'mysql'
        ? raw(`CONCAT(l.path, next_d.${q}id${q}, '|')`)
        : raw(`(l.path || next_d.${q}id${q} || '|')`);
    const noCycle = dialect === 'mysql'
        ? raw(`LOCATE(CONCAT('|', next_d.${q}id${q}, '|'), l.path) = 0`)
        : raw(`l.path NOT LIKE ('%|' || next_d.${q}id${q} || '|%')`);
    return tx.$queryRaw<ArchiveLineageRow[]>(sql`
        WITH RECURSIVE lineage AS (
            SELECT d.${col('id')}, d.${col('environmentId')}, d.${col('state')}, d.${col('operation')},
                d.${col('rollbackOfDeploymentId')}, d.${col('promotedFromDeploymentId')},
                ${basePath} AS path
            FROM ${depTbl} d
            WHERE d.${col('id')} = ${startDeploymentId}
            UNION ALL
            SELECT next_d.${col('id')}, next_d.${col('environmentId')}, next_d.${col('state')}, next_d.${col('operation')},
                next_d.${col('rollbackOfDeploymentId')}, next_d.${col('promotedFromDeploymentId')},
                ${nextPath} AS path
            FROM lineage l
            JOIN ${depTbl} next_d ON next_d.${col('id')} = CASE
                WHEN l.${col('operation')} = 'rollback' THEN l.${col('rollbackOfDeploymentId')}
                WHEN l.${col('operation')} = 'promote' THEN l.${col('promotedFromDeploymentId')}
                ELSE NULL
            END
            WHERE l.${col('id')} <> ${targetDeploymentId}
                AND ${noCycle}
        )
        SELECT l.${col('id')}, l.${col('environmentId')}, l.${col('state')}, l.${col('operation')},
            l.${col('rollbackOfDeploymentId')}, l.${col('promotedFromDeploymentId')},
            e.${col('projectSourceId')}
        FROM lineage l
        LEFT JOIN ${envTbl} e ON e.${col('id')} = l.${col('environmentId')}
    `);
}

/** Admitted native custody opens only its exact codec; key material keeps its own mode/readiness boundary. */
export async function readDeploymentChildMachineReadInTx(tx: Tx, admitted: DeploymentChildAdmission,
    machineId: string, authentication: DeploymentAuthentication = {},
    archiveOrigin?: DeploymentChildExecutionProofV1['archiveOrigin'],
): Promise<DeploymentChildMachineRead | null> {
    const { binding, routing } = admitted;
    if (!archiveOrigin && machineId === routing.machineId && admitted.destinationCodecAdmission) {
        return { machineId, installationId: admitted.destinationCodecAdmission.installationId,
            actorAccountId: binding.accountId, routing, codecAdmission: admitted.destinationCodecAdmission };
    }
    const accepted = admitted.acceptedReceipt ? readDeploymentAcceptedExecution(admitted.acceptedReceipt) : null;
    const capturedMachines = [{ machineId: routing.machineId, installationId: routing.installationId },
        accepted?.controller, accepted?.builder];
    if (routing.kind === 'domain' || routing.kind === 'domainTemporary' || routing.kind === 'domainDiscover' || routing.kind === 'domainReview' || routing.kind === 'domainDns'
        || routing.kind === 'snapshot' || routing.kind === 'dataRole' || admitted.acceptedReceipt && !archiveOrigin) {
        let selected = capturedMachines.find(machine => machine?.machineId === machineId);
        if (!selected && !archiveOrigin) {
            const collector = await readAcceptedLaunchCollectorInTx(tx, admitted);
            if (collector?.machine.machineId === machineId) selected = collector.machine;
        }
        if (archiveOrigin || !selected) return null;
        const machine = await tx.machine.findUnique({ where: { id: machineId }, select: withMachineContentSelect({ accountId: true, installationId: true,
            metadata: true, daemonState: true, dataEncryptionKey: true, operationProtocolCapabilities: true,
            revokedAt: true, replacedByMachineId: true, account: { select: { encryptionMode: true } } }) }).then(decodeMachineStoredContent);
        if (!machine || machine.installationId !== selected.installationId || machine.revokedAt || machine.replacedByMachineId) return null;
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(machine.account);
        if (mode.status !== 'ready' || !resourceContentMatchesMode(machine, mode.mode)) return null;
        // An encrypted computer compares these Teams with its owner's own list of who it is shared with.
        const admittedTeamIds = machineId === binding.machineId ? binding.admittedMachineTeamIds
            : machine.accountId === binding.accountId || mode.mode !== 'e2ee'
                || !supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, 'ownerShareAdmission') ? undefined
                : (await readActiveMachineAdmissionInTx(tx, { actorAccountId: binding.accountId, machineId }))?.admittedTeamIds;
        return { machineId, installationId: selected.installationId, actorAccountId: binding.accountId, routing,
            codecAdmission: { ...(admittedTeamIds ? { admittedTeamIds } : {}), actorAccountId: binding.accountId, machineId, installationId: selected.installationId,
                custodianAccountId: machine.accountId, role: 'use', encryptionMode: mode.mode } };
    }
    const candidateOrigin = archiveOrigin?.candidateFolder ? archiveOrigin : undefined;
    const preparation = routing.kind === 'prepare' || routing.kind === 'review' && !candidateOrigin;
    const rootAction = ActionIdSchema.safeParse(binding.actionId);
    const preparationScope = rootAction.success ? getActionSpec(rootAction.data).deploymentPreparationScope?.(binding) : undefined;
    const allocated = preparation && preparationScope?.environment === 'create'
        ? await readAdmittedCreateDeploymentEnvironmentCustodyInTx(tx, binding) : null;
    if (preparation && preparationScope?.environment === 'create' && !allocated) return null;
    const environment = allocated ? { ok: true as const, row: allocated.row, owner: allocated.owner } : preparation
        ? await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId, routing.input.environmentId, authentication)
        // The signed child already passed the accepted-receipt active-job lookup.
        // Withdrawal applies to new admission, not reads within this finite job.
        : await loadDeploymentEnvironmentCustodyInTx(tx, routing.input);
    if (!environment.ok) return null;
    let owner = 'admission' in environment ? environment.admission.owner : environment.owner;
    if (candidateOrigin) {
        if (routing.actionId !== deploymentActionIds.DEPLOYMENT_DEPLOY_ACTION_ID_V1
            || routing.kind !== 'review' && !(routing.kind === 'member' && routing.phase === 'activate')
            || candidateOrigin.environmentId !== routing.input.environmentId
            || candidateOrigin.deploymentId !== routing.input.contentArtifactId
            || machineId !== candidateOrigin.holderMachineId && machineId !== routing.machineId) return null;
        const { holderMachineId, holderInstallationId } = candidateOrigin;
        if (routing.kind === 'review') {
            // The child admitted the Artifact and receiving Machine. The Source
            // supplies the exact builder for this reviewed Environment revision.
            if (!admitted.destinationCodecAdmission || environment.row.revision !== routing.input.expectedRevision
                || environment.row.buildMachineId !== holderMachineId
                || !(await admitDeploymentMachinesInTx(tx, owner, [
                    { machineId: holderMachineId, installationId: holderInstallationId, role: 'build' },
                ])).ok) return null;
            if (machineId === routing.machineId) return { machineId, installationId: admitted.destinationCodecAdmission.installationId,
                actorAccountId: binding.accountId, routing, codecAdmission: admitted.destinationCodecAdmission, archiveOrigin: candidateOrigin };
        } else if (accepted?.builder?.machineId !== holderMachineId || accepted.builder.installationId !== holderInstallationId) {
            return null;
        }
    } else if (archiveOrigin) {
        if (routing.kind !== 'member' && routing.kind !== 'build' || routing.kind === 'member' && routing.phase === 'cleanup') return null;
        if (machineId !== archiveOrigin.holderMachineId && machineId !== routing.machineId) return null;
        const startDeploymentId = routing.kind === 'member' ? routing.selectedDeploymentId : routing.deploymentId;
        const lineageRows = await readArchiveOriginLineageInTx(tx, startDeploymentId, archiveOrigin.deploymentId);
        const byId = new Map(lineageRows.map(row => [row.id, row]));
        let deploymentId: string | null = startDeploymentId;
        let expectedEnvironmentId: string | undefined = routing.input.environmentId;
        const seen = new Set<string>();
        const walked: ArchiveLineageRow[] = [];
        let found = false;
        while (deploymentId) {
            if (seen.has(deploymentId)) return null;
            seen.add(deploymentId);
            const receipt = byId.get(deploymentId);
            if (!receipt || !receipt.projectSourceId
                || expectedEnvironmentId !== undefined && receipt.environmentId !== expectedEnvironmentId
                || receipt.id !== routing.deploymentId && !['succeeded', 'running_unverified'].includes(receipt.state)) return null;
            const promotedFrom = receipt.promotedFromDeploymentId;
            if (receipt.operation === 'rollback' ? !receipt.rollbackOfDeploymentId || promotedFrom !== null
                : receipt.operation === 'promote' ? !promotedFrom || receipt.rollbackOfDeploymentId !== null
                    : receipt.operation !== 'deploy' || receipt.rollbackOfDeploymentId !== null || promotedFrom !== null) return null;
            walked.push(receipt);
            if (receipt.id === archiveOrigin.deploymentId) {
                if (receipt.environmentId !== archiveOrigin.environmentId) return null;
                found = true;
                break;
            }
            deploymentId = receipt.operation === 'rollback' ? receipt.rollbackOfDeploymentId : promotedFrom;
            expectedEnvironmentId = receipt.operation === 'rollback' ? receipt.environmentId : undefined;
        }
        if (!found) return null;
        const uniqueProjectSourceIds = [...new Set(walked.map(row => row.projectSourceId!))];
        const custodies = await readProjectSourcesCustodyInTx(tx, uniqueProjectSourceIds);
        if (uniqueProjectSourceIds.some(sourceId => !custodies.has(sourceId))) return null;
        owner = custodies.get(walked.at(-1)!.projectSourceId!)!.owner;
        const capturedHolder = capturedMachines.some(machine => machine?.machineId === archiveOrigin.holderMachineId
            && machine.installationId === archiveOrigin.holderInstallationId);
        // A holder outside this job's captured placements is a new admission.
        if (!capturedHolder && !(await admitDeploymentMachinesInTx(tx, owner, [{ machineId: archiveOrigin.holderMachineId,
            installationId: archiveOrigin.holderInstallationId, role: 'target' }])).ok) return null;
    } else {
        // Origin-free reads are only the existing installed setup roles, not archive-holder discovery.
        const selected = preparation
            ? [routing.machineId, environment.row.controllerMachineId, environment.row.buildMachineId].includes(machineId)
            : capturedMachines.some(machine => machine?.machineId === machineId);
        if (!selected
            || preparation && !(await admitDeploymentMachinesInTx(tx,
                'admission' in environment ? environment.admission.owner : environment.owner,
                [{ machineId, role: 'target' }])).ok) return null;
    }
    const machine = await tx.machine.findUnique({ where: { id: machineId }, select: withMachineContentSelect({ accountId: true, installationId: true,
        metadata: true, daemonState: true, dataEncryptionKey: true,
        revokedAt: true, replacedByMachineId: true, account: { select: { encryptionMode: true } } }) }).then(decodeMachineStoredContent);
    if (!machine?.installationId || machine.revokedAt || machine.replacedByMachineId
        || archiveOrigin && machineId === archiveOrigin.holderMachineId
            && machine.installationId !== archiveOrigin.holderInstallationId
        || candidateOrigin && machineId === routing.machineId && machine.installationId !== routing.installationId) return null;
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(machine.account);
    if (mode.status !== 'ready' || !resourceContentMatchesMode(machine, mode.mode)) return null;
    const admittedCodec = preparation
        ? await resolveMachineAdmissionInTx(tx, { actorAccountId: binding.accountId, machineId, requiredRole: 'use' })
        : { kind: 'admitted' as const, actorAccountId: binding.accountId, machineId, installationId: machine.installationId,
            custodianAccountId: machine.accountId, role: 'use' as const, encryptionMode: mode.mode } satisfies SocketRpcMachineAdmissionContextV1 & Readonly<{ kind: 'admitted' }>;
    if (admittedCodec.kind !== 'admitted' || !admittedCodec.installationId) return null;
    const { kind: _kind, ...codecAdmission } = admittedCodec;
    return { machineId, installationId: admittedCodec.installationId, actorAccountId: binding.accountId, routing, codecAdmission,
        ...(archiveOrigin ? { archiveOrigin } : {}) };
}

/**
 * An accepted launch resolves its Environment's selected telemetry collector after admission. Only the collector
 * that Environment names now is added to the job's captured Machines, placed by the Source owner's Machine
 * admission (never the requester's). `domainPlacement` is where that collector's Domain captures live
 * (a deployment App's controller for an App collector).
 */
export async function readAcceptedLaunchCollectorInTx(tx: Tx, admitted: DeploymentChildAdmission) {
    const { routing } = admitted;
    if (!admitted.acceptedReceipt || routing.kind !== 'build' && routing.kind !== 'member') return null;
    const environment = await loadDeploymentEnvironmentCustodyInTx(tx, routing.input);
    const machineId = environment.ok ? environment.row.telemetryMachineId : null;
    if (!environment.ok || !machineId) return null;
    const placed = await admitDeploymentMachinesInTx(tx, environment.owner, [{ machineId, role: 'telemetry' }]);
    const machine = placed.ok ? placed.placements.get(machineId) : undefined;
    return machine ? { machine, domainPlacement: await readDeploymentDomainCollectorPlacementInTx(tx, machineId) } : null;
}

function deploymentDomainRevisionConflict(requiredFact: 'expectedRevision' | 'expectedTargetLinkRevision'): ActionExecuteFailure {
    const reason = requiredFact === 'expectedRevision' ? 'environment_revision_mismatch' : 'target_link_revision_mismatch';
    warn({ module: 'deployment-domain-child-admission', reason });
    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict',
        details: { reason, requiredFact, remedy: 'Refresh the Environment and review the Domain action again' } };
}

/** ActionSpec selects preparation custody; accepted jobs retain their captured admission. */
async function isCurrentDeploymentChildRoutingInTx(tx: Tx,
    binding: ExternalActionExecutionAuthorizationBindingV1, routing: Exclude<DeploymentChildRoutingV1, { kind: 'dataRole' | 'serviceCopies' | 'snapshot' }>,
    authentication: DeploymentAuthentication,
    retainedReview: boolean, recoveryContentArtifactId?: string,
): Promise<boolean | ActionExecuteFailure | Awaited<ReturnType<typeof readAcceptedDeploymentReceiptInTx>>> {
    if (routing.kind === 'domainTemporary') {
        const loaded = await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId,
            routing.input.environmentId, authentication);
        if (!loaded.ok || loaded.row.deletedAt) return false;
        if (loaded.row.controllerMachineId !== binding.machineId) return projectDeploymentControllerPlacementFailure(loaded.row.controllerMachineId);
        return hasCurrentTemporaryDeploymentDomainInTx(tx, binding, routing);
    }
    const rootAction = ActionIdSchema.safeParse(binding.actionId);
    const preparationScope = rootAction.success ? getActionSpec(rootAction.data).deploymentPreparationScope?.(binding) : undefined;
    if (routing.kind === 'domain' || routing.kind === 'domainDiscover' || routing.kind === 'domainReview' || routing.kind === 'domainDns') {
        if (preparationScope?.environment === 'template'
            && await readTemplateDeploymentEnvironmentIdInTx(tx, binding) !== routing.input.environmentId) return false;
        if (preparationScope?.environment === 'create'
            && (binding.deploymentPreparationAdmission?.operation !== 'create'
                || await readCreatedDeploymentEnvironmentIdInTx(tx, binding.accountId, binding.deploymentPreparationAdmission.requestKey)
                    !== routing.input.environmentId)) return false;
        const loaded = await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId,
            routing.input.environmentId, authentication);
        if (!loaded.ok || loaded.row.deletedAt) return false;
        if (loaded.row.controllerMachineId !== binding.machineId) {
            return projectDeploymentControllerPlacementFailure(loaded.row.controllerMachineId);
        }
        const selectedCollector = routing.kind === 'domainDiscover' ? routing.input.telemetryMachineId
            : routing.kind === 'domainReview' ? routing.telemetryMachineId : undefined;
        if (routing.kind === 'domain') {
            if (!await hasCurrentDeploymentDomainCaptureInTx(tx, { ...routing.input,
                expectedDomainRevision: routing.expectedDomainRevision, capture: routing.capture })) return false;
        } else {
            if (!loaded.admission.canManage || loaded.row.runtimeTargetLinkId !== routing.input.targetLinkId) return false;
            if (loaded.row.revision !== routing.input.expectedRevision) {
                return deploymentDomainRevisionConflict('expectedRevision');
            }
            if (routing.kind === 'domainDiscover' && isDeploymentDomainRemoveActionIdV1(routing.actionId) && !await tx.deploymentDomain.findFirst({ where: {
                id: routing.input.domainId, environmentId: loaded.row.id, targetLinkId: routing.input.targetLinkId,
                revision: routing.input.expectedDomainRevision, deletedAt: null,
                contentArtifactId: routing.input.contentArtifactId, contentHeaderVersion: routing.input.contentHeaderVersion,
                contentBodyVersion: routing.input.contentBodyVersion,
            }, select: { id: true } })) return false;
            const nativePreview = binding.deploymentNativeAdmission;
            const temporaryPreview = routing.kind === 'domainDns' && isDeploymentDomainDnsNativeAdmissionV1(nativePreview)
                && nativePreview.temporaryOriginMachineId !== undefined;
            const link = await tx.deploymentTargetLink.findFirst({ where: { id: routing.input.targetLinkId,
                environmentId: loaded.row.id, deletedAt: null, detachedAt: null, role: 'runtime', sourceKind: 'host', targetKind: 'ownServer' },
                select: { revision: true, machines: { where: { machineId: routing.machineId,
                    installationId: routing.installationId, ...(temporaryPreview ? { state: 'active' as const } : {}) }, select: { machineId: true } } } });
            if (selectedCollector && selectedCollector !== loaded.row.telemetryMachineId) return false;
            const collectorPlacement = selectedCollector
                ? await readDeploymentDomainCollectorPlacementInTx(tx, selectedCollector) : null;
            const collectorDestination = collectorPlacement?.machineId === routing.machineId
                && collectorPlacement.installationId === routing.installationId;
            if (selectedCollector && !collectorDestination && loaded.row.edgeMachineId !== routing.machineId) return false;
            if (!link || (temporaryPreview ? !link.machines.length
                : !link.machines.length && loaded.row.edgeMachineId !== routing.machineId && !collectorDestination
                    || routing.kind === 'domainDns' && loaded.row.edgeMachineId !== null && loaded.row.edgeMachineId !== routing.machineId)) return false;
            if (link.revision !== routing.input.expectedTargetLinkRevision) {
                return deploymentDomainRevisionConflict('expectedTargetLinkRevision');
            }
            if ('contentArtifactId' in routing.input && await admitDeploymentStoredContentInTx(tx, binding.accountId,
                loaded.admission.owner, routing.input, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, 'read')) return false;
        }
        const placements = await admitDeploymentMachinesInTx(tx, loaded.admission.owner, [
            { machineId: binding.machineId, installationId: binding.installationId, role: 'controller' },
            { machineId: routing.machineId, installationId: routing.installationId, role: 'target' },
            ...(selectedCollector ? [{ machineId: selectedCollector, role: 'telemetry' as const }] : []),
        ]);
        return placements.ok;
    }
    if (routing.kind === 'prepare' && routing.actionId === 'deployments.environments.update') {
        if (!matchesDeploymentBackupSourcePrepareRootV1(binding, routing)) return false;
        const loaded = await loadDeploymentEnvironmentCustodyInTx(tx, routing.input);
        if (!loaded.ok || loaded.row.deletedAt || loaded.row.controllerMachineId !== binding.machineId
            || loaded.row.buildMachineId !== routing.machineId || loaded.row.revision !== routing.input.expectedRevision
            || loaded.row.contentArtifactId !== routing.input.contentArtifactId
            || loaded.row.contentHeaderVersion !== routing.input.contentHeaderVersion
            || loaded.row.contentBodyVersion !== routing.input.contentBodyVersion) return false;
        return (await admitDeploymentMachinesInTx(tx, loaded.owner, [
            { machineId: routing.machineId, installationId: routing.installationId, role: 'build' },
        ])).ok;
    }
    if (routing.kind !== 'prepare' && routing.kind !== 'review')
        return readAcceptedDeploymentChildInTx(tx, binding, routing, recoveryContentArtifactId);
    if (preparationScope?.environment === 'template'
        && await readTemplateDeploymentEnvironmentIdInTx(tx, binding) !== routing.input.environmentId) return false;
    if (preparationScope?.environment === 'create' && routing.kind === 'review'
        && !matchesDeploymentCreateChildRequestKeyV1(binding, routing.input.requestKey)) return false;
    const allocated = preparationScope?.environment === 'create'
        ? await readAdmittedCreateDeploymentEnvironmentCustodyInTx(tx, binding) : null;
    if (preparationScope?.environment === 'create' && allocated?.row.id !== routing.input.environmentId) return false;
    if (retainedReview && !allocated && preparationScope?.environment !== 'template'
        && (binding.environmentId ?? binding.deploymentCandidatePublication?.environmentId) !== routing.input.environmentId) return false;
    const loaded = allocated ? { ok: true as const, row: allocated.row, owner: allocated.owner }
        : retainedReview ? await loadDeploymentEnvironmentCustodyInTx(tx, routing.input)
            : await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId, routing.input.environmentId, authentication);
    const preparesTeardown = routing.kind === 'prepare' && routing.actionId === deploymentActionIds.DEPLOYMENT_TEARDOWN_ACTION_ID_V1;
    if (!loaded.ok) return false;
    if (preparesTeardown) {
        if (!('admission' in loaded) || !canTeardownDeploymentEnvironment(loaded.admission, loaded.row)) return false;
    } else if (loaded.row.deletedAt
        || 'admission' in loaded && binding.environmentId === undefined && !canDeployDeploymentEnvironment(loaded.admission, loaded.row)
        || loaded.row.runtimeTargetLinkId !== routing.input.targetLinkId) return false;
    const owner = 'admission' in loaded ? loaded.admission.owner : loaded.owner;
    if (loaded.row.controllerMachineId !== binding.machineId) return false;
    const link = await tx.deploymentTargetLink.findFirst({ where: { id: routing.input.targetLinkId,
        environmentId: loaded.row.id, role: 'runtime', sourceKind: 'host', targetKind: 'ownServer',
        ...deploymentChildTargetAvailability(preparesTeardown) },
        select: { revision: true, activeDeploymentId: true, machines: { where: { machineId: routing.machineId },
            select: { installationId: true } } } });
    if (!link || link.revision !== (routing.kind === 'prepare' ? routing.expectedTargetLinkRevision : routing.input.expectedTargetLinkRevision)) return false;
    const member = link.machines.some(value => value.installationId === routing.installationId);
    const builder = loaded.row.buildMachineId === routing.machineId;
    if (routing.kind === 'prepare' ? preparesTeardown ? !member : !builder : !member && !builder) return false;
    // Before a receipt exists the exact signed review uses the admitted
    // placement and revision. Its new operands are admitted by the read owner.
    if (routing.kind === 'review' && retainedReview) return loaded.row.revision === routing.input.expectedRevision;
    if (!loaded.row.controllerMachineId) return false;
    const placements = await admitDeploymentMachinesInTx(tx, owner, [
        { machineId: loaded.row.controllerMachineId, role: 'controller',
            ...(loaded.row.controllerMachineId === binding.machineId ? { installationId: binding.installationId } : {}) },
        { machineId: routing.machineId, installationId: routing.installationId, role: routing.kind === 'prepare' && !preparesTeardown || !member ? 'build' : 'target' },
    ], undefined, preparesTeardown ? { teardownActorAccountId: binding.accountId } : undefined);
    if (!placements.ok) return false;
    if (routing.kind === 'prepare') return loaded.row.revision === routing.expectedRevision;
    if (routing.promotion) {
        const promotion = routing.promotion;
        if (!('admission' in loaded)) return false;
        const source = await loadDeploymentEnvironmentInTx(tx, binding.accountId, routing.input.serverId,
            promotion.sourceEnvironmentId, authentication, undefined,
            { projectSourceId: loaded.row.projectSourceId, admission: loaded.admission });
        if (!source.ok || !canDeployDeploymentEnvironment(source.admission, source.row)
            || !canPromoteToDeploymentEnvironment(source.row, loaded.row, loaded.admission)
            || !await tx.deployment.findFirst({ where: { id: promotion.sourceDeploymentId,
                environmentId: source.row.id,
                state: { in: ['succeeded', 'running_unverified'] } }, select: { id: true } })) return false;
    }
    if (routing.actionId === deploymentActionIds.DEPLOYMENT_ROLLBACK_ACTION_ID_V1) {
        if (!routing.input.deploymentId) return false;
        const selected = await tx.deployment.findFirst({ where: { id: routing.input.deploymentId,
            environmentId: loaded.row.id }, select: { state: true, targetLinkId: true } });
        if (!selected || !isDeploymentRollbackSourceEligibleV1(DeploymentStateV1Schema.parse(selected.state))) return false;
        const links = await tx.deploymentTargetLink.findMany({ where: { environmentId: loaded.row.id, role: 'runtime' },
            select: { id: true, environmentId: true, predecessorTargetLinkId: true } });
        const current = links.find(value => value.id === routing.input.targetLinkId);
        if (!current || !getDeploymentTargetLinkLineageV1({ ...current,
            predecessorTargetLinkId: current.predecessorTargetLinkId ?? undefined },
            links.map(value => ({ ...value, predecessorTargetLinkId: value.predecessorTargetLinkId ?? undefined })))
            .has(selected.targetLinkId)) return false;
    }
    return loaded.row.revision === routing.input.expectedRevision && !await admitDeploymentStoredContentInTx(tx,
        binding.accountId, owner, routing.input, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'read');
}

function deploymentChildTargetAvailability(teardown: boolean): Prisma.DeploymentTargetLinkWhereInput {
    return teardown ? { OR: [{ deletedAt: null }, { detachedAt: { not: null } }, { environment: { deletedAt: { not: null } } }] }
        : { deletedAt: null, detachedAt: null };
}

/** One relational lookup retains captured placements without reevaluating requester, Team or Source permission. */
async function readAcceptedDeploymentChildInTx(tx: Tx, binding: ExternalActionExecutionAuthorizationBindingV1,
    routing: Exclude<DeploymentChildRoutingV1, { kind: 'prepare' | 'review' | 'domain' | 'domainTemporary' | 'domainDiscover' | 'domainReview' | 'domainDns' | 'dataRole' | 'serviceCopies' | 'snapshot' }>,
    recoveryContentArtifactId?: string,
): ReturnType<typeof readAcceptedDeploymentReceiptInTx> {
    const member: Prisma.DeploymentTargetLinkWhereInput = { machines: { some: {
        machineId: routing.machineId, installationId: routing.installationId,
    } } };
    const builder: Prisma.DeploymentWhereInput = { acceptedBuildMachineId: routing.machineId,
        acceptedBuildInstallationId: routing.installationId };
    const link: Prisma.DeploymentTargetLinkWhereInput = { id: routing.input.targetLinkId,
        environmentId: routing.input.environmentId, role: 'runtime', sourceKind: 'host', targetKind: 'ownServer',
        revision: routing.kind === 'retention' ? routing.settledTargetLinkRevision : routing.input.expectedTargetLinkRevision,
        ...deploymentChildTargetAvailability(routing.kind === 'teardown') };
    const environment: Prisma.DeploymentEnvironmentWhereInput = routing.kind === 'teardown'
        ? {} : { deletedAt: null, runtimeTargetLinkId: routing.input.targetLinkId };
    if (routing.kind === 'member') {
        if (routing.phase === 'cleanup') {
            if (routing.selectedDeploymentId !== routing.deploymentId) return null;
            link.activeDeploymentId = null;
        } else if (routing.phase === 'restore' || routing.phase === 'observe') {
            link.activeDeploymentId = routing.selectedDeploymentId;
            link.activeDeployment = { environmentId: routing.input.environmentId, state: { in: ['succeeded', 'running_unverified'] } };
        } else if (routing.selectedDeploymentId !== routing.deploymentId) return null;
    }
    if (routing.kind === 'retention') {
        link.activeDeploymentId = routing.activeDeploymentId;
        // In-flight work holds retention until it settles. An outcome_unknown Receipt has no
        // natural end; the retention owner protects each release, source, archive and log it references.
        environment.deployments = { none: { state: { in: ['queued', 'running'] } } };
    }
    const custody: Prisma.DeploymentWhereInput = routing.kind === 'member' || routing.kind === 'teardown' ? { targetLink: member }
        : routing.kind === 'build' ? builder : { OR: [builder, { targetLink: member }] };
    const receipt = await readAcceptedDeploymentReceiptInTx(tx, binding, { deploymentId: routing.deploymentId,
        environmentId: routing.input.environmentId, actionOperationId: routing.actionOperationId,
        installationId: binding.installationId, ...(recoveryContentArtifactId ? { recoveryContentArtifactId } : {}) }, {
        targetLinkId: routing.input.targetLinkId, requestKey: routing.input.requestKey,
        cancelRequestedAt: null,
        contentArtifactId: routing.input.contentArtifactId,
        // Unknown teardown permits only evidence gathering, never another effect.
        state: { in: routing.kind === 'teardown' && routing.mode === 'observe' ? ['queued', 'running', 'outcome_unknown']
            : routing.kind !== 'retention' ? ['queued', 'running']
            : routing.activeDeploymentId === routing.deploymentId ? ['succeeded', 'running_unverified', 'failed'] : ['failed'] },
        ...(routing.kind === 'retention' ? { revision: routing.settledDeploymentRevision } : {}),
        environment, targetLink: link, AND: [custody],
    });
    if (receipt && routing.kind === 'teardown') {
        const selection = deploymentTeardownMembershipAdmissionSchema.safeParse(receipt.teardownProof);
        if (selection.success && !selection.data.admittedMachines.some(member =>
            member.machineId === routing.machineId && member.installationId === routing.installationId)) return null;
    }
    return receipt;
}
