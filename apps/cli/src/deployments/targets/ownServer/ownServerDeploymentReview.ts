import type { DeploymentEnvironmentDetailV1, OwnServerDeploymentInputBasisV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentMachineReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { NativeComposeRuntimeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { projectDeploymentDowntimeClassV1, projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { DeploymentReferenceAddressV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { selectEnvironmentVariableBindingsForPhaseV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { projectNativeComposeBuildSupport } from '@/daemon/local/services/launch/nativeComposeImagePreparation';
import { resolveOwnServerPreMigrationBackupReview } from './backupDestination';

function referenceAddressesByBinding(addresses: readonly DeploymentReferenceAddressV1[]) {
    const result = new Map<string, { reference: DeploymentReferenceAddressV1; address: string | null }>();
    for (const reference of addresses) {
        const key = JSON.stringify([reference.machineId, reference.installationId,
            environmentSecretBindingIdentityV1({ purpose: 'variable', phase: reference.phase, name: reference.name }),
            reference.source.environmentId, reference.source.export, reference.source.via]);
        const previous = result.get(key);
        result.set(key, { reference, address: !previous || previous.address === reference.address ? reference.address : null });
    }
    return result;
}

/** Project admitted facts only. Never forward a stored document, binding source or secret value. */
export function projectOwnServerDeploymentReview(input: Readonly<{
    machineId: string;
    environment: DeploymentEnvironmentDetailV1;
    inputBasis: OwnServerDeploymentInputBasisV1;
    servingReceipt: import('./ownServerDeploymentTarget').OwnServerDeploymentReceipt | null;
    nativeReview: NativeComposeRuntimeReview;
    deferredTelemetryCollectorMachineId?: DeploymentMachineReviewV1['deferredTelemetryCollectorMachineId'];
    referenceAddresses?: readonly DeploymentReferenceAddressV1[];
    storage?: Readonly<{ warnings: readonly Readonly<NonNullable<DeploymentMachineReviewV1['storage']>['warnings'][number]>[] }>;
    receivingImageStagingDisk?: DeploymentMachineReviewV1['receivingImageStagingDisk'];
    target: DeploymentMachineReviewV1['target'];
    commitSubject?: string;
    onFailure?: DeploymentMachineReviewV1['onFailure'];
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
    const runningReferences = referenceAddressesByBinding(servingReceipt?.content.ownServer?.referenceAddresses ?? []);
    const referenceChanges = [...referenceAddressesByBinding(input.referenceAddresses ?? [])].flatMap(([key, current]) => {
        const running = runningReferences.get(key);
        return current.address !== null && running && running.address !== null && current.address !== running.address
            ? [{ name: current.reference.name, phase: current.reference.phase,
                ...(current.reference.route ? { route: current.reference.route } : {}) }] : [];
    });
    const { composeVariables, ...nativeReview } = input.nativeReview;
    const boundNames = new Set(inputBasis.bindings.flatMap(binding => binding.purpose === 'variable' ? [binding.name] : []));
    // Railpack's generated Compose file hands every bound variable to the app, so there is no authored use to compare.
    const readNames = composeVariables && railpack === undefined ? composeVariables : undefined;
    const usedNames = readNames?.used ? new Set(readNames.used) : undefined;
    const variableUseWarnings = readNames && [
        // Happier adds its own managed variables; only what a person set can be a mistake of theirs.
        ...(usedNames ? [...new Set(inputBasis.bindings.flatMap(binding => binding.purpose === 'variable' && binding.managedBy === undefined
            && !usedNames.has(binding.name) ? [binding.name] : []))] : []).map(name => ({ kind: 'unusedBinding' as const, name })),
        ...readNames.withoutDefault.filter(name => !boundNames.has(name)).map(name => ({ kind: 'unboundVariable' as const, name })),
    ];
    const preMigrationBackup = environmentContent.ownServer?.migration
        ? resolveOwnServerPreMigrationBackupReview({
            environmentId: environment.environment.id,
            configuration: environmentContent.backup,
            data: environmentContent.template?.data,
            bindings: inputBasis.bindings,
            backupBeforeMigration: environmentContent.ownServer.backupBeforeMigration !== false,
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
        ...(railpack === undefined ? {} : { buildStrategy: { kind: 'railpack', overrides: railpack,
            bindingPhases: railpackBindings!.map(({ name, phase }) => ({ name, phase })) } }),
        ...(buildPlatforms.length ? { buildSupport: projectNativeComposeBuildSupport(buildPlatforms) } : {}),
        ...(referenceChanges.length ? { referenceChanges } : {}),
        ...(input.onFailure === undefined ? {} : { onFailure: input.onFailure }),
        ...(downtime ? { downtime } : {}),
        rollbackStorage: { keepPreviousDeployments: environmentContent.retainPreviousDeployments },
        ...(input.storage ? { storage: { warnings: [...input.storage.warnings] } } : {}),
        ...(input.receivingImageStagingDisk ? { receivingImageStagingDisk: input.receivingImageStagingDisk } : {}),
        ...(environmentContent.ownServer ? { ownServer: environmentContent.ownServer } : {}),
        ...(preMigrationBackup ? { preMigrationBackup } : {}),
        target: input.target };
}
