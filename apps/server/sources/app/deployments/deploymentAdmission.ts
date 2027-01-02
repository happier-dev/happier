import { isDeploymentProductionPromotionPairV1 } from '@happier-dev/deployments/contracts/v1';
import type { z } from 'zod/mini';
import { DeploymentActionFailureV1Schema } from '@happier-dev/protocol';
import type { DeploymentMachinePlacementDiagnosticV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_MACHINE_INSTALLATION_REPLACED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
    DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { ProjectSourceV1, ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resolveProjectSourceAccessInTx, resolveProjectSourceAudienceInTx, resolveProjectSourcesAccessInTx,
    type ProjectSourceAccess, type ProjectSourceAccessResult } from '@/app/projects/sources/projectSourceService';
import { readAccountOwnedProjectSourceIdsInTx } from '@/app/projects/sources/projectSourceQuery';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveMachineAdmissionsInTx, resolveMachinePrincipalAccessForMachinesInTx, resolveMachineAdmissionsWithPrincipalAccessInTx } from '@/app/machines/machineAccess';
import { evaluateStoredMachineMaintenanceWindow } from '../machines/machineMaintenancePolicy';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import type { MaintenanceWindowEvaluationV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import type { Tx } from '@/storage/inTx';
import { readActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withActionFailureDiagnostic, type ActionFailureDiagnosticInput } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { log } from '@/utils/logging/log';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { deploymentEnvironmentPrincipalKeyV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import { readDeploymentEnvironmentPrincipals, type DeploymentEnvironmentPrincipalPurpose,
    type DeploymentEnvironmentPrincipalRow } from './deploymentEnvironmentDeployers';

type DeploymentActionFailure = z.infer<typeof DeploymentActionFailureV1Schema>;
// Shared resource admission never executes an unavailable native operation.
export type DeploymentFailure = DeploymentActionFailure & Readonly<{
    error: Exclude<DeploymentActionFailure['error'], 'unsupported_action'>;
}>;
// The Source owner's refusals, kept beside the public failure instead of on it: an admitted push reads which one it got.
const sourceUnavailableFailures = new WeakSet<DeploymentFailure>();
export function isDeploymentSourceUnavailable(failure: DeploymentFailure): boolean {
    return sourceUnavailableFailures.has(failure);
}
export type DeploymentAuthentication = Partial<TeamOperationAuthenticationContext>;

/** Scheduled/automated deployment operations respect Machine maintenanceWindowV1; interactive present-user operations are exempt. */
export function isAutomatedDeploymentOperation(
    authentication: DeploymentAuthentication,
    executionBinding?: Pick<ExternalActionExecutionAuthorizationBindingV1, 'workflowActionOrigin'>,
): boolean {
    return authentication.authenticationAuthority === 'account_automation'
        || executionBinding?.workflowActionOrigin !== undefined;
}

/** Hosted Environments belong to the Account that owns the Project Source. Its agents and tokens act within their own grant. */
export function isHostedDeploymentOwner(owner: ProjectSourceOwnerV1, actorAccountId: string): boolean {
    return owner.kind === 'account' && owner.accountId === actorAccountId;
}

/** A hosted Environment has no controller Machine: its owner's requests deploy it from whichever Machine they run on. */
export function isHostedDeploymentByOwner(environment: Readonly<{ controllerMachineId: string | null }>, owner: ProjectSourceOwnerV1,
    actorAccountId: string, actionId: string): boolean {
    return environment.controllerMachineId === null && isHostedDeploymentOwner(owner, actorAccountId)
        && (actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1);
}

/** Private broker effects and hosted credential checks need the present Account that owns the Project Source. */
export function canAdmitHostedDeployment(owner: ProjectSourceOwnerV1, actorAccountId: string,
    authentication: DeploymentAuthentication,
): boolean {
    return isHostedDeploymentOwner(owner, actorAccountId) && authentication.authenticationAuthority === 'present_user';
}
export function canAdmitHostedTeamDeployment(authentication: DeploymentAuthentication): boolean {
    return authentication.authenticationAuthority === 'present_user';
}

/** A Team manager must personally request server-authored content at creation. */
export function canCreateHostedDeploymentEnvironment(
    admission: DeploymentSourceAdmission, actorAccountId: string, authentication: DeploymentAuthentication,
    hasPreparedContent: boolean,
): boolean {
    if (!admission.canManage) return false;
    return admission.owner.kind === 'team'
        ? !hasPreparedContent && canAdmitHostedTeamDeployment(authentication)
        : isHostedDeploymentOwner(admission.owner, actorAccountId);
}

/** Private diagnostics use one safe projector and sink without widening the public refusal. */
export function deploymentFailure<TError extends Extract<DeploymentActionFailure['error'], 'deployment_invalid' | 'deployment_unavailable' | 'deployment_access_denied' | 'deployment_conflict' | 'deployment_cancel_too_late' | 'deployment_content_unavailable' | 'public_origin_unavailable' | 'deployment_teardown_required' | 'machine_unavailable' | 'unsupported_action' | 'client_required' | 'team_authentication_required'>>(
    error: TError, diagnostic?: ActionFailureDiagnosticInput,
): Readonly<{ ok: false; error: TError }> {
    const failure = { ok: false as const, error };
    return diagnostic ? withActionFailureDiagnostic(failure, diagnostic, safeDiagnostic => {
        // The secret-launch route records data-role diagnostics with its request identity.
        if (!diagnostic.phase.startsWith('deployment.secret_launch.data_role.')) {
            log({ module: 'deployments', errorCode: error, diagnostic: safeDiagnostic });
        }
    }) : failure;
}

/** One placement refusal shape: credential_scope_denied carrying the deciding owner's next Action. */
function projectDeploymentPlacementRefusal(details: Readonly<{ reason: string; requiredFact: string; remedy: string; machineId?: string; actionIds?: readonly string[] }>,
    phase: string, causeCode = 'credential_scope_denied'): ActionExecuteFailure {
    return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', details,
        failureCause: readActionFailureCauseV1({ phase: phase, errorClass: 'Error', errorCode: causeCode, httpStatus: null }) };
}
/** The root ran on another Machine than the Environment's recorded controller; callers never select a replacement. */
export function projectDeploymentControllerPlacementFailure(controllerMachineId: string | null): ActionExecuteFailure {
    if (!controllerMachineId) return projectDeploymentPlacementRefusal({ reason: 'controller_placement_mismatch',
        requiredFact: 'controllerMachineId', remedy: 'Choose a controller Machine to run this action' }, 'deployment.controller.placement');
    return projectDeploymentPlacementRefusal({ reason: 'controller_placement_mismatch', requiredFact: `controllerMachineId=${controllerMachineId}`,
        remedy: `Run this action on Machine ${controllerMachineId}, or make that controller reachable, then retry` }, 'deployment.controller.placement');
}
/** A runtime member recorded under a retired installation of a still-current Machine: the remedy is its reinstall Actions. */
export function projectDeploymentRuntimeInstallationReplacedFailure(member: Readonly<{ machineId: string; retiredInstallationId: string }>): ActionExecuteFailure {
    return projectDeploymentPlacementRefusal({ reason: DEPLOYMENT_MACHINE_INSTALLATION_REPLACED_REASON_V1,
        requiredFact: `installationId=${member.retiredInstallationId}`, machineId: member.machineId,
        remedy: 'This Machine was reinstalled. Keep this Environment: link its runtime target to the Machine\'s current installation, save its secrets again, then deploy.',
        actionIds: DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1 },
    'deployment.runtime.machine_installation');
}
/** The requester may read this Environment, and it has no telemetry collector to read. */
export function projectDeploymentTelemetryNotSetUpFailure(): ActionExecuteFailure {
    return projectDeploymentPlacementRefusal({ reason: DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1, requiredFact: 'telemetryMachineId',
        remedy: 'Choose a Machine to keep this Environment’s telemetry.', actionIds: [DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1] },
    'deployment.telemetry.collector', DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1);
}
/** The Source owner principal cannot use the selected Machine (admitDeploymentMachinesInTx); other Machine failures stay bare. */
export function projectDeploymentSourceMachinePlacementFailure(failure: DeploymentFailure): ActionExecuteFailure | undefined {
    if (failure.error !== 'machine_unavailable' || failure.diagnostic?.reason !== 'source_machine_access_missing') return undefined;
    return projectDeploymentPlacementRefusal(failure.diagnostic, 'deployment.source.machine_placement');
}
export interface DeploymentSourceAdmission {
    readonly source: ProjectSourceV1;
    readonly owner: ProjectSourceOwnerV1;
    readonly canManage: boolean;
    readonly canDeployMember: boolean;
    readonly effectivePrincipals: readonly PrincipalRefV1[];
}

/** Deployment management belongs to the Source owner, independent of audience management grants. */
export function projectDeploymentSourceAdmission(read: ProjectSourceAccess): DeploymentSourceAdmission {
    return { source: read.source, owner: read.owner, canManage: read.canManageOwner, canDeployMember: read.canDeployMember,
        effectivePrincipals: read.effectivePrincipals };
}

/** The one selection rule shared by deployers and database editors: does the actor's live membership match a chosen principal? */
export function matchesDeploymentEnvironmentPrincipals(admission: DeploymentSourceAdmission,
    principals: readonly DeploymentEnvironmentPrincipalRow[] | undefined, purpose: DeploymentEnvironmentPrincipalPurpose,
): boolean {
    if (!principals) return false;
    const effective = new Set(admission.effectivePrincipals.map(deploymentEnvironmentPrincipalKeyV1));
    return readDeploymentEnvironmentPrincipals(principals, purpose).some(principal => effective.has(deploymentEnvironmentPrincipalKeyV1(principal)));
}

/** Who may act under one Environment people mode (shared by deployers and editors). */
function admitsDeploymentEnvironmentPeople(admission: DeploymentSourceAdmission, mode: string,
    principals: readonly DeploymentEnvironmentPrincipalRow[] | undefined, purpose: DeploymentEnvironmentPrincipalPurpose,
): boolean {
    return admission.canManage || (mode === 'members' && admission.canDeployMember)
        || (mode === 'chosen' && matchesDeploymentEnvironmentPrincipals(admission, principals, purpose));
}

/** Projection and new-effect admission share current Source authority and exact chosen relations. */
export function canDeployDeploymentEnvironment(admission: DeploymentSourceAdmission,
    environment: Readonly<{ deletedAt: Date | null; deployerMode: string; principals?: readonly DeploymentEnvironmentPrincipalRow[] }>,
): boolean {
    return !environment.deletedAt && admitsDeploymentEnvironmentPeople(admission, environment.deployerMode, environment.principals, 'deploy');
}

export async function readDeploymentDeployerCandidatesInTx(tx: Tx, source: DeploymentSourceAdmission['source']) {
    const accounts = await resolveProjectSourceAudienceInTx(tx, [source]);
    const candidates = new Map<string, DeploymentSourceAdmission>();
    for (const accountId of accounts) {
        const admitted = (await resolveProjectSourcesAccessInTx(tx, accountId, [source.id])).get(source.id);
        if (admitted?.ok) candidates.set(accountId, projectDeploymentSourceAdmission(admitted));
    }
    return candidates;
}

export function selectDeploymentEnvironmentDeployerIds(candidates: ReadonlyMap<string, DeploymentSourceAdmission>,
    environment: Parameters<typeof canDeployDeploymentEnvironment>[1]): string[] {
    return [...candidates].filter(([, admission]) => canDeployDeploymentEnvironment(admission, environment)).map(([id]) => id).sort();
}

/** Source members and admitted deployers may change issue status in an active Environment. */
export function projectDeploymentEnvironmentIssueAccess(admission: DeploymentSourceAdmission,
    environment: Parameters<typeof canDeployDeploymentEnvironment>[1],
): Readonly<{ deploy: boolean; changeIssueStatus: boolean }> {
    const deploy = canDeployDeploymentEnvironment(admission, environment);
    return { deploy, changeIssueStatus: !environment.deletedAt && (admission.canDeployMember || deploy) };
}

/** Production handoff is a deploy. Legacy promotion may also edit the destination definition. */
export function canPromoteToDeploymentEnvironment(
    source: Parameters<typeof isDeploymentProductionPromotionPairV1>[0],
    destination: Parameters<typeof isDeploymentProductionPromotionPairV1>[1] & Parameters<typeof canDeployDeploymentEnvironment>[1],
    admission: DeploymentSourceAdmission,
): boolean {
    return canDeployDeploymentEnvironment(admission, destination) && (destination.protection === 'production'
        ? isDeploymentProductionPromotionPairV1(source, destination)
        : source.id !== destination.id && admission.canManage);
}

/** Database editing (P3 M1): Off, or the same people choice and member predicate as deployers, over 'dataEdit' rows. */
export function canEditDeploymentEnvironmentData(admission: DeploymentSourceAdmission,
    environment: Readonly<{ deletedAt: Date | null; dataEditorMode: string; principals?: readonly DeploymentEnvironmentPrincipalRow[] }>,
): boolean {
    return !environment.deletedAt && environment.dataEditorMode !== 'off'
        && admitsDeploymentEnvironmentPeople(admission, environment.dataEditorMode, environment.principals, 'dataEdit');
}

/** One answer to a change of an Environment: only somebody who may manage it learns that it was removed. */
export function refuseDeploymentEnvironmentChange(admission: Pick<DeploymentSourceAdmission, 'canManage'>,
    environment: Readonly<{ deletedAt: Date | null }>,
) {
    if (!admission.canManage) return deploymentFailure('deployment_access_denied');
    return environment.deletedAt ? deploymentFailure('deployment_content_unavailable') : null;
}

/** Removed Environments retain resources that only their current Source manager may tear down. */
export function canTeardownDeploymentEnvironment(admission: DeploymentSourceAdmission,
    environment: Parameters<typeof canDeployDeploymentEnvironment>[1],
): boolean {
    return environment.deletedAt ? admission.canManage : canDeployDeploymentEnvironment(admission, environment);
}

/** The Source is the only workload authority, independent of creator and audience ordering. */
export async function resolveDeploymentEnvironmentAdmissionInTx(tx: Tx, actorAccountId: string,
    input: Readonly<{ serverId: string; projectSourceId: string; includeDeletedSource?: boolean }>, authentication: DeploymentAuthentication = {},
): Promise<Readonly<{ ok: true; admission: DeploymentSourceAdmission }> | DeploymentFailure> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) return deploymentFailure('deployment_unavailable', { phase: 'deployment.source.admission.server', causeKind: 'server_mismatch' });
    // Existing Environments retain Source authority and identity after deletion.
    // New-Environment admission opts into the owner's active-only read instead.
    const read = await resolveProjectSourceAccessInTx(tx, actorAccountId, input.projectSourceId, authentication,
        { includeDeleted: input.includeDeletedSource !== false });
    return projectDeploymentSourceAdmissionRead(read);
}

