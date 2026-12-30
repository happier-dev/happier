import type { DeploymentEnvironmentDetailV1, DeploymentOwnServerContentV1, OwnServerDeploymentInputBasisV1 } from '@happier-dev/deployments/contracts/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentMachineReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { NativeComposeRuntimeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { projectDeploymentDowntimeClassV1, projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { DeploymentReferenceAddressV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { selectEnvironmentVariableBindingsForPhaseV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { projectNativeComposeBuildSupport } from '@/daemon/local/services/launch/nativeComposeImagePreparation';
import { resolveOwnServerPreMigrationBackupReview } from './backupDestination';
import { compareDeploymentReferenceAddressesForHost } from './deploymentReferenceComparison';

/** The inspection owner can waive the default question for a clean, local Deploy. */
export async function ownServerDeployRequiresConfirmation(input: Readonly<{
    review: DeploymentMachineReviewV1;
    inputBasis: OwnServerDeploymentInputBasisV1;
    content: DeploymentOwnServerContentV1;
    readBaselineContent: () => Promise<DeploymentOwnServerContentV1 | undefined>;
    hasPriorDeployment: boolean;
    controllerMachineId: string | null;
    buildMachineId: string;
}>): Promise<boolean> {
    const { review, inputBasis, content } = input;
    if (review.inspection !== 'complete' || review.target.engine === 'unknown'
        || review.target.requiresAwakeComputerAndDockerDesktop
        || inputBasis.members.length !== 1 || inputBasis.members[0]?.machineId !== review.machineId
        || input.controllerMachineId !== review.machineId || input.buildMachineId !== review.machineId
        || review.risks.length || review.storage?.warnings.length || review.variableUseWarnings?.length
        || review.referenceChanges?.length || review.stoppedServices?.length || review.deferredTelemetryCollectorMachineId
        || review.automaticRecoveryUnavailable
        || review.buildStrategy?.unavailable || review.ownServer?.migration) return true;
    if (!input.hasPriorDeployment) return false;
    const baselineContent = await input.readBaselineContent();
    const baseline = baselineContent?.ownServer?.approvedInputBasis;
    if (!baselineContent || !baseline) return true;
    if (content.onFailure !== baselineContent.onFailure || content.sourceMethod !== baselineContent.sourceMethod
        || !sameStrictJsonValue(content.services, baselineContent.services)
        || !sameStrictJsonValue(content.ingress, baselineContent.ingress, { omitUndefinedObjectMembers: true })
        || !sameStrictJsonValue(content.sourceRepository, baselineContent.sourceRepository, { omitUndefinedObjectMembers: true })) return true;
    // The CAS revisions, current container IDs and aggregate runtime projection describe admission,
    // not the operands the person would be asked to review again.
    const { environmentRevision, targetLinkRevision, nativeGeneration, runtimeProjections } = baseline;
    return !sameStrictJsonValue({
        ...inputBasis, environmentRevision, targetLinkRevision, nativeGeneration, runtimeProjections,
    }, baseline, { omitUndefinedObjectMembers: true });
}

