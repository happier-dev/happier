import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { DeploymentTeamPickerAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ROOT_ACTION_ROLES_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isProjectFiniteActionIdV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isManagedProvisionerOperationActionForRootV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { readDeploymentTargetActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { isDynamicPluginResourceContributionV2 } from '@happier-dev/protocol/plugins/contributions/v2';
import { isScmHostingOperationActionForRootV1 } from '@happier-dev/protocol/actions/scmHostingActionIdsV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { resolvePluginActionConnectedAccountUseRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { ParsedPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { TeamCredentialActionOperationConsumerV1 } from '@happier-dev/protocol/teams/credentials/actionOperationV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import type { PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { ProviderBrokerActionDeclarationRefusalV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { hasCurrentPluginDeclarationSelectionTx, resolveCurrentPluginDeclarationTx, type CurrentPluginDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

export type TeamCredentialActionDeclarationAdmission =
    | Readonly<{ ok: true; declaration: Readonly<{ version: string; manifestDigestSha256: PluginUiArtifactDigestV1 }>;
        action: PluginActionContributionV2; manifest: ParsedPluginManifestV2; deploymentObservation: boolean; inspectOptionsRead: boolean }>
    | Readonly<{ ok: false; reason: ProviderBrokerActionDeclarationRefusalV3 }>;

type TeamCredentialDeclarationRead = Readonly<{
    accountId: string;
    machineId: string;
    machineInstallationId?: string;
    consumer: TeamCredentialActionOperationConsumerV1;
}>;

type TeamCredentialDeclarationAdmissionInput = TeamCredentialDeclarationRead & Readonly<{
    rootActionId: string;
    admittedReviewedChildActionId?: string;
    admittedInvokedActionId?: string;
    requireDeploymentObservation?: boolean;
    teamPicker?: DeploymentTeamPickerAdmissionV1['teamPicker'];
    pluginVersion: string;
    source: TeamCredentialSourceBindingV1;
    /** Read before the Account lock. */
    preparedDeclaration: CurrentPluginDeclarationV1 | null;
}>;

function readProjectSystemToolIdentity(rootActionId: string | undefined, consumer: TeamCredentialActionOperationConsumerV1) {
    return rootActionId === consumer.actionId && isProjectFiniteActionIdV1(rootActionId) ? consumer.purpose.consumer : null;
}

/** Reads the consumer's selected declaration body. */
export async function readTeamCredentialActionDeclaration(input: TeamCredentialDeclarationRead & Readonly<{
    directRootActionId?: string;
}>, tx: Tx = db): Promise<CurrentPluginDeclarationV1 | null> {
    const identity = readProjectSystemToolIdentity(input.directRootActionId, input.consumer)
        ?? parseQualifiedPluginActionId(input.consumer.actionId);
    if (!identity) return null;
    return await resolveCurrentPluginDeclarationTx({ tx, accountId: input.accountId,
        pluginId: identity.pluginId, version: input.consumer.pluginVersion,
        machineId: input.machineId, machineInstallationId: input.machineInstallationId });
}

async function readCurrentPreparedDeclaration(tx: Tx, input: TeamCredentialDeclarationAdmissionInput, pluginId: string) {
    if (input.consumer.pluginVersion !== input.pluginVersion || !input.preparedDeclaration) return null;
    // Selection is current only if it still names the prepared body's identity.
    return await resolveCurrentPluginDeclarationTx({ tx, accountId: input.accountId,
        pluginId, version: input.pluginVersion,
        machineId: input.machineId, machineInstallationId: input.machineInstallationId,
        admittedDeclaration: input.preparedDeclaration });
}

function readConnectedService(source: TeamCredentialSourceBindingV1) {
    if (source.kind === 'provider_connection' || source.kind === 'saved_secret') return null;
    return source.kind === 'connected_account' ? source.target.account.service : source.target.service;
}

async function admitProjectSystemToolDeclarationInTx(tx: Tx, input: TeamCredentialDeclarationAdmissionInput,
    tool: Readonly<{ pluginId: string; localId: string }>): Promise<boolean> {
    const declaration = await readCurrentPreparedDeclaration(tx, input, tool.pluginId);
    const launch = declaration?.manifest.contributes.systemTools.find(candidate => candidate.id === tool.localId)?.connectedAccountLaunch;
    if (!launch || launch.purpose !== input.consumer.purpose.purpose) return false;
    const declaredService = typeof launch.service === 'string' ? { pluginId: tool.pluginId, localId: launch.service } : launch.service;
    const service = readConnectedService(input.source);
    return service?.pluginId === declaredService.pluginId && service.localId === declaredService.localId;
}

/**
 * Direct material for a finite Action, or a Project system-tool launch under
 * its signed root, read from the executing installation's declaration. A
 * refusal names a missing installation declaration separately.
 */
export async function admitTeamCredentialDirectActionDeclarationInTx(tx: Tx, input: TeamCredentialDeclarationAdmissionInput & Readonly<{
    machineInstallationId: string;
}>): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; reason: 'plugin_declaration_not_found' | 'not_declared' }>> {
    const tool = readProjectSystemToolIdentity(input.rootActionId, input.consumer);
    const admitted = tool ? await admitProjectSystemToolDeclarationInTx(tx, input, tool)
        : (await admitTeamCredentialActionDeclarationInTx(tx, input)).ok;
    if (admitted) return { ok: true };
    // Only the refusal reads the body-free selection to name its cause.
    const pluginId = tool?.pluginId ?? parseQualifiedPluginActionId(input.consumer.actionId)?.pluginId;
    const selected = pluginId !== undefined && await hasCurrentPluginDeclarationSelectionTx({ tx, accountId: input.accountId,
        pluginId, machineId: input.machineId, machineInstallationId: input.machineInstallationId });
    return { ok: false, reason: pluginId !== undefined && !selected ? 'plugin_declaration_not_found' : 'not_declared' };
}

function isDeclaredOptionsReadAction(
    identity: Readonly<{ pluginId: string; localId: string }>,
    manifest: ParsedPluginManifestV2,
    picker?: DeploymentTeamPickerAdmissionV1['teamPicker'],
    invokedInspect?: PluginActionContributionV2,
): boolean {
    const action = manifest.contributes.actions.find(candidate => candidate.id === identity.localId);
    if (action?.readOnly !== true) return false;
    let inputTypes = manifest.contributes.inputTypes ?? [];
    if (picker) {
        const parent = picker.purpose.consumer;
        if (parent.pluginId !== identity.pluginId) return false;
        const deploymentActions = new Set((manifest.contributes.deploymentTargets ?? [])
            .flatMap(target => readDeploymentTargetActionRolesV1(target).map(role => role.action)));
        if (!deploymentActions.has(parent.localId) && !manifest.contributes.actions.some(candidate =>
            deploymentActions.has(candidate.id) && candidate.inputHints?.fields.some(field =>
                field.createNew?.action.pluginId === parent.pluginId
                && field.createNew.action.localId === parent.localId))) return false;
        const field = manifest.contributes.actions.find(candidate => candidate.id === parent.localId)
            ?.inputHints?.fields.find(candidate => candidate.path === picker.fieldPath);
        const type = field?.inputType;
        if (!type || !('pluginId' in type) || type.pluginId !== identity.pluginId) return false;
        inputTypes = inputTypes.filter(candidate => candidate.id === type.localId);
    } else if (invokedInspect) {
        const inspectInputTypeIds = new Set(invokedInspect.inputHints?.fields.flatMap(({ inputType }) =>
            inputType && 'pluginId' in inputType && inputType.pluginId === identity.pluginId ? [inputType.localId] : [],
        ));
        inputTypes = inputTypes.filter(candidate => inspectInputTypeIds.has(candidate.id));
    }
    const referencedOptionResources = new Set(
        inputTypes.flatMap(type => {
            const ref = type.options?.resource;
            if (!ref) return [];
            const resource = qualifyPluginContributionReferenceV1(ref, identity.pluginId);
            return resource.pluginId === identity.pluginId ? [resource.localId] : [];
        }),
    );
    return (manifest.contributes.resources ?? []).some(resource =>
        isDynamicPluginResourceContributionV2(resource)
        && referencedOptionResources.has(resource.id)
        && resource.optionsAction === identity.localId,
    );
}

function isDeploymentTargetActionForRoot(
    rootActionId: string,
    admittedReviewedChildActionId: string | undefined,
    consumerActionId: string,
    identity: Readonly<{ pluginId: string; localId: string }>,
    manifest: ParsedPluginManifestV2,
    requiredRole?: 'observe',
): boolean {
    const allowedRoles = DEPLOYMENT_ROOT_ACTION_ROLES_V1.get(rootActionId);
    if (!allowedRoles) return false;
    // Reviewed child roots require the signed reviewed-child annotation to match; deployments.targets.check
    // directly inspects the declared target under its own root without a separate review child.
    if ((requiredRole || rootActionId !== 'deployments.targets.check') && admittedReviewedChildActionId !== consumerActionId) {
        return false;
    }
    if (!requiredRole && rootActionId === 'deployments.environments.update' && isDeclaredOptionsReadAction(identity, manifest)) {
        return true;
    }
    return (manifest.contributes.deploymentTargets ?? []).some(descriptor =>
        readDeploymentTargetActionRolesV1(descriptor).some(binding =>
            binding.action === identity.localId && allowedRoles.has(binding.role) && (!requiredRole || binding.role === requiredRole),
        ),
    );
}

function readDeclaredInvokedDeploymentInspectUse(
    invokedActionId: string | undefined,
    consumerActionId: string,
    identity: Readonly<{ pluginId: string; localId: string }>,
    manifest: ParsedPluginManifestV2,
): 'inspect' | 'options' | undefined {
    if (!invokedActionId) return undefined;
    const invoked = parseQualifiedPluginActionId(invokedActionId);
    if (!invoked || invoked.pluginId !== identity.pluginId || !isDeploymentTargetActionForRoot(
        DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, undefined, invokedActionId, invoked, manifest,
    )) return undefined;
    const inspect = manifest.contributes.actions.find(candidate => candidate.id === invoked.localId);
    if (!inspect || inspect.readOnly === false) return undefined;
    if (invokedActionId === consumerActionId) return 'inspect';
    return isDeclaredOptionsReadAction(identity, manifest, undefined, inspect) ? 'options' : undefined;
}

function isDeclaredOptionsReadActionForRoot(
    rootActionId: string,
    identity: Readonly<{ pluginId: string; localId: string }>,
    manifest: ParsedPluginManifestV2,
): boolean {
    if (!isDeclaredOptionsReadAction(identity, manifest)) return false;
    if (rootActionId === 'action.options.resolve') return true;
    const allowedDeploymentRoles = DEPLOYMENT_ROOT_ACTION_ROLES_V1.get(rootActionId);
    if (allowedDeploymentRoles) {
        return (manifest.contributes.deploymentTargets ?? []).some(descriptor =>
            readDeploymentTargetActionRolesV1(descriptor).some(binding => allowedDeploymentRoles.has(binding.role)),
        );
    }
    const rootIdentity = parseQualifiedPluginActionId(rootActionId);
    if (rootIdentity && rootIdentity.pluginId === identity.pluginId
        && manifest.contributes.actions.some(candidate => candidate.id === rootIdentity.localId)) {
        return true;
    }
    return false;
}

/** The Team operation owner admits declared credential use once, from Home's
 * selected declaration. Executing hosts consume the signed result. */
export async function admitTeamCredentialActionDeclarationInTx(tx: Tx, input: TeamCredentialDeclarationAdmissionInput): Promise<TeamCredentialActionDeclarationAdmission> {
    const identity = parseQualifiedPluginActionId(input.consumer.actionId);
    if (!identity) return { ok: false, reason: 'action_not_declared' };
    const declaration = await readCurrentPreparedDeclaration(tx, input, identity.pluginId);
    if (!declaration) return { ok: false, reason: 'action_not_declared' };
    const deploymentObservation = input.requireDeploymentObservation === true;
    // Check resolves its declared input options under the same signed App Action.
    const invokedInspectUse = input.rootActionId === ACTION_INVOKE_ACTION_ID_V1
        && input.admittedReviewedChildActionId === undefined && !input.teamPicker && !deploymentObservation
        ? readDeclaredInvokedDeploymentInspectUse(input.admittedInvokedActionId, input.consumer.actionId, identity, declaration.manifest)
        : undefined;
    const matchesDeclaration = input.teamPicker
        ? isDeclaredOptionsReadAction(identity, declaration.manifest, input.teamPicker)
        : deploymentObservation ? isDeploymentTargetActionForRoot(input.rootActionId, input.admittedReviewedChildActionId,
            input.consumer.actionId, identity, declaration.manifest, 'observe')
        : input.rootActionId === input.consumer.actionId
            || (input.rootActionId === ACTION_INVOKE_ACTION_ID_V1 && input.admittedReviewedChildActionId === input.consumer.actionId)
            || invokedInspectUse !== undefined
            || isDeploymentTargetActionForRoot(input.rootActionId, input.admittedReviewedChildActionId,
                input.consumer.actionId, identity, declaration.manifest)
            || isDeclaredOptionsReadActionForRoot(input.rootActionId, identity, declaration.manifest)
            || isManagedProvisionerOperationActionForRootV1(input.rootActionId, identity, declaration.manifest)
            || isScmHostingOperationActionForRootV1(input.rootActionId, identity, declaration.manifest);
    if (!matchesDeclaration) {
        return { ok: false, reason: 'action_not_declared' };
    }
    const requests = resolvePluginActionConnectedAccountUseRequestsV2(declaration.manifest, identity.localId);
    const action = declaration.manifest.contributes.actions.find(candidate => candidate.id === identity.localId);
    if (!requests || !action) return { ok: false, reason: 'action_not_declared' };
    const purpose = input.consumer.purpose;
    const request = purpose.consumer.pluginId === identity.pluginId && purpose.consumer.localId === identity.localId
        ? requests.find(candidate => candidate.request.id === purpose.purpose)?.request : undefined;
    if (!request) return { ok: false, reason: 'purpose_not_declared' };
    const service = readConnectedService(input.source);
    if (!service || !request.scope.serviceRefs.some(reference => typeof reference === 'string'
        ? service.pluginId === identity.pluginId && service.localId === reference
        : service.pluginId === reference.pluginId && service.localId === reference.localId)) {
        return { ok: false, reason: 'source_not_declared' };
    }
    return { ok: true, declaration: { version: declaration.manifest.version, manifestDigestSha256: computePluginManifestDigestV2(declaration.manifest) },
        action, manifest: declaration.manifest, deploymentObservation, inspectOptionsRead: invokedInspectUse === 'options' };
}