export function projectDeploymentSourceAdmissionRead(read: ProjectSourceAccessResult | undefined):
    Readonly<{ ok: true; admission: DeploymentSourceAdmission }> | DeploymentFailure {
    if (read && !read.ok && read.failure.error === 'team_authentication_required') return {
        ok: false as const, error: 'team_authentication_required' as const,
        ...(read.failure.signInTeamId === undefined ? {} : { signInTeamId: read.failure.signInTeamId }),
    };
    if (!read?.ok) {
        const failure = deploymentFailure('deployment_unavailable', {
            phase: 'deployment.source.admission.read',
            causeKind: read?.failure.error === 'source_invalid' ? 'incomplete' : 'not_found',
        });
        if (read?.failure.error === 'source_unavailable') sourceUnavailableFailures.add(failure);
        return failure;
    }
    return { ok: true, admission: projectDeploymentSourceAdmission(read) };
}

/** The Account's personally owned Environments change eligibility with its lifecycle. */
export async function listAccountEnvironmentControllersInTx(tx: Tx, accountId: string): Promise<string[]> {
    const sources = await readAccountOwnedProjectSourceIdsInTx(tx, accountId);
    const controllers = new Set<string>();
    for (const projectSourceIds of portableQueryChunks({ values: sources.map(source => source.id), bindingsPerValue: 1 })) {
        const environments = await tx.deploymentEnvironment.findMany({
            where: { controllerMachineId: { not: null }, deletedAt: null, projectSourceId: { in: [...projectSourceIds] } },
            select: { controllerMachineId: true },
            distinct: ['controllerMachineId'],
        });
        for (const { controllerMachineId } of environments) {
            if (controllerMachineId) controllers.add(controllerMachineId);
        }
    }
    return [...controllers];
}

