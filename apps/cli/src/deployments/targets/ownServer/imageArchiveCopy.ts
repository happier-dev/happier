import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecuteFailure, ActionExecutorContext } from '@happier-dev/protocol';
import type { OwnServerDeploymentImageArchiveV1 } from '@happier-dev/deployments/contracts/v1';
import { disposeReceivedNativeComposeImageArchive,
    type ReceivedNativeComposeImageArchive } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveActionCliCredentialTarget } from '@/cli/actions/actionServerTarget';
import { getServerProfile } from '@/server/serverProfiles';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { admitDeploymentArchiveChildForHost } from '@/api/deploymentChildExecutionAuthorization';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { captureOwnServerImageArchiveDisposal, prepareOwnServerImageArchiveDestinationForHost, readOwnServerImageArchiveOriginHint, resolveOwnServerImageArchiveForHost } from './releaseProvenance';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './paths';

export type DeploymentImageArchiveCopyRequest = Readonly<{
    archive: Omit<OwnServerDeploymentImageArchiveV1, 'image'>;
    candidateFolder?: true;
    destination: Readonly<{ rootPath: string; path: string }>;
    context: ActionExecutorContext;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
}>;
const refuse = (code: string, cause?: ActionExecuteFailure): never => { throw Object.assign(createActionExecuteFailureError(cause ?? { ok: false, errorCode: code, error: code }),
    { message: code, code, cause }); };

/** The receiving daemon mounts the existing credentialed target_copy byte driver.
 * Profile identity is a proved transport adapter; archive provenance stays Home-scoped. */
export function createDeploymentImageArchiveCopyForHost(host: Readonly<{
    credentials: StoredCredentials; credentialProfileId: string; serverId: string;
    finiteTransferAccountId?: string;
    resolveServerFeaturesSnapshot?: () => Promise<import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined>
        | import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined;
    serverHttpBaseUrl: string; machineId: string; installationId: string; deploymentRoot: string;
}>): (request: DeploymentImageArchiveCopyRequest) => Promise<ReceivedNativeComposeImageArchive> {
    return async request => {
        request.signal.throwIfAborted();
        await request.assertCurrent();
        const identity = readInstallationIdentityIfExistsSync();
        if (identity?.installationId !== host.installationId) return refuse('filesystem_transfer_custody_required');
        const admitted = await admitDeploymentArchiveChildForHost({ context: { ...request.context, signal: request.signal },
            machineId: host.machineId, installationId: host.installationId, candidateFolder: request.candidateFolder });
        const assertCurrent = async () => { request.signal.throwIfAborted(); };
        await assertCurrent();
        // This hint carries no authority. The existing proof-scoped Machine
        // read attests its immutable Home lineage before codec or byte access.
        const archiveOrigin = {
            ...(request.candidateFolder ? { environmentId: admitted.job.input.environmentId,
                deploymentId: admitted.job.input.contentArtifactId, candidateFolder: { sha256: request.archive.sha256 } }
                : readOwnServerImageArchiveOriginHint(request.archive)),
            holderMachineId: request.archive.holder.machineId, holderInstallationId: request.archive.holder.installationId,
        };
        if (!request.candidateFolder && admitted.job.kind !== 'review' && request.archive.holder.serverId === host.serverId && request.archive.holder.machineId === host.machineId
            && request.archive.holder.installationId === host.installationId
            && filesystemPathComparisonKey(request.archive.holder.rootPath) === filesystemPathComparisonKey(request.destination.rootPath)
            && filesystemPathComparisonKey(request.archive.holder.path) === filesystemPathComparisonKey(request.destination.path)) {
            const retained = await resolveOwnServerImageArchiveForHost({ deploymentRoot: host.deploymentRoot, serverId: host.serverId,
                environmentId: admitted.job.input.environmentId,
                selectedDeploymentId: admitted.job.kind === 'member' ? admitted.job.selectedDeploymentId : admitted.job.deploymentId,
                source: request.archive.holder }, request.archive.sha256);
            await assertCurrent();
            return { path: retained.path };
        }
        const target = await resolveActionCliCredentialTarget({ requestedServerId: host.credentialProfileId, requireServerIdentityId: true,
            deps: { readCredentialsFn: async () => null, readCredentialsForServerIdFn: async () => host.credentials,
                getServerProfileFn: getServerProfile } });
        if (!target.fixedServer || target.fixedServer.serverId !== host.credentialProfileId
            || target.serverIdentityId !== host.serverId || request.archive.holder.serverId !== host.serverId
            || normalizeServerHttpBaseUrl(target.fixedServer.serverApiUrl) !== normalizeServerHttpBaseUrl(host.serverHttpBaseUrl)) return refuse('filesystem_transfer_custody_required');
        const placement = { deploymentRoot: host.deploymentRoot,
            environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost(host.serverId, admitted.job.input.environmentId),
            deploymentId: request.candidateFolder ? archiveOrigin.deploymentId
                : admitted.job.kind === 'review' ? refuse('action_forbidden') : admitted.job.deploymentId,
            candidateFolder: request.candidateFolder };
        await prepareOwnServerImageArchiveDestinationForHost({ admission: placement,
            sha256: request.archive.sha256, destination: request.destination, signal: request.signal, assertCurrent });
        const executor = createCliActionExecutorFromCredentials({ credentials: host.credentials, readCredentials: async () => host.credentials,
            serverId: target.fixedServer.serverId, serverIdentityId: host.serverId, serverApiUrl: target.fixedServer.serverApiUrl,
            machineId: host.machineId, finiteTransferAccountId: host.finiteTransferAccountId,
            resolveServerFeaturesSnapshot: host.resolveServerFeaturesSnapshot,
            externalActionMachineInstallationId: identity.installationId,
            externalActionMachineRequestPrivateKey: identity.privateKey });
        const result = await executor.executeDeploymentChildFilesystemAction({ actionId: 'daemon.filesystem.copy',
            input: { kind: 'target_copy', source: { serverId: target.fixedServer.serverId,
                machineId: request.archive.holder.machineId, rootPath: request.archive.holder.rootPath, path: request.archive.holder.path },
                destination: { serverId: target.fixedServer.serverId, machineId: host.machineId,
                    rootPath: request.destination.rootPath, path: request.destination.path }, overwrite: false, recursive: false },
            context: { ...request.context, serverId: target.fixedServer.serverId, signal: request.signal }, assertCurrent, archiveOrigin,
            receiver: admitted });
        if (!result.ok) return refuse(result.errorCode, result);
        const output = result.result;
        if (!output || typeof output !== 'object' || !('success' in output) || output.success !== true
            || !('status' in output) || output.status !== 'completed' || !('path' in output)
            || output.path !== request.destination.path) return refuse('outcome_unknown');
        const dispose = await captureOwnServerImageArchiveDisposal(placement, request.archive.sha256);
        try {
            await assertCurrent();
            return { path: request.destination.path, dispose };
        } catch (error) {
            await disposeReceivedNativeComposeImageArchive(dispose);
            throw error;
        }
    };
}