/** Project admitted facts only. Never forward a stored document, binding source or secret value. */
export function projectOwnServerDeploymentReview(input: Readonly<{
    machineId: string;
    environment: DeploymentEnvironmentDetailV1;
    inputBasis: OwnServerDeploymentInputBasisV1;
    servingReceipt: import('./ownServerDeploymentTarget').OwnServerDeploymentReceipt | null;
    nativeReview: NativeComposeRuntimeReview;
    /** Set when only some services were chosen: Compose leaves the others running. */
    selectedServices?: readonly string[];
    deferredTelemetryCollectorMachineId?: DeploymentMachineReviewV1['deferredTelemetryCollectorMachineId'];
    referenceAddresses?: readonly DeploymentReferenceAddressV1[];
    storage?: Readonly<{ warnings: readonly Readonly<NonNullable<DeploymentMachineReviewV1['storage']>['warnings'][number]>[] }>;
    receivingImageStagingDisk?: DeploymentMachineReviewV1['receivingImageStagingDisk'];
    target: DeploymentMachineReviewV1['target'];
    commitSubject?: string;
    /** The reviewed Machine builds this app and can't run Railpack yet. */
    railpackUnavailable?: NonNullable<DeploymentMachineReviewV1['buildStrategy']>['unavailable'];
    onFailure?: DeploymentMachineReviewV1['onFailure'];
    automaticRecoveryUnavailable?: DeploymentMachineReviewV1['automaticRecoveryUnavailable'];
}>): DeploymentMachineReviewV1 {
    const { environment, inputBasis, servingReceipt } = input;
    const environmentContent = environment.content;
    if (!environmentContent) {
        throw new Error('Own-server deployment review requires unredacted Environment content');
    }
    const downtime = projectDeploymentDowntimeClassV1(environmentContent.ownServer?.rollout, servingReceipt !== null);
    const buildPlatforms = (inputBasis.servicePlatforms ?? []).filter(pair => inputBasis.buildServices?.includes(pair.service))
        .map(pair => pair.platform);
    const railpack = inputBasis.sourceIntent.kind === 'repository' ? inputBasis.sourceIntent.railpack : undefined;
    const railpackBindings = railpack === undefined ? undefined : [
        ...(inputBasis.buildServices?.length ? selectEnvironmentVariableBindingsForPhaseV1(inputBasis.bindings, 'build', { railpack: true }) : []),
        ...selectEnvironmentVariableBindingsForPhaseV1(inputBasis.bindings, 'runtime', { railpack: true }),
    ];
    const secretBindingNames = [...new Set((railpackBindings ?? inputBasis.bindings).flatMap(binding => binding.purpose === 'variable'
        && binding.source.kind === 'secret' && (binding.phase === 'runtime' || inputBasis.buildServices?.length)
        ? [binding.name] : []))];
    const referenceChanges = compareDeploymentReferenceAddressesForHost(input.referenceAddresses ?? [],
        servingReceipt?.content.ownServer?.referenceAddresses ?? []).flatMap(({ status, ...fact }) =>
        status === 'redeploy_required' ? [fact] : []);
    const { composeVariables, ...nativeReview } = input.nativeReview;
    const boundNames = new Set(inputBasis.bindings.flatMap(binding => binding.purpose === 'variable' ? [binding.name] : []));
    // Railpack's generated Compose file hands every bound variable to the app, so there is no authored use to compare.
    const readNames = composeVariables && railpack === undefined ? composeVariables : undefined;
    const usedNames = readNames?.used ? new Set(readNames.used) : undefined;
    // A database's connection variables are there for the apps that connect to it; its own service needn't read them.
    const databaseNames = new Set((environmentContent.template?.data ?? []).flatMap(data => Object.values(data.variables ?? {})));
    const variableUseWarnings = readNames && [
        // Happier adds its own managed variables; only what a person set can be a mistake of theirs.
        ...(usedNames ? [...new Set(inputBasis.bindings.flatMap(binding => binding.purpose === 'variable' && binding.managedBy === undefined
            && !usedNames.has(binding.name) && !databaseNames.has(binding.name) ? [binding.name] : []))] : []).map(name => ({ kind: 'unusedBinding' as const, name })),
        ...readNames.withoutDefault.filter(name => !boundNames.has(name)).map(name => ({ kind: 'unboundVariable' as const, name })),
    ];
    // A whole deploy or rollback removes the services its Compose project no longer has.
    const stoppedServices = input.selectedServices ? []
        : (servingReceipt?.content.ownServer?.approvedInputBasis.services ?? []).filter(service => !inputBasis.services.includes(service));
    let ownServer = environmentContent.ownServer;
    if (ownServer?.migration && input.selectedServices && !input.selectedServices.includes(ownServer.migration.service)) {
        // A deploy of other services leaves the migration out, so the review does too.
        const { migration: _leftOut, ...withoutMigration } = ownServer;
        ownServer = withoutMigration;
    }
    const preMigrationBackup = ownServer?.migration
        ? resolveOwnServerPreMigrationBackupReview({
            environmentId: environment.environment.id,
            configuration: environmentContent.backup,
            data: environmentContent.template?.data,
            bindings: inputBasis.bindings,
            backupBeforeMigration: ownServer.backupBeforeMigration !== false,
            hasServingDeployment: servingReceipt !== null,
        })
        : undefined;
    return { ...nativeReview, machineId: input.machineId,
        ...(variableUseWarnings?.length ? { variableUseWarnings } : {}),
        ...(input.deferredTelemetryCollectorMachineId ? { deferredTelemetryCollectorMachineId: input.deferredTelemetryCollectorMachineId } : {}),
        ...(inputBasis.health ? { health: inputBasis.health } : {}),
        environment: { id: environment.environment.id, name: environmentContent.name,
            ...(environmentContent.ingress ? { ingress: environmentContent.ingress } : {}) },
        revision: projectDeploymentReviewRevisionV1(inputBasis.sourceIntent, input.commitSubject),
        replaces: servingReceipt ? { deploymentId: servingReceipt.deployment.id,
            revision: projectDeploymentReviewRevisionV1(servingReceipt.content.sourceIntent, servingReceipt.content.commitSubject) } : null,
        secretBindingNames,
        ...(stoppedServices.length ? { stoppedServices } : {}),
        ...(railpack === undefined ? {} : { buildStrategy: { kind: 'railpack', overrides: railpack,
            bindingPhases: railpackBindings!.map(({ name, phase }) => ({ name, phase })),
            ...(input.railpackUnavailable ? { unavailable: input.railpackUnavailable } : {}) } }),
        ...(buildPlatforms.length ? { buildSupport: projectNativeComposeBuildSupport(buildPlatforms) } : {}),
        ...(referenceChanges.length ? { referenceChanges } : {}),
        ...(input.onFailure === undefined ? {} : { onFailure: input.onFailure }),
        ...(input.automaticRecoveryUnavailable ? { automaticRecoveryUnavailable: input.automaticRecoveryUnavailable } : {}),
        ...(downtime ? { downtime } : {}),
        rollbackStorage: { keepPreviousDeployments: environmentContent.retainPreviousDeployments },
        ...(input.storage ? { storage: { warnings: [...input.storage.warnings] } } : {}),
        ...(input.receivingImageStagingDisk ? { receivingImageStagingDisk: input.receivingImageStagingDisk } : {}),
        ...(ownServer ? { ownServer } : {}),
        ...(preMigrationBackup ? { preMigrationBackup } : {}),
        target: input.target };
}