type DeploymentMachineRole = Extract<DeploymentFailure, { error: 'machine_unavailable' }>['role'];

/** Machine permission, revocation and replacement are decided by the current Machine owner. */
export async function admitDeploymentMachineInTx(tx: Tx, owner: ProjectSourceOwnerV1, machineId: string,
    role: DeploymentMachineRole, installationId?: string,
): Promise<DeploymentFailure | null> {
    const placement = await admitDeploymentMachinesInTx(tx, owner, [{ machineId, role, installationId }]);
    return placement.ok ? null : placement;
}

type DeploymentMachineInput = Readonly<{ machineId: string; installationId?: string; role?: DeploymentMachineRole }>;
const sourceMachineAccessMissing = { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
    remedy: 'share_machine_with_source_owner' } as const satisfies DeploymentMachinePlacementDiagnosticV1;

/** The first failed placement role owns the recovery diagnostic. */
export function deploymentMachineUnavailable(machineId: string, role: DeploymentMachineRole): Extract<DeploymentFailure, { error: 'machine_unavailable' }> {
    return { ok: false, error: 'machine_unavailable', role, machineIds: [machineId],
        nextActions: role === 'target' ? ['start', 'removeFromEnvironment'] : ['start', 'chooseAnother'] };
}

function unavailableDeploymentMachines(inputs: readonly DeploymentMachineInput[],
    diagnostic?: DeploymentMachinePlacementDiagnosticV1, effectAttempted?: false,
): DeploymentFailure | null {
    const first = inputs[0];
    if (!first) return null;
    const role = first.role ?? 'target';
    return { ...deploymentMachineUnavailable(first.machineId, role),
        machineIds: inputs.filter(input => (input.role ?? 'target') === role).map(input => input.machineId),
        ...(effectAttempted !== undefined ? { effectAttempted } : {}), ...(diagnostic ? { diagnostic } : {}) };
}

