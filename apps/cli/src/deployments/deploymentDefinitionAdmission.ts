import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, DeploymentActionInputV1 } from '@happier-dev/protocol';
import type { DeploymentContentV1, DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import { isDeepStrictEqual } from 'node:util';
import { isHostRequesterUnrestrictedOwner } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { DeploymentSourceRequesterIdentityResolver } from './readDeploymentSourceIntentForHost';
import { readHostReviewedChildReceivingAdmissionV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { normalizeAdmittedHomeServerIdV1 } from '@happier-dev/protocol/actions/executor/deploymentHomeAdmission';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_FUNNEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { refuseDeploymentAuthorization } from './deploymentAuthorizationFailure';
import { matchesDeploymentSourceDefinition } from './deploymentSourceAdmission';

const refuse = (): never => { throw createActionExecuteFailureError({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' }); };

export async function assertDeploymentHttpAuthorityForHost(context: ActionExecutorContext): Promise<void> {
    context.signal?.throwIfAborted();
    const authorization = context.externalActionExecutionAuthorization;
    if (authorization) {
        if (!authorization.requesterHttpProjection) return refuseDeploymentAuthorization('requester_http_projection_missing');
    } else if (context.externalActionCredential || context.rpcSessionAuthorization) return refuseDeploymentAuthorization('requester_authorization_missing');
    context.signal?.throwIfAborted();
}

/** Metadata spends the signed root; private content also needs its admitted Account custody. */
export async function assertDeploymentContentAuthorityForHost(context: ActionExecutorContext): Promise<void> {
    await assertDeploymentHttpAuthorityForHost(context);
    if (context.externalActionExecutionAuthorization && !context.externalActionExecutionAuthorization.requesterAccountProjection)
        return refuseDeploymentAuthorization('requester_account_projection_missing');
}

/** Use the verified Funnel root only for its named Environment's private Funnel update. */
export function isAdmittedTelemetryFunnelUpdate(context: ActionExecutorContext, input: DeploymentActionInputV1): boolean {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const admission = binding?.deploymentReadAdmission;
    return binding?.actionId === ACTION_INVOKE_ACTION_ID_V1
        && admission?.actionId === ACTION_INVOKE_ACTION_ID_V1
        && 'telemetryCollector' in admission
        && formatQualifiedPluginActionId(admission.action) === TELEMETRY_FUNNEL_SET_ACTION_ID_V1
        && 'environmentId' in input
        && admission.telemetryCollector.environmentIds.length === 1
        && admission.telemetryCollector.environmentIds[0] === input.environmentId
        && admission.telemetryCollector.serverId === normalizeAdmittedHomeServerIdV1(input.serverId, context)
        && 'patch' in input && !!input.patch && 'telemetryFunnel' in input.patch
        && input.patch.telemetryFunnel !== undefined && Object.keys(input.patch).length === 1;
}

/** Spend the copies admission on exactly its ordinary Environment settings edit. */
export function isAdmittedDeploymentServiceCopiesUpdate(context: ActionExecutorContext, input: DeploymentActionInputV1): boolean {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const native = binding?.deploymentNativeAdmission;
    if (binding?.actionId !== DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 || !native || !('kind' in native) || native.kind !== 'serviceCopies') return false;
    const update = DeploymentActionInputSchemasV1['deployments.environments.update'].safeParse(input);
    if (!update.success) return false;
    const { contentArtifactId: _artifact, contentHeaderVersion: _header, contentBodyVersion: _body, ...edit } = update.data;
    return isDeepStrictEqual(edit, {
        serverId: edit.serverId, environmentId: native.environmentId, expectedRevision: native.expectedRevision,
        patch: { serviceEdit: { service: native.service, change: { kind: 'copiesPerComputer', copies: native.copies } } },
    }) && normalizeAdmittedHomeServerIdV1(edit.serverId, context) === binding.serverIdentityId;
}

/** Consume Home's effective grant, never the role selected by an operation projection. */
export async function resolveDeploymentDefinitionRoleForHost(context: ActionExecutorContext, host: Readonly<{
    serverId: string; machineId: string; resolveRequesterIdentity: DeploymentSourceRequesterIdentityResolver;
}>): Promise<'use' | 'manage'> {
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (binding) {
        if (normalizeAdmittedHomeServerIdV1(host.serverId, context) !== binding.serverIdentityId) return refuse();
        const ingress = context as RpcActionExecutorContext;
        const packet = ingress.workspaceSyncSourceExecution;
        const admission = ingress.machineAdmission;
        // Setup's receiving RPC owner already admitted this exact target with
        // Manage, after opening and reviewing the child input. Consume that
        // admission; packet.params still contains transport ciphertext in E2EE.
        // Its parent remains routing-host-bound, not target authority.
        if (packet && admission
            && packet.method === `${host.machineId}:${RPC_METHODS.MACHINE_SETUP_PLAN}`
            && admission.machineId === host.machineId
            && admission.actorAccountId === binding.accountId && admission.role === 'manage'
            && ingress.verifyMachineAdmissionCurrent) return 'manage';
        // The native child receiver lends only its independently admitted target
        // grant through the existing private issuer; the routing root stays bound
        // to its original routing host.
        const receiving = readHostReviewedChildReceivingAdmissionV1(context);
        if (receiving?.machineId === host.machineId) return receiving.role;
        if (binding.machineId !== host.machineId) return refuse();
        if (binding.admittedMachineRole !== undefined) return binding.admittedMachineRole;
        // Older signed roots carry no grant. In particular, their synthesized
        // operation machineAdmission must not turn a foreign requester into Use
        // or Manage through the native execution identity's broader full-control tag.
        if (binding.accountId !== binding.custodianAccountId) return refuse();
    } else {
        const ingress = context as RpcActionExecutorContext;
        if (ingress.machineAdmission) {
            if (ingress.machineAdmission.machineId !== host.machineId || !ingress.verifyMachineAdmissionCurrent) return refuse();
            return ingress.machineAdmission.role;
        }
    }
    return isHostRequesterUnrestrictedOwner(await host.resolveRequesterIdentity(context)) ? 'manage' : refuse();
}

/** Stored Compose includes environment, ports and service definitions in one exact document.
 * A repository's commit is read again by the caller: Use deploys the saved ref and chooses no commit. */
export function admitUseDeploymentDefinition(environment: DeploymentEnvironmentDetailV1, content: DeploymentContentV1,
    targetLinkId: string, retained?: DeploymentContentV1): void {
    if (!environment.content) return refuse();
    const approved = retained?.sourceIntent ?? environment.content.definition;
    const linkRow = environment.targetLinks.find(row => row.targetLink.id === targetLinkId);
    if (!linkRow) return refuse();
    const link = linkRow.targetLink;
    // Platform candidates spend the link's recorded method through the same
    // resolver the target owner used; Use may not override it.
    const sourceMethod = retained?.sourceMethod ?? (!content.platform ? undefined : approved.kind === 'stored' ? 'upload'
        : resolveDeploymentSourceMethodV1({ recorded: linkRow.content?.sourceMethod }));
    const intent = content.sourceIntent;
    const matchesDefinition = retained ? isDeepStrictEqual(intent, approved)
        : matchesDeploymentSourceDefinition(environment.content.definition, intent)
            && (intent?.kind !== 'repository' || intent.projectSourceId === environment.environment.projectSourceId);
    if (!matchesDefinition || content.sourceMethod !== sourceMethod) return refuse();
    // The contributed target owner already proves its retained provider/config
    // identity. Stored upload is its native source method, not a caller override.
    if (content.platform) {
        if (link.source.kind !== 'plugin') return refuse();
        return;
    }
    if (!isDeepStrictEqual(content.machines, link.machines)
        || content.buildMachineId !== (environment.environment.buildMachineId ?? environment.environment.controllerMachineId)
        || !isDeepStrictEqual(content.ingress, retained
            ? ('ingress' in retained ? retained.ingress : undefined) : environment.content.ingress)) return refuse();
}
