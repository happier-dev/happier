import { environmentSecretBindingIdentityV1, type DeploymentEnvironmentContentV1, type OwnServerDeploymentImageArchiveV1, type DeploymentImageV1, type OwnServerDeploymentInputBasisV1 } from '@happier-dev/deployments/contracts/v1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { disposeReceivedNativeComposeImageArchive, findNativeComposeImageArchive, normalizeNativeComposePlatform, resolveNativeComposeImageDistributionRegistry } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import type { NativeComposeEnvironmentProjectInput } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import type { DeploymentMachineReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { OwnServerDeploymentRuntimeAcquisition } from './ownServerDeploymentTarget';
import { readOwnServerImageStagingFreeBytesForHost } from './releaseProvenance';
import { preparedFilesystemFileImportPayloadBytes } from '@/machines/transfer/preparedFilesystemEntryCopyDestination';

export const imagesForArchiveDistribution = (images: readonly DeploymentImageV1[], basis: Pick<OwnServerDeploymentInputBasisV1, 'bindings' | 'targetLinkId'>) => {
    const registries = basis.bindings.flatMap(binding => binding.purpose === 'registry' && binding.targetLinkId === basis.targetLinkId
        ? [{ origin: binding.registryOrigin, access: binding.access }] : []);
    return images.filter(image => !resolveNativeComposeImageDistributionRegistry(image, registries));
};

/** Project the receiving disk and exact retained archive sizes. A fresh build has
 * no archive size, and a Docker engine can keep imported data on its own disk. */
export async function reviewOwnServerReceivingImageStagingDisk(input: Readonly<{
    source: Parameters<typeof readOwnServerImageStagingFreeBytesForHost>[0];
    basis: Pick<OwnServerDeploymentInputBasisV1, 'servicePlatforms' | 'images' | 'bindings' | 'targetLinkId'>;
    archives?: readonly OwnServerDeploymentImageArchiveV1[];
}>): Promise<DeploymentMachineReviewV1['receivingImageStagingDisk']> {
    const pairs = input.basis.servicePlatforms ?? [];
    const images = pairs.map(pair => input.basis.images.find(image => image.service === pair.service
        && normalizeNativeComposePlatform(image.platform) === normalizeNativeComposePlatform(pair.platform)));
    const pinned = images.filter(image => image !== undefined);
    const archiveImages = imagesForArchiveDistribution(pinned, input.basis);
    const allPinned = pairs.length > 0 && pinned.length === pairs.length;
    if (allPinned && !archiveImages.length) return undefined;
    const sizes = archiveImages.map(image => findNativeComposeImageArchive(input.archives, image)?.sizeBytes);
    const exactSizes = sizes.filter(size => size !== undefined);
    const total = exactSizes.reduce((sum, size) => sum + size, 0);
    const allSizesKnown = allPinned && exactSizes.length === sizes.length;
    const archiveBytes = allSizesKnown && Number.isSafeInteger(total) ? total : null;
    const loadArchivePayloadBytes = allSizesKnown
        ? exactSizes.reduce((largest, size) => Math.max(largest, size), 0) : null;
    const stagingFreeBytes = await readOwnServerImageStagingFreeBytesForHost(input.source);
    return { stagingFreeBytes, archiveBytes, diskNeeds: {
        importArchivePayloadBytes: loadArchivePayloadBytes === null
            ? null : preparedFilesystemFileImportPayloadBytes(loadArchivePayloadBytes),
        loadArchivePayloadBytes,
        // The native load reads the installed archive in place. The Engine
        // does not expose the additional allocation for this load in review.
        simultaneousDiskBytes: null,
    } };
}


/** Both deploy and rollback lend the native owner the current exact binding.
 * Merely constructing this facade never opens registry credential material. */
export function createOwnServerNativeImageAcquisition(input: Readonly<{
    runtime: Pick<OwnServerDeploymentRuntimeAcquisition, 'exec' | 'secrets' | 'copyDeploymentImageArchive' | 'buildExecutionDirectory'>;
    source: DeploymentSourceMaterializationV1;
    environment: DeploymentEnvironmentContentV1;
    targetLinkId: string;
    operation: 'deploy' | 'rollback';
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    imageArchives?: readonly OwnServerDeploymentImageArchiveV1[];
}>): NonNullable<NativeComposeEnvironmentProjectInput['imageAcquisition']> {
    return { operation: input.operation,
        publicRegistryEnvPort: createDeploymentExecEnvPortForHost({ source: input.source, phase: 'build',
            signal: input.signal, isCurrent: () => !input.signal.aborted,
            // Explicit empty registry demand uses the same private config writer.
            // It opens neither variables nor ambient Docker credential helpers.
            prepare: () => prepareEnvironmentSecretBindingsForLaunch({ ...input.runtime.secrets,
                environmentId: input.source.environmentId, machineId: input.source.machineId,
                installationId: input.source.installationId, registryUses: [], bindings: input.environment.bindings,
                assertCurrent: input.assertCurrent }),
        }), registries: input.environment.bindings.flatMap(binding => {
        if (binding.purpose !== 'registry' || binding.targetLinkId !== input.targetLinkId) return [];
        const bindingIdentity = environmentSecretBindingIdentityV1(binding);
        return [{ access: binding.access, origin: binding.registryOrigin, bindingIdentity,
            envPort: createDeploymentExecEnvPortForHost({ bindingIdentity, signal: input.signal,
                isCurrent: () => !input.signal.aborted,
                prepare: () => prepareEnvironmentSecretBindingsForLaunch({ ...input.runtime.secrets,
                    environmentId: input.source.environmentId, machineId: input.source.machineId,
                    installationId: input.source.installationId, bindings: input.environment.bindings,
                    use: { ...binding, access: 'pull' }, assertCurrent: input.assertCurrent }),
            }),
            ...(binding.access === 'pushPull' ? { publicationEnvPort: createDeploymentExecEnvPortForHost({
                bindingIdentity, signal: input.signal,
                isCurrent: () => !input.signal.aborted,
                prepare: () => prepareEnvironmentSecretBindingsForLaunch({ ...input.runtime.secrets,
                    environmentId: input.source.environmentId, machineId: input.source.machineId,
                    installationId: input.source.installationId, bindings: input.environment.bindings,
                    use: binding, assertCurrent: input.assertCurrent }),
            }) } : {}),
        }];
    }), archives: input.imageArchives?.map(archive => ({ image: archive.image, sizeBytes: archive.sizeBytes, sha256: archive.sha256,
        async acquire() {
            input.signal.throwIfAborted();
            await input.assertCurrent();
            if (!input.runtime.copyDeploymentImageArchive) throw new PluginError({ code: 'filesystem_transfer_custody_required',
                message: 'Receiving daemon image-transfer custody is unavailable' });
            const received = await input.runtime.copyDeploymentImageArchive({ archive, signal: input.signal, assertCurrent: input.assertCurrent });
            try {
                await input.assertCurrent();
                input.signal.throwIfAborted();
                return received;
            } catch (error) {
                await disposeReceivedNativeComposeImageArchive(received.dispose);
                throw error;
            }
        },
    })) };
}