/** A copy restore that does not run on a source member runs on the person's own Machine only. The source backup
 * credential is sealed for, and delivered to, that one current installation; a Machine another Account holds never
 * receives it. The seal writer, its key read and the restore mint consume this one decision. */
export async function admitDeploymentCopyRestoreRecipientInTx(tx: Tx, actorAccountId: string,
    recipient: Readonly<{ machineId: string; installationId: string }>,
): Promise<Readonly<{ ok: true; machineId: string; installationId: string; publicKey: Uint8Array;
    xWingPublicKey: Uint8Array }> | DeploymentFailure> {
    const machine = await tx.machine.findUnique({ where: { id: recipient.machineId }, select: { accountId: true,
        installationId: true, installationMlDsa65PublicKey: true, installationXWingPublicKey: true, revokedAt: true, replacedByMachineId: true } });
    if (!machine || machine.accountId !== actorAccountId || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== recipient.installationId || !machine.installationMlDsa65PublicKey || !machine.installationXWingPublicKey) {
        return deploymentFailure('deployment_access_denied', { phase: 'deployment.copy_restore.recipient', causeKind: 'access_denied' });
    }
    return { ok: true, machineId: recipient.machineId, installationId: recipient.installationId, publicKey: machine.installationMlDsa65PublicKey,
        xWingPublicKey: machine.installationXWingPublicKey };
}

