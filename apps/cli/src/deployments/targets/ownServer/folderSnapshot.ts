import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { create as createTar } from 'tar';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkspaceManifestSchema } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { DeploymentOwnServerContentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { readNativeComposeArchiveTransportIdentity } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { cleanupExtractedPortableArchive, extractPortableTarGzipArchive } from '@/plugins/distribution/archive/extract';
import { fingerprintWorkspaceManifest } from '@/scm/workspace/workspaceExportPackaging/fingerprintWorkspaceManifest';
import { readDeploymentSourceManifestForHost, type DeploymentSourceAdmissionForHost } from './exactCommitRelease';
import { prepareOwnServerImageArchiveDestinationForHost, resolveOwnServerImageArchiveForHost, resolveOwnServerImageArchivePathForHost } from './releaseProvenance';

type FolderSnapshot = NonNullable<DeploymentOwnServerContentV1['folderSnapshot']>;

export function isDeploymentFolderSnapshotHolder(
    snapshot: FolderSnapshot,
    installation: Pick<FolderSnapshot['holder'], 'serverId' | 'machineId' | 'installationId'>,
): boolean {
    const { holder } = snapshot;
    return holder.serverId === installation.serverId && holder.machineId === installation.machineId
        && holder.installationId === installation.installationId;
}
type FolderExport = NonNullable<DeploymentSourceAdmissionForHost['folderExport']>;
type SnapshotPlacement = Pick<DeploymentSourceAdmissionForHost, 'deploymentRoot' | 'environmentInstanceId' | 'deploymentId'>;
const archivePath = (placement: SnapshotPlacement, sha256: string) =>
    resolveOwnServerImageArchivePathForHost({ ...placement, candidateFolder: true }, sha256);

const refuse = (): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_source_unavailable', error: 'deployment_source_unavailable' });
};

/** Package the already-captured export. The tar holds only the manifest and regular content-addressed blobs.
 * The existing workspace materializer owns the application paths, modes and symlinks. */
export async function publishDeploymentFolderSnapshot(input: Readonly<{
    placement: SnapshotPlacement;
    holder: Pick<FolderSnapshot['holder'], 'serverId' | 'machineId' | 'installationId'>;
    source: DeploymentSourceMaterializationV1 | FolderExport;
    assertCurrent(): Promise<void>;
    signal: AbortSignal;
}>): Promise<FolderSnapshot> {
    const scratch = createHappierTempDir({ purpose: 'deployment-folder-snapshot' });
    try {
        const payload = join(scratch, 'snapshot');
        await mkdir(payload, { mode: 0o700 });
        const { source } = input;
        const entries = 'blobProvider' in source ? source.workspaceExportArtifacts.manifest.entries
            : readDeploymentSourceManifestForHost(source);
        await writeFile(join(payload, 'manifest.json'), JSON.stringify({ entries }), { mode: 0o600 });
        const written = new Set<string>();
        for (const entry of entries) {
            if (entry.kind !== 'file' || written.has(entry.digest)) continue;
            input.signal.throwIfAborted();
            const blob = 'blobProvider' in source ? source.blobProvider.getBlobFilePath(entry.digest)
                : join(source.rootPath, ...entry.relativePath.split('/'));
            if (!blob) return refuse();
            await copyFile(blob, join(payload, entry.digest.slice('sha256:'.length)), constants.COPYFILE_FICLONE);
            written.add(entry.digest);
        }
        const archive = join(scratch, 'folder.tar');
        await createTar({ cwd: scratch, file: archive, gzip: true, portable: true, strict: true }, ['snapshot']);
        const transport = await readNativeComposeArchiveTransportIdentity(archive);
        const destination = archivePath(input.placement, transport.sha256);
        await prepareOwnServerImageArchiveDestinationForHost({ admission: { ...input.placement, candidateFolder: true },
            ...transport, destination, signal: input.signal, assertCurrent: input.assertCurrent });
        await copyFile(archive, destination.path, constants.COPYFILE_EXCL);
        return { ...transport, holder: { ...input.holder, ...destination } };
    } finally {
        await settleDeploymentCleanup('folder_snapshot_pack', () => removeHappierTempDirAsync(scratch), 'deployment.candidate.cleanup');
    }
}

export async function openDeploymentFolderSnapshot(input: Readonly<{
    placement: SnapshotPlacement;
    snapshot: FolderSnapshot;
    manifestFingerprint: string;
    environmentId: string;
    copy?(destination: Pick<FolderSnapshot['holder'], 'rootPath' | 'path'>): Promise<unknown>;
    signal: AbortSignal;
}>): Promise<FolderExport> {
    const destination = archivePath(input.placement, input.snapshot.sha256);
    const resolveArchive = () => resolveOwnServerImageArchiveForHost({ deploymentRoot: input.placement.deploymentRoot,
        serverId: input.snapshot.holder.serverId, environmentId: input.environmentId, selectedDeploymentId: input.placement.deploymentId,
        source: destination, candidateFolder: true }, input.snapshot.sha256);
    const archive = await resolveArchive().catch(async error => {
        if (error?.code !== 'ENOENT') throw error;
        if (!input.copy) return refuse();
        await input.copy(destination);
        return await resolveArchive();
    });
    const scratch = createHappierTempDir({ purpose: 'deployment-folder-snapshot' });
    const dispose = () => removeHappierTempDirAsync(scratch);
    let extraction: Awaited<ReturnType<typeof extractPortableTarGzipArchive>> | undefined;
    try {
        extraction = await extractPortableTarGzipArchive({ archivePath: archive.path,
            expectedArchiveBytes: input.snapshot.sizeBytes, stripRootDirectory: 'snapshot', stagingParentPath: scratch,
            expectedIntegrity: `sha256-${Buffer.from(input.snapshot.sha256, 'hex').toString('base64')}`, signal: input.signal });
        const manifest = WorkspaceManifestSchema.parse(JSON.parse(await readFile(join(extraction.rootPath, 'manifest.json'), 'utf8')));
        if (fingerprintWorkspaceManifest(manifest) !== input.manifestFingerprint) return refuse();
        const blobs = new Map<string, (typeof extraction.inventory)[number]>(extraction.inventory.map(file => [file.digest, file]));
        const root = extraction.rootPath;
        for (const entry of manifest.entries) {
            if (entry.kind !== 'file') continue;
            const blob = blobs.get(entry.digest);
            if (!blob || blob.byteLength !== entry.sizeBytes || blob.path !== entry.digest.slice('sha256:'.length)) return refuse();
        }
        const opened = extraction;
        return { workspaceExportArtifacts: { manifest: { ...manifest, fingerprint: input.manifestFingerprint } },
            blobProvider: { getBlobFilePath: digest => {
                const blob = blobs.get(digest);
                return blob ? join(root, blob.path) : undefined;
            } },
            async dispose() {
                try { await cleanupExtractedPortableArchive(opened); }
                finally { await dispose(); }
            } };
    } catch (error) {
        await settleDeploymentCleanup('folder_snapshot_unpack', dispose, 'deployment.own_server.runtime.cleanup');
        throw error;
    }
}