/** Definition writers require the person's actual Machine authority, not the Source's custody grant. */
export async function admitDeploymentDefinitionMachinesWithResultInTx(tx: Tx, actorAccountId: string, owner: ProjectSourceOwnerV1,
    placement: readonly DeploymentMachineInput[], selected?: readonly DeploymentMachineInput[],
): Promise<Readonly<{ ok: true; admissions: ReadonlyMap<string, MachineAdmission> }> | DeploymentFailure> {
    const requested = selected === undefined ? placement : [...placement, ...selected];
    if (requested.length === 0) return { ok: true, admissions: new Map() };
    const machineIds = [...new Set(requested.map(input => input.machineId))];
    // While one computer is replaced, others that are retired or no longer shared may stay in their roles.
    // A computer selected in any role still needs full custody, availability and actor authority.
    const retainedMachineIds = selected === undefined ? undefined : new Set(placement.map(input => input.machineId));
    for (const input of selected ?? []) retainedMachineIds?.delete(input.machineId);
    const { principalAccess: custody, admissions } = await resolveMachineAdmissionsWithPrincipalAccessInTx(tx, {
        actorAccountId, principal: owner, machineIds,
    });
    const inputs = requested.filter(({ machineId }) => {
        if (!retainedMachineIds?.has(machineId)) return true;
        const admission = admissions.get(machineId);
        return custody.get(machineId) && !(admission?.kind === 'denied' && admission.code === 'machine_unavailable');
    });
    const custodyFailure = unavailableDeploymentMachines(inputs.filter(input => !custody.get(input.machineId)), sourceMachineAccessMissing, false);
    if (custodyFailure) return custodyFailure;
    const failedMachines = inputs.filter(input => {
        const admission = admissions.get(input.machineId);
        return admission?.kind === 'denied' && admission.code === 'machine_unavailable'
            || admission?.kind === 'admitted' && input.installationId !== undefined && input.installationId !== admission.installationId;
    });
    const firstAdmission = failedMachines[0] ? admissions.get(failedMachines[0].machineId) : undefined;
    const machineFailure = unavailableDeploymentMachines(failedMachines,
        firstAdmission?.kind === 'denied' ? firstAdmission.diagnostic : undefined, false);
    if (machineFailure) return machineFailure;
    if (inputs.some(input => {
        const admission = admissions.get(input.machineId);
        return admission?.kind !== 'admitted' || admission.role !== 'manage';
    })) {
        return deploymentFailure('deployment_access_denied');
    }
    return { ok: true, admissions };
}

/** Definition writers require the person's actual Machine authority, not the Source's custody grant. */
export async function admitDeploymentDefinitionMachinesInTx(tx: Tx, actorAccountId: string, owner: ProjectSourceOwnerV1,
    placement: readonly DeploymentMachineInput[], selected?: readonly DeploymentMachineInput[],
): Promise<DeploymentFailure | null> {
    const result = await admitDeploymentDefinitionMachinesWithResultInTx(tx, actorAccountId, owner, placement, selected);
    return result.ok ? null : result;
}

/** Project definition Machine inputs from already-loaded active target links without an extra DB query. */
export function projectDeploymentDefinitionMachines(
    environment: Readonly<{ controllerMachineId: string | null; buildMachineId: string | null; edgeMachineId: string | null }>,
    activeLinks: readonly Readonly<{ machineId: string | null; machines: readonly Readonly<{ machineId: string }>[] }>[],
): readonly DeploymentMachineInput[] {
    return [
        ...(environment.controllerMachineId ? [{ machineId: environment.controllerMachineId, role: 'controller' as const }] : []),
        ...(environment.buildMachineId ? [{ machineId: environment.buildMachineId, role: 'build' as const }] : []),
        ...(environment.edgeMachineId ? [{ machineId: environment.edgeMachineId, role: 'target' as const }] : []),
        ...activeLinks.flatMap(link => [
            ...link.machines.map(member => ({ machineId: member.machineId })),
            ...(link.machineId ? [{ machineId: link.machineId }] : []),
        ]),
    ];
}

/** Existing placement needs Machine authority, not freshness of old execution captures (including retained predecessors). */
export async function readDeploymentDefinitionMachinesInTx(tx: Tx,
    environment: Readonly<{ id: string; controllerMachineId: string | null; buildMachineId: string | null; edgeMachineId: string | null }>,
): Promise<readonly DeploymentMachineInput[]> {
    const links = await tx.deploymentTargetLink.findMany({ where: { environmentId: environment.id, deletedAt: null, detachedAt: null },
        select: { machineId: true, machines: { select: { machineId: true } } } });
    return projectDeploymentDefinitionMachines(environment, links);
}

export type AdmittedDeploymentMachineRow = Readonly<{
    installationId: string | null;
    installationMlDsa65PublicKey: Uint8Array | null;
    /** The `machine-secret-grant` recipient; grant producers refuse a placement without it. */
    installationXWingPublicKey?: Uint8Array | null;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
    maintenancePolicyV1?: unknown;
}>;

/** Receipt capture consumes the installations from the same read that admitted their placements. */
export async function admitDeploymentMachinesInTx(tx: Tx, owner: ProjectSourceOwnerV1,
    inputs: readonly Readonly<{ machineId: string; role: DeploymentMachineRole; installationId?: string }>[],
    preloadedMachines?: ReadonlyMap<string, AdmittedDeploymentMachineRow>,
    options?: Readonly<{ enforceMaintenanceWindow?: boolean; atMs?: number; teardownActorAccountId?: string }>,
) {
    const machineIds = [...new Set(inputs.map(input => input.machineId))];
    const access = await resolveMachinePrincipalAccessForMachinesInTx(tx, { principal: owner, machineIds });
    if (options?.teardownActorAccountId) {
        const unsharedMachineIds = machineIds.filter(id => !access.get(id));
        if (unsharedMachineIds.length) {
            const managed = await resolveMachineAdmissionsInTx(tx, {
                actorAccountId: options.teardownActorAccountId, machineIds: unsharedMachineIds, requiredRole: 'manage',
            });
            for (const [id, admission] of managed) {
                if (admission.kind === 'admitted') access.set(id, 'manage');
            }
        }
    }
    const machines = new Map<string, AdmittedDeploymentMachineRow>();
    const missingMachineIds: string[] = [];
    for (const id of machineIds) {
        const preloaded = preloadedMachines?.get(id);
        if (preloaded) machines.set(id, preloaded);
        else missingMachineIds.push(id);
    }
    const enforceMaintenanceWindow = options?.enforceMaintenanceWindow === true;
    for (const ids of portableQueryChunks({ values: missingMachineIds, bindingsPerValue: 1 })) {
        const rows = await tx.machine.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, installationId: true, installationMlDsa65PublicKey: true, installationXWingPublicKey: true,
                revokedAt: true, replacedByMachineId: true,
                ...(enforceMaintenanceWindow ? { maintenancePolicyV1: true } : {}) } });
        rows.forEach(row => machines.set(row.id, row));
    }
    const placements = new Map<string, Readonly<{ machineId: string; installationId: string }>>();
    const installationPublicKeys = new Map<string, Uint8Array>();
    const installationXWingPublicKeys = new Map<string, Uint8Array>();
    const failed: DeploymentMachineInput[] = [];
    for (const input of inputs) {
        const machine = machines.get(input.machineId);
        if (!access.get(input.machineId) || !machine || machine.revokedAt
            || machine.replacedByMachineId || !machine.installationId
            || (input.installationId !== undefined && machine.installationId !== input.installationId)) {
            failed.push(input);
        } else {
            placements.set(input.machineId, { machineId: input.machineId, installationId: machine.installationId });
            if (machine.installationMlDsa65PublicKey) installationPublicKeys.set(input.machineId, machine.installationMlDsa65PublicKey);
            if (machine.installationXWingPublicKey) installationXWingPublicKeys.set(input.machineId, machine.installationXWingPublicKey);
        }
    }
    const first = failed[0];
    const unavailable = unavailableDeploymentMachines(failed,
        first && !access.get(first.machineId) ? sourceMachineAccessMissing : undefined);
    if (unavailable) return unavailable;
    if (enforceMaintenanceWindow) {
        const atMs = options?.atMs ?? Date.now();
        const outsideWindow: Array<Readonly<{
            input: DeploymentMachineInput;
            evaluation: Extract<MaintenanceWindowEvaluationV1, { inWindow: false }>;
        }>> = [];
        for (const input of inputs) {
            const { evaluation } = evaluateStoredMachineMaintenanceWindow(
                machines.get(input.machineId)?.maintenancePolicyV1,
                atMs,
            );
            if (evaluation && !evaluation.inWindow) {
                outsideWindow.push({ input, evaluation });
            }
        }
        const firstOutside = outsideWindow[0];
        if (firstOutside) {
            return unavailableDeploymentMachines(
                outsideWindow.map(entry => entry.input),
                {
                    reason: firstOutside.evaluation.reason,
                    requiredFact: 'machine_maintenance_window',
                    remedy: 'wait_for_maintenance_window',
                    timeZone: firstOutside.evaluation.timeZone,
                    localDate: firstOutside.evaluation.localDate,
                    localTime: firstOutside.evaluation.localTime,
                },
                false,
            )!;
        }
    }
    return { ok: true as const, placements, installationPublicKeys, installationXWingPublicKeys };
}
